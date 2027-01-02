// How the test `corpus` chooses its parts (tests/corpus/run.mjs): Cargo.toml, crates/unzip/src/lib.rs, fixtures.txt,
// crates/cli/tests/corpus/parts.rs, crates/tape/src/{describe,text,csw,pzx}.rs, crates/z80/src/disasm.rs, and
// crates/unzip/src/{cp437,crc32}.rs are narrowed against NERD_BASE, and every file corpus covers is shared, read for
// its change, or claimed by at most MOST of the parts (#62, #73). It counts parts; nothing is compiled.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOST, READ, SHARED, buildParts, choose, fixturesReaches, partsReaches, tapeFileReaches, unzipReaches } from './corpus/run.mjs';
import { claimable, coarse, covered, covers, repository } from './parts.mjs';

const PARTS_RS = readFileSync(join(repository, 'crates/cli/tests/corpus/parts.rs'), 'utf8');
const FIXTURES_TXT = readFileSync(join(repository, 'fixtures.txt'), 'utf8');
const UNZIP_LIB = readFileSync(join(repository, 'crates/unzip/src/lib.rs'), 'utf8');
const DESCRIBE_RS = readFileSync(join(repository, 'crates/tape/src/describe.rs'), 'utf8');
const TEXT_RS = readFileSync(join(repository, 'crates/tape/src/text.rs'), 'utf8');
const CSW_RS = readFileSync(join(repository, 'crates/tape/src/csw.rs'), 'utf8');
const PZX_RS = readFileSync(join(repository, 'crates/tape/src/pzx.rs'), 'utf8');
const DISASM_RS = readFileSync(join(repository, 'crates/z80/src/disasm.rs'), 'utf8');
const CP437_RS = readFileSync(join(repository, 'crates/unzip/src/cp437.rs'), 'utf8');
const CRC32_RS = readFileSync(join(repository, 'crates/unzip/src/crc32.rs'), 'utf8');
const { parts } = buildParts(PARTS_RS, FIXTURES_TXT);
const ALL = parts.length;
const TAP_COUNT = parts.filter((p) => p.usesTap).length;
const TZX_COUNT = parts.filter((p) => p.usesTzx).length;
const TAPE_COUNT = parts.filter((p) => p.usesTape).length;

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
    'crates/tape/src/describe.rs': DESCRIBE_RS,
    'crates/tape/src/text.rs': TEXT_RS,
    'crates/tape/src/csw.rs': CSW_RS,
    'crates/tape/src/pzx.rs': PZX_RS,
    'crates/z80/src/disasm.rs': DISASM_RS,
    'crates/unzip/src/cp437.rs': CP437_RS,
    'crates/unzip/src/crc32.rs': CRC32_RS,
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
const edit = (source, from, to) => {
  expect(source).toContain(from);
  return source.replace(from, to);
};

