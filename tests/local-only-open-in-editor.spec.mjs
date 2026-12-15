#!/usr/bin/env node
// local-only-open-in-editor.spec.mjs — 「用其他编辑器打开」只在本机控制台显示（作者 2026-12-16）
//
// 作者令逐字：「我们的项目现在不是可以在其他编辑器打开吗？这个功能应该只有在本机时才会显示。
// 因为如果在其他电脑上打开控制台，在本地编辑器打开是没有意义的，只能使用内置浏览器打开」
//
// 钉住的合同（引擎侧能力标记 /api/console-origin → {local:boolean}，前端只读该标记）：
//   L1 本机控制台（local:true）：项目卡显示「用其他编辑器打开」下拉入口（caret），行为不变。
//   L2 非本机控制台（local:false）：所有本地应用入口隐藏（caret 不渲染、菜单不可达），
//      只保留「内置浏览器打开」主按钮，且点击不向 /open-in-app 发 POST（持久化的旧编辑器偏好
//      在非本机同样不生效）。
//   L3 手机 390×844 视口：两种来源下都保留「内置浏览器打开」；本地应用入口不出现。
//   L4 Office 外壳「打开方式」：本机显示、非本机隐藏（DOM 移除，不探测 / 不调用本地应用）。
//
// 零实例、零端口：静态资源来自仓内 web 树，API 走 createSession 打桩（与
// tests/project-open-detect.spec.mjs 同一装置）。

import assert from 'node:assert/strict';
import { createSession, loadPlaywright, settle } from '../scripts/lib/visual-harness.mjs';

const FILE_MANAGER = {
  id: 'file-manager', label: 'Windows 资源管理器', kind: 'file-manager',
  path: 'C:\\Windows\\explorer.exe', source: 'system', icon: '/api/project-open-apps/file-manager/icon',
};
const EDITOR = {
  id: 'vscode', label: 'VS Code', kind: 'editor',
  path: 'C:\\Program Files\\Microsoft VS Code\\Code.exe', source: 'install-dir', icon: null,
};
const APPS = [FILE_MANAGER, EDITOR];

const { mod } = loadPlaywright();
const browser = await mod.chromium.launch({ headless: true });

function projectStubs(local, extra = {}) {
  return {
    '/api/canvas-writer': { body: { role: 'writer', epoch: 1 } },
    '/api/canvas-tabs': { body: { v: 2, tabs: [] } },
    '/api/projects': { body: { projects: [{ name: 'Example', workspace: '/example/workspace', description: 'Project workspace', local: true }] } },
    '/api/console-origin': { body: { local } },
    '/api/project-open-apps': { body: { apps: APPS } },
    '/api/projects/Example/open-in-app': { body: { opened: true } },
    ...extra,
  };
}

async function projectSession({ width, height, mobile = false, local, storedPref = null }) {
  const s = await createSession(browser, {
    width,
    height,
    colorScheme: 'light',
    baseURL: 'https://stand.test/',
    apiStubs: projectStubs(local),
  });
  const requests = [];
  s.page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/open-in-app')) requests.push({ url, method: req.method(), body: req.postData() });
    if (url.includes('/api/project-open-apps')) requests.push({ url, method: req.method() });
  });
  if (storedPref) {
    await s.page.addInitScript((pref) => {
      try { localStorage.setItem('stand.projectOpenApp', pref); } catch { /* ignore */ }
    }, JSON.stringify(storedPref));
  }
  await s.boot();
  if (mobile) {
    await s.page.waitForSelector('body.mobile-layer');
    // 手机层真实入口：工作台 → 项目页（收编桌面 projectTab 面板）。
    await s.page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    await s.page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="projects"]').click();
    await s.page.waitForSelector('.mobile-page[data-page="projects"] .project-card', { state: 'attached', timeout: 15000 });
  } else {
    await s.page.evaluate(async () => { (await import('/js/projectTab.js')).openProjectsTab(); });
    await s.page.waitForSelector('.project-card', { state: 'attached', timeout: 10000 });
  }
  // 标记已应用：split 就位（非手机桌面本机带 caret；其余 builtin-only）。
  await s.page.waitForFunction(() => {
    const card = document.querySelector('.project-card .project-open-split');
    return Boolean(card);
  }, null, { timeout: 8000 });
  await settle(s.page);
  return { ...s, requests };
}

