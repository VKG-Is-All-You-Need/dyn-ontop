package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.common.hash.Hashing;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Literal;
import org.eclipse.rdf4j.model.Model;
import org.eclipse.rdf4j.model.impl.LinkedHashModel;
import org.eclipse.rdf4j.model.impl.SimpleValueFactory;
import org.eclipse.rdf4j.model.vocabulary.DCTERMS;
import org.eclipse.rdf4j.model.vocabulary.RDF;
import org.eclipse.rdf4j.model.vocabulary.RDFS;
import org.eclipse.rdf4j.rio.helpers.NTriplesUtil;
import org.semanticweb.owlapi.model.AxiomType;
import org.semanticweb.owlapi.model.parameters.Imports;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;

/** Builds an immutable review over one staged workspace. Applying it only adds approved facts. */
final class StudioKnowledgeReview {
    private static final SimpleValueFactory VALUES = SimpleValueFactory.getInstance();
    private static final int MAX_OBJECTS = 32;
    private static final int MAX_LINKS = 40;
    /** A submitted list is checked entry by entry, so it may be longer than what is looked for here. */
    private static final int MAX_SUBMITTED_OBJECTS = 200;
    private static final int MAX_SUBMITTED_FACTS = 600;
    private static final int MAX_EVIDENCE = 64;
    private static final int MAX_QUOTE = 320;

    static final class Evidence {
        final IRI iri;
        final String source;
        final String location;
        final String text;

        Evidence(IRI iri, String source, String location, String text) {
            this.iri = iri;
            this.source = source;
            this.location = location;
            this.text = text;
        }
    }

    static final class Term {
        final String iri;
        final String label;
        final List<String> names;
        final Set<String> domain;
        final Set<String> range;

        Term(String iri, String label, List<String> names, Set<String> domain, Set<String> range) {
            this.iri = iri;
            this.label = label;
            this.names = names;
            this.domain = domain;
            this.range = range;
        }
    }

    private static final class Vocabulary {
        final Map<String, Term> types = new LinkedHashMap<>();
        final Map<String, Term> relations = new LinkedHashMap<>();
        /** Properties whose value is text, a number or a date; their range is the datatype. */
        final Map<String, Term> values = new LinkedHashMap<>();
        private final Map<String, Set<String>> broader = new HashMap<>();

        /** A class together with every class it is a kind of. */
        Set<String> withBroader(String type) {
            var found = new java.util.LinkedHashSet<>(List.of(type));
            var queue = new ArrayList<>(found);
            for (int i = 0; i < queue.size(); i++) {
                for (var parent : broader.getOrDefault(queue.get(i), Set.of())) if (found.add(parent)) queue.add(parent);
            }
            return found;
        }

