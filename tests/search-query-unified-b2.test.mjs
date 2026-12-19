// search-query-unified-b2.test.mjs — 对话检索面「同一查询构造 + 同一结果形状」的
// 可执行判据（聊天检索统一批2，2026-12-13；scope #4630）。
//
// 本文件钉的是**模块契约**，不是某个入口的实现细节：
//   ① 参数词汇表只有一个构造点（聊天页放大镜 / 消息页 Bot 腿 / 桌面消息面板 /
//      手机搜索页调同一个函数就得到同一串参数）；
//   ② 命中字段面只有一个归一化点（`mid`/`full`/`origin`/`replayable` 的缺省与
//      取值方向在这里定死，任何入口都不许再自己抠 `extra`）；
//   ③ 应答体合法性判据只有一份（畸形体必须返回 null 让调用方回落，而不是当成
//      「0 命中」画出去）。
//
// 反证：把 `web/js/searchQuery.js` 删掉，本文件立刻红（模块不存在），而两个入口
// 会各自回到「自己拼 URL / 自己抠字段」的批1 形态——这正是批2 要消灭的形态。
//
// Run: node --test tests/search-query-unified-b2.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHAT_SEARCH_PATH,
  CHAT_SEARCH_DEFAULT_LIMIT,
  CHAT_SEARCH_MAX_LIMIT,
  buildChatSearchParams,
  buildChatSearchUrl,
  chatHitKey,
  normalizeChatHit,
  parseChatSearchBody,
} from '../src/main/resources/web/js/searchQuery.js';

test('① 参数构造：空值不发键（不产生空串谓词）', () => {
  const p = buildChatSearchParams({ q: '  ', kinds: [], sid: '', since: null, until: 0, limit: 10 });
  assert.deepEqual([...p.keys()], ['limit']);
  assert.equal(p.get('limit'), '10');
});

test('① 参数构造：两个入口给同一份输入 ⇒ 逐字节同一串参数', () => {
  // 放大镜（current 档）与消息页 Bot 腿（sid 档）在批2 之前是两份手写拼装；
  // 现在它们传入不同的 spec，但同一 spec 必须产出同一串——这里比对的是后者。
  const spec = { q: 'needle', kinds: ['message'], sid: 'bot-sess-b1', limit: 25, until: 1764501500000 };
  assert.equal(buildChatSearchUrl(spec), buildChatSearchUrl({ ...spec }));
  assert.equal(
    buildChatSearchUrl(spec),
    `${CHAT_SEARCH_PATH}?q=needle&kinds=message&sid=bot-sess-b1&until=1764501500000&limit=25`
  );
});

test('① 参数构造：limit 被 clamp 到服务端同一口径（1..200，缺省 25）', () => {
  assert.equal(buildChatSearchParams({ q: 'x', limit: 0 }).get('limit'), String(CHAT_SEARCH_DEFAULT_LIMIT));
  assert.equal(buildChatSearchParams({ q: 'x', limit: -5 }).get('limit'), String(CHAT_SEARCH_DEFAULT_LIMIT));
  assert.equal(buildChatSearchParams({ q: 'x', limit: 'abc' }).get('limit'), String(CHAT_SEARCH_DEFAULT_LIMIT));
  assert.equal(buildChatSearchParams({ q: 'x', limit: 9999 }).get('limit'), String(CHAT_SEARCH_MAX_LIMIT));
  assert.equal(buildChatSearchParams({ q: 'x', limit: 200 }).get('limit'), '200');
});

test('① 参数构造：cursor 是参数之一（首屏与续取页同一个构造点）', () => {
  const first = buildChatSearchUrl({ q: 'n', kinds: ['message'], sid: 's1', limit: 25 });
  const next = buildChatSearchUrl({ q: 'n', kinds: ['message'], sid: 's1', limit: 25, cursor: 'eyJ0cyI6MX0' });
  assert.equal(next, `${first}&cursor=eyJ0cyI6MX0`);
});

