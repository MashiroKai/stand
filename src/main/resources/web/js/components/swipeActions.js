// swipeActions.js — generic horizontal swipe-action row layer
// (pointer axis lock, thresholds, spring-back, rubber band, click suppression,
// global single-open / click-outside / scroll dismiss, inline two-step confirm,
// keyboard equivalence, desktop right-click menu, generic confirm modal).
//
// Conversation rows consume this through `convSwipeActions.js` (thin wrapper,
// keeping `enhanceConvRowSwipe` and all `.conv-swipe-*` DOM classes unchanged).

import { showPopupMenu } from '../contextMenu.js';
import { setHtmlTree } from '../dom.js';
import {
  resolveHorizontalPriorityAxis,
  SWIPE_ROW_EDGE_IGNORE_PX,
} from '../gesture/axisLock.js';

// ── Constants (re-exported by convSwipeActions.js) ────────────────────

/** 收尾吞点击的时长窗（WebKit/Blink 合成 click 的收尾延迟都在其内）。 */
export const SWIPE_CLICK_SUPPRESS_MS = 250;

/**
 * 「行真的位移、露出操作面」的下限（CSS px）。横滑判轴死区见
 * `gesture/axisLock.js`（触屏 10px）——本值刻意高于它：只锁定而**没位移多少**
 * 的轻点（10–15px 的指腹漂移）绝不吞点击，点击照常进会话；位移过本值 ⇒ 操作面
 * 已经露出来了，收尾那次合成 click 必须被吞（否则刚展开的横滑会被自己的点击
 * 立刻收起）。作者 2026-12-13 12:33 裁定（`#4669` 批⑤残余）。
 */
export const SWIPE_CLICK_SUPPRESS_PX = 16;

/**
 * 通用等宽操作栏（作者 2026-12-19 14:22 裁定：左滑操作栏 N 个等宽按钮横排，
 * 露出宽度随按钮数自适应并有上限）：每钮基准宽度 + 总露出宽度上限（CSS 变量同源）。
 * 会话行薄封装传 `equalWidth: false` 保持旧视觉不变。
 */
export const SWIPE_ACTION_BTN_WIDTH = 84;
export const SWIPE_ACTION_MAX_WIDTH = 260;

/**
 * 露出宽度硬上限（作者 2026-12-23 10:28 手机截图裁定：录音列表右滑操作区
 * 「越滑越宽」覆盖大半屏幕）：**margin 让位型行**（录音列表/桌面卡片，
 * `revealMode: 'margin'`）的露出宽度 = min(操作面自然宽, 行宽 × 本比例)，且
 * 右对齐整钮收帽——装不下的整钮整颗藏进展开态内容列背后（内容列展开态不透明、
 * z 序更高），按钮自身保持自然宽不压缩。同一行按钮集不变时露出宽度恒定 ⇒
 * 重复滑动、不同方向滑动、行内确认态切换都不再变宽。transform 型行（会话列表）
 * 按 2026-12-19 A 批裁定保持旧视觉，不套本帽（等宽栏已有 SWIPE_ACTION_MAX_WIDTH
 * / 82vw 上限）。
 */
export const SWIPE_MAX_REVEAL_RATIO = 0.5;

/** 越界拖动时的橡皮筋阻尼（与改前逐值一致）。 */
const SWIPE_RUBBER_BAND = 0.2;

/** 落态阈值：露出比例 ≥ 38% 判展开；快速左甩判据 dx < -28 && dt < 240。 */
const SWIPE_OPEN_RATIO = 0.38;
const SWIPE_FLICK_DX = 28;
const SWIPE_FLICK_MS = 240;

/**
 * 手感收尾判据（纯函数）：横滑收尾这一次合成点击是否该被吞。
 * @param {{movedPx?: number}} [input] `movedPx` = 手势期间行内容的**实际**位移
 *   （|当前偏移 - 手势起点偏移|），不是手指位移——没引起行位移的触摸一律不吞。
 * @returns {boolean}
 */
export function shouldSuppressRowClick({ movedPx = 0 } = {}) {
  return Math.abs(movedPx) >= SWIPE_CLICK_SUPPRESS_PX;
}

// ── Global single-open swipe state ────────────────────────────────────

let activeOpenRow = null;
let docDismissBound = false;
const swipeIdleListeners = new Set();

function activeRowSelector() {
  return '.swipe-item.is-swiping';
}

export function isSwipeBusy() {
  return Boolean(activeOpenRow && activeOpenRow.isConnected)
    || Boolean(typeof document !== 'undefined' && document.querySelector(activeRowSelector()));
}