        Vocabulary(ObjectNode workspace) throws Exception {
            var ontology = StudioObjectReader.ontology(workspace);
            if (ontology.isEmpty()) return;
            var model = ontology.get();
            model.classesInSignature(Imports.INCLUDED).filter(value -> !value.isBuiltIn()).sorted().forEach(type -> {
                String iri = type.getIRI().toString();
                types.put(iri, term(ontology, type.getIRI(), Set.of(), Set.of()));
            });
            model.objectPropertiesInSignature(Imports.INCLUDED).filter(value -> !value.isBuiltIn()).sorted().forEach(property -> {
                var domain = model.axioms(AxiomType.OBJECT_PROPERTY_DOMAIN, Imports.INCLUDED)
                        .filter(axiom -> axiom.getProperty().equals(property) && axiom.getDomain().isNamed())
                        .map(axiom -> axiom.getDomain().asOWLClass().getIRI().toString()).collect(Collectors.toSet());
                var range = model.axioms(AxiomType.OBJECT_PROPERTY_RANGE, Imports.INCLUDED)
                        .filter(axiom -> axiom.getProperty().equals(property) && axiom.getRange().isNamed())
                        .map(axiom -> axiom.getRange().asOWLClass().getIRI().toString()).collect(Collectors.toSet());
                relations.put(property.getIRI().toString(), term(ontology, property.getIRI(), domain, range));
            });
            model.dataPropertiesInSignature(Imports.INCLUDED).filter(value -> !value.isBuiltIn()).sorted().forEach(property -> {
                var domain = model.axioms(AxiomType.DATA_PROPERTY_DOMAIN, Imports.INCLUDED)
                        .filter(axiom -> axiom.getProperty().equals(property) && axiom.getDomain().isNamed())
                        .map(axiom -> axiom.getDomain().asOWLClass().getIRI().toString()).collect(Collectors.toSet());
                var range = model.axioms(AxiomType.DATA_PROPERTY_RANGE, Imports.INCLUDED)
                        .filter(axiom -> axiom.getProperty().equals(property) && axiom.getRange().isNamed())
                        .map(axiom -> axiom.getRange().asOWLDatatype().getIRI().toString()).collect(Collectors.toSet());
                values.put(property.getIRI().toString(), term(ontology, property.getIRI(), domain, range));
            });
            model.axioms(AxiomType.SUBCLASS_OF, Imports.INCLUDED)
                    .filter(axiom -> axiom.getSubClass().isNamed() && axiom.getSuperClass().isNamed())
                    .forEach(axiom -> broader.computeIfAbsent(axiom.getSubClass().asOWLClass().getIRI().toString(), key -> new HashSet<>())
                            .add(axiom.getSuperClass().asOWLClass().getIRI().toString()));
        }

        private static Term term(java.util.Optional<org.semanticweb.owlapi.model.OWLOntology> ontology,
                                 org.semanticweb.owlapi.model.IRI iri, Set<String> domain, Set<String> range) {
            var names = new ArrayList<String>();
            String label = StudioObjectReader.label(ontology, iri.toString());
            names.add(label);
            ontology.orElseThrow().importsClosure().flatMap(model -> model.annotationAssertionAxioms(iri))
                    .filter(axiom -> axiom.getProperty().isLabel()).flatMap(axiom -> axiom.getValue().asLiteral().stream())
                    .map(org.semanticweb.owlapi.model.OWLLiteral::getLiteral).filter(value -> !value.isBlank()).distinct()
                    .filter(value -> !value.equals(label)).sorted().forEach(names::add);
            return new Term(iri.toString(), label, List.copyOf(names), domain, range);
        }
    }

    static final class Choice {
        final String id;
        final String item;
        final String alignment;
        final String evidence;
        final Set<String> requires;
        final Model facts;

        Choice(String id, String item, String alignment, String evidence, Set<String> requires, Model facts) {
            this.id = id;
            this.item = item;
            this.alignment = alignment;
            this.evidence = evidence;
            this.requires = requires;
            this.facts = facts;
        }
    }

    static final class Plan {
        private final ObjectNode staged;
        final List<Choice> choices;
        final List<Evidence> evidence;
        final int sourceSize;
        final boolean limited;
        final String revision;

        Plan(ObjectNode staged, List<Choice> choices, List<Evidence> evidence, int sourceSize, boolean limited) {
            this.staged = staged.deepCopy();
            this.choices = List.copyOf(choices);
            this.evidence = List.copyOf(evidence);
            this.sourceSize = sourceSize;
            this.limited = limited;
            var identity = JSON.createObjectNode();
            var context = staged.deepCopy();
            context.withObjectProperty("documents").remove(List.of("jdbc", "server"));
            identity.set("workspace", context);
            var items = identity.putArray("items");
            choices.forEach(choice -> items.add(choice.id).add(choice.item).add(choice.alignment).add(choice.evidence)
                    .add(choice.facts.toString()));
            revision = Hashing.sha256().hashString(identity.toString(), StandardCharsets.UTF_8).toString();
        }

