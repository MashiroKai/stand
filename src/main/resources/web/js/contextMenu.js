import { setHtmlTree } from './dom.js';
// contextMenu.js — generic right-click popup menu (#290 A2A, addendum §1/§3).
// One component, two consumers: message bubbles (转发给 agent) and contacts
// friend rows (删除好友 / 加入黑名单 / 移出黑名单). Visuals reuse the
// .explorer-context-menu rule family (split.css) via the .fm-context-menu
// selector - zero new color tokens, same glass panel look.
//
// Usage:
//   import { showPopupMenu } from './contextMenu.js';
//   row.addEventListener('contextmenu', (e) => {
//     e.preventDefault();
//     showPopupMenu(e.clientX, e.clientY, [
//       { label: t('messages.forwardToAgent'), onClick: () => {} },
//       { label: t('contacts.menuDelete'), danger: true, onClick: () => {} },
//     ]);
//   });

// 弹窗退场批（作者令 2026-10-31②）：手机层右键/长按菜单 = 全屏动作表 + 左上返回。
// 锚定浮层批（task#4749 阶段 2，作者令 2026-12-14 02:28 五项拍板②⑤）：**消息类
// 菜单**（主会话/好友窗气泡行、文件卡）手机层改锚定浮层壳（跟随主题配色）——
// `showAnchoredMenu`；联系人行、设备切换等非消息调用方维持弹窗退场批全屏形态。
import { mobileSheetBack } from './mobile/popSheet.js';
// keyboard-first 一期（2026-11-01）：菜单是「层」——打开时落焦进菜单、Tab 在
// 菜单内循环、关闭后把焦点还给触发元素。20+ 个调用方零改动（本文件对它们
// 的契约仍是 showPopupMenu(x, y, items)）。
import { pushLayer } from './focusTrap.js';
// 锚定浮层定位单点：placeStandPopover（视口钳位 + 上下翻转）+ trackPopoverPosition
// （滚动/resize 跟随、宿主离场自动收口）——不另造定位件（standSelect 同一真源）。
import { placeStandPopover, trackPopoverPosition } from './components/standSelect.js';
import { statusIcon } from './utils.js';
import { createUiButton } from './uiKit.js';

let menuEl = null;
/** @type {import('./focusTrap.js').Layer|null} */
let menuLayer = null;
/** 锚定浮层的滚动跟随清理腿（hidePopupMenu 统一收口，防监听泄漏）。 */
/** @type {(() => void)|null} */
let menuTrackStop = null;
/** 关闭回调（触发元素的开合态镜像用；`showPopupMenu` 的第四个参数）。 */
/** @type {(() => void)|null} */
let menuOnClose = null;

/** Hide the open menu (if any). Safe to call unconditionally. */
export function hidePopupMenu() {
  // 先出栈（回焦到触发元素）再摘 DOM：反序会让回焦目标是一次性的游离节点。
  const l = menuLayer;
  menuLayer = null;
  const stop = menuTrackStop;
  menuTrackStop = null;
  const onClose = menuOnClose;
  menuOnClose = null;
  if (stop) stop();
  if (l) l.release();
  if (menuEl) { menuEl.remove(); menuEl = null; }
  if (onClose) {
    try { onClose(); } catch { /* 关闭回调不得让收尾链抛错 */ }
  }
}

/** Is a menu currently open? (Additive read-only probe, 2026-09-18 msgmenu batch.)
 *  Consumer = `messages.js::escClose`: the menu owns Escape while it is open
 *  (it closes on Escape via the capture-phase listener below), so the chat
 *  modal's own Escape handling must yield that first press instead of
 *  acting on it (which would close the window / exit selection in the same
 *  keystroke). Zero behaviour change for existing consumers. */
export function isPopupMenuOpen() { return !!menuEl; }

/** 锚定浮层每 N 项插一条细分组线（竖排标准菜单键列表；> N 项时分段）。 */
const ANCHOR_SEP_EVERY = 5;

