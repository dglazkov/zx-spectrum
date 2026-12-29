// The page in Chrome, running the real machine (the WebAssembly build of crates/spectrum, built first by
// scripts/build-wasm.sh): it becomes ready, switches on to the ROM's copyright, takes keys from the drawn keyboard,
// the PC's keyboard and a touch pad, loads tapes (LOAD "" typed, the 128's Tape Loader chosen when its menu shows)
// and snapshots, loads Saboteur from the library to its £100 REWARD screen flat out, opens a game from a link, keeps
// save slots, rewinds, records a SAVE as a TAP, stops at a breakpoint, remembers its settings, sounds, and fits a
// phone. The network is answered from recordings (the ZXInfo API's own answers; Saboteur's tape, manual and inlay from
// the fixture cache, scripts/fixture, or tapes the test makes). Time is the page's own clock (Playwright's page.clock),
// moved on by the test: frames are counted, not waited for. One whose fixture cannot be had says it was skipped.
//
// Every part has a page of its own, and opens it itself (harness.mjs's open), as each asks for another machine.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import { atBase, coversIn } from '../../../crux/chrome/choose.ts';
import { vite } from '../../../crux/chrome/harness.ts';
import { recordings, root, startStandIns } from '../harness.mjs';

const serve = vite(createServer, { root });
const repo = join(root, '..');

// web-page's covers, as nerd.toml has them (#53).
const covers = coversIn(readFileSync(join(repo, 'nerd.toml'), 'utf8'), 'web-page');
if (!covers) throw new Error('nerd.toml has no covers for web-page');

// What the page builds and runs on, by Cargo package name.
// - zx-wasm (built with profile.release via crux/wasm) runs in every part: shared.
// - wasm (crux's build tool, built with profile.dev) builds zx.wasm; its changes stand for crux/wasm/Cargo.toml,
//   claimed by four representative parts (48K copyright boot, 128K tape load, Saboteur's real load, rewind/memory growth).
// - app and the server's crux crates (built with profile.dev by web/app.mjs) are claimed by the parts that reach them.
const RUNS_ON = ['app', 'server', 'telemetry', 'widget', 'load', 'usage'];
const BUILD_TOOL = 'wasm';
const WASM_MODULE = 'zx-wasm';
const SERVER_BIN = 'app';
const LOAD_CALLER = 'crates/spectrum/src/load.rs';

const baseAtRepo = atBase(repo, process.env.NERD_BASE);
const readAt = (base, file) => (base ? baseAtRepo?.(file) ?? null : existsSync(join(repo, file)) ? readFileSync(join(repo, file), 'utf8') : null);
const membersIn = (toml) => [...(toml?.match(/^members = \[([^\]]*)\]/m)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map(([, dir]) => dir);
const packageName = (toml) => toml?.match(/^name = "([^"]+)"/m)?.[1];

/** Workspace member directory by package name, read from Cargo.toml at both revisions where available. */
function membersByName(read = readAt) {
  const dirs = new Set([...membersIn(read(true, 'Cargo.toml')), ...membersIn(read(false, 'Cargo.toml'))]);
  const map = {};
  for (const dir of dirs) {
    for (const fromBase of [false, true]) {
      const name = packageName(read(fromBase, `${dir}/Cargo.toml`));
      if (name && !map[name]) map[name] = dir;
    }
  }
  return map;
}

/** Cargo.lock's packages, by `name version`: each entry's text, and the packages it depends on, as the lock names them. */
function lockOf(text) {
  const packages = new Map();
  for (const entry of (text ?? '').split(/^\[\[package\]\]$/m).slice(1)) {
    const name = entry.match(/^name = "([^"]+)"/m)?.[1];
    const version = entry.match(/^version = "([^"]+)"/m)?.[1];
    if (!name) continue;
    const deps = [...(entry.match(/^dependencies = \[([^\]]*)\]/m)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map(([, dep]) => dep.split(' ').slice(0, 2));
    packages.set(`${name} ${version}`, { name, entry: entry.trim(), deps });
  }
  return packages;
}

