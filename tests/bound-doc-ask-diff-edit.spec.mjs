// bound-doc-ask-diff-edit.spec.mjs — Canvas 文档问答改道绑定临时会话 + diff edit 内联审阅
// (openspec/changes/canvas-ask-temp-session, phase 1 + 2a/2b)
//
// Self-contained: static web files served through page.route, WebSocket stubbed via
// routeWebSocket. Covers:
//  - Ask entry reroute -> POST /api/sessions boundTarget doc temp session (name 问 · 文件)
//  - existing bound session reuse + anchor update (boundAnchorUpdate)
//  - header chip (name / range / context mode) + click returns to the document
//  - desktop side-by-side, narrow overlay collapse, mobile one-step in / one-step out
//  - flag off -> legacy ask dock panel
//  - per-document history (chip dropdown + Ask secondary action)
//  - diff edit inline review: pending, per-block accept/reject, accept-all/reject-all,
//    external modification error, document refresh after partial accept.

import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
const evidenceDir = process.env.BOUND_DOC_EVIDENCE_DIR
  || join(rootDir, '..', '..', 'tmp', 'canvas-ask-bound-temp-diff-edit-20261215', 'evidence');
mkdirSync(evidenceDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const DOC_PATH = 'D:/docs/guide.md';
const DOC_NAME = 'guide.md';
const DOC_BASE = '# Guide\nhello world\n\n- alpha\n- beta\n';

function makeReview(sessionId, id = 'rev-1') {
  return {
    reviewId: id,
    sessionId,
    path: DOC_PATH,
    fileName: DOC_NAME,
    device: null,
    baseText: DOC_BASE,
    count: 2,
    updatedAt: Date.now(),
    blocks: [
      { id: 'b0', label: 'greeting', oldText: 'hello world', newText: 'HELLO WORLD', oldStartLine: 2, removedLines: ['hello world'], addedLines: ['HELLO WORLD'] },
      { id: 'b1', label: null, oldText: '- beta', newText: '- BETA', oldStartLine: 5, removedLines: ['- beta'], addedLines: ['- BETA'] },
    ],
  };
}

async function boot(page, opts = {}) {
  const backend = {
    sessions: [{ id: 's-root', name: 'Main', agentName: 'Nebula', createdAt: 1, updatedAt: Date.now(), hasUnread: false }, ...(opts.sessions || [])],
    posts: [],
    frames: [],
    historyFrames: [],
    docContent: opts.docContent || DOC_BASE,
    review: opts.review || null,
    nextBoundId: opts.nextBoundId || 1,
    externalOnce: false,
    historyReply: opts.historyReply || null,
    ws: null,
    send(o) { if (backend.ws) backend.ws.send(JSON.stringify(o)); },
  };

  await page.addInitScript((featureCfg) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    if (featureCfg) localStorage.setItem('nebflow_config_override', featureCfg);
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  }, opts.configOverride || '');

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/api/sessions' && req.method() === 'POST') {
      let data = {};
      try { data = JSON.parse(req.postData() || '{}'); } catch { data = {}; }
      backend.posts.push(data);
      const id = `bound-${backend.nextBoundId++}`;
      const now = Date.now();
      const meta = {
        id,
        name: data.name || 'New Session',
        sessionKind: data.sessionKind,
        boundTarget: data.boundTarget,
        createdAt: now,
        updatedAt: now,
        hasUnread: false,
      };
      backend.sessions.push(meta);
      return route.fulfill({ json: meta });
    }
    if (p === '/api/neblink/status') return route.fulfill({ json: { loggedIn: true, peers: [] } });
    if (p === '/api/bots') return route.fulfill({ json: { bots: [] } });
    if (p.startsWith('/api/') || p.startsWith('/agents/') || p.startsWith('/ws')) return route.fulfill({ json: {} });
    const reqPath = p === '/' ? '/index.html' : p;
    const file = normalize(join(web, reqPath));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({
        status: 200,
        contentType: MIME[extname(file)] || 'application/octet-stream',
        body: readFileSync(file),
      });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    backend.ws = ws;
    const send = (o) => ws.send(JSON.stringify(o));
    const features = opts.features === undefined ? { bot: true } : opts.features;
    const config = () => send({
      type: 'configData',
      config: JSON.stringify({ features }),
      configured: true,
      onboarding: 'done',
      models: [],
      defaults: {},
    });
    const sl = () => send({
      type: 'sessionList',
      sessions: backend.sessions,
      folders: [],
      activeId: backend.sessions[backend.sessions.length - 1]?.id || 's-root',
    });
    config();
    sl();
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      backend.frames.push(m);
      if (m.type === 'ping') send({ type: 'pong' });
      else if (m.type === 'getConfig') config();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sl();
      else if (m.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: [], hasMore: false, offset: 0, total: 0 });
      } else if (m.type === 'pop.readFile' || m.type === 'readFile') {
        const fileName = String(m.path || '').replace(/\\/g, '/').split('/').pop() || DOC_NAME;
        send({
          type: 'fileContent',
          requestId: m.requestId,
          path: m.path,
          absPath: m.path,
          content: backend.docContent,
          itemType: 'markdown',
          fileName,
          size: backend.docContent.length,
        });
      } else if (m.type === 'boundDocHistory') {
        backend.historyFrames.push(m);
        const ref = String(m.ref || '').replace(/\\/g, '/');
        const rows = backend.historyReply
          ? backend.historyReply(ref, m.device)
          : backend.sessions
            .filter((s) => s.sessionKind === 'temp' && s.boundTarget && s.boundTarget.type === 'doc'
              && String(s.boundTarget.ref || '').replace(/\\/g, '/') === ref)
            .map((s) => ({
              sessionId: s.id,
              name: s.name,
              firstQuestion: s.firstQuestion || s.name,
              turnCount: s.turnCount || 0,
              updatedAt: s.updatedAt || Date.now(),
              createdAt: s.createdAt || Date.now(),
              boundTarget: s.boundTarget,
            }));
        send({ type: 'boundDocHistory', ref: m.ref, device: m.device || null, sessions: rows });
      } else if (m.type === 'boundAnchorUpdate') {
        const s = backend.sessions.find((x) => x.id === m.sessionId);
        if (s && s.boundTarget) s.boundTarget = { ...s.boundTarget, anchor: m.anchor };
      } else if (m.type === 'diffEditState') {
        const rev = backend.review && backend.review.sessionId === m.sessionId ? backend.review : null;
        send({ type: 'diffEditState', sessionId: m.sessionId, review: rev });
      } else if (m.type === 'diffEditAccept' || m.type === 'diffEditReject') {
        const action = m.type === 'diffEditAccept' ? 'accept' : 'reject';
        if (!backend.review) {
          send({ type: 'diffEditResolved', sessionId: m.sessionId, action, blockId: m.blockId || null, outcome: 'error', error: '没有待审阅的 diff edit', path: DOC_PATH, review: null });
          return;
        }
        const path = backend.review.path || DOC_PATH;
        if (backend.externalOnce) {
          backend.externalOnce = false;
          send({ type: 'diffEditResolved', sessionId: m.sessionId, action, blockId: m.blockId || null, outcome: 'error', error: '文档已被外部修改，请重新生成 diff edit', path, review: backend.review });
          return;
        }
        if (m.blockId) {
          const block = backend.review.blocks.find((b) => b.id === m.blockId);
          if (action === 'accept' && block) {
            backend.docContent = backend.docContent.replace(block.oldText, block.newText);
            if (backend.review.baseText) {
              backend.review.baseText = backend.review.baseText.replace(block.oldText, block.newText);
            }
          }
          const remain = backend.review.blocks.filter((b) => b.id !== m.blockId);
          backend.review = remain.length ? { ...backend.review, blocks: remain, count: remain.length, updatedAt: Date.now() } : null;
        } else {
          if (action === 'accept') {
            for (const b of backend.review.blocks) backend.docContent = backend.docContent.replace(b.oldText, b.newText);
          }
          backend.review = null;
        }
        send({
          type: 'diffEditResolved',
          sessionId: m.sessionId,
          action,
          blockId: m.blockId || null,
          outcome: 'done',
          error: null,
          path,
          review: backend.review,
        });
      } else if (m.type === 'diffEditDismiss') {
        backend.review = null;
        send({ type: 'diffEditState', sessionId: m.sessionId, review: null });
      }
    });
  });

  await page.goto('http://localhost:1/');
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === 's-root' && s.ws && s.ws.readyState === 1;
  }, null, { timeout: 20000 });
  await page.waitForTimeout(400);
  return backend;
}

