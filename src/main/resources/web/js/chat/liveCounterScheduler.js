// chat/liveCounterScheduler.js — 实时计数的**帧合并调度器**（delegate 窗口状态条批）
//
// 用途：把不断到达的计数事件（token 消耗 / diff 统计）合并成**每动画帧最多一次**
// 渲染，并在窗口不可见（页签隐藏 / 窗口失焦 / 面板关闭）时**完全不排帧**——恢复可见
// 时只按最新值对齐一次，不补播中间过程。
//
// 设计纪律：
//   · 不做轮询：本模块只有请求方 push 才排帧，零定时器。
//   · 读写分离：apply() 只负责**写**（DOM 文本/动画类），模块自身不读布局。
//   · 帧预算是硬的：同一帧内多次 push 只落一次 apply（最新值胜出）。
//   · 暂停语义可测：raf/caf/isPaused 全部注入，node --test 用假时钟驱动。
//
// 用法：
//   const s = createCounterScheduler({
//     raf: requestAnimationFrame, caf: cancelAnimationFrame,
//     isPaused: () => document.hidden || !panelOpen,
//     apply: (value) => render(value),
//   });
//   s.push({ tokens: 1200 });        // 任意频率
//   s.resume();                       // 可见性恢复：pending 值一次性对齐

/**
 * @template T
 * @param {{
 *   raf: (cb: () => void) => number,
 *   caf?: (id: number) => void,
 *   isPaused?: () => boolean,
 *   apply: (value: T) => void,
 * }} deps
 */
export function createCounterScheduler(deps) {
  const raf = deps.raf;
  const caf = deps.caf || (() => {});
  const isPaused = deps.isPaused || (() => false);
  const apply = deps.apply;

  /** @type {T|undefined} */
  let latest;
  let hasLatest = false;
  let frameId = 0;
  let applied = 0;
  let coalesced = 0;
  let pausedSkips = 0;
  let paused = false;
  let disposed = false;

  const run = () => {
    frameId = 0;
    if (disposed) return;
    if (isPaused()) {
      // 帧间隙里转为不可见：丢弃本帧，值留在 pending，恢复时对齐。
      paused = true;
      pausedSkips++;
      return;
    }
    if (!hasLatest) return;
    const value = /** @type {T} */ (latest);
    hasLatest = false;
    applied++;
    apply(value);
  };

  const schedule = () => {
    if (disposed || frameId) return;
    frameId = raf(run);
  };

  return {
    /** 提交最新值；同一帧内多次调用只保留最后一个。 */
    push(value) {
      if (disposed) return;
      if (hasLatest) coalesced++;
      latest = value;
      hasLatest = true;
      if (isPaused()) {
        paused = true;
        pausedSkips++;
        return;
      }
      paused = false;
      schedule();
    },
    /** 可见性恢复（含页面重新可见 / 面板重新打开 / 窗口重新聚焦）。 */
    resume() {
      if (disposed) return;
      paused = false;
      if (!hasLatest) return;
      if (isPaused()) return;
      schedule();
    },
    /** 立即落地最新值（不走帧）——只在「恢复可见必须一次性对齐」时由调用方用。 */
    flush() {
      if (disposed) return;
      if (!hasLatest) return;
      const value = /** @type {T} */ (latest);
      hasLatest = false;
      applied++;
      apply(value);
    },
    /** 丢弃未落地的值（面板关闭 / 视图销毁）。 */
    dispose() {
      disposed = true;
      if (frameId) { caf(frameId); frameId = 0; }
      hasLatest = false;
      latest = undefined;
    },
    /** 读数（测试与探针用；生产只读不写）。 */
    stats() {
      return { applied, coalesced, pausedSkips, paused, pending: hasLatest, scheduled: frameId !== 0 };
    },
  };
}
