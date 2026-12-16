// diffEditReview.js — Canvas document inline diff edit review (canvas-ask-temp-session 2a).
//
// Backend `diff_edit` never writes the document: it returns diff blocks + a review id
// (frame `diffEditPending`, pull `diffEditState`). The review UI mounts in the Canvas
// document tab as a document-flow annotation layer (C form, author 2026-12-16):
// the whole document keeps its normal reading typography; proposed changes are
// highlighted in place (deleted = light red + line-through, added = light green,
// delete → add adjacent) with a compact ✓ accept / ✕ reject capsule per change,
// plus a top-right “改动 N 处 ▾” jump menu and compact accept-all / reject-all.
// If no full text is available it falls back to context paragraphs per block.
// Actions travel by WS (`diffEditAccept` / `diffEditReject` / `diffEditDismiss`);
// accepted blocks are merged and written by the backend, rejected blocks are dropped.
// External modification => backend refuses with a regenerate prompt.
//
// 设计单源（2026-12-16 C 形态收口）：内联高亮/胶囊/顶栏类名与颜色全部来自共享单源
// `js/diffRender.js`（inlineDiffClass / INLINE_DIFF_CLASS）+ `css/diffView.css`
// 的 `.nf-dv-inline-*` 规则 + `css/stand-tokens.css` 的 `--nf-dv-*` token。
// 本模块只负责：① 把 diff_edit blocks（oldText/newText）在 baseText 全文里定位并
// 渲染成文档流 + 原位高亮/胶囊；② 本面容器定位/滚动与错误条（复用共享冲突条
// .nf-ar-conflict）；③ WS 帧收发与审阅态生命周期（待定/等待/已接受/已拒绝/错误）。
// 禁止在本文件写任何差异色值或 `nf-dv-inline-*` 类名字面量 —— 由
// scripts/check-diff-design-single-source.mjs 机械守卫。

import state from './state.js';
import { onMessage, sendWs } from './ws.js';
import { inlineDiffClass, INLINE_DIFF_CLASS } from './diffRender.js';

/** @type {Map<string, any>} */
const reviews = new Map();
/** @type {Map<string, string>} */
const reviewPaths = new Map();
/** @type {Map<string, {waiting:boolean, error:string, decided:Map<string,string>}>} */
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

function uiOf(sid) {
  let u = uiState.get(sid);
  if (!u) {
    u = { waiting: false, error: '', decided: new Map() };
    uiState.set(sid, u);
  }
  if (!(u.decided instanceof Map)) u.decided = new Map();
  return u;
}

