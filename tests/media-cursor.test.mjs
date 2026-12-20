// media-cursor.test.mjs — 媒体查看器全历史游标 + 接口适配层（媒体查看器统一索引批
// P3，2026-12-18）纯函数/契约验收（零 DOM、零网络，node --test 直跑）。
//
// 覆盖：
//   · URL 构造与 /api/media 参数契约（只认 scope+id，limit 1..500，before 游标）；
//   · 响应归一化：available:false / 缺 itemId 被剔除；hasMore 三态（true/false/null）；
//     非数组 items 抛错；显式开发开关 nf_media_mock 默认关闭、打开时假数据分页可跨页；
//   · 游标合并：DOM 项零延迟保留 + API 项按 itemId/msgKey/名称+ts 去重；保持当前项身份；
//   · 预取/自动加载更早页；hasMore=false 才允许边界提示；接口失败退化为 DOM 且 hasMore
//     保持未知（不误报到头）；零重复 itemId；dispose 停止通知。
//
// Run: node --test tests/media-cursor.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MEDIA_MOCK_FLAG,
  buildMediaListUrl,
  mediaItemUrl,
  fetchMediaPage,
  mediaMockEnabled,
} from '../src/main/resources/web/js/mediaApi.js';
import { createMediaCursor } from '../src/main/resources/web/js/mediaCursor.js';

const page = (items, { hasMore = false, nextCursor = '' } = {}) => ({ items, hasMore, nextCursor, status: '' });
const apiItem = (i, over = {}) => ({
  itemId: `it-${i}`, mediaId: `it-${i}`, kind: 'image', name: `n-${i}.png`,
  ts: 1000 + i * 1000, origin: 'archive', available: true, msgKey: `mk-${i}`,
  src: `/api/media/it-${i}`, ...over,
});

test('mediaApi: URL 构造只认 scope/id/itemId，limit 钳制 1..500', () => {
  assert.equal(buildMediaListUrl({ scope: 'bot', id: 's1' }), '/api/media?scope=bot&id=s1&limit=100');
  assert.equal(buildMediaListUrl({ scope: 'friend', id: 'c/1', before: 'm:10', limit: 9999 }),
    '/api/media?scope=friend&id=c%2F1&before=m%3A10&limit=500');
  assert.equal(buildMediaListUrl({ scope: 'group', id: 'g1', limit: -3 }), '/api/media?scope=group&id=g1&limit=1');
  assert.equal(buildMediaListUrl({ scope: 'group', id: 'g1', limit: 0 }), '/api/media?scope=group&id=g1&limit=100');
  assert.equal(mediaItemUrl('it/1'), '/api/media/it%2F1');
  assert.equal(mediaItemUrl('it1', 320), '/api/media/it1?w=320');
  assert.equal(mediaItemUrl('it1', 0), '/api/media/it1');
});

test('mediaApi: fetchMediaPage 归一化响应（剔 unavailable/缺 itemId，hasMore 三态）', async () => {
  let calledUrl = '';
  const page1 = await fetchMediaPage({
    scope: 'bot', id: 's1', limit: 2,
    fetchImpl: async (url) => {
      calledUrl = url;
      return {
        ok: true, status: 200,
        json: async () => ({
          items: [
            { itemId: 'a', media_kind: 'image', origin: 'archive', name: 'a.png', ts: 10, available: true, msg_key: 'mk-a' },
            { itemId: 'b', media_kind: 'video', name: 'b.mp4', ts: 20, available: true },
            { itemId: 'c', available: false, ts: 30 },
            { media_kind: 'image', name: 'no-id.png', ts: 40 },
          ],
          hasMore: true, nextCursor: 'cur1', status: 'ready',
        }),
      };
    },
  });
  assert.ok(calledUrl.startsWith('/api/media?scope=bot&id=s1&limit=2'));
  assert.deepEqual(page1.items.map((x) => x.itemId), ['a', 'b']);
  assert.equal(page1.items[0].kind, 'image');
  assert.equal(page1.items[0].msgKey, 'mk-a');
  assert.equal(page1.items[0].src, '/api/media/a');
  assert.equal(page1.items[1].kind, 'video');
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextCursor, 'cur1');
  assert.equal(page1.status, 'ready');

  const noMore = await fetchMediaPage({
    scope: 'bot', id: 's1',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: [], hasMore: false }) }),
  });
  assert.equal(noMore.hasMore, false);
  const unknown = await fetchMediaPage({
    scope: 'bot', id: 's1',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) }),
  });
  assert.equal(unknown.hasMore, null);
});

