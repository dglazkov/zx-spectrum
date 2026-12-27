// launch, against the real Chrome: what it runs and what it reads from the environment; a reader's Chrome and
// automation's, as a page and a server see them; and what is left of Chrome once it is closed or its test has died.
//
// sh ready.sh && CHROME=... node_modules/.bin/tsx --test launch.test.mts    (as `nerd test chrome` runs it, CHROME its own)

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, suite, test as one, type TestContext } from "node:test";
import { skipFor } from "./touches.mts";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "playwright-core";
import { chromeProcess, devtoolsAt, hide, launch, type Options, ownEvents, ownPosted, readerAgent } from "./launch.ts";

// What uses the environment goes first, by `one`, with nothing beside it; the rest are held as the file is read, and run side by side at its end: node:test goes one at a time but in a suite that says otherwise.
// Each case is skipped where what changed touches nothing this file tests (crux#227).
const touched = skipFor("launch.test.mts");
type Wave = "shared" | "closing";
const cases: [string, (t: TestContext) => void | Promise<void>, Wave][] = [];
const test = (name: string, fn: (t: TestContext) => void | Promise<void>, wave: Wave = "closing") => void cases.push([name, fn, wave]);
let launchChromeLaunches = 0;
let ranCases = 0;

/** Runs `f` with these in the environment, as `nerd test` would give them: in a case of `one`, as every launch reads it. */
async function withEnv<T>(env: Record<string, string | undefined>, f: () => Promise<T>): Promise<T> {
  const was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const set = (e: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(e)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  };
  set(env);
  try {
    return await f();
  } finally {
    set(was);
  }
}

function launchCounted(options?: Options) {
  launchChromeLaunches++;
  return launch(options);
}

/** A Chrome for this test, closed at its end, whatever became of it: one closed already is closed to no effect. */
async function chrome(t: TestContext, options?: Options) {
  const browser = await launchCounted(options);
  t.after(() => browser.close());
  return browser;
}

const shared = new Map<boolean, Promise<Browser>>();
let firstContextTurn: Promise<void> = Promise.resolve();

/** Serializes access to a shared reader Chrome's first context (`contexts()[0]`), whose tabs share one window. */
function onFirstContext<T>(fn: () => Promise<T>): Promise<T> {
  const run = firstContextTurn.then(fn, fn);
  firstContextTurn = run.then(() => undefined, () => undefined);
  return run;
}

/** A Chrome shared across non-destructive cases of the same `reader` mode, closed by the `closed` case. */
function sharedChrome(reader: boolean): Promise<Browser> {
  let browser = shared.get(reader);
  if (!browser) {
    browser = launchCounted({ reader });
    shared.set(reader, browser);
  }
  return browser;
}

/** Claims the shared Chrome for `reader` (or launches one if none ran yet) so `closed` can tear it down. */
async function takeSharedChrome(t: TestContext, reader: boolean): Promise<Browser> {
  const pending = shared.get(reader);
  shared.delete(reader);
  const browser = pending ? await pending : await launchCounted({ reader });
  t.after(() => browser.close());
  return browser;
}

/** The processes of Chrome's group, or with its profile in their arguments, that have not ended. */
function left({ pid, profile }: { pid: number; profile: string }): string[] {
  const found: string[] = [];
  for (const p of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      // After the process's name, in brackets, which may hold spaces: its state, parent and group.
      const [state, , group] = readFileSync(`/proc/${p}/stat`, "utf8").split(") ").pop()!.split(" ");
      const line = readFileSync(`/proc/${p}/cmdline`, "utf8");
      if (state !== "Z" && (Number(group) === pid || line.includes(profile))) found.push(`${p}: ${line.slice(0, 100)}`);
    } catch {
      // It ended as it was read.
    }
  }
  return found;
}

/** Waits for what `f` gives to be empty or false, and gives it: what is left is the kernel's to take, in its time. */
async function gone<T>(f: () => T): Promise<T> {
  for (let i = 0; i < 2000; i++) {
    const was = f();
    if (Array.isArray(was) ? !was.length : !was) return was;
    await sleep(10);
  }
  return f();
}

