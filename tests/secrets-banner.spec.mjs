// secrets-banner.spec.mjs — 密钥缺失中文横幅（台账 #5492，js/secretsBanner.js）的验收网。
//
// 驱动：tests/fixtures/secrets-banner/harness.html（真实模块，无打包）+ page.route
// 注入读数面与补配面应答（零端口、零实例）。
//
// 机械断言（对应 openspec/changes/secrets-missing-health SMH-REQ-005 / SMH-SCN-005）：
//   ① 缺 N 个 ⇒ #secrets-banner 可见 + 「本机缺 N 个模型密钥，模型暂时不可用」
//     + 「立即补配」「查看详情」两键在 DOM；
//   ② 零缺失 ⇒ 横幅不渲染（容器恒空、无 data-visible）；
//   ③ 查看详情 ⇒ 缺失引用清单展开（引用名逐条可见）；
//   ④ 立即补配成功（sync/now 200 + 复查 0 缺失）⇒ 中文结果「补配成功」+ 横幅摘除；
//     失败（400）⇒ 「补配失败：…」+ 横幅保留；未登录（401）⇒ 「尚未登录账号…」；
//   ⑤ 手机视口（390×844）同一宿主照常渲染（桌面/手机统一规矩）；
//   ⑥ 补配请求带会话 Authorization 头（走 withAuth 门）。
//
// Run: node node_modules/@playwright/test/cli.js test tests/secrets-banner.spec.mjs
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/secrets-banner/harness.html';

const MISSING_3 = {
  ok: true,
  checkedAt: 1766172369000,
  total: 7,
  missing: { count: 3, refs: ['config-aaaa0000000000000000000000000001', 'config-aaaa0000000000000000000000000002', 'config-aaaa0000000000000000000000000003'] },
};
const HEALTHY_0 = { ok: true, checkedAt: 1766172369000, total: 7, missing: { count: 0, refs: [] } };

let port;
const servers = [];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function startStaticServer(p, dir) {
  return spawn('python3', ['-m', 'http.server', String(p), '--bind', '127.0.0.1', '--directory', dir], { stdio: 'ignore' });
}

async function waitUntilUp(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`static server never came up at ${url}`);
}

test.beforeAll(async () => {
  port = await freePort();
  servers.push(startStaticServer(port, REPO_ROOT));
  await waitUntilUp(`http://127.0.0.1:${port}${HARNESS_PATH}`);
});

test.afterAll(async () => {
  for (const s of servers) s.kill('SIGTERM');
});

async function newPage(browser, viewport = { width: 1200, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));
  return { context, page, pageErrors };
}

/** 注入读数面/补配面应答；返回捕获到的补配请求头。 */
function stubApi(page, { health = MISSING_3, syncStatus = 200, syncBody = {} } = {}) {
  const syncAuth = [];
  const afterRepairHealth = health === MISSING_3 ? HEALTHY_0 : health;
  let syncCalled = 0;
  page.route('**/api/health/secrets*', route => {
    // 成功补配腿的「复查」读数 = HEALTHY_0（第一次拉取仍是 MISSING_3）。
    const isRecheck = syncCalled > 0 && health === MISSING_3;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(isRecheck ? afterRepairHealth : health) });
  });
  page.route('**/api/account/sync/now', route => {
    syncCalled += 1;
    syncAuth.push(route.request().headers()['authorization'] || '');
    return route.fulfill({ status: syncStatus, contentType: 'application/json', body: JSON.stringify(syncBody) });
  });
  return { syncAuth, wasSyncCalled: () => syncCalled > 0 };
}

