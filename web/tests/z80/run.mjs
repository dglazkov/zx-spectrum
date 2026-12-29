// The Z80 CPU test layer (crates/z80), run only where a change touches it (#64).
//
// Its eight parts cover all non-ignored tests in crates/z80: the crate's own unit tests and doctests (lib), the
// behavioural integration tests (behaviour), and the six reported fixture suites (FUSE core tests, SingleStepTests
// sample, the three z80test variants, and speed). Each part claims the files and fixtures it runs (PARTS, below). Two files are
// read for what changed in them against NERD_BASE:
// - Cargo.toml: manifestReaches scoped to z80's transitive Cargo.lock dependencies and [profile.dev] / [profile.test]
//   (server members, server dependencies, [profile.server], [profile.release], [profile.test.package.*] for unrelated
//   crates, and comment-only edits run 0 of 8).
// - fixtures.txt: only parts referencing added, removed, or edited fixture lines (0 for non-z80 fixtures).
//
// Before Cargo runs, it holds itself `granular` (crux#168) using web/tests/parts.mjs: every file of z80's covers in
// nerd.toml must be shared, read for its change, or claimed, and no unshared file may be claimed by more than MOST of
// the parts (the three z80test parts that share crates/z80/tests/z80test.rs, and the three representative runner
// parts). It counts parts and reads no clock.
//
//   nerd test z80
//   nerd test z80 im1

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { claimable, coarse, covered, covers, repository, was } from '../parts.mjs';

const FIXTURES_TXT = 'fixtures.txt';
const PREFIX = 'z80 › ';
const reportName = (part) => `${PREFIX}${part}`;

/** Every part of z80, with the files it claims and the fixtures.txt entries it reads.
 * web/tests/z80/run.mjs is claimed by three representative parts: a plain Cargo binary (behaviour), a common::part
 * fixture suite (FUSE core tests), and an --exact filter (z80test z80ccf). */
export const PARTS = [
  { part: 'lib', target: 'lib', claims: ['crates/z80/src/disasm.rs'], fixtures: [] },
  {
    part: 'behaviour',
    target: 'behaviour',
    claims: ['crates/z80/tests/behaviour.rs', 'crates/z80/src/disasm.rs', 'web/tests/z80/run.mjs'],
    fixtures: [],
  },
  {
    part: 'FUSE core tests',
    target: 'fuse',
    claims: ['crates/z80/tests/fuse.rs', 'web/tests/z80/run.mjs'],
    fixtures: ['fuse-z80-tests.in', 'fuse-z80-tests.expected'],
  },
  {
    part: 'SingleStepTests, 25 of each opcode',
    target: 'singlestep',
    claims: ['crates/z80/tests/singlestep.rs'],
    fixtures: ['singlestep-z80.zip'],
  },
  {
    part: 'z80test z80full',
    target: 'z80test',
    testFn: 'z80test_full',
    claims: ['crates/z80/tests/z80test.rs'],
    fixtures: ['test-z80full.tap'],
  },
  {
    part: 'z80test z80ccf',
    target: 'z80test',
    testFn: 'z80test_ccf',
    claims: ['crates/z80/tests/z80test.rs', 'web/tests/z80/run.mjs'],
    fixtures: ['test-z80ccf.tap'],
  },
  {
    part: 'z80test z80memptr',
    target: 'z80test',
    testFn: 'z80test_memptr',
    claims: ['crates/z80/tests/z80test.rs'],
    fixtures: ['test-z80memptr.tap'],
  },
  {
    part: 'speed',
    target: 'zex',
    claims: ['crates/z80/tests/zex.rs'],
    fixtures: ['zexdoc.com'],
  },
];

/** Files every part (or every fixture suite, for common/mod.rs) genuinely stands on. */
export const SHARED = [
  'crates/z80/Cargo.toml',
  'crates/z80/src/lib.rs',
  'crates/z80/src/alu.rs',
  'crates/z80/src/exec.rs',
  'crates/z80/tests/common/mod.rs',
  'web/tests/parts.mjs',
];

/** Files inspected against NERD_BASE rather than claimed whole. */
export const READ = ['Cargo.toml', FIXTURES_TXT];

/** Maximum share of parts an unshared file may claim: 3 of 8 (z80test.rs and the runner). */
export const MOST = 3 / 8;

// --- Cargo.toml / Cargo.lock narrowing (same model as wasm and corpus, scoped to z80) --------------------------------

function packages(lock) {
  return lock
    .split(/^\[\[package\]\]$/m)
    .slice(1)
    .map((block) => ({
      name: /^name = "([^"]+)"$/m.exec(block)?.[1],
      deps: [...(/^dependencies = \[([^\]]*)\]/m.exec(block)?.[1] ?? '').matchAll(/"([^",\s]+)[^"]*"/g)].map((m) => m[1]),
    }))
    .filter((p) => p.name);
}

