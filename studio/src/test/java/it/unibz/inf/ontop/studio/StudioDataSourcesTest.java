package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import it.unibz.inf.ontop.studio.source.DataSourceRegistry;
import it.unibz.inf.ontop.studio.source.SourceManifestStore;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;
import static org.junit.Assert.*;

public class StudioDataSourcesTest {
    @Rule public final TemporaryFolder temp = new TemporaryFolder();

    @Test
    public void profilesCsvAndJsonlViaDuckDbSummarize() throws Exception {
        Path root = temp.newFolder("project-duckdb").toPath().toRealPath();
        Files.writeString(root.resolve("pump_telemetry.csv"),
                "pump_id,reading_psi,status\n"
                        + "P-17,120.5,OK\n"
                        + "P-17,118.0,OK\n"
                        + "P-18,,WARN\n"
                        + "P-19,125.0,OK\n");
        Files.writeString(root.resolve("events.jsonl"),
                "{\"id\":\"e1\",\"severity\":\"high\"}\n"
                        + "{\"id\":\"e2\",\"severity\":\"low\"}\n");

        DataSourceRegistry registry = DataSourceRegistry.createDefault(temp.newFolder("app-data").toPath());
        var listed = registry.handleCommand(root, JSON.createObjectNode().put("operation", "list"));
        assertTrue(listed.path("ok").asBoolean());
        assertEquals(2, listed.path("counts").path("structured-file").asInt());

        String csvId = "";
        for (JsonNode src : listed.path("sources")) {
            if ("pump_telemetry.csv".equals(src.path("config").path("path").asText())) {
                csvId = src.path("id").asText();
            }
        }
        assertFalse(csvId.isEmpty());

        var probe = registry.handleCommand(root, JSON.createObjectNode().put("operation", "probe").put("sourceId", csvId));
        assertTrue(probe.path("ok").asBoolean());
        assertTrue(probe.path("pushdownCapable").asBoolean());
        assertEquals(4, probe.path("metrics").path("rowCount").asInt());
        assertEquals(3, probe.path("metrics").path("columnCount").asInt());

        var catalog = registry.handleCommand(root, JSON.createObjectNode().put("operation", "catalog").put("sourceId", csvId));
        assertTrue(catalog.path("ok").asBoolean());
        assertEquals(3, catalog.path("items").size());
        JsonNode readingCol = null;
        for (JsonNode item : catalog.path("items")) {
            if ("reading_psi".equals(item.path("columnName").asText())) readingCol = item;
        }
        assertNotNull(readingCol);
        assertEquals(4, readingCol.path("count").asInt());
        assertEquals(25.0, readingCol.path("nullPercentage").asDouble(), 0.5);
        assertEquals(3, readingCol.path("approxUnique").asInt());

        var sample = registry.handleCommand(root, JSON.createObjectNode().put("operation", "sample")
                .put("sourceId", csvId).put("limit", 2));
        assertTrue(sample.path("ok").asBoolean());
        assertEquals(4, sample.path("totalRows").asInt());
        assertTrue(sample.path("truncated").asBoolean());
        assertEquals(2, sample.path("rows").size());
        assertEquals(3, sample.path("quality").size());
    }

