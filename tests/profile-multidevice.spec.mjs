// profile-multidevice.spec.mjs — 单页资料面 / 只读身份 + 官网指引（profile-multidevice 批）。
//
// 本 spec 是**浏览器消费面**测试（REST/WS 全部桩化、零实例、零生产端口），剩余判据两条：
//   ① 单页资料：手机个人资料页无「编辑资料」键、无层级子页入口；三个子页 id
//      在导航表里不复存在（点不到 = 真退役，不是藏起来）。
//   ② 只读身份 + 官网编辑指引：资料面零可编辑控件、零指向官网账号页的 <a href>、
//      零 window.open；指引以**纯文本**给出落点。
//      ⚠️ profile-complete 批（2026-11-18 作者令「在个人主页再次点击头像要能跳转
//      官网」）把手机 me 页的外链裁定收窄为「恰有一枚 = 资料卡大头像（官网出口）」；
//      桌面资料面与「编辑落点」那段纯文本指引的零外链口径**不变**（本 spec 判据同步）。
//
// 已随裁定① 退役（作者 2026-12-12 16:25）：本 spec 原有两条「设备清单」判据
// （③ 名称/平台/最近活动/状态/本机标记逐行；④ 逐设备独立退出按行 deviceId 隔离）
// 与一条「一拍刷新每张活体清单」判据（⑤ `ensureDeviceListLive` 单飞订阅）——
// 它们取证的对象 = 只读清单面 `profileDevices.js`，该面整件退役后这三条一并删除
// （不留对空气生效的假绿灯）。切换清单的现役判据在
// `tests/settings-device-switcher.spec.mjs`（本机 + 在线对端、行点击切换、零 `›`）。
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

const SELF = { id: 'dev-self', name: 'Mashiro-Mac', platform: 'macos' };

/** 桩化 boot：设备读数 = 上游 /api/neblink/status 的真实形状。 */
async function boot(page, mobile) {
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1600, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'en');
    localStorage.setItem('stand_sw', '0');
    window.__openCalls = [];
    window.open = (...a) => { window.__openCalls.push(a); return { location: { href: '' }, close() {} }; };
  });
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/neblink/status') {
        return route.fulfill({
          json: { loggedIn: true, device: { ...SELF, displayName: 'Fixture User', email: 'fixture@example.test', githubLogin: 'FixtureGitHub' }, peers: [] },
        });
      }
      if (p === '/api/users/search') {
        return route.fulfill({ json: { found: true, user: { userId: 'u-self', username: 'Mashiro', display_name: 'Fixture User', avatar: null }, relation_status: 'self' } });
      }
      return route.fulfill({ json: {} });
    }
    const file = normalize(join(web, p));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try { return route.fulfill({ status: 200, contentType: mime[extname(file)] || 'application/octet-stream', body: readFileSync(file) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.routeWebSocket(/\/ws/, ws => {
    const config = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    config();
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'root', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'root' }));
    ws.onMessage(raw => { try { if (JSON.parse(raw).type === 'getConfig') config(); } catch { /* 忽略非 JSON 帧 */ } });
  });
  await page.goto('http://localhost:1/');
  if (mobile) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'));
  } else {
    await page.waitForSelector('#settings-btn', { timeout: 20000 });
    await page.locator('#settings-btn').click();
    await expect(page.locator('#settings-content')).toBeVisible();
  }
}

/** 手机：工作台 → 个人资料页。 */
async function openMobileMe(page) {
  await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
  await page.locator('.mobile-page[data-page="workbench"] .mf-me-entry').click();
  await expect(page.locator('.mobile-page[data-page="me"]')).toHaveClass(/live/);
}

/**
 * 桌面：开个人资料面。入口 = `settingsIdentity.openProfileFace()` 这一个模块出口
 * （设置页身份卡胶囊在现行产品里已退役 —— `tests/settings-identity-card.spec.mjs`
 * 断言 `#settings-identity-card` 计数为 0；本 spec 走同一模块出口，不依赖已退役的
 * DOM 入口）。
 */
async function openProfileFace(page) {
  await page.evaluate(async () => (await import('/js/settingsIdentity.js')).openProfileFace());
  await expect(page.locator('#settings-profile-overlay')).toBeVisible();
}

