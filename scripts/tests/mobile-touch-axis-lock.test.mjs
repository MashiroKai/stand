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