/**
 * 菜单主体 = item 模型的**单一渲染器**（showPopupMenu 与 showAnchoredMenu 同一份）。
 * @param {HTMLElement} menuEl
 * @param {Array<{label?: string, divider?: boolean, header?: boolean, danger?: boolean, checked?: boolean, disabled?: boolean, badge?: string, meta?: string, ariaLabel?: string, online?: boolean | null, data?: Record<string, string>, icon?: string, iconSvg?: string, onClick?: () => void}>} items
 * @param {{ grid?: boolean, standard?: boolean }} [mode]
 *   `grid` = 锚定浮层模式（竖排标准菜单键列表 + 行间细分隔线）；`standard` = 动作行
 *   使用 UI Kit 标准菜单按钮（`.ui-btn.ui-btn-menu`，`createUiButton({ variant:'menu' })`）
 *   —— 桌面右键玻璃菜单与手机锚定浮层恒开；手机全屏动作表（B 族）保持原整屏行 DOM。
 *   `icon` / `iconSvg` 在标准模式下渲染进 `.ui-btn-ic` 图标槽（`iconSvg` 优先，供
 *   forwardIcon.js 这类共享 SVG 单源使用）。
 */
function appendMenuItems(menuEl, items, { grid = false, standard = false } = {}) {
  let itemIndex = 0;
  for (const item of items) {
    if (!item) continue;
    if (item.divider) {
      const sep = document.createElement('div');
      sep.className = grid ? 'nf-anchor-cut' : 'fm-context-menu-sep';
      sep.setAttribute('role', 'separator');
      menuEl.appendChild(sep);
      continue;
    }
    if (item.header) {
      const hdr = document.createElement('div');
      hdr.className = grid ? 'nf-anchor-head' : 'fm-context-menu-header';
      hdr.setAttribute('role', 'presentation');
      hdr.textContent = item.label || '';
      menuEl.appendChild(hdr);
      continue;
    }
    if (grid && itemIndex > 0 && itemIndex % ANCHOR_SEP_EVERY === 0) {
      const cut = document.createElement('div');
      cut.className = 'nf-anchor-cut';
      cut.setAttribute('role', 'separator');
      menuEl.appendChild(cut);
    }
    itemIndex++;
    const rich = !grid && (typeof item.online === 'boolean' || item.online === null || item.badge || item.meta);
    let btn;
    if (standard && !rich) {
      const labelText = item.checked ? `✓ ${item.label || ''}` : (item.label || '');
      btn = createUiButton({
        variant: 'menu',
        label: labelText,
        icon: item.iconSvg ? undefined : item.icon,
        iconSvg: item.iconSvg,
        ariaLabel: item.ariaLabel,
        className: item.danger ? 'danger' : '',
      });
    } else {
      btn = document.createElement('button');
      btn.type = 'button';
      if (standard && rich) btn.classList.add('ui-btn', 'ui-btn-menu', 'fm-context-menu-item--rich');
    }
    btn.setAttribute('role', 'menuitem');
    if (item.danger) btn.classList.add('danger');
    if (item.ariaLabel) btn.setAttribute('aria-label', item.ariaLabel);
    // 超长标签在面板 max-width(280px) 下由 CSS 省略号收口，完整文案靠 title。
    if (item.label && !btn.title) btn.title = item.label;
    if (item.disabled) {
      btn.classList.add('disabled');
      btn.setAttribute('aria-disabled', 'true');
      if (btn instanceof HTMLButtonElement) btn.disabled = true;
    }
    if (item.data && typeof item.data === 'object') {
      for (const [k, v] of Object.entries(item.data)) {
        if (v !== undefined && v !== null) btn.dataset[k] = String(v);
      }
    }
    if (rich) {
      // 富条目（设备切换/联系人行）：保留 .fm-menu-row 结构，按钮壳 = 标准菜单键。
      if (item.checked) {
        btn.setAttribute('role', 'menuitemradio');
        btn.setAttribute('aria-checked', 'true');
        btn.classList.add('is-checked');
      }
      const row = document.createElement('span');
      row.className = 'fm-menu-row';
      if (item.online !== undefined) {
        const dot = document.createElement('span');
        dot.className = `fm-menu-dot ${item.online === true ? 'is-online' : item.online === false ? 'is-offline' : 'is-unknown'}`;
        dot.setAttribute('aria-hidden', 'true');
        row.appendChild(dot);
      }
      const nameSpan = document.createElement('span');
      nameSpan.className = 'fm-menu-label';
      nameSpan.textContent = item.label || '';
      row.appendChild(nameSpan);
      if (item.badge) {
        const badgeEl = document.createElement('span');
        badgeEl.className = 'fm-menu-badge';
        badgeEl.textContent = item.badge;
        row.appendChild(badgeEl);
      }
      if (item.meta) {
        const metaEl = document.createElement('span');
        metaEl.className = 'fm-menu-meta';
        metaEl.textContent = item.meta;
        row.appendChild(metaEl);
      }
      btn.appendChild(row);
    } else if (!standard) {
      // 手机全屏动作表（B 族）legacy DOM：整屏玻璃行样式由 mobileLayer.css 自持。
      if (item.checked) {
        btn.setAttribute('role', 'menuitemradio');
        btn.setAttribute('aria-checked', 'true');
        btn.textContent = `✓ ${item.label || ''}`;
      } else {
        btn.textContent = item.label || '';
      }
    } else if (item.checked) {
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', 'true');
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (item.disabled) return;
      hidePopupMenu();
      item.onClick?.();
    });
    menuEl.appendChild(btn);
  }
}

