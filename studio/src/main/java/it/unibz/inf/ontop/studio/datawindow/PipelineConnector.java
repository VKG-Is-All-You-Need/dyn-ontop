package it.unibz.inf.ontop.studio.datawindow;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.studio.StudioSourceSupport;
import it.unibz.inf.ontop.studio.modeler.ModelerDraftService;
import it.unibz.inf.ontop.studio.modeler.ObdaDocumentCodec;
import it.unibz.inf.ontop.studio.pipeline.OntopLensesCompilerVisitor;
import it.unibz.inf.ontop.studio.pipeline.PipelineSpec;
import it.unibz.inf.ontop.studio.source.SourceDescriptor;
import it.unibz.inf.ontop.studio.source.SourceKind;
import it.unibz.inf.ontop.studio.source.SourceManifestStore;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Brings the output of a table pipeline into the ontology. The rows a pipeline starts from are copied into the project's
 * own DuckDB file, its rules stay a lens over them, and the mapping that reads the lens is staged for the user to publish.
 * Database servers are never written to.
 */
final class PipelineConnector {
    static final String NEW_DATABASE = "data/project.duckdb";
    private static final int MAX_CHECKED_ROWS = 50_000;
    private static final int LOCK_ATTEMPTS = 12;
    private static final String DUCKDB = "jdbc:duckdb:";
    /** A mapping writes plain text without a datatype, and it is read back as any literal. */
    private static final Pattern PLAIN_TEXT = Pattern.compile("^http://www\\.w3\\.org/(2001/XMLSchema#string|2000/01/rdf-schema#Literal)$");

    /** The pipeline cannot be connected in this project; nothing has been changed. */
    static final class NotConnected extends Exception {
        final String reason;

        NotConnected(String reason, String detail) {
            super(detail);
            this.reason = reason;
        }
    }

    private static final class Import {
        final String table;
        final SourceDescriptor source;
        final Set<Long> heldBack = new LinkedHashSet<>();
        long rows;

        Import(String table, SourceDescriptor source) {
            this.table = table;
            this.source = source;
        }
    }

    private final Path root;
    private final PipelineSpec spec;
    private final OverrideStore.LoadedOverrides overrides;
    private final Path dataDir;
    private final ObjectMapper mapper;
    private final ObjectNode project;
    private final JsonNode files;
    private final Map<String, Import> imports = new LinkedHashMap<>();
    private final Map<String, List<String>> relations = new LinkedHashMap<>();
    private final List<PipelineSpec.PipelineNode> outputs = new ArrayList<>();
    private Path database;
    private boolean newDatabase;
    OntopLensesCompilerVisitor.CompileResult compiled;

    private PipelineConnector(Path root, PipelineSpec spec, OverrideStore.LoadedOverrides overrides,
                              Path dataDir, ObjectMapper mapper) throws Exception {
        this.root = root;
        this.spec = spec;
        this.overrides = overrides;
        this.dataDir = dataDir;
        this.mapper = mapper;
        this.project = StudioSourceSupport.readProjectOntologyDraft(root);
        this.files = StudioSourceSupport.readProjectOntologyStatus(root).path("config").path("files");
    }

    /** Checks everything that can be checked without changing the project. Returns null for a pipeline without tables. */
    static PipelineConnector prepare(Path root, PipelineSpec spec, OverrideStore.LoadedOverrides overrides,
                                     Path dataDir, ObjectMapper mapper) throws Exception {
        var connector = new PipelineConnector(root, spec, overrides, dataDir, mapper);
        for (PipelineSpec.PipelineNode node : spec.nodes) {
            if ("sql-relation".equals(node.track) && "ontology-output".equals(node.kind)
                    && !node.config.path("targetClassIri").asText("").isBlank()
                    && !node.config.path("iriTemplate").asText("").isBlank()) connector.outputs.add(node);
        }
        boolean tables = spec.nodes.stream().anyMatch(node -> "sql-relation".equals(node.track));
        if (!tables) return null;
        if (connector.outputs.isEmpty()) {
            throw new NotConnected("no-output", "Choose a class and an identifier template on the output step.");
        }
        if (!connector.files.hasNonNull("ontology")) {
            throw new NotConnected("no-ontology", "This project has no ontology file to connect the data to.");
        }
        if ("r2rml".equals(connector.project.path("format").asText())) {
            throw new NotConnected("r2rml", "The project mapping uses R2RML, which cannot be extended automatically.");
        }
        connector.findDatabase();
        connector.findSources();
        connector.compiled = OntopLensesCompilerVisitor.compile(
                spec, connector.relations, OverrideStore.toCompilerRows(overrides), mapper);
        return connector;
    }