export function onSwipeIdle(fn) {
  if (typeof fn !== 'function') return () => {};
  swipeIdleListeners.add(fn);
  return () => swipeIdleListeners.delete(fn);
}

function notifySwipeIdleIfReady() {
  if (isSwipeBusy()) return;
  for (const fn of [...swipeIdleListeners]) {
    try { fn(); } catch { /* ignore */ }
  }
}

export function closeActiveSwipe(exceptRow = null) {
  if (activeOpenRow && activeOpenRow !== exceptRow) {
    const fn = activeOpenRow.__closeSwipe;
    if (typeof fn === 'function') fn(true);
    activeOpenRow = null;
    notifySwipeIdleIfReady();
  }
}

function ensureDocDismissBound() {
  if (docDismissBound || typeof document === 'undefined') return;
  docDismissBound = true;
  document.addEventListener('pointerdown', (e) => {
    if (!activeOpenRow) return;
    const target = e.target;
    if (target instanceof Node && activeOpenRow.contains(target)) return;
    closeActiveSwipe();
  }, { capture: true, passive: true });
}

export function bindSwipeListContainer(box) {
  if (!box || box.__swipeScrollBound) return;
  box.__swipeScrollBound = true;
  box.addEventListener('scroll', () => {
    if (activeOpenRow) closeActiveSwipe();
  }, { passive: true });
}

// ── Generic confirm modal ─────────────────────────────────────────────

/**
 * 通用确认卡（`danger` 控制确认键危险样式；旧 `showDeleteConfirmModal` 是它的
 * 兼容包装）。DOM 同时带通用类与旧 `conv-delete-confirm-*` 别名，保证现有调用方
 * 与样式零回归。
 *
 * @param {{
 *   title?: string,
 *   message?: string,
 *   confirmLabel?: string,
 *   cancelLabel?: string,
 *   danger?: boolean,
 *   onConfirm?: () => (void | Promise<void>),
 * }} opts
 * @returns {() => void} 关闭函数
 */
export function showConfirmModal({
  title = '',
  message = '',
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = true,
  onConfirm,
} = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'swipe-confirm-overlay conv-delete-confirm-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const card = document.createElement('div');
  card.className = 'swipe-confirm-card conv-delete-confirm-card';

  const h3 = document.createElement('h3');
  h3.className = 'swipe-confirm-title conv-delete-confirm-title';
  h3.textContent = title;

  const p = document.createElement('p');
  p.className = 'swipe-confirm-desc conv-delete-confirm-desc';
  p.textContent = message;

  const btns = document.createElement('div');
  btns.className = 'swipe-confirm-actions conv-delete-confirm-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'swipe-confirm-btn conv-delete-confirm-btn swipe-confirm-btn-cancel conv-delete-confirm-btn-cancel';
  cancelBtn.textContent = cancelLabel;

  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.className = danger
    ? 'swipe-confirm-btn conv-delete-confirm-btn swipe-confirm-btn-confirm swipe-confirm-btn-danger conv-delete-confirm-btn-danger'
    : 'swipe-confirm-btn conv-delete-confirm-btn swipe-confirm-btn-confirm swipe-confirm-btn-primary';
  okBtn.textContent = confirmLabel;

  const cleanup = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cleanup();
    }
  };
  document.addEventListener('keydown', onKey);

  cancelBtn.addEventListener('click', cleanup);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) cleanup();
  });
  okBtn.addEventListener('click', async () => {
    okBtn.disabled = true;
    try {
      await onConfirm?.();
    } finally {
      cleanup();
    }
  });

  btns.append(cancelBtn, okBtn);
  card.append(h3, p, btns);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  okBtn.focus();
  return cleanup;
}

// ── Generic row enhancer ──────────────────────────────────────────────

function resolveValue(value, ctx) {
  return typeof value === 'function' ? value(ctx) : value;
}

function resolveLabel(value, ctx) {
  const out = resolveValue(value, ctx);
  return out == null ? '' : String(out);
}

function resolveBool(value, ctx) {
  return Boolean(resolveValue(value, ctx));
}

function pushClasses(el, names) {
  for (const name of names) {
    for (const part of String(name || '').split(/\s+/)) {
      if (part) el.classList.add(part);
    }
  }
}

