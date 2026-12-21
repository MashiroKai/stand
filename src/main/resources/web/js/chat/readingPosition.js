// chat/readingPosition.js — 主聊天会话（agent/bot/temp 窗）阅读位置的本机持久化 +
// 换会话回位驱动（作者 2026-12-21 10:50「切换会话，保留会话阅读进度」）。
//
// ── 口径（对齐既有产品做法）────────────────────────────────────────────────
// 「消息」页 readingPosition.js（作者 2026-12-17 22:10 裁定）与 canvas
// attachReadingPosition 同一「本机小 map」形态，本模块是它在主聊天窗的兄弟件：
//   · 记什么 = 视口顶边所在**承载行**（`data-mid`，messageIdentity.js 的唯一身份
//     面；thinking/system 等非承载行不打标，捕获时向下走到最近承载行）的 mid +
//     该行顶边相对视口顶边的像素偏移；
//   · 按会话 id 存本机 localStorage，不设过期，LRU 60 条封顶；只存本机不跨设备；
//   · 贴底离开 = 「在最新」→ 清记录：下次进入仍落底 —— 2026-12-16 01:17 裁定
//     （「点击一个会话都应该从底部开始」）对**贴底离开再回来**与**重复点开当前
//     会话**两个常态不变；本批只把「停在中段历史里」的读者接住；
//   · 恢复时机 = 进入会话的两种落点：切换（resetChatForActiveSession 的真切换腿）
//     与冷启动（刷新恢复当前会话）—— 与消息页/ canvas「开窗恢复」同形态；
//   · 锚点已在已加载窗口 ⇒ settleAnchor 武装窗逐帧落位（手机层 re-parent /
//     迟到布局增长吃得住）；不在 ⇒ 沿既有 beforeIndex 补页链拉到锚点所在页再落位
//     （main.js historyPage 补页分支原样复用，锚保持/去重账本不重写）；
//     拉不到（撤回/归档裁移/超轮次）⇒ 清失效记录 + 按 2026-12-16 裁定落底。
//
// 纯叶模块（零 app-state import、零顶层副作用），读写均吞存储异常（隐私模式 /
// 配额满不得阻断聊天窗）。

import { settleAnchor } from './settleAnchor.js';
import { settleBottom, cancelSettleBottom } from './settleBottom.js';
import { fetchPrimaryHistory } from './primaryHistoryFetch.js';
import { pinChatToBottom, resumeScrollFollow } from '../utils.js';

const STORAGE_KEY = 'nebflow.sessionReadingPositions.v1';

/** 存储条目上限（LRU，按 updatedAt 淘汰）——与消息页/canvas 同量级的本机小 map。 */
const STORE_CAP = 60;

/** 锚点不可达时补页链的最大轮次（40 页 × 50 条 ≈ 2000 行防呆，消息页同档）。 */
const PAGE_ROUNDS_MAX = 40;
/** 轮询步长（ms）——消息页 resolveReadingRestore 同款。 */
const POLL_MS = 50;
/** 初载/对账收口等待上限（ms）。 */
const INITIAL_WAIT_TIMEOUT_MS = 10000;
/** 单页补页等待上限（ms）——超时即视为本轮失败，进入下一轮判据。 */
const PAGE_WAIT_TIMEOUT_MS = 8000;
/** 用户意图事件（document 捕获期；任一命中即放弃尚未落位的恢复）。 */
const INTENT_EVENTS = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'mousedown', 'keydown'];

/**
 * @typedef {{ mid: string, offset: number, updatedAt: number }} SessionReadingEntry
 */

