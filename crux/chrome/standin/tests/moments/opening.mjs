// Judgments of real time made as a page opens (crux#747), each way one ends, beside a stall made on purpose.
import { group, Inconclusive, inTime } from "../../../harness.ts";
import { stall } from "../../serve.mjs";

const opening = (name, also) => group(name, { why: "a machine that stops as a page opens", ...also });
const longAgo = () => ({ at: performance.timeOrigin + performance.now() - 3_600_000, ms: 90 });
const late = async () => {
  await stall(100);
  inTime(false, "storage opened late");
};
const writes = (page) => page.evaluate(() => console.error("written as it opened"));

const opens = opening("opens late", { open: late });
opens("one", () => undefined);
opens("another", () => undefined);

opening("starts late", { start: late })("one", () => undefined);

// Whichever goes first has its page, and fails on it: the page after it is the one that opens late.
let opened = 0;
const again = opening("opens late again", { open: () => (opened++ ? late() : undefined) });
for (const title of ["one", "another", "a third"]) {
  again(title, () => {
    throw new Error("a part that failed");
  });
}

opening("knows as it opens", {
  open: () => {
    throw new Inconclusive("another process had the disk");
  },
})("one", () => undefined);

// An error the page wrote fails it, however long the machine stalled, unless the part means it.
const wrote = { open: (page) => writes(page).then(late) };
opening("opens late and writes", wrote)("one", () => undefined);
opening("opens late and writes what is meant", wrote)("one", { reports: [/written as it opened/] }, () => undefined);

// What no stall excuses.
opening("late where the machine kept nothing", {
  open: async () => {
    await stall(100);
    inTime(false, "storage opened late", [longAgo()]);
  },
})("one", () => undefined);

opening("breaks beside a stall", {
  open: async () => {
    await stall(100);
    throw new Error("this is the code's");
  },
})("one", () => undefined);
