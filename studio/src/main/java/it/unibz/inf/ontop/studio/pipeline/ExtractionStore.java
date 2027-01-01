package it.unibz.inf.ontop.studio.pipeline;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.common.hash.Hashing;
import it.unibz.inf.ontop.studio.StudioSourceSupport;
import it.unibz.inf.ontop.studio.modeler.OntologyTurtleCodec;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * Keeps the facts found in the documents of a pipeline at .dyontop/pipelines/&lt;id&gt;.extraction.json, so that they are
 * found once and then reviewed. Facts an agent submitted stay until somebody submits new ones. Facts the built-in
 * sentence rules found are looked for again when a document or the ontology changes.
 */
public final class ExtractionStore {
    public static final String AGENT = "agent";
    public static final String RULES = "rules";
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
    private static final int MAX_NOTE = 600;

    private ExtractionStore() {}

    /** The candidates to review. A pipeline that has not been saved yet leaves no file behind. */
    static ObjectNode candidates(Path root, PipelineSpec spec, Path dataDir, ObjectMapper mapper) throws Exception {
        ObjectNode saved = load(root, spec.id, mapper);
        if (saved != null && (AGENT.equals(saved.path("by").asText()) || current(root, spec, saved, mapper))) {
            return (ObjectNode) saved.path("review").deepCopy();
        }
        boolean keep = Files.isRegularFile(PipelineStore.pipelinePath(root, spec.id), LinkOption.NOFOLLOW_LINKS);
        return find(root, spec, dataDir, keep, mapper);
    }

    /** Looks for facts with the built-in sentence rules. */
    public static ObjectNode find(Path root, PipelineSpec spec, Path dataDir, boolean keep, ObjectMapper mapper) throws Exception {
        List<String> documents = requireDocuments(root, spec);
        ObjectNode review = StudioSourceSupport.extractDocumentReviewCandidates(
                StudioSourceSupport.readProjectOntologyDraft(root), root, documents, dataDir);
        if (keep) save(root, spec, RULES, "", review, documents, mapper);
        return review;
    }

    /** Checks facts an agent found against the documents and the ontology, and keeps the ones that hold. */
    public static ObjectNode submit(Path root, PipelineSpec spec, JsonNode found, Path dataDir, ObjectMapper mapper) throws Exception {
        List<String> documents = requireDocuments(root, spec);
        String note = found.path("note").asText("").strip();
        int entries = found.path("objects").size() + found.path("links").size() + found.path("values").size();
        if (entries == 0 && note.isEmpty()) {
            throw new IllegalArgumentException("Supply objects, links or values. If the documents state nothing that fits the ontology, say why in note.");
        }
        List<String> problems = new ArrayList<>();
        ObjectNode review = StudioSourceSupport.extractDocumentReviewCandidates(
                StudioSourceSupport.readProjectOntologyDraft(root), root, documents, dataDir, found, problems);
        int accepted = review.path("choices").size();
        ObjectNode out = mapper.createObjectNode().put("ok", accepted > 0 || entries == 0)
                .put("pipelineId", spec.id).put("submitted", entries).put("accepted", accepted);
        ArrayNode rejected = out.putArray("rejected");
        problems.forEach(rejected::add);
        if (!out.path("ok").asBoolean()) {
            return out.put("message", "None of the entries could be verified, so the earlier result was kept. Fix the entries in rejected and submit again.");
        }
        if (ReviewMode.automatic(root)) withdrawMissing(root, spec, review, mapper);
        save(root, spec, AGENT, note.length() > MAX_NOTE ? note.substring(0, MAX_NOTE) : note, review, documents, mapper);
        return out;
    }