/**
 * Show a popup menu at (x, y).
 * @param {number} x clientX
 * @param {number} y clientY
 * @param {Array<{label?: string, divider?: boolean, header?: boolean, danger?: boolean, checked?: boolean, disabled?: boolean, badge?: string, meta?: string, ariaLabel?: string, online?: boolean | null, data?: Record<string, string>, icon?: string, iconSvg?: string, onClick?: () => void}>} items
 *   `ariaLabel` = 该行的**无障碍名**（可见文案被删时唯一的语义来源，不与可见文案争夺角色）。
 * @param {{ onClose?: () => void }} [opts] `onClose` = 任意关闭路径（点外 / Esc /
 *   选项点击 / resize / blur）都会调一次；用于把触发元素的 `aria-expanded` 收回 false。
 */
export function showPopupMenu(x, y, items, opts = {}) {
  hidePopupMenu();
  if (!items || items.length === 0) return;
  menuOnClose = opts && typeof opts.onClose === 'function' ? opts.onClose : null;
  menuEl = document.createElement('div');
  menuEl.className = 'fm-context-menu';
  menuEl.setAttribute('role', 'menu');
  menuEl.style.left = x + 'px';
  menuEl.style.top = y + 'px';
  appendMenuItems(menuEl, items, { standard: !document.body.classList.contains('mobile-layer') });
  document.body.appendChild(menuEl);
  // 弹窗退场批②：仅手机层注入左上返回钮（桌面 DOM 逐字节不变——friend-remark
  // 等桌面 spec 按 button 数/textContent 精确断言）。
  if (document.body.classList.contains('mobile-layer')) {
    mobileSheetBack(menuEl, hidePopupMenu);
  }

  // Keep on-screen (same adjustment as the explorer context menu).
  const rect = menuEl.getBoundingClientRect();
  if (rect.right > window.innerWidth) menuEl.style.left = Math.max(0, x - rect.width) + 'px';
  if (rect.bottom > window.innerHeight) menuEl.style.top = Math.max(0, y - rect.height) + 'px';

  // keyboard-first 一期：整张菜单入层栈。落焦 → 首项；Tab/Shift+Tab 在菜单内
  // 首尾相接；任意关闭路径（点外 / Esc / 选项点击 / resize / blur）都会经
  // hidePopupMenu → release 把焦点送回触发元素。
  // Esc 归层栈（keyboard-focus-audit 批 G1，2026-11-21 作者令「Esc 收进
  // focusTrap 层栈 onEscape」）：focusTrap 的 capture 处理器对栈顶声明了 onEscape
  // 的层先 preventDefault + stopPropagation 再调用 —— 与下方既有 capture 监听
  // 「菜单开着时这一击不传导给宿主弹窗」逐条等价（2026-09-18 msgmenu 批的语义
  // 由层栈承载，不再由本文件手写）。层栈尚未安装时无法入栈的退化路径见下方
  // keydown 兜底。
  menuLayer = pushLayer(menuEl, {
    initial: /** @type {HTMLElement|null} */ (menuEl.querySelector('button')),
    contain: true,
    name: 'context-menu',
    onEscape: () => hidePopupMenu(),
  });
}

