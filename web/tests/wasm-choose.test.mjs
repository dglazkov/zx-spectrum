// How the test `wasm` chooses its parts (tests/wasm/run.mjs), on a small workspace in the shape of this one: a change to
// the server's side of Cargo.toml or Cargo.lock runs none, a profile runs what it builds, what builds the module and what
// runs the test run a few, and what is not known to be narrower runs them all (#59). It counts parts; nothing is built.
import { describe, expect, it } from 'vitest';
import { MOST, NATIVE, PARTS, SHARED, choose } from './wasm/run.mjs';

const TOML = `# The workspace.
[workspace]
resolver = "3"
members = [
  "crates/wasm", # the module
  "crates/app",
  "crux/wasm",
]

[workspace.package]
edition = "2024"

[workspace.dependencies]
spectrum = { path = "crates/spectrum" }
server = { path = "crux/server" }
miniz_oxide = "0.8"

[profile.release]
opt-level = 3

[profile.server]
inherits = "release"

[profile.dev]
opt-level = 2

[profile.test]
opt-level = 2
`;
const pkg = (name, ...deps) => `[[package]]\nname = "${name}"\nversion = "0.1.0"\ndependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n`;
const LOCK = [pkg('app', 'server'), pkg('server'), pkg('miniz_oxide'), pkg('spectrum', 'miniz_oxide 0.1.0'), pkg('wasm', 'sha2'), pkg('sha2'), pkg('zx-wasm', 'spectrum')].join('\n');
const NAMES = { 'crates/wasm': 'zx-wasm', 'crates/app': 'app', 'crux/wasm': 'wasm', 'crux/usage': 'usage' };

/** How many parts a change runs: `now` is the files that differ from the workspace above, as they are now. */
function chosen(now, changed = Object.keys(now)) {
  const were = { 'Cargo.toml': TOML, 'Cargo.lock': LOCK, ...Object.fromEntries(Object.entries(NAMES).map(([dir, name]) => [`${dir}/Cargo.toml`, `[package]\nname = "${name}"\n`])) };
  return choose(changed, (file) => [were[file] ?? null, now[file] ?? were[file] ?? null]).chosen.map((p) => p.part);
}
const toml = (from, to) => {
  expect(TOML).toContain(from);
  return { 'Cargo.toml': TOML.replace(from, to) };
};
const ALL = PARTS.length;

describe('the parts of wasm a change runs', () => {
  it('none, for what is the server’s in Cargo.toml', () => {
    for (const [from, to] of [
      ['  "crux/wasm",\n', '  "crux/usage",\n  "crux/wasm",\n'],
      ['  "crates/app",\n', ''],
      ['server = { path = "crux/server" }', 'server = { path = "crux/server", features = ["x"] }\nusage = { path = "crux/usage" }'],
      ['inherits = "release"', 'inherits = "release"\nlto = "thin"'],
      ['[profile.test]\nopt-level = 2\n', '[profile.test]\nopt-level = 2\n\n[profile.test.package.app]\nopt-level = 0\n'],
      ['[profile.release]\nopt-level = 3\n', '[profile.release]\nopt-level = 3\n\n[profile.release.package.server]\nopt-level = 0\n'],
      ['# The workspace.', '# The workspace, "said" [otherwise.'],
      ['# the module', '# the module, of course'],
    ])
      expect(chosen(toml(from, to)), to).toEqual([]);
  });

  it('none, for a part of the server’s taken into both of Cargo’s files', () => {
    const lock = LOCK.replace(pkg('app', 'server'), pkg('app', 'server', 'usage')) + pkg('usage', 'server');
    expect(chosen({ ...toml('  "crux/wasm",\n', '  "crux/usage",\n  "crux/wasm",\n'), 'Cargo.lock': lock })).toEqual([]);
  });

  it('those a profile builds, for a change to it', () => {
    expect(chosen(toml('[profile.test]\nopt-level = 2', '[profile.test]\nopt-level = 1'))).toEqual([NATIVE]);
    expect(chosen(toml('[profile.dev]\nopt-level = 2', '[profile.dev]\nopt-level = 1'))).toHaveLength(2);
    const module = PARTS.map((p) => p.part).filter((p) => p !== NATIVE);
    expect(chosen(toml('opt-level = 3', 'opt-level = "s"'))).toEqual(module);
    for (const name of ['spectrum', '"*"', '"miniz_oxide"'])
      expect(chosen(toml('[profile.server]', `[profile.release.package.${name}]\nopt-level = 1\n\n[profile.server]`)), name).toEqual(module);
  });

  it('all, for what the module is made of in Cargo.toml, and what is not known to be less', () => {
    for (const [from, to] of [
      ['  "crates/wasm", # the module\n', ''],
      ['  "crux/wasm",\n', ''],
      ['  "crux/wasm",\n', '  "crux/wasm",\n  "crux/unread",\n'],
      ['miniz_oxide = "0.8"', 'miniz_oxide = "0.9"'],
      ['miniz_oxide = "0.8"', 'miniz_oxide = "0.8"\nz = { version = "1", package = "sha2" }'],
      ['edition = "2024"', 'edition = "2021"'],
      ['resolver = "3"', 'resolver = "2"'],
      ['[profile.server]', '[patch.crates-io]\nserver = { path = "x" }\n\n[profile.server]'],
      ['[profile.server]', '[[bin]]\nname = "x"\n\n[profile.server]'],
      ['[profile.server]', '[workspace.metadata]\nx = """\n"""\n\n[profile.server]'],
    ])
      expect(chosen(toml(from, to)), to).toHaveLength(ALL);
    expect(choose(['Cargo.toml'], () => [null, TOML]).chosen).toHaveLength(ALL);
  });

  it('all, for a package of Cargo.lock the module or its build is made of, and none for the server’s', () => {
    expect(chosen({ 'Cargo.lock': LOCK.replace(pkg('miniz_oxide'), pkg('miniz_oxide', 'adler')) })).toHaveLength(ALL);
    expect(chosen({ 'Cargo.lock': LOCK.replace(pkg('server'), pkg('server', 'sha2')) })).toEqual([]);
  });

  it('a few, for what builds the module and what runs the test; all, for what is shared and what none claims', () => {
    expect(SHARED).not.toContain('web/tests/narrow-cargo.mjs');
    for (const file of ['crux/wasm/src/main.rs', 'crux/wasm/Cargo.toml', 'scripts/build-wasm.sh', 'web/tests/parts.mjs', 'web/tests/wasm/run.mjs', 'web/tests/narrow-cargo.mjs', 'web/tests/nerd-reporter.mjs', 'web/src/i18n/i18n.ts']) {
      const parts = chosen({}, [file]);
      expect(parts.length, file).toBeGreaterThan(1);
      expect(parts.length, file).toBeLessThanOrEqual(ALL / 4);
    }
    // The runner and shared Cargo helper are tried on both of the ways wasm has: cargo's tests and the spec's.
    expect(chosen({}, ['web/tests/parts.mjs'])).toContain(NATIVE);
    expect(chosen({}, ['web/tests/narrow-cargo.mjs'])).toContain(NATIVE);
    expect(chosen({}, ['crates/tape/src/lib.rs']).length).toBeLessThanOrEqual(ALL * MOST);
    for (const file of [...SHARED, 'crates/new/src/lib.rs']) expect(chosen({}, [file]), file).toHaveLength(ALL);
    expect(chosen({}, [])).toHaveLength(ALL);
  });
});
