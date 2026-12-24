// A product's runner in little, for usage.test.mts: a suite whose one page calls a probe by a name usage.json doesn't
// have, run by the part chrome's harness, which must fail it. USAGE_BASE is where the page is served.
import { run } from "../../chrome/harness.ts";

await run({ root: new URL("..", import.meta.url), tests: new URL(".", import.meta.url) });
