// A test of pages made of many parts (crux#118), the generic half of synth-exp's runner and what zx-spectrum's came to:
// nothing of a product here. A product's runner says where its suites are, and each suite is a directory: suite.mjs says
// how its pages open and what a part must leave as it found it, and every other .mjs in it is a group of parts.
//
//   // tests/run.mjs, or web/tests/run.mjs, run as `crux/chrome/node_modules/.bin/tsx tests/run.mjs SUITE` from a test in nerd.toml
//   import { run } from "../crux/chrome/harness.ts";
//   await run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });
//
//   // tests/SUITE/suite.mjs
//   import { vite } from "../../crux/chrome/harness.ts";
//   export default { limit: 10, serve: vite(createServer, { root: "web" }), open: (page, base) => page.goto(base) };
//
//   // a suite whose Chrome is a reader's, in its suite.mjs or as the default of a runner's suites: what launch takes
//   export default { chrome: { reader: true }, open: (page, base) => page.goto(base) };
//
//   // tests/SUITE/library.mjs
//   import { group } from "../../crux/chrome/harness.ts";
//   const test = group("library", { covers: ["web/src/library"], why: "what a person does with it" });
//   test("a search narrows the list", async ({ page }) => { ... });
//
//   // a part of an `each` group that tests other files than its group: it says them, in place of the group's
//   test("the tape deck plays", { covers: ["web/src/tape"] }, async ({ page }) => { ... });
//
//   // a suite whose parts are each a reader's tab, as a test of what a page sends as it is hidden needs
//   export default { chrome: { reader: true }, tab: true, each: true, open: (page, base) => page.goto(base) };
//   test("its load is sent as it is hidden", async ({ page }) => { const over = await hide(page); ... }); // launch's hide
//
//   tests/run.mjs SUITE [words…] [--seed N] [--list] [--chosen]
//
//   # nerd.toml: an alone suite's selects, so that a change it runs no part for begins at once, not after the machine's
//   # other tests (nerd#2432). --chosen prints each part a change would run on stdout, `group › title` one a line, and
//   # nothing where none would; its summary goes to stderr. It loads the suite and starts no server or Chrome, and a
//   # granular fault, words no part has, or any error exits non-zero.
//   selects = "sh tests/tsx.sh tests/run.mjs SUITE --chosen"
//
//   // a product's unit test of which parts a change runs, in process, with nothing run: the groups --list prints
//   import { chooseGroups, readSuite } from "../crux/chrome/harness.ts";
//   const suite = await readSuite({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) }, "SUITE");
//   chooseGroups(suite, ["web/src/library/list.ts"]).chosen;
//
// - words: only the parts whose group and title have every one of them.
// - Without words, NERD_CHANGED chooses the parts that cover what changed, each by its group's covers, or by its own where
//   it says them, and always its file; a change to what every group shares, or to an existing file no part claims, runs
//   them all, and those not run are reported skipped. A deleted file no part covers runs nothing. A suite's `granular`
//   fails instead where a file that is there would run too much.
//   A suite's `narrow` says what a change to a file stands for, read against NERD_BASE: a list of imports runs for its lines.
//   Of the harness's own directory, what every group shares is `runsOn`; the rest, the part's own tests, stands for nothing.
// - One Chrome for the run. Each group starts on a fresh page in a context of its own, or each part does (`each`). A page
//   a part failed on, or left otherwise than it found it, is closed, and the next part starts on a fresh one.
// - Groups, and the parts in each, go in an order shuffled from a seed the run says, to run it again.
// - Groups run side by side (`parallel`, four when not said), the longest first by NERD_USUAL, a part not timed yet by
//   its limit, in one process. A group that says `alone` runs first, with nothing beside it, one at a time too.
// - A group that says `tab` opens a tab of a reader's Chrome, in the context it starts with, which the rest of its suite
//   may run beside. Those tabs share a window, and only one of them is shown, so they go one at a time, of the four side
//   by side; a tab, and what it opened, is closed where a page would be, and its context's routes go with it. The context
//   stays, with its cookies and storage: what a part leaves there is the next tab's.
// - Chrome keeps one trace for the whole browser, so a part takes it in turn: a Tracing.start on a CDP session its
//   context made waits until the trace before it completes, and a trace a part leaves going is ended as the part ends.
// - What a suite's module keeps for the group running, as its page, it takes from `current()`.
// - An error thrown in a page or written to its console fails the part it came in, in any page of the part's context.
// - Each part is held to a limit of its own, seconds, its suite's unless it says. On a machine that kept the run from
//   running it has three times that and all the machine kept from it, up to ten times its limit, where one that hangs
//   on a busy machine still fails. A wait on the page ends with the part, saying what it waited for.
// - A page's opening is held to `opening`, seconds, in the same way, and says what it waited for where it ran out.
// - A judgment of real time (`inTime`) that fails where the machine kept the run from running for STALLED ms of one second
//   is inconclusive, and fails nothing: it measured the machine. Waits of a fraction of a ms, which a quiet machine adds up
//   to more than that over a long part, excuse nothing. One that says when it was late is inconclusive only where the
//   machine kept the run from running near each of those moments: `inTime(!late.length, "late frames", late)`.
// - A suite that allows some late moments asks which the machine delayed (`delayed`) and judges the rest; and what it knows
//   of the machine and the harness does not, as others' use of the GPU, it says by throwing `Inconclusive`.
// - Each part is reported as it ends, in the file NERD_REPORT names, and in a suite that `says`, with what
//   a part that passed returned. The options a suite can say are `Options`, below;
//   a runner's are the defaults of all its suites, and suite.mjs says what is its own.

import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel, type MessagePort, receiveMessageOnPort, Worker } from "node:worker_threads";
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, ConsoleMessage, Page, Request, Route, WebError } from "playwright-core";
import type { Options as ChromeOptions } from "./launch.ts";

type Fulfilled = NonNullable<Parameters<Route["fulfill"]>[0]>;

/** What answers a request to another server: `url`, as `page.route` takes it, and how Playwright's `route.fulfill` is
 * told to answer, or `answer`, which says that for each request. A `path` is read from the suite's directory. */
export type Recording = Fulfilled & { url: string | RegExp; answer?: (request: Request) => Fulfilled | Promise<Fulfilled> };

/** What a part is given: its page (null in a suite with no browser), that page's context, the Chrome of the run, and
 * the address its pages are served at. */
export type Here = { page: Page; context: BrowserContext; browser: Browser; base: string };

type Served = { base: string; close: () => unknown };

export type Options = {
  /** How many seconds a part may take, unless it says: 10 when not given. */
  limit?: number;
  /** How many seconds a page may take to open, a limit that stretches as a part's does: 60 when not given. */
  opening?: number;
  /** How many groups run side by side: 4 when not given. */
  parallel?: number;
  /** Files every group shares, from the root: a change to one runs them all. */
  shared?: string[];
  /** What a change to a file stands for, by the file's path from the root: given it as it was at NERD_BASE (null where it
   * was not there) and as it is (null where it is gone), the files whose parts run in its place, or null for what its
   * claim or `shared` says. A shared file each of whose lines stands for one file, as a list of imports, runs only for
   * the lines that changed (crux#195). Where nerd gives no NERD_BASE, or one git cannot read, nothing stands for another. */
  narrow?: Record<string, (was: string | null, now: string | null) => string[] | null>;
  /** Holds the suite to run only what a change touches (crux#168): every file `files` says, patterns as nerd.toml's, is
   * claimed by a part or shared, and none but what is shared has more than `most` of the parts run for it, a quarter when
   * not said. Each is judged before Chrome starts, by what a change would run and not by how long that takes, and a run
   * that breaks one fails. */
  granular?: { files: string[]; most?: number };
  /** Starts what serves the pages, on a port it chooses, never one written down: `vite` for a dev server. */
  serve?: () => Promise<Served>;
  /** Runs once the suite's parts, browser and server have ended, where any part ran; what it throws fails the run. */
  after?: (summary: { whole: boolean; parts: number; passed: number; failed: number; inconclusive: number }) => unknown;
  /** The page made ready, before each group's parts, or each part's. */
  open?: (page: Page, base: string) => unknown;
  /** Says how the page stands, after it opens, for `neutral`. */
  start?: (page: Page) => unknown;
  /** What a part left otherwise than `start` found it, a line each: none where it left all as it found it. */
  neutral?: (page: Page, start: unknown) => string[] | Promise<string[]>;
  /** What `neutral` looks after, in what a failure says. */
  neutralName?: string;
  viewport?: { width: number; height: number };
  /** The rest of what a context is made with. */
  context?: BrowserContextOptions;
  /** The page's console warnings fail a part too, not only its errors. */
  warnings?: boolean;
  /** Each part on a fresh page of its own, not one page for the group: then each part is run side by side. */
  each?: boolean;
  /** What the page asks of other servers: where a suite says this, what none of them answers fails the part. */
  recordings?: Recording[];
  /** No Chrome: its parts open their own, or none. */
  browser?: false;
  /** Reports what each part that passed returned too, as what it measured: nerd prints and keeps it, where it is else only printed here. */
  says?: boolean;
  /** How launch starts Chrome, as `args` or `reader`. */
  chrome?: ChromeOptions;
  /** A tab of a reader's first context, not a context of its own: the only page launch's `hide` can hide. */
  tab?: boolean;
};

