// The machine as the browser runs it, run only where a change touches it: crates/wasm's own tests natively (cargo
// test -p zx-wasm), then the module itself in Node through the page's wrapper (tests/wasm/wasm.spec.ts, by Vitest).
//
// Its twelve parts each claim the files they test (PARTS, below), and run only for what nerd says changed of them
// (NERD_CHANGED, #40): a file they all stand on (SHARED: the machine's core, its C interface, the page's wrapper) runs
// every one, and so does one that none claims. What builds the module, and this test's own runner, run the few parts
// that would show them wrong (BUILD, RUNNER, #59). Three files are read for what changed in them (NERD_BASE): Cargo.lock
// runs them all only where a package the module or its build is made of changed, and nothing otherwise; the workspace's
// Cargo.toml, the parts its changed entries reach (manifestReaches), so none for the server's; the spec, the tests
// whose own lines changed, and all of them where what they share did. The module is built only where a part of the spec
// runs, and cargo's tests only where theirs does. The rest are reported skipped. tests/wasm-choose.test.mjs, of
// web-unit, holds the choosing.
//
// The test holds itself to that before anything starts, as crux's harness holds a suite `granular` (crux#168) and
// tests/build.mjs holds web-build: every file of its covers in nerd.toml shared, read for its change, or claimed, and
// none but what is shared claimed by more than MOST of the parts. It counts parts, and reads no clock.
//
//   nerd test wasm

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { claimable, coarse, covered, covers, repository, was } from '../parts.mjs';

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
// What builds the module: crux's tool and the script that runs it. It gives rustc its flags and writes the file, and
// changes nothing of what the machine is: the parts that hold a build to what it should be are the frames held to the
// native build's, the contention tables a release build once got wrong, and the memory that grows as it should. Every
// take of crux's wasm changes it (#59); the cards and the page in Chrome run whole on the module it makes.
const BUILD = ['scripts/build-wasm.sh', 'crux/wasm/Cargo.toml', 'crux/wasm/src'];
// This test's runner, what it chooses by, and nerd's reporter: they choose, run and report the parts, and are in none
// of what a part asserts. Three parts are every way they have: cargo's, a test of the spec, and one that may skip itself.
const RUNNER = ['web/tests/wasm/run.mjs', 'web/tests/parts.mjs', 'web/tests/nerd-reporter.mjs'];
// The words the page's wrapper says errors in, for the parts that read them.
const WORDS = 'web/src/i18n/i18n.ts';

export const NATIVE = 'crates/wasm’s own tests, natively';
const spec = (title) => `${DESCRIBE} › ${title}`;
const DIGEST = 'is the native build, frame for frame: seven models booting, and Saboteur’s tape playing';

/** Each part, by the name it is reported under, with the files it claims: a change to one of them runs it. */
export const PARTS = [
  { part: NATIVE, claims: ['crates/wasm/src/tests.rs', TAPE, SNAPSHOT, UNZIP, ...ROMS, ...RUNNER] },
  { part: spec(DIGEST), claims: ['crates/wasm/examples', TAPE, ...ROMS, ...FIXTURE, ...BUILD] },
  { part: spec('has the contention tables a release build once got wrong: a NOP in contended memory, from every T-state of a line'), claims: [...ROM128, ...PLUS3, ...BUILD] },
  { part: spec('boots every model to its ROM, the 128s to their menus'), claims: [...ROMS] },
  { part: spec('loads a tape by LOAD "" from its edges, and at once with the trap'), claims: [TAPE] },
  { part: spec('puts a state back to the bit, in a machine of another model too, and shows the picture a state holds'), claims: [...ROM128] },
  { part: spec('writes snapshots in each format that load back as the machine'), claims: [SNAPSHOT, ...ROM128, ...PLUS3] },
  { part: spec('turns what SAVE writes into a TAP'), claims: [TAPE, ...RUNNER] },
  { part: spec('refuses what is not a file it knows, and damaged files, with a reason and never a trap'), claims: [TAPE, SNAPSHOT, UNZIP, WORDS] },
  { part: spec('refuses files that would only fill its memory: a file of zeros, a recording that inflates past any tape, one over 16 MB'), claims: [TAPE, UNZIP, WORDS, ...BUILD] },
  { part: spec('says how fast it runs (measured, not judged)'), claims: [...ROM128] },
  { part: spec('loads Saboteur at once to its £100 REWARD screen'), claims: [TAPE, ...FIXTURE, ...RUNNER] },
];
/** What every part stands on: the machine (the CPU, the ULA, its sound, chips and the 48K's ROM), its C interface and
 * its manifest, the page's wrapper over it, and Vitest's config, which says what each test runs in and for how long. */
