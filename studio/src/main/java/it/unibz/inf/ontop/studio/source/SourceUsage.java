package it.unibz.inf.ontop.studio.source;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.studio.StudioSourceSupport;
import it.unibz.inf.ontop.studio.modeler.ModelerDraftService;
import it.unibz.inf.ontop.studio.modeler.ObdaDocumentCodec;
import it.unibz.inf.ontop.studio.pipeline.PipelineSpec;
import it.unibz.inf.ontop.studio.pipeline.PipelineStore;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Literal;
import org.eclipse.rdf4j.model.Model;
import org.eclipse.rdf4j.model.Resource;
import org.eclipse.rdf4j.model.Statement;
import org.eclipse.rdf4j.model.Value;
import org.eclipse.rdf4j.model.impl.LinkedHashModel;
import org.eclipse.rdf4j.model.vocabulary.PROV;
import org.eclipse.rdf4j.model.vocabulary.RDF;
import org.eclipse.rdf4j.rio.RDFFormat;
import org.eclipse.rdf4j.rio.Rio;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Follows each data source from its file or database to the classes it fills, using only what the project contains:
 * the published mappings, SQL load scripts, the facts file and pipelines.
 */
final class SourceUsage {
    private static final int MAX_SCRIPT_BYTES = 256 * 1024;
    private static final int MAX_SHOWN_SQL = 4000;
    private static final int MAX_EXAMPLES = 8;
    private static final int MAX_GRAPH_BYTES = 4 * 1024 * 1024;
    private static final String NAME = "(?:\"[^\"]+\"|`[^`]+`|[\\w$]++)(?:\\s*\\.\\s*(?:\"[^\"]+\"|`[^`]+`|[\\w$]++))*+";
    private static final Pattern READS = Pattern.compile("\\b(?:from|join)\\s+(" + NAME + ")(?!\\s*\\()", Pattern.CASE_INSENSITIVE);
    private static final Pattern FILLS = Pattern.compile("\\b(?:insert\\s+(?:or\\s+\\w+\\s+)?into|copy"
            + "|create\\s+(?:or\\s+replace\\s+)?(?:table|view)(?:\\s+if\\s+not\\s+exists)?)\\s+(" + NAME + ")", Pattern.CASE_INSENSITIVE);
    private static final Pattern ALIASED = Pattern.compile("(?<![.\\w\"`])(" + NAME + ")\\s+\"?[vV]\\d+\\b");
    private static final Pattern TEXT = Pattern.compile("'((?:[^']|'')*)'");

    private final Path root;
    private final Path dataDir;
    private final ObjectMapper mapper;
    private final List<SourceDescriptor> sources;
    private final Map<String, String> labels = new HashMap<>();
    private final Map<String, ArrayNode> paths = new LinkedHashMap<>();
    private List<ObdaDocumentCodec.ParsedTriplesMap> mappings = List.of();
    private Model facts = new LinkedHashModel();
    private String factsPath = "";
    private SourceDescriptor database;
    private List<AttachedDatabases.Attached> attached = List.of();
    /** Lower-case names of the tables in the project database, or null when it was not opened. */
    private Map<String, String> tables;
    /** What a pipeline wrote on the tables it made, by table name. */
    private final Map<String, JsonNode> pipelineTables = new HashMap<>();
    private List<ObdaDocumentCodec.ParsedTriplesMap> draftMappings = List.of();
    /** What each graph file or document contributes to the facts, by source id. */
    private final Map<String, Set<Resource>> contributed = new HashMap<>();

    private SourceUsage(Path root, Path dataDir, ObjectMapper mapper) throws Exception {
        this.root = root;
        this.dataDir = dataDir;
        this.mapper = mapper;
        this.sources = SourceManifestStore.listData(root, mapper);
    }

