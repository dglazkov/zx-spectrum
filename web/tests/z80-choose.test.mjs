// How the test `z80` chooses its parts (tests/z80/run.mjs): Cargo.toml and fixtures.txt are narrowed against
// NERD_BASE, and every file z80 covers is shared, read for its change, or claimed by at most MOST of the parts (#64).
// It counts parts; nothing is compiled.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOST, PARTS, READ, SHARED, choose, fixturesReaches, madeOf } from './z80/run.mjs';
import { claimable, coarse, covers, repository } from './parts.mjs';

const FIXTURES_TXT = readFileSync(join(repository, 'fixtures.txt'), 'utf8');
const ALL = PARTS.length;

const TOML = `# Workspace.
[workspace]
resolver = "3"
members = [
  "crates/z80",
  "crates/app",
  "crux/wasm",
]

[workspace.package]
edition = "2024"

[workspace.dependencies]
z80 = { path = "crates/z80" }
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
const pkg = (name, ...deps) =>
  `[[package]]\nname = "${name}"\nversion = "0.1.0"\ndependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n`;
const LOCK = [
  pkg('app', 'server'),
  pkg('server'),
  pkg('miniz_oxide'),
  pkg('adler2'),
  pkg('z80', 'miniz_oxide 0.1.0'),
].join('\n');
const NAMES = { 'crates/z80': 'z80', 'crates/app': 'app', 'crux/wasm': 'wasm', 'crux/usage': 'usage' };

function chooseWith(now, changed = Object.keys(now)) {
  const were = {
    'Cargo.toml': TOML,
    'Cargo.lock': LOCK,
    'fixtures.txt': FIXTURES_TXT,
    ...Object.fromEntries(Object.entries(NAMES).map(([dir, name]) => [`${dir}/Cargo.toml`, `[package]\nname = "${name}"\n`])),
  };
  return choose(changed, (file) => [were[file] ?? null, now[file] ?? were[file] ?? null]).chosen.map((p) => p.part);
}
const toml = (from, to) => {
  expect(TOML).toContain(from);
  return { 'Cargo.toml': TOML.replace(from, to) };
};

describe('the parts of z80 a change runs', () => {
  it('passes granular over z80’s real covers in nerd.toml', () => {
    expect(ALL).toBe(8);
    expect(coarse(claimable(covers('z80')), { shared: SHARED, read: READ, parts: PARTS, most: MOST })).toEqual([]);
  });

  it('parses Cargo.lock dependency names without empty or punctuation entries', () => {
    const realLock = readFileSync(join(repository, 'Cargo.lock'), 'utf8');
    const deps = [...madeOf(realLock)];
    expect(deps).toContain('z80');
    expect(deps).toContain('miniz_oxide');
    expect(deps).toContain('serde');
    expect(deps).toContain('serde_json');
    expect(deps).not.toContain('app');
    expect(deps).not.toContain('server');
    expect(deps.every((d) => /^[a-z0-9_-]+$/i.test(d))).toBe(true);
  });

  it('none, for server, release, unrelated profile.package, or comment changes in Cargo.toml', () => {
    for (const [from, to] of [
      ['  "crux/wasm",\n', '  "crux/usage",\n  "crux/wasm",\n'],
      ['  "crates/app",\n', ''],
      ['server = { path = "crux/server" }', 'server = { path = "crux/server", features = ["x"] }\nusage = { path = "crux/usage" }'],
      ['inherits = "release"', 'inherits = "release"\nlto = "thin"'],
      ['inherits = "release"', 'inherits = "release" # nerd.toml [package]'],
      ['opt-level = 3', 'opt-level = "s"'],
      ['[profile.server]', '[profile.release.package.z80]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.release.package."*" ]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.test]\nopt-level = 2\n', '[profile.test]\nopt-level = 2\n\n[profile.test.package.app]\nopt-level = 0\n'],
      ['[profile.dev]\nopt-level = 2\n', '[profile.dev]\nopt-level = 2\n\n[profile.dev.package.server]\nopt-level = 0\n'],
      ['# Workspace.', '# Workspace, edited comment'],
    ]) {
      expect(chooseWith(toml(from, to)), to).toEqual([]);
    }
  });

  it('all, for dev/test profiles, wildcard or z80 package overrides, z80 deps, workspace keys, or unreadable Cargo.toml', () => {
    for (const [from, to] of [
      ['[profile.test]\nopt-level = 2', '[profile.test]\nopt-level = 1'],
      ['[profile.dev]\nopt-level = 2', '[profile.dev]\nopt-level = 1'],
      ['[profile.server]', '[profile.test.package.z80]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.test.package."miniz_oxide"]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.test.package."*" ]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.dev.package."*" ]\nopt-level = 1\n\n[profile.server]'],
      ['  "crates/z80",\n', ''],
      ['  "crux/wasm",\n', '  "crux/wasm",\n  "crux/unread",\n'],
      ['miniz_oxide = "0.8"', 'miniz_oxide = "0.9"'],
      ['edition = "2024"', 'edition = "2021"'],
      ['resolver = "3"', 'resolver = "2"'],
      ['[profile.server]', '[patch.crates-io]\nserver = { path = "x" }\n\n[profile.server]'],
    ]) {
      expect(chooseWith(toml(from, to)), to).toHaveLength(ALL);
    }
    expect(choose(['Cargo.toml'], () => [null, TOML]).chosen).toHaveLength(ALL);
  });

  it('only referencing parts, for fixtures.txt', () => {
    const unused = FIXTURES_TXT.replace('https://github.com/zxdb/ZXDB', 'https://example.com/ZXDB');
    expect(fixturesReaches(FIXTURES_TXT, unused).parts).toEqual([]);
    const fuseIn = FIXTURES_TXT.replace('9f36e866f22e', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, fuseIn).parts).toEqual(['FUSE core tests']);
    const fuseExp = FIXTURES_TXT.replace('15a6946f4add', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, fuseExp).parts).toEqual(['FUSE core tests']);
    const single = FIXTURES_TXT.replace('ae74b61c1d43', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, single).parts).toEqual(['SingleStepTests, 25 of each opcode']);
    const full = FIXTURES_TXT.replace('cdfebeff306e', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, full).parts).toEqual(['z80test z80full']);
    const ccf = FIXTURES_TXT.replace('a35b3b269b58', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, ccf).parts).toEqual(['z80test z80ccf']);
    const memptr = FIXTURES_TXT.replace('444582ddfa4d', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, memptr).parts).toEqual(['z80test z80memptr']);
    const zex = FIXTURES_TXT.replace('34923a7ed822', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, zex).parts).toEqual(['speed']);
    expect(choose(['fixtures.txt'], () => [null, FIXTURES_TXT]).chosen).toHaveLength(ALL);
  });

  it('narrows individual files, runs 3 for runner, and runs all for shared, unclaimed, or empty change', () => {
    expect(chooseWith({}, ['crates/z80/src/disasm.rs'])).toEqual(['lib', 'behaviour']);
    expect(chooseWith({}, ['crates/z80/tests/behaviour.rs'])).toEqual(['behaviour']);
    expect(chooseWith({}, ['crates/z80/tests/fuse.rs'])).toEqual(['FUSE core tests']);
    expect(chooseWith({}, ['crates/z80/tests/singlestep.rs'])).toEqual(['SingleStepTests, 25 of each opcode']);
    expect(chooseWith({}, ['crates/z80/tests/zex.rs'])).toEqual(['speed']);
    expect(chooseWith({}, ['crates/z80/tests/z80test.rs'])).toEqual([
      'z80test z80full',
      'z80test z80ccf',
      'z80test z80memptr',
    ]);
    expect(chooseWith({}, ['web/tests/z80/run.mjs'])).toEqual(['behaviour', 'FUSE core tests', 'z80test z80ccf']);
    expect(SHARED).not.toContain('web/tests/narrow-cargo.mjs');
    expect(chooseWith({}, ['web/tests/narrow-cargo.mjs'])).toEqual(['behaviour', 'FUSE core tests', 'z80test z80ccf']);
    for (const file of [...SHARED, 'crates/z80/tests/unclaimed.rs']) {
      expect(chooseWith({}, [file]), file).toHaveLength(ALL);
    }
    expect(chooseWith({}, [])).toHaveLength(ALL);
  });
});
