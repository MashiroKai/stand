// diffEditReview.js — Canvas document inline diff edit review (canvas-ask-temp-session 2a).
//
// Backend `diff_edit` never writes the document: it returns diff blocks + a review id
// (frame `diffEditPending`, pull `diffEditState`). The review UI mounts inline in the
// Canvas document tab: per-block removed/added lines with 接受 / 拒绝 buttons plus
// 全部接受 / 全部拒绝. Actions travel by WS (`diffEditAccept` / `diffEditReject` /
// `diffEditDismiss`); accepted blocks are merged and written by the backend, rejected
// blocks are dropped. External modification => backend refuses with a regenerate prompt.

import state from './state.js';
import { onMessage, sendWs } from './ws.js';

/** @type {Map<string, any>} */
const reviews = new Map();
/** @type {Map<string, string>} */
const reviewPaths = new Map();
/** @type {Map<string, {waiting:boolean, error:string}>} */
const uiState = new Map();

function sidOf(msg) {
  return String(msg?.sessionId || '');
}

function normalizeReview(msg) {
  return {
    reviewId: String(msg.reviewId || ''),
    sessionId: String(msg.sessionId || ''),
    path: String(msg.path || ''),
    fileName: String(msg.fileName || ''),
    device: msg.device || null,
    baseText: String(msg.baseText || ''),
    blocks: Array.isArray(msg.blocks) ? msg.blocks : [],
    count: Number(msg.count ?? (Array.isArray(msg.blocks) ? msg.blocks.length : 0)),
    updatedAt: Number(msg.updatedAt || Date.now()),
  };
}

function upsertReview(review) {
  if (!review || !review.sessionId) return;
  reviews.set(review.sessionId, review);
  if (review.path) reviewPaths.set(review.sessionId, review.path);
  const u = uiState.get(review.sessionId) || { waiting: false, error: '' };
  u.waiting = false;
  uiState.set(review.sessionId, u);
  void mountReview(review.sessionId);
}

function removeReview(sid) {
  reviews.delete(sid);
  uiState.delete(sid);
  unmountReview(sid);
}

async function findPane(path) {
  if (!path) return null;
  try {
    const canvas = await import('./canvas.js');
    const pane = canvas.findFileTabPane?.(path);
    if (pane) return pane;
  } catch { /* ignore */ }
  return null;
}

function reviewContainerId(sid) {
  return `nf-de-review-${sid}`;
}

function unmountReview(sid) {
  const el = document.getElementById(reviewContainerId(sid));
  if (el) el.remove();
}

function renderLines(lines, kind) {
  const wrap = document.createElement('div');
  wrap.className = `nf-de-lines nf-de-lines-${kind}`;
  const list = Array.isArray(lines) && lines.length ? lines : [''];
  for (const line of list) {
    const row = document.createElement('div');
    row.className = `nf-de-line nf-de-line-${kind}`;
    const sign = document.createElement('span');
    sign.className = 'nf-de-line-sign';
    sign.textContent = kind === 'del' ? '-' : '+';
    const text = document.createElement('span');
    text.className = 'nf-de-line-text';
    text.textContent = String(line);
    row.appendChild(sign);
    row.appendChild(text);
    wrap.appendChild(row);
  }
  return wrap;
}

function sendAction(action, sid, blockId) {
  const u = uiState.get(sid) || { waiting: false, error: '' };
  if (u.waiting) return;
  u.waiting = true;
  u.error = '';
  uiState.set(sid, u);
  const frame = { type: action, sessionId: sid };
  if (blockId) frame.blockId = blockId;
  sendWs(frame);
  renderReview(sid);
}

function renderReview(sid) {
  const host = document.getElementById(reviewContainerId(sid));
  const review = reviews.get(sid);
  if (!host || !review) return;
  const u = uiState.get(sid) || { waiting: false, error: '' };
  host.replaceChildren();

  const head = document.createElement('div');
  head.className = 'nf-de-head';
  const title = document.createElement('span');
  title.className = 'nf-de-title';
  title.textContent = `diff edit 审阅 · ${review.fileName || '文档'}`;
  const count = document.createElement('span');
  count.className = 'nf-de-count';
  count.textContent = `${review.blocks.length} 块待审`;
  const actions = document.createElement('div');
  actions.className = 'nf-de-actions';
  const acceptAll = document.createElement('button');
  acceptAll.type = 'button';
  acceptAll.className = 'nf-de-btn nf-de-btn-accept';
  acceptAll.dataset.action = 'accept-all';
  acceptAll.textContent = '全部接受';
  acceptAll.disabled = u.waiting || review.blocks.length === 0;
  acceptAll.addEventListener('click', () => sendAction('diffEditAccept', sid));
  const rejectAll = document.createElement('button');
  rejectAll.type = 'button';
  rejectAll.className = 'nf-de-btn nf-de-btn-reject';
  rejectAll.dataset.action = 'reject-all';
  rejectAll.textContent = '全部拒绝';
  rejectAll.disabled = u.waiting || review.blocks.length === 0;
  rejectAll.addEventListener('click', () => sendAction('diffEditReject', sid));
  actions.appendChild(acceptAll);
  actions.appendChild(rejectAll);
  head.appendChild(title);
  head.appendChild(count);
  head.appendChild(actions);
  host.appendChild(head);

  if (u.error) {
    const err = document.createElement('div');
    err.className = 'nf-de-error';
    err.setAttribute('role', 'alert');
    err.textContent = u.error;
    host.appendChild(err);
  }

  const blocksWrap = document.createElement('div');
  blocksWrap.className = 'nf-de-blocks';
  for (const block of review.blocks) {
    const card = document.createElement('div');
    card.className = 'nf-de-block';
    card.dataset.blockId = block.id;
    const bHead = document.createElement('div');
    bHead.className = 'nf-de-block-head';
    const bTitle = document.createElement('span');
    bTitle.className = 'nf-de-block-title';
    const label = block.label ? `${block.label} · ` : '';
    const range = block.oldStartLine ? `第 ${block.oldStartLine} 行` : '';
    bTitle.textContent = `${block.id.toUpperCase()} ${label}${range}`.trim();
    const bActions = document.createElement('div');
    bActions.className = 'nf-de-block-actions';
    const accept = document.createElement('button');
    accept.type = 'button';
    accept.className = 'nf-de-btn nf-de-btn-accept';
    accept.dataset.action = 'accept';
    accept.dataset.blockId = block.id;
    accept.textContent = '接受';
    accept.disabled = u.waiting;
    accept.addEventListener('click', () => sendAction('diffEditAccept', sid, block.id));
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'nf-de-btn nf-de-btn-reject';
    reject.dataset.action = 'reject';
    reject.dataset.blockId = block.id;
    reject.textContent = '拒绝';
    reject.disabled = u.waiting;
    reject.addEventListener('click', () => sendAction('diffEditReject', sid, block.id));
    bActions.appendChild(accept);
    bActions.appendChild(reject);
    bHead.appendChild(bTitle);
    bHead.appendChild(bActions);
    card.appendChild(bHead);
    card.appendChild(renderLines(block.removedLines, 'del'));
    card.appendChild(renderLines(block.addedLines, 'add'));
    blocksWrap.appendChild(card);
  }
  host.appendChild(blocksWrap);
}

