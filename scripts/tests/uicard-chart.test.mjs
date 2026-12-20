// P1-B #5180: uicard `chart` (bar/line) renderer + fallback + prompt schema sync.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  renderUiCard,
  uicardToFallbackMarkdown,
  UICARD_CHART_LIMITS,
} from '../../src/main/resources/web/js/uicard.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('bar single-series values shorthand renders bars, value labels, unit and GFM table fallback', () => {
  const spec = {
    type: 'chart',
    kind: 'bar',
    title: '接口延迟',
    labels: ['读', '写', '删'],
    values: [120, 80, 45],
    unit: 'ms',
    cap: '读路径最慢',
  };
  const res = renderUiCard(JSON.stringify(spec));
  assert.ok(res);
  assert.equal(res.type, 'chart');
  const h = res.html;
  assert.match(h, /class="nf-uicard" data-uicard-type="chart"/);
  assert.match(h, /class="nf-chart nf-chart-bar"/);
  assert.equal((h.match(/class="nf-chart-bar /g) || []).length, 3);
  assert.equal((h.match(/<polyline/g) || []).length, 0);
  assert.ok(!h.includes('nf-chart-zero'), 'positive bars need no zero line');
  assert.ok(!h.includes('nf-chart-legend'), 'single unnamed series needs no legend');
  // single series value labels, max emphasized
  assert.equal((h.match(/class="nf-chart-vlabel /g) || []).length, 3);
  // Positioned marks must be <div>: sanitizeMarkdownHtml strips left/top from <span>
  // (span styles are limited to color/weight/decoration), which would stack every
  // value label and y tick at the plot origin.
  assert.equal((h.match(/<div class="nf-chart-vlabel /g) || []).length, 3);
  assert.ok(!h.includes('<span class="nf-chart-vlabel'), 'vlabel must not be a span');
  assert.ok(h.includes('<div class="nf-chart-ytick" style="top:'), 'ytick must be a positioned div');
  assert.ok(!h.includes('<span class="nf-chart-ytick'), 'ytick must not be a span');
  assert.equal((h.match(/nf-chart-vmax/g) || []).length, 1);
  assert.ok(h.includes('>120ms<'));
  assert.ok(h.includes('>80ms<'));
  assert.ok(h.includes('>45ms<'));
  assert.ok(h.includes('接口延迟'));
  assert.ok(h.includes('读路径最慢'));
  assert.ok(!/NaN|Infinity|undefined/.test(h));

  assert.equal(
    res.fallbackMarkdown,
    '**接口延迟**\n\n| 类别 | 值 |\n|---|---|\n| 读 | 120ms |\n| 写 | 80ms |\n| 删 | 45ms |\n\n> 读路径最慢'
  );
});

test('line multi-series renders polylines, dots, legend and tooltips without single-series labels', () => {
  const spec = {
    type: 'chart',
    kind: 'line',
    labels: ['周一', '周二', '周三', '周四'],
    series: [
      { label: '主会话', values: [10, 22, 18, 30] },
      { label: 'Bot', values: [5, 9, 14, 12] },
      { label: 'Ask', values: [0, 3, 6, 8] },
    ],
  };
  const res = renderUiCard(JSON.stringify(spec));
  assert.ok(res);
  const h = res.html;
  assert.match(h, /class="nf-chart nf-chart-line"/);
  assert.equal((h.match(/<polyline /g) || []).length, 3);
  assert.ok(h.includes('nf-chart-line nf-chart-s1'));
  assert.ok(h.includes('nf-chart-line nf-chart-s2'));
  assert.ok(h.includes('nf-chart-line nf-chart-s3'));
  assert.equal((h.match(/class="nf-chart-dot /g) || []).length, 12);
  assert.equal((h.match(/<div class="nf-chart-dot /g) || []).length, 12, 'dots must be positioned divs (span loses left/top in sanitizer)');
  assert.equal((h.match(/<div class="nf-chart-vlabel /g) || []).length, 0, 'multi-series has no vlabel');
  assert.ok(!h.includes('nf-chart-dot-max'), 'max marker only applies to single series');
  assert.ok(!h.includes('nf-chart-vlabel'), 'multi-series must not crowd value labels');
  assert.equal((h.match(/class="nf-chart-legend-item"/g) || []).length, 3);
  assert.ok(h.includes('主会话') && h.includes('Bot') && h.includes('Ask'));
  assert.ok(h.includes('title="主会话 · 周三: 18"'));
  assert.ok(h.includes('title="Ask · 周一: 0"'));
  assert.ok(!/NaN|Infinity|undefined/.test(h));
  assert.ok(res.fallbackMarkdown.includes('| 类别 | 主会话 | Bot | Ask |'));
  assert.ok(res.fallbackMarkdown.includes('| 周三 | 18 | 14 | 6 |'));
});

test('negative and zero values: zero line, negative labels and 2-decimal formatting', () => {
  const spec = {
    type: 'chart',
    kind: 'bar',
    labels: ['一月', '二月', '三月', '四月'],
    values: [-1.8, 0, 3.25, -0.5],
    unit: '°C',
  };
  const res = renderUiCard(JSON.stringify(spec));
  assert.ok(res);
  const h = res.html;
  assert.ok(h.includes('nf-chart-zero'), 'mixed sign bars draw the zero baseline');
  assert.ok(h.includes('>-1.8°C<'));
  assert.ok(h.includes('>0°C<'));
  assert.ok(h.includes('>3.25°C<'));
  assert.ok(h.includes('>-0.5°C<'));
  assert.ok(!/NaN|Infinity/.test(h));
  assert.equal(
    res.fallbackMarkdown,
    '| 类别 | 值 |\n|---|---|\n| 一月 | -1.8°C |\n| 二月 | 0°C |\n| 三月 | 3.25°C |\n| 四月 | -0.5°C |'
  );
});

test('line negative values also get the zero line and compact M formatting at >= 1e6', () => {
  const spec = {
    type: 'chart',
    kind: 'line',
    labels: ['a', 'b', 'c'],
    values: [-2000000, 0, 1500000],
  };
  const res = renderUiCard(JSON.stringify(spec));
  assert.ok(res);
  const h = res.html;
  assert.ok(h.includes('nf-chart-zero'));
  assert.ok(h.includes('>-2M<'));
  assert.ok(h.includes('>1.5M<'));
  assert.ok(!/NaN|Infinity/.test(h));
  assert.ok(res.fallbackMarkdown.includes('| a | -2M |'));
});

test('all-zero and constant series stay finite (no NaN/Infinity)', () => {
  const zerosBar = renderUiCard(JSON.stringify({ type: 'chart', kind: 'bar', labels: ['a', 'b'], values: [0, 0] }));
  assert.ok(zerosBar);
  assert.ok(!/NaN|Infinity/.test(zerosBar.html));

  const flatLine = renderUiCard(JSON.stringify({ type: 'chart', kind: 'line', labels: ['a', 'b', 'c'], values: [5, 5, 5] }));
  assert.ok(flatLine);
  assert.ok(!/NaN|Infinity/.test(flatLine.html));
  assert.ok(flatLine.fallbackMarkdown.includes('| a | 5 |'));

  const flatZeroLine = renderUiCard(JSON.stringify({ type: 'chart', kind: 'line', labels: ['a', 'b'], values: [0, 0] }));
  assert.ok(flatZeroLine);
  assert.ok(!/NaN|Infinity/.test(flatZeroLine.html));
});

test('chart escapes title, labels, series labels and cap', () => {
  const spec = {
    type: 'chart',
    kind: 'bar',
    title: '<script>alert("x")</script>',
    labels: ['<b>甲</b>', '乙 "2"'],
    series: [{ label: 'A&B <i>', values: [1, 2] }],
    cap: "结论 'quoted'",
  };
  const res = renderUiCard(JSON.stringify(spec));
  assert.ok(res);
  const h = res.html;
  assert.ok(!h.includes('<script>'));
  assert.ok(!h.includes('<b>甲</b>'));
  assert.ok(!h.includes('<i>'));
  assert.ok(h.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(h.includes('&lt;b&gt;甲&lt;/b&gt;'));
  assert.ok(h.includes('A&amp;B &lt;i&gt;'));
  assert.ok(h.includes('乙 &quot;2&quot;'));
  assert.ok(h.includes('结论 &#39;quoted&#39;'));
  // fallback markdown keeps plain text (no HTML injection either)
  assert.ok(res.fallbackMarkdown.includes('<script>alert("x")</script>'));
});

test('chart rejects malformed or broken specs: render and fallback both return null', () => {
  const bad = [
    null,
    'not-json',
    { type: 'chart', labels: ['a'], values: [1] }, // missing kind
    { type: 'chart', kind: 'pie', labels: ['a'], values: [1] }, // invalid kind
    { type: 'chart', kind: 'bar', labels: [], values: [] }, // no labels
    { type: 'chart', kind: 'bar', labels: ['a', 'b'] }, // neither values nor series
    { type: 'chart', kind: 'bar', labels: ['a'], values: [1], series: [{ values: [1] }] }, // both
    { type: 'chart', kind: 'bar', labels: ['a', 'b'], values: [1] }, // length mismatch
    { type: 'chart', kind: 'bar', labels: ['a', 'b'], values: [1, '2'] }, // non-number
    { type: 'chart', kind: 'line', labels: ['a', 'b'], series: [] }, // empty series
    { type: 'chart', kind: 'line', labels: ['a', 'b'], series: [{ values: [1, 2, 3] }] }, // series length mismatch
    { type: 'chart', kind: 'line', labels: ['a'], series: [{ values: ['x'] }] },
    { type: 'chart', kind: 'bar', labels: [''], values: [1] }, // empty label
    // beyond the #5672 degrade bounds → code block again
    {
      type: 'chart',
      kind: 'bar',
      labels: Array.from({ length: 21 }, (_, i) => String(i + 1)),
      values: Array.from({ length: 21 }, (_, i) => i + 1),
    },
    {
      type: 'chart',
      kind: 'line',
      labels: ['a'],
      series: Array.from({ length: 7 }, (_, i) => ({ values: [1] })), // >6 series
    },
  ];
  for (const spec of bad) {
    const raw = typeof spec === 'string' ? spec : JSON.stringify(spec);
    assert.equal(renderUiCard(raw), null, `render should reject: ${raw}`);
    assert.equal(uicardToFallbackMarkdown(raw), null, `fallback should reject: ${raw}`);
  }
});

// #5672 degrade ladder: slightly over the display caps (9–20 labels, 4–6 series)
// downgrades to a readable table with an explicit note instead of raw JSON.
test('chart over display caps degrades to a table with an explicit note', () => {
  const nine = renderUiCard(
    JSON.stringify({
      type: 'chart',
      kind: 'bar',
      labels: Array.from({ length: 9 }, (_, i) => String(i + 1)),
      values: Array.from({ length: 9 }, (_, i) => i + 1),
    })
  );
  assert.ok(nine && nine.degraded, '9 labels degrade instead of raw code block');
  assert.match(nine.html, /nf-uicard-degraded-table/);
  assert.match(nine.html, /卡片降级显示：类目 9 个 &gt; 8 个上限，已改为表格/);
  const four = renderUiCard(
    JSON.stringify({
      type: 'chart',
      kind: 'line',
      labels: ['a', 'b'],
      series: [1, 2, 3, 4].map((i) => ({ label: `S${i}`, values: [i, i] })),
    })
  );
  assert.ok(four && four.degraded, '4 series degrade instead of raw code block');
  assert.match(four.html, /卡片降级显示：系列 4 个 &gt; 3 个上限，已改为表格/);
  // strict public text-channel fallback stays over-limit-rejecting
  assert.equal(uicardToFallbackMarkdown(nine), null);
});

test('chart accepts boundary limits: 8 labels and 3 series', () => {
  const labels = ['1', '2', '3', '4', '5', '6', '7', '8'];
  assert.deepEqual(UICARD_CHART_LIMITS, { maxPoints: 8, maxSeries: 3 });
  const res = renderUiCard(
    JSON.stringify({
      type: 'chart',
      kind: 'line',
      labels,
      series: [
        { label: 'S1', values: labels.map((_, i) => i + 1) },
        { label: 'S2', values: labels.map((_, i) => i + 2) },
        { label: 'S3', values: labels.map((_, i) => i + 3) },
      ],
    })
  );
  assert.ok(res);
  assert.equal((res.html.match(/<polyline /g) || []).length, 3);
  assert.equal((res.html.match(/class="nf-chart-xlabel"/g) || []).length, 8);
  assert.equal((res.html.match(/class="nf-chart-legend-item"/g) || []).length, 3);
  assert.ok(!res.html.includes('NaN'));
  // fallback table has header + 8 rows
  const rows = res.fallbackMarkdown.split('\n');
  assert.equal(rows.length, 10);
  assert.equal(rows[0], '| 类别 | S1 | S2 | S3 |');
});

test('prompt schema sync: chart rules and limits appear in the prompt sources', () => {
  const ps = read('src/main/scala/nebflow/agent/PromptSections.scala');
  // #5210 把 uicard 图表段按九场景重写：schema 头与档位措辞随迁（限值 8 类 / 3 系不变）。
  // #5672 degrade ladder: 卡内限值 8/3 不变，9–20 类 / 4–6 系降级为表格进档。
  assert.ok(ps.includes('`chart` = `{"kind":"bar"|"line","labels":[...]'));
  assert.ok(ps.includes('labels 1–8 categories'));
  assert.ok(ps.includes('series 1–3'));
  assert.ok(ps.includes('values: [numbers]`'));
  assert.ok(ps.includes('chart 9–20 labels / 4–6 series'));
  assert.ok(ps.includes('流程/层级/对比/指标/数据图表'));

  const ask = read('src/main/scala/nebflow/core/ask/AskContextAssembler.scala');
  assert.ok(ask.includes('`uicard`（含 `chart` 柱状/折线图）'));
  const gitviz = read('src/main/scala/nebflow/core/ask/AskGitVizPrompt.scala');
  assert.ok(gitviz.includes('`uicard`（含 `chart` 柱状/折线图）'));

  // limits text mirrors the exported JS constants (display caps unchanged 8/3;
  // degrade bounds 9–20 / 4–6 per #5672)
  assert.ok(ps.includes(`chart 9–20 labels / 4–6 series`));
});
