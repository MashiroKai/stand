// live-counter-scheduler.test.mjs — chat/liveCounterScheduler.js 的行为钉：
//   ① 一帧一次：同帧多次 push 只落一次 apply（最新值胜出）；
//   ② 暂停：不可见期间 push 不排帧（零动画工作），恢复时**一次性对齐**到最新值；
//   ③ 无轮询：调度器自身不设任何定时器（只有 raf 队列）；
//   ④ dispose：丢弃未落地值并取消已排帧。
// 用假时钟（手排 raf 队列）驱动，零浏览器依赖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCounterScheduler, createSecondTicker } from '../src/main/resources/web/js/chat/liveCounterScheduler.js';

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

function fakeSecondClock(startNow) {
  let now = startNow;
  let seq = 0;
  /** @type {Map<number, {at:number, cb:()=>void}>} */
  const q = new Map();
  return {
    now: () => now,
    setTimeout: (cb, ms) => { const id = ++seq; q.set(id, { at: now + ms, cb }); return id; },
    clearTimeout: (id) => { q.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let nextId = null; let next = null;
        for (const [id, t] of q) if (t.at <= target && (!next || t.at < next.at)) { next = t; nextId = id; }
        if (!next) break;
        q.delete(nextId);
        now = next.at;
        next.cb();
      }
      now = target;
    },
    pending: () => q.size,
  };
}

test('createSecondTicker 对齐整秒边界（+10ms 越过边界），后续不漂移', () => {
  const clock = fakeSecondClock(0);
  const realNow = Date.now;
  Date.now = clock.now;
  try {
    let ticks = 0;
    const ticker = createSecondTicker({
      anchor: () => 1000,
      tick: () => { ticks++; },
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    });
    clock.advance(250); // now = 1250
    ticker.start();
    assert.equal(ticks, 0);
    assert.equal(clock.pending(), 1);
    clock.advance(759); // now = 2009 < 2010
    assert.equal(ticks, 0, '不提前触发');
    clock.advance(1); // now = 2010
    assert.equal(ticks, 1, '在整秒边界后 10ms 触发');
    clock.advance(999); // now = 3009
    assert.equal(ticks, 1);
    clock.advance(1); // now = 3010
    assert.equal(ticks, 2, '下一拍仍对齐整秒边界（间隔恒 1000ms）');
    ticker.stop();
  } finally {
    Date.now = realNow;
  }
});

test('createSecondTicker 暂停期不排拍、恢复后重新对齐', () => {
  const clock = fakeSecondClock(0);
  const realNow = Date.now;
  Date.now = clock.now;
  try {
    let paused = true;
    let ticks = 0;
    const ticker = createSecondTicker({
      anchor: () => 2000,
      isPaused: () => paused,
      tick: () => { ticks++; },
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    });
    clock.advance(1500); // now = 1500, anchor 2000 (boundary 3000)
    ticker.start();
    assert.equal(clock.pending(), 0, '暂停期不起拍');
    paused = false;
    clock.advance(400); // now = 1900
    ticker.resume();
    assert.equal(clock.pending(), 1);
    ticker.resume(); // 重复 resume 不叠定时器
    assert.equal(clock.pending(), 1);
    clock.advance(109); // now = 2009
    assert.equal(ticks, 0);
    clock.advance(1); // now = 2010（anchor=2000 对齐的整秒边界 +10ms）
    assert.equal(ticks, 1);
    clock.advance(1000); // now = 3010
    assert.equal(ticks, 2);
    paused = true;
    clock.advance(5000); // 暂停拍：到点不 tick、不再排下一拍
    assert.equal(ticks, 2, '暂停期间零 tick');
    assert.equal(clock.pending(), 0, '暂停后不再续拍');
    paused = false;
    ticker.resume();
    assert.equal(clock.pending(), 1, '恢复后重新排拍');
    ticker.stop();
    assert.equal(clock.pending(), 0, 'stop 清掉定时器');
  } finally {
    Date.now = realNow;
  }
});

test('createSecondTicker stop 后不可再用（start/resume 无效果）', () => {
  const clock = fakeSecondClock(0);
  const realNow = Date.now;
  Date.now = clock.now;
  try {
    let ticks = 0;
    const ticker = createSecondTicker({
      anchor: () => 0,
      tick: () => { ticks++; },
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    });
    ticker.start();
    assert.equal(ticker.active(), true);
    ticker.stop();
    assert.equal(ticker.active(), false);
    ticker.start();
    ticker.resume();
    assert.equal(clock.pending(), 0);
    clock.advance(5000);
    assert.equal(ticks, 0);
  } finally {
    Date.now = realNow;
  }
});