export function madeOf(...locks) {
  const deps = new Map();
  for (const p of locks.flatMap(packages)) deps.set(p.name, [...(deps.get(p.name) ?? []), ...p.deps]);
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const d of deps.get(name) ?? []) walk(d);
  };
  walk('z80');
  return seen;
}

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

/** The parts a change from `before` to `after` of Cargo.toml reaches: `cargo test -p z80` uses profile.test (which inherits profile.dev). */
export function manifestReaches(before, after, made, named) {
  const [a, b] = [entries(before), entries(after)];
  if (!a || !b) return { all: 'which cannot be read for what changed' };
  const reached = new Set();
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [old, now] = [a.get(key), b.get(key)];
    if (old === now) continue;
    if (key === 'workspace.members') {
      const dirs = (value) => [...(value ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      const [wasDirs, isDirs] = [dirs(old), dirs(now)];
      for (const dir of [...wasDirs.filter((d) => !isDirs.includes(d)), ...isDirs.filter((d) => !wasDirs.includes(d))]) {
        const names = named(dir);
        if (!names.length || names.some((n) => made.has(n))) return { all: `whose member ${dir} z80 may be made of` };
      }
      continue;
    }
    const dependency = /^workspace\.dependencies\."?([\w-]+)/.exec(key)?.[1];
    if (dependency) {
      const names = [dependency, ...[old, now].flatMap((v) => /\bpackage\s*=\s*"([^"]+)"/.exec(v ?? '')?.[1] ?? [])];
      if (names.some((n) => made.has(n))) return { all: `whose ${dependency} z80 is made of` };
      continue;
    }
    const [, profile] = /^profile\.([\w-]+)\./.exec(key) ?? [];
    if (!profile) return { all: `whose ${key} all parts stand on` };
    if (profile !== 'test' && profile !== 'dev') continue;
    const pkgName = /^profile\.[\w-]+\.package\.(?:"([^"]+)"|([\w-]+))/.exec(key);
    const target = pkgName ? (pkgName[1] ?? pkgName[2]) : undefined;
    if (target && target !== '*' && !made.has(target)) continue;
    for (const { part } of PARTS) reached.add(part);
  }
  return { parts: [...reached] };
}

// --- fixtures.txt narrowing -----------------------------------------------------------------------------------------

function fixtureLines(text) {
  const map = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const name = line.split(/\s+/)[0];
    map.set(name, [...(map.get(name) ?? []), line]);
  }
  return map;
}

/** The parts a change to fixtures.txt reaches: only parts referencing added, removed, or edited fixture lines. */
export function fixturesReaches(before, after, parts = PARTS) {
  const [a, b] = [fixtureLines(before), fixtureLines(after)];
  const changed = new Set(
    [...new Set([...a.keys(), ...b.keys()])].filter((name) => JSON.stringify(a.get(name)) !== JSON.stringify(b.get(name))),
  );
  const reached = parts.filter((p) => p.fixtures.some((f) => changed.has(f))).map((p) => p.part);
  return { parts: reached, changed: [...changed] };
}

// --- Choosing -------------------------------------------------------------------------------------------------------

