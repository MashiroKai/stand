#!/usr/bin/env node
// sw-index-update.test.mjs — 验证 INDEX_UPDATED 客户端处理：
//   1. 输入框有未发送文字、**当前打开的会话**有流式回复在跑、画布有未保存内容、
//      有审批卡未答、有后台上传在进行时，一律不许自动刷新，只提示；
//   2. 全部空闲时允许自动刷新换新；
//   3. 负控：未注册任何阻塞条件时不应阻止刷新；有阻塞条件时绝不触发 reload；
//   4. 后台 Delegate / 其他会话在跑（activeDelegates>0、busySessionIds 非空）而当前
//      会话空闲 ⇒ 不拦（作者 2026-12-13 12:33 裁定：非当前会话绝不阻塞自动升级）；
//   5. 前端构建指纹判路：同 VERSION 热更（指纹变了）也能认出旧页并走同一刷新判路。

import { test } from 'node:test';
import assert from 'node:assert/strict';

function setupEnv({
  inputValue = '',
  pendingApproval = false,
  domUploading = false,
  webFingerprint = undefined,
} = {}) {
  globalThis.HTMLElement = class {};
  globalThis.customElements = { get: () => null, define: () => {} };
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  globalThis.window = {
    __BRAND__: { lowerName: 'stand', name: 'Stand' },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: () => {},
    dispatchEvent: () => {},
    __WEB_FINGERPRINT__: webFingerprint,
  };
  globalThis.location = { protocol: 'https:', reload: () => {} };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serviceWorker: {
        addEventListener: () => {},
        register: async () => ({}),
        ready: Promise.resolve({}),
      },
    },
  });
  globalThis.document = {
    readyState: 'complete',
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
    documentElement: { classList: { add: () => {}, remove: () => {}, contains: () => false } },
    createElement: () => ({ id: '', textContent: '', style: {}, className: '', classList: { add: () => {}, remove: () => {} }, setAttribute: () => {}, appendChild: () => {}, addEventListener: () => {} }),
    addEventListener: () => {},
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
    getElementById: (id) => (id === 'msg-input' ? { value: inputValue } : null),
    querySelector: (sel) => {
      if (pendingApproval && sel.includes('.option-box:not(.resolved)')) return { id: 'pending-box' };
      if (domUploading && sel.includes('uploading')) return { id: 'upload-chip' };
      return null;
    },
  };
}

/** 「画布有未保存编辑」条件走 canvas 面谓词的测试缝（swReg._swRegTestHooks），
 *  替身只表达该条件真假；判据本身（blockers 含 unsaved-canvas）与改前同尺。 */
async function setCanvasDirty(dirty) {
  const { _swRegTestHooks } = await import('../../src/main/resources/web/js/swReg.js');
  _swRegTestHooks.hasUnsavedEdits = dirty ? () => true : null;
}

test('INDEX_UPDATED: blocks auto-reload and only notifies for each of the 5 busy conditions', async () => {
  setupEnv();
  const stateMod = await import('../../src/main/resources/web/js/state.js');
  const state = stateMod.default;
  const { handleSwMessage, getIndexUpdateBlockers, resetIndexUpdateStateForTest } = await import('../../src/main/resources/web/js/swReg.js');

  const cases = [
    {
      name: 'unsent-input',
      setup: () => setupEnv({ inputValue: '未发送草稿' }),
      teardown: () => setupEnv(),
    },
    {
      name: 'streaming-reply',
      // 让位判据的身份面：**当前打开的会话**（activeSessionId）正在流式输出。
      setup: () => { setupEnv(); state.activeSessionId = 's-1'; state.busySessionIds.add('s-1'); },
      teardown: () => { state.busySessionIds.clear(); state.activeSessionId = null; },
    },
    {
      name: 'unsaved-canvas',
      setup: async () => { setupEnv(); await setCanvasDirty(true); },
      teardown: async () => { await setCanvasDirty(false); setupEnv(); },
    },
    {
      name: 'pending-approval',
      setup: () => setupEnv({ pendingApproval: true }),
      teardown: () => setupEnv(),
    },
    {
      name: 'uploading',
      setup: () => setupEnv({ domUploading: true }),
      teardown: () => setupEnv(),
    },
  ];

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    resetIndexUpdateStateForTest();
    await c.setup();
    const blockers = getIndexUpdateBlockers();
    assert.ok(blockers.includes(c.name), `${c.name} must be detected as a blocker, got: ${blockers}`);

    let reloadCount = 0;
    let notifyCount = 0;
    const result = handleSwMessage(
      { type: 'INDEX_UPDATED', hash: `hash-${i}` },
      {
        reload: () => { reloadCount++; },
        notify: () => { notifyCount++; },
      }
    );
    assert.equal(result, 'notified', `${c.name} must only notify`);
    assert.equal(reloadCount, 0, `${c.name} must NEVER auto-reload`);
    assert.equal(notifyCount, 1, `${c.name} must notify once`);
    await c.teardown();
  }
});