// A page as a reader reaches one, on loopback, which a browser counts as secure and so tells its client hints.
const asked = new Map<string | undefined, IncomingHttpHeaders>();
const server = createServer((request, response) => {
  asked.set(request.url, request.headers);
  // As strict as a product's pages are, which refuses what a test might run in the page by a string.
  if (request.url === "/strict") response.setHeader("Content-Security-Policy", "default-src 'none'");
  if (request.url === "/file") {
    response.setHeader("Content-Disposition", "attachment; filename=served.txt");
    return void response.end("served");
  }
  response.setHeader("Content-Type", "text/html");
  response.end("<p>a page");
});
let base = "";
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(() => server.close());

one("a Chrome that is not there fails, saying so", touched, async () => {
  await withEnv({ CHROME: "/nowhere/chrome" }, () =>
    assert.rejects(launch(), (e: Error) => /no Chrome at \/nowhere\/chrome/.test(e.message) && !/playwright install/.test(e.message)),
  );
  await withEnv({ CHROME: undefined }, () => assert.rejects(launch(), /CHROME is not set/));
  // Something there that is not a Chrome.
  await withEnv({ CHROME: "/bin/true" }, () => assert.rejects(launch(), /no Chrome at \/bin\/true/));
});

one("CHROME_ARGS and the test's own flags reach Chrome, and its sandbox stays on", touched, async (t) => {
  await withEnv({ CHROME_ARGS: "--user-agent=from-chrome-args  --crux-from-machine --disable-features=CruxTestFeature" }, async () => {
    for (const reader of [false, true]) {
      const browser = await chrome(t, { reader, args: ["--crux-from-test"] });
      const { pid } = await chromeProcess(browser);
      const line = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      assert.match(line, /--crux-from-machine/);
      assert.match(line, /--crux-from-test/);
      assert.match(line, /--disable-domain-reliability/);
      assert.match(line, /OptimizationGuideModelDownloading/);
      assert.match(line, /PaintHolding/);
      assert.match(line, /CruxTestFeature/);
      assert.doesNotMatch(line, /--no-sandbox/);
      if (!reader) {
        const page = await (await browser.newContext()).newPage();
        assert.equal(await page.evaluate("navigator.userAgent"), "from-chrome-args");
      }
    }
  });
});

// What launch.ts says Playwright waits where crux gives no limit, held to the Playwright installed: a version that moves a
// limit, or the way launch or connectOverCDP picks it, fails here until launch.ts says so (crux#652).
test("the limits launch.ts says Playwright gives are the installed Playwright's", () => {
  const playwright = join(import.meta.dirname, "node_modules/playwright-core");
  const { version } = JSON.parse(readFileSync(join(playwright, "package.json"), "utf8"));
  const bundle = readFileSync(join(playwright, "lib/coreBundle.js"), "utf8");
  // Each default, as the bundle sets it: an expression of numbers alone, as `3 * 60 * 1e3`.
  const ms = (name: string) => {
    const set = bundle.match(new RegExp(`\\b${name} = ([\\d.e* ]+);`))?.[1];
    assert.ok(set, `playwright-core ${version} sets no ${name}`);
    return set.split("*").reduce((product, n) => product * Number(n), 1);
  };
  // Which default each call takes where it is given no timeout: the client's launch, and its connectOverCDP.
  const body = (from: string, to: string) => {
    const start = bundle.indexOf(from);
    assert.ok(start >= 0, `playwright-core ${version} has no ${from}`);
    return bundle.slice(start, bundle.indexOf(to, start));
  };
  assert.match(body("async launch(options = {}) {", "browser._connectToBrowserType"), /new TimeoutSettings\(\)\.launchTimeout\(options\)/);
  assert.match(body("async connectOverCDP(overloaded, options) {", "_browserFromConnectResult(result"), /new TimeoutSettings\(\)\.timeout\(params2\)/);
  const installed = { launch: ms("DEFAULT_PLAYWRIGHT_LAUNCH_TIMEOUT") / 1000, connectOverCDP: ms("DEFAULT_PLAYWRIGHT_TIMEOUT") / 1000 };
  const said = readFileSync(join(import.meta.dirname, "launch.ts"), "utf8").replace(/\n\s*\/\/\s*/g, " ");
  const stated = Object.fromEntries([...said.matchAll(/Playwright (\S+) gives chromium\.(\w+) (\d+) s\b/g)].map(([, at, call, s]) => [call, { at, s: Number(s) }]));
  assert.deepEqual(stated, {
    launch: { at: version, s: installed.launch },
    connectOverCDP: { at: version, s: installed.connectOverCDP },
  });
}, "shared");

