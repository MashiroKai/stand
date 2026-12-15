// selectionMenu.js — 消息菜单（长按/右键）打开前的选区捕获与清理（叶子模块）。
//
// 从 selectionAsk.js 抽出的选区跨度 / 快照 / 分段逻辑：msgQuote.js 需要在**同步**
// 菜单打开路径上捕获选区并清系统选区，但 selectionAsk.js 的静态闭包会经
// askPanel→askDialog→persistence→chat→scheduleCard 拉到浏览器专用模块
// （Node 单测 msgquote-hitarea.test.mjs 无 customElements shim）——故这些纯选区
// 读写在叶子模块单点维护，selectionAsk.js / msgQuote.js 共同引用。
//
// 依赖只允许指向 quoteConstants.js（叶子），禁止回指 selectionAsk / msgQuote。

import { MAX_PENDING_QUOTES, SELECTION_CONTEXT_CHARS } from './quoteConstants.js';

/** 一次合并 Ask 覆盖的消息上限（= 引用态上限 `MAX_PENDING_QUOTES`，同档不另立数）。 */
export const MAX_MERGE_MESSAGES = MAX_PENDING_QUOTES;

/** 行角色（会话流里的两种正文行：我方 user / 对方 ai；其余行不参与合并）。 */
export function rowRoleOf(row) {
  if (!row || !row.classList) return '';
  if (row.classList.contains('user')) return 'user';
  if (row.classList.contains('ai')) return 'ai';
  return '';
}

function msgIdOf(row) {
  return (row && row.dataset && row.dataset.msgId) || '';
}

/**
 * 行的**正文气泡**（一条 row 可能挂多枚 `.bubble`：主会话显示档批的
 * `.nf-main-filtered`（空壳）+ `.nf-main-original`（正文）就是一对）。按「先命中
 * 选区所在气泡，其次取有正文的那一枚」定，不写死取第一枚 —— 取第一枚在显示档打开时
 * 会拿到空壳，分段正文整条丢失（合并 Ask 少一条来源）。
 */
export function bodyBubbleOf(row, range) {
  if (!row || !row.querySelectorAll) return null;
  const list = Array.from(row.querySelectorAll('.bubble'));
  if (!list.length) return null;
  if (range) {
    const hit = list.find((b) => b.contains(range.startContainer) || b.contains(range.endContainer));
    if (hit) return hit;
  }
  return list.find((b) => String(b.textContent || '').trim()) || list[0];
}

function segmentTextOf(row, range) {
  const bubble = bodyBubbleOf(row, range);
  if (!bubble) return '';
  const r = document.createRange();
  r.selectNodeContents(bubble);
  try {
    if (bubble.contains(range.startContainer)) r.setStart(range.startContainer, range.startOffset);
    if (bubble.contains(range.endContainer)) r.setEnd(range.endContainer, range.endOffset);
  } catch { return ''; }
  if (r.collapsed) return '';
  return String(r.toString() || '').trim();
}

/** 选区内按 DOM 顺序覆盖的正文行（首末行部分覆盖，中间行整条覆盖）。 */
export function coveredRows(chat, startRow, endRow) {
  const rows = [];
  if (!startRow || !endRow || startRow === endRow) return rows;
  let cur = startRow;
  const stop = endRow;
  while (cur) {
    if (cur.classList && cur.classList.contains('row') && rowRoleOf(cur)) rows.push(cur);
    if (cur === stop) break;
    cur = cur.nextElementSibling;
  }
  return rows;
}

