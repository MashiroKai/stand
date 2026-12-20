// axisLock.js — 移动端横滑优先轴向判定（零依赖纯函数 + 一次性起手方向锁）
// 手机单手拇指横滑天然带有轻微斜向弧度：
//   - 系统惯例的点击容差之后，横向位移**明确占优**（|dx| > |dy|）才锁横向；
//   - 纵向占优（|dy| >= |dx|）锁纵向，保证正常上下浏览顺滑。
//
// #5433（作者 2026-12-19 01:54 报障「canvas 上下滑动优先级高于左右，现在经常
// 误触」）：canvas 页面上下滑动的优先级高于左右手势：
//   · 以竖向为主起手的滑动（起手方向偏离竖直不超过约 30° 当然落在竖向主导内），
//     后续手指怎么横向漂移都不得触发左右手势（切标签、翻页、侧滑一律算）；
//   · 左右手势必须**起手就是横向为主**并达到最小位移才认。
// 因此横向/竖向判据从旧的 0.75 横向优先比收紧为严格主导轴（1.0），并新增
// `createSwipeAxisLock` 状态机：在位移达到 samplePx 时采样起手方向，一旦起手
// 为竖向就永远返回 'y'，后续再大的横向漂移也不会翻成 'x'。
//
// 触屏死区 = 系统惯例的点击容差（作者 2026-12-13 12:33 裁定转修，`#4669` 批⑤残余）：
// 原 6px 远小于 Android ViewConfiguration 的 8dp / iOS 手势起点的 ~10pt —— 手指**轻点**
// 自己的自然漂移（6–9px）就被判成横滑，行跟手位移并在收尾吞掉这次点击，手机上的
// 「点了没反应、再点一次就好」。死区放宽到 10 CSS px 后，轻点在判轴这一步就不落锁，
// 行不动、点击照常进会话；真实横滑（位移远超死区）判据不变。
// 第二道防线在行实现侧（`convSwipeActions.shouldSuppressRowClick`）：即使锁了横滑，
// 只有**行真的位移露出操作面**才吞收尾那次点击。
//
// 鼠标旁路（作者 2026-12-12 批 ⑤：会话行横滑轴锁误伤鼠标点击）：鼠标点击的手抖
// 位移是另一族（无触摸硬件抖动，纯手感偏差），指针类型 = mouse 时改用 24px 死区 +
// 2 倍横竖比（= 只有**明显**的横向拖动才算滑），点击一律不吞。

// 手机左缘返回热区与滑动行左缘忽略阈值共用本文件的常量来源（作者 2026-12-19
// 录音列表手势 A 批：先对齐来源，不改现有手机左缘返回行为）。
//   · EDGE_BACK_HOTSPOT_PX（40px）由 `mobileEdgeSwipeBack.js` 消费；
//   · SWIPE_ROW_EDGE_IGNORE_PX（24px）由 `components/swipeActions.js` 消费。
// 两者存在 24–40px 的重叠带：clientX <= 24 时滑动行不接管手势（留给左缘返回），
// 24 < clientX <= 40 时两边都会看到 pointerdown —— 这是现状行为，本批只对齐常量
// 来源并补回归用例，不改左缘返回与滑动行的判定阈值。
export const EDGE_BACK_HOTSPOT_PX = 40;
export const SWIPE_ROW_EDGE_IGNORE_PX = 24;

export const HORIZONTAL_LOCK_PX = 10;
export const VERTICAL_LOCK_PX = 12;
/** #5433：横向须严格主导（|dx| > |dy|）；旧 0.75 会把手感竖向的斜拖判成横滑。 */
export const HORIZONTAL_PRIORITY_RATIO = 1;
/** 鼠标指针的横滑死区/比例（另一族判据：鼠标手抖位移与触摸指腹漂移不同族，
 *  两个口径各自独立，改一侧不影响另一侧）。 */
