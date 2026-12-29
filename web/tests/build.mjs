// The page as it is deployed, before it is: built for production (vite build, the module as the tests ran it, no
// source maps), served by the production server (crates/app, by ../app.mjs) on a port of its own, and the smoke test's
// checks run against it (tests/smoke.mjs), all but the ones that need the archive and the ZXDB over the network. What
// only the production build can get wrong (an asset the dev server serves and the build does not emit, a module served
// as the wrong type, the compression) is found here, not after a deploy.
//
// Its seven parts each claim the files they test (PARTS, below), and run only for what nerd says changed of them
// (NERD_CHANGED): a file they all stand on (SHARED) runs every one, and so does one that none claims. Cargo.toml and
// Cargo.lock are read for what changed in them against NERD_BASE: Cargo.lock runs the module's two parts where a
// package zx-wasm or crux's wasm tool reaches changed, the server's four checks where a package app reaches changed,
// and none otherwise; Cargo.toml runs what its changed entries reach (none for comments, profile.test, profile.server,
// or entries outside those three crates, and all for anything it cannot place). tests/build-choose.test.mjs, of
// web-unit, holds the choosing. The build is kept in target/web-build, under a hash of everything it reads, so that a
// change only the server's checks stand on serves the build as it was and reports the build skipped. The test holds
// itself to that before anything starts, as crux's harness holds a suite `granular` (crux#168): every file of its
// covers in nerd.toml shared, read for its change, or claimed, and none but what is shared claimed by more than MOST
// of the parts. It counts parts, and reads no clock.
//
//   nerd test web-build

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { claimable, coarse, covered, covers, repository, was } from './parts.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

// --- What each part tests ---------------------------------------------------------------------------------------------

// The files that the server's four checks stand on: every request they make goes through it.
const SERVER = ['crates/app/Cargo.toml', 'crates/app/src/lib.rs', 'crates/app/src/main.rs', 'crux/server', 'web/app.mjs', 'web/tests/smoke.mjs'];
// What goes into the module, which the build bundles and the Chrome check runs.
const MODULE = ['crux/wasm', 'roms', 'scripts/build-wasm.sh'];

/** Each part, by the name it is reported under, with the files it claims: a change to one of them runs it. */
export const PARTS = [
  { part: 'vite build', claims: ['web/src', 'web/index.html', 'web/how.html', 'web/public', ...MODULE] },
  { part: 'index.html sent tight', claims: ['web/index.html'] },
  { part: 'how.html sent tight', claims: ['web/how.html'] },
  // The page's HTML, with what the server puts at the end of its head: the usage's script, with its list, and the load's tag.
  { part: 'the page is handed out, compressed', claims: [...SERVER, 'web/index.html', 'crux/load', 'crux/usage', 'usage.json', 'crates/app/src/zxdb.rs'] },
  { part: 'the build log is handed out at /how.html, with its sheet and its fonts', claims: [...SERVER, 'web/how.html', 'web/src/how', 'web/src/fonts'] },
  { part: 'only the archive’s game paths come through', claims: [...SERVER, 'crates/app/src/pass.rs'] },
  // The page as a reader's browser runs it: all of it, and what the server adds to it (the load's script and the usage's, the widget,
  // nerd's events, the pass-through the library asks), on crux's launch of Chrome.
  {
    part: 'the page starts the real machine in Chrome, with no errors, and it is the machine the tests passed',
    claims: [...SERVER, 'web/src', '!web/src/how', 'web/index.html', 'web/public', ...MODULE, 'crux/load', 'crux/usage', 'usage.json', 'crux/widget', 'crux/telemetry', 'crates/app/src/pass.rs', 'crux/chrome/launch.ts'],
  },
];
/** What every part stands on: how the page is built (vite and its config), crux/chrome's locked runner, and this test
 * itself, with what it chooses by (parts.mjs). */
