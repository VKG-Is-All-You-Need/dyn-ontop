package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import static it.unibz.inf.ontop.studio.StudioRuntime.JSON;

/**
 * Answers the commands of one project over standard input and output, one JSON object per line. The Java process and
 * the compiled mapping stay, which is what most of the time of a single command goes into.
 */
final class StudioEngineServer {
    private static final int THREADS = 4;

    private final Path project;
    private StudioWorkspaceTools tools;

    private StudioEngineServer(Path project) { this.project = project; }

    /** Returns when the input ends, so the process never outlives the program that started it. */
    static void serve(Path project, InputStream input, PrintStream output) throws IOException {
        var server = new StudioEngineServer(project);
        ExecutorService workers = Executors.newFixedThreadPool(THREADS);
        var lines = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8));
        String line;
        while ((line = lines.readLine()) != null) {
            if (line.isBlank()) continue;
            JsonNode request = JSON.readTree(line);
            workers.execute(() -> {
                ObjectNode response = JSON.createObjectNode();
                response.set("id", request.path("id"));
                response.set("result", server.answer(request));
                String text = response.toString();
                synchronized (output) {
                    output.println(text);
                }
            });
        }
        workers.shutdownNow();
    }

    private ObjectNode answer(JsonNode request) {
        try {
            String command = request.path("command").asText();
            if (command.startsWith("project-")) return StudioAgentCli.projectCommand(command, project, request.path("input"));
            var tool = StudioWorkspaceTools.Tool.command(command);
            var args = new String[request.path("options").size() + 2];
            args[0] = "workspace";
            args[1] = command;
            for (int i = 2; i < args.length; i++) args[i] = request.path("options").path(i - 2).asText();
            return run(tool, StudioAgentCli.toolInput(tool, args));
        } catch (StudioToolValidationException failure) {
            return failure.payload();
        } catch (Exception failure) {
            return JSON.createObjectNode().put("ok", false).put("message", StudioAgentCli.message(failure));
        } catch (OutOfMemoryError | StackOverflowError failure) {
            return JSON.createObjectNode().put("ok", false).put("message", "The project is too large for this request.");
        }
    }

    private synchronized ObjectNode run(StudioWorkspaceTools.Tool tool, ObjectNode input) throws Exception {
        if (tools == null) tools = StudioAgentCli.openProject(project);
        return tools.run(tool, input);
    }
}
