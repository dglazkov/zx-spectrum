import { group } from "../../../chrome/harness.ts";

const test = group("calls", { each: true, why: "the page's script says a wrong call in the console" });

test("a name of the list", ({ page }) => page.evaluate(() => window.nerdUsage.hit("thing.made")));
test("a name misspelt", ({ page }) => page.evaluate(() => window.nerdUsage.hit("thing.maid")));