export const SHARED = ['web/vite.config.ts', 'web/package.json', 'web/package-lock.json', 'web/tsconfig.json', 'web/tests/build.mjs', 'web/tests/parts.mjs', 'crux/chrome/package.json', 'crux/chrome/package-lock.json', 'crux/chrome/ready.sh'];
/** The files read for what changed in them against NERD_BASE, rather than claimed whole. */
export const READ = ['Cargo.toml', 'Cargo.lock'];
/** The most of the parts a file not shared may claim: the server's four checks, of seven. A quarter would let a file
 * claim one part alone, and the build stands under every check of what it built. */
export const MOST = 4 / 7;

const SERVER_PARTS = PARTS.filter((p) => covered(p.claims, 'crates/app/src/main.rs')).map((p) => p.part);
const MODULE_PARTS = PARTS.filter((p) => covered(p.claims, 'scripts/build-wasm.sh')).map((p) => p.part);

// --- The files read for what changed in them -----------------------------------------------------------------------

/** Cargo.lock's packages, by `name version`: each block's text, and the packages it depends on. */
function lockOf(text) {
  const packages = new Map();
  for (const entry of (text ?? '').split(/^\[\[package\]\]$/m).slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(entry)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(entry)?.[1];
    if (!name) continue;
    const deps = [...(/^dependencies = \[([^\]]*)\]/m.exec(entry)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map(([, dep]) => dep.split(' ').slice(0, 2));
    packages.set(`${name} ${version}`, { name, entry: entry.trim(), deps });
  }
  return packages;
}

/** The packages (by `name version`) each root crate transitively reaches in a parsed lockfile. */
function reachOf(packages, roots) {
  const keys = ([name, version]) => {
    if (version) return packages.has(`${name} ${version}`) ? [`${name} ${version}`] : [];
    return [...packages.keys()].filter((k) => packages.get(k).name === name);
  };
  const reach = {};
  for (const rootName of roots) {
    const seen = new Set();
    const stack = keys([rootName]);
    while (stack.length) {
      const k = stack.pop();
      if (!k || seen.has(k) || !packages.has(k)) continue;
      seen.add(k);
      for (const dep of packages.get(k).deps) for (const next of keys(dep)) stack.push(next);
    }
    reach[rootName] = seen;
  }
  return reach;
}

/** The package names each side of web-build reaches across `locks`: app (server), wasm (tool), zx-wasm (module). */
function madeOf(...locks) {
  const sets = { app: new Set(), wasmTool: new Set(), wasmModule: new Set() };
  for (const lock of locks) {
    const packages = lockOf(lock);
    const reach = reachOf(packages, ['app', 'wasm', 'zx-wasm']);
    for (const k of reach.app) sets.app.add(packages.get(k).name);
    for (const k of reach.wasm) sets.wasmTool.add(packages.get(k).name);
    for (const k of reach['zx-wasm']) sets.wasmModule.add(packages.get(k).name);
  }
  return sets;
}

/** Which sides of web-build a Cargo.lock change from `before` to `after` reaches, or null where a lock cannot be read. */
export function lockReaches(before, after) {
  const [old, now] = [lockOf(before), lockOf(after)];
  if (!old.size || !now.size) return null;
  const changed = [...new Set([...old.keys(), ...now.keys()])].filter((k) => old.get(k)?.entry !== now.get(k)?.entry);
  const reaches = [reachOf(old, ['app', 'wasm', 'zx-wasm']), reachOf(now, ['app', 'wasm', 'zx-wasm'])];
  const by = (name) => changed.some((k) => reaches.some((reach) => reach[name].has(k)));
  return { app: by('app'), module: by('zx-wasm') || by('wasm') };
}

/** A line of TOML without its comment, and how many brackets it leaves open; what a string holds is neither. */
function bare(line) {
  let text = '';
  let open = 0;
  for (const [token] of line.matchAll(/"(?:\\.|[^"\\])*"|'[^']*'|./g)) {
    if (token === '#') break;
    if (token === '[' || token === '{') open++;
    if (token === ']' || token === '}') open--;
    text += token;
  }
  return { text: text.trim(), open };
}

/** A Cargo.toml's entries, each its table and key (`profile.test.opt-level`) and its value as written, comments left
 * out; or null for one written in a way not read here (an array of tables, a string of many lines). */
