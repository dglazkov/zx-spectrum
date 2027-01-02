// Shared Cargo.lock and Cargo.toml parsing and change-narrowing helpers for the test runners that choose their own
// parts (z80/run.mjs, wasm/run.mjs, corpus/run.mjs, build.mjs, page/suite.mjs). Kept outside web/tests/parts.mjs so
// edits here only run web-unit and each runner's representative sampling parts rather than full suites (#78).
//
// Pure JavaScript with no node_modules dependency, so plain `node` runners and `tsx` suites both import it directly.

/** Known Cargo profile names; any other profile table fails safe to running all parts. */
export const KNOWN_PROFILES = new Set(['dev', 'test', 'release', 'server', 'bench']);

// --- Cargo.lock parsing and reachability ----------------------------------------------------------------------------

/** Parses Cargo.lock into a Map keyed by `name version` (or `name` if version is absent): package name, trimmed block
 * text, and dependencies as `[name]` or `[name, version]` tuples. Handles LF and CRLF and ignores malformed quotes. */
export function parseLock(text) {
  const packages = new Map();
  for (const block of (text ?? '').split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    if (!name) continue;
    const rawDeps = /^dependencies = \[([^\]]*)\]/m.exec(block)?.[1] ?? '';
    const deps = [...rawDeps.matchAll(/"([^"]+)"/g)]
      .map(([, dep]) => dep.trim().split(/\s+/).slice(0, 2))
      .filter(([depName]) => depName);
    packages.set(version ? `${name} ${version}` : name, { name, entry: block.trim(), deps });
  }
  return packages;
}

/** Package keys (from `parseLock`) each named root transitively reaches, itself included. Exact `name version` when a
 * version is given; all matching keys for `name` when unversioned. */
export function reachOf(packages, roots) {
  const keys = ([name, version]) => {
    if (version) return packages.has(`${name} ${version}`) ? [`${name} ${version}`] : [];
    return [...packages.keys()].filter((k) => packages.get(k).name === name);
  };
  const reach = {};
  for (const rootName of roots) {
    const seen = new Set();
    const stack = keys([rootName]);
    while (stack.length) {
      const k = stack.pop();
      if (!k || seen.has(k) || !packages.has(k)) continue;
      seen.add(k);
      for (const dep of packages.get(k).deps) for (const next of keys(dep)) stack.push(next);
    }
    reach[rootName] = seen;
  }
  return reach;
}

/** Package names (ignoring versions) each root transitively reaches across all non-null lock texts. */
export function madeOfByRoot(roots, ...locks) {
  const out = Object.fromEntries(roots.map((root) => [root, new Set()]));
  for (const lock of locks) {
    if (lock === null || lock === undefined) continue;
    const packages = parseLock(lock);
    const reach = reachOf(packages, roots);
    for (const root of roots) {
      for (const k of reach[root]) out[root].add(packages.get(k).name);
    }
  }
  return out;
}

/** Union of package names (ignoring versions) any of `roots` transitively reaches across all non-null lock texts. */
export function madeOf(roots, ...locks) {
  const byRoot = madeOfByRoot(roots, ...locks);
  const union = new Set();
  for (const root of roots) {
    for (const name of byRoot[root]) union.add(name);
  }
  return union;
}

/** Compares `before` and `after` Cargo.lock texts for `roots`. Returns `null` when either lock is missing or parses to
 * zero packages (fail safe); otherwise returns `{ byRoot, names }` where `byRoot[root]` is true if a changed package
 * is reached by `root` in either revision and `names` lists the unique reached package names that changed. */
export function lockChanges(before, after, roots) {
  if (before === null || after === null) return null;
  const [old, now] = [parseLock(before), parseLock(after)];
  if (!old.size || !now.size) return null;
  const changed = [...new Set([...old.keys(), ...now.keys()])].filter((k) => old.get(k)?.entry !== now.get(k)?.entry);
  const reaches = [reachOf(old, roots), reachOf(now, roots)];
  const byRoot = {};
  for (const root of roots) {
    byRoot[root] = changed.some((k) => reaches.some((reach) => reach[root].has(k)));
  }
  const names = [
    ...new Set(
      changed
        .filter((k) => reaches.some((reach) => roots.some((root) => reach[root].has(k))))
        .map((k) => (now.get(k) ?? old.get(k)).name),
    ),
  ];
  return { byRoot, names };
}

// --- Cargo.toml parsing and change classification -------------------------------------------------------------------

/** Strips comments outside TOML quotes and counts bracket balance left open on the line. */
function bareTomlLine(line) {
  let text = '';
  let open = 0;
  for (const [token] of line.matchAll(/"(?:\\.|[^"\\])*"|'[^']*'|./g)) {
    if (token === '#') break;
    if (token === '[' || token === '{') open++;
    if (token === ']' || token === '}') open--;
    text += token;
  }
  return { text: text.trim(), open };
}

/** Parses a Cargo.toml into a Map of `table.key` -> raw value text with comments removed, or null for syntax not
 * handled here (multiline strings, arrays of tables, unclosed brackets, malformed lines). */
