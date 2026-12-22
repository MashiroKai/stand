// chat/sessionHistoryCache.js — Per-session frontend history cache (LRU + compact localStorage snapshot)
// Eliminates blank/spinner reloads when switching back to already-visited sessions.

import { deviceScopedKey } from '../deviceScope.js';
import { pickHistoryMeta } from './historyArchive.js';
import { getCacheAccount } from '../fmMessageCache.js';
import {
  isSnapshotUsableForAccount,
  trimTailToBudget,
  utf8ByteLength,
} from './sessionOpenInstant.js';

const MEMORY_LRU_CAP = 32;
const MAX_CACHED_MESSAGES = 200;
const STORAGE_KEY = 'nfSessionHistCacheV1';
const STORAGE_LRU_CAP = 10;
const STORAGE_ENTRY_MAX_CHARS = 48 * 1024;
const STORAGE_TAIL_MESSAGES = 50;

const IDB_NAME = 'nfSessionHistIdbV1';
const IDB_VERSION = 1;
const IDB_STORE = 'sessions';
// 5840 批 1（2026-12-22）：持久层加深到与内存工作窗同深（200 条/条目 2MB/60 会话），
// 重启/重开后翻旧页不再逐页重拉（台账 #5840「像微信一样保存历史记录」）。条目仍按
// trimTailToBudget 预算裁尾、条目级原子 put；写失败/超预算静默跳过，指纹对账兜底。
const IDB_MAX_ENTRIES = 60;
const IDB_TAIL_MESSAGES = 200;
const IDB_ENTRY_MAX_BYTES = 2 * 1024 * 1024;

/** @type {Map<string, {
 *   sessionId: string,
 *   acct?: string,
 *   messages: any[],
 *   total: number,
 *   offset: number,
 *   hasMore: boolean,
 *   pageFingerprint: any,
 *   updatedAt: number,
 * }>} */
const memoryCache = new Map();

/** 账号分区键（唯一来源 = fmMessageCache.getCacheAccount()，与 localStore 同源）。
 *  每次读写前核对一次：账号变化 ⇒ 清内存副本，持久层按条目 `acct` 标签过滤/收敛
 *  （绝不跨账号串消息）。`null` = 尚未取过（惰性初始化，零顶层副作用）。 */
let memoryCacheAccount = /** @type {string | null} */ (null);

function currentCacheAccount() {
  try {
    return String(getCacheAccount() || '');
  } catch {
    return '';
  }
}

function ensureCacheAccount() {
  const acct = currentCacheAccount();
  if (memoryCacheAccount === null) {
    memoryCacheAccount = acct;
    return acct;
  }
  if (memoryCacheAccount !== acct) {
    memoryCache.clear();
    memoryCacheAccount = acct;
  }
  return acct;
}

let idbPromise = null;

function openHistoryIdb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

function hydrateEntryFromSnap(sessionId, snap) {
  return {
    sessionId,
    messages: snap.messages,
    total: snap.total || snap.messages.length,
    offset: snap.offset || 0,
    hasMore: !!snap.hasMore,
    pageFingerprint: snap.pageFingerprint || null,
    ...pickHistoryMeta(snap),
    updatedAt: snap.updatedAt || Date.now(),
    acct: typeof snap.acct === 'string' ? snap.acct : '',
  };
}