/** The packages each named root builds on (itself included), by `name version`. */
function reachOf(packages, roots) {
  const key = ([name, version]) => (version ? `${name} ${version}` : [...packages.keys()].find((k) => k.split(' ')[0] === name));
  const reach = {};
  for (const name of roots) {
    const seen = new Set();
    const go = (k) => {
      if (!k || seen.has(k) || !packages.has(k)) return;
      seen.add(k);
      for (const dep of packages.get(k).deps) go(key(dep));
    };
    go(key([name]));
    reach[name] = seen;
  }
  return reach;
}

/** Package names (ignoring versions) reachable from `root` across all given Cargo.lock texts. */
function namesReached(locks, rootName) {
  const names = new Set();
  for (const text of locks) {
    const pkgs = lockOf(text);
    const reach = reachOf(pkgs, [rootName])[rootName];
    for (const k of reach ?? []) names.add(pkgs.get(k).name);
  }
  return names;
}

/** Cargo.lock, as what it changes: packages reaching zx-wasm run every part; packages reaching only wasm (build tool)
 * or server members run the parts that claim their Cargo.toml; packages reaching neither (zx-cli) run nothing. */
export function lockStandsFor(was, now, read = readAt) {
  if (was === null || now === null) return null;
  const members = membersByName(read);
  const [before, after] = [lockOf(was), lockOf(now)];
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k)?.entry !== after.get(k)?.entry);
  const roots = [WASM_MODULE, BUILD_TOOL, ...RUNS_ON];
  const reaches = [reachOf(before, roots), reachOf(after, roots)];
  const by = (member) => changed.some((k) => reaches.some((reach) => reach[member]?.has(k)));
  if (by(WASM_MODULE)) return null;
  const out = RUNS_ON.filter((m) => members[m] && by(m)).map((m) => `${members[m]}/Cargo.toml`);
  if (by(BUILD_TOOL)) out.push('crux/wasm/Cargo.toml');
  return [...new Set(out)];
}

