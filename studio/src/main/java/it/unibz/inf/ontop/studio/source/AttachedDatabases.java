package it.unibz.inf.ontop.studio.source;

import com.fasterxml.jackson.databind.node.ArrayNode;
import it.unibz.inf.ontop.answering.connection.pool.JDBCConnectionPool;
import it.unibz.inf.ontop.studio.StudioSourceSupport;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Properties;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Lets one mapping read the tables of several databases. Ontop talks to one connection, which is DuckDB here; DuckDB
 * reads the registered databases where they are, at the time of each query. Nothing is copied and nothing can be written.
 */
public final class AttachedDatabases {
    private static final String DUCKDB = "jdbc:duckdb:";
    private static final Set<String> RESERVED = Set.of("main", "temp", "system", "memory", "lenses", "information_schema", "pg_catalog", "project_db");
    private static final Pattern SERVER = Pattern.compile("jdbc:(postgresql|mysql|mariadb):(//.*)", Pattern.CASE_INSENSITIVE);

    /** One registered database and the name its tables have in SQL. */
    public static final class Attached {
        final SourceDescriptor source;
        final String name;
        final String type;
        final String url;
        final String database;
        final String schema;

        private Attached(SourceDescriptor source, String name, String url) {
            this.source = source;
            this.name = name;
            this.url = url;
            Matcher server = SERVER.matcher(url);
            if (server.matches()) {
                type = server.group(1).equalsIgnoreCase("postgresql") ? "postgres" : "mysql";
                String path = URI.create(server.group(2)).getPath();
                database = path == null ? "" : path.replaceFirst("^/", "");
                schema = type.equals("mysql") ? database : option(server.group(2), "currentSchema", "public");
            } else {
                type = url.startsWith(DUCKDB) ? "duckdb" : "sqlite";
                database = url.startsWith(DUCKDB) ? url.substring(DUCKDB.length()).replaceFirst("[?;].*$", "")
                        : url.substring("jdbc:sqlite:".length()).replaceFirst("\\?.*$", "");
                schema = "main";
            }
        }

        /** What goes in front of a table name, for example grades.public. */
        String prefix() { return identifier(name) + "." + identifier(schema) + "."; }

        private String sql(String user, String password) {
            if (type.equals("duckdb")) return "ATTACH " + text(database) + " AS " + identifier(name) + " (READ_ONLY)";
            if (type.equals("sqlite")) return "ATTACH " + text(database) + " AS " + identifier(name) + " (TYPE sqlite, READ_ONLY)";
            URI server = URI.create(SERVER.matcher(url).replaceFirst("$2"));
            String secret = identifier(name + "_login");
            return "CREATE TEMPORARY SECRET " + secret + " (TYPE " + type + ", HOST " + text(server.getHost() == null ? "localhost" : server.getHost())
                    + ", PORT " + (server.getPort() > 0 ? server.getPort() : type.equals("mysql") ? 3306 : 5432)
                    + ", DATABASE " + text(database) + (user.isBlank() ? "" : ", USER " + text(user))
                    + (password.isEmpty() ? "" : ", PASSWORD " + text(password)) + ");\n"
                    + "ATTACH " + text(type.equals("postgres") ? "connect_timeout=8" : "") + " AS " + identifier(name)
                    + " (TYPE " + type + ", SECRET " + secret + ", READ_ONLY)";
        }
    }

    private AttachedDatabases() {}

