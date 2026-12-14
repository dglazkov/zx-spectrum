import { group } from "../../../../harness.ts";

const why = "a stand-in's";
group("library", { covers: ["web/src/library/**"], why })("opens", () => undefined);
group("playback", { covers: ["web/src/playback/**"], why })("opens", () => undefined);
