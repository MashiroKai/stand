import { EVENTS } from './events.js';
// diffEditReview.js — Canvas document inline diff edit review (canvas-ask-temp-session 2a).
//
// Backend `diff_edit` never writes the document: it returns diff blocks + a review id
// (frame `diffEditPending`, pull `diffEditState`). The review UI mounts inline in the
// Canvas document tab: per-block accept / reject plus accept-all / reject-all.
// Actions travel by WS (`diffEditAccept` / `diffEditReject` / `diffEditDismiss`);
// accepted blocks are merged and written by the backend, rejected blocks are dropped.
// External modification => backend refuses with a regenerate prompt.
//
// 设计单源（2026-12-16 收口，author: 「diff edit 怎么自己造轮子…不允许第二种设计」）：
// 差异行 / 增删色 / 标题胶囊 / 逐块与全量动作钮**全部**复用共享差异组件
// `js/diffView/index.js` 的 mountDiff（与 canvas ask 审阅 askEditReview.js、
// delegate diff 阅读面 diffCanvas.js 同一组件单源；样式与 `--nf-dv-*` token
// 单源在 css/diffView.css + css/stand-tokens.css）。本模块只负责：
//   ① 把 diff_edit 的 blocks（oldText/newText）装成共享组件吃的
//      (original, current, hunks) 三件套，并把 hunkId 映射回 block.id；
//   ② 本面独有的容器定位（编辑器形态：铺满文档 pane、顶部沿用 canvas 顶栏）
//      与错误条（复用共享冲突条 .nf-ar-conflict 的令牌样式）；
//   ③ WS 帧收发与审阅态生命周期。
// 禁止在本文件再写任何 diff 行 DOM/class/色值 —— 由 scripts/check-diff-design-
// single-source.mjs 机械守卫。

import state from './state.js';
import { onMessage, sendWs } from './ws.js';
import { mountDiff } from './diffView/index.js';

/** @type {Map<string, any>} */
const reviews = new Map();
/** @type {Map<string, string>} */
const reviewPaths = new Map();
/** @type {Map<string, {waiting:boolean, error:string}>} */
const uiState = new Map();
/** sid → 当前在列的共享组件 api（重渲/卸载前先 destroy，避免多实例叠层） */
const liveApi = new Map();
/** sid → 渲染代号：异步 mountDiff 回来时已被新渲染/卸载取代 ⇒ 立即销毁 */
const renderSeq = new Map();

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

function destroyLiveApi(sid) {
  const api = liveApi.get(sid);
  if (!api) return;
  liveApi.delete(sid);
  try { api.destroy?.(); } catch { /* 已被换代销毁 */ }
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
  renderSeq.set(sid, (renderSeq.get(sid) || 0) + 1);
  destroyLiveApi(sid);
  const el = document.getElementById(reviewContainerId(sid));
  if (el) el.remove();
}

/** diff_edit blocks → 共享差异组件输入（original/current 文档对 + hunks 表）。
 *
 *  后端保证每个 block 的 oldText 在 baseText（= 已接受现状）里精确唯一出现且
 *  互不重叠；这里按文档位置依次替换得到 current，并记录每个 block 在 current
 *  里的起始行（0-based，供共享组件 resolveHunk 把块内点击映射回 block.id）。
 *  hunks 顺序 = 文档顺序，id = block.id（接受/拒绝帧原样回传 blockId）。 */
function buildDiffInput(review) {
  const base = String(review.baseText || '');
  const blocks = Array.isArray(review.blocks) ? review.blocks : [];
  const located = blocks.map((block, order) => {
    const oldText = String(block?.oldText ?? '');
    const newText = String(block?.newText ?? '');
    const at = oldText ? base.indexOf(oldText) : -1;
    return { block, oldText, newText, at, order };
  }).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at || a.order - b.order);

  let current = base;
  let delta = 0;
  const hunks = [];
  for (const item of located) {
    const pos = item.at + delta;
    const startLine = current.slice(0, pos).split('\n').length; // 1-based in current
    current = current.slice(0, pos) + item.newText + current.slice(pos + item.oldText.length);
    delta += item.newText.length - item.oldText.length;
    const oldStart = Number(item.block?.oldStartLine);
    hunks.push({
      id: String(item.block?.id ?? ''),
      oldStart: Math.max(0, (Number.isFinite(oldStart) && oldStart > 0 ? oldStart : startLine) - 1),
      oldCount: Number(item.block?.oldLineCount) || item.oldText.split('\n').length,
      newStart: Math.max(0, startLine - 1),
      newCount: Number(item.block?.newLineCount) || item.newText.split('\n').length,
    });
  }
  const added = blocks.reduce((n, b) => n + (Array.isArray(b?.addedLines) ? b.addedLines.length : 0), 0);
  const removed = blocks.reduce((n, b) => n + (Array.isArray(b?.removedLines) ? b.removedLines.length : 0), 0);
  return { original: base, current, hunks, added, removed };
}