    private void findDatabase() throws Exception {
        Properties settings = StudioSourceSupport.parseJdbcProperties(project.path("documents").path("jdbc").asText(""));
        String url = settings.getProperty("jdbc.url", "").strip();
        if (!url.isEmpty() && !url.startsWith(DUCKDB)) {
            throw new NotConnected("database-server", "The project reads from a database server, which Studio does not write to.");
        }
        String file = url.isEmpty() ? "" : url.substring(DUCKDB.length()).replaceFirst("[?;].*$", "");
        if (file.isBlank() || file.startsWith(":")) {
            if (!settings.getProperty("jdbc.initScript", "").isBlank()) {
                throw new NotConnected("database-script", "The project database is rebuilt from a script each time it is opened.");
            }
            database = StudioSourceSupport.projectLocalFile(root, NEW_DATABASE);
            newDatabase = true;
            return;
        }
        Path path = root.resolve(file).normalize();
        if (!path.startsWith(root)) {
            throw new NotConnected("database-outside", "The project database is a file outside of this project.");
        }
        database = StudioSourceSupport.projectLocalFile(root, root.relativize(path).toString());
    }

    private void findSources() throws Exception {
        Map<String, SourceDescriptor> known = new LinkedHashMap<>();
        for (SourceDescriptor source : SourceManifestStore.listMerged(root, mapper)) known.put(source.id(), source);
        for (String id : upstreamSources()) {
            PipelineSpec.PipelineNode node = spec.nodeById(id);
            SourceDescriptor source = known.get(node.config.path("sourceId").asText("").trim());
            if (source == null) throw new NotConnected("no-source", "Choose the data for the step \"" + node.label + "\".");
            String table = node.config.path("table").asText("").trim();
            if (source.kind() == SourceKind.DUCKDB_STRUCTURED) {
                String name = "pipeline_" + PipelineSpec.sqlSafeIdentifierPart(spec.id) + "_" + PipelineSpec.sqlSafeIdentifierPart(id);
                imports.put(id, new Import(name, source));
                relations.put(id, List.of(name));
            } else if (source.kind() == SourceKind.VKG_RELATIONAL && !newDatabase && !table.isEmpty()
                    && (DUCKDB + database).equals(SourceManifestStore.databaseKey(root, source.config().path("jdbcUrl").asText("")))) {
                relations.put(id, List.of(table.split("\\.")));
            } else {
                throw new NotConnected("other-database", "The step \"" + node.label + "\" does not read a file or a table of the project database.");
            }
        }
    }

    private Set<String> upstreamSources() {
        Set<String> seen = new LinkedHashSet<>();
        List<PipelineSpec.PipelineNode> queue = new ArrayList<>(outputs);
        for (int i = 0; i < queue.size(); i++) {
            for (PipelineSpec.PipelineNode input : spec.incomingNodes(queue.get(i).id)) {
                if ("sql-relation".equals(input.track) && seen.add(input.id)) queue.add(input);
            }
        }
        seen.removeIf(id -> !"source".equals(spec.nodeById(id).kind));
        return seen;
    }

    /** Copies the rows that pass every check into the project database, replacing only tables made by this pipeline. */
    void loadTables() throws Exception {
        if (imports.isEmpty()) return;
        Path folder = Files.createTempDirectory("dyontop-dw-");
        try {
            Path staged = folder.resolve("staged.duckdb");
            Class.forName("org.duckdb.DuckDBDriver");
            try (Connection connection = DriverManager.getConnection(DUCKDB + staged)) {
                stage(connection);
            }
            Files.createDirectories(database.getParent());
            try (Connection connection = openForWriting(); Statement sql = connection.createStatement()) {
                sql.execute("ATTACH '" + staged.toString().replace("'", "''") + "' AS incoming (READ_ONLY)");
                connection.setAutoCommit(false);
                try {
                    for (Map.Entry<String, Import> entry : imports.entrySet()) replaceTable(sql, entry.getKey(), entry.getValue());
                    connection.commit();
                } catch (Exception e) {
                    connection.rollback();
                    throw e;
                }
            }
        } finally {
            SemanticDataWindowSession.deleteRecursively(folder);
        }
    }