/** A line of TOML without its comment, and how many brackets it leaves open; what a string holds is neither. */
function bareToml(line) {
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

/** A Cargo.toml's entries, keyed as `table.key` with comments removed; null if it uses syntax not read here. */
function tomlEntries(toml) {
  if (/"""|'''/.test(toml)) return null;
  const found = new Map();
  let table = '';
  const lines = toml.split('\n').map(bareToml);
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

/** Workspace Cargo.toml, narrowed by which entries changed against NERD_BASE: comments, test/server profiles, and
 * packages neither zx.wasm, its build tool, nor the server use run nothing; server entries run the server's part;
 * wasm-tool entries run the four build parts; profile.release, zx-wasm deps/members, unknown keys, or unreadable
 * TOML/lock files keep Cargo.toml (running all parts via shared). */
export function manifestStandsFor(was, now, read = readAt) {
  if (was === null || now === null) return null;
  const [a, b] = [tomlEntries(was), tomlEntries(now)];
  const locks = [read(true, 'Cargo.lock'), read(false, 'Cargo.lock')].filter((text) => text !== null);
  if (!a || !b || !locks.length) return null;
  const members = membersByName(read);
  const wasmModule = namesReached(locks, WASM_MODULE);
  const buildTool = namesReached(locks, BUILD_TOOL);
  const runsOnReach = Object.fromEntries(RUNS_ON.map((m) => [m, namesReached(locks, m)]));
  const serverBin = runsOnReach[SERVER_BIN];
  const stand = new Set();

  const addForNames = (names) => {
    if (names.some((n) => wasmModule.has(n))) return false;
    if (names.some((n) => buildTool.has(n))) stand.add('crux/wasm/Cargo.toml');
    for (const m of RUNS_ON) {
      if (members[m] && names.some((n) => runsOnReach[m].has(n))) stand.add(`${members[m]}/Cargo.toml`);
    }
    return true;
  };

  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [old, cur] = [a.get(key), b.get(key)];
    if (old === cur) continue;
    if (key === 'workspace.members') {
      const dirs = (value) => [...(value ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      const [oldDirs, curDirs] = [dirs(old), dirs(cur)];
      for (const dir of [...oldDirs.filter((d) => !curDirs.includes(d)), ...curDirs.filter((d) => !oldDirs.includes(d))]) {
        const names = [...new Set([packageName(read(true, `${dir}/Cargo.toml`)), packageName(read(false, `${dir}/Cargo.toml`))].filter(Boolean))];
        if (!names.length || !addForNames(names)) return null;
      }
      continue;
    }
    const depMatch = /^workspace\.dependencies\.("[^"]+"|[\w-]+)$/.exec(key);
    if (depMatch) {
      const dep = depMatch[1].replace(/^"|"$/g, '');
      const names = [dep, ...[old, cur].flatMap((v) => /\bpackage\s*=\s*"([^"]+)"/.exec(v ?? '')?.[1] ?? [])];
      if (!addForNames(names)) return null;
      continue;
    }
    const profMatch = /^profile\.([\w-]+)(?:\.(package)\.("[^"]+"|[\w-]+))?\.[^.]+$/.exec(key);
    if (!profMatch) {
      // Unrecognized sub-table under profile.test/server/bench is ignored only when it cannot affect dev or release.
      const sub = /^profile\.([\w-]+)\./.exec(key)?.[1];
      if (sub === 'test' || sub === 'server' || sub === 'bench') continue;
      if (sub === 'dev') {
        stand.add('crux/wasm/Cargo.toml');
        if (members[SERVER_BIN]) stand.add(`${members[SERVER_BIN]}/Cargo.toml`);
        continue;
      }
      return null;
    }
    const [, profile, pkgKw, rawPkg] = profMatch;
    if (profile === 'test' || profile === 'server' || profile === 'bench') continue;
    if (profile === 'release') {
      if (!pkgKw) return null;
      const spec = rawPkg.replace(/^"|"$/g, '');
      const pkg = spec.split(':')[0];
      if (spec === '*' || !/^[\w-]+$/.test(pkg) || wasmModule.has(pkg)) return null;
      continue;
    }
    if (profile === 'dev') {
      if (!pkgKw) {
        stand.add('crux/wasm/Cargo.toml');
        if (members[SERVER_BIN]) stand.add(`${members[SERVER_BIN]}/Cargo.toml`);
        continue;
      }
      const spec = rawPkg.replace(/^"|"$/g, '');
      const pkg = spec.split(':')[0];
      if (spec === '*' || !/^[\w-]+$/.test(pkg)) {
        stand.add('crux/wasm/Cargo.toml');
        if (members[SERVER_BIN]) stand.add(`${members[SERVER_BIN]}/Cargo.toml`);
        continue;
      }
      if (buildTool.has(pkg)) stand.add('crux/wasm/Cargo.toml');
      if (serverBin.has(pkg) && members[SERVER_BIN]) stand.add(`${members[SERVER_BIN]}/Cargo.toml`);
      continue;
    }
    return null;
  }
  return [...stand];
}

// --- crates/unzip/src/lib.rs narrowing (same surface guard as corpus/run.mjs, #62) -----------------------------------

/** Scans Rust source into comment-free views (`withStrings` keeps literals; `codeOnly` blanks literal bodies). */
function lexRust(source) {
  let withStrings = '';
  let codeOnly = '';
  const n = source.length;
  let i = 0;
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') (withStrings += ' '), (codeOnly += ' '), i++;
      continue;
    }
    if (c === '/' && next === '*') {
      let depth = 1;
      (withStrings += '  '), (codeOnly += '  '), (i += 2);
      while (i < n && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') (depth++), (withStrings += '  '), (codeOnly += '  '), (i += 2);
        else if (source[i] === '*' && source[i + 1] === '/') (depth--), (withStrings += '  '), (codeOnly += '  '), (i += 2);
        else {
          const ch = source[i] === '\n' ? '\n' : ' ';
          (withStrings += ch), (codeOnly += ch), i++;
        }
      }
      continue;
    }
    if ((c === 'r' && (next === '"' || next === '#')) || (c === 'b' && next === 'r' && (source[i + 2] === '"' || source[i + 2] === '#'))) {
      const start = i;
      i += c === 'b' ? 2 : 1;
      let hashes = 0;
      while (i < n && source[i] === '#') hashes++, i++;
      if (source[i] === '"') {
        const close = `"${'#'.repeat(hashes)}`;
        const end = source.indexOf(close, i + 1);
        if (end !== -1) {
          const full = source.slice(start, end + close.length);
          withStrings += full;
          codeOnly += full.replace(/[^\n]/g, ' ');
          i = end + close.length;
          continue;
        }
      }
      i = start;
    }
    if (c === '"' || (c === 'b' && next === '"')) {
      const start = i;
      i += c === 'b' ? 2 : 1;
      while (i < n && source[i] !== '"') i += source[i] === '\\' && i + 1 < n ? 2 : 1;
      if (i < n) i++;
      const full = source.slice(start, i);
      withStrings += full;
      codeOnly += full.replace(/[^\n]/g, ' ');
      continue;
    }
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
    (withStrings += c), (codeOnly += c), i++;
  }
  return { withStrings, codeOnly };
}

function splitTopLevelItems(source) {
  const { withStrings, codeOnly } = lexRust(source);
  const chunks = [];
  let start = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let pendingAttrs = [];
  const flush = (end) => {
    const rawWith = withStrings.slice(start, end).trim();
    const rawCode = codeOnly.slice(start, end).trim();
    if (rawWith) {
      if (/^#\[(?!\[)/.test(rawCode) && !/[;{}]/.test(rawCode.slice(rawCode.indexOf(']') + 1))) {
        pendingAttrs.push({ withStrings: rawWith, codeOnly: rawCode });
      } else {
        const prefixWith = pendingAttrs.map((a) => a.withStrings).join('\n');
        const prefixCode = pendingAttrs.map((a) => a.codeOnly).join('\n');
        pendingAttrs = [];
        chunks.push({
          withStrings: prefixWith ? `${prefixWith}\n${rawWith}` : rawWith,
          codeOnly: prefixCode ? `${prefixCode}\n${rawCode}` : rawCode,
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
        const seg = codeOnly.slice(start, i + 1).trim();
        if (/^#\[/.test(seg) || /^#!\[/.test(seg)) {
          let end = i + 1;
          while (end < codeOnly.length && codeOnly[end] === ' ') end++;
          if (codeOnly[end] === ';') end++;
          flush(end);
          i = end - 1;
        }
      }
    } else if (ch === ';' && brace === 0 && paren === 0 && bracket === 0) flush(i + 1);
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

const normalizeWs = (s) => s.replace(/\s+/g, ' ').trim();
const idents = (code) => code.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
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
    if (/^(?:#!\[|(?:pub(?:\([^)]*\))?\s+)?(?:use|mod|type|extern)\b|macro_rules!\b)/.test(declCode)) {
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^const\s+LOCAL_HEADER\b/.test(declCode)) {
      if (idents(declCode).some((t) => !['const', 'LOCAL_HEADER', 'u32'].includes(t))) return null;
      sawLocal = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^const\s+END_OF_CENTRAL_DIRECTORY\b/.test(declCode)) {
      if (idents(declCode).some((t) => !['const', 'END_OF_CENTRAL_DIRECTORY', 'u32'].includes(t))) return null;
      sawEocd = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^pub\s+fn\s+is_zip\b/.test(declCode)) {
      if (idents(declCode).some((t) => !IS_ZIP_ALLOWED.has(t))) return null;
      sawIsZip = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^fn\s+le32\b/.test(declCode)) {
      if (idents(declCode).some((t) => !LE32_ALLOWED.has(t))) return null;
      sawLe32 = true;
      keep.push(normalizeWs(chunk.withStrings));
    }
  }
  return sawIsZip && sawLe32 && sawLocal && sawEocd ? keep.join('\n') : null;
}

/** Non-zip loads call only unzip::is_zip (via crates/spectrum/src/load.rs). When is_zip, le32, their constants, or
 * module/use/type/macro declarations change (or cannot be parsed), stand for load.rs (shared: runs all 44 parts).
 * Changes confined to Archive / spectrum_files / extract stay as crates/unzip/src/lib.rs (the two zip parts). */
export function unzipStandsFor(was, now) {
  if (was === null || now === null) return [LOAD_CALLER];
  const [a, b] = [unzipSurface(was), unzipSurface(now)];
  if (a === null || b === null || a !== b) return [LOAD_CALLER];
  return null;
}

/** Strips blank lines and full-line shell comments outside quotes/continuations; null if heredocs or open quotes appear. */
function shellBody(script) {
  if (script === null || script.includes('<<')) return null;
  const lines = script.split('\n');
  const out = [];
  let quote = null;
  let continued = false;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (idx === 0 && line.startsWith('#!')) {
      out.push(line);
      continue;
    }
    if (!quote && !continued && (/^\s*$/.test(line) || /^\s*#/.test(line))) continue;
    out.push(line);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote === "'") {
        if (ch === "'") quote = null;
      } else if (quote === '"') {
        if (ch === '\\') i++;
        else if (ch === '"') quote = null;
      } else if (ch === '\\') {
        i++;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
      } else if (ch === '#') {
        break;
      }
    }
    continued = !quote && /(?:^|[^\\])(?:\\\\)*\\$/.test(line);
  }
  return quote || continued ? null : out.join('\n');
}

/** scripts/build-wasm.sh: comment and blank-line edits run nothing; any code change runs the four build parts. */
export function buildScriptStandsFor(was, now) {
  const [a, b] = [shellBody(was), shellBody(now)];
  if (a !== null && b !== null && a === b) return [];
  return null;
}

export default {
  limit: 30,
  each: true,
  viewport: { width: 1440, height: 900 },
  context: { permissions: ['clipboard-read', 'clipboard-write'] },
  chrome: { args: ['--autoplay-policy=user-gesture-required'] },
  recordings,
  narrow: {
    'Cargo.lock': lockStandsFor,
    'Cargo.toml': manifestStandsFor,
    'crates/unzip/src/lib.rs': unzipStandsFor,
    'scripts/build-wasm.sh': buildScriptStandsFor,
  },
  // What every part stands on, each as the page does: app.ts, which wires all of it, and what starts it (main.ts,
  // index.html, the dev server and web/app.mjs, which starts the server beside it); the machine, as every crate but the
  // server's and the zip extractor is in the module; the clock each part's frames run on; what the page's controls are made
  // of; the parts' own harness. The rest is claimed by the parts that test it: the server (crates/app) is answered for by
  // the recordings but in the one part that lets a request through to it; the build tool (crux/wasm, scripts/build-wasm.sh)
  // is claimed by four representative parts (#59/#65); the zip extractor (crates/unzip/src/{lib,cp437,crc32}.rs) by the
  // two library parts that exercise real and synthetic zips (unless is_zip changed or NERD_BASE is unreadable); Cargo.toml
  // and Cargo.lock stay here as fail-safes when narrow returns null or NERD_BASE is absent.
  shared: [
    'web/src/app.ts', 'web/src/main.ts', 'web/index.html', 'web/vite.config.ts', 'web/app.mjs', 'web/tests/harness.mjs',
    'web/src/emulator', '!web/src/emulator/stub.ts', '!web/src/emulator/stub',
    'web/src/ui/dom.ts', 'web/src/ui/controls.ts', 'web/src/clock', 'web/package-lock.json',
    'roms', 'crates', '!crates/app', '!crates/unzip/src/lib.rs', '!crates/unzip/src/cp437.rs', '!crates/unzip/src/crc32.rs',
    ...(baseAtRepo ? [] : ['crates/unzip/src/lib.rs']),
    'Cargo.toml', 'Cargo.lock',
  ],
  // What the suite tests, web-page's covers: every file of them shared or claimed, none but what is shared running more
  // than a quarter of the parts (crux#168).
  granular: { files: covers },
  serve: async () => {
    // The machine, built if it is missing or stale (cargo is incremental: a moment when nothing changed): the module the
    // deploy serves, byte for byte (scripts/build-wasm.sh).
    execFileSync('bash', ['../scripts/build-wasm.sh'], { cwd: root, stdio: 'inherit' });
    await startStandIns();
    return serve();
  },
};
