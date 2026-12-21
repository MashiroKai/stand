// userMemoryEntry.js — Shared User.md editor mounted in both
// mobile Workbench Profile (mobile/meFace.js) and desktop Settings (sidebar.js).
//
// 2026-12-21 作者令：memory 与 soul 同性质，每个 Bot 独立，不是全局共享 ——
// 原「User.md · 个人资料 / Memory.md · 记忆索引」双 scope 里，Memory.md 编辑
// 面从用户资料面摘除（per-bot Memory.md 改到 Bot 资料页，与 Soul.md 同一模式；
// botMode.js openBotProfileModal 的 memoryNavRow/memoryGroup 子页）。本模块收敛为
// 单一 User.md 编辑器（User.md 仍是所有 Bot 共享的用户资料，落盘与注入不变）。

import { sendWs, onMessage } from './ws.js';
import { createMdDocToggle } from './components/mdDocToggle.js';

/**
 * Mounts the shared User.md editor into `host`.
 * Uses `.set-btn` / `.set-field` classes to stay compliant with settings-ios-rows & button-uniform gates.
 * @param {HTMLElement} host
 * @param {Object} [opts]
 * @param {boolean} [opts.unclipped=false]
 * @param {boolean} [opts.hideToolbar=false]
 * @param {boolean} [opts.hideInlineSave=false]
 * @param {(mode: 'preview' | 'source') => void} [opts.onModeChange]
 * @param {(saving: boolean) => void} [opts.onSaveStateChange]
 * @param {(api: { getMode: () => 'preview' | 'source', setMode: (m: 'preview' | 'source') => void, toggleMode: () => void, save: () => void }) => void} [opts.onReady]
 * @returns {() => void} cleanup
 */
export function mountSharedPersonalMemory(host, opts = {}) {
  if (!host) return () => {};
  const unclipped = opts.unclipped === true;
  const hideToolbar = opts.hideToolbar === true;
  const hideInlineSave = opts.hideInlineSave === true;
  const scope = 'user';

  const wrap = document.createElement('div');
  wrap.className = unclipped
    ? 'shared-personal-memory shared-personal-memory--unclipped'
    : 'shared-personal-memory';

  const hint = document.createElement('div');
  hint.className = 'set-row-hint spm-hint';
  hint.textContent = '所有 Bot 共享的个人称呼、偏好与背景信息（~/.stand/User.md）';

  const mdDoc = createMdDocToggle({
    value: '',
    placeholder: '加载中…',
    emptyText: '加载中…',
    disabled: true,
    rows: 7,
    hideToolbar,
    unclipped,
    textareaClass: 'cfg-input set-field spm-textarea',
    ariaLabel: 'User.md 编辑器',
    onModeChange: opts.onModeChange,
  });

  const footer = document.createElement('div');
  footer.className = hideInlineSave ? 'set-actions spm-footer spm-footer--compact' : 'set-actions spm-footer';

  const statusEl = document.createElement('span');
  statusEl.className = 'set-row-hint spm-status';
  statusEl.setAttribute('role', 'status');

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'cfg-btn set-btn spm-save-btn';
  saveBtn.textContent = '保存';
  if (hideInlineSave) saveBtn.hidden = true;

  footer.append(statusEl, saveBtn);
  wrap.append(hint, mdDoc.root, footer);
  host.replaceChildren(wrap);

  const loadScope = () => {
    statusEl.textContent = '';
    mdDoc.setValue('', {
      placeholder: '输入你的称呼、交流偏好与背景信息…',
      emptyText: `暂无 User.md 内容，${hideToolbar ? '点击左下角「源码」即可编写' : '点击右上角「源码」即可编写'}`,
      disabled: true,
    });
    sendWs({ type: 'getMemory', scope });
  };

  const triggerSave = () => {
    const content = mdDoc.getValue();
    saveBtn.disabled = true;
    if (typeof opts.onSaveStateChange === 'function') opts.onSaveStateChange(true);
    statusEl.textContent = '保存中…';
    sendWs({ type: 'saveMemory', scope, content });
  };

  saveBtn.addEventListener('click', triggerSave);

  const offData = onMessage('memoryData', (msg) => {
    if (!wrap.isConnected) return;
    if (msg.scope !== 'user') return;
    mdDoc.setValue(msg.content || '', {
      placeholder: '输入你的称呼、交流偏好与背景信息…',
      emptyText: `暂无 User.md 内容，${hideToolbar ? '点击左下角「源码」即可编写' : '点击右上角「源码」即可编写'}`,
      disabled: false,
    });
  });

  const offSaved = onMessage('memorySaved', (msg) => {
    if (!wrap.isConnected) return;
    if (msg.scope === scope) {
      saveBtn.disabled = false;
      if (typeof opts.onSaveStateChange === 'function') opts.onSaveStateChange(false);
      statusEl.textContent = '已保存';
      mdDoc.setMode('preview');
      setTimeout(() => {
        if (statusEl.textContent === '已保存') statusEl.textContent = '';
      }, 2000);
    }
  });

  const offErr = onMessage('error', (msg) => {
    if (!wrap.isConnected) return;
    if (saveBtn.disabled && typeof msg.message === 'string' && msg.message.includes('saveMemory')) {
      saveBtn.disabled = false;
      if (typeof opts.onSaveStateChange === 'function') opts.onSaveStateChange(false);
      statusEl.textContent = msg.message;
    }
  });

  loadScope();

  if (typeof opts.onReady === 'function') {
    opts.onReady({
      getMode: () => mdDoc.getMode(),
      setMode: (m) => mdDoc.setMode(m),
      toggleMode: () => mdDoc.setMode(mdDoc.getMode() === 'preview' ? 'source' : 'preview'),
      save: triggerSave,
    });
  }

  return () => {
    if (typeof offData === 'function') offData();
    if (typeof offSaved === 'function') offSaved();
    if (typeof offErr === 'function') offErr();
  };
}
