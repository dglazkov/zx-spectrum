// Waits that go on past the suite's `waiting`, and then end: each is told of as it goes on, and passes (crux#775).
import { setTimeout as sleep } from "node:timers/promises";
import { group } from "../../../harness.ts";

const test = group("told", { why: "a wait on a page that goes on", each: true, limit: 20, open: (page, base) => page.goto(base) });

/** Has `script` run in the page 1.5 s from now, three times what is told of. */
const later = (page, script) => page.evaluate(`void setTimeout(() => { ${script} }, 1500)`);

test("an element", async ({ page }) => {
  // What is drawn is said, a shadow root's and what is given to its slot, and not what is hidden or is no text of the page.
  await page.setContent(`<style>p { margin: 0 }</style><p>a light word<p hidden>a hidden word<p style="visibility: hidden">an unseen word
    <div><template shadowrootmode=open><b>a drawn word</b> <slot>a word in its place</slot></template><i>a given word</i></div>`);
  await page.evaluate(`{
    const [div, template] = [document.querySelector("div"), document.querySelector("template")];
    if (template) div.attachShadow({ mode: "open" }).append(template.content), template.remove();
  }`);
  await later(page, `document.body.insertAdjacentHTML("beforeend", "<h1>Come</h1>")`);
  await page.getByRole("heading", { name: "Come" }).waitFor();
});
test("two at once", async ({ page }) => {
  await page.setContent("");
  await later(page, "window.came = 1; window.open('about:blank')");
  await Promise.all([page.waitForEvent("popup"), page.waitForFunction(() => window.came)]);
});
test("a poll", async ({ page }) => {
  await later(page, "window.came = 1");
  const looks = async () => page.evaluate("window.came");
  while (!(await looks())) await sleep(50);
});
test("a poll beside an event told of before it", async ({ page }) => {
  const popup = page.waitForEvent("popup");
  await page.waitForTimeout(800);
  await later(page, "window.came = 1; window.open('about:blank')");
  while (!(await page.evaluate("window.came"))) await sleep(50);
  await popup;
});
test("a page that does not answer", async ({ page, base }) => {
  await page.route("**/slow?*", async (route) => {
    await sleep(3500); // past the 2 s its page is given to say its text, which it does not while it goes to another
    await route.fulfill({ body: "slow" });
  });
  await page.goto(`${base}slow?token=hidden`);
});
test("a long page, and another", async ({ page, context }) => {
  await (await context.newPage()).setContent("the other");
  await page.setContent(`The start of it. ${"word ".repeat(500)} The end of it.`);
  await later(page, "window.came = 1");
  await page.waitForFunction("window.came");
});
test("a quick one", ({ page }) => page.locator("p").waitFor());
