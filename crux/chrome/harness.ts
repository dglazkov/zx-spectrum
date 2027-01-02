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
//   // a runner that needs the suite's name or words before it calls run reads them as run does (crux#621), and keeps
//   // no list of the harness's flags: `runs` is false for a flag that only prints, as --list and --chosen
//   import { run, runnerArgs } from "../crux/chrome/harness.ts";
//   const { name, words, runs } = runnerArgs();
//
//   # nerd.toml: an alone suite's selects, so that a change it runs no part for begins at once, not after the machine's
//   # other tests (nerd#2432). --chosen prints each part a change would run on stdout, `group › title` one a line, and
//   # nothing where none would; its summary goes to stderr. It loads the suite and starts no server or Chrome, and a
//   # granular fault or any error exits 1, and words no part has exit 2.
//   selects = "sh tests/tsx.sh tests/run.mjs SUITE --chosen"
//
//   // a product's unit test of which parts a change runs, in process, with nothing run: the groups --list prints
//   import { chooseGroups, readSuite } from "../crux/chrome/harness.ts";
//   const suite = await readSuite({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) }, "SUITE");
//   chooseGroups(suite, ["web/src/library/list.ts"]).chosen;
//
// - words: only the parts whose group and title have every one of them. Words no part has are refused: why is written in
//   the file NERD_REFUSED names and on stderr, no part is reported, and it exits 2, so nerd keeps no run of them (crux#846).
// - Without words, NERD_CHANGED chooses the parts that cover what changed, each by its group's covers, or by its own where
//   it says them, and always its file; a change to what every group shares, or to an existing file no part claims, runs
//   them all, and those not run are reported skipped. A deleted file no part covers runs nothing. A suite's `granular`
//   fails instead where a file that is there would run too much.
//   A suite's `narrow` says what a change to a file stands for, read against NERD_BASE: a list of imports runs for its lines.
//   Of the harness's own directory, what every group shares is `runsOn`; the rest, the part's own tests, stands for nothing.
//   Of `runsOn`, the harness's own code (`sampling`) runs one part of each group, not all of them: its own tests hold what
//   it does, and a part of every group holds it to each group's pages (crux#622).
//   A test in nerd.toml whose covers take some of `sampling` and miss the rest fails, naming what they miss, before Chrome
//   starts: nerd would not run it for a change to those alone (crux#797). Cover `crux/chrome` whole, or each of them.
// - One Chrome for the run. Each group starts on a fresh page in a context of its own, or each part does (`each`). A page
//   a part failed on, or left otherwise than it found it, is closed, and the next part starts on a fresh one.
// - Groups, and the parts in each, go in an order shuffled from a seed the run says, to run it again.
// - Groups run side by side (`parallel`, four when not said), the longest first by NERD_USUAL, a part not timed yet by
//   its limit, in one process. A group that says `alone` runs first, with nothing beside it, one at a time too.
// - A group that says `tab` opens a tab of a reader's Chrome, in the context it starts with, which the rest of its suite
//   may run beside. Those tabs share a window, and only one of them is shown, so they go one at a time, of the four side
//   by side; a tab, and what it opened, is closed where a page would be, and its context's cookies, origin storage for
//   base and open tabs' http(s) origins, and routes go with it.
// - Chrome keeps one trace for the whole browser, so a part takes it in turn: a Tracing.start on a CDP session its
//   context made waits until the trace before it completes, and a trace a part leaves going is ended as the part ends.
// - What a suite's module keeps for the group running, as its page, it takes from `current()`.
// - An error thrown in a page or written to its console fails the part it came in, in any page of the part's context.
// - So does an event a page posts to /nerd/event by code of its own (crux#768): one that names no visit, as every post of
//   crux's part usage does, whoever answers it, a server or a route of the test's. Page speed's, by the part load, names none
//   and is let through. A part that means such a post says so in `reports`, as for an error: { reports: [/posted song\.made/] }.
//   What a page posts as it is left for another is heard by usage's heard.ts alone, as `hear` says.
// - Each part is held to a limit of its own, seconds, its suite's unless it says. On a machine that kept the run from
//   running it has three times that and all the machine kept from it, up to ten times its limit, where one that hangs
//   on a busy machine still fails. A wait on the page ends with the part, saying what it waited for.
// - So it is in a suite with `browser: false` whose parts start their own Chrome by `launch` (crux#776), whose calls are heard
//   as the harness's own are. Its `open` hands over the page, as `Object.assign(current(), { browser, context, page })`, and
//   the harness closes it where a limit ends a part, and at no other time. A wait on a page it was not given is named by
//   what the call was given and its line in the test, and its page is left open.
// - A wait that has gone on for `waiting` seconds, 10 when not said, is told of then, as a part's limit may be minutes away
//   and stretch to ten times that (crux#775): a line on stdout that begins "waiting", with the part, the call and what it
//   waits for, its line in the test, and some of the page's text. So is a part, as one that polls, that has asked nothing
//   new of its page for as long. It is told once, and ends nothing: a part that is only slow passes as it did.
// - A page's opening is held to `opening`, seconds, in the same way, and says what it waited for where it ran out. Each
//   part of a page that did not open fails, or is inconclusive where the opening's judgment of real time is, as below.
// - A judgment of real time (`inTime`) that fails where the machine kept the run from running for STALLED ms of one second
//   is inconclusive, and fails nothing: it measured the machine. Waits of a fraction of a ms, which a quiet machine adds up
//   to more than that over a long part, excuse nothing. The run is kept as long as any one of its threads is, whatever
//   its others did meanwhile (crux#753). One that says when it was late is inconclusive only where the
//   machine kept the run from running near each of those moments: `inTime(!late.length, "late frames", late)`.
// - A suite that allows some late moments asks which the machine delayed (`delayed`) and judges the rest; and what it knows
//   of the machine and the harness does not, as others' use of the GPU, it says by throwing `Inconclusive`.
// - Each part is reported as it ends, in the file NERD_REPORT names, and in a suite that `says`, with what
//   a part that passed returned. The options a suite can say are `Options`, below;
//   a runner's are the defaults of all its suites, and suite.mjs says what is its own.

