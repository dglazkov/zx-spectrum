// Each kind of wait on a page, none of which ever ends: what the part's limit says it waited for.
import { group } from "../../../harness.ts";

const test = group("hung", { why: "a wait on a page that never ends", each: true });
test("a selector", ({ page }) => page.waitForSelector("#never"));
test("a locator's wait", ({ page }) => page.locator("#never").waitFor());
test("a click", ({ page }) => page.click("#never"));
test("a fill", ({ page }) => page.locator("#never").fill("x"));
test("a function", ({ page }) => page.waitForFunction("window.never"));
test("a url", ({ page }) => page.waitForURL("**/never"));
test("an event", ({ page }) => page.waitForEvent("popup"));
test("a request", ({ page }) => page.waitForRequest("**/never"));
test("a response", ({ page }) => page.waitForResponse("**/never"));
test("a navigation", ({ page, base }) => page.goto(`${base}never`, { waitUntil: "commit" }));
test("a load", async ({ page, base }) => {
  await page.goto(`${base}loading`, { waitUntil: "commit" });
  await page.waitForLoadState("load");
});
test("a context's event", ({ context }) => context.waitForEvent("page"));
test("a script", ({ page }) => page.evaluate("new Promise(() => undefined)"));
// A part whose limit's wait fails as its page closes, and whose own failure is another's: what it asks of the closed page
// in a finally, a catch's words, or none, and one that waits on two at once (crux#371).
test("a click, then a finally that asks the page", async ({ page }) => {
  await page.evaluate("1"); // a call that has ended is not named
  try {
    await page.locator("#never").click();
  } finally {
    await page.mouse.move(0, 0);
  }
});
test("a click, then words of its own", async ({ page }) => {
  await page.click("#never").catch(() => {
    throw new Error("there is no button");
  });
});
test("a click, then nothing", ({ page }) => page.click("#never").catch(() => undefined));
test("an event and a click, then a finally that asks the page", async ({ page }) => {
  const popup = page.waitForEvent("popup");
  popup.catch(() => undefined);
  try {
    await page.click("#never");
    await popup;
  } finally {
    await page.mouse.move(0, 0);
  }
});
test("an event and a click", async ({ page }) => {
  const popup = page.waitForEvent("popup");
  popup.catch(() => undefined);
  await page.locator("#never").click();
});
// Between a poll's looks no call is pending: the look that fails as its page closes is named, not the finally's.
test("a poll, then a finally that asks the page", async ({ page }) => {
  try {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (await page.evaluate("window.never")) break;
    }
  } finally {
    await page.mouse.move(0, 0);
  }
});
// A wait begun as the page opened, which is no call of the part's.
const begun = new WeakMap();
const opening = group("opened", {
  why: "a wait on a page that never ends",
  open: async (page, base) => {
    await page.goto(base);
    begun.set(page, page.locator("#never").waitFor());
    begun.get(page).catch(() => undefined);
  },
});
opening("a wait begun as it opened", ({ page }) => begun.get(page));
// A part that does not end as its page closes says so (crux#226), with the wait its limit ended, or that it is not known.
test("a wait, and after it one that never ends", async ({ page }) => {
  try {
    await page.waitForFunction("window.never");
  } finally {
    await new Promise(() => undefined);
  }
});
test("a wait on no page, that never ends", () => new Promise(() => undefined));