function entries(toml) {
  if (/"""|'''/.test(toml)) return null;
  const found = new Map();
  let table = '';
  const lines = toml.split('\n').map(bare);
  for (let i = 0; i < lines.length; i++) {
    let { text, open } = lines[i];
    if (!text) continue;
    const header = /^\[([^[\]]+)\]$/.exec(text)?.[1];
    if (header) {
      table = `${header.trim()}.`;
      continue;
    }
    while (open > 0 && ++i < lines.length) {
      text += ` ${lines[i].text}`;
      open += lines[i].open;
    }
    const [, key, value] = /^([^=[\]]+?)\s*=\s*(.+)$/.exec(text) ?? [];
    if (!key || open !== 0) return null;
    found.set(table + key, value);
  }
  return found;
}

/** The parts a change from `before` to `after` of the workspace's Cargo.toml reaches: web/app.mjs builds `app` with
 * profile.dev (SERVER_PARTS), and scripts/build-wasm.sh builds `wasm` with profile.dev and `zx-wasm` with
 * profile.release (MODULE_PARTS). profile.test and profile.server build nothing here. Anything else (resolver, edition,
 * patch, an unknown profile) or what cannot be read returns { all: why }. `named(dir)` is the package names a member's
 * Cargo.toml has had; empty runs all. */
export function manifestReaches(before, after, made, named) {
  const [a, b] = [entries(before), entries(after)];
  if (!a || !b) return { all: 'which cannot be read for what changed' };
  const moduleMade = new Set([...made.wasmTool, ...made.wasmModule]);
  const reached = new Set();
  const add = (list) => {
    for (const part of list) reached.add(part);
  };
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [old, now] = [a.get(key), b.get(key)];
    if (old === now) continue;
    if (key === 'workspace.members') {
      const dirs = (value) => [...(value ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      const [wasDirs, isDirs] = [dirs(old), dirs(now)];
      for (const dir of [...wasDirs.filter((d) => !isDirs.includes(d)), ...isDirs.filter((d) => !wasDirs.includes(d))]) {
        const names = named(dir);
        if (!names.length) return { all: `whose member ${dir} cannot be placed` };
        if (names.some((n) => moduleMade.has(n))) add(MODULE_PARTS);
        if (names.some((n) => made.app.has(n))) add(SERVER_PARTS);
      }
      continue;
    }
    const dependency = /^workspace\.dependencies\."?([\w-]+)/.exec(key)?.[1];
    if (dependency) {
      const renamed = (value) => /\bpackage\s*=\s*"([^"]+)"/.exec(value ?? '')?.[1] ?? [];
      const dotted = key === `workspace.dependencies.${dependency}.package` ? [old, now].flatMap((v) => /^"([^"]+)"$/.exec(v ?? '')?.[1] ?? []) : [];
      const names = [dependency, ...[old, now].flatMap(renamed), ...dotted];
      if (names.some((n) => moduleMade.has(n))) add(MODULE_PARTS);
      if (names.some((n) => made.app.has(n))) add(SERVER_PARTS);
      continue;
    }
    const [, profile, only] = /^profile\.([\w-]+)\.(?:package\."?([\w-]+))?/.exec(key) ?? [];
    if (!profile) return { all: `whose ${key} they all stand on` };
    if (profile === 'test' || profile === 'server') continue;
    if (profile === 'release') {
      if (!only || made.wasmModule.has(only)) add(MODULE_PARTS);
    } else if (profile === 'dev') {
      if (!only || made.wasmTool.has(only)) add(MODULE_PARTS);
      if (!only || made.app.has(only)) add(SERVER_PARTS);
    } else {
      return { all: `whose ${key} they all stand on` };
    }
  }
  return { parts: [...reached] };
}

/** The parts `changed` runs, and why: every one for nothing changed (the test run whole), for a file they all share,
 * and for one no part claims; of Cargo.toml and Cargo.lock, what their change reaches (`read(file)` gives a file as it
 * was, and as it is). */
export function choose(changed, read = () => [null, null]) {
  if (!changed.length) return { chosen: PARTS, because: 'all of it' };
  const all = (why) => ({ chosen: PARTS, because: `every part, for ${why}` });
  const chosenBy = new Set();
  const why = [];
  for (const file of changed) {
    if (file === 'Cargo.lock') {
      const [before, after] = read(file);
      if (before === null || after === null) return all('Cargo.lock, as it was cannot be read');
      const reached = lockReaches(before, after);
      if (!reached) return all('Cargo.lock, which cannot be read for what changed');
      if (reached.module) for (const part of MODULE_PARTS) chosenBy.add(part);
      if (reached.app) for (const part of SERVER_PARTS) chosenBy.add(part);
      const sides = [reached.module && 'the module', reached.app && 'the server'].filter(Boolean);
      why.push(`Cargo.lock (${sides.length ? sides.join(' and ') : 'no package web-build builds'})`);
    } else if (file === 'Cargo.toml') {
      const [before, after] = read(file);
      const locks = read('Cargo.lock').filter((lock) => lock !== null);
      if (before === null || after === null || !locks.length) return all('Cargo.toml, as it was cannot be read');
      const named = (dir) => read(`${dir}/Cargo.toml`).flatMap((toml) => /^name = "([^"]+)"$/m.exec(toml ?? '')?.[1] ?? []);
      const reached = manifestReaches(before, after, madeOf(...locks), named);
      if (reached.all) return all(`Cargo.toml, ${reached.all}`);
      for (const part of reached.parts) chosenBy.add(part);
      why.push(`Cargo.toml (${reached.parts.length ? `${reached.parts.length} parts its changed entries reach` : 'nothing web-build builds'})`);
    } else if (covered(SHARED, file)) {
      return all(`${file}, which they all stand on`);
    } else {
      const claiming = PARTS.filter((p) => covered(p.claims, file));
      if (!claiming.length) return all(`${file}, which no part claims`);
      for (const { part } of claiming) chosenBy.add(part);
      why.push(file);
    }
  }
  const chosen = PARTS.filter((p) => chosenBy.has(p.part));
  return { chosen, because: `${chosen.length} of ${PARTS.length} parts, for ${why.join(', ')}` };
}

// --- The build, kept under a hash of what it reads -------------------------------------------------------------------

/** A hash of everything under web/ that the build can read (all of it but the tests, what is installed and what is
 * built, and the module among it), vite's installed versions, and this test. Taking in more than it reads only builds
 * again where it need not. */
function buildKey() {
  const hash = createHash('sha256');
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!(dir === root && ['node_modules', 'dist', 'tests'].includes(entry.name))) walk(path);
      } else {
        hash.update(`${path.slice(root.length)}\0`).update(readFileSync(path)).update('\0');
      }
    }
  };
  walk(root);
  for (const file of ['node_modules/.package-lock.json', 'tests/build.mjs']) hash.update(`${file}\0`).update(readFileSync(join(root, file)));
  return hash.digest('hex').slice(0, 16);
}

// --- The run -------------------------------------------------------------------------------------------------------------

const report = (line) => process.env.NERD_REPORT && appendFileSync(process.env.NERD_REPORT, `${JSON.stringify(line)}\n`);
const seconds = (s) => Number(s.toFixed(2));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NERD_REPORT) writeFileSync(process.env.NERD_REPORT, '');
  const whole = process.env.NERD_AGAIN === '1' || (process.env.NERD_WHY && process.env.NERD_WHY !== 'changed');
  const told = whole ? [] : (process.env.NERD_CHANGED ?? '').split('\n').filter(Boolean);

  // Whether what a change touches is all it runs: asked before anything starts, as it says what is wrong with the test.
  // A file a change removed is claimed by nothing and is no fault: it runs all, as choose says.
  const wrong = coarse([...claimable(covers('web-build')), ...told.filter((f) => existsSync(join(repository, f)))], { shared: SHARED, read: READ, parts: PARTS, most: MOST });
  if (wrong.length) {
    console.error(`web-build runs more than a change touches:\n${wrong.map((l) => `  ${l}`).join('\n')}`);
    report({ part: 'granular', seconds: 0, outcome: 'failed', said: wrong.join('; ') });
    process.exit(1);
  }

  const base = process.env.NERD_BASE;
  const read = (file) => [base ? was(base, file) : null, existsSync(join(repository, file)) ? readFileSync(join(repository, file), 'utf8') : null];
  const { chosen, because } = choose(told, read);
  console.log(`web-build: ${because}`);
  const runs = (part) => chosen.some((p) => p.part === part);
  // When nothing runs, report every part skipped; otherwise vite build is reported below, as it may run if uncached.
  for (const { part } of chosen.length ? PARTS.slice(1) : PARTS) if (!runs(part)) report({ part: `build › ${part}`, seconds: 0, outcome: 'skipped' });
  if (!chosen.length) process.exit(0);

  const { build } = await import('vite');
  const { startApp } = await import('../app.mjs');
  const { smoke } = await import('./smoke.mjs');
  let failed = 0;
  let server;
  try {
    execFileSync('bash', ['../scripts/build-wasm.sh'], { cwd: root, stdio: 'inherit' });
    // The build: made again where its part runs, else the one kept for what it reads now, where there is one.
    const kept = join(repository, 'target/web-build');
    const key = buildKey();
    const out = join(kept, key);
    if (runs('vite build') || !existsSync(out)) {
      const making = `${out}.${process.pid}`;
      rmSync(making, { recursive: true, force: true });
      const t0 = performance.now();
      try {
        await build({ root, logLevel: 'warn', build: { outDir: making, emptyOutDir: true, sourcemap: false } });
      } catch (e) {
        report({ part: 'build › vite build', seconds: seconds((performance.now() - t0) / 1000), outcome: 'failed', said: e.message.split('\n')[0] });
        throw e;
      }
      report({ part: 'build › vite build', seconds: seconds((performance.now() - t0) / 1000), outcome: 'passed' });
      console.log(`ok    vite build${runs('vite build') ? '' : ', as none was kept for what it reads'}`);
      rmSync(out, { recursive: true, force: true });
      renameSync(making, out);
      // Only the latest is kept, but one another run may still be serving: an hour old.
      for (const other of readdirSync(kept)) {
        const at = join(kept, other);
        if (other !== key && Date.now() - statSync(at).mtimeMs > 3600_000) rmSync(at, { recursive: true, force: true });
      }
    } else {
      report({ part: 'build › vite build', seconds: 0, outcome: 'skipped' });
      console.log(`web-build: the build kept for what it reads now (target/web-build/${key}), as nothing of it changed`);
    }

    // Each page is sent with no comment and no indented line but inside a script or a style, whose bytes are the
    // reader's (#23).
    for (const page of ['index.html', 'how.html']) {
      if (!runs(`${page} sent tight`)) continue;
      const html = readFileSync(join(out, page), 'utf8');
      const outside = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
      const loose = [...(outside.match(/<!--[\s\S]*?-->/g) || []), ...(outside.match(/^[ \t]+\S.*$/gm) || [])];
      const l = `${page} sent tight, ${html.length} B`;
      console.log(loose.length ? `FAIL  ${l}: ${loose.length} comments or indented lines, the first ${JSON.stringify(loose[0].slice(0, 60))}` : `ok    ${l}`);
      report({ part: `build › ${page} sent tight`, seconds: 0, outcome: loose.length ? 'failed' : 'passed', ...(loose.length ? { said: loose[0].slice(0, 60) } : {}) });
      failed += loose.length ? 1 : 0;
    }

    const checks = PARTS.slice(3).map((p) => p.part);
    if (checks.some(runs)) {
      server = await startApp(out);
      failed += await smoke(server.url, {
        network: false,
        only: (name) => {
          if (!checks.includes(name)) throw new Error(`smoke.mjs has a check no part here names: ${name}`);
          return runs(name);
        },
        done: (name, said, s) => report({ part: `build › ${name}`, seconds: seconds(s), outcome: said ? 'failed' : 'passed', ...(said ? { said } : {}) }),
      });
    }
  } catch (e) {
    failed++;
    console.log(`FAIL  ${e.message}`);
  } finally {
    await server?.close();
  }
  process.exit(failed ? 1 : 0);
}
