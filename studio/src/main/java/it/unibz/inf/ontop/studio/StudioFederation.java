package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import it.unibz.inf.ontop.studio.source.SourceCredentials;
import it.unibz.inf.ontop.studio.source.SourceDescriptor;
import it.unibz.inf.ontop.studio.source.SourceKind;
import it.unibz.inf.ontop.studio.source.SourceManifestStore;
import org.apache.http.client.config.RequestConfig;
import org.apache.http.impl.client.HttpClientBuilder;
import org.eclipse.rdf4j.federated.FedXConfig;
import org.eclipse.rdf4j.federated.FedXFactory;
import org.eclipse.rdf4j.http.client.SharedHttpClientSessionManager;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Statement;
import org.eclipse.rdf4j.model.Value;
import org.eclipse.rdf4j.model.vocabulary.OWL;
import org.eclipse.rdf4j.model.vocabulary.RDF;
import org.eclipse.rdf4j.model.vocabulary.RDFS;
import org.eclipse.rdf4j.query.QueryLanguage;
import org.eclipse.rdf4j.query.algebra.AggregateOperator;
import org.eclipse.rdf4j.query.algebra.ArbitraryLengthPath;
import org.eclipse.rdf4j.query.algebra.QueryModelNode;
import org.eclipse.rdf4j.query.algebra.StatementPattern;
import org.eclipse.rdf4j.query.algebra.helpers.AbstractQueryModelVisitor;
import org.eclipse.rdf4j.query.parser.QueryParserUtil;
import org.eclipse.rdf4j.repository.Repository;
import org.eclipse.rdf4j.repository.base.RepositoryWrapper;
import org.eclipse.rdf4j.repository.sparql.SPARQLRepository;
import org.eclipse.rdf4j.rio.RDFFormat;
import org.eclipse.rdf4j.rio.Rio;

import java.io.IOException;
import java.io.StringReader;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

/**
 * Answers a query from the project and the SPARQL endpoints registered as its data sources. The work is done by FedX,
 * the federation engine of RDF4J. This class only decides which endpoints a query is about, so that a query about the
 * project alone neither waits for other servers nor tells them anything.
 */
final class StudioFederation implements AutoCloseable {
    private static final long KNOWN_NANOS = TimeUnit.MINUTES.toNanos(5);
    private static final int ASK_SECONDS = 8;
    static final int QUERY_SECONDS = 30;

    /** One registered endpoint. */
    static final class Member {
        final String id;
        final String label;
        final Repository repository;

        private Member(String id, String label, Repository repository) {
            this.id = id;
            this.label = label;
            this.repository = repository;
        }
    }

    /** What the other endpoints have to do with one query. */
    static final class Plan {
        final Set<Member> members = new LinkedHashSet<>();
        final Set<Member> unreachable = new LinkedHashSet<>();
        /** Classes and properties only other endpoints have data for. */
        final Map<String, List<Member>> providers = new LinkedHashMap<>();
        /** It counts rows, and something it counts may come from several sources. */
        boolean countsRows;
        /** FedX follows a chain of one property across sources, but stops early in one such as (:knows|:likes)+. */
        boolean mixedChain;
    }

    private static final class Known {
        final List<Member> having = new ArrayList<>();
        final List<Member> failed = new ArrayList<>();
        final long at = System.nanoTime();
    }

    private final Repository local;
    private final List<Member> members;
    private final Map<String, Known> known = new HashMap<>();
    private final Map<Set<String>, Repository> federations = new HashMap<>();
    private final SharedHttpClientSessionManager http = new SharedHttpClientSessionManager();

    private StudioFederation(Repository project, List<Member> members) {
        // FedX closes its members, but the project's own engine lives on.
        this.local = new RepositoryWrapper(project) {
            @Override public void init() {}
            @Override public void shutDown() {}
        };
        this.members = members;
        http.setHttpClientBuilder(HttpClientBuilder.create().useSystemProperties().setUserAgent("DynamicOntop").setMaxConnPerRoute(25)
                .setDefaultRequestConfig(RequestConfig.custom().setConnectTimeout(ASK_SECONDS * 1000).setSocketTimeout(QUERY_SECONDS * 1000).build()));
    }

