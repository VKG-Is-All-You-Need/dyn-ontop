package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.eclipse.rdf4j.query.QueryLanguage;
import org.eclipse.rdf4j.query.algebra.Group;
import org.eclipse.rdf4j.query.algebra.Order;
import org.eclipse.rdf4j.query.algebra.Service;
import org.eclipse.rdf4j.query.algebra.Slice;
import org.eclipse.rdf4j.query.algebra.TupleExpr;
import org.eclipse.rdf4j.query.algebra.UnaryTupleOperator;
import org.eclipse.rdf4j.query.algebra.helpers.AbstractQueryModelVisitor;
import org.eclipse.rdf4j.query.parser.ParsedGraphQuery;
import org.eclipse.rdf4j.query.parser.QueryParserUtil;

import java.io.IOException;
import java.math.BigDecimal;
import java.math.MathContext;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;

/**
 * Business questions of a project, each with its SPARQL and the answer it had when it was saved. Running them again
 * after a change shows which answers are different.
 */
final class StudioQuestions {
    static final String FILE = "dyontop-questions.json";
    static final int MAX_ROWS = 200;
    private static final int MAX_QUESTIONS = 100;
    private static final int MAX_BYTES = 4 * 1024 * 1024;
    private static final int MAX_QUERY = 32 * 1024;
    private static final int SHOWN_ROWS = 20;

    interface Engine {
        ObjectNode run(String mode, String sparql) throws Exception;
    }

    interface UsesReader {
        StudioQueryUses read() throws Exception;
    }

    private final Path root;
    private final Engine engine;
    private final UsesReader usesReader;

    StudioQuestions(Path root, Engine engine, UsesReader usesReader) {
        this.root = root;
        this.engine = engine;
        this.usesReader = usesReader;
    }

    ObjectNode run(String onlyId) throws Exception {
        List<ObjectNode> questions = read();
        if (!onlyId.isBlank()) questions.removeIf(item -> !item.path("id").asText().equals(onlyId));
        if (!onlyId.isBlank() && questions.isEmpty()) throw new IllegalArgumentException("There is no question with this id.");
        return report(questions);
    }

    ObjectNode save(JsonNode proposal) throws Exception {
        List<ObjectNode> questions = read();
        List<ObjectNode> touched = new ArrayList<>();
        ArrayNode rejected = JSON.createArrayNode();
        int removed = 0;
        for (JsonNode id : proposal.path("remove")) {
            if (questions.removeIf(item -> item.path("id").asText().equals(id.asText()))) removed++;
        }
        for (JsonNode given : proposal.path("questions")) {
            String text = given.path("question").asText("").strip();
            try {
                if (text.isEmpty() || text.length() > 500) throw new IllegalArgumentException("Write the question in 1 to 500 characters.");
                String id = given.path("id").asText("");
                ObjectNode known = find(questions, id.isEmpty() ? "question" : "id", id.isEmpty() ? text : id);
                if (known == null && !id.isEmpty()) throw new IllegalArgumentException("There is no question with this id.");
                if (known == null && questions.size() >= MAX_QUESTIONS) throw new IllegalArgumentException("A project keeps at most " + MAX_QUESTIONS + " questions.");
                String sparql = given.path("query").asText("").strip();
                ObjectNode answer = ask(sparql);
                if (known == null) {
                    known = JSON.createObjectNode().put("id", "q-" + UUID.randomUUID().toString().substring(0, 8));
                    questions.add(known);
                }
                known.put("question", text).put("query", sparql).set("answer", answer);
                touched.add(known);
            } catch (Exception failure) {
                rejected.addObject().put("question", text).put("reason", StudioAgentCli.message(failure));
            }
        }
        for (JsonNode id : proposal.path("accept")) {
            ObjectNode known = find(questions, "id", id.asText());
            try {
                if (known == null) throw new IllegalArgumentException("There is no question with this id.");
                known.set("answer", ask(known.path("query").asText()));
                touched.add(known);
            } catch (Exception failure) {
                rejected.addObject().put("question", known == null ? id.asText() : known.path("question").asText())
                        .put("reason", StudioAgentCli.message(failure));
            }
        }
        if (touched.isEmpty() && removed == 0) {
            ObjectNode refused = JSON.createObjectNode().put("ok", false).put("message", rejected.isEmpty()
                    ? "Nothing to save." : rejected.path(0).path("reason").asText());
            refused.set("rejected", rejected);
            return refused;
        }
        write(questions);
        ObjectNode out = report(touched);
        out.put("saved", touched.size()).put("removed", removed).put("total", questions.size()).set("rejected", rejected);
        boolean empty = false;
        for (ObjectNode item : touched) empty |= rows(item.path("answer")) == 0;
        out.put("nextStep", (empty ? "Some answers are empty. Tell the user whether that is right or data is missing (uses.missing). " : "")
                + "The saved answer is the one the query gives now. Show it to the user so that they can say when it is wrong.");
        return out;
    }