function openDoc(page, { path = DOC_PATH, title = DOC_NAME, content = DOC_BASE } = {}) {
  return page.evaluate((item) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: item }));
  }, { id: `file:${path}`, title, itemType: 'markdown', content, absPath: path, path, pinned: false });
}

function activeViewer(page) {
  return page.locator('.canvas-tab-pane.active .canvas-md-viewer');
}

async function waitDocReady(page) {
  await expect(activeViewer(page)).toBeVisible({ timeout: 12000 });
  await expect(page.locator('button.ask-fab:not(.note-fab)').first()).toBeVisible({ timeout: 12000 });
}

function askFab(page) {
  return page.locator('button.ask-fab:not(.note-fab)').first();
}

async function clickAsk(page) {
  await askFab(page).click({ force: true });
}

async function activeSessionId(page) {
  return page.evaluate(async () => (await import('/js/state.js')).default.activeSessionId);
}

async function selectDocText(page, needle) {
  return page.evaluate((text) => {
    const root = document.querySelector('.canvas-md-viewer');
    if (!root) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf(text);
      if (idx >= 0) {
        const r = document.createRange();
        r.setStart(node, idx);
        r.setEnd(node, idx + text.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        return true;
      }
    }
    return false;
  }, needle);
}

test.describe('desktop · bind contract & entry reroute', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });

  test('Ask opens a bound temp session beside the document with header chip; existing session reused; flag off falls back to legacy dock', async ({ page }) => {
    const backend = await boot(page);
    await openDoc(page);
    await waitDocReady(page);

    // select part of the doc so the session binds a selection anchor
    expect(await selectDocText(page, 'hello world')).toBe(true);
    await page.waitForTimeout(150);
    await clickAsk(page);

    await expect.poll(() => backend.posts.length, { timeout: 12000 }).toBe(1);
    const body = backend.posts[0];
    expect(body.name).toBe('问 · guide.md');
    expect(body.sessionKind).toBe('temp');
    expect(body.boundTarget.type).toBe('doc');
    expect(body.boundTarget.ref).toBe(DOC_PATH);
    expect(body.boundTarget.name).toBe(DOC_NAME);
    expect(body.boundTarget.params).toEqual({ shortDocMaxChars: 8000, selectionWindowChars: 1000 });
    expect(body.boundTarget.anchor).toEqual({ kind: 'selection', text: 'hello world' });

    // desktop side-by-side: canvas stays open, chat switches to the bound session
    await expect.poll(() => activeSessionId(page)).toBe('bound-1');
    expect(await page.evaluate(() => document.body.classList.contains('canvas-open'))).toBe(true);
    expect(await page.evaluate(() => document.body.classList.contains('canvas-overlay'))).toBe(false);
    await expect(activeViewer(page)).toBeVisible();

    // header chip: doc name + selection range; context mode badge updates from boundTargetUpdated
    const chip = page.locator('.bound-doc-chip');
    await expect(chip).toHaveCount(1);
    await expect(chip).toBeVisible();
    await expect(chip).toContainText('guide.md');
    await expect(chip).toContainText('选区 11 字');
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-bound-chip.png') });

    backend.send({
      type: 'boundTargetUpdated',
      sessionId: 'bound-1',
      boundTarget: { ...body.boundTarget, params: { ...body.boundTarget.params, contextMode: 'full' } },
    });
    await expect(chip).toContainText('整篇上下文');
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-short-context.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: join(evidenceDir, 'desktop-dark-short-context.png') });
    await page.emulateMedia({ colorScheme: 'light' });

    backend.send({
      type: 'boundTargetUpdated',
      sessionId: 'bound-1',
      boundTarget: { ...body.boundTarget, params: { ...body.boundTarget.params, contextMode: 'structure' } },
    });
    await expect(chip).toContainText('结构+选区');
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-long-context.png') });

    // dark theme evidence for the chip
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(chip).toBeVisible();
    await page.screenshot({ path: join(evidenceDir, 'desktop-dark-bound-chip.png') });
    await page.emulateMedia({ colorScheme: 'light' });

    // clicking Ask again enters the existing session instead of creating a second one
    await selectDocText(page, 'alpha');
    await page.waitForTimeout(100);
    await clickAsk(page);
    await page.waitForTimeout(400);
    expect(backend.posts.length).toBe(1);
    const anchorFrame = backend.frames.filter((f) => f.type === 'boundAnchorUpdate');
    expect(anchorFrame.length).toBeGreaterThanOrEqual(1);
    expect(anchorFrame[anchorFrame.length - 1].anchor).toMatchObject({ kind: 'selection', text: 'alpha' });
    await expect(chip).toContainText('选区 5 字');

    // clicking the chip returns to the document with the selection anchor applied
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('workspace-open-item', {
        detail: { id: 'file:D:/docs/other.md', title: 'other.md', itemType: 'markdown', content: '# Other\nx\n', absPath: 'D:/docs/other.md', path: 'D:/docs/other.md', pinned: false },
      }));
    });
    await page.waitForTimeout(300);
    await page.locator('.bound-doc-chip-main').click();
    await page.waitForTimeout(600);
    await expect(page.locator('.canvas-tab.active')).toContainText('guide.md');
    await expect(activeViewer(page)).toContainText('hello world');
    await expect(page.locator('.canvas-tab-pane.active .nf-jump-flash')).toHaveCount(1);
  });

  test('flag off: Ask falls back to the legacy ask dock panel and creates no bound session', async ({ page }) => {
    const backend = await boot(page, { features: { bot: true, askBoundTemp: false } });
    await openDoc(page);
    await waitDocReady(page);
    await clickAsk(page);
    await page.waitForTimeout(600);
    expect(backend.posts.length).toBe(0);
    await expect(page.locator('.ask-fab.open')).toHaveCount(1);
    await expect(page.locator('.ask-dock:not(.closed)')).toHaveCount(1);
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-flag-off-legacy-panel.png') });
  });

  test('per-document history: chip dropdown and Ask secondary action list sessions and enter one', async ({ page }) => {
    const baseTarget = { type: 'doc', ref: DOC_PATH, device: null, name: DOC_NAME, anchor: null, params: { shortDocMaxChars: 8000, selectionWindowChars: 1000 } };
    const olderSession = {
      id: 'bound-older',
      name: '问 · guide.md',
      sessionKind: 'temp',
      boundTarget: baseTarget,
      createdAt: 1000,
      updatedAt: 1000,
      hasUnread: false,
    };
    const oldSession = {
      id: 'bound-old',
      name: '问 · guide.md',
      sessionKind: 'temp',
      boundTarget: baseTarget,
      createdAt: 1000,
      updatedAt: 2000,
      hasUnread: false,
    };
    const backend = await boot(page, {
      sessions: [olderSession, oldSession],
      historyReply: () => ([
        { sessionId: 'bound-old', name: '问 · guide.md', firstQuestion: '这份文档讲了什么？', turnCount: 4, updatedAt: 2000, createdAt: 1000, boundTarget: baseTarget },
        { sessionId: 'bound-older', name: '问 · guide.md', firstQuestion: '怎么改第二段？', turnCount: 1, updatedAt: 1000, createdAt: 1000, boundTarget: baseTarget },
      ]),
    });
    await openDoc(page);
    await waitDocReady(page);
    await clickAsk(page);
    // existing bound sessions are reused — no new session is created
    await expect.poll(() => activeSessionId(page), { timeout: 12000 }).toBe('bound-old');
    expect(backend.posts.length).toBe(0);
    await expect(page.locator('.bound-doc-chip')).toContainText('guide.md');

    // chip dropdown: asks the backend and renders authoritative rows
    await page.locator('.bound-doc-chip-more').click();
    await expect.poll(() => backend.historyFrames.length).toBeGreaterThanOrEqual(1);
    expect(backend.historyFrames[backend.historyFrames.length - 1]).toMatchObject({ type: 'boundDocHistory', ref: DOC_PATH, device: null });
    const history = page.locator('.bound-doc-history:not([hidden])');
    await expect(history).toBeVisible();
    await expect(history.locator('.bound-doc-history-row')).toHaveCount(2);
    await expect(history).toContainText('这份文档讲了什么？');
    await expect(history).toContainText('4 轮');
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-history-dropdown.png') });

    // clicking a row enters that bound session
    await history.locator('.bound-doc-history-row[data-session-id="bound-older"]').click();
    await expect.poll(() => activeSessionId(page)).toBe('bound-older');
    await expect(page.locator('.bound-doc-chip')).toContainText('guide.md');

    // Ask secondary action (contextmenu / long-press) opens the history popover
    const before = backend.historyFrames.length;
    await askFab(page).dispatchEvent('contextmenu', { clientX: 500, clientY: 420 });
    await expect(page.locator('.bound-doc-history-pop:not([hidden])')).toBeVisible();
    await expect.poll(() => backend.historyFrames.length).toBeGreaterThan(before);
    expect(backend.historyFrames[backend.historyFrames.length - 1]).toMatchObject({ type: 'boundDocHistory', ref: DOC_PATH });
    await expect(page.locator('.bound-doc-history-pop .bound-doc-history-row')).toHaveCount(2);
  });
});