/** 动作帧：action = 'accept' | 'reject'；blockId 缺省 = 全量语义（既有协议）。 */
function sendAction(action, sid, blockId) {
  const u = uiState.get(sid) || { waiting: false, error: '' };
  if (u.waiting) return;
  u.waiting = true;
  u.error = '';
  uiState.set(sid, u);
  const frame = { type: action === 'accept' ? 'diffEditAccept' : 'diffEditReject', sessionId: sid };
  if (blockId) frame.blockId = blockId;
  sendWs(frame);
  // 等待面就地落地（防双发）；组件尚未装载 ⇒ 走整页重渲携带 waiting 态。
  const api = liveApi.get(sid);
  if (api && typeof api.setWaiting === 'function') api.setWaiting(true);
  else renderReview(sid);
}

function errorBanner(text) {
  const err = document.createElement('div');
  err.className = 'nf-de-error nf-ar-conflict';
  err.setAttribute('role', 'alert');
  err.textContent = text;
  return err;
}

function renderReview(sid) {
  const host = document.getElementById(reviewContainerId(sid));
  const review = reviews.get(sid);
  if (!host || !review) return;
  const u = uiState.get(sid) || { waiting: false, error: '' };
  const seq = (renderSeq.get(sid) || 0) + 1;
  renderSeq.set(sid, seq);
  destroyLiveApi(sid);
  host.replaceChildren();

  if (u.error) host.appendChild(errorBanner(u.error));

  const editor = document.createElement('div');
  editor.className = 'nf-de-editor';
  host.appendChild(editor);

  const model = buildDiffInput(review);
  const blockCount = review.blocks.length;
  const status = `${blockCount} 块待审`;
  mountDiff(editor, {
    original: model.original,
    current: model.current,
    mode: 'review',
    hunks: model.hunks,
    waiting: !!u.waiting,
    title: {
      file: review.fileName || review.path || '文档',
      path: review.path,
      counts: `+${model.added} −${model.removed}`,
      status,
    },
    onChunkAction: (hunkId, action) => sendAction(action, sid, hunkId),
  }).then((api) => {
    if (renderSeq.get(sid) !== seq || !editor.isConnected) {
      try { api.destroy?.(); } catch { /* noop */ }
      return;
    }
    liveApi.set(sid, api);
    api.setWaiting(!!u.waiting);
  }).catch((e) => {
    if (renderSeq.get(sid) !== seq || !editor.isConnected) return;
    const msg = String((e && e.message) || e || 'unknown');
    editor.replaceWith(errorBanner(`diff 审阅渲染失败（${msg}）`));
  });
}

async function mountReview(sid) {
  const review = reviews.get(sid);
  if (!review) return;
  let pane = await findPane(review.path);
  if (reviews.get(sid) !== review) return;
  if (!pane) {
    // Document tab is not open yet — open it at the reviewed path.
    window.dispatchEvent(new CustomEvent(EVENTS.WORKSPACE_OPEN_ITEM, {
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
    if (reviews.get(sid) !== review) return;
    pane = await findPane(review.path);
  }
  if (!pane) return;
  let host = document.getElementById(reviewContainerId(sid));
  if (!host) {
    host = document.createElement('div');
    host.id = reviewContainerId(sid);
    host.className = 'nf-de-review canvas-viewer-safe-top';
    host.setAttribute('data-review-id', review.reviewId || '');
    host.setAttribute('data-review-session', sid);
    host.setAttribute('aria-label', `diff edit 审阅 · ${review.fileName || '文档'}`);
    pane.appendChild(host);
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

export { consumePending, consumeState, consumeResolved, buildDiffInput };
