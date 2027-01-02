// A stall made on purpose: a judgment of real time it spoiled, and a part it only slowed, past its limit.
import { group, inTime } from "../../../harness.ts";
import { sightings } from "../../../time.ts";
import { stall, stallEnding } from "../../serve.mjs";

const test = group("stalled", { why: "a machine that stops" });
test("judges real time", async () => {
  await stall(300);
  const slept = (await sightings()).filter((s) => s.by === "oversleep").reduce((sum, s) => sum + s.ms, 0);
  if (slept < 30) throw new Error(`expected oversleep spans, got ${slept} ms`);
  inTime(false, "the ticks came late");
});
test("is only slowed", async ({ page }) => {
  await stall(1500);
  await page.evaluate("0");
});
test("is kept past three times its limit", async ({ page }) => {
  await stall(4000);
  await page.evaluate("0");
});
for (const turn of ["first", "second", "third", "fourth"]) {
  test(`judges real time as a stall ends, the ${turn} time`, async () => {
    await stallEnding(100);
    inTime(false, "the ticks came late");
  });
}