test.describe('desktop narrow · overlay collapse', () => {
  test.use({ viewport: { width: 800, height: 820 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });

  test('narrow window: document overlay collapses when Ask opens the bound session, composer stays uncovered', async ({ page }) => {
    const backend = await boot(page);
    await openDoc(page);
    await waitDocReady(page);
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('canvas-overlay'))).toBe(true);
    await clickAsk(page);
    await expect.poll(() => backend.posts.length, { timeout: 12000 }).toBe(1);
    await expect.poll(() => activeSessionId(page)).toBe('bound-1');
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('canvas-overlay'))).toBe(false);
    expect(await page.evaluate(() => document.body.classList.contains('canvas-open'))).toBe(false);
    // panel closed to zero width / transparent — it no longer floats over #main
    await page.waitForTimeout(600);
    const geom = await page.evaluate(() => {
      const panel = document.getElementById('canvas-panel').getBoundingClientRect();
      const input = document.querySelector('#input-area textarea, #input-area input[type="text"], #input-area [contenteditable="true"]');
      const ir = input?.getBoundingClientRect();
      return {
        panelWidth: panel.width,
        panelOpacity: getComputedStyle(document.getElementById('canvas-panel')).opacity,
        inputVisible: !!ir && ir.width > 20 && ir.height > 10,
        overlapY: !!(ir && panel.height > 0 && panel.left < ir.right && panel.right > ir.left && panel.top < ir.bottom && panel.bottom > ir.top),
      };
    });
    expect(geom.panelWidth).toBeLessThanOrEqual(2);
    expect(geom.panelOpacity).toBe('0');
    expect(geom.inputVisible).toBe(true);
    expect(geom.overlapY).toBe(false);
  });
});