type GroupOptions = Pick<Options, "limit" | "open" | "start" | "neutral" | "neutralName" | "viewport" | "context" | "warnings" | "each" | "tab"> & {
  /** The files its parts test, from the root, patterns as nerd.toml's: a change to one has them run, but for a part that says its own. */
  covers?: string[];
  /** Why its parts need a browser, where each would say the same. */
  why?: string;
  /** What `open` made, put away, after its parts. */
  close?: () => unknown;
  /** Runs first, with nothing beside it, as what judges real time does. */
  alone?: boolean;
};

type PartOptions = {
  why?: string;
  limit?: number;
  /** Patterns of what the part makes the page say on purpose: whatever else it says fails it, as always. */
  reports?: RegExp[];
  /** The context of a part of an `each` group, over its suite's and group's. */
  context?: BrowserContextOptions;
  /** The files a part of an `each` group tests, in place of its group's: a change to one runs it, and not the group's other parts. */
  covers?: string[];
};

type Fn = (here: Here) => unknown;
/** A part as read: `own` is what a change to runs it, its covers (or its group's) and its file, from the root. */
export type Part = { title: string; why: string; limit?: number; reports: RegExp[]; context?: BrowserContextOptions; covers?: string[]; own: string[]; fn: Fn };
/** A group as read: `file` is where it was made, absolute; `own` is its covers and that file, from the root. */
export type Group = GroupOptions & { name: string; file: string; covers: string[]; own: string[]; parts: Part[] };
/** A suite as read: its options, what every group shares, from the root, and its groups in the order of their files. */
export type Suite = Options & { name: string; dir: string; shared: string[]; part: string; groups: Group[] };

/** The files of the harness's own directory that a suite runs on: itself, launch, which it imports, and what installs
 * their one dependency. The rest of the part, its own tests and their stand-ins, are its own test's, and run none of a
 * product's parts: a change to them alone stands for nothing, however wide the covers that gave it (crux#201). */
export const runsOn = ["harness.ts", "launch.ts", "ready.sh", "package.json", "package-lock.json"];

/** `changed`, less the files of the part at `part` (its directory from the root) that no suite runs on. */
export function ranOn(changed: string[], part: string): string[] {
  if (!part || part.startsWith("..")) return changed;
  return changed.filter((file) => !file.startsWith(`${part}/`) || runsOn.includes(file.slice(part.length + 1)));
}
type Unit = { group: Group; parts: Part[] };

const places = new AsyncLocalStorage<Here>();
/** The page, its context and the rest of the part running here, for what a suite's module cannot be handed: groups run
 * side by side in one process, so a module that kept the page in a variable would have the last group's. */
export const current = (): Here => {
  const here = places.getStore();
  if (!here) throw new Error("current() outside a part");
  return here;
};

// --- Chrome's one trace ----------------------------------------------------------------------------------------------

/** Chrome keeps one trace for the whole browser: a second Tracing.start, from any session of any page, is refused,
 * "Tracing has already been started (possibly in another tab)". Groups run side by side in one Chrome, so two parts that
 * trace failed one of them whenever their traces met: synth-exp's playback and topbar, in crux's products at 4:19 AM on
 * Nov 6 and 1:18 AM on Nov 14 (crux#211). So each part takes the trace in turn: a Tracing.start on a session a part's
 * context made waits for the trace before it to complete, and holds it until its own completes, its session detaches,
 * or the part ends, which ends a trace it left going. */
let lastTrace: Promise<void> = Promise.resolve();

/** Waits its turn at Chrome's trace, and gives what lets it go, once however often it is called. */
async function takeTrace(): Promise<() => void> {
  const before = lastTrace;
  let free!: () => void;
  lastTrace = new Promise<void>((resolve) => (free = resolve));
  await before;
  let held = true;
  return () => {
    if (held) (held = false), free();
  };
}

/** What ends each trace a part still holds, by the part. */
const tracesOf = new WeakMap<Here, Set<() => Promise<void>>>();

/** The traces `here` holds, as a set its end empties. */
const tracesHeld = (here: Here | undefined) => {
  if (!here) return new Set<() => Promise<void>>();
  let held = tracesOf.get(here);
  if (!held) tracesOf.set(here, (held = new Set()));
  return held;
};

/** `session`, its Tracing.start taking its turn at Chrome's trace, which it gives back as the trace completes, as it
 * detaches, or as `held` is ended. */
function oneTrace(session: CDPSession, held: Set<() => Promise<void>>): CDPSession {
  const send = session.send.bind(session) as (method: string, params?: object) => Promise<unknown>;
  const detach = session.detach.bind(session);
  let free: (() => void) | null = null;
  let completed: () => void = () => undefined;
  const done = () => {
    free?.();
    free = null;
    held.delete(end);
    completed();
  };
  /** Ends the trace it holds, and waits for Chrome to say it is complete, as a new one is refused until then. */
  const end = async () => {
    if (!free) return;
    const complete = new Promise<void>((resolve) => (completed = resolve));
    await send("Tracing.end").catch(() => undefined);
    await within(complete, 10, "Chrome's trace was still completing").catch(() => undefined);
    done();
  };
  session.on("Tracing.tracingComplete", done);
  session.send = (async (method: string, params?: object) => {
    if (method !== "Tracing.start" || free) return send(method, params);
    free = await takeTrace();
    held.add(end);
    try {
      return await send(method, params);
    } catch (e) {
      done();
      throw e;
    }
  }) as CDPSession["send"];
  // (Chrome ends a trace whose session detaches: the next may begin once it has.)
  session.detach = async () => {
    try {
      await detach();
    } finally {
      done();
    }
  };
  return session;
}

const tracing = new WeakSet<BrowserContext>();

/** `context`, each CDP session it makes taking its turn at Chrome's trace, for the part that makes it: once, as a reader's
 * tabs share theirs. */
function tracesInTurn(context: BrowserContext) {
  if (tracing.has(context)) return;
  tracing.add(context);
  const make = context.newCDPSession.bind(context);
  context.newCDPSession = async (page) => oneTrace(await make(page), tracesHeld(places.getStore()));
}

/** Ends each trace the part running in `here` left going. */
async function endTraces(here: Here) {
  for (const end of [...tracesHeld(here)]) await end();
}

/** The file being read, and the groups read: a group belongs to the file that made it. */
let reading: string | null = null;
const registered: Group[] = [];

const GROUP_OPTION_KEYS: Record<keyof GroupOptions, true> = {
  limit: true,
  open: true,
  start: true,
  neutral: true,
  neutralName: true,
  viewport: true,
  context: true,
  warnings: true,
  each: true,
  tab: true,
  covers: true,
  why: true,
  close: true,
  alone: true,
};

const PART_OPTION_KEYS: Record<keyof PartOptions, true> = {
  why: true,
  limit: true,
  reports: true,
  context: true,
  covers: true,
};

function checkOptionKeys(who: string, given: unknown, allowed: Record<string, true>, file: string) {
  if (typeof given !== "object" || given === null || Array.isArray(given)) {
    throw new Error(`${file}: ${who} options must be an object`);
  }
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(allowed, key)) {
      throw new Error(`${file}: ${who} has unknown option "${key}" (known: ${Object.keys(allowed).join(", ")})`);
    }
  }
}

/** A group of parts, in the file that calls it. Gives its `test`: test(title, { why, limit, reports, context, covers }, fn), or
 * test(title, fn) where the group says why, and fn takes what `Here` says and may give a line to say beside its ok. */
export function group(name: string, options: GroupOptions = {}) {
  const file = reading;
  if (!file) throw new Error(`group "${name}" made outside a suite's file: the harness reads each .mjs in a suite's directory`);
  checkOptionKeys(`group "${name}"`, options, GROUP_OPTION_KEYS, file);
  const made: Group = { ...options, name, file, covers: options.covers ?? [], own: [], parts: [] };
  registered.push(made);
  return function test(title: string, given: PartOptions | Fn, fn?: Fn) {
    const options = typeof given === "function" ? {} : given;
    const run = typeof given === "function" ? given : fn!;
    checkOptionKeys(`"${title}"`, options, PART_OPTION_KEYS, file);
    const why = options.why ?? made.why;
    if (!why) throw new Error(`${file}: "${title}" does not say why it needs a browser ({ why: "…" }). If it does not need one, it is a unit test.`);
    if (made.parts.some((p) => p.title === title)) throw new Error(`${file}: two parts called "${title}"`);
    made.parts.push({ title, why, limit: options.limit ?? made.limit, reports: options.reports ?? [], context: options.context, covers: options.covers, own: [], fn: run });
  };
}

