// app-stage1-version-sync.spec.mjs — 段 1「版本同步四件」前端验收（stand 仓）。
//
// 覆盖：
//   A. 超窗只读降级 + 置顶升级入口；查看可用；发送/执行禁用；升级（新页面回到窗口内）恢复写能力；
//   B. 窗口内静默；老引擎（无 window 键）退回既有可关提示且不降级只读；老服务端不崩；
//   C. 控制台设备列表：engine / 桌面客户端 / 手机端 三类分组、纯客户端只展示不可切换、
//      缺 kind 旧数据按 engine 且可切换；手机端下拉同源（「手机端」分组）。
//
// Run: node node_modules/@playwright/test/cli.js test tests/app-stage1-version-sync.spec.mjs --workers=1 --reporter=line

import { test, expect } from '@playwright/test';
import {
  ENGINE_VERSION, WINDOW_MIN, OUTDATED_VERSION, ROSTER,
  installAppStubs, waitHandshake, waitLoggedIn,
} from '../scripts/lib/ver-sync-fixture.mjs';

test.describe('段 1 版本握手 / 只读降级（桌面 1440）', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });

  test('A. 超窗 ⇒ 置顶升级入口 + 只读降级；查看可用、发送与执行禁用；升级后恢复写能力', async ({ page }) => {
    const { boot, pageErrors, outbox } = await installAppStubs(page, { ownVersion: OUTDATED_VERSION, healthMode: 'new' });
    await boot();
    await waitHandshake(page);
    await page.waitForFunction(() => document.documentElement.dataset.clientReadOnly === '1', null, { timeout: 8000 });

    // 协议号与窗口读数与握手回包一致
    const ds = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    expect(ds.clientReadOnly).toBe('1');
    expect(ds.clientProtocol).toBe('1');
    expect(ds.clientWindowMin).toBe(WINDOW_MIN);
    expect(ds.clientWindowLatest).toBe(ENGINE_VERSION);

    // 置顶升级入口（不可关闭、用户口吻）
    const pin = page.locator('#client-upgrade-pin');
    await expect(pin).toBeVisible();
    await expect(pin).toHaveAttribute('data-client-upgrade-pin', '1');
    await expect(pin).toContainText('只读');
    await expect(pin).toContainText('升级');
    await expect(pin.locator('[data-client-upgrade-action="reload"]')).toBeVisible();
    await expect(pin.locator('.notif-close')).toHaveCount(0);

    // 发送与执行类操作逐项禁用
    for (const sel of ['#input', '#send-btn', '#voice-btn', '#attach-btn']) {
      await expect(page.locator(sel)).toHaveAttribute('disabled', '');
    }

    // 查看可用（不整页阻断）：聊天区可见可滚动
    await expect(page.locator('#chat')).toBeVisible();
    await expect(page.locator('#main')).toBeVisible();

    // 发送守卫：点击发送 / 程序化调 send() 都不出线
    const before = outbox.filter((f) => f.type === 'immediateInput' || f.type === 'skill').length;
    await page.evaluate(async () => {
      const m = await import('/js/input.js');
      m.send();
    });
    await page.locator('#send-btn').click({ force: true }).catch(() => {});
    await page.waitForTimeout(150);
    expect(outbox.filter((f) => f.type === 'immediateInput' || f.type === 'skill').length).toBe(before);

    // 升级恢复写能力：新版本页面（窗口内）同源握手 upgrade=false ⇒ 只读归零
    const page2 = await page.context().newPage();
    const st2 = await installAppStubs(page2, { ownVersion: ENGINE_VERSION, healthMode: 'new' });
    await st2.boot();
    await waitHandshake(page2);
    const ds2 = await page2.evaluate(() => ({ ...document.documentElement.dataset }));
    expect(ds2.clientReadOnly).toBeUndefined();
    await expect(page2.locator('#client-upgrade-pin')).toBeHidden();
    await expect(page2.locator('#input')).not.toHaveAttribute('disabled', '');
    await expect(page2.locator('#send-btn')).not.toHaveAttribute('disabled', '');
    expect(pageErrors).toEqual([]);
    await page2.close();
  });

  test('B1. 窗口内 ⇒ 静默（无只读、无升级入口、无通知条）', async ({ page }) => {
    const { boot, pageErrors } = await installAppStubs(page, { ownVersion: ENGINE_VERSION, healthMode: 'new' });
    await boot();
    await waitHandshake(page);
    const ds = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    expect(ds.clientReadOnly).toBeUndefined();
    await expect(page.locator('#client-upgrade-pin')).toBeHidden();
    await expect(page.locator('#notification-banner .notif-item')).toHaveCount(0);
    await expect(page.locator('#input')).not.toHaveAttribute('disabled', '');
    expect(pageErrors).toEqual([]);
  });

  test('B2. 老引擎（无 window 声明）⇒ 既有可关提示，不降级只读、不崩', async ({ page }) => {
    const { boot, pageErrors } = await installAppStubs(page, { ownVersion: OUTDATED_VERSION, healthMode: 'legacy' });
    await boot();
    await waitHandshake(page);
    const ds = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    expect(ds.clientReadOnly).toBeUndefined();
    await expect(page.locator('#client-upgrade-pin')).toBeHidden();
    const notice = page.locator('#notification-banner .notif-item');
    await expect(notice).toHaveCount(1);
    await expect(notice.first()).toContainText(WINDOW_MIN);
    await expect(page.locator('#input')).not.toHaveAttribute('disabled', '');
    expect(pageErrors).toEqual([]);
  });

  test('B3. 新壳连老服务端（无 clientCompat 键）⇒ 退回静默握手、不崩', async ({ page }) => {
    const { boot, pageErrors } = await installAppStubs(page, { ownVersion: OUTDATED_VERSION, healthMode: 'none' });
    await boot();
    await waitHandshake(page);
    const ds = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    expect(ds.clientReadOnly).toBeUndefined();
    await expect(page.locator('#client-upgrade-pin')).toBeHidden();
    expect(pageErrors).toEqual([]);
  });

  test('C. 设备列表三类分组：纯客户端只展示不可切换；缺 kind 按引擎且可切换', async ({ page }) => {
    const { boot, pageErrors } = await installAppStubs(page, { ownVersion: ENGINE_VERSION, healthMode: 'new' });
    await boot();
    await waitLoggedIn(page);
    await page.locator('#activity-avatar').click();
    await page.waitForSelector('.fm-context-menu');
    const menu = page.locator('.fm-context-menu');

    // 三个分组标题都在场（引擎段沿用既有「切换设备控制台」）
    await expect(menu.locator('.fm-context-menu-header', { hasText: '切换设备控制台' })).toHaveCount(1);
    await expect(menu.locator('.fm-context-menu-header', { hasText: '桌面客户端' })).toHaveCount(1);
    await expect(menu.locator('.fm-context-menu-header', { hasText: '手机端' })).toHaveCount(1);

    // 引擎组：Work-PC(current) + Studio-M2(engine) + Old-Peer(缺 kind ⇒ engine)；离线引擎 peer 不渲染
    const engineRows = menu.locator('[data-device-kind="engine"]');
    await expect(engineRows).toHaveCount(3);
    await expect(menu.locator('[data-device-kind="engine"][data-device-switchable="1"]')).toHaveCount(2);
    await expect(menu.locator('[data-device-id="dev-nokind"]')).toHaveAttribute('data-device-switchable', '1');
    await expect(menu.locator('[data-device-id="dev-offline-engine"]')).toHaveCount(0);

    // 桌面客户端组（在线+离线都展示，状态可见）
    const desktopRows = menu.locator('[data-device-kind="desktop-client"]');
    await expect(desktopRows).toHaveCount(2);
    await expect(desktopRows.nth(0)).toHaveClass(/disabled/);
    await expect(desktopRows.nth(0)).toHaveAttribute('aria-disabled', 'true');
    await expect(desktopRows.nth(0)).toHaveAttribute('data-device-switchable', '0');
    await expect(desktopRows.nth(0)).toContainText('Office-Desktop');
    await expect(desktopRows.nth(0)).toContainText('Windows');
    await expect(desktopRows.nth(0)).toContainText('2026.12.18');
    await expect(desktopRows.nth(0)).toContainText('在线');
    await expect(desktopRows.nth(1)).toContainText('Design-Mac');
    await expect(desktopRows.nth(1)).toContainText('macOS');
    await expect(desktopRows.nth(1)).toContainText('2026.12.17');
    await expect(desktopRows.nth(1)).toContainText('离线');

    // 手机端组（平台补 iOS / Android）
    const mobileRows = menu.locator('[data-device-kind="mobile-client"]');
    await expect(mobileRows).toHaveCount(2);
    await expect(mobileRows.nth(0)).toContainText('Mashiro-iPhone');
    await expect(mobileRows.nth(0)).toContainText('iOS');
    await expect(mobileRows.nth(0)).toContainText('2026.12.18');
    await expect(mobileRows.nth(1)).toContainText('Pixel-9');
    await expect(mobileRows.nth(1)).toContainText('Android');
    await expect(mobileRows.nth(1)).toContainText('离线');
    for (const i of [0, 1]) {
      await expect(mobileRows.nth(i)).toHaveAttribute('data-device-switchable', '0');
      await expect(mobileRows.nth(i)).toHaveClass(/disabled/);
    }

    // 纯客户端行可点但不触发 switchToDevice（菜单不关、当前设备不变）
    const currentBefore = await page.evaluate(async () => (await import('/js/deviceSwitch.js')).getDeviceList().current.id);
    expect(currentBefore).toBe('dev-self');
    // aria-disabled 行 Playwright 默认拒点：force 走真实鼠标事件，验证监听器守卫
    await mobileRows.nth(0).click({ force: true });
    await page.waitForTimeout(120);
    await expect(menu).toHaveCount(1);
    const afterClientClick = await page.evaluate(async () => (await import('/js/deviceSwitch.js')).getDeviceList().current.id);
    expect(afterClientClick).toBe('dev-self');
    // 程序化 switchToDevice 同样拒绝纯客户端
    await page.evaluate(async () => {
      const m = await import('/js/deviceSwitch.js');
      m.switchToDevice('dev-phone-ios');
      m.switchToDevice('dev-desktop-win');
    });
    await page.waitForTimeout(120);
    expect(await page.evaluate(async () => (await import('/js/deviceSwitch.js')).getDeviceList().current.id)).toBe('dev-self');

    // 缺 kind 的旧数据按引擎处理且可切换（点击后切换生效）
    await menu.locator('[data-device-id="dev-nokind"]').click();
    await page.waitForTimeout(250);
    const afterSwitch = await page.evaluate(async () => (await import('/js/deviceSwitch.js')).getDeviceList().current.id);
    expect(afterSwitch).toBe('dev-nokind');
    expect(pageErrors).toEqual([]);
  });

  test('C2. 旧网关（status 无 clients 键）⇒ 客户端分组空、引擎行照常、不崩', async ({ page }) => {
    const { clients: _omit, ...legacyRoster } = ROSTER;
    const { boot, pageErrors } = await installAppStubs(page, {
      ownVersion: ENGINE_VERSION, healthMode: 'new', roster: legacyRoster,
    });
    await boot();
    await waitLoggedIn(page);
    const state = await page.evaluate(async () => {
      const st = (await import('/js/neblink.js')).getNeblinkState();
      return { clients: st.clients, peers: st.peers.length };
    });
    expect(state.clients).toEqual([]);
    await page.locator('#activity-avatar').click();
    await page.waitForSelector('.fm-context-menu');
    const menu = page.locator('.fm-context-menu');
    await expect(menu.locator('[data-device-kind="engine"]')).toHaveCount(3);
    await expect(menu.locator('.fm-context-menu-header', { hasText: '桌面客户端' })).toHaveCount(0);
    await expect(menu.locator('.fm-context-menu-header', { hasText: '手机端' })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('段 1 手机端设备分组（390）', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' });

  test('手机工作台下拉：手机端分组可见、纯客户端行只展示、缺 kind 引擎行可切换', async ({ page }) => {
    const { boot, pageErrors } = await installAppStubs(page, { ownVersion: ENGINE_VERSION, healthMode: 'new' });
    await boot();
    await waitLoggedIn(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 8000 });
    await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    const trigger = page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="device-switch"]');
    await expect(trigger).toBeVisible();
    await trigger.tap();
    await page.waitForSelector('#mobile-device-switch-menu');

    const menu = page.locator('#mobile-device-switch-menu');
    await expect(menu.locator('.stand-select-group', { hasText: '桌面客户端' })).toHaveCount(1);
    await expect(menu.locator('.stand-select-group', { hasText: '手机端' })).toHaveCount(1);

    const engineRows = menu.locator('[data-device-kind="engine"]');
    await expect(engineRows).toHaveCount(3);
    await expect(menu.locator('[data-device-id="dev-nokind"]')).toHaveAttribute('data-device-switchable', '1');

    const mobileRows = menu.locator('[data-device-kind="mobile-client"]');
    await expect(mobileRows).toHaveCount(2);
    await expect(mobileRows.nth(0)).toContainText('Mashiro-iPhone');
    await expect(mobileRows.nth(0)).toContainText('iOS');
    await expect(mobileRows.nth(0)).toContainText('2026.12.18');
    await expect(mobileRows.nth(0)).toBeDisabled();
    await expect(mobileRows.nth(0)).toHaveAttribute('data-device-switchable', '0');
    await expect(mobileRows.nth(1)).toContainText('Android');
    await expect(mobileRows.nth(1)).toContainText('离线');
    const desktopRows = menu.locator('[data-device-kind="desktop-client"]');
    await expect(desktopRows).toHaveCount(2);
    await expect(desktopRows.nth(0)).toContainText('Windows');

    // 缺 kind 引擎行点击可切换
    await menu.locator('[data-device-id="dev-nokind"]').click();
    await page.waitForTimeout(300);
    expect(await page.evaluate(async () => (await import('/js/deviceSwitch.js')).getDeviceList().current.id)).toBe('dev-nokind');
    expect(pageErrors).toEqual([]);
  });
});
