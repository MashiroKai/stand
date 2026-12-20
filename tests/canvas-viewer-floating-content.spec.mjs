#!/usr/bin/env node
// canvas-viewer-floating-content.spec.mjs — Canvas 悬浮按钮渲染断言（panel-spec.md §3.3）
//
// 作者回滚令（2026-12-18 09:51）：Canvas 查看器「悬浮按钮浮在内容上方，内容可以从
// 底部穿过去」。本件量屏幕上的真实几何（Chromium + WebKit；手机 390×844 浅/深 +
// 桌面 1440×900），HTML（iframe 文档）为主例、Markdown 为同容器第二例：
//   R1 内容容器（iframe / .canvas-md-scroll）全幅铺到视口上下缘——不被 pane 的
//      padding 裁短，无上下占位带；
//   R2 内容容器与顶部胶囊/底部控件带 bbox 重叠（浮件在内容之上，内容可穿过）；
//   R3 初态让位写进滚动容器内部（iframe 文档 body padding-top/bottom 与
//      scroll-padding > 0；md 面 .canvas-md-scroll padding-top/bottom > 0）；
//   R4 首块初始不被顶部浮件盖住；滚到底末块落在底部控件之上（末行完整可读）；
//   R5 滚动中正文真的出现在顶部悬浮带内（穿过而非止于带下沿）。
//
// 用法：node tests/canvas-viewer-floating-content.spec.mjs [outDir]
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadPlaywright, createSession, settle, launchBrowser, webRoot } from '../scripts/lib/visual-harness.mjs';

const OUT = process.argv[2]
  ? resolve(process.argv[2])
  : resolve('D:/stand/stand/.stand/tmp/canvas-viewer-floating-content/evidence');
mkdirSync(OUT, { recursive: true });

const HTML_DOC = (dark) => `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, 'PingFang SC', system-ui, sans-serif; background: ${dark ? '#0f1318' : '#f7f9fc'}; color: ${dark ? '#e8edf5' : '#161b22'}; padding: 0; }
.wrap { padding: 0 18px; }
h1 { font-size: 24px; margin: 14px 0 4px; }
.sub { color: ${dark ? '#8b93a1' : '#5b6472'}; font-size: 13px; margin-bottom: 14px; }
ol { list-style: none; counter-reset: s; }
li.item { counter-increment: s; padding: 15px 12px; margin-bottom: 6px; border-radius: 10px; font-size: 20px; line-height: 1.4; }
li.item.active { background: ${dark ? '#172231' : '#e8f1fd'}; color: ${dark ? '#9cc4ff' : '#1f6feb'}; font-weight: 600; }
li.item::before { content: counter(s) '. '; }
.foot { padding: 18px 12px 30px; font-size: 14px; color: ${dark ? '#9aa3b2' : '#5b6472'}; }
</style></head><body><div class="wrap">
<h1>CLYC USB 示例工程</h1>
<p class="sub">clyc-usb-example · readme.html</p>
<ol>
<li class="item active">概览与当前状态</li>
<li class="item">项目结构</li>
<li class="item">快速开始</li>
<li class="item">USB 模式</li>
<li class="item active">性能</li>
<li class="item">测试结果（21 项矩阵）</li>
<li class="item">仿真波形</li>
<li class="item">排障</li>
<li class="item" id="sec-9">文档索引</li>
</ol>
${Array.from({ length: 30 }, (_, i) => `<li class="item">补充章节 ${i + 1} — 滚动验证内容段落</li>`).join('\n')}
<div class="foot" id="last-foot">END OF DOCUMENT · 文档结束标记</div>
</div></body></html>`;

const MD_DOC = ['# CLYC USB 示例工程', '', ...Array.from({ length: 34 }, (_, i) => `## 章节 ${i + 1}\n\n正文段落 ${i + 1} — 滚动验证内容。\n`)].join('\n') + '\n\nEND-MD-MARKER\n';