/** Why a group cannot be on a tab, where it cannot: said, as it would otherwise run on something else than it says. */
export function cannotTab(suite: Options, group: Pick<Options, "context" | "viewport"> & { parts: { context?: BrowserContextOptions }[] }): string | null {
  if (!suite.chrome?.reader || suite.browser === false) return "its group is on a tab, which only a reader's Chrome has: say `chrome: { reader: true }`";
  const said = suite.context ?? suite.viewport ?? group.context ?? group.viewport ?? group.parts.find((p) => p.context);
  return said ? "its group is on a tab, of a context Chrome made, which takes no context or viewport: say it to the page" : null;
}

/** How many times each file has been imported by `load`: a module is evaluated once, at its first import, so a file read
 * again is imported afresh, under a query, and makes its groups again as it is now (crux#599). */
const imported = new Map<string, number>();
function afresh(file: string): string {
  const href = pathToFileURL(file).href;
  const times = imported.get(href) ?? 0;
  imported.set(href, times + 1);
  return times ? `${href}?read=${times}` : href;
}

/** The read going, which the next waits for: `reading` and `registered` are one file's at a time. */
let reads: Promise<unknown> = Promise.resolve();

/** A suite's options and groups, read from `dir`. `shared` gets what every group runs on. */
function load(name: string, dir: string, root: string, defaults: Options, runner: string): Promise<Suite> {
  const read = reads.then(() => loadAlone(name, dir, root, defaults, runner));
  reads = read.catch(() => undefined);
  return read;
}

async function loadAlone(name: string, dir: string, root: string, defaults: Options, runner: string): Promise<Suite> {
  const fromRoot = (file: string) => relative(root, file).split("\\").join("/");
  const files = readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort();
  if (!files.includes("suite.mjs")) throw new Error(`${dir} has no suite.mjs`);
  const options: Options = { ...defaults, ...(await import(afresh(join(dir, "suite.mjs")))).default };
  const groups: Group[] = [];
  try {
    for (const file of files.filter((f) => f !== "suite.mjs")) {
      reading = join(dir, file);
      await import(afresh(reading));
      const read = registered.splice(0);
      if (!read.length) throw new Error(`${reading} registers no group: a file in a suite is a group of parts, or its suite.mjs`);
      for (const g of read) {
        const file = fromRoot(g.file);
        for (const p of g.parts) p.own = [...(p.covers ?? g.covers), file];
        groups.push({ ...g, own: [...g.covers, file] });
      }
    }
  } finally {
    // A file that threw leaves nothing for the next read to find.
    reading = null;
    registered.length = 0;
  }
  for (const [i, g] of groups.entries()) {
    if (groups.findIndex((other) => other.name === g.name) !== i) throw new Error(`${g.file}: two groups called "${g.name}"`);
    const shares = !(g.each ?? options.each);
    if (shares && g.parts.some((p) => p.context)) throw new Error(`${g.file}: a part says its context, and its group shares one page: say \`each\``);
    if (shares && g.parts.some((p) => p.covers)) throw new Error(`${g.file}: a part says its covers, and its group shares one page: say \`each\``);
    const refused = (g.tab ?? options.tab) && cannotTab(options, g);
    if (refused) throw new Error(`${g.file}: ${refused}`);
  }
  const shared = [...(options.shared ?? []), fromRoot(join(dir, "suite.mjs")), ...runsOn.map((f) => fromRoot(join(import.meta.dirname, f))), fromRoot(runner)];
  return { ...options, name, dir, shared, part: fromRoot(import.meta.dirname), groups };
}

const short = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", "));

/** The parts `changed` (the changed files a test covers, as nerd gives them) call for, by group, and why: those that
 * cover one of them; all of them for a file every group shares, or an existing file (`exists`) no part claims, which is
 * said, so that it is given to the parts that test it. A deleted file no part covers runs nothing. Nothing changed: all
 * of them. */
export function chooseGroups<G extends { name: string; parts: { own: string[] }[] }>(
  suite: { shared: string[]; groups: G[] },
  changed: string[],
  exists: (file: string) => boolean = () => true,
) {
  const whole = suite.groups.map((group) => ({ group, parts: group.parts as G["parts"] }));
  if (!changed.length) return { chosen: whole, because: "every group" };
  const everyone = changed.filter((p) => covered(suite.shared, p));
  const nobody = changed.filter((p) => exists(p) && !covered(suite.shared, p) && !suite.groups.some((g) => g.parts.some((part) => covered(part.own, p))));
  if (everyone.length) return { chosen: whole, because: `every group, for ${short(everyone)}, which they all share` };
  if (nobody.length) return { chosen: whole, because: `every group, for ${short(nobody)}, which no part covers: give it to the parts that test it (in their covers, or their group's)` };
  const chosen = whole.map((c) => ({ ...c, parts: c.parts.filter((part) => changed.some((p) => covered(part.own, p))) as G["parts"] })).filter((c) => c.parts.length);
  if (!chosen.length) return { chosen: [], because: `nothing, for ${short(changed)}, which ${changed.length === 1 ? "is" : "are"} gone` };
  const hit = changed.filter((p) => exists(p) || suite.groups.some((g) => g.parts.some((part) => covered(part.own, p))));
  const said = chosen.map(({ group, parts }) => (parts.length < group.parts.length ? `${group.name} (${parts.length} of its ${group.parts.length})` : group.name));
  return { chosen, because: `${said.join(", ")}, for ${short(hit)}` };
}

/** `changed` with each file `narrow` names in place of what it says the file's change stands for, a file it gives null
 * for left as it is; `was` reads a file as it was at the base, null where it was not there. */
export function standsFor(changed: string[], narrow: Options["narrow"], was: (file: string) => string | null, now: (file: string) => string | null): string[] {
  const files = changed.flatMap((file) => (narrow?.[file] ? (narrow[file](was(file), now(file)) ?? [file]) : [file]));
  return [...new Set(files)];
}

/** A file of the root's as it was at `base`, by git: null where it was not there. Undefined where git cannot read `base`
 * itself, which then narrows nothing. */
function atBase(root: string, base: string | undefined): ((file: string) => string | null) | undefined {
  const git = (...args: string[]) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (!base || git("cat-file", "-e", `${base}^{commit}`).status !== 0) return undefined;
  return (file) => {
    const shown = git("show", `${base}:./${file}`);
    return shown.status === 0 ? shown.stdout : null;
  };
}

/** The files under `root` that `patterns` take, by their paths from there, what is built or installed left out. */
export function claimable(root: string, patterns: string[]): string[] {
  const walk = (from: string): string[] =>
    readdirSync(join(root, from), { withFileTypes: true }).flatMap((entry) => {
      if (["node_modules", "target", ".git", "build", ".gradle"].includes(entry.name)) return [];
      const path = from ? `${from}/${entry.name}` : entry.name;
      return entry.isDirectory() ? walk(path) : [path];
    });
  return walk("").filter((path) => covered(patterns, path));
}

/** What keeps a suite from running only what a change touches, a line each: of `files`, one neither shared nor claimed
 * by a part, and one not shared that more than `most` of the parts claim. */
export function coarse(suite: { shared: string[]; groups: { parts: { own: string[] }[] }[] }, files: string[], most = 0.25): string[] {
  const parts = suite.groups.flatMap((g) => g.parts);
  return [...new Set(files)].flatMap((file) => {
    if (covered(suite.shared, file)) return [];
    const claims = parts.filter((p) => covered(p.own, file)).length;
    if (!claims) return [`${file} is claimed by no part: name it in the covers of the parts that test it`];
    if (claims > parts.length * most) return [`${file} runs ${claims} of the ${parts.length} parts, more than ${Math.floor(most * 100)}%: split what holds them, or say it is shared`];
    return [];
  });
}

/** A generator of numbers in [0, 1) from a seed (mulberry32). */
function numbers(from: number) {
  let a = from >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const hash = (text: string) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);

/** The groups chosen in an order from the seed. Each group's parts are in an order from the seed and its name alone, so
 * that one group run again, or the parts with some words, go in the order they went among the rest. */
export function ordered<U extends { group: { name: string; parts: P[] }; parts: P[] }, P>(chosen: U[], seed: number): U[] {
  return shuffled(chosen, numbers(seed)).map((c) => {
    const all = shuffled(c.group.parts, numbers(seed ^ hash(c.group.name)));
    return { ...c, parts: all.filter((p) => c.parts.includes(p)) };
  });
}

/** The units in the order side by side hands them out: the longest first, so that the last to end ends soonest. A part
 * is as long as it usually takes (`usual`, seconds by "<group> › <title>", as nerd hands them over); one not timed yet
 * as long as its limit (`limitOf`), which puts its group early. */
