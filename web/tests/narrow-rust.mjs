// Shared Rust source lexing, top-level item splitting, unit parsing, and crates/unzip/src/lib.rs surface-guard helpers
// for the test runners that narrow Rust files (corpus/run.mjs, page/suite.mjs). Kept outside web/tests/parts.mjs so
// edits here only run web-unit and each runner's representative sampling parts rather than full suites (#78).
//
// Pure JavaScript with no node_modules dependency, so plain `node` runners and `tsx` suites both import it directly.

/** Scans Rust source into comment-free views:
 * - `withStrings`: comments replaced by spaces, string/char literals kept.
 * - `codeOnly`: comments replaced by spaces, string/char literal bodies blanked to spaces.
 * - `strings`: array of string literal bodies found in the source. */
export function lexRust(source) {
  let withStrings = '';
  let codeOnly = '';
  const strings = [];
  const n = source.length;
  let i = 0;

  while (i < n) {
    const c = source[i];
    const next = source[i + 1];

    // Line comment
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        withStrings += ' ';
        codeOnly += ' ';
        i++;
      }
      continue;
    }

    // Nested block comment
    if (c === '/' && next === '*') {
      let depth = 1;
      withStrings += '  ';
      codeOnly += '  ';
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth++;
          withStrings += '  ';
          codeOnly += '  ';
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          withStrings += '  ';
          codeOnly += '  ';
          i += 2;
        } else {
          const ch = source[i] === '\n' ? '\n' : ' ';
          withStrings += ch;
          codeOnly += ch;
          i++;
        }
      }
      continue;
    }

    // Raw string: r"...", r#"..."#, br#"..."#
    const rawMatch = (c === 'r' && (next === '"' || next === '#')) || (c === 'b' && next === 'r' && (source[i + 2] === '"' || source[i + 2] === '#'));
    if (rawMatch) {
      const start = i;
      i += c === 'b' ? 2 : 1;
      let hashes = 0;
      while (i < n && source[i] === '#') {
        hashes++;
        i++;
      }
      if (source[i] === '"') {
        i++;
        const bodyStart = i;
        const close = `"${'#'.repeat(hashes)}`;
        const end = source.indexOf(close, i);
        if (end !== -1) {
          strings.push(source.slice(bodyStart, end));
          const full = source.slice(start, end + close.length);
          withStrings += full;
          codeOnly += full.replace(/[^\n]/g, ' ');
          i = end + close.length;
          continue;
        }
      }
      i = start;
    }

    // Normal or byte string literal: "...", b"..."
    if (c === '"' || (c === 'b' && next === '"')) {
      const start = i;
      i += c === 'b' ? 2 : 1;
      const bodyStart = i;
      while (i < n && source[i] !== '"') {
        if (source[i] === '\\' && i + 1 < n) i += 2;
        else i++;
      }
      strings.push(source.slice(bodyStart, i));
      if (i < n) i++;
      const full = source.slice(start, i);
      withStrings += full;
      codeOnly += full.replace(/[^\n]/g, ' ');
      continue;
    }

    // Char literal (avoid confusing lifetimes like `'static` or `'a`)
    if (c === "'" && i + 1 < n) {
      if (source[i + 1] === '\\') {
        let j = i + 2;
        while (j < n && source[j] !== "'" && j - i < 12) j++;
        if (j < n && source[j] === "'") {
          const lit = source.slice(i, j + 1);
          withStrings += lit;
          codeOnly += lit.replace(/[^\n]/g, ' ');
          i = j + 1;
          continue;
        }
      } else if (i + 2 < n && source[i + 2] === "'") {
        const lit = source.slice(i, i + 3);
        withStrings += lit;
        codeOnly += lit.replace(/[^\n]/g, ' ');
        i += 3;
        continue;
      }
    }

    withStrings += c;
    codeOnly += c;
    i++;
  }
  return { withStrings, codeOnly, strings };
}

/** Collapses runs of whitespace and trims ends. */
export const normalizeWs = (s) => s.replace(/\s+/g, ' ').trim();

/** All identifier tokens appearing in `code`. */
export const idents = (code) => new Set(code.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? []);

/** Splits comment-stripped Rust source into top-level chunks ending at `;` or closing `}` at depth 0, attaching
 * leading outer `#[...]` attributes to the item they precede. */