const PROBE = `(() => {
  const R = (n) => Math.round(n * 100) / 100;
  const vis = (el) => {
    if (!el || !el.isConnected || el.hidden) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };
  const pane = document.querySelector('.mf-cv-host > .canvas-tab-pane.active') || document.querySelector('.canvas-tab-pane.active');
  if (!pane) return { ok: false, reason: 'no active pane' };
  const pr = pane.getBoundingClientRect();
  const pcs = getComputedStyle(pane);
  const isMobile = document.body.classList.contains('mobile-layer');
  let topChromeBottom = pr.top;
  if (isMobile) {
    for (const sel of ['.mf-strip-chip.on', '.mf-strip-close', '.mf-strip-deck', '.mf-cv-close', '.mf-cv-stack', '.mf-cv-filter', '.mf-cv-star']) {
      for (const el of document.querySelectorAll(sel)) {
        if (!vis(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.bottom > topChromeBottom) topChromeBottom = r.bottom;
      }
    }
  } else {
    const hdr = document.querySelector('#canvas-panel .canvas-header');
    if (vis(hdr)) topChromeBottom = Math.max(topChromeBottom, hdr.getBoundingClientRect().bottom);
  }
  let bottomChromeTop = pr.bottom;
  for (const sel of ['.canvas-source-toggle', '.canvas-ref-select', '.canvas-find-toggle', '.canvas-zoom-bar', '.ask-fab', '.note-fab', '.mf-dots', '#mobile-dock']) {
    for (const el of document.querySelectorAll(sel)) {
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= pr.left || r.left >= pr.right) continue;
      if (r.top < pr.top || r.top > pr.bottom + 2) continue;
      if (r.top < bottomChromeTop) bottomChromeTop = r.top;
    }
  }
  const tabs = [...document.querySelectorAll('.canvas-tab-pane')].map((p) => [p.dataset.tabId || '', p.dataset.type || '', p.classList.contains('active'), R(p.getBoundingClientRect().height)]);
  const children = [...pane.children].map((k) => k.tagName + '.' + String(k.className || ''));
  const out = {
    ok: true,
    isMobile,
    tabs,
    children,
    type: pane.dataset.type || '',
    vw: innerWidth, vh: innerHeight,
    overflowX: Math.max(0, Math.round(document.documentElement.scrollWidth - innerWidth)),
    pane: { top: R(pr.top), bottom: R(pr.bottom), padTop: pcs.paddingTop, padBottom: pcs.paddingBottom, overflow: pcs.overflow },
    topChromeBottom: R(topChromeBottom),
    bottomChromeTop: R(bottomChromeTop),
  };

  const iframe = pane.querySelector('iframe[data-nf-canvas-html]');
  if (iframe) {
    const ir = iframe.getBoundingClientRect();
    let inner = null;
    try {
      const d = iframe.contentDocument;
      const bodyCs = d.body ? getComputedStyle(d.body) : null;
      const h1 = d.querySelector('h1');
      const first = d.querySelector('li.item, h1');
      const last = d.getElementById('last-foot') || d.querySelector('li.item:last-of-type');
      const items = [...d.querySelectorAll('li.item, h1, p, .foot')];
      const absBox = (el) => {
        const r = el.getBoundingClientRect();
        return { top: R(ir.top + r.top), bottom: R(ir.top + r.bottom) };
      };
      const underTop = items
        .map((el) => ({ text: (el.textContent || '').trim().slice(0, 14), ...absBox(el) }))
        .filter((b) => b.bottom > 8 && b.top < topChromeBottom - 2);
      const underBottom = items
        .map((el) => ({ text: (el.textContent || '').trim().slice(0, 14), ...absBox(el) }))
        .filter((b) => b.top < innerHeight - 4 && b.bottom > bottomChromeTop + 2);
      inner = {
        scrollTop: R(d.scrollingElement ? d.scrollingElement.scrollTop : 0),
        scrollHeight: d.scrollingElement ? R(d.scrollingElement.scrollHeight) : null,
        clientHeight: d.scrollingElement ? R(d.scrollingElement.clientHeight) : null,
        bodyPadTop: bodyCs ? bodyCs.paddingTop : null,
        bodyPadBottom: bodyCs ? bodyCs.paddingBottom : null,
        scrollPadTop: bodyCs ? bodyCs.scrollPaddingTop : null,
        scrollPadBottom: bodyCs ? bodyCs.scrollPaddingBottom : null,
        h1Top: h1 ? absBox(h1).top : null,
        firstTop: first ? absBox(first).top : null,
        lastBottom: last ? absBox(last).bottom : null,
        underTopCount: underTop.length,
        underTopSample: underTop.slice(0, 2),
        underBottomCount: underBottom.length,
        underBottomSample: underBottom.slice(0, 2),
      };
    } catch (e) { inner = { error: String(e) }; }
    out.frame = { top: R(ir.top), bottom: R(ir.bottom), left: R(ir.left), right: R(ir.right), inner };
  }

  const md = pane.querySelector('.canvas-md-scroll');
  if (md) {
    const mr = md.getBoundingClientRect();
    const mcs = getComputedStyle(md);
    const viewer = md.querySelector('.canvas-md-viewer');
    const first = viewer ? viewer.querySelector(':scope > :first-child') : null;
    const last = viewer ? viewer.querySelector(':scope > :last-child') : null;
    out.md = {
      top: R(mr.top), bottom: R(mr.bottom),
      padTop: mcs.paddingTop, padBottom: mcs.paddingBottom,
      scrollPadTop: mcs.scrollPaddingTop, scrollPadBottom: mcs.scrollPaddingBottom,
      scrollTop: R(md.scrollTop), scrollHeight: R(md.scrollHeight), clientHeight: R(md.clientHeight),
      firstTop: first ? R(first.getBoundingClientRect().top) : null,
      lastBottom: last ? R(last.getBoundingClientRect().bottom) : null,
    };
  }
  return out;
})()`;

