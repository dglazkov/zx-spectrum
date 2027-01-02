// The test corpus (crates/cli/tests/corpus/), run only where a change touches it (#62).
//
// Its 98 parts are derived directly from crates/cli/tests/corpus/parts.rs, so nothing here drifts when a part or a
// fixture is added or edited: each part claims the ROMs of its models, the AY chip on 128K-family models, the +3's
// floppy controller, the tape and snapshot formats it loads, the image decoder when it compares pictures, and the fast
// state serializer when it saves/loads state. Eleven files are read for what changed in them against NERD_BASE:
// - Cargo.toml: manifestReaches (only zx-cli's transitive deps and [profile.release]; server/dev/test entries run 0).
// - fixtures.txt: only parts referencing added, removed, or changed fixture lines (0 for non-corpus fixtures).
// - crates/unzip/src/lib.rs: only parts calling zx.load when is_zip, le32, their signatures, or imports change (0 for
//   changes confined to Archive / spectrum_files / extract).
// - crates/cli/tests/corpus/parts.rs: only parts whose reachable top-level items changed.
// - crates/tape/src/describe.rs: tape parts for Header / Header::parse / Block::header, tape_blocks() parts for
//   Block::describe and its helpers, 0 for unused archive_field / Block::kind / Tape::info (#73).
// - crates/tape/src/text.rs: tape parts for spectrum / TOKENS / GRAPHICS, tzx parts for latin1, 0 for cfg(test) (#73).
// - crates/tape/src/csw.rs: tap+csw parts for SIGNATURE, tzx+csw parts for decode / INFLATE_LIMIT, csw parts for parse,
//   0 for encode_rle (#73).
// - crates/tape/src/pzx.rs: tap+pzx parts for SIGNATURE, pzx parts for parse and its helpers (#73).
// - crates/z80/src/disasm.rs, crates/unzip/src/{cp437,crc32}.rs: compiled only, not executed by corpus (0 when readable;
//   all if unreadable, #73).
//
// Before Cargo runs, it holds itself `granular` (crux#168) using web/tests/parts.mjs: every file of corpus's covers
// in nerd.toml must be shared, read for its change, or claimed, and no unshared file may be claimed by more than MOST
// of the parts (the 63 parts that boot a 16K/48K ROM; the other 35 boot 128K, +2, +2A, +3 or Pentagon ROMs). It
// counts parts and reads no clock.
//
//   nerd test corpus
//   nerd test corpus saboteur

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { claimable, coarse, covered, covers, repository, was } from '../parts.mjs';

const PARTS_RS = 'crates/cli/tests/corpus/parts.rs';
const UNZIP_LIB = 'crates/unzip/src/lib.rs';
const FIXTURES_TXT = 'fixtures.txt';
const TAPE_DESCRIBE = 'crates/tape/src/describe.rs';
const TAPE_TEXT = 'crates/tape/src/text.rs';
const TAPE_CSW = 'crates/tape/src/csw.rs';
const TAPE_PZX = 'crates/tape/src/pzx.rs';
const COMPILED_ONLY = [
  'crates/z80/src/disasm.rs',
  'crates/unzip/src/cp437.rs',
  'crates/unzip/src/crc32.rs',
];

/** Representative parts claiming this runner: one with no fixture, one with a tape and reference image, one snapshot. */
export const RUNNER = ['boot › 48k', 'timingtest › menu', 'timing tests › 48k'];

/** Files every part (or nearly every part: 85–98 of 98) genuinely executes. */
export const SHARED = [
  'crates/spectrum/Cargo.toml',
  'crates/spectrum/src/lib.rs',
  'crates/spectrum/src/machine.rs',
  'crates/spectrum/src/memory.rs',
  'crates/spectrum/src/model.rs',
  'crates/spectrum/src/input.rs',
  'crates/spectrum/src/screen.rs',
  'crates/spectrum/src/video.rs',
  'crates/spectrum/src/sound.rs',
  'crates/spectrum/src/load.rs',
  'crates/spectrum/src/deck.rs',
  'crates/z80/src/lib.rs',
  'crates/z80/src/alu.rs',
  'crates/z80/src/exec.rs',
  'crates/audio/src',
  'crates/tape/src/lib.rs',
  'crates/tape/src/block.rs',
  'crates/tape/src/player.rs',
  'crates/tape/src/signal.rs',
  'crates/tape/src/instant.rs',
  'crates/tape/src/recorder.rs',
  'crates/unzip/src/kind.rs',
  'crates/cli/src/lib.rs',
  'crates/cli/src/script.rs',
  'crates/cli/tests/corpus/main.rs',
  'crates/cli/tests/corpus/harness.rs',
  'web/tests/parts.mjs',
];

/** Files inspected against NERD_BASE rather than claimed whole. */
export const READ = [
  'Cargo.toml',
  FIXTURES_TXT,
  UNZIP_LIB,
  PARTS_RS,
  TAPE_DESCRIBE,
  TAPE_TEXT,
  TAPE_CSW,
  TAPE_PZX,
  ...COMPILED_ONLY,
];

/** Maximum share of parts an unshared file may claim: the 62 parts running a 16K/48K ROM (out of 98). */
export const MOST = 62 / 98;

