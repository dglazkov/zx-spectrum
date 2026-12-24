// Waits that never end, on pages of a Chrome the suite starts itself (crux#776): of a page it hands to the harness, and of
// one it keeps to itself.
import { current, group } from "../../../harness.ts";
import { chrome } from "./suite.mjs";

async function pageOf(base) {
  const browser = chrome();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base);
  return { browser, context, page };
}
/** An opening that hands the harness the page. */
const handed = async (_, base) => void Object.assign(current(), await pageOf(base));
const why = "a wait on a page of the suite's own Chrome";

const given = group("given", { why, each: true, open: handed });
given("a locator", ({ page }) => page.locator("#never").waitFor());
given("a function", ({ page }) => page.waitForFunction("window.never"));
given("a response", ({ page }) => page.waitForResponse("**/never"));
given("a poll", async ({ page }) => {
  while (!(await page.evaluate("window.never"))) await new Promise((resolve) => setTimeout(resolve, 150));
});
given("a wait told of", { limit: 20 }, async ({ page }) => {
  await page.evaluate("void setTimeout(() => { window.came = 1 }, 1500)");
  await page.waitForFunction("window.came");
});

// A page the suite may keep for its next part, as a pool does: the harness closes it where a limit ends a part alone.
let its;
group("kept", {
  why,
  open: async (_, base) => {
    await handed(_, base);
    its = current().page;
  },
  close: () => {
    if (its.isClosed()) throw new Error("the harness closed a page that nothing was stuck on");
  },
})("ends", ({ page }) => page.locator("p").waitFor());

group("opened", {
  why,
  open: async (_, base) => {
    await handed(_, base);
    await current().page.locator("#never").waitFor();
  },
})("opens", () => undefined);

const alone = group("not given", { why, each: true });
const page = async (base) => (await pageOf(base)).page;
alone("a locator", { limit: 2 }, async ({ base }) => (await page(base)).getByText("never").waitFor());
alone("a poll", { limit: 2 }, async ({ base }) => {
  const its = await page(base);
  while (!(await its.evaluate("window.never"))) await new Promise((resolve) => setTimeout(resolve, 150));
});
alone("a wait of no page's", () => new Promise(() => undefined));
