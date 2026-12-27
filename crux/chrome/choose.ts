// What a run of the harness chooses to run (crux#615): the parts what changed calls for, by the covers of each and what
// every group shares, as nerd matches its patterns; what keeps a suite from running only that; and the order the chosen
// go in. harness.ts re-exports what a product imports of it.
//
//   import { chooseGroups, covered } from "../crux/chrome/harness.ts";

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "./harness.ts";

export const short = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", "));

/** Whether a file is the guide of a library of crux's, in a project's copy of it (crux#834): prose that no test reads. */
const isGuide = (file: string) => /(^|\/)crux\/[^/]+\/LIBRARY\.md$/.test(file);

/** The parts `changed` (the changed files a test covers, as nerd gives them) call for, by group, and why: those that
 * cover one of them; all of them for a file every group shares, or an existing file (`exists`) no part claims, which is
 * said, so that it is given to the parts that test it. A deleted file no part covers runs nothing. Nothing changed: all
 * of them. A library's guide (`isGuide`) runs none, whoever covers it. A file of the harness's own code (`suite.sampled`, shared though it is) runs one part of each group (crux#622),
 * picked by the group's name and `salt`, what the run gives of the change, so that the same change runs the same parts
 * and the next change others. */
export function chooseGroups<G extends { name: string; parts: { own: string[] }[] }>(
  suite: { shared: string[]; sampled?: string[]; groups: G[] },
  changed: string[],
  exists: (file: string) => boolean = () => true,
  salt = "",
) {
  const whole = suite.groups.map((group) => ({ group, parts: group.parts as G["parts"] }));
  if (!changed.length) return { chosen: whole, because: "every group" };
  const read = changed.filter((p) => !isGuide(p));
  if (!read.length) return { chosen: [], because: `nothing, for ${short(changed)}, which no test reads` };
  const sampled = read.filter((p) => covered(suite.sampled ?? [], p));
  const rest = read.filter((p) => !sampled.includes(p));
  const everyone = rest.filter((p) => covered(suite.shared, p));
  const nobody = rest.filter((p) => exists(p) && !covered(suite.shared, p) && !suite.groups.some((g) => g.parts.some((part) => covered(part.own, p))));
  if (everyone.length) return { chosen: whole, because: `every group, for ${short(everyone)}, which they all share` };
  if (nobody.length) return { chosen: whole, because: `every group, for ${short(nobody)}, which no part covers: give it to the parts that test it (in their covers, or their group's)` };
  const salted = hash(salt);
  const one = (group: G) => (sampled.length && group.parts.length ? group.parts[hash(`${salted}\n${group.name}`) % group.parts.length] : null);
  const chosen = whole.map((c) => ({ ...c, parts: c.parts.filter((part) => part === one(c.group) || rest.some((p) => covered(part.own, p))) as G["parts"] })).filter((c) => c.parts.length);
  if (!chosen.length) return { chosen: [], because: `nothing, for ${short(changed)}, which ${changed.length === 1 ? "is" : "are"} gone` };
  const hit = rest.filter((p) => exists(p) || suite.groups.some((g) => g.parts.some((part) => covered(part.own, p))));
  const said = chosen.map(({ group, parts }) => (parts.length < group.parts.length ? `${group.name} (${parts.length} of its ${group.parts.length})` : group.name));
  const sample = sampled.length ? `one part of each group, for ${short(sampled)}, the harness's own code, which its own tests hold` : "";
  if (!hit.length) return { chosen, because: sample };
  return { chosen, because: `${said.join(", ")}, for ${short(hit)}${sample ? `; and ${sample}` : ""}` };
}

/** `changed` with each file `narrow` names in place of what it says the file's change stands for, a file it gives null
 * for left as it is; `was` reads a file as it was at the base, null where it was not there. */
export function standsFor(changed: string[], narrow: Options["narrow"], was: (file: string) => string | null, now: (file: string) => string | null): string[] {
  const files = changed.flatMap((file) => (narrow?.[file] ? (narrow[file](was(file), now(file)) ?? [file]) : [file]));
  return [...new Set(files)];
}

type BlazerCopy = Record<string, string | null>;
type Evidence = { version: number; setup: string; inputs: Record<string, string[]> };

/** Opt in with the actual blazer.js and custom-elements.json at each revision, keyed by
 * their names within the part. Include both texts of any source edit being folded in.
 * Multiple changed inputs are allowed when they all map to the same tag set and every
 * changed input's before and after texts are provided and match xBlazer.inputs.
 * Keep other covers independent. Map every returned tag to the project's own checks and
 * always exercise the real script. On null or an unmapped tag keep full coverage.
 *
 * The build checks this catalog against its sources. Its checksum detects a stale or
 * mixed copy, assuming both catalogs come from those checked builds. */