describe('the parts of corpus a change runs', () => {
  it('passes granular over corpus’s real covers in nerd.toml', () => {
    expect(ALL).toBe(98);
    const patterns = covers('corpus');
    for (const file of [
      'crates/tape/src/describe.rs',
      'crates/tape/src/text.rs',
      'crates/tape/src/csw.rs',
      'crates/tape/src/pzx.rs',
      'crates/z80/src/disasm.rs',
      'crates/unzip/src/cp437.rs',
      'crates/unzip/src/crc32.rs',
    ]) {
      expect(covered(patterns, file), file).toBe(true);
    }
    for (const file of [
      'crates/spectrum/tests/ld_bytes.rs',
      'crates/spectrum/tests/machine.rs',
      'crates/spectrum/tests/state.rs',
      'crates/tape/src/bin/tape.rs',
      'crates/snapshot/src/tests.rs',
      'crates/snapshot/src/szx/tests.rs',
      'crates/snapshot/src/z80/tests.rs',
      'crates/unzip/src/tests.rs',
      'roms/README.md',
    ]) {
      expect(covered(patterns, file), file).toBe(false);
    }
    expect(coarse(claimable(patterns), { shared: SHARED, read: READ, parts, most: MOST })).toEqual([]);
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
    expect(SHARED).not.toContain('web/tests/narrow-cargo.mjs');
    expect(SHARED).not.toContain('web/tests/narrow-rust.mjs');
    expect(count('web/tests/narrow-cargo.mjs')).toBe(3);
    expect(count('web/tests/narrow-rust.mjs')).toBe(3);
    expect(count('crates/z80/src/exec.rs')).toBe(ALL);
    expect(count('crates/cli/tests/corpus/unclaimed.rs')).toBe(ALL);
  });

  it('narrows crates/tape/src/describe.rs by Block::header vs Block::describe vs unused items', () => {
    expect(TAPE_COUNT).toBe(85);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, 'Block::PureData(d) => Header::parse(&d.data),', 'Block::PureData(_) => None,') })).toHaveLength(TAPE_COUNT);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, 'if data.len() != 19 || data[0] != 0', 'if data.len() != 19') })).toHaveLength(TAPE_COUNT);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, '#[derive(Clone, Debug, PartialEq, Eq)]', '#[derive(Clone, Debug, Eq, PartialEq)]') })).toHaveLength(TAPE_COUNT);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, 'format!("Pause: {}", seconds(*ms as u64 * 3500))', 'format!("Pause {} ms", ms)') })).toEqual(['games › renegade 48k']);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, 'format!("{} s", s.trim_end_matches(\'0\').trim_end_matches(\'.\'))', 'format!("{s}s")') })).toEqual(['games › renegade 48k']);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, '0x00 => "Title",', '0x00 => "Name",') })).toEqual([]);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, 'Block::Glue => "Glue",', 'Block::Glue => "Glue block",') })).toEqual([]);
    expect(chooseWith({ 'crates/tape/src/describe.rs': edit(DESCRIBE_RS, '//! What each block is, in words,', '//! Describes tape blocks,') })).toEqual([]);
    expect(tapeFileReaches('crates/tape/src/describe.rs', DESCRIBE_RS, edit(DESCRIBE_RS, 'use crate::Tape;', 'use crate::{Tape, Format};'), parts).all).toBeTruthy();
    expect(tapeFileReaches('crates/tape/src/describe.rs', DESCRIBE_RS, `${DESCRIBE_RS}\nfn extra() {}\n`, parts).all).toBeTruthy();
    expect(choose(['crates/tape/src/describe.rs'], parts, () => [null, DESCRIBE_RS]).chosen).toHaveLength(ALL);
  });

  it('narrows crates/tape/src/text.rs by spectrum vs latin1 vs cfg(test)', () => {
    expect(TZX_COUNT).toBe(35);
    expect(chooseWith({ 'crates/tape/src/text.rs': edit(TEXT_RS, "0x7F => out.push('©'),", "0x7F => out.push('C'),") })).toHaveLength(TAPE_COUNT);
    expect(chooseWith({ 'crates/tape/src/text.rs': edit(TEXT_RS, '"COPY",', '"COPY!",') })).toHaveLength(TAPE_COUNT);
    expect(chooseWith({ 'crates/tape/src/text.rs': edit(TEXT_RS, "if b == 13 { '\\n' } else { b as char }", 'b as char') })).toHaveLength(TZX_COUNT);
    expect(chooseWith({ 'crates/tape/src/text.rs': edit(TEXT_RS, 'assert_eq!(latin1(b"caf\\xe9\\rok"), "café\\nok");', 'assert_eq!(latin1(b"ok"), "ok");') })).toEqual([]);
    expect(chooseWith({ 'crates/tape/src/text.rs': edit(TEXT_RS, '//! Text as the formats and the Spectrum store it.', '//! Tape text decoding.') })).toEqual([]);
    expect(tapeFileReaches('crates/tape/src/text.rs', TEXT_RS, edit(TEXT_RS, '#[cfg(test)]\nmod tests', 'mod tests'), parts).all).toBeTruthy();
    expect(choose(['crates/tape/src/text.rs'], parts, () => [null, TEXT_RS]).chosen).toHaveLength(ALL);
  });

  it('narrows crates/tape/src/csw.rs and pzx.rs by SIGNATURE, decode, and format fixtures', () => {
    expect(TAP_COUNT).toBe(51);
    expect(chooseWith({ 'crates/tape/src/csw.rs': edit(CSW_RS, 'b"Compressed Square Wave\\x1A"', 'b"CSW\\x1A"') })).toHaveLength(TAP_COUNT);
    expect(chooseWith({ 'crates/tape/src/csw.rs': edit(CSW_RS, 'const INFLATE_LIMIT: usize = 16 << 20;', 'const INFLATE_LIMIT: usize = 8 << 20;') })).toHaveLength(TZX_COUNT);
    expect(chooseWith({ 'crates/tape/src/csw.rs': edit(CSW_RS, 'if pulses.len() >= MAX_PULSES', 'if pulses.len() > MAX_PULSES') })).toHaveLength(TZX_COUNT);
    expect(chooseWith({ 'crates/tape/src/csw.rs': edit(CSW_RS, 'if rate == 0', 'if rate < 1') })).toEqual([]);
    expect(chooseWith({ 'crates/tape/src/csw.rs': edit(CSW_RS, 'if (1..=255).contains(&p)', 'if p > 0 && p <= 255') })).toEqual([]);
    expect(chooseWith({ 'crates/tape/src/csw.rs': edit(CSW_RS, '//! CSW, Ramsoft\'s', '//! CSW format, Ramsoft\'s') })).toEqual([]);
    expect(choose(['crates/tape/src/csw.rs'], parts, () => [null, CSW_RS]).chosen).toHaveLength(ALL);

    expect(chooseWith({ 'crates/tape/src/pzx.rs': edit(PZX_RS, 'b"PZXT"', 'b"PZX!"') })).toHaveLength(TAP_COUNT);
    expect(chooseWith({ 'crates/tape/src/pzx.rs': edit(PZX_RS, 'if body[0] != 1', 'if body[0] != 2') })).toEqual([]);
    expect(chooseWith({ 'crates/tape/src/pzx.rs': edit(PZX_RS, 'if duration > 0x8000', 'if duration >= 0x8000') })).toEqual([]);
    expect(chooseWith({ 'crates/tape/src/pzx.rs': edit(PZX_RS, '//! PZX, Patrik Rak\'s', '//! PZX format, Patrik Rak\'s') })).toEqual([]);
    expect(choose(['crates/tape/src/pzx.rs'], parts, () => [null, PZX_RS]).chosen).toHaveLength(ALL);

    const syntheticParts = buildParts(
      `${PARTS_RS}\nfn pzx_part(ctx: &mut Ctx) -> Result<String, String> { ctx.session(Model::Spectrum48, opts(), "demo.pzx")?; Ok(String::new()) }\nfn csw_part(ctx: &mut Ctx) -> Result<String, String> { ctx.session(Model::Spectrum48, opts(), "demo.csw")?; Ok(String::new()) }\n`.replace(
        'pub static ALL: &[Part] = &[',
        'pub static ALL: &[Part] = &[\n    Part { name: "pzx demo", run: pzx_part },\n    Part { name: "csw demo", run: csw_part },',
      ),
      `${FIXTURES_TXT}\ndemo.pzx 0000 https://example.com/demo.pzx\ndemo.csw 0000 https://example.com/demo.csw\n`,
    ).parts;
    expect(tapeFileReaches('crates/tape/src/pzx.rs', PZX_RS, edit(PZX_RS, 'if body[0] != 1', 'if body[0] != 2'), syntheticParts).parts).toEqual(['pzx demo']);
    expect(tapeFileReaches('crates/tape/src/csw.rs', CSW_RS, edit(CSW_RS, 'if rate == 0', 'if rate < 1'), syntheticParts).parts).toEqual(['csw demo']);
    expect(syntheticParts.find((p) => p.part === 'pzx demo').claims).toContain('crates/tape/src/pzx.rs');
    expect(syntheticParts.find((p) => p.part === 'csw demo').claims).toContain('crates/tape/src/csw.rs');
  });

  it('runs 0 for compiled-only disasm.rs, cp437.rs, and crc32.rs when readable, all if unreadable', () => {
    for (const [file, source] of [
      ['crates/z80/src/disasm.rs', DISASM_RS],
      ['crates/unzip/src/cp437.rs', CP437_RS],
      ['crates/unzip/src/crc32.rs', CRC32_RS],
    ]) {
      expect(chooseWith({ [file]: `${source}\n// edit\n` }), file).toEqual([]);
      expect(choose([file], parts, () => [null, source]).chosen, file).toHaveLength(ALL);
    }
  });
});