test('mediaApi: 列表行 path 腿收进 favPath（收藏真腿 2026-12-20），不占 item.path', async () => {
  const page1 = await fetchMediaPage({
    scope: 'bot', id: 's1',
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({
        items: [
          // 本地确有文件：后端给 path（数据根相对）→ 适配层存 favPath，显示腿 src 不变
          { itemId: 'has-path', media_kind: 'image', name: 'a.png', ts: 10, available: true, path: 'uploads/s1/a.png' },
          // 无本地文件（archive/external 等）：后端不给字段 → favPath 空串（收藏置灰）
          { itemId: 'no-path', media_kind: 'image', name: 'b.png', ts: 20, available: true },
        ],
        hasMore: false, status: 'ready',
      }),
    }),
  });
  assert.equal(page1.items.length, 2);
  assert.equal(page1.items[0].favPath, 'uploads/s1/a.png');
  assert.equal(page1.items[0].path, undefined, '显示腿不受本地路径影响（不切票据腿）');
  assert.equal(page1.items[0].src, '/api/media/has-path');
  assert.equal(page1.items[1].favPath, '');
  assert.equal(page1.items[1].path, undefined);
});

test('mediaApi: fetchMediaPage 失败/malformed 抛错；空 scope 不请求', async () => {
  const empty = await fetchMediaPage({ scope: '', id: 's1', fetchImpl: () => { throw new Error('should not call'); } });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.hasMore, false);
  await assert.rejects(() => fetchMediaPage({ scope: 'bot', id: 's1', fetchImpl: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
  await assert.rejects(() => fetchMediaPage({ scope: 'bot', id: 's1', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: 'nope' }) }) }), /malformed/);
});

test('mediaApi: 开发开关 nf_media_mock 默认关闭；打开后假数据分页可跨页且不触网', async () => {
  assert.equal(MEDIA_MOCK_FLAG, 'nf_media_mock');
  assert.equal(mediaMockEnabled(), false, '默认必须走真接口');
  let netCalls = 0;
  const fetchImpl = async () => { netCalls += 1; throw new Error('should not hit network in mock mode'); };
  const store = new Map([[MEDIA_MOCK_FLAG, '1'], ['nf_media_mock_count', '5']]);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  try {
    assert.equal(mediaMockEnabled(), true);
    const p1 = await fetchMediaPage({ scope: 'bot', id: 's1', limit: 2, fetchImpl });
    assert.equal(netCalls, 0);
    assert.equal(p1.items.length, 2);
    assert.equal(p1.hasMore, true);
    assert.equal(p1.items[0].itemId, 'mi_mock_0003');
    const p2 = await fetchMediaPage({ scope: 'bot', id: 's1', limit: 2, before: p1.nextCursor, fetchImpl });
    assert.equal(p2.items.length, 2);
    assert.equal(p2.hasMore, true);
    const p3 = await fetchMediaPage({ scope: 'bot', id: 's1', limit: 2, before: p2.nextCursor, fetchImpl });
    assert.equal(p3.items.length, 1);
    assert.equal(p3.hasMore, false);
    const seen = [...p1.items, ...p2.items, ...p3.items].map((x) => x.itemId);
    assert.equal(new Set(seen).size, 5, '跨页无重复 itemId');
    // window.__NF_MEDIA_MOCK__ 同源开关
    store.delete(MEDIA_MOCK_FLAG);
    assert.equal(mediaMockEnabled(), false);
    globalThis.__NF_MEDIA_MOCK__ = true;
    assert.equal(mediaMockEnabled(), true);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.__NF_MEDIA_MOCK__;
  }
});

