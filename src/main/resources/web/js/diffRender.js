// diffRender.js — pure HTML renderers for unified diff bodies.
//
// Zero imports, zero DOM access at module scope: the render core is consumable
// from plain Node (fixture checks) as well as the browser.
//
// Wire contract (GET /api/projects/<name>/flow-map/nodes/<nodeId>/file-changes):
//   { nodeId, generatedAt, root, files: [{ path, changeType, added, removed,
//     source, diffText?, degradedReason? }] }
//   changeType ∈ added | modified | deleted; source ∈ git | tool-ledger.
//   diffText is a unified diff body (hunk headers + " "/"-"/"+" lines). Entries
//   without diffText carry degradedReason (file-too-large / binary-file /
//   diff-too-large / git-diff-unavailable ...) — rendered as counts-only rows.

/** HTML-escape a string (mirrors flowHelpers.esc; duplicated here to keep this
 *  module dependency-free for the Node-side fixture check). */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** One diff line → its row kind. Single source for BOTH consumers that
 *  classify lines: [[parseUnifiedDiff]] (whole-body, small faces) and the
 *  streaming Canvas renderer (diffCanvas.js, huge bodies — walks the string
 *  line-by-line instead of materializing a rows array first).
 *  二次加载清剿批 2026-10-24（作者报障「点 diff … 在 canvas 打开的体验还是很慢，
 *  甚至点了没反应」）：抽出来就是为了那条腿不再先全量 split 再渲染。 */
/** @returns {'hunk'|'add'|'del'|'ctx'|'meta'} */
export function classifyDiffLine(line) {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+++') || line.startsWith('---')) return 'meta';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  if (line.startsWith('\\')) return 'meta';
  return 'ctx';
}

/** Row model for one unified diff body.
 *  @returns {Array<{kind: 'hunk'|'add'|'del'|'ctx'|'meta', text: string}>} */
export function parseUnifiedDiff(diffText) {
  /** @type {Array<{kind: 'hunk'|'add'|'del'|'ctx'|'meta', text: string}>} */
  const rows = [];
  for (const line of String(diffText ?? '').split('\n')) {
    rows.push({ kind: classifyDiffLine(line), text: line });
  }
  return rows;
}

/** True when the text looks like a unified diff body (has at least one hunk header). */
export function looksLikeUnifiedDiff(diffText) {
  return /@@ -\d+(,\d+)? \+\d+(,\d+)? @@/.test(String(diffText ?? ''));
}

/** CSS class for one parsed diff row (single source for both the string
 *  renderer below and the chunked Canvas renderer in diffCanvas.js). */
export function diffRowClass(kind) {
  return kind === 'hunk' ? 'nf-diff-hunk'
    : kind === 'add' ? 'nf-diff-add'
    : kind === 'del' ? 'nf-diff-del'
    : kind === 'meta' ? 'nf-diff-meta'
    : 'nf-diff-ctx';
}

/** One parsed row → its HTML div (shared by renderDiffHtml and diffCanvas.js). */
export function diffRowHtml(r) {
  return `<div class="nf-diff-row ${diffRowClass(r.kind)}">${esc(r.text) || '&nbsp;'}</div>`;
}

/** Render one unified diff body into colored rows (+ green / − red / hunk header). */
export function renderDiffHtml(diffText) {
  const rows = parseUnifiedDiff(diffText);
  if (!rows.length) return '';
  return `<div class="nf-diff"><pre class="nf-diff-body">${rows.map(diffRowHtml).join('')}</pre></div>`;
}

/** Normalize one `---` / `+++` header path: drop the tab-separated timestamp,
 *  surrounding quotes and git's `a/` / `b/` prefix; `/dev/null` → ''. */
function diffHeaderPath(raw) {
  let p = String(raw ?? '').split('\t')[0].trim();
  if (!p || p === '/dev/null') return '';
  if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  return p.replace(/^[ab]\//, '');
}

/** Display file name of a unified diff (`b/utils.js` in the `+++` header → `utils.js`).
 *  Scans only the header block before the first hunk so added/removed content
 *  lines that happen to start with `++`/`--` are never mistaken for headers. */
export function diffFileLabel(diffText) {
  let plus = '';
  let minus = '';
  for (const line of String(diffText ?? '').split('\n')) {
    if (line.startsWith('@@')) break;
    if (line.startsWith('--- ')) minus = diffHeaderPath(line.slice(4));
    else if (line.startsWith('+++ ')) plus = diffHeaderPath(line.slice(4));
  }
  return plus || minus || '';
}

/** +/- line counts of a unified diff body (shared classifier). */
export function diffStats(diffText) {
  let added = 0;
  let removed = 0;
  for (const row of parseUnifiedDiff(diffText)) {
    if (row.kind === 'add') added += 1;
    else if (row.kind === 'del') removed += 1;
  }
  return { added, removed, file: diffFileLabel(diffText) };
}

/** Render a ```diff / ```patch Markdown fence body on the SAME diff surface
 *  as the review faces (`renderDiffHtml` rows + `.nf-diff*` styles), but with
 *  a <div> body so the Markdown <pre> wrapper never re-wraps it. Trailing
 *  newline of the fence payload is not a content line. */
export function renderDiffFenceBody(diffText) {
  const text = String(diffText ?? '').replace(/\r\n/g, '\n').replace(/\n$/, '');
  const rows = parseUnifiedDiff(text);
  if (!rows.length) return '';
  return `<div class="nf-diff"><div class="nf-diff-body nf-diff-fence-body">${rows.map(diffRowHtml).join('')}</div></div>`;
}
