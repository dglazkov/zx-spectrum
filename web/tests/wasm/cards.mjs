// The play cards' checks (tests/wasm/games/*.spec.ts), run only where a change touches them: each game's spec loads its
// own tape on the WebAssembly machine, starts it as its card says, and tries its controls.
//
// Each spec's tests are parts, and a spec claims what it imports, all the way down (its card, the start routes it
// drives, the shelf files it reads), and the fixtures it names: a change to one of those runs that spec's tests, and
// only those (NERD_CHANGED, #41). What every spec stands on is shared and runs every one (SHARED, below: the machine and
// its C interface, the page's wrapper, the build, helpers.ts and all it imports), and so does a file no spec claims.
// fixtures.txt is read for what changed in it (NERD_BASE): the specs whose tapes' lines changed, and none for a line
// no spec names. The module is built only where a spec that loads it runs (loadsModule, #51). The rest are reported skipped.
//
// The test holds itself to that before anything is built, as crux's harness holds a suite `granular` (crux#168) and
// run.mjs holds wasm (#40): every file of its covers in nerd.toml shared, read for its change, or claimed, and none but
// what is shared claimed by more than MOST of the parts. It counts parts, and reads no clock.
//
//   nerd test cards

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { claimable, coarse, covered, covers, repository, was } from '../parts.mjs';

const GAMES = 'web/tests/wasm/games';
const HELPERS = `${GAMES}/helpers.ts`;
const FIXTURES = 'fixtures.txt';

/** What every spec stands on, besides helpers.ts and all it imports: the machine (the CPU, the ULA, the tape deck every
 * game loads from), its C interface, the module's build (crux's tool), Vitest's config and nerd's reporter, the script
 * that fetches the tapes, and this test itself, with what it chooses by (parts.mjs). */
const STANDS_ON = [
  'crates/spectrum/src', 'crates/z80/src', 'crates/tape/src', 'crates/wasm/src',
  'scripts/build-wasm.sh', 'crux/wasm/Cargo.toml', 'crux/wasm/src', 'scripts/fixture',
  'web/vitest.cards.config.ts', 'web/tests/nerd-reporter.mjs', 'web/tests/wasm/cards-collect.mjs', 'web/tests/wasm/cards.mjs',
  'web/tests/parts.mjs',
];
/** The files read for what changed in them, rather than claimed whole. */
export const READ = [FIXTURES];
/** The most of the parts a file not shared may claim: a third. A game's card is claimed by every check of that game,
 * and the most a game has are Target: Renegade's, 16 of 62; a quarter, crux's harness's when a suite says none, would
 * hold a game to fewer checks than it has. */
export const MOST = 1 / 3;

// --- What each spec claims -----------------------------------------------------------------------------------------------

/** The files a source file imports by a relative path (static, type-only, re-exported and dynamic), as paths from the
 * repository; a specifier that resolves to no file is an error, as what it claims would be missed. */
export function imports(file, read = (f) => readFileSync(join(repository, f), 'utf8')) {
  const source = read(file);
  const found = new Set();
  for (const m of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) {
    // A query (?url, ?raw) is Vite's way of taking it; the module itself (zx.wasm) is what the build makes, and the
    // build is shared.
    const base = join(dirname(file), m[2].replace(/\?.*$/, ''));
    if (base.endsWith('.wasm')) continue;
    const tries = [base, `${base}.ts`, `${base}.mts`, `${base}.mjs`, `${base}.js`, `${base}/index.ts`];
    const hit = tries.find((t) => existsSync(join(repository, t)) && !statDir(t));
    if (!hit) throw new Error(`${file} imports ${m[2]}, which is no file`);
    found.add(hit);
  }
  return [...found];
}
function statDir(path) {
  try {
    return readdirSync(join(repository, path)) && true;
  } catch {
    return false;
  }
}