for (const mobile of [false, true]) {
  const tag = mobile ? 'mobile' : 'desktop';

  test(`${tag}: profile is a single page — no edit action, no subpages, and no device list face`, async ({ page }) => {
    await boot(page, mobile);

    // ① 导航表里三个子页 id 已整族退役（不是隐藏：pushPage 也到不了）。
    const pages = await page.evaluate(async () => {
      const nav = await import('/js/mobile/navController.js');
      return { hasPushPage: typeof nav.pushPage === 'function' };
    });
    expect(pages.hasPushPage).toBe(true);
    const subpageReachable = await page.evaluate(async () => {
      const nav = await import('/js/mobile/navController.js');
      nav.dockTo('workbench');
      for (const id of ['me-user', 'me-avatar', 'me-bind']) {
        nav.pushPage(id);
        if (window.__nfMobileNav && window.__nfMobileNav.top === id) return id;
      }
      return '';
    });
    expect(subpageReachable, 'me-user / me-avatar / me-bind 必须不可达').toBe('');

    if (mobile) {
      await openMobileMe(page);
      const me = page.locator('.mobile-page[data-page="me"]');
      await expect(me.locator('#me-edit-profile')).toHaveCount(0);
      await expect(me.locator('[data-me-page]')).toHaveCount(0);
      await expect(me.locator('.mf-me-card.sp-identity')).toHaveCount(1);
      await expect(me.locator('.mf-me-avatar-frame.huge')).toHaveCount(1);
      // 裁定①：只读设备清单面整件退役 —— 本页零设备行、零列表容器、零退出键。
      await expect(me.locator('[data-device-list]')).toHaveCount(0);
      await expect(me.locator('.pd-device-row')).toHaveCount(0);
      await expect(me.locator('[data-device-signout]')).toHaveCount(0);
    } else {
      await openProfileFace(page);
      const overlay = page.locator('#settings-profile-overlay');
      await expect(overlay.locator('[data-device-list]')).toHaveCount(0);
      await expect(overlay.locator('.pd-device-row')).toHaveCount(0);
    }

    // ② 只读身份 + 官网编辑指引（纯文本）；零身份可编辑控件 / 零 <a href> / 零 window.open。
    //    ⚠️ 2026-12-12 判据重锚（bot-unify 相 3，be4639798 2026-12-07）：本面此后挂了
    //    共享「个人资料与记忆」编辑器（`#settings-profile-memory` →
    //    `mountSharedPersonalMemory`），其源码编辑框是一枚真实 `<textarea>` ⇒ 旧判据
    //    「整面零 input/select/textarea/switch」与产品现状不符。身份读数面**仍**零
    //    可编辑控件，故判据收窄而不放宽：input/select/switch/contenteditable 恒 0，
    //    `<textarea>` 恰 1 枚且必须落在 `.shared-personal-memory` 内（记忆编辑器本体）。
    if (!mobile) {
      const overlay = page.locator('#settings-profile-overlay');
      await expect(overlay.locator('input, select, [contenteditable="true"], [role="switch"]')).toHaveCount(0);
      await expect(overlay.locator('textarea')).toHaveCount(1);
      await expect(overlay.locator('.shared-personal-memory textarea')).toHaveCount(1);
      await expect(overlay.locator('a[href]')).toHaveCount(0);
      // profile-page-cleanup 批：桌面面的「修改请前往官网账号页」句已撤；只剩只读说明句。
      const guidance = await overlay.locator('.sp-note').allTextContents();
      expect(guidance.join(' ')).not.toContain('mystand.space');
      expect(await page.evaluate(() => window.__openCalls.length)).toBe(0);
    } else {
      const me = page.locator('.mobile-page[data-page="me"]');
      // 同上（手机面 2026-12-07 e6ded8a3c 挂入同一编辑器）：身份读数零可编辑控件，
      // 唯一 `<textarea>` = 记忆编辑器。
      await expect(me.locator('input, select, [contenteditable="true"], [role="switch"]')).toHaveCount(0);
      await expect(me.locator('textarea')).toHaveCount(1);
      await expect(me.locator('.shared-personal-memory textarea')).toHaveCount(1);
      // ⚠️ profile-complete 批（2026-11-18）：手机个人主页**恰有一枚**外链 = 资料卡
      //    大头像（官网出口，作者令「在个人主页再次点击头像要能跳转官网」）。旧判据
      //    「零 <a href>」按新裁定收窄为「外链只有头像这一枚」；桌面资料面仍零外链。
      await expect(me.locator('a[href]')).toHaveCount(1);
      const avatar = me.locator('.mf-me-avatar-frame.huge');
      await expect(avatar).toHaveAttribute('href', 'https://mystand.space');
      await expect(avatar).toHaveAttribute('target', '_blank');
      await expect(avatar).toHaveAttribute('rel', 'noopener noreferrer');
      // profile-page-cleanup 批：编辑指引小字已撤（零 .mf-me-hint）。
      await expect(me.locator('.mf-me-hint')).toHaveCount(0);
      expect(await page.evaluate(() => window.__openCalls.length)).toBe(0);
    }
  });
}