    @Test
    public void inspectsLocalTurtleAndBundledPdfAndDocx() throws Exception {
        Path root = temp.newFolder("project-docs").toPath().toRealPath();
        for (String name : new String[]{"equipment.facts.ttl", "Site installation.pdf", "Service handover.docx"}) {
            try (var in = StudioDataSourcesTest.class.getResourceAsStream("/dyontop/studio/maintenance/" + name)) {
                assertNotNull("Missing bundled sample resource: " + name, in);
                Files.copy(in, root.resolve(name));
            }
        }
        Files.writeString(root.resolve("notes.md"), "# Inspection\nCheck pressure gauge.\n\nRecord serial.\n");

        DataSourceRegistry registry = DataSourceRegistry.createDefault(temp.newFolder("app-data-2").toPath());
        var listed = registry.handleCommand(root, JSON.createObjectNode().put("operation", "list"));
        assertEquals(1, listed.path("counts").path("kg-source").asInt());
        assertEquals(3, listed.path("counts").path("unstructured-doc").asInt());

        String ttlId = findIdByPath(listed, "equipment.facts.ttl");
        String pdfId = findIdByPath(listed, "Site installation.pdf");
        String docxId = findIdByPath(listed, "Service handover.docx");

        var ttlCatalog = registry.handleCommand(root, JSON.createObjectNode().put("operation", "catalog").put("sourceId", ttlId));
        assertTrue(ttlCatalog.path("ok").asBoolean());
        assertTrue(ttlCatalog.path("metrics").path("tripleCount").asInt() >= 4);

        var pdfCatalog = registry.handleCommand(root, JSON.createObjectNode().put("operation", "catalog").put("sourceId", pdfId));
        assertTrue(pdfCatalog.path("ok").asBoolean());
        assertTrue(pdfCatalog.path("metrics").path("sha256").asText().matches("[0-9a-f]{64}"));
        assertEquals("Page 1", pdfCatalog.path("items").get(0).path("location").asText());

        var docxCatalog = registry.handleCommand(root, JSON.createObjectNode().put("operation", "catalog").put("sourceId", docxId));
        assertTrue(docxCatalog.path("ok").asBoolean());
        assertTrue(docxCatalog.toString().contains("Table 1, row 2"));
    }

    @Test
    public void probesLocalDuckDbRelationalTableWithPrimaryKey() throws Exception {
        Path root = temp.newFolder("project-vkg").toPath().toRealPath();
        Path dbFile = root.resolve("orders.duckdb");
        try (Connection conn = DriverManager.getConnection("jdbc:duckdb:" + dbFile);
             Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE equipment (id VARCHAR PRIMARY KEY, label VARCHAR)");
            st.execute("INSERT INTO equipment VALUES ('p17', 'Pump P-17'), ('c3', 'Cooling Unit C-3')");
        }
        DataSourceRegistry registry = DataSourceRegistry.createDefault(temp.newFolder("app-data-3").toPath());
        var listed = registry.handleCommand(root, JSON.createObjectNode().put("operation", "list"));
        String dbId = findIdByPath(listed, "orders.duckdb");
        assertFalse(dbId.isEmpty());

        var catalog = registry.handleCommand(root, JSON.createObjectNode().put("operation", "catalog").put("sourceId", dbId));
        assertTrue(catalog.path("ok").asBoolean());
        assertEquals(1, catalog.path("items").size());
        assertEquals("id", catalog.path("items").get(0).path("primaryKey").get(0).asText());

        var sample = registry.handleCommand(root, JSON.createObjectNode().put("operation", "sample")
                .put("sourceId", dbId).put("table", "equipment").put("limit", 5));
        assertTrue(sample.path("ok").asBoolean());

        // Another process may be reading the same file, so nothing here may take the write lock.
        var settings = new java.util.Properties();
        settings.setProperty("jdbc.url", "jdbc:duckdb:" + dbFile);
        try (Connection reader = StudioSourceSupport.openJdbcConnection(temp.newFolder("app-data-reader").toPath(), settings);
             Statement st = reader.createStatement()) {
            assertThrows(java.sql.SQLException.class, () -> st.execute("DELETE FROM equipment"));
        }
        assertEquals(2, sample.path("rows").size());
    }

