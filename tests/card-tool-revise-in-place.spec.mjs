#!/usr/bin/env node
// card-tool-revise-in-place.spec.mjs — Card failure/revise-in-place frontend proof
// (card-tool-revise-in-place batch, 2026-12-15).
//
// Pins the user-visible half of the batch on the REAL shell (index.html + real
// ws frames + real cardRegistry renderer + real payload shapes):
//   F1 failure payload (`rendered:false`, no html) renders a compact failure
//      notice — NOT a card iframe — showing each broken reference (ref →
//      resolvedPath → reason), the draft path, and the next step;
//   F2 the repaired render is the ONLY card in the conversation (exactly one
//      iframe total);
//   F3 the rendered card carries the saved-source entry (bottom bar, existing
//      card-shell strip family); clicking reveals the absolute path;
//   F4 desktop 1280 and mobile 390, light and dark: capture real-content
//      screenshots (failure notice + repaired card + saved-source entry).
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

// ── Real-content fixture card (fixed after Edit) ───────────────────────────
const CARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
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
  .bars{display:flex;align-items:flex-end;gap:8px;height:64px;}
  .bar{border-radius:5px 5px 0 0;background:var(--color-primary,#3b82f6);flex:1;}
  .bar.dim{opacity:.45;}
  .labels{display:flex;gap:8px;margin-top:4px;font-size:10px;color:var(--color-text-muted,#8b8e96);}
  .labels span{flex:1;text-align:center;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
</style></head>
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
    <div class="box-h">当前：模式只改名称</div>
    <div class="box-s">切换后，展示对应的快捷工具与工作流程</div>
    <div class="bars">
      <div class="bar" style="height:46%"></div>
      <div class="bar" style="height:72%"></div>
      <div class="bar dim" style="height:34%"></div>
      <div class="bar" style="height:88%"></div>
      <div class="bar dim" style="height:58%"></div>
    </div>
    <div class="labels"><span>科研</span><span>工作</span><span>写作</span><span>分析</span><span>代码</span></div>
  </div>
</body></html>`;

// In-place iteration (2026-12-15 收口): the failure draft and the repaired
// success card are the SAME file in cards/ — no `_draft_` name marker, no copy.
const DRAFT_PATH = 'D:/stand-data/cards/20261215_143800_ModeTools.html';
const SUCCESS_PATH = DRAFT_PATH;
const BROKEN_REF = 'D:/TokenWorks/captures/audit-desktop/04-科研模式-新会话.png';

const FAILURE = {
  fileRefs: { proxied: 0, failed: 1, omitted: 0, exempt: 0, inlined: 0, deferred: 0 },
  warnings: [{
    ref: BROKEN_REF,
    resolvedPath: BROKEN_REF,
    reason: 'not-found',
    detail: `no file at ${BROKEN_REF}`,
    count: 1,
  }],
  notes: [],
  rendered: false,
  title: '模式工具分流',
  persist: { ok: true, path: DRAFT_PATH, draft: true },
  draftPath: DRAFT_PATH,
  nextStep: `Card NOT rendered — 1 file reference(s) could not be proxied. Draft saved to ${DRAFT_PATH}. Next: Edit this file, then call Card with {"filePath":"${DRAFT_PATH}"} to render it again — do not resend the full card.`,
};

const SUCCESS = {
  fileRefs: { proxied: 0, failed: 0, omitted: 0, exempt: 0, inlined: 0, deferred: 0 },
  warnings: [],
  notes: [],
  rendered: true,
  html: CARD_HTML,
  title: '模式工具分流',
  persist: { ok: true, path: SUCCESS_PATH, draft: false },
  nextStep: `To revise this card, Edit ${SUCCESS_PATH} and call Card with {"filePath":"${SUCCESS_PATH}"} to render it again — do not resend the full card.`,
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
    // Avoid the service worker's own /api/static-manifest fetch bypassing
    // page.route in this static harness (same reason as
    // tests/canvas-preview-nav-parity.spec.mjs).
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

const browser = await chromium.launch({ headless: true });
let rc = 0;
try {
  // ── Functional face (desktop, light) ─────────────────────────────────────
  {
    const { ctx, page, pageErrors, consoleErrors } = await bootPage(browser, { width: 1280, height: 1000, colorScheme: 'light' });
    const failLabel = `Card\n  (revise-fail-${++seq})`;
    const okLabel = `Card\n  (revise-ok-${++seq})`;

    await emitTool(page, { label: failLabel, summary: '模式工具分流 NOT rendered — 1 file reference(s) NOT proxied', payload: FAILURE });

    // F1: failure notice (no iframe)
    const failState = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('.html-card-failure')];
      const box = boxes[0];
      const draft = box?.querySelector('.html-card-failure-draft');
      const draftBtn = draft?.querySelector('.html-card-footer-btn');
      const draftPanel = draft?.querySelector('.html-card-footer-path');
      const details = box?.querySelector('.html-card-failure-more');
      return {
        failureBoxes: boxes.length,
        iframes: document.querySelectorAll('#chat iframe.html-card-iframe').length,
        head: box?.querySelector('.html-card-warning-head')?.textContent || '',
        listItems: [...(box?.querySelectorAll('.html-card-warning-list li') || [])].map(li => li.textContent || ''),
        detailsOpen: details?.open === true,
        resolvedHidden: details ? !details.open : false,
        draftBtnText: draftBtn?.textContent || '',
        draftPanelHidden: draftPanel?.hidden !== false,
        draftPanelText: draftPanel?.textContent || '',
        next: box?.querySelector('.html-card-failure-next')?.textContent || '',
        boxText: box?.textContent || '',
      };
    });
    ok('F1 failure renders a compact failure notice', failState.failureBoxes === 1, JSON.stringify(failState));
    ok('F1 failure does NOT render a card iframe', failState.iframes === 0, `iframes=${failState.iframes}`);
    ok('F1 notice head says not rendered (1 reference)', /未渲染|not rendered/i.test(failState.head) && failState.head.includes('1'), failState.head);
    ok('F1 notice lists ref + reason',
      failState.listItems.length === 1 && failState.listItems[0].includes(BROKEN_REF) &&
      failState.listItems[0].includes('not-found'),
      JSON.stringify(failState.listItems));
    ok('F1 full resolved path is hidden until details are opened',
      failState.resolvedHidden && !failState.detailsOpen && failState.listItems[0].includes(BROKEN_REF),
      JSON.stringify({ resolvedHidden: failState.resolvedHidden, detailsOpen: failState.detailsOpen }));
    ok('F1 compact draft row shows the file name, not the full path',
      failState.draftBtnText.includes('ModeTools.html') && !failState.draftBtnText.includes(DRAFT_PATH) &&
      failState.draftPanelHidden && failState.draftPanelText === DRAFT_PATH,
      JSON.stringify({ btn: failState.draftBtnText, hidden: failState.draftPanelHidden, panel: failState.draftPanelText }));
    ok('F1 notice shows the human hint, never the model instruction',
      /已留存草稿|Draft kept/.test(failState.next) &&
      !/filePath|Edit|不要重发|do not resend/i.test(failState.boxText),
      JSON.stringify({ next: failState.next, boxText: failState.boxText }));

    // Click the draft row: the absolute path opens; details opens the resolved path.
    await page.click('.html-card-failure-draft .html-card-footer-btn');
    await page.click('.html-card-failure-more > summary');
    await sleep(150);
    const openedFailState = await page.evaluate(() => {
      const box = document.querySelector('.html-card-failure');
      const draft = box?.querySelector('.html-card-failure-draft');
      const panel = draft?.querySelector('.html-card-footer-path');
      const btn = draft?.querySelector('.html-card-footer-btn');
      const details = box?.querySelector('.html-card-failure-more');
      return {
        panelHidden: panel?.hidden,
        expanded: btn?.getAttribute('aria-expanded'),
        panelCode: panel?.querySelector('code')?.textContent || '',
        panelVisible: panel ? getComputedStyle(panel).display !== 'none' : false,
        detailsOpen: details?.open === true,
        detailsText: details?.textContent || '',
      };
    });
    ok('F1 clicking the draft row reveals the full absolute path',
      openedFailState.panelHidden === false && openedFailState.expanded === 'true' &&
      openedFailState.panelVisible && openedFailState.panelCode === DRAFT_PATH,
      JSON.stringify(openedFailState));
    ok('F1 opening details reveals the resolved path',
      openedFailState.detailsOpen && openedFailState.detailsText.includes(BROKEN_REF) &&
      /解析路径|Resolved path/.test(openedFailState.detailsText),
      JSON.stringify(openedFailState));

    // Repaired render (the ONLY card in the conversation)
    await emitTool(page, { label: okLabel, summary: '模式工具分流 rendered', payload: SUCCESS });
    await page.waitForSelector('#chat iframe.html-card-iframe[srcdoc]', { timeout: 10000 });
    await page.waitForFunction(() => {
      const f = document.querySelector('iframe.html-card-iframe');
      return f && parseInt(f.style.height || '0', 10) > 100 && f.style.opacity === '1';
    }, { timeout: 10000 });
    await sleep(400);

    const okState = await page.evaluate(() => {
      const frames = [...document.querySelectorAll('#chat iframe.html-card-iframe')];
      const cardRow = frames[0]?.closest('.row.card-content');
      const prev = cardRow?.previousElementSibling;
      // The success card's own footer (the failure notice has its own draft row).
      const footer = cardRow?.querySelector('.html-card-footer');
      const btn = footer?.querySelector('.html-card-footer-btn');
      return {
        iframes: frames.length,
        failureBoxes: document.querySelectorAll('.html-card-failure').length,
        footerPresent: Boolean(footer),
        btnText: btn?.textContent || '',
        btnTitle: btn?.title || '',
        footerPath: footer?.querySelector('.html-card-footer-path code')?.textContent || '',
        cardFrameDocTitle: frames[0]?.contentDocument?.querySelector('h2')?.textContent || '',
      };
    });
    ok('F2 only ONE card in the conversation after failure → repair', okState.iframes === 1, JSON.stringify(okState));
    ok('F2 the failure notice survives next to the repaired card', okState.failureBoxes === 1);
    ok('F2 repaired card rendered the real content', okState.cardFrameDocTitle.includes('目标方向'), okState.cardFrameDocTitle);
    ok('F3 success card carries the saved-source entry', okState.footerPresent && okState.btnText.includes('源文件已留存'), JSON.stringify(okState));
    ok('F3 saved-source entry holds the persisted absolute path (same in-place file)',
      okState.footerPath === SUCCESS_PATH, okState.footerPath);
    ok('F3 entry tooltip is user-facing (no model instruction)',
      /路径|path/i.test(okState.btnTitle) &&
      !/filePath|不要重发|do not resend/i.test(okState.btnTitle),
      okState.btnTitle);

    // Click the entry: path becomes visible (the entry is a real affordance)
    await page.evaluate(() => {
      const frame = document.querySelector('#chat iframe.html-card-iframe');
      frame?.closest('.row.card-content')?.querySelector('.html-card-footer-btn')?.click();
    });
    await sleep(150);
    const clickState = await page.evaluate(() => {
      const footer = document.querySelector('#chat iframe.html-card-iframe')
        ?.closest('.row.card-content')?.querySelector('.html-card-footer');
      const panel = footer?.querySelector('.html-card-footer-path');
      const btn = footer?.querySelector('.html-card-footer-btn');
      return {
        hidden: panel?.hidden,
        expanded: btn?.getAttribute('aria-expanded'),
        codeText: panel?.querySelector('code')?.textContent || '',
        codeVisible: panel ? getComputedStyle(panel).display !== 'none' : false,
      };
    });
    ok('F3 clicking the entry reveals the absolute saved path',
      clickState.hidden === false && clickState.expanded === 'true' && clickState.codeVisible &&
      clickState.codeText === SUCCESS_PATH,
      JSON.stringify(clickState));

    ok('F4 zero pageerror', pageErrors.length === 0, pageErrors.join(' | '));
    ok('F4 zero console.error', consoleErrors.length === 0, consoleErrors.join(' | '));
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
      const { ctx, page } = await bootPage(browser, c);
      await emitTool(page, {
        label: `Card\n  (revise-fail-${++seq})`,
        summary: '模式工具分流 NOT rendered — 1 file reference(s) NOT proxied',
        payload: FAILURE,
      });
      await emitTool(page, {
        label: `Card\n  (revise-ok-${++seq})`,
        summary: '模式工具分流 rendered',
        payload: SUCCESS,
      });
      await page.waitForSelector('#chat iframe.html-card-iframe[srcdoc]', { timeout: 10000 });
      await page.waitForFunction(() => {
        const f = document.querySelector('iframe.html-card-iframe');
        return f && parseInt(f.style.height || '0', 10) > 100 && f.style.opacity === '1';
      }, { timeout: 10000 });
      await sleep(500);
      // Expand the saved-source entry so its absolute path is visible in the shot.
      await page.evaluate(() => {
        const frame = document.querySelector('#chat iframe.html-card-iframe');
        frame?.closest('.row.card-content')?.querySelector('.html-card-footer-btn')?.click();
      });
      await sleep(200);
      await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        if (chat) chat.scrollTop = 0;
      });
      await sleep(150);
      await page.screenshot({ path: join(SHOTS_DIR, `card-revise-${c.name}.png`) });
      await ctx.close();
    }
    ok('F4 screenshots captured for desktop/mobile × light/dark', true);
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
