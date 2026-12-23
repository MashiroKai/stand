// local-object-store-o0.test.mjs — O-0 对象库地基批的可判红单测（nfObjectLibV1 核心）。
//
// 判据（对齐批次验收 + 设计文档 §3.3/§3.4/§3.6/§3.7）：
//   ① 命中 0 网络：入库后 get/二次 fetch 均不调用 origin（回源计数不增）；
//   ② 并发单飞：同 key 并发 N 路 fetch，origin 恰被调用一次，全部拿到正确字节；
//   ③ sha256 校验失败：不符 → 重试一次 → 仍不符 → 报错且**零入库**（索引 0 条、
//      桶里 0 字节）；put 同样先校验（错 sha 当场报错不落库）；
//   ④ 跨 acct 不可见：A 账号入的对象，B 账号 get 必未命中（键空间 acct 前缀隔离）；
//   ⑤ 配额配置可注入：缺省常量 = 设计 §3.6 表（桌面总闸 768MiB / 手机 128MiB，
//      uiasset 32 / media 256·64 / preview 32·16），注入覆盖后 quotaInfo 生效；
//   ⑥ 账号退出：clearAcct 清 A 全部索引；跨账号同字节（全局去重）在 B 仍引用时
//      字节保留，最后账号退出后无主 blob 被 GC 回收；
//   ⑦ 降级面：无 IDB ⇒ available=false、get null、fetch 仍校验交付但不落库；
//      无 caches ⇒ backend='memory'（索引仍在）。
//
// 运行（无需浏览器；平台面经 nfObjLibConfigure 注入内存桩）：
//   node --test tests/local-object-store-o0.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE = resolvePath(HERE, '..', 'src', 'main', 'resources', 'web', 'js', 'localObjectStore.js');

/** 每条用例独立模块实例（模块级单飞句柄/配置），cache-bust 防缓存。 */
async function freshModule() {
  const url = `${pathToFileURL(MODULE).href}?t=${Math.random().toString(36).slice(2)}`;
  return import(url);
}

/** 极小 IndexedDB 桩：open(onupgradeneeded/onsuccess) + 单 store get/put/delete/getAll。 */
function makeIdbStub() {
  const dbs = new Map();
  function open(name, version) {
    const request = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    queueMicrotask(() => {
      let db = dbs.get(name);
      if (!db) {
        db = { name, version: 0, stores: new Map() };
        dbs.set(name, db);
      }
      if (version > db.version) {
        db.version = version;
        const dbApi = {
          objectStoreNames: { contains: (s) => db.stores.has(s) },
          createObjectStore(storeName) {
            db.stores.set(storeName, new Map());
            return {};
          },
        };
        request.result = dbApi;
        if (request.onupgradeneeded) request.onupgradeneeded({ target: request });
      }
      request.result = {
        objectStoreNames: { contains: (s) => db.stores.has(s) },
        transaction(_storeName, _mode) {
          const store = db.stores.get(_storeName);
          if (!store) throw new Error(`no store ${_storeName}`);
          const tx = {
            oncomplete: null, onabort: null, onerror: null,
            objectStore() {
              return {
                get: (key) => done(() => store.get(key)),
                put: (value) => done(() => { store.set(value.key, value); return value.key; }),
                delete: (key) => done(() => { store.delete(key); return undefined; }),
                getAll: () => done(() => [...store.values()]),
              };
            },
          };
          // 真实 IDB 的 complete 在事件循环 tick 上（所有微任务级请求结算之后）；
          // 若用 queueMicrotask 会在调用方挂上 oncomplete 前就跑空，造成死等。
          setTimeout(() => { if (tx.oncomplete) tx.oncomplete({}); }, 0);
          return tx;
        },
      };
      if (request.onsuccess) request.onsuccess({ target: request });
    });
    return request;
  }
  function done(fn) {
    const request = { result: null, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        request.result = fn();
        if (request.onsuccess) request.onsuccess({ target: request });
      } catch (err) {
        request.error = err;
        if (request.onerror) request.onerror({ target: request });
      }
    });
    return request;
  }
  return { open };
}

