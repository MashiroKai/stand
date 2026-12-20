// clientReadOnly.js — 超窗只读降级（段 1 ①）：状态 + 置顶升级入口 + 发送/执行面禁用。
//
// 口径（作者裁定：超窗只提示 + 降级只读，能看不能写，按能力逐项降级，升级入口置顶，
// 不整页阻断）：
//   · 查看路径一律不动（滚动、切换会话、打开面板照常）；
//   · 发送与执行类操作逐项禁用：输入框 / 发送 / 语音 / 附件 / 提问卡（.option-box）按钮 /
//     消息面与 ask 发送键；点击与拖放由文档级 capture 守卫兜住（动态生成的按钮也拦）；
//   · 给一句说明（置顶条正文）+ 置顶升级入口（按钮 = 重新载入本页取新版本）；
//   · 恢复写能力：握手判定回到窗口内（升级后新页面）⇒ applyClientReadOnly(false) 原样还原。
//
// 零新设计语言：样式全部走既有 token（chat.css `#client-upgrade-pin` 块）。

import { t } from './i18n.js';

/** 被降级禁用的发送/执行类元素（含输入框）。 */
const EXEC_SELECTORS = [
  '#input',
  '#send-btn',
  '#voice-btn',
  '#attach-btn',
  '.fm-send-btn',
  '.ask-send',
  '.option-box button',
];

let readOnly = false;
let guardsInstalled = false;
/** @type {Map<Element, {disabled: boolean, ariaDisabled: string|null}>} */
const touched = new Map();

/** 当前是否处于超窗只读降级。 */
export function isClientReadOnly() {
  return readOnly;
}

function isBlockedTarget(target) {
  if (!(target instanceof Element)) return false;
  return EXEC_SELECTORS.some((sel) => !!target.closest(sel));
}

function onClickCapture(ev) {
  if (!readOnly) return;
  if (!isBlockedTarget(ev.target)) return;
  ev.preventDefault();
  ev.stopPropagation();
  ev.stopImmediatePropagation();
}

function onKeydownCapture(ev) {
  if (!readOnly) return;
  if (ev.key !== 'Enter') return;
  if (!isBlockedTarget(ev.target)) return;
  ev.preventDefault();
  ev.stopPropagation();
  ev.stopImmediatePropagation();
}

function onDropCapture(ev) {
  if (!readOnly) return;
  ev.preventDefault();
  ev.stopPropagation();
  ev.stopImmediatePropagation();
}

function installGuards() {
  if (guardsInstalled) return;
  guardsInstalled = true;
  document.addEventListener('click', onClickCapture, true);
  document.addEventListener('keydown', onKeydownCapture, true);
  document.addEventListener('drop', onDropCapture, true);
  window.addEventListener('resize', syncPinHeight);
}

function disableElement(el) {
  if (!(el instanceof HTMLElement)) return;
  if (!touched.has(el)) {
    touched.set(el, { disabled: el.hasAttribute('disabled'), ariaDisabled: el.getAttribute('aria-disabled') });
  }
  el.setAttribute('disabled', '');
  el.setAttribute('aria-disabled', 'true');
  el.dataset.clientReadOnly = '1';
}

function restoreElements() {
  for (const [el, prev] of touched) {
    if (!(el instanceof HTMLElement)) continue;
    if (!prev.disabled) {
      el.removeAttribute('disabled');
      if (prev.ariaDisabled === null) el.removeAttribute('aria-disabled');
      else el.setAttribute('aria-disabled', prev.ariaDisabled);
    }
    delete el.dataset.clientReadOnly;
  }
  touched.clear();
}

function ensurePin() {
  let pin = document.getElementById('client-upgrade-pin');
  if (!pin) {
    pin = document.createElement('div');
    pin.id = 'client-upgrade-pin';
    pin.hidden = true;
    const host = document.getElementById('top-overlays') || document.body;
    if (host) host.appendChild(pin);
  }
  // 手机层：页面容器 #mobile-pages（z 156）整层压在桌面 #main 之上，而 #top-overlays
  // 自成 z 25 堆叠上下文 ⇒ 置顶条在手机层挂 body 直出（z 160，桌面层仍住顶带流内）。
  const mobile = document.body.classList.contains('mobile-layer');
  const wantParent = mobile ? document.body : (document.getElementById('top-overlays') || document.body);
  if (wantParent && pin.parentElement !== wantParent) wantParent.appendChild(pin);
  return pin;
}

/** 手机层：置顶条实测高度发布为 `--client-pin-h`（#mobile-pages 让位用）。 */
function syncPinHeight() {
  const root = document.documentElement;
  const body = document.body;
  if (!body.classList.contains('has-client-pin')) {
    root.style.removeProperty('--client-pin-h');
    return;
  }
  const pin = document.getElementById('client-upgrade-pin');
  const h = pin && !pin.hidden ? Math.ceil(pin.getBoundingClientRect().height) : 0;
  root.style.setProperty('--client-pin-h', `${h}px`);
}

function renderPin() {
  const pin = ensurePin();
  if (!pin) return;
  pin.replaceChildren();
  const card = document.createElement('div');
  card.className = 'client-upgrade-pin-card';
  card.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.className = 'client-upgrade-pin-text';
  text.textContent = t('clientReadOnly.message');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'glass-control cfg-btn cfg-btn-sm client-upgrade-pin-btn';
  btn.textContent = t('clientReadOnly.upgrade');
  btn.dataset.clientUpgradeAction = 'reload';
  btn.addEventListener('click', () => {
    try {
      window.location.reload();
    } catch (_) {
      /* 无窗口环境（单测）：忽略 */
    }
  });
  card.append(text, btn);
  pin.appendChild(card);
  pin.hidden = false;
  pin.setAttribute('data-client-upgrade-pin', '1');
  document.body.classList.add('has-client-pin');
  syncPinHeight();
}

function hidePin() {
  const pin = document.getElementById('client-upgrade-pin');
  document.body.classList.remove('has-client-pin');
  syncPinHeight();
  if (!pin) return;
  pin.hidden = true;
  pin.removeAttribute('data-client-upgrade-pin');
  pin.replaceChildren();
}

function syncRootData(active, info) {
  const root = document.documentElement;
  if (!root) return;
  if (!active) {
    delete root.dataset.clientReadOnly;
    delete root.dataset.clientProtocol;
    delete root.dataset.clientWindowMin;
    delete root.dataset.clientWindowLatest;
    return;
  }
  root.dataset.clientReadOnly = '1';
  if (info && typeof info === 'object') {
    if (Number.isInteger(info.protocolVersion)) root.dataset.clientProtocol = String(info.protocolVersion);
    else delete root.dataset.clientProtocol;
    if (typeof info.min === 'string' && info.min) root.dataset.clientWindowMin = info.min;
    else delete root.dataset.clientWindowMin;
    if (typeof info.latest === 'string' && info.latest) root.dataset.clientWindowLatest = info.latest;
    else delete root.dataset.clientWindowLatest;
  }
}

/**
 * 落位只读降级（`active=true`）或恢复可写（`active=false`）。
 * @param {boolean} active
 * @param {{protocolVersion?: number|null, min?: string, latest?: string}|null} [info]
 */
export function applyClientReadOnly(active, info) {
  const next = !!active;
  readOnly = next;
  syncRootData(next, info);
  if (!next) {
    restoreElements();
    hidePin();
    return;
  }
  installGuards();
  for (const el of document.querySelectorAll(EXEC_SELECTORS.join(','))) disableElement(el);
  renderPin();
}
