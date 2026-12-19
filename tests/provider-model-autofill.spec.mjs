// provider-model-autofill.spec.mjs — provider 模型参数自动预填前端契约（批 C）。
//
// Drives the REAL provider modal (js/sidebar/providersUi.js showProviderModal) over
// the shared throwaway harness (tests/fixtures/provider-test-modal/harness.html) and
// intercepts every network face with Playwright routes (zero engine / zero real
// provider dependency):
//   C1 alias gateway id typed manually → catalog prefill (catalog source, toast,
//      title/source data attrs, read-only Vision badge; no data-model-max written).
//   C2 live /models contextLength wins over catalog and sets data-model-max (B5).
//   C3 user-edited context window is never overwritten (dirty protection).
//   C4 editing an existing provider never rewrites persisted context windows.
//   C5 model-info failure/timeout is silent (no toast, no badge, default kept).
//
// Run: npx playwright test tests/provider-model-autofill.spec.mjs

import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = path.join(REPO_ROOT, 'src', 'main', 'resources', 'web');
const HARNESS = '/__harness-provider-autofill.html';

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
  const srv = spawn('python3', ['-m', 'http.server', String(p), '--bind', '127.0.0.1', '--directory', dir], {
    stdio: 'ignore',
  });
  servers.push(srv);
  return srv;
}

async function waitUntilUp(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`static server never came up at ${url}`);
}

test.beforeAll(async () => {
  port = await freePort();
  fs.copyFileSync(
    path.join(REPO_ROOT, 'tests', 'fixtures', 'provider-test-modal', 'harness.html'),
    path.join(WEB_ROOT, HARNESS),
  );
  startStaticServer(port, WEB_ROOT);
  await waitUntilUp(`http://127.0.0.1:${port}/js/providerModels.js`);
});

test.afterAll(() => {
  for (const s of servers) s.kill();
  fs.rmSync(path.join(WEB_ROOT, HARNESS), { force: true });
});

async function openHarness(page, mode = 'add', spyToasts = false) {
  await page.goto(`http://127.0.0.1:${port}${HARNESS}?mode=${mode}`);
  await page.waitForFunction(() => document.body.dataset.ready === '1');
  if (spyToasts) {
    await page.evaluate(() => {
      window.__toasts = [];
      window.__showToast = (msg, level) => { window.__toasts.push({ msg: String(msg), level: level || '' }); };
    });
  }
}

test('C1 alias gateway id prefills from the catalog with visible source + Vision badge (catalog never writes data-model-max)', async ({ page }) => {
  /** @type {any[]} */
  const infoCalls = [];
  await page.route('**/api/provider/model-info', async (route) => {
    infoCalls.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        models: {
          'UTSC/qwen3.8-flash-next': { matchedId: 'qwen3-8-flash-next', contextLength: 262144, maxOutputTokens: 131072, vision: true },
        },
      }),
    });
  });
  await openHarness(page, 'add', true);
  const ctx = page.locator('.cfg-model-row >> nth=0 >> .cfg-model-ctx');
  await expect(ctx).toHaveValue('1000000');

  // Manual id entry (300ms debounce) — gateway alias name hits the catalog.
  await page.fill('.cfg-model-row >> nth=0 >> .cfg-model-id', 'UTSC/qwen3.8-flash-next');
  await expect(ctx).toHaveValue('262144');
  await expect.poll(() => infoCalls.length).toBe(1);
  expect(infoCalls[0]).toEqual({ models: ['UTSC/qwen3.8-flash-next'] });

  await expect(ctx).toHaveAttribute('data-ctx-source', 'catalog');
  expect(await ctx.getAttribute('data-model-max')).toBeNull();
  await expect(ctx).toHaveAttribute('title', /内置模型目录/);
  const badge = page.locator('.cfg-model-row >> nth=0 >> .vision-badge');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute('data-source', 'catalog');
  await expect(badge).toHaveAttribute('title', /内置模型目录/);
  const toasts = await page.evaluate(() => window.__toasts);
  expect(toasts.some((t) => t.msg.includes('UTSC/qwen3.8-flash-next') && t.msg.includes('内置模型目录') && t.msg.includes('262,144'))).toBe(true);
});

