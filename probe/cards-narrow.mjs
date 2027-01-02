// How many card parts a change to crux/wasm or scripts/build-wasm.sh selects (#77): 10 of 62 (saboteur.spec.ts on 48K
// and saboteur-2.spec.ts on 128K) for crux/wasm and build-wasm.sh code edits, and 0 for shell comment/blank-line edits,
// down from 62 of 62 across 6 of 7 recent runs. Collects only the chosen specs via Vitest's cards-collect.mjs (no wasm
// build, no tests run), and asserts uncompiled crates/wasm/src/tests.rs and crates/tape/src/bin/tape.rs stay excluded
// from cards' covers in nerd.toml. For nerd test intuition:
//
//   node probe/cards-narrow.mjs     prints its numbers, with the baselines of cards-narrow.json
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { covered, covers, repository } from '../web/tests/parts.mjs';
import { BUILD_SCRIPT, choose, specs } from '../web/tests/wasm/cards.mjs';

const vitest = join(repository, 'web/node_modules/.bin/vitest');
if (!existsSync(vitest)) throw new Error(`${vitest} is not installed: npm ci in web/ installs it`);

const cardCovers = covers('cards');
for (const uncompiled of ['crates/wasm/src/tests.rs', 'crates/tape/src/bin/tape.rs']) {
  if (covered(cardCovers, uncompiled)) throw new Error(`cards covers uncompiled file: ${uncompiled}`);
}

const scriptText = readFileSync(join(repository, BUILD_SCRIPT), 'utf8');
const codeEdit = scriptText.replace('OPT=(--opt)', 'OPT=(--opt --debug)');
if (codeEdit === scriptText) throw new Error(`${BUILD_SCRIPT} no longer contains OPT=(--opt)`);
const commentEdit = `${scriptText}\n# probe comment\n`;

const held = specs();
const runChoice = (changed, afterScript = scriptText) =>
  choose(changed, held, (file) => (file === BUILD_SCRIPT ? [scriptText, afterScript] : [null, null])).chosen.map((s) => s.spec);

const codeChoices = [
  ['crux/wasm/src/main.rs', runChoice(['crux/wasm/src/main.rs'])],
  ['crux/wasm/Cargo.toml', runChoice(['crux/wasm/Cargo.toml'])],
  [BUILD_SCRIPT, runChoice([BUILD_SCRIPT], codeEdit)],
];
const commentChoice = runChoice([BUILD_SCRIPT], commentEdit);

function countPartsBySpec(files) {
  const unique = [...new Set(files)];
  if (!unique.length) return new Map();
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'cards-narrow-'));
  const out = join(dir, 'collected');
  writeFileSync(out, '');
  try {
    const r = spawnSync(
      vitest,
      ['run', '-c', 'vitest.cards.config.ts', '-t', '^(?!)', '--passWithNoTests', ...unique.map((f) => relative('web', f))],
      {
        cwd: join(repository, 'web'),
        stdio: ['ignore', 'ignore', 'inherit'],
        env: { ...process.env, CARDS_COLLECT: out, NERD_REPORT: '' },
      },
    );
    if (r.status !== 0) throw new Error(`vitest collect failed with status ${r.status}`);
    const counts = new Map();
    for (const line of readFileSync(out, 'utf8').split('\n').filter(Boolean)) {
      const { file } = JSON.parse(line);
      counts.set(file, (counts.get(file) ?? 0) + 1);
    }
    const missing = unique.filter((f) => !counts.get(f));
    if (missing.length) throw new Error(`vitest collected no parts for: ${missing.join(', ')}`);
    return counts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const counts = countPartsBySpec([...codeChoices.flatMap(([, list]) => list), ...commentChoice]);
const totalFor = (list) => list.reduce((n, f) => n + (counts.get(f) ?? 0), 0);

const buildParts = Math.max(...codeChoices.map(([, list]) => totalFor(list)));
const buildCommentParts = totalFor(commentChoice);

const baselines = new Map(
  JSON.parse(readFileSync(new URL('cards-narrow.json', import.meta.url), 'utf8')).numbers.map((number) => [number.name, number.baseline]),
);

function metric(name, value, ideal) {
  const baseline = baselines.get(name);
  if (!baseline) throw new Error(`cards-narrow.json has no baseline for ${name}`);
  return { name, unit: 'parts', value, spread: [value, value], better: 'lower', baseline, ideal, noise: 0 };
}

console.log(
  JSON.stringify({
    main: 'build_parts',
    numbers: [metric('build_parts', buildParts, 10), metric('build_comment_parts', buildCommentParts, 0)],
  }),
);
