package it.unibz.inf.ontop.studio.source;

import com.google.inject.Inject;
import it.unibz.inf.ontop.answering.connection.pool.JDBCConnectionPool;
import it.unibz.inf.ontop.injection.OntopSystemSQLSettings;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;

/**
 * Keeps the connections to database servers open between queries, because making them takes longer than most queries.
 * Database files are only opened while a query runs: an open file cannot be written by its owner.
 */
public class SharedDatabaseConnections implements JDBCConnectionPool {
    static final String SERVERS = "dyontop.attach.servers";
    static final String FILES = "dyontop.attach.files";
    static final String RELEASE = "dyontop.attach.release";
    static final String SELECT = "dyontop.attach.select";

    private final OntopSystemSQLSettings settings;
    private Connection hub;
    private int lent;
    private boolean closed;

    @Inject
    private SharedDatabaseConnections(OntopSystemSQLSettings settings) { this.settings = settings; }

    @Override
    public synchronized Connection getConnection() throws SQLException {
        if (closed) throw new SQLException("The connection pool is closed");
        if (hub == null) {
            Connection opened = DriverManager.getConnection("jdbc:duckdb:");
            try {
                execute(opened, SERVERS);
            } catch (SQLException failure) {
                opened.close();
                throw failure;
            }
            hub = opened;
        }
        if (lent == 0) execute(hub, FILES);
        Connection own = null;
        try {
            own = (Connection) hub.getClass().getMethod("duplicate").invoke(hub);
            execute(own, SELECT);
        } catch (ReflectiveOperationException | SQLException failure) {
            if (own != null) own.close();
            if (lent == 0) execute(hub, RELEASE);
            throw failure instanceof SQLException ? (SQLException) failure : new SQLException("Could not open a DuckDB connection", failure);
        }
        lent++;
        return lend(own);
    }

    private Connection lend(Connection own) {
        boolean[] returned = {false};
        return (Connection) Proxy.newProxyInstance(Connection.class.getClassLoader(), new Class<?>[]{Connection.class}, (proxy, method, arguments) -> {
            if (method.getName().equals("close")) {
                synchronized (this) {
                    if (!returned[0]) {
                        returned[0] = true;
                        giveBack(own);
                    }
                }
                return null;
            }
            try {
                return method.invoke(own, arguments);
            } catch (InvocationTargetException failure) {
                throw failure.getCause();
            }
        });
    }

    private void giveBack(Connection own) throws SQLException {
        lent--;
        own.close();
        if (lent > 0) return;
        if (closed) hub.close();
        else execute(hub, RELEASE);
    }

    @Override
    public synchronized void close() {
        closed = true;
        try {
            if (hub != null && lent == 0) hub.close();
        } catch (SQLException ignored) {
            // Nothing reads through it any more.
        }
    }

    private void execute(Connection connection, String script) throws SQLException {
        String sql = settings.getProperty(script).orElse("");
        if (sql.isEmpty()) return;
        try (var statement = connection.createStatement()) {
            statement.execute(sql);
        }
    }
}