export function splitTopLevelItems(source) {
  const { withStrings, codeOnly } = lexRust(source);
  const chunks = [];
  let start = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let pendingAttrs = [];

  const flush = (end) => {
    const trimmedWith = withStrings.slice(start, end).trim();
    const trimmedCode = codeOnly.slice(start, end).trim();
    if (trimmedWith) {
      if (/^#\[(?!\[)/.test(trimmedCode) && !/[;{}]/.test(trimmedCode.slice(trimmedCode.indexOf(']') + 1))) {
        pendingAttrs.push({ withStrings: trimmedWith, codeOnly: trimmedCode });
      } else {
        const prefixWith = pendingAttrs.map((a) => a.withStrings).join('\n');
        const prefixCode = pendingAttrs.map((a) => a.codeOnly).join('\n');
        pendingAttrs = [];
        chunks.push({
          withStrings: prefixWith ? `${prefixWith}\n${trimmedWith}` : trimmedWith,
          codeOnly: prefixCode ? `${prefixCode}\n${trimmedCode}` : trimmedCode,
        });
      }
    }
    start = end;
  };

  for (let i = 0; i < codeOnly.length; i++) {
    const ch = codeOnly[i];
    if (ch === '{') brace++;
    else if (ch === '}') {
      brace--;
      if (brace === 0 && paren === 0 && bracket === 0) {
        let end = i + 1;
        while (end < codeOnly.length && codeOnly[end] === ' ') end++;
        if (codeOnly[end] === ';') end++;
        flush(end);
        i = end - 1;
      }
    } else if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') {
      bracket--;
      if (brace === 0 && paren === 0 && bracket === 0) {
        // Standalone inner `#![...];` or outer `#[...]` attribute.
        const seg = codeOnly.slice(start, i + 1).trim();
        if (/^#\[/.test(seg) || /^#!\[/.test(seg)) {
          let end = i + 1;
          while (end < codeOnly.length && codeOnly[end] === ' ') end++;
          if (codeOnly[end] === ';') end++;
          flush(end);
          i = end - 1;
        }
      }
    } else if (ch === ';' && brace === 0 && paren === 0 && bracket === 0) {
      flush(i + 1);
    }
  }
  flush(codeOnly.length);
  if (pendingAttrs.length) {
    chunks.push({
      withStrings: pendingAttrs.map((a) => a.withStrings).join('\n'),
      codeOnly: pendingAttrs.map((a) => a.codeOnly).join('\n'),
    });
  }
  return chunks;
}