export function longestFirst<P extends { title: string }, U extends { group: { name: string }; parts: P[] }>(units: U[], usual: Record<string, number>, limitOf: (part: P) => number): U[] {
  const length = (u: U) => u.parts.reduce((s, p) => s + (usual[`${u.group.name} › ${p.title}`] ?? limitOf(p)), 0);
  return [...units].sort((a, b) => length(b) - length(a));
}

// --- The machine ---------------------------------------------------------------------------------------------------

/** A moment that was late, as a frame that took too long: `ms` long, and `at` its end, in ms since the epoch, which in a
 * page is `performance.timeOrigin` and what `performance.now()` or a frame's time says. */
export type Late = { at: number; ms: number };

/** What the machine kept from the run between two looks, in ms, `from` and `to` as `Late` says `at`. */
export type Span = { from: number; to: number; ms: number };

/** A judgment of real time that did not hold: such a part measures the machine as well as the code. Failed while the
 * machine kept the run from running, it is inconclusive; failed on a machine that kept nothing from it, it fails. One
 * that says when it was `late` is judged by what the machine kept from the run near each of those moments, and fails
 * where it names none. */
export class RealTime extends Error {
  readonly late?: Late[];
  constructor(message: string, late?: Late[]) {
    super(message);
    this.late = late;
  }
}

/** `assert`, for a judgment of real time, and where it can say them, each moment that was `late`. */
export function inTime(cond: unknown, message: string, late?: Late[]) {
  if (!cond) throw new RealTime(message, late);
}

/** Thrown by a part whose suite knows that it measured the machine: reported inconclusive, with why. */
export class Inconclusive extends Error {}

/** Thrown by a part that cannot run here, as one whose fixture cannot be had: reported skipped, with why. */
export class Skip extends Error {}

/** How long, in ms, the run may be kept from running before a judgment of real time it fails is inconclusive: synth-exp's
 * tightest margin, an event stamped 30 ms from now. A part on a quiet machine is kept a few ms each second. */
export const STALLED = 30;

/** How long, in ms, what was kept is added up for `STALLED`: a wait here and a wait there make nothing late. */
export const TOGETHER = 1000;

/** How far, in ms, either side of a late moment what the machine kept counts against it: the page's clock is not ours. */
export const NEAR = 50;

/** How far a limit stretches at once on a machine that kept a part from running: with every core busy a chip also runs
 * slower, which no count sees. What the machine kept from it comes on top (`reach`). */
export const STRETCH = 3;

/** How far a limit stretches at its most: a page spinning on a busy machine keeps its own run waiting, so what was kept
 * grows as fast as the clock, and this is the end of it. zx-spectrum's web-page at 18:15 on Oct 31, waiting 76% of its
 * 8m33s, took 11 times what it takes on a quiet machine, which a part within its limit there would have just done. */
export const FURTHEST = 10;

/** How long, in ms, a limit of `seconds` gives a part the machine has kept from running for `waited` ms. */
export function reach(seconds: number, waited: number): number {
  const limit = seconds * 1000;
  return waited < STALLED ? limit : Math.min(limit * STRETCH + waited, limit * FURTHEST);
}

/** Where Linux says what this run has waited for a CPU: the pressure stall information of its cgroup, which holds what
 * nerd's scope holds, its Chrome too. Null where the system does not say. */
const pressure = (() => {
  try {
    const at = `/sys/fs/cgroup${/^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))?.[1]}/cpu.pressure`;
    readFileSync(at);
    return at;
  } catch {
    return null;
  }
})();

/** What this run has waited for a CPU, in ms: null where the system does not say. */
function cpuWaited(): number | null {
  try {
    return Number(/^some .*total=(\d+)/m.exec(readFileSync(pressure!, "utf8"))![1]) / 1000;
  } catch {
    return null;
  }
}

/** By the thread `watch` starts: what this process has overslept, in ms, the turns taken at counting it, and the looks at
 * what it has waited for a CPU. */
let overslept: Int32Array | null = null;

/** What that thread has seen the machine keep from the run, and what it says it by. */
const seen: Span[] = [];
let seeing: MessagePort | null = null;

/** Starts a thread that sleeps 10 ms at a time and counts what it overslept. A stall, as `nerd test --stalls` makes one
 * and a frozen machine does, holds a process with nothing waiting for a CPU, so the pressure above never sees it; and a
 * thread of its own is not late for what a part's synchronous code keeps the main thread from. It looks at the pressure
 * every 100 ms too, and says when it saw what the machine kept. */
function watch() {
  overslept = new Int32Array(new SharedArrayBuffer(12));
  const { port1, port2 } = new MessageChannel();
  seeing = port1;
  const counts = `
    const { workerData: { overslept, port, pressure } } = require("node:worker_threads");
    const { readFileSync } = require("node:fs");
    const idle = new Int32Array(new SharedArrayBuffer(4));
    const wall = (at) => performance.timeOrigin + at;
    const total = () => {
      try {
        return Number(/^some .*total=(\\d+)/m.exec(readFileSync(pressure, "utf8"))[1]) / 1000;
      } catch {
        return 0;
      }
    };
    let [looked, waited] = [performance.now(), total()];
    for (let from = performance.now(); ; ) {
      Atomics.wait(idle, 0, 0, 10);
      const now = performance.now();
      const late = now - from - 10;
      if (late >= 5) {
        Atomics.add(overslept, 0, Math.round(late));
        port.postMessage({ from: wall(from), to: wall(now), ms: late });
      }
      from = now;
      if (now - looked >= 100) {
        const all = total();
        if (all > waited) port.postMessage({ from: wall(looked), to: wall(now), ms: all - waited });
        [looked, waited] = [now, all];
        Atomics.add(overslept, 2, 1);
      }
      Atomics.add(overslept, 1, 1);
    }`;
  new Worker(counts, { eval: true, workerData: { overslept, port: port2, pressure }, transferList: [port2], execArgv: [] }).unref();
}

/** Once the thread has counted all that has kept this run so far: what wakes a part as a stall ends may wake ahead of
 * it, by as long as a busy machine likes. It counts a turn after it read the clock, so the first turn from here may have
 * read it before now, and the second has not. `which` is 2 for its looks at the pressure, in place of its turns. */
export async function counted(turns = overslept, which = 1) {
  if (!turns) return;
  const from = Atomics.load(turns, which);
  while (Atomics.load(turns, which) - from < 2) await sleep(1); // the thread looked for, not a wait
}

/** How long, in ms, this run has been kept from running, all told. */
const kept = () => (cpuWaited() ?? 0) + (overslept?.[0] ?? 0);

/** Now, in ms since the epoch, as a page's `performance` says it. */
const wall = () => performance.timeOrigin + performance.now();

/** All the machine has been seen to keep from the run, once the thread has looked since now. */
async function sightings(): Promise<Span[]> {
  await counted();
  await counted(overslept, 2);
  for (let said = seeing && receiveMessageOnPort(seeing); said; said = receiveMessageOnPort(seeing!)) seen.push(said.message);
  return seen;
}

/** The most the machine kept from the run in any `TOGETHER` ms between `from` and `to`. */
export function worst(spans: Span[], from: number, to: number): number {
  const during = spans.filter((s) => s.to > from && s.from < to).sort((a, b) => a.from - b.from);
  let [most, sum, first] = [0, 0, 0];
  for (const span of during) {
    sum += span.ms;
    while (span.from - during[first].from >= TOGETHER) sum -= during[first++].ms;
    most = Math.max(most, sum);
  }
  return most;
}

/** Whether the machine delayed a late moment: near it, it kept the run from running for `STALLED` ms, or for half as long
 * as the moment took where that is less. */
export function held({ at, ms }: Late, spans: Span[]): boolean {
  const kept = spans.filter((s) => s.to > at - ms - NEAR && s.from < at + NEAR).reduce((sum, s) => sum + s.ms, 0);
  return kept >= Math.min(STALLED, ms / 2) && kept > 0;
}

/** Those of `late` that the machine delayed, for a suite that allows some late moments and judges the rest. */
export async function delayed<L extends Late>(late: L[]): Promise<L[]> {
  const spans = await sightings();
  return late.filter((moment) => held(moment, spans));
}

/** How long something took, as nerd says it: 1.9s, 24s, 3m05s. */
export function took(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  return `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, "0")}s`;
}

/** What `within` fails with: past its limit. */
export class Overran extends Error {}

/** `work`, or a failure once it has had `seconds`, or as far as `reach` takes that where the machine has kept the run
 * from running since it began. What `work` does after that is left to it. `now` is the clock it judges by, in ms; its
 * timers only say when to look. */