test.describe('mobile · one step in / one step out', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });

  test('Ask enters the bound chat page in one step and the header chip returns to the original canvas document', async ({ page }) => {
    const backend = await boot(page);
    await page.evaluate(async (item) => {
      window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: item }));
      const nav = await import('/js/mobile/navController.js');
      nav.dockTo('canvas');
    }, { id: `file:${DOC_PATH}`, title: DOC_NAME, itemType: 'markdown', content: DOC_BASE, absPath: DOC_PATH, path: DOC_PATH, pinned: false });
    await page.waitForTimeout(900);
    expect(await page.evaluate(() => window.__nfMobileNav?.top)).toBe('canvas');
    await expect(askFab(page)).toBeVisible();
    await clickAsk(page);

    await expect.poll(() => backend.posts.length, { timeout: 12000 }).toBe(1);
    await expect.poll(() => activeSessionId(page)).toBe('bound-1');
    await expect.poll(() => page.evaluate(() => window.__nfMobileNav?.top), { timeout: 8000 }).toBe('chat');

    // exactly one chip, mounted in the live mobile chat head, with doc name + range
    const chip = page.locator('.bound-doc-chip');
    await expect(chip).toHaveCount(1);
    await expect(chip).toBeVisible();
    await expect(chip).toContainText('guide.md');
    await expect(chip).toContainText('全文');
    expect(await page.evaluate(() => document.querySelector('.bound-doc-chip')?.parentElement?.classList.contains('g2-chat-head'))).toBe(true);
    const rect = await chip.boundingBox();
    expect(rect && rect.width > 40 && rect.height > 12).toBe(true);
    await page.screenshot({ path: join(evidenceDir, 'mobile-light-bound-chat.png') });

    // dark mobile evidence
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(chip).toBeVisible();
    await page.screenshot({ path: join(evidenceDir, 'mobile-dark-bound-chat.png') });
    await page.emulateMedia({ colorScheme: 'light' });

    // one step back to the original canvas document
    await page.locator('.bound-doc-chip-main').click();
    await expect.poll(() => page.evaluate(() => window.__nfMobileNav?.top), { timeout: 8000 }).toBe('canvas');
    await expect(activeViewer(page)).toContainText('hello world');
    await page.screenshot({ path: join(evidenceDir, 'mobile-light-back-to-doc.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(evidenceDir, 'mobile-dark-back-to-doc.png') });
    await page.emulateMedia({ colorScheme: 'light' });
    // another step into chat keeps the same bound session
    await page.waitForTimeout(400);
    await clickAsk(page);
    await page.waitForTimeout(400);
    expect(backend.posts.length).toBe(1);
    await expect.poll(() => page.evaluate(() => window.__nfMobileNav?.top), { timeout: 8000 }).toBe('chat');
  });

  // #5429（作者报障 2026-12-19 01:46「进不了文档的临时会话」）：消息页的「发起
  // 临时会话」先开了一枚 lazy pending-temp 假壳，再进 Canvas 点文档 Ask —— 修复前
  // createTempSession 的「当前已在假壳上 ⇒ 复用同一假壳」分支不看 boundTarget，把
  // 旧壳按「新对话」无 boundTarget 起成普通临时会话（文档绑定会话没建、也不进聊天）。
  test('pending lazy temp shell + document Ask must create the bound doc session, not start the plain shell', async ({ page }) => {
    const backend = await boot(page);
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });

    // 负控：先在消息页点「发起临时会话」得到 lazy 假壳；再点一次仍复用同一假壳、0 POST。
    const bubble = page.locator('.bot-fab-btn--bubble').first();
    await expect(bubble).toBeVisible({ timeout: 15000 });
    await bubble.click();
    const pendingId = await activeSessionId(page);
    expect(pendingId).toMatch(/^pending-temp-/);
    expect(backend.posts.length).toBe(0);
    // 回到消息页再点一次同一个「发起临时会话」：仍复用原假壳（负控，0 POST）。
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await expect(bubble).toBeVisible({ timeout: 8000 });
    await bubble.click();
    await page.waitForTimeout(200);
    expect(backend.posts.length).toBe(0);
    expect(await activeSessionId(page)).toBe(pendingId);

    // 修复面：保持 pending 假壳在场，打开文档并点文档 Ask ⇒ 必须新建带 boundTarget 的
    // 文档临时会话、切进 chat、头部 chip 在场；旧的未输入假壳不得被起成普通会话。
    await page.evaluate(async (item) => {
      window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: item }));
      const nav = await import('/js/mobile/navController.js');
      nav.dockTo('canvas');
    }, { id: `file:${DOC_PATH}`, title: DOC_NAME, itemType: 'markdown', content: DOC_BASE, absPath: DOC_PATH, path: DOC_PATH, pinned: false });
    await waitDocReady(page);
    await clickAsk(page);
    await expect.poll(() => backend.posts.length, { timeout: 12000 }).toBe(1);
    expect(backend.posts[0].boundTarget && backend.posts[0].boundTarget.type).toBe('doc');
    expect(backend.posts[0].boundTarget.ref).toBe(DOC_PATH);
    expect(backend.posts[0].name).toBe(`问 · ${DOC_NAME}`);
    await expect.poll(() => activeSessionId(page), { timeout: 8000 }).toBe('bound-1');
    await expect.poll(() => page.evaluate(() => window.__nfMobileNav?.top), { timeout: 8000 }).toBe('chat');
    await expect(page.locator('.bound-doc-chip')).toBeVisible();
    await expect(page.locator('.bound-doc-chip')).toContainText(DOC_NAME);
    expect(await page.evaluate(async () => {
      const s = (await import('/js/state.js')).default;
      return (s.sessions || []).some((x) => x && String(x.id).startsWith('pending-temp-'));
    })).toBe(false);
  });
});