    static SourceUsage read(Path root, Path dataDir, ObjectMapper mapper) throws Exception {
        SourceUsage usage = new SourceUsage(root, dataDir, mapper);
        usage.readProject();
        for (SourceDescriptor source : usage.sources) usage.paths.put(source.id(), mapper.createArrayNode());
        for (SourceDescriptor source : usage.sources) {
            if ("sparql-http".equals(source.adapter()) && source.enabled()) usage.path(source, "endpoint", "active");
        }
        usage.followDatabase();
        usage.followFiles();
        usage.followFacts();
        usage.followPipelines();
        return usage;
    }

    Model facts() { return facts; }

    static ObjectNode report(Path root, Path dataDir, ObjectMapper mapper) throws Exception {
        SourceUsage usage = read(root, dataDir, mapper);
        ObjectNode out = mapper.createObjectNode().put("ok", true);
        ObjectNode bySource = out.putObject("sources");
        usage.paths.forEach((id, found) -> {
            Set<String> states = new LinkedHashSet<>();
            found.forEach(path -> states.add(path.path("state").asText()));
            ObjectNode entry = bySource.putObject(id)
                    .put("state", states.contains("active") ? "active" : states.isEmpty() ? "unused" : "pending");
            entry.set("paths", found);
        });
        if (usage.database != null && usage.tables != null) {
            ArrayNode unmapped = ((ObjectNode) bySource.path(usage.database.id())).putArray("unmappedTables");
            usage.tables.forEach((key, name) -> {
                if (usage.mappingsOf(key).isEmpty() && !usage.pipelineTables.containsKey(name)) unmapped.add(name);
            });
        }
        return out;
    }

    private void readProject() throws Exception {
        for (JsonNode type : StudioSourceSupport.readProjectOntologyVocabulary(root).path("classes")) {
            labels.put(type.path("iri").asText(), type.path("label").asText());
        }
        ObjectNode project = StudioSourceSupport.readProjectOntologyDraft(root);
        String mapping = project.path("documents").path("mapping").asText("");
        if (!mapping.isBlank()) {
            mappings = ObdaDocumentCodec.parse(mapping, "r2rml".equals(project.path("format").asText())).triplesMaps;
        }
        try {
            Path draft = StudioSourceSupport.projectLocalFile(root, ModelerDraftService.DRAFT_MAPPING_OBDA);
            if (Files.isRegularFile(draft, LinkOption.NOFOLLOW_LINKS)) draftMappings = ObdaDocumentCodec.parse(Files.readString(draft), false).triplesMaps;
        } catch (Exception ignored) {
            // The publish bar reports a draft that cannot be read.
        }
        try {
            facts = StudioSourceSupport.readFactsNQuads(project.path("documents").path("facts").asText(""));
        } catch (Exception ignored) {
            // A facts file that is being edited does not hide how the other sources are used.
        }
        try {
            factsPath = mapper.readTree(Files.readString(StudioSourceSupport.projectLocalFile(root, "dyontop.json")))
                    .path("files").path("facts").asText("").replace('\\', '/');
        } catch (Exception ignored) {
            // The facts can also come from a linked workspace archive.
        }
        attached = AttachedDatabases.list(root);
        String url = StudioSourceSupport.readProjectDefaults(root).path("jdbc").path("jdbcUrl").asText("");
        if (url.isBlank()) return;
        String key = SourceManifestStore.databaseKey(root, url);
        for (SourceDescriptor source : sources) {
            if (key.equals(SourceManifestStore.databaseKey(root, source.config().path("jdbcUrl").asText("")))) database = source;
        }
        if (database != null && url.startsWith("jdbc:duckdb:")) readTables(url);
    }