        ObjectNode preview() {
            var result = JSON.createObjectNode().put("ok", true).put("reviewId", revision)
                    .put("sourceSize", sourceSize).put("limited", limited);
            var items = result.putArray("choices");
            choices.forEach(choice -> {
                var row = items.addObject().put("id", choice.id).put("item", choice.item)
                        .put("alignment", choice.alignment).put("evidence", choice.evidence);
                var needs = row.putArray("requires");
                choice.requires.stream().sorted().forEach(needs::add);
            });
            return result;
        }

        ObjectNode accept(Set<String> selected) throws IOException {
            var known = choices.stream().map(choice -> choice.id).collect(Collectors.toSet());
            if (!known.containsAll(selected)) throw new IllegalArgumentException("Choose entries from this review.");
            var accepted = new LinkedHashModel();
            for (var item : choices) {
                if (selected.contains(item.id) && selected.containsAll(item.requires)) accepted.addAll(item.facts);
            }
            return accepted.isEmpty() ? staged.deepCopy() : StudioSourceFacts.appendReviewed(staged, accepted);
        }
    }

    static Plan documents(ObjectNode base, ObjectNode staged, List<String> files, StudioObjectReader reader,
                          StudioRun trace, String codex) throws Exception {
        var vocabulary = new Vocabulary(staged);
        var snapshot = StudioSourceFacts.snapshot(staged);
        var prior = base == null ? Set.<org.eclipse.rdf4j.model.Resource>of()
                : StudioSourceFacts.snapshot(base).filter(null, StudioSourceFacts.TEXT, null).subjects();
        var source = evidence(snapshot, files).stream().filter(section -> !prior.contains(section.iri)).collect(Collectors.toList());
        var sample = source.stream().limit(MAX_EVIDENCE).collect(Collectors.toList());
        ObjectNode proposed = codex != null && !sample.isEmpty()
                ? StudioDocumentAgent.propose(codex, sample, vocabulary.types.values(), vocabulary.relations.values())
                : local(sample, vocabulary);
        var choices = documentChoices(staged, snapshot, sample, proposed, vocabulary, reader, trace, MAX_OBJECTS, MAX_LINKS, new ArrayList<>());
        return new Plan(staged, choices, sample, source.size(), source.size() > sample.size());
    }

    /**
     * Reviews facts somebody already found in the documents. Entries whose quote is not in the text, or which do not fit
     * the ontology, are left out and explained in {@code problems}.
     */
    static Plan submitted(ObjectNode staged, List<String> files, StudioObjectReader reader, StudioRun trace,
                          JsonNode found, List<String> problems) throws Exception {
        var vocabulary = new Vocabulary(staged);
        var snapshot = StudioSourceFacts.snapshot(staged);
        var sections = evidence(snapshot, files);
        ObjectNode proposed = JSON.createObjectNode();
        for (String kind : List.of("objects", "links", "values")) {
            var accepted = proposed.putArray(kind);
            int position = 0;
            for (var item : found.path(kind)) {
                String name = kind + "[" + position++ + "]";
                String problem = item.isObject() ? problem(kind, item, sections, vocabulary, found) : "it is not an object.";
                if (!problem.isEmpty()) {
                    problems.add(name + ": " + problem);
                    continue;
                }
                accepted.add(((ObjectNode) item.deepCopy()).put("evidence", section(item, sections).iri.stringValue()));
            }
        }
        var choices = documentChoices(staged, snapshot, sections, proposed, vocabulary, reader, trace,
                MAX_SUBMITTED_OBJECTS, MAX_SUBMITTED_FACTS, problems);
        return new Plan(staged, choices, sections, sections.size(), false);
    }

    /** The section a quote comes from; the location only decides between sections that both contain it. */
    private static Evidence section(JsonNode item, List<Evidence> sections) {
        String quote = normalize(item.path("quote").asText());
        String location = normalize(item.path("location").asText());
        Evidence first = null;
        for (var part : sections) {
            if (quote.isBlank() || !normalize(part.text).contains(quote)) continue;
            if (!location.isBlank() && normalize(part.location).equals(location)) return part;
            if (first == null) first = part;
        }
        return first;
    }

