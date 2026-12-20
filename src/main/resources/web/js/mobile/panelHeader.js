// panelHeader.js — 手机面板顶栏（悬浮胶囊形态）共享工厂（单源）。
//
// 作者令（2026-11-30 23:02 反馈 IMG_2117 + 23:47 指定标准参照 = 个人主页）：
// 详情页标准顶栏 = 左 48 圆悬浮返回键 + 居中玻璃胶囊页名 + 右动作槽——此前
// navController.buildSection 一处内联、收藏页又自建一套（.cfp-bar 朴素 ‹ +
// 居中标题），「各页各画一套」没有闸能拦。本模块把顶栏 DOM 结构收成唯一落点：
//   · navController.buildSection（全部 push 详情页）经本工厂挂顶栏；
//   · canvasFavoritesPage（收藏页 overlay）经本工厂挂顶栏；
//   · 单源闸 scripts/check-panel-header-single-source.mjs 钉死「DOM 构造只许
//     在本文件」（className 赋值形态；注释与只读 query 不算）。
// 样式（几何/玻璃材质）不在此处 —— 仍由 mobileLayer.css 的既有块承担
// （.mobile-page-header / .mobile-back-btn / .mobile-panel-capsule /
// .mobile-panel-actions，body.mobile-layer 作用域），本工厂只保证结构同源。
//
// 模块纪律：叶子模块（只 import i18n / utils；禁 import navController ——
// navController 反向消费本工厂，静态互引会触发 check-circular）。
import { t } from '../i18n.js';
import { createIconsIn } from '../utils.js';
import { h, setHtmlTree } from '../dom.js';
export { mountCornerFabs } from '../components/viewportFabs.js';

/**
 * 单颗返回键（单源构造原语）：页面壳顶栏与 navController 的注入返回钮
 * （.mobile-back-injected，拆层移除）共用同一颗按钮的构造出口。
 * @param {{ onBack?: () => void, extraClass?: string, dataset?: Record<string, string> }} [opts]
 * @returns {HTMLButtonElement} .mobile-back-btn.g2-fab（chevron-left）
 */
export function buildPanelBackButton({ onBack, extraClass = '', dataset } = {}) {
  const back = document.createElement('button');
  back.type = 'button';
  back.className = `mobile-back-btn g2-fab${extraClass ? ` ${extraClass}` : ''}`;
  back.title = t('nav.back');
  back.setAttribute('aria-label', t('nav.back'));
  back.appendChild(h('i', { 'data-lucide': 'chevron-left' }));
  if (dataset) for (const [k, v] of Object.entries(dataset)) back.dataset[k] = v;
  back.addEventListener('click', () => { if (onBack) onBack(); });
  return back;
}

/**
 * 构建居中标题胶囊（单源构造原语）：页面壳顶栏与弹层（popSheet / bgAgentMobileChrome）
 * 共用同一枚 .mobile-panel-capsule.nf-glass。
 * 文案落内层文本盒 `.mobile-panel-capsule-text`：两行封顶（-webkit-line-clamp: 2）
 * 挂在该盒上（mobileLayer.css 单源）；flex 垂直居中仍由胶囊本体承担。
 * @param {string} [label]
 * @returns {HTMLDivElement}
 */
export function buildPanelTitleCapsule(label = '') {
  const capsule = document.createElement('div');
  capsule.className = 'mobile-panel-capsule nf-glass';
  const text = document.createElement('span');
  text.className = 'mobile-panel-capsule-text';
  text.textContent = label;
  capsule.appendChild(text);
  return capsule;
}

/**
 * 更新标题胶囊文案（单源写法）：写进内层文本盒以保留两行封顶；无内盒（调用方
 * 自建了别的子节点）时回落写胶囊本身。
 * @param {Element|null|undefined} capsule
 * @param {string} [label]
 */
export function setPanelTitleCapsuleText(capsule, label = '') {
  if (!capsule) return;
  const text = capsule.querySelector(':scope > .mobile-panel-capsule-text');
  if (text) text.textContent = label;
  else capsule.textContent = label;
}

/**
 * 更新标题胶囊文案为「已转义词元 HTML」（录制文稿页把标题按空格切成不可拆词元时用）：
 * 内层文本盒 `.mobile-panel-capsule-text` 仍由本工厂唯一构造，调用方只给词元串。
 * @param {Element|null|undefined} capsule
 * @param {string} [innerHtml] 已转义的词元 HTML（不含内层文本盒本身）
 */
export function setPanelTitleCapsuleHtml(capsule, innerHtml = '') {
  if (!capsule) return;
  // 组件契约 R5：经 dom.setHtmlTree（DOMParser(text/html) → importNode → replaceChildren）
  // 落地，子树/属性/文本与 innerHTML 逐字相同，不写裸 innerHTML 赋值。
  setHtmlTree(capsule, `<span class="mobile-panel-capsule-text">${innerHtml || ''}</span>`);
}

/**
 * 构建面板页顶栏。
 * @param {{ label?: string, onBack?: () => void, extraClass?: string, actions?: Array<Node|null> }} [opts]
 *   label：页名（空串 = 仅返回键的详情页顶栏，如 canvas 页详情）；
 *   onBack：返回键回调（页面壳 = backOut()；收藏页 = 关页）；
 *   extraClass：页面壳差档类（如 me 页的 sp-panel-header）；
 *   actions：右动作槽成员（单圆钮；收藏页批 2026-12-05 首个消费方 = 搜索钮）。
 *     缺省 = 空槽（既有全部调用点零变化：槽 DOM 仍由本工厂建，落位/指针归 CSS）。
 * @returns {HTMLDivElement} .mobile-page-header 零高带（子件绝对悬浮）
 */
export function buildPanelPageHeader({ label = '', onBack, extraClass = '', actions = null } = {}) {
  const head = document.createElement('div');
  head.className = `mobile-page-header ds-chrome-band${extraClass ? ` ${extraClass}` : ''}`;

  head.append(buildPanelBackButton({ onBack }));

  if (label) {
    // 居中胶囊页名 + 右动作槽（槽留空 = 预留位，几何由 CSS 承担）。
    const capsule = buildPanelTitleCapsule(label);
    const slot = document.createElement('div');
    slot.className = 'mobile-panel-actions';
    // 动作槽成员由调用方给（单圆钮 = 调用方自己按 .g2-fab 族造；工厂只管槽位）。
    if (Array.isArray(actions)) for (const node of actions) if (node) slot.appendChild(node);
    head.append(capsule, slot);
  }

  if (typeof lucide !== 'undefined') createIconsIn(head);
  return head;
}