test('cursor: DOM 项零延迟出图；首页合并去重并保持当前项身份', async () => {
  const domItems = [
    { kind: 'image', name: 'n-10.png', src: 'data:image/png;base64,AAA', previewSrc: 'data:image/png;base64,AAA', ts: 11000, msgKey: 'mk-10', _anchorEl: { id: 'anchor' } },
    { kind: 'image', name: 'dom-new.png', src: 'data:image/png;base64,BBB', ts: 20000, msgKey: 'mk-new' },
  ];
  const calls = [];
  let resolvePage;
  const fetchPage = (q) => {
    calls.push(q);
    return new Promise((r) => { resolvePage = r; });
  };
  const cursor = createMediaCursor({ scope: 'bot', id: 's1', domItems, index: 1, fetchPage });
  // 首页未返回前：DOM 项立即可用（零延迟）。
  assert.equal(cursor.items.length, 2);
  assert.equal(cursor.index, 1);
  assert.equal(cursor.items[cursor.index].name, 'dom-new.png');
  const notified = [];
  cursor.subscribe((e) => notified.push(e.reason));
  // 首页含与 DOM 项同一 msgKey 的 API 行（应合并为一项，保留 DOM 视觉源）+ 一条更早项。
  resolvePage(page([
    apiItem(10, { msgKey: 'mk-10', ts: 11000, name: 'n-10.png' }),
    apiItem(9, { ts: 5000 }),
  ], { hasMore: true, nextCursor: 'c1' }));
  await cursor.ready;
  assert.equal(cursor.status, 'ready');
  assert.equal(cursor.hasMore, true);
  assert.equal(cursor.items.length, 3, 'DOM 项 2 + API 项 2 - 合并 1 = 3');
  assert.deepEqual(cursor.items.map((x) => x.name), ['n-9.png', 'n-10.png', 'dom-new.png']);
  const merged = cursor.items.find((x) => x.msgKey === 'mk-10');
  assert.equal(merged.itemId, 'it-10');
  assert.equal(merged.src, 'data:image/png;base64,AAA', 'DOM 已水合视觉源优先');
  assert.equal(merged._anchorEl.id, 'anchor');
  assert.equal(cursor.items[cursor.index].name, 'dom-new.png', '合并后仍停在当前项');
  assert.deepEqual(notified, ['first']);
});

test('cursor: 边界自动加载更早页 + 预取窗口；hasMore=false 才停止请求', async () => {
  const calls = [];
  const pages = [
    page([apiItem(2, { ts: 2000 }), apiItem(1, { ts: 3000 })], { hasMore: true, nextCursor: 'c1' }),
    page([apiItem(0, { ts: 1000 })], { hasMore: false, nextCursor: 'c2' }),
  ];
  const cursor = createMediaCursor({
    scope: 'bot', id: 's1', domItems: [], index: 0, prefetchWindow: 10,
    fetchPage: async (q) => { calls.push(q); return pages.shift(); },
  });
  await cursor.ready;
  assert.deepEqual(cursor.items.map((x) => x.name), ['n-2.png', 'n-1.png']);
  // 首页刚回：当前 index 0 距最早项 ≤10，prefetch 应触发更早页。
  cursor.prefetch(0);
  const loaded = await cursor.ensureOlder();
  assert.equal(loaded, true);
  assert.deepEqual(cursor.items.map((x) => x.name), ['n-0.png', 'n-2.png', 'n-1.png']);
  assert.equal(cursor.hasMore, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].before, 'c1');
  // hasMore=false：ensureOlder 不再发请求。
  assert.equal(await cursor.ensureOlder(), false);
  assert.equal(calls.length, 2);
});

