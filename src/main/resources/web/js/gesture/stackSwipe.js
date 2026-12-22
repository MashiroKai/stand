// stackSwipe.js — 叠卡（Pop 媒体叠卡 & AskUser 选项叠卡）共用手势模块
// 统一承接：桌面端鼠标按住横向拖动、触屏单指横滑、一次性方向锁定（不抢纵向滚动）、
// 防原生图片拖拽与拖动中文字选择、松手回弹/到位（含 prefers-reduced-motion）、
// 触控板双指横滑（wheel）以及聚焦键盘方向键切换。

import { resolveHorizontalPriorityAxis } from './axisLock.js';

const DRAG_SWITCH_THRESHOLD_PX = 38;
const CLICK_SUPPRESS_THRESHOLD_PX = 8;
const SNAPBACK_DURATION_MS = 180;
const SNAPBACK_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const WHEEL_SWIPE_STEP_PX = 56;
const WHEEL_SWIPE_QUIET_MS = 160;
/** 到界侧拖动跟手阻尼（#5825「到底和到顶」作者令）：已到顶/到底还往那侧拖，
 *  跟手位移打折成橡皮筋手感。与灯箱画廊边界腿同值（lightbox.js 适应态边界
 *  拖 ×0.3）；只改手感不改判据——松手判步仍用未阻尼位移（阻尼不抬高门槛）。 */
const EDGE_DAMP = 0.3;

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 有边界切卡目标（#5825 作者令「我觉得还是要有到底和到顶这个设计」）：
 * `front + step` 越出 `[0, count)` 即 blocked——**不回绕**（改前
 * `(front + step + count) % count` 的首尾循环切卡废除）。纯函数：
 * popArtifacts.switchFront 与拖动阻尼/松手腿共用同一判定，node --test 直测
 * （tests/stack-edge-bounds.test.mjs）。
 * @param {number} front 当前前景索引
 * @param {number} step 步长（+1 下一张 / -1 上一张 / Home·End 的相对 delta）
 * @param {number} count 卡片总数
 * @returns {{index: number, blocked: boolean}} index = 目标索引（blocked 时不得使用）
 */
export function stackTarget(front, step, count) {
  const index = front + step;
  return { index, blocked: index < 0 || index >= count };
}

/**
 * 为叠卡视图绑定统一交互手势。
 * @param {object} opts
 * @param {HTMLElement} opts.view - `.pop-stack-view` 容器
 * @param {() => HTMLElement | undefined} opts.getFrontLayer - 获取当前前景卡层
 * @param {() => number} opts.getFrontIndex - 获取当前前景卡索引
 * @param {() => number} opts.getLayerCount - 获取总卡片数
 * @param {() => boolean} opts.isSwitching - 是否正在播放切卡动画
 * @param {() => boolean} opts.isMotionEnabled - 宿主窗口是否允许动效
 * @param {() => boolean} [opts.isDisabled] - 是否禁用滑动（保留只读/禁滑钩子）
 * @param {(step: number) => void} opts.switchFront - 切换前景卡（+1 / -1 / delta）
 * @param {(step: number) => boolean} [opts.isEdgeAt] - 该步是否越界（到顶/到底）：
 *   越界侧拖动跟手改阻尼（EDGE_DAMP），松手不再切卡只回弹（#5825 有边界设计）
 * @param {(step: number) => void} [opts.onEdgeBlocked] - 越界松手回调（宿主闪边界
 *   状态；视觉回弹由本模块 snapBack 承担，宿主不要再叠一段 transform 动画）
 * @param {() => void} opts.onOpenCurrent - 打开当前前景卡
 * @param {{ suppressClick: boolean }} opts.state - 共享点击抑制状态
 */
