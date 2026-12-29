// A hang stretched to FURTHEST: separated from stalls so it runs concurrently with shorter stall cases.
import assert from "node:assert/strict";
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
test("keeps an explicit per-call timeout", async ({ page }) => {
  await assert.rejects(page.waitForSelector("#never", { timeout: 100 }), /Timeout 100ms exceeded/);
});

// With limit 0.25s, seconds * (FURTHEST + 1) is 2.75s: a 3.5s stall passes it while within() still awaits counted().
const past = group("past", { why: "a stall past seconds * (FURTHEST + 1)", limit: 0.25, neutral: () => ["neutral ran"] });
past("hangs past its stretched default timeout", async ({ page }) => {
  const never = page.waitForSelector("#never");
  await sleep(100); // room for the wait to begin
  await stall(3500);
  await never;
});
