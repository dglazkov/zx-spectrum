// What people do on a page, counted as the project's usage.json lists it (crux#761): each thing it lists is a probe,
// and each time one goes off is an event, posted to /nerd/event, which the part telemetry prints a line each. GUIDE.md
// says how a project uses it; what follows is what a change here must keep.
//
// - A page that opens is a visit, its ID drawn here and kept in memory alone: every post says it in its query. A post
//   asks the server for the browser's ID (&browser=1), which the server keeps in a cookie no script can read, but where
//   the browser's time zone is Europe's or names no place. This script stores nothing.
// - The first event goes at once, by fetch, and the rest wait for its answer, so that a first visit is given one ID:
//   two posts out at once with no cookie yet would be given two. So a beacon sent before an ask was answered doesn't
//   ask; its visit is known by its first event. After that, one post at a time, what has gathered goes 5 seconds after
//   the first of it, in lists of up to 16, as many as the server takes of one body; and by beacon as the page is hidden
//   or left.
// - An event counted while the page is hidden or being left goes at once, by beacon, as nothing may run after it. The
//   page's own listener of visibilitychange or pagehide may run after this script's, whose last list is out by then
//   (crux#766). It goes in a microtask, which runs as that listener returns, so that all one listener counts is one
//   post: the part telemetry takes 60 a minute.
// - `open` goes off as the page is first shown, not as it is opened in a background tab or rendered ahead.
// - A selector is matched along the event's composed path, by a listener on the document, as the event comes in, so
//   that it reaches into open shadow roots and a page that stops the event is counted all the same.
// - `reach` is reach.ts's, a script of its own beside this one, as few lists have one (crux#789): what start hands it is
//   told of each element read to its foot. Where it is left out, a `reach` is said to be wrong.
// - A page is its path, or what its <html data-usage-page> says it is, where the path can't tell (crux#770).
// - A probe counted by time adds up the time between on and off, and sends what it has added every 5 minutes, as the
//   page is hidden or left, and as it goes off in a hidden page. No one stretch is over 6 minutes, as that timer never
//   lets one be: more is a machine that slept, or a page the browser froze.
// - The feedback widget is told of each thing that goes off, before it is judged whether to count it (crux#806): a knob
//   turned again is one of the last steps that go with a person's words, though the visit has counted it. It is told
//   NAME.KIND, or NAME alone where the two are more than the 64 characters a step has. It drops a step said twice in a
//   row, so a knob on the move is one.
// - At most 200 events a visit. A failed post is dropped without a word: a page never slows or breaks for a count.
// - Nothing is sent where navigator.webdriver is true, as the part load has it, but a wrong call is said there too, so
//   that a test of the page hears it: crux's harness fails a test on console.error. Neither a kind nor a number is
//   ever in what it says, as either may be a person's.
//
// nerd-usage.js is this on its first line and reach.ts on its second, built by the part's own esbuild, of its lock, in this
// directory: `sh ready.sh && for of in usage reach; do node_modules/.bin/esbuild $of.ts --minify --format=iife
// --target=es2020; done > nerd-usage.js`, which usage.test.mts checks. It defines nerdUsage; the crate adds
// nerdUsage.start(LIST) after it, and leaves out the second line where no probe of LIST is on a `reach`: every home page
// has a limit of its size, which the first line is held to (crux#773).

/** One of usage.json's probes, as far as a page needs it. */
type Probe = { name: string; on: string; count?: "visit" | "every" | "time"; page?: string };
/** What goes with a hit: of which kind, how many, and how long in milliseconds. */
type More = { kind?: string; n?: number; ms?: number };

declare global {
  interface Window {
    nerdUsage: {
      start(list: { probes: Probe[] }): void;
      hit(name: string, more?: More): void;
      during(name: string, on: boolean): void;
      /** reach.ts's: has `read` told of the first match of `selector` as it is read to its foot. */
      reach?(selector: string, read: (at: Element) => void): void;
    };
  }
}

/** A kind as nerd keeps one: the server leaves any other out. */
const KIND = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** The most events in one post, as the part telemetry takes them. */
const LIST = 16;
/** The places of Europe whose time zones aren't named Europe/, by both names where a zone has two; those of its
 * countries' regions far from it, where its law holds too, among them. */
const EUROPE =
  /^(Europe|Etc)\/|^(Arctic\/Longyearbyen|Atlantic\/(Azores|Canary|Fae?roe|Jan_Mayen|Madeira|Reykjavik)|Asia\/(Famagusta|Istanbul|Nicosia)|Africa\/Ceuta|America\/(Cayenne|Guadeloupe|Marigot|Martinique)|Indian\/(Mayotte|Reunion))$/;

// Named once, as the minifier keeps every "document" whole.
const doc = document;
const hidden = () => doc.visibilityState == "hidden";

const visit = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b + 256).toString(16).slice(1)).join("");
/** The time zone, a place: one with no slash, as UTC, CET or none, names no place. */
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
const asks = zone.includes("/") && !EUROPE.test(zone);

const probes = new Map<string, Probe>();
/** Each kind of a probe that has gone off, of those counted once a visit. */
const had = new Set<string>();
/** The probes counted by time: what each has added and not sent, and since when it is on, where it is. */
const clocks = new Map<string, { ms: number; since?: number }>();

let left = 200;
const queue: ({ name: string } & More)[] = [];
/** The first event has gone; a post is out; the next is timed. */
let begun: boolean | undefined, out: boolean | undefined, timed: boolean | undefined;
/** The page is being left, which pagehide says, in Chrome before the page is hidden. */
let going: boolean | undefined;
/** The server has answered a post, so that a browser that keeps an ID has it; an ask is out that isn't answered. */
let settled: boolean | undefined, unsure: boolean | undefined;

