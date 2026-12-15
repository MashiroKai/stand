// live-counter-scheduler.test.mjs — chat/liveCounterScheduler.js 的行为钉：
//   ① 一帧一次：同帧多次 push 只落一次 apply（最新值胜出）；
//   ② 暂停：不可见期间 push 不排帧（零动画工作），恢复时**一次性对齐**到最新值；
//   ③ 无轮询：调度器自身不设任何定时器（只有 raf 队列）；
//   ④ dispose：丢弃未落地值并取消已排帧。
// 用假时钟（手排 raf 队列）驱动，零浏览器依赖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCounterScheduler } from '../src/main/resources/web/js/chat/liveCounterScheduler.js';

function fakeRaf() {
  /** @type {Map<number, () => void>} */
  const queue = new Map();
  let seq = 0;
  return {
    raf: (cb) => { const id = ++seq; queue.set(id, cb); return id; },
    caf: (id) => { queue.delete(id); },
    /** run one frame (all callbacks queued up to now) */
    tick() {
      const cbs = [...queue.entries()];
      queue.clear();
      for (const [, cb] of cbs) cb();
      return cbs.length;
    },
    get pending() { return queue.size; },
  };
}

test('同帧多次 push 只落一次 apply，值取最新', () => {
  const clock = fakeRaf();
  const seen = [];
  const s = createCounterScheduler({ raf: clock.raf, caf: clock.caf, apply: (v) => seen.push(v) });
  s.push(1); s.push(2); s.push(3);
  assert.equal(clock.pending, 1, '一帧只排一次');
  clock.tick();
  assert.deepEqual(seen, [3]);
  assert.equal(s.stats().coalesced, 2, '被合并的两次 push 有账');
  assert.equal(s.stats().scheduled, false);
});

test('不可见期间零渲染，恢复可见一次性对齐', () => {
  const clock = fakeRaf();
  const seen = [];
  let hidden = false;
  const s = createCounterScheduler({ raf: clock.raf, caf: clock.caf, isPaused: () => hidden, apply: (v) => seen.push(v) });
  hidden = true;
  s.push({ tok: 10 });
  s.push({ tok: 20 });
  s.push({ tok: 30 });
  assert.equal(clock.pending, 0, '暂停期不排帧');
  assert.equal(seen.length, 0, '暂停期零 apply');
  hidden = false;
  s.resume();
  assert.equal(clock.pending, 1, '恢复只排一帧');
  clock.tick();
  assert.deepEqual(seen, [{ tok: 30 }], '只对齐到最新值，不补播中间态');
});

test('帧间隙转为不可见：本帧丢弃、恢复再对齐', () => {
  const clock = fakeRaf();
  const seen = [];
  let hidden = false;
  const s = createCounterScheduler({ raf: clock.raf, caf: clock.caf, isPaused: () => hidden, apply: (v) => seen.push(v) });
  s.push('a');
  hidden = true; // 排帧后、执行前变为不可见
  clock.tick();
  assert.equal(seen.length, 0);
  hidden = false;
  s.resume();
  clock.tick();
  assert.deepEqual(seen, ['a']);
});

test('dispose 丢弃未落地值并取消已排帧', () => {
  const clock = fakeRaf();
  const seen = [];
  const s = createCounterScheduler({ raf: clock.raf, caf: clock.caf, apply: (v) => seen.push(v) });
  s.push('x');
  s.dispose();
  assert.equal(clock.pending, 0, '已排帧被取消');
  clock.tick();
  assert.deepEqual(seen, []);
  assert.equal(s.stats().pending, false);
});

test('flush 立即落地（恢复可见的一次性对齐出口）', () => {
  const clock = fakeRaf();
  const seen = [];
  let hidden = false;
  const s = createCounterScheduler({ raf: clock.raf, caf: clock.caf, isPaused: () => hidden, apply: (v) => seen.push(v) });
  hidden = true;
  s.push(7);
  s.flush();
  assert.deepEqual(seen, [7]);
  assert.equal(clock.pending, 0);
});

test('调度器自身不设定时器（零轮询）', () => {
  const realSetInterval = globalThis.setInterval;
  let intervals = 0;
  globalThis.setInterval = (...args) => { intervals++; return realSetInterval(...args); };
  try {
    const clock = fakeRaf();
    const s = createCounterScheduler({ raf: clock.raf, caf: clock.caf, apply: () => {} });
    s.push(1); s.push(2); clock.tick(); s.resume(); s.dispose();
    assert.equal(intervals, 0);
  } finally {
    globalThis.setInterval = realSetInterval;
  }
});
