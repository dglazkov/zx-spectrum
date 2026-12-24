// What a page posts to /nerd/event by code of its own fails the part it came in (crux#768), whoever answers it; what the
// part usage posts, page speed's, and what a part means do not. Each part waits for its post's answer, by when it is heard.
import { group } from "../../../harness.ts";

const post = (page, body, query = "") =>
  page.evaluate(([to, body]) => fetch(to, { method: "POST", keepalive: true, body }).then((r) => r.status), [`/nerd/event${query}`, typeof body === "string" ? body : JSON.stringify(body)]);
const made = { nerd: "event", name: "song.made", kind: "PROBE-KIND", ms: 4 };

const test = group("posts", { why: "what a page posts of its use" });
test("a server answers its own", ({ page }) => post(page, made));
test("a stand-in answers its own", async ({ page }) => {
  await page.route("**/nerd/event", (route) => route.fulfill({ status: 204 }));
  try {
    if ((await post(page, made)) !== 204) throw new Error("the stand-in did not answer");
  } finally {
    await page.unroute("**/nerd/event");
  }
});
test("a visit of no visit's shape", ({ page }) => post(page, made, "?visit=mine"));
test("its own among page speed's", ({ page }) => post(page, [{ name: "load.fcp", ms: 9 }, { name: "song.kept" }, { name: "song.made" }]));
test("a blob", ({ page }) => page.evaluate(() => fetch("/nerd/event", { method: "POST", body: new Blob(['{"name":"song.made"}']) }).then((r) => r.status)));
test("a popup's own", async ({ page, context, base }) => {
  const opened = context.waitForEvent("page");
  await page.evaluate((to) => void window.open(to), base);
  const popup = await opened;
  await popup.waitForLoadState();
  await post(popup, made);
  await popup.close();
});
test("the part usage's", ({ page }) => post(page, [made], "?visit=0123456789abcdef&browser=1"));
test("page speed's", ({ page }) => post(page, [{ name: "load.ttfb", kind: "home.desktop", ms: 3 }, { name: "load.cls", kind: "home.desktop", n: 0 }]));
test("its own, and meant", { reports: [/posted song\.made/] }, ({ page }) => post(page, made));
test("its own, and another meant", { reports: [/posted song\.kept/] }, ({ page }) => post(page, made));
test("what is no post, and other paths'", ({ page }) =>
  page.evaluate(async (body) => {
    await fetch("/nerd/event");
    for (const path of ["/nerd/feedback", "/nerd/event/more", "/api/nerd/event"]) await fetch(path, { method: "POST", body });
  }, JSON.stringify(made)));
