// localObjectStore.js — 本地对象库 nfObjectLibV1 的核心面（O-0 对象库地基批）。
//
// 设计 = 《本地对象库两种模式设计（模式 A 纯网页零留存 / 模式 B 本地 Stand 对象库）》
// `~/.stand/projects/stand/.stand/docs/本地对象库两种模式设计__20261223_162648.md`
// §3（nfObjectLibV1）· 作者 2026-12-23 17:36 令「现在就开工 O-0（推荐）」。
//
// ── 一句话 ────────────────────────────────────────────────────────────
// content-addressed（sha256 全长）blob + IndexedDB manifest 索引，加载一次永久
// 落本地：命中 **0 网络、不回源、不触四级来源**；未命中单飞回源一次，校验后
// CAS 入库。这是「重启/更新后不二次加载」的机制本体（设计 §3.3）。
//
// ── O-0 批边界（重要：本模块**零接线**）────────────────────────────────
// 本批只交付模块 + 单测（`tests/local-object-store-o0.test.mjs`）；**不接入任何
// 调用方**——界面包接线在 O-1、媒体/预览收编在 O-2（nfFileCache 双读迁移）。
// `scripts/build-web.mjs` 的 ORPHAN_EXEMPTIONS 里挂着本文件的豁免条目（zero
// in-repo imports is by design；O-1 落地时**必须删掉该条目**）。「O-1 怎么接」
// 见交付说明文档《O-0 对象库地基批·接口面与 O-1 接入说明》。
//
// ── 三条硬纪律（同 localStore.js 家族）─────────────────────────────────
//  1. **零顶层副作用**：模块求值不碰 `indexedDB` / `caches` / `localStorage`
//     —— 句柄全部惰性单飞打开；`scripts/build-web.mjs` 按可达性做 define + DCE，
//     顶层副作用会变成剥离包残留死代码。
//  2. **零 import**：acct 由调用方逐次传入（分区键唯一来源仍是
//     `fmMessageCache.getCacheAccount()` = `deviceId|email`，本模块不 import 它，
//     防静态环；caller 负责一致性）；sha256 走 `crypto.subtle`。
//  3. **模式闸在调用方**：判 A（纯网页）不建索引不写桶是 §1.2 闸的事，本模块
//     不自判——调用方（O-1）判 A 时不得调用本模块任何写路径。
//
// ── 库结构（设计 §3.2）────────────────────────────────────────────────
//  · 索引层：IndexedDB 库 `nf-objlib-v1`，单 store `index`，记录键 = 字符串
//    `acct|kind|sha256`（**分区语义落在键空间**：localStore.js 的 acct 惯例是
//    单库 + 键位分区，这里沿用；跨账号互不可见由 acct 前缀隔离，GC 无主 blob
//    天然可跨账号全量比对）。
//  · 数据层：Cache Storage 桶 `nf-objlib-v1`，键 URL `https://objlib.local/<sha256>`
//    （仅作键不发网络，同 nfFileCache 的 `https://nf-cache.invalid/` 惯例）；
//    blob **全局去重**（内容寻址天然去重，跨账号同文件只存一份字节）。
//  · kind 三类（设计 §3.1）：`uiasset`（界面包，清单驱动）/ `media`（nf-obj
//    媒体附件，cid 对齐全长弃 16 hex 截断）/ `preview`（文档预览/Diff，digest
//    = sha256(baseSha+headSha)）。结构化会话数据**不入**对象库（A-2 镜像层职责）。
//
// ── 写完整性（设计 §3.4，单测逐条判红）────────────────────────────────
//  1. 先校验后入库：sha256 不符丢弃重试（一次），再失败**报错不落库**。
//  2. CAS：内容寻址幂等——同 sha 再写 = 覆盖同字节，索引 upsert 保旧
//     createdAt/lastRefVersion/pinned。
//  3. 原子序：**先写 blob、后登记索引**；索引登记失败 ⇒ blob 成无主，
//     `nfObjLibGcOrphans()` 兜底回收。
//  4. 中断安全：无索引的 blob 不可见（get 以索引为准），重放写路径即收敛。
//
// ── 降级链（设计 §3.8）────────────────────────────────────────────────
//  · `indexedDB` 不可用（隐私模式等）⇒ available=false 整体 no-op（读 null、
//    写跳过、fetch 仍校验并交付但不落库）+ stats 状态位，不报错不打断；
//  · `caches` 不可用（非安全上下文/老引擎）⇒ blob 退化为**会话级内存 Map**
//    （backend='memory'，申报降级面，索引仍在 IDB）；
//  · OPFS 为升级位：桶访问全部收在 bucketPut/Get/Delete/Keys 四个内部函数之后，
//    切后端不动上层（O-3+ 如需更大配额再接）。
//  · 内存总量超限时浏览器的 Cache Storage/IDB 自身配额压力 ⇒ O-3 的 LRU+宽限
//    GC 接管（本批只交付配额**配置面**与占用核算，不做淘汰——见 O-3 批定义）。
//
// ── 配额（设计 §3.6 表，二进制 MiB 口径统一）───────────────────────────
//  | 项        | 桌面    | 手机   |
//  | uiasset  | 32MiB   | 32MiB  |
//  | media    | 256MiB  | 64MiB  |
//  | preview  | 32MiB   | 16MiB  |
//  | 总闸      | 768MiB  | 128MiB |
//  设计文档媒体项写「256MiB（对齐 nfFileCache 现值）」= 256*1024*1024，故总闸
//  同取二进制（768MB ⇒ 768MiB）。可注入：`nfObjLibConfigure({ quota })`。
//
// ── 平台面注入（单测用；生产用默认全局）────────────────────────────────
//  `nfObjLibConfigure({ idbFactory, cacheFactory, quota })` —— idbFactory =
//  IDBFactory 形状（默认 `globalThis.indexedDB`），cacheFactory = CacheStorage
//  形状（默认 `globalThis.caches`）。这也是 §3.8「后端可插拔」的接缝本体。