    @Test
    public void rejectsPlaintextSecretsAndSymlinkEscapesAndGuardsRevisions() throws Exception {
        Path root = temp.newFolder("project-sec").toPath().toRealPath();
        Path outside = temp.newFolder("outside-sec").toPath().toRealPath();
        Files.writeString(outside.resolve("secret.csv"), "a,b\n1,2\n");
        Files.createSymbolicLink(root.resolve("escape.csv"), outside.resolve("secret.csv"));

        DataSourceRegistry registry = DataSourceRegistry.createDefault(temp.newFolder("app-data-4").toPath());

        var badSecret = JSON.createObjectNode().put("operation", "save").put("revision", "");
        var badManifest = badSecret.putObject("manifest").put("schemaVersion", 1);
        var badSrc = badManifest.putArray("sources").addObject()
                .put("id", "bad-pg").put("label", "Bad PG").put("category", "vkg-jdbc").put("adapter", "jdbc");
        badSrc.putObject("config").put("jdbcUrl", "jdbc:postgresql://localhost:5432/db").put("password", "hunter2");
        assertThrows(IllegalArgumentException.class, () -> registry.handleCommand(root, badSecret));

        var badUrl = JSON.createObjectNode().put("operation", "save").put("revision", "");
        var badUrlManifest = badUrl.putObject("manifest").put("schemaVersion", 1);
        badUrlManifest.putArray("sources").addObject()
                .put("id", "bad-url").put("label", "Bad URL").put("category", "vkg-jdbc").put("adapter", "jdbc")
                .putObject("config").put("jdbcUrl", "jdbc:postgresql://user:pass@localhost:5432/db");
        assertThrows(IllegalArgumentException.class, () -> registry.handleCommand(root, badUrl));

        var badLink = JSON.createObjectNode().put("operation", "save").put("revision", "");
        var badLinkManifest = badLink.putObject("manifest").put("schemaVersion", 1);
        badLinkManifest.putArray("sources").addObject()
                .put("id", "bad-link").put("label", "Escape").put("category", "structured-file").put("adapter", "duckdb-file")
                .putObject("config").put("path", "escape.csv").put("format", "csv");
        assertThrows(IllegalArgumentException.class, () -> registry.handleCommand(root, badLink));

        Files.writeString(root.resolve("ok.csv"), "id,name\n1,Pump\n");
        var good = JSON.createObjectNode().put("operation", "save").put("revision", "");
        var goodManifest = good.putObject("manifest").put("schemaVersion", 1);
        var srcObj = goodManifest.putArray("sources").addObject()
                .put("id", "ok-csv").put("label", "OK CSV").put("description", " Pumps on site.\nOne row is one pump. ").put("category", "structured-file").put("adapter", "duckdb-file");
        srcObj.putObject("config").put("path", "ok.csv").put("format", "csv");
        srcObj.putObject("secretRef").put("kind", "session").put("alias", "ok-alias");
        var saved = registry.handleCommand(root, good);
        assertTrue(saved.path("ok").asBoolean());
        assertTrue(Files.exists(root.resolve(SourceManifestStore.MANIFEST)));
        String description = "Pumps on site.\nOne row is one pump.";
        assertEquals(description, saved.path("sources").path(0).path("description").asText());
        assertEquals(description, JSON.readTree(root.resolve(SourceManifestStore.MANIFEST).toFile())
                .path("sources").path(0).path("description").asText());
        assertFalse(Files.exists(root.resolve(StudioProjectOntology.MANIFEST)));
        // Stale revision must fail.
        assertThrows(java.io.IOException.class, () -> registry.handleCommand(root, good));
    }

