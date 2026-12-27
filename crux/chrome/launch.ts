// Chrome as a product's tests start it (crux#117), with what the machine and the products have learned: launch and
// nothing else starts one, so that what one product learns of Chrome reaches them all.
//
//   import { launch } from "../crux/chrome/launch.ts";
//   const browser = await launch();
//   const page = await (await browser.newContext()).newPage();
//   await browser.close();
//
//   const reader = await launch({ reader: true }); // a reader's Chrome, as `reader` below says
//
// It reads the Chrome to run from CHROME and the flags that suit this machine from CHROME_ARGS, as `nerd test` gives
// them (`nerd guide chrome`), and depends on playwright-core alone, at the version package.json fixes, which brings no
// browser. Its node_modules are the part's own: `sh ready.sh` in this directory. Where it waits on Playwright with no
// limit of its own, the limit Playwright gives is said there, at the version it was read at (crux#652).

import { spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Browser, chromium, type LaunchOptions, type Page } from "playwright-core";

export type Options = Omit<LaunchOptions, "executablePath" | "chromiumSandbox" | "handleSIGTERM" | "handleSIGHUP"> & {
  /** Chrome as a reader's, not as automation leaves it: `navigator.webdriver` false, not saying itself headless, and
   * its tabs hidden as a reader's are, as `hide` says. What a page downloads is told to its test and kept
   * in the profile, as automation's is. A page that sends what it measured to readers alone, as crux's load does, sends
   * it here. */
  reader?: boolean;
};

// A test told to stop ends as it would have, by exit, whose handler is Playwright's, taking Chrome and its profile with
// it. Left to Playwright, these close Chrome and leave the test running, to wait for a page that will never come.
for (const [signal, code] of [["SIGTERM", 143], ["SIGHUP", 129]] as const) process.once(signal, () => process.exit(code));

/** The Chrome to run, and its major version: fails, saying so, where it is not there, as Playwright would otherwise
 * say to fetch a browser of its own, which no test here wants. */
function find(): { chrome: string; major: string } {
  const chrome = process.env.CHROME;
  if (!chrome) throw new Error("CHROME is not set: `nerd test` gives a test the Chrome to run, and `nerd browser` says where it is");
  const { error, stdout } = spawnSync(chrome, ["--version"], { encoding: "utf8" });
  const major = stdout?.match(/(\d+)\.\d+\.\d+\.\d+/)?.[1];
  if (error || !major) throw new Error(`no Chrome at ${chrome}, as CHROME says: ${error?.message ?? `it said ${JSON.stringify(stdout)}`}`);
  return { chrome, major };
}

/** The user agent of a reader's Chrome of that version, or of its first number, as Chrome itself says it, on a desktop
 * or a phone: `reader` says the desktop's, and a phone's page takes this as its override. */