export function attachStackSwipe({
  view,
  getFrontLayer,
  getFrontIndex,
  getLayerCount,
  isSwitching,
  isMotionEnabled,
  isDisabled = () => false,
  switchFront,
  onOpenCurrent,
  state,
  isEdgeAt = null,
  onEdgeBlocked = null,
}) {
  if (!view) return () => {};

  let sx = null;
  let sy = null;
  let dx = 0;
  let dy = 0;
  /** @type {null | 'x' | 'y'} */
  let axis = null;
  let pointerId = null;
  let captured = false;
  let suppressTimer = 0;

  let swipeAcc = 0;
  let swipeArmed = true;
  let swipeQuietTimer = 0;

  const lockStackAxis = (curDx, curDy, pid) => {
    if (axis !== null) return axis;
    const resolved = resolveHorizontalPriorityAxis(curDx, curDy);
    if (!resolved) return null;
    axis = resolved;
    if (axis === 'x') {
      view.classList.add('dragging');
      document.body.classList.add('nf-stack-dragging');
      const frontLayer = getFrontLayer();
      if (frontLayer && !isSwitching()) frontLayer.style.willChange = 'transform';
      if (pid !== null && pid !== undefined && !captured) {
        captured = true;
        try { view.setPointerCapture(pid); } catch { /* detached */ }
      }
    }
    return axis;
  };

  const armSuppressClick = () => {
    state.suppressClick = true;
    if (suppressTimer) clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => {
      suppressTimer = 0;
      state.suppressClick = false;
    }, 60);
  };

  const clearDragChrome = () => {
    view.classList.remove('dragging');
    document.body.classList.remove('nf-stack-dragging');
  };

  const snapBack = (layer) => {
    if (!layer) return;
    const from = layer.style.transform;
    layer.style.transform = '';
    layer.style.willChange = '';
    if (!from || prefersReducedMotion() || !isMotionEnabled()) return;
    if (typeof layer.animate === 'function') {
      layer.animate(
        [{ transform: from }, { transform: 'translate3d(0,0,0) rotate(0deg) scale(1)' }],
        { duration: SNAPBACK_DURATION_MS, easing: SNAPBACK_EASING }
      );
    }
  };

  const onDragStart = (e) => {
    e.preventDefault();
  };

  const onPointerDown = (e) => {
    if (isDisabled()) return;
    const control = e.target instanceof Element ? e.target.closest('button') : null;
    if (control && view.contains(control)) return;
    // 手机层左右边缘保留给系统/面板返回手势
    if (document.body.classList.contains('mobile-layer')
        && (e.clientX <= 20 || e.clientX >= window.innerWidth - 20)) return;
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    sx = e.clientX;
    sy = e.clientY;
    dx = 0;
    dy = 0;
    axis = null;
    pointerId = e.pointerId;
    captured = false;
  };

  const onTouchMove = (e) => {
    if (sx === null) return;
    if (e.touches && e.touches.length > 1) return;
    if (axis === 'y') return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    if (axis === null) {
      const resolved = lockStackAxis(t.clientX - sx, t.clientY - sy, null);
      if (resolved !== 'x') return;
    }
    if (axis === 'x' && e.cancelable) e.preventDefault();
  };

  const onPointerMove = (e) => {
    if (sx === null || e.pointerId !== pointerId) return;
    dx = e.clientX - sx;
    dy = e.clientY - sy;

    if (axis === null) {
      const resolved = lockStackAxis(dx, dy, e.pointerId);
      if (!resolved || resolved === 'y') return;
    }

    if (axis !== 'x') return;
    if (!captured) {
      captured = true;
      try { view.setPointerCapture(e.pointerId); } catch { /* detached */ }
    }
    const frontLayer = getFrontLayer();
    if (frontLayer && !isSwitching()) {
      // 越界侧跟手阻尼（#5825）：已到顶/到底还往那侧拖 = 橡皮筋手感（位移打折，
      // 旋转同源同折）；松手判步仍用未阻尼 dx（见 EDGE_DAMP 注）。
      const fx = isEdgeAt && isEdgeAt(dx < 0 ? 1 : -1) ? dx * EDGE_DAMP : dx;
      frontLayer.style.transform = `translate3d(${fx * 0.65}px,0,0) rotate(${fx * 0.04}deg) scale(.98)`;
    }
  };

  const onPointerFinish = (e) => {
    if (sx === null || (pointerId !== null && e.pointerId !== pointerId)) return;
    const lockedAxis = axis;
    const finalDx = dx;
    const finalDist = Math.hypot(dx, dy);

    clearDragChrome();
    if (lockedAxis === 'x' && captured) {
      try {
        if (view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
          view.releasePointerCapture(e.pointerId);
        }
      } catch { /* detached */ }
    }
    captured = false;

    const step = lockedAxis === 'x'
      && e.type !== 'pointercancel'
      && Math.abs(finalDx) > DRAG_SWITCH_THRESHOLD_PX
      ? (finalDx < 0 ? 1 : -1)
      : 0;

    if (step) {
      if (isEdgeAt && isEdgeAt(step)) {
        // 有边界（#5825）：到顶/到底再滑**不切卡**——宿主闪边界状态，卡从阻尼位
        // 弹回（snapBack；宿主侧不再叠动画，避免两段 transform 打架）。合成 click
        // 照样要吞，否则越界一滑会被当成点按误开当前卡。
        if (onEdgeBlocked) onEdgeBlocked(step);
        snapBack(getFrontLayer());
        armSuppressClick();
      } else {
        switchFront(step);
      }
    } else if (!isSwitching() && lockedAxis === 'x') {
      snapBack(getFrontLayer());
    }

    if (!step && (lockedAxis === 'x' || finalDist > CLICK_SUPPRESS_THRESHOLD_PX)) {
      armSuppressClick();
    }

    sx = null;
    sy = null;
    dx = 0;
    dy = 0;
    axis = null;
    pointerId = null;
  };

  const swipeRearm = () => {
    swipeQuietTimer = 0;
    swipeArmed = true;
    swipeAcc = 0;
  };

  const onWheel = (e) => {
    if (isDisabled() || sx !== null) return;
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 100 : 1;
    const wx = e.deltaX * k;
    const wy = e.deltaY * k;
    const d = Math.abs(wx) >= Math.abs(wy) ? wx : (e.shiftKey ? wy : 0);
    if (!d) { swipeAcc = 0; return; }
    e.preventDefault();
    if (swipeQuietTimer) { clearTimeout(swipeQuietTimer); swipeQuietTimer = 0; }
    if (!swipeArmed) {
      swipeQuietTimer = setTimeout(swipeRearm, WHEEL_SWIPE_QUIET_MS);
      return;
    }
    swipeAcc += d;
    if (Math.abs(swipeAcc) >= WHEEL_SWIPE_STEP_PX) {
      switchFront(swipeAcc > 0 ? 1 : -1);
      swipeArmed = false;
    }
    swipeQuietTimer = setTimeout(swipeRearm, WHEEL_SWIPE_QUIET_MS);
  };

  const onKeyDown = (e) => {
    if (e.target !== view) return;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      e.stopPropagation();
      if (!state.suppressClick) onOpenCurrent();
      return;
    }
    if (isDisabled()) return;
    const n = getLayerCount();
    const front = getFrontIndex();
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') switchFront(1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') switchFront(-1);
    else if (e.key === 'Home') switchFront(-front);
    else if (e.key === 'End') switchFront(n - 1 - front);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  view.tabIndex = 0;
  view.addEventListener('dragstart', onDragStart);
  view.addEventListener('pointerdown', onPointerDown);
  view.addEventListener('touchmove', onTouchMove, { passive: false });
  view.addEventListener('pointermove', onPointerMove);
  view.addEventListener('pointerup', onPointerFinish);
  view.addEventListener('pointercancel', onPointerFinish);
  view.addEventListener('wheel', onWheel, { passive: false });
  view.addEventListener('keydown', onKeyDown);

  return () => {
    clearDragChrome();
    if (suppressTimer) { clearTimeout(suppressTimer); suppressTimer = 0; }
    if (swipeQuietTimer) { clearTimeout(swipeQuietTimer); swipeQuietTimer = 0; }
    view.removeEventListener('dragstart', onDragStart);
    view.removeEventListener('pointerdown', onPointerDown);
    view.removeEventListener('touchmove', onTouchMove);
    view.removeEventListener('pointermove', onPointerMove);
    view.removeEventListener('pointerup', onPointerFinish);
    view.removeEventListener('pointercancel', onPointerFinish);
    view.removeEventListener('wheel', onWheel);
    view.removeEventListener('keydown', onKeyDown);
  };
}
