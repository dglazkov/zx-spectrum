// touches.mts (crux#227): how a module splits into blocks, what a change between two of its texts touched, which of the
// harness's cases that runs, and what `granular` holds the test to, each on small modules of its own. The part's own
// files, as they are, are judged by harness.test.mts, which fails a run where they are not granular.
//
// node_modules/.bin/tsx --test touches.test.mts    (as `nerd test chrome` runs it)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { suite, test as one, type TestContext } from "node:test";
import { blocks, changedLines, claimsOf, code, fileRuns, granular, harnessRuns, imported, names, type Of, partFiles, type Shared, skipFor, told, toldFrom, touched } from "./touches.mts";

// Each case is skipped where what changed touches nothing this file tests.
const skip = skipFor("touches.test.mts");
const cases: [string, (t: TestContext) => void | Promise<void>][] = [];
const test = (name: string, fn: (t: TestContext) => void | Promise<void>) => void cases.push([name, fn]);

// A harness.ts of four declarations and a type, and a harness.test.mts of three cases and two helpers, one by way of the other.
const HARNESS = `// The header.
// Of two lines.

import { a } from "./a.ts";
import { b } from "./b.ts";

/** One. */
export function one() {
  return a;
}

type Shape = { x: number };

export const two = () => b;

// Three's comment.
function three() {
  return 3;
}

export async function run() {
  one();
}
`;
const TESTS = `import assert from "node:assert/strict";
import { one, two, three } from "./harness.ts";

const runs = () => 1;
const wrapped = () => runs();

test("the first", ["standin/tests/waits"], async () => {
  assert.equal(one(), 1);
});

test("the second's \\"name\\"", ["three"], async () => {
  wrapped();
});

test('the third', [], async () => {
  two();
});

describe("side by side", () => {});
`;
const files: Record<string, string> = { "harness.ts": HARNESS, "harness.test.mts": TESTS };
const text = (file: string) => files[file];
const cases3 = [
  { name: "the first", claims: ["standin/tests/waits"] },
  { name: 'the second\'s "name"', claims: ["three"] },
  { name: "the third", claims: [] },
];
const none: Shared = { files: [], declarations: [], helpers: [] };
/** A change to one file of the two, `was` to `now`, and what it runs of the three. */
const runs = (file: string, was: string | null, now: string | null, shared = none) =>
  harnessRuns(cases3, shared, [file], { was: (f) => (f === file ? was : files[f]), now: (f) => (f === file ? now : files[f]) }, text);
const ran = (r: { run: Set<string> }) => [...r.run].sort();

test("blocks: a declaration with the comments above it, a header with the first import, and what each is", () => {
  const found = blocks(HARNESS).map((b) => [b.kind, b.name, b.from]);
  assert.deepEqual(found, [
    ["import", "", 0],
    ["import", "", 4],
    ["named", "one", 6],
    ["type", "Shape", 11],
    ["named", "two", 13],
    ["named", "three", 15],
    ["named", "run", 20],
  ]);
  assert.deepEqual(
    blocks(TESTS).filter((b) => b.kind === "case").map((b) => b.name),
    ["the first", 'the second\'s "name"', "the third"],
    "a case's name, as node:test is given it",
  );
  assert.equal(blocks(TESTS).at(-1)!.kind, "other");
  assert.deepEqual(blocks("const a = 1;\n// left at the end\n").map((b) => b.kind), ["named", "comment"]);
});

test("blocks: a template's text starts none, whatever its lines start with, and what is after it does (crux#829)", () => {
  const style = "const STYLE = `\n.a { color: red; }\n// Not a comment.\nconst b = ${\nnested(`\nfunction c`)} \\\nlet d\n`;";
  assert.deepEqual(blocks(`const a = 1;\n${style}\n// E's.\nconst e = 2;\ndeclare global {\n  interface Window {}\n}\nf();`).map((b) => [b.kind, b.name, b.from, b.to]), [
    ["named", "a", 0, 0], ["named", "STYLE", 1, 4], ["other", "", 5, 8], ["named", "e", 9, 10], ["type", "", 11, 13], ["other", "", 14, 14],
  ]);
});