export function within<T>(work: Promise<T>, seconds: number, what: string, waited: () => number = kept, from = waited(), now = () => performance.now()): Promise<T> {
  let timer: NodeJS.Timeout;
  work.catch(() => undefined);
  const t0 = now();
  let looked = false;
  let settled = false;
  const late = new Promise<never>((_, reject) => {
    const look = () => {
      const stalled = waited() - from;
      const ran = now() - t0;
      const left = reach(seconds, stalled) - ran;
      if (left > 0) {
        looked = false;
        timer = setTimeout(look, Math.min(left, 250)); // the limit, looked at again as the machine may stretch it
      } else if (!looked) {
        looked = true;
        void counted().then(() => settled || look()); // a stall that ended just now
      } else if (stalled >= STALLED) reject(new Overran(`${what} after ${took(ran)}: its ${seconds}s limit, stretched as the machine kept it from running ${took(stalled)}`));
      else reject(new Overran(`${what} after ${seconds}s, its limit`));
    };
    timer = setTimeout(look, seconds * 1000); // the limit, not a wait
  });
  return Promise.race([work, late]).finally(() => {
    settled = true;
    clearTimeout(timer);
  });
}

/** What became of a part that threw `failure` (null: nothing), the machine having kept `spans` from the run, and the part
 * gone on between `from` and `to`. */
export function verdict(failure: Error | null, spans: Span[], from: number, to: number): "passed" | "failed" | "inconclusive" | "skipped" {
  if (!failure) return "passed";
  if (failure instanceof Skip) return "skipped";
  if (failure instanceof Inconclusive) return "inconclusive";
  if (!(failure instanceof RealTime)) return "failed";
  const machine = failure.late ? failure.late.length > 0 && failure.late.every((moment) => held(moment, spans)) : worst(spans, from, to) >= STALLED;
  return machine ? "inconclusive" : "failed";
}

// --- Patterns of paths, as nerd matches them -------------------------------------------------------------------------

/** A pattern made a regular expression, as nerd makes it: * is any part of one name, ** any part of the path, ? one
 * character, {a,b} either, a directory covers what is in it, and ! takes back what the patterns before it took. */
function glob(given: string) {
  let p = given.trim();
  const back = p.startsWith("!");
  if (back) p = p.slice(1);
  p = p.replace(/^\.\//, "").replace(/^\//, "");
  let re = "^";
  let open = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (p.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 2;
    } else if (p.startsWith("**", i)) {
      re += ".*";
      i++;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      open++;
      re += "(?:";
    } else if (c === "}" && open > 0) {
      open--;
      re += ")";
    } else if (c === "," && open > 0) re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return { re: new RegExp(`${re}(?:/.*)?$`), back };
}

/** Each pattern made once (crux#204): a whole run of a suite of 267 parts asks `covered` of every file for every part,
 * and making each pattern again on every call spent 7.5 s of synth-exp's before Chrome started. */
const made = new Map<string, ReturnType<typeof glob>>();
const compiled = (given: string) => {
  let one = made.get(given);
  if (!one) made.set(given, (one = glob(given)));
  return one;
};

/** Whether `patterns` cover `path`: the last of them that matches it says. */
export function covered(patterns: string[], path: string): boolean {
  let yes = false;
  for (const given of patterns) {
    const { re, back } = compiled(given);
    if (re.test(path)) yes = !back;
  }
  return yes;
}

// --- What a part uses ------------------------------------------------------------------------------------------------

/** Stops the page's clock a moment ahead of where it is, once `page.clock.install` has given the test that clock. On a
 * busy machine the clock can pass that moment before the pause arrives, and pauseAt refuses a time gone by, so it is
 * asked again from where the clock is then: the pause waits on no wall clock. */
export async function pause(page: Page) {
  for (;;) {
    try {
      return await page.clock.pauseAt(await page.evaluate<number>("Date.now() + 500"));
    } catch (e) {
      if (!/to the past/.test((e as Error).message)) throw e;
    }
  }
}

/** `serve`, by Vite's createServer, which the product depends on: on a port of its own, as the product's other clones
 * run the same test at once, read from what the server says; and neither watching files nor reloading the page, as a
 * file another session saves must not reload a part's page. */
export function vite(createServer: (config: any) => Promise<any>, config: { server?: object; [key: string]: unknown } = {}) {
  return async (): Promise<Served> => {
    const server = await createServer({ logLevel: "error", ...config, server: { ...config.server, port: 0, strictPort: false, watch: null, hmr: false } });
    await server.listen();
    return { base: server.resolvedUrls.local[0], close: () => server.close() };
  };
}

/** A context whose every request to another server than `base`'s is answered from `recordings`, the first that matches,
 * and whose others are refused and said, as a test of the page is not one of the network. A part's own `page.route`
 * comes before these, and can let one through. */
async function answerFrom(context: BrowserContext, base: string, recordings: Recording[], dir: string, said: Said[]) {
  const origin = base && new URL(base).origin;
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (new URL(url).origin === origin) return route.fallback();
    said.push({ words: `it asked ${url}, which no recording answers` });
    return route.abort();
  });
  // Playwright tries the route added last first.
  for (const { url, answer, ...fulfilled } of [...recordings].reverse()) {
    await context.route(url, async (route) => {
      const how = answer ? await answer(route.request()) : fulfilled;
      await route.fulfill(how.path && !isAbsolute(how.path) ? { ...how, path: join(dir, how.path) } : how);
    });
  }
}

/** A call of Playwright's, as it tells its instrumentation: its name, as locator.click, and its failure once it has one. */
type Call = { apiName: string; error?: Error };
/** The calls of a part, or of a page's opening, that have begun and not ended, and the first to fail since `failed` was
 * last cleared. */
type Calls = { pending: Set<Call>; failed: Call | null };

/** Whose calls are whose: kept by the work that makes them, as parts run side by side in one browser, and what a part
 * stopped at its limit still does after it is no call of the next one's. */
const calling = new AsyncLocalStorage<Calls>();

/** Hears each call of `browser`'s pages begin and end, by the listener Playwright's own test runner hears its steps by: no
 * public one says which wait is pending. Playwright is at one exact version, and "every kind of wait" fails where it went. */
function hearCalls(browser: Browser) {
  (browser as any)._instrumentation.addListener({
    onApiCallBegin: (call: Call) => calling.getStore()?.pending.add(call),
    onApiCallEnd: (call: Call) => {
      const calls = calling.getStore();
      calls?.pending.delete(call);
      if (calls && call.error) calls.failed ??= call;
    },
  });
}

/** What a call that failed, or never ended, was waiting for: its log, under "Call log:" or a line of its own as a wait for
 * an event writes it, or which call it was, for one with none; nothing for a failure that is no call's. */
function waitOf({ apiName, error }: Partial<Call>): string {
  const waiting = error?.message.match(/^\s*(?:- )?((?:waiting for|navigating to) .*)$/m)?.[1];
  const call = apiName ?? error?.message.match(/^(\w+\.\w+): /)?.[1];
  return waiting ?? (call ? `in ${call}` : "");
}

/** What a part stopped at its limit was waiting for: the call pending as the limit passed, by its own failure as `closing`
 * takes its page away. The part's failure says which, where it is one of theirs; where it is another's, as that of what a
 * `finally` asks of a closed page, or a catch's own words, every call pending is named, as any of them may have held it
 * (crux#371). Where none was, as between a poll's looks, the first call to fail on the closed page is, or else the part's
 * own failure, as that of a wait begun as its page opened.
 * The part has as long again as its limit to end, a second at most, stretched as its limit was by what the machine keeps
 * from it: synth-exp's dawn at a load of 67 said nothing of a part held 1m56s (crux#226). What fails as its page closes
 * ends within milliseconds of it, and a part held to a quarter second is not kept four times that for one that never
 * does (crux#611). One that has not ended by then says so, and where no call of its own was pending, that what it waited
 * for is not known, as nothing read is no news. */
async function waitedFor(work: Promise<unknown>, calls: Calls, closing: () => Promise<void>, limit: number): Promise<string> {
  const pending = [...calls.pending];
  calls.failed = null;
  await closing();
  const ended = await within(
    work.then(() => null, (e: Error) => e),
    Math.min(limit, 1),
    "",
  ).catch(() => undefined);
  const thrown = pending.find((call) => call.error && call.error === ended);
  const held = thrown ? [thrown] : pending.length ? pending : calls.failed ? [calls.failed as Call] : ended ? [{ error: ended }] : [];
  const waits = [...new Set(held.map(waitOf))].filter(Boolean).join(" and ");
  if (ended !== undefined) return waits ? `, ${waits}` : "";
  return pending.length ? `, ${waits}, and still going after its page closed` : ", and still going after its page closed, so what it waited for is not known";
}

// --- Running a suite -------------------------------------------------------------------------------------------------

/** What changed, as nerd gives it (only the changed files this test covers: none, when it is to run whole), and what it
 * stands for: each file the suite narrows in place of what its change stands for, and none of the harness's own that it
 * does not run on. */
function changesFor(suite: Suite, name: string, root: string): { told: string[]; changes: string[] } {
  const told = (process.env.NERD_CHANGED ?? "").split("\n").filter(Boolean);
  const was = suite.narrow && told.some((file) => suite.narrow![file]) ? atBase(root, process.env.NERD_BASE) : undefined;
  const now = (file: string) => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : null);
  const changes = ranOn(was ? standsFor(told, suite.narrow, was, now) : told, suite.part);
  if (changes.join("\n") !== told.join("\n")) console.log(`${name}: what changed stands for ${changes.length ? short(changes) : "nothing"}, of ${short(told)}.`);
  return { told, changes };
}

