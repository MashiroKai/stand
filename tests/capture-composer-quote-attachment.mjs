#!/usr/bin/env node
// tests/capture-composer-quote-attachment.mjs — 统一输入框「引用 + 附件」面实拍
// （composer-quote-attachment-unify 批；before/after 都用本脚本，只换被服务的代码树）。
//
// 为什么单列一个脚本：交付要求 before/after 是**同一场景、同一视口、同一夹具**的实拍
// 对照，而 before 树（feat/base）里新批的断言还不存在 —— 采集腿必须与断言腿分开。
//
// 用法：
//   node tests/capture-composer-quote-attachment.mjs --root <code-tree> --out <dir> [--label after]
// 覆盖：桌面 1280×800 / 手机 375×812（body.mobile-layer）× 明/暗两态。

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from '@playwright/test';

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')));
const OUT = path.resolve(argOf('--out', 'D:/stand/stand/.stand/tmp/task-4674-3e5b2d8e/evidence/composer-quote-attachment'));
const LABEL = argOf('--label', 'after');
const HARNESS = '/tests/fixtures/quote-message/harness.html';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const p = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = path.join(ROOT, p === '/' ? HARNESS : p);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  } else { res.writeHead(404); res.end('not found'); }
});

const QUOTE = {
  kind: 'image',
  fileName: 'photo.png',
  messageId: 'cm-capture',
  senderRole: 'user',
  senderName: '我',
  attachments: [
    { type: 'image', name: 'photo.png', path: '/tmp/photo.png', preview: TINY_PNG },
    { type: 'file', name: '季度报告.pdf', path: '/tmp/季度报告.pdf' },
  ],
};

/** 一个场景 = 引用（带附件）+ 用户自己的直接附件（图片 + 文件）。 */
async function buildScene(page, png) {
  await page.evaluate((d) => window.__startQuoteDirect(d), QUOTE);
  await page.evaluate(() => window.__attachPlainFile('我自己的-草稿.pdf'));
  await page.evaluate(async (preview) => {
    const m = await import('/src/main/resources/web/js/chat.js');
    const v = (await import('/src/main/resources/web/js/chatView.js')).chatViews.primary;
    v.pendingAttachments.push({ type: 'image', name: 'my-photo.png', mimeType: 'image/png', preview, size: 68 });
    m.renderAttachmentPreview({ attPreviewEl: v.dom.attPreview, attachments: v.pendingAttachments });
  }, png);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

const shot = async (page, file) => {
  await page.emulateMedia({ colorScheme: file.includes('dark') ? 'dark' : 'light' });
  await page.waitForTimeout(260);
  await page.locator('#input-bar').screenshot({ path: file });
  console.log(`[shot] ${path.basename(file)} (${fs.statSync(file).size} B)`);
};

fs.mkdirSync(OUT, { recursive: true });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
if ([6138, 8080, 8097].includes(port)) throw new Error(`protected port: ${port}`);

const browser = await chromium.launch();
try {
  // 桌面
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}${HARNESS}`);
    await page.waitForFunction(() => window.__ready === true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await buildScene(page, TINY_PNG);
    for (const scheme of ['light', 'dark']) {
      await shot(page, path.join(OUT, `${LABEL}-desktop-${scheme}.png`));
    }
    if (errors.length) console.error('[pageerror]', errors);
    await ctx.close();
  }
  // 手机层
  {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}${HARNESS}`);
    await page.waitForFunction(() => window.__ready === true);
    await page.evaluate(() => document.body.classList.add('mobile-layer'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await buildScene(page, TINY_PNG);
    for (const scheme of ['light', 'dark']) {
      await shot(page, path.join(OUT, `${LABEL}-mobile-${scheme}.png`));
    }
    if (errors.length) console.error('[pageerror]', errors);
    await ctx.close();
  }
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