test('cursor: 多页去重（重复 itemId 不膨胀）；setIndex 钳制', async () => {
  const cursor = createMediaCursor({
    scope: 'bot', id: 's1',
    domItems: [], index: 0,
    fetchPage: async (q) => (q.before
      ? page([apiItem(1, { ts: 1000 }), apiItem(2, { ts: 3000 })], { hasMore: false })
      : page([apiItem(2, { ts: 3000 }), apiItem(3, { ts: 4000 })], { hasMore: true, nextCursor: 'c1' })),
  });
  await cursor.ready;
  await cursor.ensureOlder();
  assert.deepEqual(cursor.items.map((x) => x.itemId), ['it-1', 'it-2', 'it-3']);
  cursor.setIndex(99);
  assert.equal(cursor.index, 2);
  cursor.setIndex(-5);
  assert.equal(cursor.index, 0);
});

test('cursor: 首页失败退化为 DOM 项，hasMore 未知（不误报到头、不再空转）', async () => {
  let calls = 0;
  const cursor = createMediaCursor({
    scope: 'bot', id: 's1',
    domItems: [{ kind: 'image', name: 'dom.png', src: 'data:image/png;base64,AAA', ts: 5 }],
    index: 0,
    fetchPage: async () => { calls += 1; throw new Error('media list HTTP 503'); },
  });
  const events = [];
  cursor.subscribe((e) => events.push(e.reason));
  await cursor.ready;
  assert.equal(cursor.status, 'error');
  assert.equal(cursor.hasMore, null);
  assert.equal(cursor.items.length, 1);
  assert.equal(cursor.items[0].name, 'dom.png');
  assert.equal(await cursor.ensureOlder(), false);
  assert.equal(calls, 1, '接口失败后不重复请求');
  assert.deepEqual(events, ['error']);
});

test('cursor: 更早页失败置 hasMore=null（未知不误报）；dispose 停通知', async () => {
  let n = 0;
  const cursor = createMediaCursor({
    scope: 'friend', id: 'c1',
    domItems: [], index: 0,
    fetchPage: async () => {
      n += 1;
      if (n === 1) return page([apiItem(5, { ts: 5000 })], { hasMore: true, nextCursor: 'c1' });
      throw new Error('network down');
    },
  });
  await cursor.ready;
  const events = [];
  const unsub = cursor.subscribe((e) => events.push(e.reason));
  const ok = await cursor.ensureOlder();
  assert.equal(ok, false);
  assert.equal(cursor.hasMore, null);
  assert.equal(cursor.status, 'error');
  assert.deepEqual(events, ['error']);
  cursor.dispose();
  unsub();
  assert.equal(cursor.items.length, 1);
});

// ── 上滑循环修复批（2026-12-20）──────────────────────────────────────────
// 症状（作者 2026-12-20 11:29）：「无限上滑图片好像会出现循环，也就是重复出现
// 同一组图片」。根因：同一张图的「换键副本行」直接进分页流（社交未镜像附件先以
// psha 占位 sha 落行，查看后镜像落盘、重扫改真实 sha 重键，旧行不删 ⇒ /api/media
// 同图两行不同 itemId），单 itemId 去重拦不住；且 (ts, ord) 并列时两元 keyset
// 游标把并列行整块跳过（上滑到不了最早一张）。

test('cursor: 分页去重键三维化 —— 同 msgKey+ord 换键副本 / 同 sha256 跨键副本都跳过', async () => {
  const cursor = createMediaCursor({
    scope: 'friend', id: 'c1', domItems: [], index: 0,
    fetchPage: async (q) => (q.before
      ? page([
        // 换键副本：与首页 it-a 同 msgKey+ord（psha 行），itemId 不同 ⇒ 外观位命中跳过
        { itemId: 'it-a2', kind: 'image', name: 'n-a.png', ts: 1000, msgKey: 'social:c1:13', ord: 0, sha256: 'psha:zz' },
        // 跨键副本：与 it-a 同 sha256（同字节不同来源行）⇒ 字节身份命中跳过
        { itemId: 'it-b2', kind: 'image', name: 'n-a-copy.png', ts: 900, msgKey: 'social:c1:12', ord: 0, sha256: 'sha-a' },
        // 真正的更早项：保留
        { itemId: 'it-c', kind: 'image', name: 'n-c.png', ts: 500, msgKey: 'social:c1:11', ord: 0, sha256: 'sha-c' },
      ], { hasMore: false })
      : page([
        { itemId: 'it-a', kind: 'image', name: 'n-a.png', ts: 1000, msgKey: 'social:c1:13', ord: 0, sha256: 'sha-a' },
      ], { hasMore: true, nextCursor: 'c1' })),
  });
  await cursor.ready;
  await cursor.ensureOlder();
  assert.deepEqual(
    cursor.items.map((x) => x.itemId),
    ['it-c', 'it-a'],
    '换键副本（同外观位）与同字节副本（同 sha256）都不得重复入列',
  );
});

