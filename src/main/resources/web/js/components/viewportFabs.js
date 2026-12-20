// viewportFabs.js — 跨端视角悬浮按钮（Viewport FAB）与自动胶囊组合（Action Pill Group）单源挂载器
// 规则：
//   - 同视角角位内仅 1 枚可见按钮 -> 自动呈标准圆形悬浮按钮（.g2-fab.stand-fab--<corner>）
//   - 同视角角位内 >= 2 枚可见按钮 -> 自动合成为无缝组合胶囊（.stand-fab-group.is-pill.action-pill-group.stand-fab-group--<corner>），
//     胶囊内子按钮（.stand-fab-pill-btn）无独立圆形边框、背景与投影。
import { createIconsIn } from '../utils.js';

const VALID_CORNERS = ['tl', 'tr', 'bl', 'bc', 'br'];
const BOTTOM_CORNERS = new Set(['bl', 'bc', 'br']);
const MOBILE_MAX_BOTTOM_PER_CORNER = 3;

function isMobileViewport() {
  if (typeof document !== 'undefined' && document.body?.classList.contains('mobile-layer')) return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(max-width: 768px)').matches;
  }
  return false;
}

/**
 * @typedef {{
 *   id?: string,
 *   icon?: string,
 *   text?: string,
 *   label?: string,
 *   title?: string,
 *   className?: string,
 *   pressed?: boolean,
 *   disabled?: boolean,
 *   hidden?: boolean,
 *   dataset?: Record<string, string>,
 *   onClick?: (e: MouseEvent, btn: HTMLButtonElement) => void,
 * }} ViewportFabItem
 */

/**
 * @param {ViewportFabItem} item
 * @param {'tl'|'tr'|'bl'|'bc'|'br'} corner
 * @param {boolean} isPillMember
 * @returns {HTMLButtonElement}
 */
function buildFabButton(item, corner, isPillMember) {
  // 预制元素臂（2026-12-11 双勾批）：调用方已有成品圆钮（自带 SVG 字形 / 事件 /
  // `data-chunk-action` 语义，例：diff 全量接受/拒绝），只要求并入本胶囊组合时用
  // `item.el` 交进来 —— 组合形态/角位/上限规则仍只有这一处实现，不复制第二套。
  const pre = item.el instanceof HTMLElement ? item.el : null;
  const btn = pre || document.createElement('button');
  if (!pre) btn.type = 'button';
  if (item.id) btn.id = item.id;
  const baseClass = isPillMember ? 'stand-fab-pill-btn' : `g2-fab stand-fab--${corner}`;
  for (const c of baseClass.split(' ')) btn.classList.add(c);
  if (item.className) for (const c of String(item.className).split(' ')) if (c) btn.classList.add(c);
  const aria = item.label || item.title || item.text || '';
  if (aria) {
    btn.title = item.title || aria;
    btn.setAttribute('aria-label', aria);
  }
  if (item.pressed !== undefined) btn.setAttribute('aria-pressed', item.pressed ? 'true' : 'false');
  if (item.disabled) btn.disabled = true;
  if (item.hidden) btn.hidden = true;
  if (item.dataset) {
    for (const [k, v] of Object.entries(item.dataset)) {
      btn.dataset[k] = v;
    }
  }
  if (pre) { if (typeof item.onClick === 'function') btn.addEventListener('click', (e) => item.onClick(e, btn)); return btn; }
  if (item.icon) {
    const ic = document.createElement('i');
    ic.setAttribute('data-lucide', item.icon);
    ic.setAttribute('aria-hidden', 'true');
    btn.appendChild(ic);
  } else if (item.text) {
    btn.textContent = item.text;
  }
  if (typeof item.onClick === 'function') {
    btn.addEventListener('click', (e) => item.onClick(e, btn));
  }
  return btn;
}

/**
 * 页面级「审阅动作组」挂载（单源；diffView 审阅面与 askEditReview 的 tab Diff 面共用）：
 * - 座位：`document.body`（与右侧 ask 胶囊组同一包含块）。挂卡片/pane 内则包含块是
 *   定位祖先，底缘被卡片高度捕获（实测 600 vs 734），已废。
 * - 均衡（作者令②「左右的按钮要保持均衡」）：右组纵位来自 askDock.js:1278 写在面板
 *   作用域的 `--ask-fab-bottom`（ask.css:68），body 层读不到该变量 ⇒ 一次性抄右组
 *   算出来的底距；不设定时器、不监听 —— 座位是静态部署的一部分。
 * - 门控：`update([])` 退场（组件整组移除，不留点了无事发生的圆钮）；每次重建后
 *   重新同步座位与点击（单源挂载器 setCorner 会重建节点，一次性挂的事件/内联样式
 *   会随之丢失）。
 *
 * @param {Array<object>} items
 * @param {{ groupClassName?: string, label?: string, onClick?: (e: MouseEvent) => void, hostId?: string, host?: HTMLElement|null }} [opts]
 */
