#!/usr/bin/env node
// tests/capture-composer-attachment-quote-icon-only.mjs — 「附件-only 引用只留图标块」
// 实拍（附件-only 引用批 2026-12-13；作者报障实拍 757759937586000_IMG_2531.png）。
//
// 为什么单列采集腿：before/after 必须是**同一场景/同一视口/同一夹具**的对照，而
// before 树（feat/base）里本批的新断言还不存在 —— 采集与断言分开，采集脚本用
// `--root` 指向任意代码树即可复拍同一场景。
//
// 用法：
//   node tests/capture-composer-attachment-quote-icon-only.mjs --root <code-tree> --out <dir> [--label after]
// 场景（两场景同一夹具、同一输入框）：
//   A「附件-only」：引用纯文件消息（= 作者截图那条 `Spider: [文件] 校园服务现状调查.md`）
//      —— 修后只留下方图标块（修前是文字胶囊 + 图标块两行）；
//   B「带正文」对照：引用一条有正文且带附件的消息 → 胶囊在上 + 归属附件组在下
//      （本批不动的既有形态，证明文字引用条未被破坏）。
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
const OUT = path.resolve(argOf('--out', 'D:/stand/stand/.stand/tmp/task-4719-136701cb/evidence/composer-quote-attachment-quote-icon-only'));
const LABEL = argOf('--label', 'after');
const HARNESS = '/tests/fixtures/quote-message/harness.html';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

/** 场景 A：纯文件消息引用（作者截图那条；正文 = `[文件] …` 占位摘要）。 */
const QUOTE_FILE_ONLY = {
  kind: 'file',
  fileName: '校园服务现状调查.md',
  messageId: 'cm-capture-file-only',
  senderRole: 'tool',
  senderName: 'Spider',
  attachments: [{ type: 'file', name: '校园服务现状调查.md', path: '/tmp/校园服务现状调查.md' }],
};

/** 场景 B（对照）：带实质正文 + 两件附件的消息引用。 */
const QUOTE_WITH_TEXT = {
  kind: 'text',
  text: '这条消息带两件附件：一张照片和一份报告',
  messageId: 'cm-capture-text',
  senderRole: 'tool',
  senderName: 'Spider',
  attachments: [
    { type: 'image', name: 'photo.png', path: '/tmp/photo.png', preview: TINY_PNG },
    { type: 'file', name: '季度报告.pdf', path: '/tmp/季度报告.pdf' },
  ],
};

const server = http.createServer((req, res) => {
  const p = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = path.join(ROOT, p === '/' ? HARNESS : p);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  } else { res.writeHead(404); res.end('not found'); }
});

const settle = (page) => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

/** 清空引用态（两场景之间复位；真模块 clearQuote）。 */
const clearAll = (page) => page.evaluate(() => window.__clearQuoteAll());

async function scene(page, descriptor) {
  await page.evaluate((d) => window.__startQuoteDirect(d), descriptor);
  await settle(page);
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
  for (const [tag, viewport, hasTouch, mobileLayer, scale] of [
    ['desktop', { width: 1280, height: 800 }, false, false, 1],
    ['mobile', { width: 375, height: 812 }, true, true, 2],
  ]) {
    const ctx = await browser.newContext({ viewport, hasTouch, deviceScaleFactor: scale });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}${HARNESS}`);
    await page.waitForFunction(() => window.__ready === true);
    if (mobileLayer) await page.evaluate(() => document.body.classList.add('mobile-layer'));
    await page.emulateMedia({ reducedMotion: 'reduce' });

    // A：附件-only 引用（本批目标形态）
    await scene(page, QUOTE_FILE_ONLY);
    for (const scheme of ['light', 'dark']) {
      await shot(page, path.join(OUT, `${LABEL}-${tag}-icon-only-${scheme}.png`));
    }
    // B：带正文引用（对照形态）
    await clearAll(page);
    await scene(page, QUOTE_WITH_TEXT);
    for (const scheme of ['light', 'dark']) {
      await shot(page, path.join(OUT, `${LABEL}-${tag}-text-quote-${scheme}.png`));
    }
    if (errors.length) console.error(`[pageerror:${tag}]`, errors);
    await ctx.close();
  }
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