    /** The registered endpoints, with everything that decides how they are used. */
    static String signature(Path root) throws Exception {
        if (root == null) return "";
        StringBuilder text = new StringBuilder();
        for (SourceDescriptor source : endpoints(root)) text.append(source.toJson(StudioRuntime.JSON)).append('\n');
        return text.toString();
    }

    static StudioFederation open(Path root, Path dataDir, String ontology, Repository project) throws Exception {
        List<Member> members = new ArrayList<>();
        StudioFederation federation = new StudioFederation(project, members);
        Map<String, List<String>> equivalents = equivalents(ontology);
        for (SourceDescriptor source : endpoints(root)) {
            JsonNode config = source.config();
            var endpoint = new SPARQLRepository(StudioGraphSource.endpoint(config.path("endpointUrl").asText(), false).toString());
            endpoint.setHttpClientSessionManager(federation.http);
            String login = StudioGraphSource.authorization(config.path("username").asText(""), SourceCredentials.forSource(root, dataDir, source).secret());
            if (!login.isEmpty()) {
                StudioGraphSource.endpoint(config.path("endpointUrl").asText(), true);
                endpoint.setAdditionalHttpHeaders(Map.of("Authorization", login));
            }
            Map<String, String> names = new LinkedHashMap<>();
            equivalents.forEach((here, others) -> names.put(here, others.size() == 1 ? others.get(0) : others.stream()
                    .filter(there -> Boolean.TRUE.equals(ask(endpoint, "ASK { { ?s a <" + there + "> } UNION { ?s <" + there + "> ?o } }")))
                    .findFirst().orElse(here)));
            for (JsonNode pair : config.path("sameAs")) names.put(pair.path("here").asText(), pair.path("there").asText());
            names.entrySet().removeIf(pair -> pair.getKey().isBlank() || pair.getValue().isBlank());
            members.add(new Member(source.id(), source.label(), names.isEmpty() ? endpoint : new StudioRenamedRepository(endpoint, names)));
        }
        return federation;
    }

    /** The labels of the connected endpoints. */
    static List<String> names(Path root) throws Exception {
        return endpoints(root).stream().map(SourceDescriptor::label).collect(Collectors.toList());
    }

    private static List<SourceDescriptor> endpoints(Path root) throws Exception {
        return SourceManifestStore.load(root, StudioRuntime.JSON).sources.stream()
                .filter(source -> source.kind() == SourceKind.EXTERNAL_KG && "sparql-http".equals(source.adapter()) && source.enabled()
                        && !source.config().path("endpointUrl").asText("").isBlank()).collect(Collectors.toList());
    }

    /**
     * Names the ontology says another source uses for the same thing: our name, then theirs, as in
     * :Student owl:equivalentClass other:Person.
     */
    private static Map<String, List<String>> equivalents(String ontology) {
        Map<String, List<String>> names = new LinkedHashMap<>();
        try {
            for (IRI same : List.of(OWL.EQUIVALENTCLASS, OWL.EQUIVALENTPROPERTY, OWL.SAMEAS)) {
                for (Statement pair : Rio.parse(new StringReader(ontology), "", RDFFormat.TURTLE).filter(null, same, null)) {
                    if (pair.getSubject() instanceof IRI && pair.getObject() instanceof IRI) {
                        names.computeIfAbsent(pair.getSubject().stringValue(), name -> new ArrayList<>()).add(pair.getObject().stringValue());
                    }
                }
            }
        } catch (IOException | RuntimeException invalid) {
            // Loading the project reports an ontology that cannot be read.
        }
        return names;
    }

    private static Boolean ask(Repository endpoint, String question) {
        try (var connection = endpoint.getConnection()) {
            var query = connection.prepareBooleanQuery(QueryLanguage.SPARQL, question);
            query.setMaxExecutionTime(ASK_SECONDS);
            return query.evaluate();
        } catch (RuntimeException unreachable) {
            return null;
        }
    }