export function mountPageActionFabs(items, opts = {}) {
  const groupClassName = opts.groupClassName || 'nf-dv-allbar';
  const onClick = typeof opts.onClick === 'function' ? opts.onClick : null;
  const label = opts.label || '';
  // 宿主 = 右侧胶囊组所在的那只 dock（`display:contents`，不影响本组是视口级 fixed），
  // 目的是**继承同一个 `--ask-fab-bottom`** —— 右组纵位的唯一真源（ask.css:68 定义、
  // askDock.js:1278 随底栏实测写入）。实测抄值会踩两坑：抄 CSS 声明值差 4px、抄
  // rect 差 7px（右组由宿主 JS 稍后再布局）——继承变量才随它一起变，零测量零定时器。
  const dock = document.querySelector('nf-ask-dock');
  const host = dock || document.body;
  let fabs = mountCornerFabs(host, { bl: items },
    { balanceBottom: false, maxPerCorner: 3, groupClassName });
  /** @type {HTMLElement|null} */
  let group = null;
  // 「页面级组只在**它所属的面可见时**在场」：组已脱离 pane，pane 被切走（display:none）
  // 后它仍会飘在别的页面上压住底带控件（实测压住 canvas-find-toggle）。ResizeObserver
  // 在隐藏/恢复时必发（尺寸→0/非 0），据此跟随，不轮询。
  const hostEl = opts.host || null;
  /** @type {ResizeObserver|null} */
  let ro = null;
  const applyVis = () => {
    if (!group) return;
    const live = !hostEl || (hostEl.isConnected && hostEl.getClientRects().length > 0);
    group.hidden = !live;
  };
  if (hostEl && typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => applyVis());
    ro.observe(hostEl);
  }
  const sync = () => {
    group = fabs ? (fabs.groups[0] || null) : null;
    if (!group) return;
    if (label) group.setAttribute('aria-label', label);
    // 归属标记：页面级组脱离了宿主 DOM，`data-nf-face-host` 是它**唯一**可追溯的归属
    // 证据（断言/取证据此区分同屏并存的多个面，不靠"第几枚"顺序猜）。
    if (opts.hostId) group.setAttribute('data-nf-face-host', opts.hostId);
    if (onClick) group.addEventListener('click', onClick);
    applyVis();
  };
  sync();
  return {
    get group() { return group; },
    /** @param {any} next */
    update(next) {
      if (!fabs) return;
      fabs.setCorner('bl', Array.isArray(next) ? next : []);
      sync();
    },
    destroy() {
      if (ro) { try { ro.disconnect(); } catch { /* noop */ } ro = null; }
      if (fabs) { try { fabs.destroy(); } catch { /* 页面级节点已摘除 */ } }
      fabs = null; group = null;
    },
  };
}

/**
 * 视角悬浮按钮挂载器（单源）：
 * - 同角 1 枚可见按钮 -> 标准圆形 `.g2-fab.stand-fab--<corner>`；
 * - 同角 2~3 枚可见按钮 -> 自动合并为无缝毛玻璃组合胶囊（`.stand-fab-group.is-pill.action-pill-group.stand-fab-group--<corner>`）。
 *
 * @param {HTMLElement} container
 * @param {Partial<Record<'tl'|'tr'|'bl'|'bc'|'br', Array<ViewportFabItem>>>} corners
 * @param {{ maxPerCorner?: number, mobileMaxBottomPerCorner?: number, balanceBottom?: boolean, groupClassName?: string }} [opts]
 */