/** 极小 CacheStorage/Cache 桩：字节面（Response 归一为 bytes，match 出新 Response）。 */
function makeCacheStub() {
  const entries = new Map(); // url -> ArrayBuffer
  const cache = {
    async put(req, resp) {
      const url = typeof req === 'string' ? req : req.url;
      entries.set(url, await resp.arrayBuffer());
    },
    async match(req) {
      const url = typeof req === 'string' ? req : req.url;
      const buf = entries.get(url);
      return buf === undefined ? undefined : new Response(buf);
    },
    async delete(req) {
      const url = typeof req === 'string' ? req : req.url;
      return entries.delete(url);
    },
    async keys() {
      return [...entries.keys()]; // 字符串键（真实 Cache 出 Request，模块两者都归一化）
    },
  };
  return { open: async () => cache, cache, entries };
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const DELAY = (ms) => new Promise((r) => setTimeout(r, ms));

function assertBlob(blob, expectedText) {
  assert.ok(blob instanceof Blob, '交付面必须是 Blob');
  return blob.text().then((t) => assert.equal(t, expectedText, '交付字节必须与源字节一致'));
}

test('① 命中 0 网络：入库后 get 与二次 fetch 均不回源', async () => {
  const m = await freshModule();
  const idb = makeIdbStub();
  const bucket = makeCacheStub();
  m.nfObjLibConfigure({ idbFactory: idb, cacheFactory: bucket });
  const bytes = 'ui-asset-bytes-v1';
  const shaHex = sha(bytes);
  let originCalls = 0;
  const origin = async () => { originCalls++; return new Response(bytes); };

  const first = await m.nfObjLibFetch({ acct: 'dev1|a@x', kind: 'uiasset', sha256: shaHex, origin });
  assert.equal(originCalls, 1, '首次未命中必须回源一次');
  await assertBlob(first.blob, bytes);

  const got = await m.nfObjLibGet({ acct: 'dev1|a@x', kind: 'uiasset', sha256: shaHex });
  assert.equal(originCalls, 1, 'get 命中不得回源（0 网络）');
  await assertBlob(got.blob, bytes);

  const second = await m.nfObjLibFetch({ acct: 'dev1|a@x', kind: 'uiasset', sha256: shaHex, origin });
  assert.equal(originCalls, 1, 'fetch 二次命中不得回源（0 网络）');
  await assertBlob(second.blob, bytes);
});

test('② 并发单飞：同 key 并发 8 路 fetch，origin 恰被调用一次', async () => {
  const m = await freshModule();
  m.nfObjLibConfigure({ idbFactory: makeIdbStub(), cacheFactory: makeCacheStub() });
  const bytes = 'media-bytes-单飞';
  const shaHex = sha(bytes);
  let originCalls = 0;
  const origin = async () => {
    originCalls++;
    await DELAY(25); // 拉长回源窗，确保并发真正合并
    return new Response(bytes);
  };
  const results = await Promise.all(
    Array.from({ length: 8 }, () => m.nfObjLibFetch({ acct: 'dev1|a@x', kind: 'media', sha256: shaHex, origin })),
  );
  assert.equal(originCalls, 1, `同 key 并发必须合并为一次回源，实发 ${originCalls} 次`);
  for (const r of results) await assertBlob(r.blob, bytes);
});

test('③ sha256 校验失败：重试一次后报错且零入库；put 同样先校验', async () => {
  const m = await freshModule();
  const bucket = makeCacheStub();
  m.nfObjLibConfigure({ idbFactory: makeIdbStub(), cacheFactory: bucket });
  const goodBytes = 'good-bytes';
  const shaHex = sha(goodBytes);
  let originCalls = 0;
  const lyingOrigin = async () => { originCalls++; return new Response(`wrong-${originCalls}`); };

  await assert.rejects(
    m.nfObjLibFetch({ acct: 'dev1|a@x', kind: 'media', sha256: shaHex, origin: lyingOrigin }),
    (err) => err.code === 'verify-mismatch',
    '两次校验不符必须报 verify-mismatch',
  );
  assert.equal(originCalls, 2, '不符丢弃后必须恰好重试一次（共 2 次回源）');
  const stats = await m.nfObjLibStats();
  assert.equal(stats.records.total, 0, '校验失败不得登记索引');
  assert.equal(bucket.entries.size, 0, '校验失败不得写 blob 桶');

  await assert.rejects(
    m.nfObjLibPut({ acct: 'dev1|a@x', kind: 'media', sha256: shaHex, blob: new Blob(['other-bytes']) }),
    (err) => err.code === 'verify-mismatch',
    'put 的 sha 与字节不符必须当场报错',
  );
  assert.equal((await m.nfObjLibStats()).records.total, 0, 'put 校验失败同样零入库');
});

test('④ 跨 acct 不可见：A 入库，B 未命中', async () => {
  const m = await freshModule();
  m.nfObjLibConfigure({ idbFactory: makeIdbStub(), cacheFactory: makeCacheStub() });
  const bytes = 'acct-private-bytes';
  const shaHex = sha(bytes);
  await m.nfObjLibPut({ acct: 'dev1|a@x', kind: 'preview', sha256: shaHex, blob: new Blob([bytes]) });

  const hitA = await m.nfObjLibGet({ acct: 'dev1|a@x', kind: 'preview', sha256: shaHex });
  assert.ok(hitA, '本账号必须命中');
  const hitB = await m.nfObjLibGet({ acct: 'dev2|b@x', kind: 'preview', sha256: shaHex });
  assert.equal(hitB, null, '另一账号必须未命中（acct 键空间隔离）');

  const stats = await m.nfObjLibStats();
  assert.equal(stats.records.total, 1, '隔离靠键空间，不是删字节：记录仍是 1 条（全局去重）');
});

test('⑤ 配额配置：缺省常量按设计 §3.6；注入覆盖生效', async () => {
  const m = await freshModule();
  m.nfObjLibConfigure({ idbFactory: makeIdbStub(), cacheFactory: makeCacheStub() });
  const MiB = 1024 * 1024;

  const desktop = m.nfObjLibQuotaInfo();
  assert.deepEqual(
    { totalBytes: desktop.totalBytes, perKind: desktop.perKind },
    { totalBytes: 768 * MiB, perKind: { uiasset: 32 * MiB, media: 256 * MiB, preview: 32 * MiB } },
    '缺省（桌面档）必须按设计 §3.6 表',
  );

  m.nfObjLibConfigure({ quota: { device: 'mobile' } });
  const mobile = m.nfObjLibQuotaInfo();
  assert.deepEqual(
    { totalBytes: mobile.totalBytes, perKind: mobile.perKind },
    { totalBytes: 128 * MiB, perKind: { uiasset: 32 * MiB, media: 64 * MiB, preview: 16 * MiB } },
    '手机档预设必须按设计 §3.6 表',
  );

  m.nfObjLibConfigure({ quota: { totalBytes: 5 * MiB, perKind: { media: 3 * MiB } } });
  const custom = m.nfObjLibQuotaInfo();
  assert.equal(custom.preset, 'override');
  assert.equal(custom.totalBytes, 5 * MiB, '注入的 totalBytes 必须生效');
  assert.equal(custom.perKind.media, 3 * MiB, '注入的 perKind 必须生效');
  assert.equal(custom.perKind.uiasset, 32 * MiB, '未注入的 kind 沿用当前预设');
  const stats = await m.nfObjLibStats();
  assert.equal(stats.quota.totalBytes, 5 * MiB, 'stats 必须透出生效配额');
});

test('⑥ 账号退出：清索引 + 全局去重字节的生命周期（GC 无主回收）', async () => {
  const m = await freshModule();
  const bucket = makeCacheStub();
  m.nfObjLibConfigure({ idbFactory: makeIdbStub(), cacheFactory: bucket });
  const bytes = 'shared-media-bytes';
  const shaHex = sha(bytes);
  await m.nfObjLibPut({ acct: 'dev1|a@x', kind: 'media', sha256: shaHex, blob: new Blob([bytes]) });
  await m.nfObjLibPut({ acct: 'dev2|b@x', kind: 'media', sha256: shaHex, blob: new Blob([bytes]) });

  await m.nfObjLibClearAcct('dev1|a@x');
  assert.equal((await m.nfObjLibGet({ acct: 'dev1|a@x', kind: 'media', sha256: shaHex })), null, 'A 退出后 A 不可见');
  const hitB = await m.nfObjLibGet({ acct: 'dev2|b@x', kind: 'media', sha256: shaHex });
  assert.ok(hitB, '跨账号同字节全局去重：B 仍引用时字节必须保留');
  assert.equal(bucket.entries.size, 1, '同 sha 只存一份字节');

  await m.nfObjLibClearAcct('dev2|b@x');
  assert.equal(bucket.entries.size, 0, '最后账号退出后无主 blob 必须被 GC 回收（clearAcct 内建 GC）');
  const gcAgain = await m.nfObjLibGcOrphans();
  assert.equal(gcAgain.freed, 0, '桶已空时 GC 必须幂等（0 回收）');

  // 直接注入桶里的孤儿（模拟索引登记失败/半写）也应被 GC
  await bucket.cache.put(`https://objlib.local/${sha('orphan')}`, new Response('orphan'));
  const gc2 = await m.nfObjLibGcOrphans();
  assert.equal(gc2.freed, 1, '无索引引用的孤儿字节必须被 GC 回收');
  assert.equal(bucket.entries.size, 0);
});

test('⑦ 降级面：无 IDB ⇒ available=false 且写跳过但交付不阻断；无 caches ⇒ memory 后端', async () => {
  // 无 IDB（cacheFactory 仍在）：读 null、写跳过、fetch 仍校验并交付
  const m1 = await freshModule();
  m1.nfObjLibConfigure({ idbFactory: { open() { throw new Error('blocked'); } }, cacheFactory: makeCacheStub() });
  const s1 = await m1.nfObjLibStats();
  assert.equal(s1.available, false, 'IDB 打不开必须申报 available=false（不报错不打断）');
  const bytes = 'degraded-delivery';
  const shaHex = sha(bytes);
  const delivered = await m1.nfObjLibFetch({
    acct: 'dev1|a@x', kind: 'uiasset', sha256: shaHex, origin: async () => new Response(bytes),
  });
  await assertBlob(delivered.blob, bytes, '降级下 fetch 仍须校验并交付（模式 A 语义）');

  // 无 caches：blob 退化为会话级内存 Map，索引仍在 IDB
  const m2 = await freshModule();
  m2.nfObjLibConfigure({ idbFactory: makeIdbStub(), cacheFactory: null });
  const s2 = await m2.nfObjLibStats();
  assert.equal(s2.backend, 'memory', 'caches 缺席必须申报 memory 降级面');
  await m2.nfObjLibPut({ acct: 'dev1|a@x', kind: 'uiasset', sha256: shaHex, blob: new Blob([bytes]) });
  const hit = await m2.nfObjLibGet({ acct: 'dev1|a@x', kind: 'uiasset', sha256: shaHex });
  assert.ok(hit, '内存退化面同一会话内必须仍命中');
  const s2b = await m2.nfObjLibStats();
  assert.equal(s2b.records.total, 1, '索引不受桶降级影响');
  assert.equal(s2b.available, true, 'IDB 在 ⇒ available=true');
});

test('⑧ 参数面：kind 白名单 / sha256 全长 / acct 非空', async () => {
  const m = await freshModule();
  m.nfObjLibConfigure({ idbFactory: makeIdbStub(), cacheFactory: makeCacheStub() });
  await assert.rejects(
    m.nfObjLibGet({ acct: 'a', kind: 'nope', sha256: sha('x') }),
    (err) => err.code === 'bad-param',
    '未知 kind 必须拒收',
  );
  await assert.rejects(
    m.nfObjLibGet({ acct: 'a', kind: 'media', sha256: 'abc123' }),
    (err) => err.code === 'bad-param',
    '非全长 sha256 必须拒收（弃 16 hex 截断口径）',
  );
  await assert.rejects(
    m.nfObjLibGet({ acct: '', kind: 'media', sha256: sha('x') }),
    (err) => err.code === 'bad-param',
    '空 acct 必须拒收',
  );
});
