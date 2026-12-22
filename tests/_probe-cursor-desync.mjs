// _probe-cursor-desync.mjs — 台账 #5839 读数腿：mediaCursor 在「窗口旧端 + ensureOlder
// 预取/翻页」下的 index 迁移（复现浏览器探针 A1 的 index=100/201 落点）。
// 直接驱动 createMediaCursor（同 mock 契约），逐步打点 notify/setIndex。
import { createMediaCursor } from '../src/main/resources/web/js/mediaCursor.js';

const COUNT = 250;
const mkItem = (i) => ({
  itemId: `mi_mock_${String(i).padStart(4, '0')}`,
  mediaId: `mi_mock_${String(i).padStart(4, '0')}`,
  kind: 'image',
  name: `mock-${i}.svg`,
  ts: 1760000000000 + i * 60000,
  origin: 'user',
  available: true,
  msgKey: `mock:${i}`,
  ord: 0,
  sha256: '',
  src: `/api/media/mi_mock_${String(i).padStart(4, '0')}`,
});
const ALL = Array.from({ length: COUNT }, (_, i) => mkItem(i));
/** 与 mediaApi.mockMediaPage 同契约：before='m:<n>'，DESC 窗口切片。 */
async function fetchPage({ before, limit }) {
  let start = ALL.length;
  if (before) {
    const m = /^m:(\d+)$/.exec(String(before));
    if (m) start = Math.max(0, Math.min(ALL.length, Number(m[1])));
  }
  const sliceStart = Math.max(0, start - limit);
  return { items: ALL.slice(sliceStart, start).map((x) => ({ ...x })), hasMore: sliceStart > 0, nextCursor: `m:${sliceStart}`, status: 'mock' };
}

// DOM 项：mock-54..59（ts/名字对齐 API 行 ⇒ matchDom 按名合并）+ 1 条无 ts 尾项。
const domItems = [];
for (let i = 54; i <= 59; i++) {
  domItems.push({ kind: 'image', name: `mock-${i}.svg`, src: `data:dom-${i}`, previewSrc: `data:dom-${i}`, ts: 1760000000000 + i * 60000 });
}
domItems.push({ kind: 'image', name: 'dom-tail-no-ts.svg', src: 'data:dom-tail', previewSrc: 'data:dom-tail' });

const cursor = createMediaCursor({ scope: 'bot', id: 'probe', domItems, index: 5, limit: 100, fetchPage });
const dump = (tag) => console.log(`[${tag}] cursor.index=${cursor.index} len=${cursor.items.length} hasMore=${cursor.hasMore} item=${(cursor.items[cursor.index] || {}).name}`);
cursor.subscribe((evt) => console.log(`  <notify ${evt && evt.reason}> index=${cursor.index} len=${cursor.items.length} hasMore=${cursor.hasMore} item=${(cursor.items[cursor.index] || {}).name}`));

await cursor.ready;
dump('after ready (open at DOM idx5=mock-59)');

console.log('-- A1: 用户按一次「下一张」: setIndex(6) → galPrefetch(6) → ensureOlder --');
cursor.setIndex(6);
dump('after setIndex(6)');
const loaded1 = await cursor.ensureOlder();
console.log(`ensureOlder#1 -> loaded=${loaded1}`);
dump('after ensureOlder#1');

console.log('-- A2/A3: 继续下一张（视图跟随 cursor.index）--');
cursor.setIndex(cursor.index + 1);
dump('after next step');
const loaded2 = await cursor.ensureOlder();
console.log(`ensureOlder#2 -> loaded=${loaded2}`);
dump('after ensureOlder#2');
