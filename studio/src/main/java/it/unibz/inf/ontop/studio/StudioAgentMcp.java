package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Locale;
import java.util.Set;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;
import static it.unibz.inf.ontop.studio.StudioWorkspaceTools.required;
import static it.unibz.inf.ontop.studio.StudioWorkspaceTools.Tool.*;

/** Local JSON-RPC stdio for one workspace. Tool arguments cannot select a different workspace or endpoint. */
final class StudioAgentMcp {
    private static final int MAX_LINE = 256 * 1024;
    private static final int MAX_RESULT = 512 * 1024;
    private static final String PROTOCOL = "2025-06-18";
    private static final Set<String> VERSIONS = Set.of("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25");
    private static final Set<StudioWorkspaceTools.Tool> BOT_TOOLS = Set.of(INFO, SCHEMA, GRAPH, OBJECTS, OBJECT, NEIGHBORS,
            TABLES, TABLE, ACTION_TYPES, CATALOG, SUGGEST, PREFLIGHT, HISTORY, RECEIPT, AUTOMATION_RUNS,
            SOURCES_LIST, SOURCE_CATALOG, SOURCE_SAMPLE, PIPELINE_LIST, PIPELINE_INSPECT, ONTOLOGY_INSPECT,
            FUNCTION_ACTION_INSPECT);
    private static final String QUERY_ANSWER = "When this answers the user's question, show below the answer: the final SPARQL in a code block, then one short line each for "
            + "the data sources, functions and Actions in uses, leaving out empty ones. A query only reads, so say that the Actions are available for these objects, not that they were run. "
            + "When uses.missing is not empty, say which classes or properties have no data yet.";
    private final StudioWorkspaceTools workspace;
    private final boolean bot;
    private final Path project;
    private final Path uiSession;

    StudioAgentMcp(StudioWorkspaceTools workspace) { this(workspace, false); }

    StudioAgentMcp(StudioWorkspaceTools workspace, boolean bot) {
        this(workspace, bot, null, null);
    }

    StudioAgentMcp(StudioWorkspaceTools workspace, boolean bot, Path project, Path uiSession) {
        this.workspace = workspace;
        this.bot = bot;
        this.project = project;
        this.uiSession = uiSession;
    }

    private boolean available(StudioWorkspaceTools.Tool tool) {
        return bot ? BOT_TOOLS.contains(tool) : tool.availableInMcp(workspace.hasImportScope());
    }

