// How many of the rustc runs that build the server's tests and test server optimise the project's own crates (#58, #71):
// 0 for each, as the server's tests run for half a second and share target/app with web/app.mjs's `cargo build -p app`
// in every new directory; tests were 12 of 12 (105 CPU-seconds) before #58, and `cargo build` was 7 of 7 (74.5
// CPU-seconds) before #71. Also asserts that profile.server (the deployed image's build) stays optimised. Counts come
// from cargo's unit graph, so nothing is built and how busy the machine is changes nothing. For nerd test intuition:
//
//   node probe/server-build.mjs     prints its numbers, with the baselines of server-build.json
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const env = { ...process.env, RUSTC_BOOTSTRAP: '1', CARGO_TARGET_DIR: 'target/app' };

function unitGraph(args) {
  // The unit graph is for nightly cargo alone, unless RUSTC_BOOTSTRAP says otherwise. Nothing is built.
  return JSON.parse(
    execFileSync('cargo', [...args, '-Z', 'unstable-options', '--unit-graph'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 64 << 20,
    }),
  );
}

function ownUnits(graph) {
  return graph.units.filter(({ pkg_id, mode }) => pkg_id.startsWith('path+') && (mode === 'build' || mode === 'test'));
}

const baselines = new Map(
  JSON.parse(readFileSync(new URL('server-build.json', import.meta.url), 'utf8')).numbers.map((number) => [number.name, number.baseline]),
);

function metric(name, value) {
  const baseline = baselines.get(name);
  if (!baseline) throw new Error(`server-build.json has no baseline for ${name}`);
  return { name, unit: 'rustc runs', value, spread: [value, value], better: 'lower', baseline, ideal: 0, noise: 0 };
}

const testOwn = ownUnits(unitGraph(['test', '-q', '--locked', '-p', 'app', '--no-run']));
if (!testOwn.some(({ target, mode }) => target.name === 'app' && mode === 'test')) throw new Error("cargo's unit graph has none of the server's tests");

const buildOwn = ownUnits(unitGraph(['build', '-q', '--locked', '-p', 'app']));
if (!buildOwn.some(({ target, mode }) => target.name === 'app' && mode === 'build' && target.kind.includes('bin')))
  throw new Error("cargo's unit graph has none of the test server's binary");

const serverOwn = ownUnits(unitGraph(['build', '-q', '--locked', '-p', 'app', '--profile', 'server']));
if (!serverOwn.some(({ target, mode }) => target.name === 'app' && mode === 'build' && target.kind.includes('bin')))
  throw new Error("cargo's unit graph has none of the deployed server's binary");
const serverUnoptimised = serverOwn.filter(({ profile }) => profile.opt_level === '0').map(({ target }) => target.name);
if (serverUnoptimised.length) throw new Error(`profile.server left workspace crates unoptimised: ${serverUnoptimised.join(', ')}`);

const testOptimised = testOwn.filter(({ profile }) => profile.opt_level !== '0').length;
const buildOptimised = buildOwn.filter(({ profile }) => profile.opt_level !== '0').length;
console.log(JSON.stringify({ numbers: [metric('optimised', testOptimised), metric('build_optimised', buildOptimised)] }));
