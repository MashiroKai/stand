// #5672 (2026-12-21): uicard degrade ladder + entry-level tolerance.
// Production regression: a 7-day `flow-h` (12-14 → 12-20, day-by-day digest in
// the PsCube weekly review) carried a trailing empty placeholder step
// `{"t":"","s":"","icon":""}` and exceeded the 6-step display cap — the whole
// block silently stayed a raw JSON code block. Now: empty entries are dropped,
// over-cap-but-shape-valid payloads degrade to a readable list/table with an
// explicit note; only unparseable JSON / unknown type / broken shape keeps the
// code-block fallback. Mirrors UiCardFallback.scala (text channels).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderUiCard, uicardToFallbackMarkdown } from '../../src/main/resources/web/js/uicard.js';

// Verbatim payload from the 2026-12-21 01:50 PsCube weekly-digest reply
// (session 0d1862da-45c4-44b2-8fb6-80c0fa0e51fe).
const PRODUCTION_PAYLOAD =
  '{"type":"flow-h","title":"这一周的主线","steps":[' +
  '{"t":"12-14 剂量优化四项","s":"找误差大头","icon":"search"},' +
  '{"t":"12-15 修链·重导账本","s":"参考链定基准","icon":"shield"},' +
  '{"t":"12-16 按硬件事实重跑","s":"参考链 v2","icon":"chip"},' +
  '{"t":"12-17 归因·参数·几何","s":"盲区/衰减长度/条几何","icon":"cpu"},' +
  '{"t":"12-18 源谱修复·转向","s":"n/γ 判别为主矛盾","icon":"database"},' +
  '{"t":"12-19 工程样机选型","s":"28×28 领先","icon":"box"},' +
  '{"t":"12-20 选型闭合收口","s":"nz17_m17 定工作几何","icon":"check"},' +
  '{"t":"","s":"","icon":""}]}';

const flowWith = (steps) => JSON.stringify({ type: 'flow-h', title: 't', steps });

test('production payload (7 steps + trailing empty placeholder) degrades to a readable list, not raw JSON', () => {
  const res = renderUiCard(PRODUCTION_PAYLOAD);
  assert.ok(res, 'payload must not fall back to the raw code block anymore');
  assert.equal(res.degraded, true);
  assert.equal(res.type, 'flow-h');
  assert.match(res.html, /class="nf-uicard nf-uicard-degraded" data-uicard-type="flow-h"/);
  assert.ok(!res.html.includes('nf-uicard-flow-h'), 'no horizontal flow card for over-cap payload');
  // all 7 real entries survive, in order; the empty placeholder is gone
  for (const day of ['12-14 剂量优化四项', '12-15 修链·重导账本', '12-16 按硬件事实重跑', '12-17 归因·参数·几何', '12-18 源谱修复·转向', '12-19 工程样机选型', '12-20 选型闭合收口']) {
    assert.ok(res.html.includes(day), `step ${day} present`);
  }
  assert.equal((res.html.match(/<li>/g) || []).length, 7);
  assert.ok(!res.html.includes('找误差大头</span><span class="nf-uicard-s">'), 'subtitle is body text in the degraded list');
  // explicit degrade signal
  assert.match(res.html, /卡片降级显示：流程 7 步 &gt; 6 步上限，已改为列表/);
  // markdown fallback carries the same content
  assert.match(res.fallbackMarkdown, /1\. \*\*12-14 剂量优化四项\*\* — 找误差大头/);
  assert.match(res.fallbackMarkdown, /7\. \*\*12-20 选型闭合收口\*\*/);
});

test('7 clean steps also degrade; 6 steps still render the real flow card', () => {
  const seven = renderUiCard(flowWith([{ t: 'a' }, { t: 'b' }, { t: 'c' }, { t: 'd' }, { t: 'e' }, { t: 'f' }, { t: 'g' }]));
  assert.ok(seven && seven.degraded);
  const six = renderUiCard(flowWith([{ t: 'a' }, { t: 'b' }, { t: 'c' }, { t: 'd' }, { t: 'e' }, { t: 'f' }]));
  assert.ok(six && !six.degraded, '6 steps render the real flow-h card');
  assert.match(six.html, /class="nf-uicard" data-uicard-type="flow-h"/);
  assert.ok(six.html.includes('nf-uicard-flow-h'));
});

test('fence noise salvage: prose around the JSON inside the fence still renders', () => {
  const spec = JSON.stringify({ type: 'kv', title: '状态', items: [{ k: 'a', v: '1' }] });
  const trailing = renderUiCard(spec + '\n（最后一步图标可忽略，内容如下按天展开）');
  assert.ok(trailing && !trailing.degraded, 'trailing prose is salvaged away');
  assert.match(trailing.html, /class="nf-uicard-kv"/);
  const leading = renderUiCard('这是卡片：\n' + spec);
  assert.ok(leading && !leading.degraded, 'leading prose is salvaged away');
  assert.ok(renderUiCard('没有大括号的纯说明文字') === null, 'prose without braces stays a code block');
  assert.ok(renderUiCard('{"type":"kv","items":[{"k":"a","v":"1"}') === null, 'unbalanced braces stay a code block');
});