function upsertReview(review) {
  if (!review || !review.sessionId) return;
  reviews.set(review.sessionId, review);
  if (review.path) reviewPaths.set(review.sessionId, review.path);
  const u = uiOf(review.sessionId);
  u.waiting = false;
  u.error = '';
  u.decided = new Map();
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

/** diff_edit blocks → 文档流内联模型。
 *
 *  后端保证每个 block 的 oldText 在 baseText（= 已接受现状）里精确唯一出现且
 *  互不重叠；这里按文档位置排序并拼出「纯文本段 / 改动段」序列。定位不到的
 *  block 进 fallback（拿不到全文或位置失配时按上下文段落渲染，不退回内联卡片）。 */
function buildInlineModel(review) {
  const base = String(review?.baseText || '');
  const blocks = Array.isArray(review?.blocks) ? review.blocks : [];
  const candidates = [];
  if (base) {
    for (let order = 0; order < blocks.length; order++) {
      const block = blocks[order];
      const oldText = String(block?.oldText ?? '');
      const newText = String(block?.newText ?? '');
      const at = oldText ? base.indexOf(oldText) : -1;
      if (at >= 0) candidates.push({ block, oldText, newText, at, order });
    }
    candidates.sort((a, b) => a.at - b.at || a.order - b.order);
  }
  const located = [];
  const locatedSet = new Set();
  let cursor = 0;
  for (const item of candidates) {
    if (item.at < cursor) continue;
    located.push(item);
    locatedSet.add(item.block);
    cursor = item.at + item.oldText.length;
  }
  const segments = [];
  let pos = 0;
  for (const item of located) {
    if (item.at > pos) segments.push({ type: 'text', text: base.slice(pos, item.at) });
    segments.push({ type: 'change', block: item.block, oldText: item.oldText, newText: item.newText });
    pos = item.at + item.oldText.length;
  }
  if (pos < base.length) segments.push({ type: 'text', text: base.slice(pos) });
  const fallback = blocks.filter((b) => !locatedSet.has(b));
  const added = blocks.reduce((n, b) => n + (Array.isArray(b?.addedLines) ? b.addedLines.length : 0), 0);
  const removed = blocks.reduce((n, b) => n + (Array.isArray(b?.removedLines) ? b.removedLines.length : 0), 0);
  return { base, segments, fallback, locatedCount: located.length, added, removed };
}

/** 动作帧：action = 'accept' | 'reject'；blockId 缺省 = 全量语义（既有协议）。 */
function sendAction(action, sid, blockId) {
  const u = uiOf(sid);
  if (u.waiting) return;
  const review = reviews.get(sid);
  const mark = action === 'accept' ? 'accepted' : 'rejected';
  u.waiting = true;
  u.error = '';
  if (blockId) {
    u.decided.set(String(blockId), mark);
  } else if (review) {
    for (const b of review.blocks || []) {
      const bid = String(b?.id ?? '');
      if (bid) u.decided.set(bid, mark);
    }
  }
  uiState.set(sid, u);
  const frame = { type: action === 'accept' ? 'diffEditAccept' : 'diffEditReject', sessionId: sid };
  if (blockId) frame.blockId = blockId;
  sendWs(frame);
  // 就地切到「等待 / 已决状态标记」，胶囊收起（防止双发，状态清楚可辨）。
  renderReview(sid);
}

function errorBanner(text) {
  const err = document.createElement('div');
  err.className = 'nf-de-error nf-ar-conflict';
  err.setAttribute('role', 'alert');
  err.textContent = text;
  return err;
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function blockLineHint(block) {
  const line = Number(block?.oldStartLine);
  return Number.isFinite(line) && line > 0 ? `行 ${line}` : '';
}

function previewText(block) {
  const cut = (s) => (s.length > 28 ? `${s.slice(0, 27)}…` : s);
  const older = cut(String(block?.oldText ?? '').replace(/\s+/g, ' ').trim());
  const newer = cut(String(block?.newText ?? '').replace(/\s+/g, ' ').trim());
  return `${older} → ${newer}`;
}

/** 文档流行写入器：按 \n 切行，纯文本标题行（# ~ ######）降级为标题样式。 */
function createDocWriter(docEl) {
  /** @type {Array<{kind:'text', text:string}|{kind:'node', node:Node}>} */
  let parts = [];
  const flush = () => {
    const line = makeEl('div', 'nf-de-doc-line');
    const allText = parts.every((p) => p.kind === 'text');
    if (allText && parts.length) {
      const raw = parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');
      const hm = /^(#{1,6})\s+(.*)$/.exec(raw);
      if (hm) {
        const level = hm[1].length;
        line.className = `nf-de-doc-line nf-de-doc-h${level}`;
        line.textContent = hm[2];
        docEl.appendChild(line);
        parts = [];
        return;
      }
    }
    for (const p of parts) {
      if (p.kind === 'text') line.appendChild(document.createTextNode(p.text));
      else line.appendChild(p.node);
    }
    docEl.appendChild(line);
    parts = [];
  };
  const pushText = (text) => {
    const chunks = String(text ?? '').split('\n');
    for (let i = 0; i < chunks.length; i++) {
      if (chunks[i]) parts.push({ kind: 'text', text: chunks[i] });
      if (i < chunks.length - 1) flush();
    }
  };
  const pushNode = (node) => { parts.push({ kind: 'node', node }); };
  const finish = () => { if (parts.length) flush(); };
  return { pushText, pushNode, finish };
}

/** 单处改动的原位节点：删除高亮 → 新增高亮，紧邻一枚接受/拒绝胶囊。 */
function buildChangeNode(block, oldText, newText, sid, u, anchors) {
  const blockId = String(block?.id ?? '');
  const decision = blockId ? (u.decided.get(blockId) || '') : '';
  const wrap = makeEl('span', INLINE_DIFF_CLASS.change);
  wrap.setAttribute('data-de-anchor', blockId);
  wrap.setAttribute('data-block-id', blockId);
  const del = makeEl('span', inlineDiffClass('del'), oldText);
  del.setAttribute('data-de-kind', 'del');
  const arrow = makeEl('span', 'nf-de-arrow', ' → ');
  const add = makeEl('span', inlineDiffClass('add'), newText);
  add.setAttribute('data-de-kind', 'add');
  wrap.append(del, arrow, add);

  const capsule = makeEl('span', INLINE_DIFF_CLASS.capsule);
  capsule.setAttribute('data-block-id', blockId);
  if (decision === 'accepted' || decision === 'rejected') {
    const isAccept = decision === 'accepted';
    const stateCls = `${INLINE_DIFF_CLASS.state} ${isAccept ? INLINE_DIFF_CLASS.stateAccepted : INLINE_DIFF_CLASS.stateRejected}`;
    const state = makeEl('span', stateCls, `${isAccept ? '✓' : '✕'} 已${isAccept ? '接受' : '拒绝'}`);
    state.setAttribute('data-de-state', decision);
    capsule.appendChild(state);
  } else {
    const acceptBtn = makeEl('button', `${INLINE_DIFF_CLASS.action} ${INLINE_DIFF_CLASS.actionAccept}`, '✓ 接受');
    acceptBtn.type = 'button';
    acceptBtn.setAttribute('data-de-action', 'accept');
    acceptBtn.setAttribute('data-block-id', blockId);
    acceptBtn.disabled = !!u.waiting;
    acceptBtn.addEventListener('click', () => sendAction('accept', sid, blockId));
    const rejectBtn = makeEl('button', `${INLINE_DIFF_CLASS.action} ${INLINE_DIFF_CLASS.actionReject}`, '✕ 拒绝');
    rejectBtn.type = 'button';
    rejectBtn.setAttribute('data-de-action', 'reject');
    rejectBtn.setAttribute('data-block-id', blockId);
    rejectBtn.disabled = !!u.waiting;
    rejectBtn.addEventListener('click', () => sendAction('reject', sid, blockId));
    capsule.append(acceptBtn, rejectBtn);
  }
  wrap.appendChild(capsule);
  if (blockId) anchors.set(blockId, wrap);
  return wrap;
}

function buildFallbackBox(block, sid, u, anchors) {
  const blockId = String(block?.id ?? '');
  const box = makeEl('div', 'nf-de-fallback');
  box.setAttribute('data-de-fallback', blockId);
  const hint = blockLineHint(block);
  const label = [block?.label ? String(block.label) : '', hint].filter(Boolean).join(' · ');
  if (label) box.appendChild(makeEl('span', 'nf-de-fallback-label', label));
  const line = makeEl('div', 'nf-de-doc-line');
  const oldText = String(block?.oldText ?? '');
  const newText = String(block?.newText ?? '');
  line.appendChild(buildChangeNode(block, oldText, newText, sid, u, anchors));
  box.appendChild(line);
  return box;
}

function buildHeader(review, model, sid, u, anchors, host) {
  const blocks = Array.isArray(review.blocks) ? review.blocks : [];
  const bar = makeEl('header', INLINE_DIFF_CLASS.bar);
  const main = makeEl('div', INLINE_DIFF_CLASS.barMain);
  const file = makeEl('span', INLINE_DIFF_CLASS.file, review.fileName || review.path || '文档');
  const counts = makeEl('span', INLINE_DIFF_CLASS.counts);
  counts.append(
    makeEl('span', INLINE_DIFF_CLASS.countsAdd, `+${model.added}`),
    document.createTextNode(' '),
    makeEl('span', INLINE_DIFF_CLASS.countsDel, `−${model.removed}`),
  );
  const status = makeEl('span', INLINE_DIFF_CLASS.status, `${blocks.length} 处待审`);
  const actions = makeEl('span', INLINE_DIFF_CLASS.barActions);

  const acceptAll = makeEl('button', `${INLINE_DIFF_CLASS.all} ${INLINE_DIFF_CLASS.allAccept}`, '全部接受');
  acceptAll.type = 'button';
  acceptAll.setAttribute('data-de-all', 'accept');
  acceptAll.disabled = !!u.waiting;
  acceptAll.addEventListener('click', () => sendAction('accept', sid, null));
  const rejectAll = makeEl('button', `${INLINE_DIFF_CLASS.all} ${INLINE_DIFF_CLASS.allReject}`, '全部拒绝');
  rejectAll.type = 'button';
  rejectAll.setAttribute('data-de-all', 'reject');
  rejectAll.disabled = !!u.waiting;
  rejectAll.addEventListener('click', () => sendAction('reject', sid, null));

  const jumpWrap = makeEl('span', INLINE_DIFF_CLASS.jumpWrap);
  const jumpBtn = makeEl('button', INLINE_DIFF_CLASS.jump, `改动 ${blocks.length} 处 ▾`);
  jumpBtn.type = 'button';
  jumpBtn.setAttribute('data-de-jump', '1');
  jumpBtn.setAttribute('aria-haspopup', 'listbox');
  jumpBtn.setAttribute('aria-expanded', 'false');
  const menu = makeEl('div', INLINE_DIFF_CLASS.menu);
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  blocks.forEach((block, idx) => {
    const blockId = String(block?.id ?? '');
    const item = makeEl('button', INLINE_DIFF_CLASS.menuItem);
    item.type = 'button';
    item.setAttribute('role', 'option');
    item.setAttribute('data-block-id', blockId);
    const hint = blockLineHint(block);
    const label = block?.label ? `${idx + 1}. ${String(block.label)}` : `第 ${idx + 1} 处`;
    item.append(
      makeEl('span', INLINE_DIFF_CLASS.menuTitle, `${label}${hint ? ` · ${hint}` : ''}`),
      makeEl('span', INLINE_DIFF_CLASS.menuPreview, previewText(block)),
    );
    item.addEventListener('click', () => {
      menu.hidden = true;
      jumpBtn.setAttribute('aria-expanded', 'false');
      const anchor = anchors.get(blockId) || host.querySelector(`[data-de-anchor="${blockId.replace(/["\\]/g, '\\$&')}"]`);
      if (anchor) {
        anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
        anchor.classList.add(INLINE_DIFF_CLASS.flash);
        setTimeout(() => anchor.classList.remove(INLINE_DIFF_CLASS.flash), 1200);
      }
    });
    menu.appendChild(item);
  });
  jumpBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const open = menu.hidden;
    menu.hidden = !open;
    jumpBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  jumpWrap.append(jumpBtn, menu);

  actions.append(acceptAll, rejectAll, jumpWrap);
  main.append(file, counts, status, actions);
  bar.appendChild(main);
  return bar;
}

function renderReview(sid) {
  const host = document.getElementById(reviewContainerId(sid));
  const review = reviews.get(sid);
  if (!host || !review) return;
  const u = uiOf(sid);
  const prevScroll = host.querySelector('.nf-de-scroll')?.scrollTop || 0;
  host.replaceChildren();
  host.setAttribute('data-waiting', u.waiting ? '1' : '0');

  const model = buildInlineModel(review);
  const anchors = new Map();
  const scroller = makeEl('div', 'nf-de-scroll');
  const doc = makeEl('div', 'nf-de-doc');
  const writer = createDocWriter(doc);
  const hasFull = !!model.base && model.locatedCount > 0;
  if (hasFull) {
    for (const seg of model.segments) {
      if (seg.type === 'text') writer.pushText(seg.text);
      else writer.pushNode(buildChangeNode(seg.block, seg.oldText, seg.newText, sid, u, anchors));
    }
    writer.finish();
  } else {
    if (model.base) {
      writer.pushText(model.base);
      writer.finish();
    }
    for (const block of model.fallback) {
      doc.appendChild(buildFallbackBox(block, sid, u, anchors));
    }
  }
  if (hasFull) {
    for (const block of model.fallback) doc.appendChild(buildFallbackBox(block, sid, u, anchors));
  }
  scroller.appendChild(doc);

  const header = buildHeader(review, model, sid, u, anchors, host);
  host.appendChild(header);
  if (u.error) host.appendChild(errorBanner(u.error));
  host.appendChild(scroller);

  host.onclick = (ev) => {
    const menu = /** @type {HTMLElement | null} */ (host.querySelector(`.${INLINE_DIFF_CLASS.menu}`));
    if (!menu || menu.hidden) return;
    const t = /** @type {Element | null} */ (ev.target instanceof Element ? ev.target : null);
    if (t && t.closest(`.${INLINE_DIFF_CLASS.jumpWrap}`)) return;
    menu.hidden = true;
    host.querySelector(`.${INLINE_DIFF_CLASS.jump}`)?.setAttribute('aria-expanded', 'false');
  };

  if (prevScroll) scroller.scrollTop = prevScroll;
}

async function mountReview(sid) {
  const review = reviews.get(sid);
  if (!review) return;
  let pane = await findPane(review.path);
  if (reviews.get(sid) !== review) return;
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
    if (reviews.get(sid) !== review) return;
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
  const u = uiOf(sid);
  u.waiting = false;
  if (msg.outcome === 'error') {
    u.error = String(msg.error || '操作失败，请重试');
    if (msg.blockId) u.decided.delete(String(msg.blockId));
    else u.decided = new Map();
    uiState.set(sid, u);
    renderReview(sid);
    return;
  }
  u.error = '';
  u.decided = new Map();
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

export { consumePending, consumeState, consumeResolved, buildInlineModel };
