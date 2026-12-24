// What a page counted, for a product's own test of its usage.json (crux#761): it hears each probe the page posts, says
// them with their kinds, and fails for those of the list that never went off, as a selector that matches nothing or a
// call no one makes is otherwise found out only by a count that stays at none.
//
//   import { launch } from "../crux/chrome/launch.ts";
//   import { heard } from "../crux/usage/heard.ts";
//   const browser = await launch({ reader: true });            // the script sends nothing in Chrome as automation drives it
//   const page = await browser.contexts()[0].newPage();        // a page of its first context, the only one `all` can hide
//   const usage = await heard(page, JSON.parse(readFileSync("usage.json", "utf8")));   // before the page is opened
//   await page.goto(base);
//   ...                                                        // each thing the list counts, done as a person does it
//   console.log((await usage.all()).join("\n"));
//
// In the part chrome's harness it is a suite of a reader's tabs: `chrome: { reader: true }, tab: true, each: true`.
//
// What a page gathered goes as it is hidden, which `all` does, by the part chrome's `hide`, or as it is left for another.
// GUIDE.md says the rest.
//
// `all` fails too for an event the page posted by code of its own, as the part chrome's harness does (crux#768): so it is
// held in a test that doesn't run on the harness, and for what a page posts as it is left, which the harness doesn't hear.
//
// It hears a post where Chrome itself sends it, by DevTools' Fetch.requestPaused, and lets it go on, and not by
// Playwright's page.on("request"): a page left for another posts once the next has taken its place, when its renderer no
// longer says anything of it to DevTools, so that neither that event, nor page.route, nor a binding the page calls is
// told (crux#763, in Chrome 156 with Playwright 1.64.1). A route of the test's own for the same posts, set before or
// after, changes nothing in what is heard. A frame of another site in the page is not heard, as it is a target of its own.

import { setTimeout as sleep } from "node:timers/promises";
import { hide, ownEvents, ownPosted } from "../chrome/launch.ts";

type Page = Parameters<typeof hide>[0];

/** An event as the page posted it, and the visit its post said. */
export type Event = { visit: string; name: string; kind?: string; n?: number; ms?: number };

export type Heard = {
  /** Each event the page posted so far, in the order it came, those it posted as it was left for another among them. */
  events: Event[];
  /** Hides the page, so that all it gathered is posted, and gives a line for each probe that went off, with how often
   * and its kinds. Fails where a probe of the list never did, or one of `names`, where a test does only those; and where
   * the page posted an event by code of its own, which names no visit (crux#768). */
  all(names?: string[]): Promise<string[]>;
};

export type Options = {
  /** Answers the page's posts 204 itself, where what serves the page has no /nerd/event, as a dev server. */
  answer?: boolean;
  /** How long `all` waits for a probe, in ms, once the page is hidden: 5,000 when not given. */
  timeoutMs?: number;
};

/** Whether an address is one a page's events are posted to by the part usage, which says its visit; the visit, if so. */
function visitOf(address: string): string | null {
  const url = new URL(address);
  return url.pathname === "/nerd/event" ? url.searchParams.get("visit") : null;
}

/** Hears what `page` counts from now on, over each page it opens: call it before the first. */
export async function heard(page: Page, list: { probes: { name: string; on: string }[] }, { answer = false, timeoutMs = 5_000 }: Options = {}): Promise<Heard> {
  const events: Event[] = [];
  /** The names of the events the page posted by code of its own, but for page speed's. */
  const own = new Set<string>();
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
    const visit = visitOf(request.url);
    const answered = answer && visit !== null;
    const sent = answered ? cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 204 }) : cdp.send("Fetch.continueRequest", { requestId });
    // Closed meanwhile, the page's session is gone, and Chrome lets the post go on by itself.
    sent.catch(() => {});
    for (const name of ownEvents({ method: request.method, url: request.url, body: request.postData ?? null })) own.add(name);
    if (visit === null) return;
    for (const event of JSON.parse(request.postData ?? "[]")) events.push({ visit, ...event });
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/nerd/event*" }] });

  const lines = () =>
    [...new Set(events.map((event) => event.name))].map((name) => {
      const those = events.filter((event) => event.name === name);
      const kinds = [...new Set(those.map((event) => event.kind).filter(Boolean))].sort();
      return `${name}, ${those.length === 1 ? "once" : `${those.length} times`}${kinds.length ? `: ${kinds.join(", ")}` : ""}`;
    });

  async function all(names = list.probes.map((probe) => probe.name)): Promise<string[]> {
    const stray = names.filter((name) => !list.probes.some((probe) => probe.name === name));
    if (stray.length) throw new Error(`usage.json has no probe ${stray.join(", ")}`);
    if (await page.evaluate("navigator.webdriver")) {
      throw new Error("navigator.webdriver is true, so the page counts nothing: launch({ reader: true }) opens one as a reader's");
    }
    await (await hide(page)).close();
    const never = () => names.filter((name) => !events.some((event) => event.name === name));
    for (let waited = 0; never().length && waited < timeoutMs; waited += 25) await sleep(25);
    if (own.size) throw new Error(ownPosted([...own]));
    if (never().length) {
      const missing = never().map((name) => `${name} (on: ${list.probes.find((probe) => probe.name === name)!.on})`);
      throw new Error(`never went off: ${missing.join(", ")}; what did: ${lines().join("; ") || "nothing"}`);
    }
    return lines();
  }

  return { events, all };
}