export function blazerChanges(before: BlazerCopy, after: BlazerCopy): string[] | null {
  const script = "blazer.js";
  const catalog = "custom-elements.json";
  const hash = (text: string) => createHash("sha256").update(text);
  const tagKey = (list: string[]) => [...new Set(list)].sort().join();
  const read = (copy: BlazerCopy): Evidence | null => {
    const bytes = copy[script];
    const manifest = copy[catalog];
    if (!bytes || !manifest) return null;
    const { xBlazerCheck, ...body } = JSON.parse(manifest);
    if (hash(bytes).update("\0").update(JSON.stringify(body)).digest("hex") !== xBlazerCheck) return null;
    const proof: Evidence = body.xBlazer;
    const valid = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    if (body.schemaVersion !== "2.1.0" || proof?.version !== 1 || !valid(proof.setup)) return null;
    const tags = new Set<string>();
    for (const { path, declarations: [{ tagName }] } of body.modules) {
      if (!/^blazer-[a-z-]+$/.test(tagName) || tags.has(tagName) || path !== tagName.slice(7) + ".ts") return null;
      if (!proof.inputs[path].slice(1).includes(tagName)) return null;
      tags.add(tagName);
    }
    for (const [path, row] of Object.entries(proof.inputs)) {
      if (!/^[a-z-]+\.(ts|css)$/.test(path) || !Array.isArray(row) || !valid(row[0])) return null;
      if (row.length < 2 || row.slice(1).some((tag) => !tags.has(tag))) return null;
    }
    return proof;
  };
  try {
    const was = read(before);
    const now = read(after);
    if (!was || !now || was.setup !== now.setup || before[script] === after[script]) return null;
    const files = Object.keys(was.inputs);
    if (files.length !== Object.keys(now.inputs).length) return null;
    const edited: string[] = [];
    let target: string | undefined;
    for (const file of files) {
      if (!Object.hasOwn(now.inputs, file)) return null;
      const [oldHash, ...oldTags] = was.inputs[file];
      const [newHash, ...newTags] = now.inputs[file];
      const oldKey = tagKey(oldTags);
      if (oldKey !== tagKey(newTags)) return null;
      if (oldHash === newHash) continue;
      if (target !== undefined && oldKey !== target) return null; // Inputs affecting different controls may interact. Keep the whole run.
      target = oldKey;
      edited.push(file);
    }
    if (!edited.length) return null;
    const changed = new Set(edited);
    if (edited.length > 1 && edited.some((file) => typeof before[file] !== "string" || typeof after[file] !== "string")) return null;
    for (const [copy, proof] of [[before, was], [after, now]] as const) {
      for (const file of Object.keys(copy)) {
        if (file === script || file === catalog) continue;
        if (!changed.has(file) || typeof before[file] !== "string" || typeof after[file] !== "string" || hash(copy[file]!).digest("hex") !== proof.inputs[file][0]) return null;
      }
    }
    return [...new Set(now.inputs[edited[0]].slice(1))];
  } catch {
    return null; // Missing or unreadable evidence never means nothing changed.
  }
}

/** A file of the root's as it was at `base`, by git: null where it was not there. Undefined where git cannot read `base`
 * itself, which then narrows nothing. */
export function atBase(root: string, base: string | undefined): ((file: string) => string | null) | undefined {
  const git = (...args: string[]) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (!base || git("cat-file", "-e", `${base}^{commit}`).status !== 0) return undefined;
  return (file) => {
    const shown = git("show", `${base}:./${file}`);
    return shown.status === 0 ? shown.stdout : null;
  };
}

/** The files under `root` that `patterns` take, by their paths from there, what is built or installed left out. */
export function claimable(root: string, patterns: string[]): string[] {
  const walk = (from: string): string[] =>
    readdirSync(join(root, from), { withFileTypes: true }).flatMap((entry) => {
      if (["node_modules", "target", ".git", "build", ".gradle"].includes(entry.name)) return [];
      const path = from ? `${from}/${entry.name}` : entry.name;
      return entry.isDirectory() ? walk(path) : [path];
    });
  return walk("").filter((path) => covered(patterns, path));
}

/** What keeps a suite from running only what a change touches, a line each: of `files`, one neither shared nor claimed
 * by a part, and one not shared that more than `most` of the parts claim. A library's guide needs no part to claim it. */
export function coarse(suite: { shared: string[]; groups: { parts: { own: string[] }[] }[] }, files: string[], most = 0.25): string[] {
  const parts = suite.groups.flatMap((g) => g.parts);
  return [...new Set(files)].flatMap((file) => {
    if (isGuide(file) || covered(suite.shared, file)) return [];
    const claims = parts.filter((p) => covered(p.own, file)).length;
    if (!claims) return [`${file} is claimed by no part: name it in the covers of the parts that test it`];
    if (claims > parts.length * most) return [`${file} runs ${claims} of the ${parts.length} parts, more than ${Math.floor(most * 100)}%: split what holds them, or say it is shared`];
    return [];
  });
}

/** A generator of numbers in [0, 1) from a seed (mulberry32). */
function numbers(from: number) {
  let a = from >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const hash = (text: string) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);

/** The groups chosen in an order from the seed. Each group's parts are in an order from the seed and its name alone, so
 * that one group run again, or the parts with some words, go in the order they went among the rest. */
