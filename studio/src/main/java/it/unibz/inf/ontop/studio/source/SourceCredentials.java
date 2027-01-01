package it.unibz.inf.ontop.studio.source;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.studio.StudioSourceSupport;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;

/** Session-scoped credential supplied exclusively via subprocess environment variables. */
public final class SourceCredentials {
    private static final SourceCredentials EMPTY = new SourceCredentials("", "");

    /** In Studio's own data directory, readable by this user only. Never part of a project. */
    private static final String REMEMBERED = "source-passwords.json";

    private final String secret;
    private final String resolvedFrom;

    public SourceCredentials(String secret, String resolvedFrom) {
        this.secret = secret == null ? "" : secret;
        this.resolvedFrom = resolvedFrom == null ? "" : resolvedFrom;
    }

    public static SourceCredentials empty() { return EMPTY; }

    public String secret() { return secret; }
    public boolean present() { return !secret.isEmpty(); }
    public String resolvedFrom() { return resolvedFrom; }

    public static SourceCredentials fromEnvironment(SourceDescriptor descriptor) {
        String direct = System.getenv("DYONTOP_SOURCE_SECRET");
        if (direct != null && !direct.isEmpty()) {
            return new SourceCredentials(direct, "session");
        }
        if (descriptor != null && descriptor.kind() == SourceKind.VKG_RELATIONAL) {
            String jdbc = System.getenv("DYONTOP_JDBC_PASSWORD");
            if (jdbc != null && !jdbc.isEmpty()) {
                return new SourceCredentials(jdbc, "session");
            }
        }
        if (descriptor != null && descriptor.kind() == SourceKind.EXTERNAL_KG) {
            String graph = System.getenv("DYONTOP_GRAPH_PASSWORD");
            if (graph != null && !graph.isEmpty()) {
                return new SourceCredentials(graph, "session");
            }
        }
        return EMPTY;
    }

    /** The password of one registered source: given to this process, named as an environment variable, or remembered on this computer. */
    public static SourceCredentials forSource(Path root, Path dataDir, SourceDescriptor source) {
        SourceDescriptor.SecretRef reference = source.secretRef();
        if (reference == null) return EMPTY;
        if ("env".equals(reference.kind())) {
            String value = System.getenv(reference.alias());
            return value == null || value.isEmpty() ? EMPTY : new SourceCredentials(value, "env");
        }
        try {
            String session = System.getenv("DYONTOP_SOURCE_SECRETS");
            String value = session == null ? "" : StudioSourceSupport.json().readTree(session).path(reference.alias()).asText("");
            if (!value.isEmpty()) return new SourceCredentials(value, "session");
            Path remembered = dataDir.resolve(REMEMBERED);
            if (!Files.isRegularFile(remembered, LinkOption.NOFOLLOW_LINKS)) return EMPTY;
            value = StudioSourceSupport.json().readTree(Files.readAllBytes(remembered)).path(root.toString()).path(reference.alias()).asText("");
            return value.isEmpty() ? EMPTY : new SourceCredentials(value, "remembered");
        } catch (IOException unreadable) {
            return EMPTY;
        }
    }

    /** Utility for building safe metadata without ever exposing the raw secret. */
    public ObjectNode statusMetadata(ObjectMapper mapper) {
        return mapper.createObjectNode()
                .put("credentialSupplied", present())
                .put("credentialSource", resolvedFrom);
    }
}
