// searchFieldShell.js — 搜索输入行壳（icon + input + clear）与图标/清空件的叶子单源。
//
// 从 socialSearchCore.js 拆出（2026-12-17，基线红清理）：forwardPicker.js 只需要
// buildFieldShell，却经 socialSearchCore → messages.js → forwardPicker.js 形成静态环
// （scripts/check-circular.mjs 红）。本模块只依赖 i18n + searchFieldGuard（无业务环）。

import { t } from './i18n.js';
import {
  createSearchForm, hardenSearchInput, setSearchValue, installSearchAutofillGuard,
} from './searchFieldGuard.js';

// ── 搜索字段部件（两端同 markup：shell 类 .sf-field + .nf-glass 材质）──────
// 几何/材质单源 = css/searchField.css（--sfs-* 令牌 + .sf-field 组件）；
// 手机侧由 css/mobileSearchFlat.css 消费同一组令牌（mobileLayer.css 本批
// 冻结不动 —— 见 searchField.css 头注「差异点」段）。

/** 居左搜索图标（lucide search，尺寸/字色归 .sf-field 图标档）。 */
export function buildSearchIcon() {
  const ic = document.createElement('i');
  ic.setAttribute('data-lucide', 'search');
  ic.setAttribute('aria-hidden', 'true');
  return ic;
}

/** 清空键：清输入 ⇒ 走与键入同一条 input 处理腿（单一驱动，零第二套复位逻辑），
 *  清完回焦输入框。shell 上的 .has-text 由 buildFieldShell 的 input 监听驱动，
 *  这里**不再**手工摘类（旧实现在此另写一次 = 第二套复位逻辑；值经
 *  searchFieldGuard.setSearchValue 改并派发，防自动填充守卫放行同一条腿）。 */
export function buildSearchClear(input, shell) {
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'sf-field-clear';
  clear.title = t('mhsearch.clear');
  clear.setAttribute('aria-label', t('mhsearch.clear'));
  const icon = document.createElement('i');
  icon.dataset.lucide = 'x';
  clear.append(icon);
  clear.addEventListener('click', () => {
    setSearchValue(input, '');
    input.focus();
  });
  return clear;
}

/** 输入行壳（icon + input + clear 的公共骨架，两端同一个构建器）：
 *  · 手机消息/联系人常驻条：传 shellClass 'mh-search-bar'、input 自带
 *    'mh-search-input'、clear 侧调用方再补 'mh-search-clear'（收起态隐藏等
 *    手机层选择器认这个类名）—— 骨架不动，类名各端追加；
 *  · 桌面消息面板 / 联系人搜索块：直接用 .sf-field 档（几何单源
 *    css/searchField.css）；
 *  · 追加件（如联系人页的提交键）由调用方自行 append —— 本骨架不锁死；
 *  · has-text 态随输入翻转（clear 显隐判据）。
 *
 *  autofill-guard 批（2026-12-12，作者反馈「搜索框经常莫名奇妙进入这种搜索状态」）：
 *  壳**自体是 `<form autocomplete="off">`**、输入件走 searchFieldGuard 的加固 +
 *  非交互态改值守卫（三道防线的装配点只有这一处 + 秘密面板，见该文件头注）。
 *  因此调用方**不要再**自设 `input.type/autocomplete` —— 一处装，全端同判据。
 * @param {HTMLInputElement} input 查询串输入框（骨架给它挂 'sf-field-input'）。
 * @param {{placeholder?: string, shellClass?: string}} [opts]
 *   两端可选追加：placeholder 落 input.placeholder；shellClass 追加到壳类名。
 */
export function buildFieldShell(input, { placeholder, shellClass } = {}) {
  // 防线②：壳 = 只含本行的 form（不进页面级合成登录表单）
  const shell = createSearchForm();
  shell.className = 'sf-field nf-glass' + (shellClass ? ` ${shellClass}` : '');
  // 防线①：属性加固（type=search + new-password + 扩展忽略标记 + aria-autocomplete=none）
  hardenSearchInput(input);
  input.classList.add('sf-field-input');
  if (placeholder != null) {
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
  }
  input.addEventListener('input', () => shell.classList.toggle('has-text', input.value.length > 0));
  const icon = buildSearchIcon();
  const clear = buildSearchClear(input, shell);
  shell.append(icon, input, clear);
  // 防线③：非用户驱动的改值（浏览器自动填充）回滚 + 拦事件 ⇒ 宿主收不到，不进搜索态
  installSearchAutofillGuard(input, {
    container: shell,
    onReject: () => shell.classList.toggle('has-text', input.value.length > 0),
  });
  return { shell, icon, clear };
}