export const MOUSE_HORIZONTAL_LOCK_PX = 24;
export const MOUSE_HORIZONTAL_PRIORITY_RATIO = 2;
/** 起手方向采样阈值：位移一过此值即定下本次手势的起手轴（之后不再改写）。 */
export const SWIPE_START_SAMPLE_PX = 4;
/** 验收口径里的「偏离竖直约 30°」（tan30° ≈ 0.577 < 1）：竖向主导一律按 'y'。 */
export const VERTICAL_START_MAX_DEG = 30;

/**
 * @param {number} dx
 * @param {number} dy
 * @param {{ horizontalPx?: number, verticalPx?: number, horizontalRatio?: number,
 *   pointerType?: string }} [opts] `pointerType === 'mouse'` ⇒ 鼠标旁路口径
 * @returns {'x' | 'y' | null}
 */
export function resolveHorizontalPriorityAxis(dx, dy, opts = {}) {
  const mouse = opts.pointerType === 'mouse';
  const horizontalPx = opts.horizontalPx ?? (mouse ? MOUSE_HORIZONTAL_LOCK_PX : HORIZONTAL_LOCK_PX);
  const verticalPx = opts.verticalPx ?? VERTICAL_LOCK_PX;
  const horizontalRatio = opts.horizontalRatio ?? (mouse ? MOUSE_HORIZONTAL_PRIORITY_RATIO : HORIZONTAL_PRIORITY_RATIO);
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax >= horizontalPx && ax > ay * horizontalRatio) return 'x';
  if (ay >= verticalPx && ax <= ay * horizontalRatio) return 'y';
  return null;
}

/**
 * 一次性起手方向锁（canvas 手势共用）：
 *   · 位移首次达到 samplePx 时采样起手方向：|dx| > |dy| ⇒ 'x'，否则 ⇒ 'y'
 *     （偏离竖直 ≤30° 的竖向起手必然落入 'y'）；
 *   · 起手 'y' ⇒ 一旦达到死区即恒返回 'y'，后续任何横向漂移都不得翻成 'x'；
 *   · 起手 'x' ⇒ 仅当当前仍横向主导（|dx| > |dy|）且 |dx| 达到 horizontalPx 才认 'x'；
 *     若在达到横向最小位移前纵向已占优（|dy| >= verticalPx 且 |dy| >= |dx|）则归 'y'；
 *   · 锁定后本次手势生命周期内永不改写。
 * @param {{ horizontalPx?: number, verticalPx?: number, samplePx?: number }} [opts]
 */
export function createSwipeAxisLock(opts = {}) {
  const horizontalPx = opts.horizontalPx ?? HORIZONTAL_LOCK_PX;
  const verticalPx = opts.verticalPx ?? VERTICAL_LOCK_PX;
  const samplePx = opts.samplePx ?? SWIPE_START_SAMPLE_PX;
  /** @type {'x' | 'y' | null} */
  let axis = null;
  /** @type {'x' | 'y' | null} */
  let startDir = null;
  return {
    get axis() { return axis; },
    get startDir() { return startDir; },
    reset() { axis = null; startDir = null; },
    /**
     * @param {number} dx 相对起手点的横向位移
     * @param {number} dy 相对起手点的纵向位移
     * @returns {'x' | 'y' | null}
     */
    decide(dx, dy) {
      if (axis) return axis;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      const max = Math.max(ax, ay);
      if (max === 0) return null;
      if (!startDir && max >= samplePx) startDir = ax > ay ? 'x' : 'y';
      if (!startDir) return null;
      if (startDir === 'y') {
        if (ay >= verticalPx || ax >= horizontalPx) axis = 'y';
        return axis;
      }
      if (ax >= horizontalPx && ax > ay) {
        axis = 'x';
        return axis;
      }
      if (ay >= verticalPx && ax <= ay) {
        axis = 'y';
        return axis;
      }
      return null;
    },
  };
}
