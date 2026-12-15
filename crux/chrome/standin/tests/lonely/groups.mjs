// Four groups and one that goes alone, in a suite that runs one at a time: whatever the seed, the one alone runs first.
import { group } from "../../../harness.ts";

for (const name of ["north", "east", "south", "west"]) {
  const test = group(name, { why: "a stand-in's" });
  for (const title of ["first", "second"]) test(title, () => undefined);
}
const bench = group("bench", { why: "a stand-in's", alone: true });
for (const title of ["first", "second"]) bench(title, () => undefined);
