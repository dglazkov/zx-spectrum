// What a change touches of the part's own test, `nerd test chrome` (crux#227): its cases run only for what they test,
// and the rest are reported skipped, as the harness runs a product's parts. The harness's way does not fit it: its cases
// are node:test's, in four files, and the harness (harness.ts, and time.ts and choose.ts, which it is split into,
// crux#615) and harness.test.mts are what nearly every change touches. So those are read as they were at NERD_BASE and
// as they are, a top-level block at a time:
//
// - a case of harness.test.mts that changed runs; a helper of it that changed runs each case whose code names it, by
//   way of the helpers that name it; a name imported or no longer imported runs what names it;
// - a declaration of the harness that changed, in whichever of its files, runs the cases that claim it: those that name it in their code, as a unit
//   test of `within` does, and those that say it, as a stand-in's run says the part of the harness it is there to test;
// - a type, a comment before the imports and a block of comments alone stand for nothing: tsx runs none of them, and
//   chrome-types holds the types;
// - a block that is none of these (`describe`, `after`, a destructuring) and what is said shared runs every case.
//
// Every other file is claimed as a whole: by the cases of harness.test.mts that say it (the stand-in's suites), or by a
// test file whose every case tests it (`FILES`). One that every file runs on (`SHARED`), one no case claims, one gone or
// new, and a file read where git cannot read NERD_BASE, run all of what they could touch.
//
// Held to it as a granular suite is: `granular` names each file, declaration and helper that no case claims, or that more
// than a quarter of harness.test.mts's cases claim and is not said to be shared, counting cases and no clock.
//
// Another part's node:test file is narrowed the same way (crux#780): it says itself in an `Of`, as ts/usage/usage.test.mts
// does, whose cases claim files outside its directory too, by their paths from there. `chosen` gives the
// cases of such a file as node:test is to have them, as ts/releases's two do (crux#829). A script served as it is written,
// all of it in one function called at once, is read by the declarations in that function (crux#830), as
// ts/widget/widget.test.mts reads nerd-feedback.js.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, sep } from "node:path";

const here = import.meta.dirname;

/** Each test file of the part but harness.test.mts, and what all of its cases test: a change to one runs that file. */
export const FILES: Record<string, string[]> = {
  "launch.test.mts": ["launch.ts", "dies.mts", "launch.test.mts"],
  "ready.test.mts": ["ready.sh", "ready.test.mts"],
  "report.test.mts": ["report.mjs", "report.test.mts", "standin/reported"],
  "touches.test.mts": ["touches.test.mts"],
};

/** What every test file runs on: a change to one runs every case. */
export const SHARED = ["package.json", "package-lock.json", "touches.mts"];

/** The files read a block at a time: the harness's, whose declarations the cases claim, and its test's. */
export const HARNESS = ["harness.ts", "time.ts", "choose.ts"];
const TESTS = "harness.test.mts";

/** A test file whose cases are narrowed, and what it is read with; every path in it is from `dir`. */
export type Of = {
  dir: string;
  /** The test file, read a block at a time. */
  tests: string;
  /** What it tests that is read a block at a time too: its cases claim the declarations in it. */
  modules: string[];
  /** What another test holds, so that a change to it runs no case here that doesn't claim it. */
  others: string[];
  /** What every case runs on beside what its `Shared` says, as other test files of its part do. */
  everyone?: string[];
  /** The most of the cases, of 1, that `granular` lets a file, declaration or helper run and not be shared: a quarter when not said. */
  most?: number;
  /** The cases that run whatever changed: what they hold is not only files, as what an installed tool says is not, and
   * nerd names a changed tool in no NERD_CHANGED. */
  always?: string[];
};

/** The harness's own test. */
const HARNESSES: Of = { dir: here, tests: TESTS, modules: HARNESS, others: Object.values(FILES).flat(), everyone: SHARED };

/** Whether `path`, from the part's directory, is `claim` or in it. */
export const holds = (claim: string, path: string) => path === claim || path.startsWith(`${claim}/`);

/** A claim that names a file or directory of the part, not a declaration of the harness. */
export const isPath = (claim: string) => /[./]/.test(claim);

export type Block = { kind: "import" | "type" | "case" | "named" | "comment" | "other"; name: string; from: number; to: number; text: string };