    private ObjectNode report(List<ObjectNode> questions) {
        ObjectNode out = JSON.createObjectNode().put("ok", true);
        ArrayNode shown = out.putArray("questions");
        StudioQueryUses uses = null;
        int same = 0;
        int changed = 0;
        int failed = 0;
        for (ObjectNode question : questions) {
            String sparql = question.path("query").asText();
            JsonNode expected = question.path("answer");
            ObjectNode item = shown.addObject().put("id", question.path("id").asText())
                    .put("question", question.path("question").asText()).put("query", sparql);
            item.set("answer", preview(expected));
            try {
                ObjectNode actual = ask(sparql);
                if (compare(expected, actual, item)) {
                    item.put("status", "same");
                    same++;
                } else {
                    item.put("status", "changed").set("now", preview(actual));
                    changed++;
                }
            } catch (Exception failure) {
                item.put("status", "failed").put("message", StudioAgentCli.message(failure));
                failed++;
            }
            try {
                if (uses == null) uses = usesReader.read();
                item.set("uses", uses.of(sparql));
            } catch (Exception ignored) {
                // A query that cannot be planned has failed above with its reason.
            }
        }
        return out.put("same", same).put("changed", changed).put("failed", failed);
    }

    private ObjectNode ask(String sparql) throws Exception {
        check(sparql);
        ObjectNode result = engine.run("query", sparql);
        if (!result.path("ok").asBoolean()) throw new IOException(result.path("message").asText("The query could not be answered."));
        if (result.path("truncated").asBoolean()) {
            throw new IllegalArgumentException("The answer has more than " + MAX_ROWS + " rows. Ask for a count or add a condition.");
        }
        ObjectNode answer = JSON.createObjectNode();
        if (result.has("value")) return answer.put("value", result.path("value").asBoolean());
        answer.set("columns", result.path("columns"));
        answer.set("rows", result.path("rows"));
        return answer;
    }

    private static void check(String sparql) {
        if (sparql.isBlank() || sparql.length() > MAX_QUERY) throw new IllegalArgumentException("Write the SPARQL query, at most 32 KiB.");
        var parsed = QueryParserUtil.parseQuery(QueryLanguage.SPARQL, sparql, null);
        if (parsed instanceof ParsedGraphQuery) throw new IllegalArgumentException("Use a SELECT or ASK query.");
        parsed.getTupleExpr().visit(new AbstractQueryModelVisitor<RuntimeException>() {
            @Override public void meet(Service service) {
                throw new IllegalArgumentException("Questions may only read the configured data source.");
            }
        });
        boolean limited = false;
        for (TupleExpr part = parsed.getTupleExpr(); part instanceof UnaryTupleOperator; part = ((UnaryTupleOperator) part).getArg()) {
            if (part instanceof Order || part instanceof Group && ((Group) part).getGroupBindingNames().isEmpty()) return;
            limited |= part instanceof Slice && ((Slice) part).hasLimit();
        }
        if (limited && !(parsed instanceof org.eclipse.rdf4j.query.parser.ParsedBooleanQuery)) {
            throw new IllegalArgumentException("Add ORDER BY. Without it LIMIT can pick other rows each time.");
        }
    }

