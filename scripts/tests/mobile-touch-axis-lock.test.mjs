#!/usr/bin/env node
// mobile-touch-axis-lock.test.mjs — 触屏横滑轴锁的轻点容差（作者 2026-12-13 12:33
// 裁定转修，`#4669` 批⑤残余：「手机点了没反应、再点一次就好」）。
//
// 契约（改前的 6px 死区把这些全判成横滑 ⇒ 行跟手位移 + 收尾吞点击）：
//   ① 触屏 6–9px 横向漂移的**轻点**不落任何轴锁（null）——不 preventDefault、不位移；
//   ② 系统惯例死区（10 CSS px）以上、横向明确占优 ⇒ 锁横向（真实横滑面完整保留）；
//   ③ 纵向占优 ⇒ 锁纵向（正常上下浏览顺滑，与改前同尺）；
//   ④ 鼠标旁路口径不变（24px / 2×）——批⑤对鼠标的裁定不受本批影响。

import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  resolveHorizontalPriorityAxis,
  createSwipeAxisLock,
  HORIZONTAL_LOCK_PX,
  VERTICAL_LOCK_PX,
  MOUSE_HORIZONTAL_LOCK_PX,
} = await import('../../src/main/resources/web/js/gesture/axisLock.js');

test('① tap drift 6–9px on touch locks NO axis (the click must survive)', () => {
  assert.ok(HORIZONTAL_LOCK_PX >= 10, `touch dead zone must be the system tap slop (~10 CSS px), got ${HORIZONTAL_LOCK_PX}`);
  const drifts = [
    [6, 0], [-6, 0], [7, 1], [-7, -2], [8, 2], [-8, 3], [9, 1], [-9, -3],
    [8, 0], [9, 4],
  ];
  for (const [dx, dy] of drifts) {
    assert.equal(
      resolveHorizontalPriorityAxis(dx, dy),
      null,
      `touch tap drift dx=${dx} dy=${dy} must not lock an axis`
    );
  }
});

test('② real horizontal swipe still locks horizontal (feature preserved)', () => {
  assert.equal(resolveHorizontalPriorityAxis(-12, 1), 'x', 'just past the dead zone, clearly horizontal');
  assert.equal(resolveHorizontalPriorityAxis(-120, 0), 'x', 'straight left swipe');
  assert.equal(resolveHorizontalPriorityAxis(-130, 110), 'x', 'diagonal swipe keeps horizontal priority');
  assert.equal(resolveHorizontalPriorityAxis(120, 95), 'x', 'edge back-swipe keeps horizontal priority');
});

test('③ vertical-dominant and pure vertical gestures still lock vertical', () => {
  assert.equal(resolveHorizontalPriorityAxis(3, -300), 'y', 'pure vertical scroll');
  assert.equal(resolveHorizontalPriorityAxis(2, 12), 'y', `vertical dead zone ${VERTICAL_LOCK_PX}px unchanged`);
  assert.equal(resolveHorizontalPriorityAxis(10, 40), 'y', 'vertical dominant even past the horizontal dead zone');
});

test('④ mouse bypass口径 unchanged (24px dead zone, 2x ratio)', () => {
  assert.equal(MOUSE_HORIZONTAL_LOCK_PX, 24);
  assert.equal(resolveHorizontalPriorityAxis(10, 1, { pointerType: 'mouse' }), null, 'mouse jitter below 24px never locks');
  assert.equal(resolveHorizontalPriorityAxis(5, 60, { pointerType: 'mouse' }), 'y', 'mouse vertical scroll unchanged');
  assert.equal(resolveHorizontalPriorityAxis(-30, 5, { pointerType: 'mouse' }), 'x', 'real mouse drag still swipes');
});

test('⑤ #5433 vertical-dominant diagonal locks y (old 0.75 ratio wrongly gave x)', () => {
  // (100,120): 旧 ratio=0.75 时 100 >= 120*0.75=90 ⇒ 误判 x；新规严格主导 ⇒ y。
  assert.equal(resolveHorizontalPriorityAxis(100, 120), 'y', 'vertical-dominant diagonal must lock y');
  assert.equal(resolveHorizontalPriorityAxis(120, 119), 'x', 'strictly horizontal-dominant still locks x');
});

test('⑥ #5433 createSwipeAxisLock: vertical start + any horizontal drift NEVER becomes x', () => {
  const lock = createSwipeAxisLock();
  // 起手竖向（±30° 内：|dx|/|dy| ≈ 0.577 以下），随后横漂到 −130。
  const path = [[2, 8], [4, 12], [10, 16], [-30, 12], [-70, 10], [-130, 8]];
  const axes = path.map(([dx, dy]) => lock.decide(dx, dy));
  assert.equal(lock.startDir, 'y');
  assert.ok(axes.every((a) => a === null || a === 'y'), `vertical-start path produced non-y axis: ${JSON.stringify(axes)}`);
  assert.equal(lock.decide(-300, 5), 'y', 'locked y is permanent for the rest of the gesture');
});

test('⑦ #5433 createSwipeAxisLock: 30°-from-vertical start (tan30≈0.577) locks y', () => {
  const within = createSwipeAxisLock();
  // 偏离竖直 30°：dx = dy * tan30 ≈ 0.577*dy ⇒ dx < dy，一律 y。
  const axes = [[3, 5], [6, 10], [12, 20], [60, 104], [160, 180]].map(([dx, dy]) => within.decide(dx, dy));
  assert.equal(within.startDir, 'y');
  assert.ok(axes.every((a) => a === null || a === 'y'), `30°-start must stay y: ${JSON.stringify(axes)}`);
});

test('⑧ #5433 createSwipeAxisLock: horizontal start must be horizontal-dominant AND pass min displacement', () => {
  const lock = createSwipeAxisLock();
  assert.equal(lock.decide(4, 1), null, 'start sampled x, but 4px < 10px minimum → no lock yet');
  assert.equal(lock.decide(9, 1), null, 'still below min displacement');
  assert.equal(lock.decide(10, 1), 'x', 'horizontal-dominant + ≥10px → locks x');
  assert.equal(lock.decide(-20, 40), 'x', 'locked x stays x within the same gesture');

  const earlyV = createSwipeAxisLock();
  assert.equal(earlyV.decide(5, 4), null, 'start sampled x at 5px (<10)');
  assert.equal(earlyV.decide(6, 13), 'y', 'vertical takes over before horizontal minimum → y');

  const equal = createSwipeAxisLock();
  // 4/4 = 45°（偏离竖直 >30° 但非横向主导）：采样归 y，永不认横。
  assert.equal(equal.decide(4, 4), null);
  const eqAxes = [[10, 10], [50, 50], [130, 40]].map(([dx, dy]) => equal.decide(dx, dy));
  assert.equal(equal.startDir, 'y');
  assert.ok(eqAxes.every((a) => a === 'y'), `equal split must lock y: ${JSON.stringify(eqAxes)}`);
});
