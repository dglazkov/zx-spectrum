// Mechanical intuition probe for ts/chrome's intentional hang limit and hide timeout (crux#574).
// Drives `standin/tests/run.mjs waits` (22 parts) and `launch.test.mts`'s negative hide test directly
// so regressions back toward 1s hang limits or the 5_000 ms visibility poll loop are caught.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const standin = dirname(fileURLToPath(import.meta.url));
const chromeDir = join(standin, "..");
const root = join(chromeDir, "../..");
const tsx = join(chromeDir, "node_modules/.bin/tsx");
const runner = join(standin, "tests/run.mjs");

const HIDE_PATTERN = "^a page that cannot be hidden fails, saying so, whatever its policy$";

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
};

const quartiles = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return [s[Math.floor((s.length - 1) / 4)], s[Math.floor(((s.length - 1) * 3) / 4)]];
};

const round = (x) => Math.round(x * 10) / 10;

async function runExec(args, cwd, env) {
  try {
    await exec(tsx, args, { cwd, env, maxBuffer: 1 << 26 });
    return 0;
  } catch (e) {
    if (typeof e.code === "number") return e.code;
    throw e;
  }
}

async function runWaitsMs(workDir, tag) {
  const report = join(workDir, `${tag}.jsonl`);
  const env = { ...process.env, NERD_TEST: "chrome", NERD_REPORT: report };
  delete env.NERD_CHANGED;
  delete env.NERD_BASE;
  delete env.NERD_USUAL;
  const code = await runExec([runner, "waits"], root, env);
  if (code !== 1) throw new Error(`${tag}: expected waits exit 1, got ${code}`);
  const lines = readFileSync(report, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const failed = lines.filter((l) => l.outcome === "failed");
  if (lines.length !== 22 || failed.length !== 22) {
    throw new Error(`${tag}: expected 22 failed waits parts, got ${failed.length}/${lines.length}`);
  }
  return failed.reduce((sum, l) => sum + l.seconds * 1000, 0);
}

async function runHideMs(workDir, tag) {
  const report = join(workDir, `${tag}.jsonl`);
  const env = { ...process.env, NERD_TEST: "chrome", NERD_REPORT: report };
  delete env.NERD_CHANGED;
  delete env.NERD_BASE;
  delete env.NERD_USUAL;
  const code = await runExec(
    ["--test", "--test-reporter=./report.mjs", "--test-reporter-destination=stdout", `--test-name-pattern=${HIDE_PATTERN}`, "launch.test.mts"],
    chromeDir,
    env,
  );
  if (code !== 0) throw new Error(`${tag}: expected hide test exit 0, got ${code}`);
  const lines = readFileSync(report, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const target = lines.find((l) => l.part === "launch › a page that cannot be hidden fails, saying so, whatever its policy");
  if (!target || target.outcome !== "passed") {
    throw new Error(`${tag}: hide test missing or not passed: ${JSON.stringify(lines)}`);
  }
  return target.seconds * 1000;
}

function summarize(name, times, keptBaseline, ideal) {
  const mid = median(times);
  const nonNoise = times.filter((t) => !(t > 3 * mid && t > mid + 200));
  const samples = nonNoise.length ? nonNoise : times;
  const value = round(median(samples));
  return {
    name,
    unit: "ms",
    value,
    spread: quartiles(samples).map(round),
    better: "lower",
    baseline: keptBaseline ?? { value, worst: round(Math.max(...samples)) },
    ideal,
    noise: times.length - samples.length,
  };
}

async function main(args) {
  let baselinePath = join(standin, "probe.json");
  let tries = 3;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--help") {
      console.log("usage: tsx ts/chrome/standin/probe.mjs [--json] [--baseline FILE] [--tries N]");
      return 0;
    }
    if (flag === "--json") json = true;
    else if (flag === "--baseline" && args[i + 1]) baselinePath = args[++i];
    else if (flag === "--tries" && args[i + 1]) {
      tries = Number(args[++i]);
      if (!Number.isInteger(tries) || tries < 1) {
        console.error("--tries must be a positive integer");
        return 2;
      }
    } else {
      console.error(`unknown option: ${flag}`);
      return 2;
    }
  }
  const kept = {};
  if (existsSync(baselinePath)) {
    for (const n of JSON.parse(readFileSync(baselinePath, "utf8")).numbers ?? []) kept[n.name] = n.baseline;
  }

  const workDir = mkdtempSync(join(tmpdir(), "crux-chrome-probe-"));
  try {
    // Warm tsx/Chrome caches before taking timed samples.
    await runWaitsMs(workDir, "waits-warm");
    await runHideMs(workDir, "hide-warm");

    const waitsTimes = [];
    const hideTimes = [];
    for (let i = 0; i < tries; i++) {
      waitsTimes.push(round(await runWaitsMs(workDir, `waits-${i}`)));
      hideTimes.push(round(await runHideMs(workDir, `hide-${i}`)));
    }
    const report = {
      main: "waits_suite_ms",
      numbers: [
        summarize("waits_suite_ms", waitsTimes, kept.waits_suite_ms, 6000),
        summarize("launch_hide_ms", hideTimes, kept.launch_hide_ms, 800),
      ],
    };
    if (json) console.log(JSON.stringify(report));
    else {
      for (const n of report.numbers) {
        console.log(`${n.name}=${n.value}ms (spread ${n.spread.join("..")}ms, noise ${n.noise})`);
      }
    }
    return 0;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

process.exitCode = await main(process.argv.slice(2));
