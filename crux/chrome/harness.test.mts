// The harness, over a stand-in product of the part's own (standin/, its runner at tests/ and another in web/tests), run as
// nerd runs a product's page test, with real Chrome: what each part reported, and how the run ended. Then what takes no
// run to judge. No check here holds the wall clock to a number, so that `nerd test chrome --stalls` passes. The cases
// share the compiled harness and the runs that several read, each asked for once. Each browser run has its own process
// and Chrome. Browserless file selections can run in isolated workers (selectFiles).
// Each says what it tests, as touches.mts reads it (crux#227): the stand-in's files it runs on purpose, and the declarations
// of the harness (harness.ts, time.ts, choose.ts) it is there for, beside those its code names; what changed runs only the
// cases it touches.
//
// sh ready.sh && CHROME=... node_modules/.bin/tsx --test harness.test.mts    (as `nerd test chrome` runs it)

import { createHash } from "node:crypto";
import { blazerChanges, coversIn, halfCovered } from "./choose.ts";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, describe, test as one, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { granular as coarseCases, harnessRuns, partFiles, reader, type Shared, told } from "./touches.mts";
import { keeping, most, seen, wall } from "./time.ts";
import { cannotShare, cannotTab, chooseGroups, sampling, claimable, coarse, counted, covered, firstFrame, FURTHEST, held, Inconclusive, longestFirst, NEAR, ordered, ranOn, reach, RealTime, runsOn, Skip, type Span, STALLED, STRETCH, standsFor, TOGETHER, took, verdict, vite, within, worst, readSuite, type Suite, flags, runnerArgs } from "./harness.ts";

// Held as the file is read, each with what it claims, and run side by side at its end: node:test goes one at a time but in
// a suite that says otherwise. To run one case, give node its name outside nerd, where NERD_CHANGED narrows nothing:
// `tsx --test --test-name-pattern="WORDS OF ITS NAME" harness.test.mts`. A failed `granular` fails the run whatever the
// pattern, its reason on standard error (crux#615) and on each skipped case (crux#868).
type Wave = "early" | "first";
const cases: [string, string[], (t: TestContext) => void | Promise<void>, Wave?][] = [];
const test = (name: string, claims: string[], fn: (t: TestContext) => void | Promise<void>, wave?: Wave) => void cases.push([name, claims, fn, wave]);

const here = import.meta.dirname;
const scratch = mkdtempSync(join(tmpdir(), "crux-harness-"));
let chromeLaunches = 0;
after(() => {
  rmSync(scratch, { recursive: true, force: true });
  if (!wrong.length && touched.size === cases.length) assert.ok(chromeLaunches <= LAUNCHES, overLaunched(chromeLaunches));
});

/** How many Chrome launches the whole test may make, across stand(): each run of a suite with a browser is one, and of `own`,
 * which starts its own. */
const LAUNCHES = 12;

/** What the test says when its cases launched Chrome `got` times, more than LAUNCHES: how to stay under it (crux#652). */
function overLaunched(got: number) {
  return (
    `expected <= ${LAUNCHES} Chrome launches across stand(), got ${got}: each stand() of a suite with a browser launches ` +
    `a Chrome of its own. To test another way a part ends, add its pages as a group of the shared stand-in suite, a file ` +
    `in standin/tests/pages beside limits.mjs, and read it through whole(), which runs that suite once for every case, ` +
    `rather than adding a suite of its own`
  );
}

// Under node's test runner, a child's test would report to it, not print.
const { NODE_TEST_CONTEXT: _, NERD_CHANGED: _c, NERD_BASE: _b, NERD_USUAL: _u, NERD_REPORT: _r, NERD_REFUSED: _f, ...env } = process.env;

type Reported = { part: string; seconds: number; outcome: string; said?: string };
let runs = 0;

/** How many stand-ins run at once: Chrome-launching suites are capped at 4, and browserless suites at 4. */
let free = 4;
const waiting: (() => void)[] = [];
let lightFree = 4;
const lightWaiting: (() => void)[] = [];

/** Precompiles `ts/chrome/{harness.ts,time.ts,choose.ts,launch.ts,touches.mts}` once so child `stand` runs skip `tsx` startup. */
let standLoader: Promise<string> | undefined;
async function compiledLoader() {
  return (standLoader ??= (async () => {
    const [{ mkdirSync }, { createRequire }, { pathToFileURL }] = await Promise.all([
      import("node:fs"),
      import("node:module"),
      import("node:url"),
    ]);
    const esbuild = createRequire(import.meta.url)("./node_modules/esbuild");
    const outDir = join(scratch, "ts");
    mkdirSync(outDir, { recursive: true });
    const mapped: Record<string, string> = {};
    for (const file of ["harness.ts", "time.ts", "choose.ts", "launch.ts", "touches.mts"]) {
      const srcPath = join(here, file);
      const outPath = join(outDir, `${file}.mjs`);
      const { code } = esbuild.transformSync(readFileSync(srcPath, "utf8"), {
        loader: "ts",
        format: "esm",
        target: "node22",
        sourcefile: srcPath,
      });
      writeFileSync(outPath, code);
      mapped[pathToFileURL(srcPath).href] = outPath;
    }
    // A synchronous hook reads the same compiled files in processes and workers without a loader thread per run.
    const hookPath = join(outDir, "hook.mjs");
    writeFileSync(
      hookPath,
      [
        'import { readFileSync } from "node:fs";',
        'import { registerHooks } from "node:module";',
        `const MAP = ${JSON.stringify(mapped)};`,
        "registerHooks({ load(url, context, nextLoad) {",
        "  const file = MAP[url];",
        '  if (file) return { format: "module", source: readFileSync(file, "utf8"), shortCircuit: true };',
        "  return nextLoad(url, context);",
        "} });",
      ].join("\n"),
    );
    return pathToFileURL(hookPath).href;
  })());
}

/** The stand-in's runner, with these words and environment, as nerd runs it: how it ended, what it printed, and what it
 * reported, in the order it did. */
async function stand(args: string[], given: Record<string, string> = {}, { runner = "tests/run.mjs", selection = false } = {}) {
  const browserless =
    new Set(["narrow", "order", "apart", "apartall", "granular", "together", "together-each", "after", "tabplain", "nested", "lonely", "chosen", "served-plain"]).has(args[0]) ||
    args.includes("--chosen") ||
    given.STANDIN_BROWSER === "0";
  if (browserless) {
    if (lightFree-- <= 0) await new Promise<void>((go) => lightWaiting.push(go));
  } else {
    chromeLaunches++;
    if (free-- <= 0) await new Promise<void>((go) => waiting.push(go));
  }
  const report = join(scratch, `report-${++runs}`);
  const file = join(here, "standin", runner);
  const environment = { ...env, NERD_TEST: "stand-in", NERD_REPORT: report, ...given };
  let out = "";
  let code: number | null;
  try {
    const execArgv = ["--import", await compiledLoader()];
    const child = selection
      ? new Worker(file, { execArgv, argv: args, env: environment, stdout: true, stderr: true })
      : spawn(process.execPath, [...execArgv, file, ...args], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      if (child instanceof Worker) child.once("exit", resolve);
      else child.once("close", resolve);
    });
  } finally {
    if (browserless) {
      lightFree++;
      lightWaiting.shift()?.();
    } else {
      free++;
      waiting.shift()?.();
    }
  }
  const lines = existsSync(report) ? readFileSync(report, "utf8").split("\n").filter(Boolean) : [];
  const parts: Reported[] = lines.map((l) => JSON.parse(l));
  const one = (name: string) => {
    const found = parts.filter((p) => p.part === name);
    assert.equal(found.length, 1, `${name} in ${out}`);
    return found[0];
  };
  return { code, out, parts, one, outcomes: Object.fromEntries(parts.map((p) => [p.part, p.outcome])) };
}

// The stand-in's suites of stalls and real-time judgments, split so their deliberate process-stop waits run concurrently.
let stallsRun: ReturnType<typeof stand> | undefined;
const stalled = () => (stallsRun ??= stand(["stalls"]));
let stallsWaitsRun: ReturnType<typeof stand> | undefined;
const stalledWaits = () => (stallsWaitsRun ??= stand(["stalls-waits"]));
let stallsLongRun: ReturnType<typeof stand> | undefined;
const stalledLong = () => (stallsLongRun ??= stand(["stalls-long"]));

test("a stall made on purpose reports inconclusive, and fails nothing", ["standin/tests/stalls", "RealTime", "inTime", "verdict", "STALLED", "watch", "overslept", "seen", "seeing", "sightings", "wall", "worst", "TOGETHER", "cpuWaited", "kept", "keeping", "endOf", "heard"], async () => {
  const { out, one } = await stalled();
  const part = one("stalled › judges real time");
  assert.equal(part.outcome, "inconclusive", out);
  assert.match(part.said!, /the ticks came late.*kept it from running \d+ ms, so this measured the machine/);
}, "first");

test("a stall that has only just ended is counted", ["standin/tests/stalls", "RealTime", "inTime", "verdict", "counted", "watch", "overslept", "seen", "sightings", "kept", "keeping", "endOf"], async () => {
  const { out, parts } = await stalled();
  const endings = parts.filter((p) => p.part.startsWith("stalled › judges real time as a stall ends"));
  assert.equal(endings.length, 4, out);
  assert.deepEqual([...new Set(endings.map((p) => p.outcome))], ["inconclusive"], out);
});

test("a part a stall only slowed passes past its limit", ["standin/tests/stalls", "within", "reach", "watch", "overslept", "kept", "keeping", "ranOut", "endOf"], async () => {
  const { out, one } = await stalled();
  assert.equal(one("stalled › is only slowed").outcome, "passed", out);
});

test("a part the machine kept past three times its limit passes", ["standin/tests/stalls", "within", "reach", "STRETCH", "watch", "overslept", "kept", "keeping", "ranOut", "endOf"], async () => {
  const { out, one } = await stalled();
  assert.equal(one("stalled › is kept past three times its limit").outcome, "passed", out);
});

test("a wait begun on a machine that kept the run is not held to less than the part is", ["standin/tests/stalls-waits", "within", "FURTHEST", "watch", "kept", "keeping", "waitsPast", "ranOut"], async () => {
  const { out, one } = await stalledWaits();
  assert.equal(one("stalled › waits through a stall").outcome, "passed", out);
}, "first");

test("a wait begun before the machine is looked at is not held to less than the part is", ["standin/tests/stalls-waits", "within", "FURTHEST", "watch", "kept", "keeping", "waitsPast", "ranOut"], async () => {
  const { out, one } = await stalledWaits();
  assert.equal(one("stalled › begins a wait before the machine is looked at").outcome, "passed", out);
});

test("a hang the machine kept still fails, saying what it waited for and what was kept", ["standin/tests/stalls-waits", "within", "reach", "waitedFor", "took", "cpuWaited", "pressure", "kept", "keeping", "ranOut", "endOf"], async () => {
  const { code, out, one } = await stalledWaits();
  assert.equal(code, 1, out);
  const part = one("stalled › hangs after a stall");
  assert.equal(part.outcome, "failed", out);
  assert.match(part.said!, /still going after [\d.]+s: its 1s limit, stretched as the machine kept it from running [\d.]+s, waiting for locator\('#never'\)/, out);
});

test("a hang the machine kept to the end of its limit's reach is ended by that limit, not by the wait's own timeout", ["standin/tests/stalls-long", "within", "reach", "FURTHEST", "waitedFor", "took", "ranOut", "waitsPast"], async () => {
  const { code, out, one } = await stalledLong();
  assert.equal(code, 1, out);
  const part = one("stalled › hangs through a long stall");
  assert.equal(part.outcome, "failed", out);
  assert.match(part.said!, /^still going after [\d.]+s: its 1s limit, stretched as the machine kept it from running [\d.]+s, waiting for locator\('#never'\)/);
}, "first");

test("a stall past seconds times FURTHEST+1 fails with Overran and waitedFor, not Playwright's timeout (crux#872)", ["standin/tests/stalls-long", "within", "reach", "FURTHEST", "waitedFor", "leftBy", "Overran", "took", "ranOut", "waitsPast"], async () => {
  const { code, out, one } = await stalledLong();
  assert.equal(code, 1, out);
  const part = one("past › hangs past its stretched default timeout");
  assert.equal(part.outcome, "failed", out);
  assert.match(part.said!, /^still going after [\d.]+s: its 0\.25s limit, stretched as the machine kept it from running [\d.]+s, waiting for locator\('#never'\)/, out);
  assert.doesNotMatch(part.said!, /Timeout \d+ms exceeded|neutral ran/, out);
}, "first");

test("an explicit per-call timeout still ends its wait with default timeout disabled (crux#872)", ["standin/tests/stalls-long", "waitsPast", "opened"], async () => {
  const { out, one } = await stalledLong();
  assert.equal(one("stalled › keeps an explicit per-call timeout").outcome, "passed", out);
});

test("a stall does not excuse what is no judgment of real time", ["standin/tests/stalls", "RealTime", "verdict", "endOf"], async () => {
  const { code, one } = await stalled();
  assert.equal(code, 1);
  assert.equal(one("failing › fails beside a stall").outcome, "failed");
});

// Its suite of judgments that say when they were late, in a run of its own: each reads it.
let momentsRun: ReturnType<typeof stand> | undefined;
const momentsOf = () => (momentsRun ??= stand(["moments"]));

test("a judgment that says when it was late is inconclusive only where the machine stalled near each moment", ["standin/tests/moments", "inTime", "RealTime", "verdict", "held", "NEAR", "watch", "seen", "seeing", "sightings", "failDetail", "firstFrame"], async () => {
  const { out, one } = await momentsOf();
  assert.equal(one("moments › late as the machine stalled").outcome, "inconclusive", out);
  assert.match(one("moments › late as the machine stalled").said!, /^inconclusive: a late frame; while it ran, the machine kept it from running \d+ ms/);
  assert.equal(one("moments › late where the machine kept nothing").outcome, "failed", out);
  assert.match(one("moments › late where the machine kept nothing").said!, /at tests\/moments\/moments\.mjs:20:\d+/);
  assert.equal(one("moments › late at no moment it names").outcome, "failed", out);
}, "first");

test("a thread that waited for a CPU counts for as long as it waited, whatever the run's others did (crux#753)", ["standin/tests/moments", "inTime", "verdict", "held", "watch", "sightings", "keeping", "measured", "gathered", "Tally", "most"], async () => {
  const { out, one } = await momentsOf();
  const part = one("threads › late as one thread waited for a CPU and others ran");
  assert.equal(part.outcome, "inconclusive", out);
  const said = /^inconclusive: a late buffer: its thread waited ([\d.]+) ms, and was seen to wait ([\d.]+); while it ran, the machine kept it from running (\d+) ms/.exec(part.said!);
  const [waited, saw, kept] = said!.slice(1).map(Number);
  assert.ok(waited >= STALLED && Math.abs(waited - saw) < 1 && kept >= Math.floor(saw), part.said);
});

test("a suite asks which late moments the machine delayed, and what a part that passed returned is reported where the suite says", ["standin/tests/pages", "standin/tests/moments", "delayed", "held", "sightings", "endOf"], async () => {
  const { out, one } = await momentsOf();
  const part = one("moments › judges what the machine did not delay");
  assert.deepEqual([part.outcome, part.said], ["passed", "1 late frame, the machine's"], out);
  assert.equal((await whole()).one("errors › makes its page throw on purpose").said, undefined, "only where its suite says");
});

