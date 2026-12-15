#!/usr/bin/env node
// card-tool-revise-in-place.spec.mjs — Card relaxed-refs + in-place revision proof
// (card-tool-revise-in-place batch, 2026-12-15; relaxed-refs收口 same day).
//
// Pins the user-visible half on the REAL shell (index.html + real WS frames +
// real cardRegistry renderer + real payload shapes):
//   F1 an unresolved reference does NOT block rendering: the card renders, the
//      broken slot stays BLANK (no placeholder text), and the chat shows NO
//      warning banner / failure notice at all;
//   F2 the saved-source bottom bar still carries the (stable) in-place path and
//      opens it on click, with a user-facing tooltip (no model instruction);
//   F3 a structural NOT-RENDERED payload renders NOTHING (blank, no notice,
//      no iframe) — 「失败说明不需要显示，就空白就行」;
//   F4 desktop 1280 and mobile 390, light and dark: capture real-content
//      screenshots of the unresolved-blank card and the repaired card + footer.
//
// Run: node tests/card-tool-revise-in-place.spec.mjs
// Optional env: CARD_REVISE_SHOTS_DIR=<dir>

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const PORT = Number(process.env.PORT || 0);
const SHOTS_DIR = process.env.CARD_REVISE_SHOTS_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name); console.log(`FAIL  ${name}${extra ? '  — ' + extra : ''}`); }
}

// ── Real-content fixtures ───────────────────────────────────────────────────
const CARD_PATH = 'D:/stand-data/cards/20261215_143800_ModeTools.html';
const BROKEN_REF = 'D:/TokenWorks/captures/audit-desktop/04-科研模式-新会话.png';
const REPAIRED_IMG_SRC = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 96">' +
  '<rect width="320" height="96" rx="8" fill="#eef2f0"/>' +
  '<rect x="24" y="54" width="36" height="30" rx="4" fill="#16a34a"/>' +
  '<rect x="82" y="34" width="36" height="50" rx="4" fill="#16a34a"/>' +
  '<rect x="140" y="64" width="36" height="20" rx="4" fill="#86efac"/>' +
  '<rect x="198" y="22" width="36" height="62" rx="4" fill="#16a34a"/>' +
  '<rect x="256" y="46" width="36" height="38" rx="4" fill="#86efac"/>' +
  '</svg>'
).toString('base64');

const CARD_SHELL_CSS = `
  html,body{margin:0;padding:0;background:var(--color-bg,#fff);color:var(--color-text,#1b1e26);}
  body{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",sans-serif;padding:16px 16px 14px;}
  .top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;}
  .kicker{font-size:11px;letter-spacing:.08em;color:var(--color-text-muted,#8b8e96);text-transform:uppercase;}
  h2{margin:4px 0 4px;font-size:18px;line-height:1.3;font-weight:600;}
  .sub{margin:0 0 12px;font-size:12px;line-height:1.5;color:var(--color-text-muted,#8b8e96);}
  .pill{flex:none;padding:3px 8px;border-radius:9999px;border:1px solid var(--color-border,#ddd);font-size:11px;color:var(--color-text-muted,#8b8e96);white-space:nowrap;}
  .box{border:1px solid var(--color-border,#ddd);border-radius:10px;padding:10px 12px;background:var(--color-surface,rgba(127,127,127,.06));}
  .box-h{font-size:12px;font-weight:600;margin-bottom:2px;}
  .box-s{font-size:11px;color:var(--color-text-muted,#8b8e96);margin-bottom:8px;}
  .shot{display:block;width:100%;height:96px;object-fit:contain;border-radius:8px;background:var(--color-surface,rgba(127,127,127,.06));}
`;