const { mod: pw } = loadPlaywright();
const rows = [];
let pass = 0;
let fail = 0;
function check(id, name, ok, readout) {
  rows.push({ id, name, verdict: ok ? 'PASS' : 'FAIL', readout });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}\n        ${readout}`);
  if (ok) pass++; else fail++;
}
const px = (v) => parseFloat(String(v || '0')) || 0;

async function openDoc(page, item, readySel) {
  await page.evaluate((it) => window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: { ...it, pinned: true } })), item);
  await page.waitForSelector(`.canvas-tab-pane[data-tab-id="${item.id}"]`, { timeout: 20000, state: 'attached' });
  if (readySel) {
    await page.waitForSelector(`.canvas-tab-pane[data-tab-id="${item.id}"] ${readySel}`, { timeout: 20000, state: 'attached' });
  }
  await settle(page, 650);
  const isMobile = await page.evaluate(() => document.body.classList.contains('mobile-layer'));
  if (isMobile) {
    for (let i = 0; i < 3; i++) {
      const vis = await page.evaluate((tid) => {
        const p = document.querySelector(`.canvas-tab-pane[data-tab-id="${tid}"]`);
        if (!p) return false;
        const r = p.getBoundingClientRect();
        return getComputedStyle(p).visibility === 'visible' && r.height > 1;
      }, item.id);
      if (vis) break;
      await page.locator('#mobile-dock .dock-key[data-dock="canvas"]').click().catch(() => {});
      await settle(page, 650);
    }
  }
  await settle(page, 350);
}

async function scrollFrameTo(page, y) {
  await page.evaluate((pos) => {
    const f = document.querySelector('.canvas-tab-pane.active iframe[data-nf-canvas-html]');
    if (f && f.contentDocument) {
      const d = f.contentDocument;
      d.documentElement.scrollTop = pos;
      if (d.body) d.body.scrollTop = pos;
    }
  }, y);
  await settle(page, 280);
}

async function runCase(engineLabel, browser, opts) {
  const { viewport, colorScheme, theme, isMobile, deviceUA } = opts;
  const s = await createSession(browser, {
    width: viewport.width, height: viewport.height, colorScheme,
    baseURL: 'http://localhost:8123/',
    hasTouch: !!isMobile, isMobile: !!isMobile,
    userAgent: deviceUA || undefined,
  });
  const pageErrors = [];
  s.page.on('pageerror', (e) => {
    const msg = String(e.message || e);
    if (/Not Found|service worker/i.test(msg)) return; // harness boot noise (WebKit SW fetch)
    pageErrors.push(msg);
  });
  await s.page.route('**/api/nf-file**', (route) => {
    const u = decodeURIComponent(route.request().url());
    if (u.includes('.md')) return route.fulfill({ status: 200, contentType: 'text/markdown; charset=utf-8', body: MD_DOC });
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: HTML_DOC(colorScheme === 'dark') });
  });
  await s.boot();
  const tag = `${engineLabel}-${isMobile ? 'mobile' : 'desktop'}-${theme}`;

  // ── HTML document (primary) ──
  const htmlId = `file:/tmp/floating-${tag}.html`;
  await openDoc(s.page, { id: htmlId, title: 'readme.html', itemType: 'html', content: HTML_DOC(colorScheme === 'dark'), absPath: `/tmp/floating-${tag}.html` }, 'iframe[data-nf-canvas-html]');
  const top = await s.page.evaluate(PROBE);
  await s.page.screenshot({ path: join(OUT, `${tag}-html-top.png`), animations: 'disabled', caret: 'hide' });

  const f = top.frame;
  const f2 = f?.inner || {};
  check(`${tag}-html-container`, `${tag} html iframe 全幅（无占位带、无裁切）`,
    top.ok && f && top.pane.padTop === '0px' && top.pane.padBottom === '0px' &&
    f.top <= top.pane.top + 1 && f.bottom >= top.pane.bottom - 1 &&
    (!top.isMobile || (f.top <= 1 && f.bottom >= top.vh - 1)),
    `frame=${f?.top}..${f?.bottom} pane=${top.pane.top}..${top.pane.bottom} vh=${top.vh} panePad=${top.pane.padTop}/${top.pane.padBottom}`);
  check(`${tag}-html-overlap`, `${tag} html 内容容器与上下悬浮 chrome 重叠（内容可穿过）`,
    top.ok && f && f.top < top.topChromeBottom - 0.5 && f.bottom > top.bottomChromeTop + 0.5,
    `frame=${f?.top}..${f?.bottom} chrome=${top.topChromeBottom}..${top.bottomChromeTop}`);
  check(`${tag}-html-inner-clearance`, `${tag} html 初态让位写进 iframe 文档内部（body padding + scroll-padding）`,
    top.ok && f2 && px(f2.bodyPadTop) >= 12 && px(f2.bodyPadBottom) >= 12 &&
    px(f2.scrollPadTop) >= 12 && px(f2.scrollPadBottom) >= 12,
    `bodyPad=${f2?.bodyPadTop}/${f2?.bodyPadBottom} scrollPad=${f2?.scrollPadTop}/${f2?.scrollPadBottom}`);
  check(`${tag}-html-first`, `${tag} html 首块初始在顶部胶囊之下（不被盖住）`,
    top.ok && f2 && f2.firstTop >= top.topChromeBottom - 1,
    `firstTop=${f2?.firstTop} >= topChromeBottom=${top.topChromeBottom}`);

  // mid-scroll: content must enter the top floating chrome band and bottom band
  await scrollFrameTo(s.page, 300);
  const mid = await s.page.evaluate(PROBE);
  await s.page.screenshot({ path: join(OUT, `${tag}-html-mid.png`), animations: 'disabled', caret: 'hide' });
  const m2 = mid.frame?.inner || {};
  check(`${tag}-html-through`, `${tag} html 滚动中正文进入顶部悬浮带（从按钮下方穿过）`,
    mid.ok && mid.frame && m2.scrollTop > 100 && m2.underTopCount > 0 &&
    px(m2.bodyPadTop) >= 12 && mid.frame.top <= top.topChromeBottom - 0.5,
    `scrollTop=${m2.scrollTop} underTop=${m2.underTopCount} sample=${JSON.stringify(m2.underTopSample)} frameTop=${mid.frame?.top} topChromeBottom=${mid.topChromeBottom}`);

  // bottom: last content must sit above bottom floating controls
  await scrollFrameTo(s.page, 999999);
  const bot = await s.page.evaluate(PROBE);
  await s.page.screenshot({ path: join(OUT, `${tag}-html-bottom.png`), animations: 'disabled', caret: 'hide' });
  const b2 = bot.frame?.inner || {};
  check(`${tag}-html-last`, `${tag} html 滚到底末行可达（在底部悬浮控件之上）`,
    bot.ok && b2.lastBottom <= bot.bottomChromeTop + 1 && b2.scrollTop > 50,
    `lastBottom=${b2.lastBottom} <= bottomChromeTop=${bot.bottomChromeTop} scrollTop=${b2.scrollTop}`);

  // ── Markdown (same container family, secondary) ──
  const mdId = `file:/tmp/floating-${tag}.md`;
  await openDoc(s.page, { id: mdId, title: 'readme.md', itemType: 'markdown', content: MD_DOC, absPath: `/tmp/floating-${tag}.md` }, '.canvas-md-scroll');
  const mdTop = await s.page.evaluate(PROBE);
  await s.page.evaluate(() => { const sc = document.querySelector('.canvas-tab-pane.active .canvas-md-scroll'); if (sc) sc.scrollTop = 300; });
  await settle(s.page, 250);
  const mdMid = await s.page.evaluate(PROBE);
  await s.page.evaluate(() => { const sc = document.querySelector('.canvas-tab-pane.active .canvas-md-scroll'); if (sc) sc.scrollTop = sc.scrollHeight; });
  await settle(s.page, 250);
  const mdBot = await s.page.evaluate(PROBE);
  const m = mdTop.md || {};
  check(`${tag}-md-floating`, `${tag} markdown 滚动容器全幅悬浮 + 内边距让位 + 末行可达`,
    mdTop.ok && m.top <= mdTop.pane.top + 1 && m.bottom >= mdTop.pane.bottom - 1 &&
    px(m.padTop) >= 12 && px(m.padBottom) >= 12 && px(m.scrollPadTop) >= 12 &&
    m.firstTop >= mdTop.topChromeBottom - 1 &&
    m.top < mdTop.topChromeBottom - 0.5 && m.bottom > mdTop.bottomChromeTop + 0.5 &&
    mdMid.ok && px(mdMid.md?.scrollTop) > 100 &&
    mdBot.ok && mdBot.md?.lastBottom <= mdBot.bottomChromeTop + 1,
    `type=${mdTop.type} md=${m.top}..${m.bottom} pane=${mdTop.pane.top}..${mdTop.pane.bottom} pad=${m.padTop}/${m.padBottom} scrollPad=${m.scrollPadTop}/${m.scrollPadBottom} first=${m.firstTop}>=${mdTop.topChromeBottom} midScroll=${mdMid.md?.scrollTop} lastBottom=${mdBot.md?.lastBottom}<=${mdBot.bottomChromeTop} tabs=${JSON.stringify(mdTop.tabs)} children=${JSON.stringify(mdTop.children)}`);

  check(`${tag}-overflow`, `${tag} 无横向溢出 & 零 pageerror`,
    top.ok && top.overflowX === 0 && pageErrors.length === 0,
    `overflowX=${top.overflowX} pageErrors=${pageErrors.length}${pageErrors.length ? ' ' + pageErrors.join('; ') : ''}`);

  await s.close();
}

const { browser: chromium, label: chromiumLabel } = await launchBrowser(pw);
const webkit = await pw.webkit.launch({ headless: true });
const iPhone = pw.devices['iPhone 13'];
console.log(`canvas-viewer-floating-content: web=${webRoot()} engines=${chromiumLabel}+webkit out=${OUT}`);

for (const theme of ['light', 'dark']) {
  for (const eng of [
    { label: 'chromium', browser: chromium, ua: undefined },
    { label: 'webkit', browser: webkit, ua: iPhone.userAgent },
  ]) {
    await runCase(eng.label, eng.browser, {
      viewport: { width: 390, height: 844 }, colorScheme: theme, theme: `${theme}-390x844`, isMobile: true, deviceUA: eng.ua,
    });
  }
}
for (const theme of ['light', 'dark']) {
  await runCase('chromium', chromium, {
    viewport: { width: 1440, height: 900 }, colorScheme: theme, theme: `${theme}-1440x900`, isMobile: false,
  });
}

writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ pass, fail, rows }, null, 2));
console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
console.log(`evidence: ${OUT}`);

await chromium.close();
await webkit.close();
process.exit(fail > 0 ? 1 : 0);