export function tomlEntries(toml) {
  if (toml === null || toml === undefined || /"""|'''/.test(toml)) return null;
  const found = new Map();
  let table = '';
  const lines = toml.split('\n').map(bareTomlLine);
  for (let i = 0; i < lines.length; i++) {
    let { text, open } = lines[i];
    if (!text) continue;
    const header = /^\[([^[\]]+)\]$/.exec(text)?.[1];
    if (header) {
      table = `${header.trim()}.`;
      continue;
    }
    while (open > 0 && ++i < lines.length) {
      text += ` ${lines[i].text}`;
      open += lines[i].open;
    }
    const [, key, value] = /^([^=[\]]+?)\s*=\s*(.+)$/.exec(text) ?? [];
    if (!key || open !== 0) return null;
    found.set(table + key, value);
  }
  return found;
}

/** The package name declared in a crate's Cargo.toml, or undefined if absent. */
export function packageName(toml) {
  return /^name = "([^"]+)"$/m.exec(toml ?? '')?.[1];
}

/** Workspace member directory paths from a Cargo.toml, ignoring comments; empty if absent or unparseable. */
export function memberDirs(toml) {
  const value = tomlEntries(toml)?.get('workspace.members') ?? '';
  return [...value.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] ?? m[2]);
}

/** Parses a TOML key under `profile.<name>.*` into `{ profile, pkg }` (or null if not under `profile.`).
 * `pkg` is the crate name for single-package overrides (bare, double- or single-quoted, or `name:ver` / `name@ver`
 * specs), and `null` when the entry applies to the whole profile (`package."*"`, `package.'*'`, `build-override`,
 * glob/URL package specs, or malformed specs). */
export function parseProfileKey(key) {
  const m = /^profile\.([\w-]+)\.(.+)$/.exec(key);
  if (!m) return null;
  const [, profile, rest] = m;
  if (!rest.startsWith('package.')) return { profile, pkg: null };
  const pkgMatch = /^package\.("[^"]*"|'[^']*'|[\w-]+)(?:\s*\.|$)/.exec(rest);
  if (!pkgMatch) return { profile, pkg: null };
  const spec = pkgMatch[1].replace(/^["']|["']$/g, '');
  if (spec === '*') return { profile, pkg: null };
  const specMatch = /^([\w-]+)(?:[:@][0-9A-Za-z._+-]+)?$/.exec(spec);
  if (!specMatch) return { profile, pkg: null };
  return { profile, pkg: specMatch[1] };
}

function inlinePackageName(value) {
  const m = /\bpackage\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(value ?? '');
  return m ? (m[1] ?? m[2]) : null;
}

function quotedPackageValue(value) {
  const m = /^(?:"([^"]+)"|'([^']+)')$/.exec((value ?? '').trim());
  return m ? (m[1] ?? m[2]) : null;
}

/** Classifies every differing entry between `before` and `after` workspace Cargo.toml texts.
 * `named(dir)` returns the package names a member directory's Cargo.toml has had (empty fails safe).
 * Returns `{ all: why }` when unreadable, an unknown key/profile changes, or a member cannot be placed;
 * otherwise `{ changes }` with items `{ kind: 'names', names, dir | dependency }` or `{ kind: 'profile', profile, pkg, key }`. */
export function manifestChanges(before, after, named) {
  if (before === null || after === null) return { all: 'as it was cannot be read' };
  const [a, b] = [tomlEntries(before), tomlEntries(after)];
  if (!a || !b) return { all: 'which cannot be read for what changed' };
  const changes = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [old, now] = [a.get(key), b.get(key)];
    if (old === now) continue;
    if (key === 'workspace.members') {
      const dirs = (value) => [...(value ?? '').matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] ?? m[2]);
      const [wasDirs, isDirs] = [dirs(old), dirs(now)];
      for (const dir of [...wasDirs.filter((d) => !isDirs.includes(d)), ...isDirs.filter((d) => !wasDirs.includes(d))]) {
        const names = named(dir);
        if (!names.length) return { all: `whose member ${dir} cannot be placed` };
        changes.push({ kind: 'names', names, dir });
      }
      continue;
    }
    const depMatch = /^workspace\.dependencies\.("[^"]+"|'[^']+'|[\w-]+)(?:\.(.+))?$/.exec(key);
    if (depMatch) {
      const [, rawDep, subKey] = depMatch;
      const dep = rawDep.replace(/^["']|["']$/g, '');
      const names = new Set([dep]);
      if (!subKey) {
        for (const v of [old, now]) {
          const renamed = inlinePackageName(v);
          if (renamed) names.add(renamed);
        }
      } else if (subKey === 'package') {
        for (const v of [old, now]) {
          const renamed = quotedPackageValue(v);
          if (renamed) names.add(renamed);
        }
      } else {
        const siblingKey = `workspace.dependencies.${rawDep}.package`;
        for (const v of [a.get(siblingKey), b.get(siblingKey)]) {
          const renamed = quotedPackageValue(v);
          if (renamed) names.add(renamed);
        }
      }
      changes.push({ kind: 'names', names: [...names], dependency: dep });
      continue;
    }
    const prof = parseProfileKey(key);
    if (!prof || !KNOWN_PROFILES.has(prof.profile)) {
      return { all: `whose ${key} they all stand on` };
    }
    changes.push({ kind: 'profile', profile: prof.profile, pkg: prof.pkg, key });
  }
  return { changes };
}