test("Chrome as automation leaves it says so", async (t) => {
  const browser = await sharedChrome(false);
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${base}automation`);
  assert.equal(await page.evaluate("navigator.webdriver"), true);
  assert.match(await page.evaluate<string>("navigator.userAgent"), /HeadlessChrome/);
  assert.match(asked.get("/automation")!["user-agent"]!, /HeadlessChrome/);
}, "shared");

test("a reader's Chrome is not automation and not headless, in every context", async (t) => {
  const browser = await sharedChrome(true);
  const check = async (page: Page) => {
    await page.goto(`${base}reader`);
    assert.equal(await page.evaluate("navigator.webdriver"), false);
    const headers = asked.get("/reader")!;
    const said = [
      await page.evaluate<string>("navigator.userAgent"),
      await page.evaluate<string>("JSON.stringify(navigator.userAgentData.brands)"),
      headers["user-agent"]!,
      String(headers["sec-ch-ua"]),
    ];
    assert.match(said[0], /Chrome\/\d+\.0\.0\.0/);
    assert.match(said[3], /Google Chrome/);
    for (const s of said) assert.doesNotMatch(s, /headless/i);
  };
  await onFirstContext(async () => {
    const page = await browser.contexts()[0].newPage();
    try {
      await check(page);
    } finally {
      await page.close();
    }
  });
  const context = await browser.newContext();
  t.after(() => context.close());
  await check(await context.newPage());
  assert.match(readerAgent(browser.version()), new RegExp(`Chrome/${browser.version().split(".")[0]}\\.0\\.0\\.0 `));
  assert.match(readerAgent(browser.version(), true), /Android.*Chrome\/\d+\.0\.0\.0 Mobile/);
}, "shared");

test("a reader's tab is hidden as a reader's is, and sends what it sends then", async () => {
  const browser = await sharedChrome(true);
  await onFirstContext(async () => {
    const page = await browser.contexts()[0].newPage();
    let over: Page | undefined;
    try {
      await page.goto(base);
      await page.evaluate(`document.addEventListener("visibilitychange", () => navigator.sendBeacon("/hidden", document.visibilityState))`);
      const sent = page.waitForRequest("**/hidden");
      over = await hide(page);
      assert.equal((await sent).postData(), "hidden");
      await over.close();
      over = undefined;
      await page.bringToFront();
      assert.equal(await page.evaluate("document.visibilityState"), "visible");
    } finally {
      await over?.close().catch(() => undefined);
      await page.close().catch(() => undefined);
    }
  });
}, "shared");

test("where Chrome listens is read once its file holds it whole, and one never filled fails, saying so (crux#816)", async () => {
  const profile = mkdtempSync(join(scratch, "profile-"));
  const file = join(profile, "DevToolsActivePort");
  await assert.rejects(devtoolsAt(profile, 20), /wrote no port and path to .*DevToolsActivePort in 0\.02 s/);
  const path = "/devtools/browser/01234567-89ab-cdef-0123-456789abcdef";
  for (const part of ["", "4", "4567\n", `4567\n${path.slice(0, -1)}`]) {
    writeFileSync(file, part);
    await assert.rejects(devtoolsAt(profile, 20), /wrote no port and path/, JSON.stringify(part));
  }
  const address = devtoolsAt(profile);
  writeFileSync(file, `4567\n${path}`);
  assert.equal(await address, `ws://127.0.0.1:4567${path}`);
}, "shared");

