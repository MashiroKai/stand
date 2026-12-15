// viewers/pointerZoom.js — cu-align-1（2026-12-14）· 触摸/指针捏合平移共享引擎
//
// 从 lightbox.js figure 手势核抽出（手机层纯手势批 2026-11-02 的管线），供
// cu-watch / browser takeover 等**只读直播查看器**复用。lightbox 本体暂不迁移
// （其 transform 原点数学不同，迁移属后续批——本引擎固定 origin 0 0 的
// translate+scale 形态，与 cu-watch 既有 zoomIn 管线同构）。
//
// 引擎持有 {scale, tx, ty} 单态，渲染经 onState 回调交还查看器落 CSS：
//   - 双指捏合：两指中点锚缩放 + 中点位移合成为平移（clamp min~max）
//   - 单指拖动：panWhen() 为真时平移（cu-watch：scale>1 才拦——scale=1 放行页面滚动）
//   - 双击：fitMode() 真 ⇒ onManualZoomRequested(z)（查看器进 manual 态 z 倍）；
//           假 ⇒ onFitRequested()（查看器回适应态）
//   - ctrl/cmd + 滚轮：锚点缩放（桌面腿；系数与 zoom.js 同源 1.0015）
//   - contentSize() 提供内容基准尺寸（未变换前）⇒ 平移边界 clamp（防内容甩出视口）
//
// touch-action = 'pan-y'（引擎管理）：浏览器不接双指捏合/横向平移（两指事件全量
// 进本管线，无 pointercancel 争抢），纵向页面滚动保留——scale=1 时单指不拦。
// 手机层控制条零 DOM 口径不受影响：缩放控制依旧全手势 + 既有胶囊钮（桌面腿）。

/**
 * 单态缩放/平移态（引擎唯一事实，emit/setState 两侧同形）。
 * @typedef {{scale: number, tx: number, ty: number}} PointerZoomState
 */

/**
 * 绑定指针手势引擎（纯装配，无 DOM 产出）。
 * @param {HTMLElement} el 手势宿主（transform 由 onState 侧落）
 * @param {{
 *   min?: number,
 *   max?: number,
 *   panWhen?: (state: PointerZoomState) => boolean,
 *   onState?: ((state: PointerZoomState) => void) | null,
 *   fitMode?: () => boolean,
 *   onManualZoomRequested?: ((zoom: number) => void) | null,
 *   onFitRequested?: (() => void) | null,
 *   doubleTapZoom?: number,
 *   contentSize?: (() => {w: number, h: number} | null) | null
 * }} [opts]
 */