function cardHtml(imgTag, extra) {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${CARD_SHELL_CSS}</style></head>
<body>
  <div class="top">
    <div>
      <div class="kicker">模式工具分流</div>
      <h2>现状截图 × 目标方向</h2>
    </div>
    <span class="pill">设计讨论稿</span>
  </div>
  <p class="sub">用于和王老师讨论的交互示意 · 沿用现有主界面，不代表已实现</p>
  <div class="box">
    <div class="box-h">${extra || '当前：模式只改名称'}</div>
    <div class="box-s">切换后，展示对应的快捷工具与工作流程</div>
    ${imgTag}
  </div>
</body></html>`;
}

const UNRESOLVED_CARD = {
  fileRefs: { proxied: 0, failed: 1, omitted: 0, exempt: 0, inlined: 0, deferred: 0 },
  warnings: [{
    ref: BROKEN_REF,
    resolvedPath: BROKEN_REF,
    reason: 'not-found',
    detail: `no file at ${BROKEN_REF}`,
    count: 1,
  }],
  notes: [],
  rendered: true,
  html: cardHtml(`<img class="shot" src="${BROKEN_REF}" alt="shot">`),
  title: '模式工具分流',
  persist: { ok: true, path: CARD_PATH, draft: false },
  nextStep: `To revise this card, Edit ${CARD_PATH} and call Card with {"filePath":"${CARD_PATH}"} to render it again — do not resend the full card.`,
};

const REPAIRED_CARD = {
  fileRefs: { proxied: 0, failed: 0, omitted: 0, exempt: 0, inlined: 1, deferred: 0 },
  warnings: [],
  notes: [],
  rendered: true,
  html: cardHtml(`<img class="shot" src="${REPAIRED_IMG_SRC}" alt="shot">`, '已修复：图片正常显示'),
  title: '模式工具分流',
  persist: { ok: true, path: CARD_PATH, draft: false },
  nextStep: `To revise this card, Edit ${CARD_PATH} and call Card with {"filePath":"${CARD_PATH}"} to render it again — do not resend the full card.`,
};

const STRUCTURAL_FAILURE = {
  fileRefs: { proxied: 0, failed: 0, omitted: 0, exempt: 0, inlined: 0, deferred: 0 },
  warnings: [],
  notes: [],
  rendered: false,
  title: '模式工具分流',
  persist: { ok: false, reason: 'FileAlreadyExistsException: cards', draft: true },
  draftPath: null,
  notRenderedReason: 'render source could not be saved (FileAlreadyExistsException: cards)',
  nextStep: 'Card NOT rendered — render source could not be saved (FileAlreadyExistsException: cards). Fix the problem and call Card again.',
};

let ws = null;
let seq = 0;

async function bootPage(browser, { width, height, colorScheme }) {
  const isMobile = width < 600;
  const ctx = await browser.newContext({
    viewport: { width, height },
    colorScheme,
    isMobile,
    hasTouch: isMobile,
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const badResponses = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300) + (badResponses.length ? ' @' + badResponses.join(',') : '')); });
  page.on('response', (r) => { if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url().slice(0, 160)}`); });
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/agents/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/favicon.ico*', (r) => r.fulfill({ status: 204, body: '' }));
  await page.routeWebSocket(/\/ws/, (s) => {
    ws = s;
    s.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') s.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
    s.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    s.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
  });
  await page.goto(BASE + '/index.html');
  if (isMobile) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), { timeout: 20000 });
    await page.evaluate(async () => {
      const { pushPage } = await import('/js/mobile/navController.js');
      pushPage('chat');
    });
  } else {
    await page.waitForSelector('#activity-bar', { timeout: 15000 });
  }
  await sleep(500);
  return { ctx, page, pageErrors, consoleErrors, badResponses };
}

async function emitTool(page, { label, summary, payload, isError = false }) {
  const content = '___CARD_HTML___' + JSON.stringify(payload);
  ws.send(JSON.stringify({ type: 'agentStart', agentName: 'Nebula', name: 'Nebula' }));
  ws.send(JSON.stringify({ type: 'textDelta', delta: '卡片渲染', round: 1 }));
  ws.send(JSON.stringify({ type: 'toolStart', label, summary: null, content: '' }));
  ws.send(JSON.stringify({ type: 'toolEnd', label, summary, content, isError }));
  ws.send(JSON.stringify({ type: 'done', model: 'm', inputTokens: 1, outputTokens: 1 }));
  await sleep(500);
}

async function waitCard(page) {
  await page.waitForSelector('#chat iframe.html-card-iframe[srcdoc]', { timeout: 10000 });
  await page.waitForFunction(() => {
    const f = document.querySelector('#chat iframe.html-card-iframe');
    return f && parseInt(f.style.height || '0', 10) > 100 && f.style.opacity === '1';
  }, { timeout: 10000 });
  await sleep(700);
}

