// offlineSessionMirror.js — 会话清单镜像（IndexedDB），断网冷启动兜底数据源
// （切片⑦ A-2，台账 #5959；报告 2026-12-23 §7.2 路线 A「A-2 消息镜像 + 发件箱 +
// 重连同步」的清单半边）。
//
// ── 为什么要有这张镜 ─────────────────────────────────────────────────────
// feat/base 已有的离线三件套都**不覆盖清单**：
//   · 消息镜像 = chat/sessionHistoryCache.js（#5840，nfSessionHistIdbV1，60 会话
//     ×200 条，按会话键）——但没有「哪些会话存在」的清单；
//   · 发件箱 = input.js f1-send-queue（localStorage message_queue + qattachvault）；
//   · 幂等键 = clientMessageId（服务端 AgentSession 近 100 条去重 → messageDuplicate）。
// 清单（sessionList 帧）此前只进内存 state.sessions：断网冷启动 = 侧栏空场，本地
// 有镜像消息也进不去。本模块把**最后一次渲染的清单帧**（与 sessionList 处理器
// 渲染面同源，含乐观补位的 bot/temp 会话）镜像进 IndexedDB；断网冷启动时
// main.js 在权威帧未到前用它走**同一条渲染路径**（renderSessionSidebar ⇒
// state.sessions 落位 + 活跃会话视图走既有本地缓存重放腿）。
//
// ── 与 #5840 库的关系（刻意分库）────────────────────────────────────────
// 消息镜像库 nfSessionHistIdbV1 以 `indexedDB.open(name, 1)` 打开。若本模块复用
// 同库加 store（版本升 2），5840 侧旧版本号 open 会吃 VersionError（其 catch
// resolve(null)）⇒ **静默杀死整条消息镜像**。故本镜独立建库 nfOfflineMirrorV1
// v1，互不触碰。schema 带版本（行内 schema 字段 + 库名带 V1）；改行结构 = 新库名
// 递代，不原地漂移。
//
// ── 分区与竞态 ──────────────────────────────────────────────────────────
//   · 账号分区：行带 acct 标签（fmMessageCache.getCacheAccount() 单一来源），读侧
//     同标签才可用（'' = 未登录本地模式，与 #5840 同判据族，不跨账号串清单）；
//   · 设备分区：行键 = deviceScopedKey('offline_session_list')（与消息镜像同作用
//     域约定），同源多设备控制台互不覆盖；
//   · 权威竞态：seed 只在 `!state.initialSessionListReceived` 时落地（纯函数
//     shouldSeedOfflineList 判定），本腿**不置**该标志——真帧随后到达照常整替。
//
// ── 测试与依赖纪律 ──────────────────────────────────────────────────────
// 本模块**零静态 import**（纯函数可直接被 node --test import）；deviceScope.js
// （→ branding.js 顶层迁移副作用）只在 IDB 粘合腿内**动态 import**，node 侧永不
// 触发。纯函数：normalizeSessionListSnapshot / isUsableMirrorSnapshot /
// shouldSeedOfflineList（tests/offline-session-mirror.test.mjs 钉住）。

/** 行内 schema 版本；改行结构 = 新库名递代（见头注），此值不原地漂移。 */
export const MIRROR_SCHEMA = 1;
/** 清单条数上限（按服务端既有序序截尾——服务端序含置顶/活跃语义，不重排）。 */
export const MIRROR_MAX_SESSIONS = 100;
const DB_NAME = 'nfOfflineMirrorV1';
const DB_VERSION = 1;
const STORE = 'list';
const ROW_KEY_SUFFIX = 'offline_session_list';

/**
 * 会话清单帧 → 可持久化镜像快照（纯函数）。
 * 帧形态 = main.js sessionList 处理器的渲染入参：
 *   { sessions, folders?, foldersWithRules?, activeId? }
 * 无任何合法会话行 ⇒ null（不落空镜；空场不配占走一行）。
 * @param {any} frame
 * @param {number} [now] 落镜时刻（ms）；缺省 0（调用方粘合腿传 Date.now()）
 * @returns {{ schema: number, savedAt: number, activeId: string, sessions: any[], folders: any[], foldersWithRules: any[] } | null}
 */
