// A hang stretched to FURTHEST: separated from stalls so it runs concurrently with shorter stall cases.
import { setTimeout as sleep } from "node:timers/promises";
import { group } from "../../../harness.ts";
import { stall } from "../../serve.mjs";

const test = group("stalled", { why: "a machine that stops" });
test("hangs through a long stall", async ({ page }) => {
  const never = page.waitForSelector("#never");
  await sleep(100); // room for the wait to begin
  await stall(8000); // its limit stretched to the end of its reach, and no wait to end ahead of that
  await never;
});
