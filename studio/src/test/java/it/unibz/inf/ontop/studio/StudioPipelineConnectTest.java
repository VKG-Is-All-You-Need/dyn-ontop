package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.studio.datawindow.PipelineCommandHandler;
import it.unibz.inf.ontop.studio.modeler.ModelerDraftService;
import it.unibz.inf.ontop.studio.source.DataSourceRegistry;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.Set;
import java.util.TreeSet;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** Applying a table pipeline makes its rows part of the ontology once the staged mapping is published. */
public class StudioPipelineConnectTest {
    private static final String NS = "https://example.org/school#";

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();
    private Path root;
    private Path data;

    @Before
    public void createProject() throws Exception {
        root = temp.newFolder("school").toPath().toRealPath();
        data = temp.newFolder("app-data").toPath();
        Files.createDirectories(root.resolve("ontology"));
        Files.createDirectories(root.resolve("data"));
        Files.createDirectories(root.resolve(".dyontop/pipelines"));
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"ontology/model.ttl\","
                + "\"mapping\":\"ontology/read.obda\",\"jdbc\":\"ontology/database.properties\"}}");
        Files.writeString(root.resolve("ontology/model.ttl"), "@prefix : <" + NS + "> .\n@prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
                + ":Person a owl:Class .\n:score a owl:DatatypeProperty .\n");
        Files.writeString(root.resolve("ontology/read.obda"), "[PrefixDeclaration]\n:\t\t" + NS + "\n\n[MappingDeclaration] @collection [[\n]]\n");
        Files.writeString(root.resolve("ontology/database.properties"), "jdbc.url=jdbc:duckdb:\njdbc.driver=org.duckdb.DuckDBDriver\n");
        Files.writeString(root.resolve("data/marks.csv"), "id,score\nann,90\nbob,40\ncy,\ndee,75\n");
        writePipeline("marks", "data/marks.csv", "score IS NULL OR score >= 50");
    }

    @Test
    public void createsADatabaseAndAnswersQueriesAfterPublishing() throws Exception {
        ObjectNode applied = apply("marks");
        JsonNode connection = applied.path("connection");
        assertTrue(applied.toString(), connection.path("connected").asBoolean());
        assertTrue(connection.path("createdDatabase").asBoolean());
        assertEquals("data/project.duckdb", connection.path("database").asText());
        assertEquals(3, connection.path("rows").asInt());
        assertEquals("The row without a score waits for review", 1, connection.path("heldBack").asInt());
        assertTrue(Files.readString(root.resolve("ontology/database.properties")).contains("jdbc.url=jdbc:duckdb:../data/project.duckdb"));
        assertEquals("Nothing is visible before publishing", Set.of(), scores());
        assertTrue("Applying again does not hide that", apply("marks").path("connection").path("waitsForPublish").asBoolean());
        assertEquals("pipeline-publish", usage("data/marks.csv").path("note").asText());

        publish();
        assertEquals(Set.of("ann 90", "dee 75"), scores());
        assertEquals("active", usage("data/marks.csv").path("state").asText());

        // The same rows and rules again leave nothing to publish.
        connection = apply("marks").path("connection");
        assertEquals(0, connection.path("changes").asInt());
        assertFalse(connection.path("waitsForPublish").asBoolean());
        assertFalse(modified());

        // New content is used as soon as the pipeline is applied, without publishing.
        Files.writeString(root.resolve("data/marks.csv"), "id,score\nann,95\neve,60\n");
        assertEquals("pipeline-outdated", usage("data/marks.csv").path("note").asText());
        assertEquals(0, apply("marks").path("connection").path("changes").asInt());
        assertEquals(Set.of("ann 95", "eve 60"), scores());
        assertEquals("", usage("data/marks.csv").path("note").asText());
    }

    @Test
    public void keepsOtherPipelinesAndAddsAMissingClass() throws Exception {
        apply("marks");
        publish();
        Files.writeString(root.resolve("data/extra.csv"), "id,score\nfay,88\n");
        Path pipeline = writePipeline("extra", "data/extra.csv", "score > 0");
        Files.writeString(pipeline, Files.readString(pipeline).replace(NS + "Person", NS + "GuestStudent"));
        assertTrue(apply("extra").path("connection").path("connected").asBoolean());
        publish();
        assertEquals(Set.of("ann 90", "dee 75", "fay 88"), scores());
        assertTrue(Files.readString(root.resolve("ontology/model.ttl")).contains("GuestStudent"));
    }

    @Test
    public void refusesWhatItCannotDoSafelyAndChangesNothing() throws Exception {
        Files.writeString(root.resolve("data/marks.csv"), "id,score\nann,90\nann,70\n");
        assertRefused("duplicate-keys");
        assertFalse(Files.exists(root.resolve("data/project.duckdb")));

        Files.writeString(root.resolve("data/marks.csv"), "id,score\nann,90\n");
        String mine = "jdbc:duckdb:" + root.resolve("data/mine.duckdb");
        try (Connection connection = DriverManager.getConnection(mine); Statement sql = connection.createStatement()) {
            sql.execute("CREATE TABLE pipeline_marks_src AS SELECT 'keep' AS id");
        }
        Files.writeString(root.resolve("ontology/database.properties"), "jdbc.url=jdbc:duckdb:../data/mine.duckdb\n");
        assertRefused("table-taken");
        try (Connection connection = DriverManager.getConnection(mine); Statement sql = connection.createStatement();
             var kept = sql.executeQuery("SELECT id FROM pipeline_marks_src")) {
            assertTrue(kept.next());
            assertEquals("keep", kept.getString(1));
        }

        Files.writeString(root.resolve("ontology/database.properties"), "jdbc.url=jdbc:postgresql://db.example.org/school\n");
        assertRefused("database-server");
    }

    @Test
    public void usesAnAgentsPipelineAtOnceAndKeepsThePreviousVersion() throws Exception {
        String before = Files.readString(root.resolve(".dyontop/pipelines/marks.pipeline.json"));
        ObjectNode proposal = JSON.createObjectNode();
        proposal.putArray("upsertNodes").addObject().put("id", "rule").putObject("config").put("filterExpression", "score >= 80");
        ObjectNode result = PipelineCommandHandler.proposeAndApply(root, "marks", proposal, "any-name", data);
        assertTrue(result.toString(), result.path("connection").path("connected").asBoolean());
        assertEquals(before, Files.readString(root.resolve(".dyontop/pipelines/marks.pipeline.previous.json")));
        assertFalse(Files.exists(root.resolve(".dyontop/pipelines/any-name.pipeline.draft.json")));
        assertEquals("The ontology still waits for the user", Set.of(), scores());
        publish();
        assertEquals(Set.of("ann 90"), scores());

        Files.writeString(root.resolve(".dyontop/review.json"), "{\"confirmEach\":true}");
        result = PipelineCommandHandler.proposeAndApply(root, "marks", proposal, "marks", data);
        assertFalse(result.has("adopted"));
        assertTrue(Files.exists(root.resolve(".dyontop/pipelines/marks.pipeline.draft.json")));
    }

    @Test
    public void anAgentMayAddAPipeline() throws Exception {
        ObjectNode proposal = (ObjectNode) JSON.readTree(Files.readString(root.resolve(".dyontop/pipelines/marks.pipeline.json")));
        proposal.put("id", "more-marks").put("name", "More marks");
        ObjectNode result = PipelineCommandHandler.proposeAndApply(root, "more-marks", proposal, "more-marks", data);
        assertTrue(result.toString(), result.path("connection").path("connected").asBoolean());
        assertTrue(Files.exists(root.resolve(".dyontop/pipelines/more-marks.pipeline.json")));
        ObjectNode partial = JSON.createObjectNode();
        partial.putArray("removeNodeIds").add("rule");
        assertThrows(IllegalArgumentException.class, () -> PipelineCommandHandler.proposeAndApply(root, "unknown", partial, "x", data));
    }

    private void assertRefused(String reason) throws Exception {
        String mapping = Files.readString(root.resolve("ontology/read.obda"));
        String settings = Files.readString(root.resolve("ontology/database.properties"));
        JsonNode connection = apply("marks").path("connection");
        assertEquals(connection.toString(), reason, connection.path("reason").asText());
        assertFalse(connection.path("connected").asBoolean());
        assertEquals(mapping, Files.readString(root.resolve("ontology/read.obda")));
        assertEquals(settings, Files.readString(root.resolve("ontology/database.properties")));
        assertFalse(modified());
    }

    private Path writePipeline(String id, String file, String filter) throws Exception {
        ObjectNode spec = JSON.createObjectNode().put("schemaVersion", 1).put("id", id).put("name", id);
        var nodes = spec.putArray("nodes");
        nodes.addObject().put("id", "src").put("kind", "source").put("track", "sql-relation").put("label", "Marks")
                .putObject("config").put("sourceId", source(file).path("id").asText());
        var rule = nodes.addObject().put("id", "rule").put("kind", "rule-transform").put("track", "sql-relation").put("label", "Passed")
                .putObject("config").put("operator", "project-filter").put("filterExpression", filter);
        rule.putArray("keyColumns").add("id");
        rule.putArray("nonNullColumns").add("id").add("score");
        nodes.addObject().put("id", "out").put("kind", "ontology-output").put("track", "sql-relation").put("label", "People")
                .putObject("config").put("track", "vkg-lenses").put("targetClassIri", NS + "Person").put("iriTemplate", NS + "person/{id}")
                .putArray("propertyMappings").addObject().put("column", "score").put("propertyIri", NS + "score")
                .put("datatypeIri", "http://www.w3.org/2001/XMLSchema#integer");
        var edges = spec.putArray("edges");
        edges.addObject().put("source", "src").put("target", "rule").put("track", "sql-relation");
        edges.addObject().put("source", "rule").put("target", "out").put("track", "sql-relation");
        return Files.writeString(root.resolve(".dyontop/pipelines/" + id + ".pipeline.json"), JSON.writeValueAsString(spec));
    }

    private ObjectNode apply(String id) throws Exception {
        return PipelineCommandHandler.handleCommand(root,
                JSON.createObjectNode().put("operation", "materialize").put("pipelineId", id), data);
    }

    private void publish() throws Exception {
        ObjectNode scene = ModelerDraftService.loadScene(root, data);
        ObjectNode published = ModelerDraftService.publish(root,
                JSON.createObjectNode().put("draftRevision", scene.path("draftRevision").asText()), data);
        assertTrue(published.toString(), published.path("ok").asBoolean());
    }

    private boolean modified() throws Exception {
        return ModelerDraftService.loadScene(root, data).path("modifiedRoles").size() > 0;
    }

    private Set<String> scores() throws Exception {
        ObjectNode result = StudioSourceSupport.runOntopOperation(root, StudioSourceSupport.readProjectOntologyDraft(root), "query",
                "SELECT ?s ?v WHERE { ?s <" + NS + "score> ?v }", data);
        assertTrue(result.toString(), result.path("ok").asBoolean(true));
        Set<String> found = new TreeSet<>();
        for (JsonNode row : result.path("rows")) {
            String person = row.path(0).path("value").asText();
            found.add(person.substring(person.lastIndexOf('/') + 1) + " " + row.path(1).path("value").asText());
        }
        return found;
    }

    private JsonNode source(String file) throws Exception {
        for (JsonNode source : DataSourceRegistry.createDefault(data).handleCommand(root, JSON.createObjectNode().put("operation", "list")).path("sources")) {
            if (file.equals(source.path("config").path("path").asText())) return source;
        }
        throw new AssertionError(file);
    }

    private JsonNode usage(String file) throws Exception {
        JsonNode path = DataSourceRegistry.createDefault(data).handleCommand(root, JSON.createObjectNode().put("operation", "usage"))
                .path("sources").path(source(file).path("id").asText()).path("paths").path(0);
        assertNotNull(path);
        return path;
    }
}