    /** Only a local file is opened: looking at how data is used must not contact a server. */
    private void readTables(String url) {
        Properties settings = new Properties();
        settings.setProperty("jdbc.url", url);
        settings.setProperty("jdbc.driver", "org.duckdb.DuckDBDriver");
        try (Connection connection = StudioSourceSupport.openJdbcConnection(dataDir, settings);
             ResultSet found = connection.createStatement().executeQuery(
                     "SELECT table_name, comment FROM duckdb_tables() WHERE NOT internal"
                             + " UNION ALL SELECT view_name, comment FROM duckdb_views() WHERE NOT internal ORDER BY 1")) {
            Map<String, String> names = new LinkedHashMap<>();
            while (found.next()) {
                names.put(found.getString(1).toLowerCase(Locale.ROOT), found.getString(1));
                String comment = found.getString(2);
                if (comment == null || !comment.startsWith("{\"pipeline\":")) continue;
                pipelineTables.put(found.getString(1), mapper.readTree(comment));
            }
            tables = names;
        } catch (Exception ignored) {
            // The report then relies on the mappings and scripts alone.
        }
    }

    private void followDatabase() {
        for (AttachedDatabases.Attached other : attached) {
            if (!paths.containsKey(other.source.id())) continue;
            Map<String, List<ObdaDocumentCodec.ParsedTriplesMap>> read = new LinkedHashMap<>();
            for (var mapping : mappings) {
                for (String table : tablesOf(other, mapping.sourceSql)) read.computeIfAbsent(table, name -> new ArrayList<>()).add(mapping);
            }
            read.forEach((table, used) -> {
                ObjectNode path = path(other.source, "database", "active");
                step(path, "table", table);
                finish(path, used);
            });
        }
        if (database == null) return;
        Map<String, String> read = new LinkedHashMap<>();
        for (var mapping : mappings) {
            for (String table : tablesIn(mapping.sourceSql)) {
                if (!isLens(table)) read.putIfAbsent(table.toLowerCase(Locale.ROOT), table);
            }
        }
        read.forEach((key, table) -> {
            boolean present = tables == null || tables.containsKey(key);
            ObjectNode path = path(database, "database", present ? "active" : "pending");
            step(path, "table", table);
            finish(path, mappingsOf(key));
            if (!present) path.put("note", "table-missing");
        });
    }

    private void followFiles() {
        for (SourceDescriptor source : sources) {
            String file = source.config().path("path").asText("");
            if (file.isBlank() || source.kind() == SourceKind.VKG_RELATIONAL) continue;
            List<ObdaDocumentCodec.ParsedTriplesMap> direct = new ArrayList<>();
            for (var mapping : mappings) {
                if (names(mapping.sourceSql, file, root)) direct.add(mapping);
            }
            if (!direct.isEmpty()) finish(path(source, "mapping", "active"), direct);
        }
        if (database == null) return;
        for (String script : SourceManifestStore.projectFiles(root)) {
            if (!script.toLowerCase(Locale.ROOT).endsWith(".sql")) continue;
            String text;
            Path folder;
            try {
                Path file = StudioSourceSupport.projectLocalFile(root, script);
                folder = file.getParent();
                text = new String(StudioSourceSupport.readProjectBytes(file, MAX_SCRIPT_BYTES), StandardCharsets.UTF_8);
            } catch (Exception ignored) {
                continue;
            }
            for (String statement : statements(text)) {
                Matcher fills = FILLS.matcher(statement);
                if (!fills.find()) continue;
                String table = lastPart(fills.group(1));
                for (SourceDescriptor source : sources) {
                    String file = source.config().path("path").asText("");
                    if (!file.isBlank() && source.kind() != SourceKind.VKG_RELATIONAL && names(statement, file, folder)) {
                        loaded(source, file, script, statement, table);
                    }
                }
            }
        }
    }

    private void loaded(SourceDescriptor source, String file, String script, String statement, String table) {
        String key = table.toLowerCase(Locale.ROOT);
        boolean present = tables == null || tables.containsKey(key);
        var used = mappingsOf(key);
        ObjectNode path = path(source, "load", present && !used.isEmpty() ? "active" : "pending");
        String sql = statement.strip();
        step(path, "script", script).put("sql", sql.length() > MAX_SHOWN_SQL ? sql.substring(0, MAX_SHOWN_SQL) + "…" : sql);
        step(path, "table", table);
        if (!used.isEmpty()) finish(path, used);
        if (!present) path.put("note", "not-loaded");
        else if (used.isEmpty()) path.put("note", "not-mapped");
        else if (newer(file)) path.put("note", "file-newer");
    }

