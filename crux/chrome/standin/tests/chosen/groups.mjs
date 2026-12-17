// Two groups, the second of two parts, so that words or a change choose a group alone, or one of its parts.
import { group } from "../../../harness.ts";

const first = group("first", { covers: ["standin/tests/chosen/first.mjs"], why: "testing what serve is given" });
first("passes", () => undefined);

const second = group("second", { covers: ["standin/tests/chosen/second.mjs"], why: "testing what serve is given" });
second("passes", () => undefined);
second("passes again", () => undefined);
