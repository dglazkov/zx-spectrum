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
import { lockChanges, madeOfByRoot, manifestChanges, memberDirs, packageName } from '../narrow-cargo.mjs';
import { unzipSurface } from '../narrow-rust.mjs';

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
const LOCK_ROOTS = [WASM_MODULE, BUILD_TOOL, ...RUNS_ON];

/** Workspace member directory by package name, read from Cargo.toml at both revisions where available. */
function membersByName(read = readAt, wasToml = null, nowToml = null) {
  const dirs = new Set([...memberDirs(wasToml ?? read(true, 'Cargo.toml')), ...memberDirs(nowToml ?? read(false, 'Cargo.toml'))]);
  const map = {};
  for (const dir of dirs) {
    for (const fromBase of [false, true]) {
      const name = packageName(read(fromBase, `${dir}/Cargo.toml`));
      if (name && !map[name]) map[name] = dir;
    }
  }
  return map;
}

/** Cargo.lock, as what it changes: packages reaching zx-wasm run every part; packages reaching only wasm (build tool)
 * or server members run the parts that claim their Cargo.toml; packages reaching neither (zx-cli) run nothing. */
export function lockStandsFor(was, now, read = readAt) {
  const diff = lockChanges(was, now, LOCK_ROOTS);
  if (!diff || diff.byRoot[WASM_MODULE]) return null;
  const members = membersByName(read);
  const out = RUNS_ON.filter((m) => members[m] && diff.byRoot[m]).map((m) => `${members[m]}/Cargo.toml`);
  if (diff.byRoot[BUILD_TOOL]) out.push('crux/wasm/Cargo.toml');
  return [...new Set(out)];
}

/** Workspace Cargo.toml, narrowed by which entries changed against NERD_BASE: comments, test/server/bench profiles, and
 * packages neither zx.wasm, its build tool, nor the server use run nothing; server entries run the server's part;
 * wasm-tool entries run the four build parts; profile.release, zx-wasm deps/members, unknown keys/profiles, or
 * unreadable TOML/lock files keep Cargo.toml (running all parts via shared). */
export function manifestStandsFor(was, now, read = readAt) {
  const locks = [read(true, 'Cargo.lock'), read(false, 'Cargo.lock')].filter((text) => text !== null);
  if (!locks.length) return null;
  const named = (dir) =>
    [...new Set([packageName(read(true, `${dir}/Cargo.toml`)), packageName(read(false, `${dir}/Cargo.toml`))].filter(Boolean))];
  const diff = manifestChanges(was, now, named);
  if (diff.all) return null;
  const members = membersByName(read, was, now);
  const reached = madeOfByRoot(LOCK_ROOTS, ...locks);
  const wasmModule = reached[WASM_MODULE];
  const buildTool = reached[BUILD_TOOL];
  const serverBin = reached[SERVER_BIN];
  const stand = new Set();

  const addForNames = (names) => {
    if (names.some((n) => wasmModule.has(n))) return false;
    if (names.some((n) => buildTool.has(n))) stand.add('crux/wasm/Cargo.toml');
    for (const m of RUNS_ON) {
      if (members[m] && names.some((n) => reached[m].has(n))) stand.add(`${members[m]}/Cargo.toml`);
    }
    return true;
  };

  for (const change of diff.changes) {
    if (change.kind === 'names') {
      if (!addForNames(change.names)) return null;
      continue;
    }
    const { profile, pkg } = change;
    if (profile === 'test' || profile === 'server' || profile === 'bench') continue;
    if (profile === 'release') {
      if (!pkg || wasmModule.has(pkg)) return null;
      continue;
    }
    if (profile === 'dev') {
      if (!pkg || buildTool.has(pkg)) stand.add('crux/wasm/Cargo.toml');
      if ((!pkg || serverBin.has(pkg)) && members[SERVER_BIN]) stand.add(`${members[SERVER_BIN]}/Cargo.toml`);
    }
  }
  return [...stand];
}

// --- crates/unzip/src/lib.rs narrowing (shared via ../narrow-rust.mjs, #62/#78) ------------------------------------

/** Non-zip loads call only unzip::is_zip (via crates/spectrum/src/load.rs). When is_zip, le32, their constants, or
 * module/use/type/extern/macro declarations change (or cannot be parsed), stand for load.rs (shared: runs all 48
 * parts). Changes confined to Archive / spectrum_files / extract stay as crates/unzip/src/lib.rs (the two zip parts). */
export function unzipStandsFor(was, now) {
  if (was === null || now === null) return [LOAD_CALLER];
  const [a, b] = [unzipSurface(was), unzipSurface(now)];
  if (a.error || b.error || a.text !== b.text) return [LOAD_CALLER];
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
