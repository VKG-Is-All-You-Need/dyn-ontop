package it.unibz.inf.ontop.studio.pipeline;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.common.hash.Hashing;
import it.unibz.inf.ontop.studio.StudioSourceSupport;
import it.unibz.inf.ontop.studio.source.SourceDescriptor;
import it.unibz.inf.ontop.studio.source.SourceKind;
import it.unibz.inf.ontop.studio.source.SourceManifestStore;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Model;
import org.eclipse.rdf4j.model.Statement;
import org.eclipse.rdf4j.model.impl.LinkedHashModel;
import org.eclipse.rdf4j.model.impl.SimpleValueFactory;
import org.eclipse.rdf4j.model.vocabulary.DCTERMS;
import org.eclipse.rdf4j.model.vocabulary.PROV;
import org.eclipse.rdf4j.model.vocabulary.RDF;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Date;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Processes Track B (rdf-facts) nodes: gathers grounded document extraction candidates with structured
 * verbatim quote anchors and materializes approved claims alongside W3C PROV-O provenance quads.
 */
public final class ProvenanceMaterializerVisitor {
    private static final SimpleValueFactory VALUES = SimpleValueFactory.getInstance();

    private ProvenanceMaterializerVisitor() {}

    /** Project-relative paths of the documents and graphs a pipeline takes facts from, or null when it has none. */
    static List<String> documents(Path projectRoot, PipelineSpec spec) throws Exception {
        Set<String> docPaths = new LinkedHashSet<>();
        for (PipelineSpec.PipelineNode node : spec.nodes) {
            if (!"rdf-facts".equals(node.track) || !"source".equals(node.kind)) continue;
            String sourceId = node.config.path("sourceId").asText("").trim();
            if (sourceId.isEmpty()) continue;
            SourceDescriptor descriptor = SourceManifestStore.findById(projectRoot, sourceId);
            if (descriptor == null) continue;
            if (descriptor.kind() == SourceKind.UNSTRUCTURED_CORPUS || descriptor.kind() == SourceKind.EXTERNAL_KG) {
                String rel = descriptor.config().path("path").asText("").trim();
                if (!rel.isEmpty()) {
                    docPaths.add(rel);
                }
            }
        }
        return docPaths.isEmpty() ? null : List.copyOf(docPaths);
    }

    /** The candidates of a pipeline: what was saved for the current documents, or found again when they changed. */
    public static ObjectNode collectCandidates(Path projectRoot,
                                               PipelineSpec spec,
                                               Path dataDir,
                                               ObjectMapper mapper) throws Exception {
        if (documents(projectRoot, spec) == null) {
            ObjectNode empty = mapper.createObjectNode()
                    .put("ok", true)
                    .put("reviewId", "")
                    .put("sourceSize", 0)
                    .put("limited", false);
            empty.putArray("evidence");
            empty.putArray("choices");
            return empty;
        }
        return ExtractionStore.candidates(projectRoot, spec, dataDir, mapper);
    }

    /**
     * Merges approved candidate facts and emits W3C PROV-O statements using RDF4J's PROV vocabulary
     * into a new N-Quads snapshot (preserving all prior facts and dcterms:source / rdf:Statement triples).
     */
    public static String materializeWithProvO(String existingFactsNQuads,
                                              String pipelineId,
                                              String semanticDigest,
                                              JsonNode reviewPayload,
                                              Set<String> approvedChoiceIds,
                                              Instant timestamp) throws Exception {
        return materializeWithProvO(existingFactsNQuads, pipelineId, semanticDigest, reviewPayload, approvedChoiceIds, Set.of(), timestamp);
    }

