#!/usr/bin/env node
// #5151 前端显示 vs 后端状态 一致回归（真实浏览器 + 真实模块图 + WS 帧桩）。
//
// 断言三条（作者报障：「显示是逐条确认 但是实际在全部放行」）：
//   1. 服务器权威状态未到达前，输入条权限胶囊显示占位符「…」，**不得**伪装成
//      「逐次确认」（旧实现默认值 = confirm-edits）。
//   2. Bot 默认 / 会话覆写生效时，显示取服务器帧里的**有效档位**（如 auto-all），
//      不是全局默认（旧后端列表只报全局档 + 旧前端兜底 confirm-edits）。
//   3. 点击切换档位不做本地乐观更新：等引擎回执帧（sessionSafetyModeSet）到达
//      才改变显示，避免请求被拒/落盘失败后留下「界面已切、后端仍旧档」。

import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const args = process.argv.slice(2);
const arg = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const SHOTS = resolve(arg('--shots', join(REPO, '.stand', 'tmp', '5151-perm-mode-mismatch-20261217', 'evidence', 'shots')));
mkdirSync(SHOTS, { recursive: true });

const { bootChat, SID } = await import('./_chat-face-harness.mjs');

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) console.error(`FAIL [${name}]: ${detail}`);
  else console.log(`PASS [${name}]${detail ? ': ' + detail : ''}`);
}

const serverState = {
  globalSafety: 'confirm-edits',
  sessionSafetyOverrides: {},
  botSafetyDefaults: {},
};

function effectiveSafety(sid) {
  return (
    serverState.sessionSafetyOverrides[sid] ||
    serverState.botSafetyDefaults[sid] ||
    serverState.globalSafety ||
    ''
  );
}

const CONFIG = {
  features: {},
  safety: { defaultMode: 'confirm-edits' },
  llm: {
    providers: { irical: { models: [{ id: 'deepseek-flash' }] } },
    fallback: { preferred: 'irical/deepseek-flash' },
  },
};

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    if (url.endsWith('/api/safety') && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ defaultMode: serverState.globalSafety, configured: true, source: 'test' }),
      });
      return;
    }
    if (url.endsWith('/api/sessions') && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: [{ id: SID, name: 'Bot Session', agentName: 'Nebula', sessionKind: 'bot', safetyMode: effectiveSafety(SID) }],
          activeId: SID,
        }),
      });
      return;
    }
    if (url.endsWith('/api/ask/state') && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ bindings: [], activeId: '' }),
      });
      return;
    }
    await route.continue();
  });
  let wsHandle = null;
  await bootChat(page, { onWsRoute: (ws) => { wsHandle = ws; } });
  return {
    page,
    wsHandle,
    push: (obj) => wsHandle && wsHandle.send(JSON.stringify(obj)),
    close: async () => {
      await page.close();
      await context.close();
    },
  };
}

const browser = await chromium.launch({ headless: true });

