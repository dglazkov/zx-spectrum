// How the test `corpus` chooses its parts (tests/corpus/run.mjs): Cargo.toml, crates/unzip/src/lib.rs, fixtures.txt,
// and crates/cli/tests/corpus/parts.rs are narrowed against NERD_BASE, and every file corpus covers is shared, read for
// its change, or claimed by at most MOST of the parts (#62). It counts parts; nothing is compiled.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOST, READ, SHARED, buildParts, choose, fixturesReaches, partsReaches, unzipReaches } from './corpus/run.mjs';
import { claimable, coarse, covers, repository } from './parts.mjs';

const PARTS_RS = readFileSync(join(repository, 'crates/cli/tests/corpus/parts.rs'), 'utf8');
const FIXTURES_TXT = readFileSync(join(repository, 'fixtures.txt'), 'utf8');
const UNZIP_LIB = readFileSync(join(repository, 'crates/unzip/src/lib.rs'), 'utf8');
const { parts } = buildParts(PARTS_RS, FIXTURES_TXT);
const ALL = parts.length;

const TOML = `[workspace]
resolver = "3"
members = [
  "crates/spectrum",
  "crates/cli",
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
const LOCK = [
  pkg('app', 'server'),
  pkg('server'),
  pkg('miniz_oxide'),
  pkg('spectrum', 'miniz_oxide 0.1.0'),
  pkg('wasm', 'sha2'),
  pkg('sha2'),
  pkg('zx-cli', 'spectrum'),
].join('\n');
const NAMES = { 'crates/cli': 'zx-cli', 'crates/spectrum': 'spectrum', 'crates/app': 'app', 'crux/wasm': 'wasm', 'crux/usage': 'usage' };

function chooseWith(now, changed = Object.keys(now)) {
  const were = {
    'Cargo.toml': TOML,
    'Cargo.lock': LOCK,
    'crates/unzip/src/lib.rs': UNZIP_LIB,
    'fixtures.txt': FIXTURES_TXT,
    'crates/cli/tests/corpus/parts.rs': PARTS_RS,
    ...Object.fromEntries(Object.entries(NAMES).map(([dir, name]) => [`${dir}/Cargo.toml`, `[package]\nname = "${name}"\n`])),
  };
  return choose(changed, parts, (file) => [were[file] ?? null, now[file] ?? were[file] ?? null]).chosen.map((p) => p.part);
}
const toml = (from, to) => {
  expect(TOML).toContain(from);
  return { 'Cargo.toml': TOML.replace(from, to) };
};

describe('the parts of corpus a change runs', () => {
  it('passes granular over corpus’s real covers in nerd.toml', () => {
    expect(ALL).toBe(98);
    expect(coarse(claimable(covers('corpus')), { shared: SHARED, read: READ, parts, most: MOST })).toEqual([]);
  });

  it('none, for server, dev, test, or comment changes in Cargo.toml', () => {
    for (const [from, to] of [
      ['  "crux/wasm",\n', '  "crux/usage",\n  "crux/wasm",\n'],
      ['  "crates/app",\n', ''],
      ['server = { path = "crux/server" }', 'server = { path = "crux/server", features = ["x"] }\nusage = { path = "crux/usage" }'],
      ['inherits = "release"', 'inherits = "release"\nlto = "thin"'],
      ['[profile.dev]\nopt-level = 2', '[profile.dev]\nopt-level = 1'],
      ['[profile.test]\nopt-level = 2', '[profile.test]\nopt-level = 1'],
      ['[profile.test]\nopt-level = 2\n', '[profile.test]\nopt-level = 2\n\n[profile.test.package.app]\nopt-level = 0\n'],
      ['[profile.release]\nopt-level = 3\n', '[profile.release]\nopt-level = 3\n\n[profile.release.package.server]\nopt-level = 0\n'],
      ['opt-level = 3', 'opt-level = 3 # corpus release profile'],
    ]) {
      expect(chooseWith(toml(from, to)), to).toEqual([]);
    }
  });

  it('all, for release profile, zx-cli deps, workspace keys, or unreadable Cargo.toml', () => {
    for (const [from, to] of [
      ['opt-level = 3', 'opt-level = "s"'],
      ['[profile.server]', '[profile.release.package.spectrum]\nopt-level = 1\n\n[profile.server]'],
      ['[profile.server]', '[profile.release.package."miniz_oxide"]\nopt-level = 1\n\n[profile.server]'],
      ['  "crates/cli",\n', ''],
      ['  "crux/wasm",\n', '  "crux/wasm",\n  "crux/unread",\n'],
      ['miniz_oxide = "0.8"', 'miniz_oxide = "0.9"'],
      ['edition = "2024"', 'edition = "2021"'],
      ['resolver = "3"', 'resolver = "2"'],
      ['[profile.server]', '[patch.crates-io]\nserver = { path = "x" }\n\n[profile.server]'],
    ]) {
      expect(chooseWith(toml(from, to)), to).toHaveLength(ALL);
    }
    expect(choose(['Cargo.toml'], parts, () => [null, TOML]).chosen).toHaveLength(ALL);
  });

  it('none, for changes to crates/unzip/src/lib.rs outside is_zip', () => {
    const edited = UNZIP_LIB.replace('const LARGEST_TO_SNIFF: u64 = 64 << 20;', 'const LARGEST_TO_SNIFF: u64 = 32 << 20;');
    expect(edited).not.toBe(UNZIP_LIB);
    expect(chooseWith({ 'crates/unzip/src/lib.rs': edited })).toEqual([]);
    const commented = UNZIP_LIB.replace('/// Whether `data` begins as a ZIP archive does', '/// Checks whether `data` starts as a ZIP archive');
    expect(chooseWith({ 'crates/unzip/src/lib.rs': commented })).toEqual([]);
  });

  it('load parts (or all), when is_zip, le32, constants, or imports change in crates/unzip/src/lib.rs', () => {
    const loadCount = parts.filter((p) => p.usesLoad).length;
    expect(loadCount).toBe(90);
    const badIsZip = UNZIP_LIB.replace('LOCAL_HEADER | END_OF_CENTRAL_DIRECTORY', 'LOCAL_HEADER');
    expect(chooseWith({ 'crates/unzip/src/lib.rs': badIsZip })).toHaveLength(loadCount);
    const badConst = UNZIP_LIB.replace('0x0403_4b50', '0x0403_4b51');
    expect(chooseWith({ 'crates/unzip/src/lib.rs': badConst })).toHaveLength(loadCount);
    const badLe32 = UNZIP_LIB.replace('checked_add(4)', 'checked_add(3)');
    expect(chooseWith({ 'crates/unzip/src/lib.rs': badLe32 })).toHaveLength(loadCount);
    const extraCall = UNZIP_LIB.replace('le32(data, 0)', 'helper(data, 0)');
    expect(unzipReaches(UNZIP_LIB, extraCall, parts.filter((p) => p.usesLoad).map((p) => p.part)).all).toBeTruthy();
    expect(choose(['crates/unzip/src/lib.rs'], parts, () => [null, UNZIP_LIB]).chosen).toHaveLength(ALL);
  });

  it('only referencing parts, for fixtures.txt', () => {
    const unused = FIXTURES_TXT.replace('https://github.com/zxdb/ZXDB', 'https://example.com/ZXDB');
    expect(fixturesReaches(FIXTURES_TXT, unused, parts).parts).toEqual([]);
    const saboteur = FIXTURES_TXT.replace('saboteur.tzx ', 'saboteur.tzx ').replace('87fa5d6dd6aa', '000000000000');
    const hit = fixturesReaches(FIXTURES_TXT, saboteur, parts).parts;
    expect(hit).toEqual(['rom › loading stripes', 'games › saboteur', 'games › saboteur instant', 'state › determinism']);
    const nec = FIXTURES_TXT.replace('c7a30a9cf08c', '000000000000');
    expect(fixturesReaches(FIXTURES_TXT, nec, parts).parts).toEqual(['nec contention']);
  });

  it('only reaching parts, for crates/cli/tests/corpus/parts.rs', () => {
    const onePart = PARTS_RS.replace('&["© 1982 Sinclair Research Ltd"],\n        150,', '&["© 1982 Sinclair Research Ltd"],\n        151,');
    expect(onePart).not.toBe(PARTS_RS);
    expect(partsReaches(PARTS_RS, onePart, parts).parts).toEqual(['boot › 16k']);
    const rewardLine = PARTS_RS.replace('          TAUNTON               ', '          Taunton               ');
    expect(rewardLine).not.toBe(PARTS_RS);
    expect(partsReaches(PARTS_RS, rewardLine, parts).parts).toEqual(['games › saboteur', 'games › saboteur instant']);
    const commentOnly = PARTS_RS.replace('//! The parts of the corpus', '//! Corpus parts');
    expect(partsReaches(PARTS_RS, commentOnly, parts).parts).toEqual([]);
    const useChanged = PARTS_RS.replace('use crate::harness::*;', 'use crate::harness::Ctx;');
    expect(partsReaches(PARTS_RS, useChanged, parts).all).toBeTruthy();
  });

  it('narrows individual files, runs 3 for runner, and runs all for shared or unclaimed', () => {
    const count = (file) => chooseWith({}, [file]).length;
    expect(count('roms/plus2-0.rom')).toBe(2);
    expect(count('roms/plus3-0.rom')).toBe(12);
    expect(count('roms/128-0.rom')).toBe(29);
    expect(count('roms/48.rom')).toBe(62);
    expect(count('crates/spectrum/src/state.rs')).toBe(1);
    expect(count('crates/spectrum/src/fdc.rs')).toBe(11);
    expect(count('crates/spectrum/src/snap.rs')).toBe(5);
    expect(count('crates/snapshot/src/sna.rs')).toBe(2);
    expect(count('crates/snapshot/src/z80.rs')).toBe(2);
    expect(count('crates/snapshot/src/szx.rs')).toBe(3);
    expect(count('crates/ay/src/lib.rs')).toBe(39);
    expect(count('crates/tape/src/tap.rs')).toBe(51);
    expect(count('crates/tape/src/tzx.rs')).toBe(35);
    expect(count('web/tests/corpus/run.mjs')).toBe(3);
    expect(count('crates/z80/src/exec.rs')).toBe(ALL);
    expect(count('crates/cli/tests/corpus/unclaimed.rs')).toBe(ALL);
  });
});