    /** Rows are compared without their order, because equal sort keys have none. */
    private static boolean compare(JsonNode expected, JsonNode actual, ObjectNode item) {
        if (expected.has("value") || actual.has("value")) {
            return expected.has("value") && actual.has("value") && expected.path("value").equals(actual.path("value"));
        }
        boolean sameColumns = expected.path("columns").equals(actual.path("columns"));
        Map<String, List<JsonNode>> left = new LinkedHashMap<>();
        for (JsonNode row : expected.path("rows")) left.computeIfAbsent(key(row), key -> new ArrayList<>()).add(row);
        List<JsonNode> added = new ArrayList<>();
        for (JsonNode row : actual.path("rows")) {
            List<JsonNode> equal = left.get(key(row));
            if (equal == null || equal.isEmpty()) added.add(row);
            else equal.remove(equal.size() - 1);
        }
        List<JsonNode> gone = new ArrayList<>();
        left.values().forEach(gone::addAll);
        if (sameColumns && added.isEmpty() && gone.isEmpty()) return true;
        if (sameColumns) {
            difference(item, "gone", gone);
            difference(item, "added", added);
        }
        return false;
    }

    private static void difference(ObjectNode item, String name, List<JsonNode> rows) {
        ArrayNode shown = item.put(name + "Count", rows.size()).putArray(name);
        rows.stream().limit(SHOWN_ROWS).forEach(shown::add);
    }

    private static String key(JsonNode row) {
        StringBuilder key = new StringBuilder();
        for (JsonNode cell : row) {
            String value = cell.path("value").asText("");
            String type = cell.path("datatype").asText("");
            if ("bnode".equals(cell.path("kind").asText())) value = "_:";
            else if (type.matches("http://www\\.w3\\.org/2001/XMLSchema#(decimal|double|float|int|integer|long|short)")) value = number(value);
            key.append(cell.isNull() ? "-" : value.length() + ":" + value + "@" + cell.path("language").asText("")).append('|');
        }
        return key.toString();
    }

    /** 1.50, 1.5 and 1.5000000000000002 are one answer. */
    private static String number(String value) {
        try {
            BigDecimal number = new BigDecimal(value).round(new MathContext(12));
            return number.signum() == 0 ? "0" : number.stripTrailingZeros().toPlainString();
        } catch (NumberFormatException notFinite) {
            return value;
        }
    }

    private static int rows(JsonNode answer) { return answer.has("value") ? 1 : answer.path("rows").size(); }

    private static ObjectNode preview(JsonNode answer) {
        ObjectNode out = JSON.createObjectNode();
        if (answer.has("value")) return out.put("value", answer.path("value").asBoolean());
        if (!answer.path("columns").isArray()) return out;
        out.set("columns", answer.path("columns"));
        ArrayNode rows = out.put("rowCount", answer.path("rows").size()).putArray("rows");
        for (JsonNode row : answer.path("rows")) if (rows.size() < SHOWN_ROWS) rows.add(row);
        return out;
    }

    private static ObjectNode find(List<ObjectNode> questions, String field, String value) {
        for (ObjectNode item : questions) if (item.path(field).asText().equals(value)) return item;
        return null;
    }

    private List<ObjectNode> read() throws IOException {
        List<ObjectNode> questions = new ArrayList<>();
        Path file = StudioSourceSupport.projectLocalFile(root, FILE);
        if (!Files.exists(file, LinkOption.NOFOLLOW_LINKS)) return questions;
        JsonNode saved = JSON.readTree(StudioAgentProject.read(file, MAX_BYTES));
        if (saved.path("schemaVersion").asInt() != 1 || !saved.path("questions").isArray()) {
            throw new IOException(FILE + " requires schemaVersion 1 and a questions array.");
        }
        for (JsonNode item : saved.path("questions")) if (item.isObject()) questions.add(item.deepCopy());
        return questions;
    }

    private void write(List<ObjectNode> questions) throws IOException {
        ObjectNode out = JSON.createObjectNode().put("schemaVersion", 1);
        ArrayNode list = out.putArray("questions");
        questions.forEach(list::add);
        byte[] bytes = (JSON.writerWithDefaultPrettyPrinter().writeValueAsString(out) + "\n").getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_BYTES) throw new IOException("The test questions exceed 4 MiB. Save questions with shorter answers.");
        Path target = StudioSourceSupport.projectLocalFile(root, FILE);
        Path temp = Files.createTempFile(root, ".dyontop-questions-", ".tmp");
        try {
            Files.write(temp, bytes);
            Files.move(temp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temp);
        }
    }
}