test('cursor: 同 msgKey 不同 ord（同消息多图）不去重；无 ord 旧载荷按 0 处理', async () => {
  const cursor = createMediaCursor({
    scope: 'friend', id: 'c1', domItems: [], index: 0,
    fetchPage: async () => page([
      { itemId: 'm1', kind: 'image', name: '1.png', ts: 3000, msgKey: 'social:c1:13', ord: 0, sha256: 's1' },
      { itemId: 'm2', kind: 'image', name: '2.png', ts: 3000, msgKey: 'social:c1:13', ord: 1, sha256: 's2' },
      { itemId: 'm3', kind: 'image', name: '3.png', ts: 3000, msgKey: 'social:c1:13', ord: 2, sha256: 's3' },
    ], { hasMore: false }),
  });
  await cursor.ready;
  assert.deepEqual(cursor.items.map((x) => x.itemId), ['m1', 'm2', 'm3'], '同消息多图各自保留');
});

test('cursor: 终止守卫① —— hasMore=true 但 nextCursor 缺席 ⇒ 收口不再空转', async () => {
  let calls = 0;
  const cursor = createMediaCursor({
    scope: 'bot', id: 's1', domItems: [], index: 0,
    fetchPage: async () => {
      calls += 1;
      return page([apiItem(1, { ts: 1000 })], { hasMore: true, nextCursor: '' });
    },
  });
  await cursor.ready;
  const firstPageCalls = calls;
  const loaded = await cursor.ensureOlder();
  assert.equal(loaded, false);
  assert.equal(cursor.hasMore, false, '空游标无从翻页：按到头收口');
  assert.equal(await cursor.ensureOlder(), false, '收口后不再发请求');
  assert.equal(calls - firstPageCalls, 1, '收口前至多再请求一页，不循环');
});

test('cursor: 终止守卫② —— 游标不前进且无新项 ⇒ 收口（防同一页无限重取）', async () => {
  const calls = [];
  const cursor = createMediaCursor({
    scope: 'bot', id: 's1', domItems: [], index: 0,
    fetchPage: async (q) => {
      calls.push(q.before || '');
      // 服务端坚持返回同一页（游标原地踏步），内容与已加载完全重复
      return page([apiItem(1, { ts: 1000 })], { hasMore: true, nextCursor: 'c1' });
    },
  });
  await cursor.ready;
  const loaded = await cursor.ensureOlder();
  assert.equal(loaded, false);
  assert.equal(cursor.hasMore, false, '游标不前进 + 无新项 ⇒ 到头收口');
  assert.equal(await cursor.ensureOlder(), false, '收口后不再发请求');
  assert.deepEqual(calls, ['', 'c1'], '同一游标至多请求一次');
});

