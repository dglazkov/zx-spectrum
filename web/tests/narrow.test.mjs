// Unit tests for the shared Cargo/TOML (narrow-cargo.mjs) and Rust (narrow-rust.mjs) narrowing helpers (#78),
// covering the Cargo.lock regex bug, version-scoped reachability, profile.X.package."*" wildcard drift, dotted
// workspace.dependencies, empty/malformed fail-safes, Rust lexing/unit parsing, and the stricter unzip surface guard.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KNOWN_PROFILES,
  lockChanges,
  madeOf,
  madeOfByRoot,
  manifestChanges,
  memberDirs,
  packageName,
  parseLock,
  parseProfileKey,
  reachOf,
  tomlEntries,
} from './narrow-cargo.mjs';
import { idents, lexRust, normalizeWs, parseRustUnits, splitAttrHeader, splitTopLevelItems, unzipSurface } from './narrow-rust.mjs';
import { covers, repository } from './parts.mjs';
import { lockReaches as wasmLockReaches, manifestReaches as wasmManifestReaches, NATIVE as WASM_NATIVE } from './wasm/run.mjs';
import { manifestReaches as z80ManifestReaches, PARTS as Z80_PARTS } from './z80/run.mjs';
import { manifestReaches as corpusManifestReaches, unzipReaches as corpusUnzipReaches } from './corpus/run.mjs';
import { lockReaches as buildLockReaches, manifestReaches as buildManifestReaches, PARTS as BUILD_PARTS } from './build.mjs';
import { lockStandsFor as pageLockStandsFor, manifestStandsFor as pageManifestStandsFor } from './page/suite.mjs';

const pkg = (name, version = '0.1.0', ...deps) =>
  `[[package]]\nname = "${name}"\nversion = "${version}"\ndependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n`;

const LOCK = [
  pkg('app', '0.1.0', 'server', 'getrandom 0.2.0'),
  pkg('server', '0.1.0'),
  pkg('zx-wasm', '0.1.0', 'spectrum'),
  pkg('spectrum', '0.1.0', 'miniz_oxide 0.8.0'),
  pkg('miniz_oxide', '0.8.0'),
  pkg('wasm', '0.1.0', 'sha2'),
  pkg('sha2', '0.10.0'),
  pkg('z80', '0.1.0'),
  pkg('zx-cli', '0.1.0', 'spectrum', 'getrandom 0.3.0'),
  pkg('getrandom', '0.2.0'),
  pkg('getrandom', '0.3.0'),
].join('\n');

const REAL_LOCK = readFileSync(join(repository, 'Cargo.lock'), 'utf8');
const REAL_UNZIP = readFileSync(join(repository, 'crates/unzip/src/lib.rs'), 'utf8');