const MODEL_CLAIMS = {
  Spectrum16: ['roms/48.rom'],
  Spectrum48: ['roms/48.rom'],
  Spectrum128: ['roms/128-0.rom', 'roms/128-1.rom', 'crates/ay/src'],
  Plus2: ['roms/plus2-0.rom', 'roms/plus2-1.rom', 'crates/ay/src'],
  Plus2A: ['roms/plus3-0.rom', 'roms/plus3-1.rom', 'roms/plus3-2.rom', 'roms/plus3-3.rom', 'crates/ay/src'],
  Plus3: ['roms/plus3-0.rom', 'roms/plus3-1.rom', 'roms/plus3-2.rom', 'roms/plus3-3.rom', 'crates/ay/src', 'crates/spectrum/src/fdc.rs'],
  Pentagon: ['roms/128-0.rom', 'roms/128-1.rom', 'crates/ay/src'],
};

const ALL_SNAPSHOT_CLAIMS = [
  'crates/snapshot/src/lib.rs',
  'crates/snapshot/src/sna.rs',
  'crates/snapshot/src/z80.rs',
  'crates/snapshot/src/z80',
  'crates/snapshot/src/szx.rs',
  'crates/snapshot/src/szx',
  'crates/snapshot/src/rle.rs',
  'crates/spectrum/src/snap.rs',
];

// --- Rust lexer helpers (comments and string literals) --------------------------------------------------------------

/** Scans Rust source into two parallel views:
 * - `withStrings`: comments replaced by spaces, string/char literals kept.
 * - `codeOnly`: comments replaced by spaces, string literal contents stripped to `""` (raw strings too).
 * - `strings`: array of decoded/raw string literal bodies found in the source.
 */
function lexRust(source) {
  let withStrings = '';
  let codeOnly = '';
  const strings = [];
  const n = source.length;
  let i = 0;

  while (i < n) {
    const c = source[i];
    const next = source[i + 1];

    // Line comment
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        withStrings += ' ';
        codeOnly += ' ';
        i++;
      }
      continue;
    }

    // Nested block comment
    if (c === '/' && next === '*') {
      let depth = 1;
      withStrings += '  ';
      codeOnly += '  ';
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth++;
          withStrings += '  ';
          codeOnly += '  ';
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          withStrings += '  ';
          codeOnly += '  ';
          i += 2;
        } else {
          const ch = source[i] === '\n' ? '\n' : ' ';
          withStrings += ch;
          codeOnly += ch;
          i++;
        }
      }
      continue;
    }

    // Raw string: r#"..."#, br#"..."#
    const rawMatch = (c === 'r' && (next === '"' || next === '#')) || (c === 'b' && next === 'r' && (source[i + 2] === '"' || source[i + 2] === '#'));
    if (rawMatch) {
      const start = i;
      i += c === 'b' ? 2 : 1;
      let hashes = 0;
      while (i < n && source[i] === '#') {
        hashes++;
        i++;
      }
      if (source[i] === '"') {
        i++;
        const bodyStart = i;
        const close = `"${'#'.repeat(hashes)}`;
        const end = source.indexOf(close, i);
        if (end !== -1) {
          const body = source.slice(bodyStart, end);
          strings.push(body);
          const full = source.slice(start, end + close.length);
          withStrings += full;
          codeOnly += full.replace(/[^\n]/g, ' ');
          i = end + close.length;
          continue;
        }
      }
      i = start;
    }

    // Normal or byte string literal: "...", b"..."
    if (c === '"' || (c === 'b' && next === '"')) {
      const start = i;
      i += c === 'b' ? 2 : 1;
      const bodyStart = i;
      while (i < n && source[i] !== '"') {
        if (source[i] === '\\' && i + 1 < n) i += 2;
        else i++;
      }
      const body = source.slice(bodyStart, i);
      if (i < n) i++;
      const full = source.slice(start, i);
      strings.push(body);
      withStrings += full;
      codeOnly += full.replace(/[^\n]/g, ' ');
      continue;
    }

    // Char literal (avoid confusing lifetimes like `'static` or `'a`)
    if (c === "'" && i + 1 < n) {
      if (source[i + 1] === '\\') {
        let j = i + 2;
        while (j < n && source[j] !== "'" && j - i < 12) j++;
        if (j < n && source[j] === "'") {
          const lit = source.slice(i, j + 1);
          withStrings += lit;
          codeOnly += lit.replace(/[^\n]/g, ' ');
          i = j + 1;
          continue;
        }
      } else if (i + 2 < n && source[i + 2] === "'") {
        const lit = source.slice(i, i + 3);
        withStrings += lit;
        codeOnly += lit.replace(/[^\n]/g, ' ');
        i += 3;
        continue;
      }
    }

    withStrings += c;
    codeOnly += c;
    i++;
  }
  return { withStrings, codeOnly, strings };
}

function normalizeWs(s) {
  return s.replace(/\s+/g, ' ').trim();
}