export function bindPointerZoom(el, {
  min = 0.25,
  max = 5,
  panWhen = () => true,
  onState,
  fitMode = () => false,
  onManualZoomRequested,
  onFitRequested,
  doubleTapZoom = 2,
  contentSize = null,
} = {}) {
  const state = { scale: 1, tx: 0, ty: 0 };
  const pointers = new Map();
  let pinchBase = null;
  let lastTapTime = 0;
  let dragMoved = 0;

  el.style.touchAction = 'pan-y';

  const clampPan = () => {
    const size = contentSize && contentSize();
    if (!size || !size.w || !size.h) return;
    const r = el.getBoundingClientRect();
    const vw = r.width;
    const vh = r.height;
    const w = size.w * state.scale;
    const h = size.h * state.scale;
    // 内容至少保留 40px 在视口内（两端都不甩飞）；内容小于视口时居中不动。
    const marginX = Math.max(0, (vw - w) / 2);
    const marginY = Math.max(0, (vh - h) / 2);
    const minX = Math.min(marginX, vw - w - Math.min(40, w));
    const maxX = Math.max(maxXFor(vw, w), 0);
    function maxXFor(vw0, w0) { return Math.max(marginX, vw0 - w0 + Math.min(40, w0)); }
    const minY = Math.min(marginY, vh - h - Math.min(40, h));
    const maxY = Math.max(marginY, vh - h + Math.min(40, h));
    if (w <= vw) { state.tx = marginX; } else { state.tx = Math.min(maxX, Math.max(minX, state.tx)); }
    if (h <= vh) { state.ty = marginY; } else { state.ty = Math.min(maxY, Math.max(minY, state.ty)); }
  };

  const emit = () => { if (onState) onState({ ...state }); };

  const zoomAt = (nextRaw, cx, cy) => {
    const next = Math.min(max, Math.max(min, nextRaw));
    if (next === state.scale) return;
    const r = el.getBoundingClientRect();
    const px = (cx - r.left - state.tx) / state.scale;
    const py = (cy - r.top - state.ty) / state.scale;
    state.scale = next;
    state.tx = cx - r.left - px * next;
    state.ty = cy - r.top - py * next;
    clampPan();
    emit();
  };

  const pinch = () => {
    const list = [...pointers.values()];
    if (list.length < 2) return null;
    return {
      d: Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y),
      cx: (list[0].x + list[1].x) / 2,
      cy: (list[0].y + list[1].y) / 2,
    };
  };

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* 已释放 */ }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const p = pinch();
      pinchBase = { d: p.d, cx: p.cx, cy: p.cy, scale: state.scale };
      return;
    }
    if (pointers.size === 1) dragMoved = 0;
  };

  const onPointerMove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2 && pinchBase) {
      const now = pinch();
      if (!now || !now.d) return;
      zoomAt(pinchBase.scale * (now.d / (pinchBase.d || now.d)), now.cx, now.cy);
      // 中点位移合成为平移（锚缩放已含中点分量的一部分；残余位移直接平移）
      return;
    }
    if (!panWhen(state)) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    state.tx += dx;
    state.ty += dy;
    dragMoved += Math.abs(dx) + Math.abs(dy);
    clampPan();
    emit();
  };

  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchBase = null;
    if (pointers.size === 0) {
      // 双击判定（两发轻点；位移在 slop 内）——查看器决定 fit ⇄ manual 的落法。
      const now = Date.now();
      if (dragMoved <= 12 && now - lastTapTime < 320) {
        if (fitMode()) { if (onManualZoomRequested) onManualZoomRequested(doubleTapZoom); }
        else if (onFitRequested) onFitRequested();
        lastTapTime = 0;
      } else {
        lastTapTime = now;
      }
      dragMoved = 0;
    }
  };

  const onWheel = (e) => {
    if (!e.ctrlKey && !e.metaKey) return; // 普通滚轮 = 页面滚动，不劫持
    e.preventDefault();
    zoomAt(state.scale * Math.pow(1.0015, -e.deltaY), e.clientX, e.clientY);
  };

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerup', endPointer);
  el.addEventListener('pointercancel', endPointer);
  el.addEventListener('lostpointercapture', endPointer);
  el.addEventListener('wheel', onWheel, { passive: false });

  return {
    /** 外部驱动（胶囊钮/双击落法）：整体置态并渲染。 */
    setState(next) {
      if (!next) return;
      if (Number.isFinite(next.scale)) state.scale = Math.min(max, Math.max(min, next.scale));
      state.tx = Number.isFinite(next.tx) ? next.tx : 0;
      state.ty = Number.isFinite(next.ty) ? next.ty : 0;
      clampPan();
      emit();
    },
    /** 相对缩放（zoomIn 胶囊钮；锚在视口中心）。 */
    zoomBy(factor) {
      const r = el.getBoundingClientRect();
      zoomAt(state.scale * factor, r.left + r.width / 2, r.top + r.height / 2);
    },
    getState: () => ({ ...state }),
    destroy() {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', endPointer);
      el.removeEventListener('pointercancel', endPointer);
      el.removeEventListener('lostpointercapture', endPointer);
      el.removeEventListener('wheel', onWheel);
    },
  };
}