const wrong = (name: string, why: string) => console.error(`nerdUsage: ${name} ${why}`);
/** Tells the feedback widget of a step, by its name and its kind where the two make a name: 64 characters at most. */
const tell = (name: string, kind?: string) => {
  const step = kind ? name + "." + kind : name;
  (window as { nerdFeedback?: { event(name: string): void } }).nerdFeedback?.event(KIND.test(step) ? step : name);
};

/** What the next list is posted with, and where. */
function next(): [string, string] {
  const to = "/nerd/event?visit=" + visit + (asks && !unsure ? "&browser=1" : "");
  unsure = !settled;
  return [to, JSON.stringify(queue.splice(0, LIST))];
}

const send = ([to, body]: [string, string]) =>
  fetch(to, { method: "POST", keepalive: true, body }).then((r) => r.ok, () => false);

/** Posts what has gathered, a list at a time. */
async function post() {
  out = true;
  for (let due = queue.length; due > 0 && queue.length; due -= LIST) {
    settled = (await send(next())) || settled;
    unsure = false;
  }
  out = false;
  gather();
}

/** Has what is in the queue posted in 5 seconds, unless a post is out, which sees to it as it is answered. */
function gather() {
  if (out || timed || !queue.length) return;
  timed = true;
  setTimeout(() => {
    timed = false;
    if (!out) post();
  }, 5e3);
}

function put(event: { name: string } & More) {
  if (navigator.webdriver || !left) return;
  left--;
  queue.push(event);
  // By beacon once what runs now has returned: the first of several that wait so takes the whole queue.
  if (begun) return going || hidden() ? queueMicrotask(beacon) : gather();
  begun = true;
  post();
}

/** Posts all there is by beacon. */
function beacon() {
  while (queue.length) {
    const list = next();
    if (!navigator.sendBeacon?.(...list)) send(list);
  }
}

/** The page is hidden or left: all there is goes now, by beacon, as it may never run again. */
function leave() {
  begun = true;
  times();
  beacon();
}

/** Whether the page is one the probe counts on: "/" is the front page alone, as every path begins so (crux#766). */
function here({ page }: Probe) {
  const at = doc.documentElement.dataset.usagePage || location.pathname;
  return !page || (page == "/" ? at == page : at.startsWith(page));
}

/** What an element says of which kind it is. */
const kindOf = (at: Element) => ({ kind: at.getAttribute("data-usage-kind") ?? undefined });

/** A probe goes off. */
function count(probe: Probe, { kind, n, ms }: More = {}) {
  if (!here(probe)) return;
  const { name } = probe;
  if (kind != null && !KIND.test(kind)) {
    wrong(name, "has a bad kind");
    kind = undefined;
  }
  tell(name, kind);
  if (probe.count != "every") {
    const once = name + " " + kind;
    if (had.has(once)) return;
    had.add(once);
  }
  put({ name, kind, n: Number.isFinite(n) ? n : undefined, ms: ms! >= 0 && ms! < Infinity ? Math.round(ms!) : undefined });
}

/** The probe a call names, or nothing where the list doesn't allow the call, which is said. */
function called(name: string, timing: boolean): Probe | void {
  const probe = probes.get(name);
  if (!probe) return wrong(name, "isn't in usage.json");
  if (probe.on != "code") return wrong(name, "isn't on code");
  if ((probe.count == "time") != timing) return wrong(name, `takes ${timing ? "hit" : "during"}`);
  return probe;
}

/** Adds the time since the clock was last read, where it is on. */
function read(clock: { ms: number; since?: number }) {
  if (clock.since == null) return;
  const at = performance.now();
  clock.ms += Math.min(at - clock.since, 36e4);
  clock.since = at;
}

/** Sends the time each clock has added. */
function times() {
  for (const [name, clock] of clocks) {
    read(clock);
    const ms = Math.round(clock.ms);
    if (ms < 1) continue;
    clock.ms -= ms;
    put({ name, ms });
  }
}

window.nerdUsage ||= {
  start(list) {
    if (probes.size) return;
    const opens: Probe[] = [];
    for (const probe of list.probes) {
      probes.set(probe.name, probe);
      if (probe.on == "open") opens.push(probe);
      const [, type, selector] = /^(click|input|reach) (.+)$/.exec(probe.on) || [];
      if (!type) continue;
      try {
        doc.querySelector(selector);
        const seen = (at?: Element) => at && count(probe, kindOf(at));
        if (type == "reach") window.nerdUsage.reach!(selector, seen);
        else doc.addEventListener(type, (e) => seen((e.composedPath() as Element[]).find((node) => node.matches?.(selector))), true);
      } catch {
        wrong(probe.name, "has a bad selector");
      }
    }
    const shown = () => {
      if (hidden() || (doc as { prerendering?: boolean }).prerendering) return;
      opens.splice(0).forEach((probe) => count(probe));
    };
    doc.addEventListener("prerenderingchange", shown);
    doc.addEventListener("visibilitychange", () => (hidden() ? leave() : shown()));
    addEventListener("pagehide", () => {
      going = true;
      leave();
    });
    // Come back to by Back, as the browser kept it.
    addEventListener("pageshow", () => (going = false));
    setInterval(times, 3e5);
    shown();
  },
  hit(name, more) {
    const probe = called(name, false);
    if (probe) count(probe, more);
  },
  during(name, on) {
    const probe = called(name, true);
    if (!probe) return;
    const clock = clocks.get(name) || { ms: 0 };
    clocks.set(name, clock);
    read(clock);
    if (!on) {
      clock.since = undefined;
      if (hidden()) times();
    } else if (clock.since == null && here(probe)) {
      clock.since = performance.now();
      tell(name);
    }
  },
};

export {};
