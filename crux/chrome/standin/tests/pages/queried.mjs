// Addresses with a secret in them, which no failure quotes (crux#634, crux#663): one a page asks of another server that
// no recording answers, one a page writes to its console, one Playwright quotes whole as a navigation fails, a socket
// Chrome says it could not open, a password in an address, and an address in upper case, in a blob: or a relative one.
import { group } from "../../../harness.ts";

const asked = "https://unrecorded.example/data.json?access_token=PROBE-TOKEN#PROBE-FRAGMENT";
const test = group("queried", { why: "what a failure quotes of an address" });
test("asks another server with a token", ({ page }) => page.evaluate(`fetch(${JSON.stringify(asked)}).then(() => "answered", () => "refused")`));
test("writes an address with a token", ({ page }) => page.evaluate(`console.error("could not read '${asked}', nor https://elsewhere.example/signed?X-Goog-Signature=PROBE-TOKEN")`));
// Refused at once, by the recordings and by Chrome (port 9 is unsafe to it), with no server to ask; Playwright quotes the
// address whole, in its failure and its "navigating to" line.
test("goes to an address with a token", ({ page }) => page.goto("http://127.0.0.1:9/x?access_token=PROBE-TOKEN#PROBE-FRAGMENT"));
// Nothing listens on port 2, so the socket fails at once, and Chrome writes its whole address to the console.
test("opens a socket with a token", ({ page }) =>
  page.evaluate(`new Promise((done) => { const ws = new WebSocket("wss://127.0.0.1:2/ws/x?access_token=auth_tokens%2FPROBE-GRANT"); ws.onclose = () => done("closed"); })`));
test("fetches an address with a password", ({ page }) => page.evaluate(`fetch("https://user:PROBE-PASSWORD@elsewhere.example/x")`));
test("writes addresses in other spellings", ({ page }) =>
  page.evaluate(`console.error("HTTPS://ELSEWHERE.EXAMPLE/upper?sig=PROBE-UPPER, blob:https://elsewhere.example/b0b#PROBE-BLOB, GET /api/data?token=PROBE-RELATIVE 403")`));
