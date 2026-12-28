// How many of the rustc runs that build the server's tests optimise the project's own crates (#58): 0, as they run for
// half a second and are built afresh in every new directory; it was 12 of 12, at 105 CPU-seconds a time. A count that
// cargo's unit graph gives, so nothing is built and how busy the machine is changes nothing. For nerd test intuition:
//
//   node probe/server-build.mjs     prints its number, with the baseline of server-build.json
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const graph = JSON.parse(
  // The unit graph is for nightly cargo alone, unless RUSTC_BOOTSTRAP says otherwise. nerd.toml's test server, unbuilt.
  execFileSync('cargo', ['test', '-q', '--locked', '-p', 'app', '--no-run', '-Z', 'unstable-options', '--unit-graph'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, RUSTC_BOOTSTRAP: '1', CARGO_TARGET_DIR: 'target/app' },
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 << 20,
  }),
);
const own = graph.units.filter(({ pkg_id, mode }) => pkg_id.startsWith('path+') && (mode === 'build' || mode === 'test'));
if (!own.some(({ target, mode }) => target.name === 'app' && mode === 'test')) throw new Error("cargo's unit graph has none of the server's tests");

const value = own.filter(({ profile }) => profile.opt_level !== '0').length;
const name = 'optimised';
const { baseline } = JSON.parse(readFileSync(new URL('server-build.json', import.meta.url), 'utf8')).numbers.find((number) => number.name === name);
console.log(JSON.stringify({ numbers: [{ name, unit: 'rustc runs', value, spread: [value, value], better: 'lower', baseline, ideal: 0, noise: 0 }] }));
