#!/usr/bin/env node
// project-open-detect.spec.mjs — 项目卡「打开方式」下拉：本机编辑器**自动检测 + 专属图标**（editor-auto-detect 批 2026-12-12；
// 作者 2026-12-12 二审：去掉「重新检测」按钮、每个编辑器显示自己的图标）。
//
// 作者令：「这个选择编辑器打开应该自动检测而不是用户指定。」／「不需要重新检测的按钮」／
// 「为什么要自己绘制，我是说用它们的原图标。它们原生的图标」。给出钉住的合同（改前是「内置 + 选择其他编辑器… + 手输可执行文件路径」）：
//   D1 下拉 = 「内置」+ 后端探测到的本机已安装编辑器（标签/顺序/路径提示全部来自 API）；无手动重检按钮，
//      每次打开下拉静默重探（`?refresh=1`）
//   D2 手输路径区**不存在**（输入框/提交钮/「选择其他编辑器…」行全退役）
//   D3 点选探测项 → POST open-in-app 只带 {path, app:<id>}，偏好落 localStorage 并写回按钮（按钮沿用同一张原生图标）
//   D4 探测为空 → 单行空态说明（无按钮）；重开菜单即静默重探出结果
//   D5 旧偏好 `custom`（手输路径年代）回落「内置」，不再向服务端要路径
//   D6 每行渲染后端按 appId 下发的**真实原生图标**（`<img src=/api/project-open-apps/<id>/icon>`，
//      前端零手绘品牌 SVG）；提不到图标的行回落通用面；内置仍是文件夹
//
// 说明：图标字节由 JVM 侧从本机 exe/.app/.desktop 提取（Windows 走 PrivateExtractIcons，
// 单测 ProjectOpenAppsSpec 的真机用例钉 64×64），本 spec 打桩在浏览器侧，故用可辨识的
// SVG 色块代表「每个 appId 各自一份不同字节」。
//
// 零实例、零端口：静态资源来自仓内 web 树，API 走 createSession 打桩（与
// tests/project-open-contract.test.mjs 同一装置）。

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createSession, loadPlaywright, settle } from '../scripts/lib/visual-harness.mjs';

const EVIDENCE = 'D:/stand/stand/.stand/tmp/task-4659-fa8e1042/evidence';
mkdirSync(EVIDENCE, { recursive: true });

const DETECTED_APPS = [
  { id: 'vscode', label: 'VS Code', kind: 'editor', path: 'C:\\Program Files\\Microsoft VS Code\\Code.exe', source: 'install-dir', icon: '/api/project-open-apps/vscode/icon' },
  { id: 'cursor', label: 'Cursor', kind: 'editor', path: 'C:\\Users\\dev\\AppData\\Local\\Programs\\cursor\\Cursor.exe', source: 'install-dir', icon: '/api/project-open-apps/cursor/icon' },
  { id: 'jetbrains-idea', label: 'IntelliJ IDEA', kind: 'editor', path: 'C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\scripts\\idea.cmd', source: 'toolbox', icon: '/api/project-open-apps/jetbrains-idea/icon' },
  { id: 'file-manager', label: 'File manager', kind: 'system', path: 'C:\\Windows\\explorer.exe', source: null, icon: '/api/project-open-apps/file-manager/icon' },
  // 后端提不出原生图标（`icon` 为 null）⇒ 前端必须回落通用面，绝不冒用别人家的标志。
  { id: 'future-editor', label: 'Future Editor', kind: 'editor', path: 'C:\\Tools\\future-editor.exe', source: 'install-dir', icon: null },
  // 有图标 URL 但服务端提不出字节（真机形态：WindowsApps 的 wt.exe 别名 exe 无图标资源
  // ⇒ 端点 404）⇒ `<img>` onerror 必须降级为通用面，不留空槽。
  { id: 'windows-alias', label: 'Windows Terminal', kind: 'system', path: 'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe', source: 'path', icon: '/api/project-open-apps/windows-alias/icon' },
];

/** 图标端点桩：后端真实出的是 PNG（Windows 提取）/SVG（linux 主题）；这里用可辨识的
 *  矢量色块代表「每个 appId 各自一份不同字节」，因为本 spec 打桩在浏览器侧，不跑 JVM。 */
