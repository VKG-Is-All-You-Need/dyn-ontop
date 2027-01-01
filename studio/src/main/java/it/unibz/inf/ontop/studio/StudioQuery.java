package it.unibz.inf.ontop.studio;

import com.google.common.collect.ImmutableMultimap;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.dataformat.yaml.YAMLFactory;
import it.unibz.inf.ontop.action.ActionRegistry;
import it.unibz.inf.ontop.action.WorkflowConfiguration;
import it.unibz.inf.ontop.action.function.FunctionCatalog;
import it.unibz.inf.ontop.answering.connection.pool.JDBCConnectionPool;
import it.unibz.inf.ontop.answering.connection.pool.impl.DummyJDBCConnectionPool;
import it.unibz.inf.ontop.injection.OntopSQLOWLAPIConfiguration;
import it.unibz.inf.ontop.rdf4j.repository.OntopRepository;
import it.unibz.inf.ontop.studio.source.AttachedDatabases;
import org.eclipse.rdf4j.model.BNode;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Literal;
import org.eclipse.rdf4j.model.Value;
import org.eclipse.rdf4j.model.vocabulary.XSD;
import org.eclipse.rdf4j.query.BooleanQuery;
import org.eclipse.rdf4j.query.GraphQuery;
import org.eclipse.rdf4j.query.MalformedQueryException;
import org.eclipse.rdf4j.query.Query;
import org.eclipse.rdf4j.query.QueryLanguage;
import org.eclipse.rdf4j.query.TupleQuery;
import org.semanticweb.owlapi.model.parameters.Imports;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.List;
import java.util.Properties;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.stream.Collectors;
import java.util.stream.Stream;

final class StudioQuery implements AutoCloseable {
    private static final int ROW_LIMIT = 100;
    private static final int MAX_ROW_LIMIT = 1000;
    private final StudioDrivers drivers;
    /** Table definitions on a database server can change without anything in the project changing. */
    private static final long SERVER_SCHEMA_NANOS = TimeUnit.MINUTES.toNanos(5);
    private List<String> compiledDraft = List.of();
    private long compiledAt;
    private StudioFederation federation;
    private String federationOf = "";
    private Path project;
    private Path dataDirectory;
    private OntopRepository repository;

    StudioQuery(StudioDrivers drivers) { this.drivers = drivers; }

    /** Mappings of this project can also read the databases registered as its data sources. */
    StudioQuery withDatabasesOf(Path root, Path applicationData) {
        project = root;
        dataDirectory = applicationData;
        return this;
    }

    synchronized ObjectNode run(JsonNode payload, StudioRun trace, Properties exampleConnection) throws Exception {
        var workspace = StudioWorkspace.read(payload);
        String mode = payload.path("mode").asText();
        if (!List.of("validate", "query", "plan").contains(mode)) throw new IllegalArgumentException("Choose validate, query or plan");

        var jdbc = connection(workspace, trace, exampleConnection);
        Thread thread = Thread.currentThread();
        ClassLoader previous = thread.getContextClassLoader();
        thread.setContextClassLoader(drivers.prepare(jdbc));
        try {
            return evaluate(workspace, jdbc, mode, trace, payload.path("rowLimit").asInt(ROW_LIMIT), payload.path("federate").asBoolean());
        } finally {
            thread.setContextClassLoader(previous);
        }
    }

    /** Writes all triples of the workspace to a file. Connected endpoints keep theirs. */
    ObjectNode materialize(JsonNode payload, StudioRun trace, java.nio.file.Path target) throws Exception {
        var workspace = StudioWorkspace.read(payload);
        StudioTriples.format(target);
        var jdbc = connection(workspace, trace, null);
        // Large tables are read in parts. The labels in the ontology are written with the ontology.
        jdbc.putIfAbsent("jdbc.fetchSize", "50000");
        Thread thread = Thread.currentThread();
        ClassLoader previous = thread.getContextClassLoader();
        thread.setContextClassLoader(drivers.prepare(jdbc));
        try {
            var result = StudioTriples.write(configuration(workspace, jdbc), workspace.get("ontology"), target);
            var elsewhere = result.putArray("notIncluded");
            if (project != null) for (String name : StudioFederation.names(project)) elsewhere.add(name);
            return result;
        } finally {
            thread.setContextClassLoader(previous);
        }
    }

