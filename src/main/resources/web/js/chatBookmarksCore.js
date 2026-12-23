// chatBookmarksCore.js — 对话书签纯逻辑（chat-bookmarks 批 2026-12-23）。
//
// 作者令（2026-12-23 21:37 逐字）：「我需要给对话加一个书签功能，就是在footer加上
// 书签按钮，点了之后在搜索聊天记录面板，多一个书签栏，然后可以点击书签来跳转找到
// 消息。并且可以编辑每个书签的名字。」
//
// 定位：消息级书签的增删/去重/归一化/改名收口（node --test 可测）；IO 与 DOM 在
// chatBookmarks.js（引擎真源 + 内存运行视图），footer 钮在 msgBookmarkButton.js，
// 面板页签在 chatSearch.js。书签身份 = 会话 sid + 消息 mid（持久身份，双端钉死形，
// 见 js/messageIdentity.js）；正文快照（excerpt/ts/senderRole）随条目落盘，消息被
// 压缩/裁剪后书签仍可读、跳转腿仍可按 ts+textPrefix 兜底定位。

export const BOOKMARKS_MAX = 200;
/** 正文快照上限（与引擎侧 normalizeEntry 同口径）。 */
export const BOOKMARK_EXCERPT_MAX = 200;
/** 书签名上限（默认名 = excerpt 截段；行内改名同上限）。 */
export const BOOKMARK_TITLE_MAX = 60;

/** 条目归一键：会话 id + 消息身份（sid 是 UUID、mid 三段形，都不含 `|`）。 */
export function bookmarkKey(sid, mid) {
  return `${sid}|${mid}`;
}

/** 默认书签名（纯）：摘要截段；空摘要 = 空串（渲染层回落 locale 兜底名）。 */
export function defaultBookmarkTitle(excerpt) {
  return String(excerpt || '').trim().slice(0, BOOKMARK_TITLE_MAX);
}

/** 单条归一化（纯）：sid/mid 非空必需；senderRole 收口 user/assistant；字段截断。
 *  @returns {import('./chatBookmarks.js').ChatBookmark|null} */
export function normalizeBookmarkEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sid = String(raw.sid || '').trim();
  const mid = String(raw.mid || '').trim();
  if (!sid || !mid || /\s/.test(mid)) return null;
  const excerpt = String(raw.excerpt || '').trim().slice(0, BOOKMARK_EXCERPT_MAX);
  const rawTitle = String(raw.title || '').trim();
  const title = (rawTitle || defaultBookmarkTitle(excerpt)).slice(0, BOOKMARK_TITLE_MAX);
  const senderRole = raw.senderRole === 'user' ? 'user' : 'assistant';
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.trunc(Number(v)) : 0);
  return {
    sid,
    mid,
    title,
    excerpt,
    senderRole,
    ts: num(raw.ts),
    savedAt: num(raw.savedAt),
  };
}

/** 整表归一化（纯）：去重（按归一键，保首见 = 表首优先）、丢非法、截上限。 */
export function normalizeBookmarkList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const e = normalizeBookmarkEntry(item);
    if (!e) continue;
    const k = bookmarkKey(e.sid, e.mid);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
    if (out.length >= BOOKMARKS_MAX) break;
  }
  return out;
}

/** 该消息是否已有书签；返回条目或 null。 */
export function bookmarkedEntryOf(list, sid, mid) {
  if (!sid || !mid) return null;
  return (list || []).find((b) => b.sid === sid && b.mid === mid) || null;
}

/** 切换（纯，不改入参）：未收藏 → 表首插入一条（savedAt = now，默认名 = 摘要截段
 *  或调用方带来的 title）；已收藏 → 移除。返回 { list, on }。 */
export function toggleBookmarkInList(list, item, now) {
  const cur = list || [];
  const entry = bookmarkedEntryOf(cur, item && item.sid, item && item.mid);
  if (entry) return { list: cur.filter((b) => b !== entry), on: false };
  const next = normalizeBookmarkEntry({
    sid: item.sid,
    mid: item.mid,
    title: item.title || '',
    excerpt: item.excerpt || '',
    senderRole: item.senderRole,
    ts: item.ts,
    savedAt: now,
  });
  if (!next) return { list: cur, on: false };
  return { list: [next, ...cur].slice(0, BOOKMARKS_MAX), on: true };
}

/** 改名（纯，不改入参）：原位更新 title（不置顶、不动 savedAt）；条目不在表内 /
 *  新名为空 ⇒ **原表引用**返回（无变化 = 零视图写）。 */
export function renameBookmarkInList(list, sid, mid, title) {
  const name = String(title || '').trim().slice(0, BOOKMARK_TITLE_MAX);
  const cur = list || [];
  if (!name || !cur.some((b) => b.sid === sid && b.mid === mid)) return cur;
  return cur.map((b) => (b.sid === sid && b.mid === mid ? { ...b, title: name } : b));
}
