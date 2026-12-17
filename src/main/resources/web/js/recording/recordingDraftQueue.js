// recordingDraftQueue.js — 直录草稿的本地待发队列（IndexedDB）+ 幂等重试上传。
//
// 干什么：采集核心切出的 PCM16 块先写进本地队列（IndexedDB，浏览器 quota 写失败
// 明确报 STORAGE_FAILED），再按 seq 顺序逐块 PUT 到后端草稿接口。网络失败按指数
// 退避重试（后端同 seq 同内容幂等，重发安全）；4xx（除 408/429）视为不可重试，
// 把状态交给界面显示。队列为空 = 全部已确认落盘（`savedBytes/savedDurationMs`
// 取服务端回执的总量）。
//
// 可测性：存储适配器（memory / IndexedDB）与上传器分离；单测注入 fake store 与
// fake api，不依赖浏览器（tests/recording-draft-queue.test.mjs）。

const DB_NAME = 'nebflow-recording-drafts';
const STORE_NAME = 'chunks';

function makeError(code, message) {
  const err = /** @type {any} */ (new Error(message || code));
  err.code = code;
  return err;
}

function byteLengthOf(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes.byteLength;
  if (bytes && typeof bytes.byteLength === 'number') return bytes.byteLength;
  return 0;
}

/** 归一成本地队列里的 ArrayBuffer（复制一份，避免调用方复用底层 buffer）。 */
function toArrayBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  if (bytes && ArrayBuffer.isView(bytes)) {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  if (Array.isArray(bytes)) return new Uint8Array(bytes).buffer;
  throw makeError('BAD_CHUNK', 'unsupported chunk bytes');
}

// ── 存储适配器 ──────────────────────────────────────────────────────────────

/**
 * 内存存储（单测与无 IndexedDB 环境的兜底）。
 * 接口：put(captureId, seq, bytes) / remove(captureId, seq) / list(captureId) /
 * listCaptures() / clearCapture(captureId)
 * `list(captureId)` 返回按 seq 升序的 `[{seq, bytes}]`。
 */
export function createMemoryChunkStore() {
  /** @type {Map<string, Map<number, ArrayBuffer>>} */
  const byCapture = new Map();
  return {
    async put(captureId, seq, bytes) {
      const id = String(captureId);
      let m = byCapture.get(id);
      if (!m) { m = new Map(); byCapture.set(id, m); }
      m.set(Number(seq), toArrayBuffer(bytes));
    },
    async remove(captureId, seq) {
      const m = byCapture.get(String(captureId));
      if (m) m.delete(Number(seq));
    },
    async list(captureId) {
      const m = byCapture.get(String(captureId));
      if (!m) return [];
      return [...m.entries()]
        .map(([seq, bytes]) => ({ seq, bytes }))
        .sort((a, b) => a.seq - b.seq);
    },
    async listCaptures() {
      return [...byCapture.keys()].filter((k) => (byCapture.get(k)?.size || 0) > 0);
    },
    async clearCapture(captureId) {
      byCapture.delete(String(captureId));
    },
  };
}

function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('indexedDB request failed'));
  });
}

/**
 * IndexedDB 存储（对象库 `chunks`，主键 [captureId, seq]）。写入 quota 超限时
 * promise 拒绝，由上传器映射成 STORAGE_FAILED。
 * @param {IDBFactory} [factory]
 */