/** A module's top-level blocks, by its lines (from 0): each starts at a line that starts with neither a space nor a
 * closing bracket, the comment lines right above it with it, and runs to the next. A line of a template string's text starts
 * none, as those of a style sheet in one (crux#829). A file's comments before its first
 * import are that import's; those with no code after them are a block of their own. In a script that is one function called
 * at once, the blocks are those of its body, after one of comments: those before it, and the line that opens it (crux#830). */
export function blocks(text: string): Block[] {
  const { lines, opens } = unwrapped(text.split("\n"));
  const starts: number[] = [];
  const templated = new Set<number>();
  code(lines.join("\n"), templated);
  let pending: number | null = null;
  for (const [i, line] of lines.entries()) {
    if (i === opens) {
      starts.push(pending ?? i);
      pending = null;
      continue;
    }
    if (!/^\S/.test(line) || /^[}\])]/.test(line) || templated.has(i)) continue;
    if (/^(\/\/|\/\*)/.test(line)) {
      pending ??= i;
      continue;
    }
    starts.push(pending ?? i);
    pending = null;
  }
  if (pending !== null) starts.push(pending);
  if (starts[0] !== 0 && lines.length) starts.unshift(0);
  return starts.map((from, n) => {
    const to = (starts[n + 1] ?? lines.length) - 1;
    const text = lines.slice(from, to + 1).join("\n");
    const code = text.split("\n").find((l) => /^\S/.test(l) && !/^(\/\/|\/\*| \*)/.test(l));
    return { from, to, text, ...kindOf(code) };
  });
}

/** A module's lines, and those of a script whose code is all in one `(() => {` … `})();` as if its body were a module's own,
 * with the line that opens it, a comment here: a change to that line, or to the last, leaves no such script. */
function unwrapped(lines: string[]): { lines: string[]; opens?: number } {
  const isCode = (line: string) => line.trim() !== "" && !line.startsWith("//");
  const [opens, last] = [lines.findIndex(isCode), lines.findLastIndex(isCode)];
  if (lines[opens] !== "(() => {" || lines[last] !== "})();") return { lines };
  return { opens, lines: lines.map((line, at) => (at === opens ? "//" : at > opens && at < last ? line.replace(/^ {2}/, "") : line)) };
}

function kindOf(code: string | undefined): Pick<Block, "kind" | "name"> {
  if (code === undefined) return { kind: "comment", name: "" };
  if (/^import\b/.test(code)) return { kind: "import", name: "" };
  if (/^declare\s+global\b/.test(code)) return { kind: "type", name: "" };
  let m = code.match(/^(?:export\s+)?(?:declare\s+)?(?:type|interface)\s+([\w$]+)/);
  if (m) return { kind: "type", name: m[1] };
  m = code.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([\w$]+)/);
  if (m) return { kind: "named", name: m[1] };
  m = code.match(/^(?:test|one)\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`$\\]*)`)\s*,/);
  if (m) return { kind: "case", name: m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : (m[2] ?? m[3]) };
  return { kind: "other", name: "" };
}

/** The lines, from 0, of `was` and of `now` that are in no longest run the two have in common. */
export function changedLines(was: string, now: string): { was: Set<number>; now: Set<number> } {
  const a = was.split("\n");
  const b = now.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const out = { was: new Set<number>(), now: new Set<number>() };
  // What is between is diffed by its longest common subsequence; one too big to diff is all changed, which runs more.
  if (x.length * y.length > 4_000_000) {
    x.forEach((_, i) => out.was.add(start + i));
    y.forEach((_, j) => out.now.add(start + j));
    return out;
  }
  const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  let [i, j] = [0, 0];
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) [i, j] = [i + 1, j + 1];
    else if (j < y.length && (i === x.length || lcs[i][j + 1] >= lcs[i + 1][j])) out.now.add(start + j++);
    else out.was.add(start + i++);
  }
  return out;
}

/** The names a module's imports bind. */
export function imported(text: string): Set<string> {
  const names = new Set<string>();
  for (const [, what] of text.matchAll(/^import\s+(?:type\s+)?([^;]*?)\s+from\s+["'][^"']+["']/gms)) {
    for (const piece of what.replace(/[{}]/g, ",").split(",")) {
      const name = piece.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()!.replace(/^\*\s*/, "").trim();
      if (/^[\w$]+$/.test(name)) names.add(name);
    }
  }
  return names;
}

/** `text` with its comments, the words of its strings and regular expressions, and the text of its template strings taken
 * out: what its code names. What is inside a template's `${…}` is code, and kept (crux#596). The lines, from 0, that start in
 * a template's text are added to `templated`. */