export const OBJLIB_KINDS = Object.freeze(['uiasset', 'media', 'preview']);

/** IndexedDB 库名（索引层）。 */
export const OBJLIB_DB_NAME = 'nf-objlib-v1';
/** Cache Storage 桶名（数据层）。 */
export const OBJLIB_BUCKET_NAME = 'nf-objlib-v1';
/** 桶内键 URL 前缀（仅作键，不发网络；.local 保留后缀不可解析为真实地址）。 */
const BUCKET_URL_PREFIX = 'https://objlib.local/';
/** 索引 store 名与 schema 版本（加字段时 bump 并在 upgrade 里补建）。 */
const STORE_NAME = 'index';
const DB_VERSION = 1;

/** sha256 全长 hex（64 位小写十六进制）。 */
const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * 配额预设（设计 §3.6 表；二进制 MiB）。
 * @type {{ desktop: {totalBytes: number, perKind: Record<string, number>}, mobile: {totalBytes: number, perKind: Record<string, number>} }}
 */
export const OBJLIB_QUOTA_PRESETS = Object.freeze({
  desktop: Object.freeze({
    totalBytes: 768 * 1024 * 1024,
    perKind: Object.freeze({ uiasset: 32 * 1024 * 1024, media: 256 * 1024 * 1024, preview: 32 * 1024 * 1024 }),
  }),
  mobile: Object.freeze({
    totalBytes: 128 * 1024 * 1024,
    perKind: Object.freeze({ uiasset: 32 * 1024 * 1024, media: 64 * 1024 * 1024, preview: 16 * 1024 * 1024 }),
  }),
});

/** @typedef {{ idbFactory?: IDBFactory|null, cacheFactory?: CacheStorage|null, quota?: {device?: 'desktop'|'mobile', totalBytes?: number, perKind?: Record<string, number>} }} ObjlibConfigPatch */

/** 模块配置（configure 可整体换平台面；句柄随 configure 重开）。 */
const config = {
  idbFactory: null,   // null = 用 globalThis.indexedDB
  cacheFactory: null, // null = 用 globalThis.caches
  device: 'desktop',
  quotaOverride: null, // { totalBytes, perKind } 显式覆盖（优先于预设）
};

/** 索引库句柄单飞（不可用 ⇒ 恒 null，降级为 available=false）。 */
let dbPromise = null;
/** 桶句柄单飞（不可用 ⇒ 恒 null，blob 退化为内存 Map）。 */
let bucketPromise = null;
/** @type {Map<string, Blob>} 会话级内存退化面（`caches` 不可用时），键 = sha256。 */
const memoryBlobs = new Map();
/** @type {Map<string, Promise>} 回源单飞（同 acct|kind|sha256 并发合并为一次回源）。 */
const inflight = new Map();