export function createIdbChunkStore(factory = (typeof indexedDB !== 'undefined' ? indexedDB : null)) {
  if (!factory) throw new Error('indexedDB unavailable');
  let dbPromise = null;
  const openDb = () => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = factory.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: ['captureId', 'seq'] });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
    });
    return dbPromise;
  };
  const tx = async (mode, work) => {
    const db = await openDb();
    const t = db.transaction(STORE_NAME, mode);
    const store = t.objectStore(STORE_NAME);
    const result = await work(store);
    await new Promise((resolve, reject) => {
      t.oncomplete = () => resolve(undefined);
      t.onerror = () => reject(t.error || new Error('indexedDB transaction failed'));
      t.onabort = () => reject(t.error || new Error('indexedDB transaction aborted'));
    });
    return result;
  };
  return {
    async put(captureId, seq, bytes) {
      const buf = toArrayBuffer(bytes);
      await tx('readwrite', (store) => idbRequest(store.put({ captureId: String(captureId), seq: Number(seq), bytes: buf })));
    },
    async remove(captureId, seq) {
      await tx('readwrite', (store) => idbRequest(store.delete([String(captureId), Number(seq)])));
    },
    async list(captureId) {
      const rows = await tx('readonly', (store) => idbRequest(store.getAll()));
      return (Array.isArray(rows) ? rows : [])
        .filter((r) => r && String(r.captureId) === String(captureId))
        .map((r) => ({ seq: Number(r.seq), bytes: r.bytes }))
        .sort((a, b) => a.seq - b.seq);
    },
    async listCaptures() {
      const rows = await tx('readonly', (store) => idbRequest(store.getAll()));
      return [...new Set((Array.isArray(rows) ? rows : []).map((r) => String(r?.captureId || '')))]
        .filter(Boolean);
    },
    async clearCapture(captureId) {
      const rows = await tx('readonly', (store) => idbRequest(store.getAll()));
      const mine = (Array.isArray(rows) ? rows : []).filter((r) => r && String(r.captureId) === String(captureId));
      if (!mine.length) return;
      await tx('readwrite', (store) => Promise.all(mine.map((r) => idbRequest(store.delete([String(r.captureId), Number(r.seq)])))));
    },
  };
}

/** 共享的浏览器默认存储（IndexedDB 不可用时退回内存，页面刷新即丢但功能不崩）。 */
let sharedStore = null;
export function defaultChunkStore() {
  if (sharedStore) return sharedStore;
  try {
    if (typeof indexedDB !== 'undefined') {
      sharedStore = createIdbChunkStore(indexedDB);
      return sharedStore;
    }
  } catch { /* fall through */ }
  sharedStore = createMemoryChunkStore();
  return sharedStore;
}

/** 单测重置共享存储（仅测试用）。 */
export function resetSharedChunkStore() {
  sharedStore = null;
}

// ── 上传器 ──────────────────────────────────────────────────────────────────

/**
 * 为一条草稿建待发上传器。
 *
 * @param {{
 *   captureId: string,
 *   api: {putCaptureChunk: (id: string, seq: number, bytes: ArrayBuffer|Uint8Array) => Promise<any>},
 *   store: any,
 *   baseBackoffMs?: number,
 *   maxBackoffMs?: number,
 *   maxRetries?: number,
 *   sleep?: (ms: number) => Promise<void>,
 *   onState?: (state: any) => void,
 * }} opts
 */