export const SHARED = [
  'crates/spectrum/src', 'crates/z80/src', 'crates/audio/src', 'crates/ay/src', 'roms/48.rom',
  'crates/wasm/src/lib.rs', 'crates/wasm/Cargo.toml',
  'web/src/emulator/wasm.ts', 'web/src/emulator/emulator.ts', 'web/vitest.wasm.config.ts',
];
/** The files read for what changed in them, rather than claimed whole. */
export const READ = ['Cargo.lock', 'Cargo.toml', SPEC];
/** The most of the parts a file not shared may claim: the tape's, of twelve. Loading a file is most of what the
 * module is for, and seven parts load one; what stands under all of them is shared, not claimed. */
export const MOST = 7 / 12;

// --- The files read for what changed in them -----------------------------------------------------------------------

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

/** The packages the module and its build are made of: zx-wasm and crux's tool wasm, and every package either depends on,
 * in any of `locks` (by name, whatever the version, so that it takes in more rather than less). */
function madeOf(...locks) {
  const deps = new Map();
  for (const p of locks.flatMap(packages)) deps.set(p.name, [...(deps.get(p.name) ?? []), ...p.deps]);
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const d of deps.get(name) ?? []) walk(d);
  };
  walk('zx-wasm');
  walk('wasm');
  return seen;
}