    /** What was found and what the user decided about it. Never looks for facts itself. */
    public static ObjectNode status(Path root, PipelineSpec spec, java.util.Map<String, String> decisions,
                                    java.util.function.Function<JsonNode, String> anchor, ObjectMapper mapper) throws Exception {
        ObjectNode out = mapper.createObjectNode().put("ok", true).put("pipelineId", spec.id)
                .put("automatic", ReviewMode.automatic(root));
        ObjectNode saved = load(root, spec.id, mapper);
        out.put("state", saved == null ? "none" : "found");
        ArrayNode items = out.putArray("candidates");
        int approved = 0;
        int rejected = 0;
        int applied = 0;
        if (saved != null) {
            out.put("by", saved.path("by").asText()).put("at", saved.path("at").asText()).put("note", saved.path("note").asText());
            out.put("documentChanged", !documentVersions(root, spec, mapper).equals(saved.path("documents")));
            JsonNode project = StudioSourceSupport.readProjectOntologyDraft(root).path("documents");
            var facts = StudioSourceSupport.readFactsNQuads(project.path("facts").asText(""));
            java.util.Map<String, String> explanations = explanations(project.path("ontology").asText(""));
            java.util.Map<String, String> names = new java.util.HashMap<>();
            for (JsonNode choice : saved.path("review").path("choices")) {
                if (kind(choice).equals("object")) names.putIfAbsent(subject(choice), choice.path("item").asText());
            }
            for (JsonNode choice : saved.path("review").path("choices")) {
                String key = anchor.apply(choice);
                String decision = decisions.getOrDefault(key, "");
                boolean done = applied(facts, choice);
                String state = done ? "applied" : decision.equals("PATCH_AND_ACCEPT") ? "approved" : decision.equals("REJECT_ROW") ? "rejected" : "waiting";
                applied += done ? 1 : 0;
                approved += state.equals("approved") ? 1 : 0;
                rejected += state.equals("rejected") ? 1 : 0;
                String id = choice.path("choiceId").asText();
                String subject = subject(choice);
                // The saved text of a relation or value reads "subject → value".
                String text = choice.path("item").asText();
                String name = names.getOrDefault(subject, text.split(" → ", 2)[0]);
                String value = text.startsWith(name + " → ") ? text.substring(name.length() + 3) : choice.path("objectValue").asText();
                ObjectNode item = items.addObject().put("id", id).put("anchorKey", key).put("state", state)
                        .put("kind", kind(choice))
                        .put("subject", subject).put("subjectName", name).put("value", kind(choice).equals("object") ? "" : value)
                        .put("explanation", explanations.getOrDefault(choice.path("predicateOrClass").asText(), ""))
                        .put("item", choice.path("item").asText()).put("meaning", choice.path("alignment").asText().split(" · ")[0])
                        .put("quote", choice.path("verbatimQuote").asText())
                        .put("file", choice.path("sourceFile").asText()).put("location", choice.path("anchorLocation").asText());
                item.set("requires", choice.path("requires").deepCopy());
            }
        }
        return out.put("total", items.size()).put("approved", approved).put("rejected", rejected).put("applied", applied)
                .put("waiting", items.size() - approved - rejected - applied);
    }

    private static String kind(JsonNode choice) {
        String id = choice.path("choiceId").asText();
        return id.contains(":") ? id.substring(0, id.indexOf(':')) : "object";
    }

    /** An object that existed before is only named in the text of its entry. */
    private static String subject(JsonNode choice) {
        String iri = choice.path("subjectIri").asText();
        String[] parts = choice.path("alignment").asText().split(" · ", 2);
        return iri.isEmpty() && parts.length == 2 ? parts[1] : iri;
    }

    /** What the ontology says about its classes and properties. Empty while the ontology cannot be read. */
    private static java.util.Map<String, String> explanations(String ontology) {
        java.util.Map<String, String> out = new java.util.HashMap<>();
        try {
            for (var statement : OntologyTurtleCodec.parseRdfModel(ontology).filter(null, org.eclipse.rdf4j.model.vocabulary.RDFS.COMMENT, null)) {
                out.putIfAbsent(statement.getSubject().stringValue(), statement.getObject().stringValue());
            }
        } catch (Exception e) {
            return java.util.Map.of();
        }
        return out;
    }