    private Properties connection(StudioWorkspace workspace, StudioRun trace, Properties exampleConnection) throws Exception {
        return trace.step("config", "Read JDBC configuration", () -> {
            var properties = workspace.properties("jdbc");
            if (properties.getProperty("jdbc.url", "").isBlank()) throw new IllegalArgumentException("Set jdbc.url in the connection file");
            properties.setProperty("ontop.queryLogging", "false");
            if (workspace.has("facts")) properties.putIfAbsent("ontop.queryOntologyAnnotation", "true");
            // An open connection keeps other programs, such as a pipeline that loads new rows, out of a DuckDB file.
            if (duckDbFile(properties) != null) {
                properties.putIfAbsent(JDBCConnectionPool.class.getCanonicalName(), DummyJDBCConnectionPool.class.getCanonicalName());
            }
            if (exampleConnection != null && exampleConnection.getProperty("jdbc.url").equals(properties.getProperty("jdbc.url"))) {
                properties.putAll(exampleConnection);
            }
            AttachedDatabases.connect(project, dataDirectory, properties, workspace.get("mapping") + "\n" + workspace.get("lenses"));
            return properties;
        });
    }

    private ObjectNode evaluate(StudioWorkspace workspace, Properties jdbc, String mode, StudioRun trace, int rowLimit, boolean federate) throws Exception {
        if (mode.equals("validate") && (workspace.has("definitions") || workspace.has("writes")
                || workspace.has("workflows") || workspace.has("functions"))) {
            trace.step("actions", "Validate Actions and workflows", () -> {
                validateActions(workspace, jdbc);
                return null;
            });
        }
        List<String> draft = List.of(workspace.get("ontology"), workspace.get("mapping"), workspace.get("lenses"),
                workspace.get("facts"), jdbc.toString(), workspace.isR2rml() ? "r2rml" : "obda", databaseVersion(jdbc));
        boolean validate = mode.equals("validate");
        boolean expired = duckDbFile(jdbc) == null && System.nanoTime() - compiledAt > SERVER_SCHEMA_NANOS;
        if (validate || expired || !draft.equals(compiledDraft)) {
            var configuration = trace.step("model", "Load ontology and mapping", () -> configuration(workspace, jdbc));
            close();
            trace.step("source", "Compile mapping against JDBC", () -> {
                repository = open(configuration);
                compiledDraft = draft;
                compiledAt = System.nanoTime();
                return null;
            });
        } else {
            trace.step("reuse", "Reuse compiled mapping", () -> null);
            try {
                return answer(workspace, mode, trace, rowLimit, federate);
            } catch (MalformedQueryException | OtherEndpointException notOurs) {
                throw notOurs;
            } catch (Exception failure) {
                // A table may have changed since the mapping was compiled. If that was not it, this fails the same way.
                close();
                return evaluate(workspace, jdbc, mode, trace, rowLimit, federate);
            }
        }
        if (validate) {
            return StudioRuntime.JSON.createObjectNode().put("ok", true).put("kind", "validation")
                    .put("message", "Ontology, mapping and connection are ready.");
        }
        return answer(workspace, mode, trace, rowLimit, federate);
    }

    /** Another server is the reason a query failed, so compiling the project again would not help. */
    static final class OtherEndpointException extends IOException {
        OtherEndpointException(String message) { super(message); }
    }

    /** The SPARQL endpoints registered next to this project, or null when there are none. */
    private StudioFederation federation(StudioWorkspace workspace) throws Exception {
        String now = StudioFederation.signature(project);
        if (now.isEmpty()) return null;
        now += workspace.get("ontology").hashCode();
        if (federation == null || !now.equals(federationOf)) {
            if (federation != null) federation.close();
            federation = StudioFederation.open(project, dataDirectory, workspace.get("ontology"), repository);
            federationOf = now;
        }
        return federation;
    }

    /** Which registered endpoints have data for the classes and properties of a query. */
    synchronized StudioFederation.Plan endpointsOf(ObjectNode workspace, String sparql) throws Exception {
        StudioFederation others = repository == null ? null : federation(StudioWorkspace.read(workspace));
        return others == null ? new StudioFederation.Plan() : others.plan(sparql);
    }

    private ObjectNode together(StudioFederation others, StudioFederation.Plan plan, String sparql, StudioRun trace, int rowLimit) throws Exception {
        String names = plan.members.stream().map(member -> member.label).collect(Collectors.joining(", "));
        var worker = Executors.newSingleThreadExecutor(task -> {
            Thread thread = new Thread(task, "federated-query");
            thread.setDaemon(true);
            return thread;
        });
        try (var connection = others.with(plan.members).getConnection()) {
            return trace.step("federation", "Evaluate together with " + names, () -> {
                // FedX does not check its time limit inside every filter.
                var answer = worker.submit(() -> evaluate(connection.prepareQuery(QueryLanguage.SPARQL, sparql, (String) null), Math.max(1, Math.min(rowLimit, MAX_ROW_LIMIT))));
                try {
                    return answer.get(StudioFederation.QUERY_SECONDS, TimeUnit.SECONDS);
                } catch (TimeoutException slow) {
                    answer.cancel(true);
                    throw new OtherEndpointException("The query took longer than " + StudioFederation.QUERY_SECONDS + " seconds together with " + names
                            + ". Start from fewer objects, for example with a condition or VALUES.");
                } catch (ExecutionException failure) {
                    Throwable cause = failure.getCause();
                    while (cause.getCause() != null) cause = cause.getCause();
                    throw new OtherEndpointException("The query together with " + names + " failed: " + StudioToolValidationException.sanitizeSqlMessage(
                            cause.getMessage() == null ? cause.getClass().getSimpleName() : cause.getMessage()));
                }
            });
        } finally {
            worker.shutdownNow();
        }
    }

