package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.studio.datawindow.PipelineCommandHandler;
import it.unibz.inf.ontop.studio.modeler.RelationCatalogResolver;
import it.unibz.inf.ontop.studio.source.AttachedDatabases;
import it.unibz.inf.ontop.studio.source.DataSourceRegistry;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.util.List;
import java.util.Properties;
import java.util.Set;
import java.util.TreeSet;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** One ontology over several databases, each read where it is. */
public class StudioAttachedDatabasesTest {
    private static final String NS = "https://example.org/school#";

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();
    private Path root;
    private Path data;
    private Path elsewhere;

    @Before
    public void createProject() throws Exception {
        root = temp.newFolder("school").toPath().toRealPath();
        data = temp.newFolder("app-data").toPath();
        elsewhere = temp.newFolder("other team").toPath().toRealPath();
        Files.createDirectories(root.resolve("ontology"));
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"ontology/model.ttl\","
                + "\"mapping\":\"ontology/read.obda\",\"jdbc\":\"ontology/database.properties\"}}");
        Files.writeString(root.resolve("ontology/model.ttl"), "@prefix : <" + NS + "> .\n@prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
                + ":Student a owl:Class .\n:name a owl:DatatypeProperty .\n:mark a owl:DatatypeProperty .\n");
        Files.writeString(root.resolve("ontology/database.properties"), "jdbc.url=jdbc:duckdb:\njdbc.driver=org.duckdb.DuckDBDriver\n");
        Files.writeString(root.resolve("ontology/read.obda"), "[PrefixDeclaration]\n:\t\t" + NS + "\n\n[MappingDeclaration] @collection [[\n"
                + "mappingId\tpeople\ntarget\t\t:s/{id} a :Student ; :name {name} .\nsource\t\tSELECT id, name FROM people.main.person\n\n"
                + "mappingId\tmarks\ntarget\t\t:s/{student} :mark {mark} .\nsource\t\tSELECT student, mark FROM exam_marks.main.result\n]]\n");
        Files.writeString(root.resolve("dyontop-sources.json"), "{\"schemaVersion\":1,\"sources\":[" + source("people", "jdbc:duckdb:" + elsewhere.resolve("people.duckdb"), "")
                + "," + source("exam-marks", "jdbc:duckdb:" + elsewhere.resolve("marks.duckdb"), "")
                + "," + source("offline", "jdbc:postgresql://127.0.0.1:1/none", "ann") + "]}");
        sql("people.duckdb", "CREATE TABLE person (id INTEGER PRIMARY KEY, name VARCHAR)", "INSERT INTO person VALUES (1, 'Ann'), (2, 'Bob')");
        sql("marks.duckdb", "CREATE TABLE result (student INTEGER, mark INTEGER)", "INSERT INTO result VALUES (1, 90)");
    }

    @Test
    public void readsDatabasesTogetherAndSeesTheirChanges() throws Exception {
        try (var tools = StudioAgentCliAccess.open(root, data)) {
            assertEquals("The database that is not running is not needed", Set.of("Ann 90"), marks(tools));
            // Their owners can write while this session stays open, and the next query sees it.
            sql("marks.duckdb", "INSERT INTO result VALUES (2, 70)");
            sql("people.duckdb", "UPDATE person SET name = 'Anna' WHERE id = 1");
            assertEquals(Set.of("Anna 90", "Bob 70"), marks(tools));
            // A new column type does not need a restart either.
            sql("marks.duckdb", "CREATE TABLE next AS SELECT student, mark + 0.5 AS mark FROM result", "DROP TABLE result", "ALTER TABLE next RENAME TO result");
            assertEquals(Set.of("Anna 90.5", "Bob 70.5"), marks(tools));

            JsonNode uses = query(tools).path("uses").path("sources");
            assertEquals(uses.toString(), 2, uses.size());
            assertEquals("person", uses.path(0).path("tables").path(0).asText());
            assertEquals("result", uses.path(1).path("tables").path(0).asText());
        }
    }

    @Test
    public void keepsTheProjectDatabaseAsTheDefault() throws Exception {
        try (var connection = DriverManager.getConnection("jdbc:duckdb:" + root.resolve("own.duckdb")); var statement = connection.createStatement()) {
            statement.execute("CREATE TABLE person AS SELECT 1 AS id, 'Own' AS name");
        }
        Files.writeString(root.resolve("ontology/database.properties"), "jdbc.url=jdbc:duckdb:../own.duckdb\njdbc.driver=org.duckdb.DuckDBDriver\n");
        Path mapping = root.resolve("ontology/read.obda");
        Files.writeString(mapping, Files.readString(mapping).replace("people.main.person", "person"));
        try (var tools = StudioAgentCliAccess.open(root, data)) {
            assertEquals(Set.of("Own 90"), marks(tools));
            try (var connection = DriverManager.getConnection("jdbc:duckdb:" + root.resolve("own.duckdb")); var statement = connection.createStatement()) {
                statement.execute("UPDATE person SET name = 'Changed'");
            }
            assertEquals(Set.of("Changed 90"), marks(tools));
        }
    }

    @Test
    public void showsTheirTablesToPeopleAndAgents() throws Exception {
        var registry = DataSourceRegistry.createDefault(data);
        JsonNode listed = registry.handleCommand(root, JSON.createObjectNode().put("operation", "list")).path("sources");
        assertEquals("exam_marks.main.", find(listed, "id", "exam-marks").path("sqlPrefix").asText());
        JsonNode usage = registry.handleCommand(root, JSON.createObjectNode().put("operation", "usage")).path("sources");
        assertEquals("active", usage.path("people").path("state").asText());
        assertEquals("active", usage.path("exam-marks").path("state").asText());
        assertEquals("unused", usage.path("offline").path("state").asText());
        JsonNode sample = registry.handleCommand(root, JSON.createObjectNode().put("operation", "sample").put("sourceId", "people"));
        assertEquals("Ann", sample.path("rows").path(0).path(1).asText());

        var catalog = RelationCatalogResolver.resolve(root, StudioSourceSupport.readProjectOntologyDraft(root), data);
        var person = catalog.find("people.main.person");
        assertEquals(List.of("id"), person.keyColumns);
        assertEquals(2, person.columns.size());
    }

    @Test
    public void keepsPasswordsOutOfTheProjectAndQuotesThem() throws Exception {
        Files.writeString(data.resolve("source-passwords.json"), JSON.createObjectNode().set(root.toString(),
                JSON.createObjectNode().put("offline", "it's; DROP")).toString());
        var jdbc = new Properties();
        jdbc.setProperty("jdbc.url", "jdbc:duckdb:");
        assertEquals(List.of("offline"), AttachedDatabases.connect(root, data, jdbc, "SELECT * FROM \"offline\".public.t"));
        String script = jdbc.getProperty("jdbc.initScript");
        assertTrue(script, script.contains("PASSWORD 'it''s; DROP'"));
        assertTrue(script, script.contains("READ_ONLY"));
        assertFalse("Only the databases a mapping names are opened", script.contains("people.duckdb"));

        String shown = StudioToolValidationException.sanitizeSqlMessage("IO Error: Failed to connect to MySQL database with parameters \"user=\"root\" password=\"my pw\" host=\"db\" port=\"3306\" database=\"grades\" \": refused");
        assertEquals("Cannot connect to MySQL db:3306/grades: refused", shown);
        assertFalse(StudioToolValidationException.sanitizeSqlMessage("near: " + script).contains("DROP"));

        var untouched = new Properties();
        untouched.setProperty("jdbc.url", "jdbc:postgresql://db/main");
        assertEquals(List.of(), AttachedDatabases.connect(root, data, untouched, "SELECT p.offline FROM t p"));
        assertEquals(1, untouched.size());
    }

    @Test
    public void documentsDescribeTheObjectsOfARegisteredDatabase() throws Exception {
        Files.writeString(root.resolve("dyontop.json"), Files.readString(root.resolve("dyontop.json"))
                .replace("\"jdbc\":", "\"facts\":\"ontology/facts.nq\",\"jdbc\":"));
        Files.writeString(root.resolve("ontology/facts.nq"), "");
        Files.writeString(root.resolve("note.txt"), "Ann is ill today.\n");
        ObjectNode sources = (ObjectNode) JSON.readTree(Files.readString(root.resolve("dyontop-sources.json")));
        sources.withArray("sources").addObject().put("id", "note").put("label", "note").put("category", "unstructured-doc")
                .put("adapter", "document-text").put("enabled", true).putObject("config").put("path", "note.txt").put("format", "txt");
        Files.writeString(root.resolve("dyontop-sources.json"), sources.toString());
        Files.createDirectories(root.resolve(".dyontop/pipelines"));
        Files.writeString(root.resolve(".dyontop/pipelines/note.pipeline.json"), "{\"schemaVersion\":1,\"id\":\"note\",\"name\":\"note\",\"nodes\":["
                + "{\"id\":\"src\",\"kind\":\"source\",\"track\":\"rdf-facts\",\"label\":\"note\",\"config\":{\"sourceId\":\"note\"}},"
                + "{\"id\":\"ext\",\"kind\":\"llm-extract\",\"track\":\"rdf-facts\",\"label\":\"find\",\"config\":{}},"
                + "{\"id\":\"out\",\"kind\":\"ontology-output\",\"track\":\"rdf-facts\",\"label\":\"facts\",\"config\":{\"track\":\"prov-facts\"}}],"
                + "\"edges\":[{\"id\":\"a\",\"source\":\"src\",\"target\":\"ext\",\"track\":\"rdf-facts\"},{\"id\":\"b\",\"source\":\"ext\",\"target\":\"out\",\"track\":\"rdf-facts\"}]}");
        ObjectNode found = JSON.createObjectNode();
        found.putArray("objects").addObject().put("id", "ann").put("label", "Ann").put("classIri", NS + "Student").put("quote", "Ann is ill today.");
        PipelineCommandHandler.submitExtraction(root, "note", found, data);
        assertTrue("The data has no names yet", Files.readString(root.resolve("ontology/facts.nq")).contains("/source/object/"));

        String mapping = Files.readString(root.resolve("ontology/read.obda"));
        Files.writeString(root.resolve("ontology/read.obda"), mapping.replace(":name {name} .",
                ":name {name} ; <http://www.w3.org/2000/01/rdf-schema#label> {name} ."));
        ObjectNode result = PipelineCommandHandler.submitExtraction(root, "note", found, data);
        assertEquals(result.toString(), 1, result.path("added").asInt());
        assertTrue(Files.readString(root.resolve("ontology/facts.nq")).contains("<" + NS + "s/1> <http://purl.org/dc/terms/source>"));
        assertFalse("There is one Ann", Files.readString(root.resolve("ontology/facts.nq")).contains("/source/object/"));
    }

    @Test
    public void factsAndTablesAnswerTogether() throws Exception {
        Files.writeString(root.resolve("dyontop.json"), Files.readString(root.resolve("dyontop.json"))
                .replace("\"jdbc\":", "\"facts\":\"ontology/facts.nq\",\"jdbc\":"));
        String mapping = Files.readString(root.resolve("ontology/read.obda"));
        Files.writeString(root.resolve("ontology/read.obda"), mapping.replace("]]", "\nmappingId\tborn\ntarget\t\t:s/{id} :born {day}^^<http://www.w3.org/2001/XMLSchema#date> ; :size {size}^^<http://www.w3.org/2001/XMLSchema#decimal> .\n"
                + "source\t\tSELECT id, day, size FROM people.main.birth\n]]"));
        Files.writeString(root.resolve("ontology/model.ttl"), Files.readString(root.resolve("ontology/model.ttl"))
                + ":born a owl:DatatypeProperty .\n:size a owl:DatatypeProperty .\n:friend a owl:ObjectProperty .\n");
        sql("people.duckdb", "CREATE TABLE birth AS SELECT 1 AS id, DATE '2001-02-03' AS day, 1.5::DECIMAL(4, 2) AS size");
        Files.writeString(root.resolve("ontology/facts.nq"), "<" + NS + "s/2> <" + NS + "born> \"2002-03-04\"^^<http://www.w3.org/2001/XMLSchema#date> .\n"
                + "<" + NS + "s/2> <" + NS + "size> \"40.0\"^^<http://www.w3.org/2001/XMLSchema#decimal> .\n"
                + "<" + NS + "s/2> <" + NS + "friend> <" + NS + "s/1> .\n");
        try (var tools = StudioAgentCliAccess.open(root, data)) {
            assertEquals(List.of("2001-02-03 1.50", "2002-03-04 40.0"), rows(tools, "?d ?z { ?s :born ?d ; :size ?z } ORDER BY ?d"));
            // Only Bob has a friend, and Bob has no mark.
            assertEquals(List.of(), rows(tools, "?s ?n { { SELECT ?s (COUNT(?m) AS ?n) { ?s :mark ?m } GROUP BY ?s } ?s :friend ?f }"));
        }
    }

    @Test
    public void writesAllTriplesWithTheOntologyToOneFile() throws Exception {
        Files.writeString(root.resolve("ontology/model.ttl"), Files.readString(root.resolve("ontology/model.ttl"))
                + ":Student <http://www.w3.org/2000/01/rdf-schema#subClassOf> :Person ; <http://www.w3.org/2000/01/rdf-schema#label> \"Student\" .\n:Person a owl:Class .\n");
        try (var tools = StudioAgentCliAccess.open(root, data)) {
            ObjectNode result = tools.run(StudioWorkspaceTools.Tool.MATERIALIZE, JSON.createObjectNode());
            assertEquals(result.toString(), ".dyontop/exports/triples.ttl", result.path("path").asText());
            try (var file = Files.newInputStream(root.resolve(".dyontop/exports/triples.ttl"))) {
                var graph = org.eclipse.rdf4j.rio.Rio.parse(file, "", org.eclipse.rdf4j.rio.RDFFormat.TURTLE);
                var iris = org.eclipse.rdf4j.model.impl.SimpleValueFactory.getInstance();
                assertEquals("Nothing is written twice", graph.size(), result.path("triples").asInt() + result.path("ontologyTriples").asInt());
                assertEquals("Two students from one database, who are persons", 2, graph.filter(null, org.eclipse.rdf4j.model.vocabulary.RDF.TYPE, iris.createIRI(NS + "Person")).size());
                assertEquals("The mark comes from the other database", 1, graph.filter(null, iris.createIRI(NS + "mark"), null).size());
                assertTrue("OWL tools need the declarations", graph.contains(iris.createIRI(NS + "name"), org.eclipse.rdf4j.model.vocabulary.RDF.TYPE, org.eclipse.rdf4j.model.vocabulary.OWL.DATATYPEPROPERTY));
            }
            assertEquals("*\n", Files.readString(root.resolve(".dyontop/exports/.gitignore")));
            assertTrue(tools.run(StudioWorkspaceTools.Tool.MATERIALIZE, JSON.createObjectNode().put("out", "all.nt.gz")).path("bytes").asLong() > 0);
            assertThrows(IllegalArgumentException.class, () -> tools.run(StudioWorkspaceTools.Tool.MATERIALIZE, JSON.createObjectNode().put("out", "../outside.ttl")));
            assertThrows(IllegalArgumentException.class, () -> tools.run(StudioWorkspaceTools.Tool.MATERIALIZE, JSON.createObjectNode().put("out", "ontology/model.txt")));
        }
    }

    private static List<String> rows(StudioWorkspaceTools tools, String query) throws Exception {
        ObjectNode result = tools.run(StudioWorkspaceTools.Tool.QUERY, JSON.createObjectNode().put("query", "PREFIX : <" + NS + "> SELECT " + query));
        assertTrue(result.toString(), result.path("ok").asBoolean());
        List<String> found = new java.util.ArrayList<>();
        result.path("rows").forEach(row -> {
            List<String> cells = new java.util.ArrayList<>();
            row.forEach(cell -> cells.add(cell.path("value").asText()));
            found.add(String.join(" ", cells));
        });
        return found;
    }

    private static String source(String id, String url, String user) {
        ObjectNode entry = JSON.createObjectNode().put("id", id).put("label", id).put("category", "vkg-jdbc").put("adapter", "jdbc").put("enabled", true);
        entry.putObject("config").put("jdbcUrl", url).put("username", user);
        if (!user.isEmpty()) entry.putObject("secretRef").put("kind", "session").put("alias", id);
        return entry.toString();
    }

    private static JsonNode query(StudioWorkspaceTools tools) throws Exception {
        ObjectNode result = tools.run(StudioWorkspaceTools.Tool.QUERY, JSON.createObjectNode()
                .put("query", "PREFIX : <" + NS + "> SELECT ?n ?m { ?s a :Student ; :name ?n ; :mark ?m }"));
        assertTrue(result.toString(), result.path("ok").asBoolean());
        return result;
    }

    private static Set<String> marks(StudioWorkspaceTools tools) throws Exception {
        Set<String> found = new TreeSet<>();
        query(tools).path("rows").forEach(row -> found.add(row.path(0).path("value").asText() + " " + row.path(1).path("value").asText()));
        return found;
    }

    private static JsonNode find(JsonNode items, String field, String value) {
        for (JsonNode item : items) if (item.path(field).asText().equals(value)) return item;
        throw new AssertionError(value + " is missing in " + items);
    }

    private void sql(String file, String... statements) throws Exception {
        try (var connection = DriverManager.getConnection("jdbc:duckdb:" + elsewhere.resolve(file)); var statement = connection.createStatement()) {
            for (String sql : statements) statement.execute(sql);
        }
    }

    /** Opens a project the way the running engine does, with a data directory of its own. */
    private static final class StudioAgentCliAccess {
        static StudioWorkspaceTools open(Path root, Path data) throws Exception {
            var project = StudioProjectOntology.open(root);
            return new StudioWorkspaceTools(project.draft(), "", "", data, null, null, data, root)
                    .follow(() -> StudioWorkspaceTools.withPassword(StudioProjectOntology.open(root).draft(), null));
        }
    }
}