test('cursor: ts=0 的 API 行（归档段缺时间戳）按最早端归位，不甩到尾项', async () => {
  // 改前：mergeItems 把 ts<=0 的 API 行当「无 ts DOM 尾项」追加到列表末尾（最新端）
  // —— 上滑到不了它们，回滑又在新端撞见同一组图（作者报的循环观感来源之一）。
  const cursor = createMediaCursor({
    scope: 'bot', id: 's1', domItems: [], index: 0,
    fetchPage: async () => page([
      { itemId: 'new', kind: 'image', name: 'new.png', ts: 9000, msgKey: 'mk-new', ord: 0 },
      { itemId: 'arch-1', kind: 'image', name: 'a1.png', ts: 0, msgKey: 'ts:0:assistant:1', ord: 0 },
      { itemId: 'arch-0', kind: 'image', name: 'a0.png', ts: 0, msgKey: 'ts:0:assistant:0', ord: 0 },
    ], { hasMore: false }),
  });
  await cursor.ready;
  assert.deepEqual(
    cursor.items.map((x) => x.itemId),
    ['arch-0', 'arch-1', 'new'],
    'ts=0 API 行 = 最早端；同 (ts, ord) 并列按 itemId 升序',
  );
  // DOM 无 ts 项仍是「最新未索引尾项」：追加在尾，语义不回退。
  const cursor2 = createMediaCursor({
    scope: 'bot', id: 's1',
    domItems: [{ kind: 'image', name: 'dom-fresh.png', src: 'data:image/png;base64,AAA' }],
    index: 0,
    fetchPage: async () => page([
      { itemId: 'new', kind: 'image', name: 'new.png', ts: 9000, msgKey: 'mk-new', ord: 0 },
    ], { hasMore: false }),
  });
  await cursor2.ready;
  assert.deepEqual(cursor2.items.map((x) => x.name), ['new.png', 'dom-fresh.png']);
});

