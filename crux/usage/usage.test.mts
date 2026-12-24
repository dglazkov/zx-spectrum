// The part usage in Chrome as a reader (crux#761): nerd-usage.js is what usage.ts builds to; and what the pages of
// examples/page.rs count as people use them, judged by the lines the part telemetry prints for them, as nerd reads
// them: each way a probe goes off, inside a shadow root too, and each way it counts; the visit and the browser on each
// line, and which time zones ask for one; how the events gather, and that a page hidden loses none. And the helper a
// product's test hears its page by, heard.ts, and a misspelt probe failing a page's test through the part chrome's
// harness.
//
// sh ../chrome/ready.sh, then: CHROME=... ../chrome/node_modules/.bin/tsx --test usage.test.mts   (from anywhere: it runs
// `cargo run -p usage --example page` in its directory, and installs the part's esbuild by ready.sh)

import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { hide, launch } from "../chrome/launch.ts";
import { heard } from "./heard.ts";

type Browser = Awaited<ReturnType<typeof launch>>;
type Page = Parameters<typeof hide>[0];
type Line = { nerd: string; name: string; kind?: string; n?: number; ms?: number; visit?: string; browser?: string };

const here = import.meta.dirname;
const LIST = JSON.parse(readFileSync(join(here, "examples/usage.json"), "utf8"));
const NEW_YORK = "America/New_York";

let server: ChildProcess, browser: Browser, base: string;
const lines: Line[] = [];

before(async () => {
  server = spawn("cargo", ["run", "--locked", "-q", "-p", "usage", "--example", "page"], {
    cwd: here,
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  // What the server says of itself, less each request, which it prints as Cloud Run logs it.
  createInterface({ input: server.stderr! }).on("line", (line) => line.startsWith('{"httpRequest"') || console.error(line));
  base = await new Promise<string>((resolve, reject) => {
    server.on("exit", (code) => reject(new Error(`the pages' server ended, ${code}`)));
    createInterface({ input: server.stdout! }).on("line", (line) => {
      const at = line.match(/^listening on (http:\/\/\S+)/);
      if (at) resolve(at[1].replace("0.0.0.0", "127.0.0.1"));
      else if (line.startsWith("{")) lines.push(JSON.parse(line));
    });
  });
  browser = await launch({ reader: true });
}, { timeout: 300_000 });

after(async () => {
  await browser?.close();
  try { process.kill(-server.pid!, "SIGKILL"); } catch {}
});

/** Waits for `what` to give something, and gives it. */
async function until<T>(what: () => T | Promise<T>, words: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) {
    const got = await what();
    if (got) return got as NonNullable<T>;
    await sleep(25);
  }
  throw new Error(`never: ${words}`);
}

type Post = { url: URL; type: string; names: string[] };
type Tab = { page: Page; posts: Post[]; errors: string[]; visit: () => string; lines: (n: number) => Promise<Line[]>; done: () => Promise<Line[]> };

/** A tab of a reader's Chrome, in this time zone, and what it posts and says. */
async function tab({ zone = NEW_YORK, of = browser }: { zone?: string; of?: Browser } = {}): Promise<Tab> {
  const page = await of.contexts()[0].newPage();
  const posts: Post[] = [];
  const errors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    // (A post with no visit is the page's own sender's.)
    if (url.pathname === "/nerd/event" && url.searchParams.has("visit")) posts.push({ url, type: request.resourceType(), names: JSON.parse(request.postData()!).map((e: Line) => e.name) });
  });
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  page.on("pageerror", (error) => errors.push(String(error)));
  // The feedback widget, as the page has one, and what it is told.
  await page.addInitScript("window.told = []; window.nerdFeedback = { event: (name) => window.told.push(name) };");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTimezoneOverride", { timezoneId: zone });
  const visit = () => {
    const visits = [...new Set(posts.map((post) => post.url.searchParams.get("visit")))];
    assert.equal(visits.length, 1, `one visit in every post: ${visits}`);
    return visits[0]!;
  };
  const mine = () => (posts.length ? lines.filter((line) => line.visit === visit()) : []);
  const wait = async (n: number) => {
    await until(() => mine().length >= n, `${n} lines, of ${JSON.stringify(mine())}`).catch((e) => assert.fail(`${e.message}: ${JSON.stringify(mine())}`));
    return mine();
  };
  return {
    page, posts, errors, visit, lines: wait,
    // Hides the page, and gives its lines once every event it posted is printed.
    async done() {
      await (await hide(page)).close();
      // An event printed late, or twice, would be among them after one more round trip through the server.
      const sent = await wait(posts.flatMap((post) => post.names).length);
      await page.close();
      return sent;
    },
  };
}