const browser = await chromium.launch({ headless: true });
let rc = 0;
try {
  // ── Functional face (desktop, light) ─────────────────────────────────────
  {
    const { ctx, page, pageErrors, consoleErrors } = await bootPage(browser, { width: 1280, height: 1000, colorScheme: 'light' });

    // F1: unresolved reference — card renders, blank slot, no banner / notice
    await emitTool(page, {
      label: `Card\n  (relaxed-ok-${++seq})`,
      summary: '模式工具分流 rendered',
      payload: UNRESOLVED_CARD,
    });
    await waitCard(page);
    const renderState = await page.evaluate(() => {
      const frame = document.querySelector('#chat iframe.html-card-iframe');
      const doc = frame?.contentDocument;
      const img = doc?.querySelector('img.shot');
      const txt = doc?.body?.innerText || '';
      const chatText = document.querySelector('#chat')?.innerText || '';
      return {
        iframes: document.querySelectorAll('#chat iframe.html-card-iframe').length,
        warningBanners: document.querySelectorAll('#chat .html-card-warning').length,
        failureBoxes: document.querySelectorAll('#chat .html-card-failure').length,
        chatHasProxiedWording: /could not be proxied|NOT proxied|无法代理|未渲染/.test(chatText),
        imgBlank: img?.getAttribute('data-nf-blank') === '1',
        imgVisibility: img ? getComputedStyle(img).visibility : '',
        placeholderCount: doc ? doc.querySelectorAll('[data-nf-load-error]').length : -1,
        iframePlaceholderText: /图片未能加载|未能取得文件票据|图片获取失败|This reference was not proxied/.test(txt),
        heading: doc?.querySelector('h2')?.textContent || '',
      };
    });
    ok('F1 unresolved reference still renders the card (one iframe)', renderState.iframes === 1, JSON.stringify(renderState));
    ok('F1 card rendered the real content', renderState.heading.includes('目标方向'), renderState.heading);
    ok('F1 NO warning banner / failure notice in the chat',
      renderState.warningBanners === 0 && renderState.failureBoxes === 0 &&
      !renderState.chatHasProxiedWording, JSON.stringify(renderState));
    ok('F1 unresolved img slot is blank (data-nf-blank + hidden, no placeholder text)',
      renderState.imgBlank && renderState.imgVisibility === 'hidden' &&
      renderState.placeholderCount === 0 && !renderState.iframePlaceholderText,
      JSON.stringify(renderState));

    // F2: saved-source bottom bar on the rendered card
    const footerState = await page.evaluate(() => {
      const frame = document.querySelector('#chat iframe.html-card-iframe');
      const row = frame?.closest('.row.card-content');
      const footer = row?.querySelector('.html-card-footer');
      const btn = footer?.querySelector('.html-card-footer-btn');
      return {
        footerPresent: Boolean(footer),
        btnText: btn?.textContent || '',
        btnTitle: btn?.title || '',
        pathHidden: footer?.querySelector('.html-card-footer-path')?.hidden !== false,
        pathText: footer?.querySelector('.html-card-footer-path code')?.textContent || '',
      };
    });
    ok('F2 rendered card carries the saved-source entry', footerState.footerPresent && footerState.btnText.includes('源文件已留存'), JSON.stringify(footerState));
    ok('F2 entry shows the stable in-place file name', footerState.btnText.includes('20261215_143800_ModeTools.html'), footerState.btnText);
    ok('F2 entry holds the persisted absolute path (hidden until click)',
      footerState.pathHidden && footerState.pathText === CARD_PATH, JSON.stringify(footerState));
    ok('F2 entry tooltip is user-facing (no model instruction)',
      /路径|path/i.test(footerState.btnTitle) &&
      !/filePath|不要重发|do not resend/i.test(footerState.btnTitle), footerState.btnTitle);

    await page.evaluate(() => {
      const frame = document.querySelector('#chat iframe.html-card-iframe');
      frame?.closest('.row.card-content')?.querySelector('.html-card-footer-btn')?.click();
    });
    await sleep(150);
    const clickState = await page.evaluate(() => {
      const frame = document.querySelector('#chat iframe.html-card-iframe');
      const footer = frame?.closest('.row.card-content')?.querySelector('.html-card-footer');
      const panel = footer?.querySelector('.html-card-footer-path');
      const btn = footer?.querySelector('.html-card-footer-btn');
      return {
        hidden: panel?.hidden,
        expanded: btn?.getAttribute('aria-expanded'),
        codeText: panel?.querySelector('code')?.textContent || '',
        codeVisible: panel ? getComputedStyle(panel).display !== 'none' : false,
      };
    });
    ok('F2 clicking the entry reveals the absolute saved path',
      clickState.hidden === false && clickState.expanded === 'true' && clickState.codeVisible &&
      clickState.codeText === CARD_PATH, JSON.stringify(clickState));

    // F3: structural NOT-RENDERED payload renders NOTHING (blank, no notice)
    const beforeRows = await page.evaluate(() => document.querySelectorAll('#chat .row.card-content').length);
    await emitTool(page, {
      label: `Card\n  (structural-fail-${++seq})`,
      summary: '模式工具分流 NOT rendered',
      payload: STRUCTURAL_FAILURE,
    });
    await sleep(400);
    const structuralState = await page.evaluate((before) => {
      const rows = [...document.querySelectorAll('#chat .row.card-content')];
      const last = rows[rows.length - 1];
      const chatText = document.querySelector('#chat')?.innerText || '';
      return {
        rowDelta: rows.length - before,
        lastText: (last?.innerText || '').trim(),
        failureBoxes: document.querySelectorAll('#chat .html-card-failure').length,
        warningBanners: document.querySelectorAll('#chat .html-card-warning').length,
        iframes: document.querySelectorAll('#chat iframe.html-card-iframe').length,
        showsFailureCopy: /could not be saved|NOT rendered|失败说明|未渲染/.test(chatText),
      };
    }, beforeRows);
    ok('F3 structural failure renders nothing (blank row, no iframe, no notice)',
      structuralState.failureBoxes === 0 && structuralState.warningBanners === 0 &&
      structuralState.iframes === 1 && structuralState.lastText === '' &&
      !structuralState.showsFailureCopy,
      JSON.stringify(structuralState));

    ok('F4 zero pageerror', pageErrors.length === 0, pageErrors.join(' | '));
    // The raw unresolved reference stays in the iframe markup (blank slot); the
    // browser logs its blocked local-resource fetch once — expected, not ours.
    const unexpectedConsole = consoleErrors.filter(
      (line) => !/Not allowed to load local resource:.*04-/.test(line)
    );
    ok('F4 zero unexpected console.error', unexpectedConsole.length === 0, unexpectedConsole.join(' | '));
    await ctx.close();
  }

  // ── Real-content screenshots: desktop/mobile × light/dark ───────────────
  if (SHOTS_DIR) {
    const cases = [
      { name: 'desktop-light', width: 1280, height: 980, colorScheme: 'light' },
      { name: 'desktop-dark', width: 1280, height: 980, colorScheme: 'dark' },
      { name: 'mobile-light', width: 390, height: 1180, colorScheme: 'light' },
      { name: 'mobile-dark', width: 390, height: 1180, colorScheme: 'dark' },
    ];
    for (const c of cases) {
      // 1) unresolved reference: card renders, broken slot blank, no notice.
      {
        const { ctx, page } = await bootPage(browser, c);
        await emitTool(page, {
          label: `Card\n  (relaxed-ok-${++seq})`,
          summary: '模式工具分流 rendered',
          payload: UNRESOLVED_CARD,
        });
        await waitCard(page);
        await page.evaluate(() => { const chat = document.querySelector('#chat'); if (chat) chat.scrollTop = 0; });
        await sleep(150);
        await page.screenshot({ path: join(SHOTS_DIR, `card-revise-unresolved-${c.name}.png`) });
        await ctx.close();
      }
      // 2) repaired card: image loads, saved-source footer entry expanded.
      {
        const { ctx, page } = await bootPage(browser, c);
        await emitTool(page, {
          label: `Card\n  (repaired-${++seq})`,
          summary: '模式工具分流 rendered',
          payload: REPAIRED_CARD,
        });
        await waitCard(page);
        await page.evaluate(() => {
          const frame = document.querySelector('#chat iframe.html-card-iframe');
          frame?.closest('.row.card-content')?.querySelector('.html-card-footer-btn')?.click();
        });
        await sleep(200);
        await page.evaluate(() => { const chat = document.querySelector('#chat'); if (chat) chat.scrollTop = 0; });
        await sleep(150);
        await page.screenshot({ path: join(SHOTS_DIR, `card-revise-repaired-${c.name}.png`) });
        await ctx.close();
      }
    }
    ok('F4 screenshots captured for desktop/mobile × light/dark (unresolved + repaired)', true);
  }

  console.log(`\n=== ${pass}/${pass + fail} PASS ===`);
  if (fail) { console.log('FAILED: ' + failures.join(' | ')); rc = 1; }
} catch (e) {
  console.log('HARNESS THREW: ' + (e && e.stack ? e.stack : String(e)));
  rc = 2;
} finally {
  try { await browser.close(); } catch { /* already closed */ }
  await new Promise((r) => { server.close(() => r()); setTimeout(r, 2000); });
}
process.exit(rc);