    private ObjectNode answer(StudioWorkspace workspace, String mode, StudioRun trace, int rowLimit, boolean federate) throws Exception {
        if (federate && mode.equals("query")) {
            StudioFederation others = federation(workspace);
            StudioFederation.Plan plan = others == null ? new StudioFederation.Plan() : others.plan(workspace.require("query"));
            if (!plan.members.isEmpty()) {
                if (plan.mixedChain) throw new OtherEndpointException("A chain over several properties, such as (:a|:b)+, cannot run across "
                        + plan.members.stream().map(member -> member.label).collect(Collectors.joining(", ")) + " and the project. Use a chain over one property, or write the steps out.");
                ObjectNode result = together(others, plan, workspace.require("query"), trace, rowLimit);
                if (plan.countsRows) result.put("warning", "Something that several sources describe is counted once for each of them. Use COUNT(DISTINCT ...) to count things.");
                return result;
            }
            if (!plan.unreachable.isEmpty()) {
                ObjectNode own = answer(workspace, mode, trace, rowLimit, false);
                own.put("warning", "Without " + plan.unreachable.stream().map(member -> member.label).collect(Collectors.joining(", ")) + ", which could not be reached.");
                return own;
            }
        }
        try (var connection = repository.getConnection()) {
            String sparql = workspace.require("query");
            if (mode.equals("plan")) {
                String plan = trace.step("plan", "Reformulate SPARQL to SQL", () -> connection.reformulate(sparql, ImmutableMultimap.of()));
                return StudioRuntime.JSON.createObjectNode().put("ok", true).put("kind", "plan").put("plan", plan);
            }
            Query parsed = trace.step("sparql", "Parse SPARQL", () ->
                    connection.prepareQuery(QueryLanguage.SPARQL, sparql, (String) null));
            parsed.setMaxExecutionTime(15);
            int limit = Math.max(1, Math.min(rowLimit, MAX_ROW_LIMIT));
            return trace.step("result", "Evaluate SPARQL", () -> evaluate(parsed, limit));
        }
    }

    private static Path duckDbFile(Properties jdbc) {
        String url = jdbc.getProperty("jdbc.url", "");
        String file = url.startsWith("jdbc:duckdb:") ? url.substring("jdbc:duckdb:".length()).replaceFirst("[?;].*$", "") : "";
        try {
            return file.isBlank() || file.startsWith(":") ? null : Path.of(file);
        } catch (InvalidPathException notAFile) {
            return null;
        }
    }

    /** The mapping is compiled against the tables as they are, so a DuckDB file that was written to needs a new one. */
    private static String databaseVersion(Properties jdbc) {
        Path file = duckDbFile(jdbc);
        try {
            return file == null ? "" : Files.getLastModifiedTime(file) + ":" + Files.size(file);
        } catch (IOException absent) {
            return "";
        }
    }

    private static OntopRepository open(OntopSQLOWLAPIConfiguration configuration) {
        var repository = OntopRepository.defaultRepository(configuration);
        try {
            repository.init();
            return repository;
        } catch (RuntimeException e) {
            try {
                repository.close();
            } catch (Exception closeError) {
                e.addSuppressed(closeError);
            }
            throw e;
        }
    }

    @Override
    public synchronized void close() throws Exception {
        var previous = repository;
        repository = null;
        compiledDraft = List.of();
        if (federation != null) federation.close();
        federation = null;
        if (previous != null) previous.close();
    }

    private static OntopSQLOWLAPIConfiguration configuration(StudioWorkspace workspace, Properties jdbc) {
        var builder = OntopSQLOWLAPIConfiguration.defaultBuilder().properties(jdbc);
        if (workspace.has("ontology")) builder.ontologyReader(workspace.reader("ontology"));
        if (workspace.has("lenses")) builder.lensesReader(workspace.reader("lenses"));
        if (workspace.has("facts")) builder.factsReader(workspace.reader("facts")).factFormat("facts.nq");
        if (workspace.isR2rml()) builder.r2rmlMappingReader(workspace.reader("mapping"));
        else builder.nativeOntopMappingReader(workspace.reader("mapping"));
        return builder.build();
    }