test('C2 live /models contextLength wins over catalog and still records data-model-max (B5)', async ({ page }) => {
  let infoCalls = 0;
  await page.route('**/api/provider/models', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      models: [{ id: 'live-model-1', contextLength: 200000, maxOutputTokens: 16000, vision: true }],
    }),
  }));
  await page.route('**/api/provider/model-info', (route) => {
    infoCalls += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: {} }) });
  });
  await openHarness(page, 'add', true);
  await page.fill('[data-field="name"]', 'newprov');
  await page.fill('[data-field="baseUrl"]', 'https://api.example.com/v1/');
  await page.fill('[data-field="apiKey"]', 'sk-test');
  await page.locator('.cfg-fetch-models-btn').click();

  const idSelect = page.locator('.cfg-model-row >> nth=0 >> select.cfg-model-id');
  await expect(idSelect).toBeVisible();
  await idSelect.selectOption('live-model-1');

  const ctx = page.locator('.cfg-model-row >> nth=0 >> .cfg-model-ctx');
  await expect(ctx).toHaveValue('200000');
  await expect(ctx).toHaveAttribute('data-ctx-source', 'provider');
  await expect(ctx).toHaveAttribute('data-model-max', '200000');
  const badge = page.locator('.cfg-model-row >> nth=0 >> .vision-badge');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute('data-source', 'provider');
  expect(infoCalls).toBe(0); // live already covered context + vision
  const toasts = await page.evaluate(() => window.__toasts);
  expect(toasts.some((t) => t.msg.includes('服务商返回') && t.msg.includes('200,000'))).toBe(true);
});

test('C3 user-edited context window is never overwritten (dirty protection)', async ({ page }) => {
  await page.route('**/api/provider/models', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ models: [{ id: 'live-model-1', contextLength: 200000 }] }),
  }));
  await page.route('**/api/provider/model-info', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ models: { 'live-model-1': { matchedId: 'live-model-1', contextLength: 200000, vision: true } } }),
  }));
  await openHarness(page, 'add', true);
  await page.fill('[data-field="name"]', 'newprov');
  await page.fill('[data-field="baseUrl"]', 'https://api.example.com/v1/');
  await page.fill('[data-field="apiKey"]', 'sk-test');
  const ctx = page.locator('.cfg-model-row >> nth=0 >> .cfg-model-ctx');
  await ctx.fill('500000'); // user edit before any autofill
  await page.locator('.cfg-fetch-models-btn').click();
  const idSelect = page.locator('.cfg-model-row >> nth=0 >> select.cfg-model-id');
  await expect(idSelect).toBeVisible();
  await idSelect.selectOption('live-model-1');
  await page.waitForTimeout(250);
  await expect(ctx).toHaveValue('500000'); // display value untouched
  // B5 still records the live clamp upper bound on the row.
  await expect(ctx).toHaveAttribute('data-model-max', '200000');
});

test('C4 editing an existing provider never rewrites persisted context windows', async ({ page }) => {
  await page.route('**/api/provider/model-info', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      models: {
        'deepseek/deepseek-v4.1-flash': { matchedId: 'deepseek-v4-1-flash', contextLength: 64000, vision: true },
        'gpt-5.5': { matchedId: 'gpt-5-5', contextLength: 1050000, vision: true },
      },
    }),
  }));
  await openHarness(page, 'edit');
  const rows = page.locator('.cfg-model-row');
  await expect(rows.nth(0).locator('.cfg-model-ctx')).toHaveValue('128000');
  await expect(rows.nth(1).locator('.cfg-model-ctx')).toHaveValue('400000');
  await page.waitForTimeout(250);
  await expect(rows.nth(0).locator('.cfg-model-ctx')).toHaveValue('128000');
  await expect(rows.nth(1).locator('.cfg-model-ctx')).toHaveValue('400000');
  // Read-only vision badge can still be shown from the catalog.
  await expect(rows.nth(0).locator('.vision-badge')).toBeVisible();
  await expect(rows.nth(0).locator('.vision-badge')).toHaveAttribute('data-source', 'catalog');
});

test('C5 model-info failure is silent: default kept, no badge, no prefill toast', async ({ page }) => {
  await page.route('**/api/provider/model-info', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
  await openHarness(page, 'add', true);
  const ctx = page.locator('.cfg-model-row >> nth=0 >> .cfg-model-ctx');
  await page.fill('.cfg-model-row >> nth=0 >> .cfg-model-id', 'UTSC/qwen3.8-flash-next');
  await page.waitForTimeout(500);
  await expect(ctx).toHaveValue('1000000');
  await expect(page.locator('.vision-badge')).toHaveCount(0);
  const toasts = await page.evaluate(() => window.__toasts);
  expect(toasts.length).toBe(0);
});