async function persistIdbSnapshot(sessionId, entry) {
  if (!sessionId || !entry || !Array.isArray(entry.messages)) return;
  const db = await openHistoryIdb();
  if (!db) return;
  try {
    const acct = ensureCacheAccount();
    // 先按条数夹尾，再按体积预算裁尾（旧实现整条超 512KB 直接跳过落盘 ⇒ 大工具
    // 输出会话刷新后永久冷启动；现裁到预算内仍落最后一条，保证「最近一屏」）。
    const countTail = entry.messages.length > IDB_TAIL_MESSAGES
      ? entry.messages.slice(-IDB_TAIL_MESSAGES)
      : entry.messages;
    const countOffset = entry.offset + (entry.messages.length - countTail.length);
    const budgetTail = trimTailToBudget(
      countTail,
      countOffset,
      IDB_ENTRY_MAX_BYTES - 1024,
      (m) => utf8ByteLength(JSON.stringify(m)) + 1
    );
    if (!budgetTail.messages.length) return;
    const tailOffset = budgetTail.offset;
    const compact = {
      key: deviceScopedKey(sessionId),
      sessionId,
      acct,
      messages: budgetTail.messages,
      total: entry.total,
      offset: tailOffset,
      hasMore: tailOffset > 0 || entry.hasMore,
      pageFingerprint: entry.pageFingerprint || null,
      updatedAt: entry.updatedAt || Date.now(),
    };
    const approxBytes = utf8ByteLength(JSON.stringify(compact));
    if (approxBytes > IDB_ENTRY_MAX_BYTES) return;
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    store.put(compact);
    const countReq = store.count();
    countReq.onsuccess = () => {
      const excess = (countReq.result || 0) - IDB_MAX_ENTRIES;
      if (excess > 0) {
        const idx = store.index('updatedAt');
        let dropped = 0;
        idx.openCursor().onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor && dropped < excess) {
            cursor.delete();
            dropped++;
            cursor.continue();
          }
        };
      }
    };
  } catch { /* ignore IDB write errors */ }
}

async function readIdbSnapshot(sessionId) {
  if (!sessionId) return null;
  const db = await openHistoryIdb();
  if (!db) return null;
  const acct = ensureCacheAccount();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(deviceScopedKey(sessionId));
      req.onsuccess = () => {
        const snap = req.result;
        if (snap && isSnapshotUsableForAccount(snap, acct)) {
          resolve(hydrateEntryFromSnap(sessionId, snap));
        } else {
          if (snap) {
            // 旧账号/过期格式条目：读侧拒绝的同时顺手清掉，避免残留（收敛）。
            try { tx.objectStore(IDB_STORE).delete(deviceScopedKey(sessionId)); } catch { /* ignore */ }
          }
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function touchLru(sessionId, entry) {
  memoryCache.delete(sessionId);
  memoryCache.set(sessionId, entry);
  while (memoryCache.size > MEMORY_LRU_CAP) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryCache.delete(oldestKey);
  }
}

function readStorageStore() {
  try {
    const raw = localStorage.getItem(deviceScopedKey(STORAGE_KEY));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.entries && Array.isArray(parsed.order)) {
        return parsed;
      }
    }
  } catch { /* ignore corrupt storage */ }
  return { entries: {}, order: [] };
}

function writeStorageStore(store) {
  try {
    localStorage.setItem(deviceScopedKey(STORAGE_KEY), JSON.stringify(store));
  } catch {
    // Quota exceeded — trim oldest entries and retry once
    try {
      while (store.order.length > 2) {
        const drop = store.order.shift();
        if (drop) delete store.entries[drop];
      }
      localStorage.setItem(deviceScopedKey(STORAGE_KEY), JSON.stringify(store));
    } catch { /* give up silently */ }
  }
}

