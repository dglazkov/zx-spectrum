// What a page says on a tab fails the part it came in, as on a page of its own, and the rest of what a part is held to.
import { hide } from "../../../launch.ts";
import { group } from "../../../harness.ts";

const test = group("tabs", { why: "a tab as a reader's is hidden" });
test("throws in its page", async ({ page, base }) => void (await page.goto(`${base}throws`)));
test("writes a console error", async ({ page, base }) => void (await page.goto(`${base}writes`)));
test("makes its page throw on purpose", { reports: [/thrown in the page/] }, async ({ page, base }) => void (await page.goto(`${base}throws`)));
test("opens a popup that throws, and leaves it", async ({ context, page, base }) => {
  await page.goto(`${base}popup`);
  const opened = context.waitForEvent("page");
  await page.click("#open");
  await (await opened).waitForLoadState();
});
test("is hidden, and leaves the tab over it", async ({ page }) => {
  await hide(page);
  if ((await page.evaluate("document.visibilityState")) !== "hidden") throw new Error("it was not hidden");
});
test("posts an event of its own as it is hidden", async ({ page, context }) => {
  await page.evaluate(() => document.addEventListener("visibilitychange", () => navigator.sendBeacon("/nerd/event", '{"name":"song.left"}')));
  const posted = context.waitForEvent("request");
  await hide(page);
  await posted;
});
test("waits for what never comes", { limit: 0.5 }, ({ page }) => page.waitForSelector("#never"));
test("never ends", { limit: 0.5 }, () => new Promise(() => undefined));
test("leaves a route on its context", async ({ context }) => {
  await context.route("**/routed", (route) => route.fulfill({ body: "left", contentType: "text/html" }));
});
test("meets no route left", async ({ page, base }) => {
  await page.goto(`${base}routed`);
  if ((await page.textContent("body")).includes("left")) throw new Error("the route of the part before answered it");
});

// One at a time: each stays until the machine has had turns enough for a tab beside it to show, with no clock in it.
const running = [];
const turns = group("one at a time", { why: "tabs share a window", each: true });
for (const name of ["a", "b", "c", "d", "e"]) {
  turns(`tab ${name}`, async ({ context, page }) => {
    running.push(name);
    for (let i = 0; i < 20; i++) await page.evaluate("0");
    if (running.length !== 1) throw new Error(`beside it: ${running}`);
    if (context.pages().length !== 1) throw new Error(`${context.pages().length} tabs`);
    if ((await page.evaluate("document.visibilityState")) !== "visible") throw new Error("it was not shown");
    running.pop();
  });
}

// A tab beside a group on a page of its own, in the suite that says `tab`: each holds until the other has begun, so that
// neither can have gone before the other, with no clock in it.
const met = {};
const begun = (name) => (met[name] ??= Promise.withResolvers());

group("beside", { why: "a tab takes one of the four side by side" })("meets a group not on a tab", async () => {
  begun("tab").resolve();
  await begun("page").promise;
});

// The suite's two side by side are that tab's lane and one other, so these two are never beside each other.
let free = 0;
async function alone(page) {
  free++;
  for (let i = 0; i < 20; i++) await page.evaluate("0");
  if (free !== 1) throw new Error("more beside it than the suite's two");
  free--;
}
const notOne = group("not a tab", { why: "a group may say otherwise", tab: false });
notOne("is on a page of its own", async ({ context, browser, page }) => {
  begun("page").resolve();
  await begun("tab").promise;
  if (context === browser.contexts()[0]) throw new Error("it was on a tab");
  if (context.pages().length !== 1) throw new Error("not a page of its own");
  await alone(page);
});
group("nor this", { why: "a group may say otherwise", tab: false })("takes the other's turn", ({ page }) => alone(page));

group("reader", { why: "only Chrome says what it says of itself" })("a reader's says no webdriver", async ({ page }) => {
  if ((await page.evaluate(() => navigator.webdriver)) !== false) throw new Error("navigator.webdriver was not false");
});

const asks = (url) => `fetch(${JSON.stringify(url)}).then((r) => r.text(), (e) => "refused")`;
const answers = group("answers", { why: "what a tab asks of other servers", tab: true, each: true });
answers("answers from recordings", async ({ page, context, browser }) => {
  if (context !== browser.contexts()[0]) throw new Error("it was not on a tab");
  if ((await page.evaluate(asks("https://api.example/first"))) !== "the first") throw new Error("not from the recording");
});
answers("asks what none answers", ({ page }) => page.evaluate(asks("https://unrecorded.example/x")));