/** 会话列内方向的正文窗口（G2：跨气泡时上下文取会话列）。 */
function columnText(chat, fromRow, dir, budget) {
  const out = [];
  let len = 0;
  let cur = fromRow && (dir === 'prev' ? fromRow.previousElementSibling : fromRow.nextElementSibling);
  while (cur && len < budget) {
    const b = cur.classList && cur.classList.contains('row') ? bodyBubbleOf(cur) : null;
    const t = b ? String(b.textContent || '').trim() : '';
    if (t) { out.push(t); len += t.length + 1; }
    cur = dir === 'prev' ? cur.previousElementSibling : cur.nextElementSibling;
  }
  const joined = dir === 'prev' ? out.reverse().join('\n') : out.join('\n');
  return dir === 'prev' ? joined.slice(-budget) : joined.slice(0, budget);
}

/**
 * 选区跨度（单气泡或连续跨气泡）。**取代**旧的 `selectionBubble()`：
 * 跨气泡不再返回 null（G1），而是带回两端行/气泡给分段器。
 * @returns {{chat: HTMLElement, range: Range, startB: Element, endB: Element,
 *            startRow: HTMLElement, endRow: HTMLElement, multi: boolean}|null}
 */
export function selectionSpan() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!range.toString().trim()) return null;
  const chat = document.getElementById('chat');
  if (!chat) return null;
  const el = (c) => (c && c.nodeType === 1 ? /** @type {Element} */ (c) : (c && c.parentElement) || null);
  const startB = el(range.startContainer)?.closest('.bubble');
  const endB = el(range.endContainer)?.closest('.bubble');
  if (!startB || !endB) return null;
  if (!chat.contains(startB) || !chat.contains(endB)) return null;
  const startRow = /** @type {HTMLElement|null} */ (startB.closest('.row'));
  const endRow = /** @type {HTMLElement|null} */ (endB.closest('.row'));
  if (!startRow || !endRow) return null;
  return { chat, range, startB, endB, startRow, endRow, multi: startB !== endB };
}

/** 合并正文分段（顺序 = 消息在会话流里的顺序 = 引用牌顺序 = 提问里的 quote 顺序）。 */
export function selectionSegments(span) {
  if (!span) return [];
  if (!span.multi) {
    const text = String(span.range.toString() || '').trim();
    return text ? [{ role: rowRoleOf(span.startRow), msgId: msgIdOf(span.startRow), text }] : [];
  }
  const segs = [];
  for (const row of coveredRows(span.chat, span.startRow, span.endRow)) {
    const text = segmentTextOf(row, span.range);
    if (!text) continue;
    segs.push({ role: rowRoleOf(row), msgId: msgIdOf(row), text });
    if (segs.length >= MAX_MERGE_MESSAGES) break;
  }
  return segs;
}

/** 选区快照（within-bubble before/after 窗口；与上一批口径一致）。 */
export function selectionSnapshot(bubble, range) {
  const scope = bubble && range && bubble.contains(range.endContainer) ? bubble : (bubble || document.body);
  let selected = '';
  try { selected = range ? String(range.toString() || '') : ''; } catch { selected = ''; }
  let beforeText = '';
  let afterText = '';
  try {
    if (range && scope.contains(range.startContainer)) {
      const before = document.createRange();
      before.selectNodeContents(scope);
      before.setEnd(range.startContainer, range.startOffset);
      beforeText = before.toString().slice(-SELECTION_CONTEXT_CHARS);
    }
  } catch { beforeText = ''; }
  try {
    if (range && scope.contains(range.endContainer)) {
      const after = document.createRange();
      after.selectNodeContents(scope);
      after.setStart(range.endContainer, range.endOffset);
      afterText = after.toString().slice(0, SELECTION_CONTEXT_CHARS);
    }
  } catch { afterText = ''; }
  return {
    selected,
    before: beforeText,
    after: afterText,
  };
}

/**
 * 合并快照（选区正文 + 分段 + 会话列上下文窗口）。
 * 单条面**逐字沿用**旧口径（`selectionSnapshot` within-bubble 窗口）——多选形态只在
 * 覆盖 ≥2 条时出现，零回归面。
 */