function persistCompactSnapshot(sessionId, entry) {
  if (!sessionId || !entry || !Array.isArray(entry.messages)) return;
  try {
    const acct = ensureCacheAccount();
    // 按条数夹尾 + 按字符预算裁尾（旧实现整条超 48KB 直接跳过 ⇒ 大消息会话刷新后
    // 无同步缓存可出；现在至少保留预算内最后几条，首屏缓存仍可秒出）。
    const countTail = entry.messages.length > STORAGE_TAIL_MESSAGES
      ? entry.messages.slice(-STORAGE_TAIL_MESSAGES)
      : entry.messages;
    const countOffset = entry.offset + (entry.messages.length - countTail.length);
    const budgetTail = trimTailToBudget(
      countTail,
      countOffset,
      STORAGE_ENTRY_MAX_CHARS - 512,
      (m) => JSON.stringify(m).length + 1
    );
    if (!budgetTail.messages.length) return;
    const tailOffset = budgetTail.offset;
    const compact = {
      sessionId,
      acct,
      messages: budgetTail.messages,
      total: entry.total,
      offset: tailOffset,
      hasMore: tailOffset > 0 || entry.hasMore,
      pageFingerprint: entry.pageFingerprint || null,
      updatedAt: entry.updatedAt,
    };
    const serialized = JSON.stringify(compact);
    if (serialized.length > STORAGE_ENTRY_MAX_CHARS) return;

    const store = readStorageStore();
    // 账号收敛：写入时顺手剔除其它账号/无标签的旧条目（不跨账号留存）。
    for (const sid of Object.keys(store.entries)) {
      if (!isSnapshotUsableForAccount(store.entries[sid], acct)) {
        delete store.entries[sid];
        store.order = store.order.filter((id) => id !== sid);
      }
    }
    const idx = store.order.indexOf(sessionId);
    if (idx >= 0) store.order.splice(idx, 1);
    store.order.push(sessionId);
    store.entries[sessionId] = compact;
    while (store.order.length > STORAGE_LRU_CAP) {
      const evict = store.order.shift();
      if (evict) delete store.entries[evict];
    }
    writeStorageStore(store);
  } catch { /* ignore */ }
}

/**
 * Get cached history page for `sessionId` (memory LRU first, then localStorage snapshot).
 * @param {string} sessionId
 */
export function getCachedSessionHistory(sessionId) {
  if (!sessionId) return null;
  const acct = ensureCacheAccount();
  const mem = memoryCache.get(sessionId);
  if (mem && isSnapshotUsableForAccount(mem, acct)) {
    touchLru(sessionId, mem);
    return mem;
  }
  if (mem) memoryCache.delete(sessionId);
  const store = readStorageStore();
  const snap = store.entries[sessionId];
  if (snap && isSnapshotUsableForAccount(snap, acct)) {
    const hydrated = hydrateEntryFromSnap(sessionId, snap);
    touchLru(sessionId, hydrated);
    return hydrated;
  }
  return null;
}

/**
 * Store an initial/latest `historyPage` frame in the per-session cache.
 * @param {string} sessionId
 * @param {{ messages?: any[], total?: number, offset?: number, hasMore?: boolean, pageFingerprint?: any }} page
 */
export function setCachedSessionHistory(sessionId, page) {
  if (!sessionId || !page || !Array.isArray(page.messages)) return;
  const acct = ensureCacheAccount();
  const prev = memoryCache.get(sessionId);
  const msgs = page.messages.length > MAX_CACHED_MESSAGES
    ? page.messages.slice(-MAX_CACHED_MESSAGES)
    : page.messages.slice();
  const trimmedHead = page.messages.length - msgs.length;
  const offset = (page.offset || 0) + trimmedHead;
  const entry = {
    sessionId,
    acct,
    messages: msgs,
    total: page.total ?? msgs.length,
    offset,
    hasMore: offset > 0 || !!page.hasMore,
    pageFingerprint: page.pageFingerprint ?? prev?.pageFingerprint ?? null,
    updatedAt: Date.now(),
  };
  touchLru(sessionId, entry);
  persistCompactSnapshot(sessionId, entry);
  persistIdbSnapshot(sessionId, entry);
  if (typeof window !== 'undefined' && /** @type {any} */ (window).__CROSS_DEVICE_CACHE__?.messageCacheEnabled) {
    void import('../localPrivateCache.js').then((lpc) => lpc.writeMessagePageToLocal('bot', sessionId, 'tail', {
      versionTag: entry.pageFingerprint ? JSON.stringify(entry.pageFingerprint) : '',
      watermark: entry.total || 0,
      payload: {
        sessionId,
        messages: entry.messages,
        total: entry.total,
        offset: entry.offset,
        hasMore: entry.hasMore,
        pageFingerprint: entry.pageFingerprint,
      },
    })).catch(() => {});
  }
}