export function readerAgent(version: string, phone = false): string {
  const major = version.split(".")[0];
  return phone
    ? `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`
    : `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

// Playwright 1.64.1 defaults (Chromium honors only the last --disable-features flag) plus background model/hint
// downloaders so shared Chrome profiles stay small in TMPDIR instead of fetching ~50 MB of models after startup.
const DISABLED_FEATURES = [
  "AvoidUnnecessaryBeforeUnloadCheckSync",
  "DestroyProfileOnBrowserClose",
  "DialMediaRouteProvider",
  "GlobalMediaControls",
  "HttpsUpgrades",
  "LensOverlay",
  "MediaRouter",
  "PaintHolding",
  "ThirdPartyStoragePartitioning",
  "BlockOriginHeaderModificationOnRedirect",
  "AvoidCorsURLLoaderRestartOnRedirect",
  "Translate",
  "AutoDeElevate",
  "OptimizationHints",
  "NetworkTimeServiceQuerying",
  "AimEnabled",
  "msForceBrowserSignIn",
  "msEdgeUpdateLaunchServicesPreferredVersion",
  "OptimizationGuideModelDownloading",
  "OptimizationHintsFetching",
  "OptimizationTargetPrediction",
];

function launchArgs(raw: string[]): string[] {
  const features = new Set(DISABLED_FEATURES);
  const kept: string[] = [];
  for (const arg of raw) {
    if (arg.startsWith("--disable-features=")) {
      for (const f of arg.slice("--disable-features=".length).split(",")) if (f) features.add(f);
    } else {
      kept.push(arg);
    }
  }
  return ["--disable-domain-reliability", `--disable-features=${[...features].join(",")}`, ...kept];
}

/** Where `launch` says each Chrome it has started, for harness.ts to hear what is asked of it, a suite's own too (crux#776):
 * a channel, as a product may take this file alone, and the harness runs a suite with no browser without loading it. */
const launched = channel("crux.chrome.launch");

/** Starts Chrome: every process of it gone, and its profile, a directory of its own, removed, when it is closed. Where
 * the test dies first, by what it threw, process.exit or a signal, Playwright's handlers do the same; killed outright,
 * Chrome ends with the pipe it was driven over, and its profile is left in the temporary directory. */
export async function launch({ reader, args = [], ...options }: Options = {}): Promise<Browser> {
  const { chrome, major } = find();
  const machine = (process.env.CHROME_ARGS ?? "").split(" ").filter(Boolean);
  // A launch that names no `timeout` waits as Playwright says, since crux gives none: Playwright 1.64.1 gives
  // chromium.launch 180 s to start Chrome and connect to it (DEFAULT_PLAYWRIGHT_LAUNCH_TIMEOUT, playwright-core's
  // lib/coreBundle.js), then fails.
  const started = await chromium.launch({
    ...options,
    executablePath: chrome,
    // Playwright turns the sandbox off unless told, and Chrome runs with it here.
    chromiumSandbox: true,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: launchArgs([...machine, ...(reader ? readerArgs(major) : []), ...args]),
  });
  const browser = reader ? await asReader(started) : started;
  launched.publish(browser);
  return browser;
}

function readerArgs(major: string): string[] {
  return [
    // Chrome over its DevTools port says navigator.webdriver true, and Emulation.setAutomationOverride does not clear
    // it (crux#85, blog#99): this does, and that sets it again, tab by tab, where a test wants automation.
    "--disable-blink-features=AutomationControlled",
    // Chrome headless says HeadlessChrome: crux's telemetry drops what such a browser sends (crux#23, crux#55).
    `--user-agent=${readerAgent(major)}`,
    // Where asReader reaches it, by the port it chooses.
    "--remote-debugging-port=0",
  ];
}

/** Which process Chrome is, leading a process group of its renderers and services, and its profile. */
export async function chromeProcess(browser: Browser): Promise<{ pid: number; profile: string }> {
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  await session.detach();
  const pid = processInfo.find((p) => p.type === "browser")!.id;
  // Chrome writes its own process title, its arguments one string with spaces between.
  const profile = readFileSync(`/proc/${pid}/cmdline`, "utf8").match(/--user-data-dir=(.+?)(?: --|\0|$)/)?.[1];
  if (!profile) throw new Error(`Chrome, process ${pid}, names no profile`);
  return { pid, profile };
}

/** Where the Chrome of that profile listens, by the file it writes the port and path to. Chrome makes the file and then
 * fills it, so one with less than both is waited on as one not there is: read between the two on a full machine, it gave
 * a port `undefined` (crux#816). */
export async function devtoolsAt(profile: string, timeoutMs = 10_000): Promise<string> {
  const active = join(profile, "DevToolsActivePort");
  for (let waited = 0; ; waited += 10) {
    const [, port, path] = (existsSync(active) && readFileSync(active, "utf8").match(/^(\d+)\n(\/devtools\/browser\/[\da-f-]{36})\s*$/)) || [];
    if (port) return `ws://127.0.0.1:${port}${path}`;
    if (waited >= timeoutMs) throw new Error(`Chrome wrote no port and path to ${active} in ${timeoutMs / 1000} s`);
    await sleep(10);
  }
}

/** The same Chrome over a second connection, whose first context holds no tab visible. Playwright keeps every page it
 * drives shown, by focus emulation (Emulation.setFocusEmulationEnabled), so that no page of chromium.launch's is ever
 * hidden, and another session's call cannot lift it: what a page sends as it is hidden, as crux's load does, is never
 * sent. `noDefaults` lifts it for the connection's first context alone, not for those of newContext. Closing it closes
 * the Chrome launch started, which keeps what to do where the test dies. */
