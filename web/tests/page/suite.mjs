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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import { vite } from '../../../crux/chrome/harness.ts';
import { recordings, root, startStandIns } from '../harness.mjs';

const serve = vite(createServer, { root });

// Cargo.lock, as what it changes: the packages whose entries differ at NERD_BASE and now, each standing for every member of
// the workspace that builds on it (its own entry, or one of its dependencies', at either end). A change that reaches the
// machine's module (zx-wasm) or the tool that builds it (crux's wasm) is every part's, and runs them all, as it is
// shared; one that reaches only the server's members (crates/app, crux's server, telemetry, widget, load, usage) runs the parts
// that claim that member, by its Cargo.toml; and one that reaches no member the page runs on (zx's cli) runs nothing.
const MODULE = ['zx-wasm', 'wasm'];
const members = Object.fromEntries(
  [...readFileSync(join(root, '..', 'Cargo.toml'), 'utf8').match(/^members = \[([^\]]*)\]/m)[1].matchAll(/"([^"]+)"/g)].map(([, dir]) => [
    readFileSync(join(root, '..', dir, 'Cargo.toml'), 'utf8').match(/^name = "([^"]+)"/m)[1],
    dir,
  ]),
);
const RUNS_ON = ['app', 'server', 'telemetry', 'widget', 'load', 'usage'];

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

/** The packages each member of the workspace builds on, itself among them, by `name version`. */
function reachOf(packages) {
  const key = ([name, version]) => (version ? `${name} ${version}` : [...packages.keys()].find((k) => k.split(' ')[0] === name));
  const reach = {};
  for (const name of Object.keys(members)) {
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

function lockStandsFor(was, now) {
  if (was === null || now === null) return null;
  const [before, after] = [lockOf(was), lockOf(now)];
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k)?.entry !== after.get(k)?.entry);
  const reaches = [reachOf(before), reachOf(after)];
  const by = (member) => changed.some((k) => reaches.some((reach) => reach[member]?.has(k)));
  if (MODULE.some(by)) return null;
  return RUNS_ON.filter(by).map((member) => `${members[member]}/Cargo.toml`);
}

export default {
  limit: 30,
  each: true,
  viewport: { width: 1440, height: 900 },
  context: { permissions: ['clipboard-read', 'clipboard-write'] },
  chrome: { args: ['--autoplay-policy=user-gesture-required'] },
  recordings,
  narrow: { 'Cargo.lock': lockStandsFor },
  // What every part stands on, each as the page does: app.ts, which wires all of it, and what starts it (main.ts,
  // index.html, the dev server and web/app.mjs, which starts the server beside it); the machine, as every crate but the
  // server's is in the module, and what builds it; the clock each part's frames run on; what the page's controls are made
  // of; the parts' own harness. The rest is claimed by the parts that test it: the server (crates/app) is answered for by
  // the recordings but in the one part that lets a request through to it, the picture is judged by those that read it,
  // and style.css by those that measure the page.
  shared: ['web/src/app.ts', 'web/src/main.ts', 'web/index.html', 'web/vite.config.ts', 'web/app.mjs', 'web/tests/harness.mjs', 'web/src/emulator', '!web/src/emulator/stub.ts', '!web/src/emulator/stub', 'web/src/ui/dom.ts', 'web/src/ui/controls.ts', 'web/src/clock', 'web/package-lock.json', 'roms', 'crates', '!crates/app', 'crux/wasm', 'scripts/build-wasm.sh', 'Cargo.toml', 'Cargo.lock'],
  // What the suite tests: nerd.toml's covers of web-page, every file of it shared or claimed, none but what is shared
  // running more than a quarter of the parts (crux#168).
  granular: {
    files: ['web/src/**', '!web/src/**/*.test.ts', '!web/src/how/**', '!web/src/fonts/plex-mono-*', '!web/src/fonts/*.txt', 'web/index.html', 'web/public/**', 'web/tests/run.mjs', 'web/tests/harness.mjs', 'web/tests/page/**', 'web/tests/fixtures/**', 'web/vite.config.ts', 'web/app.mjs', 'web/zxdb.mjs', 'web/tools/zxdb-index.mjs', 'web/package-lock.json', 'crates/app/**', 'crux/chrome/**', '!crux/chrome/standin/**', '!crux/chrome/*.test.mts', 'crux/server/**', 'crux/telemetry/**', 'crux/widget/**', 'crux/load/**', 'crux/usage/Cargo.toml', 'crux/usage/src/**', 'crux/usage/nerd-usage.js', 'usage.json', 'crux/wasm/**', 'roms/**', 'crates/wasm/src/**', 'crates/wasm/Cargo.toml', 'crates/spectrum/src/**', 'crates/z80/src/**', 'crates/audio/src/**', 'crates/ay/src/**', 'crates/tape/src/**', 'crates/snapshot/src/**', 'crates/unzip/src/**', '!crates/**/tests.rs', 'Cargo.toml', 'Cargo.lock', 'scripts/build-wasm.sh', 'fixtures.txt',
      // crux's own tests, examples and test tools: the page never runs them.
      '!crux/**/tests/**', '!crux/**/tests.rs', '!crux/**/examples/**', '!crux/**/*.test.mts', '!crux/chrome/dies.mts', '!crux/chrome/report.mjs',
      // crux's Dockerfile for a product's build: the page is served by the dev server, never from an image.
      '!crux/**/Dockerfile.*',
      // crux's guides: prose, which nothing here reads, builds or includes (#51).
      '!crux/**/*.md'],
  },
  serve: async () => {
    // The machine, built if it is missing or stale (cargo is incremental: a moment when nothing changed): the module the
    // deploy serves, byte for byte (scripts/build-wasm.sh).
    execFileSync('bash', ['../scripts/build-wasm.sh'], { cwd: root, stdio: 'inherit' });
    await startStandIns();
    return serve();
  },
};