try {
  // ── 场景 1：未知服务器状态 ⇒ 占位符「…」，绝不伪装逐次确认 ──────────────
  {
    const { page, close } = await newPage(browser);
    const chip = page.locator('#composer-safety-chip');
    await chip.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(300);
    const mode = await chip.getAttribute('data-mode');
    const text = (await chip.textContent()) || '';
    record(
      'unknown-state-is-placeholder-not-confirm',
      mode === '' && text.includes('…') && !text.includes('逐次确认'),
      `mode=${JSON.stringify(mode)} text=${JSON.stringify(text)}`
    );
    await close();
  }

  // ── 场景 2：Bot 默认 auto-all 的显示取有效档位 + 切换不做乐观更新 ────────
  {
    const { page, wsHandle, push, close } = await newPage(browser);
    const sent = [];
    wsHandle.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { push({ type: 'pong' }); return; }
      if (msg.type === 'getConfig') {
        push({ type: 'configData', config: JSON.stringify(CONFIG), parsed: CONFIG, configured: true, onboarding: 'done', models: [], defaults: {} });
      } else if (msg.type === 'getSessions' || msg.type === 'listSessions') {
        push({
          type: 'sessionList',
          sessions: [{ id: SID, name: 'Bot Session', agentName: 'Nebula', sessionKind: 'bot', safetyMode: effectiveSafety(SID) }],
          folders: [],
          activeId: SID,
        });
      } else if (msg.type === 'getModelOptions') {
        const sid = msg.sessionId || SID;
        const ov = serverState.sessionSafetyOverrides[sid] || null;
        const botDef = serverState.botSafetyDefaults[sid] || null;
        push({
          type: 'modelOptions',
          sessionId: sid,
          models: [{ ref: 'irical/deepseek-flash', label: 'deepseek-flash', description: '' }],
          current: 'irical/deepseek-flash',
          sessionOverride: null,
          botDefault: null,
          defaultModel: 'irical/deepseek-flash',
          source: 'follow',
          thinking: null,
          thinkingOverride: null,
          defaultThinking: null,
          thinkingSource: 'follow',
          safetyMode: effectiveSafety(sid),
          safetyModeOverride: ov,
          botSafetyDefault: botDef,
          defaultSafetyMode: serverState.globalSafety,
          safetySource: ov ? 'override' : (botDef ? 'bot' : 'follow'),
        });
      } else if (msg.type === 'setSessionSafetyMode') {
        // 故意不立即回执，由场景显式推回执帧（验证不做本地乐观更新）
        sent.push(msg);
      }
    });

    serverState.globalSafety = 'confirm-edits';
    serverState.sessionSafetyOverrides = {};
    serverState.botSafetyDefaults = { [SID]: 'auto-all' };
    push({ type: 'configData', config: JSON.stringify(CONFIG), parsed: CONFIG, configured: true, onboarding: 'done', models: [], defaults: {} });
    push({
      type: 'sessionList',
      sessions: [{
        id: SID, name: 'Bot Session', agentName: 'Nebula', sessionKind: 'bot',
        safetyMode: 'auto-all', safetyModeOverride: null,
      }],
      folders: [],
      activeId: SID,
    });
    push({
      type: 'modelOptions', sessionId: SID,
      models: [{ ref: 'irical/deepseek-flash', label: 'deepseek-flash', description: '' }],
      current: 'irical/deepseek-flash', sessionOverride: null, botDefault: null,
      defaultModel: 'irical/deepseek-flash', source: 'follow',
      thinking: null, thinkingOverride: null, defaultThinking: null, thinkingSource: 'follow',
      safetyMode: 'auto-all', safetyModeOverride: null, botSafetyDefault: 'auto-all',
      defaultSafetyMode: 'confirm-edits', safetySource: 'bot',
    });

    const chip = page.locator('#composer-safety-chip');
    await chip.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForFunction(() => document.getElementById('composer-safety-chip')?.getAttribute('data-mode') === 'auto-all', { timeout: 5000 });
    const label = (await chip.textContent()) || '';
    record(
      'bot-default-shows-effective-mode',
      label.includes('全部放行') && !label.includes('逐次确认'),
      `label=${JSON.stringify(label)}`
    );

    // 点选 auto-edits：请求发出，但显示必须保持 auto-all（无乐观更新）
    await chip.click();
    const menu = page.locator('#composer-safety-menu');
    await menu.waitFor({ state: 'visible', timeout: 3000 });
    await menu.locator('button[data-mode="auto-edits"]').click();
    await page.waitForTimeout(350);
    const beforeReply = await chip.getAttribute('data-mode');
    record(
      'switch-not-optimistic-before-reply',
      sent.some((m) => m.type === 'setSessionSafetyMode' && m.sessionId === SID && m.safetyMode === 'auto-edits') &&
        beforeReply === 'auto-all',
      `mode=${beforeReply} sent=${JSON.stringify(sent)}`
    );

    // 引擎回执帧到达后才切换显示
    push({
      type: 'sessionSafetyModeSet', sessionId: SID,
      safetyMode: 'auto-edits', safetyModeOverride: 'auto-edits', source: 'override',
    });
    await page.waitForFunction(() => document.getElementById('composer-safety-chip')?.getAttribute('data-mode') === 'auto-edits', { timeout: 5000 });
    const afterReply = await chip.textContent();
    const selected = await page.evaluate(() => {
      // 菜单点选后已关闭：直接读模块快照钩子（只读测试钩子）
      return window.__composerCapsules?.().safety?.mode ?? null;
    });
    record(
      'switch-applied-after-reply',
      (afterReply || '').includes('自动编辑') && selected === 'auto-edits',
      `text=${JSON.stringify(afterReply)} snapshot=${selected}`
    );

    await page.screenshot({ path: join(SHOTS, '5151-display-parity-auto-edits.png') });
    await close();
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n#5151 Display Parity E2E Summary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length > 0) process.exit(1);
