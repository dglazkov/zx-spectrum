// How web-page chooses its parts (tests/page/suite.mjs): Cargo.toml, Cargo.lock, crates/unzip/src/lib.rs, and
// scripts/build-wasm.sh narrow against NERD_BASE, crux/wasm and scripts/build-wasm.sh run four build parts instead of
// all 44, and granular holds over web-page's real covers in nerd.toml (#65). It counts parts; Chrome never starts.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chooseGroups, claimable, coarse, coversIn, standsFor } from '../../crux/chrome/choose.ts';
import { ranOn, readSuite } from '../../crux/chrome/harness.ts';
import { buildScriptStandsFor, lockStandsFor, manifestStandsFor, unzipStandsFor } from './page/suite.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const WEB_TESTS = fileURLToPath(new URL('.', import.meta.url));
const REAL_COVERS = coversIn(readFileSync(join(REPO, 'nerd.toml'), 'utf8'), 'web-page');
const REAL_UNZIP = readFileSync(join(REPO, 'crates/unzip/src/lib.rs'), 'utf8');
const REAL_BUILD_SCRIPT = readFileSync(join(REPO, 'scripts/build-wasm.sh'), 'utf8');

const TOML = `# Workspace
[workspace]
resolver = "3"
members = [
  "crates/wasm",
  "crates/app",
  "crates/cli",
  "crux/server",
  "crux/wasm",
]

[workspace.package]
edition = "2024"

[workspace.dependencies]
spectrum = { path = "crates/spectrum" }
server = { path = "crux/server" }
miniz_oxide = "0.8"
serde_json = "1"
sha2 = "0.10"

[profile.release]
opt-level = 3

[profile.server]
inherits = "release"

[profile.dev]
opt-level = 2

[profile.test]
opt-level = 2
`;

const pkg = (name, ...deps) =>
  `[[package]]\nname = "${name}"\nversion = "0.1.0"\ndependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n`;
const LOCK = [
  pkg('app', 'server', 'serde_json'),
  pkg('server'),
  pkg('miniz_oxide'),
  pkg('spectrum', 'miniz_oxide 0.1.0'),
  pkg('zx-wasm', 'spectrum'),
  pkg('zx-cli', 'spectrum'),
  pkg('wasm', 'sha2', 'serde_json'),
  pkg('sha2'),
  pkg('serde_json'),
].join('\n');
const NAMES = {
  'crates/wasm': 'zx-wasm',
  'crates/app': 'app',
  'crates/cli': 'zx-cli',
  'crux/server': 'server',
  'crux/wasm': 'wasm',
  'crux/usage': 'usage',
};

function makeRead(baseFiles = {}, nowFiles = {}) {
  const base = {
    'Cargo.toml': TOML,
    'Cargo.lock': LOCK,
    ...Object.fromEntries(Object.entries(NAMES).map(([dir, name]) => [`${dir}/Cargo.toml`, `[package]\nname = "${name}"\n`])),
    ...baseFiles,
  };
  const now = { ...base, ...nowFiles };
  return (fromBase, file) => (fromBase ? (base[file] ?? null) : (now[file] ?? null));
}

const tomlChange = (from, to) => {
  expect(TOML).toContain(from);
  return TOML.replace(from, to);
};

async function chosenCount(suite, changed, narrow = suite.narrow, was = () => null, now = () => null) {
  const mapped = ranOn(standsFor(changed, narrow, was, now), suite.part);
  if (changed.length && !mapped.length) return 0;
  const { chosen } = chooseGroups(suite, mapped, (file) => existsSync(join(REPO, file)));
  return chosen.reduce((n, c) => n + c.parts.length, 0);
}