/** A file and all it imports, all the way down. */
export function closure(file) {
  const seen = new Set();
  const walk = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    if (/\.(?:ts|mts|mjs|js)$/.test(f)) for (const i of imports(f)) walk(i);
  };
  walk(file);
  return [...seen];
}

/** The fixtures a spec names, by fixture('NAME'). */
export function fixturesOf(source) {
  return [...source.matchAll(/\bfixture\((['"])([^'"]+)\1\)/g)].map((m) => m[2]);
}

/** Whether a spec loads the module: it, or a file it imports, all the way down, names a .wasm file (helpers.ts reads it,
 * and the page's wrapper imports it). One that only speaks of it is taken to load it, which builds where it need not. */
export function loadsModule(spec) {
  return closure(spec).some((f) => /\.wasm\b/.test(readFileSync(join(repository, f), 'utf8')));
}

/** The specs, each with what it claims and the fixtures it names; and what is shared. */
export function specs() {
  const files = readdirSync(join(repository, GAMES)).filter((f) => f.endsWith('.spec.ts')).sort().map((f) => `${GAMES}/${f}`);
  const shared = [...STANDS_ON, ...closure(HELPERS)];
  return {
    shared,
    specs: files.map((spec) => ({
      spec,
      claims: closure(spec).filter((f) => !covered(shared, f)),
      fixtures: fixturesOf(readFileSync(join(repository, spec), 'utf8')),
    })),
  };
}

// --- Choosing ------------------------------------------------------------------------------------------------------------

/** The names of the fixtures whose lines differ between `before` and `after` of fixtures.txt. */
export function fixturesChanged(before, after) {
  const lines = (text) => new Map(text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => [l.split(/\s+/)[0], l.trim()]));
  const [a, b] = [lines(before), lines(after)];
  return [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name));
}

/** The specs `changed` runs, and why: every one for nothing changed (the test run whole), for a file they all share,
 * and for one no spec claims; of fixtures.txt, the specs whose tapes' lines changed (`read(file)` gives it as it was,
 * and as it is). */
export function choose(changed, { shared, specs: all }, read) {
  if (!changed.length) return { chosen: all, because: 'all of it' };
  const every = (why) => ({ chosen: all, because: `every spec, for ${why}` });
  const named = new Set();
  const why = [];
  for (const file of changed) {
    if (file === FIXTURES) {
      const [before, after] = read(file);
      if (before === null || after === null) return every(`${FIXTURES}, as it was cannot be read`);
      const names = fixturesChanged(before, after);
      const reached = all.filter((s) => s.fixtures.some((f) => names.includes(f)));
      for (const s of reached) named.add(s.spec);
      why.push(`${FIXTURES} (${reached.length ? reached.map((s) => s.fixtures.join(', ')).join(', ') : 'no tape a spec names'})`);
    } else if (covered(shared, file)) {
      return every(`${file}, which they all stand on`);
    } else {
      const claiming = all.filter((s) => s.claims.includes(file));
      if (!claiming.length) return every(`${file}, which no spec claims`);
      for (const s of claiming) named.add(s.spec);
      why.push(file);
    }
  }
  const chosen = all.filter((s) => named.has(s.spec));
  return { chosen, because: `${chosen.length} of ${all.length} specs, for ${why.join(', ')}` };
}

/** The specs as parts.mjs's coarse counts them: a part for each test, claiming what its spec does. `parts` is how many
 * tests each spec has. */
export function asParts({ shared, specs: all }, parts) {
  return {
    shared,
    read: READ,
    parts: all.flatMap((s) => Array(parts.get(s.spec) ?? 0).fill(s)),
    most: MOST,
    unclaimed: "is claimed by no spec: import it from the specs that test it, or leave it out of cards' covers",
  };
}

// --- The run -------------------------------------------------------------------------------------------------------------

const report = (line) => process.env.NERD_REPORT && appendFileSync(process.env.NERD_REPORT, `${JSON.stringify(line)}\n`);
const vitest = join(repository, 'web/node_modules/.bin/vitest');

/** Every spec's tests, each its part's name and its spec, as Vitest collects them: run with a filter that matches no
 * test, so that nothing is built, loaded or run (no hook runs for a suite with no test to run), and each is reported
 * skipped by tests/wasm/cards-collect.mjs. */
function collect(files) {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'cards-'));
  const out = join(dir, 'collected');
  writeFileSync(out, '');
  spawnSync(vitest, ['run', '-c', 'vitest.cards.config.ts', '-t', '^(?!)', '--passWithNoTests', ...files.map((f) => relative('web', f))], {
    cwd: join(repository, 'web'),
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, CARDS_COLLECT: out, NERD_REPORT: '' },
  });
  const lines = readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  rmSync(dir, { recursive: true, force: true });
  return lines;
}