test("a suite's own inconclusive is reported with its words, and excuses no error of the page's", ["standin/tests/moments", "Inconclusive", "verdict", "endOf", "heard"], async () => {
  const { out, one } = await momentsOf();
  const part = one("moments › knows it measured the machine");
  assert.deepEqual([part.outcome, part.said], ["inconclusive", "inconclusive: another process had the GPU"], out);
  const wrote = one("moments › knows it measured the machine, and its page wrote an error");
  assert.equal(wrote.outcome, "failed", out);
  assert.match(wrote.said!, /another process had the GPU \(and the page reported: .*written to the console/);
});

test("a judgment of real time as a page opens is judged as a part's is, on the first page and on one after a failed part (crux#747)", ["standin/tests/moments", "inTime", "RealTime", "Inconclusive", "verdict", "sightings", "opened", "unopened", "measured"], async () => {
  const { out, one } = await momentsOf();
  const late = /^inconclusive: its page did not open: storage opened late; while it opened, the machine kept it from running \d+ ms, so this measured the machine$/;
  const inconclusive = (name: string, said: RegExp) => {
    assert.equal(one(name).outcome, "inconclusive", out);
    assert.match(one(name).said!, said);
  };
  for (const name of ["opens late › one", "opens late › another", "starts late › one", "opens late and writes what is meant › one"]) inconclusive(name, late);
  inconclusive("knows as it opens › one", /^inconclusive: its page did not open: another process had the disk$/);
  // The first of three fails on its page, whichever the seed puts there, and the page for the two after it opens late.
  const again = ["one", "another", "a third"].map((title) => `opens late again › ${title}`);
  const failed = again.filter((name) => one(name).outcome === "failed");
  assert.equal(failed.length, 1, out);
  assert.match(one(failed[0]).said!, /^a part that failed/);
  for (const name of again) if (name !== failed[0]) inconclusive(name, late);
});

test("a page that does not open fails its parts for an error of the page's, a moment the machine did not delay, or what is no judgment of real time (crux#747)", ["standin/tests/moments", "verdict", "held", "heard", "opened", "unopened", "failDetail"], async () => {
  const { code, out, one } = await momentsOf();
  assert.equal(code, 1, out);
  for (const [name, said] of [
    ["opens late and writes › one", /^its page did not open: storage opened late \(and the page reported: .*written as it opened\)/],
    ["late where the machine kept nothing › one", /^its page did not open: storage opened late at .*tests\/moments\/opening\.mjs:\d+:\d+/],
    ["breaks beside a stall › one", /^its page did not open: this is the code's at .*tests\/moments\/opening\.mjs:\d+:\d+/],
  ] as const) {
    assert.equal(one(name).outcome, "failed", out);
    assert.match(one(name).said!, said);
  }
});

// The stand-in's suite of every way a part ends, run once: each case reads it.
const seed = "34";
let pages: ReturnType<typeof stand> | undefined;
const whole = () => (pages ??= stand(["pages", "--seed", seed]));

test("an error thrown in the page fails the part it came in, saying it", ["standin/tests/pages", "hear", "heard"], async () => {
  const { one } = await whole();
  assert.equal(one("errors › throws in its page").outcome, "failed");
  assert.match(one("errors › throws in its page").said!, /pageerror: thrown in the page/);
}, "first");

test("an error written to the console fails the part it came in, saying it", ["standin/tests/pages", "hear", "heard"], async () => {
  const { one } = await whole();
  assert.equal(one("errors › writes a console error").outcome, "failed");
  assert.match(one("errors › writes a console error").said!, /console error: written to the console/);
});

test("what Chrome could not load is said with its address, without its query, which a part's reports is not judged by", ["standin/tests/pages", "hear", "heard", "asked"], async () => {
  const { one } = await whole();
  const of = /^the page reported: console error: Failed to load resource: the server responded with a status of 404 \(Not Found\), of http:\/\/127\.0\.0\.1:\d+\/missing-4091$/;
  assert.match(one("errors › asks for what is not there").said!, of);
  assert.equal(one("errors › means what is not there").outcome, "passed", one("errors › means what is not there").said);
  assert.match(one("errors › means a status that only its address holds").said!, of);
});

test("an error in a page the part opened is the part's too", ["standin/tests/pages", "hear", "heard"], async () => {
  const { one } = await whole();
  assert.match(one("errors › opens a popup that throws").said!, /thrown in the page/);
});

test("what a part means its page to say passes, and only that", ["standin/tests/pages", "hear", "heard"], async () => {
  const { one } = await whole();
  assert.equal(one("errors › makes its page throw on purpose").outcome, "passed");
  assert.equal(one("errors › makes its page say something else").outcome, "failed");
});

test("a warning fails only where the group says", ["standin/tests/pages", "hear", "heard"], async () => {
  const { one } = await whole();
  assert.equal(one("errors › writes a warning").outcome, "passed");
  assert.equal(one("warnings › writes a warning, where they count").outcome, "failed");
  assert.match(one("warnings › writes a warning, where they count").said!, /console warning: a warning/);
});

test("an event a page posts by code of its own fails its part, a server's or a stand-in's to answer, but for page speed's and one meant (crux#768)", ["standin/tests/pages", "hear", "heard"], async () => {
  const { one } = await whole();
  const own = (names: string) => `the page reported: it posted ${names} to /nerd/event with no visit, by code of its own: count it with crux's part usage instead (crux/usage/GUIDE.md, Whose job is what)`;
  const said = {
    "a server answers its own": "song.made",
    "a stand-in answers its own": "song.made",
    "a visit of no visit's shape": "song.made",
    "its own among page speed's": "song.kept, song.made",
    "a blob": "song.made",
    "a popup's own": "song.made",
    "its own, and another meant": "song.made",
  };
  for (const [title, names] of Object.entries(said)) {
    assert.equal(one(`posts › ${title}`).outcome, "failed", title);
    assert.ok(one(`posts › ${title}`).said!.startsWith(own(names)), one(`posts › ${title}`).said);
  }
  for (const title of ["the part usage's", "page speed's", "its own, and meant", "what is no post, and other paths'"]) assert.equal(one(`posts › ${title}`).outcome, "passed", one(`posts › ${title}`).said);
}, "first");

test("an event a tab posts by code of its own as it is hidden fails the part it came in (crux#768)", ["standin/tests/tabs", "hear", "heard"], async () => {
  const { one } = await tabbed();
  assert.match(one("tabs › posts an event of its own as it is hidden").said!, /^the page reported: it posted song\.left to \/nerd\/event with no visit/);
}, "first");

test("a part past its limit fails saying what it waited for, and the next part runs on a fresh page", ["standin/tests/pages", "within", "Overran", "waitedFor", "ranOut", "endOf"], async () => {
  const { one } = await whole();
  const part = one("limits › waits for what never comes");
  assert.equal(part.outcome, "failed");
  assert.match(part.said!, /#never/);
});

test("a wait that outlives its part's limit is said too", ["standin/tests/pages", "within", "Overran", "waitedFor", "ranOut", "waitsPast"], async () => {
  const { one } = await whole();
  assert.equal(one("limits › begins a wait late").outcome, "failed");
  assert.match(one("limits › begins a wait late").said!, /still going after [\d.]+s.*waiting for locator\('#late'\)/);
});

// Playwright dims its call log even for an empty COLORTERM. Exercise the same missing #never here in color and
// in the opening suite without color, whatever terminal runs the test (crux#684).
test("every kind of wait a part's limit ends says what it waited for", ["standin/tests/waits", "Overran", "waitedFor", "waitOf", "calling", "hearCalls", "within", "ranOut", "waitsPast"], async () => {
  const { code, out, one } = await stand(["waits"], { FORCE_COLOR: "1" });
  assert.equal(code, 1, out);
  for (const [name, waited] of [
    ["a selector", /waiting for locator\('#never'\)/],
    ["a locator's wait", /waiting for locator\('#never'\)/],
    ["a click", /waiting for locator\('#never'\)/],
    ["a fill", /waiting for locator\('#never'\)/],
    ["a function", /in page\.waitForFunction/],
    ["a url", /waiting for navigation to "\*\*\/never"/],
    ["an event", /waiting for event "popup"/],
    ["a request", /waiting for request "\*\*\/never"/],
    ["a response", /waiting for response "\*\*\/never"/],
    ["a navigation", /navigating to "[^"]*never"/],
    ["a load", /in page\.waitForLoadState/],
    ["a context's event", /in browserContext\.waitForEvent/],
    ["a script", /in page\.evaluate/],
  ] as const) {
    const part = one(`hung › ${name}`);
    assert.equal(part.outcome, "failed", out);
    assert.match(part.said!, /^still going after /, out);
    assert.match(part.said!, waited, out);
  }
  // The part's own failure is another's: the wait is named, and not what came after it (crux#371).
  const never = /waiting for locator\('#never'\)$/;
  for (const [name, waited] of [
    ["a click, then a finally that asks the page", /(?:its limit|from running [\d.]+s), waiting for locator\('#never'\)$/],
    ["a click, then words of its own", never],
    ["a click, then nothing", never],
    ["an event and a click, then a finally that asks the page", /, waiting for event "popup" and waiting for locator\('#never'\)$/],
    ["an event and a click", /(?:its limit|from running [\d.]+s), waiting for locator\('#never'\)$/],
    // Between looks the next evaluate fails on the closed page (`in page.evaluate`); in flight as the limit passes and
    // finished without error before close, it is named by what it was given (crux#863).
    ["a poll, then a finally that asks the page", /, in page\.evaluate(?:, for window\.never, at tests\/waits\/hung\.mjs:\d+:\d+)?$/],
    ["a wait, and after it one that never ends", /, in page\.waitForFunction, and still going after its page closed$/],
    ["a wait on no page, that never ends", /, and still going after its page closed, so what it waited for is not known$/],
  ] as const) {
    const part = one(`hung › ${name}`);
    assert.equal(part.outcome, "failed", out);
    assert.match(part.said!, /^still going after /, out);
    assert.match(part.said!, waited, out);
    assert.doesNotMatch(part.said!, /mouse\.move|no button/, out);
  }
  assert.match(one("opened › a wait begun as it opened").said!, /waiting for locator\('#never'\) to be visible$/, out);
}, "first");

test("a wait on a Chrome the suite starts itself says what it waited for, and is told of as it goes on (crux#776)", ["standin/tests/own", "waitedFor", "waitOf", "calling", "hearCalls", "hearing", "askedFor", "tellsWaits", "showing", "heldTo", "opened", "ranOut"], async () => {
  const { code, out, one } = await stand(["own"], { FORCE_COLOR: "0" });
  assert.equal(code, 1, out);
  const limit = String.raw`(?:its limit|from running [\d.]+s)`;
  const at = String.raw`at (?:\w+ \()?tests\/own\/parts\.mjs:\d+:\d+\)?`;
  const open = "and still going, as the harness was given no page of its to close";
  for (const [name, waited] of [
    // On a page the suite handed over, which the harness closes: by the wait's own failure, as on one of the harness's.
    ["given › a locator", `${limit}, waiting for locator\\('#never'\\) to be visible$`],
    ["given › a function", `${limit}, in page\\.waitForFunction$`],
    ["given › a response", `${limit}, waiting for response "\\*\\*/never"$`],
    ["given › a poll", `${limit}, in page\\.evaluate(?:, for window\\.never, ${at})?$`],
    ["opened › opens", `the page was still opening after .*${limit}, waiting for locator\\('#never'\\) to be visible$`],
    // On one it kept: by what the call was given.
    ["not given › a locator", `${limit}, in locator\\.waitFor, for internal:text="never"i, ${at}, ${open}$`],
    ["not given › a poll", `${limit}, (?:${open}, so what it waited for is not known, its last call|in) page\\.evaluate, for window\\.never, ${at}`],
    ["not given › a wait of no page's", `${limit}, and still going, so what it waited for is not known$`],
  ] as const) {
    const part = one(name);
    assert.equal(part.outcome, "failed", out);
    assert.match(part.said!, new RegExp(waited), out);
  }
  for (const name of ["given › a wait told of", "kept › ends"]) assert.equal(one(name).outcome, "passed", out);
  assert.doesNotMatch(out, /kept › its close/);
  assert.match(out, new RegExp(`^waiting {2}given › a wait told of: [\\d.]+s in page\\.waitForFunction, for window\\.came, ${at}\\. Its page says "a page"$`, "m"));
  assert.match(out, new RegExp(`^waiting {2}not given › a locator: [\\d.]+s in locator\\.waitFor, for internal:text="never"i, ${at}\\. The harness was given no page of its to read$`, "m"));
  assert.doesNotMatch(out, /waiting {2}not given › a wait of no page's/);
}, "first");

test("a part past its limit with nothing to wait for says so, and the part after one is on a fresh page", ["standin/tests/pages", "within", "Overran", "numbers", "shuffled", "hash", "ranOut", "leftBy"], async () => {
  const { one, parts } = await whole();
  assert.equal(one("limits › never ends").outcome, "failed");
  assert.match(one("limits › never ends").said!, /still going after [\d.]+s/);
  const limits = parts.filter((p) => p.part.startsWith("limits ›")).map((p) => p.part);
  assert.equal(limits.indexOf("limits › comes after one"), 1, `the seed has to put it after a part past its limit: ${limits}`);
  assert.equal(one("limits › comes after one").outcome, "passed");
});

test("a part that leaves its page changed fails, and one on a page a part failed on is on a fresh one", ["standin/tests/pages", "numbers", "shuffled", "hash", "leftBy", "opened", "failDetail", "firstFrame"], async () => {
  const { out, one, parts } = await whole();
  assert.equal(one("left › leaves the title").outcome, "failed");
  assert.match(one("left › leaves the title").said!, /it left the stand-in not as it found it: the title is changed/);
  assert.equal(one("left › fails on a page").outcome, "failed");
  assert.match(one("left › fails on a page").said!, /a part that failed at tests\/pages\/left\.mjs:8:\d+/);
  assert.match(out, /FAIL\s+left › fails on a page[^\n]*\n\s+a part that failed\n\s+at tests\/pages\/left\.mjs:8:\d+/);
  const left = parts.filter((p) => p.part.startsWith("left ›")).map((p) => p.part);
  assert.equal(left.indexOf("left › finds its page as it should"), 2, `the seed has to put it after them: ${left}`);
  assert.equal(one("left › finds its page as it should").outcome, "passed");
});

test("a group may say its own start and neutral, on a suite with none", ["standin/tests/neutral", "leftBy", "opened"], async () => {
  const { code, one, parts } = await stand(["neutral", "--seed", "1"]);
  assert.equal(code, 1);
  assert.equal(one("kept › reads cleanly").outcome, "passed");
  assert.equal(one("kept › leaves an attribute").outcome, "failed");
  assert.match(one("kept › leaves an attribute").said!, /it left the kept page not as it found it: data-mark is left/);
  const kept = parts.filter((p) => p.part.startsWith("kept ›")).map((p) => p.part);
  assert.ok(kept.indexOf("kept › leaves an attribute") < kept.indexOf("kept › finds its page as it should"), `the seed has to put it after: ${kept}`);
  assert.equal(one("kept › finds its page as it should").outcome, "passed");
  assert.equal(one("plain › leaves an attribute").outcome, "passed");
});

test("a group's start and neutral override its suite's, leaving other groups on the suite's", ["standin/tests/pages", "leftBy", "opened"], async () => {
  const { code, one } = await whole();
  assert.equal(code, 1);
  assert.equal(one("left › leaves the title").outcome, "failed");
  assert.match(one("left › leaves the title").said!, /it left the stand-in not as it found it: the title is changed/);
  assert.equal(one("own › leaves the title").outcome, "passed");
  assert.equal(one("own › leaves an attribute").outcome, "failed");
  assert.match(one("own › leaves an attribute").said!, /it left the group's page not as it found it: data-mark is left/);
});

test("a suite's after runs after its parts, fails a whole run when it throws, and knows partial runs from whole", ["standin/tests/after", "run", "failDetail"], async () => {
  const wholeRun = await stand(["after"]);
  assert.equal(wholeRun.code, 1);
  assert.equal(wholeRun.one("after › after").outcome, "failed");
  assert.ok(wholeRun.one("after › after").said!.includes("whole run checked 2 parts"));
  assert.match(wholeRun.one("after › after").said!, /at (?:Object\.)?after \(tests\/after\/suite\.mjs:5:\d+\)/);
  const byWords = await stand(["after", "first"]);
  assert.equal(byWords.code, 0);
  const byChanged = await stand(["after"], { NERD_CHANGED: "standin/tests/after/first.mjs\n" });
  assert.equal(byChanged.code, 0);
});

test("serve is given the harness's choice: the groups and parts words or a change chose, or every group", ["standin/tests/chosen", "run", "choose"], async () => {
  const given = (out: string) => {
    const said = out.split("\n").filter((line) => line.startsWith("serve was given "));
    assert.equal(said.length, 1, out);
    return JSON.parse(said[0].slice("serve was given ".length));
  };
  const all = { group: "second", parts: ["passes", "passes again"] };
  const wholeRun = await stand(["chosen"]);
  assert.equal(wholeRun.code, 0, wholeRun.out);
  assert.deepEqual(given(wholeRun.out), { whole: true, chosen: [{ group: "first", parts: ["passes"] }, all] });
  const byGroup = await stand(["chosen", "second"]);
  assert.equal(byGroup.code, 0, byGroup.out);
  assert.deepEqual(given(byGroup.out), { whole: false, chosen: [all] });
  const byPart = await stand(["chosen", "again"]);
  assert.deepEqual(given(byPart.out), { whole: false, chosen: [{ group: "second", parts: ["passes again"] }] });
  const byChanged = await stand(["chosen"], { NERD_CHANGED: "standin/tests/chosen/first.mjs\n" });
  assert.equal(byChanged.code, 0, byChanged.out);
  assert.deepEqual(given(byChanged.out), { whole: false, chosen: [{ group: "first", parts: ["passes"] }] });
});

test("a serve that takes nothing runs as before, and its parts are given the address it serves", ["standin/tests/served-plain", "run"], async () => {
  const { code, out, one } = await stand(["served-plain"]);
  assert.equal(code, 0, out);
  assert.equal(one("plain › is given its address").outcome, "passed", one("plain › is given its address").said);
});

test("a group whose page does not open fails each part, saying why", ["standin/tests/pages", "opened", "failDetail", "firstFrame"], async () => {
  const { one } = await whole();
  assert.equal(one("unopened › cannot run").outcome, "failed");
  assert.match(one("unopened › cannot run").said!, /its page did not open: the page would not open at (?:open \()?tests\/pages\/left\.mjs:15:\d+/);
});

test("pause stops the page's clock, and asks again from a time gone by", ["standin/tests/pages", "pause"], async () => {
  const { one } = await whole();
  assert.equal(one("ways › pause stops the page's clock").outcome, "passed");
  assert.equal(one("ways › pause asks again from where the clock is").outcome, "passed", one("ways › pause asks again from where the clock is").said);
});

test("a part that cannot run says so, and a part may say its context", ["standin/tests/pages", "Skip", "contextFor", "endOf"], async () => {
  const { one, code } = await whole();
  assert.deepEqual(one("ways › cannot run here"), { part: "ways › cannot run here", seconds: one("ways › cannot run here").seconds, outcome: "skipped", said: "its fixture cannot be had" });
  assert.equal(one("errors › a context of its own").outcome, "passed", one("errors › a context of its own").said);
  assert.equal(code, 1, "what failed fails the run");
});

test("a suite that says its Chrome is a reader's has one", ["standin/tests/tabs"], async () => {
  const { one } = await tabbed();
  assert.equal(one("reader › a reader's says no webdriver").outcome, "passed", one("reader › a reader's says no webdriver").said);
}, "first");

// The stand-in's suite of a reader's tabs, run once: each case reads it. `open` fails any part whose tab finds another
// tab, or ears, left by the one before.
let tabs: ReturnType<typeof stand> | undefined;
const tabbed = () => (tabs ??= stand(["tabs", "--seed", "3"]));

test("an error thrown or written in a reader's tab fails the part it came in, saying it", ["standin/tests/tabs", "hear", "heard", "contextFor"], async () => {
  const { one, code } = await tabbed();
  assert.equal(code, 1);
  assert.match(one("tabs › throws in its page").said!, /^the page reported: pageerror: thrown in the page$/);
  assert.match(one("tabs › writes a console error").said!, /^the page reported: console error: written to the console$/);
  assert.equal(one("tabs › makes its page throw on purpose").outcome, "passed", one("tabs › makes its page throw on purpose").said);
  assert.match(one("tabs › opens a popup that throws, and leaves it").said!, /^the page reported: pageerror: thrown in the page$/);
}, "first");

test("a tab is held to its limit, and neither it nor what it leaves is found by the next", ["standin/tests/tabs", "numbers", "shuffled", "hash", "contextFor", "leftBy"], async () => {
  const { one, parts } = await tabbed();
  assert.match(one("tabs › waits for what never comes").said!, /#never/);
  assert.match(one("tabs › never ends").said!, /still going after [\d.]+s/);
  assert.equal(one("tabs › is hidden, and leaves the tab over it").outcome, "passed", one("tabs › is hidden, and leaves the tab over it").said);
  const order = parts.map((p) => p.part);
  assert.ok(order.indexOf("tabs › leaves a route on its context") < order.indexOf("tabs › meets no route left"), `the seed has to put it after: ${order}`);
  assert.equal(one("tabs › meets no route left").outcome, "passed", one("tabs › meets no route left").said);
}, "first");

test("a reader's tab clears cookies and origin storage before the next tab opens", ["standin/tests/tabs", "clearTab"], async () => {
  const { one } = await tabbed();
  for (const title of ["first tab sees none and writes", "second tab sees none and writes"]) {
    assert.equal(one(`storage › ${title}`).outcome, "passed", one(`storage › ${title}`).said);
  }
}, "first");

test("a reader's tab opens at 1280x800 beside and after a 360x800 context, and hide() still hides it", ["standin/tests/tabs"], async () => {
  const { one } = await tabbed();
  const failures = ["first tab opens at 1280x800", "second tab opens at 1280x800"]
    .map((title) => one(`viewport › ${title}`))
    .filter((p) => p.outcome !== "passed")
    .map((p) => `${p.part}: ${p.said}`);
  assert.deepEqual(failures, []);
}, "first");

test("tabs go one at a time, each shown, and a group that says otherwise is on a page of its own beside them", ["standin/tests/tabs", "contextFor"], async () => {
  const { one, out } = await tabbed();
  for (const name of ["a", "b", "c", "d", "e"]) assert.equal(one(`one at a time › tab ${name}`).outcome, "passed", one(`one at a time › tab ${name}`).said);
  for (const part of ["not a tab › is on a page of its own", "nor this › takes the other's turn", "beside › meets a group not on a tab"]) assert.equal(one(part).outcome, "passed", one(part).said);
  assert.match(out, /2 at a time, one of them a reader's tab/);
}, "first");

test("recordings answer a group's tab, what none answers fails its part, and tabs alone go one at a time", ["standin/tests/tabs", "answerFrom", "contextFor"], async () => {
  const { one } = await tabbed();
  assert.equal(one("answers › answers from recordings").outcome, "passed", one("answers › answers from recordings").said);
  assert.match(one("answers › asks what none answers").said!, /it asked https:\/\/unrecorded\.example\/x, which no recording answers/);
  const chosen = await stand(["tabs", "answers", "--chosen"]);
  assert.equal(chosen.code, 0, chosen.out);
  assert.match(chosen.out, /tabs: 2 parts in 1 groups: /);
}, "first");

test("a suite that says a tab with no reader's Chrome is refused, not run on a page", ["standin/tests/tabplain", "cannotTab"], async () => {
  const { code, out, parts } = await stand(["tabplain"]);
  assert.notEqual(code, 0);
  assert.match(out, /parts\.mjs: its group is on a tab, which only a reader's Chrome has: say `chrome: \{ reader: true \}`/);
  assert.deepEqual(parts, []);
});

test("what a page asks of other servers is answered from recordings, and what none answers fails the part", ["standin/tests/pages", "standin/fixtures", "answerFrom"], async () => {
  const { one, code, out } = await whole();
  assert.equal(code, 1);
  assert.equal(one("answers › answers from recordings").outcome, "passed", out);
  assert.equal(one("answers › answers some itself").outcome, "passed", out);
  assert.equal(one("answers › asks what none answers").outcome, "failed");
  assert.match(one("answers › asks what none answers").said!, /it asked https:\/\/unrecorded\.example\/x, which no recording answers/);
});

test("a failure names an address by its origin and path, never its query or fragment (crux#634)", ["standin/tests/pages", "answerFrom", "hear", "asked", "cut", "ending", "endOf", "failDetail"], async () => {
  const { code, one, out, parts } = await whole();
  assert.equal(code, 1, out);
  const unanswered = one("queried › asks another server with a token");
  assert.equal(unanswered.outcome, "failed", out);
  assert.match(unanswered.said!, /it asked https:\/\/unrecorded\.example\/data\.json, which no recording answers/);
  const written = one("queried › writes an address with a token");
  assert.equal(written.outcome, "failed", out);
  assert.match(written.said!, /console error: could not read 'https:\/\/unrecorded\.example\/data\.json', nor https:\/\/elsewhere\.example\/signed/);
  // Every other way one leaves the harness (crux#663): Playwright's own failure and its "navigating to" line, a socket's
  // failure Chrome writes, a password in an address a fetch refuses, and an address in upper case, a blob: or a relative.
  // Each is said by its origin and path, and none of them, as said in the report or in a line, holds what was cut.
  const others = {
    "goes to an address with a token": /page\.goto: net::ERR_\w+ at http:\/\/127\.0\.0\.1:9\/x\b/,
    "opens a socket with a token": /WebSocket connection to 'wss:\/\/127\.0\.0\.1:2\/ws\/x' failed/,
    "fetches an address with a password": /includes credentials: https:\/\/elsewhere\.example\/x\b/,
    "writes addresses in other spellings": /HTTPS:\/\/ELSEWHERE\.EXAMPLE\/upper, blob:https:\/\/elsewhere\.example\/b0b, GET \/api\/data 403/,
  };
  const lines = out.split(/\n(?=\S)/);
  const leaks = Object.keys(others).flatMap((title) => {
    const label = `queried › ${title}`;
    const said = [one(label).said!, ...lines.filter((l) => l.includes(label))];
    return said.filter((s) => /PROBE-/.test(s)).map((s) => `${title}: ${s}`);
  });
  assert.deepEqual(leaks, []);
  for (const [title, named] of Object.entries(others)) {
    assert.equal(one(`queried › ${title}`).outcome, "failed", out);
    assert.match(one(`queried › ${title}`).said!, named);
  }
  for (const said of [out, JSON.stringify(parts)]) assert.doesNotMatch(said, /PROBE-/);
});

// Successful file selections and isolated word-refusal checks (crux#846) opt in. A fresh worker runs the real entry
// point with its own module cache, environment, streams, exit and report. It uses one of the same four browserless slots.
// Keep bare CLI checks, git bases, the earlier refusal checks, failed reports and pipes in their own processes (crux#685).
const selectFiles = (suite: "narrow" | "apart" | "granular", given: Record<string, string>) => stand([suite], given, { selection: true });
const narrow = (changed: string) => selectFiles("narrow", { NERD_CHANGED: `${changed}\n` });

test("a change to what one group covers runs it, and the rest are reported skipped", ["standin/tests/narrow", "choose", "chooseGroups"], async () => {
  for (const file of ["src/one/a.ts", "tests/narrow/one.mjs"]) {
    const { code, outcomes } = await narrow(file);
    assert.equal(code, 0);
    assert.deepEqual(outcomes, { "two › runs": "skipped", "one › runs": "passed" }, file);
  }
  assert.deepEqual((await narrow("src/two/b.ts")).outcomes, { "one › runs": "skipped", "two › runs": "passed" });
});

test("a shared file runs all, as does what no group claims, which is said", ["standin/tests/narrow", "standin/src/nobody.ts", "standin/src/one/README.md", "choose", "chooseGroups", "short"], async () => {
  const all = { "one › runs": "passed", "two › runs": "passed" };
  for (const [file, why] of [
    ["src/shared.ts", "which they all share"],
    ["tests/narrow/suite.mjs", "which they all share"],
    ["tests/run.mjs", "which they all share"],
    ["src/nobody.ts", "which no part covers"],
    ["src/one/README.md", "which no part covers"],
  ]) {
    const { outcomes, out } = await narrow(file);
    assert.deepEqual(outcomes, all, file);
    assert.ok(out.includes(`every group, for ${file}, ${why}`), `${file} in ${out}`);
  }
});

test("the harness's own files are shared, as a product's copy of it is: its code runs a part of each group, what installs it all", ["standin/tests/narrow", "changesFor", "ranOn", "chooseGroups", "sampling", "loadAlone"], async () => {
  // A root that holds the harness in a directory of its own, as a product's crux/chrome/harness.ts does. Each of the
  // stand-in's two groups has one part, so a part of each group is all of them; chooseGroups' own case counts fewer.
  await Promise.all(
    runsOn.map(async (name) => {
      const file = `${basename(here)}/${name}`;
      const { outcomes, out } = await selectFiles("narrow", { NERD_CHANGED: `${file}\n`, STANDIN_ROOT: dirname(here) });
      assert.deepEqual(outcomes, { "one › runs": "passed", "two › runs": "passed" }, file);
      const why = sampling().includes(name) ? `one part of each group, for ${file}, the harness's own code` : `every group, for ${file}, which they all share`;
      assert.ok(out.includes(why), `${why} in ${out}`);
    }),
  );
});

test("the part's own tests and stand-ins run none of a product's parts, though its covers take the part whole", ["standin/tests/narrow", "changesFor", "ranOn", "choose"], async () => {
  const files = ["harness.test.mts", "report.mjs", "standin/tests/narrow/one.mjs"].map((f) => `${basename(here)}/${f}`);
  const { code, outcomes, out } = await selectFiles("narrow", { NERD_CHANGED: `${files.join("\n")}\n`, STANDIN_ROOT: dirname(here) });
  assert.equal(code, 0, out);
  assert.deepEqual(outcomes, { "one › runs": "skipped", "two › runs": "skipped" });
  assert.ok(out.includes("what changed stands for nothing"), out);
  const beside = await selectFiles("narrow", { NERD_CHANGED: `${files[0]}\n${basename(here)}/launch.ts\n`, STANDIN_ROOT: dirname(here) });
  assert.deepEqual(beside.outcomes, { "one › runs": "passed", "two › runs": "passed" }, "beside one it runs on, all run");
});

test("a run outside nerd is refused with the whole form, and it and words that choose nothing say the words' rule (crux#490)", ["standin/tests/narrow", "run", "choose", "howToRun", "WORDS_RULE", "typed"], async () => {
  const rule = "Every word must be in one part's group and title, so two parts take two calls";
  const bare = await stand(["narrow"], { NERD_TEST: "" });
  assert.equal(bare.code, 2, bare.out);
  assert.ok(bare.out.includes("Tests run through nerd") && bare.out.includes("Run it as `nerd test narrow [WORDS]`."), bare.out);
  assert.ok(bare.out.includes(rule), bare.out);
  const worded = await stand(["narrow", "two", "pinned instant"], { NERD_TEST: "" });
  assert.equal(worded.code, 2, worded.out);
  assert.ok(worded.out.includes("Run it as `nerd test narrow two 'pinned instant'`, as `nerd test narrow [WORDS]` says."), worded.out);
  assert.ok(worded.out.includes(rule), worded.out);
  const none = await stand(["narrow", "one", "two"]);
  assert.equal(none.code, 2, none.out);
  assert.ok(none.out.includes('No part of narrow has the words "one two".'), none.out);
  assert.ok(none.out.includes(rule), none.out);
  assert.ok(!none.out.includes("nerd test"), `the command that chose nothing isn't said again: ${none.out}`);
});

test("words no part has are refused as nerd's contract says: why in NERD_REFUSED, no part reported, exit 2 (crux#846)", ["standin/tests/narrow", "choose", "refuseWords", "typed", "exit"], async () => {
  const refused = async (words: string[], given: Record<string, string> = {}) => {
    const file = join(scratch, `refused-${++runs}`);
    // Run in a fresh worker so these seven contract checks add no child processes to chrome-selection (crux#881).
    const got = await stand(["narrow", ...words], { NERD_REFUSED: file, NERD_TEST: "sound", ...given }, { selection: true });
    return { ...got, why: existsSync(file) ? readFileSync(file, "utf8") : null };
  };
  const [none, chosen, option, two, alone, neither, word] = await Promise.all([
    refused(["zzz"]),
    refused(["zzz", "--chosen"]),
    refused(["TWO", "--again"]),
    refused(["two", "› runs", "--again", "--no-record"]),
    refused(["--again"]),
    refused(["zzz", "--again"]),
    refused(["two"]),
  ]);
  for (const [said, got] of Object.entries({ none, chosen, option, two, alone, neither })) {
    assert.equal(got.code, 2, `${said}: ${got.out}`);
    assert.deepEqual(got.parts, [], `${said}: no part is reported`);
    assert.equal(got.why, got.out, `${said}: what NERD_REFUSED names holds what is printed`);
    assert.match(got.why!, /^No part of narrow has the words ".*"\. Its groups: one, two\. .*\n$/, said);
  }
  for (const { why } of [none, chosen]) assert.ok(!why!.includes("nerd test") && !why!.includes("option"), why!);
  const says = (got: typeof none, end: string) => assert.ok(got.why!.endsWith(` ${end}\n`), got.why!);
  says(option, 'No part has "--again": an option goes before the test\'s name, as `nerd test --again sound TWO`.');
  says(two, 'No part has "--again" or "--no-record": an option goes before the test\'s name, as `nerd test --again --no-record sound two \'› runs\'`.');
  says(alone, 'No part has "--again": an option goes before the test\'s name, as `nerd test --again sound`.');
  // The words left would be refused too, so they are not given to run again.
  says(neither, 'No part has "--again": an option goes before the test\'s name, as `nerd test --again sound [WORDS]`.');
  assert.equal(word.code, 0, word.out);
  assert.deepEqual(word.outcomes, { "one › runs": "skipped", "two › runs": "passed" });
  assert.equal(word.why, null, "words a part has refuse nothing");
});

test("nothing changed runs all, and words run the parts that have them", ["standin/tests/narrow", "choose"], async () => {
  const all = await stand(["narrow"], { NERD_CHANGED: "" });
  assert.deepEqual(all.outcomes, { "one › runs": "passed", "two › runs": "passed" });
  const word = await stand(["narrow", "TWO"]);
  assert.deepEqual(word.outcomes, { "one › runs": "skipped", "two › runs": "passed" });
  const none = await stand(["narrow", "nothing-has-this"]);
  assert.equal(none.code, 2);
  assert.match(none.out, /No part of narrow has the words "nothing-has-this"\. Its groups: one, two/);
});

test("word filter matches printed group › title labels as a whole, across tokens, or without ›", ["standin/tests/narrow", "standin/tests/apart", "choose"], async () => {
  for (const args of [["two › runs"], ["two", "›", "runs"], ["two runs"]]) {
    const got = await stand(["narrow", ...args]);
    assert.equal(got.code, 0, `${args.join(" ")}: ${got.out}`);
    assert.deepEqual(got.outcomes, { "one › runs": "skipped", "two › runs": "passed" }, args.join(" "));
  }
  for (const args of [["apart › says one file"], ["apart", "›", "says", "one", "file"], ["apart says one file"]]) {
    const got = await stand(["apart", ...args]);
    assert.equal(got.code, 0, `${args.join(" ")}: ${got.out}`);
    assert.deepEqual(got.outcomes, ofApart(["apart › says one file"]), args.join(" "));
  }
  const miss = await stand(["narrow", "one › runs two"]);
  assert.equal(miss.code, 2);
  assert.match(miss.out, /No part of narrow has the words "one › runs two"/);
});

test("blazerChanges: both scripts, the catalog and any companion edit must agree", [], () => {
  const script = "blazer.js";
  const manifest = "custom-elements.json";
  const file = "grid.ts";
  const tag = "blazer-grid";
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const copy = (bytes: string, source: string, setup = "same", inputs: Record<string, string[]> = { [file]: [hash(source), tag] }) => {
    const body = {
      schemaVersion: "2.1.0",
      modules: [{ path: file, declarations: [{ tagName: tag }] }],
      xBlazer: { version: 1, setup: hash(setup), inputs },
    };
    const xBlazerCheck = hash(bytes + "\0" + JSON.stringify(body));
    return { [script]: bytes, [manifest]: JSON.stringify({ ...body, xBlazerCheck }) };
  };
  const before = copy("old()", "old");
  const after = copy("new()", "new");
  assert.deepEqual(blazerChanges(before, after), [tag]);
  assert.deepEqual(blazerChanges({ ...before, [file]: "old" }, { ...after, [file]: "new" }), [tag]);
  assert.equal(blazerChanges({ ...before, [file]: "old" }, { ...after, [file]: "wrong" }), null);
  assert.equal(blazerChanges(before, { ...after, [file]: "new" }), null);
  assert.equal(blazerChanges(before, { ...after, "startup.ts": "added" }), null);
  const invalidCopies: Record<string, string | null>[] = [
    {}, { [script]: "new()" }, { ...after, [script]: null }, { ...after, [script]: "other()" },
    { ...after, [manifest]: "{" }, { ...after, [manifest]: before[manifest] },
    { ...after, [manifest]: after[manifest].replace(hash("new"), hash("other")) },
    copy("changed()", "old"), copy("changed()", "new", "different"), copy("changed()", "new", "same", {}),
    copy("changed()", "new", "same", { [file]: [hash("new"), "blazer-unknown"] }),
    copy("changed()", "new", "same", { [file]: [hash("new"), tag], "extra.css": [hash("a"), tag] }),
  ];
  for (const invalid of invalidCopies) {
    assert.equal(blazerChanges(before, invalid), null);
    assert.equal(blazerChanges(invalid, before), null);
  }
});

test("blazerChanges: multiple changed inputs require verified siblings sharing one tag set", [], () => {
  const script = "blazer.js";
  const manifest = "custom-elements.json";
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const copy = (bytes: string, modules: { path: string; tag: string }[], inputs: Record<string, string[]>, setup = "same") => {
    const body = {
      schemaVersion: "2.1.0",
      modules: modules.map(({ path, tag }) => ({ path, declarations: [{ tagName: tag }] })),
      xBlazer: { version: 1, setup: hash(setup), inputs },
    };
    const xBlazerCheck = hash(bytes + "\0" + JSON.stringify(body));
    return { [script]: bytes, [manifest]: JSON.stringify({ ...body, xBlazerCheck }) };
  };
  const gridModules = [
    { path: "card-grid.ts", tag: "blazer-card-grid" },
    { path: "other.ts", tag: "blazer-other" },
  ];
  const before = copy("old()", gridModules, {
    "card-grid.ts": [hash("old ts"), "blazer-card-grid"],
    "card-grid.css": [hash("old css"), "blazer-card-grid"],
    "other.ts": [hash("same other"), "blazer-other"],
  });
  const after = copy("new()", gridModules, {
    "card-grid.ts": [hash("new ts"), "blazer-card-grid"],
    "card-grid.css": [hash("new css"), "blazer-card-grid"],
    "other.ts": [hash("same other"), "blazer-other"],
  });
  const beforeWithBoth = { ...before, "card-grid.ts": "old ts", "card-grid.css": "old css" };
  const afterWithBoth = { ...after, "card-grid.ts": "new ts", "card-grid.css": "new css" };
  assert.deepEqual(blazerChanges(beforeWithBoth, afterWithBoth), ["blazer-card-grid"]);
  // Missing sibling sources fail closed whether omitted from both sides or one side.
  assert.equal(blazerChanges(before, after), null);
  assert.equal(blazerChanges({ ...before, "card-grid.ts": "old ts" }, { ...after, "card-grid.ts": "new ts" }), null);
  assert.equal(blazerChanges({ ...before, "card-grid.ts": "old ts" }, afterWithBoth), null);
  assert.equal(blazerChanges(beforeWithBoth, { ...after, "card-grid.ts": "new ts" }), null);
  assert.equal(blazerChanges({ ...beforeWithBoth, "card-grid.css": null }, afterWithBoth), null);
  assert.equal(blazerChanges(beforeWithBoth, { ...afterWithBoth, "card-grid.css": null }), null);
  // Tampered sibling bytes or extra unedited/unknown files fail closed.
  assert.equal(blazerChanges({ ...beforeWithBoth, "card-grid.css": "wrong" }, afterWithBoth), null);
  assert.equal(blazerChanges(beforeWithBoth, { ...afterWithBoth, "card-grid.css": "wrong" }), null);
  assert.equal(blazerChanges({ ...beforeWithBoth, "card-grid.ts": "wrong" }, afterWithBoth), null);
  assert.equal(blazerChanges(beforeWithBoth, { ...afterWithBoth, "card-grid.ts": "wrong" }), null);
  assert.equal(blazerChanges({ ...beforeWithBoth, "other.ts": "same other" }, { ...afterWithBoth, "other.ts": "same other" }), null);
  assert.equal(blazerChanges(beforeWithBoth, { ...afterWithBoth, "startup.ts": "added" }), null);
  // Changing inputs with different or subset tag sets fails closed.
  const mixedAfter = copy("mixed()", gridModules, {
    "card-grid.ts": [hash("new ts"), "blazer-card-grid"],
    "card-grid.css": [hash("old css"), "blazer-card-grid"],
    "other.ts": [hash("new other"), "blazer-other"],
  });
  assert.equal(
    blazerChanges(
      { ...before, "card-grid.ts": "old ts", "other.ts": "same other" },
      { ...mixedAfter, "card-grid.ts": "new ts", "other.ts": "new other" },
    ),
    null,
  );
  const sharedModules = [
    { path: "one.ts", tag: "blazer-one" },
    { path: "two.ts", tag: "blazer-two" },
  ];
  const sharedBefore = copy("old()", sharedModules, {
    "one.ts": [hash("old ts"), "blazer-one", "blazer-two"],
    "one.css": [hash("old css"), "blazer-two", "blazer-one"],
    "two.ts": [hash("same two"), "blazer-two"],
  });
  const sharedAfter = copy("new()", sharedModules, {
    "one.ts": [hash("new ts"), "blazer-one", "blazer-two"],
    "one.css": [hash("new css"), "blazer-two", "blazer-one"],
    "two.ts": [hash("same two"), "blazer-two"],
  });
  assert.deepEqual(
    blazerChanges(
      { ...sharedBefore, "one.ts": "old ts", "one.css": "old css" },
      { ...sharedAfter, "one.ts": "new ts", "one.css": "new css" },
    ),
    ["blazer-one", "blazer-two"],
  );
  const subsetBefore = copy("old()", sharedModules, {
    "one.ts": [hash("old ts"), "blazer-one", "blazer-two"],
    "one.css": [hash("old css"), "blazer-one"],
    "two.ts": [hash("same two"), "blazer-two"],
  });
  const subsetAfter = copy("new()", sharedModules, {
    "one.ts": [hash("new ts"), "blazer-one", "blazer-two"],
    "one.css": [hash("new css"), "blazer-one"],
    "two.ts": [hash("same two"), "blazer-two"],
  });
  assert.equal(
    blazerChanges(
      { ...subsetBefore, "one.ts": "old ts", "one.css": "old css" },
      { ...subsetAfter, "one.ts": "new ts", "one.css": "new css" },
    ),
    null,
  );
});

test("a file the suite narrows runs for what its change stands for, read from git at NERD_BASE", ["standin/tests/narrow", "changesFor", "standsFor", "atBase", "choose", "short"], async () => {
  const git = (...args: string[]) => execFileSync("git", ["-C", join(here, "standin"), ...args], { encoding: "utf8" }).trim();
  const head = git("rev-parse", "HEAD");
  const read = await stand(["narrow"], { NERD_CHANGED: "serve.mjs\n", NERD_BASE: head });
  assert.equal(read.code, 0, read.out);
  assert.deepEqual(read.outcomes, { "one › runs": "skipped", "two › runs": "passed" }, read.out);
  assert.ok(read.out.includes("what changed stands for src/two/b.ts, of serve.mjs"), read.out);
  // Before serve.mjs was as it is, its narrow is given what git had then, not the tree: it stands for itself, and runs all.
  const before = `${git("log", "-1", "--format=%H", "--", "serve.mjs")}^`;
  // No base, or one git cannot read: nothing stands for another, and serve.mjs, which no part claims, runs all.
  for (const given of [{}, { NERD_BASE: "0".repeat(40) }, { NERD_BASE: before }] as Record<string, string>[]) {
    const whole = await stand(["narrow"], { NERD_CHANGED: "serve.mjs\n", ...given });
    assert.deepEqual(whole.outcomes, { "one › runs": "passed", "two › runs": "passed" }, whole.out);
    assert.ok(whole.out.includes("every group, for serve.mjs, which no part covers"), whole.out);
  }
  // What stands for nothing runs nothing, and says so, every part skipped.
  const none = await stand(["narrow"], { NERD_CHANGED: "src/nothing.ts\n", NERD_BASE: head });
  assert.equal(none.code, 0, none.out);
  assert.deepEqual(none.outcomes, { "one › runs": "skipped", "two › runs": "skipped" }, none.out);
  assert.ok(none.out.includes("0 parts in 0 groups: nothing, for what changed stands for nothing"), none.out);
});

test("what a change stands for", [], () => {
  const was = (file: string) => ({ "list.ts": "a\n", "kept.ts": "k\n" })[file] ?? null;
  const now = (file: string) => ({ "list.ts": "a\nb\n", "kept.ts": "k\n" })[file] ?? null;
  const narrow = {
    "list.ts": (before: string | null, after: string | null) => (before === "a\n" && after === "a\nb\n" ? ["b.ts", "c.ts"] : ["wrong.ts"]),
    "kept.ts": () => null,
  };
  assert.deepEqual(standsFor(["list.ts", "other.ts"], narrow, was, now), ["b.ts", "c.ts", "other.ts"], "each file in place of its own, as it was and is");
  assert.deepEqual(standsFor(["kept.ts"], narrow, was, now), ["kept.ts"], "null keeps the file itself");
  assert.deepEqual(standsFor(["list.ts", "b.ts"], narrow, was, now), ["b.ts", "c.ts"], "a file said twice is said once");
  assert.deepEqual(standsFor(["list.ts"], undefined, was, now), ["list.ts"], "no narrow, nothing changes");
});

const granular = (held: string, given: Record<string, string> = {}, words: string[] = []) => stand(["granular", ...words], { STANDIN_GRANULAR: held, ...given });

const selectGranular = (held: string, given: Record<string, string> = {}) => selectFiles("granular", { STANDIN_GRANULAR: held, ...given });

test("a granular suite with every file claimed runs, and narrows as any suite", ["standin/tests/granular", "standin/granular", "holdGranular", "claimable", "coarse"], async () => {
  const whole = await selectGranular("granular/**,!granular/loose.ts,!granular/wide.ts");
  assert.equal(whole.code, 0, whole.out);
  assert.deepEqual(Object.values(whole.outcomes), ["passed", "passed", "passed", "passed"]);
  const one = await selectGranular("granular/**,!granular/loose.ts,!granular/wide.ts", { NERD_CHANGED: "granular/a.ts\n" });
  assert.equal(one.code, 0, one.out);
  assert.equal(Object.values(one.outcomes).filter((o) => o === "passed").length, 1);
});

test("a granular suite that holds the harness's directory whole faults none of the part's own files", ["standin/tests/granular", "holdGranular", "claimable", "coarse", "ranOn"], async () => {
  // As a product's granular `files` of crux/** takes in the part's tests and stand-ins, which none of its parts claims.
  const { code, out } = await selectGranular(`${basename(here)}/**`, { STANDIN_ROOT: dirname(here) });
  assert.equal(code, 0, out);
  assert.ok(!out.includes("claimed by no part"), out);
});

test("a granular suite fails on a file no part claims, whatever changed, before Chrome starts", ["standin/tests/granular", "standin/granular", "holdGranular", "refuse", "claimable", "coarse"], async () => {
  for (const given of [{}, { NERD_CHANGED: "granular/a.ts\n" }, { NERD_CHANGED: "granular/loose.ts\n" }] as Record<string, string>[]) {
    const { code, out, parts } = await granular("granular/**,!granular/wide.ts", given);
    assert.equal(code, 1, out);
    assert.ok(out.includes("granular/loose.ts is claimed by no part"), out);
    assert.deepEqual(parts.map((r) => [r.part, r.outcome]), [["granular", "failed"]]);
    assert.match(parts[0].said!, /granular\/loose\.ts/);
  }
});

test("a granular suite fails on a file changed that its files do not name and no part claims", ["standin/tests/granular", "standin/granular", "holdGranular", "coarse"], async () => {
  const { code, out } = await granular("granular/a.ts", { NERD_CHANGED: "granular/loose.ts\n" });
  assert.equal(code, 1, out);
  assert.ok(out.includes("granular/loose.ts is claimed by no part"), out);
});

test("a granular suite skips unclaimed deleted files instead of running every part", ["standin/tests/granular", "holdGranular", "choose", "chooseGroups"], async () => {
  const onlyGone = await selectGranular("granular/**,!granular/loose.ts,!granular/wide.ts", { NERD_CHANGED: "granular/gone.ts\n" });
  assert.equal(onlyGone.code, 0, onlyGone.out);
  assert.deepEqual(onlyGone.outcomes, { "one › runs": "skipped", "two › runs": "skipped", "three › runs": "skipped", "four › runs": "skipped" });
  assert.ok(!onlyGone.out.includes("which no part covers"), onlyGone.out);
  assert.ok(onlyGone.out.includes("0 parts in 0 groups"), onlyGone.out);

  const withChanged = await selectGranular("granular/**,!granular/loose.ts,!granular/wide.ts", { NERD_CHANGED: "granular/gone.ts\ngranular/a.ts\n" });
  assert.equal(withChanged.code, 0, withChanged.out);
  assert.deepEqual(withChanged.outcomes, { "one › runs": "passed", "two › runs": "skipped", "three › runs": "skipped", "four › runs": "skipped" });
  assert.ok(!withChanged.out.includes("which no part covers"), withChanged.out);
});

test("a granular suite fails on a file that runs more than its share, but for one it shares, or what it says it may", ["standin/tests/granular", "standin/granular", "holdGranular", "coarse"], async () => {
  const wide = await granular("granular/**,!granular/loose.ts");
  assert.equal(wide.code, 1, wide.out);
  assert.ok(wide.out.includes("granular/wide.ts runs 2 of the 4 parts, more than 25%"), wide.out);
  const shared = await selectGranular("granular/**,!granular/loose.ts", { STANDIN_SHARED: "granular/wide.ts" });
  assert.equal(shared.code, 0, shared.out);
  const more = await selectGranular("granular/**,!granular/loose.ts", { STANDIN_MOST: "0.5" });
  assert.equal(more.code, 0, more.out);
});

test("words run what they say, however a granular suite stands", ["standin/tests/granular", "choose"], async () => {
  const { code, outcomes } = await granular("granular/**", {}, ["one"]);
  assert.equal(code, 0);
  assert.equal(Object.values(outcomes).filter((o) => o === "passed").length, 1);
});

test("what granular reads and judges", ["standin/granular"], () => {
  const root = join(here, "standin");
  assert.deepEqual(claimable(root, ["granular/**", "!granular/loose.ts", "!granular/wide.ts"]).filter((f) => !f.endsWith("/")).sort(), ["granular/a.ts", "granular/b.ts", "granular/c.ts", "granular/d.ts"]);
  assert.deepEqual(claimable(here, ["node_modules/**"]), [], "what is installed is no file of a suite's");
  const suite = { shared: ["s"], groups: [{ parts: [{ own: ["a", "t"] }, { own: ["b", "t"] }, { own: ["c"] }, { own: ["d"] }] }] };
  assert.deepEqual(coarse(suite, ["a", "b", "c", "d", "s"]), []);
  assert.equal(coarse(suite, ["t"]).length, 1, "half of them");
  assert.deepEqual(coarse(suite, ["t"], 0.5), [], "exactly its share is allowed");
  assert.equal(coarse(suite, ["t", "t"]).length, 1, "a file said twice is said once");
  assert.equal(coarse(suite, ["nobody"]).length, 1);
  assert.deepEqual(coarse(suite, ["crux/server/LIBRARY.md"]), [], "a library's guide needs no part");
  assert.equal(coarse(suite, ["docs/LIBRARY.md", "crux/server/README.md"]).length, 2, "no other text goes unclaimed");
});

test("claimable and holdGranular skip symlinked ignored directories such as node_modules", ["claimable", "holdGranular", "exit"], async () => {
  const [{ mkdirSync, symlinkSync }, { pathToFileURL }] = await Promise.all([import("node:fs"), import("node:url")]);
  const external = join(scratch, "symlink-external");
  mkdirSync(external, { recursive: true });
  writeFileSync(join(external, "dep.js"), "");

  const root = join(scratch, "symlink-ignored");
  const suiteDir = join(root, "tests/sym");
  mkdirSync(suiteDir, { recursive: true });
  for (const f of ["a.ts", "b.ts", "c.ts", "d.ts"]) writeFileSync(join(root, f), "");
  for (const ignored of ["node_modules", "target", ".git", "build", ".gradle"]) {
    symlinkSync(external, join(root, ignored), "dir");
  }
  assert.deepEqual(claimable(root, ["**"]).sort(), ["a.ts", "b.ts", "c.ts", "d.ts"]);

  const harnessUrl = pathToFileURL(join(here, "harness.ts")).href;
  writeFileSync(join(root, "tests/run.mjs"), `import { run } from ${JSON.stringify(harnessUrl)};\nawait run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });\n`);
  writeFileSync(join(suiteDir, "suite.mjs"), 'export default { browser: false, each: true, granular: { files: ["**", "!tests/**"] } };\n');
  writeFileSync(
    join(suiteDir, "parts.mjs"),
    [
      `import { group } from ${JSON.stringify(harnessUrl)};`,
      'const g = group("sym", { why: "check symlinks" });',
      ...["a", "b", "c", "d"].map((n) => `g("${n}", { covers: ["${n}.ts"] }, () => {});`),
    ].join("\n"),
  );
  const loaderUrl = await compiledLoader();
  const res = await new Promise<{ code: number; out: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", loaderUrl, join(root, "tests/run.mjs"), "sym", "--chosen"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code: code!, out }));
  });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /sym: 4 parts in 1 groups, 4 at a time: every group\n/);
});

test("granular makes each pattern once, however many files and parts it judges (crux#204)", ["glob", "made", "compiled"], () => {
  // Dawn's suite, as synth-exp's #580 profiled it: 267 parts, each with patterns of its own and some every part has.
  const parts = Array.from({ length: 267 }, (_, i) => ({ own: [`web/src/part${i}/**`, `web/tests/part${i}.mjs`, "web/src/common/{a,b}.ts", "!web/src/**/*.test.ts"] }));
  const suite = { shared: ["web/tests/suite.mjs", "web/tests/run.mjs"], groups: [{ parts }] };
  const files = parts.flatMap((_, i) => [`web/src/part${i}/x.ts`, `web/src/part${i}/y.ts`]);
  const Real = globalThis.RegExp;
  let made = 0;
  globalThis.RegExp = new Proxy(Real, { construct: (target, args) => (made++, Reflect.construct(target, args)) });
  try {
    assert.deepEqual(coarse(suite, files), []);
    coarse(suite, files);
  } finally {
    globalThis.RegExp = Real;
  }
  const distinct = new Set([...suite.shared, ...parts.flatMap((p) => p.own)]).size;
  assert.ok(made <= distinct, `made ${made} expressions of ${distinct} patterns, for ${files.length} files of ${parts.length} parts, twice`);
});

test("a harness in web/tests works as one at tests/, its covers from the product's root", ["standin/web", "asPath", "chooseGroups"], async () => {
  const changed = { NERD_CHANGED: "web/src/library/a.ts\n" };
  const { code, outcomes } = await stand(["nested"], changed, { runner: "web/tests/run.mjs" });
  assert.equal(code, 0);
  assert.deepEqual(outcomes, { "playback › opens": "skipped", "library › opens": "passed" });
  const shared = await stand(["nested"], { NERD_CHANGED: "web/tests/run.mjs\n" }, { runner: "web/tests/run.mjs" });
  assert.deepEqual(shared.outcomes, { "library › opens": "passed", "playback › opens": "passed" });
});

const apart = (changed: string) => selectFiles("apart", { NERD_CHANGED: `${changed}\n` });
const ofApart = (ran: string[]) => Object.fromEntries(["apart › says one file", "apart › says more", "apart › says none", "wide › says its own", "other › says its own"].map((p) => [p, ran.includes(p) ? "passed" : "skipped"]));

test("a change to what a part says runs that part of its group, and the group's others are reported skipped", ["standin/tests/apart", "chooseGroups", "short"], async () => {
  for (const [file, ran] of [
    ["src/mine.ts", ["apart › says one file", "apart › says more"]],
    ["src/more/deep/a.ts", ["apart › says more"]],
    ["src/wide/a.ts", ["wide › says its own"]],
    ["src/apart/a.ts", ["apart › says none"]],
  ] as const) {
    const { code, outcomes, out } = await apart(file);
    assert.equal(code, 0, out);
    assert.deepEqual(outcomes, ofApart([...ran]), file);
  }
  const some = (await apart("src/more/deep/a.ts")).out;
  assert.ok(some.includes("1 parts in 1 groups") && some.includes("apart (1 of its 3), for src/more/deep/a.ts"), some);
  assert.ok((await apart("src/wide/a.ts")).out.includes("wide, for src/wide/a.ts"), "a group all of whose parts run is named alone");
});

test("a part's file is its own too: a change to it runs every part in it and no other, and what all share runs all", ["standin/tests/apart", "standin/src/nobody.ts", "standin/src/more/README.md", "standin/src/wide/b.ts", "chooseGroups"], async () => {
  const all = ofApart(Object.keys(ofApart([])));
  assert.deepEqual((await apart("tests/apart/parts.mjs")).outcomes, ofApart(["apart › says one file", "apart › says more", "apart › says none", "wide › says its own"]));
  assert.deepEqual((await apart("tests/apart/other.mjs")).outcomes, ofApart(["other › says its own"]));
  for (const [file, why] of [
    ["src/shared.ts", "which they all share"],
    ["tests/apart/suite.mjs", "which they all share"],
    ["src/nobody.ts", "which no part covers"],
    ["src/more/README.md", "which no part covers"],
    // The group's covers, which its one part put aside: nothing would run for it.
    ["src/wide/b.ts", "which no part covers"],
  ]) {
    const { outcomes, out } = await apart(file);
    assert.deepEqual(outcomes, all, file);
    assert.ok(out.includes(`every group, for ${file}, ${why}`), `${file} in ${out}`);
  }
});

test("a part's covers hold in a suite that goes each, and words and nothing changed run it as ever", ["standin/tests/apartall", "chooseGroups", "choose"], async () => {
  const { code, outcomes } = await stand(["apartall"], { NERD_CHANGED: "src/mine.ts\n" });
  assert.equal(code, 0);
  assert.deepEqual(outcomes, { "suite's › says none": "skipped", "suite's › says its own": "passed" });
  assert.deepEqual((await stand(["apartall"], { NERD_CHANGED: "" })).outcomes, { "suite's › says its own": "passed", "suite's › says none": "passed" });
  assert.deepEqual((await stand(["apartall", "says none"], { NERD_CHANGED: "src/mine.ts\n" })).outcomes, { "suite's › says its own": "skipped", "suite's › says none": "passed" });
});

test("a part that says its covers in a group that shares a page is refused, not run with the rest", ["standin/tests/together", "standin/tests/together-each", "cannotShare"], async () => {
  for (const suite of ["together", "together-each"]) {
    const { code, out, parts } = await stand([suite], { NERD_CHANGED: "src/mine.ts\n" });
    assert.notEqual(code, 0, suite);
    assert.match(out, /shares\.mjs: a part says its covers, and its group shares one page: say `each`/, suite);
    assert.deepEqual(parts, [], suite);
  }
});

const order = async (seed: string) => (await stand(["order", "--seed", seed])).parts.map((p) => p.part);

test("the same seed gives the same order, of groups and of the parts in each, and says it", ["standin/tests/order", "numbers", "shuffled", "hash", "ordered"], async () => {
  const first = await order("7");
  assert.deepEqual(await order("7"), first);
  assert.equal(first.length, 16);
  assert.notDeepEqual(await order("8"), first);
  const said = await stand(["order"]);
  const given = said.out.match(/Seed (\d+) \(`nerd test stand-in -- --seed \1`/)?.[1];
  assert.ok(given, said.out);
  assert.deepEqual(await order(given), said.parts.map((p) => p.part));
});

test("a group's parts go in the order they went among the rest, with words too", ["standin/tests/order", "ordered", "choose"], async () => {
  const of = (parts: string[]) => parts.filter((p) => p.startsWith("east ›"));
  const among = of(await order("7"));
  const alone = await stand(["order", "east", "--seed", "7"]);
  assert.deepEqual(of(alone.parts.filter((p) => p.outcome === "passed").map((p) => p.part)), among);
});

test("one at a time, a group that goes alone still runs first, whatever the seed puts it, and the line says so (crux#586)", ["standin/tests/lonely", "ordered", "run"], async () => {
  const given = ["1", "2", "3", "4", "5", "6", "7", "8"];
  for (const n of given) {
    const { code, out, parts } = await stand(["lonely", "--seed", n]);
    assert.equal(code, 0, out);
    const ran = parts.map((p) => p.part);
    assert.equal(ran.length, 10, out);
    assert.deepEqual(ran.slice(0, 2).map((p) => p.split(" › ")[0]), ["bench", "bench"], `${n}: ${ran.join(", ")}`);
    assert.match(out, /lonely: 10 parts in 5 groups \(bench first, alone\):/, out);
  }
});

test("about four side by side on one Chrome, each on a page of its own, what goes alone first, the longest first", ["standin/tests/sides", "longestFirst", "places", "current", "contextFor"], async () => {
  const sides = async (name: string, given: Record<string, string> = {}) => {
    const log = join(scratch, name);
    const { code, out, outcomes } = await stand(["sides", "--seed", "1"], { STANDIN_LOG: log, ...given });
    assert.equal(code, 0, out);
    assert.equal(Object.values(outcomes).filter((o) => o === "passed").length, 8);
    return readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  const began = await sides("sides");
  assert.deepEqual(began.slice(0, 2).map((b) => b.name), ["first", "first"]);
  assert.equal(Math.max(...began.slice(2).map((b) => b.running)), 4);
  assert.equal(new Set(began.filter((b) => b.chrome).map((b) => b.chrome)).size, 1, "one Chrome");
  // The two that have to wait for the first four. Said to be the longest, as nerd hands it over, they are not left to
  // the end; the others have not passed yet, and count as their limit, ten seconds. The first four begin at once.
  const last = began.slice(-2).map((b) => b.name);
  const usual = join(scratch, "usual");
  writeFileSync(usual, last.map((name, i) => `${JSON.stringify({ part: `${name} › meets`, seconds: 100 - i })}\n`).join(""));
  const longest = await sides("longest", { NERD_USUAL: usual, STANDIN_BROWSER: "0" });
  assert.deepEqual(longest.slice(2, 6).map((b) => b.name).filter((name) => last.includes(name)).sort(), [...last].sort(), "the longest first");
});

test("parts side by side take Chrome's one trace in turn, each whole, and one a part left going or detached from is ended for the next (crux#211)", ["standin/tests/traces", "lastTrace", "takeTrace", "tracesOf", "tracesHeld", "oneTrace", "tracing", "tracesInTurn", "endTraces"], async () => {
  const log = join(scratch, "traces");
  const { code, out, outcomes, one } = await stand(["traces", "--seed", "1"], { STANDIN_LOG: log });
  assert.equal(code, 1, out);
  assert.match(one("left › leaves its trace going").said ?? "", /left going on purpose/);
  const passed = ["a", "b", "c", "d"].map((g) => `${g} › traces`).concat(["detached › detaches with its trace going"]);
  for (const part of passed) assert.equal(outcomes[part], "passed", `${part}: ${out}`);
  // No trace began while another was going: each one's from is followed by its own to.
  const traces = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(traces.length, 12, JSON.stringify(traces));
  assert.deepEqual(traces.slice(0, 4).map((t) => t.name).sort(), ["detached", "detached", "left", "left"], "the two alone first");
  for (let i = 0; i < traces.length; i += 2) assert.deepEqual([traces[i].trace, traces[i + 1].trace, traces[i + 1].name], ["from", "to", traces[i].name], JSON.stringify(traces));
});

// Its suite of openings, and of waits told of as they go on, whose `waiting` is half a second: each case reads it.
let openingRun: ReturnType<typeof stand> | undefined;
const openings = () => (openingRun ??= stand(["opening"], { FORCE_COLOR: "0" }));

test("a wait as a page opens is not held to less than the opening is, and a hung opening says what it waited for", ["standin/tests/opening/groups.mjs", "standin/tests/opening/suite.mjs", "within", "Overran", "waitedFor", "waitOf", "FURTHEST", "opened", "waitsPast"], async () => {
  const { code, out, one } = await openings();
  assert.equal(code, 1, out);
  assert.equal(one("kept › opens").outcome, "passed", out);
  const hung = /its page did not open: the page was still (?:opening|starting) after (?:[\d.]+s, its limit|[^,]+: its 2s limit, stretched as the machine kept it from running [\d.]+s), /;
  for (const [name, waited] of [
    ["waits › opens", /waiting for locator\('#never'\)/],
    ["starts › opens", /waiting for locator\('#never'\)/],
    ["navigates › opens", /navigating to "[^"]*never"/],
  ] as const) {
    const part = one(name);
    assert.equal(part.outcome, "failed", out);
    assert.match(part.said!, hung, out);
    assert.match(part.said!, waited, out);
  }
}, "first");

test("a wait that goes on is told of before its limit ends it, once, with what it waits for, its line and its page's text, and fails nothing (crux#775)", ["standin/tests/opening", "tellsWaits", "askedFor", "showing", "SHOWS", "piece", "heldTo", "hearCalls", "calling", "opened"], async () => {
  const { out, one } = await openings();
  const lines = out.split("\n");
  /** The one line that tells of a wait of `name`, which came before the line that says how `name` ended. */
  const told = (name: string, ended: string, as = "") => {
    const at = lines.flatMap((line, i) => (line.startsWith(`waiting  ${name}${as}: `) ? [i] : []));
    assert.equal(at.length, 1, `${name} in ${out}`);
    assert.ok(at[0] < lines.findIndex((line) => line.startsWith(`${ended}  ${name}  `) || line === `${ended}  ${name}`), out);
    return lines[at[0]];
  };
  for (const [name, said] of [
    ["an element", /: [\d.]+s in locator\.waitFor, for getByRole\('heading', \{ name: 'Come' \}\), at tests\/opening\/told\.mjs:\d+:\d+\. Its page says "a light word a drawn word a given word"$/],
    ["two at once", /: [\d.]+s in page\.waitForEvent, for event "popup", at tests\/opening\/told\.mjs:\d+:\d+, and in page\.waitForFunction, for \(\) => window\.came, at tests\/opening\/told\.mjs:\d+:\d+\. Its page shows no text$/],
    ["a poll", /: [\d.]+s with nothing new asked of its page, last page\.evaluate, for window\.came, at looks \(tests\/opening\/told\.mjs:\d+:\d+\)\. Its page says "a page"$/],
    ["a page that does not answer", /: [\d.]+s in page\.goto, for http:\/\/127\.0\.0\.1:\d+\/slow, at tests\/opening\/told\.mjs:\d+:\d+\. Its page did not answer in 2s$/],
    ["a long page, and another", /\. Its page says "The start of it\. (?:word )+\w* … \w* (?:word )+The end of it\."; another page says "the other"$/],
  ] as const) {
    assert.equal(one(`told › ${name}`).outcome, "passed", out);
    assert.match(told(`told › ${name}`, "ok  "), said);
  }
  assert.ok(told("told › a long page, and another", "ok  ").length < 700, "a piece of its text, not all");
  assert.doesNotMatch(out, /waiting {2}told › a quick one/);
  const both = lines.filter((line) => line.startsWith("waiting  told › a poll beside an event told of before it: "));
  assert.deepEqual(both.map((line) => /: [\d.]+s (in page\.waitForEvent|with nothing new)/.exec(line)?.[1]), ["in page.waitForEvent", "with nothing new"], out);
  assert.match(told("waits › opens", "FAIL", ", as its page opens"), /in page\.waitForSelector, for locator\('#never'\), at .*tests\/opening\/groups\.mjs:\d+:\d+.*\. Its page says "a page"$/);
});

test("a stall stretching a short call or pause past waiting emits no waiting line, and a wait after a stall is still told of (crux#885)", ["standin/tests/opening", "tellsWaits", "hearCalls", "heldTo", "keeping", "sightings"], async () => {
  const { out, one } = await openings();
  for (const name of ["a short call", "a pause between calls", "a wait after a stall"]) {
    assert.equal(one(`stalled › ${name}`).outcome, "passed", out);
  }
  assert.doesNotMatch(out, /waiting {2}stalled › a short call:/);
  assert.doesNotMatch(out, /waiting {2}stalled › a pause between calls:/);
  assert.match(out, /^waiting {2}stalled › a wait after a stall: [\d.]+s in page\.waitForFunction, for window\.came, at tests\/opening\/told\.mjs:\d+:\d+\. Its page says "a page"$/m);
});

test("run outside nerd, it says so; --list needs no nerd", ["standin/tests/narrow", "standin/tests/apart", "exit"], async () => {
  const { NERD_TEST: _, ...outside } = env;
  const run = (args: string[]) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      const child = spawn(process.execPath, [...process.execArgv, join(here, "standin/tests/run.mjs"), ...args], { env: outside, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => resolve({ code: code!, out }));
    });
  const refused = await run(["narrow"]);
  assert.equal(refused.code, 2);
  assert.match(refused.out, /`nerd test narrow \[WORDS\]`/);
  const listed = await run(["narrow", "--list"]);
  assert.equal(listed.code, 0);
  assert.match(listed.out, /narrow: 2 groups, 2 parts/);
  assert.match(listed.out, /covers src\/one\/\*\*, !src\/one\/README\.md, tests\/narrow\/one\.mjs/);
  const each = await run(["apart", "--list"]);
  assert.match(each.out, /says one file\n\s+why: a stand-in's; covers src\/mine\.ts, tests\/apart\/parts\.mjs\n/);
  assert.match(each.out, /says none\n\s+why: a stand-in's\n/);
});

test("--list drains stdout over 64 KB when piped to a slow reader", ["exit"], async () => {
  const [{ mkdirSync }, { pathToFileURL }] = await Promise.all([import("node:fs"), import("node:url")]);
  const root = join(scratch, "big-list");
  const suiteDir = join(root, "tests/big");
  mkdirSync(suiteDir, { recursive: true });
  const harnessUrl = pathToFileURL(join(here, "harness.ts")).href;
  writeFileSync(join(root, "tests/run.mjs"), `import { run } from ${JSON.stringify(harnessUrl)};\nawait run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });\n`);
  writeFileSync(join(suiteDir, "suite.mjs"), "export default { browser: false };\n");
  writeFileSync(
    join(suiteDir, "groups.mjs"),
    [
      `import { group } from ${JSON.stringify(harnessUrl)};`,
      'for (let g = 0; g < 60; g++) {',
      '  const test = group(`group-${g}`, { covers: [`src/group-${g}/**`], why: "x".repeat(80) });',
      '  for (let p = 0; p < 25; p++) test(`part-${p}`, () => {});',
      "}",
    ].join("\n"),
  );
  const loaderUrl = await compiledLoader();
  const { NERD_TEST: _, ...outside } = env;
  const { code, out, err } = await new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", loaderUrl, join(root, "tests/run.mjs"), "big", "--list"], {
      env: outside,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
      child.stdout.pause();
      setTimeout(() => child.stdout.resume(), 1);
    });
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code: code!, out, err }));
  });
  assert.equal(code, 0, err);
  assert.ok(Buffer.byteLength(out, "utf8") > 128 * 1024, `expected >128 KB output, got ${Buffer.byteLength(out, "utf8")}`);
  assert.match(out, /^big: 60 groups, 1500 parts;/);
  assert.match(out, /\ngroup-59\s+\(covers src\/group-59\/\*\*, tests\/big\/groups\.mjs\)\n[\s\S]*\n  part-24\n/);
});

test("--list and --chosen end quietly with status 0 when their reader closes the pipe after one line", ["quietWhenClosed"], async () => {
  const [{ mkdirSync }, { pathToFileURL }] = await Promise.all([import("node:fs"), import("node:url")]);
  // More than a pipe holds, so that the runner is still writing when the reader goes, as under `| head -n 1`.
  const root = join(scratch, "closed-pipe");
  const suiteDir = join(root, "tests/big");
  mkdirSync(suiteDir, { recursive: true });
  const harnessUrl = pathToFileURL(join(here, "harness.ts")).href;
  writeFileSync(join(root, "tests/run.mjs"), `import { run } from ${JSON.stringify(harnessUrl)};\nawait run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });\n`);
  writeFileSync(join(suiteDir, "suite.mjs"), "export default { browser: false };\n");
  writeFileSync(
    join(suiteDir, "groups.mjs"),
    [
      `import { group } from ${JSON.stringify(harnessUrl)};`,
      "for (let g = 0; g < 60; g++) {",
      '  const test = group(`group-${g}`, { covers: [`src/group-${g}/**`], why: "x".repeat(80) });',
      '  for (let p = 0; p < 25; p++) test(`part-${p} ${"y".repeat(60)}`, () => {});',
      "}",
    ].join("\n"),
  );
  const loaderUrl = await compiledLoader();
  const { NERD_TEST: _, ...outside } = env;
  const firstLine = (flag: string) =>
    new Promise<{ code: number | null; signal: string | null; line: string; err: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", loaderUrl, join(root, "tests/run.mjs"), "big", flag], { env: outside, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => {
        out += d;
        if (out.includes("\n")) child.stdout.destroy();
      });
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code, signal) => resolve({ code, signal, line: out.split("\n")[0], err }));
    });
  for (const [flag, first] of [
    ["--list", /^big: 60 groups, 1500 parts;/],
    ["--chosen", /^  group-\d+ › part-\d+ y+$/],
  ] as const) {
    const { code, signal, line, err } = await firstLine(flag);
    assert.match(line, first, flag);
    assert.equal(signal, null, `${flag} was killed by ${signal}: ${err}`);
    assert.equal(code, 0, `${flag}: ${err}`);
    assert.doesNotMatch(err, /EPIPE|\n\s+at /, `${flag} printed a stack trace`);
  }
});