describe('narrow-cargo.mjs', () => {
  it('parses Cargo.lock dependencies without punctuation or empty entries (fixes "([^" ]+) bug)', () => {
    for (const text of [LOCK, REAL_LOCK]) {
      const parsed = parseLock(text);
      expect(parsed.size).toBeGreaterThan(0);
      for (const p of parsed.values()) {
        for (const [depName, depVer] of p.deps) {
          expect(depName, `${p.name} dep`).toMatch(/^[A-Za-z0-9_-]+$/);
          if (depVer !== undefined) expect(depVer, `${p.name} -> ${depName}`).toMatch(/^[0-9]/);
        }
      }
    }
    const crlf = parseLock(LOCK.replace(/\n/g, '\r\n'));
    expect(crlf.size).toBe(parseLock(LOCK).size);
  });

  it('tracks version-scoped reachability and fails safe on empty or null locks across all runners', () => {
    const cliBump = LOCK.replace(pkg('getrandom', '0.3.0'), pkg('getrandom', '0.3.1'));
    const diff = lockChanges(LOCK, cliBump, ['app', 'wasm', 'zx-wasm', 'zx-cli']);
    expect(diff.byRoot).toEqual({ app: false, wasm: false, 'zx-wasm': false, 'zx-cli': true });
    expect(diff.names).toEqual(['getrandom']);

    expect(wasmLockReaches(LOCK, cliBump)).toEqual([]);
    expect(buildLockReaches(LOCK, cliBump)).toEqual({ app: false, module: false });
    expect(pageLockStandsFor(LOCK, cliBump, () => '')).toEqual([]);

    // Empty or null lockfile fails safe (null) in every lock-reading runner.
    for (const [a, b] of [
      [null, LOCK],
      [LOCK, null],
      ['', LOCK],
      [LOCK, '# no packages'],
    ]) {
      expect(lockChanges(a, b, ['zx-wasm'])).toBeNull();
      expect(wasmLockReaches(a, b)).toBeNull();
      expect(buildLockReaches(a, b)).toBeNull();
      expect(pageLockStandsFor(a, b, () => '')).toBeNull();
    }

    // Multiple versions of an unversioned root are all collected.
    const multi = parseLock([pkg('dup', '1.0.0', 'a'), pkg('dup', '2.0.0', 'b'), pkg('a'), pkg('b')].join('\n'));
    expect([...reachOf(multi, ['dup']).dup].sort()).toEqual(['a 0.1.0', 'b 0.1.0', 'dup 1.0.0', 'dup 2.0.0']);
    expect([...madeOf(['z80'], REAL_LOCK)].every((n) => /^[A-Za-z0-9_-]+$/.test(n))).toBe(true);
    expect([...madeOfByRoot(['zx-wasm', 'wasm'], LOCK)['zx-wasm']]).toContain('miniz_oxide');
  });

  it('parses profile.X.package specs consistently including wildcards, quotes, versions, and URLs', () => {
    expect(parseProfileKey('workspace.resolver')).toBeNull();
    expect(parseProfileKey('profile.release.opt-level')).toEqual({ profile: 'release', pkg: null });
    expect(parseProfileKey('profile.dev.build-override.opt-level')).toEqual({ profile: 'dev', pkg: null });
    expect(parseProfileKey('profile.release.package."*".opt-level')).toEqual({ profile: 'release', pkg: null });
    expect(parseProfileKey("profile.dev.package.'*'.opt-level")).toEqual({ profile: 'dev', pkg: null });
    expect(parseProfileKey('profile.test.package."*" .opt-level')).toEqual({ profile: 'test', pkg: null });
    expect(parseProfileKey('profile.release.package."*"')).toEqual({ profile: 'release', pkg: null });
    expect(parseProfileKey('profile.test.package.z80.opt-level')).toEqual({ profile: 'test', pkg: 'z80' });
    expect(parseProfileKey('profile.test.package."z80:0.1.0".opt-level')).toEqual({ profile: 'test', pkg: 'z80' });
    expect(parseProfileKey('profile.dev.package."app@0.1.0".opt-level')).toEqual({ profile: 'dev', pkg: 'app' });
    expect(parseProfileKey("profile.dev.package.'app'.opt-level")).toEqual({ profile: 'dev', pkg: 'app' });
    expect(parseProfileKey('profile.dev.package.app')).toEqual({ profile: 'dev', pkg: 'app' });
    expect(parseProfileKey('profile.release.package."foo*".opt-level')).toEqual({ profile: 'release', pkg: null });
    expect(parseProfileKey('profile.release.package."registry+https://github.com/rust-lang/crates.io-index#z80@0.1.0".opt-level')).toEqual({
      profile: 'release',
      pkg: null,
    });
    expect(KNOWN_PROFILES.has('bench')).toBe(true);
    expect(KNOWN_PROFILES.has('custom')).toBe(false);
  });

  it('agrees across all 5 runners on profile."*", versioned package overrides, and unknown profiles', () => {
    const base = `[workspace]\nmembers = ["crates/wasm", "crates/app", "crates/z80", "crates/cli", "crux/wasm"]\n[profile.release]\nopt-level = 3\n[profile.dev]\nopt-level = 2\n[profile.test]\nopt-level = 2\n[profile.server]\ninherits = "release"\n`;
    const names = { 'crates/wasm': 'zx-wasm', 'crates/app': 'app', 'crates/z80': 'z80', 'crates/cli': 'zx-cli', 'crux/wasm': 'wasm' };
    const read = (fromBase, file) => {
      if (file === 'Cargo.lock') return LOCK;
      if (file === 'Cargo.toml') return fromBase ? base : null;
      const dir = Object.keys(names).find((d) => `${d}/Cargo.toml` === file);
      return dir ? `[package]\nname = "${names[dir]}"\n` : null;
    };
    const named = (dir) => (names[dir] ? [names[dir]] : []);
    const byRoot = madeOfByRoot(['zx-wasm', 'wasm', 'app', 'z80', 'zx-cli'], LOCK);
    const allCorpus = ['p1', 'p2'];

    // [profile.test.package."z80:0.1.0"] must trigger z80 (regression: z80 previously missed :version suffix).
    const z80Ver = `${base}\n[profile.test.package."z80:0.1.0"]\nopt-level = 0\n`;
    expect(z80ManifestReaches(base, z80Ver, byRoot.z80, named).parts).toHaveLength(Z80_PARTS.length);
    expect(wasmManifestReaches(base, z80Ver, new Set([...byRoot['zx-wasm'], ...byRoot.wasm]), named).parts).toEqual([]);

    // [profile.release.package."*"] triggers release consumers in all 4 release runners and skips z80.
    const relStar = `${base}\n[profile.release.package."*" ]\nopt-level = 1\n`;
    expect(wasmManifestReaches(base, relStar, new Set([...byRoot['zx-wasm'], ...byRoot.wasm]), named).parts).not.toContain(WASM_NATIVE);
    expect(wasmManifestReaches(base, relStar, new Set([...byRoot['zx-wasm'], ...byRoot.wasm]), named).parts.length).toBeGreaterThan(0);
    expect(z80ManifestReaches(base, relStar, byRoot.z80, named).parts).toEqual([]);
    expect(corpusManifestReaches(base, relStar, byRoot['zx-cli'], named, allCorpus).parts).toEqual(allCorpus);
    expect(buildManifestReaches(base, relStar, byRoot, named).parts).toEqual([BUILD_PARTS[0].part, BUILD_PARTS[6].part]);
    expect(pageManifestStandsFor(base, relStar, read)).toBeNull();

    // [profile.dev.package.'*'] triggers dev consumers across wasm, z80, web-build, and web-page (skips corpus).
    const devStar = `${base}\n[profile.dev.package.'*']\nopt-level = 0\n`;
    expect(wasmManifestReaches(base, devStar, new Set([...byRoot['zx-wasm'], ...byRoot.wasm]), named).parts).toHaveLength(2);
    expect(z80ManifestReaches(base, devStar, byRoot.z80, named).parts).toHaveLength(Z80_PARTS.length);
    expect(corpusManifestReaches(base, devStar, byRoot['zx-cli'], named, allCorpus).parts).toEqual([]);
    expect(buildManifestReaches(base, devStar, byRoot, named).parts).toHaveLength(5);
    expect(pageManifestStandsFor(base, devStar, read).sort()).toEqual(['crates/app/Cargo.toml', 'crux/wasm/Cargo.toml']);

    // Unknown [profile.custom] fails safe to all parts in every runner.
    const custom = `${base}\n[profile.custom]\nopt-level = 1\n`;
    expect(wasmManifestReaches(base, custom, byRoot['zx-wasm'], named).all).toBeTruthy();
    expect(z80ManifestReaches(base, custom, byRoot.z80, named).all).toBeTruthy();
    expect(corpusManifestReaches(base, custom, byRoot['zx-cli'], named, allCorpus).all).toBeTruthy();
    expect(buildManifestReaches(base, custom, byRoot, named).all).toBeTruthy();
    expect(pageManifestStandsFor(base, custom, read)).toBeNull();
  });

  it('handles dotted and sibling renamed workspace.dependencies and ignores commented members', () => {
    const before = `[workspace]\nmembers = [\n  "crates/app",\n  # "crates/old",\n]\n[workspace.dependencies.z]\npackage = "sha2"\nversion = "1"\n`;
    const after = before.replace('version = "1"', 'version = "2"');
    expect(memberDirs(before)).toEqual(['crates/app']);
    expect(packageName('[package]\nname = "zx-wasm"\n')).toBe('zx-wasm');
    expect(tomlEntries('a = "b" # [not a table]\n').get('a')).toBe('"b"');
    expect(tomlEntries('a = """\n"""')).toBeNull();
    expect(tomlEntries('[[bin]]\nname = "x"')).toBeNull();

    const diff = manifestChanges(before, after, () => []);
    expect(diff.changes).toEqual([{ kind: 'names', names: ['z', 'sha2'], dependency: 'z' }]);

    const singleQuoted = before.replace('package = "sha2"', "package = 'sha2'").replace('version = "1"', 'version = "2"');
    expect(manifestChanges(before.replace('package = "sha2"', "package = 'sha2'"), singleQuoted, () => []).changes).toEqual([
      { kind: 'names', names: ['z', 'sha2'], dependency: 'z' },
    ]);
  });
});

