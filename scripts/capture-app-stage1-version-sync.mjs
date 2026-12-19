#!/usr/bin/env node
// capture-app-stage1-version-sync.mjs — 段 1「版本同步四件」面板截图
// （1440 / 390 × 亮 / 暗：超窗只读提示 + 设备列表「手机端」分组）。
//
// 零端口/零后端：scripts/lib/ver-sync-fixture.mjs 静态 route + routeWebSocket；
// 浏览器解析走 scripts/lib/visual-harness.mjs（bundled chromium → 本机 Edge/Chrome）。
//
// 用法：node scripts/capture-app-stage1-version-sync.mjs [outDir]

import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadPlaywright, launchBrowser } from './lib/visual-harness.mjs';
import {
  OUTDATED_VERSION, ENGINE_VERSION,
  installAppStubs, waitHandshake, waitLoggedIn,
} from './lib/ver-sync-fixture.mjs';

const outArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const OUT_DIR = resolve(outArg || join(process.cwd(), '.stand', 'tmp', 'app-stage1-stand-20261219', 'evidence', 'screenshots'));
mkdirSync(OUT_DIR, { recursive: true });

const SCHEMES = ['light', 'dark'];

async function newPage(browser, { width, height, scheme }) {
  const mobile = width <= 480;
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: scheme,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    hasTouch: mobile,
    isMobile: mobile,
  });
  return { context, page: await context.newPage() };
}

/** 等入场门揭幕收场（html.nf-boot-gate / nf-boot-reveal 全退，门面 display:none）。 */
async function waitBootRevealed(page) {
  await page.waitForFunction(() => {
    const root = document.documentElement;
    if (root.classList.contains('nf-boot-gate') || root.classList.contains('nf-boot-reveal')) return false;
    const gate = document.getElementById('nf-boot-gate');
    return !gate || getComputedStyle(gate).display === 'none';
  }, null, { timeout: 15000 });
  await page.waitForTimeout(300);
}

async function shot(page, name) {
  const path = join(OUT_DIR, name);
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
  console.log(`shot ${path}`);
}

async function main() {
  const pw = loadPlaywright();
  const { browser, label } = await launchBrowser(pw.mod);
  console.log(`browser=${label}`);
  try {
    for (const scheme of SCHEMES) {
      // 1) 超窗只读提示（置顶升级入口）—— 1440 / 390
      for (const [width, height] of [[1440, 900], [390, 844]]) {
        const { context, page } = await newPage(browser, { width, height, scheme });
        const { boot } = await installAppStubs(page, { ownVersion: OUTDATED_VERSION, healthMode: 'new' });
        await boot();
        await waitHandshake(page);
        await page.waitForFunction(() => document.documentElement.dataset.clientReadOnly === '1', null, { timeout: 8000 });
        await waitBootRevealed(page);
        await shot(page, `readonly-${width}-${scheme}.png`);
        await context.close();
      }
      // 2) 设备列表「手机端」分组（+ 桌面客户端分组）—— 1440 / 390
      for (const [width, height] of [[1440, 900], [390, 844]]) {
        const { context, page } = await newPage(browser, { width, height, scheme });
        const { boot } = await installAppStubs(page, { ownVersion: ENGINE_VERSION, healthMode: 'new' });
        await boot();
        await waitLoggedIn(page);
        await waitBootRevealed(page);
        if (width <= 480) {
          await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 8000 });
          await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
          await page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="device-switch"]').tap();
          await page.waitForSelector('#mobile-device-switch-menu');
        } else {
          await page.locator('#activity-avatar').click();
          await page.waitForSelector('.fm-context-menu');
        }
        await shot(page, `devices-${width}-${scheme}.png`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`done → ${OUT_DIR}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