function step(command, args, options = {}) {
  return spawnSync(command, args, { cwd: repository, stdio: 'inherit', ...options }).status === 0;
}

function fail(said) {
  console.error(`cards: ${said}`);
  report({ part: 'granular', seconds: 0, outcome: 'failed', said });
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.NERD_TEST) {
    console.error('cards: run it with `nerd test cards`');
    process.exit(2);
  }
  if (process.env.NERD_REPORT) writeFileSync(process.env.NERD_REPORT, '');
  if (!existsSync(vitest)) {
    report({ part: 'build', seconds: 0, outcome: 'failed', said: 'web/node_modules/.bin/vitest is not installed: npm ci in web/ installs it' });
    console.error(`cards: no ${vitest}: npm ci in web/ installs it`);
    process.exit(1);
  }
  const whole = process.env.NERD_AGAIN === '1' || (process.env.NERD_WHY && process.env.NERD_WHY !== 'changed');
  const told = whole ? [] : (process.env.NERD_CHANGED ?? '').split('\n').filter(Boolean);

  let held;
  try {
    held = specs();
  } catch (e) {
    fail(e.message);
  }
  const collected = collect(held.specs.map((s) => s.spec));
  const parts = new Map();
  for (const { file } of collected) parts.set(file, (parts.get(file) ?? 0) + 1);
  const empty = held.specs.filter((s) => !parts.get(s.spec)).map((s) => s.spec);
  if (empty.length) fail(`Vitest collected no test of ${empty.join(', ')}`);

  // Whether what a change touches is all it runs: asked before anything is built, as it says what is wrong with the
  // test. A file a change removed is claimed by nothing and is no fault: it runs all, as choose says.
  const tested = claimable(covers('cards')).filter((f) => !f.endsWith('.wasm'));
  const wrong = coarse([...tested, ...told.filter((f) => existsSync(join(repository, f)))], asParts(held, parts));
  if (wrong.length) fail(`cards runs more than a change touches:\n${wrong.map((l) => `  ${l}`).join('\n')}`);

  const base = process.env.NERD_BASE;
  const read = (file) => [base ? was(base, file) : null, existsSync(join(repository, file)) ? readFileSync(join(repository, file), 'utf8') : null];
  const { chosen, because } = choose(told, held, read);
  const runs = new Set(chosen.map((s) => s.spec));
  console.log(`cards: ${because}`);
  for (const { part, file } of collected) if (!runs.has(file)) report({ part, seconds: 0, outcome: 'skipped' });
  if (!chosen.length) process.exit(0);

  if (!chosen.some((s) => loadsModule(s.spec))) {
    console.log('cards: the module is not built, as no spec chosen loads it');
  } else if (!step('bash', ['scripts/build-wasm.sh'])) {
    report({ part: 'build', seconds: 0, outcome: 'failed', said: 'scripts/build-wasm.sh failed: its output is above' });
    process.exit(1);
  }
  const files = chosen.length === held.specs.length ? [] : chosen.map((s) => relative('web', s.spec));
  process.exit(step(vitest, ['run', '-c', 'vitest.cards.config.ts', ...files], { cwd: join(repository, 'web') }) ? 0 : 1);
}
