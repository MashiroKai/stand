// chat/sessionOpenInstant.js — 「点开即见」批 1 的纯决策/载荷助手（2026-12-19）。
//
// 目标（作者 22:47 报障「消息列表都已经看到消息摘要了 点进会话却看不到 还是要加载」）：
//   ① 点开会话的瞬间就用会话列表已有的 `lastPreview` 渲染最后一条（占位，带既有
//      `.history-loader` 加载态），不再白屏等历史帧；
//   ② 最近一屏本地缓存（既有 chat/sessionHistoryCache.js）继续「先出缓存、再对账」，
//      本模块只补它的收敛助手（账号分区、按预算裁尾、帧落账分类）；
//   ③ 悬停/聚焦预取（chat/sessionPrefetch.js#prefetchSessionOnIntent）。
//
// 纪律：本模块**零顶层副作用、零浏览器全局依赖**（纯函数），Node 单测可直接 import；
// 浏览器侧仅在调用时读传入参数 / 默认全局。开关（默认开）：
//   · configData → state.parsedConfig.features.sessionOpenInstant === false ⇒ 关；
//   · window.__NF_SESSION_OPEN_INSTANT__ === false ⇒ 关（测试/运维缝），关闭回退旧行为。

/** 占位正文上限（列表摘要本身已短；这里再夹一次防异常长串拖慢首屏 DOM）。 */
export const INSTANT_PLACEHOLDER_TEXT_CAP = 280;

/**
 * 「点开即见」开关是否开启（默认开；显式 false 才关）。
 * @param {any} config state.parsedConfig（缺席/非对象 ⇒ 默认开）
 * @param {any} [win] 测试可注入；缺省读全局 window
 * @returns {boolean}
 */
export function isSessionOpenInstantEnabled(config, win) {
  const w = win === undefined ? (typeof window !== 'undefined' ? window : null) : win;
  if (w && w.__NF_SESSION_OPEN_INSTANT__ === false) return false;
  const flag = config && typeof config === 'object' && config.features && typeof config.features === 'object'
    ? config.features.sessionOpenInstant
    : undefined;
  return flag !== false;
}

/**
 * 归一化列表摘要文本（压空白 + 夹上限；无摘要返回空串）。
 * @param {any} meta 会话列表条目（含 lastPreview）
 * @returns {string}
 */
export function normalizePreviewText(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const raw = typeof meta.lastPreview === 'string' ? meta.lastPreview : '';
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  return compact.length > INSTANT_PLACEHOLDER_TEXT_CAP
    ? compact.slice(0, INSTANT_PLACEHOLDER_TEXT_CAP) + '…'
    : compact;
}

/**
 * 由会话列表条目构造首屏占位载荷（最后一条摘要）；无摘要/无 id 返回 null。
 * @param {any} meta
 * @returns {{ sessionId: string, text: string, ts: number } | null}
 */
export function buildLastMessagePlaceholder(meta) {
  if (!meta || typeof meta.id !== 'string' || !meta.id) return null;
  const text = normalizePreviewText(meta);
  if (!text) return null;
  const ts = Number(meta.lastMessageAt || meta.updatedAt || meta.createdAt || 0) || 0;
  return { sessionId: meta.id, text, ts };
}

/**
 * 点开会话时的首屏决策（纯函数，供 sidebar.js#resetChatForActiveSession 消费，
 * 也是「开关关闭回退旧行为」单测的判据）。
 * @param {object} input
 * @param {string} input.sessionId
 * @param {any} input.meta 会话列表条目
 * @param {boolean} input.hasCache 同步/本地缓存是否命中
 * @param {boolean} input.pending 新会话（_pending / _justCreated）不拉历史
 * @param {boolean} [input.enabled] 开关
 * @returns {{ mode: 'empty' | 'cache' | 'pending' | 'placeholder' | 'legacy', placeholder: { sessionId: string, text: string, ts: number } | null }}
 */
export function planSessionOpen(input) {
  const sid = input && typeof input.sessionId === 'string' ? input.sessionId : '';
  const placeholder = null;
  if (!sid) return { mode: 'empty', placeholder };
  if (input && input.hasCache) return { mode: 'cache', placeholder };
  if (input && input.pending) return { mode: 'pending', placeholder };
  if (input && input.enabled) {
    const built = buildLastMessagePlaceholder(input.meta);
    if (built) return { mode: 'placeholder', placeholder: built };
  }
  return { mode: 'legacy', placeholder };
}

/**
 * 在聊天流末尾挂一条「最后一条摘要」占位行（与既有 .row/.bubble 同一形态族；
 * 真历史/缓存重放会清空聊天流，占位随之退场；加载态复用 .history-loader）。
 * @param {any} chat 聊天容器（DOM Element）
 * @param {{ sessionId?: string, text: string }} placeholder
 * @param {any} [doc] 测试可注入最小 document 桩；缺省读全局 document
 * @returns {any} 占位行节点
 */
export function renderInstantPlaceholder(chat, placeholder, doc) {
  const d = doc === undefined ? document : doc;
  const row = d.createElement('div');
  row.className = 'row ai session-open-placeholder';
  row.setAttribute('data-session-open-placeholder', '1');
  if (placeholder && placeholder.sessionId) row.setAttribute('data-session-id', placeholder.sessionId);
  const bubble = d.createElement('div');
  bubble.className = 'bubble ai session-open-placeholder-bubble';
  const text = d.createElement('div');
  text.className = 'session-open-placeholder-text';
  text.textContent = placeholder && typeof placeholder.text === 'string' ? placeholder.text : '';
  bubble.appendChild(text);
  row.appendChild(bubble);
  if (chat && typeof chat.appendChild === 'function') chat.appendChild(row);
  return row;
}