export function appendCachedSessionHistory(sessionId, newMessages, newTotal, newFingerprint, metaFrame) {
  if (!sessionId || !Array.isArray(newMessages) || !newMessages.length) return null;
  const acct = ensureCacheAccount();
  const entry = getCachedSessionHistory(sessionId);
  if (!entry) return null;
  entry.acct = acct;
  // 分段历史归档元数据（base B2 批语义并入）：增量落账帧顺带刷新归档 meta。
  if (metaFrame && typeof metaFrame === 'object') Object.assign(entry, pickHistoryMeta(metaFrame));
  const combined = [...entry.messages, ...newMessages];
  if (combined.length > MAX_CACHED_MESSAGES) {
    const trimmedHead = combined.length - MAX_CACHED_MESSAGES;
    entry.messages = combined.slice(-MAX_CACHED_MESSAGES);
    entry.offset = (entry.offset || 0) + trimmedHead;
  } else {
    entry.messages = combined;
  }
  entry.total = typeof newTotal === 'number' ? newTotal : entry.total + newMessages.length;
  entry.hasMore = entry.offset > 0 || entry.total > entry.messages.length;
  if (newFingerprint) entry.pageFingerprint = newFingerprint;
  entry.updatedAt = Date.now();
  touchLru(sessionId, entry);
  persistCompactSnapshot(sessionId, entry);
  persistIdbSnapshot(sessionId, entry);
  if (typeof window !== 'undefined' && /** @type {any} */ (window).__CROSS_DEVICE_CACHE__?.messageCacheEnabled) {
    void import('../localPrivateCache.js').then((lpc) => lpc.writeMessagePageToLocal('bot', sessionId, 'tail', {
      versionTag: entry.pageFingerprint ? JSON.stringify(entry.pageFingerprint) : '',
      watermark: entry.total || 0,
      payload: {
        sessionId,
        messages: entry.messages,
        total: entry.total,
        offset: entry.offset,
        hasMore: entry.hasMore,
        pageFingerprint: entry.pageFingerprint,
      },
    })).catch(() => {});
  }
  return entry;
}

export async function getLocalBotHistoryPage(sessionId, pageKey = 'tail') {
  if (!sessionId || typeof window === 'undefined' || !(/** @type {any} */ (window).__CROSS_DEVICE_CACHE__?.messageCacheEnabled)) {
    return null;
  }
  try {
    const lpc = await import('../localPrivateCache.js');
    const rec = await lpc.readMessagePageFromLocal('bot', sessionId, pageKey);
    const p = rec && rec.payload;
    if (p && Array.isArray(p.messages)) {
      if (pageKey === 'tail') {
        const hydrated = hydrateEntryFromSnap(sessionId, p);
        hydrated.acct = ensureCacheAccount();
        touchLru(sessionId, hydrated);
        persistCompactSnapshot(sessionId, hydrated);
        return hydrated;
      }
      return p;
    }
  } catch { /* fallback to authority */ }
  return null;
}

export async function putLocalBotHistoryPage(sessionId, pageKey, page) {
  if (!sessionId || !pageKey || !page || !Array.isArray(page.messages)) return false;
  if (typeof window === 'undefined' || !(/** @type {any} */ (window).__CROSS_DEVICE_CACHE__?.messageCacheEnabled)) {
    return false;
  }
  try {
    const lpc = await import('../localPrivateCache.js');
    return await lpc.writeMessagePageToLocal('bot', sessionId, pageKey, {
      versionTag: page.pageFingerprint ? JSON.stringify(page.pageFingerprint) : '',
      watermark: page.total || 0,
      payload: {
        sessionId,
        messages: page.messages,
        total: page.total,
        offset: page.offset,
        hasMore: !!page.hasMore,
        pageFingerprint: page.pageFingerprint || null,
      },
    });
  } catch {
    return false;
  }
}