/** Splits comment-stripped Rust source into top-level chunks ending at `;` or closing `}` at brace depth 0. */
function splitTopLevelItems(source) {
  const { withStrings, codeOnly } = lexRust(source);
  const chunks = [];
  let start = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let pendingAttrs = [];

  const flush = (end) => {
    const rawWith = withStrings.slice(start, end);
    const rawCode = codeOnly.slice(start, end);
    if (rawWith.trim()) {
      const trimmedWith = rawWith.trim();
      const trimmedCode = rawCode.trim();
      if (/^#\[(?!\[)/.test(trimmedCode) && !/[;{}]/.test(trimmedCode.slice(trimmedCode.indexOf(']') + 1))) {
        pendingAttrs.push({ withStrings: trimmedWith, codeOnly: trimmedCode });
      } else {
        const prefixWith = pendingAttrs.map((a) => a.withStrings).join('\n');
        const prefixCode = pendingAttrs.map((a) => a.codeOnly).join('\n');
        pendingAttrs = [];
        chunks.push({
          withStrings: prefixWith ? `${prefixWith}\n${trimmedWith}` : trimmedWith,
          codeOnly: prefixCode ? `${prefixCode}\n${trimmedCode}` : trimmedCode,
        });
      }
    }
    start = end;
  };

  for (let i = 0; i < codeOnly.length; i++) {
    const ch = codeOnly[i];
    if (ch === '{') brace++;
    else if (ch === '}') {
      brace--;
      if (brace === 0 && paren === 0 && bracket === 0) {
        let end = i + 1;
        while (end < codeOnly.length && codeOnly[end] === ' ') end++;
        if (codeOnly[end] === ';') end++;
        flush(end);
        i = end - 1;
      }
    } else if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') {
      bracket--;
      if (brace === 0 && paren === 0 && bracket === 0) {
        // Standalone inner `#![...];` or outer `#[...]` attribute.
        const seg = codeOnly.slice(start, i + 1).trim();
        if (/^#\[/.test(seg) || /^#!\[/.test(seg)) {
          let end = i + 1;
          while (end < codeOnly.length && codeOnly[end] === ' ') end++;
          if (codeOnly[end] === ';') end++;
          flush(end);
          i = end - 1;
        }
      }
    } else if (ch === ';' && brace === 0 && paren === 0 && bracket === 0) {
      flush(i + 1);
    }
  }
  flush(codeOnly.length);
  if (pendingAttrs.length) {
    chunks.push({
      withStrings: pendingAttrs.map((a) => a.withStrings).join('\n'),
      codeOnly: pendingAttrs.map((a) => a.codeOnly).join('\n'),
    });
  }
  return chunks;
}

const idents = (code) => new Set(code.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? []);

// --- parts.rs parsing and claim derivation --------------------------------------------------------------------------

/** Parses crates/cli/tests/corpus/parts.rs into preamble, named items, and the ALL parts list. */
export function parseCorpusParts(source) {
  const chunks = splitTopLevelItems(source);
  const preamble = [];
  const items = new Map();
  let allChunk = null;

  for (const chunk of chunks) {
    // Strip leading outer attributes to inspect the declaration header.
    const declCode = chunk.codeOnly.replace(/^(?:#\[[^\]]*\]\s*)*/s, '');
    const allMatch = /^pub\s+static\s+ALL\b/.test(declCode);
    if (allMatch) {
      if (allChunk) return { error: 'parts.rs defines ALL more than once' };
      allChunk = chunk;
      continue;
    }
    const m = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)?(?:fn|const|static|struct|enum|type)\s+(\w+)/.exec(declCode);
    if (!m) {
      preamble.push(normalizeWs(chunk.withStrings));
      continue;
    }
    const name = m[1];
    if (items.has(name)) return { error: `parts.rs defines ${name} more than once` };
    const { strings } = lexRust(chunk.withStrings);
    items.set(name, {
      name,
      normalized: normalizeWs(chunk.withStrings),
      code: chunk.codeOnly,
      refs: idents(chunk.codeOnly),
      strings,
    });
  }

  if (!allChunk) return { error: 'parts.rs has no pub static ALL' };
  const expectedCount = (allChunk.codeOnly.match(/\bPart\s*\{/g) ?? []).length;
  const parts = [];
  const entryRe = /Part\s*\{\s*name:\s*"([^"]+)"\s*,\s*run:\s*(\w+)\s*,?\s*\}/g;
  for (const m of allChunk.withStrings.matchAll(entryRe)) {
    parts.push({ part: m[1], run: m[2] });
  }
  if (!parts.length || parts.length !== expectedCount) {
    return { error: `parts.rs ALL has ${expectedCount} Part entries, parsed ${parts.length}` };
  }
  for (const p of parts) {
    if (!items.has(p.run)) return { error: `parts.rs part ${p.part} calls unknown item ${p.run}` };
  }
  return { preamble: preamble.join('\n'), items, parts };
}

function reachableItems(items, start) {
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length) {
    const cur = items.get(stack.pop());
    if (!cur) continue;
    for (const tok of cur.refs) {
      if (items.has(tok) && !seen.has(tok)) {
        seen.add(tok);
        stack.push(tok);
      }
    }
  }
  return [...seen].map((n) => items.get(n));
}

function parseFixtureNames(text) {
  return new Set(
    text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => l.split(/\s+/)[0]),
  );
}

