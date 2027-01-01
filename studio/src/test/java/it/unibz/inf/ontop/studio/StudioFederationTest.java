package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import org.eclipse.rdf4j.query.QueryLanguage;
import org.eclipse.rdf4j.query.BooleanQuery;
import org.eclipse.rdf4j.query.TupleQuery;
import org.eclipse.rdf4j.query.resultio.sparqljson.SPARQLBooleanJSONWriter;
import org.eclipse.rdf4j.query.resultio.sparqljson.SPARQLResultsJSONWriter;
import org.eclipse.rdf4j.repository.sail.SailRepository;
import org.eclipse.rdf4j.rio.RDFFormat;
import org.eclipse.rdf4j.sail.memory.MemoryStore;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayOutputStream;
import java.io.StringReader;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/** A project and a SPARQL endpoint answer together, and the endpoint hears only about what concerns it. */
public class StudioFederationTest {
    private static final String NS = "https://example.org/school#";
    private static final String P = "PREFIX : <" + NS + "> PREFIX lib: <http://library/> ";

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();
    private Path root;
    private Path data;
    private HttpServer server;
    private SailRepository library;
    private final List<String> asked = new CopyOnWriteArrayList<>();

    @Before
    public void createProject() throws Exception {
        library = new SailRepository(new MemoryStore());
        try (var connection = library.getConnection()) {
            connection.add(new StringReader("@prefix lib: <http://library/> . @prefix : <" + NS + "> .\n"
                    + "<http://library/person/1> a lib:Reader ; lib:borrowed lib:b1, lib:b2 .\n<http://library/person/9> a lib:Reader ; lib:borrowed lib:b3 .\n"
                    + "<http://school/s/1> a :Shared .\nlib:b1 lib:next lib:b2 . lib:b2 lib:next lib:b3 .\n"), RDFFormat.TURTLE);
        }
        System.setProperty("sun.net.httpserver.nodelay", "true");
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(Executors.newCachedThreadPool());
        server.createContext("/sparql", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            String raw = body.contains("query=") ? body : exchange.getRequestURI().getRawQuery();
            String query = "";
            for (String part : raw.split("&")) if (part.startsWith("query=")) query = URLDecoder.decode(part.substring(6), StandardCharsets.UTF_8);
            asked.add(query);
            var bytes = new ByteArrayOutputStream();
            try (var connection = library.getConnection()) {
                var prepared = connection.prepareQuery(QueryLanguage.SPARQL, query);
                if (prepared instanceof BooleanQuery) new SPARQLBooleanJSONWriter(bytes).handleBoolean(((BooleanQuery) prepared).evaluate());
                else ((TupleQuery) prepared).evaluate(new SPARQLResultsJSONWriter(bytes));
            }
            exchange.getResponseHeaders().add("Content-Type", "application/sparql-results+json");
            exchange.sendResponseHeaders(200, bytes.size());
            exchange.getResponseBody().write(bytes.toByteArray());
            exchange.close();
        });
        server.start();

