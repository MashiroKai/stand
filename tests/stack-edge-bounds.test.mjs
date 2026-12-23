// stack-edge-bounds.test.mjs — 叠卡有边界切卡纯逻辑闸（#5825 图片滚动到底/到顶批）。
// 背景：作者令「我觉得还是要有到底和到顶这个设计」——媒体叠卡（popArtifacts
// buildMediaStack，AskUser 预览同源）改前 switchFront 用 (front+step+n)%n 首尾
// 回绕循环切卡；本批改 stackTarget 单源判定：越界 = blocked，不回绕。
// 覆盖：中间步进、到顶/到底 blocked、单卡双向 blocked、Home/End 相对 delta 恰落界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stackTarget } from '../src/main/resources/web/js/gesture/stackSwipe.js';

test('中间位置：±1 步进正常切换（不 blocked）', () => {
  assert.deepEqual(stackTarget(1, 1, 3), { index: 2, blocked: false });
  assert.deepEqual(stackTarget(1, -1, 3), { index: 0, blocked: false });
  assert.deepEqual(stackTarget(0, 1, 2), { index: 1, blocked: false });
});

test('到顶：第一张再往上（-1）= blocked，不回绕到末张', () => {
  const t = stackTarget(0, -1, 3);
  assert.equal(t.blocked, true, '第一张 -1 必须 blocked');
  assert.equal(t.index, -1, 'blocked 时索引无语义（负值，调用方不得使用）');
});

test('到底：最后一张再往下（+1）= blocked，不回绕到首张', () => {
  const t = stackTarget(2, 1, 3);
  assert.equal(t.blocked, true, '最后一张 +1 必须 blocked');
  assert.equal(t.index, 3, 'blocked 时索引越界（调用方不得使用）');
});

test('单卡：两个方向都 blocked（单图无切换语义，不出现任何切卡）', () => {
  assert.equal(stackTarget(0, 1, 1).blocked, true);
  assert.equal(stackTarget(0, -1, 1).blocked, true);
});

test('Home/End 键的相对 delta 恰落边界且不 blocked', () => {
  assert.deepEqual(stackTarget(2, -2, 3), { index: 0, blocked: false }, 'Home → 第一张');
  assert.deepEqual(stackTarget(0, 2, 3), { index: 2, blocked: false }, 'End → 最后一张');
  assert.deepEqual(stackTarget(1, -1, 1), { index: 0, blocked: false }, '单卡 Home 原地不动不 blocked');
});

test('大步长越界同样 blocked（触控板惯性连滑不穿透边界）', () => {
  assert.equal(stackTarget(2, 5, 3).blocked, true);
  assert.equal(stackTarget(0, -7, 3).blocked, true);
});