    private void stage(Connection connection) throws Exception {
        Map<String, SourceDescriptor> sources = new LinkedHashMap<>();
        Map<String, List<String>> names = new LinkedHashMap<>();
        imports.forEach((id, item) -> {
            sources.put(id, item.source);
            names.put(id, List.of(item.table));
        });
        ArrayNode warnings = mapper.createArrayNode();
        Set<String> read = SemanticDataWindowSession.materializeBaseTables(
                connection, root, dataDir, sources, names, warnings, mapper.createObjectNode());
        if (!read.containsAll(imports.keySet())) {
            throw new NotConnected("unreadable", warnings.path(0).asText("The data could not be read."));
        }
        try (Statement sql = connection.createStatement()) {
            for (Import item : imports.values()) item.rows = count(sql, "SELECT count(*) FROM " + quoted(item.table));
            for (PipelineSpec.PipelineNode output : outputs) {
                PipelineSpec.PipelineNode source = SemanticDataWindowSession.findUpstreamSource(spec, output);
                Import item = source == null ? null : imports.get(source.id);
                if (item == null || !hasChecks(output)) continue;
                if (item.rows > MAX_CHECKED_ROWS) {
                    throw new NotConnected("too-many-rows", item.rows + " rows; up to " + MAX_CHECKED_ROWS + " can be checked.");
                }
                String failure = SemanticDataWindowSession.rowsWithProblems(
                        connection, spec, output, names, read, overrides, (int) item.rows + 1, root, mapper, item.heldBack);
                if (!failure.isEmpty()) throw new NotConnected("rule-failed", failure);
            }
            for (Import item : imports.values()) {
                sql.execute("CREATE TABLE " + quoted(item.table + "__held") + " (id BIGINT)");
                try (var insert = connection.prepareStatement("INSERT INTO " + quoted(item.table + "__held") + " VALUES (?)")) {
                    for (Long row : item.heldBack) {
                        insert.setLong(1, row);
                        insert.addBatch();
                    }
                    if (!item.heldBack.isEmpty()) insert.executeBatch();
                }
            }
            checkIdentifiers(sql);
        }
    }

    private boolean hasChecks(PipelineSpec.PipelineNode output) {
        if (overrides != null && !overrides.byAnchor.isEmpty()) return true;
        List<PipelineSpec.PipelineNode> queue = new ArrayList<>(List.of(output));
        for (int i = 0; i < queue.size(); i++) {
            JsonNode config = queue.get(i).config;
            if (config.path("nonNullColumns").size() > 0 || config.path("shaclRules").size() > 0
                    || !config.path("shaclShapesFile").asText("").isBlank()) return true;
            for (PipelineSpec.PipelineNode input : spec.incomingNodes(queue.get(i).id)) {
                if (!queue.contains(input)) queue.add(input);
            }
        }
        return false;
    }

    /** A rule promises that its key columns identify a row. Queries would silently drop rows if they did not. */
    private void checkIdentifiers(Statement sql) throws Exception {
        for (PipelineSpec.PipelineNode node : spec.nodes) {
            if (!"rule-transform".equals(node.kind) || !"project-filter".equals(node.config.path("operator").asText("project-filter"))) continue;
            List<PipelineSpec.PipelineNode> inputs = spec.incomingNodes(node.id);
            Import item = inputs.size() == 1 ? imports.get(inputs.get(0).id) : null;
            List<String> keys = new ArrayList<>();
            node.config.path("keyColumns").forEach(key -> keys.add(quoted(key.asText())));
            if (item == null || keys.isEmpty()) continue;
            String filter = node.config.path("filterExpression").asText("").trim();
            long repeated;
            try {
                repeated = count(sql, "SELECT count(*) FROM (SELECT 1 FROM " + quoted(item.table) + " WHERE rowid NOT IN (SELECT id FROM "
                        + quoted(item.table + "__held") + ")" + (filter.isEmpty() ? "" : " AND (" + filter + ")")
                        + " GROUP BY " + String.join(", ", keys) + " HAVING count(*) > 1)");
            } catch (SQLException computed) {
                continue; // A key column that the rule itself computes.
            }
            if (repeated > 0) {
                throw new NotConnected("duplicate-keys", String.join(", ", keys).replace("\"", "") + ": " + repeated);
            }
        }
    }

