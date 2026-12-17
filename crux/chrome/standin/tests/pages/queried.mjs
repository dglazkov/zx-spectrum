// Addresses with a token in their query, which no failure quotes (crux#634): one a page asks of another server that no
// recording answers, and one a page writes to its console.
import { group } from "../../../harness.ts";

const asked = "https://unrecorded.example/data.json?access_token=PROBE-TOKEN#PROBE-FRAGMENT";
const test = group("queried", { why: "what a failure quotes of an address" });
test("asks another server with a token", ({ page }) => page.evaluate(`fetch(${JSON.stringify(asked)}).then(() => "answered", () => "refused")`));
test("writes an address with a token", ({ page }) => page.evaluate(`console.error("could not read '${asked}', nor https://elsewhere.example/signed?X-Goog-Signature=PROBE-TOKEN")`));