export function code(text: string, templated?: Set<number>): string {
  let out = "";
  let [line, counted] = [0, 0];
  /** The line after the one that ends at `end` starts in a template's text. */
  const goesOn = (end: number) => {
    for (; counted <= end; counted++) if (text[counted] === "\n") line++;
    templated?.add(line);
  };
  // Where each open `${…}` is, by the depth of braces inside it: a `}` at depth 0 goes back to its template's text.
  const holes: number[] = [];
  // Whether a `/` here starts a regular expression rather than dividing: after an operator, a bracket or a keyword.
  const regexAfter = (s: string) => /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|void|yield|await|delete|new))\s*$/.test(s);
  let i = 0;
  const skipQuoted = (end: string) => {
    for (i++; i < text.length && text[i] !== end && text[i] !== "\n"; i++) if (text[i] === "\\") i++;
    i++;
  };
  const template = () => {
    // From just inside a backtick to the closing backtick or the start of a `${`, keeping its lines.
    for (; i < text.length; i++) {
      if (text[i] === "\\") {
        if (text[++i] === "\n") goesOn(i);
      } else if (text[i] === "`") {
        out += "`";
        i++;
        return;
      } else if (text[i] === "$" && text[i + 1] === "{") {
        out += "${";
        i += 2;
        holes.push(0);
        return;
      } else if (text[i] === "\n") {
        out += "\n";
        goesOn(i);
      }
    }
  };
  while (i < text.length) {
    const [ch, next] = [text[i], text[i + 1]];
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += " ";
    } else if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      out += " ";
    } else if (ch === '"' || ch === "'") {
      skipQuoted(ch);
      out += '""';
    } else if (ch === "/" && regexAfter(out)) {
      // A regular expression's words are not code: its classes may hold a "/", and its text a quote or a backtick.
      for (i++, out += "/"; i < text.length && text[i] !== "/" && text[i] !== "\n"; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "[") while (++i < text.length && text[i] !== "]" && text[i] !== "\n") if (text[i] === "\\") i++;
      }
      out += "/";
      i++;
    } else if (ch === "`") {
      out += "`";
      i++;
      template();
    } else if (holes.length && (ch === "{" || ch === "}")) {
      i++;
      if (ch === "{") holes[holes.length - 1]++;
      else if (holes[holes.length - 1]-- === 0) {
        holes.pop();
        out += "}";
        template();
        continue;
      }
      out += ch;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** Whether `text`'s code names `name`, not as another's property. */
export const names = (text: string, name: string) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(code(text));

/** What a change from `was` to `now` touched, of a module's blocks: the cases and named declarations whose blocks changed,
 * the names whose import came or went, and whether it touched what runs everything (`all`). A file new or gone is all. */
export function touched(was: string | null, now: string | null): { cases: Set<string>; named: Set<string>; imports: Set<string>; all: boolean } {
  const out = { cases: new Set<string>(), named: new Set<string>(), imports: new Set<string>(), all: false };
  if (was === null || now === null) return { ...out, all: true };
  const lines = changedLines(was, now);
  const hit = (text: string, at: Set<number>) => blocks(text).filter((b) => [...at].some((l) => l >= b.from && l <= b.to));
  for (const b of [...hit(was, lines.was), ...hit(now, lines.now)]) {
    if (b.kind === "case") out.cases.add(b.name);
    else if (b.kind === "named") out.named.add(b.name);
    else if (b.kind === "other") out.all = true;
    else if (b.kind === "import") {
      const [before, after] = [imported(was), imported(now)];
      const moved = [...before].filter((n) => !after.has(n)).concat([...after].filter((n) => !before.has(n)));
      for (const n of moved) out.imports.add(n);
      // The same names, from somewhere else: what each of them is may have changed.
      const sources = (text: string) => [...text.matchAll(/^import\s[^;]*?from\s+(["'][^"']+["'])/gms)].map((m) => m[1]).sort().join();
      if (!moved.length && sources(was) !== sources(now)) out.all = true;
    }
  }
  return out;
}

export type Case = { name: string; claims: string[] };

/** The named declarations of the harness, each with its file, those of a file `text` gives nothing for left out. A name
 * declared in two of its files is refused: a case claims a declaration by its name alone. */
export function declarations(text: (file: string) => string | undefined, modules = HARNESS): { file: string; name: string }[] {
  const out: { file: string; name: string }[] = [];
  for (const file of modules) {
    const read = text(file);
    if (read === undefined) continue;
    for (const b of blocks(read)) {
      if (b.kind !== "named") continue;
      const twice = out.find((d) => d.name === b.name);
      if (twice) throw new Error(`${b.name} is declared in both ${twice.file} and ${file}: name one of them otherwise`);
      out.push({ file, name: b.name });
    }
  }
  return out;
}

/** What the harness's cases say every one of them runs on: a change to one runs them all. */
export type Shared = { files: string[]; declarations: string[]; helpers: string[] };

type Read = { was: (file: string) => string | null; now: (file: string) => string | null } | undefined;

/** The part's directory from the root of its repository, as NERD_CHANGED names its files: "ts/chrome/" in crux. */
function prefix(dir = here): string {
  const shown = spawnSync("git", ["-C", dir, "rev-parse", "--show-prefix"], { encoding: "utf8" });
  return shown.status === 0 ? shown.stdout.trim() : "";
}

/** The changed files of the part, from its directory, as nerd gives them: none when the test runs whole. */
export function told(changed = process.env.NERD_CHANGED ?? "", at = prefix()): string[] {
  return changed
    .split("\n")
    .filter(Boolean)
    .filter((f) => f.startsWith(at))
    .map((f) => f.slice(at.length));
}

/** Every changed file, as nerd gives them, by its path from `dir`, a file outside it too: none when the test runs whole. */
export function toldFrom(dir: string, changed = process.env.NERD_CHANGED ?? "", at = prefix(dir)): string[] {
  return changed.split("\n").filter(Boolean).map((f) => posix.relative(at, f));
}

/** The part's files as they were at `base` and as they are, or undefined where git cannot read `base`. */
export function reader(base = process.env.NERD_BASE, dir = here): Read {
  const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (!base || git("cat-file", "-e", `${base}^{commit}`).status !== 0) return undefined;
  return {
    was: (file) => {
      const shown = git("show", `${base}:./${file}`);
      return shown.status === 0 ? shown.stdout : null;
    },
    now: (file) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8") : null),
  };
}

/** Of the part's files, those the harness's cases claim, as a whole or a block at a time: what is not another file's. */
const harnesses = (file: string) => HARNESS.includes(file) || file === TESTS || (holds("standin", file) && !Object.values(FILES).flat().some((c) => holds(c, file)));

/** Whether `file`'s cases run for `changed`: all of them where nothing changed. */
export function fileRuns(file: string, changed: string[]): boolean {
  if (!changed.length) return true;
  return changed.some((f) => SHARED.includes(f) || FILES[file].some((c) => holds(c, f)) || !(harnesses(f) || Object.values(FILES).flat().some((c) => holds(c, f))));
}

/** What node:test is told of each case of a test file the part claims whole: to skip it, where what changed touches
 * nothing it tests. */
export function skipFor(file: string): { skip?: string } {
  return fileRuns(file, told()) ? {} : { skip: "what changed touches nothing it tests" };
}

/** The cases that `changed` runs, of the harness's or of `of`'s, and why; the declarations of the harness and helpers of
 * harness.test.mts each case claims are its `claims` and what its code names. A case that claims a module by its path runs
 * for any change to it. */
export function harnessRuns(cases: Case[], shared: Shared, changed: string[], read: Read, text = (file: string) => readFileSync(join(of.dir, file), "utf8"), of = HARNESSES) {
  const all = { run: new Set(cases.map((c) => c.name)), because: "every case" };
  if (!changed.length) return all;
  const claims = claimsOf(cases, text, of);
  const run = new Set<string>();
  for (const file of changed) {
    const whole = (why: string) => ({ ...all, because: `every case, for ${file}, ${why}` });
    if (of.everyone?.includes(file) || shared.files.some((s) => holds(s, file))) return whole("which they all share");
    const by = cases.filter((c) => claims.get(c.name)!.paths.some((p) => holds(p, file)));
    for (const c of by) run.add(c.name);
    if (of.modules.includes(file) || file === of.tests) {
      if (!read) return whole("as git cannot read NERD_BASE");
      const t = touched(read.was(file), read.now(file));
      if (t.all) return whole("in what every case runs on");
      if (of.modules.includes(file)) {
        const now = read.now(file)!;
        const named = new Set([...t.named, ...blocks(now).filter((b) => b.kind === "named" && [...t.imports].some((n) => names(b.text, n))).map((b) => b.name)]);
        const sharedHit = [...named].filter((n) => shared.declarations.includes(n));
        if (sharedHit.length) return whole(`whose ${sharedHit.join(", ")} they all share`);
        for (const c of cases) if (claims.get(c.name)!.declarations.some((d) => named.has(d))) run.add(c.name);
      } else {
        const helpers = new Set([...t.named, ...t.imports]);
        const sharedHit = [...helpers].filter((n) => shared.helpers.includes(n));
        if (sharedHit.length) return whole(`whose ${sharedHit.join(", ")} they all share`);
        for (const c of cases) if (t.cases.has(c.name) || claims.get(c.name)!.helpers.some((h) => helpers.has(h))) run.add(c.name);
      }
      continue;
    }
    if (!by.length && !of.others.some((c) => holds(c, file))) return whole("which no case claims");
  }
  return { run, because: `what ${changed.length > 3 ? `${changed.slice(0, 3).join(", ")} and ${changed.length - 3} more` : changed.join(", ")} touches` };
}

/** Why a claim of what is not a file of the part nor a named declaration of the harness is refused, and the way out:
 * a type of the harness, which the type check holds and no case can claim; or a declaration or path that is gone. */
function unclaimable(claim: string, text: (file: string) => string, { dir, modules }: Of): string {
  if (isPath(claim)) return `which is not there: no file or directory of ${dir.split(sep).slice(-2).join("/")} is at ${claim}. Remove the claim, or put back what it names`;
  const type = modules.find((file) => {
    const read = text(file);
    return read !== undefined && blocks(read).some((b) => b.kind === "type" && b.name === claim);
  });
  if (type) return `which is not there to claim: it is a type of ${type}, and types can't be claimed, as the type check holds them. Drop the claim`;
  return `which is not there: no declaration of ${modules.join(", ")} is named ${claim}. Remove the claim, or put back what it names`;
}

/** What each case claims: the files its claims name, the declarations of the harness its claims say or its code names,
 * and the helpers of harness.test.mts its code names, by way of the helpers that name them. */
export function claimsOf(cases: Case[], text: (file: string) => string, of = HARNESSES) {
  const declared = declarations(text, of.modules).map((d) => d.name);
  const tests = blocks(text(of.tests));
  const helpers = tests.filter((b) => b.kind === "named");
  const exported = imported(text(of.tests));
  // Each helper, with the helpers whose code names it, and theirs.
  const through = new Map(helpers.map((h) => [h.name, new Set([h.name])]));
  for (let more = true; more; ) {
    more = false;
    for (const h of helpers)
      for (const [, set] of through)
        if (!set.has(h.name) && [...set].some((n) => n !== h.name && names(h.text, n))) {
          set.add(h.name);
          more = true;
        }
  }
  const out = new Map<string, { paths: string[]; declarations: string[]; helpers: string[] }>();
  for (const c of cases) {
    const block = tests.find((b) => b.kind === "case" && b.name === c.name);
    if (!block) throw new Error(`${of.tests}: no case "${c.name}" is a block of its own, from a line that starts test("…"`);
    for (const claim of c.claims) {
      if (isPath(claim) ? !existsSync(join(of.dir, claim)) : !declared.includes(claim)) throw new Error(`${of.tests}: "${c.name}" claims ${claim}, ${unclaimable(claim, text, of)}`);
    }
    const named = [...exported].filter((n) => declared.includes(n) && names(block.text, n));
    const helped = [...through].filter(([, set]) => [...set].some((n) => names(block.text, n))).map(([name]) => name);
    out.set(c.name, {
      paths: c.claims.filter(isPath),
      declarations: [...new Set([...c.claims.filter((x) => !isPath(x)), ...named])],
      helpers: [...new Set([...helped, ...[...exported].filter((n) => names(block.text, n))])],
    });
  }
  return out;
}

/** Every file of the part, from its directory, but what is installed, the part's own README and its library's guide. */
export function partFiles(dir = here): string[] {
  const walk = (from: string): string[] =>
    readdirSync(join(dir, from), { withFileTypes: true }).flatMap((entry) => {
      const path = from ? `${from}/${entry.name}` : entry.name;
      // What is installed, however it is there: a link to another's node_modules too.
      if (entry.name === "node_modules") return [];
      // What the part says to who changes it (crux#752), and what its library says to who takes it (crux#834): no test
      // reads either.
      if (path === "README.md" || path === "LIBRARY.md") return [];
      return entry.isDirectory() ? walk(path) : [path];
    });
  return walk("").map((p) => p.split(sep).join("/"));
}

/** What keeps the test from running only what a change touches, a line each: a file, declaration of the harness or helper
 * of harness.test.mts that no case claims, or that more than a quarter of the harness's cases claim and is not shared;
 * or the same of `of`'s, by its `most`. */
export function granular(cases: Case[], shared: Shared, files: string[], text = (file: string) => readFileSync(join(of.dir, file), "utf8"), of = HARNESSES): string[] {
  const claims = claimsOf(cases, text, of);
  const share = of.most ?? 0.25;
  const wrong: string[] = [];
  // The cases that claim it are named, so that a case whose claim tipped it over is found among them (crux#596).
  const judge = (what: string, by: string[], unclaimed = true) => {
    if (!by.length && unclaimed) wrong.push(`${what} is claimed by no case: claim it in the cases that test it`);
    if (by.length > cases.length * share)
      wrong.push(`${what} runs ${by.length} of the ${cases.length} cases, more than ${Math.floor(share * 100)}%: split what holds them, or say it is shared; claimed by ${by.map((n) => JSON.stringify(n)).join(", ")}`);
  };
  const count = (has: (c: { paths: string[]; declarations: string[]; helpers: string[] }) => boolean) => cases.filter((c) => has(claims.get(c.name)!)).map((c) => c.name);
  for (const file of files) {
    if (of.modules.includes(file) || file === of.tests || shared.files.some((s) => holds(s, file))) continue;
    if (of.everyone?.includes(file) || of.others.some((c) => holds(c, file))) continue;
    judge(file, count((c) => c.paths.some((p) => holds(p, file))));
  }
  for (const d of declarations(text, of.modules)) if (!shared.declarations.includes(d.name)) judge(`${d.file}'s ${d.name}`, count((c) => c.declarations.includes(d.name)));
  for (const b of blocks(text(of.tests))) if (b.kind === "named" && !shared.helpers.includes(b.name)) judge(`${of.tests}'s ${b.name}`, count((c) => c.helpers.includes(b.name)), false);
  return wrong;
}

/** A case as its test file holds it until all are read: its name, what it claims, and what it does. */
export type Held = [name: string, claims: string[], fn: () => void | Promise<void>];

/** The cases of `of.tests` as node:test is to be given them, those that `changed` touches to run and the rest to skip, and the
 * names of those that run, by which the file's `before` starts only what they need. Where a file of the part or of what
 * changed, a declaration or a helper is not granular, none runs, and one more case, `granular`, fails and says which.
 *
 * The test file gives them to node:test itself, as a part is named for the file that does (report.mjs). It is for a test that
 * runs in crux alone: in a product, `changed` has files that no case of crux's can claim (crux#788). */
export function chosen(held: Held[], shared: Shared, of: Of, changed = toldFrom(of.dir)): { run: Set<string>; given: [name: string, how: { skip?: string }, fn: Held[2]][] } {
  const cases = held.map(([name, claims]) => ({ name, claims }));
  const files = [...partFiles(of.dir), ...changed.filter((file) => existsSync(join(of.dir, file)))];
  const wrong = granular(cases, shared, [...new Set(files)], undefined, of);
  if (wrong.length) {
    const said = `the test runs more than a change touches:\n${wrong.map((line) => `  ${line}`).join("\n")}`;
    console.error(`granular: ${said}`);
    // Under a --test-name-pattern that leaves the case out too.
    process.exitCode = 1;
    const fails = () => {
      throw new Error(said);
    };
    return { run: new Set(), given: [["granular", {}, fails], ...held.map(([name, , fn]): [string, { skip: string }, Held[2]] => [name, { skip: "granular failed" }, fn])] };
  }
  const { run, because } = harnessRuns(cases, shared, changed, reader(undefined, of.dir), undefined, of);
  for (const name of of.always ?? []) {
    if (!cases.some((c) => c.name === name)) throw new Error(`${of.tests}: always "${name}", which is no case`);
    run.add(name);
  }
  console.log(`${of.tests} runs ${run.size} of its ${cases.length} cases: ${because}${of.always?.length && run.size < cases.length ? `, and ${of.always.length} that always run` : ""}.`);
  return { run, given: held.map(([name, , fn]) => [name, run.has(name) ? {} : { skip: "what changed touches nothing it tests" }, fn]) };
}