test.describe('diff edit inline review', () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });

  async function setupBound(page, opts = {}) {
    const backend = await boot(page, opts);
    await openDoc(page);
    await waitDocReady(page);
    await clickAsk(page);
    await expect.poll(() => backend.posts.length, { timeout: 12000 }).toBe(1);
    await expect.poll(() => activeSessionId(page)).toBe('bound-1');
    await expect(page.locator('.bound-doc-chip')).toBeVisible();
    return backend;
  }

  test('pending diff mounts inline in the document pane; per-block accept refreshes the doc; per-block reject drops the last block', async ({ page }) => {
    const backend = await setupBound(page, { review: makeReview('bound-1') });
    backend.send({ type: 'diffEditPending', ...backend.review });
    const host = page.locator('#nf-de-review-bound-1');
    await expect(host).toHaveCount(1);
    await expect(host).toBeVisible();
    // 共享差异组件单源（js/diffView mountDiff）+ 编辑器形态外壳：铺满 pane、无卡片外距/圆角，
    // 行号/等宽字体/增删 token 底色来自共享 diff 设计（不是第二套实现）
    await expect(host.locator('.nf-dv[data-mode="review"]')).toHaveCount(1);
    await expect(host.locator('.cm-editor')).toBeVisible();
    await expect(host.locator('.cm-lineNumbers')).toHaveCount(1);
    await expect(host.locator('.nf-dv-chunkbtn-accept')).toHaveCount(2);
    await expect(host.locator('.nf-dv-chunkbtn-reject')).toHaveCount(2);
    await expect(host).toContainText('hello world');
    await expect(host).toContainText('HELLO WORLD');
    // 自造第二套 diff 行/块类必须 0 命中（scripts/check-diff-design-single-source.mjs 运行时镜像）
    await expect(page.locator('.nf-de-line, .nf-de-lines, .nf-de-block, .nf-de-btn')).toHaveCount(0);
    const shell = await page.evaluate(() => {
      const root = document.getElementById('nf-de-review-bound-1');
      const pane = root?.closest('.canvas-tab-pane');
      const dv = root?.querySelector('.nf-dv');
      const cm = root?.querySelector('.cm-editor');
      const content = root?.querySelector('.cm-content');
      const delRow = root?.querySelector('.cm-deletedChunk');
      const addRow = root?.querySelector('.cm-changedLine');
      const cs = (el) => (el ? getComputedStyle(el) : null);
      const token = (name, prop) => {
        const probe = document.createElement('div');
        if (prop === 'bg') probe.style.backgroundColor = `var(${name})`;
        else probe.style.color = `var(${name})`;
        document.body.appendChild(probe);
        const v = prop === 'bg' ? getComputedStyle(probe).backgroundColor : getComputedStyle(probe).color;
        probe.remove();
        return v;
      };
      const hr = root?.getBoundingClientRect();
      const pr = pane?.getBoundingClientRect();
      const chunkBtn = root?.querySelector('.nf-dv-chunkbtn-accept');
      const chunkIcon = chunkBtn?.querySelector('svg');
      const cbr = chunkBtn?.getBoundingClientRect();
      const cir = chunkIcon?.getBoundingClientRect();
      return {
        inPane: !!pane,
        fillW: !!hr && !!pr && Math.abs(hr.width - pr.width) <= 2,
        fillH: !!hr && !!pr && Math.abs(hr.height - pr.height) <= 2,
        hostMarginTop: cs(root)?.marginTop,
        hostMarginLeft: cs(root)?.marginLeft,
        hostBg: cs(root)?.backgroundColor,
        tokenBg: token('--nf-dv-bg', 'bg'),
        dvRadius: cs(dv)?.borderRadius,
        dvBorderWidth: cs(dv)?.borderTopWidth,
        editorFont: cs(content)?.fontFamily || cs(cm)?.fontFamily,
        gutterBg: cs(root?.querySelector('.cm-gutters'))?.backgroundColor,
        tokenGutterBg: token('--nf-dv-gutter-bg', 'bg'),
        delBg: cs(delRow)?.backgroundColor,
        tokenDelBg: token('--nf-dv-del-bg', 'bg'),
        addBg: cs(addRow)?.backgroundColor,
        tokenAddBg: token('--nf-dv-add-bg', 'bg'),
        // 逐块 ✓/✕ 紧凑档（作者 2026-12-16 16:30 反馈：按钮太大 → 桌面 28 / 图标 14）
        chunkBtnW: cbr?.width,
        chunkBtnH: cbr?.height,
        chunkIconW: cir?.width,
        chunkIconH: cir?.height,
        chunkBtnRadius: cs(chunkBtn)?.borderRadius,
        chunkBtnSizeToken: cs(chunkBtn)?.getPropertyValue('--nf-dv-chunkbtn-size').trim(),
        chunkBtnIconToken: cs(chunkBtn)?.getPropertyValue('--nf-dv-chunkbtn-icon').trim(),
      };
    });
    expect(shell.inPane).toBe(true);
    expect(shell.fillW).toBe(true);
    expect(shell.fillH).toBe(true);
    expect(shell.hostMarginTop).toBe('0px');
    expect(shell.hostMarginLeft).toBe('0px');
    expect(shell.hostBg).toBe(shell.tokenBg);
    expect(shell.dvRadius).toBe('0px');
    expect(shell.dvBorderWidth).toBe('0px');
    expect(shell.editorFont).toContain('monospace');
    expect(shell.gutterBg).toBe(shell.tokenGutterBg);
    expect(shell.delBg).toBe(shell.tokenDelBg);
    expect(shell.addBg).toBe(shell.tokenAddBg);
    expect(shell.chunkBtnSizeToken).toBe('28px');
    expect(shell.chunkBtnIconToken).toBe('14px');
    expect(shell.chunkBtnW).toBeGreaterThanOrEqual(27.5);
    expect(shell.chunkBtnW).toBeLessThanOrEqual(28.5);
    expect(shell.chunkBtnH).toBeGreaterThanOrEqual(27.5);
    expect(shell.chunkBtnH).toBeLessThanOrEqual(28.5);
    expect(shell.chunkIconW).toBeGreaterThanOrEqual(13.5);
    expect(shell.chunkIconW).toBeLessThanOrEqual(14.5);
    expect(shell.chunkIconH).toBeGreaterThanOrEqual(13.5);
    expect(shell.chunkIconH).toBeLessThanOrEqual(14.5);
    expect(shell.chunkBtnRadius).toBe('999px');
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-diff-pending.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: join(evidenceDir, 'desktop-dark-diff-pending.png') });
    await page.emulateMedia({ colorScheme: 'light' });

    // per-block accept b0 (first chunk = first block in document order)
    await host.locator('.nf-dv-chunkbtn-accept').first().click();
    await expect.poll(() => backend.frames.filter((f) => f.type === 'diffEditAccept' && f.blockId === 'b0').length).toBe(1);
    await expect.poll(() => backend.docContent).toContain('HELLO WORLD');
    // remaining block b1 still pending (same shared component), doc view refreshed with accepted text
    await expect(host.locator('.nf-dv-chunkbtn-accept')).toHaveCount(1);
    await expect(host).toContainText('- beta');
    await expect(host).toContainText('- BETA');
    await expect.poll(async () => activeViewer(page).textContent()).toContain('HELLO WORLD');
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-diff-after-accept.png') });

    // per-block reject b1
    await host.locator('.nf-dv-chunkbtn-reject').click();
    await expect.poll(() => backend.frames.filter((f) => f.type === 'diffEditReject' && f.blockId === 'b1').length).toBe(1);
    await expect(page.locator('.nf-de-review')).toHaveCount(0);
    expect(backend.docContent).toContain('HELLO WORLD');
    expect(backend.docContent).toContain('- beta');
    expect(backend.docContent).not.toContain('- BETA');
    await expect.poll(async () => activeViewer(page).textContent()).toContain('beta');
    await expect(activeViewer(page)).not.toContainText('BETA');
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-diff-after-reject.png') });
  });

  test('accept all / reject all and external modification error', async ({ page }) => {
    const backend = await setupBound(page, { review: makeReview('bound-1') });
    backend.send({ type: 'diffEditPending', ...backend.review });
    const host = page.locator('#nf-de-review-bound-1');
    await expect(host.locator('.nf-dv-chunkbtn-accept')).toHaveCount(2);
    // 全量动作钮 = 共享组件 shell.js allActionButtons 单源（.nf-dv-allbar 画面级胶囊组）
    await expect(page.locator('.nf-dv-allbar .nf-dv-actionbtn[data-scope="all"]')).toHaveCount(2);

    // reject all (no blockId): document unchanged, review closes
    await page.locator('.nf-dv-allbar .nf-dv-actionbtn[data-chunk-action="reject"][data-scope="all"]').click();
    await expect.poll(() => backend.frames.filter((f) => f.type === 'diffEditReject' && !f.blockId).length).toBe(1);
    await expect(page.locator('.nf-de-review')).toHaveCount(0);
    expect(backend.docContent).toBe(DOC_BASE);

    // accept all: both blocks written
    backend.review = makeReview('bound-1', 'rev-2');
    backend.send({ type: 'diffEditPending', ...backend.review });
    await expect(page.locator('#nf-de-review-bound-1 .nf-dv-chunkbtn-accept')).toHaveCount(2);
    await page.locator('.nf-dv-allbar .nf-dv-actionbtn[data-chunk-action="accept"][data-scope="all"]').click();
    await expect.poll(() => backend.frames.filter((f) => f.type === 'diffEditAccept' && !f.blockId).length).toBe(1);
    await expect(page.locator('.nf-de-review')).toHaveCount(0);
    expect(backend.docContent).toContain('HELLO WORLD');
    expect(backend.docContent).toContain('- BETA');
    await expect.poll(async () => activeViewer(page).textContent()).toContain('HELLO WORLD');

    // external modification: backend refuses with a regenerate prompt, review stays pending
    backend.review = makeReview('bound-1', 'rev-3');
    backend.externalOnce = true;
    backend.send({ type: 'diffEditPending', ...backend.review });
    await expect(page.locator('#nf-de-review-bound-1 .nf-dv-chunkbtn-accept')).toHaveCount(2);
    await page.locator('#nf-de-review-bound-1 .nf-dv-chunkbtn-accept').first().click();
    await expect(page.locator('.nf-de-error')).toBeVisible();
    await expect(page.locator('.nf-de-error')).toContainText('外部修改');
    await expect(page.locator('#nf-de-review-bound-1 .nf-dv-chunkbtn-accept')).toHaveCount(2);
    await page.screenshot({ path: join(evidenceDir, 'desktop-light-diff-external-error.png') });
  });
});