    @Test
    public void listsEachDataSourceOnceAndLeavesOutTheProjectsOwnFiles() throws Exception {
        Path root = temp.newFolder("project-own-files").toPath().toRealPath();
        Files.createDirectories(root.resolve("ontology"));
        Files.createDirectories(root.resolve("data"));
        Files.createDirectories(root.resolve(".runtime"));
        try (Connection conn = DriverManager.getConnection("jdbc:duckdb:" + root.resolve("data/school.duckdb"));
             Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE course (id VARCHAR PRIMARY KEY)");
        }
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"ontology/model.ttl\","
                + "\"jdbc\":\"ontology/database.properties\",\"facts\":\"ontology/facts.nq\",\"functions\":\"ontology/functions.json\"}}");
        Files.writeString(root.resolve("ontology/model.ttl"),
                "<https://example.org/Course> a <http://www.w3.org/2002/07/owl#Class> .\n");
        Files.writeString(root.resolve("ontology/facts.nq"),
                "<https://example.org/c1> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://example.org/Course> .\n");
        Files.writeString(root.resolve("ontology/functions.json"), "{\"functions\":[]}");
        Files.writeString(root.resolve("ontology/database.properties"),
                "jdbc.url=jdbc:duckdb:../data/school.duckdb\njdbc.driver=org.duckdb.DuckDBDriver\n");
        Files.writeString(root.resolve("README.md"), "# Project\n");
        Files.writeString(root.resolve("data/README.md"), "# Data\n");
        Files.writeString(root.resolve("data/courses.csv"), "id\nc1\n");
        Files.writeString(root.resolve(".runtime/leftover.csv"), "id\n1\n");

        DataSourceRegistry registry = DataSourceRegistry.createDefault(temp.newFolder("app-data-own").toPath());
        var expected = java.util.Set.of("auto-vkg-primary", "ontology/facts.nq", "data/courses.csv");
        var listed = registry.handleCommand(root, JSON.createObjectNode().put("operation", "list"));
        assertEquals(expected, shownSources(listed));