/** The packages a change from `before` to `after` of Cargo.lock reaches, of those the module and its build are made of. */
export function lockReaches(before, after) {
  const old = packages(before);
  const now = packages(after);
  const texts = (list) => new Set(list.map((p) => p.text));
  const [a, b] = [texts(old), texts(now)];
  const changed = new Set([...old.filter((p) => !b.has(p.text)), ...now.filter((p) => !a.has(p.text))].map((p) => p.name));
  const made = madeOf(before, after);
  return [...changed].filter((name) => made.has(name));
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

/** What each of cargo's profiles builds of the test: the module, by release; the native build a part holds it to, and
 * crux's tool, by dev; crates/wasm's own tests by test, which takes what dev says. The server's profile, and any other,
 * build nothing here. */
const PROFILES = {
  release: PARTS.filter((p) => p.part !== NATIVE).map((p) => p.part),
  dev: [NATIVE, spec(DIGEST)],
  test: [NATIVE],
};

/** The parts a change from `before` to `after` of the workspace's Cargo.toml reaches, by its entries that differ: a
 * member or a dependency, all of them where the module or its build is made of it (`made`, by name), and none otherwise;
 * a profile, what it builds, and none where it speaks only of a package they are not made of. Anything else (the
 * resolver, the edition, a patch), and what cannot be read, is all of them: { all: why }. `named(dir)` is the names a
 * member's package has had, none where it cannot be read. */
export function manifestReaches(before, after, made, named) {
  const [a, b] = [entries(before), entries(after)];
  if (!a || !b) return { all: 'which cannot be read for what changed' };
  const reached = new Set();
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [old, now] = [a.get(key), b.get(key)];
    if (old === now) continue;
    if (key === 'workspace.members') {
      const dirs = (value) => [...(value ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      const [was, is] = [dirs(old), dirs(now)];
      for (const dir of [...was.filter((d) => !is.includes(d)), ...is.filter((d) => !was.includes(d))]) {
        const names = named(dir);
        if (!names.length || names.some((n) => made.has(n))) return { all: `whose member ${dir} the module or its build may be made of` };
      }
      continue;
    }
    const dependency = /^workspace\.dependencies\."?([\w-]+)/.exec(key)?.[1];
    if (dependency) {
      // One renamed (package = "...") is known by either name.
      const names = [dependency, ...[old, now].flatMap((v) => /\bpackage\s*=\s*"([^"]+)"/.exec(v ?? '')?.[1] ?? [])];
      if (names.some((n) => made.has(n))) return { all: `whose ${dependency} the module or its build is made of` };
      continue;
    }
    const [, profile, only] = /^profile\.([\w-]+)\.(?:package\."?([\w-]+))?/.exec(key) ?? [];
    if (!profile) return { all: `whose ${key} they all stand on` };
    if (only && !made.has(only)) continue;
    for (const part of PROFILES[profile] ?? []) reached.add(part);
  }
  return { parts: [...reached] };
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

// --- Choosing ------------------------------------------------------------------------------------------------------------

/** The parts `changed` runs, and why: every one for nothing changed (the test run whole), for a file they all share,
 * and for one no part claims; of Cargo.lock, Cargo.toml and the spec, what their change reaches (`read(file)` gives a
 * file as it was, and as it is). */
export function choose(changed, read) {
  if (!changed.length) return { chosen: PARTS, because: 'all of it' };
  const all = (why) => ({ chosen: PARTS, because: `every part, for ${why}` });
  const chosenBy = new Set();
  const why = [];
  for (const file of changed) {
    if (file === 'Cargo.lock') {
      const [before, after] = read(file);
      if (before === null || after === null) return all('Cargo.lock, as it was cannot be read');
      const reached = lockReaches(before, after);
      if (reached.length) return all(`Cargo.lock, whose ${reached.join(', ')} the module or its build is made of`);
      why.push('Cargo.lock (no package the module is made of)');
    } else if (file === 'Cargo.toml') {
      const [before, after] = read(file);
      const locks = read('Cargo.lock').filter((lock) => lock !== null);
      if (before === null || after === null || !locks.length) return all('Cargo.toml, as it was cannot be read');
      const named = (dir) => read(`${dir}/Cargo.toml`).flatMap((toml) => /^name = "([^"]+)"$/m.exec(toml ?? '')?.[1] ?? []);
      const reached = manifestReaches(before, after, madeOf(...locks), named);
      if (reached.all) return all(`Cargo.toml, ${reached.all}`);
      for (const part of reached.parts) chosenBy.add(part);
      why.push(`Cargo.toml (${reached.parts.length ? `${reached.parts.length} parts its changed entries reach` : 'nothing the module is built by'})`);
    } else if (file === SPEC) {
      const [before, after] = read(file);
      const reached = before === null || after === null ? null : specReaches(before, after);
      if (!reached) return all(`${SPEC}, outside its tests`);
      for (const part of reached) chosenBy.add(part);
      why.push(`${SPEC} (${reached.length} of its tests)`);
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

/** What the parts and the spec's tests disagree on, a line each: a test no part names, and a part no test is. */
export function unmatched(source) {
  const have = new Set(titles(source).map(spec));
  const want = new Set(PARTS.filter((p) => p.part !== NATIVE).map((p) => p.part));
  return [
    ...[...have].filter((t) => !want.has(t)).map((t) => `${t} is a test of ${SPEC} that no part of run.mjs names`),
    ...[...want].filter((t) => !have.has(t)).map((t) => `${t} is a part of run.mjs that ${SPEC} has no test for`),
  ];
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
  const wrong = [...unmatched(source), ...coarse([...claimable(covers('wasm')), ...told.filter((f) => existsSync(join(repository, f)))], { shared: SHARED, read: READ, parts: PARTS, most: MOST })];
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