    /** Pages that are open read this file now and then; wait for them instead of failing. */
    private Connection openForWriting() throws Exception {
        for (int attempt = 1; ; attempt++) {
            try {
                return DriverManager.getConnection(DUCKDB + database);
            } catch (SQLException e) {
                boolean busy = String.valueOf(e.getMessage()).contains("lock");
                if (!busy) throw e;
                if (attempt == LOCK_ATTEMPTS) throw new NotConnected("database-busy", "Another program is using the project database.");
                Thread.sleep(500);
            }
        }
    }

    private void replaceTable(Statement sql, String node, Import item) throws Exception {
        try (ResultSet known = sql.executeQuery("SELECT comment FROM duckdb_tables() WHERE database_name = current_database()"
                + " AND schema_name = 'main' AND table_name = '" + item.table + "'"
                + " UNION ALL SELECT NULL FROM duckdb_views() WHERE database_name = current_database()"
                + " AND schema_name = 'main' AND view_name = '" + item.table + "'")) {
            if (known.next() && !spec.id.equals(origin(known.getString(1)).path("pipeline").asText())) {
                throw new NotConnected("table-taken", item.table);
            }
        }
        sql.execute("DROP TABLE IF EXISTS main." + quoted(item.table));
        sql.execute("CREATE TABLE main." + quoted(item.table) + " AS SELECT * FROM incoming.main." + quoted(item.table)
                + " WHERE rowid NOT IN (SELECT id FROM incoming.main." + quoted(item.table + "__held") + ")");
        String path = item.source.config().path("path").asText("");
        ObjectNode comment = mapper.createObjectNode().put("pipeline", spec.id).put("node", node)
                .put("digest", spec.semanticDigest(mapper)).put("file", path).put("version", SourceManifestStore.fileVersion(root, path));
        sql.execute("COMMENT ON TABLE main." + quoted(item.table) + " IS '" + mapper.writeValueAsString(comment).replace("'", "''") + "'");
    }

    private JsonNode origin(String comment) {
        try {
            return comment == null ? mapper.createObjectNode() : mapper.readTree(comment);
        } catch (Exception e) {
            return mapper.createObjectNode();
        }
    }

    /** Points the project at the new database file, keeping every other connection setting. */
    void useDatabase() throws Exception {
        if (!newDatabase || imports.isEmpty()) return;
        String settingsPath = files.path("jdbc").asText("database.properties");
        Path settings = StudioSourceSupport.projectLocalFile(root, settingsPath);
        String current = Files.isRegularFile(settings)
                ? new String(StudioSourceSupport.readProjectBytes(settings, 256 * 1024), StandardCharsets.UTF_8) : "";
        StringBuilder next = new StringBuilder("jdbc.url=" + DUCKDB
                + settings.getParent().relativize(database).toString().replace('\\', '/') + "\njdbc.driver=org.duckdb.DuckDBDriver\n");
        for (String line : current.split("\\R")) {
            if (!line.isBlank() && !line.strip().matches("jdbc\\.(url|driver)\\s*[=:].*")) next.append(line).append('\n');
        }
        StudioSourceSupport.saveProjectRoleFile(root, mapper.createObjectNode().put("role", "jdbc").put("path", settingsPath)
                .put("content", next.toString()).put("ignoreFileRevision", true)
                .put("configRevision", StudioSourceSupport.readProjectOntologyStatus(root).path("revision").asText("")));
    }

