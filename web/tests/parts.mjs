// What the tests that choose their own parts share (web-build's build.mjs, wasm's wasm/run.mjs, cards' wasm/cards.mjs):
// a test's covers as nerd.toml has them, whether patterns take a file as nerd matches them, a file as it was, and what
// would keep a test from running only what a change touches. Each runner has its own parts, what they share, and how it
// chooses. It is in the covers of all three and shared by every part of each, so a change here runs them whole.
//
// crux's harness has its own of these for the suites it runs (crux/chrome/choose.ts), and they are not taken from there:
// nerd's takes of crux change that file often, and each take would run all three whole (#53).

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repository = fileURLToPath(new URL('../..', import.meta.url));

/** A pattern as nerd matches it: * is any part of one name, ** any part of the path, {a,b} either, a directory covers
 * what is in it, and ! takes back what came before it. */
function glob(given) {
  const back = given.startsWith('!');
  const p = back ? given.slice(1) : given;
  let re = '';
  for (let i = 0; i < p.length; i++) {
    if (p.startsWith('**/', i)) (re += '(?:.*/)?'), (i += 2);
    else if (p.startsWith('**', i)) (re += '.*'), i++;
    else if (p[i] === '*') re += '[^/]*';
    else if (p[i] === '{') re += '(?:';
    else if (p[i] === '}') re += ')';
    else if (p[i] === ',') re += '|';
    else re += p[i].replace(/[.+?^$()|[\]\\]/g, '\\$&');
  }
  return { re: new RegExp(`^${re}(?:/.*)?$`), back };
}

/** Whether `patterns` cover `path`: the last of them that matches it says. */
export function covered(patterns, path) {
  let yes = false;
  for (const given of patterns) {
    const { re, back } = glob(given);
    if (re.test(path)) yes = !back;
  }
  return yes;
}

/** The covers of the test called `test`, as nerd.toml has them. */
export function covers(test) {
  const toml = readFileSync(join(repository, 'nerd.toml'), 'utf8');
  const table = toml.split(/^\[\[test\]\]$/m).find((t) => t.split('\n').includes(`name = "${test}"`));
  const line = table && /^covers = (\[.*\])$/m.exec(table)?.[1];
  if (!line) throw new Error(`nerd.toml has no covers for ${test}`);
  return JSON.parse(line);
}

/** The files under the repository that `patterns` take, what is built or installed left out. */
export function claimable(patterns) {
  const walk = (from) =>
    readdirSync(join(repository, from), { withFileTypes: true }).flatMap((entry) => {
      const path = from ? `${from}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) return [path];
      return ['node_modules', 'target', '.git', 'dist', 'out'].includes(entry.name) ? [] : walk(path);
    });
  return walk('').filter((path) => covered(patterns, path));
}

/** A file as it was at `base`, or null where it was not, or cannot be read. */
export function was(base, file) {
  try {
    return execFileSync('git', ['show', `${base}:./${file}`], { cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  } catch {
    return null;
  }
}

/** What keeps a test from running only what a change touches, a line each: of `files`, one that is not `shared`, `read`
 * for its change nor claimed by one of `parts`, and one not shared that more than `most` of the parts claim.
 * `unclaimed` says what is wrong with a file nothing claims, and what to do about it. */
export function coarse(files, { shared, read = [], parts, most, unclaimed = 'is claimed by no part: name it in the claims of the parts that test it' }) {
  return [...new Set(files)].flatMap((file) => {
    if (covered(shared, file) || read.includes(file)) return [];
    const claims = parts.filter((p) => covered(p.claims, file)).length;
    if (!claims) return [`${file} ${unclaimed}`];
    if (claims > parts.length * most) return [`${file} runs ${claims} of the ${parts.length} parts: split what holds them, or say it is shared`];
    return [];
  });
}