// A script served as it is written: a header, a line to leave by, a template whose text is not code, and what listens.
const SCRIPT = `// The header.
//
// Of a script.
(() => {
  if (window.done) return;

  // A's.
  const a = 1;
  const STYLE = \`
  .a { color: red; }
const no = 1;
  \`;
  const b = () => {
    const inner = a;
    return inner;
  };
  addEventListener("click", b);
})();
`;

test("blocks: a script that is one function called at once is read by what is in it, each at its own lines (crux#830)", () => {
  const read = (text: string) => blocks(text).map((b) => [b.kind, b.name, b.from, b.to]);
  assert.deepEqual(read(SCRIPT), [
    ["comment", "", 0, 3], ["other", "", 4, 5], ["named", "a", 6, 7], ["named", "STYLE", 8, 11], ["named", "b", 12, 15], ["other", "", 16, 18],
  ]);
  assert.deepEqual(read("(() => {\n  const a = 1;\n})();"), [["comment", "", 0, 0], ["named", "a", 1, 2]], "with no header");
  // With code outside the function, or called otherwise, it is a module like any other.
  for (const text of [`${SCRIPT}f();\n`, `f();\n${SCRIPT}`, SCRIPT.replace("(() =>", "(async () =>"), SCRIPT.replace("})();", "})(1);")]) {
    assert.ok(!blocks(text).some((b) => b.kind === "named"), text);
  }
});

test("touched: in a script that is one function, what a change to it is in, and all where it is no longer one (crux#830)", () => {
  const change = (from: string, to: string) => {
    assert.ok(SCRIPT.includes(from));
    const { named, all } = touched(SCRIPT, SCRIPT.replace(from, to));
    return all ? "all" : [...named].join();
  };
  assert.equal(change("inner;", "inner + 1;"), "b");
  assert.equal(change("red", "blue"), "STYLE");
  assert.equal(change("// A's.", "// A's own."), "a");
  assert.equal(change("  const b =", "  const c = 2;\n  const b ="), "c", "a new one");
  assert.equal(change("// Of a script.", "// Of this script."), "", "a comment before it stands for nothing");
  assert.equal(change("window.done", "window.did"), "all");
  assert.equal(change('"click"', '"press"'), "all");
  assert.equal(change("(() =>", "(async () =>"), "all");
  assert.equal(change("})();", "})(1);"), "all");
});

test("changedLines: what is in no run the two share, on either side", () => {
  assert.deepEqual(changedLines("a\nb\nc", "a\nb\nc"), { was: new Set(), now: new Set() });
  assert.deepEqual(changedLines("a\nb\nc", "a\nx\nb\nc"), { was: new Set(), now: new Set([1]) }, "a line put in");
  assert.deepEqual(changedLines("a\nb\nc", "a\nc"), { was: new Set([1]), now: new Set() }, "a line taken out");
  assert.deepEqual(changedLines("a\nb\nc\nd\ne", "a\nB\nc\nD\ne"), { was: new Set([1, 3]), now: new Set([1, 3]) }, "two apart");
});

test("imported and names: the names a module binds, and a name in code, not in a string, a comment or as a property", () => {
  assert.deepEqual([...imported(`import x, { a, b as c, type T } from "./m.ts";\nimport type { U } from "u";\nimport * as ns from "n";`)].sort(), ["T", "U", "a", "c", "ns", "x"]);
  assert.equal(names("f(stand);", "stand"), true);
  assert.equal(names(`f("stand"); // stand`, "stand"), false);
  assert.equal(names("x.stand();", "stand"), false);
  assert.equal(names("standing();", "stand"), false);
});

