// ready.sh, on a stand-in for npm, in a copy of the part with no node_modules (crux#128): several started side by side
// install once, and none ends before that install has; what is installed is left alone even if lockfile mtime bumps with
// identical bytes, and changed lockfile bytes or an incomplete node_modules install again (crux#450); an install that
// fails fails it, and the next tries again; it finds the part from wherever it is run; and it writes nothing to stdout
// even when npm does (crux#414).
// npm itself is the part's other tests', which ready.sh readies in `nerd test chrome`.
//
// node_modules/.bin/tsx --test ready.test.mts    (as `nerd test chrome` runs it)

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { suite, test as one, type TestContext } from "node:test";
import { skipFor } from "./touches.mts";
import { fileURLToPath } from "node:url";

// Held as the file is read, and run side by side at its end: node:test goes one at a time but in a suite that says otherwise.
// Each case is skipped where what changed touches nothing this file tests (crux#227).
const touched = skipFor("ready.test.mts");
const cases: [string, (t: TestContext) => void | Promise<void>][] = [];
const test = (name: string, fn: (t: TestContext) => void | Promise<void>) => void cases.push([name, fn]);

const here = dirname(fileURLToPath(import.meta.url));

/** A copy of what ready.sh stands beside, and an npm that says each run in `runs`, waits for `release` where there is
 * one to wait for, and fails where `broken` says, as npm ci makes its hidden lock last. */
function standIn(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "crux-ready-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const part = join(root, "crux/chrome");
  const bin = join(root, "bin");
  mkdirSync(part, { recursive: true });
  mkdirSync(bin);
  copyFileSync(join(here, "ready.sh"), join(part, "ready.sh"));
  writeFileSync(join(part, "package-lock.json"), "{}\n");
  const runs = join(root, "runs");
  const release = join(root, "release");
  const broken = join(root, "broken");
  const npm = join(bin, "npm");
  writeFileSync(
    npm,
    `#!/bin/sh
echo "$* in $PWD" >> ${runs}
while [ -e ${release}.wait ] && [ ! -e ${release} ]; do sleep 0.02; done
echo "added 6 packages in 1s"
[ ! -e ${broken} ] || { echo "npm stood in failing" >&2; exit 7; }
mkdir -p node_modules && touch node_modules/.package-lock.json
`,
  );
  chmodSync(npm, 0o755);
  const start = (cwd = root, script = "crux/chrome/ready.sh") =>
    spawn("sh", [script], { cwd, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: ["ignore", "pipe", "pipe"] });
  return {
    root,
    part,
    release,
    broken,
    start,
    runs: () => (existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n") : []),
    hold: () => writeFileSync(`${release}.wait`, ""),
  };
}

const ended = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => {
    if (child.exitCode !== null) resolve(child.exitCode);
    else child.once("close", (code) => resolve(code));
  });

test("several side by side install once, and none ends before it has", async (t) => {
  const s = standIn(t);
  s.hold();
  const children = Array.from({ length: 6 }, () => s.start());
  const out = new Set<ChildProcess>();
  for (const child of children) child.once("close", () => out.add(child));
  while (!s.runs().length) await new Promise((r) => setTimeout(r, 10));
  // A moment for the others to reach the guard: one that has not yet only makes this test pass for it, never fail.
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(out.size, 0, "one ended while the install it needs was still going");
  writeFileSync(s.release, "");
  assert.deepEqual(await Promise.all(children.map(ended)), children.map(() => 0));
  assert.equal(s.runs().length, 1, `installed more than once: ${s.runs().join("; ")}`);
  assert.match(s.runs()[0], /^ci --no-audit --no-fund --loglevel=error in .*crux\/chrome$/);
});

test("skips npm ci when lockfile mtime bumps with identical bytes", async (t) => {
  const s = standIn(t);
  assert.equal(await ended(s.start()), 0);
  assert.ok(existsSync(join(s.part, "node_modules/.package-lock.sha256")));
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 1, "installed over what was installed");
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(s.part, "package-lock.json"), later, later);
  utimesSync(join(s.part, "node_modules/.package-lock.json"), new Date(0), new Date(0));
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 1, "an mtime bump with identical bytes triggered npm ci");
});

test("reinstalls when lockfile bytes change or node_modules is incomplete", async (t) => {
  const s = standIn(t);
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 1);

  writeFileSync(join(s.part, "package-lock.json"), '{"changed":true}\n');
  utimesSync(join(s.part, "package-lock.json"), new Date(0), new Date(0));
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 2, "changed lockfile bytes with older mtime did not reinstall");
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 2, "second run after updated lockfile should skip");

  rmSync(join(s.part, "node_modules/.package-lock.json"));
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 3, "missing node_modules/.package-lock.json did not reinstall");

  rmSync(join(s.part, "node_modules/.package-lock.sha256"));
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 4, "missing stored hash did not reinstall");

  writeFileSync(join(s.part, "node_modules/.package-lock.sha256"), "not-a-valid-sha256\n");
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 5, "corrupt stored hash did not reinstall");
});

test("an install that fails fails it, and the next tries again", async (t) => {
  const s = standIn(t);
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 1);

  writeFileSync(join(s.part, "package-lock.json"), '{"broken":true}\n');
  writeFileSync(s.broken, "");
  const child = s.start();
  let said = "";
  child.stderr?.on("data", (d) => (said += d));
  assert.equal(await ended(child), 7);
  assert.match(said, /npm stood in failing/);

  // Reverting to the earlier lockfile must still reinstall because the failed run cleared the stamp.
  writeFileSync(join(s.part, "package-lock.json"), "{}\n");
  rmSync(s.broken);
  assert.equal(await ended(s.start()), 0);
  assert.equal(s.runs().length, 3);
});

test("it finds the part from wherever it is run", async (t) => {
  const s = standIn(t);
  const elsewhere = join(s.root, "tests/page");
  mkdirSync(elsewhere, { recursive: true });
  assert.equal(await ended(s.start(elsewhere, relative(elsewhere, join(s.part, "ready.sh")))), 0);
  assert.ok(existsSync(join(s.part, "node_modules/.package-lock.json")));
  assert.equal(s.runs().length, 1);
});

test("prints nothing to stdout, even when npm does", async (t) => {
  const s = standIn(t);
  const run = async (child: ChildProcess) => {
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (err += d));
    return { code: await ended(child), out, err };
  };
  const first = await run(s.start());
  assert.equal(first.code, 0);
  assert.equal(first.out, "");

  const second = await run(s.start());
  assert.equal(second.code, 0);
  assert.equal(second.out, "");

  rmSync(join(s.part, "node_modules"), { recursive: true });
  writeFileSync(s.broken, "");
  const failed = await run(s.start());
  assert.equal(failed.code, 7);
  assert.equal(failed.out, "");
  assert.match(failed.err, /npm stood in failing/);
});

suite("side by side", { concurrency: 4 }, () => {
  for (const [name, fn] of cases) one(name, touched, fn);
});