    /** Looks at the classes and properties of a query. General ones such as rdfs:label do not point to any endpoint. */
    Plan plan(String sparql) {
        Plan plan = new Plan();
        Map<String, Boolean> terms = new LinkedHashMap<>();
        QueryParserUtil.parseQuery(QueryLanguage.SPARQL, sparql, null).getTupleExpr().visit(new AbstractQueryModelVisitor<RuntimeException>() {
            @Override public void meet(StatementPattern pattern) {
                Value predicate = pattern.getPredicateVar().getValue();
                Value object = pattern.getObjectVar().getValue();
                if (RDF.TYPE.equals(predicate)) {
                    if (object instanceof IRI && !general((IRI) object)) terms.put(object.stringValue(), true);
                } else if (predicate instanceof IRI && !general((IRI) predicate)) terms.put(predicate.stringValue(), false);
            }

            @Override public void meet(ArbitraryLengthPath path) {
                if (!(path.getPathExpression() instanceof StatementPattern)) plan.mixedChain = true;
                super.meet(path);
            }

            @Override protected void meetNode(QueryModelNode node) {
                if (node instanceof AggregateOperator && !((AggregateOperator) node).isDistinct()) plan.countsRows = true;
                super.meetNode(node);
            }
        });
        terms.forEach((iri, type) -> {
            Known found = known(iri, type);
            plan.members.addAll(found.having);
            plan.unreachable.addAll(found.failed);
            if (!found.having.isEmpty()) plan.providers.put(iri, found.having);
        });
        plan.countsRows = plan.countsRows && plan.providers.entrySet().stream()
                .anyMatch(term -> term.getValue().size() > 1 || !Boolean.FALSE.equals(ask(local, question(term.getKey(), terms.get(term.getKey())))));
        return plan;
    }

    private static String question(String iri, boolean type) {
        return type ? "ASK { ?s a <" + iri + "> }" : "ASK { ?s <" + iri + "> ?o }";
    }

    private static boolean general(IRI term) {
        return List.of(RDF.NAMESPACE, RDFS.NAMESPACE, OWL.NAMESPACE).contains(term.getNamespace());
    }

    private synchronized Known known(String iri, boolean type) {
        Known found = known.get(iri);
        if (found != null && System.nanoTime() - found.at < KNOWN_NANOS && found.failed.isEmpty()) return found;
        Known asked = new Known();
        String question = question(iri, type);
        members.parallelStream().forEach(member -> {
            Boolean answer = ask(member.repository, question);
            synchronized (asked) {
                if (answer == null) asked.failed.add(member);
                else if (answer) asked.having.add(member);
            }
        });
        known.put(iri, asked);
        return asked;
    }

    /** The project and these endpoints as one. */
    synchronized Repository with(Set<Member> chosen) throws IOException {
        Set<String> ids = chosen.stream().map(member -> member.id).collect(Collectors.toCollection(LinkedHashSet::new));
        Repository federation = federations.get(ids);
        if (federation != null) return federation;
        Map<String, Repository> byId = new LinkedHashMap<>();
        byId.put("project", local);
        for (Member member : chosen) byId.put("endpoint-" + member.id, member.repository);
        var factory = FedXFactory.newFederation().withRepositoryResolver(byId::get).withFederationEvaluationStrategyFactory(StudioFederationStrategy.factory()).withConfig(new FedXConfig()
                .withEnforceMaxQueryTime(QUERY_SECONDS).withSourceSelectionCacheSpec("maximumSize=2000,expireAfterWrite=5m"));
        for (String id : byId.keySet()) factory = factory.withResolvableEndpoint(id);
        federation = factory.create();
        federation.init();
        federations.put(ids, federation);
        return federation;
    }

    @Override
    public synchronized void close() {
        federations.values().forEach(federation -> {
            try { federation.shutDown(); } catch (RuntimeException ignored) { /* It is replaced anyway. */ }
        });
        federations.clear();
        http.shutDown();
    }
}
