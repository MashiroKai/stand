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
 * 对齐秒针定时器：把 tick 对齐到 anchor 的整秒边界（秒表连续走字、不漂移），
 * 隐藏/失焦时停排帧，恢复可见时由调用方 resume()（补一拍 → 再对齐回整秒）。
 * 与 createCounterScheduler 同族：依赖全部可注入，node --test 用假时钟驱动。
 *
 * @param {{
 *   anchor: () => number,
 *   tick: () => void,
 *   isPaused?: () => boolean,
 *   setTimeout?: (cb: () => void, ms: number) => any,
 *   clearTimeout?: (id: any) => void,
 * }} deps
 */
export function createSecondTicker(deps) {
  const anchor = deps.anchor;
  const tick = deps.tick;
  const isPaused = deps.isPaused || (() => false);
  const setT = deps.setTimeout || ((cb, ms) => setTimeout(cb, ms));
  const clearT = deps.clearTimeout || ((id) => clearTimeout(id));

  let timer = null;
  let disposed = false;

  const schedule = () => {
    if (disposed || timer !== null) return;
    if (isPaused()) return;
    const a = anchor();
    const now = Date.now();
    const base = Number.isFinite(a) && a > 0 ? a : now;
    const mod = ((now - base) % 1000 + 1000) % 1000;
    // +10ms 越过整秒边界再读，避免定时器提前 1-2ms 触发时读到旧秒。
    const delay = Math.max(16, 1000 - mod + 10);
    timer = setT(run, delay);
  };

  const run = () => {
    timer = null;
    if (disposed) return;
    if (isPaused()) return;
    tick();
    schedule();
  };

  return {
    /** 启动（已在跑则无操作）。调用方通常先手动 tick 一拍再 start。 */
    start() {
      if (disposed) return;
      schedule();
    },
    /** 可见性恢复：重新对齐到下一条整秒边界。 */
    resume() {
      if (disposed) return;
      schedule();
    },
    /** 停止并清掉定时器（不可再用；需要新周期请重建）。 */
    stop() {
      disposed = true;
      if (timer !== null) { clearT(timer); timer = null; }
    },
    /** 是否已排下一拍（测试探针）。 */
    active() {
      return timer !== null;
    },
  };
}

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