// In a Chrome of its own, as any other context opened first had Chrome tell of downloads (crux#816), and with a home of
// its own, so that a file that goes to the default folder goes to no person's.
test("a lone page of a reader's Chrome hears its downloads, and they are kept in its profile alone", async (t) => {
  const home = mkdtempSync(join(scratch, "home-"));
  const browser = await chrome(t, { reader: true, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: undefined } });
  assert.equal(browser.contexts().length, 1);
  const { profile } = await chromeProcess(browser);
  const page = await browser.contexts()[0].newPage();
  await page.goto(base);
  await page.setContent(`<a id="made" download="made.txt" href="data:text/plain,made">made</a><a id="served" href="${base}file">served</a>`);
  for (const what of ["made", "served"]) {
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10_000 }), page.click(`#${what}`)]);
    assert.equal(download.suggestedFilename(), `${what}.txt`);
    const path = await download.path();
    assert.ok(path.startsWith(`${profile}/`), path);
    assert.equal(readFileSync(path, "utf8"), what);
  }
  const inHome = readdirSync(home, { recursive: true, encoding: "utf8" });
  assert.deepEqual(inHome.filter((name) => /(made|served)\.txt|^Downloads\//.test(name)), []);
}, "shared");

test("a page that cannot be hidden fails, saying so, whatever its policy", async (t) => {
  const browser = await sharedChrome(true);
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${base}strict`);
  await assert.rejects(hide(page, { timeoutMs: 300 }), /strict stayed shown/);
}, "shared");

test("closed, nothing of Chrome is left, its profile with it", async (t) => {
  for (const reader of [false, true]) {
    const browser = await takeSharedChrome(t, reader);
    const running = await chromeProcess(browser);
    await (await (await browser.newContext()).newPage()).goto(base);
    assert.ok(existsSync(running.profile), running.profile);
    assert.notEqual(left(running).length, 0);
    await browser.close();
    assert.deepEqual(await gone(() => left(running)), []);
    assert.equal(await gone(() => existsSync(running.profile)), false);
  }
});

// Under node's test runner, a child's test would report to it, not print.
const { NODE_TEST_CONTEXT: _, ...env } = process.env;
const dies = join(import.meta.dirname, "dies.mts");
const scratch = mkdtempSync(join(tmpdir(), "crux-launch-"));
after(async () => {
  await Promise.all([...shared.values()].map(async (p) => (await p.catch(() => undefined))?.close().catch(() => undefined)));
  shared.clear();
  rmSync(scratch, { recursive: true, force: true });
  if (!touched.skip && ranCases === cases.length) {
    assert.ok(launchChromeLaunches <= 11, `expected <= 11 Chrome launches in launch.test.mts, got ${launchChromeLaunches}`);
  }
});

/** Precompiles `dies.mts` and `launch.ts` once so child `death` runs skip `tsx` startup. */
let diesLoader: string | undefined;
function compiledDiesLoader(): string {
  if (diesLoader) return diesLoader;
  const esbuild = createRequire(import.meta.url)("./node_modules/esbuild");
  const outDir = join(scratch, "ts");
  mkdirSync(outDir, { recursive: true });
  const mapped: Record<string, string> = {};
  for (const file of ["dies.mts", "launch.ts"]) {
    const srcPath = join(import.meta.dirname, file);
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
  const hookPath = join(outDir, "hook.mjs");
  writeFileSync(
    hookPath,
    [
      'import { readFileSync } from "node:fs";',
      `const MAP = ${JSON.stringify(mapped)};`,
      "export async function load(url, context, nextLoad) {",
      "  const file = MAP[url];",
      '  if (file) return { format: "module", source: readFileSync(file, "utf8"), shortCircuit: true };',
      "  return nextLoad(url, context);",
      "}",
    ].join("\n"),
  );
  const regPath = join(outDir, "register.mjs");
  writeFileSync(
    regPath,
    `import { register } from "node:module";\nregister(${JSON.stringify(pathToFileURL(hookPath).href)});\n`,
  );
  diesLoader = pathToFileURL(regPath).href;
  return diesLoader;
}

/** A test of its own that opens Chrome, in a temporary directory of its own, and dies by `how`: what it threw, or
 * `signal`, sent once Chrome is open. Every process of Chrome is gone; and it gives what asks what is left of the rest. */
async function death(t: TestContext, as: string, how: string, signal?: NodeJS.Signals) {
  launchChromeLaunches++;
  // In /tmp, not under the temporary directory nerd gives a test: Chrome's socket under it would be too long for a path.
  const tmp = mkdtempSync("/tmp/crux-chrome-dies-");
  const child = spawn(process.execPath, ["--import", compiledDiesLoader(), dies, as, how], {
    env: { ...env, TMPDIR: tmp },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    child.kill("SIGKILL");
    rmSync(tmp, { recursive: true, force: true });
  });
  const ended = new Promise((resolve) => child.on("exit", resolve));
  const running = await new Promise<{ pid: number; profile: string }>((resolve, reject) => {
    let out = "", err = "";
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("\n")) resolve(JSON.parse(out));
    });
    child.on("close", (code) => reject(new Error(`the test ended, ${code}, with Chrome never open: ${err}`)));
  });
  if (signal) child.kill(signal);
  await ended;
  assert.deepEqual(await gone(() => left(running)), []);
  // But for what tsx compiled, and the scratch of Chrome's own processes, which a process killed cannot clear.
  return () => gone(() => readdirSync(tmp).filter((name) => !/^(tsx-|com\.google\.Chrome\.)/.test(name)));
}

test("ownEvents: a post of an event that names no visit, but for page speed's, by its events' names alone (crux#768)", () => {
  const at = "https://a.example/nerd/event";
  const said = (body: unknown, url = at, method = "POST") => ownEvents({ method, url, body: typeof body === "string" ? body : JSON.stringify(body) }).join(", ") || null;
  assert.equal(said({ name: "song.made", kind: "drums" }), "song.made");
  assert.equal(said([{ name: "a" }, { name: "b" }, { name: "a" }, { name: "load.fcp" }]), "a, b");
  assert.equal(said({ name: "loaded" }), "loaded");
  const unread = "an event whose name can't be read";
  for (const body of ["not json", "null", "3", "[null]", {}, { name: "Anna's song" }, { name: 3 }, { name: "x".repeat(65) }]) assert.equal(said(body), unread, JSON.stringify(body));
  assert.deepEqual(ownEvents({ method: "POST", url: at, body: null }), [unread]);
  assert.match(ownPosted(["a", "b"]), /^it posted a, b to \/nerd\/event with no visit, .* part usage /);
  for (const query of ["?visit=", "?visit=0123456789abcde", "?visit=0123456789abcdef0", "?visit=0123456789ABCDEF", "?browser=1", "?visits=0123456789abcdef"]) assert.equal(said({ name: "a" }, at + query), "a", query);
  for (const query of ["?visit=0123456789abcdef", "?visit=0123456789abcdef&browser=1"]) assert.equal(said({ name: "a" }, at + query), null, query);
  assert.equal(said([{ name: "load.fcp" }, { name: "load.cls" }]), null);
  assert.equal(said({ name: "a" }, at, "OPTIONS"), null);
  assert.equal(said({ name: "a" }, "https://a.example/nerd/feedback"), null);
}, "shared");

for (const as of ["automation", "reader"]) {
  test(`a test that throws leaves nothing of Chrome, ${as}'s`, async (t) => {
    assert.deepEqual(await (await death(t, as, "throw"))(), []);
  });

  test(`a test stopped leaves nothing of Chrome, ${as}'s`, async (t) => {
    assert.deepEqual(await (await death(t, as, "wait", "SIGTERM"))(), []);
  });

  test(`a test killed leaves no process of Chrome, ${as}'s`, async (t) => {
    await death(t, as, "wait", "SIGKILL");
  });
}

suite("side by side", () => {
  for (const wave of ["shared", "closing"] as const) {
    suite(wave, { concurrency: 4 }, () => {
      for (const [name, fn, w] of cases) {
        if (w === wave) {
          one(name, touched, (t) => {
            ranCases++;
            return fn(t);
          });
        }
      }
    });
  }
});
