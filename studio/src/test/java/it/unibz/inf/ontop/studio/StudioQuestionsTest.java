package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** Saved questions notice when an answer changes, and every query tells what it uses. */
public class StudioQuestionsTest {
    private static final String NS = "https://example.org/shop#";
    private static final String PREFIX = "PREFIX : <" + NS + ">\n";

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();
    private Path root;
    private Path data;

    @Before
    public void createProject() throws Exception {
        root = temp.newFolder("shop").toPath().toRealPath();
        data = temp.newFolder("app-data").toPath();
        Files.createDirectories(root.resolve("ontology"));
        Files.createDirectories(root.resolve("data"));
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"ontology/model.ttl\","
                + "\"mapping\":\"ontology/read.obda\",\"jdbc\":\"ontology/database.properties\",\"facts\":\"ontology/facts.nq\","
                + "\"functions\":\"ontology/functions.json\"}}");
        Files.writeString(root.resolve("dyontop-sources.json"), "{\"schemaVersion\":1,\"sources\":[{\"id\":\"orders\",\"label\":\"Orders\","
                + "\"category\":\"structured-file\",\"adapter\":\"duckdb-file\",\"enabled\":true,\"config\":{\"path\":\"data/orders.csv\",\"format\":\"csv\"}}]}");
        Files.writeString(root.resolve("ontology/model.ttl"), "@prefix : <" + NS + "> .\n@prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
                + "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n"
                + ":Party a owl:Class .\n:Supplier a owl:Class ; rdfs:subClassOf :Party .\n:Order a owl:Class .\n"
                + ":amount a owl:DatatypeProperty .\n:risk a owl:DatatypeProperty .\n:name a owl:DatatypeProperty .\n");
        Files.writeString(root.resolve("ontology/read.obda"), "[PrefixDeclaration]\n:\t\t" + NS + "\n\n[MappingDeclaration] @collection [[\n"
                + "mappingId\torders\ntarget\t\t:order/{id} a :Order ; :amount {amount} .\nsource\t\tSELECT id, amount FROM orders\n]]\n");
        Files.writeString(root.resolve("ontology/database.properties"), "jdbc.url=jdbc:duckdb:../data/shop.duckdb\njdbc.driver=org.duckdb.DuckDBDriver\n");
        Files.writeString(root.resolve("ontology/facts.nq"), "<" + NS + "acme> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <" + NS + "Supplier> .\n"
                + "<" + NS + "acme> <" + NS + "name> \"Acme\" .\n<" + NS + "other> <" + NS + "name> \"No class\" .\n"
                + "<" + NS + "other> <http://www.w3.org/2000/01/rdf-schema#label> \"Labelled\" .\n");
        Files.writeString(root.resolve("ontology/functions.json"), "{\"schemaVersion\":1,\"functions\":[{\"id\":\"order_risk\",\"kind\":\"DERIVED_PROPERTY\","
                + "\"targetClassIri\":\"" + NS + "Order\",\"outputPropertyIri\":\"" + NS + "risk\",\"returnDatatype\":\"http://www.w3.org/2001/XMLSchema#string\","
                + "\"inputs\":{\"amount\":{\"sourceKind\":\"PROPERTY_IRI\",\"sourceRef\":\"" + NS + "amount\",\"datatype\":\"http://www.w3.org/2001/XMLSchema#decimal\"}},"
                + "\"expression\":\"IF(amount > 100, \\\"HIGH\\\", \\\"LOW\\\")\",\"pushdownMode\":\"AUTO\",\"label\":\"Order risk\"}]}");
        Files.writeString(root.resolve("data/orders.csv"), "id,amount\n1,50\n2,150\n");
        Files.writeString(root.resolve("data/load.sql"), "CREATE TABLE orders AS SELECT * FROM read_csv('orders.csv');\n");
        sql("CREATE TABLE orders (id INTEGER, amount DECIMAL(10,2))", "INSERT INTO orders VALUES (1, 50), (2, 150)");
    }

    @Test
    public void namesWhatAQueryUses() throws Exception {
        JsonNode uses = query("SELECT ?o ?a ?r { ?o a :Order ; :amount ?a . OPTIONAL { ?o :risk ?r } }").path("uses");
        assertEquals(List.of("Orders"), labels(uses.path("sources")));
        assertEquals("orders", uses.path("sources").path(0).path("tables").path(0).asText());
        assertEquals(List.of(NS + "Order"), values(uses.path("classes"), "iri"));
        assertEquals("Nothing provides this property", List.of(NS + "risk"), values(uses.path("missing"), "iri"));
        assertEquals("A function computes it", List.of("Order risk"), labels(uses.path("functions")));

        // The supplier is a party because of the ontology. The thing without a class is not.
        JsonNode party = query("SELECT ?n { ?p a :Party ; :name ?n }");
        assertEquals(1, party.path("rows").size());
        assertEquals(1, party.path("uses").path("sources").size());
        assertEquals("kg-source", party.path("uses").path("sources").path(0).path("category").asText());
        assertEquals(0, party.path("uses").path("missing").size());

        assertEquals("Sharing only the label is no reason to name a source", 0, query("PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> "
                + "SELECT ?a ?l { ?o :amount ?a OPTIONAL { ?o rdfs:label ?l } }").path("uses").path("sources").toString().split("kg-source").length - 1);

        assertEquals("No data, no source", 0, query("SELECT ?r { ?o a :Order ; :risk ?r }").path("uses").path("sources").size());
    }

    @Test
    public void noticesChangedAnswersUntilTheyAreAccepted() throws Exception {
        ObjectNode saved = save("{\"questions\":["
                + question("What did each order cost?", "SELECT ?o ?a { ?o a :Order ; :amount ?a }") + ","
                + question("Is there a supplier?", "ASK { ?s a :Supplier }") + ","
                + question("Any order", "SELECT ?o { ?o a :Order } LIMIT 1") + ","
                + question("Broken", "SELECT ?o { ?o a ") + "]}");
        assertTrue(saved.toString(), saved.path("ok").asBoolean());
        assertEquals(2, saved.path("saved").asInt());
        assertEquals("LIMIT without an order and a syntax error are refused", 2, saved.path("rejected").size());
        assertEquals(2, run().path("same").asInt());
        String id = saved.path("questions").path(0).path("id").asText();

        // Other digits for the same number and another row order are the same answer.
        sql("CREATE TABLE next AS SELECT id, CAST(amount AS DECIMAL(12,4)) AS amount FROM orders ORDER BY id DESC", "DROP TABLE orders", "ALTER TABLE next RENAME TO orders");
        assertEquals(2, run().path("same").asInt());

        sql("UPDATE orders SET amount = 175.5 WHERE id = 2");
        ObjectNode changed = run();
        assertEquals(1, changed.path("same").asInt());
        JsonNode item = changed.path("questions").path(0);
        assertEquals("changed", item.path("status").asText());
        assertEquals(1, item.path("goneCount").asInt());
        assertEquals(1, item.path("addedCount").asInt());
        assertTrue(item.path("added").toString(), item.path("added").path(0).path(1).path("value").asText().startsWith("175.5"));
        assertEquals("Running does not change what is expected", 1, run().path("changed").asInt());

        assertTrue(save("{\"accept\":[\"" + id + "\"]}").path("ok").asBoolean());
        assertEquals(2, run().path("same").asInt());

        sql("DROP TABLE orders");
        assertEquals("One broken mapping fails the questions, not the command", 2, run().path("failed").asInt());

        sql("CREATE TABLE orders (id INTEGER, amount DECIMAL(10,2))");
        assertEquals(1, save("{\"remove\":[\"" + id + "\"]}").path("total").asInt());
        assertFalse(save("{\"remove\":[\"" + id + "\"]}").path("ok").asBoolean());
    }

    @Test
    public void replacesAQuestionWithTheSameTextAndRefusesLongAnswers() throws Exception {
        save("{\"questions\":[" + question("How many?", "SELECT (COUNT(*) AS ?n) { ?o a :Order }") + "]}");
        ObjectNode again = save("{\"questions\":[" + question("How many?", "SELECT (COUNT(*) AS ?orders) { ?o a :Order }") + "]}");
        assertEquals(1, again.path("total").asInt());
        assertEquals("orders", again.path("questions").path(0).path("answer").path("columns").path(0).asText());

        sql("INSERT INTO orders SELECT range + 10, 1 FROM range(300)");
        ObjectNode refused = save("{\"questions\":[" + question("All", "SELECT ?o { ?o a :Order }") + "]}");
        assertFalse(refused.path("ok").asBoolean());
        assertTrue(refused.path("message").asText(), refused.path("message").asText().contains("200"));
        assertEquals("The file is not offered as data", 0, Files.list(root).filter(path -> path.toString().endsWith(".tmp")).count());
        ObjectNode sources = tool(StudioWorkspaceTools.Tool.SOURCES_LIST, JSON.createObjectNode());
        assertFalse(sources.toString(), sources.toString().contains(StudioQuestions.FILE));
    }

    @Test
    public void aSessionThatStaysOpenFollowsTheProjectAndLeavesTheDatabaseFree() throws Exception {
        String count = "{\"id\":%d,\"command\":\"query\",\"options\":[\"--query\",\"SELECT (COUNT(*) AS ?n) { ?o a <" + NS + "Order> }\"]}\n";
        var requests = new java.io.PipedOutputStream();
        var input = new java.io.PipedInputStream(requests, 1 << 16);
        var answers = new java.io.PipedInputStream(1 << 20);
        var output = new java.io.PrintStream(new java.io.PipedOutputStream(answers), true, java.nio.charset.StandardCharsets.UTF_8);
        var lines = new java.io.BufferedReader(new java.io.InputStreamReader(answers, java.nio.charset.StandardCharsets.UTF_8));
        String before = System.getProperty("dyontop.data");
        System.setProperty("dyontop.data", data.toString());
        Thread server = new Thread(() -> {
            try { StudioEngineServer.serve(root, input, output); } catch (Exception failure) { failure.printStackTrace(); }
        });
        server.start();
        try {
            assertEquals("2", ask(requests, lines, count, 1));
            // New rows, a new table and a new mapping are all seen by the next query.
            sql("INSERT INTO orders VALUES (3, 10)", "CREATE TABLE archived AS SELECT 9 AS id, 1 AS amount");
            assertEquals("3", ask(requests, lines, count, 2));
            Path mapping = root.resolve("ontology/read.obda");
            Files.writeString(mapping, Files.readString(mapping).replace("FROM orders", "FROM archived"));
            assertEquals("1", ask(requests, lines, count, 3));
            requests.write("{\"id\":4,\"command\":\"query\",\"options\":[\"--query\",\"nonsense\"]}\n".getBytes());
            requests.flush();
            JsonNode refused = JSON.readTree(lines.readLine());
            assertEquals(4, refused.path("id").asInt());
            assertFalse(refused.path("result").path("ok").asBoolean());
            requests.write("{\"id\":5,\"command\":\"project-ontology\",\"input\":{\"operation\":\"read\"}}\n".getBytes());
            requests.flush();
            assertTrue(JSON.readTree(lines.readLine()).path("result").path("configured").asBoolean());
        } finally {
            requests.close();
            server.join(5000);
            if (before == null) System.clearProperty("dyontop.data"); else System.setProperty("dyontop.data", before);
        }
        assertFalse("It ends with its input", server.isAlive());
    }

    private static String ask(java.io.OutputStream requests, java.io.BufferedReader lines, String count, int id) throws Exception {
        requests.write(String.format(count, id).getBytes());
        requests.flush();
        JsonNode answer = JSON.readTree(lines.readLine());
        assertEquals(id, answer.path("id").asInt());
        assertTrue(answer.toString(), answer.path("result").path("ok").asBoolean());
        return answer.path("result").path("rows").path(0).path(0).path("value").asText();
    }

    private ObjectNode query(String sparql) throws Exception {
        ObjectNode result = tool(StudioWorkspaceTools.Tool.QUERY, JSON.createObjectNode().put("query", PREFIX + sparql));
        assertTrue(result.toString(), result.path("ok").asBoolean());
        return result;
    }

    private ObjectNode save(String proposal) throws Exception {
        return tool(StudioWorkspaceTools.Tool.QUESTION_SAVE, JSON.createObjectNode().set("proposal", JSON.readTree(proposal)));
    }

    private ObjectNode run() throws Exception { return tool(StudioWorkspaceTools.Tool.QUESTIONS, JSON.createObjectNode()); }

    private static String question(String text, String sparql) {
        return JSON.createObjectNode().put("question", text).put("query", PREFIX + sparql).toString();
    }

    private ObjectNode tool(StudioWorkspaceTools.Tool tool, ObjectNode input) throws Exception {
        try (var tools = new StudioWorkspaceTools(StudioProjectOntology.open(root).draft(), "", "", data, null, null, data, root)) {
            return tools.run(tool, input);
        }
    }

    private void sql(String... statements) throws Exception {
        try (Connection connection = DriverManager.getConnection("jdbc:duckdb:" + root.resolve("data/shop.duckdb"));
             Statement statement = connection.createStatement()) {
            for (String sql : statements) statement.execute(sql);
        }
    }

    private static List<String> labels(JsonNode items) { return values(items, "label"); }

    private static List<String> values(JsonNode items, String field) {
        List<String> found = new ArrayList<>();
        items.forEach(item -> found.add(item.path(field).asText()));
        return found;
    }
}