/**
 * Async cache lookup (checks synchronous tiers first, then IndexedDB).
 * Used to race IndexedDB against remote WS RTT on cold clicks.
 * @param {string} sessionId
 */
export async function getCachedSessionHistoryAsync(sessionId) {
  const syncHit = getCachedSessionHistory(sessionId);
  if (syncHit) return syncHit;
  const idbHit = await readIdbSnapshot(sessionId);
  if (idbHit) {
    touchLru(sessionId, idbHit);
  }
  return idbHit;
}

/**
 * Warm memoryCache from IndexedDB for a list of recent sessionIds.
 * Runs asynchronously during idle so subsequent clicks are 0ms sync hits.
 * @param {string[]} sessionIds
 */
export async function hydrateSessionHistoryFromIdb(sessionIds) {
  if (!Array.isArray(sessionIds) || !sessionIds.length) return;
  const missing = sessionIds.filter((sid) => sid && !memoryCache.has(sid));
  if (!missing.length) return;
  for (const sid of missing) {
    if (memoryCache.has(sid)) continue;
    const hit = await readIdbSnapshot(sid);
    if (hit && !memoryCache.has(sid)) {
      touchLru(sid, hit);
    }
  }
}

/**
 * Prepend older paginated messages to an already-cached session entry.
 * @param {string} sessionId
 * @param {any[]} olderMessages
 * @param {number} newOffset
 * @param {boolean} newHasMore
 */
export function prependCachedSessionHistory(sessionId, olderMessages, newOffset, newHasMore) {
  if (!sessionId || !Array.isArray(olderMessages) || !olderMessages.length) return;
  const entry = memoryCache.get(sessionId);
  if (!entry) return;
  const combined = [...olderMessages, ...entry.messages];
  if (combined.length > MAX_CACHED_MESSAGES) {
    entry.messages = combined.slice(-MAX_CACHED_MESSAGES);
    // Keep offset aligned with the oldest retained message
    entry.offset = (newOffset || 0) + (combined.length - entry.messages.length);
    entry.hasMore = entry.offset > 0 || !!newHasMore;
  } else {
    entry.messages = combined;
    entry.offset = newOffset;
    entry.hasMore = !!newHasMore;
  }
  entry.updatedAt = Date.now();
  touchLru(sessionId, entry);
  // 5840 批 1（2026-12-22）：上翻补页落盘（此前纯内存 ⇒ 重启即丢、重进重拉）。
  // localStorage 快照自行裁到尾 50；IDB 层留深窗（200 条）。
  persistCompactSnapshot(sessionId, entry);
  persistIdbSnapshot(sessionId, entry);
}

/**
 * Remove a session from cache (e.g. on deleteSession).
 * @param {string} sessionId
 */
export function evictSessionHistoryCache(sessionId) {
  if (!sessionId) return;
  memoryCache.delete(sessionId);
  const store = readStorageStore();
  if (store.entries[sessionId]) {
    delete store.entries[sessionId];
    store.order = store.order.filter((id) => id !== sessionId);
    writeStorageStore(store);
  }
  openHistoryIdb().then((db) => {
    if (!db) return;
    try {
      db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).delete(deviceScopedKey(sessionId));
    } catch { /* ignore */ }
  });
  if (typeof window !== 'undefined' && /** @type {any} */ (window).__CROSS_DEVICE_CACHE__?.messageCacheEnabled) {
    void import('../localPrivateCache.js').then((lpc) => lpc.purgeMessageScopeInLocal('bot', sessionId)).catch(() => {});
  }
}

export function clearSessionHistoryCache() {
  memoryCache.clear();
  try { localStorage.removeItem(deviceScopedKey(STORAGE_KEY)); } catch { /* ignore */ }
  openHistoryIdb().then((db) => {
    if (!db) return;
    try {
      db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).clear();
    } catch { /* ignore */ }
  });
}
