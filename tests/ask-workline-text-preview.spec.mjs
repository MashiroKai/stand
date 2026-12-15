#!/usr/bin/env node
// ask-workline-text-preview.spec.mjs — stream-visible 批（2026-12-14）判据：
//   P1 正文 delta 不再只在缓冲里等边界——工作线立刻出单行预览（.nf-wl-think），
//      且气泡面零落列（既有缓冲契约不破）；
//   P2 预览取「最后一条非空行」并随 delta 更新（report 标签/markdown 记号不现形）；
//   P3 工具项在跑时正文预览不抢行（工具名留在同一行）；
//   P4 发送/中断钮随内核 busy 位落位（syncTurnStatus 每拍补拍的用户可见面）。
//
// 自足：真实模块图 + 真实 CSS + 真实 Chromium；零实例、零登录。
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(process.env.WEB_ROOT || 'src/main/resources/web');
const fixture = `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/design-system.css">
<link rel="stylesheet" href="/css/chat.css">
<link rel="stylesheet" href="/css/ask.css">
<body><script type="module">
import { createAskDialog } from '/js/askDialog.js';
const s = { sid: 'ask-fixture', msgs: [], busy: false };
const d = createAskDialog({
  tt: (zh) => zh,
  placeholder: '提问',
  panelClass: 'ask-dock',
  activeSession: () => s,
  workline: true,
  frameKind: (m) => ({ textDelta: 'delta', done: 'done' }[m.type]),
});
document.body.append(d.panel);
d.panel.classList.remove('closed');
d.isOpen = () => true;
d.wire();
window.fixture = { d, s };
</script>`;

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/fixture') { res.setHeader('content-type', 'text/html'); res.end(fixture); return; }
  const f = resolve(root, '.' + path);
  if (!f.startsWith(root + sep)) { res.statusCode = 403; res.end(); return; }
  try {
    res.setHeader('content-type', ({ '.js': 'text/javascript', '.css': 'text/css' }[extname(f)] || 'application/octet-stream'));
    res.end(readFileSync(f));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.goto('http://127.0.0.1:' + server.address().port + '/fixture');
  await page.waitForFunction(() => window.fixture);

  // P1 + P2: 缓冲不进气泡，预览立刻出现并更新
  const r = await page.evaluate(() => {
    const { d, s } = window.fixture;
    d.armTurn(s);
    d.consume({ type: 'textDelta', delta: '**第一段回答**\n正在分析文件中的关键结论' }, s);
    const first = document.querySelector('.nf-wl-think')?.textContent || '';
    d.consume({ type: 'textDelta', delta: '，并继续展开' }, s);
    const second = document.querySelector('.nf-wl-think')?.textContent || '';
    return { first, second, ai: document.querySelectorAll('.ai').length };
  });
  assert.equal(r.ai, 0, 'P1 buffered text must not land in a bubble');
  assert.equal(r.first, '正在分析文件中的关键结论', 'P1/P2 first preview = last non-empty line, markdown stripped');
  assert.equal(r.second, '正在分析文件中的关键结论，并继续展开', 'P2 preview follows deltas');

  // P3: 工具项优先
  const tool = await page.evaluate(() => {
    const { d, s } = window.fixture;
    d.processWorkline(s, { type: 'toolStart', label: 'Read' });
    d.consume({ type: 'textDelta', delta: '工具执行中仍会产出的文本' }, s);
    return {
      think: document.querySelectorAll('.nf-wl-think').length,
      tool: document.querySelector('.nf-wl-tool .nf-wl-label')?.textContent || '',
    };
  });
  assert.equal(tool.think, 0, 'P3 tool item owns the line');
  assert.equal(tool.tool, 'Read', 'P3 tool label stays');

  // P4: 发送/中断钮跟 busy 位
  const chrome = await page.evaluate(() => {
    const { d, s } = window.fixture;
    s.busy = true; d.setTurnChrome(s);
    const busy = { send: d.send.style.display, stop: d.stop.style.display };
    s.busy = false; d.setTurnChrome(s);
    const idle = { send: d.send.style.display, stop: d.stop.style.display };
    return { busy, idle };
  });
  assert.deepEqual(chrome.busy, { send: 'none', stop: 'flex' }, 'P4 busy chrome');
  assert.deepEqual(chrome.idle, { send: 'flex', stop: 'none' }, 'P4 idle chrome');

  console.log('PASS ask-workline-text-preview P1-P4');
} finally {
  await browser.close();
  server.close();
}
