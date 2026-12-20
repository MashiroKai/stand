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
