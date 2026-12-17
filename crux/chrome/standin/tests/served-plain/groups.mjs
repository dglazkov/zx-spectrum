// One group, whose part reads the address the plain serve gave.
import assert from "node:assert/strict";
import { group } from "../../../harness.ts";

const plain = group("plain", { covers: ["standin/tests/served-plain/groups.mjs"], why: "testing a serve that takes nothing" });
plain("is given its address", ({ base }) => assert.equal(base, "http://127.0.0.1:9/plain/"));