    /** Takes added facts out again, together with the ones that need them. Returns the entries that were removed. */
    public static List<JsonNode> withdraw(Path root, PipelineSpec spec, String choiceId, ObjectMapper mapper) throws Exception {
        ObjectNode saved = load(root, spec.id, mapper);
        if (saved == null) throw new IllegalArgumentException("Nothing has been extracted for this pipeline.");
        java.util.Set<String> ids = new java.util.LinkedHashSet<>(List.of(choiceId));
        for (JsonNode choice : saved.path("review").path("choices")) {
            for (JsonNode needed : choice.path("requires")) if (ids.contains(needed.asText())) ids.add(choice.path("choiceId").asText());
        }
        return withdraw(root, spec, saved.path("review").path("choices"), ids, mapper);
    }

    /** What an earlier submission added and the new one no longer contains was corrected, so it is taken out. */
    private static void withdrawMissing(Path root, PipelineSpec spec, ObjectNode review, ObjectMapper mapper) throws Exception {
        ObjectNode saved = load(root, spec.id, mapper);
        if (saved == null) return;
        java.util.Map<String, String> now = new java.util.HashMap<>();
        review.path("choices").forEach(choice -> now.put(choice.path("choiceId").asText(), choice.path("factsNQuads").asText()));
        java.util.Set<String> gone = new java.util.LinkedHashSet<>();
        for (JsonNode choice : saved.path("review").path("choices")) {
            String id = choice.path("choiceId").asText();
            // The same entry may be about another object now, such as one of a database connected since.
            if (!now.containsKey(id) || !StudioSourceSupport.readFactsNQuads(now.get(id))
                    .equals(StudioSourceSupport.readFactsNQuads(choice.path("factsNQuads").asText()))) gone.add(id);
        }
        if (!gone.isEmpty()) withdraw(root, spec, saved.path("review").path("choices"), gone, mapper);
    }

