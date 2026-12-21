import { statusIcon } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import { createUiButton } from '../uiKit.js';
import { buildPanelPageHeader } from '../mobile/panelHeader.js';
import { registerOverlayBack } from '../gesture/backSwipe.js';
import { mountCornerFabs } from './viewportFabs.js';
import { t } from '../i18n.js';

/**
 * Create a settings-aligned grouped section card:
 * `.profile-sec` > `.set-card.profile-set-card` > `.set-group[role="group"]`
 * @param {string} [extraClass]
 * @returns {{ sec: HTMLDivElement, card: HTMLDivElement, group: HTMLDivElement }}
 */
export function createProfileSectionCard(extraClass = '') {
  const sec = document.createElement('div');
  sec.className = 'profile-sec';
  const card = document.createElement('div');
  card.className = `set-card profile-set-card${extraClass ? ` ${extraClass}` : ''}`;
  const group = document.createElement('div');
  group.className = 'set-group';
  group.setAttribute('role', 'group');
  card.appendChild(group);
  sec.appendChild(card);
  return { sec, card, group };
}

/**
 * Create a left-right single-row setting item (icon + single-line label on left, right-aligned control on right).
 * @param {{
 *   icon?: string,
 *   title: string,
 *   ctrlEl?: HTMLElement|null,
 *   hint?: string,
 *   extraClass?: string,
 *   dataset?: Record<string, string>,
 *   labelId?: string,
 * }} opts
 * @returns {{ frag: DocumentFragment, row: HTMLDivElement, labelEl: HTMLSpanElement, ctrlWrap: HTMLSpanElement|null }}
 */
export function createProfileSettingRow({
  icon = '',
  title,
  ctrlEl = null,
  hint = '',
  extraClass = '',
  dataset = {},
  labelId = '',
}) {
  const frag = document.createDocumentFragment();
  const row = document.createElement('div');
  row.className = `set-row sp-panel-row profile-card-row${extraClass ? ` ${extraClass}` : ''}`;
  for (const [k, v] of Object.entries(dataset)) {
    if (v !== undefined && v !== null) row.dataset[k] = String(v);
  }
  if (icon) {
    const ic = document.createElement('span');
    ic.className = 'set-nav-ic';
    ic.setAttribute('aria-hidden', 'true');
    setHtmlTree(ic, statusIcon(icon, 16));
    row.appendChild(ic);
  }
  const labelEl = document.createElement('span');
  labelEl.className = 'set-row-label';
  if (labelId) labelEl.id = labelId;
  labelEl.title = title;
  labelEl.textContent = title;
  row.appendChild(labelEl);

  let ctrlWrap = null;
  if (ctrlEl) {
    ctrlWrap = document.createElement('span');
    ctrlWrap.className = 'set-row-ctrl';
    ctrlWrap.appendChild(ctrlEl);
    row.appendChild(ctrlWrap);
  }
  frag.appendChild(row);
  if (hint) {
    const hintEl = document.createElement('div');
    hintEl.className = 'set-row-hint';
    hintEl.textContent = hint;
    frag.appendChild(hintEl);
  }
  return { frag, row, labelEl, ctrlWrap };
}

/**
 * Create a settings-style navigation row (icon + label on left, summary value + chevron on right).
 * @param {{
 *   icon?: string,
 *   title: string,
 *   value?: string,
 *   onClick?: () => void,
 *   extraClass?: string,
 *   dataset?: Record<string, string>,
 * }} opts
 * @returns {{ btn: HTMLButtonElement, labelEl: HTMLSpanElement, valEl: HTMLSpanElement }}
 */
export function createProfileNavRow({
  icon = '',
  title,
  value = '',
  onClick,
  extraClass = '',
  dataset = {},
}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `set-nav profile-card-nav${extraClass ? ` ${extraClass}` : ''}`;
  for (const [k, v] of Object.entries(dataset)) {
    if (v !== undefined && v !== null) btn.dataset[k] = String(v);
  }
  if (icon) {
    const ic = document.createElement('span');
    ic.className = 'set-nav-ic';
    ic.setAttribute('aria-hidden', 'true');
    setHtmlTree(ic, statusIcon(icon, 16));
    btn.appendChild(ic);
  }
  const labelEl = document.createElement('span');
  labelEl.className = 'set-nav-label';
  labelEl.title = title;
  labelEl.textContent = title;
  const valEl = document.createElement('span');
  valEl.className = 'set-nav-val';
  if (value) {
    valEl.textContent = value;
    valEl.title = value;
  }
  const chev = document.createElement('span');
  chev.className = 'set-nav-chev';
  chev.setAttribute('aria-hidden', 'true');
  setHtmlTree(chev, statusIcon('chevron-right', 16));
  btn.append(labelEl, valEl, chev);
  if (typeof onClick === 'function') btn.addEventListener('click', onClick);
  return { btn, labelEl, valEl };
}

