// How the test `cards` chooses its specs (tests/wasm/cards.mjs): crux/wasm/** and code changes to
// scripts/build-wasm.sh run two representative specs (saboteur.spec.ts on 48K and saboteur-2.spec.ts on 128K, 10 of 62
// parts, #77), comment/blank-line changes to scripts/build-wasm.sh run 0, runner/collector/reporter/parts.mjs edits run
// those two plus target-renegade-shelf.spec.ts (11 of 62 parts, #79), uncompiled crates/wasm/src/tests.rs and
// crates/tape/src/bin/tape.rs stay excluded from nerd.toml covers, and coarse() holds over cards' real covers.
// It counts parts; nothing is built and Vitest does not collect specs recursively.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claimable, coarse, covered, covers, repository } from './parts.mjs';
import {
  BUILD_SCRIPT,
  BUILD_SPECS,
  MOST,
  READ,
  RUNNER_FILES,
  RUNNER_SPECS,
  STANDS_ON,
  asParts,
  buildScriptReaches,
  choose,
  loadsModule,
  shellBody,
  specs,
} from './wasm/cards.mjs';

const REAL_BUILD_SCRIPT = readFileSync(join(repository, BUILD_SCRIPT), 'utf8');
const REAL_FIXTURES = readFileSync(join(repository, 'fixtures.txt'), 'utf8');
const REAL_COVERS = covers('cards');
const held = specs();

// Each spec's collected Vitest part count (verified by `cards` before every build via cards-collect.mjs).
const SPEC_PARTS = {
  'web/tests/wasm/games/ant-attack.spec.ts': 1,
  'web/tests/wasm/games/arkanoid.spec.ts': 1,
  'web/tests/wasm/games/batman.spec.ts': 1,
  'web/tests/wasm/games/batty.spec.ts': 1,
  'web/tests/wasm/games/bomb-jack.spec.ts': 1,
  'web/tests/wasm/games/bubble-bobble.spec.ts': 12,
  'web/tests/wasm/games/cybernoid.spec.ts': 1,
  'web/tests/wasm/games/daley-thompsons-decathlon.spec.ts': 1,
  'web/tests/wasm/games/deathchase.spec.ts': 1,
  'web/tests/wasm/games/dynamite-dan.spec.ts': 1,
  'web/tests/wasm/games/elite.spec.ts': 1,
  'web/tests/wasm/games/exolon.spec.ts': 1,
  'web/tests/wasm/games/fairlight.spec.ts': 1,
  'web/tests/wasm/games/head-over-heels.spec.ts': 1,
  'web/tests/wasm/games/horace-goes-skiing.spec.ts': 1,
  'web/tests/wasm/games/jet-set-willy.spec.ts': 1,
  'web/tests/wasm/games/manic-miner.spec.ts': 1,
  'web/tests/wasm/games/match-day.spec.ts': 1,
  'web/tests/wasm/games/rick-dangerous.spec.ts': 1,
  'web/tests/wasm/games/saboteur-2.spec.ts': 1,
  'web/tests/wasm/games/saboteur.spec.ts': 9,
  'web/tests/wasm/games/skool-daze.spec.ts': 1,
  'web/tests/wasm/games/starquake.spec.ts': 1,
  'web/tests/wasm/games/target-renegade-shelf.spec.ts': 1,
  'web/tests/wasm/games/target-renegade.spec.ts': 16,
  'web/tests/wasm/games/the-hobbit.spec.ts': 1,
  'web/tests/wasm/games/the-lords-of-midnight.spec.ts': 1,
  'web/tests/wasm/games/treasure-island-dizzy.spec.ts': 1,
};

const PARTS = new Map(Object.entries(SPEC_PARTS));
const TOTAL = [...PARTS.values()].reduce((a, b) => a + b, 0);
const partCount = (chosen) => chosen.reduce((n, s) => n + (PARTS.get(s.spec) ?? 0), 0);

function chooseFiles(changed, overrides = {}) {
  const base = { [BUILD_SCRIPT]: REAL_BUILD_SCRIPT, 'fixtures.txt': REAL_FIXTURES };
  return choose(changed, held, (file) => [
    Object.prototype.hasOwnProperty.call(overrides, file) ? overrides[file][0] : (base[file] ?? null),
    Object.prototype.hasOwnProperty.call(overrides, file) ? overrides[file][1] : (base[file] ?? null),
  ]);
}