export function normalizeSessionListSnapshot(frame, now) {
  if (!frame || typeof frame !== 'object' || !Array.isArray(frame.sessions)) return null;
  const sessions = frame.sessions.filter((s) => s && typeof s === 'object' && typeof s.id === 'string' && s.id.trim());
  if (!sessions.length) return null;
  const savedAt = Number.isFinite(Number(now)) && Number(now) > 0 ? Math.trunc(Number(now)) : 0;
  return {
    schema: MIRROR_SCHEMA,
    savedAt,
    activeId: typeof frame.activeId === 'string' ? frame.activeId : '',
    sessions: sessions.slice(0, MIRROR_MAX_SESSIONS),
    folders: Array.isArray(frame.folders) ? frame.folders.filter((f) => f && typeof f === 'object') : [],
    foldersWithRules: Array.isArray(frame.foldersWithRules)
      ? frame.foldersWithRules.filter((x) => typeof x === 'string')
      : [],
  };
}

/**
 * 镜像快照对当前账号分区是否可用（纯函数；判据族与 #5840 一致：标签字符串相等，
 * '' = 未登录本地模式互容）。
 * @param {any} snap
 * @param {string} acct 当前账号分区键
 * @returns {boolean}
 */
export function isUsableMirrorSnapshot(snap, acct) {
  if (!snap || typeof snap !== 'object' || snap.schema !== MIRROR_SCHEMA) return false;
  if (!Array.isArray(snap.sessions) || !snap.sessions.length) return false;
  const first = snap.sessions[0];
  if (!first || typeof first !== 'object' || typeof first.id !== 'string' || !first.id.trim()) return false;
  const tag = typeof snap.acct === 'string' ? snap.acct : '';
  return tag === (typeof acct === 'string' ? acct : '');
}

/**
 * 断网冷启动是否该用镜像铺清单（纯函数；单点判定，main.js boot 腿消费）。
 * 权威帧已到 ⇒ 永不 seed（哪怕镜像更新——权威整替语义）。
 * @param {{ initialSessionListReceived?: any, snapshot?: any }} input
 * @returns {boolean}
 */
export function shouldSeedOfflineList(input) {
  const o = input && typeof input === 'object' ? input : {};
  if (o.initialSessionListReceived) return false;
  return !!(o.snapshot && Array.isArray(o.snapshot.sessions) && o.snapshot.sessions.length);
}

let dbPromise = null;
function openMirrorDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function mirrorRowKey() {
  try {
    const { deviceScopedKey } = await import('./deviceScope.js');
    return deviceScopedKey(ROW_KEY_SUFFIX);
  } catch {
    return ROW_KEY_SUFFIX; // 粘合腿兜底：作用域缺失不阻断落镜（宁可单行也不静默丢）
  }
}

/**
 * 落镜（尽力而为，失败静默）。frame = main.js sessionList 处理器的**渲染入参**
 * （sessionsForSidebar，含乐观补位行）——镜的是「上次实际渲染过什么」。
 * @param {any} frame
 * @param {string} acct 账号分区键（fmMessageCache.getCacheAccount()）
 * @param {number} [now] Date.now() 注入点
 * @returns {Promise<boolean>} 是否落成
 */
export async function saveSessionListMirror(frame, acct, now) {
  const snap = normalizeSessionListSnapshot(frame, typeof now === 'number' ? now : Date.now());
  if (!snap) return false;
  const db = await openMirrorDb();
  if (!db) return false;
  try {
    const rowKey = await mirrorRowKey();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({
        key: rowKey,
        schema: snap.schema,
        acct: typeof acct === 'string' ? acct : '',
        savedAt: snap.savedAt,
        activeId: snap.activeId,
        sessions: snap.sessions,
        folders: snap.folders,
        foldersWithRules: snap.foldersWithRules,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 读镜。可用（schema + 账号分区 + 非空）⇒ 快照；否则 null。
 * @param {string} acct 账号分区键
 * @returns {Promise<{ activeId: string, sessions: any[], folders: any[], foldersWithRules: any[], savedAt: number } | null>}
 */
export async function loadSessionListMirror(acct) {
  const db = await openMirrorDb();
  if (!db) return null;
  try {
    const rowKey = await mirrorRowKey();
    const row = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(rowKey);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!isUsableMirrorSnapshot(row, acct)) return null;
    return {
      activeId: typeof row.activeId === 'string' ? row.activeId : '',
      sessions: row.sessions,
      folders: Array.isArray(row.folders) ? row.folders : [],
      foldersWithRules: Array.isArray(row.foldersWithRules) ? row.foldersWithRules : [],
      savedAt: Number(row.savedAt) || 0,
    };
  } catch {
    return null;
  }
}