test("--chosen prints chosen parts without NERD_TEST, serve, or Chrome, and checks words and granular",["standin/tests/narrow", "standin/tests/apart", "standin/tests/granular", "standin/granular", "choose", "holdGranular", "exit"], async () => {
  const [{ mkdirSync }, { pathToFileURL }] = await Promise.all([import("node:fs"), import("node:url")]);
  const loaderUrl = await compiledLoader();
  const { NERD_TEST: _, ...outside } = env;
  const run = (runner: string, args: string[], given: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", loaderUrl, runner, ...args], {
        env: { ...outside, CHROME: "/bin/false", ...given },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (code) => resolve({ code: code!, out: `${stderr}${stdout}`, stdout, stderr }));
    });
  const standinRun = join(here, "standin/tests/run.mjs");

  const usage = await run(standinRun, ["--chosen"]);
  assert.equal(usage.code, 2, usage.out);
  assert.match(usage.out, /\[--list\] \[--chosen\]/);

  const changed = await run(standinRun, ["narrow", "--chosen"], { NERD_CHANGED: "src/one/a.ts\n" });
  assert.equal(changed.code, 0, changed.out);
  // stdout is the chosen parts alone, as nerd's selects reads it (nerd#2432); the summary is stderr's.
  assert.equal(changed.stdout, "  one › runs\n");
  assert.equal(changed.stderr, "narrow: 1 parts in 1 groups: one, for src/one/a.ts\n");

  const head = execFileSync("git", ["-C", join(here, "standin"), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const narrowed = await run(standinRun, ["narrow", "--chosen"], { NERD_CHANGED: "serve.mjs\n", NERD_BASE: head });
  assert.equal(narrowed.code, 0, narrowed.out);
  assert.match(narrowed.stderr, /what changed stands for src\/two\/b\.ts, of serve\.mjs/);
  assert.match(narrowed.stderr, /narrow: 1 parts in 1 groups: two, for src\/two\/b\.ts\n$/);
  assert.equal(narrowed.stdout, "  two › runs\n");

  const empty = await run(standinRun, ["narrow", "--chosen"], { NERD_CHANGED: "src/nothing.ts\n", NERD_BASE: head });
  assert.equal(empty.code, 0, empty.out);
  assert.match(empty.stderr, /narrow: 0 parts in 0 groups: nothing, for what changed stands for nothing/);
  assert.equal(empty.stdout, "", "a change that runs no part prints nothing on stdout, which nerd's selects takes as none");
  const gone = await run(standinRun, ["narrow", "--chosen"], { NERD_CHANGED: "src/elsewhere/gone.ts\n" });
  assert.equal(gone.code, 0, gone.out);
  assert.match(gone.stderr, /narrow: 0 parts in 0 groups: nothing, for src\/elsewhere\/gone\.ts, which is gone/);
  assert.equal(gone.stdout, "");

  const worded = await run(standinRun, ["apart", "--chosen", "one", "file"]);
  assert.equal(worded.code, 0, worded.out);
  assert.equal(worded.stderr, 'apart: 1 parts in 1 groups: the parts with "one file"\n');
  assert.equal(worded.stdout, "  apart › says one file\n");

  const missingWord = await run(standinRun, ["narrow", "--chosen", "nothing-has-this"]);
  assert.equal(missingWord.code, 2, missingWord.out);
  assert.match(missingWord.out, /No part of narrow has the words "nothing-has-this"/);
  assert.equal(missingWord.stdout, "");

  const coarseRun = await run(standinRun, ["granular", "--chosen"], { STANDIN_GRANULAR: "granular/**,!granular/wide.ts" });
  assert.equal(coarseRun.code, 1, coarseRun.out);
  assert.match(coarseRun.out, /granular\/loose\.ts is claimed by no part/);
  assert.equal(coarseRun.stdout, "");

  // A suite whose serve() throws and whose browser is Chrome (CHROME=/bin/false) never starts either under --chosen.
  const root = join(scratch, "chosen-no-launch");
  const suiteDir = join(root, "tests/dry");
  mkdirSync(suiteDir, { recursive: true });
  const harnessUrl = pathToFileURL(join(here, "harness.ts")).href;
  writeFileSync(join(root, "tests/run.mjs"), `import { run } from ${JSON.stringify(harnessUrl)};\nawait run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });\n`);
  writeFileSync(join(suiteDir, "suite.mjs"), 'export default { serve() { throw new Error("serve must not run"); } };\n');
  writeFileSync(
    join(suiteDir, "groups.mjs"),
    [
      `import { group } from ${JSON.stringify(harnessUrl)};`,
      'const alpha = group("alpha", { covers: ["src/alpha/**"], why: "dry-run" });',
      'alpha("first", () => { throw new Error("part must not run"); });',
      'const beta = group("beta", { covers: ["src/beta/**"], why: "dry-run" });',
      'beta("second", () => { throw new Error("part must not run"); });',
      'console.log("a suite module says this as it loads");',
    ].join("\n"),
  );
  const dryRun = join(root, "tests/run.mjs");
  const wholeDry = await run(dryRun, ["dry", "--chosen"]);
  assert.equal(wholeDry.code, 0, wholeDry.out);
  assert.equal(wholeDry.stdout, "  alpha › first\n  beta › second\n", "what a suite module prints goes to stderr, not among the parts");
  assert.equal(wholeDry.stderr, "a suite module says this as it loads\ndry: 2 parts in 2 groups, 2 at a time: every group\n");
  const oneDry = await run(dryRun, ["dry", "--chosen"], { NERD_CHANGED: "src/beta/file.ts\n" });
  assert.equal(oneDry.code, 0, oneDry.out);
  assert.equal(oneDry.stdout, "  beta › second\n");
  assert.match(oneDry.stderr, /dry: 1 parts in 1 groups: beta, for src\/beta\/file\.ts\n$/);
});

