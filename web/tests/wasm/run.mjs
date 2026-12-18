// The machine as the browser runs it, run only where a change touches it: crates/wasm's own tests natively (cargo
// test -p zx-wasm), then the module itself in Node through the page's wrapper (tests/wasm/wasm.spec.ts, by Vitest).
//
// Its twelve parts each claim the files they test (PARTS, below), and run only for what nerd says changed of them
// (NERD_CHANGED, #40): a file they all stand on (SHARED: the machine's core, its C interface, the page's wrapper, the
// build) runs every one, and so does one that none claims. Two files are read for what changed in them (NERD_BASE):
// Cargo.lock runs them all only where a package the module or its build is made of changed, and nothing otherwise; the
// spec runs the tests whose own lines changed, and all of them where what they share did. The module is built only where
// a part of the spec runs, and cargo's tests only where theirs does. The rest are reported skipped.
//
// The test holds itself to that before anything starts, as crux's harness holds a suite `granular` (crux#168) and
// tests/build.mjs holds web-build: every file of its covers in nerd.toml shared, read for its change, or claimed, and
// none but what is shared claimed by more than MOST of the parts. It counts parts, and reads no clock.
//
//   nerd test wasm

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repository = fileURLToPath(new URL('../../..', import.meta.url));
const SPEC = 'web/tests/wasm/wasm.spec.ts';
const DESCRIBE = 'the machine in WebAssembly';

// --- What each part tests ---------------------------------------------------------------------------------------------

// The ROMs each model boots (crates/spectrum/src/model.rs); 48.rom, which the 16K and the 48K boot, is shared, as every
// part runs a 48K.
const ROM128 = ['roms/128-0.rom', 'roms/128-1.rom'];
const PLUS2 = ['roms/plus2-0.rom', 'roms/plus2-1.rom'];
const PLUS3 = ['roms/plus3-*.rom'];
const ROMS = [...ROM128, ...PLUS2, ...PLUS3];
// The tape deck and its formats; the snapshots' formats; zip and deflate. The spectrum crate is the machine itself,
// and shared.
const TAPE = 'crates/tape/src';
const SNAPSHOT = 'crates/snapshot/src';
const UNZIP = 'crates/unzip/src';
// A fixture from the cache, for the parts that load Saboteur.
const FIXTURE = ['scripts/fixture', 'fixtures.txt'];

export const NATIVE = 'crates/wasm’s own tests, natively';
const spec = (title) => `${DESCRIBE} › ${title}`;

/** Each part, by the name it is reported under, with the files it claims: a change to one of them runs it. */
export const PARTS = [
  { part: NATIVE, claims: ['crates/wasm/src/tests.rs', TAPE, SNAPSHOT, UNZIP, ...ROMS] },
  { part: spec('is the native build, frame for frame: seven models booting, and Saboteur’s tape playing'), claims: ['crates/wasm/examples', TAPE, ...ROMS, ...FIXTURE] },
  { part: spec('has the contention tables a release build once got wrong: a NOP in contended memory, from every T-state of a line'), claims: [...ROM128, ...PLUS3] },
  { part: spec('boots every model to its ROM, the 128s to their menus'), claims: [...ROMS] },
  { part: spec('loads a tape by LOAD "" from its edges, and at once with the trap'), claims: [TAPE] },
  { part: spec('puts a state back to the bit, in a machine of another model too, and shows the picture a state holds'), claims: [...ROM128] },
  { part: spec('writes snapshots in each format that load back as the machine'), claims: [SNAPSHOT, ...ROM128, ...PLUS3] },
  { part: spec('turns what SAVE writes into a TAP'), claims: [TAPE] },
  { part: spec('refuses what is not a file it knows, and damaged files, with a reason and never a trap'), claims: [TAPE, SNAPSHOT, UNZIP] },
  { part: spec('refuses files that would only fill its memory: a file of zeros, a recording that inflates past any tape, one over 16 MB'), claims: [TAPE, UNZIP] },
  { part: spec('says how fast it runs (measured, not judged)'), claims: [...ROM128] },
  { part: spec('loads Saboteur at once to its £100 REWARD screen'), claims: [TAPE, ...FIXTURE] },
];
/** What every part stands on: the machine (the CPU, the ULA, its sound, chips and the 48K's ROM), its C interface and
 * its manifest, the page's wrapper over it (with the words it says errors in), the module's build (crux's tool and the
 * workspace's manifest), Vitest's config and nerd's reporter, and this test itself. */
