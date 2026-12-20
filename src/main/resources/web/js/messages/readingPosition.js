// readingPosition.js — 「消息」页（好友 / 群 / 设备会话窗）上次查看位置的本机持久化。
//
// 口径（作者 2026-12-17 22:10）：
//   · 记什么 = 视口顶边所在消息的 id + 该消息相对视口顶边的像素偏移；
//   · 按会话 id 存本机 localStorage（与 draftStore 同一种「本机小 map」形态），不设过期；
//   · 只存本机、不跨设备同步。
//
// 纯叶模块（零 app-state import、零顶层副作用），读写均吞存储异常（隐私模式 / 配额满
// 不得阻断消息页）。

const STORAGE_KEY = 'nebflow.convReadingPositions.v1';

/**
 * @typedef {{ messageId: string, offset: number, updatedAt: number }} ReadingPositionEntry
 */

/** @returns {Record<string, ReadingPositionEntry>} */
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

/** @param {Record<string, ReadingPositionEntry>} store */
function writeStore(store) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (Object.keys(store).length === 0) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Quota / private mode: non-fatal, the page keeps working without persistence.
  }
}

/**
 * Read the saved reading position for a conversation key.
 * @param {string} convKey
 * @returns {{ messageId: string, offset: number } | null}
 */
export function getReadingPosition(convKey) {
  if (!convKey) return null;
  const entry = readStore()[String(convKey)];
  if (!entry || typeof entry !== 'object') return null;
  const rawId = entry.messageId;
  if ((typeof rawId !== 'string' && typeof rawId !== 'number') || String(rawId) === '') return null;
  const offset = Number(entry.offset);
  if (!Number.isFinite(offset)) return null;
  return { messageId: String(rawId), offset };
}

/**
 * Save the reading position for a conversation key.
 * @param {string} convKey
 * @param {{ messageId: string, offset: number }} pos
 */
export function saveReadingPosition(convKey, pos) {
  if (!convKey || !pos) return;
  const rawId = pos.messageId;
  const messageId = (typeof rawId === 'string' || typeof rawId === 'number') ? String(rawId) : '';
  const offset = Number(pos.offset);
  if (!messageId || !Number.isFinite(offset)) return;
  const store = readStore();
  store[String(convKey)] = { messageId, offset, updatedAt: Date.now() };
  writeStore(store);
}

/**
 * Remove the saved reading position for a conversation key.
 * @param {string} convKey
 */
export function clearReadingPosition(convKey) {
  if (!convKey) return;
  const store = readStore();
  const k = String(convKey);
  if (!Object.prototype.hasOwnProperty.call(store, k)) return;
  delete store[k];
  writeStore(store);
}
