import test from 'node:test';
import assert from 'node:assert/strict';
import { NAMED_EXCEPTIONS, findException, createViolationRouter } from '../glass-runtime-exceptions.mjs';

const HEADER_ROOT = [{ sel: 'div#header', flags: ['backdropFilter=blur(24px) saturate(1.15)'], rect: [0, 0, 1280, 56] }];
const R2_HEADER_PILL = {
  scene: 'desktop-canvas', theme: 'dark',
  sel: 'div#header-actions-pill.header-actions-pill',
  detail: '祖先链上有 backdrop root 触发点', root: HEADER_ROOT,
};

function routeAll(events) {
  const violations = [];
  const { routeViolation, exceptionHits } = createViolationRouter(NAMED_EXCEPTIONS, (rule, v) => violations.push({ rule, ...v }));
  for (const [rule, v] of events) routeViolation(rule, v);
  return { violations, exceptionHits };
}

test('例外登记逐条带选择器/场景/裁定日期与原文，且只登记这一条 R2 例外', () => {
  assert.equal(NAMED_EXCEPTIONS.length, 1);
  const ex = NAMED_EXCEPTIONS[0];
  assert.equal(ex.id, 'header-actions-pill-under-header-backdrop-root');
  assert.deepEqual(ex.rules, ['R2']);
  assert.deepEqual(ex.scenes, ['desktop-canvas']);
  assert.equal(ex.sel, 'div#header-actions-pill.header-actions-pill');
  assert.equal(ex.rootSel, 'div#header');
  assert.equal(ex.rootFlag, 'backdropFilter=blur(24px) saturate(1.15)');
  assert.match(ex.reason, /2026-12-19 10:58/);
  assert.match(ex.reason, /右侧按钮可以是毛玻璃底没问题 不是整个顶栏都毛玻璃底啊 我们现状不是挺好的吗/);
});

test('例外选择器命中后不再报 R2（dark/light 两场景各计一次命中）', () => {
  const { violations, exceptionHits } = routeAll([
    ['R2', R2_HEADER_PILL],
    ['R2', { ...R2_HEADER_PILL, theme: 'light' }],
  ]);
  assert.equal(violations.length, 0);
  assert.equal(exceptionHits.get('header-actions-pill-under-header-backdrop-root'), 2);
});

test('负控：换一个选择器、同样坐在 #header backdrop root 祖先下，仍报 R2', () => {
  const other = { ...R2_HEADER_PILL, sel: 'div#some-other-pill.some-other-pill' };
  const { violations, exceptionHits } = routeAll([['R2', other]]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, 'R2');
  assert.equal(violations[0].sel, 'div#some-other-pill.some-other-pill');
  assert.equal(exceptionHits.size, 0);
});

test('负控：例外只认 #header 这一祖先根因，换祖先/换场景/换规则仍判红', () => {
  const wrongRoot = { ...R2_HEADER_PILL, root: [{ sel: 'div#other-shell', flags: ['opacity=0.5'], rect: [0, 0, 400, 400] }] };
  const wrongScene = { ...R2_HEADER_PILL, scene: 'mobile-canvas' };
  const r1 = ['R1', R2_HEADER_PILL];
  const { violations, exceptionHits } = routeAll([
    ['R2', wrongRoot],
    ['R2', wrongScene],
    r1,
  ]);
  assert.equal(violations.length, 3);
  assert.deepEqual(violations.map((v) => v.rule), ['R2', 'R2', 'R1']);
  assert.equal(exceptionHits.size, 0);
});

test('findException 仅精确命中登记条目', () => {
  assert.ok(findException({ rule: 'R2', ...R2_HEADER_PILL }));
  assert.equal(findException({ rule: 'R2', ...R2_HEADER_PILL, scene: 'mobile-canvas' }), undefined);
  assert.equal(findException({ rule: 'R1', ...R2_HEADER_PILL }), undefined);
});
