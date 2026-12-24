# Count what people do on your pages

This part counts how far people get with a project's pages: who opened one, started it, turned a knob and kept what
they made. You list what to count in `usage.json`. The part's script counts it, the part `telemetry` prints it, and nerd
draws it in the project's **Usage** tab. You write no code but where a page's markup can't say that something happened.

A thing you count is a probe. A visit is one opening of a page. A browser is one person's browser, as well as a cookie
can tell.

The part keeps an ID, a random number, in each visitor's browser for a year. It holds nothing about the person, and each
site gives out its own. A browser whose time zone is Europe's, or names no place, gets no ID, and each of its visits
counts as a browser of its own.

## Whose job is what

crux supplies the analytics library, "like ga.js and then each project is free to use it as they please" (Dimitri,
Dec 23, 2026, crux#765). Every project whose pages are on crux counts with it, and a new project has it from its first
day.

- **crux's job, written nowhere else:** Sending, counting visits, the ID in each browser, telling who came back, the test
  helper, and the charts that nerd draws.
- **The project's job, and its own choice:** What to count, what to call it, which funnel to draw, and knowing when a
  thing happened. The code that works that out stays in the project, however long it is. Only Grocery Run knows when a
  shopping trip is over: it keeps that code, and hands the library the result with `hit`.

To tell the two apart, ask what the code knows. Code that knows about the project is the project's. Code that any page
could use unchanged is crux's. Where it could be either, such as a script that notices what a person scrolled to, keep it
in the project, and file an issue on crux so that the library learns it for every page. A project's own timing stays too,
where the library's would say something else: the time of each game, say, and not of the whole visit.

When you make a page, or come to one that doesn't count with the library yet:

- Take the library, however few visitors the project has and whoever they are, and where it counts nothing but page speed
  too. Don't ask the person whether to.
- Don't ask about the ID either. It's settled for every project, as it's said above, with no banner.
- Never write or paste code that sends events. Replace any you find with a call to the library, as **Move events a page
  sends itself** says.
- Never drop, reshape or simplify a count so that it fits the library. Events keep their names, numbers and times.
- Choose what to count yourself, and say what you chose. Ask the person only before you count something that names a
  person, or that follows one from site to site.

## Set it up

A new project has all of this already, and counts one thing, `home.opened`: go on to **Write the list**.

1. Run `nerd crux update`, then `nerd crux add usage chrome`, beside the parts `server` and `telemetry`. `chrome` is for
   the test below. Add `crux/usage` to your workspace's members, and `usage = { path = "crux/usage" }` to its
   dependencies.
2. Write `usage.json` at the repository's root, and nowhere else: nerd reads it there, from main.
3. Give its text to the part and put the script in each page's `<head>`, after the feedback widget:

   ```rust
   const USAGE: &str = include_str!("../../usage.json");
   files.push(usage::file(USAGE));               // <script src="/nerd-usage.js"></script>
   format!("<script>{}</script>", usage::script(USAGE));   // or inline, which asks for nothing more
   ```

   A list that is wrong stops the server as it starts, and says which probe and what is wrong. Call
   `usage::check(USAGE)` in a test, so that it stops there first.
4. Where a page has a content security policy, let it post home, `connect-src 'self'`, and let the script run:
   `script-src 'self'` as a file, or its hash inline, `script-src '{}'` with `usage::hash(USAGE)`.
5. Where a dev server serves the page, serve the same there: `crux/usage/nerd-usage.js`, then
   `nerdUsage.start(` + the text of `usage.json` + `);`.

## Write the list

This is Dusk's, a page of Music Lab that plays by itself until you turn its knobs:

```json
{
  "probes": [
    { "name": "dusk.opened", "title": "Opened Dusk", "on": "open", "page": "/dusk/" },
    { "name": "dusk.started", "title": "Started the sound", "on": "code", "page": "/dusk/" },
    { "name": "dusk.knob", "title": "Turned a knob", "on": "code", "page": "/dusk/" },
    { "name": "dusk.record", "title": "Pressed Record", "on": "click .dusk-record", "page": "/dusk/" },
    { "name": "dusk.kept", "title": "Kept a recording", "on": "code", "count": "every", "page": "/dusk/" },
    { "name": "dusk.opened-in-dawn", "title": "Opened a recording in Dawn", "on": "code", "count": "every", "page": "/dusk/" },
    { "name": "dusk.listened", "title": "Listening", "on": "code", "count": "time", "page": "/dusk/" }
  ],
  "funnels": [
    {
      "title": "Dusk, from opening it to keeping a recording",
      "steps": ["dusk.opened", "dusk.started", "dusk.knob", "dusk.kept"]
    }
  ]
}
```

A list has at most 40 probes and 5 funnels. A probe has these, and nothing else:

- **`name`:** An event's name, the thing and then what became of it: lower-case letters, digits, dots, dashes and
  underscores, 64 at most. Keep it once it's live, as a new name starts a new count. `load.` is the part `load`'s.
- **`title`:** What **Usage** calls it, for the person: "Kept a recording".
- **`on`:** What sets it off:
  - `open`: the page is first shown. A tab opened in the background counts when it's shown, and not before.
  - `click SELECTOR` or `input SELECTOR`: a click on what the CSS selector matches, or a change to it as it's made.
  - `code`: a call.
- **`count`:** How it counts:
  - `visit`, which is meant where you leave it out: once a visit, and once for each kind.
  - `every`: each time. Take it for what a person does a few times and whose number matters, as recordings kept.
  - `time`: how long it was on. It needs `on` to be `code`.
- **`page`:** The start of the path of the pages it counts on, `/dusk/`. `/` is the front page alone. Leave it out to
  count on every page. Elsewhere it does nothing, though it's called.

A visit sends 200 events at most, so don't count `every` move of a pointer or a knob.

## Choose between a selector and a call

Take a selector where a click or a change is the thing itself: a button pressed, a menu opened. It needs no code. Take
a call where the thing can happen by more than one way, or can fail after the click. Dusk's sound starts from a button, a
pad, a strip of keys and a keyboard plugged in, and a recording is kept only once it's in the library.

A selector reaches into shadow roots, blazer's elements among them, and is matched within one tree at a time: `.dusk-record` or
`input[type='range']`, not `.panel input` where the input is in the panel's shadow root. A closed shadow root needs a call. A
click on a label is also a click on its control, so match the control. A page that stops an event is counted all the same.

A call is one line where the thing has happened:

```ts
window.nerdUsage?.hit("dusk.started");
window.nerdUsage?.hit("dusk.knob", { kind: "drone.level" });
window.nerdUsage?.hit("dusk.kept", { ms: recording.lengthMs });
window.nerdUsage?.during("dusk.listened", playing);      // true as it starts, false as it ends
```

`hit` takes a `kind`, a count `n` and a time `ms`, any or none. `during` is for a probe of `count` `time`, and saying the
same thing twice does no harm. In TypeScript, declare what you call:

```ts
declare global {
  interface Window {
    nerdUsage?: {
      hit(name: string, more?: { kind?: string; n?: number; ms?: number }): void;
      during(name: string, on: boolean): void;
    };
  }
}
```

A call works to the last: what a page counts in its own `visibilitychange` or `pagehide` listener is sent at once. So a
page that adds something up as it goes, such as the notes played, can hand over the sum as the person leaves.

A name that isn't in the list, or a call its `on` or `count` doesn't allow, is an error in the console and counts nothing.
crux's Chrome harness fails a test on it.

The script tells the feedback widget of each thing it counts. Don't call `nerdFeedback.event` for it too.

## Name a kind

A kind is which one of a few: the knob's name in the code, `wander`, or how it ended, `failed`. It has the shape of a
name. For a selector, put it on the element that the selector matches: `<button data-usage-kind="wander">`.

Never put a person's words in one, nor what was made from them: no title they gave, no file's name, no search, no address.
A kind must be a word that you wrote in the project's source. The same goes for `n` and `ms`: a count of things or a
length of time, never an ID. The shape doesn't hold you to this, as `anna` has it too.

## Write a funnel

A funnel says how many browsers reached each step. Its `steps` are 2 to 8 names of probes, from the first thing a person
does to the one you hope for. A browser counts at a step where it did that step and every step before it, in any order
and over any visits, in the days shown. So:

- Begin with the probe of the page opened.
- Leave out a step that a person can skip and still reach the end: everyone who skips it is lost there.
- Take a few steps that each mean something, not every click on the way.

## Test it

`heard.ts` hears what a page posts. The test does each thing the list counts, as a person does it, and `all` says each
probe with its kinds, and fails for one that never went off:

```ts
import { launch } from "../crux/chrome/launch.ts";
import { heard } from "../crux/usage/heard.ts";

const browser = await launch({ reader: true });
const page = await browser.contexts()[0].newPage();
const usage = await heard(page, JSON.parse(readFileSync("usage.json", "utf8")));
await page.goto(`${base}/dusk/`);
await page.getByRole("button", { name: "Start" }).click();
console.log((await usage.all()).join("\n"));
```

- The Chrome must be a reader's, as the script sends nothing from one that automation drives. In crux's harness, say so
  in the suite: `chrome: { reader: true }, tab: true, each: true`.
- `all(["dusk.opened", "dusk.started"])` asks for those alone, in a test that does no more.
- One test can go from page to page: what a page posts as it's left for another is heard too, and `all` counts it with
  the rest. Leave the page as a person does, by a link or `page.goto`.
- `usage.events` has each event so far, to check a kind, or that something set off nothing.
- Where the server in the test has no `/nerd/event`, as a dev server, say `heard(page, list, { answer: true })`.

Once it's live, open the page, do one thing, and see `nerd machine telemetry NAME` name it.

## Move events a page sends itself

A page that posts to `/nerd/event` by a function of its own moves its events onto the list, and gains visits and
browsers:

1. List each name it sends, as it is, with `on` `code` and `count` `every`. The counts go on as they were.
2. Turn each call of the function into `window.nerdUsage?.hit(name, more)`, and delete the function, its `fetch` and its
   `nerdFeedback.event`. `hit` takes the same kind, count and time. It rounds a time, and leaves out a number that can't
   be. What works out when to call it stays as it is.
3. Add the probes a funnel needs, as the page opened.

What changes: the events go in lists, up to 5 seconds after they happen, or as the page is hidden; at most 200 a visit;
and none from a Chrome that automation drives. Events the server prints itself stay as they are.