test("group limit applies to its parts and part limit overrides it, in --list and at runtime", ["exit", "within", "Overran"], async () => {
  const [{ mkdirSync }, { pathToFileURL }] = await Promise.all([import("node:fs"), import("node:url")]);
  const root = join(scratch, "group-limit");
  const suiteDir = join(root, "tests/limits");
  mkdirSync(suiteDir, { recursive: true });
  const harnessUrl = pathToFileURL(join(here, "harness.ts")).href;
  writeFileSync(join(root, "tests/run.mjs"), `import { run } from ${JSON.stringify(harnessUrl)};\nawait run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });\n`);
  writeFileSync(join(suiteDir, "suite.mjs"), "export default { browser: false, limit: 0.05, each: true };\n");
  writeFileSync(
    join(suiteDir, "groups.mjs"),
    [
      `import { group } from ${JSON.stringify(harnessUrl)};`,
      'const limited = group("limited", { limit: 0.2, why: "group limit" });',
      'limited("inherits group limit", () => new Promise(() => undefined));',
      'limited("part overrides group limit", { limit: 0.05 }, () => new Promise(() => undefined));',
      'const plain = group("plain", { why: "suite limit" });',
      'plain("uses suite limit", () => new Promise(() => undefined));',
      'plain("part overrides suite limit", { limit: 0.15 }, () => new Promise(() => undefined));',
    ].join("\n"),
  );
  const loaderUrl = await compiledLoader();
  const spawnSuite = (args: string[], given: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", loaderUrl, join(root, "tests/run.mjs"), "limits", ...args], {
        env: { ...env, ...given },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => resolve({ code: code!, out }));
    });

  const listed = await spawnSuite(["--list"]);
  assert.equal(listed.code, 0, listed.out);
  assert.match(listed.out, /inherits group limit\n\s+why: group limit; limit 0\.2s\n/);
  assert.match(listed.out, /part overrides group limit\n\s+why: group limit; limit 0\.05s\n/);
  assert.match(listed.out, /uses suite limit\n\s+why: suite limit\n/);
  assert.match(listed.out, /part overrides suite limit\n\s+why: suite limit; limit 0\.15s\n/);

  const report = join(scratch, "group-limit-report");
  const ran = await spawnSuite([], { NERD_TEST: "stand-in", NERD_REPORT: report });
  assert.equal(ran.code, 1, ran.out);
  const parts: Reported[] = readFileSync(report, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const saidFor = (name: string) => parts.find((p) => p.part === name)?.said ?? "";
  assert.match(saidFor("limited › inherits group limit"), /after 0\.2s, its limit|its 0\.2s limit/);
  assert.match(saidFor("limited › part overrides group limit"), /after 0\.05s, its limit|its 0\.05s limit/);
  assert.match(saidFor("plain › uses suite limit"), /after 0\.05s, its limit|its 0\.05s limit/);
  assert.match(saidFor("plain › part overrides suite limit"), /after 0\.15s, its limit|its 0\.15s limit/);
});