/**
 * 给一行挂上横滑操作面。
 *
 * @param {HTMLElement} row
 * @param {{
 *   actions?: Array<{
 *     key: string,
 *     label: string | ((ctx: object) => string),
 *     icon?: string,
 *     danger?: boolean,
 *     tone?: 'normal' | 'default' | 'neutral' | 'danger' | 'accent',
 *     ariaLabel?: string,
 *     title?: string,
 *     hidden?: boolean | ((ctx: object) => boolean),
 *     disabled?: boolean | ((ctx: object) => boolean),
 *     onClick?: (ctx: object) => (void | Promise<void>),
 *     className?: string,
 *     dataAction?: string,
 *     fallbackWidth?: number,
 *     closeAnimate?: boolean,
 *     confirm?: boolean,
 *   }>,
 *   confirm?: 'inline' | 'modal' | 'none',
 *   confirmActionKey?: string,
 *   inlineConfirm?: {
 *     cancelLabel?: string,
 *     confirmLabel?: string,
 *     cancelClassName?: string,
 *     confirmClassName?: string,
 *     cancelIcon?: string,
 *     confirmIcon?: string,
 *     cancelKey?: string,
 *     confirmKey?: string,
 *     cancelWidth?: number,
 *     confirmWidth?: number,
 *     confirmClass?: string,
 *     onConfirm?: (ctx: object) => (void | Promise<void>),
 *   },
 *   bindContextMenu?: boolean,
 *   contextMenu?: (ctx: object) => Array<object>,
 *   keyboard?: boolean,
 *   classPrefix?: string,
 *   extraRowClass?: string,
 *   meta?: object,
 *   edgeIgnorePx?: number,
 *   equalWidth?: boolean,
 *   revealMode?: 'transform' | 'margin',
 *   ignoreSelector?: string,
 *   locked?: boolean | ((ctx: object) => boolean),
 *   onOpen?: (ctx: object) => void,
 *   onClose?: (ctx: object) => void,
 * }} [opts]
 *
 * `revealMode: 'margin'`（录音列表/桌面卡片用）：展开让出 `margin-right` 收窄内容列
 * （不 translate 整行，左缘恒在内容内距上）；默认 `'transform'` 保留会话行既有行为。
 * @returns {HTMLElement}
 *
 * `ctx` = `{ row, meta, action, openSwipe, closeSwipe }`；`meta` 可用
 * `row.__updateSwipeMeta(next)` 更新并即时刷新按钮文案 / 显隐 / 禁用态。
 */
