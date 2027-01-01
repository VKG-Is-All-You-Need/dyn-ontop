package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.studio.function.FunctionActionDraftService;
import it.unibz.inf.ontop.studio.source.QuerySources;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Model;
import org.eclipse.rdf4j.model.Resource;
import org.eclipse.rdf4j.model.Statement;
import org.eclipse.rdf4j.model.Value;
import org.eclipse.rdf4j.model.vocabulary.RDF;
import org.eclipse.rdf4j.model.vocabulary.RDFS;
import org.eclipse.rdf4j.query.QueryLanguage;
import org.eclipse.rdf4j.query.algebra.StatementPattern;
import org.eclipse.rdf4j.query.algebra.helpers.AbstractQueryModelVisitor;
import org.eclipse.rdf4j.query.parser.QueryParserUtil;
import org.semanticweb.owlapi.model.AxiomType;
import org.semanticweb.owlapi.model.parameters.Imports;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;

/**
 * What a query has to do with the rest of the project: the classes and properties it asks for, the data it reads,
 * the functions that compute those properties, and the Actions that work on those objects.
 */
final class StudioQueryUses {
    /** Turns SPARQL into the plan Ontop would run. */
    interface Planner {
        String plan(String sparql) throws Exception;
    }

    /** The registered SPARQL endpoints that know the classes and properties of a query. */
    interface Endpoints {
        StudioFederation.Plan of(String sparql) throws Exception;
    }

    private final Planner planner;
    private final Endpoints endpoints;
    private final QuerySources sources;
    private final Map<String, String> labels = new HashMap<>();
    private final ObjectNode behavior;
    /** Each class with the classes directly below it. */
    private final Map<String, Set<String>> below = new HashMap<>();
    /** Whether a class or property has any data. Asking Ontop also covers what follows from the ontology. */
    private final Map<String, Boolean> filled = new HashMap<>();

    StudioQueryUses(Path root, Path dataDir, Planner planner, Endpoints endpoints) throws Exception {
        this.planner = planner;
        this.endpoints = endpoints;
        sources = new QuerySources(root, dataDir);
        ObjectNode vocabulary = StudioSourceSupport.readProjectOntologyVocabulary(root);
        for (String kind : List.of("classes", "properties")) {
            vocabulary.path(kind).forEach(term -> labels.put(term.path("iri").asText(), term.path("label").asText()));
        }
        StudioObjectReader.ontology(StudioSourceSupport.readProjectOntologyDraft(root)).ifPresent(ontology ->
                ontology.axioms(AxiomType.SUBCLASS_OF, Imports.INCLUDED)
                        .filter(axiom -> axiom.getSubClass().isNamed() && axiom.getSuperClass().isNamed())
                        .forEach(axiom -> below.computeIfAbsent(axiom.getSuperClass().asOWLClass().getIRI().toString(), iri -> new LinkedHashSet<>())
                                .add(axiom.getSubClass().asOWLClass().getIRI().toString())));
        behavior = FunctionActionDraftService.loadScene(root, dataDir);
    }

    ObjectNode of(String sparql) throws Exception {
        List<StatementPattern> patterns = new ArrayList<>();
        QueryParserUtil.parseQuery(QueryLanguage.SPARQL, sparql, null).getTupleExpr().visit(new AbstractQueryModelVisitor<RuntimeException>() {
            @Override public void meet(StatementPattern pattern) { patterns.add(pattern); }
        });
        Set<String> classes = new LinkedHashSet<>();
        Set<String> properties = new LinkedHashSet<>();
        for (StatementPattern pattern : patterns) {
            Value predicate = pattern.getPredicateVar().getValue();
            Value object = pattern.getObjectVar().getValue();
            if (RDF.TYPE.equals(predicate)) {
                if (object instanceof IRI) classes.add(object.stringValue());
            } else if (predicate instanceof IRI) properties.add(predicate.stringValue());
        }

        StudioFederation.Plan others = endpoints.of(sparql);
        ObjectNode out = JSON.createObjectNode();
        ArrayNode missing = JSON.createArrayNode();
        ArrayNode shown = out.putArray("classes");
        for (String iri : classes) {
            shown.add(term(iri));
            if (!hasData(iri, true) && !others.providers.containsKey(iri)) missing.add(term(iri));
        }
        shown = out.putArray("properties");
        for (String iri : properties) {
            shown.add(term(iri));
            if (!hasData(iri, false) && !others.providers.containsKey(iri)) missing.add(term(iri));
        }
        String plan = planner.plan(sparql);
        // Only together with the other endpoints does every pattern have data, so the plan of the whole query says nothing then.
        ArrayNode data = isEmpty(plan) && others.members.isEmpty() ? JSON.createArrayNode()
                : sources.of(others.members.isEmpty() ? plan : ownPlans(classes, properties), matched(patterns, sources.facts()));
        for (StudioFederation.Member member : others.members) {
            data.addObject().put("id", member.id).put("label", member.label).put("category", "kg-source").putArray("tables");
        }
        out.set("sources", data);

        ArrayNode functions = out.putArray("functions");
        for (JsonNode function : behavior.path("functions")) {
            String output = function.path("outputPropertyIri").asText();
            if (properties.contains(output)) {
                ObjectNode item = function(function);
                item.set("computes", term(output));
                functions.add(item);
            }
        }
        ArrayNode actions = out.putArray("actions");
        for (JsonNode action : behavior.path("actions")) {
            // An Action for a class also works on the objects of its subclasses.
            if (Collections.disjoint(withSubclasses(Set.of(action.path("targetClassIri").asText())), classes)) continue;
            String iri = action.path("actionIri").asText();
            ObjectNode item = actions.addObject().put("iri", iri).put("label", StudioSourceSupport.humanizeIri(iri))
                    .put("version", action.path("actionVersion").asText());
            ArrayNode guards = item.putArray("functions");
            for (JsonNode guard : action.path("functionGuards")) {
                for (JsonNode function : behavior.path("functions")) {
                    if (guard.asText().equals(function.path("id").asText())) guards.add(function(function));
                }
            }
        }
        out.set("missing", missing);
        return out;
    }