    /** The registered databases that can be read next to the project's own one. */
    public static List<Attached> list(Path root) throws Exception {
        String own = StudioSourceSupport.readProjectDefaults(root).path("jdbc").path("jdbcUrl").asText("");
        String ownKey = SourceManifestStore.databaseKey(root, own);
        Set<String> taken = new HashSet<>(RESERVED);
        // DuckDB names the project database after its file.
        if (own.startsWith(DUCKDB)) taken.add(Path.of("/" + own.substring(DUCKDB.length()).replaceFirst("[?;].*$", "")).getFileName() == null ? ""
                : Path.of("/" + own.substring(DUCKDB.length()).replaceFirst("[?;].*$", "")).getFileName().toString().replaceFirst("\\.[^.]*$", "").toLowerCase(Locale.ROOT));
        List<Attached> found = new ArrayList<>();
        for (SourceDescriptor source : SourceManifestStore.load(root, StudioSourceSupport.json()).sources) {
            if (source.kind() != SourceKind.VKG_RELATIONAL || !source.enabled() || source.autoDiscovered()) continue;
            String url = absolute(root, source.config().path("jdbcUrl").asText("").strip());
            if (url.isEmpty() || SourceManifestStore.databaseKey(root, url).equals(ownKey)) continue;
            String name = source.id().toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "_").replaceAll("^_|_$", "");
            if (name.isEmpty() || !Character.isLetter(name.charAt(0)) || taken.contains(name)) name = "db_" + name;
            while (!taken.add(name)) name += "_2";
            try {
                found.add(new Attached(source, name, url));
            } catch (IllegalArgumentException malformed) {
                // The data source page reports an address that cannot be read.
            }
        }
        return found;
    }

    static Attached find(Path root, String sourceId) throws Exception {
        for (Attached item : list(root)) if (item.source.id().equals(sourceId)) return item;
        return null;
    }

    static ArrayNode rows(Path root, Path dataDir, Attached item, String table, int limit, List<String> columns) throws Exception {
        ArrayNode rows = StudioSourceSupport.json().createArrayNode();
        List<Table> tables = tables(root, dataDir, item);
        Table chosen = tables.stream().filter(one -> table == null || table.isBlank() || one.name.equals(table)).findFirst().orElse(null);
        if (chosen == null) return rows;
        Properties jdbc = new Properties();
        jdbc.setProperty("jdbc.url", DUCKDB);
        open(root, dataDir, jdbc, List.of(item));
        try (var connection = StudioSourceSupport.openJdbcConnection(dataDir, jdbc); var statement = connection.createStatement()) {
            statement.execute(jdbc.getProperty("jdbc.initScript"));
            try (var found = statement.executeQuery("SELECT * FROM " + chosen.id + " LIMIT " + limit)) {
                for (int i = 1; i <= found.getMetaData().getColumnCount(); i++) columns.add(found.getMetaData().getColumnLabel(i));
                while (found.next()) {
                    ArrayNode row = rows.addArray();
                    for (int i = 1; i <= columns.size(); i++) row.add(found.getString(i));
                }
            }
        }
        return rows;
    }

    /** How mappings refer to the tables of a registered database, or "" when it cannot be read this way. */
    static String prefixOf(List<Attached> attached, String sourceId) {
        for (Attached item : attached) if (item.source.id().equals(sourceId)) return item.prefix();
        return "";
    }

    /** Whether SQL reads a table of this database. */
    static boolean reads(String sql, Attached item) {
        return Pattern.compile("(?<![\\w.\"`])[\"`]?" + Pattern.quote(item.name) + "[\"`]?\\s*\\.", Pattern.CASE_INSENSITIVE).matcher(sql).find();
    }

    /**
     * Makes the connection read the databases that the SQL names. Others are left alone, so one that is not running
     * only affects the mappings that need it.
     * @return the names of the databases that were added
     */
    public static List<String> connect(Path root, Path dataDir, Properties jdbc, String sql) throws Exception {
        if (root == null) return List.of();
        List<Attached> used = new ArrayList<>();
        for (Attached item : list(root)) if (reads(sql, item)) used.add(item);
        if (used.isEmpty()) return List.of();
        open(root, dataDir, jdbc, used);
        return used.stream().map(item -> item.source.label()).collect(Collectors.toList());
    }

    /**
     * The part of a mapping that one database can answer alone. The Action service writes to one PostgreSQL database and
     * reads through the same connection, so what comes from other databases is left out there.
     */
    public static String mappingOf(Path root, String jdbcUrl, String mapping) throws Exception {
        Attached own = registered(root, jdbcUrl);
        List<Attached> others = new ArrayList<>(list(root));
        others.removeIf(item -> own != null && item.name.equals(own.name));
        boolean ofProject = own == null && SourceManifestStore.databaseKey(root, jdbcUrl).equals(SourceManifestStore.databaseKey(root,
                StudioSourceSupport.readProjectDefaults(root).path("jdbc").path("jdbcUrl").asText("")));
        if (own == null && !ofProject) return mapping;
        StringBuilder kept = new StringBuilder();
        for (String part : mapping.split("(?m)^(?=mappingId\\s|\\]\\])")) {
            String sql = part.replaceFirst("(?s)^.*?(?m:^source\\s)", "");
            if (!part.startsWith("mappingId")) kept.append(part);
            else if (others.stream().noneMatch(item -> reads(sql, item)) && (own == null || reads(sql, own))) {
                kept.append(own == null ? part : part.substring(0, part.length() - sql.length())
                        + Pattern.compile("(?<![\\w.\"`])[\"`]?" + Pattern.quote(own.name) + "[\"`]?\\s*\\.\\s*", Pattern.CASE_INSENSITIVE)
                        .matcher(sql).replaceAll(""));
            }
        }
        return kept.toString();
    }

    /** Under which name the password of a registered database is kept, or "". */
    public static String passwordAlias(Path root, String jdbcUrl) throws Exception {
        Attached own = registered(root, jdbcUrl);
        return own == null || own.source.secretRef() == null ? "" : own.source.secretRef().alias();
    }

    private static Attached registered(Path root, String jdbcUrl) throws Exception {
        String key = SourceManifestStore.databaseKey(root, jdbcUrl);
        for (Attached item : list(root)) if (SourceManifestStore.databaseKey(root, item.url).equals(key)) return item;
        return null;
    }

    private static void open(Path root, Path dataDir, Properties jdbc, List<Attached> used) throws Exception {
        List<String> servers = new ArrayList<>();
        List<String> files = new ArrayList<>();
        List<String> release = new ArrayList<>();
        Path extensions = dataDir.resolve("duckdb-extensions");
        Files.createDirectories(extensions);
        servers.add("SET extension_directory=" + text(extensions.toString()));
        String own = jdbc.getProperty("jdbc.url", "");
        boolean memory = own.startsWith(DUCKDB) && !Files.isRegularFile(Path.of("/").resolve(own.substring(DUCKDB.length()).replaceFirst("[?;].*$", "").replaceFirst("^:.*$", "")));
        List<Attached> all = new ArrayList<>(used);
        Attached project = null;
        if (!memory) {
            if (!own.startsWith(DUCKDB) && !SERVER.matcher(own).matches()) {
                throw new IllegalArgumentException("Several databases can be read together when the project database is DuckDB, PostgreSQL, MySQL or MariaDB.");
            }
            project = new Attached(null, "project_db", own);
            all.add(0, project);
        }
        Set<String> types = new LinkedHashSet<>();
        for (Attached item : all) types.add(item.type);
        types.remove("duckdb");
        for (String type : types) servers.add("INSTALL " + type + ";\nLOAD " + type);
        // MySQL compares text without regard to case, so it must not decide which rows match.
        if (types.contains("mysql")) {
            servers.add("SET mysql_experimental_filter_pushdown=" + all.stream().filter(item -> item.type.equals("mysql"))
                    .allMatch(item -> item.source != null && item.source.config().path("filterPushdown").asBoolean()));
        }
        for (Attached item : all) {
            boolean ours = item == project;
            String user = ours ? jdbc.getProperty("jdbc.user", "") : item.source.config().path("username").asText("");
            String password = ours ? jdbc.getProperty("jdbc.password", "") : SourceCredentials.forSource(root, dataDir, item.source).secret();
            boolean file = item.type.equals("duckdb") || item.type.equals("sqlite");
            (file ? files : servers).add(item.sql(user, password));
            if (file) release.add("DETACH " + identifier(item.name));
        }
        String select = project == null ? "" : "USE " + identifier(project.name) + "." + identifier(project.schema);
        jdbc.setProperty("jdbc.url", DUCKDB);
        jdbc.setProperty("jdbc.driver", "org.duckdb.DuckDBDriver");
        jdbc.remove("jdbc.user");
        jdbc.remove("jdbc.password");
        // Ontop opens one connection of its own to read the table definitions, and takes the others from the pool.
        List<String> everything = new ArrayList<>(servers);
        everything.addAll(files);
        if (!select.isEmpty()) everything.add(select);
        jdbc.setProperty("jdbc.initScript", String.join(";\n", everything));
        jdbc.setProperty(SharedDatabaseConnections.SERVERS, String.join(";\n", servers));
        jdbc.setProperty(SharedDatabaseConnections.FILES, String.join(";\n", files));
        jdbc.setProperty(SharedDatabaseConnections.RELEASE, String.join(";\n", release));
        jdbc.setProperty(SharedDatabaseConnections.SELECT, select);
        jdbc.setProperty(JDBCConnectionPool.class.getCanonicalName(), SharedDatabaseConnections.class.getCanonicalName());
    }

    /** The tables of one registered database, read the way queries read them. */
    public static List<Table> tables(Path root, Path dataDir, Attached item) throws Exception {
        Properties jdbc = new Properties();
        jdbc.setProperty("jdbc.url", DUCKDB);
        open(root, dataDir, jdbc, List.of(item));
        List<Table> tables = new ArrayList<>();
        try (var connection = StudioSourceSupport.openJdbcConnection(dataDir, jdbc); var statement = connection.createStatement()) {
            statement.execute(jdbc.getProperty("jdbc.initScript"));
            try (var rows = statement.executeQuery("SELECT table_name, column_name, data_type, NOT is_nullable FROM duckdb_columns()"
                    + " WHERE database_name = " + text(item.name) + " AND schema_name = " + text(item.schema) + " ORDER BY table_name, column_index")) {
                while (rows.next()) {
                    String name = rows.getString(1);
                    if (tables.isEmpty() || !tables.get(tables.size() - 1).name.equals(name)) tables.add(new Table(item, name));
                    tables.get(tables.size() - 1).columns.add(new String[]{rows.getString(2), rows.getString(3), rows.getBoolean(4) ? "1" : ""});
                }
            }
            try (var rows = statement.executeQuery("SELECT table_name, unnest(constraint_column_names) FROM duckdb_constraints()"
                    + " WHERE constraint_type = 'PRIMARY KEY' AND database_name = " + text(item.name) + " AND schema_name = " + text(item.schema))) {
                while (rows.next()) {
                    for (Table table : tables) if (table.name.equals(rows.getString(1))) table.keys.add(rows.getString(2));
                }
            }
        }
        return tables;
    }

    public static final class Table {
        public final String id;
        public final String name;
        public final String label;
        /** Name, type, and "1" when it is never empty. */
        public final List<String[]> columns = new ArrayList<>();
        public final Set<String> keys = new LinkedHashSet<>();

        private Table(Attached item, String name) {
            this.name = name;
            this.id = item.prefix() + identifier(name);
            this.label = item.source.label() + " · " + name;
        }
    }

    public static void describe(ArrayNode sources, Path root) {
        try {
            List<Attached> attached = list(root);
            for (var source : sources) {
                String prefix = prefixOf(attached, source.path("id").asText());
                if (!prefix.isEmpty()) ((com.fasterxml.jackson.databind.node.ObjectNode) source).put("sqlPrefix", prefix);
            }
        } catch (Exception ignored) {
            // The list is still useful while the project is being configured.
        }
    }

    private static String absolute(Path root, String url) {
        for (String start : List.of(DUCKDB, "jdbc:sqlite:")) {
            if (!url.startsWith(start)) continue;
            String file = url.substring(start.length()).replaceFirst("[?;].*$", "");
            return file.isBlank() || file.startsWith(":") ? "" : start + root.resolve(file).normalize();
        }
        return SERVER.matcher(url).matches() ? url : "";
    }

    private static String option(String server, String name, String fallback) {
        Matcher found = Pattern.compile("[?&]" + name + "=([^&]+)").matcher(server);
        return found.find() ? URLDecoder.decode(found.group(1), StandardCharsets.UTF_8) : fallback;
    }

    private static String text(String value) { return "'" + value.replace("'", "''") + "'"; }

    private static String identifier(String value) {
        return value.matches("[a-z_][a-z0-9_]*") ? value : "\"" + value.replace("\"", "\"\"") + "\"";
    }
}