/** @returns {Record<string, SessionReadingEntry>} */
function readStore() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** @param {Record<string, SessionReadingEntry>} store */
function writeStore(store) {
  try {
    if (typeof localStorage === 'undefined') return;
    const keys = Object.keys(store);
    if (keys.length === 0) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    if (keys.length > STORE_CAP) {
      keys.sort((a, b) => (Number(store[a] && store[a].updatedAt) || 0) - (Number(store[b] && store[b].updatedAt) || 0));
      for (const k of keys.slice(0, keys.length - STORE_CAP)) delete store[k];
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Quota / private mode: non-fatal, the page keeps working without persistence.
  }
}

/**
 * Read the saved reading position for a chat session.
 * @param {string | null | undefined} sessionId
 * @returns {{ mid: string, offset: number } | null}
 */
export function getSessionReadingPosition(sessionId) {
  const sid = sessionId == null ? '' : String(sessionId);
  if (!sid) return null;
  const entry = readStore()[sid];
  if (!entry || typeof entry !== 'object') return null;
  const mid = typeof entry.mid === 'string' || typeof entry.mid === 'number' ? String(entry.mid) : '';
  const offset = Number(entry.offset);
  if (!mid || !Number.isFinite(offset)) return null;
  return { mid, offset };
}

/**
 * Save the reading position for a chat session.
 * @param {string | null | undefined} sessionId
 * @param {{ mid: string, offset: number }} pos
 */
export function saveSessionReadingPosition(sessionId, pos) {
  const sid = sessionId == null ? '' : String(sessionId);
  if (!sid || !pos) return;
  const mid = typeof pos.mid === 'string' || typeof pos.mid === 'number' ? String(pos.mid) : '';
  const offset = Number(pos.offset);
  if (!mid || !Number.isFinite(offset)) return;
  const store = readStore();
  store[sid] = { mid, offset, updatedAt: Date.now() };
  writeStore(store);
}

/**
 * Remove the saved reading position for a chat session.
 * @param {string | null | undefined} sessionId
 */
export function clearSessionReadingPosition(sessionId) {
  const sid = sessionId == null ? '' : String(sessionId);
  if (!sid) return;
  const store = readStore();
  if (!Object.prototype.hasOwnProperty.call(store, sid)) return;
  delete store[sid];
  writeStore(store);
}

/** DOM 按 `data-mid` 直查承载行（chatSearch#rowByMid 同一身份面）。 */
function rowByMid(chat, mid) {
  if (!chat || !mid) return null;
  const esc = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(mid) : mid;
  const el = chat.querySelector(`[data-mid="${esc}"]`);
  return el ? (el.closest('.row, .tool-card') || el) : null;
}

/**
 * 采集主聊天窗当前视口的阅读锚。
 * @param {import('../chatView.js').ChatView} view
 * @returns {{ kind: 'bottom' } | { kind: 'anchor', mid: string, offset: number } | null}
 *   `null` = 无可锚面（空流/加载中/布局未就绪）——调用方不落盘不清账。
 */
export function captureChatReadingPosition(view) {
  const chat = view && view.dom && view.dom.chat;
  if (!chat || !chat.isConnected) return null;
  // 初载未落帧时 chat 是空的：此刻的几何（贴底/顶部）都是加载态而非阅读态。
  if (view.pagination && view.pagination.pendingInitialLoad) return null;
  const gap = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
  if (gap <= 2) return { kind: 'bottom' };
  const chatRect = chat.getBoundingClientRect();
  if (chatRect.height <= 0 || chatRect.width <= 0) return null;
  // 首个（部分）可见的承载行：底边越过视口顶边即算（messages.js
  // firstVisibleMessageNode 同判据）。thinking/system 等无 mid 行自动跳过。
  for (const el of chat.querySelectorAll('.row[data-mid]')) {
    const row = /** @type {HTMLElement} */ (el.closest('.row, .tool-card') || el);
    const r = row.getBoundingClientRect();
    if (r.height <= 0) continue;
    if (r.bottom > chatRect.top + 0.5) {
      return {
        kind: 'anchor',
        mid: String(el.getAttribute('data-mid') || ''),
        offset: Math.round((r.top - chatRect.top) * 100) / 100,
      };
    }
  }
  return null;
}

// ── 回位驱动（arm + drive）────────────────────────────────────────────────
// view -> 恢复会话记录。armReadingRestore 在 resetChatForActiveSession 早期武装
// （此后滚动节流落盘对 restoreBusy 的视图静默，不得拿中间态覆盖已存锚点）；
// driveReadingRestore 在 resetChat 尾部点火，等初载/对账收口后落位或补页。

/** @type {WeakMap<object, {
 *   sid: string, mid: string, offset: number,
 *   active: boolean, userIntent: boolean, settleOff: (() => void) | null, intentOff: (() => void) | null,
 * }>} */
const drives = new WeakMap();

/** 恢复是否仍在进行（补页驱动中 / 落位窗武装中）——滚动落盘让位的判据。 */
export function restoreBusy(view) {
  const rs = drives.get(view);
  return !!rs && (rs.active || !!rs.settleOff);
}

/**
 * 武装一次回位（记录锚点；真正点火在 driveReadingRestore）。
 * @param {import('../chatView.js').ChatView} view
 * @param {string | null | undefined} sid
 * @param {{ mid: string, offset: number } | null} saved 预读的已存锚点（避免二次读账）
 */
export function armReadingRestore(view, sid, saved) {
  if (!view || !saved) return;
  drives.set(view, {
    sid: String(sid),
    mid: saved.mid,
    offset: saved.offset,
    active: false,
    userIntent: false,
    settleOff: null,
    intentOff: null,
  });
}

/** 拆掉未落位的恢复状态（会话再切换 / 显式落底手势用；幂等）。 */
export function cancelReadingRestore(view) {
  const rs = drives.get(view);
  if (!rs) return;
  drives.delete(view);
  if (rs.settleOff) { const off = rs.settleOff; rs.settleOff = null; off(); }
  if (rs.intentOff) { const off = rs.intentOff; rs.intentOff = null; off(); }
}

/**
 * 驱动已武装的回位（幂等；多次点火只跑一份）。异步自驱，调用方不 await。
 * @param {import('../chatView.js').ChatView} view
 */
export function driveReadingRestore(view) {
  const rs = drives.get(view);
  if (!rs || rs.active) return;
  if (!view.sessionId || view.sessionId !== rs.sid) { drives.delete(view); return; }
  rs.active = true;
  void (async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const chatOf = () => (view.dom && view.dom.chat) || null;
    // 已被取消/替换（cancelReadingRestore 或重新 arm）或会话已再切 ⇒ 本驱动作废；
    // 已武装的 settleAnchor 窗自己会拆。🔴 不判分页对象身份：同一轮 resetChat 里
    // resetPagination() 会**整替** pagination（arm 发生在它之前），身份判恒真会让
    // 驱动当场自废；真切换由 sessionId 守卫拦截。循环体内每拍重读 view.pagination。
    const gone = () => drives.get(view) !== rs || view.sessionId !== rs.sid;
    const onIntent = () => { rs.userIntent = true; };
    let doc = null;
    try { doc = typeof document !== 'undefined' ? document : null; } catch { doc = null; }
    if (doc) for (const ev of INTENT_EVENTS) doc.addEventListener(ev, onIntent, { capture: true, passive: true });
    rs.intentOff = () => {
      if (doc) for (const ev of INTENT_EVENTS) doc.removeEventListener(ev, onIntent, true);
      rs.intentOff = null;
    };
    try {
      // ① 等初载/对账收口：贴底重放腿会 wipe + 钉底（follow 已被 arm 方挂起则不钉），
      //    锚点判读必须等真帧挂载完；10s 兜底防呆。
      for (let i = 0; i < Math.ceil(INITIAL_WAIT_TIMEOUT_MS / POLL_MS); i++) {
        if (gone()) return;
        const c = chatOf();
        if (c && rowByMid(c, rs.mid)) break;
        const p = view.pagination;
        if (!p.pendingInitialLoad && !p.loading && !p.pendingReconcile) break;
        await wait(POLL_MS);
      }
      // ② 锚点不在已加载窗口 ⇒ 沿 beforeIndex 补页链拉到锚点页。fetchPrimaryHistory
      //    自带 loading 闸 + 单飞 + 重试；响应走 main.js 补页分支原样挂载（锚保持）。
      for (let rounds = 0; rounds < PAGE_ROUNDS_MAX; rounds++) {
        if (gone()) return;
        const c = chatOf();
        if (c && rowByMid(c, rs.mid)) break;
        if (rs.userIntent) return; // 用户接手，不再代拉
        const p = view.pagination;
        if (p.loading || p.pendingInitialLoad || p.pendingReconcile) { await wait(POLL_MS); continue; }
        if (!p.hasMore || p.offset <= 0) break; // 到顶仍未命中 ⇒ 不可达
        const paginationAtStart = p;
        fetchPrimaryHistory(view, rs.sid, { limit: 50, beforeIndex: p.offset });
        const deadline = Date.now() + PAGE_WAIT_TIMEOUT_MS;
        while (Date.now() < deadline) {
          if (gone()) return;
          if (view.pagination !== paginationAtStart) break;
          if (!view.pagination.loading) break;
          await wait(POLL_MS);
        }
      }
      if (gone() || rs.userIntent) return;
      const c = chatOf();
      const row = c && rowByMid(c, rs.mid);
      if (row) {
        // ③ 落位：武装窗逐帧收敛到「锚行顶边 - 视口顶边 = offset」。用户一动手
        //    （settleAnchor 自带意图监听）或超时即拆窗，控制权即时归还。
        cancelSettleBottom(c);
        rs.settleOff = settleAnchor(c, () => rowByMid(c, rs.mid), rs.offset, {
          onDone: () => {
            rs.settleOff = null;
            if (drives.get(view) === rs) drives.delete(view);
          },
        });
        return;
      }
      // ④ 锚点不可达（撤回/归档裁移/超轮次）：清失效记录；用户未接手 ⇒ 按
      //    2026-12-16 裁定落底（跟随意图复位 + 武装落底窗）。
      clearSessionReadingPosition(rs.sid);
      if (!rs.userIntent) {
        const fc = chatOf();
        pinChatToBottom(view, fc, { force: true });
        settleBottom(fc);
      }
    } finally {
      if (rs.intentOff) rs.intentOff();
      rs.active = false;
      // 落位窗武装着 ⇒ 留在 map 里（滚动落盘让位 + settle onDone 收尾）；
      // 其余路径当场出清。
      if (!rs.settleOff && drives.get(view) === rs) drives.delete(view);
    }
  })();
}

