// Count real runner starts for the same three suites as the full chrome profile (crux#685).
// Run the cases in this process so we see even short-lived children, without sampling.
import assert from "node:assert/strict";
import { subscribe } from "node:diagnostics_channel";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "node:test";

const usage = "usage: ts/chrome/node_modules/.bin/tsx ts/chrome/standin/selection/probe.mjs --json";
if (process.argv.length !== 3 || process.argv[2] !== "--json") {
  console.log(usage);
  process.exit(process.argv[2] === "--help" ? 0 : 2);
}

async function measure() {
  const starts = new Map(["narrow", "apart", "granular"].map((name) => [name, 0]));
  const runner = join(import.meta.dirname, "../tests/run.mjs");
  subscribe("child_process", ({ process: child }) => {
    child.once("spawn", () => {
      const at = child.spawnargs.indexOf(runner);
      if (at < 0) return;
      const suite = child.spawnargs[at + 1];
      if (starts.has(suite)) starts.set(suite, starts.get(suite) + 1);
    });
  });

  process.env.NERD_CHANGED = [...starts.keys()].map((name) => `ts/chrome/standin/tests/${name}/suite.mjs`).join("\n");
  console.log = console.error; // The harness says which cases it chose.
  let passed = 0;
  for await (const { type, data } of run({ files: [join(import.meta.dirname, "../../harness.test.mts")], isolation: "none" })) {
    if (type === "test:fail") {
      console.error(data.name, data.details.error);
      process.exitCode = 1;
    }
    if (type === "test:pass" && !data.skip && data.details.type === "test") passed++;
  }
  if (process.exitCode) return;
  assert.ok(passed >= 20, `expected at least 20 selection cases, got ${passed}`);
  for (const [name, n] of starts) assert.ok(n > 0, `no process checks for ${name}`);
  console.error(Object.fromEntries(starts));

  const value = [...starts.values()].reduce((sum, n) => sum + n, 0);
  const path = join(import.meta.dirname, "baseline.json");
  const baseline = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).numbers[0].baseline : { value, worst: value };
  const name = "selection_starts";
  const number = { name, unit: "starts", value, spread: [value, value], better: "lower", baseline, ideal: 36, noise: 0 };
  process.stdout.write(JSON.stringify({ main: name, numbers: [number] }, null, 2) + "\n");
}

measure().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
