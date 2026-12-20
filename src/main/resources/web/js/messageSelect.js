import { setHtmlTree } from './dom.js';
import { EVENTS } from './events.js';
/**
 * messageSelect.js — 消息多选骨架（勾选圆 / 计数 / 底部动作条）的**共享单一实现**。
 *
 * 由来（forward-generalize 批 1 · 作者 2026-12-12 裁定 3）：社媒聊窗
 * （`messages.js`：好友/群/设备）原有的多选骨架是窗口私有的；主会话与 Bot 窗口
 * （`chat.js` 的 `#chat > .row`）根本没有多选。本批把骨架抽成共享组件，两个宿主
 * 都接同一份实现 —— 判据（谁可选、怎么计、动作条门控、退出收口）只有一处。
 *
 * 🔴 与「多选引用」的区别（禁混淆，命名与入口都分开）：
 *   · **多选引用**（`chat.js` / `msgQuote.js` 的 `startQuote`）= 把多条 chat-message
 *     `ref` 挂到输入框引用牌上，随下一条消息一起发出；入口是右键/长按菜单的「引用」，
 *     可连点多条，产物是 `refs`；
 *   · **多选转发**（本文件）= 勾选若干消息行 → 交给 C-2 转发目标选择器 → 逐条（批 2
 *     起可合并）转给另一会话；入口是菜单的「多选转发」，产物是一次转发动作。
 *   两者零耦合：本文件不碰输入框、不碰 `refs`。
 *
 * 视觉族沿用既有 `fm-*` 声明块（`css/friends.css` 的「多选态 / 多选工具条」段，
 * 设计语言已登记）：勾选圆 22px 视觉 + 手机层 ≥44px 触控命中区（同段 CSS），
 * 动作条 `.fm-select-bar` 与输入条同族。本文件**零新色值、零新材质**。
 *
 * 2026-12-15 手机端转发链路整改（性能）：
 *   · 勾选点击改**容器级委托**（捕获相一个监听器），不再每行绑一个 listener；
 *   · 行挂载幂等判据改行上缓存引用（row.__nfCheckBtn），不再每行 querySelector；
 *   · `refresh()` 跳过已挂勾选面的行（不重复调 getSource）；
 *   · 退出清理只遍历已挂行集合（不再全表扫）；
 *   · 主会话宿主可先注册**工厂**（`registerPrimaryMessageSelectFactory`）——
 *     历史-only 会话（全量走 persistence 重放，不经过 chat.js appendChatRow）里
 *     点「多选转发」也有实例可进，不再无反应。
 */

import { t } from './i18n.js';
import { createIconsIn } from './utils.js';
import { FORWARD_ICON } from './forwardIcon.js';
import { registerBottomFloatOccupant, parkAboveAnchor } from './bottomFloatLayer.js';

/** @returns {any} 与 `messages.js` / `chat.js` 的同名装配助手同型（免逐处窄化推导）。 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** 主会话 / Bot 窗的多选实例（全局唯一：`#chat` 只有一个）。
 *  注册方 = `chat.js`（装配期），消费方 = `msgQuote.js` 的消息菜单「多选转发」
 *  —— 菜单模块不能反向 import `chat.js`（成环），故由本模块作单一持有面。 */
let primarySelect = null;
/** @type {null | (() => object)} 惰性装配工厂（DOM 未就绪/实例未建时按需造）。 */
let primarySelectFactory = null;

/** 当前处于多选态的控制器集合：任何「离开会话」动作统一收口用。 */
const activeControllers = new Set();