    private String ownPlans(Set<String> classes, Set<String> properties) throws Exception {
        StringBuilder plans = new StringBuilder();
        for (String iri : classes) if (hasData(iri, true)) plans.append(planner.plan("SELECT ?s { ?s a <" + iri + "> }")).append('\n');
        for (String iri : properties) if (hasData(iri, false)) plans.append(planner.plan("SELECT ?s ?o { ?s <" + iri + "> ?o }")).append('\n');
        return plans.toString();
    }

    private Set<String> withSubclasses(Set<String> classes) {
        Set<String> all = new LinkedHashSet<>(classes);
        List<String> queue = new ArrayList<>(all);
        for (int i = 0; i < queue.size(); i++) {
            for (String iri : below.getOrDefault(queue.get(i), Set.of())) if (all.add(iri)) queue.add(iri);
        }
        return all;
    }

    private ObjectNode term(String iri) {
        String label = labels.get(iri);
        return JSON.createObjectNode().put("iri", iri).put("label", label == null || label.isBlank() ? StudioSourceSupport.humanizeIri(iri) : label)
                .put("modeled", label != null);
    }

    private static ObjectNode function(JsonNode function) {
        String id = function.path("id").asText();
        return JSON.createObjectNode().put("id", id).put("label", function.path("label").asText(id))
                .put("description", function.path("description").asText(""));
    }

    private boolean hasData(String iri, boolean type) throws Exception {
        Boolean known = filled.get(iri);
        if (known == null) {
            known = !isEmpty(planner.plan(type ? "SELECT ?s { ?s a <" + iri + "> }" : "SELECT ?s ?o { ?s <" + iri + "> ?o }"));
            filled.put(iri, known);
        }
        return known;
    }

    /** The plan of a query without possible answers is a single EMPTY node below the list of its variables. */
    private static boolean isEmpty(String plan) {
        String[] lines = plan.strip().split("\\R");
        return lines.length == 2 && lines[1].strip().startsWith("EMPTY ");
    }

    private static boolean annotation(StatementPattern pattern) {
        Value predicate = pattern.getPredicateVar().getValue();
        return RDFS.LABEL.equals(predicate) || RDFS.COMMENT.equals(predicate);
    }

    /** The things in the facts file this query can be about. A thing of another class than the one asked for is not. */
    private Set<Resource> matched(List<StatementPattern> patterns, Model facts) {
        Set<Resource> found = new LinkedHashSet<>();
        if (facts.isEmpty()) return found;
        Map<String, List<StatementPattern>> bySubject = new LinkedHashMap<>();
        for (StatementPattern pattern : patterns) {
            bySubject.computeIfAbsent(pattern.getSubjectVar().getName(), name -> new ArrayList<>()).add(pattern);
        }
        for (List<StatementPattern> group : bySubject.values()) {
            Set<String> types = new LinkedHashSet<>();
            Set<Resource> candidates = new LinkedHashSet<>();
            // Nearly everything has a label, so a label alone only counts when nothing else is asked about the thing.
            boolean telling = group.stream().anyMatch(pattern -> !annotation(pattern));
            // When the query reaches the thing through a relation, the facts have to contain that relation too.
            List<StatementPattern> links = telling ? List.of() : patterns.stream()
                    .filter(pattern -> pattern.getObjectVar().getName().equals(group.get(0).getSubjectVar().getName())).collect(Collectors.toList());
            for (StatementPattern pattern : group) {
                if (telling && annotation(pattern)) continue;
                Value subject = pattern.getSubjectVar().getValue();
                Value predicate = pattern.getPredicateVar().getValue();
                Value object = pattern.getObjectVar().getValue();
                if (RDF.TYPE.equals(predicate) && object != null) types.add(object.stringValue());
                if (subject != null && !(subject instanceof Resource)) continue;
                if (RDF.TYPE.equals(predicate) && object != null) {
                    Set<String> wanted = withSubclasses(Set.of(object.stringValue()));
                    for (Statement fact : facts.filter((Resource) subject, RDF.TYPE, null)) {
                        if (wanted.contains(fact.getObject().stringValue())) candidates.add(fact.getSubject());
                    }
                } else candidates.addAll(facts.filter((Resource) subject, predicate instanceof IRI ? (IRI) predicate : null, object).subjects());
            }
            Set<String> accepted = withSubclasses(types);
            for (Resource candidate : candidates) {
                if (!links.isEmpty() && links.stream().noneMatch(link -> facts.contains(null,
                        link.getPredicateVar().getValue() instanceof IRI ? (IRI) link.getPredicateVar().getValue() : null, candidate))) continue;
                Set<Value> own = facts.filter(candidate, RDF.TYPE, null).objects();
                if (types.isEmpty() || own.stream().anyMatch(type -> accepted.contains(type.stringValue()))) found.add(candidate);
            }
        }
        return found;
    }
}
