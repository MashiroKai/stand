#!/usr/bin/env node
// project-open-detect.spec.mjs — 项目卡「打开方式」下拉：本机编辑器**自动检测**（editor-auto-detect 批 2026-12-12）
//
// 作者令：「这个选择编辑器打开应该自动检测而不是用户指定。」
// 由此钉住的合同（改前是「内置 + 选择其他编辑器… + 手输可执行文件路径」）：
//   D1 下拉 = 「内置」+ 后端探测到的本机已安装编辑器（标签/顺序/路径提示全部来自 API）
//   D2 手输路径区**不存在**（输入框/提交钮/「选择其他编辑器…」行全退役）
//   D3 点选探测项 → POST open-in-app 只带 {path, app:<id>}，偏好落 localStorage 并写回按钮
//   D4 探测为空/失败 → 空态说明 + 「重新检测」入口（走 `?refresh=1` 绕过服务端缓存）
//   D5 旧偏好 `custom`（手输路径年代）回落「内置」，不再向服务端要路径
//
// 零实例、零端口：静态资源来自仓内 web 树，API 走 createSession 打桩（与
// tests/project-open-contract.test.mjs 同一装置）。

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createSession, loadPlaywright, settle } from '../scripts/lib/visual-harness.mjs';

const EVIDENCE = 'D:/stand/stand/.stand/tmp/task-4659-fa8e1042/evidence';
mkdirSync(EVIDENCE, { recursive: true });

const DETECTED_APPS = [
  { id: 'vscode', label: 'VS Code', kind: 'editor', path: 'C:\\Program Files\\Microsoft VS Code\\Code.exe', source: 'install-dir', icon: null },
  { id: 'cursor', label: 'Cursor', kind: 'editor', path: 'C:\\Users\\dev\\AppData\\Local\\Programs\\cursor\\Cursor.exe', source: 'install-dir', icon: null },
  { id: 'jetbrains-idea', label: 'IntelliJ IDEA', kind: 'editor', path: 'C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\scripts\\idea.cmd', source: 'toolbox', icon: null },
  { id: 'file-manager', label: 'File manager', kind: 'system', path: 'C:\\Windows\\explorer.exe', source: null, icon: null },
];