    static void validateActions(StudioWorkspace workspace, Properties jdbc) throws Exception {
        var deployment = workspace.properties("server");
        String dataSource = deployment.getProperty("data-source", "").strip();
        if (dataSource.isEmpty()) {
            dataSource = workspace.has("writes") ? inferDataSource(workspace.get("writes")) : "orders";
        }
        FunctionCatalog functions = workspace.has("functions")
                ? FunctionCatalog.load(workspace.bytes("functions"))
                : FunctionCatalog.empty();
        org.semanticweb.owlapi.model.OWLOntology ontology;
        if (workspace.has("mapping") && !jdbc.getProperty("jdbc.url", "").isBlank()
                && !"dummy".equals(jdbc.getProperty("jdbc.url", ""))) {
            ontology = configuration(workspace, jdbc).loadInputOntology()
                    .orElseThrow(() -> new IllegalArgumentException("Action validation requires an ontology"));
        } else {
            ontology = StudioSourceSupport.parseOwlOntology(workspace.get("ontology"))
                    .orElseThrow(() -> new IllegalArgumentException("Action validation requires an ontology"));
        }
        var classes = ontology.classesInSignature(Imports.INCLUDED).map(entity -> entity.getIRI().toString()).collect(Collectors.toSet());
        var properties = Stream.concat(ontology.dataPropertiesInSignature(Imports.INCLUDED), ontology.objectPropertiesInSignature(Imports.INCLUDED))
                .map(entity -> entity.getIRI().toString()).collect(Collectors.toSet());
        if (!functions.isEmpty()) {
            functions.validateVocabulary(classes, properties);
        }
        if (workspace.has("definitions") || workspace.has("writes")) {
            var registry = ActionRegistry.load(dataSource, workspace.bytes("definitions"), workspace.bytes("writes"), functions);
            registry.validateVocabulary(classes, properties);
            if (workspace.has("workflows")) WorkflowConfiguration.load(workspace.bytes("workflows"), registry);
        }
    }

    private static String inferDataSource(String writesYaml) {
        if (writesYaml == null || writesYaml.isBlank()) return "orders";
        try {
            ObjectMapper yaml = new ObjectMapper(new YAMLFactory());
            JsonNode root = yaml.readTree(writesYaml);
            JsonNode first = root.path("mappings").path(0);
            String ds = first.path("dataSource").asText("").strip();
            return ds.isEmpty() ? "orders" : ds;
        } catch (Exception ignored) {
            return "orders";
        }
    }

    private static ObjectNode evaluate(Query query, int limit) throws Exception {
        var output = StudioRuntime.JSON.createObjectNode().put("ok", true);
        if (query instanceof BooleanQuery) {
            return output.put("kind", "boolean").put("value", ((BooleanQuery) query).evaluate());
        }
        if (query instanceof TupleQuery) {
            output.put("kind", "table");
            var columns = output.putArray("columns");
            var rows = output.putArray("rows");
            try (var result = ((TupleQuery) query).evaluate()) {
                var names = result.getBindingNames();
                names.forEach(columns::add);
                while (rows.size() < limit && result.hasNext()) {
                    var bindings = result.next();
                    var row = rows.addArray();
                    names.forEach(name -> row.add(term(bindings.getValue(name))));
                }
                return output.put("truncated", result.hasNext());
            }
        }
        if (query instanceof GraphQuery) {
            output.put("kind", "table").putArray("columns").add("subject").add("predicate").add("object");
            var rows = output.putArray("rows");
            try (var result = ((GraphQuery) query).evaluate()) {
                while (rows.size() < limit && result.hasNext()) {
                    var edge = result.next();
                    rows.addArray().add(term(edge.getSubject())).add(term(edge.getPredicate())).add(term(edge.getObject()));
                }
                return output.put("truncated", result.hasNext());
            }
        }
        throw new IllegalArgumentException("Studio supports SELECT, ASK, CONSTRUCT and DESCRIBE");
    }

    private static JsonNode term(Value value) {
        if (value == null) return StudioRuntime.JSON.nullNode();
        var cell = StudioRuntime.JSON.createObjectNode().put("value", value.stringValue());
        if (value instanceof IRI) return cell.put("kind", "iri");
        if (value instanceof BNode) return cell.put("kind", "bnode");
        var literal = (Literal) value;
        literal.getLanguage().ifPresent(language -> cell.put("language", language));
        // Ontop reads decimals from several places with 18 digits. The zeros it adds say nothing.
        if (XSD.DECIMAL.equals(literal.getDatatype()) && literal.getLabel().matches("-?\\d+\\.\\d{6,}0")) {
            cell.put("value", new BigDecimal(literal.getLabel()).stripTrailingZeros().toPlainString());
        }
        return cell.put("kind", "literal").put("datatype", literal.getDatatype().stringValue());
    }
}
