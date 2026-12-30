'use strict';

const { createHash } = require('node:crypto');
const { lstat, mkdir, readdir, readFile, rm, writeFile } = require('node:fs/promises');
const { basename, dirname, join } = require('node:path');
const { projectFiles } = require('./project-scaffold.cjs');

const MODELER_DRAFT = '.dyontop/modeler';
const ACTIONS_DRAFT = '.dyontop/actions';
const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** Where a first publish puts documents that the manifest does not name yet. */
const DEFAULT_TARGETS = ['model.ttl', 'read.obda', 'read.r2rml.ttl', 'shapes.ttl', 'functions.json', 'actions.ttl', 'writes.yaml']
  .map(name => `ontology/${name}`);

const digest = content => content === null ? '' : createHash('sha256').update(content).digest('hex');

/** A regular file inside the project, or null. Links are never followed, at any level. */
async function readRegular(root, path) {
  let current = root;
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..') return null;
    current = join(current, part);
    const info = await lstat(current).catch(() => null);
    if (!info || info.isSymbolicLink()) return null;
    if (current === join(root, path)) return info.isFile() && info.size <= MAX_FILE_BYTES ? readFile(current) : null;
  }
  return null;
}

async function readJson(root, path) {
  try {
    return JSON.parse((await readRegular(root, path)).toString('utf8'));
  } catch {
    return null;
  }
}

async function draftFiles(root, directory) {
  const info = await lstat(join(root, directory)).catch(() => null);
  if (!info?.isDirectory()) return [];
  const found = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    if (entry.isFile()) found.push(`${directory}/${entry.name}`);
    else if (entry.isDirectory()) found.push(...await draftFiles(root, `${directory}/${entry.name}`));
  }
  return found;
}

/** What is staged and waiting to be published. Reads a few small files, so it is cheap enough to poll. */
async function draftStatus(root) {
  const [modelerSession, actions] = await Promise.all([
    readJson(root, `${MODELER_DRAFT}/session.json`), readJson(root, `${ACTIONS_DRAFT}/session.json`)
  ]);
  // Dragging a card only records its position, which needs no publishing.
  const modeler = modelerSession?.modifiedRoles?.length ? modelerSession : null;
  const has = (session, role) => Array.isArray(session?.modifiedRoles) && session.modifiedRoles.includes(role);
  let classes = 0;
  if (has(modeler, 'ontology')) {
    const text = (await readRegular(root, `${MODELER_DRAFT}/ontology.draft.ttl`))?.toString('utf8') ?? '';
    classes = (text.match(/\ba\s+owl:Class\b/g) ?? []).length;
  }
  const functions = has(actions, 'functions')
    ? (await readJson(root, `${ACTIONS_DRAFT}/functions.draft.json`))?.functions?.length ?? 0 : 0;
  const writes = has(actions, 'writes')
    ? (await readRegular(root, `${ACTIONS_DRAFT}/writes.draft.yaml`))?.toString('utf8') ?? '' : '';
  const actionCount = (writes.match(/^\s*-?\s*["']?actionIri["']?\s*:/gm) ?? []).length;
  return {
    ok: true,
    ontology: Boolean(modeler),
    actionsDraft: Boolean(actions),
    classes,
    functions,
    actions: actionCount,
    revision: modeler || actions ? `${modeler?.draftRevision ?? ''}|${actions?.draftRevision ?? ''}` : ''
  };
}

/** Everything a publish may write, kept so that it can be taken back. */
async function capture(root) {
  const config = await readJson(root, 'dyontop.json');
  const targets = new Set(['dyontop.json', ...DEFAULT_TARGETS]);
  if (typeof config?.workspace === 'string') targets.add(config.workspace);
  for (const path of Object.values(config?.files ?? {})) if (typeof path === 'string') targets.add(path);
  const published = new Map();
  for (const path of targets) published.set(path, await readRegular(root, path));
  const drafts = new Map();
  for (const path of [...await draftFiles(root, MODELER_DRAFT), ...await draftFiles(root, ACTIONS_DRAFT)]) {
    drafts.set(path, await readRegular(root, path));
  }
  return { published, drafts, after: null };
}

/** Record what the publish wrote. Undo refuses to run once anything has been edited since. */
async function seal(root, snapshot) {
  snapshot.after = new Map();
  for (const path of snapshot.published.keys()) snapshot.after.set(path, digest(await readRegular(root, path)));
}

async function restore(root, snapshot, { rollback = false } = {}) {
  for (const [path, expected] of snapshot.after) {
    if (digest(await readRegular(root, path)) !== expected) {
      return { ok: false, code: 'CHANGED_SINCE', message: `${path} was edited after publishing, so it was left as it is.` };
    }
  }
  if (!rollback && (await draftStatus(root)).revision) {
    return { ok: false, code: 'NEW_DRAFT', message: 'A newer draft is waiting. Publish or discard it first.' };
  }
  const write = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  for (const [path, content] of snapshot.published) {
    if (digest(content) === snapshot.after.get(path)) continue;
    if (content === null) await rm(join(root, path), { force: true });
    else await write(path, content);
  }
  // Sessions go last: a draft counts as staged once its session file exists.
  const drafts = [...snapshot.drafts].filter(([, content]) => content !== null)
    .sort(([a], [b]) => Number(a.endsWith('/session.json')) - Number(b.endsWith('/session.json')));
  for (const [path, content] of drafts) if (await readRegular(root, path) === null) await write(path, content);
  return { ok: true };
}

/**
 * A new project starts with one example object. Once the model no longer has its class, remove the example,
 * but only while the files still hold exactly what Studio wrote.
 */
async function clearTemplateSample(root) {
  const template = projectFiles(basename(root));
  const read = async path => (await readRegular(root, path))?.toString('utf8') ?? null;
  const model = await read('ontology/model.ttl');
  if (model === null || /[:#/]Asset\b/.test(model)) return false;
  if (await read('ontology/facts.nq') !== template['ontology/facts.nq']) return false;
  await writeFile(join(root, 'ontology/facts.nq'), '');
  if (await read('ontology/query.rq') === template['ontology/query.rq']) {
    await writeFile(join(root, 'ontology/query.rq'), 'SELECT ?item ?type WHERE {\n  ?item a ?type .\n} LIMIT 25\n');
  }
  return true;
}

module.exports = { capture, clearTemplateSample, draftStatus, restore, seal };