test('② 命中归一化：extra 的五个字段面一次取齐', () => {
  const h = normalizeChatHit({
    sid: 's1', ord: 7, kind: 'message', ts: 1764501500000, snippet: '命中片段',
    stableId: 'a'.repeat(64),
    extra: { role: 'assistant', mid: '1764501500000:assistant:deadbeefdeadbeef', full: '完整原文', fullCapped: true, origin: 'archive', replayable: false },
  });
  assert.equal(h.sid, 's1');
  assert.equal(h.ord, 7);
  assert.equal(h.ts, 1764501500000);
  assert.equal(h.role, 'assistant');
  assert.equal(h.mid, '1764501500000:assistant:deadbeefdeadbeef');
  assert.equal(h.full, '完整原文');
  assert.equal(h.fullCapped, true);
  assert.equal(h.origin, 'archive');
  assert.equal(h.replayable, false);
});

test('② 命中归一化：replayable 缺席 ⇒ true（批0 的缺陷形态不得复发）', () => {
  // 批0 的原始缺陷是把「字段缺席」当成 false（等于把所有生产命中打成归档）。
  // 这里把方向钉死：只有**显式** false 才是不可回放。
  assert.equal(normalizeChatHit({ sid: 's', ord: 1, kind: 'message', ts: 1, snippet: 'x' }).replayable, true);
  assert.equal(normalizeChatHit({ extra: { replayable: 'false' } }).replayable, true);
  assert.equal(normalizeChatHit({ extra: { replayable: false } }).replayable, false);
});

test('② 命中归一化：畸形入参不抛、落安全默认', () => {
  for (const bad of [null, undefined, 0, 'str', [], { extra: 'nope' }]) {
    const h = normalizeChatHit(bad);
    assert.equal(typeof h.sid, 'string');
    assert.equal(typeof h.snippet, 'string');
    assert.equal(h.mid, '');
    assert.equal(h.replayable, true);
  }
});

test('② 命中归一化：幂等（扫描腿与索引腿同形后可直接复用）', () => {
  const once = normalizeChatHit({ sid: 's', ord: 2, kind: 'message', ts: 9, snippet: 'x', extra: { mid: 'm', full: 'f' } });
  assert.deepEqual(normalizeChatHit(once), once);
});

test('② 命中键：stableId 优先，缺则 sid:ord（去重/合并的唯一键）', () => {
  assert.equal(chatHitKey({ stableId: 'b'.repeat(64), sid: 's', ord: 3 }), 'b'.repeat(64));
  assert.equal(chatHitKey({ sid: 's', ord: 3 }), 's:3');
});

test('③ 应答体判据：合法体归一（hits/total/degraded/nextCursor）', () => {
  const body = parseChatSearchBody({
    hits: [{ sid: 's1', ord: 1, kind: 'message', ts: 5, snippet: 'x', extra: { role: 'user' } }],
    total: 1, degraded: false, indexGeneration: 'g1', generationChanged: false, nextCursor: 'c1',
  });
  assert.ok(body);
  assert.equal(body.hits.length, 1);
  assert.equal(body.hits[0].role, 'user');
  assert.equal(body.nextCursor, 'c1');
});

test('③ 应答体判据：三种畸形一律 null（传输故障 ≠ 真空结果）', () => {
  assert.equal(parseChatSearchBody(null), null);
  assert.equal(parseChatSearchBody({ total: 0, indexGeneration: 'g' }), null); // 无 hits 数组
  assert.equal(parseChatSearchBody({ hits: [], indexGeneration: 'g' }), null); // 无 total
  assert.equal(parseChatSearchBody({ hits: [], total: 0 }), null); // 无 indexGeneration
  assert.equal(parseChatSearchBody({ hits: [], total: '0', indexGeneration: 'g' }), null);
});

test('③ 应答体判据：nextCursor 缺省归一成空串（分页腿据此判「还有没有下一页」）', () => {
  const body = parseChatSearchBody({ hits: [], total: 0, indexGeneration: 'g' });
  assert.ok(body);
  assert.equal(body.nextCursor, '');
  assert.equal(body.generationChanged, false);
  assert.equal(body.degraded, false);
});
