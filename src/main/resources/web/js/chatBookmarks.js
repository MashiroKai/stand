// chatBookmarks.js — 对话书签 IO 与视图（chat-bookmarks 批 2026-12-23）。
//
// 作者令（2026-12-23 21:37 逐字）：「我需要给对话加一个书签功能，就是在footer加上
// 书签按钮，点了之后在搜索聊天记录面板，多一个书签栏，然后可以点击书签来跳转找到
// 消息。并且可以编辑每个书签的名字。」
//
// 数据面（收藏项 5 同律）：引擎侧单源存储 `/api/message-bookmarks`
// （MessageBookmarksRoutes.scala）为真源；本模块内存缓存 = 运行期视图；无本地镜像
// —— 书签挂的是「回到某条消息」的指针，离线不可达时视图保持上次真源，不做本地
// 幻影写。WS `messageBookmarksChanged` 推送（版本号闸）⇒ 强制重拉。
// 纯逻辑在 chatBookmarksCore.js；footer 钮在 msgBookmarkButton.js；面板页签在
// chatSearch.js。跨设备账号级云同步本批不接（留项，与收藏的 AccountSyncStore
// family 接法对齐）。
import { key } from './branding.js';
import { t } from './i18n.js';
import {
  normalizeBookmarkList, normalizeBookmarkEntry, bookmarkedEntryOf,
  toggleBookmarkInList, renameBookmarkInList, defaultBookmarkTitle,
} from './chatBookmarksCore.js';

export const BOOKMARKS_CHANGE_EVENT = 'nebflow-chat-bookmarks-change';
/** 书签字形 path 字面量单源（lucide bookmark）：footer 钮与面板行共用这一份——
 *  字形漂移即第二套样式，禁（FAV_STAR_PATH 同纪律）。 */
export const BOOKMARK_PATH = 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z';

/** @typedef {{sid: string, mid: string, title: string, excerpt: string, senderRole: 'user'|'assistant', ts: number, savedAt: number}} ChatBookmark */

/** 引擎真源的内存视图。 */
let cache = [];
let remoteVersion = 0;
let hasSyncedOnce = false;
let syncPromise = null;
let mutationQueue = Promise.resolve();

function bookmarksAuthHeaders() {
  const tok = localStorage.getItem(key('token')) || '';
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}

/** 运行期只读视图（渲染层勿缓存返回值——每次变更会换数组本体）。 */
export function loadBookmarks() {
  return cache;
}

/** @returns {boolean} 该消息（sid+mid）是否已有书签 */
export function isBookmarked(sid, mid) {
  return !!bookmarkedEntryOf(cache, sid, mid);
}

function applyBookmarksView(list) {
  cache = list;
  window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGE_EVENT));
}

/**
 * 与引擎同步（启动即尽早调用；WS 推送后 force=true 强制重拉）。
 * 无收藏页那种「本地镜像迁移」腿——书签没有 localStorage 前史，引擎空表 = 真空表。
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<void>}
 */
export function syncChatBookmarks(opts = {}) {
  const force = Boolean(opts && opts.force);
  if (!force && syncPromise) return syncPromise;
  const run = (async () => {
    try {
      const resp = await fetch('/api/message-bookmarks', {
        headers: bookmarksAuthHeaders(),
        credentials: 'same-origin',
      });
      if (!resp.ok) return;
      const data = await resp.json().catch(() => null);
      if (data && Number.isFinite(data.version)) remoteVersion = Number(data.version);
      hasSyncedOnce = true;
      applyBookmarksView(normalizeBookmarkList(data && data.list));
    } catch (_) {
      // 引擎不可达：沿用内存视图（下次 WS 推送 / 重连 / 重开面板再收敛）。
    }
  })();
  syncPromise = run;
  return run;
}

/** WS `messageBookmarksChanged` 推送处理：版本更新（或本地从未同步）⇒ 重拉真源。 */
export function handleBookmarksChangedFrame(msg) {
  const pushedVer = Number.isFinite(msg && msg.version) ? Number(msg.version) : -1;
  if (pushedVer >= 0 && pushedVer <= remoteVersion && hasSyncedOnce) return Promise.resolve();
  return syncChatBookmarks({ force: true });
}