test("touched: the cases, declarations and imports a change is in, and what runs all", () => {
  const one = (was: string, now: string) => {
    const t = touched(was, now);
    return { cases: [...t.cases], named: [...t.named], imports: [...t.imports], all: t.all };
  };
  const nothing = { cases: [], named: [], imports: [], all: false };
  assert.deepEqual(one(HARNESS, HARNESS.replace("return 3", "return 4")), { ...nothing, named: ["three"] });
  assert.deepEqual(one(HARNESS, HARNESS.replace("// Three's comment.", "// Three's.")), { ...nothing, named: ["three"] }, "its comment is its own");
  assert.deepEqual(one(HARNESS, HARNESS.replace("// Of two lines.", "// Of three.")), nothing, "the header stands for nothing");
  assert.deepEqual(one(HARNESS, HARNESS.replace("x: number", "x: string")), nothing, "a type stands for nothing");
  assert.deepEqual(one(HARNESS, HARNESS.replace('import { a } from "./a.ts";', 'import { a, c } from "./a.ts";')), { ...nothing, imports: ["c"] });
  assert.deepEqual(one(HARNESS, HARNESS.replace('"./b.ts"', '"./c.ts"')).all, true, "the same names from elsewhere");
  assert.deepEqual(one(TESTS, TESTS.replace("assert.equal(one(), 1)", "assert.equal(one(), 2)")), { ...nothing, cases: ["the first"] });
  assert.deepEqual(one(TESTS, TESTS.replace('test("the first"', 'test("the first, renamed"')).cases.sort(), ["the first", "the first, renamed"]);
  assert.deepEqual(one(TESTS, TESTS.replace("() => {});", "() => { one(); });")).all, true, "what is neither");
  assert.equal(touched(null, HARNESS).all, true, "a file new");
  assert.equal(touched(HARNESS, null).all, true, "a file gone");
});

test("harnessRuns: a declaration runs the cases that claim it or name it, and nothing else", () => {
  assert.deepEqual(ran(runs("harness.ts", HARNESS, HARNESS.replace("return 3", "return 4"))), ['the second\'s "name"'], "claimed");
  assert.deepEqual(ran(runs("harness.ts", HARNESS, HARNESS.replace("return a;", "return a + 1;"))), ["the first"], "named in its code");
  assert.deepEqual(ran(runs("harness.ts", HARNESS, HARNESS.replace("x: number", "x: string"))), [], "a type");
  assert.deepEqual(ran(runs("harness.ts", HARNESS, HARNESS.replace('import { a } from "./a.ts";', 'import { a, c } from "./a.ts";').replace("return a;", "return c;"))), ["the first"]);
  const all = ["the first", 'the second\'s "name"', "the third"];
  assert.deepEqual(ran(runs("harness.ts", HARNESS, HARNESS.replace("  one();", "  one(); one();"))), [], "run, that no case claims");
  const shared = runs("harness.ts", HARNESS, HARNESS.replace("  one();", "  one(); one();"), { ...none, declarations: ["run"] });
  assert.deepEqual(ran(shared), all, "what they all share");
  assert.match(shared.because, /every case, for harness\.ts, whose run they all share/);
});

test("harnessRuns: a case runs itself, and a helper the cases that name it, by way of the helpers that name it", () => {
  assert.deepEqual(ran(runs("harness.test.mts", TESTS, TESTS.replace("assert.equal(one(), 1)", "assert.equal(one(), 2)"))), ["the first"]);
  assert.deepEqual(ran(runs("harness.test.mts", TESTS, TESTS.replace("const runs = () => 1;", "const runs = () => 2;"))), ['the second\'s "name"']);
  assert.deepEqual(ran(runs("harness.test.mts", TESTS, TESTS.replace("const runs = () => 1;", "const runs = () => 2;"), { ...none, helpers: ["runs"] })).length, 3, "shared");
  assert.deepEqual(ran(runs("harness.test.mts", TESTS, TESTS.replace("{ one, two, three }", "{ one, three }"))), ["the third"], "an import gone");
  assert.equal(ran(runs("harness.test.mts", TESTS, TESTS.replace("() => {});", "() => { one(); });"))).length, 3, "what is neither");
});

test("harnessRuns: a file by what claims it, and all for one shared, one no case claims, or one git cannot read", () => {
  const of = (changed: string[], read: Parameters<typeof harnessRuns>[3] = { was: text, now: text }, shared = none) => ran(harnessRuns(cases3, shared, changed, read, text));
  assert.deepEqual(of(["standin/tests/waits/hung.mjs"]), ["the first"]);
  assert.deepEqual(of(["launch.ts"]), [], "another file's");
  assert.deepEqual(of(["ready.sh", "standin/tests/waits/suite.mjs"]), ["the first"]);
  assert.equal(of(["package.json"]).length, 3, "what every test file shares");
  assert.equal(of(["standin/tests/waits/hung.mjs"], undefined, { ...none, files: ["standin/tests/waits"] }).length, 3, "what the cases share");
  assert.equal(of(["nobody.ts"]).length, 3, "no case's");
  assert.equal(of(["standin/tests/order/groups.mjs"]).length, 3, "a stand-in's no case claims");
  assert.equal(ran(harnessRuns(cases3, none, ["harness.ts"], undefined, text)).length, 3, "no NERD_BASE git reads");
  assert.equal(of([]).length, 3, "nothing changed");
});