const iconStub = (color) => ({
  raw: `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${color}"/><circle cx="32" cy="32" r="12" fill="#fff" opacity=".85"/></svg>`,
  contentType: 'image/svg+xml',
});
const ICON_STUBS = {
  '/api/project-open-apps/vscode/icon': iconStub('#0E7CCA'),
  '/api/project-open-apps/cursor/icon': iconStub('#4B5563'),
  '/api/project-open-apps/jetbrains-idea/icon': iconStub('#E4553F'),
  '/api/project-open-apps/file-manager/icon': iconStub('#F5B301'),
  // 真机同形：别名 exe 无图标资源 ⇒ 端点 404，前端必须走 onerror 降级。
  '/api/project-open-apps/windows-alias/icon': { status: 404, body: { error: 'icon unavailable' } },
};
/** 有 URL 但取不到字节的 appId（只验证降级路径）。 */
const ICONLESS_IDS = new Set(['windows-alias']);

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
      ...ICON_STUBS,
    },
  });
  const requests = [];
  s.page.on('request', (req) => {
    const url = req.url();
    // 只记列表端点调用：`/api/project-open-apps/<id>/icon` 是图标字节请求，不算「重探」。
    if (url.includes('/api/project-open-apps') && !url.includes('/icon')) requests.push({ url, method: req.method() });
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
    check(`[${theme}] D1 下拉列出内置 + 探测结果`, JSON.stringify(labels) === JSON.stringify(['内置', ...DETECTED_APPS.map((a) => a.label)]), JSON.stringify(labels));
    check(`[${theme}] D1 探测项带路径提示（title = 后端返回的 path）`, await page.locator('.project-open-menu [data-app-id="vscode"]').getAttribute('title') === DETECTED_APPS[0].path);
    check(`[${theme}] D1 探测到的系统入口（file-manager）也在列`, await page.locator('.project-open-menu [data-app-id="file-manager"]').count() === 1);
    // 作者 2026-12-12 二审：没有手动「重新检测」按钮 —— 每次打开下拉静默重探（refresh=1）。
    check(`[${theme}] D1 下拉无「重新检测」按钮`, await page.locator('.project-open-menu [data-rescan-open-apps]').count() === 0 && (await page.locator('.project-open-menu').innerText()).includes('重新检测') === false);
    check(`[${theme}] D1 打开下拉即静默重探（refresh=1）`, s.requests.filter((r) => r.url.includes('/api/project-open-apps')).length === 1 && s.requests[0].url.includes('refresh=1'), JSON.stringify(s.requests.map((r) => r.url)));

    // D6：每行渲染后端从**本机应用本体**提取的原生图标（作者令 2026-12-12：
    // 「为什么要自己绘制，我是说用它们的原图标」）。前端不再手绘任何品牌图形。
    const iconReport = await page.evaluate((apps) => {
      const rowOf = (id) => document.querySelector(`.project-open-menu [data-app-id="${id}"]`);
      const iconOf = (id) => {
        const row = rowOf(id);
        const img = row && row.querySelector('.project-open-app-icon img');
        const svg = row && row.querySelector('[data-editor-icon]');
        return { src: img?.getAttribute('src') || null, svg: svg?.getAttribute('data-editor-icon') || null };
      };
      const builtin = document.querySelector('.project-open-menu [data-app-id="builtin"] [data-editor-icon]');
      return {
        perApp: Object.fromEntries(apps.map((a) => [a.id, iconOf(a.id)])),
        builtin: builtin ? builtin.getAttribute('data-editor-icon') : null,
      };
    }, DETECTED_APPS);
    check(`[${theme}] D6 内置仍是文件夹图标（通用面，非品牌）`, iconReport.builtin === 'folder', JSON.stringify(iconReport.builtin));
    const withIcon = DETECTED_APPS.filter((a) => a.icon && !ICONLESS_IDS.has(a.id));
    const wrongIcons = withIcon.filter((a) => iconReport.perApp[a.id]?.src !== a.icon);
    check(
      `[${theme}] D6 有原生图标的行渲染 <img src=/api/project-open-apps/<id>/icon>（${withIcon.map((a) => a.id).join('/')}）`,
      wrongIcons.length === 0,
      JSON.stringify(wrongIcons.map((a) => [a.id, iconReport.perApp[a.id]]))
    );
    const srcs = withIcon.map((a) => iconReport.perApp[a.id].src);
    check(`[${theme}] D6 每个应用的图标各自独立（src 互不相同）`, new Set(srcs).size === srcs.length, JSON.stringify(srcs));
    const noBrandSvg = withIcon.filter((a) => iconReport.perApp[a.id]?.svg !== null);
    check(
      `[${theme}] D6 有原生图标的行不再渲染任何手绘 SVG`,
      noBrandSvg.length === 0,
      JSON.stringify(noBrandSvg.map((a) => [a.id, iconReport.perApp[a.id].svg]))
    );
    check(
      `[${theme}] D6 提不到原生图标的行回落通用图标`,
      iconReport.perApp['future-editor']?.src === null && iconReport.perApp['future-editor']?.svg === 'generic',
      JSON.stringify(iconReport.perApp['future-editor'])
    );
    // 图标 404（真机 wt.exe 别名 exe 形态）⇒ onerror 降级，不许留空槽。
    check(
      `[${theme}] D6 图标请求失败的行降级为通用图标（不留空槽）`,
      !iconReport.perApp['windows-alias']?.src && iconReport.perApp['windows-alias']?.svg === 'generic',
      JSON.stringify(iconReport.perApp['windows-alias'])
    );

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
    // 已选编辑器在卡片按钮上显示同一张原生图标（不是通用代码图标、不是手绘 SVG）。
    const chosenIcon = await page.evaluate(() => {
      const split = document.querySelector('.project-card .project-open-split');
      const img = split?.querySelector('.project-open-primary-icon img');
      return {
        src: img?.getAttribute('src') || null,
        svg: split?.querySelector('.project-open-primary-icon [data-editor-icon]')?.getAttribute('data-editor-icon') || null,
        label: split?.querySelector('.project-open-primary-label')?.textContent?.trim() || '',
      };
    });
    check(
      `[${theme}] D3 已选编辑器在按钮上沿用同一原生图标`,
      chosenIcon.src === '/api/project-open-apps/vscode/icon' && chosenIcon.svg === null && chosenIcon.label === 'VS Code',
      JSON.stringify(chosenIcon)
    );
    const headerClip = await page.evaluate(() => {
      const r = document.querySelector('.project-card').getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(Math.min(r.height, 130)) };
    });
    await page.screenshot({ path: `${EVIDENCE}/project-open-detect-${theme}-chosen.png`, clip: headerClip, animations: 'disabled' });
    check(`[${theme}] 无 JS 异常`, s.errors.length === 0, JSON.stringify(s.errors.slice(0, 3)));
    await s.close();
  }

  // ── D4：探测为空 → 仅一行空态说明（无「重新检测」按钮）；重开菜单即静默重探 ──────
  {
    const s = await session({ apps: [] });
    const { page } = s;
    await openMenu(page);
    check('D4 空态说明可见', await page.locator('.project-open-empty').isVisible());
    const emptyText = await page.locator('.project-open-empty').innerText();
    check('D4 空态只有一行简洁提示（不指向任何按钮）', emptyText.trim() === '未检测到本机已安装的编辑器', emptyText);
    check('D4 空态没有任何按钮式补救入口', await page.locator('.project-open-menu [data-rescan-open-apps]').count() === 0);
    check('D4 空态下仍只剩「内置」可点', await page.locator('.project-open-menu button[role="menuitemradio"]').count() === 1);
    await page.locator('.project-open-menu').first().screenshot({ path: `${EVIDENCE}/project-open-detect-empty.png`, animations: 'disabled' });

    // 重开菜单 = 静默重探（refresh=1），装好编辑器后无需任何手动按钮
    s.appsStub.body = { apps: [DETECTED_APPS[0], DETECTED_APPS[2]] };
    await page.keyboard.press('Escape');
    await openMenu(page);
    await page.waitForFunction(() => document.querySelectorAll('.project-open-menu button[role="menuitemradio"]').length === 3);
    const reopened = s.requests.filter((r) => r.url.includes('/api/project-open-apps'));
    check('D4 重开菜单即静默重探（每次都带 refresh=1）', reopened.length === 2 && reopened.every((r) => r.url.includes('refresh=1')), JSON.stringify(reopened.map((r) => r.url)));
    const labels = await page.locator('.project-open-menu button[role="menuitemradio"] .project-open-app-label').allInnerTexts();
    check('D4 重开后列表刷新为新探测结果', JSON.stringify(labels) === JSON.stringify(['内置', 'VS Code', 'IntelliJ IDEA']), JSON.stringify(labels));
    check('D4 空态消失', await page.locator('.project-open-empty').count() === 0);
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
