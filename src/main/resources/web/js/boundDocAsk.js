import { EVENTS } from './events.js';
// boundDocAsk.js — Canvas 文档 Ask → 绑定临时会话（bound-temp-session standard §1–§4; canvas-ask-temp-session phase 1/2a）
//
// 入口改道：点文档 Ask 钮不再打开旧问答面板，而是打开/进入该文档的绑定临时会话
// （sessionKind:"temp" + SessionMeta.boundTarget={type:"doc", ref, device, name, anchor, params, projectId}）。
// 开关 `askBoundTempEnabled()`（features.askBoundTemp，默认 ON）关闭时调用方回退旧面板。
// 文档类参数：shortDocMaxChars=8000、selectionWindowChars=1000（上限 2000）。

import state from './state.js';
import { sendWs } from './ws.js';
import { askBoundTempEnabled } from './featureFlags.js';

export const SHORT_DOC_MAX_CHARS = 8000;
export const SELECTION_WINDOW_CHARS = 1000;

/** Normalize a document path for cross-layer comparison (slashes + trim). */
export function normalizeDocRef(raw) {
  return String(raw || '').trim().replace(/\\/g, '/');
}

function sameDevice(a, b) {
  return String(a || '').trim() === String(b || '').trim();
}

/** All bound temp sessions for this document, most recently active first. */
export function getDocHistory(ref, device) {
  const want = normalizeDocRef(ref);
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  return sessions
    .filter((s) => s && s.sessionKind === 'temp' && s.boundTarget && s.boundTarget.type === 'doc')
    .filter((s) => normalizeDocRef(s.boundTarget.ref) === want && sameDevice(s.boundTarget.device, device))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
}

/** Enter the existing bound temp session for this document, if any. */
export function findBoundDocSession(ref, device) {
  return getDocHistory(ref, device)[0] || null;
}

/** Ask the backend for the authoritative per-document history list. */
export function requestDocHistory(ref, device) {
  return sendWs({ type: 'boundDocHistory', ref: normalizeDocRef(ref), device: device || null });
}

/** Capture the current canvas selection as an anchor snapshot (null when none). */
export function captureSelectionAnchor() {
  try {
    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed) return null;
    const text = String(sel).trim();
    if (!text) return null;
    const anchorNode = sel.anchorNode;
    const anchorEl = anchorNode instanceof Element ? anchorNode : anchorNode && anchorNode.parentElement;
    if (anchorEl instanceof Element && anchorEl.closest('.canvas-tab-pane, .mf-canvas-page, .mf-cv-host')) {
      return { kind: 'selection', text: text.slice(0, 4000) };
    }
  } catch { /* ignore */ }
  return null;
}

/** Human-readable anchor range for the session header chip. */
export function formatAnchorRange(anchor) {
  if (!anchor || typeof anchor !== 'object') return '全文';
  const kind = String(anchor.kind || anchor.type || '');
  if (typeof anchor.text === 'string' && anchor.text.trim()) {
    return `选区 ${anchor.text.trim().length} 字`;
  }
  const start = Number(anchor.lineStart ?? anchor.startLine ?? anchor.line);
  const end = Number(anchor.lineEnd ?? anchor.endLine ?? anchor.line);
  if (Number.isFinite(start)) {
    return Number.isFinite(end) && end !== start ? `第 ${start}-${end} 行` : `第 ${start} 行`;
  }
  const page = Number(anchor.page ?? anchor.pageStart);
  if (Number.isFinite(page)) {
    const pageEnd = Number(anchor.pageEnd);
    return Number.isFinite(pageEnd) && pageEnd !== page ? `第 ${page}-${pageEnd} 页` : `第 ${page} 页`;
  }
  if (kind === 'heading' && typeof anchor.heading === 'string') return `· ${anchor.heading}`;
  if (kind === 'block' && anchor.id) return `块 ${anchor.id}`;
  return '全文';
}

/** Context mode badge text (populated by the backend during the first-question injection). */
export function formatContextMode(session) {
  const mode = session?.boundTarget?.params?.contextMode;
  if (mode === 'full') return '整篇上下文';
  if (mode === 'structure') return '结构+选区';
  if (mode === 'pdf') return 'PDF 按页';
  if (mode === 'selection') return '选区更新';
  return '';
}

/** Reroute the Canvas Ask button to the bound temp session. Returns false when flag is off. */
export async function openBoundDocAsk(docInfo) {
  if (!askBoundTempEnabled()) return false;
  const absPath = String(docInfo?.absPath || '').trim();
  if (!absPath) return false;
  const ref = normalizeDocRef(absPath);
  const device = docInfo?.device || '';
  const fileName = String(docInfo?.fileName || ref.split('/').pop() || ref);
  const anchor = Object.prototype.hasOwnProperty.call(docInfo || {}, 'anchor')
    ? docInfo.anchor
    : captureSelectionAnchor();
  const botMode = await import('./botMode.js');
  const existing = findBoundDocSession(ref, device);
  await collapseNarrowOverlay();
  if (existing) {
    if (anchor) {
      existing.boundTarget = { ...(existing.boundTarget || {}), anchor };
      sendWs({ type: 'boundAnchorUpdate', sessionId: existing.id, anchor });
      window.dispatchEvent(new CustomEvent(EVENTS.BOUND_SESSION_ANCHOR_UPDATED, {
        detail: { sessionId: existing.id, anchor },
      }));
    }
    botMode.openSessionInMainWindow(existing);
    return true;
  }
  const boundTarget = {
    type: 'doc',
    ref,
    device: device || null,
    name: fileName,
    anchor: anchor || null,
    params: {
      shortDocMaxChars: SHORT_DOC_MAX_CHARS,
      selectionWindowChars: SELECTION_WINDOW_CHARS,
    },
    ...(docInfo?.projectId ? { projectId: docInfo.projectId } : {}),
  };
  const meta = await botMode.createTempSession({
    name: `问 · ${fileName}`,
    sessionKind: 'temp',
    boundTarget,
  });
  return !!(meta && meta.id);
}

/** Narrow desktop window: the document is an overlay — collapse it so the composer is not covered. */
async function collapseNarrowOverlay() {
  if (!document.body.classList.contains('canvas-overlay')) return;
  if (document.body.classList.contains('mobile-layer')) return;
  try {
    const canvas = await import('./canvas.js');
    canvas.closeCanvas?.();
  } catch { /* ignore */ }
}

/** Return to the bound document (header chip click): desktop opens/reveals the tab at the anchor; mobile returns one step to the Canvas page. */
export async function goToBoundDocument(boundTarget) {
  if (!boundTarget || boundTarget.type !== 'doc') return;
  const anchor = boundTarget.anchor && typeof boundTarget.anchor === 'object' ? boundTarget.anchor : undefined;
  window.dispatchEvent(new CustomEvent(EVENTS.WORKSPACE_OPEN_ITEM, {
    detail: {
      id: `file:${boundTarget.ref}`,
      title: boundTarget.name || boundTarget.ref,
      itemType: '',
      content: '',
      absPath: boundTarget.ref,
      path: boundTarget.ref,
      pinned: false,
      ...(anchor ? { anchor } : {}),
      ...(boundTarget.device ? { device: boundTarget.device } : {}),
    },
  }));
  if (document.body.classList.contains('mobile-layer')) {
    // one step back to the original Canvas page (navController adopts the open intent)
    document.dispatchEvent(new CustomEvent(EVENTS.NF_CANVAS_OPEN_INTENT));
  }
}