/**
 * 快照账号分区判据（切换账号正确收敛：旧账号/无标签条目在已登录账号下不可见；
 * 账号未知 '' 时同标签 '' / 旧无标签条目仍可用——本地未登录模式不砍）。
 * @param {any} snap 持久快照（含 acct 字段；旧格式无 acct = 视为 ''）
 * @param {string} acct 当前账号分区键（fmMessageCache.getCacheAccount()）
 * @returns {boolean}
 */
export function isSnapshotUsableForAccount(snap, acct) {
  if (!snap || typeof snap !== 'object' || !Array.isArray(snap.messages)) return false;
  const current = typeof acct === 'string' ? acct : '';
  const tag = typeof snap.acct === 'string' ? snap.acct : '';
  return tag === current;
}

/**
 * 从尾部按预算裁消息（超出预算时丢最旧、至少保留最后一条且其自身不超预算；
 * 一条都放不下 ⇒ 返回空数组让调用方跳过落盘，不半写损坏快照）。
 * @param {any[]} messages
 * @param {number} offset 原窗口起点下标
 * @param {number} maxUnits 预算（字符或字节数；不含外壳开销，由调用方预留）
 * @param {(msg: any) => number} measure 单条计量函数
 * @returns {{ messages: any[], offset: number }}
 */
export function trimTailToBudget(messages, offset, maxUnits, measure) {
  const list = Array.isArray(messages) ? messages : [];
  const base = Number.isFinite(Number(offset)) ? Number(offset) : 0;
  const limit = Number.isFinite(Number(maxUnits)) ? Number(maxUnits) : 0;
  if (!list.length || limit <= 0) return { messages: [], offset: base };
  /** @type {any[]} */
  const kept = [];
  let used = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const unit = Math.max(0, Number(measure ? measure(list[i]) : 0) || 0);
    if (unit > limit) break;
    if (kept.length && used + unit > limit) break;
    kept.unshift(list[i]);
    used += unit;
  }
  return { messages: kept, offset: base + (list.length - kept.length) };
}

/**
 * UTF-8 字节估算（有 TextEncoder 用其精确值；否则按 2 字节/字符保守估）。
 * @param {string} text
 * @returns {number}
 */
export function utf8ByteLength(text) {
  const s = typeof text === 'string' ? text : '';
  if (!s) return 0;
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  } catch { /* fall through */ }
  return s.length * 2;
}

/**
 * `historyPage` 帧对本地尾页缓存的落账动作（纯函数；覆盖乱序/旧页/删除/撤回收敛）：
 *   · 错误帧、旧页请求（requestedBeforeIndex != null）、陌生帧 ⇒ `ignore`（不动缓存）；
 *   · `unchanged` ⇒ `keep`（缓存原样保留，对账完成）；
 *   · `appendDelta` ⇒ 有旧条目 `append`，无旧条目 `ignore`（不把孤立增量当尾页）；
 *   · 全量帧 ⇒ 尾页（offset + len >= total）或无旧条目 ⇒ `replace`（整替，含删除/
 *     撤回/空会话清空）；否则 `ignore`（非尾页不回写尾缓存）。
 * @param {any} prev 当前缓存条目（可 null）
 * @param {any} frame historyPage 帧
 * @returns {'ignore' | 'keep' | 'append' | 'replace'}
 */
export function classifyHistoryFrameForCache(prev, frame) {
  if (!frame || typeof frame !== 'object') return 'ignore';
  if (frame.status === 'error' || frame.ok === false) return 'ignore';
  if (frame.requestedBeforeIndex != null) return 'ignore';
  if (frame.unchanged === true) return 'keep';
  if (!Array.isArray(frame.messages)) return 'ignore';
  if (frame.appendDelta === true) return prev ? 'append' : 'ignore';
  const total = typeof frame.total === 'number' ? frame.total : 0;
  const offset = typeof frame.offset === 'number' ? frame.offset : 0;
  const isTailPage = offset + frame.messages.length >= total;
  return (isTailPage || !prev) ? 'replace' : 'ignore';
}

/**
 * 5840 批 1（2026-12-22）：会话打开/重连「本地层命中选择」（纯函数，无浏览器依赖）。
 * 优先级：IDB（浏览器本地、零网络、手机可用）> 引擎回环页（lpc，桌面跨实例缝，
 * 手机视口被闸死恒 null）。空消息数组不算命中（空条目无重放价值也无指纹）。
 * 任一命中 ⇒ 调用方重放并带 `knownFingerprint` 对账（引擎回 unchanged/appendDelta，
 * 不再整页重拉）；null ⇒ 纯拉取。
 * @param {{ idbHit?: any, lpcEnabled?: boolean, lpcHit?: any }} [input]
 * @returns {any} 命中的尾页载荷（messages/pageFingerprint/total/offset/hasMore…），未命中 null
 */
export function pickLocalHistoryHit(input) {
  if (!input || typeof input !== 'object') return null;
  const idb = input.idbHit && Array.isArray(input.idbHit.messages) && input.idbHit.messages.length
    ? input.idbHit
    : null;
  if (idb) return idb;
  const lpc = !!input.lpcEnabled && input.lpcHit && Array.isArray(input.lpcHit.messages) && input.lpcHit.messages.length
    ? input.lpcHit
    : null;
  return lpc || null;
}