/**
 * Create a standalone bottom danger card with one or more full-width red action rows.
 * @param {Array<{ label: string, action?: string, className?: string, onClick?: (btn: HTMLButtonElement) => void }>} items
 * @param {string} [extraCardClass]
 * @returns {{ sec: HTMLDivElement, card: HTMLDivElement, group: HTMLDivElement, buttons: HTMLButtonElement[] }}
 */
export function createProfileDangerCard(items = [], extraCardClass = '') {
  const { sec, card, group } = createProfileSectionCard(
    `profile-danger-card${extraCardClass ? ` ${extraCardClass}` : ''}`
  );
  const buttons = [];
  for (const item of items) {
    if (!item || !item.label) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `profile-danger-btn${item.className ? ` ${item.className}` : ''}`;
    if (item.action) btn.dataset.pfAction = item.action;
    btn.textContent = item.label;
    if (typeof item.onClick === 'function') {
      btn.addEventListener('click', () => item.onClick(btn));
    }
    group.appendChild(btn);
    buttons.push(btn);
  }
  return { sec, card, group, buttons };
}

/**
 * Open a standard Profile Card subpage (desktop embedded with `<` header, mobile `buildPanelPageHeader`).
 * @param {{
 *   id: string,
 *   title: string,
 *   isMobile: boolean,
 *   subpagePrefix?: string,
 *   shellClass?: string,
 *   subpageModalClass?: string,
 *   modal: HTMLElement,
 *   modalFrameEl?: HTMLElement|null,
 *   fabBarSelector?: string,
 *   cornerFabs?: { bl?: Array<object>, br?: Array<object> } | null,
 *   saveFab?: { label?: string, onClick: () => void | Promise<void>, isDisabled?: () => boolean } | null,
 *   mountBody: (container: HTMLElement) => void,
 *   onEnter?: (hostEl: HTMLElement) => ({ destroy?: () => void } | null | void),
 *   onLeave?: () => void,
 *   getActive: () => ({ id: string, close: () => void } | null),
 *   setActive: (next: { id: string, close: () => void } | null) => void,
 * }} opts
 *   `cornerFabs` = 子页卡内拐角圆钮（task#4749 终审 修改意见 b：bl = 源码切换等
 *   调用方项）；`saveFab` = 右下角圆形悬浮保存钮（修改意见 e，编辑视图传、只读
 *   视图不传）。父面板 ×/✓ 药丸底栏在子页期间隐藏（修改意见：底部叉号退役）。
 */