import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe } from "node:diagnostics_channel";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, ConsoleMessage, Page, Request, Route, WebError } from "playwright-core";
import type { Options as ChromeOptions } from "./launch.ts";
import { atBase, chooseGroups, claimable, coarse, covered, coversIn, halfCovered, longestFirst, ordered, short, standsFor } from "./choose.ts";
import { Inconclusive, keeping, Overran, overslept, RealTime, seen, sightings, Skip, type Span, took, verdict, wall, watch, within } from "./time.ts";

// What a product imports of the harness, by the name it has always had here, from the files it is split into (crux#615):
// time.ts, time and stalls; choose.ts, what a run chooses to run and in what order.
export { chooseGroups, claimable, coarse, covered, longestFirst, ordered, standsFor } from "./choose.ts";
export type { Late, Span } from "./time.ts";
export { counted, delayed, FURTHEST, held, Inconclusive, inTime, NEAR, Overran, RealTime, reach, Skip, STALLED, STRETCH, TOGETHER, took, verdict, within, worst } from "./time.ts";

type Fulfilled = NonNullable<Parameters<Route["fulfill"]>[0]>;

/** What answers a request to another server: `url`, as `page.route` takes it, and how Playwright's `route.fulfill` is
 * told to answer, or `answer`, which says that for each request. A `path` is read from the suite's directory. */
export type Recording = Fulfilled & { url: string | RegExp; answer?: (request: Request) => Fulfilled | Promise<Fulfilled> };

/** What a part is given: its page (null in a suite with no browser), that page's context, the Chrome of the run, and
 * the address its pages are served at. */
export type Here = { page: Page; context: BrowserContext; browser: Browser; base: string };

type Served = { base: string; close: () => unknown };

/** What a run chose, as `serve` is given it (crux#620), shaped as `choose` holds it: `chosen`, each chosen group by its
 * name with the titles of its chosen parts, both in the suite's order; and `whole`, as `after` is told it, where the run
 * is every part of the suite, chosen by no words. Its keys are none a present `serve(opts)` reads (sound's reads `run`,
 * `start`, `rawArgs` and `groups`), so that such a suite runs as before until it takes this in their place. */
export type Chosen = { whole: boolean; chosen: { group: string; parts: string[] }[] };