describe('web-page granular narrowing', () => {
  it('passes granular over web-page’s real covers in nerd.toml', async () => {
    const suite = await readSuite({ root: REPO, tests: WEB_TESTS }, 'page');
    const total = suite.groups.reduce((n, g) => n + g.parts.length, 0);
    expect(total).toBe(48);
    expect(coarse(suite, ranOn(claimable(REPO, REAL_COVERS), suite.part), suite.granular.most)).toEqual([]);
  });

  it('narrows Cargo.toml comments, test/server profiles, and unused deps to nothing', () => {
    for (const [from, to] of [
      ['# Workspace', '# Workspace, updated'],
      ['[profile.test]\nopt-level = 2', '[profile.test]\nopt-level = 0'],
      ['[profile.test]\nopt-level = 2\n', '[profile.test]\nopt-level = 2\n\n[profile.test.package.app]\nopt-level = 0\n'],
      ['inherits = "release"', 'inherits = "release"\nlto = "thin"'],
      ['[profile.release]\nopt-level = 3\n', '[profile.release]\nopt-level = 3\n\n[profile.release.package.server]\nopt-level = 0\n'],
      ['  "crates/cli",\n', ''],
      ['[profile.server]', '[profile.bench]\nopt-level = 3\n\n[profile.server]'],
    ]) {
      const next = tomlChange(from, to);
      expect(manifestStandsFor(TOML, next, makeRead({}, { 'Cargo.toml': next })), to).toEqual([]);
    }
  });

  it('narrows Cargo.toml server, wasm-tool, and dev-profile changes to their parts', () => {
    const serverDep = tomlChange('server = { path = "crux/server" }', 'server = { path = "crux/server", features = ["x"] }');
    expect(manifestStandsFor(TOML, serverDep, makeRead({}, { 'Cargo.toml': serverDep })).sort()).toEqual(['crates/app/Cargo.toml', 'crux/server/Cargo.toml']);

    const serverMember = tomlChange('  "crux/wasm",\n', '  "crux/usage",\n  "crux/wasm",\n');
    const serverLock = LOCK.replace(pkg('app', 'server', 'serde_json'), pkg('app', 'server', 'serde_json', 'usage')) + pkg('usage');
    expect(manifestStandsFor(TOML, serverMember, makeRead({}, { 'Cargo.toml': serverMember, 'Cargo.lock': serverLock })).sort()).toEqual(['crates/app/Cargo.toml', 'crux/usage/Cargo.toml']);

    const wasmDep = tomlChange('sha2 = "0.10"', 'sha2 = "0.11"');
    expect(manifestStandsFor(TOML, wasmDep, makeRead({}, { 'Cargo.toml': wasmDep }))).toEqual(['crux/wasm/Cargo.toml']);

    const sharedToolDep = tomlChange('serde_json = "1"', 'serde_json = "1.1"');
    expect(manifestStandsFor(TOML, sharedToolDep, makeRead({}, { 'Cargo.toml': sharedToolDep })).sort()).toEqual(['crates/app/Cargo.toml', 'crux/wasm/Cargo.toml']);

    const devAll = tomlChange('[profile.dev]\nopt-level = 2', '[profile.dev]\nopt-level = 1');
    expect(manifestStandsFor(TOML, devAll, makeRead({}, { 'Cargo.toml': devAll })).sort()).toEqual(['crates/app/Cargo.toml', 'crux/wasm/Cargo.toml']);

    const devApp = tomlChange('[profile.server]', '[profile.dev.package.app]\nopt-level = 0\n\n[profile.server]');
    expect(manifestStandsFor(TOML, devApp, makeRead({}, { 'Cargo.toml': devApp }))).toEqual(['crates/app/Cargo.toml']);

    const devSha2 = tomlChange('[profile.server]', '[profile.dev.package.sha2]\nopt-level = 1\n\n[profile.server]');
    expect(manifestStandsFor(TOML, devSha2, makeRead({}, { 'Cargo.toml': devSha2 }))).toEqual(['crux/wasm/Cargo.toml']);

    const devBuildOverride = tomlChange('[profile.server]', '[profile.dev.build-override]\nopt-level = 0\n\n[profile.server]');
    expect(manifestStandsFor(TOML, devBuildOverride, makeRead({}, { 'Cargo.toml': devBuildOverride })).sort()).toEqual(['crates/app/Cargo.toml', 'crux/wasm/Cargo.toml']);
  });

  it('keeps Cargo.toml whole for release profile, zx-wasm deps/members, workspace keys, or unreadable files', () => {
    for (const [from, to] of [
      ['opt-level = 3', 'opt-level = "s"'],
      ['[profile.server]', '[profile.release.package.spectrum]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.release.package."miniz_oxide"]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.release.package."*"]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.release.package."*"\nopt-level = 1\n\n[profile.server]'],
      ['miniz_oxide = "0.8"', 'miniz_oxide = "0.9"'],
      ['  "crates/wasm",\n', ''],
      ['  "crux/wasm",\n', '  "crux/wasm",\n  "crux/unknown",\n'],
      ['edition = "2024"', 'edition = "2021"'],
      ['resolver = "3"', 'resolver = "2"'],
      ['[profile.server]', '[patch.crates-io]\nserver = { path = "x" }\n\n[profile.server]'],
      ['[profile.server]', '[[bin]]\nname = "x"\n\n[profile.server]'],
      ['[profile.server]', '[workspace.metadata]\nx = """\n"""\n\n[profile.server]'],
    ]) {
      const next = tomlChange(from, to);
      expect(manifestStandsFor(TOML, next, makeRead({}, { 'Cargo.toml': next })), to).toBeNull();
    }
    expect(manifestStandsFor(null, TOML, makeRead())).toBeNull();
    expect(manifestStandsFor(TOML, TOML, () => null)).toBeNull();
  });

  it('narrows Cargo.lock for wasm-only deps, server deps, and zx-cli deps; keeps zx-wasm whole', () => {
    const read = makeRead();
    expect(lockStandsFor(LOCK, LOCK.replace(pkg('sha2'), pkg('sha2', 'cpufeatures')), read)).toEqual(['crux/wasm/Cargo.toml']);
    expect(lockStandsFor(LOCK, LOCK.replace(pkg('server'), pkg('server', 'axum')), read)).toEqual(['crates/app/Cargo.toml', 'crux/server/Cargo.toml']);
    expect(lockStandsFor(LOCK, LOCK.replace(pkg('zx-cli', 'spectrum'), pkg('zx-cli', 'spectrum', 'clap')), read)).toEqual([]);
    expect(lockStandsFor(LOCK, LOCK.replace(pkg('miniz_oxide'), pkg('miniz_oxide', 'adler')), read)).toBeNull();
    expect(lockStandsFor(null, LOCK, read)).toBeNull();
  });

  it('narrows crates/unzip/src/lib.rs outside is_zip, and falls back to load.rs when is_zip surface changes', () => {
    const outside = REAL_UNZIP.replace('const LARGEST_TO_SNIFF: u64 = 64 << 20;', 'const LARGEST_TO_SNIFF: u64 = 32 << 20;');
    expect(outside).not.toBe(REAL_UNZIP);
    expect(unzipStandsFor(REAL_UNZIP, outside)).toBeNull();

    const docOnly = REAL_UNZIP.replace('/// Whether `data` begins as a ZIP archive does', '/// Checks whether `data` starts as a ZIP archive');
    expect(docOnly).not.toBe(REAL_UNZIP);
    expect(unzipStandsFor(REAL_UNZIP, docOnly)).toBeNull();

    for (const mutated of [
      REAL_UNZIP.replace('LOCAL_HEADER | END_OF_CENTRAL_DIRECTORY', 'LOCAL_HEADER'),
      REAL_UNZIP.replace('0x0403_4b50', '0x0403_4b51'),
      REAL_UNZIP.replace('checked_add(4)', 'checked_add(3)'),
      REAL_UNZIP.replace('le32(data, 0)', 'helper(data, 0)'),
      REAL_UNZIP.replace('mod crc32;', 'pub mod crc32;'),
      REAL_UNZIP.replace('use std::fmt;', 'use std::fmt;\ntype u8 = u16;'),
      REAL_UNZIP.replace('pub fn is_zip', 'fn is_zip'),
    ]) {
      expect(mutated).not.toBe(REAL_UNZIP);
      expect(unzipStandsFor(REAL_UNZIP, mutated)).toEqual(['crates/spectrum/src/load.rs']);
    }
    expect(unzipStandsFor(null, REAL_UNZIP)).toEqual(['crates/spectrum/src/load.rs']);
  });

  it('narrows scripts/build-wasm.sh comment and blank-line edits to nothing, and code changes to itself', () => {
    const commented = REAL_BUILD_SCRIPT.replace('# The build is reproducible:', '# The build stays reproducible:');
    expect(commented).not.toBe(REAL_BUILD_SCRIPT);
    expect(buildScriptStandsFor(REAL_BUILD_SCRIPT, commented)).toEqual([]);
    expect(buildScriptStandsFor(REAL_BUILD_SCRIPT, `${REAL_BUILD_SCRIPT}\n\n# trailing note\n`)).toEqual([]);
    expect(buildScriptStandsFor(REAL_BUILD_SCRIPT, REAL_BUILD_SCRIPT.replace('OPT=(--opt)', 'OPT=(--opt --debug)'))).toBeNull();
    expect(buildScriptStandsFor(REAL_BUILD_SCRIPT, `${REAL_BUILD_SCRIPT}\ncat <<EOF\n# data\nEOF\n`)).toBeNull();
    expect(buildScriptStandsFor(null, REAL_BUILD_SCRIPT)).toBeNull();
  });

  it('runs far fewer than 44 parts for each narrowed file from #65’s runs', async () => {
    const suite = await readSuite({ root: REPO, tests: WEB_TESTS }, 'page');
    // Force the NERD_BASE-present view of shared (unzip/lib.rs is claimed by 2 parts, not shared).
    const active = { ...suite, shared: suite.shared.filter((f) => f !== 'crates/unzip/src/lib.rs') };

    expect(await chosenCount(active, ['crux/wasm/src/main.rs'])).toBe(4);
    expect(await chosenCount(active, ['crux/wasm/Cargo.toml'])).toBe(4);
    expect(await chosenCount(active, ['scripts/build-wasm.sh'], active.narrow, () => REAL_BUILD_SCRIPT, () => REAL_BUILD_SCRIPT.replace('OPT=(--opt)', 'OPT=(--all)'))).toBe(4);
    expect(await chosenCount(active, ['scripts/build-wasm.sh'], active.narrow, () => REAL_BUILD_SCRIPT, () => `${REAL_BUILD_SCRIPT}\n# comment\n`)).toBe(0);
    expect(await chosenCount(active, ['crates/unzip/src/lib.rs'], active.narrow, () => REAL_UNZIP, () => REAL_UNZIP.replace('64 << 20', '32 << 20'))).toBe(2);
    expect(await chosenCount(active, ['crates/unzip/src/lib.rs'], active.narrow, () => REAL_UNZIP, () => REAL_UNZIP.replace('checked_add(4)', 'checked_add(3)'))).toBe(48);
    expect(await chosenCount(active, ['crates/unzip/src/cp437.rs'])).toBe(2);
    expect(await chosenCount(active, ['crates/unzip/src/crc32.rs'])).toBe(2);
    expect(await chosenCount(active, ['web/tools/zxdb-index.mjs'])).toBe(1);
    expect(await chosenCount(active, ['web/src/library/games/rick-dangerous.ts'])).toBe(7);
    expect(await chosenCount(active, ['web/tests/narrow-cargo.mjs'])).toBe(2);
    expect(await chosenCount(active, ['web/tests/narrow-rust.mjs'])).toBe(1);
    expect(await chosenCount(active, ['web/src/app.ts'])).toBe(48);
  });
});