    /** Stages the mapping, and any class it needs, unless the project already has exactly these. */
    ObjectNode stageMapping() throws Exception {
        String prefix = "p_" + PipelineSpec.sqlSafeIdentifierPart(spec.id) + "__";
        var wanted = ObdaDocumentCodec.parse(compiled.obdaMapping, false).triplesMaps;
        ObjectNode scene = ModelerDraftService.loadScene(root, dataDir);
        Map<String, JsonNode> current = new LinkedHashMap<>();
        for (JsonNode mapping : scene.path("mappings")) {
            if (mapping.path("mappingId").asText().startsWith(prefix)) current.put(mapping.path("mappingId").asText(), mapping);
        }
        Set<String> classes = new HashSet<>();
        scene.path("nodes").forEach(node -> classes.add(node.path("iri").asText()));

        ObjectNode request = mapper.createObjectNode();
        ArrayNode ops = request.putArray("ops");
        for (var mapping : wanted) {
            String type = mapping.classIris.get(0);
            if (classes.add(type)) {
                ops.addObject().put("op", "UPSERT_CLASS").put("iri", type).put("label", StudioSourceSupport.humanizeIri(type));
            }
            JsonNode known = current.remove(mapping.mappingId);
            if (known != null && same(known, mapping)) continue;
            ObjectNode op = ops.addObject().put("op", "UPSERT_MAPPING").put("mappingId", mapping.mappingId)
                    .put("subjectTemplate", mapping.subjectTemplate).put("classIri", type).put("sourceSql", mapping.sourceSql);
            op.set("propertyBindings", mapper.valueToTree(mapping.propertyBindings));
        }
        for (String left : current.keySet()) ops.addObject().put("op", "REMOVE_MAPPING").put("mappingId", left);
        if (!ops.isEmpty()) ModelerDraftService.applyOps(root, request, dataDir);
        boolean waiting = !ops.isEmpty();
        for (JsonNode role : scene.path("modifiedRoles")) waiting |= "mapping".equals(role.asText());
        return mapper.createObjectNode().put("changes", ops.size()).put("waitsForPublish", waiting);
    }

    private boolean same(JsonNode known, ObdaDocumentCodec.ParsedTriplesMap wanted) {
        return known.path("sourceSql").asText().replaceAll("\\s+", " ").equals(wanted.sourceSql.replaceAll("\\s+", " "))
                && known.path("subjectTemplate").asText().equals(wanted.subjectTemplate)
                && known.path("classIris").equals(mapper.valueToTree(wanted.classIris))
                && bindings(known.path("propertyBindings")).equals(bindings(mapper.valueToTree(wanted.propertyBindings)));
    }

    private static Set<String> bindings(JsonNode bindings) {
        Set<String> found = new HashSet<>();
        for (JsonNode binding : bindings) {
            found.add(binding.path("propertyIri").asText() + " " + binding.path("column").asText() + " "
                    + PLAIN_TEXT.matcher(binding.path("datatypeIri").asText()).replaceFirst("") + " "
                    + binding.path("targetIriTemplate").asText());
        }
        return found;
    }

    ObjectNode summary() {
        ObjectNode out = mapper.createObjectNode().put("connected", true)
                .put("database", root.relativize(database).toString().replace('\\', '/')).put("createdDatabase", newDatabase && !imports.isEmpty());
        long rows = 0;
        long held = 0;
        for (Import item : imports.values()) {
            rows += item.rows - item.heldBack.size();
            held += item.heldBack.size();
        }
        out.put("rows", rows).put("heldBack", held);
        ArrayNode tables = out.putArray("tables");
        imports.values().forEach(item -> tables.add(item.table));
        return out;
    }

    /** Keeps the lenses of other pipelines and hand-written ones; only this pipeline's own are replaced. */
    static String mergeLenses(String existing, String pipelineId, JsonNode compiled, ObjectMapper mapper) throws Exception {
        ObjectNode merged = mapper.createObjectNode();
        if (existing != null && !existing.isBlank() && mapper.readTree(existing) instanceof ObjectNode) {
            merged = (ObjectNode) mapper.readTree(existing);
        }
        String prefix = "p_" + PipelineSpec.sqlSafeIdentifierPart(pipelineId) + "__";
        ArrayNode kept = mapper.createArrayNode();
        for (JsonNode lens : merged.path("relations")) {
            JsonNode name = lens.path("name");
            String last = OntopLensesCompilerVisitor.stripQuotes(name.path(name.size() - 1).asText(""));
            if (!last.startsWith(prefix)) kept.add(lens);
        }
        compiled.path("relations").forEach(kept::add);
        merged.set("relations", kept);
        return mapper.writerWithDefaultPrettyPrinter().writeValueAsString(merged) + "\n";
    }

    private static long count(Statement sql, String query) throws SQLException {
        try (ResultSet found = sql.executeQuery(query)) {
            found.next();
            return found.getLong(1);
        }
    }

    private static String quoted(String name) {
        return OntopLensesCompilerVisitor.quoted(name);
    }
}