    private static String problem(String kind, JsonNode item, List<Evidence> sections, Vocabulary vocabulary, JsonNode found) {
        String quote = normalize(item.path("quote").asText());
        if (quote.isBlank() || quote.length() > MAX_QUOTE) return "give a quote of at most " + MAX_QUOTE + " characters.";
        if (section(item, sections) == null) return "the quote is not in one section of the document. Copy it exactly.";
        if (kind.equals("objects")) {
            String label = item.path("label").asText().strip();
            if (!item.path("id").asText().matches("[a-zA-Z0-9_-]{1,40}")) return "id must be 1-40 letters, digits, '-' or '_'.";
            if (label.isEmpty() || label.length() > 120) return "give a label of at most 120 characters.";
            if (!vocabulary.types.containsKey(item.path("classIri").asText())) return "classIri is not a class of this ontology.";
            return quote.contains(normalize(label)) ? "" : "the quote does not contain the label.";
        }
        boolean link = kind.equals("links");
        var property = (link ? vocabulary.relations : vocabulary.values).get(item.path("propertyIri").asText());
        if (property == null) return "propertyIri is not " + (link ? "a relation" : "a value property") + " of this ontology.";
        for (String end : link ? List.of("from", "to") : List.of("object")) {
            JsonNode target = null;
            for (var object : found.path("objects")) if (object.path("id").equals(item.path(end))) target = object;
            if (target == null) return end + " must be the id of an entry in objects.";
            var expected = end.equals("to") ? property.range : property.domain;
            if (!vocabulary.withBroader(target.path("classIri").asText()).containsAll(expected)) {
                return end + " must be " + String.join(" and ", expected) + ".";
            }
            if (link && !quote.contains(normalize(target.path("label").asText()))) return "the quote does not contain the label of " + end + ".";
        }
        if (link) return "";
        String value = item.path("value").asText().strip();
        if (value.isEmpty() || !quote.contains(normalize(value))) return "the quote does not contain the value.";
        return literalOf(value, property) == null ? "the value is not a valid " + String.join(" or ", property.range) + "." : "";
    }