async function asReader(started: Browser): Promise<Browser> {
  const { profile } = await chromeProcess(started);
  const address = await devtoolsAt(profile);
  // A connection's own temporary directory, where none is given, goes only with a clean close: the profile goes always.
  const connection = { noDefaults: true, isLocal: true, artifactsDir: profile };
  // crux gives no `timeout` here, so it waits as Playwright says: Playwright 1.64.1 gives chromium.connectOverCDP 30 s
  // to connect to a Chrome already started (DEFAULT_PLAYWRIGHT_TIMEOUT, playwright-core's lib/coreBundle.js), then fails.
  const browser = await chromium.connectOverCDP(address, connection);
  browser.close = (options) => started.close(options);
  await takeDownloads(browser, profile);
  return browser;
}

/** Has the first context's downloads told to the test, as its page's `download`, and kept where `download.path()` looks,
 * in the profile, as those of every other context are (crux#816). `noDefaults` leaves both undone for that context alone:
 * its test waited for an event that never came, and the file went to the person's own Downloads. */
async function takeDownloads(browser: Browser, profile: string): Promise<void> {
  // Chrome tells a session of downloads once it asks, for all contexts, and Playwright's own session, the one it hears,
  // asks only as it opens a context: this one is for that alone, and what it asked outlives it.
  await (await browser.newContext()).close();
  // Where they go holds while the session that said it is attached, so this one stays for as long as Chrome does. A test
  // may still say a place of its own, by a session of its own: the last said holds.
  const session = await browser.newBrowserCDPSession();
  await session.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: profile });
}

export type HideOptions = {
  /** How long, in ms, `hide` polls `document.visibilityState` before failing. Defaults to 5_000 ms. */
  timeoutMs?: number;
};

/** Hides a page of a reader's Chrome, in `browser.contexts()[0]`, as a tab opened over it does, and gives that tab,
 * which the test closes, or leaves over it. A page of any other context, or of a Chrome not a reader's, stays shown, as
 * asReader says, and this fails, saying so. */
export async function hide(page: Page, { timeoutMs = 5_000 }: HideOptions = {}): Promise<Page> {
  const over = await page.context().newPage();
  await over.bringToFront();
  // Asked again and again, not by waitForFunction, which a page's policy refuses to run, and polls frames a hidden page
  // does not draw.
  for (let waited = 0; (await page.evaluate("document.visibilityState")) !== "hidden"; waited += 25) {
    // Without its query and fragment, which may hold a token, as harness.ts's unqueried cuts every address it quotes
    // (crux#634): launch.ts is a part a product takes alone, and imports nothing of the harness's.
    if (waited >= timeoutMs) throw new Error(`${page.url().split(/[?#]/)[0]} stayed shown: only a page of a reader's first context is hidden`);
    await sleep(25);
  }
  return over;
}

/** The names of the events a request of a page's posts by code of its own (crux#768): none for any other request. The part
 * usage, the one sender a page has (crux#765), names a visit in every post, in the shape the part telemetry takes; page
 * speed's, a list of `load.` events, measures the page and names none, and is none of these. `body` is null where it can't
 * be read, as a Blob's by Playwright where nothing routes the page's requests: page speed never sends one. */
export function ownEvents({ method, url, body }: { method: string; url: string; body: string | null }): string[] {
  const { pathname, searchParams } = new URL(url);
  if (method !== "POST" || pathname !== "/nerd/event" || /^[0-9a-f]{16}$/.test(searchParams.get("visit") ?? "")) return [];
  let events: unknown[];
  try {
    events = [JSON.parse(body ?? "null")].flat();
  } catch {
    events = [null];
  }
  const names = events.map((event) => {
    const name = (event as { name?: unknown } | null)?.name;
    return typeof name === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name) ? name : "an event whose name can't be read";
  });
  return [...new Set(names.filter((name) => !name.startsWith("load.")))];
}

/** What a test fails with for the events of `ownEvents`, by their names alone, and no more of what the page sent: the
 * harness a part, and usage's heard.ts a test that hears a page itself. */
export const ownPosted = (names: string[]): string =>
  `it posted ${names.join(", ")} to /nerd/event with no visit, by code of its own: count it with crux's part usage instead (crux/usage/GUIDE.md, Whose job is what)`;