describe('the parts of cards a change runs', () => {
  it('passes coarse() over cards’ real covers in nerd.toml and excludes uncompiled files', () => {
    expect(held.specs.map((s) => s.spec)).toEqual(Object.keys(SPEC_PARTS).sort());
    expect(TOTAL).toBe(62);
    expect(BUILD_SPECS).toEqual([
      'web/tests/wasm/games/saboteur-2.spec.ts',
      'web/tests/wasm/games/saboteur.spec.ts',
    ]);
    expect(RUNNER_SPECS).toEqual([
      'web/tests/wasm/games/saboteur-2.spec.ts',
      'web/tests/wasm/games/saboteur.spec.ts',
      'web/tests/wasm/games/target-renegade-shelf.spec.ts',
    ]);

    for (const excluded of [
      'crates/wasm/src/tests.rs',
      'crates/tape/src/bin/tape.rs',
      'crux/wasm/LIBRARY.md',
      'crux/wasm/tests/build.rs',
    ]) {
      expect(covered(REAL_COVERS, excluded), excluded).toBe(false);
    }
    for (const included of [
      'crates/wasm/src/lib.rs',
      'crates/tape/src/lib.rs',
      'crux/wasm/src/main.rs',
      'crux/wasm/Cargo.toml',
      BUILD_SCRIPT,
    ]) {
      expect(covered(REAL_COVERS, included), included).toBe(true);
    }

    const tested = claimable(REAL_COVERS).filter((f) => !f.endsWith('.wasm'));
    expect(coarse(tested, asParts(held, PARTS))).toEqual([]);

    // Dropping READ or BUILD_TOOLS or re-adding uncompiled files must fail coarse().
    expect(coarse([BUILD_SCRIPT], asParts(held, PARTS))).toEqual([]);
    expect(coarse([BUILD_SCRIPT], { ...asParts(held, PARTS), read: ['fixtures.txt'] })).toHaveLength(1);
    expect(coarse(['crates/wasm/src/tests.rs', 'crates/tape/src/bin/tape.rs'], asParts(held, PARTS))).toHaveLength(2);

    const withoutBuildClaims = {
      ...held,
      specs: held.specs.map((s) => ({ ...s, claims: s.claims.filter((c) => c !== 'crux/wasm') })),
    };
    expect(coarse(['crux/wasm/src/main.rs', 'crux/wasm/Cargo.toml'], asParts(withoutBuildClaims, PARTS))).toHaveLength(2);

    const tooMany = {
      ...held,
      specs: held.specs.map((s) => ({ ...s, claims: [...s.claims, 'crux/wasm'] })),
    };
    expect(coarse(['crux/wasm/src/main.rs'], asParts(tooMany, PARTS))).toHaveLength(1);

    const withoutRunnerClaims = {
      ...held,
      specs: held.specs.map((s) => ({ ...s, claims: s.claims.filter((c) => !RUNNER_FILES.includes(c)) })),
    };
    expect(coarse(RUNNER_FILES, asParts(withoutRunnerClaims, PARTS))).toHaveLength(RUNNER_FILES.length);

    const tooManyRunner = {
      ...held,
      specs: held.specs.map((s) => ({ ...s, claims: [...s.claims, ...RUNNER_FILES] })),
    };
    expect(coarse(RUNNER_FILES, asParts(tooManyRunner, PARTS))).toHaveLength(RUNNER_FILES.length);
    expect(MOST).toBe(1 / 3);
  });

  it('runs only the 3 representative specs (11/62) for runner, collector, reporter, and parts.mjs changes', () => {
    expect(loadsModule('web/tests/wasm/games/saboteur-2.spec.ts')).toBe(true);
    expect(loadsModule('web/tests/wasm/games/saboteur.spec.ts')).toBe(true);
    expect(loadsModule('web/tests/wasm/games/target-renegade-shelf.spec.ts')).toBe(false);
    for (const file of RUNNER_FILES) {
      const res = chooseFiles([file]);
      expect(res.chosen.map((s) => s.spec), file).toEqual(RUNNER_SPECS);
      expect(partCount(res.chosen), file).toBe(11);
    }
    // Replays the combined Dec 29 12:05 change from #79 (4 of 28 specs, 12 of 62 parts).
    const dec29 = chooseFiles([
      'crux/wasm/src/main.rs',
      'web/src/library/games/rick-dangerous.ts',
      'web/tests/parts.mjs',
      'web/tests/wasm/cards.mjs',
      'web/tests/wasm/games/rick-dangerous.spec.ts',
    ]);
    expect(dec29.chosen.map((s) => s.spec)).toEqual([
      'web/tests/wasm/games/rick-dangerous.spec.ts',
      ...RUNNER_SPECS,
    ]);
    expect(partCount(dec29.chosen)).toBe(12);
  });

  it('runs only the 2 representative specs (10/62) for crux/wasm changes', () => {
    for (const file of ['crux/wasm/src/main.rs', 'crux/wasm/Cargo.toml', 'crux/wasm/build.rs']) {
      const res = chooseFiles([file]);
      expect(res.chosen.map((s) => s.spec), file).toEqual(BUILD_SPECS);
      expect(partCount(res.chosen), file).toBe(10);
      expect(partCount(res.chosen), file).toBeLessThanOrEqual(10);
    }
  });

  it('runs 0/62 for scripts/build-wasm.sh comment and blank-line edits', () => {
    const commentEdit = REAL_BUILD_SCRIPT.replace(
      '# The build is reproducible:',
      '# The build stays reproducible:',
    );
    expect(commentEdit).not.toBe(REAL_BUILD_SCRIPT);
    for (const next of [
      commentEdit,
      `${REAL_BUILD_SCRIPT}\n\n# trailing note\n`,
      REAL_BUILD_SCRIPT.replace('\n\nOPT=()', '\n\n\n# comment\nOPT=()'),
    ]) {
      expect(shellBody(next)).toBe(shellBody(REAL_BUILD_SCRIPT));
      const res = chooseFiles([BUILD_SCRIPT], { [BUILD_SCRIPT]: [REAL_BUILD_SCRIPT, next] });
      expect(res.chosen, next).toEqual([]);
      expect(partCount(res.chosen)).toBe(0);
    }
  });

  it('runs the 2 representative specs (10/62) for scripts/build-wasm.sh code, shell edge cases, or unreadable base', () => {
    for (const [before, after] of [
      [REAL_BUILD_SCRIPT, REAL_BUILD_SCRIPT.replace('OPT=(--opt)', 'OPT=(--opt --debug)')],
      [REAL_BUILD_SCRIPT, REAL_BUILD_SCRIPT.replace('#!/usr/bin/env bash', '#!/bin/bash')],
      [REAL_BUILD_SCRIPT, `${REAL_BUILD_SCRIPT}\ncat <<EOF\n# data\nEOF\n`],
      [REAL_BUILD_SCRIPT, `${REAL_BUILD_SCRIPT}\necho "unclosed\n`],
      [REAL_BUILD_SCRIPT, `${REAL_BUILD_SCRIPT}\necho ok \\\n`],
      [REAL_BUILD_SCRIPT, `${REAL_BUILD_SCRIPT}\necho '# inside quotes'\n`],
      [REAL_BUILD_SCRIPT, REAL_BUILD_SCRIPT.replace('OPT=()', 'OPT=() # inline')],
      [null, REAL_BUILD_SCRIPT],
      [REAL_BUILD_SCRIPT, null],
    ]) {
      const res = chooseFiles([BUILD_SCRIPT], { [BUILD_SCRIPT]: [before, after] });
      expect(res.chosen.map((s) => s.spec), String(after)).toEqual(BUILD_SPECS);
      expect(partCount(res.chosen)).toBe(10);
    }
    // Fails safe to all specs if a representative spec is missing.
    const withoutRep = held.specs.filter((s) => s.spec !== BUILD_SPECS[0]);
    expect(buildScriptReaches(null, REAL_BUILD_SCRIPT, withoutRep)).toEqual(withoutRep);
  });

  it('combines build-tool changes with spec, shelf, fixture, shared, and unclaimed rules', () => {
    const commentEdit = `${REAL_BUILD_SCRIPT}\n# note\n`;
    expect(
      chooseFiles([BUILD_SCRIPT, 'web/src/library/games/batty.ts'], {
        [BUILD_SCRIPT]: [REAL_BUILD_SCRIPT, commentEdit],
      }).chosen.map((s) => s.spec),
    ).toEqual(['web/tests/wasm/games/batty.spec.ts']);

    expect(
      chooseFiles([BUILD_SCRIPT, 'crux/wasm/src/main.rs'], {
        [BUILD_SCRIPT]: [REAL_BUILD_SCRIPT, commentEdit],
      }).chosen.map((s) => s.spec),
    ).toEqual(BUILD_SPECS);

    expect(
      chooseFiles(['crux/wasm/src/main.rs', 'web/src/library/games/batty.ts']).chosen.map((s) => s.spec),
    ).toEqual(['web/tests/wasm/games/batty.spec.ts', ...BUILD_SPECS]);

    expect(chooseFiles(['web/src/library/featured.json']).chosen.map((s) => s.spec)).toEqual([
      'web/tests/wasm/games/target-renegade-shelf.spec.ts',
    ]);

    const saboteurFixture = REAL_FIXTURES.replace(/^(saboteur\.tzx\s+.*)$/m, '$1 # touched');
    expect(saboteurFixture).not.toBe(REAL_FIXTURES);
    expect(
      chooseFiles(['fixtures.txt'], { 'fixtures.txt': [REAL_FIXTURES, saboteurFixture] }).chosen.map((s) => s.spec),
    ).toEqual(['web/tests/wasm/games/saboteur.spec.ts']);

    expect(
      chooseFiles(['fixtures.txt'], { 'fixtures.txt': [REAL_FIXTURES, `${REAL_FIXTURES}\nunclaimed.tap 0000 http://x\n`] }).chosen,
    ).toEqual([]);
    expect(
      chooseFiles(['fixtures.txt'], { 'fixtures.txt': [null, REAL_FIXTURES] }).chosen,
    ).toHaveLength(held.specs.length);

    expect(READ).toEqual(['fixtures.txt', BUILD_SCRIPT]);
    for (const file of [
      ...STANDS_ON.filter((p) => !p.startsWith('!')),
      'crates/wasm/src/lib.rs',
      'crates/tape/src/lib.rs',
      'web/tests/wasm/games/helpers.ts',
      'web/src/emulator/wasm.ts',
      'crates/new/src/lib.rs',
    ]) {
      expect(chooseFiles([file]).chosen, file).toHaveLength(held.specs.length);
    }
    expect(chooseFiles([]).chosen).toHaveLength(held.specs.length);
  });
});