/** 库内错误（code：bad-param / bad-origin / verify-mismatch）。 */
export class NfObjLibError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NfObjLibError';
    this.code = code;
  }
}

// ── 配置 ──────────────────────────────────────────────────────────────

/**
 * 注入/覆盖配置（配额、平台面）。句柄随本次调用重开（惰性再建）。
 * @param {ObjlibConfigPatch} patch
 */
export function nfObjLibConfigure(patch = {}) {
  if ('idbFactory' in patch) config.idbFactory = patch.idbFactory ?? null;
  if ('cacheFactory' in patch) config.cacheFactory = patch.cacheFactory ?? null;
  if (patch.quota) {
    const q = patch.quota;
    if (q.device !== undefined) {
      if (q.device !== 'desktop' && q.device !== 'mobile') {
        throw new NfObjLibError('bad-param', `quota.device 只能是 desktop|mobile，收到 ${q.device}`);
      }
      config.device = q.device;
    }
    if (q.totalBytes !== undefined || q.perKind !== undefined) {
      const preset = OBJLIB_QUOTA_PRESETS[config.device];
      const totalBytes = q.totalBytes !== undefined ? requirePositiveInt(q.totalBytes, 'quota.totalBytes') : preset.totalBytes;
      const perKind = { ...preset.perKind };
      if (q.perKind) {
        for (const kind of Object.keys(q.perKind)) {
          if (!OBJLIB_KINDS.includes(kind)) {
            throw new NfObjLibError('bad-param', `quota.perKind 未知 kind：${kind}（合法：${OBJLIB_KINDS.join('/')}）`);
          }
          perKind[kind] = requirePositiveInt(q.perKind[kind], `quota.perKind.${kind}`);
        }
      }
      config.quotaOverride = { totalBytes, perKind };
    }
  } else if ('quota' in patch && patch.quota === null) {
    config.quotaOverride = null;
  }
  dbPromise = null;
  bucketPromise = null;
}

function requirePositiveInt(v, name) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new NfObjLibError('bad-param', `${name} 必须为正整数，收到 ${v}`);
  }
  return n;
}

/**
 * 生效中的配额（注入覆盖优先于设备预设）。
 * @returns {{ device: 'desktop'|'mobile', preset: 'desktop'|'mobile'|'override', totalBytes: number, perKind: Record<string, number> }}
 */
export function nfObjLibQuotaInfo() {
  if (config.quotaOverride) {
    return { device: config.device, preset: 'override', ...cloneQuota(config.quotaOverride) };
  }
  const preset = OBJLIB_QUOTA_PRESETS[config.device];
  return { device: config.device, preset: config.device, ...cloneQuota(preset) };
}

function cloneQuota(q) {
  return { totalBytes: q.totalBytes, perKind: { ...q.perKind } };
}

// ── 参数校验 ──────────────────────────────────────────────────────────

function requireAcct(acct) {
  if (typeof acct !== 'string' || acct.length === 0) {
    throw new NfObjLibError('bad-param', 'acct 必须是非空字符串（= fmMessageCache.getCacheAccount() 的 deviceId|email）');
  }
  return acct;
}

function requireKind(kind) {
  if (!OBJLIB_KINDS.includes(kind)) {
    throw new NfObjLibError('bad-param', `kind 必须是 ${OBJLIB_KINDS.join('/')}，收到 ${kind}`);
  }
  return kind;
}

function requireSha256(sha256) {
  if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
    throw new NfObjLibError('bad-param', `sha256 必须是 64 位小写 hex 全长，收到 ${String(sha256).slice(0, 80)}`);
  }
  return sha256;
}

/** 索引记录键 = `acct|kind|sha256`（acct 自身含 `|`——键只拼接不解析，无歧义）。 */
function indexKey(acct, kind, sha256) {
  return `${acct}|${kind}|${sha256}`;
}

// ── 句柄（惰性单飞；零顶层副作用）─────────────────────────────────────

function idbFactoryNow() {
  if (config.idbFactory !== null) return config.idbFactory;
  try {
    return globalThis.indexedDB || null;
  } catch (_) {
    return null; // 访问即抛（部分隐私模式）= 不可用
  }
}

function cacheFactoryNow() {
  if (config.cacheFactory !== null) return config.cacheFactory;
  try {
    return globalThis.caches || null;
  } catch (_) {
    return null;
  }
}

function openIndexDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    const factory = idbFactoryNow();
    if (!factory || typeof factory.open !== 'function') {
      resolve(null);
      return;
    }
    let req;
    try {
      req = factory.open(OBJLIB_DB_NAME, DB_VERSION);
    } catch (_) {
      resolve(null); // open 同步抛 = 不可用（隐私模式）
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => {
      dbPromise = null;
      resolve(null); // 打不开 = 降级 available=false，不报错不打断（§3.8）
    };
    req.onblocked = () => {}; // 旧连接未关：等（onsuccess 迟到照样生效）
  });
  return dbPromise;
}

function openBucket() {
  if (bucketPromise) return bucketPromise;
  const factory = cacheFactoryNow();
  if (!factory || typeof factory.open !== 'function') {
    bucketPromise = Promise.resolve(null);
    return bucketPromise;
  }
  bucketPromise = Promise.resolve()
    .then(() => factory.open(OBJLIB_BUCKET_NAME))
    .catch(() => null); // open 失败（安全上下文/配额）= 内存退化面
  return bucketPromise;
}

async function withStore(mode, fn) {
  const db = await openIndexDb();
  if (!db) return null;
  const tx = db.transaction(STORE_NAME, mode);
  const store = tx.objectStore(STORE_NAME);
  const out = await fn(store);
  // 完成事务（IDB 在无更多请求时自动提交；显式等 complete 收敛错误面）
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('objlib index tx aborted'));
    tx.onerror = () => reject(tx.error || new Error('objlib index tx error'));
  });
  return out;
}