async function mountReview(sid) {
  const review = reviews.get(sid);
  if (!review) return;
  let pane = await findPane(review.path);
  if (!pane) {
    // Document tab is not open yet — open it at the reviewed path.
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: {
        id: `file:${review.path}`,
        title: review.fileName || review.path,
        itemType: '',
        content: '',
        absPath: review.path,
        path: review.path,
        pinned: false,
        ...(review.device ? { device: review.device } : {}),
      },
    }));
    await new Promise((r) => setTimeout(r, 120));
    pane = await findPane(review.path);
  }
  if (!pane) return;
  let host = document.getElementById(reviewContainerId(sid));
  if (!host) {
    host = document.createElement('div');
    host.id = reviewContainerId(sid);
    host.className = 'nf-de-review';
    host.setAttribute('data-review-id', review.reviewId || '');
    host.setAttribute('data-review-session', sid);
    pane.insertBefore(host, pane.firstChild);
  }
  renderReview(sid);
}

function consumePending(msg) {
  const review = normalizeReview(msg);
  if (!review.sessionId) return;
  upsertReview(review);
}

function consumeState(msg) {
  const sid = sidOf(msg);
  if (!sid) return;
  // Ignore a state reply whose review belongs to another session (e.g. a pending
  // placeholder id while the real session is being created).
  if (msg.review && msg.review.sessionId && msg.review.sessionId !== sid) return;
  const review = msg.review ? normalizeReview({ ...msg.review, sessionId: sid }) : null;
  if (review && review.blocks && review.blocks.length) upsertReview(review);
  else if (reviews.has(sid)) removeReview(sid);
}

function consumeResolved(msg) {
  const sid = sidOf(msg);
  if (!sid) return;
  const u = uiState.get(sid) || { waiting: false, error: '' };
  u.waiting = false;
  if (msg.outcome === 'error') {
    u.error = String(msg.error || '操作失败，请重试');
    uiState.set(sid, u);
    renderReview(sid);
    return;
  }
  u.error = '';
  uiState.set(sid, u);
  const path = msg.path || reviewPaths.get(sid) || reviews.get(sid)?.path || '';
  if (msg.review) {
    upsertReview(normalizeReview({ ...msg.review, sessionId: sid }));
    // Partially accepted blocks were already written to disk — refresh the
    // document view so the user sees the updated text next to remaining blocks.
    if (msg.action === 'accept') void refreshDoc(path);
  } else {
    const prev = reviews.get(sid);
    removeReview(sid);
    void refreshDoc(path || prev?.path || '');
  }
}

async function refreshDoc(path) {
  if (!path) return;
  try {
    const canvas = await import('./canvas.js');
    canvas.refreshFileTabByPath?.(path, { force: true });
  } catch { /* ignore */ }
}

function requestStateForActive() {
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  const active = sessions.find((s) => s && s.id === state.activeSessionId);
  if (active && active.sessionKind === 'temp' && active.boundTarget && active.boundTarget.type === 'doc') {
    sendWs({ type: 'diffEditState', sessionId: active.id });
  }
}

let inited = false;
function init() {
  if (inited) return;
  inited = true;
  onMessage('diffEditPending', consumePending);
  onMessage('diffEditState', consumeState);
  onMessage('diffEditResolved', consumeResolved);
  window.addEventListener('nebflow-session-change', () => {
    requestStateForActive();
    for (const sid of reviews.keys()) void mountReview(sid);
  });
  window.addEventListener('nf:session-switched', () => requestStateForActive());
  document.addEventListener('canvas-tab-switched', () => {
    for (const sid of reviews.keys()) void mountReview(sid);
  });
  document.addEventListener('DOMContentLoaded', requestStateForActive);
  if (document.readyState !== 'loading') requestStateForActive();
}

init();

export { consumePending, consumeState, consumeResolved };