export function createDraftUploader(opts) {
  const captureId = String(opts?.captureId || '');
  const api = /** @type {{putCaptureChunk: (id: string, seq: number, bytes: ArrayBuffer|Uint8Array) => Promise<any>}} */ (opts?.api || {});
  const store = opts?.store;
  if (!captureId) throw makeError('BAD_CAPTURE_ID', 'captureId is required');
  if (!store) throw makeError('BAD_STORE', 'chunk store is required');
  const baseBackoffMs = Math.max(0, Number(opts?.baseBackoffMs ?? 500) || 0);
  const maxBackoffMs = Math.max(baseBackoffMs, Number(opts?.maxBackoffMs ?? 30000) || 0);
  const maxRetries = opts?.maxRetries === undefined ? Infinity : Number(opts.maxRetries);
  const sleep = typeof opts?.sleep === 'function'
    ? opts.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const onState = typeof opts?.onState === 'function' ? opts.onState : () => {};

  const st = {
    captureId,
    state: 'idle',
    pending: 0,
    confirmedSeq: -1,
    totalBytes: 0,
    totalDurationMs: 0,
    savedBytes: 0,
    savedDurationMs: 0,
    retries: 0,
    /** @type {null | {code: string, message: string, status: number}} */
    error: null,
  };
  let discarded = false;
  /** @type {Promise<void> | null} */
  let pumping = null;

  const emitState = () => {
    try {
      onState({
        ...st,
        error: st.error ? { ...st.error } : null,
      });
    } catch { /* 界面回调异常不影响上传 */ }
  };

  const snapshot = () => ({ ...st, error: st.error ? { ...st.error } : null });

  const describe = (err) => ({
    code: String(err?.code || 'SAVE_FAILED'),
    message: String(err?.detail || err?.message || ''),
    status: Number(err?.status) || 0,
  });

  async function pump() {
    if (discarded) return;
    if (pumping) return pumping;
    pumping = (async () => {
      try {
        while (!discarded) {
          const items = await store.list(captureId);
          const pending = items.filter((it) => Number(it.seq) > st.confirmedSeq);
          st.pending = pending.length;
          if (!pending.length) {
            if (st.totalBytes > 0 || st.state !== 'idle') st.state = 'done';
            st.error = null;
            st.retries = 0;
            emitState();
            return;
          }
          const item = pending[0];
          st.state = st.retries > 0 ? 'retrying' : 'saving';
          emitState();
          try {
            const res = await api.putCaptureChunk(captureId, Number(item.seq), item.bytes);
            await store.remove(captureId, Number(item.seq));
            st.confirmedSeq = Math.max(st.confirmedSeq, Number(item.seq));
            const tb = Number(res && res.totalBytes);
            const td = Number(res && res.totalDurationMs);
            if (Number.isFinite(tb) && tb >= 0) st.totalBytes = tb;
            else st.totalBytes += byteLengthOf(item.bytes);
            if (Number.isFinite(td) && td >= 0) st.totalDurationMs = td;
            st.savedBytes = st.totalBytes;
            st.savedDurationMs = st.totalDurationMs;
            st.retries = 0;
            st.error = null;
            emitState();
          } catch (err) {
            const status = Number(err?.status) || 0;
            const fatal = status >= 400 && status < 500 && status !== 408 && status !== 429;
            const retryExhausted = !fatal && st.retries >= maxRetries;
            if (fatal || retryExhausted) {
              st.state = 'failed';
              st.error = describe(err);
              emitState();
              if (status === 404) {
                // 草稿已不存在（finalize/丢弃/TTL）：本地残留块没有意义，清掉免永久重试。
                try { await store.clearCapture(captureId); } catch { /* ignore */ }
                st.pending = 0;
              }
              throw err;
            }
            st.retries += 1;
            st.state = 'retrying';
            st.error = describe(err);
            emitState();
            const delay = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, Math.min(st.retries - 1, 10)));
            if (delay > 0) await sleep(delay);
          }
        }
      } finally {
        pumping = null;
      }
    })();
    return pumping;
  }

  return {
    captureId,
    snapshot,
    pendingCount() { return st.pending; },
    /** 把一块写入本地队列并触发后台上传（持久化成功即返回，不等待网络）。 */
    async enqueueChunk(seq, bytes) {
      if (discarded) throw makeError('DISCARDED', 'draft already discarded');
      let buf;
      try {
        buf = toArrayBuffer(bytes);
        await store.put(captureId, Number(seq), buf);
      } catch (err) {
        const wrapped = makeError('STORAGE_FAILED', String(err?.message || err || 'storage write failed'));
        wrapped.cause = err;
        st.state = 'failed';
        st.error = { code: 'STORAGE_FAILED', message: wrapped.message, status: 0 };
        emitState();
        throw wrapped;
      }
      const items = await store.list(captureId).catch(() => []);
      st.pending = items.filter((it) => Number(it.seq) > st.confirmedSeq).length;
      emitState();
      // 后台逐块上传（失败在 state/error 里上报；flush() 才等待/抛出）。
      pump().catch(() => {});
    },
    /** 等本地队列全部上传完成；不可重试错误 ⇒ 拒绝。 */
    async flush() {
      await pump();
      return snapshot();
    },
    pump,
    async discard() {
      discarded = true;
      try { await store.clearCapture(captureId); } catch { /* ignore */ }
      st.pending = 0;
      st.state = 'discarded';
      st.error = null;
      emitState();
    },
  };
}

/**
 * 页面重开时把本地队列里残留的待发块继续发出去（尽力而为）。
 * @param {{api: any, store: any, onState?: (s: any) => void, baseBackoffMs?: number, maxBackoffMs?: number, maxRetries?: number, sleep?: (ms: number) => Promise<void>}} opts
 * @returns {Promise<string[]>} 已接手续传的 captureId 列表
 */
export async function resumePendingCaptures(opts) {
  const store = opts?.store;
  if (!store) return [];
  let ids = [];
  try { ids = await store.listCaptures(); } catch { return []; }
  const resumed = [];
  for (const id of ids) {
    const items = await store.list(id).catch(() => []);
    if (!items.length) continue;
    const uploader = createDraftUploader({
      captureId: id,
      api: opts.api,
      store,
      onState: opts.onState,
      baseBackoffMs: opts.baseBackoffMs,
      maxBackoffMs: opts.maxBackoffMs,
      maxRetries: opts.maxRetries,
      sleep: opts.sleep,
    });
    uploader.pump().catch(() => {});
    resumed.push(id);
  }
  return resumed;
}
