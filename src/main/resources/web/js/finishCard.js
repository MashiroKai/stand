import { setHtmlTree } from './dom.js';
// finishCard.js — the `Finish` result card (retire-report-block PR A, design §6).
//
// An executor (delegate / Subagent / flow node) ends its turn by calling `Finish`;
// wherever that call is displayed it renders as THIS card instead of a generic tool
// card: a status pill, the summary as markdown, artifacts as file chips, and
// verification / issues in one collapsible. While the arguments are still arriving
// the card shows a "submitting result" placeholder.
//
// The card is a pure function of the tool call's ARGUMENTS (the transcript's
// `tool_result` is just `accepted`), so this module stays renderer-agnostic:
//   · `normalizeFinishPayload(input)` — pure, no DOM (unit-tested);
//   · `finishCardHtml(payload, opts)` — pure string builder (unit-tested);
//   · `renderFinishCard(...)` / `renderFinishPending()` — thin DOM wrappers that chat.js
//     calls at the two display points.
//
// Markdown for the summary is INJECTED (`opts.renderMarkdown`) — utils.js is the single
// owner of that pipeline and importing it here would close a module cycle.

export const FINISH_CARD_CLASS = 'nf-finish-card';
export const FINISH_PENDING_CLASS = 'nf-finish-card--pending';

/** Status → pill label (the two statuses of the Finish contract). */
export const FINISH_STATUS_LABELS = { done: 'done', waiting: 'waiting' };

const ARTIFACT_CHIP_MAX = 24;

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/**
 * The tool name a Finish call shows up under (`Finish`, possibly with a summary suffix
 * such as `Finish(done)` produced by the tool's `summarize`).
 */
export function isFinishToolLabel(label) {
  if (!label || typeof label !== 'string') return false;
  const head = label.split('(')[0].split('—')[0].trim();
  return head === 'Finish';
}

/**
 * Normalize raw `Finish` arguments into the card model. Unknown shapes degrade to an
 * empty card instead of throwing — a card is a display face, never a gate.
 */
export function normalizeFinishPayload(input) {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  if (!raw || typeof raw !== 'object') return null;
  const status = typeof raw.status === 'string' && FINISH_STATUS_LABELS[raw.status.trim()]
    ? raw.status.trim()
    : 'done';
  const summary = typeof raw.summary === 'string' ? raw.summary : '';
  const artifacts = (Array.isArray(raw.artifacts) ? raw.artifacts : [])
    .map((a) => {
      if (typeof a === 'string') return { path: a, kind: '', note: '' };
      if (!a || typeof a !== 'object' || typeof a.path !== 'string' || !a.path.trim()) return null;
      return {
        path: a.path.trim(),
        kind: typeof a.kind === 'string' ? a.kind.trim() : '',
        note: typeof a.note === 'string' ? a.note.trim() : '',
      };
    })
    .filter(Boolean)
    .slice(0, ARTIFACT_CHIP_MAX);
  const verification = typeof raw.verification === 'string' ? raw.verification.trim() : '';
  const issues = (Array.isArray(raw.issues) ? raw.issues : [])
    .filter((i) => typeof i === 'string' && i.trim())
    .map((i) => i.trim());
  return { status, summary, artifacts, verification, issues };
}

/** Basename of an artifact path (both separators — the card runs on Windows and POSIX). */
export function artifactLabel(path) {
  const parts = String(path || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(path || '');
}

/**
 * The card's HTML. `opts.renderMarkdown(text) -> html` is optional; without it the
 * summary is escaped and its line breaks preserved.
 */
export function finishCardHtml(payload, opts = {}) {
  if (!payload) return '';
  const status = FINISH_STATUS_LABELS[payload.status] ? payload.status : 'done';
  const renderMd = typeof opts.renderMarkdown === 'function'
    ? opts.renderMarkdown
    : (t) => esc(t).replace(/\n/g, '<br>');
  const summaryHtml = payload.summary
    ? `<div class="${FINISH_CARD_CLASS}__summary">${renderMd(payload.summary)}</div>`
    : '';
  const chips = payload.artifacts.length
    ? `<div class="${FINISH_CARD_CLASS}__artifacts">` + payload.artifacts.map((a) =>
      `<button type="button" class="${FINISH_CARD_CLASS}__chip" data-nf-artifact="${esc(a.path)}"` +
      ` title="${esc(a.path)}${a.note ? ' — ' + esc(a.note) : ''}">` +
      `<span class="${FINISH_CARD_CLASS}__chip-kind">${esc(a.kind || 'file')}</span>` +
      `<span class="${FINISH_CARD_CLASS}__chip-name">${esc(artifactLabel(a.path))}</span>` +
      `</button>`).join('') + '</div>'
    : '';
  const detailParts = [];
  if (payload.verification) {
    detailParts.push(`<div class="${FINISH_CARD_CLASS}__verification">` +
      `<span class="${FINISH_CARD_CLASS}__detail-key">verification</span>` +
      `<div>${renderMd(payload.verification)}</div></div>`);
  }
  if (payload.issues.length) {
    detailParts.push(`<div class="${FINISH_CARD_CLASS}__issues">` +
      `<span class="${FINISH_CARD_CLASS}__detail-key">issues</span><ul>` +
      payload.issues.map((i) => `<li>${esc(i)}</li>`).join('') + '</ul></div>');
  }
  const details = detailParts.length
    ? `<details class="${FINISH_CARD_CLASS}__details"><summary>verification &amp; issues</summary>` +
      detailParts.join('') + '</details>'
    : '';
  return `<div class="${FINISH_CARD_CLASS}" data-nf-finish-status="${status}">` +
    `<div class="${FINISH_CARD_CLASS}__head">` +
    `<span class="${FINISH_CARD_CLASS}__pill ${FINISH_CARD_CLASS}__pill--${status}">` +
    `${esc(FINISH_STATUS_LABELS[status])}</span>` +
    `<span class="${FINISH_CARD_CLASS}__title">Finish</span></div>` +
    summaryHtml + chips + details + '</div>';
}

/** Streaming placeholder — shown while the Finish arguments are still arriving. */
export function finishPendingHtml() {
  return `<div class="${FINISH_CARD_CLASS} ${FINISH_PENDING_CLASS}">` +
    `<span class="${FINISH_CARD_CLASS}__pill">submitting</span>` +
    `<span class="${FINISH_CARD_CLASS}__title">submitting result…</span></div>`;
}

function doc() {
  return typeof document !== 'undefined' ? document : null;
}

/** Build the card element (or null when the payload is unusable / no DOM). */
export function renderFinishCard(payload, opts = {}) {
  const d = doc();
  if (!d || !payload) return null;
  const host = d.createElement('div');
  host.className = `${FINISH_CARD_CLASS}__host`;
  setHtmlTree(host, finishCardHtml(payload, opts));
  return host;
}

/** Build the streaming placeholder element. */
export function renderFinishPending() {
  const d = doc();
  if (!d) return null;
  const host = d.createElement('div');
  host.className = `${FINISH_CARD_CLASS}__host`;
  setHtmlTree(host, finishPendingHtml());
  return host;
}

export default {
  FINISH_CARD_CLASS,
  FINISH_PENDING_CLASS,
  FINISH_STATUS_LABELS,
  isFinishToolLabel,
  normalizeFinishPayload,
  artifactLabel,
  finishCardHtml,
  finishPendingHtml,
  renderFinishCard,
  renderFinishPending,
};
