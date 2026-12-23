// chat-bookmarks-core.test.mjs — 对话书签纯逻辑闸（chat-bookmarks 批 2026-12-23）。
// 覆盖：toggle 增删（表首插入 / savedAt / 默认名 = 摘要截段）、归一化（丢非法 /
// mid 带空白 / 去重保首见 / 截上限）、改名（原位、不置顶、不动 savedAt、空名拒）、
// senderRole 收口、入参不可变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bookmarkKey, normalizeBookmarkEntry, normalizeBookmarkList, bookmarkedEntryOf,
  toggleBookmarkInList, renameBookmarkInList, defaultBookmarkTitle,
  BOOKMARKS_MAX, BOOKMARK_EXCERPT_MAX, BOOKMARK_TITLE_MAX,
} from '../src/main/resources/web/js/chatBookmarksCore.js';

test('bookmarkKey: sid + mid 拼接无歧义（两者都不含 |）', () => {
  assert.equal(bookmarkKey('abc-uuid', '1730000000000:user:deadbeef'), 'abc-uuid|1730000000000:user:deadbeef');
});

test('toggle: 未收藏 → 表首插入（savedAt=now，默认名 = 摘要截段）；再点 → 移除', () => {
  const item = { sid: 's1', mid: '100:user:aa', excerpt: '  你好世界，这是一条会被截断的较长消息正文  ' };
  const a = toggleBookmarkInList([], item, 500);
  assert.equal(a.on, true);
  assert.equal(a.list.length, 1);
  assert.equal(a.list[0].sid, 's1');
  assert.equal(a.list[0].mid, '100:user:aa');
  assert.equal(a.list[0].savedAt, 500);
  assert.equal(a.list[0].title, '你好世界，这是一条会被截断的较长消息正文', '默认名 = 摘要去空白截段');
  const b = toggleBookmarkInList(a.list, item, 600);
  assert.equal(b.on, false);
  assert.deepEqual(b.list, []);
});

test('toggle 不改入参；非法条目（缺 sid/mid）= 原表原样', () => {
  const src = [{ sid: 's1', mid: '1:user:aa', title: 'A', savedAt: 1 }];
  const out = toggleBookmarkInList(src, { sid: 's2', mid: '2:user:bb' }, 5);
  assert.equal(out.list.length, 2);
  assert.equal(src.length, 1);
  const bad = toggleBookmarkInList(src, { sid: '', mid: 'x' }, 5);
  assert.equal(bad.on, false);
  assert.equal(bad.list, src, '身份不全 = 不写');
});

test('normalizeBookmarkList: 丢非法（缺 sid/mid、mid 带空白）、去重保首见、截上限', () => {
  const raw = [
    { sid: 's1', mid: '1:user:aa', title: 'first', savedAt: 1 },
    { sid: 's1', mid: '1:user:aa', title: 'dup', savedAt: 2 },          // 去重保首见
    { sid: '', mid: '3:user:cc' },                                       // 缺 sid
    { sid: 's2', mid: '4 user:dd' },                                     // mid 带空白
    null,                                                                // 非对象
    { sid: 's3', mid: '5:assistant:ee', senderRole: 'weird', savedAt: 9 },
  ];
  const list = normalizeBookmarkList(raw);
  assert.equal(list.length, 2);
  assert.equal(list[0].title, 'first', '去重 = 保首见');
  assert.equal(list[1].senderRole, 'assistant', 'senderRole 收口 user/assistant');
  assert.equal(normalizeBookmarkList([]).length, 0);
  assert.equal(normalizeBookmarkList(undefined).length, 0, '非数组 = 空表');
  const many = Array.from({ length: BOOKMARKS_MAX + 10 }, (_, i) => ({ sid: 's', mid: `m${i}:user:f${i}`, savedAt: i }));
  assert.equal(normalizeBookmarkList(many).length, BOOKMARKS_MAX, '截上限');
});

test('normalizeBookmarkEntry: 字段截断与缺省（excerpt≤200、title≤60、缺 title 回落摘要截段）', () => {
  const e = normalizeBookmarkEntry({
    sid: ' s1 ', mid: ' 100:user:aa ', excerpt: 'x'.repeat(300), ts: '123.9', savedAt: -5,
  });
  assert.equal(e.sid, 's1');
  assert.equal(e.mid, '100:user:aa');
  assert.equal(e.excerpt.length, BOOKMARK_EXCERPT_MAX);
  assert.equal(e.title.length, BOOKMARK_TITLE_MAX, '缺 title = 摘要截段（≤60）');
  assert.equal(e.ts, 123, 'ts 取正整');
  assert.equal(e.savedAt, 0, 'savedAt 非法 = 0');
  assert.equal(normalizeBookmarkEntry({ sid: 's', mid: '' }), null, 'mid 缺 = 丢');
});

test('rename: 原位改名（不置顶、不动 savedAt）；空名/超长截段；条目不在表内 = 原样', () => {
  const src = [
    { sid: 's1', mid: '1:user:aa', title: '旧名', savedAt: 11 },
    { sid: 's2', mid: '2:user:bb', title: '乙', savedAt: 22 },
  ];
  const out = renameBookmarkInList(src, 's1', '1:user:aa', '  新名字  ');
  assert.equal(out[0].title, '新名字');
  assert.equal(out[0].savedAt, 11, 'savedAt 不动');
  assert.equal(out[1].title, '乙', '其余条目不动');
  assert.notEqual(out, src, '改名返回新表');
  assert.equal(src[0].title, '旧名', '不改入参');
  assert.equal(renameBookmarkInList(src, 's1', '1:user:aa', '   '), src, '空名 = 原表');
  assert.equal(renameBookmarkInList(src, 'sx', '9:user:zz', 'X'), src, '条目不在 = 原表');
  const long = renameBookmarkInList(src, 's2', '2:user:bb', 'y'.repeat(100));
  assert.equal(long[1].title.length, BOOKMARK_TITLE_MAX);
});

test('bookmarkedEntryOf / defaultBookmarkTitle', () => {
  const list = normalizeBookmarkList([{ sid: 's1', mid: '1:user:aa', savedAt: 1 }]);
  assert.ok(bookmarkedEntryOf(list, 's1', '1:user:aa'));
  assert.equal(bookmarkedEntryOf(list, 's1', 'nope'), null);
  assert.equal(bookmarkedEntryOf(list, '', 'x'), null);
  assert.equal(defaultBookmarkTitle('  hello world  '), 'hello world');
  assert.equal(defaultBookmarkTitle(''), '');
});