        root = temp.newFolder("school").toPath().toRealPath();
        data = temp.newFolder("app-data").toPath();
        Files.createDirectories(root.resolve("ontology"));
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"ontology/model.ttl\","
                + "\"mapping\":\"ontology/read.obda\",\"jdbc\":\"ontology/database.properties\",\"facts\":\"ontology/facts.nq\"}}");
        Files.writeString(root.resolve("ontology/model.ttl"), "@prefix : <" + NS + "> .\n@prefix lib: <http://library/> .\n@prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
                + ":Student a owl:Class .\n:Shared a owl:Class .\n:Borrower a owl:Class ; owl:equivalentClass lib:Reader .\nlib:Reader a owl:Class .\n"
                + ":name a owl:DatatypeProperty .\n:loan a owl:ObjectProperty ; owl:equivalentProperty lib:borrowed .\nlib:borrowed a owl:ObjectProperty .\n");
        Files.writeString(root.resolve("ontology/read.obda"), "[PrefixDeclaration]\n:\t\t" + NS + "\n\n[MappingDeclaration] @collection [[\n]]\n");
        Files.writeString(root.resolve("ontology/database.properties"), "jdbc.url=jdbc:duckdb:\njdbc.driver=org.duckdb.DuckDBDriver\n");
        StringBuilder facts = new StringBuilder();
        for (String[] student : new String[][]{{"1", "Ann"}, {"2", "Bob"}}) {
            facts.append("<http://school/s/").append(student[0]).append("> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <").append(NS).append("Student> .\n");
            facts.append("<http://school/s/").append(student[0]).append("> <").append(NS).append("name> \"").append(student[1]).append("\" .\n");
        }
        facts.append("<http://school/s/1> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <").append(NS).append("Shared> .\n");
        Files.writeString(root.resolve("ontology/facts.nq"), facts);
        register("http://127.0.0.1:" + server.getAddress().getPort() + "/sparql");
    }

    @After
    public void stop() {
        server.stop(0);
        library.shutDown();
    }

    @Test
    public void joinsTheProjectWithAnotherOntologyThatUsesOtherNames() throws Exception {
        try (var tools = open()) {
            JsonNode result = query(tools, "SELECT ?n ?b { ?s a :Student ; :name ?n ; :loan ?b }");
            assertEquals(Set.of("Ann http://library/b1", "Ann http://library/b2"), rows(result));
            assertEquals("library", result.path("uses").path("sources").path(1).path("id").asText());
            assertEquals(0, result.path("uses").path("missing").size());
            assertEquals("Their person 1 is our student 1", Set.of("http://school/s/1", "http://school/s/9"), rows(query(tools, "SELECT ?s { ?s a :Borrower }")));
            assertEquals(Set.of("Ann", "Bob"), rows(query(tools, "SELECT ?n { ?s :name ?n OPTIONAL { ?s :loan ?b } }")));
            assertEquals("Chains are followed over there", Set.of("http://library/b2", "http://library/b3"), rows(query(tools, "SELECT ?x { lib:b1 lib:next+ ?x }")));
        }
    }

    @Test
    public void listsTheObjectsOfAClassWhereverTheyAre() throws Exception {
        Files.writeString(root.resolve("ontology/model.ttl"), Files.readString(root.resolve("ontology/model.ttl"))
                + ":loan <http://www.w3.org/2000/01/rdf-schema#domain> :Borrower ; <http://www.w3.org/2000/01/rdf-schema#range> :Item .\n:Item a owl:Class .\n"
                + ":Empty a owl:Class .\n");
        try (var tools = open()) {
            JsonNode mine = tools.run(StudioWorkspaceTools.Tool.GRAPH, JSON.createObjectNode().put("class", NS + "Student"));
            assertEquals(2, mine.path("nodes").size());
            assertEquals(2, mine.path("total").asInt());
            JsonNode theirs = tools.run(StudioWorkspaceTools.Tool.GRAPH, JSON.createObjectNode().put("class", NS + "Borrower"));
            assertEquals(theirs.toString(), 2, theirs.path("found").asInt());
            assertEquals("Three loans, each with its book", 3, theirs.path("edges").size());
            assertEquals(5, theirs.path("nodes").size());
            JsonNode named = tools.run(StudioWorkspaceTools.Tool.GRAPH, JSON.createObjectNode().put("search", "student"));
            assertEquals("The name of a class finds its objects", NS + "Student", named.path("class").asText());
            assertEquals(2, named.path("nodes").size());
            assertEquals(0, tools.run(StudioWorkspaceTools.Tool.GRAPH, JSON.createObjectNode().put("class", NS + "Empty")).path("nodes").size());
            JsonNode reader = tools.run(StudioWorkspaceTools.Tool.OBJECT, JSON.createObjectNode().put("class", NS + "Borrower").put("iri", "http://school/s/9"));
            assertTrue(reader.toString(), reader.path("fields").size() > 0);
        }
    }

    @Test
    public void asksOnlyWhatConcernsTheEndpoint() throws Exception {
        try (var tools = open()) {
            assertEquals(Set.of("Ann"), rows(query(tools, "SELECT ?n { ?s a :Student ; :name ?n FILTER(?n = 'Ann') }")));
            assertTrue("It was asked whether it knows the words, never about a person: " + asked,
                    asked.stream().allMatch(text -> text.startsWith("ASK") && !text.contains("Ann")));
            server.stop(0);
            assertEquals("A local question does not need it", Set.of("Ann", "Bob"), rows(query(tools, "SELECT ?n { ?s a :Student ; :name ?n }")));
        }
    }

    @Test
    public void saysWhenAnAnswerIsIncompleteOrCountsTwice() throws Exception {
        try (var tools = open()) {
            assertTrue(query(tools, "SELECT (COUNT(*) AS ?k) { ?s a :Shared }").path("warning").asText().contains("DISTINCT"));
            assertEquals("Only the library has loans", "", query(tools, "SELECT (COUNT(*) AS ?k) { ?s :name ?n ; :loan ?b }").path("warning").asText());
            assertEquals(Set.of("1"), rows(query(tools, "SELECT (COUNT(DISTINCT ?s) AS ?k) { ?s a :Shared }")));
        }
        server.stop(0);
        try (var tools = open()) {
            JsonNode alone = query(tools, "SELECT ?s { ?s a :Shared }");
            assertEquals(Set.of("http://school/s/1"), rows(alone));
            assertTrue(alone.toString(), alone.path("warning").asText().contains("library"));
        }
    }

    /** Queries over data split between the two are compared with the same queries over one store that has it all. */
    private static final List<String> COMPARED = List.of(
            "SELECT ?n ?b { ?s :label ?n ; lib:has ?b }",
            "SELECT ?n ?b { ?s :label ?n ; lib:has ?b FILTER(?n = 'Ann') }",
            "SELECT ?n ?b { ?s a :Pupil ; :label ?n ; lib:has ?b FILTER(?n = 'Ann') }",
            "SELECT ?n ?b { ?s a :Pupil ; :label ?n ; lib:has ?b FILTER('Ann' = ?n) }",
            "SELECT ?n ?b { ?s a :Pupil ; :label ?n ; lib:has ?b FILTER(?n = \"O'Brien\") }",
            "SELECT ?n ?b { ?s a :Pupil ; :label ?n ; lib:has ?b FILTER(?n = 'back\\\\slash') }",
            "SELECT ?n ?b { ?s a :Pupil ; :label ?n ; lib:has ?b FILTER(?n != \"O'Brien\") }",
            "SELECT ?n ?b { ?s a :Pupil ; :label ?n ; lib:has ?b FILTER(?n > 'B') FILTER(regex(?n, 'n')) }",
            "SELECT ?n ?b { ?s a :Pupil ; :label ?n ; lib:has ?b FILTER(?n > 'B' && ?n < 'D') }",
            "SELECT ?s ?b { ?s a :Pupil ; :age ?a ; lib:has ?b FILTER(?a = 12) }",
            "SELECT ?s ?b { ?s a :Pupil ; :age ?a ; lib:has ?b FILTER(?a = 12.0) }",
            "SELECT ?s ?a ?b { ?s a :Pupil ; :age ?a ; lib:has ?b FILTER(?a > 12 && ?a <= 14) }",
            "SELECT ?s ?b { ?s a :Pupil ; :motto ?m ; lib:has ?b FILTER(?m = 'hi'@en) }",
            "SELECT ?s ?m ?b { ?s a :Pupil ; :motto ?m ; lib:has ?b FILTER(lang(?m) = 'en') }",
            "SELECT ?s ?b { ?s a :Pupil ; lib:has ?b FILTER(?s = <http://p/1>) }",
            "SELECT ?s ?b { ?s a :Pupil ; lib:has ?b FILTER(?b = lib:b2) }",
            "SELECT ?s ?b { ?s a :Pupil ; lib:has ?b FILTER(?b IN (lib:b2, lib:b3)) }",
            "SELECT ?s ?b { ?s a :Pupil ; lib:has ?b . ?b lib:pages ?g FILTER(?g >= 200) }",
            "SELECT ?s ?b { ?s :age ?a ; lib:has ?b . ?b lib:pages ?g FILTER(?g > ?a * 20) }",
            "SELECT ?s ?b { ?s a :Pupil ; lib:has ?b . ?b a lib:Book ; lib:title ?t FILTER(?t = 'Two') }",
            "SELECT ?s ?t { ?s a :Pupil ; :label ?n OPTIONAL { ?s lib:has ?b . ?b lib:title ?t } }",
            "SELECT ?s ?t { ?s a :Pupil OPTIONAL { ?s lib:has ?b . ?b lib:title ?t FILTER(?t = 'Two') } }",
            "SELECT ?s ?g { ?s a :Pupil ; :age ?a OPTIONAL { ?s lib:has ?b . ?b lib:pages ?g FILTER(?g > ?a * 20) } }",
            "SELECT ?s ?b { ?s a :Pupil OPTIONAL { ?s lib:has ?b } FILTER(!bound(?b)) }",
            "SELECT ?s ?b { ?s a :Pupil OPTIONAL { ?s lib:has ?b } FILTER(?b = lib:b2) }",
            "SELECT ?s { ?s a :Pupil FILTER NOT EXISTS { ?s lib:has ?b } }",
            "SELECT ?s { ?s a :Pupil FILTER EXISTS { ?s lib:has ?b . ?b lib:pages ?g FILTER(?g > 150) } }",
            "SELECT ?s { ?s a :Pupil MINUS { ?s lib:has lib:b2 } }",
            "SELECT ?s { { ?s a :Pupil ; :age 12 } UNION { ?s lib:has lib:b3 } }",
            "SELECT ?s ?x { ?s a :Pupil { ?s :label ?x } UNION { ?s lib:has ?x } FILTER(?x = 'Ann' || ?x = lib:b2) }",
            "SELECT ?d (COUNT(DISTINCT ?b) AS ?k) { ?s :dept ?d ; lib:has ?b } GROUP BY ?d",
            "SELECT ?d (SUM(?g) AS ?k) { ?s :dept ?d ; lib:has ?b . ?b lib:pages ?g } GROUP BY ?d HAVING(SUM(?g) > 300)",
            "SELECT ?n { { SELECT ?s (COUNT(?b) AS ?k) { ?s lib:has ?b } GROUP BY ?s } ?s :label ?n FILTER(?k > 1) }",
            "SELECT ?n ?b { VALUES ?n { 'Ann' 'Cyn' } ?s :label ?n ; lib:has ?b }",
            "SELECT ?n ?up { ?s :label ?n ; lib:has ?b BIND(ucase(?n) AS ?up) FILTER(?up = 'ANN') }",
            "SELECT ?n ?t { ?s :label ?n ; lib:has/lib:title ?t }",
            "SELECT ?n ?o { ?s :label ?n ; lib:has/lib:next* ?o }",
            "SELECT ?o { <http://p/1> :knows+ ?o . ?o lib:has lib:b2 }",
            "SELECT ?o { <http://p/1> :knows* ?o . ?o lib:has lib:b2 }",
            "SELECT ?s { ?s :knows+ <http://p/5> ; lib:has lib:b2 }",
            "SELECT ?s ?a { ?s :age ?a ; lib:has ?b OPTIONAL { ?s :label ?n FILTER(?n < 'C') } FILTER(?a >= 13 && ?b != lib:b2) }",
            "SELECT ?s ?n ?b { ?s :dept 'd1' OPTIONAL { ?s :label ?n FILTER(?n = 'Ann') } OPTIONAL { ?s lib:has ?b FILTER(?b = lib:b2) } }",
            "SELECT ?s ?t { ?s :label 'Ann' OPTIONAL { ?s lib:has ?b OPTIONAL { ?b lib:title ?t FILTER(?t = 'Two') } } }",
            "SELECT ?s ?g { ?s lib:has ?b ; :age ?a . ?b lib:pages ?g FILTER(?g = 150.0 && ?a = 11) }",
            "SELECT ?s ?b { ?s :label ?n ; lib:has ?b FILTER(?n < 'B' || ?n = 'Dan') }",
            "SELECT ?s ?b { ?s :label ?n ; lib:has ?b MINUS { ?s :label ?n FILTER(?n = 'Ann') } }",
            "SELECT ?n ?m { ?s :knows ?o ; :label ?n . ?o lib:has ?b . ?b lib:title ?m FILTER(?m = 'Two' && ?n = 'Ann') }",
            "SELECT ?n { ?s :label ?n ; lib:has ?b } ORDER BY ?n LIMIT 3",
            "SELECT ?s ?p ?o { ?s a :Pupil ; ?p ?o ; lib:has lib:b2 }",
            "SELECT ?a ?b { ?a lib:has ?x . ?b lib:has ?x . ?a a :Pupil . ?b a :Pupil FILTER(?a != ?b) }",
            "ASK { ?s :label 'Ann' ; lib:has lib:b2 }",
            "ASK { ?s :label 'Bob' ; lib:has lib:b2 }");

    @Test
    public void answersLikeOneStore() throws Exception {
        StringBuilder ours = new StringBuilder("@prefix lib: <http://library/> . @prefix : <" + NS + "> .\n");
        StringBuilder theirs = new StringBuilder(ours);
        String[] names = {"Ann", "Bob", "Cyn", "O'Brien", "back\\\\slash", "Dan", "Ben"};
        for (int i = 1; i <= 16; i++) {
            String name = i <= names.length ? names[i - 1] : "pupil " + i;
            ours.append("<http://p/").append(i).append("> a :Pupil ; :label \"").append(name).append("\" ; :age ").append(10 + i % 5).append(i % 2 == 0 ? "" : ".0")
                    .append(" ; :dept \"d").append(i % 3).append("\" ; :motto \"hi\"@").append(i % 2 == 0 ? "en" : "fr").append(" ; :knows <http://p/").append(i + 1).append("> .\n");
            if (i != 2 && i % 6 != 0) theirs.append("<http://p/").append(i).append("> lib:has lib:b").append(1 + i % 5).append(", lib:b").append(1 + (i + 1) % 5).append(" .\n");
        }
        String[] titles = {"One", "Two", "Three", "Four", "Five"};
        for (int i = 1; i <= 5; i++) {
            theirs.append("lib:b").append(i).append(" a lib:Book ; lib:title \"").append(titles[i - 1]).append("\" ; lib:pages ").append(i * 75).append(" .\n");
            if (i < 5) theirs.append("lib:b").append(i).append(" lib:next lib:b").append(i + 1).append(" .\n");
        }
        var project = new SailRepository(new MemoryStore());
        var whole = new SailRepository(new MemoryStore());
        try (var here = project.getConnection(); var there = library.getConnection(); var both = whole.getConnection()) {
            here.add(new StringReader(ours.toString()), RDFFormat.TURTLE);
            there.add(new StringReader(theirs.toString()), RDFFormat.TURTLE);
            both.add(here.getStatements(null, null, null));
            both.add(there.getStatements(null, null, null));
        }
        List<String> different = new java.util.ArrayList<>();
        try (var federation = StudioFederation.open(root, data, "", project)) {
            for (String sparql : COMPARED) {
                String expected = answer(whole, P + sparql);
                String found;
                try {
                    found = answer(federation.with(federation.plan(P + sparql).members), P + sparql);
                } catch (RuntimeException failure) {
                    found = failure.toString();
                }
                if (!expected.equals(found)) different.add(sparql + "\n    expected " + shorten(expected) + "\n    found    " + shorten(found));
            }
        } finally {
            project.shutDown();
            whole.shutDown();
        }
        assertTrue(different.size() + " of " + COMPARED.size() + " differ\n" + String.join("\n", different), different.isEmpty());
    }

    private static String shorten(String text) {
        return text.substring(0, Math.min(text.length(), 260)).replace('\n', ' ');
    }

    private static String answer(org.eclipse.rdf4j.repository.Repository repository, String sparql) {
        try (var connection = repository.getConnection()) {
            var query = connection.prepareQuery(QueryLanguage.SPARQL, sparql);
            if (query instanceof BooleanQuery) return String.valueOf(((BooleanQuery) query).evaluate());
            List<String> rows = new java.util.ArrayList<>();
            try (var result = ((TupleQuery) query).evaluate()) {
                List<String> columns = result.getBindingNames();
                while (result.hasNext()) {
                    var row = result.next();
                    rows.add(columns.stream().map(column -> String.valueOf(row.getValue(column))).collect(java.util.stream.Collectors.joining(" ")));
                }
            }
            java.util.Collections.sort(rows);
            return rows.size() + " rows: " + rows;
        }
    }

    @Test
    public void refusesAChainItWouldCutShort() throws Exception {
        try (var tools = open()) {
            var refused = org.junit.Assert.assertThrows(StudioQuery.OtherEndpointException.class,
                    () -> query(tools, "SELECT ?x { ?s :name ?n ; (lib:borrowed|lib:next)+ ?x }"));
            assertTrue(refused.getMessage(), refused.getMessage().contains("one property"));
        }
    }

    @Test
    public void leavesTextAloneWhenItTranslatesNames() {
        var renamed = new StudioRenamedRepository(library, java.util.Map.of("http://school/s/", "http://library/person/", "http://a", "http://b"));
        assertEquals("SELECT * { <http://library/person/1> ?p \"<http://school/s/1>\" , <http://b> , <http://abc> }",
                renamed.outgoing("SELECT * { <http://school/s/1> ?p \"<http://school/s/1>\" , <http://a> , <http://abc> }"));
    }

    @Test
    public void translatesShortenedNames() {
        var renamed = new StudioRenamedRepository(library, java.util.Map.of("http://x/a.b", "http://y/c"));
        assertEquals("\nSELECT ?s { ?s a <http://y/c>. ?s <http://x/d-1> 'x:a.b' ; <http://z/> _:n } # x:a.b",
                renamed.outgoing("# first\nPREFIX x: <http://x/>\nprefix : <http://z/>\nSELECT ?s { ?s a x:a.b. ?s x:d-1 'x:a.b' ; : _:n } # x:a.b"));
    }

    private void register(String url) throws Exception {
        ObjectNode source = JSON.createObjectNode().put("id", "library").put("label", "library").put("category", "kg-source").put("adapter", "sparql-http").put("enabled", true);
        source.putObject("config").put("endpointUrl", url).putArray("sameAs").addObject().put("here", "http://school/s/").put("there", "http://library/person/");
        Files.writeString(root.resolve("dyontop-sources.json"), "{\"schemaVersion\":1,\"sources\":[" + source + "]}");
    }

    private StudioWorkspaceTools open() throws Exception {
        return new StudioWorkspaceTools(StudioProjectOntology.open(root).draft(), "", "", data, null, null, data, root)
                .follow(() -> StudioWorkspaceTools.withPassword(StudioProjectOntology.open(root).draft(), null));
    }

    private static JsonNode query(StudioWorkspaceTools tools, String sparql) throws Exception {
        ObjectNode result = tools.run(StudioWorkspaceTools.Tool.QUERY, JSON.createObjectNode().put("query", P + sparql));
        assertTrue(result.toString(), result.path("ok").asBoolean());
        return result;
    }

    private static Set<String> rows(JsonNode result) {
        Set<String> found = new TreeSet<>();
        result.path("rows").forEach(row -> {
            StringBuilder text = new StringBuilder();
            row.forEach(cell -> text.append(text.length() == 0 ? "" : " ").append(cell.path("value").asText()));
            found.add(text.toString());
        });
        return found;
    }
}
