// axisLock.js — 移动端横滑优先轴向判定（零依赖纯函数）
// 手机单手拇指横滑天然带有轻微斜向弧度：
//   - 系统惯例的点击容差之后，只要横向分量显著（|dx| >= |dy| * 0.75），立即锁定横向；
//   - 仅当纵向位移明确占优（|dy| >= 12 且 |dx| < |dy| * 0.75）才锁定纵向，保证正常上下浏览顺滑。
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
export const HORIZONTAL_PRIORITY_RATIO = 0.75;
/** 鼠标指针的横滑死区/比例（另一族判据：鼠标手抖位移与触摸指腹漂移不同族，
 *  两个口径各自独立，改一侧不影响另一侧）。 */
export const MOUSE_HORIZONTAL_LOCK_PX = 24;
export const MOUSE_HORIZONTAL_PRIORITY_RATIO = 2;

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
  if (ax >= horizontalPx && ax >= ay * horizontalRatio) return 'x';
  if (ay >= verticalPx && ax < ay * horizontalRatio) return 'y';
  return null;
}