// ── 滚动节流落盘（离开/换会话由 flushChatReadingPositionSave 同步收口）──────

/** @type {WeakMap<object, number>} */
const saveTimers = new WeakMap();

/**
 * 滚动中节流保存（挂在视图唯一的滚动闸上；恢复进行中静默，不拿中间态覆盖已存锚点）。
 * @param {import('../chatView.js').ChatView | null} view
 */
export function scheduleChatReadingPositionSave(view) {
  if (!view || !view.dom || !view.dom.chat) return;
  if (restoreBusy(view)) return;
  if (saveTimers.has(view)) return;
  saveTimers.set(view, setTimeout(() => {
    saveTimers.delete(view);
    if (restoreBusy(view)) return;
    flushChatReadingPositionSave(view);
  }, 120));
}

/**
 * 同步采集 + 落盘（贴底 = 清记录）。resetChatForActiveSession 的真切换腿在
 * `pv.sessionId` 重指**之前**调用 —— chat DOM 与 sessionId 同属离开中的会话。
 * @param {import('../chatView.js').ChatView | null} view
 */
export function flushChatReadingPositionSave(view) {
  if (!view) return;
  const timer = saveTimers.get(view);
  if (timer) { clearTimeout(timer); saveTimers.delete(view); }
  const sid = view.sessionId;
  if (!sid) return;
  const cap = captureChatReadingPosition(view);
  if (!cap) return;
  if (cap.kind === 'bottom') clearSessionReadingPosition(sid);
  else saveSessionReadingPosition(sid, { mid: cap.mid, offset: cap.offset });
}
