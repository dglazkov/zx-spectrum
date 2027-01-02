// How the test `web-build` chooses its parts (tests/build.mjs), on a small workspace in the shape of this one:
// comments, test/server profiles, and cli-only entries in Cargo.toml or Cargo.lock run none; module changes run vite
// build and Chrome; server changes run the four server checks; changes touching both run five (skipping html tightness);
// unknown entries, unreadable bases, shared files, and unclaimed files run all seven. It counts parts; nothing is built.
import { describe, expect, it } from 'vitest';
import { MOST, PARTS, READ, SHARED, choose } from './build.mjs';

const TOML = `# The workspace.
[workspace]
resolver = "3"
members = [
  "crates/wasm", # the module
  "crates/app",
  "crates/cli",
  "crux/wasm",
]

[workspace.package]
edition = "2024"

[workspace.dependencies]
spectrum = { path = "crates/spectrum" }
server = { path = "crux/server" }
telemetry = { path = "crux/telemetry" }
miniz_oxide = "0.8"
serde = "1"

[profile.release]
opt-level = 3

[profile.server]
inherits = "release"

[profile.dev]
opt-level = 2

[profile.test]
opt-level = 2
`;
const pkg = (name, version = '0.1.0', ...deps) =>
  `[[package]]\nname = "${name}"\nversion = "${version}"\ndependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n`;
const LOCK = [
  pkg('app', '0.1.0', 'server', 'telemetry', 'serde'),
  pkg('server', '0.1.0', 'telemetry'),
  pkg('telemetry', '0.1.0'),
  pkg('miniz_oxide', '0.8.0'),
  pkg('spectrum', '0.1.0', 'miniz_oxide 0.8.0'),
  pkg('wasm', '0.1.0', 'sha2', 'serde'),
  pkg('sha2', '0.10.8'),
  pkg('serde', '1.0.0'),
  pkg('zx-wasm', '0.1.0', 'spectrum'),
  pkg('zx-cli', '0.1.0', 'clap'),
  pkg('clap', '4.0.0'),
  pkg('getrandom', '0.2.0'),
  pkg('getrandom', '0.3.0'),
].join('\n');
const NAMES = {
  'crates/wasm': 'zx-wasm',
  'crates/app': 'app',
  'crates/cli': 'zx-cli',
  'crux/wasm': 'wasm',
  'crux/usage': 'usage',
};

const MODULE_PARTS = [PARTS[0].part, PARTS[6].part];
const SERVER_PARTS = PARTS.slice(3).map((p) => p.part);
const BOTH_PARTS = [PARTS[0].part, ...SERVER_PARTS];
const ALL = PARTS.length;

/** Parts chosen for a change: `now` holds files that differ from the workspace above. */
function chosen(now, changed = Object.keys(now)) {
  const were = {
    'Cargo.toml': TOML,
    'Cargo.lock': LOCK,
    ...Object.fromEntries(Object.entries(NAMES).map(([dir, name]) => [`${dir}/Cargo.toml`, `[package]\nname = "${name}"\n`])),
  };
  return choose(changed, (file) => [were[file] ?? null, now[file] ?? were[file] ?? null]).chosen.map((p) => p.part);
}
const toml = (from, to) => {
  expect(TOML).toContain(from);
  return { 'Cargo.toml': TOML.replace(from, to) };
};