test("fileRuns: a file claimed whole runs for what it claims, what all share and what no one claims", () => {
  assert.equal(fileRuns("launch.test.mts", []), true);
  assert.equal(fileRuns("launch.test.mts", ["launch.ts"]), true);
  assert.equal(fileRuns("launch.test.mts", ["dies.mts"]), true);
  assert.equal(fileRuns("launch.test.mts", ["package-lock.json"]), true);
  assert.equal(fileRuns("launch.test.mts", ["nobody.ts"]), true);
  assert.equal(fileRuns("launch.test.mts", ["harness.ts", "ready.sh", "standin/tests/waits/hung.mjs"]), false);
  assert.equal(fileRuns("report.test.mts", ["standin/reported/clean.test.mjs"]), true);
  assert.equal(fileRuns("launch.test.mts", ["standin/reported/clean.test.mjs"]), false, "a stand-in another file claims is not the harness's");
});

test("told: the part's files of what nerd gives, from its directory", () => {
  assert.deepEqual(told("ts/chrome/harness.ts\nts/chrome/standin/serve.mjs\nts/load/load.ts\n", "ts/chrome/"), ["harness.ts", "standin/serve.mjs"]);
  assert.deepEqual(told("", "ts/chrome/"), []);
});

test("toldFrom: every file nerd gives, by its path from a directory, one outside it too", () => {
  assert.deepEqual(toldFrom("", "ts/usage/usage.ts\nts/chrome/launch.ts\nCargo.lock\n", "ts/usage/"), ["usage.ts", "../chrome/launch.ts", "../../Cargo.lock"]);
  assert.deepEqual(toldFrom("", "", "ts/usage/"), []);
});

