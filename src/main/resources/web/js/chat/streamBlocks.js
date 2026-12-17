// chat/streamBlocks.js — Conservative top-level Markdown block splitter for
// streaming render (P0 block-level freeze, #5183).
//
// Why: a streaming frame must only re-parse the *tail* of the accumulated
// source. The renderer can freeze every closed top-level block except the
// trailing STREAM_TAIL_BLOCKS blocks, as long as the split points are real
// top-level boundaries under Markdown block semantics. This module is the
// single source of those boundaries: pure (no DOM, no marked), line based,
// and O(n) over the scanned slice.
//
// Conservative by construction: blocks are contiguous source slices separated
// only at blank lines that are provably not inside an open construct. When in
// doubt we group MORE source into one block (a coarser freeze), never less —
// grouping extra source cannot change how marked renders those bytes, while
// splitting inside a construct could.
//
// Atomic constructs (a blank line inside them never splits):
//   - fenced code blocks (``` / ~~~, including mermaid / uicard / svg / human
//     and every other info-string fence)
//   - display math blocks (`$$ … $$`, `\[ … \]`)
//   - raw HTML blocks whose CommonMark type runs past blank lines
//     (`<pre>` / `<script>` / `<style>` / `<textarea>`, comments, PI, CDATA)
//     and legacy `<report>…</report>` blocks
//   - loose lists (blank line followed by a list marker / indented item body)
//   - blockquotes (blank line followed by a `>` line)
//   - indented code blocks (blank line followed by a 4-space/tab line)
//
// The trailing block is always returned with open=true when the source ends
// inside an unclosed fence / math / HTML / report construct; callers never
// freeze the trailing block(s) anyway (see STREAM_TAIL_BLOCKS).

/** Trailing top-level blocks kept in the re-parsed tail (never frozen). */
export const STREAM_TAIL_BLOCKS = 2;