    private boolean newer(String file) {
        try {
            String url = SourceManifestStore.databaseKey(root, database.config().path("jdbcUrl").asText(""));
            Path target = Path.of(url.substring("jdbc:duckdb:".length()));
            return url.startsWith("jdbc:duckdb:") && Files.getLastModifiedTime(StudioSourceSupport.projectLocalFile(root, file))
                    .compareTo(Files.getLastModifiedTime(target)) > 0;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void followFacts() {
        for (SourceDescriptor source : sources) {
            String file = source.config().path("path").asText("");
            if (isFacts(source)) {
                if (facts.isEmpty()) continue;
                ObjectNode path = path(source, "facts", "active").put("facts", facts.size());
                examples(path, facts);
                classes(path, typesIn(facts));
                continue;
            }
            if (file.isBlank() || facts.isEmpty()) continue;
            if (source.kind() == SourceKind.EXTERNAL_KG) sharedFacts(source, file);
            else if (source.kind() == SourceKind.UNSTRUCTURED_CORPUS) citedFacts(source, file);
        }
    }

    private boolean isFacts(SourceDescriptor source) {
        String file = source.config().path("path").asText("");
        return "auto-kg-facts".equals(source.id()) || !file.isBlank() && file.equals(factsPath);
    }

    /** A graph file is in use when its statements are also in the project's facts. */
    private void sharedFacts(SourceDescriptor source, String file) {
        Model graph;
        try {
            byte[] bytes = StudioSourceSupport.readProjectBytes(StudioSourceSupport.projectLocalFile(root, file), MAX_GRAPH_BYTES);
            graph = Rio.parse(new ByteArrayInputStream(bytes), StudioSourceSupport.sourceNamespace(),
                    Rio.getParserFormatForFileName(file).orElse(RDFFormat.TURTLE));
        } catch (Exception ignored) {
            return;
        }
        Model shared = new LinkedHashModel();
        for (Statement fact : graph) {
            if (facts.contains(fact.getSubject(), fact.getPredicate(), fact.getObject())) shared.add(fact);
        }
        if (shared.isEmpty()) return;
        contributed.put(source.id(), new LinkedHashSet<>(shared.subjects()));
        ObjectNode path = path(source, "copied", "active").put("facts", shared.size()).put("total", graph.size());
        step(path, "facts", factsPath.isBlank() ? "facts.nq" : factsPath);
        examples(path, shared);
        classes(path, typesIn(shared));
    }

    /** A document is in use when facts name it as the place they were taken from. */
    private void citedFacts(SourceDescriptor source, String file) {
        String name = file.substring(file.lastIndexOf('/') + 1);
        Set<Resource> places = new LinkedHashSet<>();
        for (Statement fact : facts) {
            Value value = fact.getObject();
            String text = value.stringValue();
            boolean named = value instanceof Literal && (text.equals(file) || text.startsWith(file + "#")
                    || fact.getPredicate().equals(StudioSourceSupport.sourceFileNamePredicate()) && text.equals(name));
            if (named) places.add(fact.getSubject());
        }
        // A section may belong to a document that carries the file name.
        for (Statement fact : facts) {
            if (fact.getObject() instanceof Resource && places.contains(fact.getObject())
                    && !fact.getPredicate().equals(PROV.WAS_DERIVED_FROM)
                    && !facts.filter(null, PROV.WAS_DERIVED_FROM, fact.getSubject()).isEmpty()) places.add(fact.getSubject());
        }
        Set<Resource> derived = new LinkedHashSet<>();
        for (Resource place : places) derived.addAll(facts.filter(null, PROV.WAS_DERIVED_FROM, place).subjects());
        Model shown = new LinkedHashModel();
        for (Resource item : derived) {
            for (Statement fact : facts.filter(item, null, null)) if (!fact.getPredicate().equals(RDF.TYPE)) shown.add(fact);
        }
        for (Resource place : places) shown.addAll(facts.filter(place, null, null));
        if (places.isEmpty()) return;
        contributed.put(source.id(), derived);
        ObjectNode path = path(source, "cited", "active").put("facts", Math.max(1, derived.size()));
        step(path, "facts", factsPath.isBlank() ? "facts.nq" : factsPath);
        examples(path, shown);
    }

    private void followPipelines() {
        Set<String> ids = new LinkedHashSet<>();
        Path folder;
        try {
            folder = StudioSourceSupport.projectLocalFile(root, PipelineStore.PIPELINES_DIR);
        } catch (Exception e) {
            return;
        }
        if (!Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS)) return;
        try (DirectoryStream<Path> files = Files.newDirectoryStream(folder, "*.json")) {
            for (Path file : files) {
                Matcher name = Pattern.compile("([a-z0-9][a-z0-9_-]*)\\.pipeline(?:\\.draft)?\\.json").matcher(file.getFileName().toString());
                if (name.matches()) ids.add(name.group(1));
            }
        } catch (Exception e) {
            return;
        }
        for (String id : ids) {
            try {
                PipelineSpec saved = read(PipelineStore.pipelinePath(root, id));
                PipelineSpec draft = read(PipelineStore.draftPath(root, id));
                if (saved != null) followPipeline(saved, false);
                if (draft != null && (saved == null || !draft.semanticDigest(mapper).equals(saved.semanticDigest(mapper)))) {
                    followPipeline(draft, true);
                }
            } catch (Exception ignored) {
                // The pipeline page explains what is wrong with a pipeline that cannot be read.
            }
        }
    }

    private PipelineSpec read(Path file) throws Exception {
        return Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
                ? PipelineSpec.fromJson(mapper.readTree(StudioSourceSupport.readProjectBytes(file, PipelineSpec.MAX_BYTES)), mapper)
                : null;
    }

    private void followPipeline(PipelineSpec pipeline, boolean draft) {
        for (PipelineSpec.PipelineNode start : pipeline.nodes) {
            String sourceId = start.config.path("sourceId").asText("");
            SourceDescriptor source = sources.stream().filter(item -> item.id().equals(sourceId)).findFirst().orElse(null);
            if (!"source".equals(start.kind) || source == null) continue;
            Set<String> reached = new LinkedHashSet<>(List.of(start.id));
            List<String> queue = new ArrayList<>(reached);
            for (int i = 0; i < queue.size(); i++) {
                for (PipelineSpec.PipelineEdge edge : pipeline.edges) {
                    if (edge.source.equals(queue.get(i)) && reached.add(edge.target)) queue.add(edge.target);
                }
            }
            List<ObdaDocumentCodec.ParsedTriplesMap> used = new ArrayList<>();
            Set<String> types = new LinkedHashSet<>();
            ObjectNode path = path(source, "pipeline", "pending");
            for (String id : queue) {
                PipelineSpec.PipelineNode node = pipeline.nodes.stream().filter(item -> item.id.equals(id)).findFirst().orElseThrow();
                if (node != start) step(path, node.kind, node.label).put("nodeId", node.id).set("config", node.config.deepCopy());
                String type = node.config.path("targetClassIri").asText("");
                if ("ontology-output".equals(node.kind) && !type.isBlank()) types.add(type);
                String lens = PipelineSpec.lensRelationName(pipeline.id, node.id).toLowerCase(Locale.ROOT);
                for (var mapping : mappings) {
                    if (tablesIn(mapping.sourceSql).stream().anyMatch(table -> table.toLowerCase(Locale.ROOT).startsWith(lens))
                            && !used.contains(mapping)) used.add(mapping);
                }
            }
            boolean table = "sql-relation".equals(start.track);
            boolean applied = table ? !used.isEmpty() : producedFacts(pipeline.id);
            path.put("state", !draft && applied ? "active" : "pending");
            if (draft) path.put("note", "pipeline-draft");
            else if (!applied) path.put("note", !table ? extractionNote(pipeline) : readsLensOf(pipeline.id) ? "pipeline-publish" : "pipeline-not-applied");
            else if (table && outdated(pipeline, start, source)) path.put("note", "pipeline-outdated");
            path.put("pipelineId", pipeline.id).put("pipelineName", pipeline.name);
            for (var mapping : used) types.addAll(mapping.classIris);
            classes(path, types);
        }
    }

    private String extractionNote(PipelineSpec pipeline) {
        try {
            JsonNode found = it.unibz.inf.ontop.studio.datawindow.PipelineCommandHandler.extraction(root, pipeline, mapper);
            if (found.path("state").asText().equals("none")) return "extract-not-run";
            if (found.path("waiting").asInt() > 0) return "extract-review";
            return found.path("approved").asInt() > 0 ? "extract-apply" : "extract-empty";
        } catch (Exception e) {
            return "extract-not-run";
        }
    }

    private boolean readsLensOf(String pipelineId) {
        String prefix = PipelineSpec.lensRelationName(pipelineId, "").toLowerCase(Locale.ROOT);
        return draftMappings.stream().anyMatch(mapping -> tablesIn(mapping.sourceSql).stream()
                .anyMatch(name -> name.toLowerCase(Locale.ROOT).startsWith(prefix)));
    }

    /** The file or the pipeline changed after its rows were copied into the database. */
    private boolean outdated(PipelineSpec pipeline, PipelineSpec.PipelineNode start, SourceDescriptor source) {
        for (JsonNode table : pipelineTables.values()) {
            if (!pipeline.id.equals(table.path("pipeline").asText()) || !start.id.equals(table.path("node").asText())) continue;
            try {
                return !table.path("version").asText().equals(SourceManifestStore.fileVersion(root, source.config().path("path").asText("")))
                        || !table.path("digest").asText().equals(pipeline.semanticDigest(mapper));
            } catch (Exception e) {
                return false;
            }
        }
        return false;
    }

    private boolean producedFacts(String pipelineId) {
        String activity = StudioSourceSupport.sourceNamespace() + "activity/pipeline/" + PipelineSpec.sqlSafeIdentifierPart(pipelineId) + "/";
        return facts.filter(null, PROV.WAS_GENERATED_BY, null).objects().stream().anyMatch(item -> item.stringValue().startsWith(activity));
    }

    private List<ObdaDocumentCodec.ParsedTriplesMap> mappingsOf(String table) {
        List<ObdaDocumentCodec.ParsedTriplesMap> found = new ArrayList<>();
        for (var mapping : mappings) {
            if (tablesIn(mapping.sourceSql).stream().anyMatch(table::equalsIgnoreCase)) found.add(mapping);
        }
        return found;
    }

    private ObjectNode path(SourceDescriptor source, String kind, String state) {
        ObjectNode path = paths.get(source.id()).addObject().put("kind", kind).put("state", state);
        path.putArray("steps");
        path.putArray("classes");
        return path;
    }

    private static ObjectNode step(ObjectNode path, String type, String label) {
        return ((ArrayNode) path.path("steps")).addObject().put("type", type).put("label", label);
    }

    private void finish(ObjectNode path, List<ObdaDocumentCodec.ParsedTriplesMap> used) {
        if (used.isEmpty()) return;
        ArrayNode ids = step(path, "mapping", "").putArray("mappings");
        Set<String> types = new LinkedHashSet<>();
        for (var mapping : used) {
            ids.add(mapping.mappingId);
            types.addAll(mapping.classIris);
        }
        classes(path, types);
    }

    private void classes(ObjectNode path, Collection<String> types) {
        ArrayNode out = (ArrayNode) path.path("classes");
        for (String type : types) {
            String label = labels.get(type);
            out.addObject().put("iri", type).put("label", label == null ? StudioSourceSupport.humanizeIri(type) : label)
                    .put("modeled", label != null);
        }
    }

    private static void examples(ObjectNode path, Model graph) {
        ArrayNode shown = path.putArray("examples");
        for (Statement fact : graph) {
            if (shown.size() == MAX_EXAMPLES) return;
            shown.addArray().add(fact.getSubject().stringValue()).add(fact.getPredicate().stringValue()).add(fact.getObject().stringValue());
        }
    }

    private Set<String> typesIn(Model graph) {
        Set<String> types = new LinkedHashSet<>();
        for (Value type : graph.filter(null, RDF.TYPE, null).objects()) {
            if (type instanceof IRI && labels.containsKey(type.stringValue())) types.add(type.stringValue());
        }
        return types;
    }

    /**
     * The data one query reads.
     * @param plan the SQL it was turned into, @param subjects the things in the facts file that its patterns match
     */
    ArrayNode behind(String plan, Set<Resource> subjects) {
        Map<String, Set<String>> found = new LinkedHashMap<>();
        for (SourceDescriptor source : sources) {
            String file = source.config().path("path").asText("");
            if (!file.isBlank() && source.kind() != SourceKind.VKG_RELATIONAL && names(plan, file, root)) {
                found.computeIfAbsent(source.id(), id -> new LinkedHashSet<>());
            }
        }
        for (AttachedDatabases.Attached other : attached) {
            for (String table : tablesOf(other, plan)) found.computeIfAbsent(other.source.id(), id -> new LinkedHashSet<>()).add(table);
        }
        for (String table : tablesInPlan(plan)) {
            Set<String> origins = originsOf(table);
            if (origins.isEmpty() && database != null) origins = Set.of(database.id());
            for (String origin : origins) found.computeIfAbsent(origin, id -> new LinkedHashSet<>()).add(table);
        }
        if (!subjects.isEmpty()) {
            Set<Resource> explained = new LinkedHashSet<>();
            contributed.forEach((id, things) -> {
                Set<Resource> used = new LinkedHashSet<>(things);
                used.retainAll(subjects);
                if (used.isEmpty()) return;
                explained.addAll(used);
                found.computeIfAbsent(id, key -> new LinkedHashSet<>());
            });
            if (!explained.containsAll(subjects)) {
                for (SourceDescriptor source : sources) {
                    if (isFacts(source)) found.computeIfAbsent(source.id(), id -> new LinkedHashSet<>());
                }
            }
        }
        ArrayNode out = mapper.createArrayNode();
        for (SourceDescriptor source : sources) {
            if (!found.containsKey(source.id())) continue;
            ArrayNode via = out.addObject().put("id", source.id()).put("label", source.label())
                    .put("category", source.kind().wireId()).putArray("tables");
            found.get(source.id()).forEach(via::add);
        }
        return out;
    }

    /** The files whose rows were copied into a table, by a load script or a pipeline. */
    private Set<String> originsOf(String table) {
        Set<String> origins = new LinkedHashSet<>();
        paths.forEach((id, found) -> {
            for (JsonNode path : found) {
                if (!"load".equals(path.path("kind").asText())) continue;
                for (JsonNode step : path.path("steps")) {
                    if ("table".equals(step.path("type").asText()) && table.equalsIgnoreCase(step.path("label").asText())) origins.add(id);
                }
            }
        });
        pipelineTables.forEach((name, made) -> {
            if (!table.equalsIgnoreCase(name)) return;
            try {
                PipelineSpec pipeline = read(PipelineStore.pipelinePath(root, made.path("pipeline").asText()));
                for (PipelineSpec.PipelineNode node : pipeline == null ? List.<PipelineSpec.PipelineNode>of() : pipeline.nodes) {
                    String id = node.config.path("sourceId").asText("");
                    if (node.id.equals(made.path("node").asText()) && paths.containsKey(id)) origins.add(id);
                }
            } catch (Exception ignored) {
                // The table is then reported as part of the database.
            }
        });
        return origins;
    }

    private Set<String> tablesInPlan(String plan) {
        Set<String> found = tablesIn(plan);
        if (tables != null) found.removeIf(name -> !tables.containsKey(name.toLowerCase(Locale.ROOT)));
        return found;
    }

    private static boolean isLens(String table) {
        return table.toLowerCase(Locale.ROOT).startsWith("p_") && table.contains("__");
    }

    /** The tables of the project's own database; those of other databases start with the name of the database. */
    private Set<String> tablesIn(String sql) {
        Set<String> found = new LinkedHashSet<>();
        for (String name : relationsIn(sql)) {
            if (attached.stream().noneMatch(other -> firstPart(name).equalsIgnoreCase(other.name) && name.indexOf('.') > 0)) found.add(lastPart(name));
        }
        return found;
    }

    private static Set<String> tablesOf(AttachedDatabases.Attached other, String sql) {
        Set<String> found = new LinkedHashSet<>();
        for (String name : relationsIn(sql)) if (name.indexOf('.') > 0 && firstPart(name).equalsIgnoreCase(other.name)) found.add(lastPart(name));
        return found;
    }

    /** Every table name in SQL. Ontop gives the tables of its own SQL an alias such as V1, also when several follow one FROM. */
    private static Set<String> relationsIn(String sql) {
        String text = sql == null ? "" : TEXT.matcher(sql).replaceAll("''");
        Set<String> found = new LinkedHashSet<>();
        for (Pattern pattern : List.of(READS, ALIASED)) {
            Matcher names = pattern.matcher(text);
            while (names.find()) found.add(names.group(1));
        }
        return found;
    }

    private static String firstPart(String name) {
        Matcher part = Pattern.compile("^(?:\"([^\"]+)\"|`([^`]+)`|([\\w$]+))").matcher(name);
        return !part.find() ? name : part.group(1) != null ? part.group(1) : part.group(2) != null ? part.group(2) : part.group(3);
    }

    private static String lastPart(String name) {
        Matcher part = Pattern.compile("\"([^\"]+)\"|`([^`]+)`|([\\w$]+)").matcher(name);
        String last = name;
        while (part.find()) last = part.group(1) != null ? part.group(1) : part.group(2) != null ? part.group(2) : part.group(3);
        return last;
    }

    /** Whether SQL names this project file in a text value, relative to the project or to the script. */
    private boolean names(String sql, String file, Path folder) {
        Matcher text = TEXT.matcher(sql == null ? "" : sql);
        Path wanted = root.resolve(file).normalize();
        while (text.find()) {
            try {
                Path named = Path.of(text.group(1));
                if (root.resolve(named).normalize().equals(wanted) || folder.resolve(named).normalize().equals(wanted)) return true;
            } catch (java.nio.file.InvalidPathException ignored) {
                // Not a path.
            }
        }
        return false;
    }

    /** Splits a script at the semicolons outside of text values, without its comments. */
    private static List<String> statements(String script) {
        List<String> found = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < script.length(); i++) {
            char c = script.charAt(i);
            if (!quoted && script.startsWith("--", i)) {
                int end = script.indexOf('\n', i);
                i = end < 0 ? script.length() : end - 1;
            } else if (!quoted && script.startsWith("/*", i)) {
                int end = script.indexOf("*/", i + 2);
                i = end < 0 ? script.length() : end + 1;
            } else if (!quoted && c == ';') {
                found.add(current.toString());
                current.setLength(0);
            } else {
                if (c == '\'') quoted = !quoted;
                current.append(c);
            }
        }
        found.add(current.toString());
        return found;
    }
}