// ── 锚定浮层（task#4749 阶段 2 · 作者令 2026-12-14 02:28 五项拍板②⑤）────────
// 消息类菜单（主会话/好友窗气泡行、文件卡）手机层的壳：圆角浮层 + 三角尾指向
// 长按的消息内容盒，气泡上方优先、空间不足翻到下方，横向钳在视口安全区内；
// 配色**跟随主题**（--ds-surface / --ds-border / --color-frame-text 令牌，亮主题
// 浅色浮层、暗主题深色浮层——不是样张默认的「始终深色」）。菜单项集合、引用链路
// 零改动；非消息调用方（联系人行/设备切换）维持弹窗退场批全屏形态（showPopupMenu）。
//
// 定位不另造件：placeStandPopover（视口钳位 + 上下翻转）+ trackPopoverPosition
// （滚动/resize/visualViewport 跟随，宿主离场自动收口）——standSelect 同一真源；
// 三角尾方向与 X 随每次落位刷新（afterPlace 钩子）。点外关闭 = 本文件既有的
// document capture click 全局收口（与 showPopupMenu 同一腿，无需 scrim）；
// Esc/Tab = 同一份 focusTrap 层栈；iOS 原生选词/系统菜单抑制 = CSS
// user-select:none + -webkit-touch-callout:none（菜单本体见 mobileLayer.css
// .nf-anchor-menu；消息内容常态 callout 抑制见同文件 task#5171 块）。
const ANCHOR_PLACE_OPTS = /** @type {Parameters<typeof placeStandPopover>[2]} */ ({
  prefer: 'up',
  align: 'center',
  minWidth: 140,
  maxWidth: 336,
  // 顶带让位 = 手机 --mchrome-clear 默认档（16 顶距 + 48 返回圆钮 + 8 呼吸）：长按菜单
  // 不再压住左上返回钮/顶部胶囊。
  topInset: 72,
});

/**
 * Show an anchored floating menu whose tail points at `anchorEl`.
 * @param {Element} anchorEl 长按命中的消息内容盒（气泡/复合引用/工具卡/叠卡组/文件卡本体）。
 * @param {number} x clientX（保留位形参与 showPopupMenu 对齐；定位以 anchorEl 为准）
 * @param {number} y clientY
 * @param {Array<{label?: string, divider?: boolean, header?: boolean, danger?: boolean, checked?: boolean, disabled?: boolean, badge?: string, meta?: string, ariaLabel?: string, online?: boolean | null, data?: Record<string, string>, icon?: string, iconSvg?: string, onClick?: () => void}>} items
 *   与 showPopupMenu 同一份 item 模型；`icon` 在本模式渲染为图标位。
 * @param {{ onClose?: () => void }} [opts]
 * @returns {boolean} false = 锚/项无效未弹（调用方可据此回退）。
 */
export function showAnchoredMenu(anchorEl, x, y, items, opts = {}) {
  hidePopupMenu();
  // 🔴 HTMLElement 守卫（合入拦截返修 2026-12-14）：placeStandPopover /
  //    trackPopoverPosition 的 JSDoc 契约都是 @param {HTMLElement}（内部操作
  //    .style 等 HTML 专属 API）——守卫必须收窄到 HTMLElement，`instanceof
  //    Element` 会把 SVGElement/非法锚放进来在两个调用点爆 TS2345。null 同样
  //    过不去；锚定浮层从不锚 SVG。
  if (!(anchorEl instanceof HTMLElement) || !anchorEl.isConnected) return false;
  if (!items || items.length === 0) return false;
  menuOnClose = opts && typeof opts.onClose === 'function' ? opts.onClose : null;
  // 🔴 不带 .fm-context-menu：弹窗退场批②的全屏铺平块（mobileLayer.css B 族）
  // 以该类为作用域且带 !important——锚定浮层若共用类名，`top/left:auto!important`
  // 会压过 placeStandPopover 的内联定位把浮层钉死在 (0,0)。锚定浮层是独立视觉族
  // （竖排 UI Kit 标准菜单键列表，.nf-anchor-menu 块 + .ui-btn.ui-btn-menu）。
  menuEl = document.createElement('div');
  menuEl.className = 'nf-anchor-menu';
  menuEl.setAttribute('role', 'menu');
  // 🔴 尾件承载层不得自带 overflow：::after 尾以浮层为包含块且半出框——外层一旦
  // overflow-y:auto，出框半边被裁、框内半边与浮层同色 ⇒ 尾不可见（阶段 2 终审
  // 作者拍板 2026-12-14）。滚动/溢出全部下沉到内层 .nf-anchor-scroll（竖排菜单键 +
  // max-height + overflow-y），外层只承载底色/描边/圆角/阴影/尾件，零裁剪。
  const anchorScroll = document.createElement('div');
  anchorScroll.className = 'nf-anchor-scroll';
  appendMenuItems(anchorScroll, items, { grid: true, standard: true });
  menuEl.appendChild(anchorScroll);
  document.body.appendChild(menuEl);

  // 三角尾：方向随落位（上方 ⇒ 尾在下缘；下方 ⇒ .nf-anchor-below 尾在上缘），
  // X 指向锚心并钳在浮层内边距内（--nf-tail-x 供 CSS 伪元素定位）。
  const refreshTail = () => {
    if (!menuEl || !menuEl.isConnected) return;
    const mr = menuEl.getBoundingClientRect();
    const ar = anchorEl.getBoundingClientRect();
    const below = mr.top >= ar.bottom - 1;
    menuEl.classList.toggle('nf-anchor-below', below);
    const tx = Math.max(18, Math.min(ar.left + ar.width / 2 - mr.left, mr.width - 18));
    menuEl.style.setProperty('--nf-tail-x', `${Math.round(tx)}px`);
  };
  placeStandPopover(menuEl, anchorEl, ANCHOR_PLACE_OPTS);
  refreshTail();
  menuTrackStop = trackPopoverPosition(menuEl, anchorEl, ANCHOR_PLACE_OPTS, () => hidePopupMenu(), {
    afterPlace: refreshTail,
  });

  // 与 showPopupMenu 同一层栈语义：落焦首项、Tab 环内、Esc 收层回焦点。
  // 🔴 开层焦点环只属于键盘（验收退回 ③ 2026-12-14）：落焦首项是**脚本落焦**，
  //    Chromium 对脚本落焦一律命中 :focus-visible（真触腿实测同样亮环）——不能靠
  //    启发式区分。改为显式闸：开层挂 .nf-anchor-keyless 压掉 UA 描边，首个真实
  //    keydown（capture，先于焦点移动）摘除 ⇒ 键盘用户 Tab/方向键立刻恢复焦点环，
  //    指针/触摸开层永远零环。菜单收层时元素整体移除，无残留类。
  menuEl.classList.add('nf-anchor-keyless');
  const armKeyboardRing = () => menuEl && menuEl.classList.remove('nf-anchor-keyless');
  document.addEventListener('keydown', armKeyboardRing, { once: true, capture: true });
  menuLayer = pushLayer(menuEl, {
    initial: /** @type {HTMLElement|null} */ (menuEl.querySelector('button')),
    contain: true,
    name: 'anchored-menu',
    onEscape: () => hidePopupMenu(),
  });
  return true;
}

