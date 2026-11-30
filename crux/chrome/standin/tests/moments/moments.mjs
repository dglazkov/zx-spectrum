// Judgments of real time that say when they were late, beside a stall made on purpose.
import { delayed, group, Inconclusive, inTime } from "../../../harness.ts";
import { stall } from "../../serve.mjs";

const test = group("moments", { why: "a machine that stops" });
const now = () => performance.timeOrigin + performance.now();
/** A moment no stall of this run's can be near, whatever else stalls it. */
const longAgo = () => ({ at: now() - 3_600_000, ms: 90 });

/** A moment a stall of 300 ms made late, as the page's own clock says it. */
async function stalled(page) {
  await stall(300);
  return page.evaluate(() => ({ at: performance.timeOrigin + performance.now(), ms: 300 }));
}

test("late as the machine stalled", async ({ page }) => {
  inTime(false, "a late frame", [await stalled(page)]);
});
test("late where the machine kept nothing", async ({ page }) => {
  inTime(false, "two late frames", [await stalled(page), longAgo()]);
});
test("late at no moment it names", async ({ page }) => {
  await stalled(page);
  inTime(false, "no frames", []);
});
test("judges what the machine did not delay", async ({ page }) => {
  const late = [await stalled(page), longAgo()];
  const its = await delayed(late);
  if (its.length !== 1 || its[0] !== late[0]) throw new Error(`delayed: ${JSON.stringify(its)}`);
  return "1 late frame, the machine's";
});
test("knows it measured the machine", () => {
  throw new Inconclusive("another process had the GPU");
});
test("knows it measured the machine, and its page wrote an error", async ({ page }) => {
  await page.evaluate(() => console.error("written to the console"));
  throw new Inconclusive("another process had the GPU");
});