test.describe('secrets banner（台账 #5492）', () => {
  test('①缺 3 个：横幅可见 + 中文文案 + 两键在 DOM', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    stubApi(page, { health: MISSING_3 });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), MISSING_3);
    const banner = page.locator('#secrets-banner .secrets-banner-card');
    await expect(banner).toBeVisible();
    await expect(page.locator('#secrets-banner .secrets-banner-label')).toContainText('本机缺 3 个模型密钥，模型暂时不可用');
    await expect(page.getByRole('button', { name: '立即补配' })).toBeVisible();
    await expect(page.getByRole('button', { name: '查看详情' })).toBeVisible();
    expect(pageErrors, 'no page errors').toEqual([]);
    await context.close();
  });

  test('②零缺失：横幅不渲染', async ({ browser }) => {
    const { context, page } = await newPage(browser);
    stubApi(page, { health: HEALTHY_0 });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), HEALTHY_0);
    await expect(page.locator('#secrets-banner .secrets-banner-card')).toHaveCount(0);
    await expect(page.locator('#secrets-banner')).not.toHaveAttribute('data-visible', /true/);
    await context.close();
  });

  test('③查看详情：缺失引用清单展开', async ({ browser }) => {
    const { context, page } = await newPage(browser);
    stubApi(page, { health: MISSING_3 });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), MISSING_3);
    const detail = page.locator('#secrets-banner .secrets-banner-detail');
    await expect(detail).toBeHidden();
    await page.getByRole('button', { name: '查看详情' }).click();
    await expect(detail).toBeVisible();
    for (const ref of MISSING_3.missing.refs) {
      await expect(detail.locator('.secrets-banner-refs')).toContainText(ref);
    }
    await expect(detail.locator('.secrets-banner-detail-hint')).toContainText('云同步');
    await context.close();
  });

  test('④补配成功：中文结果 + 横幅摘除', async ({ browser }) => {
    const { context, page } = await newPage(browser);
    stubApi(page, { health: MISSING_3 });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), MISSING_3);
    await page.getByRole('button', { name: '立即补配' }).click();
    const result = page.locator('#secrets-banner .secrets-banner-result');
    await expect(result).toContainText('补配成功，密钥已补回');
    // 复查为 0 缺失 ⇒ 4s 后横幅摘除。
    await expect(page.locator('#secrets-banner .secrets-banner-card')).toHaveCount(0, { timeout: 8000 });
    await context.close();
  });

  test('④补配失败（sync 400）：中文失败原因 + 横幅保留', async ({ browser }) => {
    const { context, page } = await newPage(browser);
    stubApi(page, { health: MISSING_3, syncStatus: 400, syncBody: { error: 'sync_failed', message: 'NebLink cloud transport is not available' } });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), MISSING_3);
    await page.getByRole('button', { name: '立即补配' }).click();
    const result = page.locator('#secrets-banner .secrets-banner-result');
    await expect(result).toContainText('补配失败');
    await expect(result).toContainText('NebLink cloud transport is not available');
    await expect(page.locator('#secrets-banner .secrets-banner-card')).toBeVisible();
    await context.close();
  });

  test('④未登录（401）：中文提示 + 不再报为失败', async ({ browser }) => {
    const { context, page } = await newPage(browser);
    stubApi(page, { health: MISSING_3, syncStatus: 401, syncBody: { error: 'unauthorized' } });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), MISSING_3);
    await page.getByRole('button', { name: '立即补配' }).click();
    await expect(page.locator('#secrets-banner .secrets-banner-result')).toContainText('尚未登录账号');
    await context.close();
  });

  test('⑥补配请求带会话 Authorization 头', async ({ browser }) => {
    const { context, page } = await newPage(browser);
    const stub = stubApi(page, { health: MISSING_3, syncStatus: 200, syncBody: {} });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), MISSING_3);
    await page.getByRole('button', { name: '立即补配' }).click();
    await page.waitForTimeout(300);
    expect(stub.wasSyncCalled()).toBe(true);
    expect(stub.syncAuth[0]).toMatch(/^Bearer .+/);
    await context.close();
  });

  test('⑤手机视口（390×844）：同一宿主照常渲染', async ({ browser }) => {
    const { context, page } = await newPage(browser, { width: 390, height: 844 });
    stubApi(page, { health: MISSING_3 });
    await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
    await page.evaluate(payload => window.__renderSecretsBanner(payload), MISSING_3);
    const banner = page.locator('#secrets-banner .secrets-banner-card');
    await expect(banner).toBeVisible();
    await expect(page.locator('#secrets-banner .secrets-banner-label')).toContainText('本机缺 3 个模型密钥');
    await expect(page.getByRole('button', { name: '立即补配' })).toBeVisible();
    await context.close();
  });
});