test('entry tolerance: untitled steps promote their body; scalar steps coerce; empty entries drop', () => {
  const promoted = renderUiCard(flowWith([{ t: '', s: '只有正文' }, { t: '正常' }]));
  assert.ok(promoted && !promoted.degraded);
  assert.match(promoted.html, /class="nf-uicard-t">只有正文</);
  const scalars = renderUiCard(flowWith(['甲', '乙']));
  assert.ok(scalars && !scalars.degraded);
  assert.match(scalars.html, /class="nf-uicard-t">甲</);
  assert.ok(renderUiCard(flowWith([{ t: '' }, {}])) === null, 'all entries empty → code block');
});

test('compare degrade ladder: 5–12 points per column degrade, >12 or broken shape stays a code block', () => {
  const pts = (n) => Array.from({ length: n }, (_, i) => `p${i + 1}`);
  const cmp = (n) => JSON.stringify({ type: 'compare', title: 't', left: { t: 'L', points: pts(n) }, right: { t: 'R', points: pts(n) } });
  const four = renderUiCard(cmp(4));
  assert.ok(four && !four.degraded, '4 points render the real compare card');
  const five = renderUiCard(cmp(5));
  assert.ok(five && five.degraded);
  assert.match(five.html, /卡片降级显示：对比每列 5 点 &gt; 4 点上限，已改为表格/);
  assert.ok(five.html.includes('nf-uicard-degraded-table'));
  assert.ok(renderUiCard(cmp(13)) === null, '>12 points per column stays a code block');
  assert.ok(renderUiCard('{"type":"compare","left":{"t":"L"},"right":{"t":"R","points":["a"]}}') === null, 'missing left.points is a shape error');
});

test('chart degrade ladder: 9–20 labels / 4–6 series degrade; values length mismatch stays hard-fail', () => {
  const labels = (n) => Array.from({ length: n }, (_, i) => `L${i + 1}`);
  const values = (n) => Array.from({ length: n }, (_, i) => i + 1);
  const chart = (nl, vals, series) =>
    JSON.stringify({ type: 'chart', kind: 'bar', labels: labels(nl), ...(series ? { series } : { values: vals }) });
  const eight = renderUiCard(chart(8, values(8)));
  assert.ok(eight && !eight.degraded, '8 labels render the real chart');
  const nine = renderUiCard(chart(9, values(9)));
  assert.ok(nine && nine.degraded);
  assert.match(nine.html, /卡片降级显示：类目 9 个 &gt; 8 个上限，已改为表格/);
  assert.ok(nine.html.includes('nf-uicard-degraded-table'));
  const fourSeries = renderUiCard(chart(3, null, [1, 2, 3, 4].map((i) => ({ label: `s${i}`, values: values(3) }))));
  assert.ok(fourSeries && fourSeries.degraded);
  assert.match(fourSeries.html, /系列 4 个 &gt; 3 个上限/);
  assert.ok(renderUiCard(chart(21, values(21))) === null, '>20 labels stays a code block');
  assert.ok(renderUiCard(chart(3, values(4))) === null, 'values length mismatch never degrades (alignment)');
});

test('kv tolerance: items missing a half are dropped; all-empty → code block; chart label alignment stays strict', () => {
  const kv = renderUiCard(JSON.stringify({ type: 'kv', title: 't', items: [{ k: 'a', v: '1' }, { k: '', v: 'ghost' }, { k: 'b', v: '' }] }));
  assert.ok(kv && !kv.degraded);
  assert.ok(kv.html.includes('>a<'));
  assert.ok(!kv.html.includes('ghost'));
  assert.ok(!kv.html.includes('>b<'));
  assert.ok(renderUiCard(JSON.stringify({ type: 'kv', title: 't', items: [{ k: '', v: '' }] })) === null);
  assert.ok(renderUiCard(JSON.stringify({ type: 'chart', kind: 'bar', labels: ['a', ''], values: [1, 2] })) === null, 'empty chart label is a content error, not noise');
});

test('tree keeps its hard structure fail (nested children) but tolerates entry noise', () => {
  const ok = renderUiCard(JSON.stringify({ type: 'tree', root: { t: 'R' }, children: [{ t: 'a' }, { t: '', s: 'promoted' }, 'scalar'] }));
  assert.ok(ok && !ok.degraded, 'tree children tolerate scalar/empty entries');
  assert.match(ok.html, /class="nf-uicard-t">promoted</);
  assert.match(ok.html, /class="nf-uicard-t">scalar</);
  assert.ok(renderUiCard(JSON.stringify({ type: 'tree', root: { t: 'R' }, children: [{ t: 'a', children: [] }] })) === null, '>2 levels still hard-fails');
});

test('hard failures unchanged: bad JSON, unknown type keep the code block; strict public fallback API unchanged', () => {
  assert.ok(renderUiCard('{not json}') === null);
  assert.ok(renderUiCard('{"type":"mindmap","root":{}}') === null);
  // public text-channel downgrade stays strict: over-limit flow → null there
  assert.equal(uicardToFallbackMarkdown(PRODUCTION_PAYLOAD), null);
  assert.match(uicardToFallbackMarkdown('{"type":"kv","items":[{"k":"a","v":"1"}]}'), /\| a \| 1 \|/);
});

test('degraded output stays XSS-safe (model-controlled strings escaped)', () => {
  const res = renderUiCard(flowWith(Array.from({ length: 7 }, (_, i) => ({ t: i === 0 ? '<img src=x onerror=alert(1)>' : `s${i}` }))));
  assert.ok(res && res.degraded);
  assert.ok(!res.html.includes('<img src=x'));
  assert.ok(res.html.includes('&lt;img src=x'));
});