let checks = 0;
let failures = 0;
function check(name, cond, extra = '') {
  checks++;
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? ` — ${extra}` : ''}`);
}

const { mod } = loadPlaywright();
const browser = await mod.chromium.launch({ headless: true });

async function session({ theme = 'light', apps = DETECTED_APPS, storedPref = null } = {}) {
  const appsStub = { body: { apps } };
  const s = await createSession(browser, {
    width: 1280, height: 844, colorScheme: theme,
    baseURL: 'https://stand.test/',
    apiStubs: {
      '/api/canvas-writer': { body: { role: 'writer', epoch: 1 } },
      '/api/canvas-tabs': { body: { v: 2, tabs: [] } },
      '/api/projects': { body: { projects: [{ name: 'Example', workspace: '/example/workspace', description: 'Project workspace' }] } },
      '/api/project-open-apps': appsStub,
      '/api/projects/Example/open-in-app': { body: { opened: true } },
    },
  });
  const requests = [];
  s.page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/api/project-open-apps')) requests.push({ url, method: req.method() });
    if (url.includes('/open-in-app')) requests.push({ url, method: req.method(), body: req.postData() });
  });
  if (storedPref) {
    await s.page.addInitScript((pref) => {
      try { localStorage.setItem('stand.projectOpenApp', pref); } catch { /* ignore */ }
    }, JSON.stringify(storedPref));
  }
  await s.boot();
  await s.page.waitForSelector('#activity-bar', { state: 'attached' });
  await s.page.evaluate(async (t) => {
    document.documentElement.dataset.theme = t;
    (await import('/js/projectTab.js')).openProjectsTab();
  }, theme);
  await s.page.locator('.project-card [data-open-menu]').first().waitFor({ state: 'visible' });
  return { ...s, requests, appsStub };
}

async function openMenu(page) {
  await page.locator('.project-card [data-open-menu]').first().click();
  await page.locator('.project-open-menu').first().waitFor({ state: 'visible' });
  await settle(page);
}

try {
  // ── D1/D2/D3：自动检测列表 + 无手输路径 + 点选即打开（浅色与深色各一遍）──────
  for (const theme of ['light', 'dark']) {
    const s = await session({ theme });
    const { page } = s;
    await openMenu(page);

    const labels = await page.locator('.project-open-menu button[role="menuitemradio"] .project-open-app-label').allInnerTexts();
    check(`[${theme}] D1 下拉列出内置 + 4 项探测结果`, JSON.stringify(labels) === JSON.stringify(['内置', ...DETECTED_APPS.map((a) => a.label)]), JSON.stringify(labels));
    check(`[${theme}] D1 探测项带路径提示（title = 后端返回的 path）`, await page.locator('.project-open-menu [data-app-id="vscode"]').getAttribute('title') === DETECTED_APPS[0].path);
    check(`[${theme}] D1 探测到的系统入口（file-manager）也在列`, await page.locator('.project-open-menu [data-app-id="file-manager"]').count() === 1);
    check(`[${theme}] D1 探测接口被请求一次且不带 refresh`, s.requests.filter((r) => r.url.includes('/api/project-open-apps')).length === 1 && !s.requests[0].url.includes('refresh'));

    // D2：手输路径整区退役（输入框 / 提交钮 / 「选择其他编辑器…」行都不许回来）
    check(`[${theme}] D2 无手输路径输入框`, await page.locator('.project-custom-editor-input').count() === 0);
    check(`[${theme}] D2 无「选择其他编辑器…」行`, await page.locator('.project-open-menu [data-open-custom-editor]').count() === 0);
    check(`[${theme}] D2 无「输入本机编辑器可执行文件路径」文案`, (await page.locator('.project-open-menu').innerText()).includes('输入本机编辑器可执行文件路径') === false);
    check(`[${theme}] D2 菜单里没有任何 input/textarea`, await page.locator('.project-open-menu input, .project-open-menu textarea').count() === 0);

    // 截图：卡片头 + 菜单整幅（暗/亮对照）
    const clip = await page.evaluate(() => {
      const card = document.querySelector('.project-card').getBoundingClientRect();
      const menu = document.querySelector('.project-open-menu').getBoundingClientRect();
      const left = Math.max(0, Math.min(card.left, menu.left) - 8);
      const top = Math.max(0, Math.min(card.top, menu.top) - 8);
      const right = Math.min(window.innerWidth, Math.max(card.right, menu.right) + 8);
      const bottom = Math.min(window.innerHeight, Math.max(card.bottom, menu.bottom) + 8);
      return { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) };
    });
    await page.screenshot({ path: `${EVIDENCE}/project-open-detect-${theme}.png`, clip, animations: 'disabled', caret: 'hide' });
    await page.locator('.project-open-menu').first().screenshot({ path: `${EVIDENCE}/project-open-detect-menu-${theme}.png`, animations: 'disabled' });

    // D3：点选探测项 → 只带 {path, app}，偏好写回按钮
    await page.locator('.project-open-menu [data-app-id="vscode"]').click();
    await page.waitForFunction(() => document.querySelector('.project-card .project-open-primary-label')?.textContent === 'VS Code');
    const posted = s.requests.find((r) => r.method === 'POST' && r.url.includes('/open-in-app'));
    const body = posted ? JSON.parse(posted.body) : {};
    check(`[${theme}] D3 POST 只带 {path, app:vscode}`, body.app === 'vscode' && body.path === '/example/workspace' && !('customPath' in body), JSON.stringify(body));
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('stand.projectOpenApp') || '{}'));
    check(`[${theme}] D3 偏好持久化（id=vscode, 无 customPath）`, stored.id === 'vscode' && stored.label === 'VS Code' && !('customPath' in stored), JSON.stringify(stored));
    await openMenu(page);
    check(`[${theme}] D3 重开下拉时探测项为已选态`, await page.locator('.project-open-menu [data-app-id="vscode"]').getAttribute('aria-checked') === 'true');
    await page.keyboard.press('Escape');
    check(`[${theme}] 无 JS 异常`, s.errors.length === 0, JSON.stringify(s.errors.slice(0, 3)));
    await s.close();
  }

  // ── D4：探测为空 → 空态 +「重新检测」→ 走 refresh=1 并重建列表 ──────────────
  {
    const s = await session({ apps: [] });
    const { page } = s;
    await openMenu(page);
    check('D4 空态说明可见', await page.locator('.project-open-empty').isVisible());
    const emptyText = await page.locator('.project-open-empty').innerText();
    check('D4 空态文案指向「重新检测」', emptyText.includes('未检测到本机已安装的编辑器') && emptyText.includes('重新检测'), emptyText);
    check('D4 空态下仍只剩「内置」可点', await page.locator('.project-open-menu button[role="menuitemradio"]').count() === 1);
    await page.locator('.project-open-menu').first().screenshot({ path: `${EVIDENCE}/project-open-detect-empty.png`, animations: 'disabled' });

    s.appsStub.body = { apps: [DETECTED_APPS[0], DETECTED_APPS[2]] };
    await page.locator('.project-open-menu [data-rescan-open-apps]').click();
    await page.waitForFunction(() => document.querySelectorAll('.project-open-menu button[role="menuitemradio"]').length === 3);
    const refreshed = s.requests.filter((r) => r.url.includes('/api/project-open-apps'));
    check('D4「重新检测」带 refresh=1 绕过缓存', refreshed.length === 2 && refreshed[1].url.includes('refresh=1'), JSON.stringify(refreshed.map((r) => r.url)));
    const labels = await page.locator('.project-open-menu button[role="menuitemradio"] .project-open-app-label').allInnerTexts();
    check('D4 重检后列表刷新为新探测结果', JSON.stringify(labels) === JSON.stringify(['内置', 'VS Code', 'IntelliJ IDEA']), JSON.stringify(labels));
    check('D4 无 JS 异常', s.errors.length === 0, JSON.stringify(s.errors.slice(0, 3)));
    await s.close();
  }

  // ── D5：旧偏好 `custom`（手输路径年代）回落「内置」────────────────────────────
  {
    const s = await session({ storedPref: { id: 'custom', label: 'Code', customPath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe' } });
    const { page } = s;
    const label = await page.locator('.project-card .project-open-primary-label').first().innerText();
    check('D5 旧 custom 偏好回落「内置」', label.trim() === '内置', label);
    await page.locator('.project-card .project-open-primary').first().click();
    await settle(page);
    const posts = s.requests.filter((r) => r.method === 'POST' && r.url.includes('/open-in-app'));
    check('D5 内置路径不向服务端发 open-in-app（走内置浏览器）', posts.length === 0, JSON.stringify(posts.map((p) => p.body)));
    check('D5 无 JS 异常', s.errors.length === 0, JSON.stringify(s.errors.slice(0, 3)));
    await s.close();
  }

  console.log(`\nPROJECT OPEN DETECT: ${checks - failures} pass / ${failures} fail`);
  if (failures) process.exitCode = 1;
} finally {
  await browser.close();
}