    /** @param addedChoiceIds entries that are in the facts already; others may build on them, but they are not written again. */
    public static String materializeWithProvO(String existingFactsNQuads,
                                              String pipelineId,
                                              String semanticDigest,
                                              JsonNode reviewPayload,
                                              Set<String> approvedChoiceIds,
                                              Set<String> addedChoiceIds,
                                              Instant timestamp) throws Exception {
        Model merged = new LinkedHashModel();
        if (existingFactsNQuads != null && !existingFactsNQuads.isBlank()) {
            merged.addAll(StudioSourceSupport.readFactsNQuads(existingFactsNQuads));
        }
        String ns = StudioSourceSupport.sourceNamespace();
        IRI activityIri = VALUES.createIRI(ns + "activity/pipeline/" +
                PipelineSpec.sqlSafeIdentifierPart(pipelineId) + "/" +
                (semanticDigest.length() > 16 ? semanticDigest.substring(0, 16) : semanticDigest));
        Date when = Date.from(timestamp == null ? Instant.now() : timestamp);

        int emittedClaims = 0;
        JsonNode choices = reviewPayload == null ? null : reviewPayload.path("choices");
        if (choices != null && choices.isArray() && approvedChoiceIds != null && !approvedChoiceIds.isEmpty()) {
            for (JsonNode choice : choices) {
                String choiceId = choice.path("choiceId").asText("");
                if (!approvedChoiceIds.contains(choiceId)) continue;
                boolean reqSatisfied = true;
                for (JsonNode req : choice.path("requires")) {
                    if (!approvedChoiceIds.contains(req.asText()) && !addedChoiceIds.contains(req.asText())) {
                        reqSatisfied = false;
                        break;
                    }
                }
                if (!reqSatisfied) continue;

                String factsText = choice.path("factsNQuads").asText("");
                Model choiceFacts = StudioSourceSupport.readFactsNQuads(factsText);
                merged.addAll(choiceFacts);

                String sectionIriStr = choice.path("sectionIri").asText("").trim();
                String quote = choice.path("verbatimQuote").asText("").trim();
                String subjectIriStr = choice.path("subjectIri").asText("").trim();
                String anchorLoc = choice.path("anchorLocation").asText("").trim();

                IRI sectionIri = sectionIriStr.isEmpty() ? null : VALUES.createIRI(sectionIriStr);
                if (sectionIri != null) {
                    merged.add(sectionIri, RDF.TYPE, PROV.ENTITY);
                    if (!anchorLoc.isEmpty()) {
                        merged.add(sectionIri, StudioSourceSupport.sourceEvidenceLocationPredicate(),
                                VALUES.createLiteral(anchorLoc));
                    }
                }
                IRI provEntity = provenance(pipelineId, choice);
                merged.add(provEntity, RDF.TYPE, PROV.ENTITY);
                merged.add(provEntity, PROV.WAS_GENERATED_BY, activityIri);
                merged.add(provEntity, PROV.GENERATED_AT_TIME, VALUES.createLiteral(when));
                if (sectionIri != null) {
                    merged.add(provEntity, PROV.WAS_DERIVED_FROM, sectionIri);
                    merged.add(provEntity, DCTERMS.SOURCE, sectionIri);
                }
                if (!quote.isEmpty()) {
                    merged.add(provEntity, PROV.VALUE, VALUES.createLiteral(quote));
                }
                if (!subjectIriStr.isEmpty() && !subjectIriStr.startsWith("_:")) {
                    IRI subj = VALUES.createIRI(subjectIriStr);
                    merged.add(subj, PROV.WAS_GENERATED_BY, activityIri);
                    if (sectionIri != null) {
                        merged.add(subj, PROV.WAS_DERIVED_FROM, sectionIri);
                    }
                }
                for (Statement st : choiceFacts) {
                    if (st.getObject().equals(RDF.STATEMENT) && st.getSubject() instanceof IRI) {
                        IRI claim = (IRI) st.getSubject();
                        merged.add(claim, RDF.TYPE, PROV.ENTITY);
                        merged.add(claim, PROV.WAS_GENERATED_BY, activityIri);
                        if (sectionIri != null) {
                            merged.add(claim, PROV.WAS_DERIVED_FROM, sectionIri);
                        }
                    }
                }
                emittedClaims++;
            }
        }
        if (emittedClaims > 0) {
            merged.add(activityIri, RDF.TYPE, PROV.ACTIVITY);
            merged.add(activityIri, PROV.ENDED_AT_TIME, VALUES.createLiteral(when));
        }
        return StudioSourceSupport.writeFactsNQuads(merged);
    }