export function enhanceSwipeRow(row, opts = {}) {
  const {
    actions = [],
    confirm = 'none',
    confirmActionKey = null,
    inlineConfirm = {},
    bindContextMenu = false,
    contextMenu = null,
    keyboard = false,
    classPrefix = 'swipe',
    extraRowClass = '',
    meta: initialMeta = {},
    edgeIgnorePx = SWIPE_ROW_EDGE_IGNORE_PX,
    equalWidth = true,
    revealMode = 'transform',
    ignoreSelector = '',
    locked = false,
    onOpen = null,
    onClose = null,
  } = opts || {};

  const marginReveal = revealMode === 'margin';

  if (!row) return row;
  ensureDocDismissBound();

  const alias = classPrefix && classPrefix !== 'swipe' ? classPrefix : '';
  const classNames = (base, aliasSuffix) => {
    const out = [base];
    if (alias) out.push(`${alias}-${aliasSuffix}`);
    return out;
  };

  pushClasses(row, [...classNames('swipe-item', 'item'), marginReveal ? 'swipe-item--margin' : '', extraRowClass]);

  const content = document.createElement('div');
  content.className = classNames('swipe-content', 'content').join(' ');
  while (row.firstChild) {
    content.appendChild(row.firstChild);
  }

  const actionsEl = document.createElement('div');
  actionsEl.className = classNames('swipe-actions', 'actions').join(' ');
  if (equalWidth) {
    actionsEl.classList.add('swipe-actions--equal');
    actionsEl.style.setProperty('--swipe-action-btn-width', `${SWIPE_ACTION_BTN_WIDTH}px`);
    actionsEl.style.setProperty('--swipe-action-max-width', `${SWIPE_ACTION_MAX_WIDTH}px`);
  }
  actionsEl.setAttribute('aria-hidden', 'true');

  const meta = { ...(initialMeta || {}) };
  const entries = [];
  let currentOffset = 0;
  let suppressClickUntil = 0;
  let confirmModeOn = false;
  let confirmAction = null;
  let cancelBtn = null;
  let confirmBtn = null;
  let cancelFallbackWidth = inlineConfirm.cancelWidth ?? 72;
  let confirmFallbackWidth = inlineConfirm.confirmWidth ?? 112;

  function makeCtx(action = null) {
    return {
      row,
      meta,
      action,
      openSwipe,
      closeSwipe,
      isOpen: () => row.classList.contains('is-open'),
    };
  }

  /**
   * @param {{ baseClasses: string[], label: string, dataAction: string, icon?: string }} spec
   * @returns {{ btn: HTMLButtonElement, labelEl: HTMLSpanElement }}
   */
  function makeButton({ baseClasses, label, dataAction, icon }) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = baseClasses.filter(Boolean).join(' ');
    btn.dataset.swipeAction = dataAction;
    const labelEl = document.createElement('span');
    labelEl.className = 'swipe-btn-label';
    labelEl.textContent = label;
    if (icon) {
      const iconEl = document.createElement('span');
      iconEl.className = 'swipe-btn-icon';
      // Caller-provided trusted markup (same convention as setHtmlTree callers).
      setHtmlTree(iconEl, icon);
      btn.appendChild(iconEl);
    }
    btn.appendChild(labelEl);
    return { btn, labelEl };
  }

  // Build action buttons in declaration order.
  for (const action of actions) {
    if (!action || !action.key) continue;
    const isConfirmAction = confirmActionKey
      ? action.key === confirmActionKey
      : action.confirm === true;
    if (confirm === 'inline' && isConfirmAction && !confirmAction) confirmAction = action;
    const tone = String(action.tone || '').toLowerCase();
    const isDanger = action.danger === true || tone === 'danger';
    const toneClass = isDanger
      ? 'swipe-btn--danger'
      : tone === 'accent'
        ? 'swipe-btn--accent'
        : (tone === 'normal' || tone === 'default' || tone === 'neutral'
          || (equalWidth && !action.className) ? 'swipe-btn--neutral' : '');
    const classes = [
      ...classNames('swipe-btn', 'btn'),
      action.className,
      toneClass,
    ];
    const { btn, labelEl } = makeButton({
      baseClasses: classes,
      label: '',
      dataAction: action.dataAction || action.key,
    });
    if (action.ariaLabel || action.title) {
      const label = String(action.ariaLabel || action.title);
      btn.title = String(action.title || label);
      btn.setAttribute('aria-label', label);
    }
    let iconEl = null;
    if (action.icon) {
      iconEl = document.createElement('span');
      iconEl.className = 'swipe-btn-icon';
      // Caller-provided trusted markup (same convention as setHtmlTree callers).
      setHtmlTree(iconEl, action.icon);
      btn.insertBefore(iconEl, labelEl);
    }
    entries.push({
      action,
      btn,
      labelEl,
      fallbackWidth: Number(action.fallbackWidth) || 68,
    });
    actionsEl.appendChild(btn);
  }

  // Fallback for inline confirm when no action declares `confirm: true`.
  if (confirm === 'inline' && !confirmAction) {
    confirmAction = actions.find((a) => a && a.danger) || actions[actions.length - 1] || null;
  }

  // Inline two-step confirm pair (hidden until the confirm action is tapped).
  if (confirm === 'inline') {
    const cancelName = inlineConfirm.cancelKey || 'cancel';
    const confirmName = inlineConfirm.confirmKey || 'confirm';
    const cancelBuilt = makeButton({
      baseClasses: [
        ...classNames('swipe-btn', 'btn'),
        inlineConfirm.cancelClassName,
        equalWidth && !inlineConfirm.cancelClassName ? 'swipe-btn--neutral' : '',
      ],
      label: inlineConfirm.cancelLabel || '取消',
      dataAction: cancelName,
      icon: inlineConfirm.cancelIcon,
    });
    cancelBtn = cancelBuilt.btn;
    cancelBtn.hidden = true;
    const confirmBuilt = makeButton({
      baseClasses: [
        ...classNames('swipe-btn', 'btn'),
        inlineConfirm.confirmClassName,
        'swipe-btn--danger',
      ],
      label: inlineConfirm.confirmLabel || '确认',
      dataAction: confirmName,
      icon: inlineConfirm.confirmIcon,
    });
    confirmBtn = confirmBuilt.btn;
    confirmBtn.hidden = true;
    actionsEl.append(cancelBtn, confirmBtn);
  }

  row.append(content, actionsEl);

  function visibleButtonCount() {
    let n = 0;
    for (const entry of entries) if (!entry.btn.hidden) n += 1;
    if (cancelBtn && !cancelBtn.hidden) n += 1;
    if (confirmBtn && !confirmBtn.hidden) n += 1;
    return Math.max(1, n);
  }

  function syncEqualWidthCount() {
    if (!equalWidth) return;
    actionsEl.style.setProperty('--swipe-action-count', String(visibleButtonCount()));
  }

  function refreshActions() {
    const ctx = makeCtx(null);
    for (const entry of entries) {
      const { action, btn, labelEl } = entry;
      labelEl.textContent = resolveLabel(action.label, ctx);
      const hidden = resolveBool(action.hidden, ctx);
      const disabled = resolveBool(action.disabled, ctx);
      btn.hidden = hidden;
      btn.disabled = disabled;
    }
    syncEqualWidthCount();
  }
  refreshActions();

  /**
   * 闭合行宽基线（margin 无关，按手势缓存）：margin 让位在 shrink-to-fit 行链上
   * （rm-list 系 flex 列容器整链 max-content，手机端实证）会**撑大行本身**——
   * 直接量行 rect 得到的是「已让位行宽」，帽被自身污染而失效。基线必须摘掉当前
   * margin 再量；结果缓存到下次手势/落态，拖动热路径零额外重排。
   */
  let rowBaseWidth = 0;

  function measureRowBaseWidth() {
    if (rowBaseWidth > 0) return rowBaseWidth;
    const prev = content.style.marginRight;
    if (prev) content.style.marginRight = '';
    const rect = row.getBoundingClientRect();
    if (prev) content.style.marginRight = prev;
    rowBaseWidth = rect.width > 0 ? Math.floor(rect.width) : (row.clientWidth || 0);
    return rowBaseWidth;
  }

  /**
   * 操作面展开宽度（露出帽，作者 2026-12-23 10:28 裁定）：margin 让位型行
   * （`revealMode: 'margin'`）露出宽度 = min(操作面自然宽, 闭合行宽/2)，并**右对齐
   * 整钮收帽**——从最右钮向左累加，装不下的整钮整颗藏进展开态内容列背后
   * （内容列展开态是不透明底，z 序在操作面之上），绝不做半钮切片；行内确认对
   * （取消/确认）是既定两步交互，永远全额露出不收帽。按钮自身保持自然宽
   * （≥ 各自 min-width，即作者「2 个按钮各 72–88px」口径），面板不加 max-width。
   * 同一行按钮集不变时该值恒定 ⇒ 重复滑动 / 反向滑动 / 确认态切换不再变宽。
   * transform 型行（会话列表）按 2026-12-19 A 批裁定保持旧视觉，不套帽。
   */
  function measureActionsWidth() {
    const w = actionsEl.getBoundingClientRect().width;
    let natural;
    if (w > 0) {
      natural = Math.floor(w);
    } else if (equalWidth) {
      natural = Math.min(visibleButtonCount() * SWIPE_ACTION_BTN_WIDTH, SWIPE_ACTION_MAX_WIDTH);
    } else {
      let sum = 0;
      for (const entry of entries) {
        if (!entry.btn.hidden) sum += entry.fallbackWidth;
      }
      if (cancelBtn && !cancelBtn.hidden) sum += cancelFallbackWidth;
      if (confirmBtn && !confirmBtn.hidden) sum += confirmFallbackWidth;
      natural = sum || 68;
    }
    if (!marginReveal || confirmModeOn) return natural;
    const cap = Math.floor(measureRowBaseWidth() * SWIPE_MAX_REVEAL_RATIO);
    if (cap <= 0 || natural <= cap) return natural;
    // 右对齐整钮收帽：面板不做约束（rect 恒自然宽），只收「露出多少」。
    let sum = 0;
    const visible = actionsEl.querySelectorAll('.swipe-btn:not([hidden])');
    for (let i = visible.length - 1; i >= 0; i--) {
      const bw = Math.ceil(visible[i].getBoundingClientRect().width) || 68;
      if (sum + bw > cap) break;
      sum += bw;
    }
    return sum > 0 ? sum : Math.min(natural, cap);
  }

  function setConfirmMode(on) {
    confirmModeOn = Boolean(on);
    if (confirm !== 'inline') return;
    for (const entry of entries) {
      entry.btn.hidden = confirmModeOn ? true : resolveBool(entry.action.hidden, makeCtx(null));
      if (!confirmModeOn) {
        entry.btn.disabled = resolveBool(entry.action.disabled, makeCtx(null));
      }
    }
    if (cancelBtn) cancelBtn.hidden = !confirmModeOn;
    if (confirmBtn) confirmBtn.hidden = !confirmModeOn;
    row.classList.toggle('is-confirming', confirmModeOn);
    if (inlineConfirm.confirmClass) row.classList.toggle(inlineConfirm.confirmClass, confirmModeOn);
    syncEqualWidthCount();
  }

  function setContentOffset(px) {
    if (marginReveal) {
      content.style.transform = '';
      content.style.marginRight = px < 0 ? `${-px}px` : '';
    } else {
      content.style.transform = `translate3d(${px}px, 0, 0)`;
    }
  }

  function applyOffset(px, animate) {
    rowBaseWidth = 0; // 行布局可能随落态/重排变化，基线下次重新量
    currentOffset = px;
    row.classList.toggle('is-animating', Boolean(animate));
    setContentOffset(px);
    const open = px < 0;
    row.classList.toggle('is-open', open);
    actionsEl.setAttribute('aria-hidden', open ? 'false' : 'true');
  }

  function openSwipe() {
    closeActiveSwipe(row);
    activeOpenRow = row;
    refreshActions();
    const w = measureActionsWidth();
    row.classList.remove('is-swiping');
    applyOffset(-w, true);
    onOpen?.(makeCtx(null));
  }

  function closeSwipe(animate = true) {
    setConfirmMode(false);
    row.classList.remove('is-swiping');
    applyOffset(0, animate);
    if (activeOpenRow === row) activeOpenRow = null;
    notifySwipeIdleIfReady();
    onClose?.(makeCtx(null));
  }

  const rowAny = /** @type {any} */ (row);
  rowAny.__closeSwipe = closeSwipe;
  rowAny.__openSwipe = openSwipe;
  rowAny.__enterSwipeConfirm = enterConfirmMode;
  rowAny.__updateSwipeMeta = (/** @type {any} */ next) => {
    if (!next || typeof next !== 'object') return;
    Object.assign(meta, next);
    if (!confirmModeOn) refreshActions();
  };

  function enterConfirmMode() {
    setConfirmMode(true);
    const w = measureActionsWidth();
    applyOffset(-w, true);
  }

  function exitConfirmMode() {
    setConfirmMode(false);
    const w = measureActionsWidth();
    applyOffset(-w, true);
  }

  // Action button handlers.
  for (const entry of entries) {
    const { action, btn } = entry;
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (btn.hidden || btn.disabled) return;
      // 面板拖拽收尾的合成 click 不落按钮（真拖拽已由面板手势收态，见下）。
      if (Date.now() < suppressPanelBtnClickUntil) return;
      const ctx = makeCtx(action);
      if (confirm === 'inline' && (action === confirmAction || action.confirm === true)) {
        enterConfirmMode();
        return;
      }
      if (confirm === 'modal') {
        closeSwipe(true);
        await action.onClick?.(ctx);
        return;
      }
      closeSwipe(Boolean(action.closeAnimate));
      await action.onClick?.(ctx);
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (Date.now() < suppressPanelBtnClickUntil) return;
      exitConfirmMode();
    });
  }

  if (confirmBtn) {
    confirmBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (Date.now() < suppressPanelBtnClickUntil) return;
      confirmBtn.disabled = true;
      try {
        await inlineConfirm.onConfirm?.(makeCtx(confirmAction));
      } finally {
        closeSwipe(false);
      }
    });
  }

  // Clicking row content while open closes swipe instead of opening conversation.
  row.addEventListener('click', (e) => {
    const target = e.target;
    if (target instanceof Node && actionsEl.contains(target)) return;
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (row.classList.contains('is-open')) {
      e.preventDefault();
      e.stopPropagation();
      closeSwipe(true);
    }
  }, true);

  // Horizontal swipe gesture (Pointer Events + passive:false touchmove lock).
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let baseOffset = 0;
  let lock = null; // null | 'horizontal' | 'vertical'
  let captured = false;
  let gesturePointerType = '';

  function lockHorizontal(pid) {
    lock = 'horizontal';
    closeActiveSwipe(row);
    row.classList.add('is-swiping');
    row.classList.remove('is-animating');
    if (pid !== null && pid !== undefined && !captured) {
      captured = true;
      try { row.setPointerCapture(pid); } catch { /* ignore */ }
    }
  }

  row.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // 左缘忽略阈值（24px）：与手机左缘返回热区（40px）来源对齐，详见
    // `gesture/axisLock.js` 的常量区注释（24–40px 重叠属于现状行为）。
    if (typeof e.clientX === 'number' && e.clientX <= edgeIgnorePx) return;
    const target = e.target;
    if (target instanceof Node && actionsEl.contains(target)) return;
    if (ignoreSelector && target instanceof Element && target.closest(ignoreSelector)) return;
    if (resolveBool(locked, makeCtx(null))) return;
    pointerId = e.pointerId;
    // 指针类型随手势记录（作者 2026-12-12 批 ⑤）：鼠标走 24px/2 倍判据旁路，
    // 6px 手抖不再把点击判成横滑并吞掉。
    gesturePointerType = e.pointerType || '';
    startX = e.clientX;
    startY = e.clientY;
    startTime = Date.now();
    baseOffset = currentOffset;
    rowBaseWidth = 0; // 新手势起点重量基线
    lock = null;
    captured = false;
  });

  // 触屏必须通过 non-passive touchmove 抢在浏览器启动原生纵向滚动之前锁定横向
  // 并 preventDefault()，否则 pan-y 容器会发 pointercancel 杀掉横滑。
  row.addEventListener('touchmove', (e) => {
    if (pointerId === null) return;
    if (e.touches && e.touches.length > 1) {
      if (lock === 'horizontal') closeSwipe(true);
      pointerId = null;
      lock = null;
      return;
    }
    if (lock === 'vertical') return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    if (lock === null) {
      const axis = resolveHorizontalPriorityAxis(t.clientX - startX, t.clientY - startY);
      if (axis === 'y') {
        lock = 'vertical';
        pointerId = null;
        return;
      }
      if (axis === 'x') {
        lockHorizontal(null);
      } else {
        return;
      }
    }
    if (lock === 'horizontal' && e.cancelable) {
      e.preventDefault();
    }
  }, { passive: false });

  row.addEventListener('pointermove', (e) => {
    if (pointerId === null || e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    if (lock === null) {
      const axis = resolveHorizontalPriorityAxis(dx, dy, { pointerType: gesturePointerType });
      if (axis === 'y') {
        lock = 'vertical';
        pointerId = null;
        return;
      }
      if (axis === 'x') {
        lockHorizontal(e.pointerId);
      } else {
        return;
      }
    }

    if (lock === 'horizontal') {
      if (!captured) {
        captured = true;
        try { row.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
      e.preventDefault();
      const maxW = measureActionsWidth();
      let next = baseOffset + dx;
      if (marginReveal) {
        if (next > 0) next = 0;
        if (next < -maxW) next = -maxW;
      } else {
        if (next > 0) next = next * SWIPE_RUBBER_BAND;
        if (next < -maxW) next = -maxW + (next + maxW) * SWIPE_RUBBER_BAND;
      }
      currentOffset = next;
      setContentOffset(next);
      actionsEl.setAttribute('aria-hidden', next < 0 ? 'false' : 'true');
    }
  });

  function finishPointer(e) {
    if (pointerId === null || e.pointerId !== pointerId) return;
    const wasHorizontal = lock === 'horizontal';
    const dx = e.clientX - startX;
    const dt = Date.now() - startTime;
    // 行内容的**实际**位移（手指位移不算数：被判轴死区锁住的轻点在判轴这步就
    // 已不落锁，这里再兜一层——只有行真的动了、操作面露出来了才吞收尾这次点击）。
    const movedPx = Math.abs(currentOffset - baseOffset);
    pointerId = null;
    lock = null;
    captured = false;
    try {
      if (row.hasPointerCapture(e.pointerId)) row.releasePointerCapture(e.pointerId);
    } catch { /* ignore */ }

    if (!wasHorizontal) return;
    const maxW = measureActionsWidth();
    // 收尾落态（与改前逐支等价）：pointercancel 只看露出比例；快速左甩或越过
    // 38% 露出 ⇒ 展开；其余（含右甩）⇒ 回位。落态与「是否吞点击」同处判定，
    // 保证操作面**真的露出来了**才拦点击（行没动过的轻点照常进会话）。
    const wantsOpen = e.type === 'pointercancel'
      ? currentOffset < -maxW * SWIPE_OPEN_RATIO
      : !(dx > SWIPE_FLICK_DX && dt < SWIPE_FLICK_MS)
        && ((dx < -SWIPE_FLICK_DX && dt < SWIPE_FLICK_MS) || currentOffset < -maxW * SWIPE_OPEN_RATIO);
    if (wantsOpen) openSwipe();
    else closeSwipe(true);
    if (wantsOpen || shouldSuppressRowClick({ movedPx })) {
      suppressClickUntil = Date.now() + SWIPE_CLICK_SUPPRESS_MS;
    }
  }

  row.addEventListener('pointerup', finishPointer);
  row.addEventListener('pointercancel', finishPointer);

  // ── 展开态面板拖拽收回（作者 2026-12-23 裁定：不同方向滑动不再「卡在宽位」）──
  // 行级手势此前忽略面板上的全部 pointerdown（`actionsEl.contains(target)` 早退），
  // 行一经展开、触点又落在操作面上（占展开态大半宽度）⇒ 右滑收回永远无从谈起，
  // 行一直停在展开宽位——用户观感即「越滑越宽」。本轨只管**拖拽**收回：
  // 真拖拽（≥ SWIPE_CLICK_SUPPRESS_PX 且横向占优）跟手位移、收尾按 38% 露出线落态，
  // 并吞收尾合成 click（按钮 click 处理器同有 suppress 守卫）；纯点按不动位移，
  // click 原样落按钮（不走 capture，无重定向）。
  let panelPid = null;
  let panelStartX = 0;
  let panelStartY = 0;
  let panelBaseOffset = 0;
  let panelMoved = false;
  /** 只拦「面板真拖拽收尾」那次合成 click 的独立窗（不与行级 suppressClickUntil
   *  混用：行级快甩展开也会置 suppressClickUntil，混用会吞掉紧随其后的按钮
   *  点按——2026-12-23 conv spec ④ 回归实证）。 */
  let suppressPanelBtnClickUntil = 0;

  function finishPanelDrag(e) {
    if (panelPid === null || e.pointerId !== panelPid) return;
    const wasMoved = panelMoved;
    panelPid = null;
    panelMoved = false;
    try {
      if (actionsEl.hasPointerCapture(e.pointerId)) actionsEl.releasePointerCapture(e.pointerId);
    } catch { /* ignore */ }
    if (!wasMoved) return;
    if (e.type === 'pointercancel') {
      openSwipe();
      suppressClickUntil = Date.now() + SWIPE_CLICK_SUPPRESS_MS;
      suppressPanelBtnClickUntil = suppressClickUntil;
      return;
    }
    const maxW = measureActionsWidth();
    if (currentOffset > -maxW * SWIPE_OPEN_RATIO) closeSwipe(true);
    else openSwipe();
    suppressClickUntil = Date.now() + SWIPE_CLICK_SUPPRESS_MS;
    suppressPanelBtnClickUntil = suppressClickUntil;
  }

  actionsEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (resolveBool(locked, makeCtx(null))) return;
    panelPid = e.pointerId;
    panelStartX = e.clientX;
    panelStartY = e.clientY;
    panelBaseOffset = currentOffset;
    rowBaseWidth = 0; // 新手势起点重量基线
    panelMoved = false;
  });

  actionsEl.addEventListener('pointermove', (e) => {
    if (panelPid === null || e.pointerId !== panelPid) return;
    const dx = e.clientX - panelStartX;
    const dy = e.clientY - panelStartY;
    if (!panelMoved) {
      if (Math.abs(dx) < SWIPE_CLICK_SUPPRESS_PX || Math.abs(dx) <= Math.abs(dy)) return;
      panelMoved = true;
      try { actionsEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      row.classList.add('is-swiping');
      row.classList.remove('is-animating');
    }
    const maxW = measureActionsWidth();
    let next = panelBaseOffset + dx;
    if (next > 0) next = 0;
    if (next < -maxW) next = -maxW;
    currentOffset = next;
    setContentOffset(next);
    actionsEl.setAttribute('aria-hidden', next < 0 ? 'false' : 'true');
  });

  actionsEl.addEventListener('pointerup', finishPanelDrag);
  actionsEl.addEventListener('pointercancel', finishPanelDrag);

  // Keyboard equivalence (Enter/Space opens + focuses the first action; Escape closes).
  if (keyboard) {
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target !== row) return;
        e.preventDefault();
        e.stopPropagation();
        if (!row.classList.contains('is-open')) openSwipe();
        const first = entries.find((entry) => !entry.btn.hidden && !entry.btn.disabled);
        first?.btn.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Escape' && row.classList.contains('is-open')) {
        e.preventDefault();
        e.stopPropagation();
        closeSwipe(true);
        row.focus({ preventScroll: true });
      }
    });
  }

  // Desktop right-click context menu.
  if (bindContextMenu) {
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeActiveSwipe();
      const ctx = makeCtx(null);
      const items = typeof contextMenu === 'function'
        ? contextMenu(ctx)
        : entries
          .filter(({ action }) => !resolveBool(action.hidden, ctx) && !resolveBool(action.disabled, ctx))
          .map(({ action }) => ({
            label: resolveLabel(action.label, ctx),
            danger: Boolean(action.danger),
            onClick: () => action.onClick?.(makeCtx(action)),
          }));
      showPopupMenu(e.clientX, e.clientY, items);
    });
  }

  return row;
}
