// _stream-block-freeze-bench.mjs — reproducible before/after frame timing for
// P0 streaming block-level freeze (#5183).
//
// Usage:
//   node tests/_stream-block-freeze-bench.mjs
//   node tests/_stream-block-freeze-bench.mjs --web-root <path-to-web-dir>
//   node tests/_stream-block-freeze-bench.mjs --web-root <base-web> --json
//
// Serves `/src/main/resources/web/*` from --web-root (default = this repo's
// src/main/resources/web) and the bench fixture from this worktree, drives the
// real appendAiText rAF stream (non-primary view id), and reads the production
// frame timer (`enableAiStreamStats` in chat.js: wall ms around
// renderStreamMarkdown + cursor per rendered frame).
//
// Text = 120-block mixed long reply (paragraphs / loose lists / tables / fenced
// code / math / uicard / mermaid, plus a link reference definition early on:
// the old conservative splitter refused to split any document containing one,
// so the baseline re-rendered the entire accumulated text every frame).
// Streamed in 140 roughly equal deltas (~full reply split into 140 parts).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_PATH = '/tests/fixtures/stream-block-freeze/bench.html';

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
const WEB_ROOT = path.resolve(argValue('--web-root') || path.join(REPO_ROOT, 'src/main/resources/web'));
const AS_JSON = process.argv.includes('--json');
const ITERATIONS = Number(argValue('--iterations') || 3);
const SCREENSHOT = argValue('--screenshot');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function buildLongReply() {
  const blocks = [];
  blocks.push('[ref]: https://example.com/bench-ref');
  for (let i = 1; i <= 30; i++) {
    blocks.push(`第 ${i} 段：这是一条长回复的正文段落，包含 **加粗**、\`inline code\` 与 [引用][ref]，用来测量流式帧耗时。`);
  }
  blocks.push('- 松散列表第一项\n\n- 松散列表第二项\n\n  - 嵌套项一\n  - 嵌套项二\n- 列表收束行');
  blocks.push('| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| 数据 A | 120 | 正常 |\n| 数据 B | 340 | 通过 |\n| 数据 C | 560 | 观察 |');
  blocks.push('```js\nfunction frameCost(blocks) {\n  const tail = blocks.slice(-2);\n\n  return tail.length;\n}\n```');
  blocks.push('$$\na^2 + b^2 = c^2\n\nx = y + z\n$$');
  blocks.push('```uicard\n{"type":"kv","title":"指标","items":[{"k":"帧耗时","v":"bounded"},{"k":"块冻结","v":"enabled"}]}\n```');
  blocks.push('```mermaid\ngraph TD\nA-->B\n```');
  for (let i = 31; i <= 60; i++) {
    blocks.push(`第 ${i} 段：继续追加的回复正文段落，验证长回复在冻结已闭合块之后每帧只重解析尾部两块。`);
  }
  for (let i = 1; i <= 15; i++) {
    blocks.push(`> 引用 ${i}：这一段引用内容与前后段落以空行分隔，验证跨空行引用作为整块处理。`);
  }
  for (let i = 1; i <= 8; i++) {
    blocks.push(`- 列表 ${i}A\n- 列表 ${i}B\n- 列表 ${i}C`);
  }
  for (let i = 1; i <= 6; i++) {
    blocks.push('```\ncode block line 1\n\ncode block line 3\ncode block line 4\n```');
  }
  for (let i = 61; i <= 100; i++) {
    blocks.push(`第 ${i} 段：收尾部分的长回复段落。`);
  }
  return blocks.join('\n\n');
}

function chunkText(text, n) {
  const size = Math.ceil(text.length / n);
  const parts = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

function startServer() {
  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    let filePath;
    if (pathname.startsWith('/src/main/resources/web/')) {
      filePath = path.resolve(WEB_ROOT, `.${pathname.slice('/src/main/resources/web'.length)}`);
      if (filePath !== WEB_ROOT && !filePath.startsWith(WEB_ROOT + path.sep)) {
        res.writeHead(403);
        res.end();
        return;
      }
    } else {
      const root = fs.realpathSync(REPO_ROOT);
      filePath = path.resolve(root, `.${pathname}`);
      if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        res.writeHead(403);
        res.end();
        return;
      }
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

const text = buildLongReply();
const parts = chunkText(text, 140);
const { server, port } = await startServer();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1200, height: 900 } });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
await page.goto(`http://127.0.0.1:${port}${FIXTURE_PATH}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });

const runs = [];
for (let i = 0; i < ITERATIONS; i++) {
  const r = await page.evaluate((p) => window.__runBench(p), parts);
  runs.push(r);
}
if (SCREENSHOT) {
  fs.mkdirSync(path.dirname(path.resolve(SCREENSHOT)), { recursive: true });
  await page.evaluate(() => {
    const chat = document.getElementById('chat');
    if (chat) chat.scrollTop = 0;
  });
  await page.screenshot({ path: path.resolve(SCREENSHOT) });
}
await context.close();
await browser.close();
await new Promise((resolve) => server.close(resolve));

const pick = runs[runs.length - 1];
const samples = pick.samples;
const sorted = samples.slice().sort((a, b) => a - b);
const quarter = Math.max(1, Math.floor(samples.length / 4));
const lastQuarter = samples.slice(-quarter);
const lastQuarterMean = lastQuarter.reduce((a, b) => a + b, 0) / lastQuarter.length;
const summary = {
  webRoot: WEB_ROOT,
  chars: text.length,
  parts: parts.length,
  frames: pick.frames,
  meanMs: pick.meanMs,
  maxMs: pick.maxMs,
  p50Ms: percentile(sorted, 0.5),
  p95Ms: percentile(sorted, 0.95),
  lastQuarterMeanMs: lastQuarterMean,
  totalMs: pick.totalMs,
  wallMs: pick.wallMs,
  bubbleTextLen: pick.bubbleTextLen,
  pageErrors,
  iterations: runs.map((r) => ({ frames: r.frames, meanMs: r.meanMs, maxMs: r.maxMs, totalMs: r.totalMs })),
};
if (AS_JSON) {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} else {
  console.log(`webRoot: ${summary.webRoot}`);
  console.log(`chars=${summary.chars} parts=${summary.parts} frames=${summary.frames}`);
  console.log(`mean=${summary.meanMs.toFixed(2)}ms max=${summary.maxMs.toFixed(2)}ms ` +
    `p50=${summary.p50Ms.toFixed(2)}ms p95=${summary.p95Ms.toFixed(2)}ms ` +
    `lastQuarterMean=${summary.lastQuarterMeanMs.toFixed(2)}ms total=${summary.totalMs.toFixed(2)}ms wall=${summary.wallMs.toFixed(1)}ms`);
  console.log(`pageErrors=${pageErrors.length}`);
}
if (pageErrors.length) process.exitCode = 1;