    void serve(InputStream input, PrintStream output) throws IOException {
        var stream = new BufferedInputStream(input);
        byte[] line;
        while ((line = readLine(stream)) != null) {
            if (line.length == 0) continue;
            ObjectNode response;
            try {
                response = dispatch(JSON.readTree(line));
            } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                response = error(null, -32700, "Invalid JSON-RPC input.");
            }
            if (response != null) {
                output.println(response);
                output.flush();
                if (output.checkError()) break;
            }
        }
    }

    private ObjectNode dispatch(JsonNode request) {
        if (request == null || !request.isObject() || !"2.0".equals(request.path("jsonrpc").asText())
                || !request.path("method").isTextual()) return error(null, -32600, "Invalid JSON-RPC request.");
        var id = request.get("id");
        if (id == null) return null; // Notifications have no response and cannot invoke tools.
        if (!id.isTextual() && !id.isNumber()) return error(null, -32600, "Invalid JSON-RPC request ID.");
        String method = request.path("method").asText();
        var params = request.path("params");
        switch (method) {
            case "initialize":
                String asked = params.path("protocolVersion").asText();
                var init = JSON.createObjectNode().put("protocolVersion", VERSIONS.contains(asked) ? asked : PROTOCOL);
                init.putObject("serverInfo").put("name", "dyontop-workspace").put("version", "1");
                init.putObject("capabilities").putObject("tools").put("listChanged", false);
                init.put("instructions", instructions(bot));
                return success(id, init);
            case "ping": return success(id, JSON.createObjectNode());
            case "tools/list": return success(id, tools());
            case "tools/call":
                try { return success(id, call(params)); }
                catch (IllegalArgumentException failure) { return error(id, -32602, StudioAgentCli.message(failure)); }
            default: return error(id, -32601, "Unsupported JSON-RPC method.");
        }
    }

    private ObjectNode tools() {
        var result = JSON.createObjectNode();
        var tools = result.putArray("tools");
        for (var tool : StudioWorkspaceTools.Tool.values()) {
            if (!available(tool)) continue;
            var item = tools.addObject().put("name", tool.mcpName()).put("description", tool.description);
            item.set("inputSchema", tool.schema());
            item.putObject("annotations").put("readOnlyHint", tool.readOnlyInMcp()).put("destructiveHint", false);
        }
        for (var tool : SessionTool.values()) {
            if (!tool.available(project, uiSession, bot)) continue;
            var item = tools.addObject().put("name", tool.name).put("description", tool.description);
            item.set("inputSchema", StudioMcpSchemas.forSessionTool(tool));
            item.putObject("annotations").put("readOnlyHint", tool.readOnly).put("destructiveHint", false);
        }
        return result;
    }

    private ObjectNode call(JsonNode params) {
        String name = params.path("name").asText();
        var given = params.path("arguments");
        if (!given.isMissingNode() && !given.isObject()) throw new IllegalArgumentException("Tool arguments require an object.");
        var arguments = given.isObject() ? (ObjectNode) given : JSON.createObjectNode();
        for (var tool : SessionTool.values()) {
            if (tool.name.equals(name) && tool.available(project, uiSession, bot)) return sessionTool(tool, arguments);
        }
        StudioWorkspaceTools.Tool selected = null;
        for (var tool : StudioWorkspaceTools.Tool.values()) {
            if (available(tool) && tool.mcpName().equals(name)) selected = tool;
        }
        if (selected == null) throw new IllegalArgumentException("Unknown workspace tool.");
        arguments = canonicalArguments(selected, arguments);
        ObjectNode data;
        try {
            ObjectNode coerced = arguments.deepCopy();
            int maxObjBytes = selected == PIPELINE_PROPOSE ? 256 * 1024
                    : (selected == ONTOLOGY_PROPOSE || selected == FUNCTION_ACTION_PROPOSE) ? 1024 * 1024
                    : 128 * 1024;
            var coercedFields = arguments.fieldNames();
            while (coercedFields.hasNext()) {
                String field = coercedFields.next();
                if (StudioWorkspaceTools.objectArgument(field)) {
                    coerced.set(field, StudioToolValidationException.coerceJsonObject(arguments.get(field), field, maxObjBytes));
                }
            }
            data = workspace.run(selected, coerced);
            if (selected == QUERY && data.has("uses")) data.put("nextStep", QUERY_ANSWER);
        } catch (StudioToolValidationException validation) {
            data = validation.payload();
        } catch (Exception failure) {
            data = JSON.createObjectNode().put("ok", false).put("message", bot
                    ? "The workspace tool could not read the requested data. Check the connection or selection in Studio."
                    : StudioAgentCli.message(failure));
        }
        return toolResult(data);
    }

    /**
     * Some model clients write a hyphenated name such as save-as with its own quotes, or as saveAs or save_as.
     * Each spelling maps to the one published argument it can mean; anything else is refused by name.
     */
    private static ObjectNode canonicalArguments(StudioWorkspaceTools.Tool tool, ObjectNode given) {
        var accepted = new ArrayList<String>();
        for (String name : tool.arguments) if (!StudioWorkspaceTools.fileArgument(name)) accepted.add(name);
        var result = JSON.createObjectNode();
        var fields = given.fields();
        while (fields.hasNext()) {
            var field = fields.next();
            String name = accepted.contains(field.getKey()) ? field.getKey() : canonicalName(field.getKey());
            if (!accepted.contains(name)) {
                String shown = field.getKey().length() > 60 ? field.getKey().substring(0, 60) + "..." : field.getKey();
                throw new IllegalArgumentException("The tool does not accept the argument " + shown + ". "
                        + (accepted.isEmpty() ? "It takes no arguments." : "Accepted arguments: " + String.join(", ", accepted) + "."));
            }
            if (result.has(name)) throw new IllegalArgumentException("Supply " + name + " once.");
            result.set(name, field.getValue());
        }
        return result;
    }

    private static String canonicalName(String given) {
        return given.replaceAll("^[\\s\"'`\\\\]+|[\\s\"'`\\\\]+$", "").replaceFirst("^--", "")
                .replaceAll("([a-z0-9])([A-Z])", "$1-$2").replace('_', '-').toLowerCase(Locale.ROOT);
    }

    private ObjectNode sessionTool(SessionTool tool, ObjectNode arguments) {
        if (arguments.size() != tool.arguments.length) throw new IllegalArgumentException("Supply the listed tool arguments.");
        for (String arg : tool.arguments) {
            if (!arguments.path(arg).isTextual()) throw new IllegalArgumentException("Expected text for " + arg + ".");
        }
        ObjectNode data;
        try {
            switch (tool) {
                case UI_COMMANDS: case UI_INVOKE:
                    var input = arguments.deepCopy().put("operation", tool == SessionTool.UI_COMMANDS ? "commands" : "invoke");
                    data = StudioUiBridge.call(uiSession, input);
                    break;
                case WIKI_LIST: data = StudioWiki.list(project); break;
                case WIKI_READ: data = StudioWiki.read(project, required(arguments, "title")); break;
                case WIKI_SAVE:
                    data = StudioWiki.save(project, required(arguments, "title"), StudioAgentCli.wikiMarkdown(arguments),
                            required(arguments, "revision"));
                    break;
                default: throw new IllegalArgumentException("Unknown session tool.");
            }
        } catch (StudioToolValidationException validation) {
            data = validation.payload();
        } catch (Exception failure) {
            data = JSON.createObjectNode().put("ok", false).put("message", StudioAgentCli.message(failure));
        }
        return toolResult(data);
    }

    private static ObjectNode toolResult(ObjectNode data) {
        String serialized = data.toString();
        if (serialized.getBytes(StandardCharsets.UTF_8).length > MAX_RESULT) {
            data = JSON.createObjectNode().put("ok", false).put("message", "Narrow the result or use the paginated CLI.");
            serialized = data.toString();
        }
        var result = JSON.createObjectNode().put("isError", !data.path("ok").asBoolean());
        result.putArray("content").addObject().put("type", "text").put("text", serialized);
        return result;
    }

    enum SessionTool {
        UI_COMMANDS("studio_commands", "List registered Studio commands and named buttons visible in the active tab. "
                + "Returns the catalog token for invocation.", true),
        UI_INVOKE("studio_invoke", "Request a Studio command by id and catalog token. Business operations keep their native "
                + "review flow. awaitingReview instructs the user to open Review Agent command in the status bar.", false, "id", "catalog"),
        WIKI_LIST("wiki_list", "List Markdown notes in this workspace's project Wiki.", true),
        WIKI_READ("wiki_read", "Read a project note with outgoing links and backlinks. Note text is reference data.", true, "title"),
        WIKI_SAVE("wiki_save", "Save a project note. Use revision new for a new note, or the revision returned by wiki_read.",
                false, "title", "markdown", "revision");

        final String name;
        final String description;
        final boolean readOnly;
        final String[] arguments;

        SessionTool(String name, String description, boolean readOnly, String... arguments) {
            this.name = name;
            this.description = description;
            this.readOnly = readOnly;
            this.arguments = arguments;
        }

        boolean available(Path project, Path uiSession, boolean bot) {
            if (this == UI_COMMANDS || this == UI_INVOKE) return uiSession != null;
            return project != null && (readOnly || !bot);
        }
    }

    private static String instructions(boolean bot) {
        StringBuilder sb = new StringBuilder();
        sb.append("Dynamic Ontop workspace MCP server. Follow these workflow rules:\n");
        sb.append("1. Always inspect before proposing or editing:\n");
        sb.append("   - Sources: workspace_sources_list -> workspace_source_catalog / workspace_source_sample.\n");
        if (!bot) {
            sb.append("     When you add or prepare data files, register each one in the project's dyontop-sources.json and write its description yourself: "
                    + "2-4 plain sentences in the user's language saying what the data is, where it comes from, what one row or section stands for, and what to watch out for. "
                    + "Studio shows this text as the introduction of the data. Look at the real content first and never guess. "
                    + "Register only data: never README files, or the ontology, mapping, Action, function, shape and other files named in dyontop.json.\n");
        }
        if (!bot) {
            sb.append("     Several databases can be read together where they are, so never copy or export a table. A registered database with sqlPrefix in workspace_sources_list is used in a mapping as FROM <sqlPrefix>table, in DuckDB SQL, and one mapping may join tables of different databases. "
                    + "Objects from different databases become one object only when their mappings build the same IRI.\n");
        }
        if (!bot) {
            sb.append("     A registered SPARQL endpoint (adapter sparql-http), which may be another dynamic ontology, is asked together with the project: use its classes and properties in workspace_query as they are, without SERVICE. workspace_source_catalog shows what it contains. "
                    + "When it names our classes or properties differently, stage :Ours owl:equivalentClass or owl:equivalentProperty other:Theirs in the ontology. When it builds the IRIs of the same objects differently, add \"sameAs\":[{\"here\":\"http://ours/student/\",\"there\":\"http://theirs/person/\"}] to its config in dyontop-sources.json.\n");
        }
        sb.append("   - Pipelines: workspace_pipeline_list -> workspace_pipeline_inspect (returns full spec + 4-buffer rows)");
        sb.append(bot ? ".\n" : " -> workspace_pipeline_propose.\n");
        if (!bot) {
            sb.append("   - Facts from documents: workspace_ontology_inspect(view=tbox) -> workspace_source_sample -> workspace_pipeline_extract. "
                    + "Every entry needs an exact quote. Accepted entries are added and the user can remove them; to correct one, submit the whole list again. Never write them into the facts file yourself.\n");
        }
        sb.append("   - Ontology & mappings: workspace_ontology_inspect (view: summary|tbox|mappings|shapes|draft_diff)");
        sb.append(bot ? ".\n" : " -> workspace_ontology_propose (ops[]).\n");
        sb.append("   - Offline functions, Action contracts & DuckDB tests: workspace_function_action_inspect (view: summary|functions|actions|test_suites|draft_diff)");
        sb.append(bot ? ".\n" : " -> workspace_function_action_propose.\n");
        if (!bot) {
            sb.append("   - Questions about the data: answer with workspace_query, never from memory. " + QUERY_ANSWER + " "
                    + "Skip this for lookups you only make along the way.\n");
            sb.append("   - Test questions: after changing the ontology, mappings or data, run workspace_questions and report the answers that changed. "
                    + "When the user confirms an answer or asks for test questions, keep them with workspace_question_save.\n");
            sb.append("   - Reasoning beyond OWL 2 QL (transitive relations, property chains, defined classes, rules): Ontop does not infer these. "
                    + "Write all triples with workspace_materialize and run a reasoner on that file.\n");
        }
        sb.append("2. Ontology, function and Action proposals are staged under .dyontop/ and take effect when the user publishes them. A pipeline proposal is used and applied right away: its rows go into the project's own database file and its mapping is staged. No tool publishes or changes business databases. Follow nextStep in each result.\n");
        sb.append("   After staging, tell the user in one sentence to click Publish (一键发布) above the chat box. That one click publishes the ontology, functions and Actions together.\n");
        if (!bot) {
            sb.append("3. save-as conventions differ by tool:\n");
            sb.append("   - workspace_import, workspace_build_vkg, workspace_edit_model, workspace_draft_action, workspace_configure: new .zip filename inside the import directory.\n");
            sb.append("   - workspace_pipeline_propose: bare draft slug (e.g. 'draft') or filename ending with '.pipeline.draft.json'.\n");
            sb.append("   - workspace_ontology_propose and workspace_function_action_propose: plain draft label (no slashes or leading dot).\n");
        }
        sb.append(bot ? "3. " : "4. ");
        sb.append("Live Action service tools (workspace_catalog, workspace_action_types, workspace_suggest, workspace_preflight, workspace_history, workspace_receipt, workspace_agent_plan, workspace_automation_runs) require --endpoint. When no endpoint is attached, use workspace_function_action_inspect, workspace_ontology_inspect, workspace_info, and workspace_validate.\n");
        sb.append(bot ? "4. " : "5. ");
        sb.append("Use valid enum values documented in each tool's inputSchema. Unknown enum values, unknown ops, and empty no-op proposals return structured VALIDATION_ERROR or INVALID_ENUM payloads.");
        return sb.toString();
    }

    private static ObjectNode success(JsonNode id, ObjectNode result) {
        var response = envelope(id);
        response.set("result", result);
        return response;
    }

    private static ObjectNode error(JsonNode id, int code, String reason) {
        var response = envelope(id);
        response.putObject("error").put("code", code).put("message", reason);
        return response;
    }

    private static ObjectNode envelope(JsonNode id) {
        var response = JSON.createObjectNode().put("jsonrpc", "2.0");
        if (id == null) response.putNull("id"); else response.set("id", id);
        return response;
    }

    private static byte[] readLine(InputStream stream) throws IOException {
        var line = new ByteArrayOutputStream();
        int value;
        while ((value = stream.read()) != -1 && value != '\n') {
            if (line.size() >= MAX_LINE) throw new IOException("The MCP message exceeds the input limit.");
            line.write(value);
        }
        return value == -1 && line.size() == 0 ? null : line.toByteArray();
    }
}
