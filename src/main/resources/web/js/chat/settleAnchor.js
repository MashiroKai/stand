// chat/settleAnchor.js — 进场恢复阅读位置「武装窗」原语（消息页 · 2026-12-17）。
//
// 与 settleBottom.js 同一形态：进场同步写入只能赢第一拍，而手机层会话窗会被
// navController.watchChatModal re-parent 进页面体（节点迁移把 scrollTop 归零）、
// 首帧之后还有 markdown/图片补齐撑高。恢复阅读位置必须在「用户尚未表达滚动意图」
// 的时间片内逐帧收敛到「锚点消息顶边距视口顶边 = offset」，且用户一动手即拆窗。
//
// 与 settleBottom 的分工：前者收敛到真底部，本模块收敛到已存锚点；两者各自持有
// 独立 WeakMap，调用方在启动本窗之前先 cancelSettleBottom（禁两个窗口抢同一容器）。
// 零顶层副作用、零全局单例（同容器只留一枚窗口，重入 = 续期）。

/** 默认武装时长（ms），与 settleBottom.SETTLE_MS 同档。 */
export const SETTLE_MS = 1200;

/** 幂等阈值（px）：差值 ≤ 0.5 视为锚点已就位（亚像素/取整）。 */
const ALREADY_PX = 0.5;

/** region → 拆窗函数（同容器只留一枚窗口）。 */
const armed = new WeakMap();

/** 用户意图事件（document 捕获期；任一命中即拆窗）。 */
const INTENT_EVENTS = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'mousedown', 'keydown'];

/**
 * 撤掉 `region` 上还活着的锚点武装窗（窗已过期/从未武装 ⇒ 空操作）。
 * @param {Element | null} region
 */
export function cancelSettleAnchor(region) {
  const off = region && armed.get(region);
  if (off) off();
}

/**
 * 武装「锚点落位窗」：从现在起 `duration` 毫秒内，每帧把 `region.scrollTop` 收敛到
 * 使 `resolveAnchor()` 的顶边相对 `region` 顶边等于 `offset` 的位置。
 *
 * @param {HTMLElement | null} region 可滚动的消息区容器（`.fm-flow`）
 * @param {() => (HTMLElement | null)} resolveAnchor 返回当前锚点消息节点（可重查）
 * @param {number} offset 锚点顶边相对 region 视口顶边的目标像素偏移（可负 = 已滚过顶边）
 * @param {{duration?: number, onDone?: () => void}} [opts] `onDone` = 拆窗时回调一次（用户意图/超时/显式取消）
 * @returns {() => void} 拆窗函数（幂等）
 */
export function settleAnchor(region, resolveAnchor, offset, opts = {}) {
  if (!region) {
    if (opts.onDone) opts.onDone();
    return () => {};
  }
  const doc = region.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const dur = Number.isFinite(opts.duration) ? Math.max(0, Number(opts.duration)) : SETTLE_MS;
  cancelSettleAnchor(region); // 重入 = 续期

  let done = false;
  let raf = 0;
  let timer = 0;

  /** 一帧的收敛：只读几何 + 幂等写（已就位不写 ⇒ 不制造 scroll 事件）。 */
  const pin = () => {
    const anchor = resolveAnchor();
    if (!anchor || !anchor.isConnected) return;
    const r = region.getBoundingClientRect();
    if (r.height <= 0 || r.width <= 0) return; // 尚未布局（隐藏/未收编）⇒ 等下一帧
    const a = anchor.getBoundingClientRect();
    if (a.height <= 0) return;
    const delta = (a.top - r.top) - offset;
    if (Math.abs(delta) <= ALREADY_PX) return;
    const max = Math.max(0, region.scrollHeight - region.clientHeight);
    region.scrollTop = Math.max(0, Math.min(max, region.scrollTop + delta));
  };

  /** @type {() => void} */
  const off = () => {
    if (done) return;
    done = true;
    if (raf) cancelAnimationFrame(raf);
    if (timer) clearTimeout(timer);
    raf = 0;
    timer = 0;
    if (doc) for (const ev of INTENT_EVENTS) doc.removeEventListener(ev, off, true);
    if (armed.get(region) === off) armed.delete(region);
    if (opts.onDone) opts.onDone();
  };

  const frame = () => {
    raf = 0;
    if (done) return;
    pin();
    if (!done) raf = requestAnimationFrame(frame);
  };

  if (doc) for (const ev of INTENT_EVENTS) doc.addEventListener(ev, off, { capture: true, passive: true });
  armed.set(region, off);

  pin();
  raf = requestAnimationFrame(frame);
  timer = setTimeout(() => { if (done) return; pin(); off(); }, dur);
  return off;
}
