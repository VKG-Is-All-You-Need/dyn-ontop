package it.unibz.inf.ontop.studio;

import org.eclipse.rdf4j.common.iteration.CloseableIteration;
import org.eclipse.rdf4j.common.iteration.ConvertingIteration;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Value;
import org.eclipse.rdf4j.model.impl.SimpleValueFactory;
import org.eclipse.rdf4j.query.BindingSet;
import org.eclipse.rdf4j.query.BooleanQuery;
import org.eclipse.rdf4j.query.Dataset;
import org.eclipse.rdf4j.query.QueryEvaluationException;
import org.eclipse.rdf4j.query.QueryLanguage;
import org.eclipse.rdf4j.query.TupleQuery;
import org.eclipse.rdf4j.query.TupleQueryResult;
import org.eclipse.rdf4j.query.TupleQueryResultHandler;
import org.eclipse.rdf4j.query.explanation.Explanation;
import org.eclipse.rdf4j.query.impl.IteratingTupleQueryResult;
import org.eclipse.rdf4j.query.impl.MapBindingSet;
import org.eclipse.rdf4j.repository.Repository;
import org.eclipse.rdf4j.repository.RepositoryConnection;
import org.eclipse.rdf4j.repository.base.RepositoryConnectionWrapper;
import org.eclipse.rdf4j.repository.base.RepositoryWrapper;

import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * An endpoint that uses other identifiers for the same things. Queries are sent in its names and answers come back in
 * ours. A name that ends in / or # stands for everything below it, for example http://here/student/ for http://there/person/.
 */
final class StudioRenamedRepository extends RepositoryWrapper {
    private static final Pattern PREFIX = Pattern.compile("(?i)\\G(?:\\s|#[^\\n]*\\n)*PREFIX\\s+([^\\s:]*):\\s*<([^>]*)>");
    /** An IRI or a shortened one such as lib:Book, or a text value or comment, which is left as it is. */
    private static final Pattern TOKEN = Pattern.compile("\"\"\"[\\s\\S]*?\"\"\"|\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*'|<([^<>\"{}|^`\\\\\\s]*)>"
            + "|#[^\\n]*|(?<![\\p{L}\\p{N}_?$@:-])((?:\\p{L}[\\p{L}\\p{N}_.-]*)?):((?:[\\p{L}\\p{N}_:%-]|\\\\.|\\.(?=[\\p{L}\\p{N}_:%-]))*)");

    private final Map<String, String> toThere;
    private final Map<String, String> toHere = new LinkedHashMap<>();

    StudioRenamedRepository(Repository endpoint, Map<String, String> names) {
        super(endpoint);
        toThere = names;
        names.forEach((here, there) -> toHere.put(there, here));
    }

    String outgoing(String sparql) {
        Map<String, String> prefixes = new LinkedHashMap<>();
        Matcher declared = PREFIX.matcher(sparql);
        int start = 0;
        while (declared.find()) {
            prefixes.put(declared.group(1), declared.group(2));
            start = declared.end();
        }
        Matcher tokens = TOKEN.matcher(sparql.substring(start));
        StringBuilder text = new StringBuilder();
        while (tokens.find()) {
            String iri = tokens.group(1);
            if (iri == null && tokens.group(3) != null && prefixes.containsKey(tokens.group(2))) {
                iri = prefixes.get(tokens.group(2)) + tokens.group(3).replaceAll("\\\\(.)", "$1");
            }
            tokens.appendReplacement(text, Matcher.quoteReplacement(iri == null ? tokens.group() : "<" + rename(iri, toThere) + ">"));
        }
        return tokens.appendTail(text).toString();
    }

    private Value incoming(Value value) {
        if (!(value instanceof IRI)) return value;
        String name = rename(value.stringValue(), toHere);
        return name.equals(value.stringValue()) ? value : SimpleValueFactory.getInstance().createIRI(name);
    }

    private static String rename(String iri, Map<String, String> names) {
        String exact = names.get(iri);
        if (exact != null) return exact;
        List<String> prefixes = names.keySet().stream().filter(name -> (name.endsWith("/") || name.endsWith("#")) && iri.startsWith(name))
                .sorted(Comparator.comparingInt(String::length).reversed()).collect(Collectors.toList());
        return prefixes.isEmpty() ? iri : names.get(prefixes.get(0)) + iri.substring(prefixes.get(0).length());
    }

    @Override
    public RepositoryConnection getConnection() {
        return new RepositoryConnectionWrapper(this, super.getConnection()) {
            @Override public TupleQuery prepareTupleQuery(QueryLanguage language, String query, String base) {
                return new Renamed(getDelegate().prepareTupleQuery(language, outgoing(query), base));
            }

            @Override public BooleanQuery prepareBooleanQuery(QueryLanguage language, String query, String base) {
                return getDelegate().prepareBooleanQuery(language, outgoing(query), base);
            }
        };
    }

    /** FedX writes values into the query text, so bindings need no translation. */
    private final class Renamed implements TupleQuery {
        private final TupleQuery query;

        private Renamed(TupleQuery query) { this.query = query; }

        @Override public TupleQueryResult evaluate() {
            TupleQueryResult result = query.evaluate();
            CloseableIteration<BindingSet> rows = new ConvertingIteration<BindingSet, BindingSet>(result) {
                @Override protected BindingSet convert(BindingSet row) {
                    MapBindingSet renamed = new MapBindingSet(row.size());
                    row.forEach(cell -> renamed.addBinding(cell.getName(), incoming(cell.getValue())));
                    return renamed;
                }
            };
            return new IteratingTupleQueryResult(result.getBindingNames(), rows);
        }

        @Override public void evaluate(TupleQueryResultHandler handler) {
            try (TupleQueryResult result = evaluate()) {
                handler.startQueryResult(result.getBindingNames());
                while (result.hasNext()) handler.handleSolution(result.next());
                handler.endQueryResult();
            } catch (org.eclipse.rdf4j.query.TupleQueryResultHandlerException failure) {
                throw new QueryEvaluationException(failure);
            }
        }

        @Override public void setBinding(String name, Value value) { query.setBinding(name, value); }
        @Override public void removeBinding(String name) { query.removeBinding(name); }
        @Override public void clearBindings() { query.clearBindings(); }
        @Override public BindingSet getBindings() { return query.getBindings(); }
        @Override public void setDataset(Dataset dataset) { query.setDataset(dataset); }
        @Override public Dataset getDataset() { return query.getDataset(); }
        @Override public void setIncludeInferred(boolean include) { query.setIncludeInferred(include); }
        @Override public boolean getIncludeInferred() { return query.getIncludeInferred(); }
        @Override public void setMaxExecutionTime(int seconds) { query.setMaxExecutionTime(seconds); }
        @Override public int getMaxExecutionTime() { return query.getMaxExecutionTime(); }
        @Override public void setMaxQueryTime(int seconds) { query.setMaxExecutionTime(seconds); }
        @Override public int getMaxQueryTime() { return query.getMaxExecutionTime(); }
        @Override public Explanation explain(Explanation.Level level) { return query.explain(level); }
    }
}