export function ordered<U extends { group: { name: string; parts: P[] }; parts: P[] }, P>(chosen: U[], seed: number): U[] {
  return shuffled(chosen, numbers(seed)).map((c) => {
    const all = shuffled(c.group.parts, numbers(seed ^ hash(c.group.name)));
    return { ...c, parts: all.filter((p) => c.parts.includes(p)) };
  });
}

/** The units in the order side by side hands them out: the longest first, so that the last to end ends soonest. A part
 * is as long as it usually takes (`usual`, seconds by "<group> › <title>", as nerd hands them over); one not timed yet
 * as long as its limit (`limitOf`), which puts its group early. */
export function longestFirst<P extends { title: string }, U extends { group: { name: string }; parts: P[] }>(units: U[], usual: Record<string, number>, limitOf: (part: P) => number): U[] {
  const length = (u: U) => u.parts.reduce((s, p) => s + (usual[`${u.group.name} › ${p.title}`] ?? limitOf(p)), 0);
  return [...units].sort((a, b) => length(b) - length(a));
}

/** A pattern made a regular expression, as nerd makes it: * is any part of one name, ** any part of the path, ? one
 * character, {a,b} either, a directory covers what is in it, and ! takes back what the patterns before it took. */
function glob(given: string) {
  let p = given.trim();
  const back = p.startsWith("!");
  if (back) p = p.slice(1);
  p = p.replace(/^\.\//, "").replace(/^\//, "");
  let re = "^";
  let open = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (p.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 2;
    } else if (p.startsWith("**", i)) {
      re += ".*";
      i++;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      open++;
      re += "(?:";
    } else if (c === "}" && open > 0) {
      open--;
      re += ")";
    } else if (c === "," && open > 0) re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return { re: new RegExp(`${re}(?:/.*)?$`), back };
}

/** Each pattern made once (crux#204): a whole run of a suite of 267 parts asks `covered` of every file for every part,
 * and making each pattern again on every call spent 7.5 s of synth-exp's before Chrome started. */
const made = new Map<string, ReturnType<typeof glob>>();
const compiled = (given: string) => {
  let one = made.get(given);
  if (!one) made.set(given, (one = glob(given)));
  return one;
};

/** Whether `patterns` cover `path`: the last of them that matches it says. */
export function covered(patterns: string[], path: string): boolean {
  let yes = false;
  for (const given of patterns) {
    const { re, back } = compiled(given);
    if (re.test(path)) yes = !back;
  }
  return yes;
}

/** What the harness's own code `suite` runs on (its `sampled`) `covers` take, and what of it they miss: a suite whose test
 * covers some of it by name is one that a change to the rest would not run (crux#797). */
export function halfCovered(suite: { sampled?: string[] }, covers: string[]): { takes: string[]; misses: string[] } | null {
  const takes = (suite.sampled ?? []).filter((file) => covered(covers, file));
  const misses = (suite.sampled ?? []).filter((file) => !takes.includes(file));
  return takes.length && misses.length ? { takes, misses } : null;
}

/** One of TOML's statements, as far as its value: a blank line or a comment, a table's header, or a key and its `=`. */
const STATEMENT = /[ \t]*(?:(?:#[^\n]*)?\r?(?:\n|$)|(\[\[?[^\]\n]+\]\]?)|([^=\n]+?)[ \t]*=)/y;
/** What a TOML value is made of: a comment, a string of each kind, a bracket or a line's end, and the rest. */
const TOKEN = /#[^\n]*|"""(?:\\[^]|[^\\])*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|[[\]{}\n]|[^[\]{}\n#"']+/y;

/** The `covers` of the test called `test` in `toml`, a nerd.toml's text: null where it has no such test, or one that says
 * none and so covers all. Node reads no TOML, and the part takes no package for it, so this reads the `[[test]]` tables
 * alone, and throws at what it can't read: covers half read would look like covers that miss a file. */
export function coversIn(toml: string, test: string): string[] | null {
  type Test = { name?: string[]; covers?: string[] };
  const tests: Test[] = [];
  let table: Test | null = null;
  let at = 0;
  const next = (kind: RegExp) => {
    kind.lastIndex = at;
    const found = kind.exec(toml);
    if (!found) throw new Error(`nerd.toml, line ${toml.slice(0, at).split("\n").length}: the harness can't read it, to know what the test ${test} covers`);
    at = kind.lastIndex;
    return found;
  };
  while (at < toml.length) {
    const [, header, key] = next(STATEMENT);
    if (header) {
      table = /^\[\[\s*test\s*\]\]$/.test(header) ? {} : null;
      if (table) tests.push(table);
    }
    if (!key) continue;
    // The key's value is all to the end of the line that its last bracket closes on.
    const strings: string[] = [];
    for (let depth = 0; at < toml.length; ) {
      const [token] = next(TOKEN);
      if (token === "\n" && !depth) break;
      if (token === "[" || token === "{") depth++;
      else if (token === "]" || token === "}") depth--;
      else if (/^["']/.test(token)) strings.push(token);
    }
    if (table && (key === "name" || key === "covers")) table[key] = strings.map((s) => (s[0] === '"' ? JSON.parse(s) : s.slice(1, -1)));
  }
  return tests.find((t) => t.name?.[0] === test)?.covers ?? null;
}