/** IDB request → Promise（onsuccess/onerror 两线收敛）。 */
function req2p(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ── sha256 ────────────────────────────────────────────────────────────

async function sha256Hex(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new NfObjLibError('bad-origin', 'crypto.subtle 不可用（非安全上下文）——对象库无法校验内容');
  const digest = await subtle.digest('SHA-256', bytes);
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex;
}

// ── blob 桶（后端可插拔接缝：换 OPFS 只动这四个函数）──────────────────

function bucketUrl(sha256) {
  return BUCKET_URL_PREFIX + sha256;
}

function shaFromBucketUrl(url) {
  const s = String(url);
  if (!s.startsWith(BUCKET_URL_PREFIX)) return null;
  const sha = s.slice(BUCKET_URL_PREFIX.length);
  return SHA256_RE.test(sha) ? sha : null;
}

async function bucketPut(sha256, blob) {
  const cache = await openBucket();
  if (cache) {
    await cache.put(bucketUrl(sha256), new Response(blob));
    return;
  }
  memoryBlobs.set(sha256, blob); // 内存退化面（会话级）
}

async function bucketGet(sha256) {
  const cache = await openBucket();
  if (cache) {
    const hit = await cache.match(bucketUrl(sha256));
    return hit ? await hit.blob() : null;
  }
  return memoryBlobs.get(sha256) || null;
}

async function bucketDelete(sha256) {
  const cache = await openBucket();
  if (cache) {
    await cache.delete(bucketUrl(sha256));
    return;
  }
  memoryBlobs.delete(sha256);
}

/** 桶内现存全部 sha256（cache.keys() 出 Request ⇒ 归一化为 URL 再解 sha）。 */
async function bucketKeys() {
  const cache = await openBucket();
  if (cache) {
    const keys = await cache.keys();
    const out = [];
    for (const k of keys) {
      const sha = shaFromBucketUrl(typeof k === 'string' ? k : k.url);
      if (sha) out.push(sha);
    }
    return out;
  }
  return [...memoryBlobs.keys()];
}

// ── 索引 ──────────────────────────────────────────────────────────────

async function indexGet(key) {
  return withStore('readonly', (store) => req2p(store.get(key)));
}

async function indexGetAll() {
  const out = await withStore('readonly', (store) => req2p(store.getAll()));
  return out || [];
}

/**
 * 索引登记（原子序第二步：blob 已在）。upsert 保旧 createdAt/lastRefVersion/pinned
 * （未显式给值时）；meta 浅合并。
 */
async function indexUpsert({ acct, kind, sha256, size, meta, pinned, version }) {
  const key = indexKey(acct, kind, sha256);
  await withStore('readwrite', async (store) => {
    const old = await req2p(store.get(key));
    const now = Date.now();
    const record = {
      key,
      acct,
      kind,
      sha256,
      size,
      relPath: meta && meta.relPath !== undefined ? meta.relPath : (old && old.relPath),
      cidAlias: meta && meta.cidAlias !== undefined ? meta.cidAlias : (old && old.cidAlias),
      version: version !== undefined ? version : (old && old.version),
      lastRefVersion: version !== undefined ? version : (old && old.lastRefVersion) || null,
      lastAccess: now,
      pinned: pinned !== undefined ? !!pinned : !!(old && old.pinned),
      createdAt: (old && old.createdAt) || now,
      meta: { ...(old && old.meta), ...(meta || {}) },
    };
    await req2p(store.put(record));
  });
}

async function indexDelete(key) {
  await withStore('readwrite', (store) => req2p(store.delete(key)));
}

// ── 字节归一 ──────────────────────────────────────────────────────────

async function toBytes(value) {
  if (value instanceof Blob || (value && typeof value.arrayBuffer === 'function' && !(value instanceof ArrayBuffer))) {
    return new Uint8Array(await value.arrayBuffer());
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new NfObjLibError('bad-origin', 'origin() 必须返回 Response/Blob/ArrayBuffer/TypedArray');
}

// ── 读路径（设计 §3.3：命中 0 网络）──────────────────────────────────

/**
 * 本地取对象：索引命中 + blob 桶直取。**0 网络、不回源**。索引在而桶里无字节
 * （半写/被清）⇒ 就地清索引（reconcile）并返回 null，重放写路径即收敛。
 * @param {{ acct: string, kind: string, sha256: string }} p
 * @returns {Promise<{blob: Blob, meta: Record}|null>}
 */
export async function nfObjLibGet({ acct, kind, sha256 }) {
  requireAcct(acct);
  requireKind(kind);
  requireSha256(sha256);
  const key = indexKey(acct, kind, sha256);
  const record = await indexGet(key);
  if (!record) return null;
  const blob = await bucketGet(sha256);
  if (!blob) {
    await indexDelete(key); // 桶里没了：索引行是死行，清掉（§3.4.4 中断安全）
    return null;
  }
  // LRU touch（O-3 的淘汰按 lastAccess；写失败不影响交付）
  try {
    await withStore('readwrite', (store) => req2p(store.put({ ...record, lastAccess: Date.now() })));
  } catch (_) { /* 降级面：touch 失败不阻断读 */ }
  return { blob, meta: record };
}

/**
 * 读路径全流程（命中直取；未命中**单飞回源**一次 → sha256 校验（不符重试一次）
 * → CAS 入库（先 blob 后索引）→ 交付）。
 * @param {{ acct: string, kind: string, sha256: string, origin: () => Promise<Response|Blob|ArrayBuffer|Uint8Array>, meta?: Record, pinned?: boolean, version?: string }} p
 * @returns {Promise<{blob: Blob, meta: Record}>}
 */
export async function nfObjLibFetch({ acct, kind, sha256, origin, meta, pinned, version }) {
  requireAcct(acct);
  requireKind(kind);
  requireSha256(sha256);
  if (typeof origin !== 'function') {
    throw new NfObjLibError('bad-param', 'origin 必须是 () => Promise<Response|Blob|bytes> 的回源函数');
  }
  const key = indexKey(acct, kind, sha256);
  const hit = await nfObjLibGet({ acct, kind, sha256 });
  if (hit) return hit; // 命中：0 网络（回源函数根本不会被调用）

  const existing = inflight.get(key);
  if (existing) return existing; // 单飞：同 key 并发合并为一次回源

  const flight = (async () => {
    let bytes = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      bytes = await toBytes(await origin());
      if ((await sha256Hex(bytes)) === sha256) break;
      bytes = null;
      if (attempt === 2) {
        // 先校验后入库：两次都不符 ⇒ 报错，**不落库**（设计 §3.4.1）
        throw new NfObjLibError('verify-mismatch', `sha256 校验失败（重试 1 次后仍不符），未入库：kind=${kind} sha=${sha256.slice(0, 12)}…`);
      }
    }
    const blob = new Blob([bytes]);
    // 原子序（§3.4.3）：先写 blob，后登记索引；索引失败 ⇒ blob 成无主，GC 兜底
    await bucketPut(sha256, blob);
    const record = await indexUpsert({ acct, kind, sha256, size: blob.size, meta, pinned, version });
    return { blob, meta: record };
  })();
  inflight.set(key, flight);
  try {
    return await flight;
  } finally {
    inflight.delete(key);
  }
}

// ── 写路径（CAS 直写；A-1 种子登记 / manifest 预取用）─────────────────

/**
 * 直接登记一个已持有字节的对象（不回源）。同样**先校验后入库**（§3.4.1 对
 * put 一视同仁——种子清单/预取清单给错 sha 时当场红）。
 * @param {{ acct: string, kind: string, sha256: string, blob: Blob|ArrayBuffer|Uint8Array, meta?: Record, pinned?: boolean, version?: string }} p
 */
export async function nfObjLibPut({ acct, kind, sha256, blob, meta, pinned, version }) {
  requireAcct(acct);
  requireKind(kind);
  requireSha256(sha256);
  if (blob == null) throw new NfObjLibError('bad-param', 'blob 必填');
  const bytes = await toBytes(blob);
  const hex = await sha256Hex(bytes);
  if (hex !== sha256) {
    throw new NfObjLibError('verify-mismatch', `put 的字节 sha256=${hex.slice(0, 12)}… 与登记键 ${sha256.slice(0, 12)}… 不符，未入库`);
  }
  const stored = new Blob([bytes]);
  await bucketPut(sha256, stored);
  const record = await indexUpsert({ acct, kind, sha256, size: stored.size, meta, pinned, version });
  return { blob: stored, meta: record };
}

/**
 * 删一条索引；字节若无任何账号索引引用则一并回收（内容寻址去重的 CAS 逆操作）。
 */
export async function nfObjLibRemove({ acct, kind, sha256 }) {
  requireAcct(acct);
  requireKind(kind);
  requireSha256(sha256);
  await indexDelete(indexKey(acct, kind, sha256));
  return nfObjLibGcOrphans();
}

// ── 账号分区与 GC（§3.7；O-0 交付「接口」面，账号退出调用在 O-5 收口）──

/**
 * 清空一个 acct 的全部索引，并回收不再被任何账号引用的无主 blob。
 * 跨账号同字节（全局去重）时字节保留给仍引用它的账号。
 * @returns {Promise<{records: number, gc: number}>}
 */
export async function nfObjLibClearAcct(acct) {
  requireAcct(acct);
  const rows = (await indexGetAll()).filter((r) => r.acct === acct);
  for (const row of rows) {
    await indexDelete(row.key);
  }
  const gc = await nfObjLibGcOrphans();
  return { records: rows.length, gc: gc.freed };
}

/**
 * 回收无主 blob：桶里存在而索引不再引用（任何账号）的字节。
 * 账号退出 / 索引登记失败的兜底（§3.4.3、§3.7）。
 * @returns {Promise<{freed: number}>}
 */
export async function nfObjLibGcOrphans() {
  const rows = await indexGetAll();
  const referenced = new Set(rows.map((r) => r.sha256));
  const keys = await bucketKeys();
  let freed = 0;
  for (const sha of keys) {
    if (!referenced.has(sha)) {
      await bucketDelete(sha);
      freed++;
    }
  }
  return { freed };
}

// ── 观测 ──────────────────────────────────────────────────────────────

function emptyByKind() {
  return { uiasset: 0, media: 0, preview: 0 };
}

/**
 * 状态面（降级状态位 + 占用核算；配额**淘汰执行**在 O-3，本批只交付配置与读数）。
 * @returns {Promise<{available: boolean, backend: 'cache-storage'|'memory', db: string, bucket: string, quota: ReturnType<nfObjLibQuotaInfo>, records: {total: number, byKind: Record<string, number>}, bytes: {total: number, byKind: Record<string, number>}}>}
 */
export async function nfObjLibStats() {
  const db = await openIndexDb();
  const cache = await openBucket();
  const rows = db ? await indexGetAll() : [];
  const recordsByKind = emptyByKind();
  const bytesByKind = emptyByKind();
  let totalBytes = 0;
  for (const r of rows) {
    recordsByKind[r.kind] = (recordsByKind[r.kind] || 0) + 1;
    const size = Number(r.size) || 0;
    bytesByKind[r.kind] = (bytesByKind[r.kind] || 0) + size;
    totalBytes += size;
  }
  return {
    available: !!db,
    backend: cache ? 'cache-storage' : 'memory',
    db: OBJLIB_DB_NAME,
    bucket: OBJLIB_BUCKET_NAME,
    quota: nfObjLibQuotaInfo(),
    records: { total: rows.length, byKind: recordsByKind },
    bytes: { total: totalBytes, byKind: bytesByKind },
  };
}