test("group and test reject unknown options when loading a suite", ["GROUP_OPTION_KEYS", "PART_OPTION_KEYS", "checkOptionKeys"], async () => {
  const [{ mkdirSync }, { pathToFileURL }] = await Promise.all([import("node:fs"), import("node:url")]);
  const loaderUrl = await compiledLoader();
  const harnessUrl = pathToFileURL(join(here, "harness.ts")).href;
  const loadBad = async (name: string, body: string) => {
    const root = join(scratch, `bad-opt-${name}`);
    const suiteDir = join(root, "tests/bad");
    mkdirSync(suiteDir, { recursive: true });
    writeFileSync(join(root, "tests/run.mjs"), `import { run } from ${JSON.stringify(harnessUrl)};\nawait run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });\n`);
    writeFileSync(join(suiteDir, "suite.mjs"), "export default { browser: false };\n");
    writeFileSync(join(suiteDir, "groups.mjs"), `import { group } from ${JSON.stringify(harnessUrl)};\n${body}\n`);
    return await new Promise<{ code: number; out: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", loaderUrl, join(root, "tests/run.mjs"), "bad", "--list"], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => resolve({ code: code!, out }));
    });
  };

  const badGroup = await loadBad("group", 'group("bad", { why: "check", timeout: 30 });');
  assert.notEqual(badGroup.code, 0);
  assert.match(badGroup.out, /group "bad" has unknown option "timeout"/);

  const badPart = await loadBad("part", 'const t = group("ok", { why: "check" });\nt("bad part", { bogus: true }, () => {});');
  assert.notEqual(badPart.code, 0);
  assert.match(badPart.out, /"bad part" has unknown option "bogus"/);
});