    private static IRI provenance(String pipelineId, JsonNode choice) {
        return VALUES.createIRI(StudioSourceSupport.sourceNamespace() + "prov/" + Hashing.sha256().hashString(
                pipelineId + "\n" + choice.path("choiceId").asText("") + "\n" + choice.path("sectionIri").asText("").trim()
                        + "\n" + choice.path("verbatimQuote").asText("").trim(), StandardCharsets.UTF_8));
    }

    /**
     * Takes one added fact out again together with its source, leaving everything the kept ones still need.
     *
     * @param kept added facts of this pipeline that stay
     * @param others added facts of the other pipelines, which may describe the same objects
     */
    static void remove(Model facts, String pipelineId, JsonNode choice, List<JsonNode> kept, List<JsonNode> others) throws Exception {
        Model needed = new LinkedHashModel();
        for (JsonNode other : kept) needed.addAll(StudioSourceSupport.readFactsNQuads(other.path("factsNQuads").asText("")));
        Model foreign = new LinkedHashModel();
        for (JsonNode other : others) foreign.addAll(StudioSourceSupport.readFactsNQuads(other.path("factsNQuads").asText("")));
        String section = choice.path("sectionIri").asText("").trim();
        String activities = StudioSourceSupport.sourceNamespace() + "activity/pipeline/";
        String ownActivities = activities + PipelineSpec.sqlSafeIdentifierPart(pipelineId) + "/";
        Model own = StudioSourceSupport.readFactsNQuads(choice.path("factsNQuads").asText(""));
        facts.remove(provenance(pipelineId, choice), null, null);
        for (Statement fact : own) {
            if (!needed.contains(fact) && !foreign.contains(fact)) facts.remove(fact.getSubject(), fact.getPredicate(), fact.getObject());
        }
        for (var subject : Set.copyOf(own.subjects())) {
            if (needed.contains(subject, null, null)) continue;
            for (var activity : Set.copyOf(facts.filter(subject, PROV.WAS_GENERATED_BY, null).objects())) {
                if (activity.stringValue().startsWith(ownActivities)) facts.remove(subject, PROV.WAS_GENERATED_BY, activity);
            }
            if (!section.isEmpty() && !foreign.contains(subject, DCTERMS.SOURCE, VALUES.createIRI(section))) {
                facts.remove(subject, PROV.WAS_DERIVED_FROM, VALUES.createIRI(section));
            }
            if (!foreign.contains(subject, null, null)) facts.remove(subject, RDF.TYPE, PROV.ENTITY);
        }
        if (!section.isEmpty() && !facts.contains(null, null, VALUES.createIRI(section))) facts.remove(VALUES.createIRI(section), null, null);
        for (var activity : Set.copyOf(facts.filter(null, RDF.TYPE, PROV.ACTIVITY).subjects())) {
            boolean ours = activity.stringValue().startsWith(activities);
            if (ours && !facts.contains(null, PROV.WAS_GENERATED_BY, activity)) facts.remove(activity, null, null);
        }
    }

    public static ArrayNode summarizeProvO(String factsNQuads, ObjectMapper mapper) {
        ArrayNode summary = mapper.createArrayNode();
        try {
            Model model = StudioSourceSupport.readFactsNQuads(factsNQuads);
            for (Statement st : model.filter(null, PROV.WAS_DERIVED_FROM, null)) {
                ObjectNode row = summary.addObject()
                        .put("entity", st.getSubject().stringValue())
                        .put("derivedFrom", st.getObject().stringValue());
                model.filter(st.getSubject(), PROV.VALUE, null).objects().stream().findFirst()
                        .ifPresent(v -> row.put("quote", v.stringValue()));
                model.filter(st.getSubject(), PROV.WAS_GENERATED_BY, null).objects().stream().findFirst()
                        .ifPresent(v -> row.put("activity", v.stringValue()));
                if (summary.size() >= 100) break;
            }
        } catch (Exception ignored) {
            // Best-effort summary.
        }
        return summary;
    }
}