const BLANK_RE = /^[ \t]*$/;
const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const BLOCKQUOTE_RE = /^ {0,3}>/;
const LIST_MARKER_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;
const INDENTED_RE = /^(?: {4,}|\t)/;
const LIST_CONTINUATION_RE = /^(?: {2,}|\t)/;
const HTML_RAW_OPEN_RE = /^ {0,3}<(pre|script|style|textarea)(?=[\s>]|$)/i;
const HTML_COMMENT_OPEN_RE = /^ {0,3}<!--/;
const HTML_PI_OPEN_RE = /^ {0,3}<\?/;
const HTML_CDATA_OPEN_RE = /^ {0,3}<!\[CDATA\[/;
const INLINE_CODE_RE = /(`+)[\s\S]*?\1/g;

/**
 * @typedef {{ start: number, end: number, open: boolean }} StreamBlock
 * @typedef {{ start: number, end: number, text: string }} SourceLine
 * @typedef {{ char: string, len: number }} FenceState
 */

/**
 * Split source into lines carrying absolute offsets. Line `text` excludes the
 * trailing `\r?\n`; `end` is the offset just past the terminator (or EOF).
 * @param {string} text
 * @param {number} fromOffset
 * @returns {SourceLine[]}
 */
function splitLines(text, fromOffset) {
  /** @type {SourceLine[]} */
  const lines = [];
  let start = fromOffset;
  for (let i = fromOffset; i < text.length; i++) {
    if (text[i] !== '\n') continue;
    const raw = text.slice(start, i);
    lines.push({ start, end: i + 1, text: raw.endsWith('\r') ? raw.slice(0, -1) : raw });
    start = i + 1;
  }
  if (start < text.length) {
    lines.push({ start, end: text.length, text: text.slice(start) });
  }
  return lines;
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function isBlank(line) {
  return BLANK_RE.test(line);
}

/**
 * Fence opening detector (CommonMark): 0-3 spaces + 3+ backticks/tildes;
 * a backtick fence's info string may not contain a backtick.
 * @param {string} line
 * @returns {FenceState|null}
 */
function fenceOpen(line) {
  const m = FENCE_OPEN_RE.exec(line);
  if (!m) return null;
  const run = m[2];
  if (run[0] === '`' && m[3].includes('`')) return null;
  return { char: run[0], len: run.length };
}

/**
 * @param {string} line
 * @param {FenceState} open
 * @returns {boolean}
 */
function fenceClose(line, open) {
  const m = FENCE_CLOSE_RE.exec(line);
  return !!m && m[1][0] === open.char && m[1].length >= open.len;
}

/**
 * If `line` opens a raw HTML block that can span blank lines, return its
 * closing token (lowercase); otherwise null. A construct closed on the same
 * line never opens a mode.
 * @param {string} line
 * @returns {string|null}
 */
function htmlSpecialClose(line) {
  const rawOpen = HTML_RAW_OPEN_RE.exec(line);
  if (rawOpen) {
    const close = '</' + rawOpen[1].toLowerCase() + '>';
    return line.toLowerCase().includes(close) ? null : close;
  }
  if (HTML_COMMENT_OPEN_RE.test(line)) {
    return line.indexOf('-->') !== -1 ? null : '-->';
  }
  if (HTML_PI_OPEN_RE.test(line)) {
    return line.indexOf('?>') !== -1 ? null : '?>';
  }
  if (HTML_CDATA_OPEN_RE.test(line)) {
    return line.indexOf(']]>') !== -1 ? null : ']]>';
  }
  return null;
}

/**
 * Display-math delimiter state implied by one top-level line. Inline code
 * spans are stripped first so `` `$$` `` never opens a math block.
 * @param {string} line
 * @returns {'$$'|'\\]'|null}
 */
function mathOpenAfterLine(line) {
  const s = line.replace(INLINE_CODE_RE, '');
  const dd = (s.match(/\$\$/g) || []).length;
  if (dd % 2 === 1) return '$$';
  const openBracket = (s.match(/\\\[/g) || []).length;
  const closeBracket = (s.match(/\\\]/g) || []).length;
  if (openBracket > closeBracket) return '\\]';
  return null;
}

/**
 * Net legacy `<report>` tag balance on one line (outside fences).
 * @param {string} line
 * @returns {number}
 */
function reportBalanceDelta(line) {
  if (line.indexOf('<report') === -1 && line.indexOf('</report') === -1) return 0;
  return (line.match(/<report>/g) || []).length - (line.match(/<\/report>/g) || []).length;
}

/**
 * Whether a loose list continues after a blank line: the next non-blank line
 * must be another list marker or an indented continuation of an item body.
 * Unindented prose after a blank line ends the list (CommonMark).
 * @param {string} line
 * @returns {boolean}
 */
function listContinuesAfterBlank(line) {
  return LIST_MARKER_RE.test(line) || LIST_CONTINUATION_RE.test(line);
}

/**
 * @param {SourceLine[]} lines
 * @param {number} index blank line index
 * @returns {string|null} text of the next non-blank line, or null at EOF
 */
function nextNonBlankText(lines, index) {
  for (let i = index + 1; i < lines.length; i++) {
    if (!isBlank(lines[i].text)) return lines[i].text;
  }
  return null;
}

/**
 * Split `text` from `fromOffset` (must sit at a line start) into top-level
 * block slices. Blocks are contiguous non-blank line ranges in source order;
 * blank separator lines are not part of any slice. The last block always ends
 * at `text.length` so nothing trailing is dropped from the tail render.
 * @param {string} text
 * @param {number} [fromOffset]
 * @returns {StreamBlock[]}
 */
export function splitStreamBlocks(text, fromOffset = 0) {
  const src = String(text == null ? '' : text);
  const from = Math.max(0, Math.min(fromOffset, src.length));
  const lines = splitLines(src, from);
  /** @type {StreamBlock[]} */
  const blocks = [];
  let blockStart = -1;
  let blockEnd = -1;
  /** @type {'none'|'fence'|'math'|'html'|'report'} */
  let mode = 'none';
  /** @type {FenceState|null} */
  let fence = null;
  /** @type {string|null} */
  let mathClose = null;
  /** @type {string|null} */
  let htmlClose = null;
  let inQuote = false;
  let inList = false;
  let inIndented = false;
  let reportDepth = 0;
  let prevBlank = true;

  const closeBlock = () => {
    if (blockStart < 0) return;
    blocks.push({ start: blockStart, end: blockEnd, open: false });
    blockStart = -1;
    blockEnd = -1;
    inQuote = false;
    inList = false;
    inIndented = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const raw = line.text;

    if (mode === 'fence') {
      blockEnd = line.end;
      if (fence && fenceClose(raw, fence)) { mode = 'none'; fence = null; }
      prevBlank = false;
      continue;
    }
    if (mode === 'math') {
      blockEnd = line.end;
      if (mathClose && raw.includes(mathClose)) { mode = 'none'; mathClose = null; }
      prevBlank = false;
      continue;
    }
    if (mode === 'html') {
      blockEnd = line.end;
      if (htmlClose && raw.toLowerCase().includes(htmlClose)) { mode = 'none'; htmlClose = null; }
      prevBlank = false;
      continue;
    }
    if (mode === 'report') {
      blockEnd = line.end;
      reportDepth += reportBalanceDelta(raw);
      if (reportDepth <= 0) { mode = 'none'; reportDepth = 0; }
      prevBlank = false;
      continue;
    }

    if (isBlank(raw)) {
      if (blockStart >= 0) {
        const next = nextNonBlankText(lines, i);
        const continues = next !== null && (
          (inQuote && BLOCKQUOTE_RE.test(next)) ||
          (inList && listContinuesAfterBlank(next)) ||
          (inIndented && INDENTED_RE.test(next))
        );
        if (!continues) closeBlock();
      }
      prevBlank = true;
      continue;
    }

    if (blockStart < 0) {
      blockStart = line.start;
      blockEnd = line.end;
      inQuote = false;
      inList = false;
      inIndented = false;
    }
    blockEnd = line.end;

    const fo = fenceOpen(raw);
    if (fo) {
      mode = 'fence';
      fence = fo;
      prevBlank = false;
      continue;
    }
    const hc = htmlSpecialClose(raw);
    if (hc) {
      mode = 'html';
      htmlClose = hc;
      prevBlank = false;
      continue;
    }
    const reportDelta = reportBalanceDelta(raw);
    if (reportDelta > 0) {
      mode = 'report';
      reportDepth = reportDelta;
      prevBlank = false;
      continue;
    }
    const mo = mathOpenAfterLine(raw);
    if (mo) {
      mode = 'math';
      mathClose = mo;
    }

    if (BLOCKQUOTE_RE.test(raw)) inQuote = true;
    if (LIST_MARKER_RE.test(raw)) inList = true;
    if (INDENTED_RE.test(raw) && (prevBlank || inIndented)) inIndented = true;
    prevBlank = false;
  }

  if (blockStart >= 0) {
    blocks.push({ start: blockStart, end: src.length, open: mode !== 'none' });
  }
  return blocks;
}