    private static List<JsonNode> withdraw(Path root, PipelineSpec spec, JsonNode choices, java.util.Set<String> ids,
                                           ObjectMapper mapper) throws Exception {
        String path = StudioSourceSupport.readProjectOntologyStatus(root).path("config").path("files").path("facts").asText("facts.nq");
        Path file = StudioSourceSupport.projectLocalFile(root, path);
        List<JsonNode> removed = new ArrayList<>();
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) return removed;
        var facts = StudioSourceSupport.readFactsNQuads(new String(
                StudioSourceSupport.readProjectBytes(file, StudioSourceSupport.maxWorkspaceBytes()), StandardCharsets.UTF_8));
        List<JsonNode> kept = new ArrayList<>();
        for (JsonNode choice : choices) {
            if (!applied(facts, choice)) continue;
            (ids.contains(choice.path("choiceId").asText()) ? removed : kept).add(choice);
        }
        List<JsonNode> others = removed.isEmpty() ? List.of() : addedElsewhere(root, spec.id, facts, mapper);
        for (JsonNode choice : removed) ProvenanceMaterializerVisitor.remove(facts, spec.id, choice, kept, others);
        if (!removed.isEmpty()) StudioSourceSupport.atomicWriteUtf8(file, StudioSourceSupport.writeFactsNQuads(facts));
        return removed;
    }

    private static List<JsonNode> addedElsewhere(Path root, String pipelineId, org.eclipse.rdf4j.model.Model facts,
                                                 ObjectMapper mapper) throws Exception {
        List<JsonNode> out = new ArrayList<>();
        String suffix = ".extraction.json";
        try (var files = Files.newDirectoryStream(StudioSourceSupport.projectLocalFile(root, PipelineStore.PIPELINES_DIR), "*" + suffix)) {
            for (Path file : files) {
                String id = file.getFileName().toString().replace(suffix, "");
                ObjectNode saved = id.equals(pipelineId) || !PipelineSpec.isValidPipelineId(id) ? null : load(root, id, mapper);
                if (saved == null) continue;
                for (JsonNode choice : saved.path("review").path("choices")) if (applied(facts, choice)) out.add(choice);
            }
        }
        return out;
    }

    /** Whether everything an entry states is already in the facts. */
    public static boolean applied(org.eclipse.rdf4j.model.Model facts, JsonNode choice) throws Exception {
        return facts.containsAll(StudioSourceSupport.readFactsNQuads(choice.path("factsNQuads").asText("")));
    }

    private static void save(Path root, PipelineSpec spec, String by, String note, ObjectNode review,
                             List<String> documents, ObjectMapper mapper) throws Exception {
        ObjectNode out = mapper.createObjectNode().put("schemaVersion", 1).put("pipelineId", spec.id)
                .put("by", by).put("at", Instant.now().toString()).put("note", note).put("ontology", ontologyVersion(root));
        out.set("documents", documentVersions(root, spec, mapper));
        ObjectNode kept = review.deepCopy();
        // The text of every section can be read from the document again.
        kept.putArray("evidence");
        out.set("review", kept);
        String json = mapper.writerWithDefaultPrettyPrinter().writeValueAsString(out) + "\n";
        if (json.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) throw new IllegalArgumentException("The found facts exceed 2 MiB.");
        StudioSourceSupport.ensureProjectDirectory(root, PipelineStore.PIPELINES_DIR);
        StudioSourceSupport.atomicWriteUtf8(path(root, spec.id), json);
    }

    private static ObjectNode load(Path root, String pipelineId, ObjectMapper mapper) throws Exception {
        Path file = path(root, pipelineId);
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) return null;
        JsonNode saved = mapper.readTree(StudioSourceSupport.readProjectBytes(file, MAX_BYTES));
        return saved != null && saved.path("schemaVersion").asInt() == 1 && saved.path("review").isObject() ? (ObjectNode) saved : null;
    }

    private static Path path(Path root, String pipelineId) throws Exception {
        if (!PipelineSpec.isValidPipelineId(pipelineId)) throw new IllegalArgumentException("Invalid pipeline id: " + pipelineId);
        return StudioSourceSupport.projectLocalFile(root, PipelineStore.PIPELINES_DIR + "/" + pipelineId + ".extraction.json");
    }

    private static boolean current(Path root, PipelineSpec spec, JsonNode saved, ObjectMapper mapper) throws Exception {
        return saved.path("ontology").asText().equals(ontologyVersion(root))
                && documentVersions(root, spec, mapper).equals(saved.path("documents"));
    }

    private static String ontologyVersion(Path root) {
        return Hashing.sha256().hashString(StudioSourceSupport.readProjectOntologyDraft(root).path("documents").path("ontology").asText(""),
                StandardCharsets.UTF_8).toString();
    }

    private static ArrayNode documentVersions(Path root, PipelineSpec spec, ObjectMapper mapper) throws Exception {
        ArrayNode out = mapper.createArrayNode();
        List<String> documents = ProvenanceMaterializerVisitor.documents(root, spec);
        if (documents == null) return out;
        for (String document : documents) {
            Path file = StudioSourceSupport.projectLocalFile(root, document);
            out.addObject().put("path", document).put("sha256", !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) ? ""
                    : Hashing.sha256().hashBytes(StudioSourceSupport.readProjectBytes(file, MAX_DOCUMENT_BYTES)).toString());
        }
        return out;
    }

    private static List<String> requireDocuments(Path root, PipelineSpec spec) throws Exception {
        List<String> documents = ProvenanceMaterializerVisitor.documents(root, spec);
        if (documents == null) throw new IllegalArgumentException("This pipeline has no document step with a selected document.");
        return documents;
    }
}
