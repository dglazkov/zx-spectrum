# Count what people do on your pages

This part counts how far people get with a project's pages: who opened one, started it, turned a knob and kept what
they made. You list what to count in `usage.json`. The part's script counts it, the part `telemetry` prints it, and nerd
draws it on the board. You write no code but where a page's markup can't say that something happened.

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
could use unchanged is crux's. Where it could be either, such as a script that notices what a person copied, keep it
in the project, and file an issue on crux so that the library learns it for every page. A project's own timing stays too,
where the library's would say something else: the time of each game, say, and not of the whole visit.

When you make a page, or come to one that doesn't count with the library yet:

- Take the library, however few visitors the project has and whoever they are, and where it counts nothing but page speed
  too. Don't ask the person whether to.
- Don't ask about the ID either. It's settled for every project, as it's said above, with no banner.
- Never write or paste code that sends events. Replace any you find with a call to the library, as **Move events a page
  sends itself** says. crux's Chrome harness and `heard.ts` fail a test whose page posts an event that names no visit,
  as the library names one in every post. Page speed, the part `load`'s, is let through. In the harness, a test that means
  such a post says so: `{ reports: [/posted song\.made/] }`.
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
   Where the project has a list of products, give it that too, in place of `usage::file(USAGE)`:
   `usage::of(USAGE, &products.ids(), |page| products.of(page))?.file()`. crux/product/GUIDE.md says where `products` comes
   from, and **Say which product a count is of** what the check then asks for.
4. Where a page has a content security policy, let it post home, `connect-src 'self'`, and let the script run:
   `script-src 'self'` as a file, or its hash inline, `script-src '{}'` with `usage::hash(USAGE)`.
5. Where a dev server serves the page, serve `crux/usage/nerd-usage.js` whole there, then `nerdUsage.start(` + the text
   of `usage.json` + `);`. The part's own server leaves out the file's second line where the list has no `reach`, which
   makes a page about 300 bytes smaller, so compare what it serves with `usage::script(USAGE)` and not with the file.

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
  - `reach SELECTOR`: the end of what the CSS selector matches comes into view, as a post read to its end. **Count
    something read to its end** says how.
  - `code`: a call.
- **`count`:** How it counts:
  - `visit`, which is meant where you leave it out: once a visit, and once for each kind.
  - `every`: each time. Take it for what a person does a few times and whose number matters, as recordings kept.
  - `time`: how long it was on. It needs `on` to be `code`.
- **`page`:** The start of the path of the pages it counts on, `/dusk/`. `/` is the front page alone. Leave it out to
  count on every page. Elsewhere it does nothing, though it's called. It's compared with the page's path alone. Where
  another page has the same path, as search results at `/?s=words`, have that page say in its markup which one it is:
  `<html data-usage-page="/search/">`. The page then counts as that path, for every probe.
- **`product`:** Only in a project with several products, on a probe with no `page`: the `id` of the product it counts for.

A visit sends 200 events at most, so don't count `every` move of a pointer or a knob.

### Say which product a count is of

A project's products are in its `products.json`, and nerd draws each one's counts on its own page:

- **A probe with a `page`:** It's of that page's product. It says nothing more.
- **A probe with no `page`:** Where the project has several products, it says whose it is: `"product": "dawn"`. Where the
  project has one, leave it out.
- **A funnel:** It's of its steps' product, so each of its steps is of the same one.

The server doesn't start where a probe says both a page and a product, or neither, where its product isn't in the list, or
where a funnel has steps of two. A probe whose page belongs to no product is let through, and counts for none. The page's
script never has a product in it: the server says it on each event, as crux/product/GUIDE.md sets up.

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

But a page is hidden each time the person switches tabs, and not only as they leave. A sum or a time that is handed over
then counts again at each switch, unless the page ends it once. Leaving `count` out doesn't mend that: the first is
kept, and the rest of the visit is lost. So:

- **A thing that ends, such as a game played:** Count it `every` time, and end it in one place, which hands over the
  time and clears it. Call that as the game is over, as another starts, and in `pagehide`, which a switch of tabs
  doesn't set off. A phone may close a hidden page without one, and that game isn't counted: better one lost now and
  then than each counted many times.

  ```ts
  function gameEnds() {
    if (began === undefined) return;                       // ended already
    window.nerdUsage?.hit("game.played", { ms: Date.now() - began });
    began = undefined;
  }
  addEventListener("pagehide", gameEnds);
  ```

- **A sum that goes on, such as the notes played:** Set it back to 0 as you hand it over, so that each hand-over has only
  what is new.
- **How long something was on, over the whole visit:** Take `during`, which does this for you.

A name that isn't in the list, or a call its `on` or `count` doesn't allow, is an error in the console and counts nothing.
crux's Chrome harness fails a test on it.