/** Derives all corpus parts and their claims directly from parts.rs and fixtures.txt. */
export function buildParts(partsSource, fixturesText) {
  const parsed = parseCorpusParts(partsSource);
  if (parsed.error) return { error: parsed.error };
  const fixtureNames = parseFixtureNames(fixturesText);
  const parts = parsed.parts.map(({ part, run }) => {
    const reached = reachableItems(parsed.items, run);
    const code = reached.map((i) => i.code).join('\n');
    const strings = reached.flatMap((i) => i.strings);

    const claims = new Set();
    const fixtures = new Set();
    for (const s of strings) {
      if (fixtureNames.has(s)) {
        fixtures.add(s);
      } else if (s === 'ref-nec-contention-{t}.gif') {
        for (const f of fixtureNames) {
          if (/^ref-nec-contention-\d+\.gif$/.test(f)) fixtures.add(f);
        }
      }
    }

    const models = new Set([...code.matchAll(/\bModel::(\w+)/g)].map((m) => m[1]));
    const usesSnapApi = /\bsnapshot::(?!load_scr\b)|\.\s*snapshot\s*\(/.test(code);
    // snapshot_round_trips restores arbitrary snapshot files across all Spectrum models (48K, 128K, +2, +3, Pentagon).
    if (usesSnapApi) {
      for (const m of Object.keys(MODEL_CLAIMS)) models.add(m);
      for (const c of ALL_SNAPSHOT_CLAIMS) claims.add(c);
    }
    for (const m of models) {
      for (const c of MODEL_CLAIMS[m] ?? []) claims.add(c);
    }

    for (const f of fixtures) {
      if (f.endsWith('.tap')) claims.add('crates/tape/src/tap.rs');
      if (f.endsWith('.tzx')) claims.add('crates/tape/src/tzx.rs');
      if (f.endsWith('.csw')) claims.add(TAPE_CSW);
      if (f.endsWith('.pzx')) claims.add(TAPE_PZX);
      if (f.endsWith('.sna')) {
        claims.add('crates/snapshot/src/sna.rs');
        claims.add('crates/snapshot/src/lib.rs');
        claims.add('crates/spectrum/src/snap.rs');
      }
      if (f.endsWith('.z80') || f.endsWith('.slt')) {
        claims.add('crates/snapshot/src/z80.rs');
        claims.add('crates/snapshot/src/z80');
        claims.add('crates/snapshot/src/rle.rs');
        claims.add('crates/snapshot/src/lib.rs');
        claims.add('crates/spectrum/src/snap.rs');
      }
      if (f.endsWith('.szx')) {
        claims.add('crates/snapshot/src/szx.rs');
        claims.add('crates/snapshot/src/szx');
        claims.add('crates/snapshot/src/lib.rs');
        claims.add('crates/spectrum/src/snap.rs');
      }
    }
    if (/\bscr_cells\s*\(/.test(code)) {
      claims.add('crates/snapshot/src/scr.rs');
      claims.add('crates/snapshot/src/lib.rs');
    }
    if (/\b(?:reference|frame_vs|paper_cells_vs)\s*\(|\bimage::/.test(code)) {
      claims.add('crates/cli/src/image.rs');
    }
    if (/\b(?:save_state|load_state)\s*\(/.test(code)) {
      claims.add('crates/spectrum/src/state.rs');
    }
    if (RUNNER.includes(part)) {
      claims.add('web/tests/corpus/run.mjs');
    }

    const usesLoad = /\b(?:session|session_sound)\s*\(|\.\s*load\s*\(/.test(code);
    const usesTap = [...fixtures].some((f) => f.endsWith('.tap'));
    const usesTzx = [...fixtures].some((f) => f.endsWith('.tzx'));
    const usesCsw = [...fixtures].some((f) => f.endsWith('.csw'));
    const usesPzx = [...fixtures].some((f) => f.endsWith('.pzx'));
    const usesTape = usesTap || usesTzx || usesCsw || usesPzx;
    const usesTapeBlocks = /\btape_blocks\s*\(/.test(code);
    return {
      part,
      run,
      claims: [...claims],
      fixtures: [...fixtures],
      usesLoad,
      usesTap,
      usesTzx,
      usesCsw,
      usesPzx,
      usesTape,
      usesTapeBlocks,
    };
  });
  return { parsed, parts };
}

// --- Cargo.toml / Cargo.lock narrowing (same model as web/tests/wasm/run.mjs, scoped to zx-cli) ---------------------

function packages(lock) {
  return lock
    .split(/^\[\[package\]\]$/m)
    .slice(1)
    .map((block) => ({
      name: /^name = "([^"]+)"$/m.exec(block)?.[1],
      deps: [...(/^dependencies = \[([^\]]*)\]/m.exec(block)?.[1] ?? '').matchAll(/"([^" ]+)/g)].map((m) => m[1]),
    }))
    .filter((p) => p.name);
}

function madeOf(...locks) {
  const deps = new Map();
  for (const p of locks.flatMap(packages)) deps.set(p.name, [...(deps.get(p.name) ?? []), ...p.deps]);
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const d of deps.get(name) ?? []) walk(d);
  };
  walk('zx-cli');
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

/** The parts a change from `before` to `after` of Cargo.toml reaches: corpus builds with --release -p zx-cli. */
export function manifestReaches(before, after, made, named, allPartNames) {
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
        if (!names.length || names.some((n) => made.has(n))) return { all: `whose member ${dir} zx-cli may be made of` };
      }
      continue;
    }
    const dependency = /^workspace\.dependencies\."?([\w-]+)/.exec(key)?.[1];
    if (dependency) {
      const names = [dependency, ...[old, now].flatMap((v) => /\bpackage\s*=\s*"([^"]+)"/.exec(v ?? '')?.[1] ?? [])];
      if (names.some((n) => made.has(n))) return { all: `whose ${dependency} zx-cli is made of` };
      continue;
    }
    const [, profile, only] = /^profile\.([\w-]+)\.(?:package\."?([\w-]+))?/.exec(key) ?? [];
    if (!profile) return { all: `whose ${key} all parts stand on` };
    if (profile !== 'release') continue;
    if (only && !made.has(only)) continue;
    for (const name of allPartNames) reached.add(name);
  }
  return { parts: [...reached] };
}