export const SHARED = [
  'crates/spectrum/src', 'crates/z80/src', 'crates/audio/src', 'crates/ay/src', 'roms/48.rom',
  'crates/wasm/src/lib.rs', 'crates/wasm/Cargo.toml', 'Cargo.toml',
  'web/src/emulator/wasm.ts', 'web/src/emulator/emulator.ts', 'web/src/i18n/i18n.ts',
  'scripts/build-wasm.sh', 'crux/wasm/Cargo.toml', 'crux/wasm/src',
  'web/vitest.wasm.config.ts', 'web/tests/nerd-reporter.mjs', 'web/tests/wasm/run.mjs',
];
/** The files read for what changed in them, rather than claimed whole. */
export const READ = ['Cargo.lock', SPEC];
/** The most of the parts a file not shared may claim: the tape's, of twelve. Loading a file is most of what the
 * module is for, and seven parts load one; what stands under all of them is shared, not claimed. */
export const MOST = 7 / 12;

/** A pattern as nerd matches it: * is any part of one name, ** any part of the path, {a,b} either, a directory covers
 * what is in it, and ! takes back what came before it. (tests/build.mjs's.) */
function glob(given) {
  const back = given.startsWith('!');
  const p = back ? given.slice(1) : given;
  let re = '';
  for (let i = 0; i < p.length; i++) {
    if (p.startsWith('**/', i)) (re += '(?:.*/)?'), (i += 2);
    else if (p.startsWith('**', i)) (re += '.*'), i++;
    else if (p[i] === '*') re += '[^/]*';
    else if (p[i] === '{') re += '(?:';
    else if (p[i] === '}') re += ')';
    else if (p[i] === ',') re += '|';
    else re += p[i].replace(/[.+?^$()|[\]\\]/g, '\\$&');
  }
  return { re: new RegExp(`^${re}(?:/.*)?$`), back };
}
/** Whether `patterns` cover `path`: the last of them that matches it says. */
export function covered(patterns, path) {
  let yes = false;
  for (const given of patterns) {
    const { re, back } = glob(given);
    if (re.test(path)) yes = !back;
  }
  return yes;
}

// --- The two files read for what changed in them -----------------------------------------------------------------------

/** Cargo.lock's packages: name, its block's text, and the names it depends on. */
function packages(lock) {
  return lock
    .split(/^\[\[package\]\]$/m)
    .slice(1)
    .map((block) => ({
      name: /^name = "([^"]+)"$/m.exec(block)?.[1],
      text: block.trim(),
      deps: [...(/^dependencies = \[([^\]]*)\]/m.exec(block)?.[1] ?? '').matchAll(/"([^" ]+)/g)].map((m) => m[1]),
    }))
    .filter((p) => p.name);
}

/** Whether a change from `before` to `after` of Cargo.lock reaches what the module and its build are made of: zx-wasm
 * and crux's tool wasm, and every package either depends on, in either lock (by name, whatever the version, so that it
 * takes in more rather than less). */
export function lockReaches(before, after) {
  const old = packages(before);
  const now = packages(after);
  const texts = (list) => new Set(list.map((p) => p.text));
  const [a, b] = [texts(old), texts(now)];
  const changed = new Set([...old.filter((p) => !b.has(p.text)), ...now.filter((p) => !a.has(p.text))].map((p) => p.name));
  const deps = new Map();
  for (const p of [...old, ...now]) deps.set(p.name, [...(deps.get(p.name) ?? []), ...p.deps]);
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const d of deps.get(name) ?? []) walk(d);
  };
  walk('zx-wasm');
  walk('wasm');
  return [...changed].filter((name) => seen.has(name));
}

