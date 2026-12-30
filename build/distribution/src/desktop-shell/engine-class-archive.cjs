'use strict';

const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { existsSync, readdirSync, statSync } = require('node:fs');
const { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { promisify } = require('node:util');
const { writeProjectFiles } = require('./project-scaffold.cjs');

const runProcess = promisify(execFile);
const START_DELAY_MS = 4000;
const WARM_UP = [
  ['project-ontology', { operation: 'read' }], ['project-modeler', { operation: 'scene' }],
  ['project-modeler', { operation: 'catalog' }], ['project-actions', { operation: 'scene' }], ['graph', null]
];

/** Names this engine build and Java runtime, so that an update never reuses an old archive. */
function engineKey(engine, java) {
  const hash = createHash('sha256');
  const add = path => {
    const { size, mtimeMs } = statSync(path);
    hash.update(`${path} ${size} ${mtimeMs}\n`);
  };
  add(java);
  add(join(engine, 'workspace-cli.jar'));
  for (const name of readdirSync(join(engine, 'lib')).sort()) add(join(engine, 'lib', name));
  return hash.digest('hex').slice(0, 24);
}

/**
 * Each engine command starts its own Java process and spends most of its time loading classes. A class-data archive,
 * made once per engine build in the background, removes about half of that. Without one everything still works.
 */
function createClassArchive({ engine, java, launcher, directory, environment }) {
  let file = '';
  let started = false;
  let timer;
  const stop = new AbortController();
  // The archive is optional, so Java must never print a warning about it in front of a JSON answer.
  const flags = () => file ? [`-XX:SharedArchiveFile=${file}`, '-Xshare:auto', '-Xlog:disable'] : [];

  async function build(target) {
    const work = await mkdtemp(join(tmpdir(), 'dyontop-classes-'));
    try {
      const project = join(work, 'project');
      await mkdir(project);
      await writeProjectFiles(project);
      const run = (args, input) => {
        const running = runProcess(java, args, {
          cwd: work, env: environment(), signal: stop.signal, windowsHide: true, timeout: 90000, maxBuffer: 32 * 1024 * 1024
        });
        running.child.stdin.on('error', () => {});
        running.child.stdin.end(input ?? '');
        return running;
      };
      const classes = new Set();
      for (const [index, [command, input]] of WARM_UP.entries()) {
        const list = join(work, `${index}.lst`);
        await run([
          `-XX:DumpLoadedClassList=${list}`, '-Xshare:off', `-Ddyontop.home=${engine}`, `-Ddyontop.data=${join(work, 'data')}`,
          `-Dlogback.configurationFile=${join(engine, 'log', 'logback.xml')}`, '-jar', launcher,
          'workspace', command, '--project', project
        ], input ? JSON.stringify(input) : undefined);
        for (const line of (await readFile(list, 'utf8')).split(/\r?\n/)) {
          if (line && !line.startsWith('#') && !line.includes('@lambda') && !line.includes('source:')) classes.add(line);
        }
      }
      const list = join(work, 'classes.lst');
      await writeFile(list, [...classes].sort().join('\n') + '\n');
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const partial = `${target}.${process.pid}.part`;
      try {
        await run(['-Xshare:dump', `-XX:SharedArchiveFile=${partial}`, `-XX:SharedClassListFile=${list}`, '-XX:+UseSerialGC', '-cp', launcher]);
        await rename(partial, target);
      } finally {
        await rm(partial, { force: true });
      }
      for (const name of await readdir(dirname(target))) {
        if (/^engine-[0-9a-f]{24}\.jsa$/.test(name) && join(dirname(target), name) !== target) {
          await rm(join(dirname(target), name), { force: true });
        }
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  return {
    /** For commands that take a moment: skip the slow, optimizing compiler as well. */
    quick: () => [...flags(), '-XX:TieredStopAtLevel=1', '-XX:+UseSerialGC'],
    /** For queries and other work that may run long. */
    normal: flags,
    prepare() {
      if (started) return;
      started = true;
      let target;
      try {
        target = join(directory, `engine-${engineKey(engine, java)}.jsa`);
      } catch {
        return;
      }
      if (existsSync(target)) {
        file = target;
        return;
      }
      timer = setTimeout(() => build(target).then(() => { file = target; }, () => {}), START_DELAY_MS);
      timer.unref?.();
    },
    dispose() {
      clearTimeout(timer);
      stop.abort();
    }
  };
}

module.exports = { createClassArchive };