The script tells the feedback widget of each thing the list names, so that the last ten go with a person's words. It
tells each time a thing happens, with its kind after its name, `dusk.knob.wander`, and also where a visit counts it once.
Where the two are longer than 64 characters, it tells the name alone. So:

- **A step in the list:** Don't call `nerdFeedback.event` for it too.
- **A step you don't count:** Tell the widget yourself, `window.nerdFeedback?.event("ignition.next.drop")`, which counts
  nothing.
- **What the page is set to:** Give the widget `nerdFeedback.settings(() => "tempo=128")`, up to 2,000 characters that it
  asks for as words are sent. The part `telemetry` prints them as `settings`.
- **A feedback card of the project's own:** Send its words with `await nerdFeedback.send(words)`, and the steps, the
  errors and the settings go with them.

Steps and settings are the project's own names and values. As with a kind, never put a name that a person gave in one.

## Count something read to its end

```json
{ "name": "post.read", "title": "Read a post to its end", "on": "reach .post-text", "page": "/posts/" }
```

It counts an end that a person read down to, and not a section seen. Where a script of the project's own scrolls or
watches for something, what it notices says whether it stays:

- **The end of a text, and nothing more:** `reach` replaces the script. Delete it, and any mark it put at the end, and
  keep the event's name.
- **Anything else:** The script stays, and hands what it notices to `hit`. Such are a section that came into view, how far
  down a page someone got, and how long they looked at a part. A `reach` on a section says something else: it waits for
  the section's foot, and leaves out a person who saw its top and went.

It counts as the foot of the first match comes up into view, once a visit where you leave `count` out. Match the
element that holds all of the text and nothing after it: not the footnotes, the comments or the links to more. Where the
page has no such element, match the last block of the text, `article > :nth-last-child(1 of :not(.footnote))`, or an
empty element that you put after it. Don't match an element that scrolls inside the page, but what is in it.

These don't count, and need nothing from you:

- **An end in view as the page opens:** A link to the last paragraph lands there, and Back returns there. It counts once
  the person goes up and comes down to it again. A page short enough to show it all from its top counts as it opens.
- **An end jumped past:** A person who goes from the middle straight to the comments hasn't had the end in view. Nor
  does it count as they come up to it from below.
- **A page in a tab behind:** It isn't looked at until it's shown.

What is drawn later, or in place of another, is found too. Draw the element with its text in it: an empty one is all in
view, and counts as read. The selector looks in the page and not in a shadow root. For text in one, match the element
whose shadow root it is.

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
- To read to the end, let the page draw first, as an end in view before that is one it opened at. Then bring the foot
  of the text into view:

  ```ts
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
  await page.locator(".post-text").evaluate((text) => text.scrollIntoView({ block: "end" }));
  ```

- `usage.events` has each event so far, to check a kind, or that something set off nothing.
- Where the server in the test has no `/nerd/event`, as a dev server, say `heard(page, list, { answer: true })`.

Once it's live, look at the page there with `nerd device look`, and do one thing in it with `--eval`,
one that changes nothing of anyone's:

```sh
nerd device look https://ADDRESS/dusk/ --eval "document.querySelector('.dusk-record').click()"
```

It says each event that the page sent and what the server answered. 204 is right:

```text
sent      1 to https://ADDRESS/nerd/event?visit=… (dusk.opened), answered 204
sent      1 to https://ADDRESS/nerd/event?visit=… (dusk.record), answered 204
```

It doesn't show what a page counts in `pagehide`, as the page is left for another. `heard.ts` hears that, so leave it to
the test.

Don't look for your own visit in `nerd machine telemetry`, nor in **Usage**: the server answers a robot's Chrome, and
keeps nothing that it sends. What is there is what people did.

## Move events a page sends itself

A page that posts to `/nerd/event` by a function of its own moves its events onto the list, and gains visits and
browsers:

1. List each name it sends, as it is, with `on` `code` and `count` `every`. The counts go on as they were.
2. Turn each call of the function into `window.nerdUsage?.hit(name, more)`, and delete the function, its `fetch` and its
   `nerdFeedback.event`. `hit` takes the same kind, count and time. It rounds a time, and leaves out a number that can't
   be. What works out when to call it stays as it is, but for two things: a script that notices only an end read to,
   which `reach` replaces (**Count something read to its end**), and a sum or a time handed over each time the page is
   hidden, which the page must end once (**Choose between a selector and a call**).
3. Add the probes a funnel needs, as the page opened.

What changes: the events go in lists, up to 5 seconds after they happen, or as the page is hidden; at most 200 a visit;
and none from a Chrome that automation drives. Events the server prints itself stay as they are.