/** Splits leading outer `#[...]` attributes from the declaration code that follows. */
export function splitAttrHeader(chunk) {
  const m = /^((?:#\[[^\]]*\]\s*)*)(.*)$/s.exec(chunk.codeOnly);
  return { attrs: normalizeWs(m?.[1] ?? ''), declCode: m?.[2] ?? chunk.codeOnly };
}

/** Splits a Rust module into preamble (inner attrs / use statements) and a Map of unit keys (`fn foo`, `const BAR`,
 * `impl Type::method`, `test:tests`), failing with `{ error }` on non-test modules, malformed impls, duplicates, or
 * unrecognized top-level items. */
export function parseRustUnits(source) {
  const chunks = splitTopLevelItems(source);
  const preamble = [];
  const units = new Map();
  const put = (key, text) => {
    if (units.has(key)) return `defines ${key} more than once`;
    units.set(key, text);
    return null;
  };

  for (const chunk of chunks) {
    const { attrs, declCode } = splitAttrHeader(chunk);
    if (/^(?:#!\[|pub\s+use\b|use\b)/.test(declCode)) {
      preamble.push(normalizeWs(chunk.withStrings));
      continue;
    }
    const modMatch = /^mod\s+(\w+)\b/.exec(declCode);
    if (modMatch) {
      if (/^#\[\s*cfg\s*\(\s*test\s*\)\s*\]$/.test(attrs)) {
        const err = put(`test:${modMatch[1]}`, normalizeWs(chunk.withStrings));
        if (err) return { error: err };
        continue;
      }
      return { error: `has non-test module ${modMatch[1]}` };
    }
    const implMatch = /^impl\s+(\w+)\s*\{/.exec(declCode);
    if (implMatch) {
      const typeName = implMatch[1];
      const openAt = chunk.codeOnly.indexOf('{');
      const closeAt = chunk.codeOnly.lastIndexOf('}');
      if (openAt === -1 || closeAt <= openAt) return { error: `has malformed impl ${typeName}` };
      const bodyWith = chunk.withStrings.slice(openAt + 1, closeAt);
      for (const inner of splitTopLevelItems(bodyWith)) {
        const innerDecl = splitAttrHeader(inner).declCode;
        const fnMatch = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)?fn\s+(\w+)/.exec(innerDecl);
        if (!fnMatch) return { error: `has unexpected item in impl ${typeName}` };
        const err = put(`impl ${typeName}::${fnMatch[1]}`, normalizeWs(inner.withStrings));
        if (err) return { error: err };
      }
      continue;
    }
    const itemMatch = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)?(fn|const|static|struct|enum|type)\s+(\w+)/.exec(declCode);
    if (!itemMatch) return { error: 'has unrecognized top-level item' };
    const err = put(`${itemMatch[1]} ${itemMatch[2]}`, normalizeWs(chunk.withStrings));
    if (err) return { error: err };
  }
  return { preamble: preamble.join('\n'), units };
}

// --- crates/unzip/src/lib.rs surface guard (shared by corpus/run.mjs and page/suite.mjs) -----------------------------

const LOCAL_HEADER_ALLOWED = new Set(['const', 'LOCAL_HEADER', 'u32']);
const EOCD_ALLOWED = new Set(['const', 'END_OF_CENTRAL_DIRECTORY', 'u32']);
const IS_ZIP_ALLOWED = new Set(['pub', 'fn', 'is_zip', 'data', 'u8', 'bool', 'len', 'matches', 'le32', 'Some', 'LOCAL_HEADER', 'END_OF_CENTRAL_DIRECTORY']);
const LE32_ALLOWED = new Set(['fn', 'le32', 'data', 'u8', 'at', 'usize', 'Option', 'u32', 'Some', 'from_le_bytes', 'get', 'checked_add', 'try_into', 'ok']);

/** Extracts the normalized public surface that non-zip callers of crates/unzip/src/lib.rs execute (`is_zip`, `le32`,
 * `LOCAL_HEADER`, `END_OF_CENTRAL_DIRECTORY`, and module/use/type/extern/macro declarations). Rejects unexpected
 * identifiers inside any of those items, returning `{ error }` so callers fail wide. */
export function unzipSurface(source) {
  const chunks = splitTopLevelItems(source);
  const keep = [];
  let sawIsZip = false;
  let sawLe32 = false;
  let sawLocal = false;
  let sawEocd = false;

  for (const chunk of chunks) {
    const { declCode } = splitAttrHeader(chunk);
    if (/^(?:#!\[|(?:pub(?:\([^)]*\))?\s+)?(?:use|mod|type|extern)\b|macro_rules!)/.test(declCode)) {
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^const\s+LOCAL_HEADER\b/.test(declCode)) {
      const bad = [...idents(declCode)].filter((t) => !LOCAL_HEADER_ALLOWED.has(t));
      if (bad.length) return { error: `LOCAL_HEADER references ${bad.join(', ')}` };
      sawLocal = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^const\s+END_OF_CENTRAL_DIRECTORY\b/.test(declCode)) {
      const bad = [...idents(declCode)].filter((t) => !EOCD_ALLOWED.has(t));
      if (bad.length) return { error: `END_OF_CENTRAL_DIRECTORY references ${bad.join(', ')}` };
      sawEocd = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^pub\s+fn\s+is_zip\b/.test(declCode)) {
      const bad = [...idents(declCode)].filter((t) => !IS_ZIP_ALLOWED.has(t));
      if (bad.length) return { error: `is_zip references ${bad.join(', ')}` };
      sawIsZip = true;
      keep.push(normalizeWs(chunk.withStrings));
      continue;
    }
    if (/^fn\s+le32\b/.test(declCode)) {
      const bad = [...idents(declCode)].filter((t) => !LE32_ALLOWED.has(t));
      if (bad.length) return { error: `le32 references ${bad.join(', ')}` };
      sawLe32 = true;
      keep.push(normalizeWs(chunk.withStrings));
    }
  }
  if (!sawIsZip || !sawLe32 || !sawLocal || !sawEocd) {
    return { error: 'missing is_zip, le32, LOCAL_HEADER, or END_OF_CENTRAL_DIRECTORY' };
  }
  return { text: keep.join('\n') };
}