test('INDEX_UPDATED: auto-reloads when all 5 conditions are idle', async () => {
  setupEnv();
  const stateMod = await import('../../src/main/resources/web/js/state.js');
  stateMod.default.busySessionIds.clear();
  stateMod.default.activeDelegates = 0;
  const { handleSwMessage, getIndexUpdateBlockers, resetIndexUpdateStateForTest } = await import('../../src/main/resources/web/js/swReg.js');

  resetIndexUpdateStateForTest();
  assert.deepEqual(getIndexUpdateBlockers(), [], 'idle state must have 0 blockers');

  let reloadCount = 0;
  let notifyCount = 0;
  const result = handleSwMessage(
    { type: 'INDEX_UPDATED', hash: 'hash-idle' },
    {
      reload: () => { reloadCount++; },
      notify: () => { notifyCount++; },
    }
  );
  assert.equal(result, 'reloaded');
  assert.equal(reloadCount, 1);
  assert.equal(notifyCount, 0);
});

test('INDEX_UPDATED negative control: duplicate hash is ignored and non-INDEX_UPDATED is ignored', async () => {
  setupEnv();
  const { handleSwMessage, resetIndexUpdateStateForTest } = await import('../../src/main/resources/web/js/swReg.js');
  resetIndexUpdateStateForTest();

  let reloadCount = 0;
  assert.equal(handleSwMessage({ type: 'OTHER' }, { reload: () => { reloadCount++; } }), 'ignored');
  assert.equal(handleSwMessage({ type: 'INDEX_UPDATED', hash: 'h1' }, { reload: () => { reloadCount++; } }), 'reloaded');
  assert.equal(handleSwMessage({ type: 'INDEX_UPDATED', hash: 'h1' }, { reload: () => { reloadCount++; } }), 'ignored');
  assert.equal(reloadCount, 1);
});

test('INDEX_UPDATED: blocks auto-reload while html.nf-boot-gate is active (boot-in-progress)', async () => {
  setupEnv();
  globalThis.document.documentElement = {
    classList: { contains: (c) => c === 'nf-boot-gate' },
  };
  const { handleSwMessage, getIndexUpdateBlockers, resetIndexUpdateStateForTest } = await import('../../src/main/resources/web/js/swReg.js');
  resetIndexUpdateStateForTest();

  assert.ok(getIndexUpdateBlockers().includes('boot-in-progress'), 'nf-boot-gate must block mid-boot reload');
  let reloadCount = 0;
  let notifyCount = 0;
  const result = handleSwMessage(
    { type: 'INDEX_UPDATED', hash: 'hash-boot' },
    { reload: () => { reloadCount++; }, notify: () => { notifyCount++; } }
  );
  assert.equal(result, 'notified');
  assert.equal(reloadCount, 0);
  assert.equal(notifyCount, 1);
});

// ── 后台 Delegate / 其他会话在跑不拦升级（作者 2026-12-13 12:33 裁定转修）──────
// 修前 'streaming-reply' 判据 = `busySessionIds.size > 0 || activeDelegates > 0`：
// 本机后台长期有 Delegate 在跑 ⇒ 该条几乎恒真 ⇒ 自动刷新被永远拦住，热更后旧前端
// 再也升不了级。现在只认「用户当前所在会话在流式输出」。