// Shared reader tabs clear cookies and origin storage between parts, for both the suite's base and other open tabs'
// http(s) origins. Both parts check empty first and then write, so whichever order the seed picks, the second checks.
const readStorage = async (page) =>
  page.evaluate(async () => ({
    cookie: document.cookie,
    localStorage: localStorage.getItem("k"),
    indexedDB: (await indexedDB.databases()).map((db) => db.name),
  }));
const writeStorage = async (page) =>
  page.evaluate(async () => {
    document.cookie = "k=left; path=/; max-age=3600";
    localStorage.setItem("k", "left");
    await new Promise((resolve, reject) => {
      const req = indexedDB.open("crux-tab-test", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put("left", "k");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });

const COOKIE_ONLY = "https://cookie-only.example/";
const storage = group("storage", { why: "cookies and origin storage do not carry between tabs" });
for (const title of ["first tab sees none and writes", "second tab sees none and writes"]) {
  storage(title, async ({ page, context }) => {
    const found = await readStorage(page);
    const cookieOnly = await context.cookies([COOKIE_ONLY]);
    const other = await context.newPage();
    await other.goto("https://api.example/first");
    const otherLocal = await other.evaluate(() => localStorage.getItem("other"));
    const leaked = [];
    if (found.cookie) leaked.push(`cookie=${found.cookie}`);
    if (found.localStorage !== null) leaked.push(`localStorage=${found.localStorage}`);
    if (found.indexedDB.length) leaked.push(`indexedDB=${found.indexedDB.join(",")}`);
    if (cookieOnly.length) leaked.push(`cookieOnly=${cookieOnly.map((c) => `${c.name}=${c.value}`).join(",")}`);
    if (otherLocal !== null) leaked.push(`other.localStorage=${otherLocal}`);
    if (leaked.length) throw new Error(`the part before left ${leaked.join(", ")}`);
    await writeStorage(page);
    await context.addCookies([{ name: "k", value: "left", url: COOKIE_ONLY, expires: Math.floor(Date.now() / 1000) + 3600 }]);
    await other.evaluate(() => localStorage.setItem("other", "left"));
  });
}

// Reader tabs default to 1280x800 alone, while a parallel 360x800 non-tab context is open, and after it closes,
// while hide() still hides the tab. Both parts are symmetric so whichever runs first opens solo (780x493 before the
// fix) and closes its tab while the phone context is open (shrinking Chrome's window to 500x798 for the next tab).
const readViewport = (page) => page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
const viewport = group("viewport", { why: "reader tabs default to 1280x800 beside and after a 360x800 context", tab: true, each: true });
for (const title of ["first tab opens at 1280x800", "second tab opens at 1280x800"]) {
  viewport(title, async ({ page, context, browser }) => {
    const initial = await readViewport(page);
    const phone = await browser.newContext({ viewport: { width: 360, height: 800 } });
    try {
      const phonePage = await phone.newPage();
      const phoneSize = await readViewport(phonePage);
      if (phoneSize.width !== 360 || phoneSize.height !== 800) throw new Error(`phone context opened at ${phoneSize.width}x${phoneSize.height}`);
      const still = await readViewport(page);
      const over = await hide(page);
      try {
        if ((await page.evaluate("document.visibilityState")) !== "hidden") throw new Error("tab was not hidden");
        const phoneAfter = await readViewport(phonePage);
        if (phoneAfter.width !== 360 || phoneAfter.height !== 800) throw new Error(`phone context changed to ${phoneAfter.width}x${phoneAfter.height}`);
      } finally {
        await over.close();
      }
      // Close the reader tab and open a blank one beside the 360x800 context so Chrome saves 500x798 window bounds
      // for the next unit's fresh() tab even after phone closes.
      await page.close();
      await (await context.newPage()).close();
      const wrong = [];
      if (initial.width !== 1280 || initial.height !== 800) wrong.push(`opened at ${initial.width}x${initial.height}`);
      if (still.width !== 1280 || still.height !== 800) wrong.push(`tab changed to ${still.width}x${still.height} beside phone context`);
      if (wrong.length) throw new Error(wrong.join("; "));
    } finally {
      await phone.close();
    }
  });
}