// Global dismiss: any click / scroll / Escape / resize closes the menu.
// Capture phase so the menu closes before the click reaches its target.
document.addEventListener('click', (e) => {
  if (!menuEl) return;
  if (e.target instanceof Element && menuEl.contains(e.target)) {
    const disabledItem = e.target.closest('button.disabled, [aria-disabled="true"], .fm-context-menu-header');
    if (disabledItem) return;
  }
  hidePopupMenu();
}, true);
document.addEventListener('contextmenu', (e) => {
  // A right-click outside the menu closes it; menu items handle themselves.
  if (menuEl && !(e.target instanceof Element && menuEl.contains(e.target))) hidePopupMenu();
}, true);
// ── 行导航（G1，keyboard-focus-audit 批 2026-11-21）────────────────────────
// 口径逐条照抄既有下拉（dropdown.js 的行导航：↑↓ 循环、Home/End 首末、
// 当前项不在菜单内时按方向取首/末）。菜单开着时这组键归菜单：capture 阶段
// preventDefault + stopPropagation，避免宿主面（文件树 / 叠卡 / 列表）同时响应。
const MENU_ITEM_SEL = '[role="menuitem"], [role="menuitemradio"]';
function menuItems() {
  if (!menuEl) return [];
  return [...menuEl.querySelectorAll(MENU_ITEM_SEL)]
    .filter((n) => n instanceof HTMLElement && !n.hasAttribute('disabled') && !(n instanceof HTMLButtonElement && n.disabled));
}
document.addEventListener('keydown', (e) => {
  if (!menuEl) return;
  const k = e.key;
  if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return;
  const items = menuItems();
  if (!items.length) return;
  e.preventDefault();
  e.stopPropagation();
  const idx = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
  let next;
  if (k === 'Home') next = 0;
  else if (k === 'End') next = items.length - 1;
  else if (idx < 0) next = k === 'ArrowUp' ? items.length - 1 : 0;
  else next = k === 'ArrowUp' ? (idx - 1 + items.length) % items.length : (idx + 1) % items.length;
  items[next].focus();
}, true);
// Esc：唯一所有者 = focusTrap 层栈（见 showPopupMenu 的 onEscape）。语义与
// 2026-09-18 msgmenu 批等价：菜单开着时这一击不传导给宿主弹窗（focusTrap 对
// 栈顶 onEscape 先 preventDefault + stopPropagation 再调用）。
window.addEventListener('resize', hidePopupMenu);
window.addEventListener('blur', hidePopupMenu);