test('INDEX_UPDATED: active delegates + background sessions streaming never block an idle open session', async () => {
  setupEnv();
  const stateMod = await import('../../src/main/resources/web/js/state.js');
  const state = stateMod.default;
  const { handleSwMessage, getIndexUpdateBlockers, isCurrentSessionStreaming, resetIndexUpdateStateForTest } = await import('../../src/main/resources/web/js/swReg.js');

  state.activeSessionId = 'sess-open';
  state.busySessionIds.clear();
  state.busySessionIds.add('sess-delegate-a');
  state.busySessionIds.add('sess-delegate-b');
  state.activeDelegates = 3;
  resetIndexUpdateStateForTest();

  assert.equal(isCurrentSessionStreaming(), false, 'open session is idle ⇒ not streaming');
  assert.deepEqual(getIndexUpdateBlockers(), [], 'background traffic must not raise any blocker');

  let reloadCount = 0;
  let notifyCount = 0;
  const result = handleSwMessage(
    { type: 'INDEX_UPDATED', hash: 'hash-bg' },
    { reload: () => { reloadCount++; }, notify: () => { notifyCount++; } }
  );
  assert.equal(result, 'reloaded', 'auto-upgrade must go through while only background work is in flight');
  assert.equal(reloadCount, 1);
  assert.equal(notifyCount, 0);

  // 负控：当前打开的会话自己流式输出 ⇒ 照样安全延迟（不打断输出）
  state.busySessionIds.add('sess-open');
  resetIndexUpdateStateForTest();
  assert.equal(isCurrentSessionStreaming(), true);
  assert.ok(getIndexUpdateBlockers().includes('streaming-reply'));
  let reload2 = 0;
  let notify2 = 0;
  assert.equal(handleSwMessage(
    { type: 'INDEX_UPDATED', hash: 'hash-bg-2' },
    { reload: () => { reload2++; }, notify: () => { notify2++; } }
  ), 'notified');
  assert.equal(reload2, 0, 'the open session streaming must defer the reload');
  assert.equal(notify2, 1);

  state.busySessionIds.clear();
  state.activeDelegates = 0;
  state.activeSessionId = null;
});

// ── 同 VERSION 热更：构建指纹判路（旧页识别）────────────────────────────────

test('build fingerprint: stale page is identified and upgraded through the same blocker gate', async () => {
  setupEnv({ webFingerprint: 'oldfp00000000000' });
  const stateMod = await import('../../src/main/resources/web/js/state.js');
  const state = stateMod.default;
  const { ownBuildFingerprint, buildUpgradeVerdict, handleBuildUpgrade, resetIndexUpdateStateForTest } = await import('../../src/main/resources/web/js/swReg.js');

  assert.equal(ownBuildFingerprint(), 'oldfp00000000000', 'own fingerprint comes from the serve-time injection');

  // 判定面：任一侧缺席 ⇒ unknown（静默，绝不假阳）；相等 ⇒ current；不等 ⇒ stale
  assert.equal(buildUpgradeVerdict('oldfp00000000000', 'newfp11111111111'), 'stale');
  assert.equal(buildUpgradeVerdict('samefp0000000000', 'samefp0000000000'), 'current');
  assert.equal(buildUpgradeVerdict('', 'newfp11111111111'), 'unknown');
  assert.equal(buildUpgradeVerdict('oldfp00000000000', ''), 'unknown');
  assert.equal(buildUpgradeVerdict(undefined, undefined), 'unknown');

  // 同一构建指纹（VERSION 未变也算）⇒ 静止
  resetIndexUpdateStateForTest();
  let reloads = 0;
  let notifies = 0;
  assert.equal(handleBuildUpgrade('oldfp00000000000', { reload: () => { reloads++; }, notify: () => { notifies++; } }), 'current');
  assert.equal(reloads, 0);
  assert.equal(notifies, 0);

  // 指纹变了 + 后台 Delegate 在跑 + 当前会话空闲 ⇒ 自动升级刷新
  state.activeSessionId = 'sess-open';
  state.busySessionIds.clear();
  state.busySessionIds.add('sess-delegate');
  state.activeDelegates = 2;
  resetIndexUpdateStateForTest();
  assert.equal(handleBuildUpgrade('newfp11111111111', { reload: () => { reloads++; }, notify: () => { notifies++; } }), 'reloaded');
  assert.equal(reloads, 1);
  assert.equal(notifies, 0);

  // 同一远端指纹二次投递 ⇒ 台账拦下（防 reload 环）
  assert.equal(handleBuildUpgrade('newfp11111111111', { reload: () => { reloads++; }, notify: () => { notifies++; } }), 'ignored');
  assert.equal(reloads, 1);

  // 负控：当前会话在流式输出 ⇒ 只提示不刷新
  state.busySessionIds.add('sess-open');
  resetIndexUpdateStateForTest();
  assert.equal(handleBuildUpgrade('newerfp222222222', { reload: () => { reloads++; }, notify: () => { notifies++; } }), 'notified');
  assert.equal(reloads, 1, 'streaming open session must defer the upgrade reload');
  assert.equal(notifies, 1);

  state.busySessionIds.clear();
  state.activeDelegates = 0;
  state.activeSessionId = null;
});