/** 单条变更持久化（串行队列 + resp.ok 校验 + 失败回滚与提示，绝不静默吞错）。 */
function enqueueSingleMutation(op, entry, rollbackFn) {
  const task = mutationQueue.then(async () => {
    try {
      const resp = await fetch('/api/message-bookmarks/mutate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bookmarksAuthHeaders() },
        credentials: 'same-origin',
        body: JSON.stringify({ op, entry }),
      });
      if (!resp.ok) throw new Error(`Bookmark mutate failed (${resp.status})`);
      const data = await resp.json().catch(() => null);
      hasSyncedOnce = true;
      if (data && Number.isFinite(data.version)) remoteVersion = Number(data.version);
      if (data && Array.isArray(data.list)) applyBookmarksView(normalizeBookmarkList(data.list));
      return true;
    } catch (_) {
      rollbackFn();
      // 轻提示走 window.__showToast 缝（msgBookmarkButton / popFavoriteStar 同款）
      // ——🔴 不 import modal.js：modal→ws→chatView→msgQuote 是既有环段，本模块
      // 再挂 modal 即把书签链闭进 SCC（circular 门 2026-12-23 实测）。
      window.__showToast?.(t('chat.bookmark.saveFailed'), 'error');
      return false;
    }
  });
  mutationQueue = task.then(() => undefined, () => undefined);
  return task;
}

/**
 * 切换一条书签（footer 钮唯一写入口）。
 * @param {{sid: string, mid: string, title?: string, excerpt?: string, senderRole?: string, ts?: number}} item
 * @returns {boolean} 切换后是否为已书签
 */
export function toggleBookmark(item) {
  const before = cache.slice();
  const wasOn = !!bookmarkedEntryOf(before, item && item.sid, item && item.mid);
  const prevEntry = wasOn ? before.find((b) => b.sid === item.sid && b.mid === item.mid) : null;
  const { list, on } = toggleBookmarkInList(before, item, Date.now());
  applyBookmarksView(list);
  const entryPayload = on
    ? (list.find((b) => b.sid === item.sid && b.mid === item.mid) || item)
    : { sid: item.sid, mid: item.mid };
  void enqueueSingleMutation(on ? 'add' : 'remove', entryPayload, () => {
    const cur = loadBookmarks();
    const rolled = on
      ? cur.filter((b) => !(b.sid === item.sid && b.mid === item.mid))
      : normalizeBookmarkList([prevEntry || item, ...cur]);
    applyBookmarksView(rolled);
  });
  return on;
}

/** 从书签档移除一条（面板行移除钮；幂等，不在表内 = 直接成功）。 */
export function removeBookmark(sid, mid) {
  const before = cache.slice();
  const prevEntry = bookmarkedEntryOf(before, sid, mid);
  if (!prevEntry) return Promise.resolve(true);
  applyBookmarksView(before.filter((b) => b !== prevEntry));
  return enqueueSingleMutation('remove', { sid, mid }, () => {
    applyBookmarksView(normalizeBookmarkList([prevEntry, ...loadBookmarks()]));
  });
}

/**
 * 行内改名（面板书签名）。空名 = 不发（保持原名）；成功/失败由串行队列回报，
 * 视图先优落地、失败回滚（与 toggle 同律）。
 * @returns {boolean} 是否发起了改名
 */
export function renameBookmark(sid, mid, title) {
  const name = String(title || '').trim();
  const prevEntry = bookmarkedEntryOf(cache, sid, mid);
  if (!prevEntry || !name || name === prevEntry.title) return false;
  applyBookmarksView(renameBookmarkInList(cache, sid, mid, name));
  void enqueueSingleMutation('rename', { sid, mid, title: name }, () => {
    applyBookmarksView(renameBookmarkInList(loadBookmarks(), sid, mid, prevEntry.title));
  });
  return true;
}

/** 新建书签条目的默认名（快照摘要截段；面板/日志展示兜底由调用方走 locale 键）。 */
export function bookmarkFallbackTitle(excerpt) {
  return defaultBookmarkTitle(excerpt);
}

/** 便捷面：构造 toggleBookmark 的条目载荷（mid 缺席 = null ⇒ 调用方不写书签）。 */
export function bookmarkPayloadOf({ sid, mid, text = '', senderRole = 'assistant', ts = 0 }) {
  const entry = normalizeBookmarkEntry({
    sid, mid, title: '', excerpt: text, senderRole, ts, savedAt: Date.now(),
  });
  return entry;
}