test('cursor: 连续上滑多页 —— 同图换键副本行下无重复可见序列，到最早一张停住', async () => {
  // 模拟社交会话真实形态：最老区段 8 张已查看图各有 psha+真实 sha 两行（同
  // msgKey/ord/ts），其余为单行图；两条不同消息并列同秒（(ts, ord) 并列，两元
  // keyset 会整块跳过）。上滑链：打开即停在最老已知项，向上逐页加载更早页。
  const rows = [];
  let img = 0;
  for (let m = 0; m < 122; m++) {
    const ts = 1766000000000 + m * 1000;
    const mk = `social:c1:${m}`;
    const push = (itemId, sha) => rows.push({
      itemId, ts, ord: 0, kind: 'image', name: `img-${itemId}.png`, msgKey: mk, sha256: sha,
    });
    if (m % 4 === 0 && m <= 28) {
      // 最老区段已查看图：psha 占位行 + 镜像落盘后的真实行（缺陷形态 = 两行并存）
      push(`mi_p_${m}`, `psha:${m}`);
      push(`mi_r_${m}`, `real:${m}`);
    } else {
      push(`mi_${String(img++).padStart(3, '0')}`, `sha:${m}`);
    }
  }
  // (ts, ord) 并列对：两条不同消息同一秒（落在最老区段，必被上滑走过）
  rows.push({ itemId: 'mi_tie_a', ts: 1766000000000 + 10 * 1000, ord: 0, kind: 'image', name: 'tie-a.png', msgKey: 'social:c1:tie-a', sha256: 'sha-tie-a' });
  rows.push({ itemId: 'mi_tie_b', ts: 1766000000000 + 10 * 1000, ord: 0, kind: 'image', name: 'tie-b.png', msgKey: 'social:c1:tie-b', sha256: 'sha-tie-b' });
  // 三键 keyset 后端模拟（与 MediaIndexStore.listPage 新语义逐条对齐）
  const sorted = rows.slice().sort((a, b) => (b.ts - a.ts) || (b.ord - a.ord) || (b.itemId < a.itemId ? -1 : 1));
  const b64 = (o) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');
  const unc = (s) => { try { return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch { return null; } };
  const fetchPage = async ({ before, limit }) => {
    const lim = Math.max(1, Math.min(500, limit | 0));
    const c = before ? unc(before) : null;
    let list = sorted;
    if (c) {
      if (c.id) list = list.filter((r) => r.ts < c.ts || (r.ts === c.ts && (r.ord < c.ord || (r.ord === c.ord && r.itemId < c.id))));
      else list = list.filter((r) => r.ts < c.ts || (r.ts === c.ts && r.ord < c.ord));
    }
    const take = list.slice(0, lim + 1);
    const items = take.slice(0, lim);
    const hasMore = take.length > lim;
    return {
      items: items.map((r) => ({
        itemId: r.itemId, kind: r.kind, name: r.name, ts: r.ts,
        msgKey: r.msgKey, ord: r.ord, sha256: r.sha256, available: true,
      })),
      hasMore,
      nextCursor: hasMore && items.length ? b64({ ts: items[items.length - 1].ts, ord: items[items.length - 1].ord, id: items[items.length - 1].itemId }) : '',
      status: 'ready',
    };
  };
  const cursor = createMediaCursor({ scope: 'friend', id: 'c1', domItems: [], index: 0, limit: 100, fetchPage });
  await cursor.ready;
  // galSlide 上滑链同款驱动：index 0 且 hasMore ⇒ ensureOlder ⇒ loaded&&index>0 再滑一步
  const seenAppearance = new Set();
  const seenSha = new Set();
  const dupes = [];
  const visitedKeys = [];
  let slides = 0;
  let boundary = false;
  const viewOf = () => ({ items: cursor.items.slice(), index: cursor.index });
  let view = viewOf();
  const unsub = cursor.subscribe(() => { view = viewOf(); });
  const keyOf = (it) => (it ? `${it.msgKey || ''}|#${it.ord || 0}|${it.sha256 || ''}` : '');
  const record = (it) => {
    const k = keyOf(it);
    if (!k) return;
    if (seenAppearance.has(k) || (it.sha256 && seenSha.has(it.sha256))) dupes.push(k);
    seenAppearance.add(k);
    if (it.sha256) seenSha.add(it.sha256);
    visitedKeys.push(k);
  };
  record(view.items[view.index]); // 起始项（打开时所看的第一张）也在可见序列里
  const startKey = keyOf(view.items[view.index]);
  while (slides < 500) {
    slides += 1;
    const next = view.index - 1;
    if (next >= 0) {
      cursor.setIndex(next);
      view = viewOf();
      record(view.items[view.index]);
      continue;
    }
    if (cursor.hasMore === false) { boundary = true; break; }
    if (cursor.hasMore !== true) break;
    const loaded = await cursor.ensureOlder();
    view = viewOf();
    if (loaded && view.index > 0) {
      cursor.setIndex(view.index - 1);
      view = viewOf();
      record(view.items[view.index]);
      continue;
    }
    if (cursor.hasMore === false) { boundary = true; break; }
  }
  unsub();
  assert.equal(dupes.length, 0, `上滑可见序列不得重复（发现 ${dupes.length} 处）`);
  assert.equal(boundary, true, '必须正常滑到边界停住（hasMore=false），不空转');
  // 上滑窗口 = 起始项及其更早的全部项：每个外观位（含换键副本对的保留行）恰走过一次
  const startPos = view.items.findIndex((it) => keyOf(it) === startKey);
  assert.ok(startPos >= 0, '起始项应仍在列表中');
  assert.equal(visitedKeys.length, startPos + 1, '窗口内每项恰走一步');
  const appearanceOf = (k) => k.split('|').slice(0, 2).join('|');
  assert.equal(
    new Set(visitedKeys.map(appearanceOf)).size,
    visitedKeys.length,
    '可见序列中无重复外观位（换键副本对只出现保留行）',
  );
  // (ts, ord) 并列的两条消息都要可达（两元 keyset 会整块跳过其一）
  assert.ok(visitedKeys.some((x) => x.startsWith('social:c1:tie-a|')), '并列消息 A 可达');
  assert.ok(visitedKeys.some((x) => x.startsWith('social:c1:tie-b|')), '并列消息 B 可达');
  assert.equal(cursor.items[0].ts, Math.min(...rows.map((r) => r.ts)), '列表最前 = 最早 ts');
  assert.equal(view.items[view.index].ts, Math.min(...rows.map((r) => r.ts)), '上滑终点 = 最早一张');
});
