package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.studio.datawindow.OverrideStore;
import it.unibz.inf.ontop.studio.datawindow.PipelineCommandHandler;
import it.unibz.inf.ontop.studio.source.DataSourceRegistry;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** Facts found in documents are kept, reviewed once, and added only after the user approved them. */
public class StudioExtractionTest {
    private static final String NS = "https://example.org/school#";

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();
    private Path root;
    private Path data;
    private Path saved;

    @Before
    public void createProject() throws Exception {
        root = temp.newFolder("school").toPath().toRealPath();
        data = temp.newFolder("app-data").toPath();
        saved = root.resolve(".dyontop/pipelines/guide.extraction.json");
        Files.createDirectories(root.resolve(".dyontop/pipelines"));
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"model.ttl\",\"facts\":\"facts.nq\"}}");
        Files.writeString(root.resolve("facts.nq"), "<https://example.org/a> <https://example.org/b> \"kept\" .\n");
        Files.writeString(root.resolve("model.ttl"), "@prefix : <" + NS + "> . @prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
                + "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .\n"
                + ":Unit a owl:Class . :Course a owl:Class ; rdfs:subClassOf :Unit . :Teacher a owl:Class .\n"
                + ":taughtBy a owl:ObjectProperty ; rdfs:label \"is taught by\" ; rdfs:domain :Unit ; rdfs:range :Teacher .\n"
                + ":weeks a owl:DatatypeProperty ; rdfs:domain :Unit ; rdfs:range xsd:integer .\n");
        Files.writeString(root.resolve("guide.txt"), "School guide\n\nAlgebra runs for 12 weeks and has Ann Lee as its lecturer.\n");
        writePipeline("guide", "guide.txt");
    }

    private void writePipeline(String id, String document) throws Exception {
        String source = "";
        for (JsonNode item : DataSourceRegistry.createDefault(data).handleCommand(root, JSON.createObjectNode().put("operation", "list")).path("sources")) {
            if (document.equals(item.path("config").path("path").asText())) source = item.path("id").asText();
        }
        ObjectNode spec = JSON.createObjectNode().put("schemaVersion", 1).put("id", id).put("name", id);
        var nodes = spec.putArray("nodes");
        node(nodes.addObject(), "src", "source").put("sourceId", source);
        node(nodes.addObject(), "find", "llm-extract");
        node(nodes.addObject(), "check", "human-review");
        node(nodes.addObject(), "out", "ontology-output").put("track", "prov-facts");
        var edges = spec.putArray("edges");
        String[] steps = {"src", "find", "check", "out"};
        for (int i = 1; i < steps.length; i++) edges.addObject().put("source", steps[i - 1]).put("target", steps[i]).put("track", "rdf-facts");
        Files.writeString(root.resolve(".dyontop/pipelines/" + id + ".pipeline.json"), JSON.writeValueAsString(spec));
    }

    @Test
    public void keepsVerifiedFactsUntilTheUserDecides() throws Exception {
        reviewFirst();
        assertEquals("none", status().path("state").asText());
        assertEquals("extract-not-run", note());

        ObjectNode found = found();
        found.withArray("objects").addObject().put("id", "x").put("label", "Bob").put("classIri", NS + "Teacher").put("quote", "Bob teaches");
        found.withArray("values").addObject().put("object", "algebra").put("propertyIri", NS + "weeks").put("value", "Ann Lee").put("quote", "has Ann Lee as");
        ObjectNode result = submit(found);
        assertTrue(result.toString(), result.path("ok").asBoolean());
        assertEquals(4, result.path("accepted").asInt());
        assertEquals(2, result.path("rejected").size());
        assertTrue(result.path("rejected").toString(), result.path("rejected").path(0).asText().contains("the quote is not in one section"));
        assertTrue(result.path("rejected").toString(), result.path("rejected").path(1).asText().contains("not a valid"));

        ObjectNode status = status();
        assertEquals("agent", status.path("by").asText());
        assertEquals(4, status.path("waiting").asInt());
        assertEquals("extract-review", note());
        assertFalse("Nothing is added before the review", Files.readString(root.resolve("facts.nq")).contains("Algebra"));

        decide("value", "PATCH_AND_ACCEPT");
        decide("relation", "REJECT_ROW");
        // Submitting the same facts again keeps what the user decided.
        submit(found());
        status = status();
        assertEquals(1, status.path("approved").asInt());
        assertEquals(1, status.path("rejected").asInt());
        assertEquals("extract-review", note());

        ObjectNode applied = PipelineCommandHandler.handleCommand(root, JSON.createObjectNode()
                .put("operation", "materialize").put("pipelineId", "guide").put("scope", "facts"), data);
        assertTrue(applied.toString(), applied.path("factsUpdated").asBoolean());
        String facts = Files.readString(root.resolve("facts.nq"));
        assertTrue(facts.contains("\"kept\""));
        assertTrue(facts.contains("<" + NS + "weeks> \"12\"^^<http://www.w3.org/2001/XMLSchema#integer>"));
        assertTrue("The object a value belongs to comes with it", facts.contains("\"Algebra\""));
        assertFalse(facts.contains("<" + NS + "taughtBy>"));
        assertFalse(Files.exists(root.resolve("lenses.json")));
        assertEquals(2, status().path("applied").asInt());

        Files.writeString(root.resolve("guide.txt"), "Algebra now runs for 14 weeks.\n");
        assertTrue(status().path("documentChanged").asBoolean());
        assertEquals("What an agent found is not thrown away", 4, status().path("total").asInt());
    }

    @Test
    public void addsVerifiedFactsRightAwayAndTakesThemBack() throws Exception {
        String original = Files.readString(root.resolve("facts.nq"));
        ObjectNode result = submit(found());
        assertEquals(result.toString(), 4, result.path("added").asInt());
        assertEquals(4, status().path("applied").asInt());
        String added = Files.readString(root.resolve("facts.nq"));
        submit(found());
        assertEquals("Adding the same facts again changes nothing", added, Files.readString(root.resolve("facts.nq")));

        remove("value");
        assertEquals(3, status().path("applied").asInt());
        assertEquals(1, status().path("rejected").asInt());
        assertFalse(Files.readString(root.resolve("facts.nq")).contains(NS + "weeks"));
        submit(found());
        assertEquals("A fact the user removed stays away", 3, status().path("applied").asInt());

        // A corrected list replaces the facts it no longer contains.
        ObjectNode corrected = found();
        corrected.putArray("links");
        submit(corrected);
        assertFalse(Files.readString(root.resolve("facts.nq")).contains(NS + "taughtBy"));
        assertEquals(2, status().path("applied").asInt());

        // A relation can be added later to objects that are there already.
        submit(found());
        assertTrue(Files.readString(root.resolve("facts.nq")).contains(NS + "taughtBy"));

        remove("object");
        remove("object");
        assertEquals("Everything that was added is gone again", original.strip(), Files.readString(root.resolve("facts.nq")).strip());
    }

    @Test
    public void keepsLongListsAndSaysWhatEachEntryIsAbout() throws Exception {
        Files.writeString(root.resolve("model.ttl"), Files.readString(root.resolve("model.ttl"))
                + ":weeks rdfs:comment \"How long it runs\" .\n");
        StringBuilder text = new StringBuilder("School guide\n\n");
        ObjectNode found = found();
        for (int i = 10; i < 70; i++) {
            String quote = "Course C" + i + " runs for " + i + " weeks.";
            text.append(quote).append("\n\n");
            found.withArray("objects").addObject().put("id", "c" + i).put("label", "C" + i).put("classIri", NS + "Course").put("quote", quote);
            found.withArray("values").addObject().put("object", "c" + i).put("propertyIri", NS + "weeks").put("value", "" + i).put("quote", quote);
        }
        Files.writeString(root.resolve("guide.txt"), Files.readString(root.resolve("guide.txt")) + "\n" + text);
        ObjectNode result = submit(found);
        assertEquals(result.toString(), 124, result.path("accepted").asInt());
        assertEquals(result.toString(), 124, result.path("added").asInt());
        assertEquals(0, result.path("rejected").size());

        int checked = 0;
        for (JsonNode item : status().path("candidates")) {
            if (!"Algebra".equals(item.path("subjectName").asText())) continue;
            assertTrue(item.path("subject").asText().startsWith("https://"));
            if ("value".equals(item.path("kind").asText())) {
                assertEquals("12", item.path("value").asText());
                assertEquals("How long it runs", item.path("explanation").asText());
            }
            if ("relation".equals(item.path("kind").asText())) assertEquals("Ann Lee", item.path("value").asText());
            checked++;
        }
        assertEquals(3, checked);

        ObjectNode tooLong = found();
        for (int i = 0; i < 700; i++) tooLong.withArray("values").add(tooLong.path("values").path(0).deepCopy());
        assertTrue(submit(tooLong).path("rejected").toString().contains("Only the first 600 of 702"));
    }

    @Test
    public void pipelinesNeitherMixUpNorTakeAwayEachOthersObjects() throws Exception {
        Files.writeString(root.resolve("dyontop.json"), "{\"schemaVersion\":1,\"files\":{\"ontology\":\"model.ttl\",\"facts\":\"facts.nq\","
                + "\"mapping\":\"read.obda\",\"jdbc\":\"database.properties\"}}");
        Files.writeString(root.resolve("database.properties"), "jdbc.url=jdbc:duckdb:\njdbc.driver=org.duckdb.DuckDBDriver\n");
        Files.writeString(root.resolve("read.obda"), "[PrefixDeclaration]\n:\t\t" + NS + "\n\n[MappingDeclaration] @collection [[\n"
                + "mappingId\tteacher\ntarget\t\t:teacher/{id} a :Teacher .\nsource\t\tSELECT 1 AS id\n\n]]\n");
        Files.writeString(root.resolve("second.txt"), "Geometry takes 9 weeks.\n\nAlgebra takes 3 weeks online.\n");
        writePipeline("second", "second.txt");
        ObjectNode second = course(JSON.createObjectNode(), "Geometry", "9", "Geometry takes 9 weeks.");
        assertEquals(2, PipelineCommandHandler.submitExtraction(root, "second", second, data).path("added").asInt());

        // Geometry is now the only course with a name. Algebra is another one.
        assertEquals(4, submit(found()).path("added").asInt());
        String both = Files.readString(root.resolve("facts.nq"));
        assertEquals(1, subjects(both, "9").size());
        assertEquals(1, subjects(both, "12").size());
        assertFalse(subjects(both, "9").equals(subjects(both, "12")));

        // The second document describes Algebra too. Taking that back leaves what the first one says about it.
        PipelineCommandHandler.submitExtraction(root, "second", course(second, "Algebra", "3", "Algebra takes 3 weeks online."), data);
        String shared = Files.readString(root.resolve("facts.nq"));
        assertEquals(subjects(shared, "12"), subjects(shared, "3"));
        PipelineCommandHandler.submitExtraction(root, "second",
                course(JSON.createObjectNode(), "Geometry", "9", "Geometry takes 9 weeks."), data);
        assertEquals(withoutRunTimes(both), withoutRunTimes(Files.readString(root.resolve("facts.nq"))));
    }

    private static ObjectNode course(ObjectNode found, String name, String weeks, String quote) {
        found.withArray("objects").addObject().put("id", name).put("label", name).put("classIri", NS + "Course").put("quote", quote);
        found.withArray("values").addObject().put("object", name).put("propertyIri", NS + "weeks").put("value", weeks).put("quote", quote);
        return found;
    }

    private static String withoutRunTimes(String facts) {
        return facts.lines().filter(line -> !line.contains("prov#endedAtTime")).collect(java.util.stream.Collectors.joining("\n"));
    }

    private static java.util.Set<String> subjects(String facts, String weeks) {
        return facts.lines().filter(line -> line.contains("<" + NS + "weeks> \"" + weeks + "\""))
                .map(line -> line.split(" ")[0]).collect(java.util.stream.Collectors.toSet());
    }

    private void remove(String kind) throws Exception {
        for (JsonNode item : status().path("candidates")) {
            if (!kind.equals(item.path("kind").asText()) || !"applied".equals(item.path("state").asText())) continue;
            PipelineCommandHandler.handleCommand(root, JSON.createObjectNode().put("operation", "extraction-remove")
                    .put("pipelineId", "guide").put("choiceId", item.path("id").asText()), data);
            return;
        }
        throw new AssertionError("No added " + kind);
    }

    private void reviewFirst() throws Exception {
        Files.writeString(root.resolve(".dyontop/review.json"), "{\"schemaVersion\":1,\"confirmEach\":true}");
    }

    @Test
    public void explainsWhenNothingWasFoundAndNeverReplacesAResultWithNothing() throws Exception {
        ObjectNode none = submit(JSON.createObjectNode().put("note", "只有字段说明，没有具体课程。"));
        assertTrue(none.path("ok").asBoolean());
        assertEquals("只有字段说明，没有具体课程。", status().path("note").asText());
        assertEquals("extract-empty", note());

        submit(found());
        ObjectNode wrong = JSON.createObjectNode();
        wrong.putArray("objects").addObject().put("id", "x").put("label", "Bob").put("classIri", NS + "Teacher").put("quote", "Bob teaches");
        assertFalse(submit(wrong).path("ok").asBoolean());
        assertEquals(4, status().path("total").asInt());
    }

    @Test
    public void ruleResultsAreKeptAndFoundAgainAfterAChange() throws Exception {
        Files.writeString(root.resolve("guide.txt"), "Algebra is taught by Ann Lee.\n");
        ObjectNode first = PipelineCommandHandler.handleCommand(root, JSON.createObjectNode().put("operation", "extract").put("pipelineId", "guide"), data);
        assertEquals("rules", first.path("by").asText());
        assertEquals(3, first.path("total").asInt());
        String before = Files.readString(saved);
        preview();
        assertEquals("An unchanged document is not read again", before, Files.readString(saved));
        Files.writeString(root.resolve("guide.txt"), "Algebra is taught by Ann Lee.\nBiology is taught by Ann Lee.\n");
        preview();
        assertEquals(5, status().path("total").asInt());
    }

    private static ObjectNode node(ObjectNode node, String id, String kind) {
        return node.put("id", id).put("kind", kind).put("track", "rdf-facts").put("label", id).putObject("config");
    }

    private static ObjectNode found() {
        String quote = "Algebra runs for 12 weeks and has Ann Lee as its lecturer.";
        ObjectNode found = JSON.createObjectNode();
        var objects = found.putArray("objects");
        objects.addObject().put("id", "algebra").put("label", "Algebra").put("classIri", NS + "Course").put("quote", quote);
        objects.addObject().put("id", "ann").put("label", "Ann Lee").put("classIri", NS + "Teacher").put("quote", quote);
        found.putArray("links").addObject().put("from", "algebra").put("propertyIri", NS + "taughtBy").put("to", "ann").put("quote", quote);
        found.putArray("values").addObject().put("object", "algebra").put("propertyIri", NS + "weeks").put("value", "12").put("quote", "runs for 12 weeks");
        return found;
    }

    private ObjectNode submit(ObjectNode found) throws Exception {
        return PipelineCommandHandler.submitExtraction(root, "guide", found, data);
    }

    private ObjectNode status() throws Exception {
        return PipelineCommandHandler.handleCommand(root, JSON.createObjectNode().put("operation", "extraction").put("pipelineId", "guide"), data);
    }

    private void preview() throws Exception {
        PipelineCommandHandler.handleCommand(root, JSON.createObjectNode().put("operation", "preview").put("pipelineId", "guide"), data);
    }

    private void decide(String kind, String decision) throws Exception {
        for (JsonNode item : status().path("candidates")) {
            if (!kind.equals(item.path("kind").asText())) continue;
            OverrideStore.upsert(root, "guide", new OverrideStore.OverrideEntry(item.path("anchorKey").asText(), "check",
                            item.path("item").asText(), Map.of(), Map.of(), Map.of(), decision, "2026-12-30T00:00:00Z"),
                    status().path("overridesRevision").asText(), JSON);
        }
    }

    private String note() throws Exception {
        for (JsonNode source : DataSourceRegistry.createDefault(data).handleCommand(root, JSON.createObjectNode().put("operation", "usage")).path("sources")) {
            for (JsonNode path : source.path("paths")) if ("pipeline".equals(path.path("kind").asText())) return path.path("note").asText();
        }
        return "";
    }
}