// --- crates/unzip/src/lib.rs narrowing ------------------------------------------------------------------------------

const IS_ZIP_ALLOWED = new Set(['pub', 'fn', 'is_zip', 'data', 'u8', 'bool', 'len', 'matches', 'le32', 'Some', 'LOCAL_HEADER', 'END_OF_CENTRAL_DIRECTORY']);
const LE32_ALLOWED = new Set(['fn', 'le32', 'data', 'u8', 'at', 'usize', 'Option', 'u32', 'Some', 'from_le_bytes', 'get', 'checked_add', 'try_into', 'ok']);

function unzipSurface(source) {
  const chunks = splitTopLevelItems(source);
  const keep = [];
  let sawIsZip = false;
  let sawLe32 = false;
  let sawLocal = false;
  let sawEocd = false;

  for (const chunk of chunks) {
    const declCode = chunk.codeOnly.replace(/^(?:#\[[^\]]*\]\s*)*/s, '');
    if (/^(?:#!\[|pub\s+use\b|use\b|mod\b)/.test(declCode)) {
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^const\s+LOCAL_HEADER\b/.test(declCode)) {
      sawLocal = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^const\s+END_OF_CENTRAL_DIRECTORY\b/.test(declCode)) {
      sawEocd = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^pub\s+fn\s+is_zip\b/.test(declCode)) {
      sawIsZip = true;
      const bad = [...idents(chunk.codeOnly)].filter((t) => !IS_ZIP_ALLOWED.has(t));
      if (bad.length) return { error: `is_zip references ${bad.join(', ')}` };
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^fn\s+le32\b/.test(declCode)) {
      sawLe32 = true;
      const bad = [...idents(chunk.codeOnly)].filter((t) => !LE32_ALLOWED.has(t));
      if (bad.length) return { error: `le32 references ${bad.join(', ')}` };
      keep.push(normalizeWs(chunk.withStrings));
    }
  }
  if (!sawIsZip || !sawLe32 || !sawLocal || !sawEocd) {
    return { error: 'missing is_zip, le32, LOCAL_HEADER, or END_OF_CENTRAL_DIRECTORY' };
  }
  return { text: keep.join('\n') };
}

/** The parts a change to crates/unzip/src/lib.rs reaches: corpus has no zip fixtures, so only is_zip/imports matter. */
export function unzipReaches(before, after, loadPartNames) {
  const [a, b] = [unzipSurface(before), unzipSurface(after)];
  if (a.error || b.error) return { all: `${UNZIP_LIB}, ${a.error ?? b.error}` };
  if (a.text === b.text) return { parts: [] };
  return { parts: [...loadPartNames] };
}

// --- crates/tape/src/{describe,text,csw,pzx}.rs narrowing (#73) -----------------------------------------------------

// Each tape module is split into comment-free top-level items (and methods inside inherent `impl Type { ... }` blocks)
// and mapped to the part groups that actually execute them; any unknown item, preamble change, or unreadable base falls
// back to all parts.
const TAPE_UNITS = {
  [TAPE_DESCRIBE]: {
    'struct Header': ['tape'],
    'impl Header::parse': ['tape'],
    'impl Block::header': ['tape'],
    'impl Header::describe': ['tapeBlocks'],
    'fn content': ['tapeBlocks'],
    'fn seconds': ['tapeBlocks'],
    'fn list': ['tapeBlocks'],
    'impl HardwareInfo::name': ['tapeBlocks'],
    'impl HardwareInfo::relation': ['tapeBlocks'],
    'impl Block::describe': ['tapeBlocks'],
    'const COMPUTERS': ['tapeBlocks'],
    'const STORAGE': ['tapeBlocks'],
    'const MEMORY': ['tapeBlocks'],
    'const SOUND': ['tapeBlocks'],
    'const JOYSTICKS': ['tapeBlocks'],
    'const MICE': ['tapeBlocks'],
    'const CONTROLLERS': ['tapeBlocks'],
    'const SERIAL': ['tapeBlocks'],
    'const PARALLEL': ['tapeBlocks'],
    'const PRINTERS': ['tapeBlocks'],
    'const MODEMS': ['tapeBlocks'],
    'const DIGITIZERS': ['tapeBlocks'],
    'const NETWORK': ['tapeBlocks'],
    'const KEYPADS': ['tapeBlocks'],
    'const CONVERTERS': ['tapeBlocks'],
    'const EPROM': ['tapeBlocks'],
    'const GRAPHICS': ['tapeBlocks'],
    'const KINDS': ['tapeBlocks'],
    'fn archive_field': [],
    'impl Block::kind': [],
    'impl Tape::info': [],
  },
  [TAPE_TEXT]: {
    'fn latin1': ['tzx'],
    'const TOKENS': ['tape'],
    'const GRAPHICS': ['tape'],
    'fn spectrum': ['tape'],
    'test:tests': [],
  },
  [TAPE_CSW]: {
    'const SIGNATURE': ['tap', 'csw'],
    'const INFLATE_LIMIT': ['tzx', 'csw'],
    'fn decode': ['tzx', 'csw'],
    'fn parse': ['csw'],
    'fn encode_rle': [],
  },
  [TAPE_PZX]: {
    'const SIGNATURE': ['tap', 'pzx'],
    'fn parse': ['pzx'],
    'fn name': ['pzx'],
    'fn header': ['pzx'],
    'fn pulses': ['pzx'],
    'fn data': ['pzx'],
  },
};

function splitAttrHeader(chunk) {
  const m = /^((?:#\[[^\]]*\]\s*)*)(.*)$/s.exec(chunk.codeOnly);
  return { attrs: normalizeWs(m?.[1] ?? ''), declCode: m?.[2] ?? chunk.codeOnly };
}

function parseRustUnits(source) {
  const chunks = splitTopLevelItems(source);
  const preamble = [];
  const units = new Map();
  const put = (key, text) => {
    if (units.has(key)) return `defines ${key} more than once`;
    units.set(key, text);
    return null;
  };

  for (const chunk of chunks) {
    const { attrs, declCode } = splitAttrHeader(chunk);
    if (/^(?:#!\[|pub\s+use\b|use\b)/.test(declCode)) {
      preamble.push(normalizeWs(chunk.withStrings));
      continue;
    }
    const modMatch = /^mod\s+(\w+)\b/.exec(declCode);
    if (modMatch) {
      if (/^#\[\s*cfg\s*\(\s*test\s*\)\s*\]$/.test(attrs)) {
        const err = put(`test:${modMatch[1]}`, normalizeWs(chunk.withStrings));
        if (err) return { error: err };
        continue;
      }
      return { error: `has non-test module ${modMatch[1]}` };
    }
    const implMatch = /^impl\s+(\w+)\s*\{/.exec(declCode);
    if (implMatch) {
      const typeName = implMatch[1];
      const openAt = chunk.codeOnly.indexOf('{');
      const closeAt = chunk.codeOnly.lastIndexOf('}');
      if (openAt === -1 || closeAt <= openAt) return { error: `has malformed impl ${typeName}` };
      const bodyWith = chunk.withStrings.slice(openAt + 1, closeAt);
      for (const inner of splitTopLevelItems(bodyWith)) {
        const innerDecl = splitAttrHeader(inner).declCode;
        const fnMatch = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)?fn\s+(\w+)/.exec(innerDecl);
        if (!fnMatch) return { error: `has unexpected item in impl ${typeName}` };
        const err = put(`impl ${typeName}::${fnMatch[1]}`, normalizeWs(inner.withStrings));
        if (err) return { error: err };
      }
      continue;
    }
    const itemMatch = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)?(fn|const|static|struct|enum|type)\s+(\w+)/.exec(declCode);
    if (!itemMatch) return { error: `has unrecognized top-level item` };
    const err = put(`${itemMatch[1]} ${itemMatch[2]}`, normalizeWs(chunk.withStrings));
    if (err) return { error: err };
  }
  return { preamble: preamble.join('\n'), units };
}

/** The parts a change to one of crates/tape/src/{describe,text,csw,pzx}.rs reaches. */
export function tapeFileReaches(file, before, after, parts) {
  const table = TAPE_UNITS[file];
  if (!table) return { all: `${file}, which has no unit map` };
  const [a, b] = [parseRustUnits(before), parseRustUnits(after)];
  if (a.error || b.error) return { all: `${file}, ${a.error ?? b.error}` };
  if (a.preamble !== b.preamble) return { all: `${file}, whose top-level imports or declarations changed` };

  const groups = {
    tap: parts.filter((p) => p.usesTap).map((p) => p.part),
    tzx: parts.filter((p) => p.usesTzx).map((p) => p.part),
    csw: parts.filter((p) => p.usesCsw).map((p) => p.part),
    pzx: parts.filter((p) => p.usesPzx).map((p) => p.part),
    tape: parts.filter((p) => p.usesTape).map((p) => p.part),
    tapeBlocks: parts.filter((p) => p.usesTapeBlocks).map((p) => p.part),
  };
  const reached = new Set();
  const changedUnits = [];
  for (const key of new Set([...a.units.keys(), ...b.units.keys()])) {
    if (a.units.get(key) === b.units.get(key)) continue;
    const targets = table[key];
    if (!targets) return { all: `${file}, whose ${key} changed` };
    changedUnits.push(key);
    for (const g of targets) {
      for (const name of groups[g]) reached.add(name);
    }
  }
  return { parts: [...reached], changed: changedUnits };
}

// --- fixtures.txt narrowing -----------------------------------------------------------------------------------------

function fixtureLines(text) {
  const map = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const name = line.split(/\s+/)[0];
    map.set(name, line);
  }
  return map;
}

/** The parts a change to fixtures.txt reaches: only parts referencing added, removed, or edited fixture lines. */
export function fixturesReaches(before, after, parts) {
  const [a, b] = [fixtureLines(before), fixtureLines(after)];
  const changed = new Set([...a.keys(), ...b.keys()].filter((name) => a.get(name) !== b.get(name)));
  const reached = parts.filter((p) => p.fixtures.some((f) => changed.has(f))).map((p) => p.part);
  return { parts: reached, changed: [...changed] };
}

// --- parts.rs diff narrowing ----------------------------------------------------------------------------------------

/** The parts a change to crates/cli/tests/corpus/parts.rs reaches: only parts transitively reaching changed items. */
export function partsReaches(before, after, parts) {
  const [a, b] = [parseCorpusParts(before), parseCorpusParts(after)];
  if (a.error || b.error) return { all: `${PARTS_RS}, ${a.error ?? b.error}` };
  if (a.preamble !== b.preamble) return { all: `${PARTS_RS}, whose top-level imports or declarations changed` };

  const changedItems = new Set();
  for (const name of new Set([...a.items.keys(), ...b.items.keys()])) {
    if (a.items.get(name)?.normalized !== b.items.get(name)?.normalized) changedItems.add(name);
  }
  const beforeEntries = new Map(a.parts.map((p) => [p.part, p.run]));
  const reached = [];
  for (const entry of b.parts) {
    if (beforeEntries.get(entry.part) !== entry.run) {
      reached.push(entry.part);
      continue;
    }
    const deps = reachableItems(b.items, entry.run);
    if (deps.some((item) => changedItems.has(item.name))) reached.push(entry.part);
  }
  const valid = new Set(parts.map((p) => p.part));
  return { parts: reached.filter((p) => valid.has(p)) };
}

// --- Choosing -------------------------------------------------------------------------------------------------------

/** The parts `changed` runs and why: all for nothing changed, shared files, unclaimed files, or unreadable bases. */
export function choose(changed, parts, read) {
  if (!changed.length) return { chosen: parts, because: 'all of it' };
  const all = (why) => ({ chosen: parts, because: `every part, for ${why}` });
  const allNames = parts.map((p) => p.part);
  const loadNames = parts.filter((p) => p.usesLoad).map((p) => p.part);
  const chosenBy = new Set();
  const why = [];

  for (const file of changed) {
    if (file === 'Cargo.toml') {
      const [before, after] = read(file);
      const locks = read('Cargo.lock').filter((lock) => lock !== null);
      if (before === null || after === null || !locks.length) return all('Cargo.toml, as it was cannot be read');
      const named = (dir) => read(`${dir}/Cargo.toml`).flatMap((toml) => /^name = "([^"]+)"$/m.exec(toml ?? '')?.[1] ?? []);
      const reached = manifestReaches(before, after, madeOf(...locks), named, allNames);
      if (reached.all) return all(`Cargo.toml, ${reached.all}`);
      for (const name of reached.parts) chosenBy.add(name);
      why.push(`Cargo.toml (${reached.parts.length ? `${reached.parts.length} parts` : 'nothing zx-cli builds with'})`);
    } else if (file === UNZIP_LIB) {
      const [before, after] = read(file);
      if (before === null || after === null) return all(`${UNZIP_LIB}, as it was cannot be read`);
      const reached = unzipReaches(before, after, loadNames);
      if (reached.all) return all(reached.all);
      for (const name of reached.parts) chosenBy.add(name);
      why.push(`${UNZIP_LIB} (${reached.parts.length ? `${reached.parts.length} parts` : 'outside is_zip'})`);
    } else if (TAPE_UNITS[file]) {
      const [before, after] = read(file);
      if (before === null || after === null) return all(`${file}, as it was cannot be read`);
      const reached = tapeFileReaches(file, before, after, parts);
      if (reached.all) return all(reached.all);
      for (const name of reached.parts) chosenBy.add(name);
      why.push(`${file} (${reached.parts.length ? `${reached.parts.length} of ${parts.length} parts` : 'unused by corpus'})`);
    } else if (COMPILED_ONLY.includes(file)) {
      const [before, after] = read(file);
      if (before === null || after === null) return all(`${file}, as it was cannot be read`);
      why.push(`${file} (compiled only; not executed by corpus)`);
    } else if (file === FIXTURES_TXT) {
      const [before, after] = read(file);
      if (before === null || after === null) return all(`${FIXTURES_TXT}, as it was cannot be read`);
      const reached = fixturesReaches(before, after, parts);
      for (const name of reached.parts) chosenBy.add(name);
      why.push(`${FIXTURES_TXT} (${reached.parts.length} of ${parts.length} parts)`);
    } else if (file === PARTS_RS) {
      const [before, after] = read(file);
      if (before === null || after === null) return all(`${PARTS_RS}, as it was cannot be read`);
      const reached = partsReaches(before, after, parts);
      if (reached.all) return all(reached.all);
      for (const name of reached.parts) chosenBy.add(name);
      why.push(`${PARTS_RS} (${reached.parts.length} of ${parts.length} parts)`);
    } else if (covered(SHARED, file)) {
      return all(`${file}, which they all stand on`);
    } else {
      const claiming = parts.filter((p) => covered(p.claims, file));
      if (!claiming.length) return all(`${file}, which no part claims`);
      for (const { part } of claiming) chosenBy.add(part);
      why.push(file);
    }
  }
  const chosen = parts.filter((p) => chosenBy.has(p.part));
  return { chosen, because: `${chosen.length} of ${parts.length} parts, for ${why.join(', ')}` };
}

// --- The run --------------------------------------------------------------------------------------------------------

const report = (line) => process.env.NERD_REPORT && appendFileSync(process.env.NERD_REPORT, `${JSON.stringify(line)}\n`);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const filters = args.filter((a) => !a.startsWith('-'));
  const reportPath = process.env.NERD_REPORT;
  if (reportPath) writeFileSync(reportPath, '');

  const partsSource = readFileSync(join(repository, PARTS_RS), 'utf8');
  const fixturesText = readFileSync(join(repository, FIXTURES_TXT), 'utf8');
  const built = buildParts(partsSource, fixturesText);
  if (built.error) {
    // If parts.rs itself changed, let Cargo report Rust syntax errors instead of masking them.
    const whole = process.env.NERD_AGAIN === '1' || (process.env.NERD_WHY && process.env.NERD_WHY !== 'changed');
    const told = whole ? [] : (process.env.NERD_CHANGED ?? '').split('\n').filter(Boolean);
    if (!told.includes(PARTS_RS)) {
      console.error(`corpus runs more than a change touches:\n  ${built.error}`);
      report({ part: 'granular', seconds: 0, outcome: 'failed', said: built.error });
      process.exit(1);
    }
    const cargoArgs = ['test', '--release', '-q', '-p', 'zx-cli', '--test', 'corpus', ...(args.length ? ['--', ...args] : [])];
    const r = spawnSync('cargo', cargoArgs, { cwd: repository, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: 'target/machine' } });
    process.exit(r.status ?? 1);
  }

  const { parts } = built;
  const whole = process.env.NERD_AGAIN === '1' || (process.env.NERD_WHY && process.env.NERD_WHY !== 'changed') || filters.length > 0;
  const told = whole ? [] : (process.env.NERD_CHANGED ?? '').split('\n').filter(Boolean);

  // Hold corpus granular before building anything (crux#168).
  const wrong = coarse([...claimable(covers('corpus')), ...told.filter((f) => existsSync(join(repository, f)))], {
    shared: SHARED,
    read: READ,
    parts,
    most: MOST,
  });
  if (wrong.length) {
    console.error(`corpus runs more than a change touches:\n${wrong.map((l) => `  ${l}`).join('\n')}`);
    report({ part: 'granular', seconds: 0, outcome: 'failed', said: wrong.join('; ') });
    process.exit(1);
  }

  // Explicit CLI filters (e.g. `nerd test corpus saboteur`) pass straight through to Cargo's harness.
  if (filters.length > 0) {
    const cargoArgs = ['test', '--release', '-q', '-p', 'zx-cli', '--test', 'corpus', '--', ...args];
    const r = spawnSync('cargo', cargoArgs, { cwd: repository, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: 'target/machine' } });
    process.exit(r.status ?? 1);
  }

  const base = process.env.NERD_BASE;
  const read = (file) => [
    base ? was(base, file) : null,
    existsSync(join(repository, file)) ? readFileSync(join(repository, file), 'utf8') : null,
  ];
  const { chosen, because } = choose(told, parts, read);
  console.log(`corpus: ${because}`);

  const runs = new Set(chosen.map((p) => p.part));
  for (const { part } of parts) {
    if (!runs.has(part)) report({ part: `corpus › ${part}`, seconds: 0, outcome: 'skipped' });
  }
  if (!chosen.length) process.exit(0);

  const env = { ...process.env, CARGO_TARGET_DIR: 'target/machine' };
  if (chosen.length < parts.length) env.CORPUS_PARTS = chosen.map((p) => p.part).join('\n');
  else delete env.CORPUS_PARTS;

  const cargoArgs = ['test', '--release', '-q', '-p', 'zx-cli', '--test', 'corpus', ...(args.length ? ['--', ...args] : [])];
  const r = spawnSync('cargo', cargoArgs, { cwd: repository, stdio: 'inherit', env });
  let ok = r.status === 0;

  if (ok && reportPath) {
    const lines = readFileSync(reportPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const ran = new Set(lines.filter((l) => l.outcome !== 'skipped' || l.said).map((l) => l.part));
    const missing = chosen.map((p) => p.part).filter((name) => !ran.has(`corpus › ${name}`));
    if (missing.length) {
      console.error(`corpus: binary ran none of ${missing.join('; ')}`);
      report({ part: 'granular', seconds: 0, outcome: 'failed', said: `binary ran none of ${missing.join('; ')}` });
      ok = false;
    }
  }
  process.exit(ok ? 0 : 1);
}
