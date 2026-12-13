/**
 * 刷新恢复当前会话（会话「刷新即消失」修复批，2026-12-13，作者令 P0）。
 *
 * ── 现象与根因（只读取证）────────────────────────────────────────────────
 * 临时/Bot 会话在主窗口打开时走 `botMode.js#openSessionInMainWindow`：它只改前端
 * `state.activeSessionId`，**不发 `switchSession`**，所以服务端进程级唯一槽位
 * `activeId` 不动。整页刷新后 `state.activeSessionId` 为 null，`sessionList` 帧到达
 * 时 `keepCur` 必为假 ⇒ 前端把 `msg.activeId`（服务端全局槽位）当落点，于是「刷新
 * 后落回别人的/别人的默认会话，刚才那个会话消失」。
 *
 * ── 本模块的职责（单一）─────────────────────────────────────────────────
 * 把「本窗口当前停在哪」变成**每条连接自己的**持久事实：切换时记下来，整页刷新时
 * 先读回来，绝不无条件让服务端全局槽位劫持落点。这是作者令 5-3 的「最小形态」：
 * 列表帧语义不变（服务端仍是全局 `activeId`），伤面只在前端落点判定一处。
 *
 * ── 键的选址（作者令 5-2）────────────────────────────────────────────────
 * ① `sessionStorage`（每标签页独立、同一标签页内 F5 存活）：主来源。多标签页互不覆盖。
 * ② `localStorage` + 设备作用域键（`deviceScopedKey`）：跨标签页/跨重启的兜底。
 * 两条键都**独立于** `getLsSessionsKey()` 那张卷轴/草稿表，因此绝不会被
 * `sidebar.js#renderSessionSidebarInner` 里那段「清掉不在列表里的会话键」的 GC
 * 顺手删掉；只有**确认删除**（`forgetActiveSession`，由真实删除动作调用）才清。
 */

import { deviceScopedKey } from './deviceScope.js';
import state from './state.js';

const TAB_KEY = 'active_session_restore';
const DURABLE_SUFFIX = 'active_session_restore';

function tabStore() {
  try {
    return window.sessionStorage || null;
  } catch (e) {
    return null;
  }
}

function durableStore() {
  try {
    return window.localStorage || null;
  } catch (e) {
    return null;
  }
}

function durableKey() {
  try {
    return deviceScopedKey(DURABLE_SUFFIX);
  } catch (e) {
    return DURABLE_SUFFIX;
  }
}

function parseRecord(raw) {
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw);
    if (!rec || typeof rec.id !== 'string' || !rec.id.trim()) return null;
    return {
      id: rec.id.trim(),
      kind: typeof rec.kind === 'string' ? rec.kind : '',
      at: Number(rec.at) || 0,
    };
  } catch (e) {
    return null;
  }
}

function readFrom(store, key) {
  if (!store) return null;
  try {
    return parseRecord(store.getItem(key));
  } catch (e) {
    return null;
  }
}

function writeTo(store, key, id, kind) {
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify({ id, kind, at: Date.now() }));
  } catch (e) {
    /* 配额/隐私模式：记不住就算了，绝不打断会话切换 */
  }
}

function removeFrom(store, key, id) {
  if (!store) return;
  try {
    const rec = parseRecord(store.getItem(key));
    if (!id || !rec || rec.id === id) store.removeItem(key);
  } catch (e) { /* ignore */ }
}

/**
 * 会话种类：优先读当前会话表，其次按 id 前缀推断。
 * 'bot' / 'temp' 这两类会话在刷新后可能**不在** `sessionList` 里（客户端侧临时会话
 * 不落索引），落点判定要靠这个标记决定「乐观恢复」还是「回退到服务端槽位」。
 */
function sessionKindOf(id) {
  const list = Array.isArray(state.sessions) ? state.sessions : [];
  const meta = list.find((s) => s && s.id === id);
  if (meta && typeof meta.sessionKind === 'string' && meta.sessionKind) return meta.sessionKind;
  if (String(id).startsWith('bot-sess-')) return 'bot';
  return '';
}

/** 记下本窗口当前所在会话（切换会话时调用；`id` 为空则保持原记录不动）。 */
export function rememberActiveSession(id, kind) {
  const sid = typeof id === 'string' ? id.trim() : '';
  if (!sid) return;
  const resolved = typeof kind === 'string' && kind ? kind : sessionKindOf(sid);
  writeTo(tabStore(), TAB_KEY, sid, resolved);
  writeTo(durableStore(), durableKey(), sid, resolved);
}

/**
 * 读回上次所在会话。`sessionStorage`（本标签页）优先于 `localStorage`（跨标签页）
 * —— 同一标签页的两个记录若不一致，说明另一个标签页后来覆盖过 durable 键，本标签页
 * 的 F5 仍应回到**本标签页**的会话。
 *
 * @returns {{id: string, kind: string, at: number}|null}
 */
export function readActiveSessionRestore() {
  return readFrom(tabStore(), TAB_KEY) || readFrom(durableStore(), durableKey());
}

/**
 * 确认删除时清账（作者令 5-2：只在该会话确认被删除时才清，绝不随列表 GC 被动删）。
 * 传入 id ⇒ 仅当记录正是该会话时清；不传 ⇒ 无条件清（回退到服务端槽位）。
 */
export function forgetActiveSession(id) {
  const sid = typeof id === 'string' ? id.trim() : '';
  removeFrom(tabStore(), TAB_KEY, sid);
  removeFrom(durableStore(), durableKey(), sid);
}

/**
 * 把「切换即记账」接到既有单缝事件上（`nebflow-session-change`，sidebar/botMode 各
 * 切换路径均已派发）：一个监听点覆盖全部切换来源，不在每个调用点散落记账代码。
 * 幂等——重复调用只注册一次。
 */
let installed = false;

export function installActiveSessionRestore() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('nebflow-session-change', (e) => {
    const detail = (/** @type {CustomEvent} */ (e) && /** @type {CustomEvent} */ (e).detail) || {};
    rememberActiveSession(detail.sessionId, detail.sessionKind);
  });
  window.addEventListener('pagehide', () => {
    rememberActiveSession(state.activeSessionId);
  });
}
