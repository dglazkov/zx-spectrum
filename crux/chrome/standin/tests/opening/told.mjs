// Waits that go on past the suite's `waiting`, and then end: each is told of as it goes on, and passes (crux#775).
import { setTimeout as sleep } from "node:timers/promises";
import { group } from "../../../harness.ts";
import { keeping, sightings } from "../../../time.ts";
import { stall } from "../../serve.mjs";

const test = group("told", { why: "a wait on a page that goes on", each: true, limit: 20, open: (page, base) => page.goto(base) });

/** Waits until `ms` of non-stalled time has passed so injected stalls cannot satisfy a wait before `waiting` (0.5 s). */
async function waitActive(ms) {
  const kept = keeping();
  const started = performance.now();
  for (let left = ms; left > 0; ) {
    await sleep(Math.min(left, ms));
    await sightings();
    left = ms - (performance.now() - started - kept());
  }
}

/** Runs `script` in the page after 1 s of non-stalled time (twice `waiting`). */
const later = (page, script) => waitActive(1000).then(() => page.evaluate(script));

test("an element", async ({ page }) => {
  // What is drawn is said, a shadow root's and what is given to its slot, and not what is hidden or is no text of the page.
  await page.setContent(`<style>p { margin: 0 }</style><p>a light word<p hidden>a hidden word<p style="visibility: hidden">an unseen word
    <div><template shadowrootmode=open><b>a drawn word</b> <slot>a word in its place</slot></template><i>a given word</i></div>`);
  await page.evaluate(`{
    const [div, template] = [document.querySelector("div"), document.querySelector("template")];
    if (template) div.attachShadow({ mode: "open" }).append(template.content), template.remove();
  }`);
  const came = page.getByRole("heading", { name: "Come" }).waitFor();
  await later(page, `document.body.insertAdjacentHTML("beforeend", "<h1>Come</h1>")`);
  await came;
});
test("two at once", async ({ page }) => {
  await page.setContent("");
  const both = Promise.all([page.waitForEvent("popup"), page.waitForFunction(() => window.came)]);
  await later(page, "window.came = 1; window.open('about:blank')");
  await both;
});
test("a poll", async ({ page }) => {
  const release = later(page, "window.came = 1");
  const looks = async () => page.evaluate("window.came");
  while (!(await looks())) await sleep(50);
  await release;
});
test("a poll beside an event told of before it", async ({ page }) => {
  const popup = page.waitForEvent("popup");
  // Wait past `waiting` (0.5 s) of active time without page.waitForTimeout, which is itself a Playwright call past 0.5 s.
  await waitActive(1000);
  const release = later(page, "window.came = 1; window.open('about:blank')");
  while (!(await page.evaluate("window.came"))) await sleep(50);
  await release;
  await popup;
});
test("a page that does not answer", async ({ page, base }) => {
  await page.route("**/slow?*", async (route) => {
    await waitActive(3500); // active time, past waiting (0.5 s) and the 2 s its page is given to say its text, which it does not while it goes to another
    await route.fulfill({ body: "slow" });
  });
  await page.goto(`${base}slow?token=hidden`);
});
test("a long page, and another", async ({ page, context }) => {
  await (await context.newPage()).setContent("the other");
  await page.setContent(`The start of it. ${"word ".repeat(500)} The end of it.`);
  const came = page.waitForFunction("window.came");
  await later(page, "window.came = 1");
  await came;
});
test("a quick one", ({ page }) => page.locator("p").waitFor());

// Alone, as stall() sends SIGSTOP to the whole stand-in process.
const stalled = group("stalled", { why: "a short call or pause stretched past waiting by a stall", alone: true, each: true, limit: 20, open: (page, base) => page.goto(base) });

stalled("a short call", async ({ page, base }) => {
  await page.route("**/stalled", async (route) => {
    await stall(900); // past `waiting` (0.5 s), while the navigation stays under 0.5 s active and past sightings()
    await sleep(300);
    await route.fulfill({ body: "<p>ok" });
  });
  await page.goto(`${base}stalled`);
});

stalled("a pause between calls", async ({ page }) => {
  await page.evaluate("1");
  await stall(900); // past `waiting` (0.5 s) with nothing pending, while active time stays under 0.5 s and past sightings()
  await sleep(300);
});

stalled("a wait after a stall", async ({ page }) => {
  await stall(2000); // past the 1 s wait that follows, so subtracting the part's whole stall time would hide it
  const came = page.waitForFunction("window.came");
  await later(page, "window.came = 1");
  await came;
});