    private static Literal literalOf(String value, Term property) {
        if (property.range.size() != 1) return VALUES.createLiteral(value);
        var literal = VALUES.createLiteral(value, VALUES.createIRI(property.range.iterator().next()));
        try {
            return !org.eclipse.rdf4j.model.vocabulary.XSD.NAMESPACE.equals(literal.getDatatype().getNamespace())
                    || org.eclipse.rdf4j.model.datatypes.XMLDatatypeUtil.isValidValue(value, literal.getDatatype()) ? literal : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    static Plan graph(ObjectNode base, StudioGraphSource.Snapshot source) throws Exception {
        var staged = StudioSourceFacts.stageGraph(base, source);
        var vocabulary = new Vocabulary(base);
        var choices = new ArrayList<Choice>();
        var types = new LinkedHashMap<IRI, Set<String>>();
        var prerequisites = new LinkedHashMap<IRI, Set<String>>();
        var sourceIri = VALUES.createIRI(source.sourceIri);
        for (var statement : source.facts.filter(null, RDF.TYPE, null)) {
            if (!(statement.getSubject() instanceof IRI) || !(statement.getObject() instanceof IRI)) continue;
            var subject = (IRI) statement.getSubject();
            var original = (IRI) statement.getObject();
            var target = vocabulary.types.get(original.stringValue());
            if (target == null) {
                target = aligned(vocabulary.types, graphLabel(source.facts, original));
                if (target == null || choices.size() >= MAX_OBJECTS) continue;
                String id = "type:" + (choices.size() + 1);
                var facts = new LinkedHashModel();
                facts.add(subject, RDF.TYPE, VALUES.createIRI(target.iri));
                facts.add(subject, DCTERMS.SOURCE, sourceIri);
                choices.add(new Choice(id, graphLabel(source.facts, subject), target.label,
                        source.name + "\n" + original, Set.of(), facts));
                prerequisites.computeIfAbsent(subject, key -> new HashSet<>()).add(id);
            }
            types.computeIfAbsent(subject, key -> new HashSet<>()).add(target.iri);
        }
        int count = 0;
        for (var statement : source.facts) {
            if (count >= MAX_LINKS) break;
            if (!(statement.getSubject() instanceof IRI) || !(statement.getObject() instanceof IRI)
                    || statement.getPredicate().equals(RDF.TYPE)) continue;
            var from = (IRI) statement.getSubject();
            var to = (IRI) statement.getObject();
            var original = statement.getPredicate();
            var target = aligned(vocabulary.relations, graphLabel(source.facts, original));
            if (target == null || target.iri.equals(original.stringValue()) || !types.containsKey(from) || !types.containsKey(to)
                    || !compatible(target, types.get(from), types.get(to))) continue;
            var needs = new HashSet<>(prerequisites.getOrDefault(from, Set.of()));
            needs.addAll(prerequisites.getOrDefault(to, Set.of()));
            choices.add(new Choice("relation:" + (++count), graphLabel(source.facts, from) + " → " + graphLabel(source.facts, to),
                    target.label, source.name + "\n" + original, Set.copyOf(needs),
                    relationFacts(from, VALUES.createIRI(target.iri), to, sourceIri)));
        }
        var samples = new ArrayList<Evidence>();
        for (var statement : source.facts) {
            if (samples.size() >= 16) break;
            samples.add(new Evidence(sourceIri, source.name, "RDF " + (samples.size() + 1), statement.toString()));
        }
        return new Plan(staged, choices, samples, source.facts.size(), source.truncated);
    }

    private static Term aligned(Map<String, Term> terms, String input) {
        String key = comparison(input);
        var matches = terms.values().stream().filter(term -> term.names.stream().anyMatch(name -> comparison(name).equals(key)))
                .limit(2).collect(Collectors.toList());
        return matches.size() == 1 ? matches.get(0) : null;
    }

    private static String graphLabel(Model model, IRI value) {
        String label = string(model, value, RDFS.LABEL);
        return label.isBlank() ? StudioObjectReader.humanize(value.stringValue()) : label;
    }

    private static String comparison(String value) { return normalize(value).replaceAll("[^\\p{L}\\p{N}]", ""); }

    private static List<Evidence> evidence(Model snapshot, List<String> files) {
        var sections = new ArrayList<Evidence>();
        for (var statement : snapshot.filter(null, StudioSourceFacts.TEXT, null)) {
            if (!(statement.getSubject() instanceof IRI) || !(statement.getObject() instanceof Literal)) continue;
            var iri = (IRI) statement.getSubject();
            String source = snapshot.filter(iri, DCTERMS.SOURCE, null).objects().stream()
                    .filter(IRI.class::isInstance).map(IRI.class::cast)
                    .map(value -> string(snapshot, value, StudioSourceFacts.FILE_NAME)).findFirst().orElse("");
            if (source.isBlank() || !files.isEmpty() && !files.contains(source)) continue;
            String location = string(snapshot, iri, StudioSourceFacts.LOCATION);
            if (location.isBlank()) location = string(snapshot, iri, RDFS.LABEL);
            sections.add(new Evidence(iri, source, location, statement.getObject().stringValue()));
        }
        return List.copyOf(sections);
    }

    private static String string(Model graph, IRI subject, IRI predicate) {
        return graph.filter(subject, predicate, null).objects().stream().filter(Literal.class::isInstance)
                .map(Literal.class::cast).map(Literal::getLabel).findFirst().orElse("");
    }

    private static ObjectNode local(List<Evidence> evidence, Vocabulary vocabulary) {
        var result = JSON.createObjectNode();
        var objects = result.putArray("objects");
        var links = result.putArray("links");
        var ids = new LinkedHashMap<String, String>();
        var rules = new LinkedHashMap<Pattern, Term>();
        for (var property : vocabulary.relations.values()) {
            if (property.domain.size() != 1 || property.range.size() != 1
                    || !vocabulary.types.keySet().containsAll(property.domain) || !vocabulary.types.keySet().containsAll(property.range)) continue;
            for (String name : property.names) {
                String space = name.codePoints().anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN) ? "\\s*" : "\\s+";
                rules.put(Pattern.compile("^(.+?)" + space + Pattern.quote(name.strip()) + space + "(.+?)$",
                        Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE), property);
            }
        }
        for (var section : evidence) {
            for (String line : section.text.split("\\R|(?<=[.!?。！？])\\s+")) {
                var quote = line.strip();
                if (quote.length() > 240 || links.size() >= MAX_LINKS || objects.size() >= MAX_OBJECTS - 1) continue;
                String sentence = quote.replaceFirst("[.!?。！？]+$", "");
                for (var rule : rules.entrySet()) {
                    var match = rule.getKey().matcher(sentence);
                    if (!match.matches() || !plausible(match.group(1)) || !plausible(match.group(2))) continue;
                    var property = rule.getValue();
                    String from = localObject(ids, objects, match.group(1), property.domain.iterator().next(), section, quote);
                    String to = localObject(ids, objects, match.group(2), property.range.iterator().next(), section, quote);
                    links.addObject().put("from", from).put("to", to).put("propertyIri", property.iri)
                            .put("evidence", section.iri.stringValue()).put("quote", quote);
                    break;
                }
            }
        }
        return result;
    }

    private static String localObject(Map<String, String> ids, com.fasterxml.jackson.databind.node.ArrayNode objects,
                                      String label, String type, Evidence section, String quote) {
        return ids.computeIfAbsent(type + "\n" + normalize(label), key -> {
            String id = "object-" + (ids.size() + 1);
            objects.addObject().put("id", id).put("label", label.strip()).put("classIri", type)
                    .put("evidence", section.iri.stringValue()).put("quote", quote);
            return id;
        });
    }

    private static boolean plausible(String value) {
        var text = value.strip();
        return !text.isEmpty() && text.length() <= 90 && text.matches("[\\p{L}\\p{N}][\\p{L}\\p{N} .&/_()'-]*")
                && (Character.isUpperCase(text.codePointAt(0)) || Character.isDigit(text.codePointAt(0))
                    || Character.UnicodeScript.of(text.codePointAt(0)) == Character.UnicodeScript.HAN)
                && !text.matches("(?iu)(if|when|unless|where|never|do not|not|verify|check|confirm)\\b.*");
    }

    private static List<Choice> documentChoices(ObjectNode staged, Model snapshot, List<Evidence> evidence,
                                                ObjectNode proposed, Vocabulary vocabulary, StudioObjectReader reader,
                                                StudioRun trace, int maxObjects, int maxFacts,
                                                List<String> problems) throws Exception {
        int objects = proposed.path("objects").size();
        int statements = proposed.path("links").size() + proposed.path("values").size();
        if (objects > maxObjects) problems.add("Only the first " + maxObjects + " of " + objects + " objects were read.");
        if (statements > maxFacts) problems.add("Only the first " + maxFacts + " of " + statements + " links and values were read.");
        var sections = evidence.stream().collect(Collectors.toMap(part -> part.iri.stringValue(), part -> part));
        var byId = new LinkedHashMap<String, JsonNode>();
        for (var item : proposed.path("objects")) {
            var id = item.path("id").asText();
            if (byId.size() >= maxObjects) break;
            if (id.matches("[a-zA-Z0-9_-]{1,40}") && item.path("label").asText().strip().length() <= 120
                    && !item.path("label").asText().isBlank() && vocabulary.types.containsKey(item.path("classIri").asText())
                    && justified(item, sections) && normalize(item.path("quote").asText()).contains(normalize(item.path("label").asText()))) {
                byId.putIfAbsent(id, item);
            }
        }
        var existing = matches(staged, snapshot, byId, reader, trace);
        var ids = new LinkedHashMap<String, IRI>();
        // A decision about an entry is kept under its content, so finding the facts again cannot move it to another one.
        var keys = new HashMap<String, String>();
        var choices = new ArrayList<Choice>();
        for (var entry : byId.entrySet()) {
            var item = entry.getValue();
            String id = entry.getKey();
            String label = item.path("label").asText().strip();
            String type = item.path("classIri").asText();
            var own = VALUES.createIRI(StudioSourceFacts.NS + "object/"
                    + Hashing.sha256().hashString(type + "\n" + normalize(label), StandardCharsets.UTF_8));
            var matches = new HashSet<>(existing.getOrDefault(id, Set.of()));
            // The object of an earlier review gives way to one that the data has under the same name by now.
            if (matches.size() > 1) matches.remove(own);
            if (matches.size() > 1) { // An ambiguous name requires a more specific source identifier.
                problems.add("objects \"" + label + "\": the project has several objects with this name, so it was left out with its links and values.");
                continue;
            }
            var resource = matches.stream().findFirst().orElse(own);
            ids.put(id, resource);
            var facts = new LinkedHashModel();
            // An object an earlier review created is still described here, so that it can be taken out again.
            if (resource.equals(own)) {
                facts.add(resource, RDF.TYPE, VALUES.createIRI(type));
                facts.add(resource, RDFS.LABEL, VALUES.createLiteral(label));
            }
            var part = sections.get(item.path("evidence").asText());
            facts.add(resource, DCTERMS.SOURCE, part.iri);
            keys.put(id, "object:" + key(type, normalize(label), part.iri));
            choices.add(new Choice(keys.get(id), label, vocabulary.types.get(type).label + " · " + resource.stringValue(),
                    citation(part, item), Set.of(), facts));
        }
        int count = 0;
        for (var link : proposed.path("links")) {
            String from = link.path("from").asText();
            String to = link.path("to").asText();
            var property = vocabulary.relations.get(link.path("propertyIri").asText());
            if (count >= maxFacts) break;
            if (property == null || !ids.containsKey(from) || !ids.containsKey(to) || !justified(link, sections)
                    || !compatible(property, vocabulary.withBroader(byId.get(from).path("classIri").asText()),
                    vocabulary.withBroader(byId.get(to).path("classIri").asText()))) continue;
            String quote = normalize(link.path("quote").asText());
            if (!quote.contains(normalize(byId.get(from).path("label").asText()))
                    || !quote.contains(normalize(byId.get(to).path("label").asText()))) continue;
            var part = sections.get(link.path("evidence").asText());
            var facts = relationFacts(ids.get(from), VALUES.createIRI(property.iri), ids.get(to), part.iri);
            var requires = new HashSet<>(List.of(keys.get(from), keys.get(to)));
            count++;
            choices.add(new Choice("relation:" + key(keys.get(from), property.iri, keys.get(to), part.iri), byId.get(from).path("label").asText() + " → "
                    + byId.get(to).path("label").asText(), property.label, citation(part, link), Set.copyOf(requires), facts));
        }
        for (var item : proposed.path("values")) {
            if (count >= maxFacts) break;
            String object = item.path("object").asText();
            var property = vocabulary.values.get(item.path("propertyIri").asText());
            String text = item.path("value").asText().strip();
            if (property == null || !ids.containsKey(object) || !justified(item, sections)) continue;
            var value = literalOf(text, property);
            if (value == null) continue;
            count++;
            var part = sections.get(item.path("evidence").asText());
            choices.add(new Choice("value:" + key(keys.get(object), property.iri, text, part.iri),
                    byId.get(object).path("label").asText() + " → " + text, property.label, citation(part, item),
                    Set.of(keys.get(object)), relationFacts(ids.get(object), VALUES.createIRI(property.iri), value, part.iri)));
        }
        return choices;
    }

    private static String key(Object... parts) {
        return Hashing.sha256().hashString(java.util.Arrays.toString(parts), StandardCharsets.UTF_8).toString().substring(0, 20);
    }

    private static Map<String, Set<IRI>> matches(ObjectNode workspace, Model snapshot, Map<String, JsonNode> candidates,
                                                 StudioObjectReader reader, StudioRun trace) throws Exception {
        var existing = new LinkedHashMap<String, Set<IRI>>();
        for (var entry : candidates.entrySet()) {
            String name = normalize(entry.getValue().path("label").asText());
            var type = VALUES.createIRI(entry.getValue().path("classIri").asText());
            var matches = new HashSet<IRI>();
            snapshot.filter(null, RDF.TYPE, type).subjects().stream().filter(IRI.class::isInstance).map(IRI.class::cast)
                    .filter(value -> normalize(string(snapshot, value, RDFS.LABEL)).equals(name)).forEach(matches::add);
            existing.put(entry.getKey(), matches);
        }
        var mapping = workspace.path("documents").path("mapping").asText();
        if (reader == null || candidates.isEmpty() || mapping.isBlank()
                || mapping.equals("[MappingDeclaration] @collection [[\n]]\n")) return existing;
        var rows = new StringBuilder();
        for (var entry : candidates.entrySet()) {
            var item = entry.getValue();
            rows.append("(").append(literal(entry.getKey())).append(" ").append(literal(item.path("label").asText().strip()
                    .toLowerCase(Locale.ROOT))).append(" ").append(StudioObjectReader.term(item.path("classIri").asText())).append(") ");
        }
        String title = workspace.path("business").path("titleProperty").asText();
        String labels = StudioObjectReader.term(RDFS.LABEL.stringValue()) + (title.isBlank() || title.equals(RDFS.LABEL.stringValue())
                ? "" : " " + StudioObjectReader.term(title));
        var query = "SELECT DISTINCT ?key ?object ?title WHERE { VALUES (?key ?name ?type) { " + rows
                + " } VALUES ?label { " + labels + " } ?object a ?type ; ?label ?title . "
                + "FILTER(isIRI(?object) && LCASE(STR(?title)) = ?name) } LIMIT 100";
        for (var row : reader.query(workspace, query, trace)) {
            var matches = existing.get(StudioObjectReader.value(row, 0));
            // Compared again, as a wrong match would attach the new facts to another object.
            if (matches != null && normalize(StudioObjectReader.value(row, 2)).equals(
                    normalize(candidates.get(StudioObjectReader.value(row, 0)).path("label").asText()))) {
                matches.add(VALUES.createIRI(StudioObjectReader.value(row, 1)));
            }
        }
        return existing;
    }

    private static String literal(String value) { return NTriplesUtil.toNTriplesString(VALUES.createLiteral(value)); }

    private static boolean justified(JsonNode item, Map<String, Evidence> sections) {
        var part = sections.get(item.path("evidence").asText());
        var quote = normalize(item.path("quote").asText());
        return part != null && !quote.isBlank() && quote.length() <= MAX_QUOTE && normalize(part.text).contains(quote);
    }

    private static String citation(Evidence part, JsonNode item) {
        return part.source + " · " + part.location + "\n" + item.path("quote").asText().strip();
    }

    private static boolean compatible(Term property, Set<String> from, Set<String> to) {
        return from.containsAll(property.domain) && to.containsAll(property.range);
    }

    private static Model relationFacts(IRI from, IRI property, org.eclipse.rdf4j.model.Value to, IRI evidence) {
        var model = new LinkedHashModel();
        model.add(from, property, to);
        var claim = VALUES.createIRI(StudioSourceFacts.NS + "claim/" + Hashing.sha256()
                .hashString(from + "\n" + property + "\n" + to + "\n" + evidence, StandardCharsets.UTF_8));
        model.add(claim, RDF.TYPE, RDF.STATEMENT);
        model.add(claim, RDF.SUBJECT, from);
        model.add(claim, RDF.PREDICATE, property);
        model.add(claim, RDF.OBJECT, to);
        model.add(claim, DCTERMS.SOURCE, evidence);
        return model;
    }

    private static String normalize(String value) {
        return value.strip().replaceAll("\\s+", " ").toLowerCase(Locale.ROOT);
    }
}