export function mountCornerFabs(container, corners = {}, opts = {}) {
  const maxPerCorner = typeof opts.maxPerCorner === 'number' && opts.maxPerCorner > 0 ? opts.maxPerCorner : 3;
  const mobileMaxBottom = typeof opts.mobileMaxBottomPerCorner === 'number' && opts.mobileMaxBottomPerCorner > 0
    ? Math.min(MOBILE_MAX_BOTTOM_PER_CORNER, opts.mobileMaxBottomPerCorner)
    : MOBILE_MAX_BOTTOM_PER_CORNER;
  const balanceBottom = opts.balanceBottom === true;
  if (container && typeof getComputedStyle === 'function' && getComputedStyle(container).position === 'static') {
    container.style.position = 'relative';
  }

  /** @type {Record<string, Array<ViewportFabItem>>} */
  const cornerState = {};
  /** @type {Record<string, HTMLElement>} */
  const cornerNodes = {};

  const capFor = (corner) => (BOTTOM_CORNERS.has(corner) && isMobileViewport()
    ? Math.min(maxPerCorner, mobileMaxBottom)
    : maxPerCorner);

  const computeBalancedBottom = () => {
    const blAll = (Array.isArray(cornerState.bl) ? cornerState.bl : []).filter((i) => i && !i.hidden);
    const brAll = (Array.isArray(cornerState.br) ? cornerState.br : []).filter((i) => i && !i.hidden);
    const blCap = capFor('bl');
    const brCap = capFor('br');
    if (!balanceBottom) {
      return { bl: blAll.slice(0, blCap), br: brAll.slice(0, brCap) };
    }
    const bl = blAll.slice(0, blCap);
    const br = brAll.slice(0, brCap);
    const blExtra = blAll.slice(blCap);
    const brExtra = brAll.slice(brCap);
    while (blExtra.length && br.length < brCap) br.push(blExtra.shift());
    while (brExtra.length && bl.length < blCap) bl.push(brExtra.shift());
    if (bl.length >= 2 && br.length === 0 && brCap >= 1) br.push(bl.pop());
    else if (br.length >= 2 && bl.length === 0 && blCap >= 1) bl.push(br.pop());
    return { bl, br };
  };

  const renderCorner = (corner, overrideItems = null) => {
    if (cornerNodes[corner]) {
      cornerNodes[corner].remove();
      delete cornerNodes[corner];
    }
    const visibleItems = overrideItems
      ? overrideItems
      : (Array.isArray(cornerState[corner]) ? cornerState[corner].filter(Boolean) : [])
          .filter((item) => !item.hidden)
          .slice(0, capFor(corner));
    if (!visibleItems.length) return;

    if (visibleItems.length === 1) {
      const btn = buildFabButton(visibleItems[0], corner, false);
      container.appendChild(btn);
      cornerNodes[corner] = btn;
    } else {
      const group = document.createElement('div');
      // groupClassName：调用方既有选择器（例 `.nf-dv-allbar`）可继续锚定同一枚组合件，
      // 不因「改用单源挂载器」而改名断锚（判据/实拍选择器稳定性）。
      group.className = `stand-fab-group is-pill action-pill-group stand-fab-group--${corner}`
        + (opts.groupClassName ? ` ${opts.groupClassName}` : '');
      group.setAttribute('role', 'group');
      for (const item of visibleItems) {
        group.appendChild(buildFabButton(item, corner, true));
      }
      container.appendChild(group);
      cornerNodes[corner] = group;
    }
  };

  const renderBottomPair = () => {
    const { bl, br } = computeBalancedBottom();
    if (Array.isArray(cornerState.bl) || bl.length) renderCorner('bl', bl);
    const bcAll = (Array.isArray(cornerState.bc) ? cornerState.bc : [])
      .filter((item) => item && !item.hidden);
    if (Array.isArray(cornerState.bc) || bcAll.length) renderCorner('bc', bcAll.slice(0, capFor('bc')));
    if (Array.isArray(cornerState.br) || br.length) renderCorner('br', br);
  };

  for (const corner of VALID_CORNERS) {
    if (Array.isArray(corners[corner])) {
      cornerState[corner] = corners[corner];
      if (!BOTTOM_CORNERS.has(corner)) renderCorner(corner);
    }
  }
  renderBottomPair();

  const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 768px)')
    : null;
  const onViewportFlip = () => {
    renderBottomPair();
    if (typeof lucide !== 'undefined') createIconsIn(container);
  };
  if (mq) {
    if (mq.addEventListener) mq.addEventListener('change', onViewportFlip);
    else if (mq.addListener) mq.addListener(onViewportFlip);
  }

  if (typeof lucide !== 'undefined') createIconsIn(container);

  return {
    get groups() {
      return Object.values(cornerNodes);
    },
    /**
     * 更新指定角位的按钮列表并自动切换单钮圆形 / 多钮胶囊形态。
     * @param {'tl'|'tr'|'bl'|'bc'|'br'} corner
     * @param {Array<ViewportFabItem>} nextItems
     */
    setCorner(corner, nextItems) {
      if (!VALID_CORNERS.includes(corner)) return;
      cornerState[corner] = Array.isArray(nextItems) ? nextItems : [];
      if (BOTTOM_CORNERS.has(corner)) renderBottomPair();
      else renderCorner(corner);
      if (typeof lucide !== 'undefined') createIconsIn(container);
    },
    destroy() {
      if (mq) {
        if (mq.removeEventListener) mq.removeEventListener('change', onViewportFlip);
        else if (mq.removeListener) mq.removeListener(onViewportFlip);
      }
      for (const corner of Object.keys(cornerNodes)) {
        cornerNodes[corner]?.remove();
        delete cornerNodes[corner];
      }
    },
  };
}