// Another part's test, as ts/usage's is (crux#780): b.test.mts, of b.ts, whose cases claim files outside its directory too.
test("an Of: another part's test file is narrowed and held as the harness's is, by what it says of itself", () => {
  const dir = mkdtempSync(join(tmpdir(), "of-"));
  try {
    const put: Record<string, string> = {
      "b/b.ts": "const x = 1;\n\nconst y = 2;\n",
      "b/b.test.mts": `test("one", ["x", "../a/a.ts"], () => {});\ntest("two", ["y"], () => {});\ntest("whole", ["b.ts"], () => {});\n`,
      "b/built.js": "",
      "a/a.ts": "",
    };
    for (const [file, text] of Object.entries(put)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    const of: Of = { dir: join(dir, "b"), tests: "b.test.mts", modules: ["b.ts"], others: ["GUIDE.md"], most: 0.4 };
    const all = [{ name: "one", claims: ["x", "../a/a.ts"] }, { name: "two", claims: ["y"] }, { name: "whole", claims: ["b.ts"] }];
    const shared = { ...none, files: ["built.js"] };
    const change = (file: string, now = "", cases = all) =>
      ran(harnessRuns(cases, shared, [file], { was: () => put[`b/${file}`] ?? null, now: () => now }, undefined, of));
    assert.deepEqual(change("b.ts", put["b/b.ts"].replace("1", "3")), ["one", "whole"], "a declaration, and the case that claims the module whole");
    assert.deepEqual(change("b.ts", `// Said.\n\n${put["b/b.ts"]}`), ["one", "whole"], "a comment is of the declaration below it");
    assert.deepEqual(change("../a/a.ts"), ["one"], "outside its directory");
    assert.deepEqual(change("GUIDE.md"), [], "another test's");
    assert.equal(change("built.js").length, 3, "shared");
    assert.equal(change("../a/new.ts").length, 3, "no case's");
    assert.equal(change("package.json").length, 3, "what the harness's files all share is not this one's");
    assert.deepEqual(granular(all, shared, ["b.ts", "b.test.mts", "built.js", "GUIDE.md", "../a/a.ts"], undefined, of), []);
    assert.deepEqual(granular(all, shared, ["../a/new.ts"], undefined, of), ["../a/new.ts is claimed by no case: claim it in the cases that test it"]);
    const wide = all.map((c) => ({ ...c, claims: [...c.claims, "y"].filter((claim, i, list) => list.indexOf(claim) === i) }));
    assert.match(granular(wide, shared, [], undefined, of).join(), /^b\.ts's y runs 3 of the 3 cases, more than 40%/);
    assert.throws(() => granular([{ name: "one", claims: ["../a/gone.ts"] }], shared, [], undefined, of), /^Error: b\.test\.mts: "one" claims \.\.\/a\/gone\.ts, which is not there: no file or directory of .*\/b is at/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// Run for real, as node:test runs such a file: d.test.mts, whose three cases claim d.ts's two declarations and a file.
test("chosen: the cases what changed touches run, and are told of before, and the rest are skipped; and none where the test is not granular", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cases-"));
  try {
    writeFileSync(join(dir, "d.ts"), "const x = 1;\n\nconst y = 2;\n");
    writeFileSync(join(dir, "d.txt"), "");
    writeFileSync(join(dir, "d.test.mts"), `import { before, test as one } from "node:test";
import { chosen, type Held } from ${JSON.stringify(join(import.meta.dirname, "touches.mts"))};

const cases: Held[] = [];
const test = (...held: Held) => void cases.push(held);
let started = "nothing";

test("one", ["x"], () => console.log("one ran, with", started));

test("two", ["y"], () => console.log("two ran, with", started));

test("three", ["d.txt"], () => console.log("three ran, with", started));

const { run, given } = chosen(cases, { files: [], declarations: [], helpers: ["cases", "test", "started"] }, { dir: import.meta.dirname, tests: "d.test.mts", modules: ["d.ts"], others: [], most: 0.4, always: process.env.ALWAYS?.split(" ") }, process.env.CHANGED!.split(" ").filter(Boolean));
if (run.size) before(() => void (started = [...run].join("+")));
for (const [name, how, fn] of given) one(name, how, fn);
`);
    const { NODE_TEST_CONTEXT: _, NERD_CHANGED: _c, NERD_BASE: _b, NERD_REPORT: _r, ...env } = process.env;
    const runs = (CHANGED: string, more: Record<string, string> = {}) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--test-reporter=tap", join(dir, "d.test.mts")], { env: { ...env, CHANGED, ...more }, encoding: "utf8" });
      return { status, out: stdout + stderr, ran: [...stdout.matchAll(/^(\w+) ran, with (\S+)$/gm)].map(([, name, started]) => `${name} with ${started}`), skipped: [...stdout.matchAll(/^ok \d+ - (\w+) # SKIP (.*)$/gm)].map(([, name, why]) => `${name}: ${why}`) };
    };
    const touches = "what changed touches nothing it tests";
    const some = runs("d.txt");
    assert.deepEqual([some.status, some.ran, some.skipped], [0, ["three with three"], [`one: ${touches}`, `two: ${touches}`]], some.out);
    assert.match(some.out, /^d\.test\.mts runs 1 of its 3 cases: what d\.txt touches\.$/m);
    const whole = runs("");
    assert.deepEqual([whole.status, whole.ran.length, whole.skipped], [0, 3, []], whole.out);
    // A case that runs whatever changed (crux#830), and one said to that is not there.
    const always = runs("d.txt", { ALWAYS: "one" });
    assert.deepEqual([always.status, always.ran, always.skipped], [0, ["one with three+one", "three with three+one"], [`two: ${touches}`]], always.out);
    assert.match(always.out, /^d\.test\.mts runs 2 of its 3 cases: what d\.txt touches, and 1 that always run\.$/m);
    const gone = runs("d.txt", { ALWAYS: "four" });
    assert.deepEqual([gone.status, gone.ran], [1, []], gone.out);
    assert.match(gone.out, /d\.test\.mts: always "four", which is no case/);
    writeFileSync(join(dir, "new.txt"), "");
    const wrong = runs("d.txt");
    assert.deepEqual([wrong.status, wrong.ran, wrong.skipped.length], [1, [], 3], wrong.out);
    assert.match(wrong.out, /^not ok \d+ - granular$/m);
    assert.match(wrong.out, /new\.txt is claimed by no case: claim it in the cases that test it/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("partFiles: all but what is installed, the part's own README and its library's guide, which no case can claim", () => {
  const dir = mkdtempSync(join(tmpdir(), "part-"));
  try {
    for (const file of ["README.md", "LIBRARY.md", "harness.ts", "node_modules/a/index.js", "standin/README.md", "standin/b.ts"]) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), "");
    }
    assert.deepEqual(partFiles(dir).sort(), ["harness.ts", "standin/README.md", "standin/b.ts"]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("granular: what no case claims, and what more than a quarter of them claim but is not shared", () => {
  const four = [...cases3, { name: "a fourth", claims: [] }];
  const fourth: Record<string, string> = { ...files, "harness.test.mts": `${TESTS}\ntest("a fourth", [], () => {});\n` };
  const judge = (claims: { name: string; claims: string[] }[], shared: Shared, on: string[] = []) => granular(claims, shared, on, (f) => fourth[f]);
  assert.deepEqual(judge(four, { ...none, declarations: ["run"] }), [], "two, each of one case, a shared one, and a type");
  const wrong = judge(four, none);
  assert.deepEqual(wrong, ["harness.ts's run is claimed by no case: claim it in the cases that test it"]);
  const wide = four.map((c) => ({ ...c, claims: c.name === "the third" || c.name === "a fourth" ? ["three"] : c.claims }));
  assert.match(judge(wide, { ...none, declarations: ["run"] }).join(), /harness\.ts's three runs 3 of the 4 cases, more than 25%/);
  assert.match(
    judge(wide, { ...none, declarations: ["run"] }).join(),
    /harness\.ts's three runs 3 of the 4 cases, more than 25%: split what holds them, or say it is shared; claimed by "the second's \\"name\\"", "the third", "a fourth"$/,
    "naming the cases that claim it",
  );
  assert.deepEqual(judge(wide, { ...none, declarations: ["run", "three"] }), [], "unless it is shared");
  assert.match(judge(four, { ...none, declarations: ["run"] }, ["standin/tests/order/groups.mjs"]).join(), /standin\/tests\/order\/groups\.mjs is claimed by no case/);
  assert.deepEqual(judge(four, { ...none, declarations: ["run"] }, ["standin/tests/waits/hung.mjs", "launch.ts", "package.json", "harness.ts", "launch.test.mts"]), []);
  assert.match(judge(four, { ...none, declarations: ["run"] }, ["new.test.mts"]).join(), /new\.test\.mts is claimed by no case/, "a test file not in FILES");
  // A helper is judged by the cases it runs, and none is no fault: that is a helper no longer used.
  assert.match(judge(four, { ...none, declarations: ["run"] }).join(), /^$/);
  const helped = four.map((c) => ({ ...c }));
  const widely: Record<string, string> = { ...fourth, "harness.test.mts": fourth["harness.test.mts"].replace("two();", "two(); wrapped();") };
  const said = granular(helped, { ...none, declarations: ["run"] }, [], (f) => widely[f]);
  assert.match(said.join(), /harness\.test\.mts's runs runs 2 of the 4 cases/, "by way of wrapped");
  assert.deepEqual(granular(helped, { ...none, declarations: ["run"], helpers: ["runs", "wrapped"] }, [], (f) => widely[f]), []);
});

test("a harness split into files: a declaration in any of them runs the cases that claim it or name it (crux#615)", () => {
  const TIME = `export function four() {\n  return 4;\n}\n\nexport const five = () => 5;\n\nfunction six() {\n  return 6;\n}\n`;
  const split: Record<string, string> = {
    "harness.ts": `${HARNESS}\nexport { four, five } from "./time.ts";\n`,
    "time.ts": TIME,
    "harness.test.mts": `${TESTS.replace("import { one, two, three }", "import { one, two, three, four }")}\ntest("a fourth", ["five"], () => {\n  four();\n});\ntest("a fifth", ["six"], () => {});\n`,
  };
  const five = [...cases3, { name: "a fourth", claims: ["five"] }, { name: "a fifth", claims: ["six"] }];
  const change = (file: string, now: string) =>
    ran(harnessRuns(five, none, [file], { was: (f) => split[f], now: (f) => (f === file ? now : split[f]) }, (f) => split[f]));
  assert.deepEqual(change("time.ts", TIME.replace("return 4", "return 40")), ["a fourth"], "named in its code");
  assert.deepEqual(change("time.ts", TIME.replace("() => 5", "() => 50")), ["a fourth"], "claimed");
  assert.deepEqual(change("time.ts", TIME.replace("return 6", "return 60")), ["a fifth"], "claimed, and exported by no file");
  assert.deepEqual(change("harness.ts", split["harness.ts"].replace("return 3", "return 4")), ['the second\'s "name"'], "harness.ts's own, as before");
  assert.equal(change("harness.ts", split["harness.ts"].replace("{ four, five }", "{ five, four }")).length, 5, "what it re-exports runs every case");
  // Held to granular as harness.ts is, by the file each is in.
  const judged = granular(five.map((c) => (c.name === "a fifth" ? { ...c, claims: [] } : c)), { ...none, declarations: ["run"] }, [], (f) => split[f]);
  assert.deepEqual(judged, ["time.ts's six is claimed by no case: claim it in the cases that test it"]);
  const twice: Record<string, string> = { ...split, "time.ts": `${TIME}\nexport const three = 3;\n` };
  assert.throws(() => granular(five, none, [], (f) => twice[f]), /three is declared in both harness\.ts and time\.ts/);
});

test("claimsOf: a helper said in a template's text is not claimed, and one in its ${…} is", () => {
  const said: Record<string, string> = {
    ...files,
    "harness.test.mts": `${TESTS}\ntest("a fourth", [], () => {\n  const line = \`the runs, and \\\`wrapped\\\` too\`;\n});\ntest("a fifth", [], () => {\n  const line = \`a \${{ x: \`\${runs()}\` }.x} b\`;\n});\n`,
  };
  const claims = claimsOf([...cases3, { name: "a fourth", claims: [] }, { name: "a fifth", claims: [] }], (f) => said[f]);
  assert.deepEqual(claims.get("a fourth")!.helpers, [], "words of a template, an escaped backtick among them");
  assert.deepEqual(claims.get("a fifth")!.helpers, ["runs"], "code in a ${…}, nested");
  assert.deepEqual(claims.get("the second's \"name\"")!.helpers.sort(), ["runs", "wrapped"], "code as it was");
});

test("code: comments, strings, regular expressions and template text out; a template's ${…} and division in", () => {
  assert.equal(code("a(`x ${b} y`, 'c', \"d\") // e"), 'a(`${b}`, "", "")  ');
  assert.equal(code("x = /`[/`]stand/g; y = a / b / c; z = `${ { k: 1 }.k }w`;"), "x = //g; y = a / b / c; z = `${ { k: 1 }.k }`;");
  assert.equal(code("return /'/.test(s) ? `\n${f(`${g}`)}\n` : h;"), "return //.test(s) ? `\n${f(`${g}`)}\n` : h;");
  assert.equal(code("/* a\n b */ c `\nd\n`"), "  c `\n\n`", "lines a template spans are kept, as a block's are not");
});

// Each mistake a claim can make is refused, as before, and says which it is and the way out (crux#652).
test("a claim of a type of the harness is refused, saying types can't be claimed: drop the claim", () => {
  assert.throws(
    () => granular([{ name: "the first", claims: ["Shape"] }], none, [], text),
    /^Error: harness\.test\.mts: "the first" claims Shape, which is not there to claim: it is a type of harness\.ts, and types can't be claimed, as the type check holds them\. Drop the claim$/,
  );
});

test("a claim of a declaration that is gone is refused, saying to remove it or put it back", () => {
  assert.throws(
    () => granular([{ name: "the first", claims: ["nowhere"] }], none, [], text),
    /^Error: harness\.test\.mts: "the first" claims nowhere, which is not there: no declaration of harness\.ts, time\.ts, choose\.ts is named nowhere\. Remove the claim, or put back what it names$/,
  );
  assert.throws(() => granular([{ name: "no such case", claims: [] }], none, [], text), /no case "no such case" is a block of its own/);
});

test("a claim of a path that is gone is refused, saying to remove it or put it back", () => {
  assert.throws(
    () => granular([{ name: "the first", claims: ["standin/nowhere.mjs"] }], none, [], text),
    /^Error: harness\.test\.mts: "the first" claims standin\/nowhere\.mjs, which is not there: no file or directory of ts\/chrome is at standin\/nowhere\.mjs\. Remove the claim, or put back what it names$/,
  );
});

suite("side by side", { concurrency: 4 }, () => {
  for (const [name, fn] of cases) one(name, skip, fn);
});