/** Exits after draining stdout and stderr so piped output over 64 KB (such as `--list`) is not truncated. */
async function exit(code: number): Promise<never> {
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) =>
        new Promise<void>((resolve) => {
          if (stream.destroyed || !stream.writable || stream.writableEnded) return resolve();
          const done = () => {
            stream.off("close", done);
            resolve();
          };
          stream.once("close", done);
          stream.write("", done);
        }),
    ),
  );
  process.exit(code);
}

/** Ends a listing quietly, with status 0, once its reader has closed the pipe, as `head -n 1` does after its line: what is
 * left to print has no one to read it (crux#596). Any other fault of stdout is thrown as it was. */
function quietWhenClosed() {
  process.stdout.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code !== "EPIPE") throw e;
    process.exit(0);
  });
}

/** Whether what a change touches is all a granular suite runs: asked before anything starts, as it says what is wrong
 * with the suite, which exits saying so. */
async function holdGranular(suite: Suite & { granular: NonNullable<Options["granular"]> }, name: string, root: string, changes: string[]) {
  // A file a change removed is claimed by nothing and is no fault: chooseGroups skips unclaimed deleted files.
  const changed = changes.filter((file) => existsSync(join(root, file)));
  const wrong = coarse(suite, ranOn([...claimable(root, suite.granular.files), ...changed], suite.part), suite.granular.most);
  if (wrong.length) {
    const said = `${name} runs more than a change touches:\n${wrong.map((line) => `  ${line}`).join("\n")}`;
    if (process.env.NERD_REPORT) writeFileSync(process.env.NERD_REPORT, `${JSON.stringify({ part: "granular", seconds: 0, outcome: "failed", said: wrong.join("; ") })}\n`);
    console.error(said);
    await exit(1);
  }
}

/** How a suite's parts are run, the whole form, with `words` carried over, each quoted where it holds a space, and what
 * words choose: said where a run is refused or its words choose nothing, as an agent meets the rule there first
 * (crux#490). */
