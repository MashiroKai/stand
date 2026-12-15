#!/usr/bin/env node
// project-open-detect.spec.mjs — 项目卡「打开方式」下拉：本机编辑器**自动检测 + 原生图标**
// （editor-auto-detect 批 2026-12-12；open-with-fix 批 2026-12-14）。
//
// 作者令三连：
//   2026-12-12「这个选择编辑器打开应该自动检测而不是用户指定。」
//   2026-12-12「不需要重新检测的按钮」「为什么要自己绘制，我是说用它们的原图标。它们原生的图标」
//   2026-12-14「点了没反应；而且连最基本的 Windows 资源管理器都没有。修好它，至少提供
//               Windows 资源管理器 + 常见编辑器选项。」
//
// 钉住的合同：
//   D0 点击**立刻**出菜单（探测在途也有可见反馈：loading 行）——「点了没反应」的回归钉
//   D1 菜单顺序 = 文件管理器 → 探测到的编辑器 → 可选终端 → 内置（文件管理器恒在第一行）
//   D2 手输路径区不存在（输入框/提交钮/「选择其他编辑器…」行全退役）
//   D3 点选探测项 → POST open-in-app 只带 {path, app:<id>}，偏好落 localStorage 并写回按钮
//   D4 探测为空 → 每条缺口都有显式空态说明（文件管理器缺口 + 编辑器缺口），无补救按钮
//   D5 旧偏好 `custom` 回落「内置」
//   D6 每行渲染后端按 appId 下发的**真实原生图标**（`<img src=/api/project-open-apps/<id>/icon>`）
//   D7 探测失败（HTTP 5xx）→ 显式失败行（带原因），不静默、不吞
//
// 零实例、零端口：静态资源来自仓内 web 树，API 走 createSession 打桩（与
// tests/project-open-contract.test.mjs 同一装置）。

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createSession, loadPlaywright, settle } from '../scripts/lib/visual-harness.mjs';

const EVIDENCE = 'D:/stand/stand/.stand/tmp/task-4867-e00905a4/evidence';
mkdirSync(EVIDENCE, { recursive: true });

/** 后端探测面（file-manager 恒在 + 编辑器 + 可选终端；顺序 = 后端 orderApps 的输出）。 */
const FILE_MANAGER = {
  id: 'file-manager', label: 'Windows 资源管理器', kind: 'file-manager',
  path: 'C:\\Windows\\explorer.exe', source: 'system', icon: '/api/project-open-apps/file-manager/icon',
};
const EDITOR_APPS = [
  { id: 'vscode', label: 'VS Code', kind: 'editor', path: 'C:\\Program Files\\Microsoft VS Code\\Code.exe', source: 'install-dir', icon: '/api/project-open-apps/vscode/icon' },
  { id: 'cursor', label: 'Cursor', kind: 'editor', path: 'C:\\Users\\dev\\AppData\\Local\\Programs\\cursor\\Cursor.exe', source: 'install-dir', icon: '/api/project-open-apps/cursor/icon' },
  { id: 'jetbrains-idea', label: 'IntelliJ IDEA', kind: 'editor', path: 'C:\\Users\\dev\\AppData\\Local\\JetBrains\\Toolbox\\scripts\\idea.cmd', source: 'toolbox', icon: '/api/project-open-apps/jetbrains-idea/icon' },
  // 后端提不出原生图标（`icon` 为 null）⇒ 前端必须回落通用面，绝不冒用别人家的标志。
  { id: 'future-editor', label: 'Future Editor', kind: 'editor', path: 'C:\\Tools\\future-editor.exe', source: 'install-dir', icon: null },
  // 有图标 URL 但服务端提不出字节（真机形态：WindowsApps 的 wt.exe 是 0 字节别名 exe，
  // 无图标资源 ⇒ 端点 404）⇒ `<img>` onerror 必须降级为通用面，不留空槽。
  { id: 'alias-editor', label: 'Alias Editor', kind: 'editor', path: 'C:\\Tools\\alias.exe', source: 'path', icon: '/api/project-open-apps/alias-editor/icon' },
];
const TERMINAL = {
  id: 'terminal', label: 'Windows 终端', kind: 'terminal',
  path: 'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe', source: 'path',
  icon: '/api/project-open-apps/terminal/icon',
};
const DETECTED_APPS = [FILE_MANAGER, ...EDITOR_APPS, TERMINAL];
/** 菜单里期望的标签顺序：文件管理器 → 编辑器（后端顺序）→ 终端 → 内置。 */
const EXPECTED_LABELS = [FILE_MANAGER.label, ...EDITOR_APPS.map((a) => a.label), TERMINAL.label, '内置'];

