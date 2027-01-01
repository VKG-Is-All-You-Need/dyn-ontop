'use strict';

const { createHash } = require('node:crypto');
const { lstat, readdir, readFile } = require('node:fs/promises');
const { join } = require('node:path');

const MAX_DEPTH = 4;
const MAX_FILES = 2000;
const MAX_ENTRIES = 64;
/** Database content can change without any project file changing. */
const DATABASE_TTL_MS = 5 * 60 * 1000;

/** The parts of a project each read depends on; anything else may change without reading again. */
const PARTS = {
  'project-ontology': ['files'],
  'modeler-scene': ['files', 'modeler', 'layout'],
  'modeler-catalog': ['files', 'modeler'],
  'actions-scene': ['files', 'actions'],
  'source-catalog': ['files'],
  'source-sample': ['files'],
  'source-usage': ['files', 'pipelines', 'modeler'],
  questions: ['files', 'actions'],
  graph: ['files'],
  object: ['files'],
  neighbors: ['files']
};
const FROM_DATABASE = new Set(['modeler-catalog', 'questions', 'graph', 'object', 'neighbors']);

async function stamp(path) {
  const info = await lstat(path, { bigint: true }).catch(() => null);
  return info ? `${info.mtimeNs}:${info.ctimeNs}:${info.size}:${info.ino}` : '-';
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Every file below a directory, in a stable order. */
async function listFiles(root, skip, start = '') {
  const found = [];
  const queue = [{ path: start, depth: 0 }];
  while (queue.length > 0 && found.length < MAX_FILES) {
    const { path, depth } = queue.shift();
    const entries = await readdir(join(root, path), { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (skip(entry.name)) continue;
      const child = path ? `${path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth + 1 < MAX_DEPTH) queue.push({ path: child, depth: depth + 1 });
      } else if (found.length < MAX_FILES) {
        found.push(child);
      }
    }
  }
  return found;
}

async function stampAll(root, paths) {
  const lines = await Promise.all(paths.map(async path => `${path} ${await stamp(join(root, path))}`));
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** What the project looked like when a result was read. Only file times and sizes are looked at. */
async function projectParts(root, skip) {
  const manifest = await readJson(join(root, 'dyontop.json'));
  const named = [manifest?.workspace, ...Object.values(manifest?.files ?? {})].filter(path => typeof path === 'string');
  const [files, modeler, actions, pipelines, session] = await Promise.all([
    listFiles(root, skip),
    listFiles(root, name => name === 'session.json', '.dyontop/modeler'),
    listFiles(root, () => false, '.dyontop/actions'),
    listFiles(root, name => !/\.(?:pipeline(?:\.draft)?|extraction|overrides)\.json$/.test(name), '.dyontop/pipelines'),
    readJson(join(root, '.dyontop/modeler/session.json'))
  ]);
  const [filesStamp, modelerStamp, actionsStamp, pipelinesStamp, layout] = await Promise.all([
    stampAll(root, [...new Set([...files, ...named])].sort()),
    stampAll(root, modeler), stampAll(root, actions), stampAll(root, pipelines), stamp(join(root, '.dyontop/modeler/session.json'))
  ]);
  // Moving a card on the canvas rewrites the session file but not the draft itself.
  return { files: filesStamp, modeler: `${modelerStamp}:${session?.draftRevision ?? ''}`, actions: actionsStamp, pipelines: pipelinesStamp, layout };
}

/** Results of engine reads for one project, reused until a file they depend on changes. */
function createReadCache(root, skip) {
  const entries = new Map();
  let epoch = 0;

  async function versionFor(name) {
    const parts = await projectParts(root, skip);
    return PARTS[name].map(part => parts[part]).join('|');
  }

  function store(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  }

  return {
    /**
     * @param name which read this is, @param key everything the caller asked for, including whose credentials it uses.
     * Simultaneous callers share one engine run. Failures are never kept.
     */
    async read(name, key, run, { fresh = false } = {}) {
      const id = `${name}\0${key}`;
      const version = await versionFor(name);
      const known = entries.get(id);
      const current = known && known.version === version && (!FROM_DATABASE.has(name) || Date.now() - known.at < DATABASE_TTL_MS);
      if (current && (known.pending || !fresh)) return known.result;
      const startedIn = epoch;
      const entry = { version, at: Date.now(), pending: true };
      entry.result = Promise.resolve().then(run);
      store(id, entry);
      const forget = () => { if (entries.get(id) === entry) entries.delete(id); };
      try {
        const result = await entry.result;
        entry.pending = false;
        if (!result?.ok || startedIn !== epoch || await versionFor(name) !== version) forget();
        return result;
      } catch (error) {
        forget();
        throw error;
      }
    },
    /** Keep a scene that an edit has just returned, so that showing it does not read it again. */
    async keep(name, key, result) {
      if (!result?.ok) return;
      const startedIn = epoch;
      const version = await versionFor(name);
      if (startedIn === epoch) store(`${name}\0${key}`, { version, at: Date.now(), pending: false, result: Promise.resolve(result) });
    },
    clear() {
      epoch++;
      entries.clear();
    }
  };
}

module.exports = { createReadCache };