describe('the parts of web-build a change runs', () => {
  it('none, for comments, unused profiles, and unrelated entries in Cargo.toml', () => {
    for (const [from, to] of [
      ['# The workspace.', '# The workspace, "said" [otherwise.'],
      ['# the module', '# the module, of course'],
      ['  "crates/cli",\n', ''],
      ['  "crux/wasm",\n', '  "crux/usage",\n  "crux/wasm",\n'],
      ['inherits = "release"', 'inherits = "release"\nlto = "thin"'],
      ['[profile.test]\nopt-level = 2\n', '[profile.test]\nopt-level = 2\n\n[profile.test.package.app]\nopt-level = 0\n'],
      ['[profile.test]\nopt-level = 2', '[profile.test]\nopt-level = 1'],
      ['[profile.release]\nopt-level = 3\n', '[profile.release]\nopt-level = 3\n\n[profile.release.package.app]\nopt-level = 0\n'],
      ['[profile.dev]\nopt-level = 2\n', '[profile.dev]\nopt-level = 2\n\n[profile.dev.package.zx-cli]\nopt-level = 0\n'],
      ['serde = "1"', 'serde = "1"\nunused_dep = "1"'],
    ])
      expect(chosen(toml(from, to)), to).toEqual([]);
  });

  it('the module’s two parts, for module dependencies and release profile in Cargo.toml', () => {
    expect(chosen(toml('miniz_oxide = "0.8"', 'miniz_oxide = "0.9"'))).toEqual(MODULE_PARTS);
    expect(chosen(toml('miniz_oxide = "0.8"', 'miniz_oxide = "0.8"\nz = { version = "1", package = "sha2" }'))).toEqual(MODULE_PARTS);
    expect(chosen(toml('[profile.server]', '[workspace.dependencies.z]\npackage = "sha2"\n\n[profile.server]'))).toEqual(MODULE_PARTS);
    expect(chosen(toml('  "crux/wasm",\n', ''))).toEqual(MODULE_PARTS);
    expect(chosen(toml('  "crates/wasm", # the module\n', ''))).toEqual(MODULE_PARTS);
    expect(chosen(toml('opt-level = 3', 'opt-level = "s"'))).toEqual(MODULE_PARTS);
    expect(chosen(toml('[profile.server]', '[profile.release.package.spectrum]\nopt-level = 1\n\n[profile.server]'))).toEqual(MODULE_PARTS);
    expect(chosen(toml('[profile.server]', '[profile.release.package."*"]\nopt-level = 1\n\n[profile.server]'))).toEqual(MODULE_PARTS);
    expect(chosen(toml('[profile.server]', '[profile.dev.package.wasm]\nopt-level = 1\n\n[profile.server]'))).toEqual(MODULE_PARTS);
  });

  it('the server’s four parts, for app dependencies and app’s dev profile in Cargo.toml', () => {
    expect(chosen(toml('server = { path = "crux/server" }', 'server = { path = "crux/server", features = ["x"] }'))).toEqual(SERVER_PARTS);
    expect(chosen(toml('  "crates/app",\n', ''))).toEqual(SERVER_PARTS);
    expect(chosen(toml('[profile.server]', '[profile.dev.package.app]\nopt-level = 0\n\n[profile.server]'))).toEqual(SERVER_PARTS);
    expect(chosen(toml('[profile.server]', '[profile.dev.package.telemetry]\nopt-level = 0\n\n[profile.server]'))).toEqual(SERVER_PARTS);
  });

  it('both sides (five parts, skipping html tightness), for shared deps or dev profile', () => {
    expect(chosen(toml('serde = "1"', 'serde = "1.0"'))).toEqual(BOTH_PARTS);
    expect(chosen(toml('[profile.dev]\nopt-level = 2', '[profile.dev]\nopt-level = 1'))).toEqual(BOTH_PARTS);
    expect(chosen(toml('[profile.server]', '[profile.dev.package."*"]\nopt-level = 1\n\n[profile.server]'))).toEqual(BOTH_PARTS);
  });

  it('all seven, for unplaceable Cargo.toml entries or unreadable bases', () => {
    for (const [from, to] of [
      ['  "crux/wasm",\n', '  "crux/wasm",\n  "crux/unread",\n'],
      ['edition = "2024"', 'edition = "2021"'],
      ['resolver = "3"', 'resolver = "2"'],
      ['[profile.server]', '[patch.crates-io]\nserver = { path = "x" }\n\n[profile.server]'],
      ['[profile.server]', '[[bin]]\nname = "x"\n\n[profile.server]'],
      ['[profile.server]', '[profile.custom]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[workspace.metadata]\nx = """\n"""\n\n[profile.server]'],
    ])
      expect(chosen(toml(from, to)), to).toHaveLength(ALL);
    expect(choose(['Cargo.toml'], () => [null, TOML]).chosen).toHaveLength(ALL);
    expect(choose(['Cargo.toml'], (f) => (f === 'Cargo.lock' ? [null, null] : [TOML, TOML])).chosen).toHaveLength(ALL);
    expect(choose(['Cargo.lock'], () => [null, LOCK]).chosen).toHaveLength(ALL);
    expect(choose(['Cargo.lock'], () => ['', LOCK]).chosen).toHaveLength(ALL);
  });

  it('narrows Cargo.lock by reach: module, server, both, or none', () => {
    // Module only.
    expect(chosen({ 'Cargo.lock': LOCK.replace(pkg('miniz_oxide', '0.8.0'), pkg('miniz_oxide', '0.8.0', 'adler')) })).toEqual(MODULE_PARTS);
    // Server only (telemetry gains sha2, as in 591d5e9).
    expect(chosen({ 'Cargo.lock': LOCK.replace(pkg('telemetry', '0.1.0'), pkg('telemetry', '0.1.0', 'sha2')) })).toEqual(SERVER_PARTS);
    // Both (serde is reached by app and wasm).
    expect(chosen({ 'Cargo.lock': LOCK.replace(pkg('serde', '1.0.0'), pkg('serde', '1.0.0', 'serde_derive')) })).toEqual(BOTH_PARTS);
    // Version-scoped: getrandom 0.3.0 used by zx-cli does not trigger getrandom 0.2.0 used by app.
    const versioned = LOCK.replace(pkg('app', '0.1.0', 'server', 'telemetry', 'serde'), pkg('app', '0.1.0', 'server', 'telemetry', 'serde', 'getrandom 0.2.0')).replace(
      pkg('zx-cli', '0.1.0', 'clap'),
      pkg('zx-cli', '0.1.0', 'clap', 'getrandom 0.3.0'),
    );
    expect(
      choose(['Cargo.lock'], (f) => {
        if (f !== 'Cargo.lock') return [null, null];
        return [versioned, versioned.replace(pkg('getrandom', '0.3.0'), pkg('getrandom', '0.3.1'))];
      }).chosen,
    ).toEqual([]);
    // CLI only.
    expect(chosen({ 'Cargo.lock': LOCK.replace(pkg('clap', '4.0.0'), pkg('clap', '4.0.1')) })).toEqual([]);
    // Unrelated Cargo.lock + module file together -> module only.
    expect(chosen({ 'Cargo.lock': LOCK.replace(pkg('clap', '4.0.0'), pkg('clap', '4.0.1')) }, ['Cargo.lock', 'crux/wasm/src/main.rs'])).toEqual(MODULE_PARTS);
  });

  it('keeps READ out of SHARED, narrows single files, and runs all for shared, unclaimed, or empty', () => {
    expect(SHARED).not.toContain('Cargo.toml');
    expect(SHARED).not.toContain('Cargo.lock');
    expect(SHARED).not.toContain('web/tests/narrow-cargo.mjs');
    expect(READ).toEqual(['Cargo.toml', 'Cargo.lock']);
    expect(chosen({}, ['web/tests/narrow-cargo.mjs'])).toEqual([PARTS[0].part, PARTS[3].part]);
    for (const file of ['crux/wasm/src/main.rs', 'scripts/build-wasm.sh', 'crates/app/src/pass.rs', 'crux/load/Cargo.toml', 'crux/usage/Cargo.toml', 'crux/telemetry/Cargo.toml', 'web/src/library/games/rick-dangerous.ts']) {
      const parts = chosen({}, [file]);
      expect(parts.length, file).toBeGreaterThanOrEqual(1);
      expect(parts.length, file).toBeLessThanOrEqual(ALL * MOST);
    }
    for (const file of [...SHARED, 'crates/new/src/lib.rs']) expect(chosen({}, [file]), file).toHaveLength(ALL);
    expect(chosen({}, [])).toHaveLength(ALL);
  });
});