const VISIT = /^[0-9a-f]{16}$/;
const BROWSER = /^[0-9a-f]{32}$/;
/** What a line says but for whose it is. */
const said = ({ visit: _visit, browser: _browser, ...line }: Line) => line;
const event = (name: string, more: Partial<Line> = {}) => ({ nerd: "event", name, ...more });
const hit = (page: Page, name: string, more?: object) => page.evaluate(([name, more]) => window.nerdUsage.hit(name as string, more as object), [name, more] as const);
const during = (page: Page, name: string, on: boolean) => page.evaluate(([name, on]) => window.nerdUsage.during(name as string, on as boolean), [name, on] as const);

test("nerd-usage.js is what usage.ts builds to", () => {
  const ready = spawnSync("sh", ["ready.sh"], { cwd: here, encoding: "utf8" });
  assert.equal(ready.status, 0, ready.stderr);
  const built = spawnSync(join(here, "node_modules/.bin/esbuild"), ["usage.ts", "--minify", "--format=iife", "--target=es2020", "--log-level=error"], { cwd: here, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.equal(readFileSync(join(here, "nerd-usage.js"), "utf8"), built.stdout, "build it again, as usage.ts says");
  // Every page of every product carries it: the plan of crux#765 allows each about 2 KB.
  const size = gzipSync(built.stdout).length;
  assert.ok(size <= 2048, `${size} bytes gzipped, where 2,048 is the most`);
});

test("each way a probe goes off, in a shadow root too, and each way it counts", async () => {
  const t = await tab();
  await t.page.goto(base);
  // A button that stops the click it takes, twice; and one in a shadow root, clicked on what is inside it.
  await t.page.locator("#press").click();
  await t.page.locator("#press").click();
  await t.page.locator("#inner b").click();
  await t.page.locator("h1").click();
  // A knob in a shadow root in another, turned twice.
  await t.page.locator("#knob").focus();
  await t.page.keyboard.press("ArrowRight");
  await t.page.keyboard.press("ArrowRight");
  await hit(t.page, "thing.made");
  await hit(t.page, "thing.made", { n: 2 });
  await hit(t.page, "thing.made", { kind: "round" });
  await hit(t.page, "thing.made", { kind: "round" });
  await hit(t.page, "thing.kept", { kind: "round", n: 3, ms: 12.6 });
  await hit(t.page, "thing.kept", { kind: "round", n: 3, ms: 12.6 });
  await hit(t.page, "thing.kept", { ms: -1, n: NaN });
  const told = await t.page.evaluate("window.told");
  const all = await t.done();
  const expected = [
    event("page.opened"),
    event("button.pressed", { kind: "plain" }),
    event("button.presses", { kind: "plain" }),
    event("button.presses", { kind: "plain" }),
    event("button.pressed", { kind: "inner" }),
    event("button.presses", { kind: "inner" }),
    event("knob.turned", { kind: "wander" }),
    event("thing.made"),
    event("thing.made", { kind: "round" }),
    event("thing.kept", { kind: "round", n: 3, ms: 13 }),
    event("thing.kept", { kind: "round", n: 3, ms: 13 }),
    event("thing.kept"),
  ];
  assert.deepEqual(all.map(said), expected);
  assert.deepEqual(told, expected.map((e) => e.name), "the feedback widget is told of each");
  for (const line of all) {
    assert.match(line.visit!, VISIT);
    assert.match(line.browser!, BROWSER);
    assert.equal(line.browser, all[0].browser);
  }
  assert.equal(t.posts[0].type, "fetch", "the opening goes at once");
  assert.deepEqual(t.posts[0].names, ["page.opened"]);
  assert.equal(t.posts.at(-1)!.type, "ping", "and the rest by beacon as the page is hidden");
  assert.deepEqual(t.errors, []);
});

test("inline under a policy that allows it by its hash, on a page some probes are for", async () => {
  const t = await tab();
  await t.page.goto(`${base}/inline/`);
  await hit(t.page, "thing.made");
  const all = await t.done();
  assert.deepEqual(all.map(said), [event("page.opened"), event("inline.opened"), event("thing.made")]);
  assert.deepEqual(t.errors, [], "and the policy refuses nothing");
});

test("only a browser whose time zone names a place outside Europe is asked for an ID", async () => {
  const none = ["Europe/Berlin", "Europe/Moscow", "Atlantic/Reykjavik", "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Azores",
    "Atlantic/Faroe", "Arctic/Longyearbyen", "Asia/Nicosia", "Asia/Famagusta", "Africa/Ceuta", "Indian/Reunion", "UTC", "Etc/GMT+5"];
  const asked = [NEW_YORK, "Atlantic/Bermuda", "Africa/Cairo", "Asia/Tokyo", "America/Argentina/Buenos_Aires"];
  await Promise.all([...none, ...asked].map(async (zone) => {
    const t = await tab({ zone });
    // Each tab is behind the next, where none would count itself opened.
    await t.page.addInitScript("Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible' });");
    await t.page.goto(base);
    const all = await t.lines(1);
    assert.deepEqual(t.posts.map((post) => post.url.search), [`?visit=${t.visit()}${asked.includes(zone) ? "&browser=1" : ""}`], zone);
    assert.deepEqual(all.map(said), [event("page.opened")], zone);
    assert.equal(!!all[0].browser, asked.includes(zone), `${zone}: ${JSON.stringify(all)}`);
    await t.page.close();
  }));
  // A browser that names no time zone at all.
  const t = await tab();
  await t.page.addInitScript("Intl.DateTimeFormat = () => ({ resolvedOptions: () => ({}) });");
  await t.page.goto(base);
  assert.deepEqual((await t.done()).map((line) => line.browser), [undefined]);
  assert.equal(t.posts[0].url.search, `?visit=${t.visit()}`);
});

test("a first visit that does five things at once is one browser, the same on the next visit, and another in another profile", async () => {
  const visitIn = async (of: Browser) => {
    const t = await tab({ of });
    await t.page.goto(`${base}/inline/`);
    await t.page.evaluate(() => ["a", "b", "c", "d", "e"].forEach((kind) => window.nerdUsage.hit("thing.kept", { kind })));
    const all = await t.done();
    assert.equal(all.length, 7);
    const browsers = [...new Set(all.map((line) => line.browser).filter(Boolean))];
    assert.equal(browsers.length, 1, `one browser: ${browsers}`);
    assert.equal(all[0].browser, browsers[0], "said from the visit's first event");
    return { visit: t.visit(), browser: browsers[0]!, page: t.page };
  };
  const profiles = [await launch({ reader: true }), await launch({ reader: true })];
  try {
    const first = await visitIn(profiles[0]);
    const [cookie] = await profiles[0].contexts()[0].cookies(`${base}/nerd/event`);
    assert.equal(cookie.value, first.browser, "the ID the browser keeps is the one counted");
    const second = await visitIn(profiles[0]);
    assert.equal(second.browser, first.browser);
    assert.notEqual(second.visit, first.visit);
    assert.notEqual((await visitIn(profiles[1])).browser, first.browser);
  } finally {
    for (const profile of profiles) await profile.close();
  }
});

test("the rest wait for the first's answer, and a page hidden before it asks for no second ID", async () => {
  const profile = await launch({ reader: true });
  try {
    const t = await tab({ of: profile });
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await t.page.route("**/nerd/event*", async (route) => {
      if (route.request().resourceType() === "fetch") await held;
      await route.continue();
    });
    await t.page.clock.install();
    await t.page.goto(base);
    await hit(t.page, "thing.made");
    await t.page.clock.runFor(60_000);
    assert.deepEqual(t.posts.map((post) => post.names), [["page.opened"]], "nothing else goes before it is answered");
    await (await hide(t.page)).close();
    await until(() => t.posts.length === 2, "the beacon");
    assert.deepEqual(t.posts.map((post) => post.url.searchParams.get("browser")), ["1", null]);
    answer();
    const all = await t.lines(2);
    assert.equal(all.filter((line) => line.browser).length, 1);
    // Answered, the browser has its ID, and the next post asks for it.
    await t.page.bringToFront();
    await until(() => t.page.evaluate("document.visibilityState === 'visible'"), "shown");
    await hit(t.page, "thing.kept");
    await t.page.clock.runFor(6_000);
    const last = (await t.lines(3)).find((line) => line.name === "thing.kept")!;
    assert.equal(last.browser, all.find((line) => line.browser)!.browser);
    await t.page.close();
  } finally {
    await profile.close();
  }
});

test("a page opened in a tab behind counts as it is shown, and one rendered ahead as it is come to", async () => {
  const t = await tab();
  const over = await hide(t.page);
  await t.page.goto(base);
  await until(() => t.page.evaluate("document.readyState === 'complete'"), "loaded");
  assert.equal(await t.page.evaluate("document.visibilityState"), "hidden");
  assert.deepEqual(t.posts, []);
  await over.close();
  await t.page.bringToFront();
  await t.lines(1);
  // Hidden and shown again, it is the same visit, opened once.
  await (await hide(t.page)).close();
  await t.page.bringToFront();
  assert.deepEqual((await t.done()).map(said), [event("page.opened")]);

  // Rendered ahead, as the page sees it: Chrome renders no page ahead where a debugger drives it.
  const ahead = await tab();
  await ahead.page.addInitScript("window.ahead = true; Object.defineProperty(Document.prototype, 'prerendering', { get: () => window.ahead, configurable: true });");
  await ahead.page.goto(base);
  await until(() => ahead.page.evaluate("document.readyState === 'complete'"), "loaded");
  assert.deepEqual(ahead.posts, []);
  await ahead.page.evaluate("window.ahead = false; document.dispatchEvent(new Event('prerenderingchange'))");
  assert.deepEqual((await ahead.lines(1)).map(said), [event("page.opened")]);
  assert.equal((await ahead.done()).length, 1);
});

test("a probe counted by time adds up what it was on, hidden too, and sends it every 5 minutes and as the page is hidden", async () => {
  const t = await tab();
  // The page's own clock, stopped, so that each time is exact.
  await t.page.clock.install({ time: new Date("2026-12-23T12:00:00Z") });
  await t.page.goto(base);
  await t.page.clock.pauseAt(new Date("2026-12-23T12:10:00Z"));
  const since = (await t.lines(1)).length;
  const spent = async (n: number) => (await t.lines(since + n)).slice(since).map(({ name, ms }) => [name, ms]);

  // On, off and on again, and on said twice: 10 s and 7 s, sent as one as the page is hidden.
  await during(t.page, "sound.played", true);
  await t.page.clock.runFor(10_000);
  await during(t.page, "sound.played", false);
  await t.page.clock.runFor(20_000);
  await during(t.page, "sound.played", true);
  await t.page.clock.runFor(3_000);
  await during(t.page, "sound.played", true);
  await t.page.clock.runFor(4_000);
  assert.deepEqual(await spent(0), [], "nothing before it is hidden");
  assert.deepEqual(await t.page.evaluate("window.told"), ["page.opened", "sound.played", "sound.played"], "told each time it goes on");
  const over = await hide(t.page);
  assert.deepEqual(await spent(1), [["sound.played", 17_000]]);

  // Hidden and playing: what it has added every 5 minutes, on the timer that began as the page opened.
  await t.page.clock.runFor(300_000);
  await spent(2);
  await t.page.clock.runFor(300_000);
  assert.deepEqual((await spent(3))[2], ["sound.played", 300_000]);
  // Off while hidden: the rest, though the page may never be shown again.
  await during(t.page, "sound.played", false);
  await t.page.clock.runFor(6_000);
  const all = await spent(4);
  assert.equal(all.reduce((sum, [, ms]) => sum + (ms as number), 0), 617_000);

  // On, and the machine asleep for 14 hours: no more than the timer would have let one stretch be.
  await over.close();
  await t.page.bringToFront();
  await during(t.page, "sound.played", true);
  await t.page.clock.fastForward(14 * 3_600_000);
  await t.page.clock.runFor(6_000);
  assert.deepEqual((await spent(5))[4], ["sound.played", 360_000]);
  await during(t.page, "sound.played", false);
  await t.page.close();
});

test("events gather for 5 seconds, in lists of up to 16, one post at a time, 200 a visit at most", async () => {
  const t = await tab();
  // The most posts out at once, as the page has them.
  await t.page.addInitScript(`window.most = 0; let out = 0; const fetched = window.fetch;
    window.fetch = (...a) => { window.most = Math.max(window.most, ++out); return fetched(...a).finally(() => out--); };`);
  await t.page.clock.install({ time: new Date("2026-12-23T12:00:00Z") });
  await t.page.goto(base);
  await t.page.clock.pauseAt(new Date("2026-12-23T12:10:00Z"));
  await t.lines(1);
  const hits = (n: number) => t.page.evaluate((n) => { for (let i = 0; i < n; i++) window.nerdUsage.hit("thing.kept", { n: i }); }, n);
  await hits(40);
  await t.page.clock.runFor(4_900);
  assert.equal(t.posts.length, 1);
  await t.page.clock.runFor(200);
  await t.lines(41);
  assert.deepEqual(t.posts.map((post) => post.names.length), [1, 16, 16, 8]);
  assert.equal(await t.page.evaluate("window.most"), 1, "one at a time");
  // What comes later in the 5 seconds goes with the first of it, and starts no 5 seconds of its own.
  await hits(1);
  await t.page.clock.runFor(3_000);
  await hits(1);
  await t.page.clock.runFor(2_100);
  await t.lines(43);
  await hits(1);
  await t.page.clock.runFor(4_000);
  assert.deepEqual(t.posts.slice(4).map((post) => post.names.length), [2]);
  await hits(300);
  const all = await t.done();
  assert.equal(all.length, 200);
  assert.ok(all.every((line) => line.browser === all[0].browser), "each list that goes as the page is hidden asks too");
  assert.ok(t.posts.every((post) => post.names.length <= 16));
  assert.deepEqual(t.errors, []);
});

test("a page left for another sends what it had gathered", async () => {
  const t = await tab();
  await t.page.goto(base);
  await t.lines(1);
  const visit = t.visit();
  await hit(t.page, "thing.made");
  await t.page.goto(`${base}/inline/`);
  await until(() => lines.some((line) => line.visit === visit && line.name === "thing.made"), "the event of the page left");
  await t.page.close();
});

// The page's own listener is added before the script's, or after it, when the script's last list is out already.
for (const way of ["by a link", "as its tab is closed"]) {
  for (const on of ["visibilitychange", "pagehide"]) {
    test(`what a page counts in its own ${on} listener arrives, left ${way}`, async () => {
      for (const first of [true, false]) {
        const t = await tab();
        const listen = `(${on === "pagehide" ? "window" : "document"}).addEventListener("${on}", () => {
          window.nerdUsage.hit("thing.kept", { kind: "left", n: 1 });
          window.nerdUsage.hit("thing.kept", { kind: "left", n: 2 });
        });`;
        if (first) await t.page.addInitScript(`if (location.pathname === "/") { ${listen} }`);
        await t.page.goto(base);
        await t.lines(1);
        const visit = t.visit();
        if (!first) await t.page.evaluate(listen);
        const gone = first ? "its listener before the script's" : "its listener after the script's";
        if (way === "by a link") {
          await t.page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<a id="away" href="/inline/">Away</a>'));
          await t.page.locator("#away").click();
          await t.page.waitForURL("**/inline/");
        } else {
          // As a person closes it, so that the page is told.
          await t.page.close({ runBeforeUnload: true });
        }
        const kept = () => lines.filter((line) => line.visit === visit && line.name === "thing.kept");
        await until(() => kept().length >= 2, `both events counted in ${on}, ${gone}`);
        assert.deepEqual(kept().map((line) => line.n), [1, 2], gone);
        if (!t.page.isClosed()) await t.page.close();
      }
    });
  }
}

test("what is counted while a page is hidden or left goes at once, a listener's in one post, and gathers again once it is back", async () => {
  const t = await tab();
  await t.page.clock.install({ time: new Date("2026-12-23T12:00:00Z") });
  await t.page.goto(base);
  await t.page.clock.pauseAt(new Date("2026-12-23T12:10:00Z"));
  await t.lines(1);
  const three = () => t.page.evaluate(() => [1, 2, 3].forEach((n) => window.nerdUsage.hit("thing.kept", { n })));
  // Left with no visibilitychange, as Safari before 14.1 leaves a page; the page's clock stands, so no 5 seconds pass.
  await t.page.evaluate("dispatchEvent(new Event('pagehide'))");
  await three();
  await t.lines(4);
  // Come back to by Back.
  await t.page.evaluate("dispatchEvent(new Event('pageshow'))");
  await three();
  await t.page.clock.runFor(4_900);
  assert.deepEqual(t.posts.map((post) => [post.type, post.names.length]), [["fetch", 1], ["ping", 3]]);
  await t.page.clock.runFor(200);
  await t.lines(7);
  const over = await hide(t.page);
  await three();
  await t.lines(10);
  assert.deepEqual(t.posts.map((post) => [post.type, post.names.length]), [["fetch", 1], ["ping", 3], ["fetch", 3], ["ping", 3]]);
  await over.close();
  await t.page.close();
});

test("a post that fails is dropped without a word, and the next asks for the ID again", async () => {
  const t = await tab();
  await t.page.clock.install();
  await t.page.route("**/nerd/event*", (route) => (t.posts.length === 1 ? route.abort() : route.continue()));
  await t.page.goto(base);
  await until(() => t.posts.length === 1, "the first post");
  await hit(t.page, "thing.made");
  await t.page.clock.runFor(6_000);
  const all = await t.lines(1);
  assert.deepEqual(all.map(said), [event("thing.made")]);
  assert.match(all[0].browser!, BROWSER);
  // Chrome itself says a request that failed; the script adds nothing.
  assert.deepEqual(t.errors.filter((e) => !e.startsWith("Failed to load resource")), []);
  await t.page.close();
});

test("a wrong call is said in the console, counts nothing, and says no kind", async () => {
  const t = await tab();
  await t.page.goto(base);
  await hit(t.page, "thing.maid", { kind: "anna" });
  await hit(t.page, "page.opened");
  await hit(t.page, "button.pressed");
  await hit(t.page, "sound.played");
  await during(t.page, "thing.made", true);
  await during(t.page, "sound.plaid", true);
  await hit(t.page, "thing.kept", { kind: "Anna's song" });
  const all = await t.done();
  assert.deepEqual(all.map(said), [event("page.opened"), event("thing.kept")]);
  assert.deepEqual(t.errors, [
    "nerdUsage: thing.maid isn't in usage.json",
    "nerdUsage: page.opened goes off on open, not by a call",
    "nerdUsage: button.pressed goes off on click .press, not by a call",
    "nerdUsage: sound.played is counted by time: call during",
    "nerdUsage: thing.made isn't counted by time: call hit",
    "nerdUsage: sound.plaid isn't in usage.json",
    "nerdUsage: thing.kept has a kind that isn't lower-case letters, digits, dots, dashes and underscores, 64 at most: counted without it",
  ]);
});

/** The script with these probes in place of the example's. */
const listing = (page: Page, probes: { name: string; on: string; count?: string; page?: string }[]) =>
  page.route("**/nerd-usage.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: `${readFileSync(join(here, "nerd-usage.js"), "utf8")}nerdUsage.start(${JSON.stringify({ probes })});` }));

test("an open counted every time is once an opening, and time adds up only on its page", async () => {
  const t = await tab();
  await listing(t.page, [{ name: "a", on: "open", count: "every" }, { name: "b", on: "code", count: "time", page: "/elsewhere/" }]);
  await t.page.goto(base);
  await t.lines(1);
  await during(t.page, "b", true);
  await (await hide(t.page)).close();
  await t.page.bringToFront();
  await until(() => t.page.evaluate("document.visibilityState === 'visible'"), "shown again");
  assert.deepEqual((await t.done()).map(said), [event("a")]);
});

test("a page of / is the front page alone, any other is the start of a path, and none is every page", async () => {
  for (const [path, names] of [["/", ["every", "front"]], ["/inline/", ["every", "inline"]]] as const) {
    const t = await tab();
    // Its own clock, as Playwright's is the whole context's: a test before this one may have left it standing.
    await t.page.clock.install();
    // The one script on both, whose own list `/inline/` has inline.
    await t.page.route(`${base}${path}`, async (route) => {
      const response = await route.fetch({ url: base });
      await route.fulfill({ response });
    });
    await listing(t.page, [
      { name: "every", on: "open" },
      { name: "front", on: "open", page: "/" },
      { name: "inline", on: "open", page: "/inl" },
      { name: "pressed", on: "click #press", page: "/" },
      { name: "called", on: "code", page: "/" },
      { name: "played", on: "code", count: "time", page: "/" },
      { name: "timed", on: "code", count: "time" },
    ]);
    await t.page.goto(`${base}${path}`);
    await t.page.locator("#press").click();
    await hit(t.page, "called");
    await during(t.page, "played", true);
    // Counted on every page, and the last of the last post, so that all there is stands before it.
    await during(t.page, "timed", true);
    await t.page.clock.runFor(1_000);
    await (await hide(t.page)).close();
    const visit = t.visit();
    const counted = () => lines.filter((line) => line.visit === visit).map((line) => line.name);
    await until(() => counted().includes("timed"), `the visit's last line, on ${path}`);
    assert.deepEqual(counted(), [...names, ...(path === "/" ? ["pressed", "called", "played"] : []), "timed"], path);
    await t.page.close();
  }
});

test("a page whose first event comes as it is left sends it by beacon, and asks for the ID", async () => {
  const t = await tab();
  await listing(t.page, [{ name: "b", on: "code", count: "time" }]);
  await t.page.clock.install();
  await t.page.goto(base);
  await during(t.page, "b", true);
  await t.page.clock.runFor(2_000);
  // Left with no visibilitychange before it, as Safari before 14.1 leaves a page.
  await t.page.evaluate("dispatchEvent(new Event('pagehide'))");
  const [line] = await t.lines(1);
  assert.match(line.browser!, BROWSER);
  assert.deepEqual(t.posts.map((post) => post.type), ["ping"]);
  await t.page.close();
});

test("a selector no browser can read is said, and the rest of the list counts", async () => {
  const t = await tab();
  await listing(t.page, [{ name: "a", on: "click ..b" }, { name: "c", on: "click #press" }]);
  await t.page.goto(base);
  await t.page.locator("#press").click();
  assert.deepEqual((await t.done()).map(said), [event("c", { kind: "plain" })]);
  assert.deepEqual(t.errors, ["nerdUsage: a has a selector no browser can read: ..b"]);
});

test("Chrome as automation drives it counts nothing, and still says a wrong call", async () => {
  const t = await tab();
  const cdp = await t.page.context().newCDPSession(t.page);
  await cdp.send("Emulation.setAutomationOverride", { enabled: true });
  await t.page.goto(base);
  assert.equal(await t.page.evaluate("navigator.webdriver"), true);
  await t.page.locator("#press").click();
  await hit(t.page, "thing.made");
  await hit(t.page, "thing.maid");
  await (await hide(t.page)).close();
  await t.page.close();
  // A visit after it has printed its lines: any of automation's would be among those before.
  const reader = await tab();
  await reader.page.goto(base);
  await reader.done();
  assert.deepEqual(t.posts, []);
  assert.deepEqual(t.errors, ["nerdUsage: thing.maid isn't in usage.json"]);
});

// The five events of Dawn's own sender (synth-exp's web/src/daw/telemetry.ts, Dec 23, 2026), and that sender as it is.
test("the events a page sends by a sender of its own print the same lines by hit", async () => {
  const events: [string, object][] = [
    ["recordings.heard", { kind: "library", n: 3, ms: 1234.5678 }],
    ["recordings.unheard", { kind: "track", n: 1 }],
    ["turn.ended", { kind: "answered", ms: 45000.2 }],
    ["turn.ended", { kind: "answered", ms: 45000.2 }],
    ["turn.ended", { kind: "stopped", ms: -3 }],
    ["proposal.kept", { kind: "agent", n: 2 }],
    ["proposal.dropped", {}],
  ];
  const t = await tab();
  await t.page.goto(base);
  await t.lines(1);
  const before = lines.length;
  await t.page.evaluate(async (events) => {
    for (const [name, more] of events) {
      const { ms, ...fields } = more as { ms?: number };
      if (ms !== undefined && Number.isFinite(ms) && ms >= 0) Object.assign(fields, { ms: Math.round(ms) });
      await fetch("/nerd/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nerd: "event", name, ...fields }), keepalive: true });
    }
  }, events);
  const own = await until(() => (lines.length === before + events.length ? lines.slice(before) : null), "the lines of the page's own sender");
  assert.ok(own.every((line) => !line.visit && !line.browser));
  await t.page.evaluate((events) => events.forEach(([name, more]) => window.nerdUsage.hit(name, more)), events);
  await (await hide(t.page)).close();
  const all = await t.lines(1 + events.length);
  assert.deepEqual(all.slice(1).map((line) => JSON.stringify(said(line))), own.map((line) => JSON.stringify(line)));
  await t.page.close();
});

test("a misspelt probe fails a page's test through the harness", async () => {
  const run = spawn(join(here, "../chrome/node_modules/.bin/tsx"), [join(here, "misspelt/run.mjs"), "page"], {
    // As nerd runs it, and nothing of what nerd says of this test.
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("NERD_"))), NERD_TEST: "misspelt", USAGE_BASE: base },
  });
  let out = "";
  for (const stream of [run.stdout, run.stderr]) stream.on("data", (data) => (out += data));
  const code = await new Promise((resolve) => run.on("close", resolve));
  assert.equal(code, 1, out);
  assert.match(out, /nerdUsage: thing\.maid isn't in usage\.json/);
  assert.match(out, /ok +calls › a name of the list/);
  assert.match(out, /FAIL +calls › a name misspelt/);
});

test("heard says each probe that went off with its kinds, and fails for one that never did", async () => {
  const context = browser.contexts()[0];
  const page = await context.newPage();
  const usage = await heard(page, LIST, { timeoutMs: 500 });
  await page.goto(base);
  await page.locator("#press").click();
  await page.locator("#inner").click();
  assert.deepEqual(await usage.all(["page.opened", "button.pressed", "button.presses"]), [
    "page.opened, once",
    "button.pressed, 2 times: inner, plain",
    "button.presses, 2 times: inner, plain",
  ]);
  assert.deepEqual(usage.events[1], { visit: usage.events[0].visit, name: "button.pressed", kind: "plain" });
  await assert.rejects(usage.all(), (e: Error) => {
    assert.match(e.message, /^never went off: inline\.opened \(on: open\), knob\.turned \(on: input input\[type='range'\]\), thing\.made \(on: code\)/);
    assert.match(e.message, /what did: page\.opened, once; button\.pressed, 2 times: inner, plain;/);
    return true;
  });
  await assert.rejects(usage.all(["thing.maid"]), /usage\.json has no probe thing\.maid/);
  await page.close();

  // Answered by the helper, where the server has no such path, which prints nothing then.
  const alone = await context.newPage();
  const answered = await heard(alone, LIST, { answer: true });
  await alone.goto(base);
  await alone.locator("#press").click();
  assert.equal((await answered.all(["page.opened", "button.pressed"])).length, 3);
  await alone.close();
  assert.ok(!lines.some((line) => line.visit === answered.events[0].visit));

  // A page automation drives counts nothing, which it says rather than each probe it missed.
  const driven = await launch();
  try {
    const page = await driven.newPage();
    const nothing = await heard(page, LIST);
    await page.goto(base);
    await assert.rejects(nothing.all(), /navigator\.webdriver is true/);
  } finally {
    await driven.close();
  }
});

test("heard hears, once, what a page posts as it is left for another", async () => {
  const context = browser.contexts()[0];
  for (const answer of [false, true]) {
    const page = await context.newPage();
    const usage = await heard(page, LIST, { answer });
    // A probe that goes off as the page is left, and nothing before it says so.
    await page.addInitScript(`addEventListener("pagehide", () => window.nerdUsage?.hit("thing.kept", { kind: "left" }));`);
    await page.goto(base);
    await until(() => usage.events.length === 1, "the opening heard");
    // One that waits for the 5 seconds, which the page is left before.
    await hit(page, "thing.made");
    await page.goto(`${base}/inline/`);
    assert.deepEqual(await usage.all(["page.opened", "thing.made", "thing.kept", "inline.opened"]), [
      "page.opened, 2 times",
      "thing.made, once",
      "thing.kept, once: left",
      "inline.opened, once",
    ]);
    const [first, ...rest] = usage.events;
    assert.deepEqual(rest.filter((event) => event.visit === first.visit), [
      { visit: first.visit, name: "thing.made" },
      { visit: first.visit, name: "thing.kept", kind: "left" },
    ], "by the visit of the page left");
    const printed = () => lines.filter((line) => line.visit === first.visit).map((line) => line.name).sort();
    if (!answer) await until(() => printed().length === 3, "the page left printed by the server too");
    await page.close();
    // A visit after it has printed its lines: any that reached the server though the helper answers would be before them.
    const after = await tab();
    await after.page.goto(base);
    await after.done();
    assert.deepEqual(printed(), answer ? [] : ["page.opened", "thing.kept", "thing.made"]);
  }
});