export function mergedSelectionSnapshot(span) {
  if (!span) return null;
  if (!span.multi) {
    const snap = selectionSnapshot(span.startB, span.range);
    return { ...snap, segments: selectionSegments(span), multi: false };
  }
  const segments = selectionSegments(span);
  return {
    selected: segments.map((s) => s.text).join('\n\n'),
    before: columnText(span.chat, span.startRow, 'prev', SELECTION_CONTEXT_CHARS),
    after: columnText(span.chat, span.endRow, 'next', SELECTION_CONTEXT_CHARS),
    segments,
    multi: true,
  };
}

/**
 * 菜单打开前抓取当前选区快照（单气泡/跨气泡均可）。只读，不动 DOM、不清选区
 * —— 调用方拿到快照后自行决定是否 clearSelectionForMenu()。
 * @returns {{snapshot: any, span: any}|null}
 */
export function captureSelectionForMenu() {
  let span = null;
  try { span = selectionSpan(); } catch { span = null; }
  if (!span) return null;
  let snapshot = null;
  try { snapshot = mergedSelectionSnapshot(span); } catch { snapshot = null; }
  if (!snapshot || !String(snapshot.selected || '').trim()) return null;
  return { snapshot, span };
}

/** 选区快照是否覆盖该行（长按/右键落在被选中的消息上才用选区文本）。 */
export function selectionCoversRow(captured, rowEl) {
  if (!captured || !captured.span || !rowEl) return false;
  const s = captured.span;
  if (s.startRow === rowEl || s.endRow === rowEl) return true;
  return !!(s.multi && coveredRows(s.chat, s.startRow, s.endRow).includes(rowEl));
}

/** selectionAsk 在模块装配时登记的「收起 / 重锚 Ask 圆钮」回调。 */
let askHider = null;
let askRestorer = null;
/** 菜单在场标记（打开菜单时保留选区，但圆钮不得在菜单下方重新露出）。 */
let menuOpen = false;
let menuToken = 0;
/** @param {(() => void)|null} fn */
export function registerSelectionAskHider(fn) {
  askHider = typeof fn === 'function' ? fn : null;
}
/** @param {(() => void)|null} fn */
export function registerSelectionAskRestorer(fn) {
  askRestorer = typeof fn === 'function' ? fn : null;
}

/** 菜单在场时选区动作不重开圆钮（selectionAsk.scheduleAnchor 读面）。 */
export function isSelectionMenuOpen() {
  return menuOpen;
}

/**
 * 菜单打开前：保留系统选区高亮（作者令 2026-12-15：不再清选区），只收起解释
 * 圆钮，避免与菜单同屏重叠。返回 token 供 onClose 归还；后续再开菜单会递增 token
 * 使旧 close 的回调失效。
 */
export function hideSelectionAskForMenu() {
  menuOpen = true;
  const token = ++menuToken;
  try { askHider?.(); } catch { /* noop */ }
  return token;
}

/**
 * 菜单关闭后：按**当前选区**恢复解释圆钮（点外/返回关闭时选区仍在 ⇒ 圆钮回来；
 * 点了菜单项则调用方已 clearSelectionForMenu，选区已散 ⇒ 圆钮保持收起）。
 * 微任务延后一拍：选项点击路径是 hidePopupMenu() 后才跑 item.onClick，需等它
 * 同步清完选区再判断，避免圆钮闪一下。
 */
export function restoreSelectionAskAfterMenu(token) {
  queueMicrotask(() => {
    if (token !== menuToken) return;
    menuOpen = false;
    try { askRestorer?.(); } catch { /* noop */ }
  });
}

/**
 * 点了菜单项之后再清系统选区并收起圆钮（与原菜单打开前清选区同效；选区快照已在
 * 菜单弹出前捕获，复制/解释照旧取快照）。
 */
export function clearSelectionForMenu() {
  try { askHider?.(); } catch { /* noop */ }
  try { window.getSelection()?.removeAllRanges(); } catch { /* noop */ }
}