export function openProfileSubPage({
  id,
  title,
  isMobile,
  subpagePrefix = 'profile',
  shellClass = 'profile-card-ap-shell',
  subpageModalClass = 'bot-modal bot-profile-modal profile-card-ap-shell profile-subpage-panel',
  modal,
  modalFrameEl = null,
  fabBarSelector = '.ui-panel-fab-bar',
  cornerFabs = null,
  saveFab = null,
  mountBody,
  onEnter,
  onLeave,
  getActive,
  setActive,
}) {
  getActive()?.close?.();
  // 拐角 FAB 项（task#4749 终审 作者令 2026-12-14 09:54 修改意见 b/e）：子页**自带**
  // 圆形悬浮钮——br = 保存（编辑视图，saveFab 选项传入；只读视图不传即无），
  // bl = 调用方项（Bot Soul 的 <> 源码切换经 cornerFabs.bl 传入）。父面板的
  // ×/✓ 药丸底栏在子页打开期间隐藏（closeSub 还原）——底部叉号退役（作者令）。
  // 🔴 手机腿补齐（基线缺口 2026-12-21 修）：cornerItems 构造原在桌面分支内，
  //    手机分支从未 mountCornerFabs ⇒ cornerFabs/saveFab 在移动端被静默丢弃
  //    ——Soul/Memory 子页 hideToolbar 下无源码切换钮（Bot 资料页手机端无法进
  //    源码编辑）、intro/好友备注子页无保存钮。挂载器自带移动端角落配额与
  //    合并逻辑（viewportFabs.js capFor），两端同源挂载。
  const cornerItems = {
    bl: Array.isArray(cornerFabs?.bl) ? cornerFabs.bl : [],
    br: [],
  };
  if (saveFab) {
    cornerItems.br.push({
      id: `${subpagePrefix}-save-fab`,
      icon: 'check',
      label: saveFab.label || t('profile.save') || '保存',
      title: saveFab.label || t('profile.save') || '保存',
      className: 'profile-subpage-save-fab ui-fab-primary',
      onClick: () => { if (saveFab.isDisabled?.()) return; void saveFab.onClick(); },
    });
  }
  if (isMobile) {
    const subEl = document.createElement('section');
    subEl.className = 'mobile-subpage profile-mobile-subpage';
    subEl.dataset.subpage = `${subpagePrefix}-${id}`;
    subEl.setAttribute('role', 'dialog');
    subEl.setAttribute('aria-modal', 'true');
    subEl.setAttribute('aria-label', title);

    const scrollEl = document.createElement('div');
    scrollEl.className = `mobile-subpage-scroll ${shellClass}`;
    mountBody(scrollEl);

    let subFabs = null;
    let subBack = null;
    const closeSub = () => {
      const cur = getActive();
      if (!cur || cur.id !== id) return;
      setActive(null);
      subBack?.release?.();
      subFabs?.destroy?.();
      subFabs = null;
      onLeave?.();
      subEl.remove();
    };

    const subHeader = buildPanelPageHeader({ label: title, onBack: closeSub });
    subEl.append(subHeader, scrollEl);
    subFabs = mountCornerFabs(subEl, cornerItems);
    subFabs = onEnter?.(subEl) || subFabs;
    document.body.appendChild(subEl);
    subBack = registerOverlayBack(`${subpagePrefix}-${id}`, closeSub, subEl);
    setActive({ id, close: closeSub });
    return;
  }

  if (!modalFrameEl) return;
  const subPanel = document.createElement('div');
  subPanel.className = subpageModalClass;
  subPanel.dataset.profileSubpage = id;

  // 拐角 FAB（task#4749 终审 作者令 2026-12-14 09:54 修改意见 b/e）：子页**自带**
  // 圆形悬浮钮——br = 保存（编辑视图，saveFab 选项传入；只读视图不传即无），
  // bl = 调用方项（Bot Soul 的 <> 源码切换经 cornerFabs.bl 传入）。父面板的
  // ×/✓ 药丸底栏在子页打开期间隐藏（closeSub 还原）——底部叉号退役（作者令）。
  /** @type {{ destroy?: () => void } | null} */
  let subFabs = null;
  /** @type {{ release?: () => void } | null} */
  let subBack = null;
  let saveFabRaf = 0;
  const actionsBarEl = fabBarSelector ? /** @type {HTMLElement|null} */ (modalFrameEl.querySelector(fabBarSelector)) : null;
  const closeSub = () => {
    const cur = getActive();
    if (!cur || cur.id !== id) return;
    setActive(null);
    subBack?.release?.();
    subFabs?.destroy?.();
    subFabs = null;
    cancelAnimationFrame(saveFabRaf);
    saveFabRaf = 0;
    if (actionsBarEl) actionsBarEl.style.display = '';
    onLeave?.();
    subPanel.remove();
    modal.hidden = false;
  };

  const subHeader = document.createElement('div');
  subHeader.className = 'profile-modal-header profile-subpage-header';
  const backBtn = createUiButton({
    icon: 'chevron-left',
    label: t('nav.back') || '返回',
    title: t('nav.back') || '返回',
    variant: 'glass',
    iconOnly: true,
    className: 'ui-close-btn profile-subpage-back-btn',
    onClick: closeSub,
  });
  // 面板名 = 居中胶囊（作者令修改意见 f）：‹ 返回占左，胶囊绝对居中（与插件等
  // 标准面板的居中标题同一形态），不再用裸 h3 左置。
  const subTitleEl = document.createElement('div');
  subTitleEl.className = 'profile-subpage-title-pill';
  subTitleEl.textContent = title;
  subHeader.append(backBtn, subTitleEl);

  const subBody = document.createElement('div');
  subBody.className = 'profile-subpage-body';
  mountBody(subBody);
  subPanel.append(subHeader, subBody);

  modal.hidden = true;
  if (actionsBarEl) actionsBarEl.style.display = 'none';
  modalFrameEl.insertBefore(subPanel, actionsBarEl || null);

  subFabs = mountCornerFabs(subPanel, cornerItems);
  // 保存钮禁用态视觉同步（验收退回 ② 2026-12-14）：isDisabled() 不只是点击守卫
  // ——每帧镜像到按钮 disabled/aria-disabled ⇒ 未修改灰显不可点（.profile-subpage-
  // save-fab:disabled 灰显面），修改后复亮；保存在途沿用调用方在途门。子页生命
  // 周期内 rAF 自旋（单按钮布尔判定），closeSub 取消。
  const saveFabBtn = saveFab ? /** @type {HTMLButtonElement|null} */ (subPanel.querySelector(`#${subpagePrefix}-save-fab`)) : null;
  const syncSaveFab = () => {
    if (!saveFabBtn || !saveFabBtn.isConnected) return;
    const off = !!saveFab.isDisabled?.();
    if (saveFabBtn.disabled !== off) saveFabBtn.disabled = off;
    saveFabBtn.setAttribute('aria-disabled', off ? 'true' : 'false');
    saveFabRaf = requestAnimationFrame(syncSaveFab);
  };
  if (saveFabBtn) syncSaveFab();
  subFabs = onEnter?.(subPanel) || subFabs;
  // Esc/返回链（task#4749 阶段 2）：桌面腿与手机腿（:230）同一条注册——子页在
  // backSwipe 栈顶 ⇒ Esc / 返回手势**先退子页**再关父面板；release 由 closeSub
  // 收口。此前桌面腿不注册 ⇒ 栈顶停在本面板的注册上，Esc 一次关掉整个面板
  // （子页先退语义在桌面从未真正生效——基线既有缺口，本批随并回补齐）。
  subBack = registerOverlayBack(`${subpagePrefix}-${id}`, closeSub, subPanel);
  setActive({ id, close: closeSub });
}