/** The spec's tests, each its title and its lines, and what lies outside them (the helpers, the imports, beforeAll). */
function tests(source) {
  const lines = source.split('\n');
  const found = new Map();
  const outside = [];
  for (let i = 0; i < lines.length; i++) {
    const title = /^  it\('(.*?)', (?:\(ctx\) |async \(\) |\(\) )=> \{$/.exec(lines[i])?.[1];
    if (title === undefined) {
      outside.push(lines[i]);
      continue;
    }
    const start = i;
    while (i < lines.length && lines[i] !== '  });') i++;
    found.set(title, lines.slice(start, i + 1).join('\n'));
  }
  return { found, outside: outside.join('\n') };
}

/** The titles of the spec's tests, in its order. */
export function titles(source) {
  return [...tests(source).found.keys()];
}

/** The spec's tests a change from `before` to `after` reaches: those whose lines changed, or every one where what lies
 * outside them did (null). */
export function specReaches(before, after) {
  const [a, b] = [tests(before), tests(after)];
  if (a.outside !== b.outside) return null;
  return [...b.found].filter(([title, text]) => a.found.get(title) !== text).map(([title]) => spec(title));
}

/** A file as it was at `base`, or null where it was not, or cannot be read. */
function was(base, file) {
  try {
    return execFileSync('git', ['show', `${base}:./${file}`], { cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  } catch {
    return null;
  }
}

// --- Choosing ------------------------------------------------------------------------------------------------------------

/** The parts `changed` runs, and why: every one for nothing changed (the test run whole), for a file they all share,
 * and for one no part claims; of Cargo.lock and the spec, what their change reaches (`read(file)` gives it as it was,
 * and as it is). */
export function choose(changed, read) {
  if (!changed.length) return { chosen: PARTS, because: 'all of it' };
  const all = (why) => ({ chosen: PARTS, because: `every part, for ${why}` });
  const named = new Set();
  const why = [];
  for (const file of changed) {
    if (file === 'Cargo.lock') {
      const [before, after] = read(file);
      if (before === null || after === null) return all('Cargo.lock, as it was cannot be read');
      const reached = lockReaches(before, after);
      if (reached.length) return all(`Cargo.lock, whose ${reached.join(', ')} the module or its build is made of`);
      why.push('Cargo.lock (no package the module is made of)');
    } else if (file === SPEC) {
      const [before, after] = read(file);
      const reached = before === null || after === null ? null : specReaches(before, after);
      if (!reached) return all(`${SPEC}, outside its tests`);
      for (const part of reached) named.add(part);
      why.push(`${SPEC} (${reached.length} of its tests)`);
    } else if (covered(SHARED, file)) {
      return all(`${file}, which they all stand on`);
    } else {
      const claiming = PARTS.filter((p) => covered(p.claims, file));
      if (!claiming.length) return all(`${file}, which no part claims`);
      for (const { part } of claiming) named.add(part);
      why.push(file);
    }
  }
  const chosen = PARTS.filter((p) => named.has(p.part));
  return { chosen, because: `${chosen.length} of ${PARTS.length} parts, for ${why.join(', ')}` };
}

/** What keeps the test from running only what a change touches, a line each: of `files`, one neither shared, read nor
 * claimed, and one not shared that more than MOST of the parts claim. */
export function coarse(files) {
  return [...new Set(files)].flatMap((file) => {
    if (covered(SHARED, file) || READ.includes(file)) return [];
    const claims = PARTS.filter((p) => covered(p.claims, file)).length;
    if (!claims) return [`${file} is claimed by no part: name it in the claims of the parts that test it`];
    if (claims > PARTS.length * MOST) return [`${file} runs ${claims} of the ${PARTS.length} parts: split what holds them, or say it is shared`];
    return [];
  });
}

/** What the parts and the spec's tests disagree on, a line each: a test no part names, and a part no test is. */
export function unmatched(source) {
  const have = new Set(titles(source).map(spec));
  const want = new Set(PARTS.filter((p) => p.part !== NATIVE).map((p) => p.part));
  return [
    ...[...have].filter((t) => !want.has(t)).map((t) => `${t} is a test of ${SPEC} that no part of run.mjs names`),
    ...[...want].filter((t) => !have.has(t)).map((t) => `${t} is a part of run.mjs that ${SPEC} has no test for`),
  ];
}

/** wasm's covers, as nerd.toml has them. */
function covers() {
  const toml = readFileSync(join(repository, 'nerd.toml'), 'utf8');
  const table = toml.split(/^\[\[test\]\]$/m).find((t) => /^name = "wasm"$/m.test(t));
  const line = table && /^covers = (\[.*\])$/m.exec(table)?.[1];
  if (!line) throw new Error('nerd.toml has no covers for wasm');
  return JSON.parse(line);
}

/** The files under the repository that `patterns` take, what is built or installed left out. */
function claimable(patterns) {
  const walk = (from) =>
    readdirSync(join(repository, from), { withFileTypes: true }).flatMap((entry) => {
      const path = from ? `${from}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) return [path];
      return ['node_modules', 'target', '.git', 'dist', 'out'].includes(entry.name) ? [] : walk(path);
    });
  return walk('').filter((path) => covered(patterns, path));
}

// --- The run -------------------------------------------------------------------------------------------------------------

const report = (line) => process.env.NERD_REPORT && appendFileSync(process.env.NERD_REPORT, `${JSON.stringify(line)}\n`);

/** A command, its output passed through; whether it passed. */
function step(command, args, options = {}) {
  const r = spawnSync(command, args, { cwd: repository, stdio: 'inherit', ...options });
  return r.status === 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NERD_REPORT) writeFileSync(process.env.NERD_REPORT, '');
  const whole = process.env.NERD_AGAIN === '1' || (process.env.NERD_WHY && process.env.NERD_WHY !== 'changed');
  const told = whole ? [] : (process.env.NERD_CHANGED ?? '').split('\n').filter(Boolean);
  const source = readFileSync(join(repository, SPEC), 'utf8');

  // Whether what a change touches is all it runs: asked before anything starts, as it says what is wrong with the test.
  // A file a change removed is claimed by nothing and is no fault: it runs all, as choose says.
  const wrong = [...unmatched(source), ...coarse([...claimable(covers()), ...told.filter((f) => existsSync(join(repository, f)))])];
  if (wrong.length) {
    console.error(`wasm runs more than a change touches:\n${wrong.map((l) => `  ${l}`).join('\n')}`);
    report({ part: 'granular', seconds: 0, outcome: 'failed', said: wrong.join('; ') });
    process.exit(1);
  }

  const base = process.env.NERD_BASE;
  const read = (file) => [base ? was(base, file) : null, existsSync(join(repository, file)) ? readFileSync(join(repository, file), 'utf8') : null];
  const { chosen, because } = choose(told, read);
  console.log(`wasm: ${because}`);
  const runs = new Set(chosen.map((p) => p.part));
  for (const { part } of PARTS) if (!runs.has(part)) report({ part, seconds: 0, outcome: 'skipped' });

  let ok = true;
  if (runs.has(NATIVE)) {
    // Its own parts are cargo's; they are said as one, with cargo's output above.
    const t0 = process.hrtime.bigint();
    const passed = step('cargo', ['test', '-q', '-p', 'zx-wasm'], { env: { ...process.env, CARGO_TARGET_DIR: 'target/wasm-native' } });
    const seconds = Number((Number(process.hrtime.bigint() - t0) / 1e9).toFixed(2));
    report({ part: NATIVE, seconds, outcome: passed ? 'passed' : 'failed', ...(passed ? {} : { said: 'cargo test -p zx-wasm failed: its output is above' }) });
    ok &&= passed;
  }

  const specParts = chosen.filter((p) => p.part !== NATIVE).map((p) => p.part);
  if (specParts.length) {
    const vitest = join(repository, 'web/node_modules/.bin/vitest');
    if (!existsSync(vitest)) {
      console.error(`wasm: no ${vitest}: npm ci in web/ installs it`);
      report({ part: 'build', seconds: 0, outcome: 'failed', said: 'web/node_modules/.bin/vitest is not installed: npm ci in web/ installs it' });
      process.exit(1);
    }
    if (!step('bash', ['scripts/build-wasm.sh'])) {
      report({ part: 'build', seconds: 0, outcome: 'failed', said: 'scripts/build-wasm.sh failed: its output is above' });
      process.exit(1);
    }
    // Vitest's own report goes to a file of its own, and only the tests chosen are taken from it: those it skipped by
    // the filter are said skipped above already.
    const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wasm-'));
    const own = join(dir, 'report');
    writeFileSync(own, '');
    const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Vitest matches the pattern anywhere in a test's full name: each title, to its end, is that test's alone.
    const pattern = `(?:${specParts.map((p) => escape(p.slice(DESCRIBE.length + 3))).join('|')})$`;
    const filter = specParts.length === PARTS.length - 1 ? [] : ['-t', pattern];
    const passed = step(vitest, ['run', '-c', 'vitest.wasm.config.ts', ...filter], {
      cwd: join(repository, 'web'),
      env: { ...process.env, ...(process.env.NERD_REPORT ? { NERD_REPORT: own } : {}) },
    });
    const lines = readFileSync(own, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    for (const line of lines) if (runs.has(line.part)) report(line);
    rmSync(dir, { recursive: true, force: true });
    // A test the filter left out is said skipped with no reason; one that skipped itself says why.
    const ran = new Set(lines.filter((l) => l.outcome !== 'skipped' || l.said).map((l) => l.part));
    const missing = process.env.NERD_REPORT ? specParts.filter((p) => !ran.has(p)) : [];
    if (missing.length) {
      console.error(`wasm: Vitest ran none of ${missing.join('; ')}`);
      report({ part: 'granular', seconds: 0, outcome: 'failed', said: `Vitest ran none of ${missing.join('; ')}` });
    }
    ok &&= passed && !missing.length;
  }
  process.exit(ok ? 0 : 1);
}