/** 图标端点桩：后端真实出的是 PNG（Windows 提取）/SVG（linux 主题）；这里用可辨识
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
  '/api/project-open-apps/terminal/icon': iconStub('#2B2B2B'),
  // 真机同形：0 字节别名 exe 无图标资源 ⇒ 端点 404，前端必须走 onerror 降级（不留空槽）。
  '/api/project-open-apps/alias-editor/icon': { status: 404, body: { error: 'icon unavailable' } },
};
/** 有 URL 但取不到字节的 appId（只验证降级路径）。 */
const ICONLESS_IDS = new Set(['alias-editor']);
/** 故意 404 的图标请求会在控制台留下资源加载错误（应用自己上报 `[nf-js-error]`）——
 *  这是本 spec 主动制造的面，断言「无 JS 异常」时按 URL 精确排除，别把别的异常一起放过。 */
const isDeliberateIconFailure = (line) => line.includes('/api/project-open-apps/alias-editor/icon');

let checks = 0;
let failures = 0;
function check(name, cond, extra = '') {
  checks++;
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? ` — ${extra}` : ''}`);
}

const { mod } = loadPlaywright();
const browser = await mod.chromium.launch({ headless: true });

async function session({ theme = 'light', apps = DETECTED_APPS, storedPref = null, appsStatus = 200 } = {}) {
  const appsStub = appsStatus === 200 ? { body: { apps } } : { status: appsStatus, body: { error: 'boom' } };
  const s = await createSession(browser, {
    width: 1280, height: 844, colorScheme: theme,
    baseURL: 'https://stand.test/',
    apiStubs: {
      '/api/canvas-writer': { body: { role: 'writer', epoch: 1 } },
      '/api/canvas-tabs': { body: { v: 2, tabs: [] } },
      '/api/projects': { body: { projects: [{ name: 'Example', workspace: '/example/workspace', description: 'Project workspace' }] } },
      '/api/project-open-apps': appsStub,
      '/api/console-origin': { body: { local: true } },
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
  // ── D0：点击立刻有反应（探测在途也先上菜单 + loading 行）───────────────────────
  {
    const s = await session({ theme: 'light' });
    const { page } = s;
    // 用后注册的 route 覆盖打桩端点：延迟 1500ms 才回结果（= 慢/冷探测面）。
    await page.route('**/api/project-open-apps?**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ apps: DETECTED_APPS }) });
    });
    const t0 = Date.now();
    await page.locator('.project-card [data-open-menu]').first().click();
    await page.locator('.project-open-menu').first().waitFor({ state: 'visible', timeout: 800 });
    const elapsed = Date.now() - t0;
    check('D0 点击后菜单立刻出现（不等待探测往返）', elapsed < 800, `${elapsed}ms`);
    check('D0 探测在途时菜单有 loading 行（点击必有可见反馈）',
      await page.locator('.project-open-menu [data-open-apps-loading]').count() === 1
      && (await page.locator('.project-open-menu').getAttribute('aria-busy')) === 'true');
    await page.locator('.project-open-menu [data-app-id="builtin"]').waitFor({ state: 'visible', timeout: 5000 });
    check('D0 探测回来后 loading 行消失、行已填满',
      await page.locator('.project-open-menu [data-open-apps-loading]').count() === 0
      && (await page.locator('.project-open-menu').getAttribute('aria-busy')) === null);
    const d0Errors = s.errors.filter((line) => !isDeliberateIconFailure(line));
    check('D0 无 JS 异常', d0Errors.length === 0, JSON.stringify(d0Errors.slice(0, 3)));
    await s.close();
  }

  // ── D1/D2/D3/D6：顺序 + 无手输路径 + 点选即打开 + 原生图标（浅色与深色各一遍）──────
  for (const theme of ['light', 'dark']) {
    const s = await session({ theme });
    const { page } = s;
    await openMenu(page);

    const labels = await page.locator('.project-open-menu button[role="menuitemradio"] .project-open-app-label').allInnerTexts();
    check(`[${theme}] D1 顺序 = 文件管理器 → 编辑器 → 终端 → 内置`,
      JSON.stringify(labels) === JSON.stringify(EXPECTED_LABELS), JSON.stringify(labels));
    check(`[${theme}] D1 第一行是文件管理器（作者 2026-12-14：至少要 Windows 资源管理器）`,
      await page.locator('.project-open-menu button[role="menuitemradio"]').first().getAttribute('data-app-id') === 'file-manager');
    check(`[${theme}] D1 探测项带路径提示（title = 后端返回的 path）`,
      await page.locator('.project-open-menu [data-app-id="vscode"]').getAttribute('title') === EDITOR_APPS[0].path);
    check(`[${theme}] D1 文件管理器行 title = explorer.exe 路径`,
      await page.locator('.project-open-menu [data-app-id="file-manager"]').getAttribute('title') === FILE_MANAGER.path);
    // 作者 2026-12-12 二审：没有手动「重新检测」按钮 —— 每次打开下拉静默重探（refresh=1）。
    check(`[${theme}] D1 下拉无「重新检测」按钮`,
      await page.locator('.project-open-menu [data-rescan-open-apps]').count() === 0
      && (await page.locator('.project-open-menu').innerText()).includes('重新检测') === false);
    check(`[${theme}] D1 打开下拉即静默重探（refresh=1）`,
      s.requests.filter((r) => r.url.includes('/api/project-open-apps')).length === 1
      && s.requests[0].url.includes('refresh=1'), JSON.stringify(s.requests.map((r) => r.url)));

    // D6：每行渲染后端从**本机应用本体**提取的原生图标。
    const iconReport = await page.evaluate((apps) => {
      const iconOf = (id) => {
        const row = document.querySelector(`.project-open-menu [data-app-id="${id}"]`);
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
    check(`[${theme}] D6 有原生图标的行不再渲染任何手绘 SVG`,
      noBrandSvg.length === 0, JSON.stringify(noBrandSvg.map((a) => [a.id, iconReport.perApp[a.id]])));
    check(`[${theme}] D6 提不到原生图标的行回落通用图标`,
      iconReport.perApp['future-editor']?.src === null && iconReport.perApp['future-editor']?.svg === 'generic',
      JSON.stringify(iconReport.perApp['future-editor']));
    check(`[${theme}] D6 图标请求失败的行降级为通用图标（不留空槽）`,
      !iconReport.perApp['alias-editor']?.src && iconReport.perApp['alias-editor']?.svg === 'generic',
      JSON.stringify(iconReport.perApp['alias-editor']));

    // D2：手输路径整区退役。
    check(`[${theme}] D2 无手输路径输入框`, await page.locator('.project-custom-editor-input').count() === 0);
    check(`[${theme}] D2 无「选择其他编辑器…」行`, await page.locator('.project-open-menu [data-open-custom-editor]').count() === 0);
    check(`[${theme}] D2 菜单里没有任何 input/textarea`,
      await page.locator('.project-open-menu input, .project-open-menu textarea').count() === 0);

    // 截图：卡片 + 菜单整幅（暗/亮对照）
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

    // D3：点选探测项 → 只带 {path, app}，偏好写回按钮。
    await page.locator('.project-open-menu [data-app-id="vscode"]').click();
    await page.waitForFunction(() => document.querySelector('.project-card .project-open-primary-label')?.textContent === 'VS Code');
    const posted = s.requests.find((r) => r.method === 'POST' && r.url.includes('/open-in-app'));
    const body = posted ? JSON.parse(posted.body) : {};
    check(`[${theme}] D3 POST 只带 {path, app:vscode}`,
      body.app === 'vscode' && body.path === '/example/workspace' && !('customPath' in body), JSON.stringify(body));
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('stand.projectOpenApp') || '{}'));
    check(`[${theme}] D3 偏好持久化（id=vscode, 无 customPath）`,
      stored.id === 'vscode' && stored.label === 'VS Code' && !('customPath' in stored), JSON.stringify(stored));
    await openMenu(page);
    check(`[${theme}] D3 重开下拉时探测项为已选态`,
      await page.locator('.project-open-menu [data-app-id="vscode"]').getAttribute('aria-checked') === 'true');
    await page.keyboard.press('Escape');
    const chosenIcon = await page.evaluate(() => {
      const split = document.querySelector('.project-card .project-open-split');
      const img = split?.querySelector('.project-open-primary-icon img');
      return {
        src: img?.getAttribute('src') || null,
        svg: split?.querySelector('.project-open-primary-icon [data-editor-icon]')?.getAttribute('data-editor-icon') || null,
        label: split?.querySelector('.project-open-primary-label')?.textContent?.trim() || '',
      };
    });
    check(`[${theme}] D3 已选编辑器在按钮上沿用同一原生图标`,
      chosenIcon.src === '/api/project-open-apps/vscode/icon' && chosenIcon.svg === null && chosenIcon.label === 'VS Code',
      JSON.stringify(chosenIcon));
    const realErrors = s.errors.filter((line) => !isDeliberateIconFailure(line));
    check(`[${theme}] 无 JS 异常`, realErrors.length === 0, JSON.stringify(realErrors.slice(0, 3)));
    await s.close();
  }

  // ── D4：探测为空 → 两条显式缺口说明（文件管理器 + 编辑器），仍只剩内置可点 ─────────
  {
    const s = await session({ apps: [] });
    const { page } = s;
    await openMenu(page);
    const notices = await page.locator('.project-open-empty').allInnerTexts();
    check('D4 编辑器缺口有显式说明', notices.some((t) => t.includes('未检测到本机已安装的编辑器')), JSON.stringify(notices));
    check('D4 文件管理器缺口有显式说明（Linux 无文件管理器形态）',
      notices.some((t) => t.includes('未找到本机文件管理器')), JSON.stringify(notices));
    check('D4 空态没有任何按钮式补救入口', await page.locator('.project-open-menu [data-rescan-open-apps]').count() === 0);
    check('D4 空态下仍只剩「内置」可点',
      await page.locator('.project-open-menu button[role="menuitemradio"]').count() === 1);
    await page.locator('.project-open-menu').first().screenshot({ path: `${EVIDENCE}/project-open-detect-empty.png`, animations: 'disabled' });

    // 重开菜单 = 静默重探（refresh=1），装好编辑器后无需任何手动按钮。
    s.appsStub.body = { apps: [FILE_MANAGER, EDITOR_APPS[0], EDITOR_APPS[2]] };
    await page.keyboard.press('Escape');
    await openMenu(page);
    await page.waitForFunction((n) => document.querySelectorAll('.project-open-menu button[role="menuitemradio"]').length === n, 4);
    const reopened = s.requests.filter((r) => r.url.includes('/api/project-open-apps'));
    check('D4 重开菜单即静默重探（每次都带 refresh=1）',
      reopened.length === 2 && reopened.every((r) => r.url.includes('refresh=1')), JSON.stringify(reopened.map((r) => r.url)));
    const labels = await page.locator('.project-open-menu button[role="menuitemradio"] .project-open-app-label').allInnerTexts();
    check('D4 重开后列表刷新为新探测结果',
      JSON.stringify(labels) === JSON.stringify([FILE_MANAGER.label, 'VS Code', 'IntelliJ IDEA', '内置']), JSON.stringify(labels));
    check('D4 空态消失', await page.locator('.project-open-empty').count() === 0);
    const d4Errors = s.errors.filter((line) => !isDeliberateIconFailure(line));
    check('D4 无 JS 异常', d4Errors.length === 0, JSON.stringify(d4Errors.slice(0, 3)));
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
    const d5Errors = s.errors.filter((line) => !isDeliberateIconFailure(line));
    check('D5 无 JS 异常', d5Errors.length === 0, JSON.stringify(d5Errors.slice(0, 3)));
    await s.close();
  }

  // ── D7：探测失败 → 显式失败行（带原因），绝不静默 ──────────────────────────────
  {
    const s = await session({ appsStatus: 500 });
    const { page } = s;
    await openMenu(page);
    const notice = page.locator('.project-open-empty[data-open-apps-empty="error"]');
    await notice.waitFor({ state: 'visible', timeout: 5000 });
    const text = await notice.innerText();
    check('D7 探测失败有显式失败行（含原因）', text.includes('本机应用探测失败') && text.includes('500'), text);
    check('D7 失败态仍可点到「内置」',
      await page.locator('.project-open-menu [data-app-id="builtin"]').count() === 1);
    await page.locator('.project-open-menu').first().screenshot({ path: `${EVIDENCE}/project-open-detect-error.png`, animations: 'disabled' });
    const d7Errors = s.errors.filter((line) => !isDeliberateIconFailure(line));
    check('D7 无 JS 异常', d7Errors.length === 0, JSON.stringify(d7Errors.slice(0, 3)));
    await s.close();
  }

  console.log(`\nPROJECT OPEN DETECT: ${checks - failures} pass / ${failures} fail`);
  if (failures) process.exitCode = 1;
} finally {
  await browser.close();
}
