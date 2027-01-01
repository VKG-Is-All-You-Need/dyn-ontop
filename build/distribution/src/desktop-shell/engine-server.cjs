'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const IDLE_MS = 10 * 60 * 1000;
const MAX_SERVERS = 3;

/** The engine could not take the request at all, so running it another way cannot repeat its effects. */
class EngineUnavailable extends Error {}

/**
 * Keeps one engine process per open project. Starting Java and compiling the mapping takes seconds, a query on a
 * running engine takes milliseconds. The process re-reads the project for every command, so it never answers from old files.
 */
function createEngineServers({ java, args, environment }) {
  const servers = new Map();

  function start(key, { root, jdbcPassword: password, sourceSecrets }) {
    const env = environment();
    delete env.DYONTOP_ACTION_TOKEN;
    delete env.DYONTOP_JDBC_PASSWORD;
    delete env.DYONTOP_SOURCE_SECRET;
    delete env.DYONTOP_SOURCE_SECRETS;
    if (password !== undefined) env.DYONTOP_JDBC_PASSWORD = password;
    if (sourceSecrets?.size) env.DYONTOP_SOURCE_SECRETS = JSON.stringify(Object.fromEntries(sourceSecrets));
    const child = spawn(java, args(root), { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const server = { child, waiting: new Map(), lastUsed: Date.now(), next: 1, answered: false, closed: false, timer: null };
    const end = () => {
      if (server.closed) return;
      server.closed = true;
      clearTimeout(server.timer);
      if (servers.get(key) === server) servers.delete(key);
      // A process that never answered anything did not start, which is safe to try another way.
      const error = server.answered ? new Error('The engine stopped.') : new EngineUnavailable();
      for (const { reject } of server.waiting.values()) reject(error);
      server.waiting.clear();
    };
    server.close = () => {
      end();
      child.stdin.end();
      child.kill();
    };
    child.on('error', end);
    child.on('exit', end);
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', line => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      server.answered = true;
      const request = server.waiting.get(message.id);
      server.waiting.delete(message.id);
      request?.resolve(message.result);
      rest(server);
    });
    servers.set(key, server);
    for (const [other, item] of servers) {
      if (servers.size <= MAX_SERVERS) break;
      if (other !== key && item.waiting.size === 0) item.close();
    }
    return server;
  }

  function rest(server) {
    server.lastUsed = Date.now();
    clearTimeout(server.timer);
    if (server.waiting.size > 0 || server.closed) return;
    server.timer = setTimeout(() => server.close(), IDLE_MS);
    server.timer.unref?.();
  }

  return {
    /** @param session root, credential and password of the caller; sessions with different passwords never share a process. */
    call(session, command, { options = [], input, signal, timeout }) {
      const key = `${session.root}\0${session.credential}`;
      let server = servers.get(key);
      if (!server) server = start(key, session);
      else {
        // The least recently used comes first when one has to go.
        servers.delete(key);
        servers.set(key, server);
      }
      clearTimeout(server.timer);
      const id = server.next++;
      return new Promise((resolve, reject) => {
        const settle = done => value => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          done(value);
        };
        const abort = () => {
          // The query has its own time limit, so it is left to finish and the engine stays warm.
          server.waiting.set(id, { resolve() {}, reject() {} });
          settle(reject)(new Error('Replaced by a newer request.'));
        };
        const timer = setTimeout(() => {
          server.waiting.delete(id);
          settle(reject)(new Error('The engine took too long.'));
          server.close();
        }, timeout);
        server.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
        if (signal?.aborted) return abort();
        signal?.addEventListener('abort', abort, { once: true });
        server.child.stdin.write(JSON.stringify({ id, command, options, input }) + '\n');
      });
    },
    close(root) {
      for (const [key, server] of [...servers]) {
        if (root === undefined || key.startsWith(`${root}\0`)) server.close();
      }
    }
  };
}

module.exports = { createEngineServers, EngineUnavailable };