        // An agent may have registered every generated entry before; they still do not count as data.
        var all = JSON.createObjectNode().put("operation", "save").put("revision", "");
        var sources = all.putObject("manifest").put("schemaVersion", 1).putArray("sources");
        for (var source : SourceManifestStore.listMerged(root, JSON)) sources.add(source.toManifestJson(JSON));
        assertTrue(sources.size() > expected.size());
        assertEquals(expected, shownSources(registry.handleCommand(root, all)));
    }

    @Test
    public void followsEachSourceToTheClassesItFills() throws Exception {
        Path root = temp.newFolder("project-usage").toPath().toRealPath();
        Files.createDirectories(root.resolve("data"));
        Files.createDirectories(root.resolve(".dyontop/pipelines"));
        try (Connection conn = DriverManager.getConnection("jdbc:duckdb:" + root.resolve("data/school.duckdb"));
             Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE course (id VARCHAR PRIMARY KEY)");
            st.execute("CREATE TABLE room (id VARCHAR PRIMARY KEY)");
        }
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"model.ttl\","
                + "\"mapping\":\"read.obda\",\"jdbc\":\"database.properties\",\"facts\":\"facts.nq\"}}");
        Files.writeString(root.resolve("model.ttl"), "@prefix : <https://example.org/> . @prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
                + "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n:Course a owl:Class ; rdfs:label \"课程\"@zh . :School a owl:Class .\n");
        Files.writeString(root.resolve("database.properties"),
                "jdbc.url=jdbc:duckdb:data/school.duckdb\njdbc.driver=org.duckdb.DuckDBDriver\n");
        Files.writeString(root.resolve("read.obda"), "[PrefixDeclaration]\n:\t\thttps://example.org/\n\n[MappingDeclaration] @collection [[\n"
                + "mappingId\tcourses\ntarget\t\t:course/{id} a :Course .\nsource\t\tSELECT id FROM \"main\".\"course\"\n]]\n");
        Files.writeString(root.resolve("load.sql"), "-- FROM read_csv('data/unused.csv')\nINSERT INTO course SELECT id FROM read_csv('data/courses.csv');\n"
                + "INSERT INTO room SELECT id FROM read_csv('data/rooms.csv');\nINSERT INTO teacher SELECT 1 FROM read_csv('data/teachers.csv');\n");
        for (String name : new String[]{"courses", "rooms", "teachers", "unused"}) Files.writeString(root.resolve("data/" + name + ".csv"), "id\n1\n");
        Files.writeString(root.resolve("data/school.ttl"), "<https://example.org/s1> a <https://example.org/School> ; <https://example.org/name> \"S\" .\n");
        Files.writeString(root.resolve("data/guide.txt"), "There are 22 courses.\n");
        Files.writeString(root.resolve("data/draft.csv"), "id\n1\n");
        Files.writeString(root.resolve("facts.nq"),
                "<https://example.org/s1> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://example.org/School> .\n"
                        + "<https://example.org/claim> <http://www.w3.org/ns/prov#wasDerivedFrom> <https://example.org/line1> .\n"
                        + "<https://example.org/line1> <http://purl.org/dc/terms/identifier> \"data/guide.txt#L1\" .\n");
        DataSourceRegistry registry = DataSourceRegistry.createDefault(temp.newFolder("app-data-usage").toPath());
        var listed = registry.handleCommand(root, JSON.createObjectNode().put("operation", "list"));
        Files.writeString(root.resolve(".dyontop/pipelines/clean.pipeline.draft.json"), "{\"schemaVersion\":1,\"id\":\"clean\",\"name\":\"Clean\","
                + "\"nodes\":[{\"id\":\"src\",\"kind\":\"source\",\"track\":\"sql-relation\",\"label\":\"Draft\",\"config\":{\"sourceId\":\""
                + findIdByPath(listed, "data/draft.csv") + "\"}},{\"id\":\"rule\",\"kind\":\"rule-transform\",\"track\":\"sql-relation\",\"label\":\"Keep all\","
                + "\"config\":{\"operator\":\"project-filter\"}},{\"id\":\"out\",\"kind\":\"ontology-output\",\"track\":\"sql-relation\",\"label\":\"Courses\","
                + "\"config\":{\"track\":\"vkg-lenses\",\"targetClassIri\":\"https://example.org/Course\",\"iriTemplate\":\"https://example.org/course/{id}\"}}],"
                + "\"edges\":[{\"source\":\"src\",\"target\":\"rule\",\"track\":\"sql-relation\"},{\"source\":\"rule\",\"target\":\"out\",\"track\":\"sql-relation\"}]}");

        var usage = registry.handleCommand(root, JSON.createObjectNode().put("operation", "usage")).path("sources");
        assertUsage(usage.path("auto-vkg-primary"), "active", "database", "");
        assertEquals("[\"room\"]", usage.path("auto-vkg-primary").path("unmappedTables").toString());
        var courses = usage.path(findIdByPath(listed, "data/courses.csv"));
        // The file was written after the database, so the database may hold older rows.
        assertUsage(courses, "active", "load", "file-newer");
        assertEquals("[\"load.sql\",\"course\",\"\"]", JSON.valueToTree(courses.path("paths").path(0).path("steps").findValuesAsText("label")).toString());
        assertEquals("课程", courses.path("paths").path(0).path("classes").path(0).path("label").asText());
        assertUsage(usage.path(findIdByPath(listed, "data/rooms.csv")), "pending", "load", "not-mapped");
        assertUsage(usage.path(findIdByPath(listed, "data/teachers.csv")), "pending", "load", "not-loaded");
        assertEquals("unused", usage.path(findIdByPath(listed, "data/unused.csv")).path("state").asText());
        var graph = usage.path(findIdByPath(listed, "data/school.ttl"));
        assertUsage(graph, "active", "copied", "");
        assertEquals(1, graph.path("paths").path(0).path("facts").asInt());
        assertEquals(2, graph.path("paths").path(0).path("total").asInt());
        assertUsage(usage.path(findIdByPath(listed, "data/guide.txt")), "active", "cited", "");
        assertUsage(usage.path(findIdByPath(listed, "facts.nq")), "active", "facts", "");
        assertUsage(usage.path(findIdByPath(listed, "data/draft.csv")), "pending", "pipeline", "pipeline-draft");
    }

    private static void assertUsage(JsonNode source, String state, String kind, String note) {
        assertEquals(source.toString(), state, source.path("state").asText());
        assertEquals(source.toString(), 1, source.path("paths").size());
        assertEquals(source.toString(), kind, source.path("paths").path(0).path("kind").asText());
        assertEquals(source.toString(), note, source.path("paths").path(0).path("note").asText());
    }

    private static java.util.Set<String> shownSources(JsonNode listed) {
        var shown = new java.util.TreeSet<String>();
        for (JsonNode source : listed.path("sources")) {
            assertTrue(shown.add("auto-vkg-primary".equals(source.path("id").asText())
                    ? "auto-vkg-primary" : source.path("config").path("path").asText()));
        }
        return shown;
    }

    @Test
    public void loadsOntopLensesJsonThroughStudioQueryAndProjectOntology() throws Exception {
        Path root = temp.newFolder("project-lenses").toPath().toRealPath();
        Path dbFile = root.resolve("sensors.duckdb");
        try (Connection conn = DriverManager.getConnection("jdbc:duckdb:" + dbFile);
             Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE raw_pumps (id VARCHAR PRIMARY KEY, title VARCHAR, active BOOLEAN)");
            st.execute("INSERT INTO raw_pumps VALUES ('p17', 'Pump P-17', true), ('p18', 'Pump P-18', false)");
        }
        Files.writeString(root.resolve("model.ttl"),
                "@prefix ex: <https://example.org/lens/> .\n"
                        + "@prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
                        + "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n"
                        + "ex:ActivePump a owl:Class .\n");
        Files.writeString(root.resolve("lenses.json"),
                "{\n"
                        + "  \"relations\": [\n"
                        + "    {\n"
                        + "      \"name\": [\"active_pumps\"],\n"
                        + "      \"baseRelation\": [\"raw_pumps\"],\n"
                        + "      \"columns\": { \"added\": [], \"hidden\": [] },\n"
                        + "      \"filterExpression\": \"active = true\",\n"
                        + "      \"type\": \"BasicLens\"\n"
                        + "    }\n"
                        + "  ]\n"
                        + "}\n");
        Files.writeString(root.resolve("read.obda"),
                "[PrefixDeclaration]\n"
                        + "ex: https://example.org/lens/\n"
                        + "rdfs: http://www.w3.org/2000/01/rdf-schema#\n\n"
                        + "[MappingDeclaration] @collection [[\n"
                        + "mappingId active-pumps\n"
                        + "target ex:pump/{id} a ex:ActivePump ; rdfs:label {title} .\n"
                        + "source SELECT id, title FROM active_pumps\n"
                        + "]]\n");
        Files.writeString(root.resolve("db.properties"),
                "jdbc.url=jdbc:duckdb:sensors.duckdb\njdbc.driver=org.duckdb.DuckDBDriver\n");

        var cfg = JSON.createObjectNode().put("schemaVersion", 1);
        cfg.putObject("files")
                .put("ontology", "model.ttl")
                .put("lenses", "lenses.json")
                .put("mapping", "read.obda")
                .put("jdbc", "db.properties");
        StudioProjectOntology.command(root, JSON.createObjectNode().put("operation", "save").put("revision", "").set("config", cfg));
        var draft = StudioProjectOntology.open(root).draft();
        assertTrue(draft.path("documents").has("lenses"));

        try (var query = new StudioQuery(new StudioDrivers(temp.newFolder("drivers").toPath()))) {
            var q = draft.deepCopy().put("mode", "query");
            q.withObjectProperty("documents").put("query",
                    "SELECT ?s ?label WHERE { ?s a <https://example.org/lens/ActivePump> ; <http://www.w3.org/2000/01/rdf-schema#label> ?label }");
            var res = query.run(q, new StudioRun(e -> {}), null);
            assertTrue(res.toString(), res.path("ok").asBoolean());
            assertEquals(1, res.path("rows").size());
            assertEquals("Pump P-17", res.path("rows").get(0).get(1).path("value").asText());
        }
    }

    private static String findIdByPath(JsonNode listResult, String relPath) {
        for (JsonNode src : listResult.path("sources")) {
            if (relPath.equals(src.path("config").path("path").asText())) {
                return src.path("id").asText();
            }
        }
        return "";
    }
}