/** What `--list` prints of a suite, as data: each group's name and covers, and each part's title and the covers it says. */
function listed(out: string) {
  const groups: { name: string; own: string[]; parts: { title: string; own?: string[] }[] }[] = [];
  for (const line of out.split("\n")) {
    const header = line.match(/^(\S.*?) {2}\(covers (.*)\)$/);
    const title = line.match(/^ {2}(\S.*)$/);
    const why = line.match(/^ {6}why: .*?(?:; covers (.*))?$/);
    if (header) groups.push({ name: header[1], own: header[2].split(", "), parts: [] });
    else if (title) groups.at(-1)!.parts.push({ title: title[1] });
    else if (why && why[1]) groups.at(-1)!.parts.at(-1)!.own = why[1].split(", ");
  }
  return groups;
}

/** What `fn` starts while it runs, counted in its own async context, so that what the cases beside it start is not:
 * child processes (Chrome among them, as launch starts one), servers listening, and exits. */
async function startedBy<T>(fn: () => Promise<T>) {
  const [{ AsyncLocalStorage }, cp, { syncBuiltinESMExports }, net] = await Promise.all([import("node:async_hooks"), import("node:child_process"), import("node:module"), import("node:net")]);
  const seen = new AsyncLocalStorage<{ children: string[]; listens: number; exits: number }>();
  const store = { children: [] as string[], listens: 0, exits: 0 };
  const kinds = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const;
  const cjs = cp.default as unknown as Record<string, (...args: unknown[]) => unknown>;
  const was = Object.fromEntries(kinds.map((k) => [k, cjs[k]]));
  for (const k of kinds) cjs[k] = (...args: unknown[]) => (seen.getStore()?.children.push(String(args[0])), was[k](...args));
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function (this: InstanceType<typeof net.Server>, ...args: unknown[]) {
    if (seen.getStore()) seen.getStore()!.listens++;
    return (listen as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof listen;
  const exit = process.exit;
  process.exit = ((code?: number) => {
    if (!seen.getStore()) return exit(code);
    seen.getStore()!.exits++;
    throw new Error(`exited with ${code}`);
  }) as typeof process.exit;
  // Named imports of node:child_process, the harness's among them, take the counting functions too.
  syncBuiltinESMExports();
  try {
    const value = await seen.run(store, fn);
    return { value, children: store.children.length, browsers: store.children.filter((c) => /chrom/i.test(c) || c === process.env.CHROME).length, listens: store.listens, exits: store.exits };
  } finally {
    for (const k of kinds) cjs[k] = was[k];
    net.Server.prototype.listen = listen;
    process.exit = exit;
    syncBuiltinESMExports();
  }
}

/** A suite as read, without its functions: what selection and --list go by. */
const shape = (suite: Suite) => ({
  name: suite.name,
  shared: suite.shared,
  groups: suite.groups.map((g) => ({ name: g.name, file: g.file, own: g.own, parts: g.parts.map((p) => ({ title: p.title, why: p.why, own: p.own, covers: p.covers })) })),
});

test("readSuite gives the groups and parts --list prints, starting nothing, and again in the same process (crux#599)", ["standin/tests/apart", "standin/tests/narrow", "readSuite", "chooseGroups"], async () => {
  const at = { root: join(here, "standin"), tests: join(here, "standin/tests") };
  for (const name of ["apart", "narrow"]) {
    const { value: suite, children, browsers, listens, exits } = await startedBy(() => readSuite(at, name));
    assert.deepEqual({ children, browsers, listens, exits }, { children: 0, browsers: 0, listens: 0, exits: 0 }, name);
    const { code, out } = await stand([name, "--list"]);
    assert.equal(code, 0, out);
    const list = listed(out);
    assert.ok(list.length >= 2, `${name}: --list read as ${JSON.stringify(list)} from ${out}`);
    assert.deepEqual(
      suite.groups.map((g) => ({ name: g.name, own: g.own, parts: g.parts.map((p) => ({ title: p.title, ...(p.covers ? { own: p.own } : {}) })) })),
      list,
      name,
    );
    for (const g of suite.groups) {
      assert.equal(g.file, join(at.tests, name, g.own.at(-1)!.split("/").at(-1)!), `${name}: ${g.name}'s file`);
      for (const p of g.parts) if (!p.covers) assert.deepEqual(p.own, g.own, `${name}: ${g.name} › ${p.title} goes by its group's`);
    }
    assert.ok(suite.shared.includes("tests/run.mjs") && suite.shared.includes(`tests/${name}/suite.mjs`), JSON.stringify(suite.shared));
    const again = await readSuite(at, name);
    assert.deepEqual(shape(again), shape(suite), `${name}, read again`);
    assert.notEqual(again.groups[0], suite.groups[0], "read afresh, not handed the first read's groups");
  }
  const apart = await readSuite(at, "apart");
  assert.deepEqual(chooseGroups(apart, ["src/wide/a.ts"]).chosen.map(({ group, parts }) => [group.name, parts.map((p) => p.title)]), [["wide", ["says its own"]]]);
});

test("readSuite refuses what run refuses, leaves nothing for the next read, and reads a file as it is now (crux#599)", ["standin/tests/together", "standin/tests/together-each", "readSuite", "cannotShare", "cannotTab"], async () => {
  const [{ mkdirSync }, { pathToFileURL }] = await Promise.all([import("node:fs"), import("node:url")]);
  const at = { root: join(here, "standin"), tests: join(here, "standin/tests") };
  for (const name of ["together", "together-each"]) await assert.rejects(readSuite(at, name), /shares\.mjs: a part says its covers, and its group shares one page: say `each`/, name);

  const root = join(scratch, "read-again");
  const dir = join(root, "tests/changes");
  mkdirSync(dir, { recursive: true });
  const harnessUrl = pathToFileURL(join(here, "harness.ts")).href;
  writeFileSync(join(root, "tests/run.mjs"), "");
  writeFileSync(join(dir, "suite.mjs"), "export default { browser: false };\n");
  const groups = (body: string) => writeFileSync(join(dir, "groups.mjs"), `import { group } from ${JSON.stringify(harnessUrl)};\n${body}\n`);
  const names = async () => (await readSuite({ root, tests: join(root, "tests") }, "changes")).groups.map((g) => [g.name, g.own, g.parts.map((p) => p.title)]);
  groups('group("one", { why: "a stand-in\'s", covers: ["src/one"] })("a", () => {});\ngroup("one", { why: "a stand-in\'s" })("b", () => {});');
  await assert.rejects(readSuite({ root, tests: join(root, "tests") }, "changes"), /groups\.mjs: two groups called "one"/);
  groups('group("one", { why: "a stand-in\'s", covers: ["src/one"] })("a", () => {});\nthrow new Error("half read");');
  await assert.rejects(readSuite({ root, tests: join(root, "tests") }, "changes"), /half read/);
  groups('group("one", { why: "a stand-in\'s", covers: ["src/one"] })("a", () => {});');
  assert.deepEqual(await names(), [["one", ["src/one", "tests/changes/groups.mjs"], ["a"]]], "the half-read file's group is not this read's");
  groups('group("two", { why: "a stand-in\'s", covers: ["src/two"] })("b", () => {});');
  assert.deepEqual(await names(), [["two", ["src/two", "tests/changes/groups.mjs"], ["b"]]]);
  // Every group that cannot be as it says is said in the one refusal, each part of it by name, and one that can be is not (crux#860).
  groups('for (const name of ["one", "two"]) {\n  const test = group(name, { why: "a stand-in\'s" });\n  test("a", { covers: ["src/a"] }, () => {});\n  test("b", () => {});\n  test("c", { covers: ["src/c"] }, () => {});\n}\ngroup("tab", { why: "a stand-in\'s", tab: true })("d", () => {});\ngroup("fine", { why: "a stand-in\'s", each: true })("e", { covers: ["src/e"] }, () => {});');
  const file = join(dir, "groups.mjs");
  const shares = (name: string) => `${file}: a part says its covers, and its group shares one page: say \`each\`\n    ${name} › a\n    ${name} › c`;
  await assert.rejects(readSuite({ root, tests: join(root, "tests") }, "changes"), { message: `${shares("one")}\n${shares("two")}\n${file}: its group is on a tab, which only a reader's Chrome has: say \`chrome: { reader: true }\`` });
  await assert.rejects(readSuite({ root, tests: join(root, "tests"), runner: join(root, "elsewhere.mjs") }, "changes"), /elsewhere\.mjs is not there/);
});

test("planWaves: places early cases in wave 1 and first cases ahead of the rest in wave 2", [], () => {
  const sample: [string, string[], () => void, Wave?][] = [
    ["regular a", [], () => {}],
    ["early a", [], () => {}, "early"],
    ["first a", [], () => {}, "first"],
    ["regular b", [], () => {}],
  ];
  const [w1, w2] = planWaves(sample);
  assert.deepEqual(w1.map(([n]) => n), ["early a"]);
  assert.deepEqual(w2.map(([n]) => n), ["first a", "regular a", "regular b"]);
  const renamed = sample.map(([n, c, f, w]) => [n === "early a" ? "early renamed" : n, c, f, w] as (typeof sample)[number]);
  assert.deepEqual(planWaves(renamed)[0].map(([n]) => n), ["early renamed"]);
  const [allEarly, allWave2] = planWaves(cases);
  assert.ok(allEarly.length > 0 && allEarly.every(([, , , w]) => w === "early"));
  const firstUntagged = allWave2.findIndex(([, , , w]) => !w);
  assert.ok(firstUntagged > 0 && allWave2.slice(0, firstUntagged).every(([, , , w]) => w === "first"));
  assert.ok(allWave2.slice(firstUntagged).every(([, , , w]) => !w));
  assert.equal(allEarly.length + allWave2.length, cases.length);
});

// What takes no run to judge.

const suite = {
  shared: ["src/shared.ts", "crux/chrome"],
  groups: [
    { name: "one", parts: [{ own: ["src/one/**"] }] },
    { name: "two", parts: [{ own: ["src/{two,three}.ts", "!src/two.ts"] }] },
  ],
};
const names = (changed: string[]) => chooseGroups(suite, changed).chosen.map((c) => c.group.name);

test("chooseGroups: the harness's own files are shared, and patterns read as nerd's", ["glob"], () => {
  assert.deepEqual(names(["src/one/deep/a.ts"]), ["one"]);
  assert.deepEqual(names(["src/three.ts"]), ["two"]);
  assert.deepEqual(names(["crux/chrome/harness.ts"]), ["one", "two"]);
  assert.deepEqual(names(["src/two.ts"]), ["one", "two"], "taken back by !, it is claimed by no group");
  assert.deepEqual(names([]), ["one", "two"]);
  assert.deepEqual(names(["src/one/a.ts", "src/three.ts"]), ["one", "two"]);
  const gone = chooseGroups(suite, ["src/gone.ts"], () => false);
  assert.deepEqual(gone.chosen, [], "a deleted unclaimed file runs nothing");
  assert.match(gone.because, /^nothing, for src\/gone\.ts/);
  const mixed = chooseGroups(suite, ["src/gone.ts", "src/three.ts"], (f) => f !== "src/gone.ts");
  assert.deepEqual(mixed.chosen.map((c) => c.group.name), ["two"]);
  assert.equal(mixed.because, "two, for src/three.ts");
  assert.deepEqual(chooseGroups(suite, ["src/one/gone.ts"], () => false).chosen.map((c) => c.group.name), ["one"], "a deleted file still claimed runs its group");
});

test("chooseGroups: a library's guide, which no test reads, runs nothing (crux#834)", ["isGuide"], () => {
  const guides = ["crux/chrome/LIBRARY.md", "crux/server/LIBRARY.md"];
  const alone = chooseGroups(suite, guides);
  assert.deepEqual(alone.chosen, [], "shared by all, or claimed by none");
  assert.equal(alone.because, "nothing, for crux/chrome/LIBRARY.md, crux/server/LIBRARY.md, which no test reads");
  assert.deepEqual(names([...guides, "src/three.ts"]), ["two"], "and what changed beside it runs what it did");
  assert.deepEqual(names(["src/LIBRARY.md"]), ["one", "two"], "a project's own file of the name is no guide of crux's");
});

test("ranOn: of the part's directory, only what a suite runs on; the rest of the root as it was", [], () => {
  const changed = ["crux/chrome/harness.ts", "crux/chrome/harness.test.mts", "crux/chrome/standin/web/index.html", "crux/chrome/package-lock.json", "crux/chromeless.ts", "src/a.ts"];
  assert.deepEqual(ranOn(changed, "crux/chrome"), ["crux/chrome/harness.ts", "crux/chrome/package-lock.json", "crux/chromeless.ts", "src/a.ts"]);
  assert.deepEqual(ranOn(changed, "../elsewhere"), changed, "a harness outside the root takes nothing of it");
});

test("a suite whose test covers part of the harness's code fails, naming the rest; one that covers it all, or none, runs (crux#797)", ["holdCovers", "refuse", "choose", "exit"], async () => {
  const { mkdirSync } = await import("node:fs");
  // A product, with the part copied as it takes it, as what a test covers is said from the product's root.
  const root = mkdtempSync(join(scratch, "covers-"));
  mkdirSync(join(root, "crux/chrome"), { recursive: true });
  mkdirSync(join(root, "tests/page"), { recursive: true });
  for (const file of runsOn) cpSync(join(here, file), join(root, "crux/chrome", file));
  writeFileSync(join(root, "tests/run.mjs"), 'import { run } from "../crux/chrome/harness.ts";\nawait run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });\n');
  writeFileSync(join(root, "tests/page/suite.mjs"), "export default { browser: false };\n");
  writeFileSync(join(root, "tests/page/parts.mjs"), 'import { group } from "../../crux/chrome/harness.ts";\ngroup("one", { covers: ["src"], why: "a stand-in\'s" })("runs", () => {});\n');
  // Each a test of its own in one nerd.toml, whose name is not its suite's.
  const all = sampling().map((file) => `crux/chrome/${file}`);
  const covers: Record<string, string[] | null> = {
    two: ["src", "crux/chrome/{harness,launch}.ts"],
    four: ["src", ...all],
    whole: ["src", "crux/chrome", "!crux/chrome/standin"],
    none: ["src", "crux/chrome/package.json"],
    unsaid: null,
  };
  writeFileSync(join(root, "nerd.toml"), Object.entries(covers).map(([name, said]) => `[[test]]\nname = "${name}"\n${said ? `covers = ${JSON.stringify(said)}\n` : ""}`).join("\n"));
  const tsx = import.meta.resolve("tsx");
  const go = async (test: string, ...args: string[]) => {
    const report = join(root, `report-${[test, ...args].join("-")}`);
    const child = spawn(process.execPath, ["--import", tsx, "tests/run.mjs", "page", ...args], { cwd: root, env: { ...env, NERD_TEST: test, NERD_REPORT: report }, stdio: ["ignore", "pipe", "pipe"] });
    let [out, err] = ["", ""];
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const code = await new Promise((resolve) => child.on("close", resolve));
    const parts: Reported[] = existsSync(report) ? readFileSync(report, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    return { code, out, err, parts };
  };
  const missing = "the test two in nerd.toml covers crux/chrome/harness.ts, crux/chrome/launch.ts, but not crux/chrome/time.ts, crux/chrome/choose.ts: add what it misses to its covers, or cover crux/chrome whole";
  const [two, chosen, worded, ...rest] = await Promise.all([go("two"), go("two", "--chosen"), go("two", "one"), ...["four", "whole", "none", "unsaid", "elsewhere"].map((test) => go(test))]);
  assert.equal(two.code, 1, two.out + two.err);
  assert.deepEqual(two.parts, [{ part: "covers", seconds: 0, outcome: "failed", said: missing }], `nothing of the suite ran: ${two.err}`);
  assert.ok(two.err.includes(missing), two.err);
  // As nerd's selects asks: a fault is no suite with nothing to run.
  assert.equal(chosen.code, 1, chosen.out + chosen.err);
  assert.equal(chosen.out, "");
  for (const { code, out, err, parts } of [worded, ...rest]) {
    assert.equal(code, 0, out + err);
    assert.deepEqual(parts.map((p) => [p.part, p.outcome]), [["one › runs", "passed"]]);
  }
});

test("halfCovered: some of the harness's code and not the rest, whatever files it is split into", ["glob"], () => {
  const sampled = ["harness.ts", "time.ts", "choose.ts", "launch.ts"].map((file) => `crux/chrome/${file}`);
  const misses = (...covers: string[]) => halfCovered({ sampled }, covers)?.misses.map((file) => basename(file)) ?? null;
  assert.deepEqual(misses("crux/chrome/{harness,launch}.ts"), ["time.ts", "choose.ts"]);
  assert.deepEqual(misses("crux/chrome/launch.ts"), ["harness.ts", "time.ts", "choose.ts"]);
  assert.deepEqual(misses("crux/chrome", "!crux/chrome/time.ts"), ["time.ts"], "one taken back is missed");
  for (const all of [["crux/chrome"], ["crux/**"], ["crux/chrome/*.ts", "!crux/chrome/*.test.mts"], sampled]) assert.equal(misses(...all), null, all.join());
  for (const none of [[], ["src"], ["crux/chrome/ready.sh", "crux/chrome/package.json"], ["crux/chrome", "!crux/chrome"]]) assert.equal(misses(...none), null, `none: ${none.join()}`);
  assert.deepEqual(halfCovered({ sampled: [...sampled, "crux/chrome/next.ts"] }, sampled)?.misses, ["crux/chrome/next.ts"], "the next file it is split into");
  assert.equal(halfCovered({}, ["crux/chrome"]), null, "a suite that says none runs on none");
});

test("coversIn: a test's covers as nerd.toml says them, and nothing it can't read taken for none", ["STATEMENT", "TOKEN"], () => {
  const toml = [
    'name = "product" # its [[test]] = "no table"',
    'covers = ["not a test\'s"]',
    "",
    "[[test]]",
    'name = "page"',
    "run = \'\'\'sh run.sh \"[\"",
    "[[test]]",
    'name = "no table either"',
    "\'\'\'",
    "covers = [",
    '  "src/[a]#b", # a "comment" with ] in it',
    "  'web/**',",
    "",
    '  "!web/\\u0061.md",',
    "]",
    'limit = "1m"',
    "[test.env]",
    'covers = "a variable"',
    "  [[ test ]]  # spaced",
    '  covers = ["one", "two"]',
    '  name = "after"',
    "[[test]]",
    'name = "all"',
    "[[intuition]]",
    'name = "speed"',
    'covers = ["probe"]',
  ];
  for (const end of ["\n", "\r\n"]) {
    const text = toml.join(end);
    assert.deepEqual(coversIn(text, "page"), ["src/[a]#b", "web/**", "!web/a.md"]);
    assert.deepEqual(coversIn(text, "after"), ["one", "two"]);
    for (const none of ["all", "speed", "product", "no table either", "nobody"]) assert.equal(coversIn(text, none), null, none);
  }
  assert.throws(() => coversIn('[[test]]\nname = "page"\ncovers = ["src\n]\n', "page"), /nerd\.toml, line 3: the harness can't read it, to know what the test page covers/);
  assert.throws(() => coversIn("[[test]]\nno key\n", "page"), /line 2/);
});

test("runsOn: every file of the part's own that the harness imports, and each there", [], () => {
  for (const name of runsOn.filter((f) => f.endsWith(".ts"))) {
    const imports = [...readFileSync(join(here, name), "utf8").matchAll(/^(?:import|export) [^;]*? from "\.\/([^"]+)";/gm)].map((m) => m[1]);
    for (const imported of imports) assert.ok(runsOn.includes(imported), `${name} imports ${imported}, which runsOn leaves out`);
  }
  for (const name of runsOn) assert.ok(existsSync(join(here, name)), name);
});

test("chooseGroups: the harness's own code runs one part of each group, the same for the same change (crux#622)", ["glob", "sampling"], () => {
  assert.deepEqual(sampling(["harness.ts", "launch.ts", "ready.sh", "package.json", "package-lock.json"]), ["harness.ts", "launch.ts"]);
  assert.deepEqual(sampling(), sampling(runsOn), "of runsOn when not said");
  const many = (name: string, n: number) => ({ name, parts: Array.from({ length: n }, (_, i) => ({ title: `${name} ${i}`, own: [`src/${name}/${i}.ts`] })) });
  const suite = { shared: ["src/shared.ts", "crux/chrome/harness.ts", "crux/chrome/package.json"], sampled: ["crux/chrome/harness.ts"], groups: [many("a", 10), many("b", 7), many("c", 1)] };
  const titles = (changed: string[], salt = "") => chooseGroups(suite, changed, () => true, salt).chosen.flatMap((c) => c.parts.map((p) => p.title));
  const sampled = chooseGroups(suite, ["crux/chrome/harness.ts"], () => true, "one");
  assert.deepEqual(sampled.chosen.map((c) => c.parts.length), [1, 1, 1], "one part of each group, 3 of 18");
  assert.match(sampled.because, /^one part of each group, for crux\/chrome\/harness\.ts, the harness's own code/);
  assert.deepEqual(titles(["crux/chrome/harness.ts"], "one"), titles(["crux/chrome/harness.ts"], "one"), "the same change runs the same parts");
  const salts = Array.from({ length: 20 }, (_, i) => titles(["crux/chrome/harness.ts"], `change ${i}`).join());
  assert.ok(new Set(salts).size > 1, "another change runs others");
  const mixed = chooseGroups(suite, ["crux/chrome/harness.ts", "src/a/3.ts", "src/a/4.ts"], () => true, "one");
  assert.ok(mixed.chosen[0].parts.length >= 2 && mixed.chosen[0].parts.length <= 3, "what a change claims, beside the group's one");
  assert.ok(["a 3", "a 4"].every((t) => mixed.chosen[0].parts.some((p) => p.title === t)));
  assert.match(mixed.because, /^a \(\d of its 10\), b \(1 of its 7\), c, for src\/a\/3\.ts, src\/a\/4\.ts; and one part of each group, for crux\/chrome\/harness\.ts/);
  assert.equal(titles(["crux/chrome/harness.ts", "src/shared.ts"]).length, 18, "beside a file all share, all run");
  assert.equal(titles(["crux/chrome/package.json"]).length, 18, "what installs Playwright is no code of the harness's: all run");
  assert.equal(titles(["crux/chrome/harness.ts", "src/nobody.ts"]).length, 18, "beside a file no part claims, all run");
  assert.equal(chooseGroups({ shared: suite.shared, groups: suite.groups }, ["crux/chrome/harness.ts"]).chosen.flatMap((c) => c.parts).length, 18, "a suite that says nothing sampled runs all");
});

// What harness.ts exported on Dec 17, 2026, before it was split (crux#615), and since: a product imports each from it, so none goes.
const EXPORTED = {
  values: ["FURTHEST", "Inconclusive", "NEAR", "Overran", "RealTime", "STALLED", "STRETCH", "Skip", "TOGETHER", "cannotShare", "cannotTab", "chooseGroups", "claimable", "coarse", "counted", "covered", "current", "delayed", "firstFrame", "flags", "group", "held", "inTime", "longestFirst", "ordered", "pause", "ranOn", "reach", "readSuite", "run", "runnerArgs", "runsOn", "sampling", "standsFor", "took", "verdict", "vite", "within", "worst"],
  types: ["Chosen", "Group", "Here", "Late", "Options", "Part", "Recording", "RunnerArgs", "Span", "Suite"],
};

test("harness.ts exports every name it exported before it was split, and no other", [], async () => {
  const values = Object.keys(await import("./harness.ts")).sort();
  assert.deepEqual(values, [...EXPORTED.values].sort());
  // Types are gone by the time it runs: read from the text, as `export type X` or in an `export type { … }`.
  const text = readFileSync(join(here, "harness.ts"), "utf8");
  const types = [
    ...[...text.matchAll(/^export type ([\w$]+)/gm)].map((m) => m[1]),
    ...[...text.matchAll(/^export type \{([^}]*)\}/gm)].flatMap((m) => m[1].split(",").map((n) => n.trim()).filter(Boolean)),
  ].sort();
  assert.deepEqual(types, [...EXPORTED.types].sort());
});

test("granular: a failed one fails the run under any --test-name-pattern, saying so", [], async () => {
  // A copy of the part, its node_modules linked, with a file beside harness.ts that no case claims and an unclaimed
  // declaration in harness.ts.
  const copy = mkdtempSync(join(scratch, "stray-"));
  cpSync(here, copy, { recursive: true, filter: (from) => basename(from) !== "node_modules" });
  symlinkSync(join(here, "node_modules"), join(copy, "node_modules"));
  writeFileSync(join(copy, "harness.ts.orig"), readFileSync(join(here, "harness.ts")));
  writeFileSync(join(copy, "harness.ts"), `${readFileSync(join(here, "harness.ts"), "utf8")}\nexport function unclaimedForTest() {}\n`);
  const child = spawn(join(here, "node_modules/.bin/tsx"), ["--test", "--test-reporter=spec", "--test-name-pattern=took: as nerd says it", "harness.test.mts"], { cwd: copy, env, stdio: ["ignore", "pipe", "pipe"] });
  let [out, err] = ["", ""];
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.notEqual(code, 0, `a run whose granular failed passed:\n${out}${err}`);
  assert.match(out + err, /granular: the test runs more than a change touches:\n\s*harness\.ts\.orig is claimed by no case/);
  assert.match(out, /took: as nerd says it .*# granular failed: harness\.ts\.orig is claimed by no case: claim it in the cases that test it; harness\.ts's unclaimedForTest is claimed by no case: claim it in the cases that test it/);
});

test("chooseGroups: each part by its own patterns, and only what a part claims is claimed", ["glob"], () => {
  const [wide, narrow, both, took] = [{ own: ["src/a"] }, { own: ["src/a/one.ts"] }, { own: ["src/a/one.ts", "src/b", "!src/b/old.ts"] }, { own: ["src/c.ts"] }];
  const suite = { shared: ["src/shared.ts"], groups: [{ name: "first", parts: [wide, narrow, both] }, { name: "second", parts: [took] }] };
  const parts = (...changed: string[]) => chooseGroups(suite, changed).chosen.flatMap((c) => c.parts);
  const all = [wide, narrow, both, took];
  assert.deepEqual(parts("src/a/one.ts"), [wide, narrow, both]);
  assert.deepEqual(parts("src/a/two.ts"), [wide]);
  assert.deepEqual(parts("src/b/new.ts"), [both]);
  assert.deepEqual(parts("src/a/two.ts", "src/c.ts"), [wide, took], "more than one file, each its parts");
  assert.deepEqual(parts("src/b/new.ts", "src/a/two.ts"), [wide, both], "and in the group's order");
  assert.deepEqual(parts("src/b/old.ts"), all, "taken back by !, it is claimed by no part");
  assert.deepEqual(parts("src/a/two.ts", "src/nobody.ts"), all, "one no part claims, beside one that is");
  assert.deepEqual(parts("src/a/two.ts", "src/shared.ts"), all, "one all share, beside one that is not");
  assert.deepEqual(parts(), all);
  assert.deepEqual(chooseGroups(suite, ["src/c.ts"]).chosen.map((c) => c.group.name), ["second"], "a group with no part called for is not chosen");
});

test("runnerArgs: every flag the harness takes is out of the suite's name and words, wherever it is given (crux#621)", ["flags"], () => {
  assert.ok(Object.keys(flags).length >= 3, "the harness takes --list, --chosen and --seed at least");
  for (const [flag, value] of Object.entries(flags)) {
    const spelled = value ? [flag, "42"] : [flag];
    for (const argv of [[...spelled, "pages", "a", "b"], ["pages", ...spelled, "a", "b"], ["pages", "a", "b", ...spelled]]) {
      const read = runnerArgs(argv);
      assert.equal(read.name, "pages", `${argv.join(" ")}: the suite`);
      assert.deepEqual(read.words, ["a", "b"], `${argv.join(" ")}: only the words`);
      assert.equal(read.given[flag], value ? "42" : true, `${argv.join(" ")}: the flag, given`);
    }
  }
  // All of them at once, as nerd's selects and a seed's rerun give them.
  const all = runnerArgs(["--chosen", "pages", "--seed", "7", "sky", "--list"]);
  assert.deepEqual({ name: all.name, words: all.words, listing: all.listing, choosing: all.choosing, seed: all.seed, runs: all.runs }, { name: "pages", words: ["sky"], listing: true, choosing: true, seed: "7", runs: false });
  assert.deepEqual(runnerArgs(["pages", "sky"]), { name: "pages", words: ["sky"], listing: false, choosing: false, runs: true, given: {} });
  assert.equal(runnerArgs(["pages", "--chosen"]).runs, false, "--chosen runs nothing");
  assert.equal(runnerArgs(["pages", "--list"]).runs, false, "--list runs nothing");
  assert.deepEqual(runnerArgs([]), { name: "", words: [], listing: false, choosing: false, runs: true, given: {} });
});

test("runnerArgs: a flag added to the harness's table reaches a runner that reads it, with nothing changed in the runner (crux#621)", ["flags"], () => {
  // A runner as reverie's would be with the export: it reads the suite and words, and names no flag.
  const runner = (argv: string[], table = flags) => {
    const { name, words } = runnerArgs(argv, table);
    return { name, words };
  };
  const later = { ...flags, "--later": false, "--later-by": true };
  assert.deepEqual(runner(["pages", "sky", "--later", "--later-by", "3"], later), { name: "pages", words: ["sky"] });
  assert.deepEqual(runnerArgs(["--later-by", "3", "pages", "--later"], later).given, { "--later-by": "3", "--later": true });
  // The same line read with the harness's table now: an unknown flag stays a word, as run reads it, so the table is the
  // one place a flag is learned.
  assert.deepEqual(runner(["pages", "sky", "--later"]), { name: "pages", words: ["sky", "--later"] });
});

test("cannotTab: what a tab cannot be", [], () => {
  const [reader, group, size] = [{ chrome: { reader: true } }, { parts: [{}] }, { width: 390, height: 844 }];
  assert.equal(cannotTab(reader, group), null);
  assert.match(cannotTab({}, group)!, /only a reader's Chrome/);
  assert.match(cannotTab({ chrome: { reader: false } }, group)!, /only a reader's Chrome/);
  assert.match(cannotTab({ ...reader, browser: false }, group)!, /only a reader's Chrome/);
  for (const [suite, of] of [
    [{ ...reader, context: {} }, group],
    [{ ...reader, viewport: size }, group],
    [reader, { ...group, context: {} }],
    [reader, { ...group, viewport: size }],
    [reader, { parts: [{}, { context: {} }] }],
  ] satisfies Parameters<typeof cannotTab>[]) {
    assert.match(cannotTab(suite, of)!, /takes no context or viewport/);
  }
});

test("cannotShare: each part that says its own context or covers where its group shares one page, by name (crux#860)", [], () => {
  const own = [{ title: "none" }, { title: "covers", covers: ["src/a.ts"] }, { title: "covers nothing", covers: [] }, { title: "context", context: {} }];
  const says = (what: string) => `a part says its ${what}, and its group shares one page: say \`each\``;
  const both = [says("context"), "    deck › context", says("covers"), "    deck › covers", "    deck › covers nothing"].join("\n");
  for (const suite of [undefined, false, true])
    for (const each of [undefined, false, true]) {
      const said = (parts: typeof own) => cannotShare({ each: suite }, { name: "deck", each, parts });
      const shares = !(each ?? suite);
      assert.equal(said(own), shares ? both : null, `suite ${suite}, group ${each}`);
      assert.equal(said(own.slice(0, 2)), shares ? `${says("covers")}\n    deck › covers` : null, `covers alone: suite ${suite}, group ${each}`);
      assert.equal(said(own.slice(0, 1)), null, "a part that says neither");
    }
});

test("covered: as nerd.toml's", ["glob", "made", "compiled"], () => {
  assert.equal(covered(["src/*.ts"], "src/a.ts"), true);
  assert.equal(covered(["src/*.ts"], "src/deep/a.ts"), false);
  assert.equal(covered(["src/**/*.ts"], "src/deep/a.ts"), true);
  assert.equal(covered(["src"], "src/deep/a.ts"), true);
  assert.equal(covered(["src", "!src/deep"], "src/deep/a.ts"), false);
  assert.equal(covered(["src", "!src/deep", "src/deep/a.ts"], "src/deep/a.ts"), true);
  assert.equal(covered(["src.ts"], "srcxts"), false);
});

test("longestFirst: by what nerd says, and one not timed by its limit", [], () => {
  const unit = (name: string, ...titles: string[]) => ({ group: { name }, parts: titles.map((title) => ({ title })) });
  const units = [unit("short", "a"), unit("new", "a"), unit("long", "a", "b")];
  const usual = { "short › a": 1, "long › a": 40, "long › b": 41 };
  assert.deepEqual(longestFirst(units, usual, () => 10).map((u) => u.group.name), ["long", "new", "short"]);
});

test("ordered: a seed's order, whichever parts are left of a group", ["numbers", "shuffled", "hash"], () => {
  const parts = ["a", "b", "c", "d", "e", "f"];
  const group = { name: "g", parts };
  const some = ["b", "c", "d", "e"];
  for (const seed of [1, 2, 3, 4, 5]) {
    const all = ordered([{ group, parts }], seed)[0].parts;
    assert.deepEqual(ordered([{ group, parts: some }], seed)[0].parts, all.filter((p) => some.includes(p)));
  }
});

/** A wait of `ms` a tenth of a second long, from `from`. */
const span = (from: number, ms: number): Span => ({ from, to: from + 100, ms });

test("verdict: only a judgment of real time, only on a machine that stalled", ["Tally"], () => {
  const on = (failure: Error | null, kept: number) => verdict(failure, [span(5000, kept)], 0, 10_000);
  assert.equal(on(null, 500), "passed");
  assert.equal(on(new RealTime("late"), 500), "inconclusive");
  assert.equal(on(new RealTime("late"), STALLED), "inconclusive");
  assert.equal(on(new RealTime("late"), STALLED - 1), "failed");
  assert.equal(on(new Error("wrong"), 500), "failed");
  assert.equal(on(new Skip("no fixture"), 0), "skipped");
  assert.equal(on(new Inconclusive("the GPU"), 0), "inconclusive");
  assert.equal(verdict(new RealTime("late"), [], 0, 10_000), "failed");
});

test("verdict: a quiet machine's waits over a long part excuse nothing", ["Tally", "most"], () => {
  const quiet = Array.from({ length: 170 }, (_, i) => span(i * 100, 0.5)); // 85 ms over 17 s
  assert.equal(verdict(new RealTime("late"), quiet, 0, 17_000), "failed");
  assert.equal(verdict(new RealTime("late"), [...quiet, span(8000, STALLED)], 0, 17_000), "inconclusive");
  const late = [{ at: 8100, ms: 90 }, { at: 12_100, ms: 90 }];
  assert.equal(verdict(new RealTime("late", late), [...quiet, span(8000, 500)], 0, 17_000), "failed");
  assert.equal(verdict(new RealTime("late", late), [...quiet, span(8000, 500), span(12_000, 500)], 0, 17_000), "inconclusive");
  assert.equal(verdict(new RealTime("late", []), [span(8000, 500)], 0, 17_000), "failed");
});

/** What threads waited in a tenth of a second from `from`, each by its id, beside `ms` of the run's as a whole. */
const waits = (from: number, threads: Record<number, number>, ms = 0): Span => ({ ...span(from, ms), threads: Object.entries(threads).map(([id, waited]) => [Number(id), waited]) });

test("worst, held: one thread's waits are added up, and no other's to them, nor to the run's as a whole (crux#753)", ["Tally", "most"], () => {
  const both = (spans: Span[], kept: number) => {
    assert.equal(worst(spans, 0, 10_000), kept);
    assert.equal(held({ at: 1000, ms: 1000 }, spans), kept >= STALLED);
  };
  both([waits(300, { 7: STALLED }, 5)], STALLED);
  both([waits(300, { 7: 10 }), waits(500, { 7: 10 }), waits(700, { 7: 10 })], 30);
  both([waits(300, { 7: 10 }), waits(500, { 8: 11 }), waits(700, { 9: 10 })], 11);
  both([waits(300, { 7: 20, 8: 20, 9: 20 }, 9), waits(500, {}, 9)], 20);
  both([waits(300, { 7: 20 }, 25), waits(500, { 7: 4 }, 6)], 31);
  assert.equal(worst([waits(0, { 7: 20 }), waits(TOGETHER, { 7: 15 }), waits(TOGETHER + 100, { 8: 5 })], 0, 10_000), 20, "no more than a second apart");
  assert.equal(verdict(new RealTime("late"), Array.from({ length: 100 }, (_, i) => waits(i * 100, { [i % 5]: 10 })), 0, 10_000), "failed", "many threads that each waited a little");
});

test("keeping: what one thread waited since, however little the run as a whole was kept (crux#753)", ["gathered", "most", "Tally"], () => {
  const [before, long] = [wall() - 1000, 3_600_000];
  seen.push(waits(before, { [-1]: 2 * long }));
  const waited = keeping();
  assert.ok(waited() < long, "what was kept before is not counted");
  seen.push(waits(wall(), { [-1]: long / 2, [-2]: long }), waits(wall(), { [-1]: long }));
  assert.equal(waited(), 1.5 * long);
});

test("most, worst, held, verdict: overlapping oversleep and CPU pressure take max, not sum (crux#896)", ["Tally", "most"], () => {
  const overlap: Span[] = [
    { from: 1000, to: 1090, ms: 80, by: "oversleep" },
    { from: 1000, to: 1100, ms: 80, by: "pressure" },
  ];
  assert.equal(most(overlap), 80);
  assert.equal(worst(overlap, 0, 2000), 80);
  assert.equal(held({ at: 1050, ms: 160 }, overlap), true);
  assert.equal(most([{ from: 1000, to: 1090, ms: 80, by: "oversleep" }, span(1000, 80)]), 80);
  assert.equal(most([{ from: 1000, to: 1090, ms: 80, by: "oversleep" }, { from: 1000, to: 1100, ms: 50, by: "pressure" }]), 80);
  assert.equal(most([{ from: 1000, to: 1090, ms: 50, by: "oversleep" }, { from: 1000, to: 1100, ms: 80, by: "pressure" }]), 80);
  assert.equal(most([{ from: 1000, to: 1090, ms: 60, by: "oversleep" }, { from: 1000, to: 1100, ms: 50, by: "pressure", threads: [[7, 90]] }]), 90);

  const small: Span[] = [
    { from: 1000, to: 1030, ms: 20, by: "oversleep" },
    { from: 1000, to: 1100, ms: 20, by: "pressure" },
  ];
  assert.equal(most(small), 20);
  assert.equal(worst(small, 0, 2000), 20);
  assert.equal(held({ at: 1050, ms: 100 }, small), false);
  assert.equal(verdict(new RealTime("late"), small, 0, 2000), "failed");
  assert.equal(verdict(new RealTime("late", [{ at: 1050, ms: 100 }]), small, 0, 2000), "failed");

  const sleptOnly: Span[] = [
    { from: 1000, to: 1030, ms: 20, by: "oversleep" },
    { from: 1100, to: 1130, ms: 15, by: "oversleep" },
  ];
  assert.equal(most(sleptOnly), 35);
  assert.equal(verdict(new RealTime("late"), sleptOnly, 0, 2000), "inconclusive");

  const cpuOnly: Span[] = [
    { from: 1000, to: 1100, ms: 20, by: "pressure" },
    { from: 1100, to: 1200, ms: 15, by: "pressure" },
  ];
  assert.equal(most(cpuOnly), 35);
  assert.equal(verdict(new RealTime("late"), cpuOnly, 0, 2000), "inconclusive");

  assert.equal(
    worst(
      [
        { from: 0, to: 100, ms: 20, by: "oversleep" },
        { from: 500, to: 600, ms: 15, by: "pressure" },
        { from: TOGETHER, to: TOGETHER + 100, ms: 20, by: "pressure" },
      ],
      0,
      2000,
    ),
    35,
    "sliding window removes each span from its own source",
  );
});

test("keeping: never double-counts overlapping CPU pressure and oversleep, while keeping each alone (crux#896)", ["gathered", "most", "Tally", "keeping"], () => {
  const from = wall() + 60_000;
  let [cpu, slept] = [10, 500];
  const waited = keeping(() => cpu, () => slept, from);
  assert.equal(waited(), 0);
  cpu += 80;
  slept += 80;
  assert.equal(waited(), 80);

  let [cpuOnly, sleptFlat] = [10, 500];
  const waitedCpu = keeping(() => cpuOnly, () => sleptFlat, from);
  cpuOnly += 100;
  assert.equal(waitedCpu(), 100);

  let [cpuFlat, sleptOnly] = [500, 10];
  const waitedSlept = keeping(() => cpuFlat, () => sleptOnly, from);
  sleptOnly += 100;
  assert.equal(waitedSlept(), 100);

  const saved = seen.splice(0);
  try {
    const waitedSeen = keeping(() => 0, () => 0, from);
    seen.push(
      { from, to: from + 90, ms: 80, by: "oversleep" },
      { from, to: from + 100, ms: 80, by: "pressure" },
    );
    assert.equal(waitedSeen(), 80);
  } finally {
    seen.splice(0, seen.length, ...saved);
  }
});

test("worst: the most kept together, while the part went on", ["Tally"], () => {
  assert.equal(worst([], 0, 1000), 0);
  const spans = [span(0, 10), span(900, 10), span(TOGETHER, 15), span(5000, 12)];
  assert.equal(worst(spans, 0, 10_000), 25);
  assert.equal(worst([...spans].reverse(), 0, 10_000), 25, "in whatever order they were seen");
  assert.equal(worst(spans, 4000, 10_000), 12);
  assert.equal(worst(spans, 0, 500), 10);
  assert.equal(worst([{ from: 0, to: 4000, ms: 3990 }], 2000, 2500), 3990, "a stall longer than that counts whole");
});

test("held: kept near the moment, for as long as stalls it, or half its length where that is less", ["Tally", "most"], () => {
  const moment = { at: 1000, ms: 200 };
  assert.equal(held(moment, [span(850, STALLED)]), true);
  assert.equal(held(moment, [span(850, STALLED - 1)]), false);
  assert.equal(held(moment, [span(800, STALLED / 2), span(900, STALLED / 2)]), true, "added up");
  assert.equal(held({ at: 1000, ms: 20 }, [span(950, 10)]), true);
  assert.equal(held({ at: 1000, ms: 20 }, [span(950, 9)]), false);
  assert.equal(held(moment, [span(1000 + NEAR - 1, 500)]), true);
  assert.equal(held(moment, [span(1000 + NEAR, 500)]), false);
  assert.equal(held(moment, [span(800 - NEAR - 99, 500)]), true);
  assert.equal(held(moment, [span(800 - NEAR - 100, 500)]), false);
  assert.equal(held({ at: 1000, ms: 0 }, []), false, "nothing kept delays nothing");
});

test("within: a limit stretches on a machine that kept the run, and a hang past that still fails", ["took"], async () => {
  const never = new Promise<void>(() => undefined);
  await assert.rejects(within(never, 0.01, "still going", () => 0), /still going after 0\.01s, its limit/);
  let kept = 0;
  const stalled = within(never, 0.01, "still going", () => (kept += 40));
  await assert.rejects(stalled, /still going after [\d.]+s: its 0\.01s limit, stretched as the machine kept it from running [\d.]+s/);
  assert.equal(await within(Promise.resolve("done"), 1, "still going", () => 0), "done");
});

/** Work held to `seconds` that is done once `within` has judged the last of its `looks`, the first being as it is called.
 * Each says the time, in ms, and what the machine had kept by then. Its clock is the looks', not the machine's, and no
 * timer ends the work: one a busy machine fires late judges nothing (#610, #833). */
async function endsAtLast(seconds: number, looks: [at: number, kept: number][]) {
  let [taken, time, done] = [0, 0, (_: string) => undefined as void];
  const work = new Promise<string>((resolve) => (done = resolve));
  const waited = () => {
    const [at, kept] = looks[Math.min(taken++, looks.length - 1)];
    time = at;
    if (taken === looks.length) queueMicrotask(() => done("done")); // after a look that ends it
    return kept;
  };
  assert.equal(await within(work, seconds, "still going", waited, undefined, () => time), "done");
  assert.equal(taken, looks.length);
}

test("within: a stall counted just after the limit came still stretches it", [], async () => {
  // Limit 200 ms, stretched 700 ms, the work done in 400 ms; the thread has not counted the stall at the first look there.
  await endsAtLast(0.2, [[0, 0], [200, 0], [200, 100], [400, 100]]);
});

test("within: a part the machine held past three times its limit, and then let run, ends", [], async () => {
  // Limit 100 ms, stretched 300 ms and a second kept: the work done at 600 ms, past 300 ms and short of the 1 s at the end.
  await endsAtLast(0.1, [[0, 0], [100, 1000], [350, 1000], [600, 1000]]);
});

test("within: what was kept growing as fast as the clock, a hang still fails", [], async () => {
  const t0 = performance.now();
  await assert.rejects(within(new Promise<void>(() => undefined), 0.02, "still going", () => 10 * (performance.now() - t0)), /still going after/);
});

test("within: a stall counted as the stretched limit comes stretches it further", [], async () => {
  // Limit 100 ms, counted late, and stretched 340 ms; the work done once the rest is counted late at that limit too.
  await endsAtLast(0.1, [[0, 0], [100, 0], [100, 40], [340, 40], [340, 700]]);
});

test("reach: the limit alone on a machine that kept nothing, then three times it and what was kept, up to its end", [], () => {
  assert.equal(reach(30, 0), 30_000);
  assert.equal(reach(30, STALLED - 1), 30_000);
  assert.equal(reach(30, STALLED), 30_000 * STRETCH + STALLED);
  assert.equal(reach(30, 60_000), 150_000);
  assert.equal(reach(30, 30_000 * (FURTHEST - STRETCH)), 30_000 * FURTHEST);
  assert.equal(reach(30, 3_600_000), 30_000 * FURTHEST);
});

test("counted: only once the thread has gone round twice, as its first turn from here may have read the clock before", [], async () => {
  await counted(null);
  const turns = new Int32Array(new SharedArrayBuffer(8));
  turns[1] = 7;
  let done = false;
  const waiting = counted(turns).then(() => (done = true));
  const round = async () => {
    await sleep(5); // room to end too soon, where it would
    assert.equal(done, false);
    Atomics.add(turns, 1, 1);
  };
  await round();
  await round();
  await waiting;
});

test("took: as nerd says it", [], () => {
  assert.equal(took(1900), "1.9s");
  assert.equal(took(24_000), "24s");
  assert.equal(took(185_000), "3m05s");
});

test("vite: on a port it chooses, watching nothing and reloading nothing, whatever the product says", [], async () => {
  let config: any;
  let closed = false;
  const caller = { name: "caller-plugin" };
  const stand = async (given: unknown) => {
    config = given;
    return { listen: async () => undefined, resolvedUrls: { local: ["http://localhost:5199/"] }, close: () => (closed = true) };
  };
  const served = await vite(stand, { root: "web", plugins: [caller], server: { port: 5190, strictPort: true, fs: { strict: false } } })();
  assert.equal(config.root, "web");
  assert.deepEqual(config.server, { port: 0, strictPort: false, fs: { strict: false }, watch: null, hmr: false });
  assert.equal(config.plugins[0], caller);
  assert.equal(config.plugins.length, 2);
  assert.equal(config.plugins[1].name, "crux-no-watch");
  assert.equal(config.plugins[1].enforce, "post");
  const resolved = { server: { watch: { interval: 100 } as unknown } };
  config.plugins[1].configResolved(resolved);
  assert.equal(resolved.server.watch, null);
  assert.equal(served.base, "http://localhost:5199/");
  served.close();
  assert.equal(closed, true);
});

test("vite (real Vite 8): watches nothing when a vite.config.js is loaded", [], async () => {
  const { createServer } = (await import(pathToFileURL(join(here, "../../tools/vite/node_modules/vite/dist/node/index.js")).href)) as {
    createServer: (config: unknown) => Promise<any>;
  };
  const configs = [
    ["plain config file", `export default { server: { port: 4444 } };\n`],
    [
      "config file with watch and post plugin",
      `export default {
        server: { port: 4444, watch: { interval: 100 } },
        plugins: [{ name: "config-post", enforce: "post", configResolved(c) { c.server.watch = { interval: 200 }; } }],
      };\n`,
    ],
  ];
  for (const [label, source] of configs) {
    const dir = mkdtempSync(join(scratch, "vite-no-watch-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>vite-no-watch</title>");
    writeFileSync(join(dir, "src/main.js"), "console.log(1);\n");
    writeFileSync(join(dir, "vite.config.js"), source);
    let callerRan = false;
    let server: any;
    const capture = async (given: unknown) => (server = await createServer(given));
    const served = await vite(capture, {
      root: dir,
      plugins: [{ name: "caller-check", configResolved() { callerRan = true; } }],
      server: { port: 5190, strictPort: true },
    })();
    try {
      assert.equal(callerRan, true, label);
      assert.equal(server.config.server.watch, null, label);
      assert.equal(server.config.server.hmr, false, label);
      assert.equal(server.watcher.constructor.name, "NoopWatcher", label);
      assert.deepEqual(Object.keys(server.watcher.getWatched()), [], label);
      const res = await fetch(served.base);
      assert.equal(res.status, 200, label);
    } finally {
      await served.close();
    }
  }
}, "early");

test("firstFrame: the first test-file frame, skipping harness, dependencies, internals, and browser frames", [], () => {
  const root = join(here, "standin");
  const testFile = join(root, "tests/pages/left.mjs");
  const harnessFile = join(here, "harness.ts");
  const launchFile = join(here, "launch.ts");
  const timeFile = join(here, "time.ts");
  assert.equal(
    firstFrame(
      {
        message: "boom",
        stack: [
          "Error: boom",
          `    at inTime (${timeFile}:30:20)`,
          `    at covered (${join(here, "choose.ts")}:12:3)`,
          `    at launch (${launchFile}:10:5)`,
          "    at Locator.click (/app/node_modules/playwright-core/lib/client/locator.js:12:3)",
          "    at node:internal/timers:585:17",
          "    at eval (eval at evaluate (:370:30), <anonymous>:2:11)",
          "    at UtilityScript.evaluate (<anonymous>:372:16)",
          `    at file://${testFile}:8:9`,
          `    at async ${harnessFile}:934:54`,
        ].join("\n"),
      },
      root,
    ),
    "at tests/pages/left.mjs:8:9",
  );
  assert.equal(
    firstFrame({ message: "bad", stack: `Error: bad\n    at check (${join(root, "tests/pages/helper.mjs")}:14:3)` }, root),
    "at check (tests/pages/helper.mjs:14:3)",
  );
  assert.equal(
    firstFrame(
      {
        message: "page.evaluate: Error: in page\n    at http://127.0.0.1:4123/app.js:4:2\n    at /not/used/fake.mjs:1:1",
        stack: `page.evaluate: Error: in page\n    at http://127.0.0.1:4123/app.js:4:2\n    at /not/used/fake.mjs:1:1\n    at ${testFile}:27:5`,
      },
      root,
    ),
    "at tests/pages/left.mjs:27:5",
  );
  assert.equal(firstFrame({ message: "outside", stack: "Error: outside\n    at /opt/other/helper.mjs:9:4" }, root), "at /opt/other/helper.mjs:9:4");
  assert.equal(
    firstFrame(
      {
        message: "the page reported: pageerror",
        stack: `Error: the page reported: pageerror\n    at heard (${harnessFile}:951:20)\n    at async runUnit (${harnessFile}:1128:19)\n    at async ${join(root, "tests/run.mjs")}:4:1`,
      },
      root,
    ),
    null,
  );
  assert.equal(firstFrame({ message: "harness only", stack: `Error: harness only\n    at inTime (${harnessFile}:457:20)\n    at node:internal/process:1:1` }, root), null);
  assert.equal(firstFrame({ message: "no stack" }, root), null);
});

test("standin probe prints usage and keeps a valid baseline shape", ["standin/probe.mjs", "standin/probe.json", "standin/selection"], () => {
  const out = execFileSync(process.execPath, [join(here, "standin/probe.mjs"), "--help"], { encoding: "utf8" });
  assert.match(out, /usage: tsx ts\/chrome\/standin\/probe\.mjs/);
  const baseline = JSON.parse(readFileSync(join(here, "standin/probe.json"), "utf8"));
  assert.equal(baseline.main, "waits_suite_ms");
  assert.deepEqual(
    baseline.numbers.map((n: { name: string }) => n.name),
    ["waits_suite_ms", "launch_hide_ms"],
  );
  const usage = execFileSync(process.execPath, [join(here, "standin/selection/probe.mjs"), "--help"], { encoding: "utf8" });
  assert.match(usage, /usage: .*standin\/selection\/probe\.mjs --json/);
  const selection = JSON.parse(readFileSync(join(here, "standin/selection/baseline.json"), "utf8"));
  assert.equal(selection.main, "selection_starts");
  assert.ok(selection.numbers[0].baseline.worst <= 36);
}, "early");

test("too many Chrome launches say how to stay under the cap: a group of the shared stand-in suite", [], () => {
  const said = overLaunched(LAUNCHES + 1);
  assert.match(said, /^expected <= 12 Chrome launches across stand\(\), got 13: /);
  assert.match(said, /add its pages as a group of the shared stand-in suite, a file in standin\/tests\/pages beside limits\.mjs, and read it through whole\(\)/);
  // What it names is there: the suite's directory, and whole(), running it.
  assert.ok(existsSync(join(here, "standin/tests/pages/limits.mjs")));
  assert.match(whole.toString(), /stand\(\["pages"/);
}, "early");

// What every case runs on, so that a change to one runs them all: the stand-in's runner and pages, what the harness reads a
// suite and runs a part by, and what this file starts a stand-in's run by.
const SHARED: Shared = {
  files: ["standin/tests/run.mjs", "standin/serve.mjs"],
  declarations: ["run", "load", "loadAlone", "afresh", "imported", "reads", "group", "reading", "registered"],
  helpers: ["cases", "test", "here", "scratch", "runs", "chromeLaunches", "free", "waiting", "lightFree", "lightWaiting", "standLoader", "compiledLoader", "stand"],
};

// Which cases what changed touches, the rest skipped; none, where the test would run more than that (`granular`).
const claimed = cases.map(([name, claims]) => ({ name, claims }));
const wrong = coarseCases(claimed, SHARED, partFiles());
const { run: touched, because } = harnessRuns(claimed, SHARED, told(), reader());
console.log(`harness.test.mts runs ${touched.size} of its ${cases.length} cases: ${because}.`);
if (wrong.length) {
  // Its case fails, and node skips it under --test-name-pattern like any other: the run fails whatever (crux#615).
  const said = `the test runs more than a change touches:\n${wrong.map((line) => `  ${line}`).join("\n")}`;
  console.error(`granular: ${said}`);
  process.exitCode = 1;
  one("granular", () => assert.fail(said));
}

// Run short standalone Chrome cases ahead of the main wave so queue waits do not pad their timings, then start the
// longest Chrome suites first in wave 2 so no multi-second suite waits behind a wave barrier.
function planWaves<T extends readonly [string, unknown, unknown, Wave?]>(entries: T[]): [T[], T[]] {
  const early = entries.filter(([, , , wave]) => wave === "early");
  const rest = entries.filter(([, , , wave]) => wave !== "early");
  return [early, [...rest.filter(([, , , wave]) => wave === "first"), ...rest.filter(([, , , wave]) => !wave)]];
}
const waves = planWaves(cases);
const addCase = ([name, , fn]: (typeof cases)[number]) =>
  one(name, wrong.length ? { skip: `granular failed: ${wrong.join("; ")}` } : touched.has(name) ? {} : { skip: "what changed touches nothing it tests" }, fn);
describe("side by side", () => {
  for (const [i, wave] of waves.entries()) {
    describe(`wave ${i + 1}`, { concurrency: wave.length }, () => {
      for (const entry of wave) addCase(entry);
    });
  }
});