try {
  // ── L1 桌面 本机：本地编辑器入口显示（行为不变） ────────────────────────────
  {
    const s = await projectSession({ width: 1280, height: 844, local: true });
    const { page } = s;
    const caret = page.locator('.project-card .project-open-caret');
    assert.equal(await caret.count(), 1, '本机控制台必须显示「用其他编辑器打开」下拉入口');
    assert.equal(await caret.isVisible(), true, '本机下拉入口可见');
    assert.equal(await page.locator('.project-card .project-open-primary-label').innerText(), '内置', '默认内置');
    await caret.click();
    const menu = page.locator('.project-open-menu');
    await menu.waitFor({ state: 'visible' });
    await menu.locator('button[data-app-id="vscode"]').waitFor({ state: 'visible', timeout: 5000 });
    assert.ok(await menu.locator('button[data-app-id="builtin"]').count() === 1, '菜单仍含内置项');
    assert.ok(await menu.locator('button[data-app-id="vscode"]').count() === 1, '菜单含探测到的编辑器');
    await page.keyboard.press('Escape');
    // 本机点选编辑器 → 正常 POST open-in-app。
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/projects/Example/open-in-app') && r.request().method() === 'POST'),
      (async () => {
        await caret.click();
        await page.locator('.project-open-menu button[data-app-id="vscode"]').click();
      })(),
    ]);
    assert.equal(resp.status(), 200, '本机 open-in-app 仍走服务端');
    await s.close();
    console.log('PASS L1 desktop local: local editor entry shown, menu + launch unchanged');
  }

  // ── L2 桌面 非本机：本地入口隐藏、只保留内置、旧偏好不生效 ────────────────────
  {
    const s = await projectSession({
      width: 1280, height: 844, local: false,
      storedPref: { id: 'vscode', label: 'VS Code' },
    });
    const { page, requests } = s;
    assert.equal(await page.locator('.project-card .project-open-caret').count(), 0, '非本机控制台：本地编辑器入口必须隐藏（不渲染）');
    assert.equal(await page.locator('.project-card .project-open-menu').count(), 0, '非本机无打开方式菜单');
    assert.equal(await page.locator('.project-card .project-open-split.is-builtin-only').count(), 1, '只剩内置浏览器入口');
    const primary = page.locator('.project-card .project-open-primary');
    assert.equal(await primary.isVisible(), true, '内置浏览器打开入口保留且可见');
    assert.equal(await page.locator('.project-card .project-open-primary-label').innerText(), '内置', '持久化的旧编辑器偏好在非本机不生效，主按钮回到内置');
    const before = requests.length;
    await primary.click();
    await settle(page);
    const postOpen = requests.filter((r) => r.method === 'POST' && r.url.includes('/open-in-app'));
    assert.equal(postOpen.length, 0, '非本机点击内置不得调用 open-in-app 本机应用启动接口');
    const appProbe = requests.slice(before).filter((r) => r.url.includes('/api/project-open-apps'));
    assert.equal(appProbe.length, 0, '非本机不探测本机应用');
    await s.close();
    console.log('PASS L2 desktop non-local: local editor entry hidden, builtin entry present and safe');
  }

  // ── L3 手机 390×844：本机 / 非本机两种状态下都保留内置浏览器入口 ────────────────
  for (const local of [true, false]) {
    const s = await projectSession({ width: 390, height: 844, mobile: true, local });
    const { page } = s;
    const primary = page.locator('.mobile-page[data-page="projects"] .project-card .project-open-primary');
    await primary.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await primary.isVisible(), true, `手机(390×844) local=${local}：内置浏览器入口可见`);
    assert.equal(await page.locator('.mobile-page[data-page="projects"] .project-card .project-open-primary-label').innerText(), '内置');
    assert.equal(await page.locator('.mobile-page[data-page="projects"] .project-card .project-open-caret').count(), 0,
      `手机(390×844) local=${local}：本地应用入口不出现`);
    const display = await page.locator('.mobile-page[data-page="projects"] .project-card .project-open-split').evaluate(
      (el) => getComputedStyle(el).display
    );
    assert.notEqual(display, 'none', `手机 local=${local}：split 未被手机层 CSS 隐藏（display=${display}）`);
    await s.close();
    console.log(`PASS L3 mobile 390x844 local=${local}: builtin entry kept, local-app entry absent`);
  }

  // ── L4 Office 外壳「打开方式」：本机显示 / 非本机隐藏 ─────────────────────────
  for (const local of [true, false]) {
    const s = await createSession(browser, {
      width: 1280, height: 844, colorScheme: 'light', baseURL: 'https://stand.test/',
      apiStubs: {
        '/api/canvas-writer': { body: { role: 'writer', epoch: 1 } },
        '/api/canvas-tabs': { body: { v: 2, tabs: [] } },
        '/api/console-origin': { body: { local } },
        '/api/office-open-apps': { body: { ext: 'docx', apps: [{ id: 'ms-word', label: 'Microsoft Word', icon: null }, { id: 'system', label: '系统默认应用', icon: null }] } },
        '/api/office/meta': { body: { path: 'D:/docs/a.docx', mtimeMs: 1, size: 1 } },
      },
    });
    const officeRequests = [];
    s.page.on('request', (req) => {
      if (req.url().includes('/api/office-open-apps') || req.url().includes('/api/office/open-in-app')) {
        officeRequests.push({ url: req.url(), method: req.method() });
      }
    });
    await s.boot();
    await s.page.evaluate(async () => {
      const { createOfficeShell } = await import('/js/viewers/officeShell.js');
      const pane = document.createElement('div');
      pane.id = 'local-only-office-pane';
      document.body.appendChild(pane);
      window.__officeShell = createOfficeShell(pane, { fmt: 'docx', absPath: 'D:/docs/a.docx', readOnly: false });
    });
    if (local) {
      await s.page.waitForSelector('#local-only-office-pane .project-open-split', { state: 'visible', timeout: 5000 });
      assert.equal(await s.page.locator('#local-only-office-pane .project-open-caret').isVisible(), true, 'Office 外壳本机显示打开方式入口');
    } else {
      await s.page.waitForFunction(() => !document.querySelector('#local-only-office-pane .project-open-split'), null, { timeout: 5000 });
      assert.equal(await s.page.locator('#local-only-office-pane .project-open-split').count(), 0, 'Office 外壳非本机移除打开方式入口');
      assert.equal(officeRequests.filter((r) => r.url.includes('/api/office-open-apps')).length, 0, 'Office 外壳非本机不探测本机应用');
    }
    await s.close();
    console.log(`PASS L4 office shell local=${local}: open-with entry ${local ? 'shown' : 'hidden'}`);
  }
  console.log('ALL PASS local-only-open-in-editor');
} finally {
  await browser.close();
}