/** The parts `changed` runs and why: all for nothing changed, shared files, unclaimed files, or unreadable bases. */
export function choose(changed, read) {
  if (!changed.length) return { chosen: PARTS, because: 'all of it' };
  const all = (why) => ({ chosen: PARTS, because: `every part, for ${why}` });
  const chosenBy = new Set();
  const why = [];

  for (const file of changed) {
    if (file === 'Cargo.toml') {
      const [before, after] = read(file);
      const locks = read('Cargo.lock').filter((lock) => lock !== null);
      if (before === null || after === null || !locks.length) return all('Cargo.toml, as it was cannot be read');
      const named = (dir) => read(`${dir}/Cargo.toml`).flatMap((toml) => /^name = "([^"]+)"$/m.exec(toml ?? '')?.[1] ?? []);
      const reached = manifestReaches(before, after, madeOf(...locks), named);
      if (reached.all) return all(`Cargo.toml, ${reached.all}`);
      for (const name of reached.parts) chosenBy.add(name);
      why.push(`Cargo.toml (${reached.parts.length ? `${reached.parts.length} parts` : 'nothing z80 builds with'})`);
    } else if (file === FIXTURES_TXT) {
      const [before, after] = read(file);
      if (before === null || after === null) return all(`${FIXTURES_TXT}, as it was cannot be read`);
      const reached = fixturesReaches(before, after, PARTS);
      for (const name of reached.parts) chosenBy.add(name);
      why.push(`${FIXTURES_TXT} (${reached.parts.length} of ${PARTS.length} parts)`);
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

// --- The run --------------------------------------------------------------------------------------------------------

const report = (line) => process.env.NERD_REPORT && appendFileSync(process.env.NERD_REPORT, `${JSON.stringify(line)}\n`);

function runCargo(args) {
  return spawnSync('cargo', args, {
    cwd: repository,
    stdio: 'inherit',
    env: { ...process.env, CARGO_TARGET_DIR: 'target/test-z80' },
  }).status === 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const reportPath = process.env.NERD_REPORT;
  if (reportPath) writeFileSync(reportPath, '');

  const whole = process.env.NERD_AGAIN === '1' || (process.env.NERD_WHY && process.env.NERD_WHY !== 'changed') || args.length > 0;
  const told = whole ? [] : (process.env.NERD_CHANGED ?? '').split('\n').filter(Boolean);

  // Hold z80 granular before building anything (crux#168).
  const wrong = coarse([...claimable(covers('z80')), ...told.filter((f) => existsSync(join(repository, f)))], {
    shared: SHARED,
    read: READ,
    parts: PARTS,
    most: MOST,
  });
  if (wrong.length) {
    console.error(`z80 runs more than a change touches:\n${wrong.map((l) => `  ${l}`).join('\n')}`);
    report({ part: 'granular', seconds: 0, outcome: 'failed', said: wrong.join('; ') });
    process.exit(1);
  }

  // Explicit CLI arguments (e.g. `nerd test z80 im1` or `-- --nocapture`) pass straight through to Cargo.
  if (args.length > 0) {
    const ok = runCargo(['test', '-q', '-p', 'z80', '--', ...args]);
    process.exit(ok ? 0 : 1);
  }

  const base = process.env.NERD_BASE;
  const read = (file) => [
    base ? was(base, file) : null,
    existsSync(join(repository, file)) ? readFileSync(join(repository, file), 'utf8') : null,
  ];
  const { chosen, because } = choose(told, read);
  console.log(`z80: ${because}`);

  const runs = new Set(chosen.map((p) => p.part));
  for (const { part } of PARTS) {
    if (!runs.has(part)) report({ part: reportName(part), seconds: 0, outcome: 'skipped' });
  }
  if (!chosen.length) process.exit(0);

  let ok = true;
  if (runs.has('lib')) {
    const t0 = process.hrtime.bigint();
    const libPassed = runCargo(['test', '-q', '-p', 'z80', '--lib']);
    const docPassed = runCargo(['test', '-q', '-p', 'z80', '--doc']);
    const passed = libPassed && docPassed;
    const failed = [!libPassed && '--lib', !docPassed && '--doc'].filter(Boolean).join(' and ');
    const seconds = Number((Number(process.hrtime.bigint() - t0) / 1e9).toFixed(2));
    report({
      part: reportName('lib'),
      seconds,
      outcome: passed ? 'passed' : 'failed',
      ...(passed ? {} : { said: `cargo test -q -p z80 ${failed} failed: its output is above` }),
    });
    ok &&= passed;
  }
  if (runs.has('behaviour')) {
    const t0 = process.hrtime.bigint();
    const cargoArgs = ['test', '-q', '-p', 'z80', '--test', 'behaviour'];
    const passed = runCargo(cargoArgs);
    const seconds = Number((Number(process.hrtime.bigint() - t0) / 1e9).toFixed(2));
    report({
      part: reportName('behaviour'),
      seconds,
      outcome: passed ? 'passed' : 'failed',
      ...(passed ? {} : { said: `cargo ${cargoArgs.join(' ')} failed: its output is above` }),
    });
    ok &&= passed;
  }

  const suiteParts = chosen.filter((p) => p.target !== 'lib' && p.target !== 'behaviour');
  if (suiteParts.length) {
    const z80testAll = PARTS.filter((p) => p.target === 'z80test');
    const z80testChosen = suiteParts.filter((p) => p.target === 'z80test');
    const wholeTargets = suiteParts.filter((p) => p.target !== 'z80test').map((p) => p.target);
    if (z80testChosen.length === z80testAll.length) wholeTargets.push('z80test');

    if (wholeTargets.length) {
      const targetFlags = wholeTargets.flatMap((t) => ['--test', t]);
      ok = runCargo(['test', '-q', '-p', 'z80', ...targetFlags]) && ok;
    }
    if (z80testChosen.length > 0 && z80testChosen.length < z80testAll.length) {
      const fns = z80testChosen.map((p) => p.testFn);
      ok = runCargo(['test', '-q', '-p', 'z80', '--test', 'z80test', '--', '--exact', ...fns]) && ok;
    }

    if (ok && reportPath) {
      const lines = readFileSync(reportPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      const ran = new Set(lines.filter((l) => l.outcome !== 'skipped' || l.said).map((l) => l.part));
      const missing = suiteParts.map((p) => p.part).filter((name) => !ran.has(reportName(name)));
      if (missing.length) {
        console.error(`z80: Cargo ran none of ${missing.join('; ')}`);
        report({ part: 'granular', seconds: 0, outcome: 'failed', said: `Cargo ran none of ${missing.join('; ')}` });
        ok = false;
      }
    }
  }
  process.exit(ok ? 0 : 1);
}