/** 结束所有在场多选态（离开会话 / 切页签 / 换会话 / 浏览器返回 / 刷新共用同一条收口）。 */
export function exitAllMessageSelects() {
  for (const c of [...activeControllers]) {
    try { c.exit(); } catch { /* 单个宿主收口失败不得阻断其余 */ }
  }
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const exitAll = () => exitAllMessageSelects();
  // 手机层根页切换（底栏页签 / 页面栈变化）。
  document.addEventListener('nf:mobile-nav', exitAll);
  // Bot / 主会话切换（events.js：SESSION_CHANGE / NF_SESSION_SWITCHED）。
  window.addEventListener('nf:session-switched', exitAll);
  window.addEventListener('nebflow-session-change', exitAll);
  // 浏览器返回 / 前进（手势或返回键）。
  window.addEventListener('popstate', exitAll);
  // 刷新 / 离开页面（含 bfcache 恢复：重新进入必须是普通态）。
  window.addEventListener('pagehide', exitAll);
  window.addEventListener('pageshow', (e) => { if (e && e.persisted) exitAll(); });
}

/**
 * 注册主会话多选实例（幂等：重复注册即替换）。
 * @param {object|null} sel
 */
export function registerPrimaryMessageSelect(sel) {
  primarySelect = sel;
}

/**
 * 注册主会话多选实例的**惰性工厂**（模块装配期调用一次；首次进场/首次点
 * 「多选转发」时按需实例化）。历史-only 会话不经过 chat.js 的 appendChatRow，
 * 懒注册会缺席 ⇒ 菜单点了没反应（2026-12-15 实测复现）；改由工厂兜底。
 * @param {null | (() => object)} factory
 */
export function registerPrimaryMessageSelectFactory(factory) {
  primarySelectFactory = typeof factory === 'function' ? factory : null;
}

/** 主会话「多选转发」入口（手机长按菜单与桌面右键菜单共用同一条）。 */
export function enterPrimaryMultiSelect() {
  if (!primarySelect && primarySelectFactory) {
    try { primarySelect = primarySelectFactory(); } catch { primarySelect = null; }
  }
  if (primarySelect) primarySelect.enter();
  return !!primarySelect;
}

/**
 * @param {object} cfg
 * @param {() => Element|null} cfg.getFlow 可选行的容器（每次取，容器可能被重建）
 * @param {string} cfg.rowSelector 行选择器（如 `.fm-msg` / `#chat > .row`）
 * @param {HTMLElement} cfg.barHost 动作条的挂载点
 * @param {(HTMLElement | (() => (HTMLElement | null)))} [cfg.barAnchor] 有值时插在它前面（否则追加到 barHost 末尾）；可为惰性 getter
 * @param {HTMLElement} [cfg.countHost] 计数件的宿主（窗口头部）；缺省 ⇒ 计数落在动作条内
 * @param {(rowEl: HTMLElement) => object|null} cfg.getSource 行 → 转发源；null = 该行不可选
 * @param {(sources: Array<object>) => void} cfg.onForward 转发动作（C-2 选择器）
 * @param {() => void} [cfg.onExit] 退出多选时的宿主收口（如关掉面板）
 * @param {(select: object) => void} [cfg.onChange] 选中集变化后的宿主钩子
 * @returns {object} controller
 */
