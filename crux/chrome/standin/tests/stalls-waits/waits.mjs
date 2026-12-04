// Waits and hangs across stalls: separated from stalls so each runs in its own stand-in process concurrently.
import { setTimeout as sleep } from "node:timers/promises";
import { group } from "../../../harness.ts";
import { stall } from "../../serve.mjs";

const test = group("stalled", { why: "a machine that stops" });
test("waits through a stall", async ({ page }) => {
  await stall(100);
  await sleep(300); // the machine looked at: the part's waits are stretched
  const came = page.waitForFunction("window.came");
  await stall(3000);
  await page.evaluate("window.came = 1");
  await came;
});
test("begins a wait before the machine is looked at", async ({ page }) => {
  const came = page.waitForFunction("window.came");
  await sleep(100); // room for the wait to begin, and be told its timeout, ahead of the first look a part used to have
  await stall(3000);
  await page.evaluate("window.came = 1");
  await came;
});
test("hangs after a stall", async ({ page }) => {
  await stall(100);
  await sleep(300); // the machine looked at, as above
  await page.waitForSelector("#never");
});