function howToRun(name: string, words: string[]): string {
  const given = words.map((w) => (/[\s"'$`\\]/.test(w) ? `'${w.replaceAll("'", `'\\''`)}'` : w));
  const form = `nerd test ${name} [WORDS]`;
  const asked = words.length ? `\`${["nerd test", name, ...given].join(" ")}\`, as \`${form}\` says` : `\`${form}\``;
  return `Run it as ${asked}. Every word must be in one part's group and title, so two parts take two calls; quote words that go together, as "pinned instant".`;
}

/** The parts a run is for, by group, and why: those with every one of `words`, or else those what changed touches. Exits
 * where no part has the words. */
async function choose(suite: Suite, name: string, root: string, words: string[]): Promise<{ chosen: Unit[]; because: string }> {
  if (words.length) {
    const has = (g: Group, p: Part) => {
      const label = `${g.name} › ${p.title}`.toLowerCase();
      const plain = `${g.name} ${p.title}`.toLowerCase();
      return words.every((w) => {
        const q = w.toLowerCase();
        return label.includes(q) || plain.includes(q);
      });
    };
    const chosen = suite.groups.map((group) => ({ group, parts: group.parts.filter((p) => has(group, p)) })).filter((c) => c.parts.length);
    if (!chosen.length) {
      console.log(`No part of ${name} has the words "${words.join(" ")}". Its groups: ${suite.groups.map((g) => g.name).join(", ")}.`);
      console.log(howToRun(name, words));
      return await exit(1);
    }
    return { chosen, because: `the parts with "${words.join(" ")}"` };
  }
  const { told, changes } = changesFor(suite, name, root);
  if (suite.granular) await holdGranular({ ...suite, granular: suite.granular }, name, root, changes);
  return told.length && !changes.length ? { chosen: [], because: "nothing, for what changed stands for nothing" } : chooseGroups(suite, changes, (file) => existsSync(join(root, file)));
}

type Result = { label: string; outcome: ReturnType<typeof verdict>; ms: number; message?: string; where?: string };

/** Tells a wait on the page to wait past where a limit of `seconds` can stretch, as it is told its timeout as it begins,
 * before the machine can be looked at, and cannot be told more of what is kept after: the limit itself ends it, and
 * `waitedFor` says what it was. */
const waitsPast = (here: Here, seconds: number) => here.context?.setDefaultTimeout(seconds * (FURTHEST + 1) * 1000);

/** The context a unit's page opens in: on a tab, the reader's first; or one of its own, made as the suite, the group and
 * a part that goes alone say. */
async function contextFor(browser: Browser, suite: Suite, group: Group, parts: Part[]): Promise<BrowserContext> {
  if (group.tab ?? suite.tab) return browser.contexts()[0];
  return browser.newContext({
    viewport: group.viewport ?? suite.viewport ?? { width: 1280, height: 800 },
    ...suite.context,
    ...group.context,
    ...(parts.length === 1 ? parts[0].context : {}),
  });
}

/** What a page reported: its words, which a part's `reports` is judged by, and `of`, what Chrome asked for and was refused. */
interface Said {
  words: string;
  of?: string;
}

/** What Chrome says it could not load: its own words name no address, so that a part's failure told only a status, and
 * not which of a page's requests, or which of another part's (crux#373). Without its query, which may hold a token. */
function asked(m: ConsoleMessage): string | undefined {
  const { url } = m.location();
  return m.text().startsWith("Failed to load resource") && /^https?:/.test(url) ? url.split(/[?#]/)[0] : undefined;
}

/** Hears, in `said`, what fails a part in any page of `context`, as its popups and its own pages are the part's too: an
 * error thrown, and an error written to the console, or a warning where `warnings` says. Gives what stops hearing. */
function hear(context: BrowserContext, warnings: boolean | undefined, said: Said[]): () => void {
  const kinds = warnings ? ["error", "warning"] : ["error"];
  const threw = (e: WebError) => said.push({ words: `pageerror: ${e.error().message}` });
  const wrote = (m: ConsoleMessage) => {
    if (kinds.includes(m.type()) && !/favicon/.test(`${m.text()} ${m.location().url}`)) said.push({ words: `console ${m.type()}: ${m.text()}`, of: asked(m) });
  };
  context.on("weberror", threw);
  context.on("console", wrote);
  return () => {
    context.off("weberror", threw);
    context.off("console", wrote);
  };
}

/** Opens a unit's page as its group or suite says, and gives how `start` found it, each held to the suite's `opening` as a
 * part is to its limit, saying what it waited for where it ran out. */
async function opened(here: Here, suite: Suite, group: Group, closing: () => Promise<void>): Promise<unknown> {
  const opening = suite.opening ?? 60;
  waitsPast(here, opening);
  const inOpening = async <T>(doing: () => T | Promise<T>, what: string) => {
    const calls: Calls = { pending: new Set(), failed: null };
    const from = kept();
    const work = calling.run(calls, async () => doing());
    try {
      return await within(work, opening, what, kept, from);
    } catch (e) {
      if (e instanceof Overran) e.message += await waitedFor(work, calls, closing, opening);
      throw e;
    }
  };
  const open = group.open ?? suite.open;
  if (open) await inOpening(() => open(here.page, here.base), "the page was still opening");
  const start = group.start ?? suite.start;
  return start ? await inOpening(() => start(here.page), "the page was still starting") : null;
}

/** What a part's work came to within its limit: what it gave, or what it failed with, which says, where the limit ended
 * it, what it waited for, as a wait outlives the part's limit and says so once its page is gone. */
async function ranOut(doing: () => unknown, limit: number, closing: () => Promise<void>): Promise<{ detail: unknown; failure: Error | null }> {
  const calls: Calls = { pending: new Set(), failed: null };
  const from = kept();
  const work = calling.run(calls, async () => doing());
  try {
    return { detail: await within(work, limit, "still going", kept, from), failure: null };
  } catch (e) {
    const failure = e instanceof Error ? e : new Error(String(e));
    if (failure instanceof Overran) failure.message += await waitedFor(work, calls, closing, limit);
    return { detail: undefined, failure };
  }
}

/** A part's failure, given what its page reported (`said`) that its `reports` do not say it means: an error the page
 * reported is the part's, whatever it judged of real time. `reports` is asked of its words alone, as a port or a hash in
 * an address could be the status a part means. */
function heard(failure: Error | null, said: Said[], reports: RegExp[]): Error | null {
  const meant = ({ words }: Said) => reports.some((r) => r.test(words));
  const reported = [...new Set(said.filter((e) => !meant(e)).map(({ words, of }) => (of ? `${words}, of ${of}` : words)))].join("; ");
  if (!reported) return failure;
  if (!failure) return new Error(`the page reported: ${reported}`);
  if (failure instanceof RealTime || failure instanceof Inconclusive) return new Error(`${failure.message} (and the page reported: ${reported})`);
  return failure;
}

/** A part's failure, with what it left otherwise than `start` found it, where the group or suite says what that is: not for a part
 * past its limit, which is no part to ask. */
async function leftBy(suite: Suite, group: Group, page: Page | null, start: unknown, failure: Error | null): Promise<Error | null> {
  const neutral = group.neutral ?? suite.neutral;
  if (failure instanceof Overran || !neutral || !page) return failure;
  let left: string[];
  try {
    left = await within(Promise.resolve(neutral(page, start)), 5, "the check of what it left was still going");
  } catch (e) {
    left = [(e as Error).message];
  }
  if (!left.length) return failure;
  const leftText = `it left ${group.neutralName ?? suite.neutralName ?? "the page"} not as it found it: ${left.join("; ")}`;
  if (!failure) return new Error(leftText);
  failure.message += ` (and ${leftText})`;
  return failure;
}

/** The first stack frame in a test or project file, skipping Node internals, dependencies, browser eval frames, and
 * the harness's own runtime files, formatted from `root` when inside it. */
export function firstFrame(failure: { message?: string; stack?: string }, root = ""): string | null {
  const { stack, message = "" } = failure;
  if (!stack) return null;
  const at = message ? stack.indexOf(message) : -1;
  const lines = (at >= 0 ? stack.slice(at + message.length) : stack).split("\n");
  const harnessFiles = new Set(["harness.ts", "launch.ts"].flatMap((f) => [join(import.meta.dirname, f), join(import.meta.dirname, `${f}.mjs`)]));
  const boundary = new Set(["heard", "leftBy", "ranOut", "opened", "runUnit", "sideways", "run"]);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("at ")) continue;
    let body = trimmed.slice(3).trim();
    if (body.startsWith("async ")) body = body.slice(6).trim();
    let fn = "";
    let loc = body;
    if (body.endsWith(")")) {
      const open = body.lastIndexOf(" (");
      if (open >= 0) {
        fn = body.slice(0, open).trim();
        loc = body.slice(open + 2, -1);
      }
    }
    const pos = loc.match(/^(.+):(\d+):(\d+)$/);
    if (!pos) continue;
    const [, rawFile, lineNo, colNo] = pos;
    let file: string;
    if (rawFile.startsWith("file://")) {
      try {
        file = fileURLToPath(rawFile);
      } catch {
        continue;
      }
    } else {
      file = rawFile;
    }
    if (!isAbsolute(file) || /\[eval\d*\]$/.test(file) || /(?:^|[\\/])node_modules(?:[\\/]|$)/.test(file)) continue;
    if (harnessFiles.has(file)) {
      if (boundary.has(fn)) return null;
      continue;
    }
    const rel = root ? relative(root, file).split("\\").join("/") : "";
    const shown = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : file.split("\\").join("/");
    const anonymous = !fn || fn === "<anonymous>" || fn === "Object.<anonymous>" || fn === "Object.fn";
    return anonymous ? `at ${shown}:${lineNo}:${colNo}` : `at ${fn} (${shown}:${lineNo}:${colNo})`;
  }
  return null;
}

/** Attaches the first test-file stack frame to a failed part's message when one is present. */
function failDetail(text: string, failure: Error, root: string): { message: string; where?: string } {
  const where = firstFrame(failure, root);
  if (!where) return { message: text };
  return { message: text ? `${text}\n${where}` : where, where };
}

/** How a part that ended is reported, and the line that says it: inconclusive where it measured the machine, and how long
 * it took, and what kept it, where it failed or passed. */
function endOf(label: string, outcome: Result["outcome"], ms: number, waited: number, limit: number, failure: Error | null, detail: unknown, says?: boolean, root = ""): { result: Result; line: string } {
  if (outcome === "inconclusive") {
    const kept = failure instanceof RealTime ? `; while it ran, the machine kept it from running ${waited} ms, so this measured the machine` : "";
    const message = `inconclusive: ${failure!.message}${kept}`;
    return { result: { label, outcome, ms, message }, line: `INCONCLUSIVE  ${label}  (${took(ms)})\n      ${message}` };
  }
  const busy = `${waited ? `, kept from running ${waited} ms` : ""}${ms > limit * 1000 ? `: past its ${limit}s limit, stretched as the machine kept it` : ""}`;
  if (outcome === "skipped") return { result: { label, outcome, ms, message: failure!.message }, line: `skip  ${label}: ${failure!.message}` };
  if (failure) {
    const { message, where } = failDetail(failure.message, failure, root);
    const line = `FAIL  ${label}  (${took(ms)}${busy})\n      ${message.split("\n").join("\n      ")}`;
    return { result: { label, outcome, ms, message, ...(where ? { where } : {}) }, line };
  }
  return {
    result: { label, outcome, ms, message: says && detail ? `${detail}` : undefined },
    line: `ok    ${label}${detail ? `  — ${detail}` : ""}  (${took(ms)}${busy})`,
  };
}

const asPath = (at: string | URL) => (at instanceof URL || at.startsWith("file:") ? fileURLToPath(at) : at);

/** A suite's options and groups as `run` reads them, and checks them, with nothing run (crux#599): no Chrome, no server,
 * no child process, and no exit. `root`, `tests` and the defaults are what the product's runner gives `run`; `runner` is
 * that runner's file, which every group shares, `tests`'s run.mjs where not said. Each read imports the suite's files
 * afresh, so a second read in one process gives the groups as the files are then. Throws what `run` would refuse. */
export async function readSuite({ root: rootAt, tests, runner: runnerAt, ...defaults }: Options & { root: string | URL; tests: string | URL; runner?: string | URL }, name: string): Promise<Suite> {
  const runner = asPath(runnerAt ?? join(asPath(tests), "run.mjs"));
  if (!existsSync(runner)) throw new Error(`${runner} is not there: say the runner, which every group shares, as \`runner\``);
  return await load(name, join(asPath(tests), name), asPath(rootAt), defaults, runner);
}

/** A runner of a product's suites: `root` is what every path in a group's covers is written from, and each directory
 * of `tests` with a suite.mjs is a suite. The rest are the defaults of every suite. Exits, 1 where a part failed. */
export async function run({ root: rootAt, tests, ...defaults }: Options & { root: string | URL; tests: string | URL }): Promise<never> {
  const root = asPath(rootAt);
  const runner = process.argv[1];
  const args = process.argv.slice(2);
  const take = (flag: string, value: boolean) => {
    const i = args.indexOf(flag);
    if (i < 0) return undefined;
    return args.splice(i, value ? 2 : 1)[value ? 1 : 0];
  };
  const listing = take("--list", false) !== undefined;
  const choosing = take("--chosen", false) !== undefined;
  // --chosen is nerd's selects (nerd#2432): its stdout is the chosen parts alone, so that printing none says none would
  // run. All else it says, the summary, what a change stands for, a suite module's own words, goes to stderr.
  if (choosing) console.log = (...said: unknown[]) => console.error(...said);
  const given = take("--seed", true);
  const [name, ...words] = args;
  if (!name) {
    console.error("tests/run.mjs SUITE [words…] [--seed N] [--list] [--chosen]: run through nerd test");
    return await exit(2);
  }
  if (!listing && !choosing && !process.env.NERD_TEST) {
    console.error(`Tests run through nerd, which holds them to their limits and keeps their times. ${howToRun(name, words)}`);
    return await exit(2);
  }

  const suite = await load(name, join(asPath(tests), name), root, defaults, runner);
  const limitOf = (p: Part, g?: Group) => p.limit ?? g?.limit ?? suite.limit ?? 10;
  const parallel = suite.parallel ?? 4;
  if (listing || choosing) quietWhenClosed();

  if (listing) {
    const count = suite.groups.reduce((n, g) => n + g.parts.length, 0);
    console.log(`${name}: ${suite.groups.length} groups, ${count} parts; a part may take ${suite.limit ?? 10}s unless it says`);
    for (const g of suite.groups) {
      console.log(`\n${g.name}  (covers ${g.own.join(", ")})`);
      for (const p of g.parts) {
        const limit = p.limit ?? g.limit;
        console.log(`  ${p.title}\n      why: ${p.why}${limit !== undefined ? `; limit ${limit}s` : ""}${p.covers ? `; covers ${p.own.join(", ")}` : ""}`);
      }
    }
    return await exit(0);
  }

  const { chosen, because } = await choose(suite, name, root, words);
  const summarize = (list: Unit[]) => {
    const units = list.flatMap((c) => ((c.group.each ?? suite.each) ? c.parts.map((p) => ({ group: c.group, parts: [p] })) : [c]));
    const tabs = units.filter((u) => (u.group.tab ?? suite.tab) && !u.group.alone);
    const free = units.filter((u) => !tabs.includes(u));
    const sideBySide = Math.min(parallel, free.length + Math.min(tabs.length, 1));
    const count = units.reduce((n, u) => n + u.parts.length, 0);
    const alone = units.filter((u) => u.group.alone).map((u) => u.group.name);
    const first = alone.length ? ` (${alone.join(", ")} first, alone)` : "";
    const line = `${name}: ${count} parts in ${chosen.length} groups${sideBySide > 1 ? `, ${sideBySide} at a time${first}${tabs.length ? ", one of them a reader's tab" : ""}` : first}: ${because}`;
    return { units, tabs, free, sideBySide, count, line };
  };
  if (choosing) {
    console.error(summarize(chosen).line);
    for (const { group, parts } of chosen) for (const p of parts) process.stdout.write(`  ${group.name} › ${p.title}\n`);
    return await exit(0);
  }

  const total = suite.groups.reduce((n, g) => n + g.parts.length, 0);

  // In what order, and in what units: a group that shares a page goes as one, and one that does not, part by part.
  const seed = given !== undefined ? Number(given) : Math.floor(Math.random() * 100000);
  const { units, tabs, free, sideBySide, count, line } = summarize(ordered(chosen, seed));

  const report = process.env.NERD_REPORT;
  const part = (label: string, seconds: number, outcome: string, said?: string) => {
    const line = { part: label, seconds: Math.round(seconds * 100) / 100, outcome, ...(said ? { said: said.replace(/\s*\n\s*/g, " ") } : {}) };
    if (report) appendFileSync(report, `${JSON.stringify(line)}\n`);
  };
  if (report) writeFileSync(report, "");
  for (const g of suite.groups) for (const p of g.parts) if (!units.some((u) => u.parts.includes(p))) part(`${g.name} › ${p.title}`, 0, "skipped");
  const whole = !words.length && count === total;
  console.log(`${line}. Seed ${seed} (\`nerd test ${process.env.NERD_TEST ?? name} -- --seed ${seed}\` runs each group's parts in this order again).`);
  if (!count) return await exit(0);

  // A part stopped at its limit may fail later, on its own, on a page closed by then.
  process.on("unhandledRejection", () => undefined);
  watch();

  const served = suite.serve ? await suite.serve() : null;
  const base = served?.base ?? "";
  // Load launch.ts (and playwright-core) only when the suite actually runs a browser.
  const browser = suite.browser === false ? null : await (await import("./launch.ts")).launch(suite.chrome);
  if (browser) hearCalls(browser);

  const results: Result[] = [];
  const began = performance.now();

  /** A unit's parts, in their order, on a fresh page, and on another after a part that failed or left it changed. */
  async function runUnit({ group, parts }: Unit) {
    const here = { page: null, context: null, browser, base } as unknown as Here;
    /** Takes away what `fresh` made. */
    let away: (() => Promise<unknown>) | null = null;
    let start: unknown = null;
    let errors: Said[] = [];
    const closing = async () => {
      await (away ? within(away(), 10, "the page was still closing") : null)?.catch(() => undefined);
      away = null;
      here.page = here.context = null as never;
    };
    const fresh = async () => {
      await closing();
      if (browser) {
        const tab = group.tab ?? suite.tab;
        const context = await contextFor(browser, suite, group, parts);
        here.context = context;
        tracesInTurn(context);
        const deaf = hear(context, group.warnings ?? suite.warnings, (errors = []));
        // A tab's context outlives it, and its tabs go one at a time: all it holds now is this unit's.
        away = !tab
          ? () => context.close()
          : async () => {
              await Promise.all(context.pages().map((tab) => tab.close()));
              await context.unrouteAll({ behavior: "ignoreErrors" });
              deaf();
            };
        if (suite.recordings) await answerFrom(context, base, suite.recordings, suite.dir, errors);
        here.page = await context.newPage();
      }
      start = await opened(here, suite, group, closing);
    };

    let broken: Error | null = null;
    await places.run(here, async () => {
      try {
        await fresh();
      } catch (e) {
        broken = e as Error;
      }
      for (const [i, p] of parts.entries()) {
        const label = `${group.name} › ${p.title}`;
        if (broken) {
          const { message, where } = failDetail(`its page did not open: ${(broken as Error).message}`, broken as Error, root);
          results.push({ label, outcome: "failed", ms: 0, message, ...(where ? { where } : {}) });
          part(label, 0, "failed", message);
          console.log(`FAIL  ${label}\n      ${message.split("\n").join("\n      ")}`);
          continue;
        }
        const limit = limitOf(p, group);
        const t0 = performance.now();
        const [from, kept0] = [wall(), kept()];
        waitsPast(here, limit);
        let { detail, failure } = await ranOut(() => p.fn(here), limit, closing);
        // A trace it left going is no trace for the next part to wait on.
        await endTraces(here);
        const ms = performance.now() - t0;
        const to = wall();
        if (failure instanceof RealTime) await sightings();
        const waited = Math.round(kept() - kept0);
        failure = heard(failure, errors.splice(0), p.reports);
        failure = await leftBy(suite, group, here.page, start, failure);
        const { result, line } = endOf(label, verdict(failure, seen, from, to), ms, waited, limit, failure, detail, suite.says, root);
        results.push(result);
        part(label, ms / 1000, result.outcome, result.message);
        console.log(line);
        // A page a part failed on is no page to start the next on.
        if (failure && !(failure instanceof Skip) && i < parts.length - 1) {
          try {
            await fresh();
          } catch (e) {
            broken = e as Error;
          }
        }
      }
      await closing();
      try {
        await within(Promise.resolve(group.close?.()), 10, "its close was still going");
      } catch (e) {
        const label = `${group.name} › its close`;
        const { message, where } = failDetail((e as Error).message, e as Error, root);
        results.push({ label, outcome: "failed", ms: 0, message, ...(where ? { where } : {}) });
        part(label, 0, "failed", message);
        console.log(`FAIL  ${label}\n      ${message.split("\n").join("\n      ")}`);
      }
    });
  }

  // How long each part usually takes, from nerd: what orders the units side by side.
  const usual: Record<string, number> = {};
  try {
    for (const line of readFileSync(process.env.NERD_USUAL ?? "", "utf8").split("\n").filter((l) => l.trim())) {
      const { part, seconds } = JSON.parse(line);
      usual[part] = seconds;
    }
  } catch {
    // None given: by their limits.
  }

  /** `list` run `n` side by side, each taking the next as it ends one, the longest first. */
  async function sideways(list: Unit[], n: number) {
    const queue = longestFirst(list, usual, limitOf);
    await Promise.all(
      Array.from({ length: Math.min(n, queue.length) }, async () => {
        for (let u = queue.shift(); u; u = queue.shift()) await runUnit(u);
      }),
    );
  }
  // Wait for at least one watch loop turn so `from` is recorded before any part starts.
  while (Atomics.load(overslept!, 1) < 1) await sleep(1);

  if (sideBySide > 1) {
    await sideways(units.filter((u) => u.group.alone), 1);
    await Promise.all([sideways(tabs, 1), sideways(free.filter((u) => !u.group.alone), sideBySide - Math.min(tabs.length, 1))]);
  } else {
    // One at a time, what goes alone still goes first, each in the seed's order (crux#586).
    for (const u of units.filter((u) => u.group.alone)) await runUnit(u);
    for (const u of units.filter((u) => !u.group.alone)) await runUnit(u);
  }

  await within(Promise.resolve(browser?.close()), 10, "Chrome was still closing").catch((e) => console.log(e.message));
  await within(Promise.resolve(served?.close()), 10, "the server was still closing").catch((e) => console.log(e.message));

  const ended = (outcome: string) => results.filter((r) => r.outcome === outcome);
  if (suite.after) {
    try {
      await within(Promise.resolve(suite.after({ whole, parts: results.length, passed: ended("passed").length, failed: ended("failed").length, inconclusive: ended("inconclusive").length })), 10, "its after check was still going");
    } catch (e) {
      const label = `${name} › after`;
      const { message, where } = failDetail((e as Error).message, e as Error, root);
      results.push({ label, outcome: "failed", ms: 0, message, ...(where ? { where } : {}) });
      part(label, 0, "failed", message);
    }
  }
  const [failed, inconclusive] = [ended("failed"), ended("inconclusive")];
  const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 5);
  console.log(`\nslowest: ${slowest.map((r) => `${took(r.ms)} ${r.label}`).join("\n         ")}`);
  console.log(`${name}: ${ended("passed").length} of ${results.length} passed${inconclusive.length ? `, ${inconclusive.length} inconclusive (the machine kept ${inconclusive.length === 1 ? "it" : "them"} from being judged)` : ""} in ${took(performance.now() - began)}, seed ${seed}`);
  for (const r of inconclusive) console.log(`INCONCLUSIVE  ${r.label}\n      ${r.message!.split("\n")[0]}`);
  for (const r of failed) console.log(`FAIL  ${r.label}\n      ${r.message!.split("\n")[0]}${r.where ? `\n      ${r.where}` : ""}`);
  return await exit(failed.length ? 1 : 0);
}