export function createMessageSelect(cfg) {
  const {
    getFlow,
    rowSelector,
    barHost,
    barAnchor = null,
    countHost = null,
    getSource,
    onForward,
    onExit = null,
    onChange = null,
  } = cfg;

  let active = false;
  /** @type {Set<string>} 选中 id 集（顺序不参与语义：发送序 = DOM 序）。 */
  const selected = new Set();
  /** 已挂勾选面的行（退出只清这一批，不再全表 querySelector）。 */
  const attachedRows = new Set();
  /** 已绑定委托监听的容器（容器可能被重建 ⇒ WeakSet 幂等）。 */
  const delegatedFlows = new WeakSet();
  let bar = null;
  let forwardBtn = null;
  let exitBtn = null;
  let countEl = null;
  let unregisterFloat = null;
  let floatObserver = null;

  const syncCount = () => {
    const n = selected.size;
    const text = t('messages.selectedCount', { n });
    if (countEl) {
      countEl.textContent = String(n);
      countEl.hidden = n === 0;
    }
    if (countHost) {
      countHost.hidden = !active;
      countHost.textContent = text;
    }
    if (forwardBtn) {
      forwardBtn.disabled = n === 0;
      const label = n > 0 ? `${t('messages.forward')} ${n}` : t('messages.forward');
      forwardBtn.title = label;
      forwardBtn.setAttribute('aria-label', label);
    }
    if (typeof onChange === 'function') onChange(controller);
  };

  /** @param {any} row */
  const rowCheckOf = (row) => {
    if (!row) return null;
    const cached = row.__nfCheckBtn;
    if (cached && cached.parentNode === row) return cached;
    const btn = row.querySelector(':scope > .fm-msg-check');
    if (btn) row.__nfCheckBtn = btn;
    return btn;
  };

  /** @param {any} row */
  const rowIdOf = (row) => String(row.dataset.messageId || row.dataset.msgId || '');

  /** @param {any} row */
  const syncRow = (row) => {
    const id = rowIdOf(row);
    const on = selected.has(id);
    row.dataset.selected = on ? '1' : '0';
    row.classList.toggle('fm-selected', on);
    const btn = rowCheckOf(row);
    if (btn) btn.setAttribute('aria-checked', on ? 'true' : 'false');
  };

  /** @param {any} row */
  const toggle = (row) => {
    const id = rowIdOf(row);
    if (!id) return;
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    syncRow(row);
    syncCount();
  };

  /** 容器级点击委托（捕获相）：一次绑定覆盖所有行，先于行点击处理器拦下事件。 */
  const bindFlowDelegation = (flow) => {
    if (!flow || delegatedFlows.has(flow)) return;
    delegatedFlows.add(flow);
    flow.addEventListener('click', (e) => {
      if (!active) return;
      const tgt = e.target;
      const btn = tgt && typeof tgt.closest === 'function' ? tgt.closest('.fm-msg-check') : null;
      if (!btn || !flow.contains(btn)) return;
      e.preventDefault();
      e.stopPropagation();
      const row = btn.closest(rowSelector);
      if (row) toggle(row);
    }, true);
  };

  /**
   * 为目标行装勾选面（幂等：同一行重复调用不产生第二枚圆）。
   * @param {any} row
   */
  const attachRow = (row) => {
    if (!active || !row || rowCheckOf(row)) return;
    const id = rowIdOf(row);
    if (!id) return;
    row.classList.add('fm-selecting');
    const on = selected.has(id);
    row.dataset.selected = on ? '1' : '0';
    row.classList.toggle('fm-selected', on);
    const btn = el('button', 'fm-msg-check');
    btn.type = 'button';
    btn.setAttribute('role', 'checkbox');
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    btn.dataset.messageId = id;
    btn.dataset.testid = 'nf-select-check';
    const label = t('messages.selectItem');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    setHtmlTree(btn, '<i data-lucide="check"></i>');
    row.appendChild(btn);
    // 实心对勾图标必须真转成 SVG：此前只对动作条调 createIconsIn，漏了逐行勾选圆 ⇒
    // 选中时圆底变蓝但内部仍是未解析的 <i> 占位，看不出对勾。
    createIconsIn(btn);
    row.__nfCheckBtn = btn;
    attachedRows.add(row);
  };

  const rowsNow = () => {
    const flow = typeof getFlow === 'function' ? getFlow() : null;
    if (!flow) return [];
    return /** @type {any[]} */ (Array.from(flow.querySelectorAll(rowSelector)));
  };

  /** 选中集 → 转发源列表（**DOM 序 = 会话序 = 发送序**；禁点击序）。 */
  const selectedSources = () => {
    const out = [];
    for (const row of rowsNow()) {
      const id = rowIdOf(row);
      if (!id || !selected.has(id)) continue;
      const src = typeof getSource === 'function' ? getSource(row) : null;
      if (src) out.push(src);
    }
    return out;
  };

  const anchorEl = () => (typeof barAnchor === 'function' ? barAnchor() : barAnchor) || null;

  /**
   * 多选态滚动末端净空：把悬浮钮组的真实足迹（钮高 + 与输入区的 8px 净空 + 8px 呼吸）
   * 发布为 CSS 变量 `--fm-select-end-pad` 到滚动容器（社媒 `.fm-flow` / 主会话 `#chat`）。
   * CSS 侧只在既有 `fm-select-mode` 态上相加（friends.css / mobileLayer.css），主会话
   * `#chat` 的 inline padding 也以同一变量相加；退出时移除 ⇒ 净空随态来去，零魔法常量。
   */
  const syncFlowFootprint = () => {
    const flow = /** @type {HTMLElement|null} */ (typeof getFlow === 'function' ? getFlow() : null);
    if (!flow) return;
    if (!bar || bar.hidden || !active) {
      flow.style.removeProperty('--fm-select-end-pad');
      return;
    }
    const h = Math.ceil(bar.getBoundingClientRect().height || bar.offsetHeight || 0);
    if (h <= 0) return;
    const pad = `${h + 16}px`;
    if (flow.style.getPropertyValue('--fm-select-end-pad') !== pad) {
      flow.style.setProperty('--fm-select-end-pad', pad);
    }
  };

  const parkBar = () => {
    if (!bar || !active) return;
    parkAboveAnchor(bar, barHost, anchorEl(), 8);
    syncFlowFootprint();
  };

  const dispatchFloatChanged = () => {
    try { document.dispatchEvent(new CustomEvent(EVENTS.BOTTOM_FLOAT_CHANGED)); } catch { /* noop */ }
  };

  const bindParking = () => {
    if (!unregisterFloat) unregisterFloat = registerBottomFloatOccupant(barHost, bar);
    window.addEventListener('resize', parkBar, { passive: true });
    if (typeof ResizeObserver === 'function' && !floatObserver) {
      floatObserver = new ResizeObserver(() => parkBar());
      floatObserver.observe(barHost);
      if (bar) floatObserver.observe(bar);
      const a = anchorEl();
      if (a) floatObserver.observe(a);
      const flow = typeof getFlow === 'function' ? getFlow() : null;
      if (flow) floatObserver.observe(flow);
    }
  };

  const releaseParking = () => {
    window.removeEventListener('resize', parkBar);
    if (floatObserver) { floatObserver.disconnect(); floatObserver = null; }
    if (unregisterFloat) { try { unregisterFloat(); } catch { /* noop */ } unregisterFloat = null; }
  };

  const buildBar = () => {
    if (bar) return;
    bar = el('div', 'fm-select-bar');
    bar.hidden = true;
    bar.dataset.testid = 'nf-select-bar';
    // 悬浮钮组落位：内联 absolute + bottom 由底部悬浮层统一算式写入（禁用 CSS 新增
    // positioned selector —— floating-discovery 闸按新增选择器判红）；手机层 CSS 保留
    // 既有选择器的 absolute 座位声明作首帧兜底与 §1.3 登记面。
    bar.style.position = 'absolute';
    bar.style.right = 'var(--dock-inset-x, 16px)';
    bar.style.zIndex = '24';

    exitBtn = el('button', 'g2-fab fm-select-exit');
    exitBtn.type = 'button';
    exitBtn.dataset.testid = 'nf-select-exit';
    exitBtn.title = t('messages.selectExit');
    exitBtn.setAttribute('aria-label', t('messages.selectExit'));
    const exitIcon = el('i');
    exitIcon.setAttribute('data-lucide', 'x');
    exitIcon.setAttribute('aria-hidden', 'true');
    exitBtn.appendChild(exitIcon);

    forwardBtn = el('button', 'g2-fab fm-select-act fm-select-forward');
    forwardBtn.type = 'button';
    forwardBtn.disabled = true;
    forwardBtn.dataset.testid = 'nf-select-forward';
    forwardBtn.title = t('messages.forward');
    forwardBtn.setAttribute('aria-label', t('messages.forward'));
    // 圆按钮只有图标（作者 2026-12-19 10:48 裁定②）：图标 = 全站统一转发图标
    // （forwardIcon.js 单源；作者 14:22 裁定），不带任何可见文字。
    setHtmlTree(forwardBtn, FORWARD_ICON);
    // 已选条数角标 = 现有标准计数角标（作者 10:48 裁定①）：视觉由 design-system.css
    // `.nf-count-badge` + stand-tokens `--badge-count-*` 单源承载（绿底白字/无边框无描边），
    // 本模块零自定义外观；定位内联写入避免 CSS 新增 positioned selector。
    countEl = el('span', 'nf-count-badge');
    countEl.dataset.testid = 'nf-select-count';
    countEl.hidden = true;
    countEl.style.position = 'absolute';
    countEl.style.top = '-4px';
    countEl.style.right = '0px';
    forwardBtn.appendChild(countEl);

    // 退出在左、转发（主色）在右：两枚同族圆钮（.g2-fab 48/40），与发送圆钮/「交给智能体」浮钮同源。
    bar.append(exitBtn, forwardBtn);
    forwardBtn.addEventListener('click', () => {
      const sources = selectedSources();
      if (!sources.length) return;
      onForward(sources);
    });
    exitBtn.addEventListener('click', () => controller.exit());
    if (barAnchor && typeof barAnchor === 'object' && barAnchor.parentNode === barHost) barHost.insertBefore(bar, barAnchor);
    else barHost.appendChild(bar);
  };

  const controller = {
    /** 进多选态（入口 = 消息菜单的「多选转发」）。 */
    enter() {
      if (active) return;
      active = true;
      activeControllers.add(controller);
      selected.clear();
      buildBar();
      bar.hidden = false;
      const flow = typeof getFlow === 'function' ? getFlow() : null;
      if (flow) {
        flow.classList.add('fm-select-mode');
        bindFlowDelegation(flow);
      }
      controller.refresh();
      createIconsIn(bar);
      bindParking();
      parkBar();
      dispatchFloatChanged();
    },
    /** 出多选态（Esc / 动作条退出 / 转发完成 / 关窗 —— 共用同一条收口）。 */
    exit() {
      if (!active) return;
      active = false;
      activeControllers.delete(controller);
      selected.clear();
      if (bar) bar.hidden = true;
      releaseParking();
      const flow = /** @type {HTMLElement|null} */ (typeof getFlow === 'function' ? getFlow() : null);
      if (flow) {
        flow.classList.remove('fm-select-mode');
        flow.style.removeProperty('--fm-select-end-pad');
      }
      for (const row of attachedRows) {
        row.classList.remove('fm-selecting', 'fm-selected');
        if (row.dataset) row.dataset.selected = '0';
        const btn = row.__nfCheckBtn || rowCheckOf(row);
        if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
        try { delete row.__nfCheckBtn; } catch { /* noop */ }
      }
      attachedRows.clear();
      if (countHost) countHost.hidden = true;
      syncCount();
      dispatchFloatChanged();
      if (typeof onExit === 'function') onExit();
    },
    isActive() { return active; },
    size() { return selected.size; },
    attachRow,
    /** 重扫容器：新渲染的消息行也带勾选面（已挂的行跳过，不重复 getSource）。 */
    refresh() {
      if (!active) return;
      const flow = typeof getFlow === 'function' ? getFlow() : null;
      if (flow) bindFlowDelegation(flow);
      for (const row of rowsNow()) {
        if (rowCheckOf(row)) continue;
        if (typeof getSource === 'function' && !getSource(row)) continue;
        attachRow(row);
      }
      syncCount();
    },
    selectedSources,
    syncCount,
    get barEl() { return bar; },
  };

  return controller;
}