export type Options = {
  /** How many seconds a part may take, unless it says: 10 when not given. */
  limit?: number;
  /** How many seconds a page may take to open, a limit that stretches as a part's does: 60 when not given. */
  opening?: number;
  /** How many seconds one wait of a part, or of a page's opening, goes on before the run says what it waits for, with some
   * of its page's text, and lets it go on: 10 when not given (crux#775). */
  waiting?: number;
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
  /** Starts what serves the pages, on a port it chooses, never one written down: `vite` for a dev server. It is given the
   * harness's own choice of groups and parts, by words or by what changed, so that a suite that builds only what the
   * chosen groups need reads it here and never chooses again; a `serve` that takes nothing serves all, as before. */
  serve?: (chosen: Chosen) => Promise<Served>;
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
  /** No Chrome: its parts open their own, by `launch`, or none. */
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
  /** Patterns of what the part makes the page say on purpose, an event it posts by code of its own among it: whatever else
   * it says fails it, as always. */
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
export type Suite = Options & { name: string; dir: string; shared: string[]; sampled?: string[]; part: string; groups: Group[] };

/** The files of the harness's own directory that a suite runs on: itself, time and choose, which it is split into,
 * launch, which it imports, and what installs their one dependency. The rest of the part, its own tests and their
 * stand-ins, are its own test's, and run none of a product's parts: a change to them alone stands for nothing, however
 * wide the covers that gave it (crux#201). */
export const runsOn = ["harness.ts", "time.ts", "choose.ts", "launch.ts", "ready.sh", "package.json", "package-lock.json"];

/** Of `runsOn`, the harness's own code, which every part runs through but which `nerd test chrome` holds in its own cases:
 * a change to it alone runs one part of each group of a suite, not every part (crux#622), and the rest are reported skipped.
 * What installs Playwright (ready.sh and its package files) still runs all: a new Playwright may change any part. */
export const sampling = (files: readonly string[] = runsOn) => files.filter((file) => file.endsWith(".ts"));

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

/** Why a group whose parts share one page cannot have a part that says its own context or covers, where one does: the page
 * has one context, and all its parts run together. Each such part is named, so that all are mended at once (crux#860). */
export function cannotShare(suite: Pick<Options, "each">, group: Pick<Group, "name" | "each"> & { parts: Pick<Part, "title" | "context" | "covers">[] }): string | null {
  if (group.each ?? suite.each) return null;
  const refused = (["context", "covers"] as const).flatMap((what) => {
    const parts = group.parts.filter((p) => p[what]);
    return parts.length ? [`a part says its ${what}, and its group shares one page: say \`each\``, ...parts.map((p) => `    ${group.name} › ${p.title}`)] : [];
  });
  return refused.length ? refused.join("\n") : null;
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
  const faults: string[] = [];
  for (const [i, g] of groups.entries()) {
    if (groups.findIndex((other) => other.name === g.name) !== i) throw new Error(`${g.file}: two groups called "${g.name}"`);
    for (const refused of [cannotShare(options, g), (g.tab ?? options.tab) && cannotTab(options, g)]) if (refused) faults.push(`${g.file}: ${refused}`);
  }
  if (faults.length) throw new Error(faults.join("\n"));
  const shared = [...(options.shared ?? []), fromRoot(join(dir, "suite.mjs")), ...runsOn.map((f) => fromRoot(join(import.meta.dirname, f))), fromRoot(runner)];
  const sampled = sampling().map((f) => fromRoot(join(import.meta.dirname, f)));
  return { ...options, name, dir, shared, sampled, part: fromRoot(import.meta.dirname), groups };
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
 * file another session saves must not reload a part's page. Vite's mergeConfig skips null when a config file is loaded,
 * so a post plugin clears server.watch again after config resolution (crux#886). */
export function vite(createServer: (config: any) => Promise<any>, config: { server?: object; plugins?: readonly unknown[]; [key: string]: unknown } = {}) {
  return async (): Promise<Served> => {
    const noWatch = {
      name: "crux-no-watch",
      enforce: "post",
      configResolved(c: { server: { watch: unknown } }) {
        c.server.watch = null;
      },
    };
    const plugins = [...(Array.isArray(config.plugins) ? config.plugins : config.plugins ? [config.plugins] : []), noWatch];
    const server = await createServer({ logLevel: "error", ...config, plugins, server: { ...config.server, port: 0, strictPort: false, watch: null, hmr: false } });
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

/** A call of Playwright's, as it tells its instrumentation: its name, as locator.click, its failure once it has one, what
 * it says of itself where it waits for an event, and the lines of the test it was made from, the innermost first. */
type Call = { apiName: string; error?: Error; title?: string; frames?: { file: string; line: number; column: number; function?: string }[] };
/** A call as it began: with what it was given, when, by `performance.now()`, and what the machine kept from then. */
type Begun = { call: Call; params: { selector?: string; expression?: string; url?: string }; at: number; kept: () => number };
/** The calls of a part, or of a page's opening, that have begun and not ended, and the first to fail since `failed` was
 * last cleared; and for `tellsWaits`, the last to begin, the places in the test calls were made from, when one was
 * first made from a new place (or the work began), and what the machine kept from then. */
type Calls = { pending: Map<Call, Begun>; failed: Call | null; last: Begun | null; places: Set<string>; moved: number; movedKept: () => number };

/** Whose calls are whose: kept by the work that makes them, as parts run side by side in one browser, and what a part
 * stopped at its limit still does after it is no call of the next one's. */
const calling = new AsyncLocalStorage<Calls>();

/** What `hearCalls` hears by already: Playwright has one for all the browsers it starts. */
const hearing = new WeakSet<object>();

/** Hears each call of `browser`'s pages begin and end, by the listener Playwright's own test runner hears its steps by: no
 * public one says which wait is pending. Playwright is at one exact version, and "every kind of wait" fails where it went. */
function hearCalls(browser: Browser) {
  const instrumentation = (browser as any)._instrumentation;
  if (hearing.has(instrumentation)) return;
  hearing.add(instrumentation);
  instrumentation.addListener({
    onApiCallBegin: (call: Call, asked?: { params?: Begun["params"] }) => {
      const calls = calling.getStore();
      if (!calls) return;
      const begun = { call, params: asked?.params ?? {}, at: performance.now(), kept: keeping() };
      calls.pending.set(call, begun);
      calls.last = begun;
      const place = (call.frames ?? []).map((f) => `${f.file}:${f.line}:${f.column}`).join();
      if (calls.places.has(place)) return;
      calls.places.add(place);
      calls.moved = begun.at;
      calls.movedKept = begun.kept;
    },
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
  const message = stripVTControlCharacters(error?.message ?? "");
  const waiting = message.match(/^\s*(?:- )?((?:waiting for|navigating to) .*)$/m)?.[1];
  const call = apiName ?? message.match(/^(\w+\.\w+): /)?.[1];
  return waiting ?? (call ? `in ${call}` : "");
}

/** What a part stopped at its limit was waiting for: the call pending as the limit passed, by its own failure as `closing`
 * takes its page away. The part's failure says which, where it is one of theirs; where it is another's, as that of what a
 * `finally` asks of a closed page, or a catch's own words, every call pending is named, as any of them may have held it
 * (crux#371). Where none was, as between a poll's looks, the first call to fail on the closed page is, or else the part's
 * own failure, as that of a wait begun as its page opened.
 * A call that `closing` did not end, as one on a page of the suite's that the harness was not given, has no failure to say
 * it: it is named by what it was given, and where none was pending, the last to begin is (crux#776).
 * The part has as long again as its limit to end, a second at most, stretched as its limit was by what the machine keeps
 * from it: synth-exp's dawn at a load of 67 said nothing of a part held 1m56s (crux#226). What fails as its page closes
 * ends within milliseconds of it, and a part held to a quarter second is not kept four times that for one that never
 * does (crux#611). One that has not ended by then says so, and where no call of its own was pending, that what it waited
 * for is not known, as nothing read is no news. */
async function waitedFor(here: Here, work: Promise<unknown>, calls: Calls, closing: () => Promise<void>, limit: number, root: string): Promise<string> {
  const given = !!here.page;
  // Said now, as `closing` takes the page a locator is written by.
  const pending = new Map([...calls.pending.values()].map((begun) => [begun.call, `in ${askedFor(begun, here.page, root)}`]));
  const last = !given && calls.last ? `, its last call ${askedFor(calls.last, here.page, root)}` : "";
  calls.failed = null;
  await closing();
  const ended = await within(
    work.then(() => null, (e: Error) => e),
    Math.min(limit, 1),
    "",
  ).catch(() => undefined);
  const thrown = [...pending.keys()].find((call) => call.error && call.error === ended);
  const held = thrown ? [thrown] : pending.size ? [...pending.keys()] : calls.failed ? [calls.failed as Call] : ended ? [{ error: ended }] : [];
  const waits = [...new Set(held.map((call) => (call.error ? waitOf(call) : pending.get(call as Call)!)))].filter(Boolean).join(" and ");
  if (ended !== undefined) return waits ? `, ${waits}` : "";
  const still = given ? "and still going after its page closed" : calls.last ? "and still going, as the harness was given no page of its to close" : "and still going";
  return pending.size ? `, ${waits}, ${still}` : `, ${still}, so what it waited for is not known${last}`;
}

/** Reads some of what a page shows, run in it: the text of what is drawn, in the open shadow roots of its elements too, as
 * Lit draws there and innerText does not look, and of 2,000 nodes at most, as the page may be judged by its frames. It is
 * a string, as a product's tsc may know no `document`, and tsx names a function's inner ones by a helper no page has. */
const SHOWS = `(() => {
  const words = [];
  const left = document.body ? [document.body] : [];
  for (let looked = 0; left.length && looked < 2000; looked++) {
    const node = left.pop();
    if (node.nodeType === Node.TEXT_NODE) {
      const on = node.parentElement ?? node.getRootNode().host;
      if (node.data.trim() && (!on || getComputedStyle(on).visibility === "visible")) words.push(node.data);
    } else if (node.nodeType === Node.ELEMENT_NODE && getComputedStyle(node).display !== "none") {
      const given = node.localName === "slot" ? node.assignedNodes() : [];
      left.push(...[...(given.length ? given : (node.shadowRoot ?? node).childNodes)].reverse());
    }
  }
  return words.join(" ");
})()`;

/** `text` on one line, and where it is longer than `most`, its start and its end, as an error or a message is often last. */
function piece(text: string, most: number): string {
  const line = stripVTControlCharacters(text).replace(/\s+/g, " ").trim();
  const end = Math.floor(most / 3);
  return line.length > most ? `${line.slice(0, most - end).trimEnd()} … ${line.slice(-end).trimStart()}` : line;
}

/** Some of what the page of `here` shows, and any other page of its context, to say beside a wait. A page that does not
 * answer in 2 s is said to, as its script may be what holds the part; one being traced is let be, as it is counted. */
async function showing(here: Here): Promise<string> {
  if (!here.page) return "The harness was given no page of its to read";
  if (tracesHeld(here).size) return "Its page is being traced, so its text was not read";
  const pages = [here.page, ...here.context.pages().filter((page) => page !== here.page)].slice(0, 3);
  const shown = pages.map(async (page) => {
    const text = page.evaluate(SHOWS).then((all) => piece(`${all}`, 300)).then((some) => (some ? `says "${some}"` : "shows no text"));
    const late = sleep(2000, "did not answer in 2s", { ref: false }); // the most a line is held up, not a wait
    return await Promise.race([text, late]).catch(() => "could not be read");
  });
  return (await Promise.all(shown)).map((what, i) => `${i ? "another page" : "Its page"} ${what}`).join("; ");
}

/** What a call waits for, as it goes on, when no failure of its own says it yet: its name, the element, event, script or
 * address it was given, and the line of the test it is on. With no `page` to write a locator by, it is as Playwright keeps
 * it. */
function askedFor({ call, params }: Begun, page: Page | null, root: string): string {
  const { selector, expression, url } = params;
  const what = selector ? `${page?.locator(selector) ?? selector}` : (expression ?? url ?? call.title?.replace(/^Wait for /, ""));
  const stack = (call.frames ?? []).map((f) => `    at ${f.function || "<anonymous>"} (${f.file}:${f.line}:${f.column})`).join("\n");
  const where = firstFrame({ stack }, root);
  return `${call.apiName}${what ? `, for ${piece(what, 160)}` : ""}${where ? `, ${where}` : ""}`;
}

/** What tells of a wait: whose it is, after how many seconds, the root its lines are said from, and what says the line. */
type Telling = { label: string; after: number; root: string; say: (line: string) => void };

/** Tells of each wait of `calls` once it has gone on for `after` seconds, and of work that has asked nothing new of its page
 * for as long, as a poll, whose every look is a short call from one place (crux#775). It stops and fails nothing. Gives
 * what ends it. */
function tellsWaits(here: Here, calls: Calls, { label, after, root, say }: Telling): () => void {
  const told = new Set<Call>();
  let toldOf: number | null = null;
  let over = false;
  let checking = false;
  const elapsed = (now: number, since: number, kept: () => number) => Math.max(0, now - since - kept());
  const candidates = (now: number) => {
    const gone = (since: number, kept: () => number) => elapsed(now, since, kept) >= after * 1000;
    const fresh = [...calls.pending.values()].filter(({ call, at, kept }) => !told.has(call) && gone(at, kept));
    const idle = !fresh.length && toldOf !== calls.moved && gone(calls.moved, calls.movedKept);
    return { fresh, idle };
  };
  const look = async () => {
    if (over || checking || (!here.page && !calls.last)) return; // a suite with no Chrome, or none asked anything yet
    let now = performance.now();
    let { fresh, idle } = candidates(now);
    if (!fresh.length && !idle) return;
    const lookedMoved = calls.moved;
    // Wait for watch() to record any stall (turns or schedstat) that just ended before reporting.
    checking = true;
    try {
      await sightings();
    } finally {
      checking = false;
    }
    if (over) return;
    now = performance.now();
    ({ fresh, idle } = candidates(now));
    let line: string;
    if (fresh.length) {
      line = `${took(elapsed(now, fresh[0].at, fresh[0].kept))} in ${fresh.map((begun) => askedFor(begun, here.page, root)).join(", and in ")}`;
      for (const { call } of fresh) told.add(call);
      // Keep the pre-sightings moved timestamp so a poll started while sightings() awaited is still told of.
      toldOf = lookedMoved;
    } else if (idle) {
      line = `${took(elapsed(now, calls.moved, calls.movedKept))} with nothing new asked of its page${calls.last ? `, last ${askedFor(calls.last, here.page, root)}` : ""}`;
      toldOf = calls.moved;
    } else {
      return;
    }
    const shown = await showing(here);
    if (!over) say(`waiting  ${label}: ${line}. ${shown}`);
  };
  const looks = setInterval(() => void look().catch(() => undefined), after * 100); // when to look, ten times in `after`
  return () => {
    over = true;
    clearInterval(looks);
  };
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

/** Ends a run whose suite is itself at fault, before anything starts: `said` heads what is `wrong`, a line each, which is
 * reported as the part `part`. */
async function refuse(part: string, said: string, wrong: string[]): Promise<never> {
  if (process.env.NERD_REPORT) writeFileSync(process.env.NERD_REPORT, `${JSON.stringify({ part, seconds: 0, outcome: "failed", said: wrong.join("; ") })}\n`);
  console.error(`${said}:\n${wrong.map((line) => `  ${line}`).join("\n")}`);
  return await exit(1);
}

/** Whether the test this runs in covers all of the harness's code or none, by the nerd.toml at the root: one that names
 * some of its files runs for no change to the others, which a split of the harness adds (crux#615, crux#797). Where the
 * root has no nerd.toml, or that has no such test, nerd chose nothing by its covers, and there is nothing to hold. */
async function holdCovers(suite: Suite, name: string, root: string) {
  const [manifest, test] = [join(root, "nerd.toml"), process.env.NERD_TEST];
  if (!test || !existsSync(manifest)) return;
  const half = halfCovered(suite, coversIn(readFileSync(manifest, "utf8"), test) ?? []);
  if (!half) return;
  const wrong = `the test ${test} in nerd.toml covers ${half.takes.join(", ")}, but not ${half.misses.join(", ")}: add what it misses to its covers, or cover ${suite.part} whole`;
  await refuse("covers", `${name} would not run for a change to part of the harness it runs on`, [wrong]);
}

/** Whether what a change touches is all a granular suite runs: asked before anything starts, as it says what is wrong
 * with the suite, which exits saying so. */
async function holdGranular(suite: Suite & { granular: NonNullable<Options["granular"]> }, name: string, root: string, changes: string[]) {
  // A file a change removed is claimed by nothing and is no fault: chooseGroups skips unclaimed deleted files.
  const changed = changes.filter((file) => existsSync(join(root, file)));
  const wrong = coarse(suite, ranOn([...claimable(root, suite.granular.files), ...changed], suite.part), suite.granular.most);
  if (wrong.length) await refuse("granular", `${name} runs more than a change touches`, wrong);
}

/** What words choose: said where a run is refused or its words choose nothing, as an agent meets the rule there first
 * (crux#490). */
const WORDS_RULE = `Every word must be in one part's group and title, so two parts take two calls; quote words that go together, as "pinned instant".`;

/** `words` as a shell takes them, each quoted where it holds a space or what a shell reads. */
const typed = (words: string[]) => words.map((w) => (/[\s"'$`\\]/.test(w) ? `'${w.replaceAll("'", `'\\''`)}'` : w));

/** How a suite's parts are run, the whole form, with `words` carried over: said where a run outside nerd is refused. */
function howToRun(name: string, words: string[]): string {
  const form = `nerd test ${name} [WORDS]`;
  const asked = words.length ? `\`${["nerd test", name, ...typed(words)].join(" ")}\`, as \`${form}\` says` : `\`${form}\``;
  return `Run it as ${asked}. ${WORDS_RULE}`;
}

/** Refuses words no part has, as nerd's contract says (`nerd test writing`): why, in the file NERD_REFUSED names and on
 * stderr, no part reported, and exit 2, so that nerd keeps nothing of a run that never was (crux#846). It gives no command
 * that would be refused again: an option among the words, which was for nerd, is named, with the command that puts it
 * before the test's name; `has` says whether any part has the words left. The test's name is nerd's, not the suite's. */
async function refuseWords(suite: Suite, name: string, words: string[], has: (words: string[]) => boolean): Promise<never> {
  const options = words.filter((w) => /^--./.test(w) && !has([w]));
  const rest = words.filter((w) => !options.includes(w));
  const command = ["nerd test", ...typed(options), process.env.NERD_TEST ?? name, ...(has(rest) ? typed(rest) : ["[WORDS]"])].join(" ");
  const misplaced = options.length ? ` No part has ${options.map((o) => `"${o}"`).join(" or ")}: an option goes before the test's name, as \`${command}\`.` : "";
  const why = `No part of ${name} has the words "${words.join(" ")}". Its groups: ${suite.groups.map((g) => g.name).join(", ")}. ${WORDS_RULE}${misplaced}`;
  if (process.env.NERD_REFUSED) writeFileSync(process.env.NERD_REFUSED, `${why}\n`);
  console.error(why);
  return await exit(2);
}

/** The parts a run is for, by group, and why: those with every one of `words`, or else those what changed touches. Exits
 * where no part has the words. */
async function choose(suite: Suite, name: string, root: string, words: string[]): Promise<{ chosen: Unit[]; because: string }> {
  if (words.length) {
    const has = (g: Group, p: Part, words: string[]) => {
      const label = `${g.name} › ${p.title}`.toLowerCase();
      const plain = `${g.name} ${p.title}`.toLowerCase();
      return words.every((w) => {
        const q = w.toLowerCase();
        return label.includes(q) || plain.includes(q);
      });
    };
    const having = (words: string[]) => suite.groups.map((group) => ({ group, parts: group.parts.filter((p) => has(group, p, words)) })).filter((c) => c.parts.length);
    const chosen = having(words);
    if (!chosen.length) return await refuseWords(suite, name, words, (some) => having(some).length > 0);
    return { chosen, because: `the parts with "${words.join(" ")}"` };
  }
  const { told, changes } = changesFor(suite, name, root);
  await holdCovers(suite, name, root);
  if (suite.granular) await holdGranular({ ...suite, granular: suite.granular }, name, root, changes);
  const now = (file: string) => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : "");
  const salt = changes.filter((file) => covered(suite.sampled ?? [], file)).map((file) => `${file}\n${now(file)}`).join("\n");
  return told.length && !changes.length ? { chosen: [], because: "nothing, for what changed stands for nothing" } : chooseGroups(suite, changes, (file) => existsSync(join(root, file)), salt);
}

type Result = { label: string; outcome: ReturnType<typeof verdict>; ms: number; message?: string; where?: string };

/** Disables Playwright's default timeout on the context so `within()` always ends waits with `Overran`, `waitedFor`
 * names what held the part, and `leftBy` skips its check. Explicit per-call timeouts still apply. */
const waitsPast = (here: Here) => here.context?.setDefaultTimeout(0);

/** Clears cookies and origin storage for a reader's shared tab context before its tabs close: `base` and each open tab's
 * http(s) origin. When a part closed its last tab, a temporary blank page supplies the CDP session `Storage.clearDataForOrigin`
 * needs (a browser-level session rejects it with an internal error). */
async function clearTab(context: BrowserContext, base: string, pages: Page[]): Promise<void> {
  const origins = new Set<string>();
  for (const url of [base, ...pages.map((p) => p.url())]) {
    if (!url) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") origins.add(parsed.origin);
    } catch {
      // Ignore empty or non-URL addresses.
    }
  }
  await context.clearCookies().catch(() => undefined);
  if (!origins.size) return;
  let target: Page | undefined = pages[0];
  let temp: Page | undefined;
  try {
    if (!target) target = temp = await context.newPage();
    const cdp = await context.newCDPSession(target);
    try {
      for (const origin of origins) await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" }).catch(() => undefined);
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  } catch {
    // Context or tab already closed.
  } finally {
    await temp?.close().catch(() => undefined);
  }
}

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

/** `words` as the harness writes them, to its output and to NERD_REPORT: each address in them named by its scheme, host
 * and path alone, as its userinfo, query and fragment may hold a password, a token or a signature (crux#373, crux#634,
 * crux#663). Every line and report row that holds what a page, Chrome or a thrown error said passes through here, and
 * nothing is cut where it is heard: Playwright, Chrome and a page each quote an address whole ("page.goto: … at
 * http://…?access_token=…", "WebSocket connection to 'wss://…?access_token=…' failed"). An address of any scheme, in any
 * case, and the one a blob: address holds, loses its userinfo, query and fragment; a relative one, a path with a slash,
 * its query and fragment ("GET /api/data?token=…"). An address ends at a space, a quote or an angle bracket. A token in
 * a path, as a sandbox's /v/{pass}/, is the address itself, and is kept. */
function cut(words: string): string {
  return words
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s'"`<>]*)/gi, (_, scheme: string, rest: string) => {
      // Userinfo first, by the last @ before the path: a password may hold a ? or a # unescaped.
      const slash = rest.indexOf("/");
      const at = rest.lastIndexOf("@", slash < 0 ? rest.length : slash);
      const [address, ...after] = rest.slice(at + 1).split(/(?=[?#])/);
      return scheme + address + ending(after.join(""));
    })
    .replace(/([^\s'"`<>?#]*\/[^\s'"`<>?#]*)([?#][^\s'"`<>]+)/g, (_, path: string, after: string) => path + ending(after));
}

/** What a sentence puts after an address that `cut` takes away with its query: "…?token=…, which" keeps its comma. */
const ending = (cutAway: string) => cutAway.match(/[,;:.!)\]]*$/)![0];

/** What Chrome says it could not load: its own words name no address, so that a part's failure told only a status, and
 * not which of a page's requests, or which of another part's (crux#373). Whole, as all a page says is: what is written
 * of it is `cut`. */
function asked(m: ConsoleMessage): string | undefined {
  const { url } = m.location();
  return m.text().startsWith("Failed to load resource") && /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : undefined;
}

/** Hears, in `said`, what fails a part in any page of `context`, as its popups and its own pages are the part's too: an
 * error thrown, an error written to the console, or a warning where `warnings` says, and an event posted by code of the
 * page's own, as `ownEvents` says of a request (crux#768). Gives what stops hearing.
 *
 * It hears a request as Playwright does, which is not told what a page posts once it is left for another. DevTools' Fetch
 * is, and usage's heard.ts, which every product's test of its usage.json uses, hears by that; but with it on, a page of 300
 * modules took half as long again to load (215 ms to 347 ms, Chrome 156), and by this no longer. */
function hear(context: BrowserContext, warnings: boolean | undefined, { ownEvents, ownPosted }: typeof import("./launch.ts"), said: Said[]): () => void {
  const kinds = warnings ? ["error", "warning"] : ["error"];
  const threw = (e: WebError) => said.push({ words: `pageerror: ${e.error().message}` });
  const wrote = (m: ConsoleMessage) => {
    if (kinds.includes(m.type()) && !/favicon/.test(`${m.text()} ${m.location().url}`)) said.push({ words: `console ${m.type()}: ${m.text()}`, of: asked(m) });
  };
  const sent = (r: Request) => {
    const own = ownEvents({ method: r.method(), url: r.url(), body: r.postData() });
    if (own.length) said.push({ words: ownPosted(own) });
  };
  context.on("weberror", threw);
  context.on("console", wrote);
  context.on("request", sent);
  return () => {
    context.off("request", sent);
    context.off("weberror", threw);
    context.off("console", wrote);
  };
}

/** `doing`, held to a limit of `seconds`: a wait of it told of as it goes on (`tellsWaits`), and where the limit ended it,
 * the failure says what it waited for, as a wait outlives the limit and says so once its page is gone. */
async function heldTo<T>(here: Here, doing: () => T | Promise<T>, seconds: number, what: string, closing: () => Promise<void>, telling: Telling): Promise<T> {
  const waited = keeping();
  const calls: Calls = { pending: new Map(), failed: null, last: null, places: new Set(), moved: performance.now(), movedKept: waited };
  const work = calling.run(calls, async () => doing());
  try {
    return await within(work, seconds, what, waited, 0).finally(tellsWaits(here, calls, telling));
  } catch (e) {
    if (e instanceof Overran) e.message += await waitedFor(here, work, calls, closing, seconds, telling.root);
    throw e;
  }
}

/** Opens a unit's page as its group or suite says, and gives how `start` found it, each held to the suite's `opening` as a
 * part is to its limit, saying what it waited for where it ran out. */
async function opened(here: Here, suite: Suite, group: Group, closing: () => Promise<void>, telling: Telling): Promise<unknown> {
  const opening = suite.opening ?? 60;
  waitsPast(here);
  const open = group.open ?? suite.open;
  if (open) await heldTo(here, () => open(here.page, here.base), opening, "the page was still opening", closing, telling);
  const start = group.start ?? suite.start;
  return start ? await heldTo(here, () => start(here.page), opening, "the page was still starting", closing, telling) : null;
}

/** What a part's work came to within its limit: what it gave, or what it failed with. */
async function ranOut(here: Here, doing: () => unknown, limit: number, closing: () => Promise<void>, telling: Telling): Promise<{ detail: unknown; failure: Error | null }> {
  try {
    return { detail: await heldTo(here, doing, limit, "still going", closing, telling), failure: null };
  } catch (e) {
    return { detail: undefined, failure: e instanceof Error ? e : new Error(String(e)) };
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
  const harnessFiles = new Set(["harness.ts", "time.ts", "choose.ts", "launch.ts"].flatMap((f) => [join(import.meta.dirname, f), join(import.meta.dirname, `${f}.mjs`)]));
  const boundary = new Set(["heard", "leftBy", "heldTo", "ranOut", "opened", "runUnit", "sideways", "run"]);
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

/** What an inconclusive part says: `said`, and for a judgment of real time, how long the machine kept the run while it `did`. */
function measured(said: string, failure: Error, waited: number, did: "ran" | "opened"): string {
  return `inconclusive: ${said}${failure instanceof RealTime ? `; while it ${did}, the machine kept it from running ${waited} ms, so this measured the machine` : ""}`;
}

/** Why a unit's page did not open, as each part it was to run is reported. */
type Unopened = { outcome: "failed" | "inconclusive"; message: string; where?: string };

/** How the parts of a page that did not open, for `failure`, between `from` and `to`, are reported (crux#747): inconclusive
 * where a part that ended so would be, and failed for all else, a `Skip` too, as an opening has no part of its own to skip. */
function unopened(failure: Error, spans: Span[], from: number, to: number, waited: number, root: string): Unopened {
  const said = `its page did not open: ${failure.message}`;
  if (verdict(failure, spans, from, to) === "inconclusive") return { outcome: "inconclusive", message: measured(said, failure, waited, "opened") };
  return { outcome: "failed", ...failDetail(said, failure, root) };
}

/** How a part that ended is reported, and the line that says it: inconclusive where it measured the machine, and how long
 * it took, and what kept it, where it failed or passed. */
function endOf(label: string, outcome: Result["outcome"], ms: number, waited: number, limit: number, failure: Error | null, detail: unknown, says?: boolean, root = ""): { result: Result; line: string } {
  if (outcome === "inconclusive") {
    const message = measured(failure!.message, failure!, waited, "ran");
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

/** Each flag a runner's command line may give `run`, and whether it takes a value: what `runnerArgs` takes out of the
 * suite's name and words. A flag added here reaches every runner that reads its arguments with `runnerArgs` (crux#621). */
export const flags: Readonly<Record<string, boolean>> = { "--list": false, "--chosen": false, "--seed": true };

/** A runner's command line as `run` reads it: its suite's name, its words, and its flags. */
export type RunnerArgs = {
  name: string;
  words: string[];
  /** --list: prints the suite's groups and parts, and runs none. */
  listing: boolean;
  /** --chosen: prints the parts a change would run, and runs none (nerd's selects, nerd#2432). */
  choosing: boolean;
  /** --seed N: the order to run each group's parts in. */
  seed?: string;
  /** Whether `run` runs parts, starting a server and Chrome: false for a flag that only prints. */
  runs: boolean;
  /** Each flag given, by its spelling in `flags`: true for one without a value, its value for one with. */
  given: Record<string, string | true>;
};

/** Reads a runner's command line, `process.argv.slice(2)` where not given, as `run` does (crux#621): a product's runner
 * that needs the suite's name or words before it calls `run` takes them here, and keeps no list of the harness's flags. */
export function runnerArgs(argv: readonly string[] = process.argv.slice(2), table: Readonly<Record<string, boolean>> = flags): RunnerArgs {
  const args = [...argv];
  const given: Record<string, string | true> = {};
  for (const [flag, value] of Object.entries(table)) {
    const i = args.indexOf(flag);
    if (i < 0) continue;
    const taken = args.splice(i, value ? 2 : 1)[value ? 1 : 0];
    if (taken !== undefined) given[flag] = value ? taken : true;
  }
  const [name = "", ...words] = args;
  const listing = given["--list"] === true;
  const choosing = given["--chosen"] === true;
  const seed = given["--seed"];
  return { name, words, listing, choosing, ...(typeof seed === "string" ? { seed } : {}), runs: !listing && !choosing, given };
}

/** A runner of a product's suites: `root` is what every path in a group's covers is written from, and each directory
 * of `tests` with a suite.mjs is a suite. The rest are the defaults of every suite. Exits, 1 where a part failed, and 2
 * where it was asked wrongly. */
export async function run({ root: rootAt, tests, ...defaults }: Options & { root: string | URL; tests: string | URL }): Promise<never> {
  const root = asPath(rootAt);
  const runner = process.argv[1];
  const { name, words, listing, choosing, seed: given } = runnerArgs();
  // --chosen is nerd's selects (nerd#2432): its stdout is the chosen parts alone, so that printing none says none would
  // run. All else it says, the summary, what a change stands for, a suite module's own words, goes to stderr.
  if (choosing) console.log = (...said: unknown[]) => console.error(...said);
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
  // The two ways out of a run, a report row and a line, each `cut` where it is made: what a part's failure, a page or
  // Chrome said reaches neither but through them (crux#663). A part's label is its record's key, and is kept as it is.
  const part = (label: string, seconds: number, outcome: string, said?: string) => {
    const line = { part: label, seconds: Math.round(seconds * 100) / 100, outcome, ...(said ? { said: cut(said).replace(/\s*\n\s*/g, " ") } : {}) };
    if (report) appendFileSync(report, `${JSON.stringify(line)}\n`);
  };
  const say = (line: string) => console.log(cut(line));
  if (report) writeFileSync(report, "");
  for (const g of suite.groups) for (const p of g.parts) if (!units.some((u) => u.parts.includes(p))) part(`${g.name} › ${p.title}`, 0, "skipped");
  const whole = !words.length && count === total;
  console.log(`${line}. Seed ${seed} (\`nerd test ${process.env.NERD_TEST ?? name} -- --seed ${seed}\` runs each group's parts in this order again).`);
  if (!count) return await exit(0);

  // A part stopped at its limit may fail later, on its own, on a page closed by then.
  process.on("unhandledRejection", () => undefined);
  watch();

  // Every Chrome `launch` starts from here on is heard, the suite's own too, one its `serve` starts among them (crux#776): it
  // says so on this channel, as a suite with no browser loads neither launch.ts nor playwright-core.
  subscribe("crux.chrome.launch", (browser) => hearCalls(browser as Browser));
  const served = suite.serve ? await suite.serve({ whole, chosen: chosen.map(({ group, parts }) => ({ group: group.name, parts: parts.map((p) => p.title) })) }) : null;
  const base = served?.base ?? "";
  // Load launch.ts (and playwright-core) only when the suite actually runs a browser.
  const chrome = suite.browser === false ? null : await import("./launch.ts");
  const browser = chrome && (await chrome.launch(suite.chrome));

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
    /** `closing`, where a limit ended what was going: a page of the suite's own is closed too, so that what waits on it
     * fails and says what for. At any other time it is the suite's to close, or to keep for its next part (crux#776). */
    const cutOff = async () => {
      if (!away) await within(Promise.resolve(here.page?.close()), 10, "the page was still closing").catch(() => undefined);
      await closing();
    };
    const telling = (label: string): Telling => ({ label, after: suite.waiting ?? 10, root, say });
    const fresh = async (next: Part) => {
      if (browser) {
        const tab = group.tab ?? suite.tab;
        const context = await contextFor(browser, suite, group, parts);
        here.context = context;
        tracesInTurn(context);
        const deaf = hear(context, group.warnings ?? suite.warnings, chrome!, (errors = []));
        // A tab's context outlives it, and its tabs go one at a time: all it holds now is this unit's.
        away = !tab
          ? () => context.close()
          : async () => {
              const pages = context.pages();
              await clearTab(context, base, pages);
              await Promise.all(pages.map((tab) => tab.close().catch(() => undefined)));
              await context.unrouteAll({ behavior: "ignoreErrors" });
              deaf();
            };
        if (suite.recordings) await answerFrom(context, base, suite.recordings, suite.dir, errors);
        here.page = await context.newPage();
        // Reader tabs skip contextFor's viewport default (asReader uses noDefaults: true), so set it on the tab
        // before opened() or Chrome uses its window size (780x493 solo, or 500x798 after a parallel phone context).
        if (tab) await here.page.setViewportSize({ width: 1280, height: 800 });
      }
      start = await opened(here, suite, group, cutOff, telling(`${group.name} › ${next.title}, as its page opens`));
    };

    /** Closes the page there was and opens a fresh one, for `next` and the parts after it: null, or why it did not open.
     * An error the page reported as it opened is judged by the `reports` of `next`, as one from an opening that held is. */
    const reopen = async (next: Part): Promise<Unopened | null> => {
      await closing();
      const [from, kept] = [wall(), keeping()];
      try {
        await fresh(next);
        return null;
      } catch (e) {
        const to = wall();
        const threw = e instanceof Error ? e : new Error(String(e));
        if (threw instanceof RealTime) await sightings();
        const waited = Math.round(kept());
        return unopened(heard(threw, errors.splice(0), next.reports)!, seen, from, to, waited, root);
      }
    };

    await places.run(here, async () => {
      let broken = await reopen(parts[0]);
      for (const [i, p] of parts.entries()) {
        const label = `${group.name} › ${p.title}`;
        if (broken) {
          const { outcome, message } = broken;
          results.push({ label, ms: 0, ...broken });
          part(label, 0, outcome, message);
          say(`${outcome === "failed" ? "FAIL" : "INCONCLUSIVE"}  ${label}\n      ${message.split("\n").join("\n      ")}`);
          continue;
        }
        const limit = limitOf(p, group);
        const t0 = performance.now();
        const [from, kept] = [wall(), keeping()];
        waitsPast(here);
        let { detail, failure } = await ranOut(here, () => p.fn(here), limit, cutOff, telling(label));
        // A trace it left going is no trace for the next part to wait on.
        await endTraces(here);
        const ms = performance.now() - t0;
        const to = wall();
        if (failure instanceof RealTime) await sightings();
        const waited = Math.round(kept());
        failure = heard(failure, errors.splice(0), p.reports);
        failure = await leftBy(suite, group, here.page, start, failure);
        const { result, line } = endOf(label, verdict(failure, seen, from, to), ms, waited, limit, failure, detail, suite.says, root);
        results.push(result);
        part(label, ms / 1000, result.outcome, result.message);
        say(line);
        // A page a part failed on is no page to start the next on.
        if (failure && !(failure instanceof Skip) && i < parts.length - 1) broken = await reopen(parts[i + 1]);
      }
      await closing();
      try {
        await within(Promise.resolve(group.close?.()), 10, "its close was still going");
      } catch (e) {
        const label = `${group.name} › its close`;
        const { message, where } = failDetail((e as Error).message, e as Error, root);
        results.push({ label, outcome: "failed", ms: 0, message, ...(where ? { where } : {}) });
        part(label, 0, "failed", message);
        say(`FAIL  ${label}\n      ${message.split("\n").join("\n      ")}`);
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
  // Wait for at least one turn and one look of the watch so `from` is recorded before any part starts.
  while (Atomics.load(overslept!, 1) < 1 || Atomics.load(overslept!, 2) < 1) await sleep(1);

  if (sideBySide > 1) {
    await sideways(units.filter((u) => u.group.alone), 1);
    await Promise.all([sideways(tabs, 1), sideways(free.filter((u) => !u.group.alone), sideBySide - Math.min(tabs.length, 1))]);
  } else {
    // One at a time, what goes alone still goes first, each in the seed's order (crux#586).
    for (const u of units.filter((u) => u.group.alone)) await runUnit(u);
    for (const u of units.filter((u) => !u.group.alone)) await runUnit(u);
  }

  await within(Promise.resolve(browser?.close()), 10, "Chrome was still closing").catch((e) => say(e.message));
  await within(Promise.resolve(served?.close()), 10, "the server was still closing").catch((e) => say(e.message));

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
  for (const r of inconclusive) say(`INCONCLUSIVE  ${r.label}\n      ${r.message!.split("\n")[0]}`);
  for (const r of failed) say(`FAIL  ${r.label}\n      ${r.message!.split("\n")[0]}${r.where ? `\n      ${r.where}` : ""}`);
  return await exit(failed.length ? 1 : 0);
}