describe('narrow-rust.mjs', () => {
  it('lexes comments, nested block comments, raw strings, byte strings, and chars without confusing lifetimes', () => {
    const src = `// line comment\n/* outer /* inner */ still comment */\nfn f<'a>(s: &'a str) -> char { let _ = r#"hi"#; let _ = b"yo"; 'x' }`;
    const { withStrings, codeOnly, strings } = lexRust(src);
    expect(withStrings).not.toContain('line comment');
    expect(withStrings).not.toContain('still comment');
    expect(withStrings).toContain('r#"hi"#');
    expect(codeOnly).not.toContain('hi');
    expect(codeOnly).toContain("<'a>");
    expect(strings).toEqual(['hi', 'yo']);
    expect(normalizeWs('  a\n\t  b  ')).toBe('a b');
    expect([...idents('fn foo(bar: u8)')]).toEqual(['fn', 'foo', 'bar', 'u8']);
    const chunks = splitTopLevelItems('#[allow(dead_code)]\nfn a() {}\nconst X: u32 = 1;');
    expect(chunks).toHaveLength(2);
    expect(splitAttrHeader(chunks[0]).attrs).toBe('#[allow(dead_code)]');
  });

  it('uses the stricter unzipSurface guard in corpus too (catching type/extern/macro/const drift)', () => {
    expect(unzipSurface(REAL_UNZIP).text).toBeTruthy();
    for (const mutated of [
      REAL_UNZIP.replace('use std::fmt;', 'use std::fmt;\ntype u8 = u16;'),
      REAL_UNZIP.replace('mod crc32;', 'pub mod crc32;'),
      REAL_UNZIP.replace('use std::fmt;', 'use std::fmt;\nextern "C" { fn sneaky(); }'),
      REAL_UNZIP.replace('use std::fmt;', 'use std::fmt;\nmacro_rules! m { () => {} }'),
      REAL_UNZIP.replace('0x0403_4b50', 'OTHER_CONST'),
    ]) {
      expect(mutated).not.toBe(REAL_UNZIP);
      expect(corpusUnzipReaches(REAL_UNZIP, mutated, ['p1']).all || corpusUnzipReaches(REAL_UNZIP, mutated, ['p1']).parts.length).toBeTruthy();
    }
  });

  it('parses inherent impl methods and #[cfg(test)] modules in parseRustUnits and rejects unsafe items', () => {
    const ok = parseRustUnits('use std::fmt;\nstruct A;\nimpl A { pub fn go(&self) {} }\n#[cfg(test)]\nmod tests {}');
    expect(ok.error).toBeUndefined();
    expect([...ok.units.keys()].sort()).toEqual(['impl A::go', 'struct A', 'test:tests']);
    expect(parseRustUnits('mod extra;').error).toContain('non-test module');
    expect(parseRustUnits('fn a() {}\nfn a() {}').error).toContain('more than once');
  });

  it('keeps helper modules covered only by web-unit and each runner’s sampling parts (never cards or web-usage)', () => {
    expect(covers('web-unit')).toContain('web/tests/narrow-cargo.mjs');
    expect(covers('web-unit')).toContain('web/tests/narrow-rust.mjs');
    expect(covers('z80')).toContain('web/tests/narrow-cargo.mjs');
    expect(covers('wasm')).toContain('web/tests/narrow-cargo.mjs');
    expect(covers('web-build')).toContain('web/tests/narrow-cargo.mjs');
    expect(covers('web-page')).toContain('web/tests/narrow-cargo.mjs');
    expect(covers('web-page')).toContain('web/tests/narrow-rust.mjs');
    expect(covers('corpus')).toContain('web/tests/narrow-cargo.mjs');
    expect(covers('corpus')).toContain('web/tests/narrow-rust.mjs');
    expect(covers('cards')).not.toContain('web/tests/narrow-cargo.mjs');
    expect(covers('cards')).not.toContain('web/tests/narrow-rust.mjs');
    expect(covers('web-usage')).not.toContain('web/tests/narrow-cargo.mjs');
    expect(covers('web-usage')).not.toContain('web/tests/narrow-rust.mjs');
  });
});
