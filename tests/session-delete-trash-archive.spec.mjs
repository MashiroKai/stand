// session-delete-trash-archive.spec.mjs — #5140: soft-deleted conversations in the
// archive panel's "Recently deleted" section + restore + delete flows.
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { resolve, extname, normalize } from 'node:path';
import { loadPlaywright, launchBrowser, settle } from '../scripts/lib/visual-harness.mjs';

let checks = 0;
function ok(name, cond, detail = '') {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
    throw new Error(name);
  }
  checks++;
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

const WEB_ROOT = process.env.WEB_ROOT_OVERRIDE
  ? resolve(process.env.WEB_ROOT_OVERRIDE)
  : resolve(process.cwd(), 'src/main/resources/web');
const EVIDENCE_DIR = process.env.EVIDENCE_DIR
  ? resolve(process.env.EVIDENCE_DIR)
  : resolve(process.cwd(), '../..', 'tmp/conv-delete-archive-ttl-20261217/evidence');
mkdirSync(EVIDENCE_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const BOT_PATTERN = ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'];

function createTestServer() {
  const now = Date.now();
  const calls = { delete: [], restore: [], clearHistory: [] };
  const activeSessions = [
    { id: 'main-1', name: 'Nebula', agentName: 'Nebula', updatedAt: now - 500000 },
    {
      id: 'bot-sess-b1',
      botId: 'b1',
      name: 'Spider',
      sessionKind: 'bot',
      lastPreview: '三路刚回执，结果同步给你',
      lastMessageAt: now - 3600000,
      updatedAt: now - 3600000,
      archived: true,
      archivedAt: now - 1800000,
    },
    {
      id: 'temp-1',
      name: '可用工具介绍',
      sessionKind: 'temp',
      lastPreview: '临时会话预览',
      lastMessageAt: now - 7200000,
      updatedAt: now - 7200000,
    },
  ];
  const deletedSessions = [
    {
      id: 'del-temp-1',
      name: '旧临时会话',
      sessionKind: 'temp',
      deletedAt: now - 24 * 60 * 60 * 1000,
      updatedAt: now - 3 * 24 * 60 * 60 * 1000,
      createdAt: now - 10 * 24 * 60 * 60 * 1000,
    },
    {
      id: 'del-bot-1',
      name: '旧 Bot 会话',
      sessionKind: 'bot',
      deletedAt: now - TTL_MS + 5 * 60 * 60 * 1000 + 60000,
      updatedAt: now - 9 * 24 * 60 * 60 * 1000,
      createdAt: now - 12 * 24 * 60 * 60 * 1000,
    },
  ];
  const bots = [
    {
      id: 'b1',
      name: 'Spider',
      avatar: { color: '#ef4444', pattern: BOT_PATTERN },
      intro: '多节点调度与巡检助手',
      plugins: [],
      modelRef: null,
      sessionId: 'bot-sess-b1',
      createdAt: now - 20 * 24 * 60 * 60 * 1000,
      updatedAt: now - 20 * 24 * 60 * 60 * 1000,
    },
  ];

  const jsonRes = (res, status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  const readJson = (req) => new Promise((resolveBody) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { resolveBody({}); }
    });
  });

  const server = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const path = u.pathname;
    if (path === '/__calls') return jsonRes(res, 200, calls);

    if (path === '/api/neblink/status') {
      return jsonRes(res, 200, { loggedIn: true, userId: 'self-1', relay: { available: true }, device: { id: 'self-1', name: '本机', platform: 'windows' }, peers: [] });
    }
    if (path === '/api/friends') return jsonRes(res, 200, { friends: [], incoming: [], outgoing: [] });
    if (path === '/api/conversations') return jsonRes(res, 200, []);
    if (path === '/api/groups') return jsonRes(res, 200, []);
    if (path === '/api/devices') return jsonRes(res, 200, { devices: [] });
    if (path === '/api/sessions' && req.method === 'GET') {
      return jsonRes(res, 200, { sessions: activeSessions, activeId: 'main-1' });
    }
    if (path === '/api/sessions/deleted' && req.method === 'GET') {
      return jsonRes(res, 200, { sessions: deletedSessions, ttlMs: TTL_MS, ttlDays: 7 });
    }
    const restoreMatch = path.match(/^\/api\/sessions\/([^/]+)\/restore$/);
    if (restoreMatch && req.method === 'POST') {
      const sid = decodeURIComponent(restoreMatch[1]);
      calls.restore.push(sid);
      const idx = deletedSessions.findIndex((s) => s.id === sid);
      if (idx < 0) return jsonRes(res, 404, { error: 'not found' });
      const [meta] = deletedSessions.splice(idx, 1);
      const restored = {
        ...meta,
        deletedAt: undefined,
        lastPreview: '已恢复的会话预览',
        lastMessageAt: Date.now(),
      };
      activeSessions.push(restored);
      return jsonRes(res, 200, { ok: true, sessionId: sid, restored: true, session: restored });
    }
    const deleteMatch = path.match(/^\/api\/sessions\/([^/]+)$/);
    if (deleteMatch && req.method === 'DELETE') {
      const sid = decodeURIComponent(deleteMatch[1]);
      calls.delete.push({ sid, url: req.url });
      const idx = activeSessions.findIndex((s) => s.id === sid);
      if (idx < 0) return jsonRes(res, 200, { deleted: true, softDeleted: false });
      const [meta] = activeSessions.splice(idx, 1);
      const deletedAt = Date.now();
      deletedSessions.unshift({ ...meta, archived: undefined, archivedAt: undefined, deletedAt });
      return jsonRes(res, 200, { deleted: true, softDeleted: true, deletedAt, ttlMs: TTL_MS });
    }
    const clearMatch = path.match(/^\/api\/bots\/([^/]+)\/clear-history$/);
    if (clearMatch && req.method === 'POST') {
      calls.clearHistory.push(decodeURIComponent(clearMatch[1]));
      return jsonRes(res, 200, { ok: true });
    }
    if (path === '/api/bots') return jsonRes(res, 200, { bots });
    const botProfileMatch = path.match(/^\/api\/bots\/([^/]+)$/);
    if (botProfileMatch) {
      const b = bots.find((x) => x.id === decodeURIComponent(botProfileMatch[1]));
      return jsonRes(res, 200, { bot: b || bots[0], soul: '你是 Spider。' });
    }
    if (path === '/api/models') return jsonRes(res, 200, { models: [] });
    if (path === '/api/projects') return jsonRes(res, 200, { projects: [] });
    if (path === '/api/plugins') return jsonRes(res, 200, { plugins: [] });
    if (path === '/api/profile/sync-status') return jsonRes(res, 200, { status: {} });
    if (path.startsWith('/api/')) {
      await readJson(req).catch(() => {});
      return jsonRes(res, 200, { ok: true });
    }

    const rel = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
    const filePath = normalize(resolve(WEB_ROOT, rel));
    if (!filePath.startsWith(WEB_ROOT) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(readFileSync(filePath));
  });

  return { server, calls };
}

function buildWsInitScript() {
  return () => {
    window.__E2E_AUTH_USER = 'e2e-trash-user';
    const now = Date.now();
    const SESSIONS = [
      { id: 'main-1', name: 'Nebula', agentName: 'Nebula', updatedAt: now - 500000 },
      {
        id: 'bot-sess-b1', botId: 'b1', name: 'Spider', sessionKind: 'bot',
        lastPreview: '三路刚回执，结果同步给你', lastMessageAt: now - 3600000, updatedAt: now - 3600000,
        archived: true, archivedAt: now - 1800000,
      },
      {
        id: 'temp-1', name: '可用工具介绍', sessionKind: 'temp',
        lastPreview: '临时会话预览', lastMessageAt: now - 7200000, updatedAt: now - 7200000,
      },
    ];
    class MockWS {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      constructor(url) {
        this.url = url;
        this.readyState = 0;
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.({ type: 'open' });
          this._emit({ type: 'serverConfig', version: '2026.12.17-e2e', deviceId: 'dev-e2e' });
          this._emit({
            type: 'configData',
            config: { llm: { providers: {} }, features: { friends: true, bot: true } },
          });
          this._emit({ type: 'sessionList', sessions: SESSIONS, activeId: 'main-1', folders: [] });
        }, 15);
      }
      _emit(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); }
      send(raw) {
        let msg = {};
        try { msg = JSON.parse(raw); } catch { return; }
        if (msg.type === 'getHistory') {
          this._emit({
            type: 'historyPage', sessionId: msg.sessionId,
            messages: [{ role: 'assistant', content: `欢迎来到 ${msg.sessionId}`, timestamp: now }],
            offset: 0, total: 1,
          });
        } else if (msg.type === 'listAgents') {
          this._emit({ type: 'agentList', agents: [{ name: 'Nebula' }] });
        }
      }
      close() { this.readyState = 3; }
    }
    window.WebSocket = MockWS;
  };
}

async function measureArchiveHeader(page) {
  return page.evaluate(() => {
    const header = document.querySelector('.fm-archive-header');
    const capsule = header?.querySelector('.mobile-panel-capsule');
    const back = header?.querySelector('.mobile-back-btn');
    if (!header || !capsule || !back) return null;
    const cs = getComputedStyle(capsule);
    const capR = capsule.getBoundingClientRect();
    const backR = back.getBoundingClientRect();
    const panelR = document.getElementById('panel-messages').getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(capsule);
    const lineRects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    return {
      text: (capsule.textContent || '').trim(),
      panel: { x: +panelR.x.toFixed(1), w: +panelR.width.toFixed(1) },
      cap: { x: +capR.x.toFixed(1), right: +capR.right.toFixed(1), w: +capR.width.toFixed(1), h: +capR.height.toFixed(1) },
      back: { x: +backR.x.toFixed(1), right: +backR.right.toFixed(1), w: +backR.width.toFixed(1), h: +backR.height.toFixed(1) },
      fontSize: cs.fontSize,
      whiteSpace: cs.whiteSpace,
      overflow: cs.overflow,
      textOverflow: cs.textOverflow,
      scrollW: capsule.scrollWidth,
      clientW: capsule.clientWidth,
      scrollH: capsule.scrollHeight,
      clientH: capsule.clientHeight,
      lineRects: lineRects.length,
    };
  });
}

async function assertArchiveHeaderStandard(page, label) {
  const m = await measureArchiveHeader(page);
  const detail = JSON.stringify(m);
  ok(`${label}: archive title renders on a single line`,
    Boolean(m) && m.whiteSpace === 'nowrap' && m.lineRects === 1 && m.scrollH <= m.clientH + 1, detail);
  ok(`${label}: archive title is fully visible (no truncation)`,
    Boolean(m) && m.scrollW <= m.clientW + 1, detail);
  ok(`${label}: capsule clears back button and stays inside panel`,
    Boolean(m) && m.back.right < m.cap.x && m.cap.x >= m.panel.x && m.cap.right <= m.panel.x + m.panel.w, detail);
  return m;
}

async function measureRestoreButton(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('.fm-deleted-row .fm-deleted-restore');
    const row = btn?.closest('.fm-deleted-row');
    if (!btn || !row) return null;
    const cs = getComputedStyle(btn);
    const br = btn.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    const meta = row.querySelector('.fm-row-meta')?.getBoundingClientRect() || null;
    // Reference = canonical UI Kit secondary button in the same a11y tree/theme.
    const probe = document.createElement('button');
    probe.type = 'button';
    probe.className = 'ui-btn ui-btn-secondary';
    probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden';
    document.body.appendChild(probe);
    const pcs = getComputedStyle(probe);
    const canonical = {
      borderRadius: pcs.borderRadius,
      padding: pcs.padding,
      fontSize: pcs.fontSize,
      minHeight: pcs.minHeight,
      display: pcs.display,
      boxShadow: pcs.boxShadow,
    };
    probe.remove();
    return {
      className: btn.className,
      type: btn.type,
      text: (btn.textContent || '').trim(),
      rect: { x: +br.x.toFixed(1), y: +br.y.toFixed(1), right: +br.right.toFixed(1), w: +br.width.toFixed(1), h: +br.height.toFixed(1) },
      row: { x: +rr.x.toFixed(1), right: +rr.right.toFixed(1), scrollW: row.scrollWidth, clientW: row.clientWidth },
      metaRight: meta ? +meta.right.toFixed(1) : null,
      borderRadius: cs.borderRadius,
      padding: cs.padding,
      fontSize: cs.fontSize,
      minHeight: cs.minHeight,
      display: cs.display,
      boxShadow: cs.boxShadow,
      canonical,
    };
  });
}

async function assertRestoreButtonStandard(page, label) {
  const m = await measureRestoreButton(page);
  const detail = JSON.stringify(m);
  const classes = new Set(String(m?.className || '').split(/\s+/).filter(Boolean));
  ok(`${label}: restore button uses UI Kit secondary button classes`,
    Boolean(m) && classes.has('ui-btn') && classes.has('ui-btn-secondary') && !classes.has('glass-control'), detail);
  ok(`${label}: restore button matches standard secondary geometry/tokens`,
    Boolean(m)
      && m.borderRadius === m.canonical.borderRadius
      && m.padding === m.canonical.padding
      && m.fontSize === m.canonical.fontSize
      && m.minHeight === m.canonical.minHeight
      && m.display === m.canonical.display
      && m.boxShadow === m.canonical.boxShadow
      && m.rect.h + 0.5 >= parseFloat(m.minHeight)
      && parseFloat(m.borderRadius) >= 999 - 0.5,
    detail);
  ok(`${label}: restore button stays inside the deleted row without overflow`,
    Boolean(m)
      && m.row.scrollW <= m.row.clientW + 1
      && m.rect.right <= m.row.right + 0.5
      && m.rect.x >= m.row.x - 0.5
      && m.metaRight !== null && m.metaRight <= m.rect.x + 0.5,
    detail);
  return m;
}

async function assertRestoreButtonSurvivesLongTitle(page, label) {
  const m = await page.evaluate(() => {
    const row = document.querySelector('.fm-deleted-row');
    const name = row?.querySelector('.fm-row-name');
    const btn = row?.querySelector('.fm-deleted-restore');
    const meta = row?.querySelector('.fm-row-meta');
    if (!row || !name || !btn || !meta) return null;
    const prev = name.textContent;
    name.textContent = '这是一个很长的已删除会话标题'.repeat(6) + '_https://example.com/a/very/long/path/without/spaces';
    const rr = row.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const mr = meta.getBoundingClientRect();
    const out = {
      rowScrollW: row.scrollWidth,
      rowClientW: row.clientWidth,
      btnRight: +br.right.toFixed(1),
      rowRight: +rr.right.toFixed(1),
      btnLeft: +br.left.toFixed(1),
      metaRight: +mr.right.toFixed(1),
    };
    name.textContent = prev;
    return out;
  });
  ok(`${label}: long deleted title does not overflow the row or push the restore button out`,
    Boolean(m)
      && m.rowScrollW <= m.rowClientW + 1
      && m.btnRight <= m.rowRight + 0.5
      && m.metaRight <= m.btnLeft + 0.5,
    JSON.stringify(m));
  return m;
}

async function openArchiveView(page, { mobile = false } = {}) {
  if (mobile) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 10000 });
    await page.locator('[data-dock="messages"]').first().click();
    await page.locator('.mobile-page[data-page="messages"]').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('.mobile-page[data-page="messages"] .fm-conv-row, .mobile-page[data-page="messages"] .bot-conv-row')
      .first().waitFor({ state: 'visible', timeout: 8000 });
    await settle(page, 500);
    await page.locator('.mobile-page[data-page="messages"] [data-bot-fab="messages-archive"] button').first().click();
  } else {
    await page.locator('#messages-btn').click();
    await page.locator('#fm-conversations .fm-conv-row').first().waitFor({ state: 'visible', timeout: 8000 });
    await settle(page, 500);
    await page.locator('[data-bot-fab="messages-archive"] button').click();
  }
  await page.locator('.fm-deleted-section').waitFor({ state: 'visible', timeout: 8000 });
  await settle(page, 600);
}

async function main() {
  const { server, calls } = createTestServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/`;
  console.log(`Ephemeral server listening on ${baseUrl}`);

  const loaded = loadPlaywright();
  const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
  try {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      colorScheme: 'dark',
    });
    await ctx.addInitScript(buildWsInitScript());
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[pageerror]', e.message));
    page.on('console', (m) => { if (m.type() === 'error') console.error('[console.error]', m.text()); });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('#messages-btn').click();
    await page.locator('#fm-conversations .fm-conv-row').first().waitFor({ state: 'visible', timeout: 8000 });
    await settle(page, 500);

    ok('normal list shows temp-1 and not archived bot', await page.locator('#fm-conversations .fm-conv-row[data-session-id="temp-1"]').count() === 1
      && await page.locator('#fm-conversations .fm-conv-row[data-session-id="bot-sess-b1"]').count() === 0);

    // Open archive panel via the archive FAB
    await page.locator('[data-bot-fab="messages-archive"] button').click();
    await page.locator('.fm-deleted-section').waitFor({ state: 'visible', timeout: 5000 });
    await settle(page, 600);

    // #5173: archive panel header must follow the panel standard — single-line
    // title capsule, no squeezing/wrapping and no clipping, clear of the back button.
    const archiveHeader = await assertArchiveHeaderStandard(page, 'desktop archive header');
    ok('archive header shows the full 已归档会话 title', archiveHeader?.text === '已归档会话', JSON.stringify(archiveHeader));

    const headerText = (await page.locator('.fm-deleted-header').textContent() || '').trim();
    ok('deleted section header is 已删除', headerText === '已删除', headerText);

    const archiveRows = await page.locator('#fm-conversations .fm-conv-row[data-archived="1"]').count();
    ok('archive view still lists the archived session', archiveRows === 1, `count=${archiveRows}`);

    const deletedRows = await page.locator('#fm-conversations .fm-deleted-row').evaluateAll((els) =>
      els.map((el) => ({
        id: el.dataset.sessionId,
        name: el.querySelector('.fm-row-name')?.textContent?.trim() || '',
        sub: el.querySelector('.fm-row-sub')?.textContent?.trim() || '',
        btn: el.querySelector('.fm-deleted-restore')?.textContent?.trim() || '',
      }))
    );
    ok('deleted section lists both deleted sessions', deletedRows.length === 2
      && deletedRows.some((r) => r.id === 'del-temp-1' && r.name === '旧临时会话')
      && deletedRows.some((r) => r.id === 'del-bot-1' && r.name === '旧 Bot 会话'), JSON.stringify(deletedRows));
    const tempRow = deletedRows.find((r) => r.id === 'del-temp-1');
    const botRow = deletedRows.find((r) => r.id === 'del-bot-1');
    ok('deleted row shows days remaining', /^剩余 \d+ 天$/.test(tempRow.sub), tempRow.sub);
    ok('deleted row shows hours remaining near expiry', /^剩余 \d+ 小时$/.test(botRow.sub), botRow.sub);
    ok('deleted row has restore button 恢复', deletedRows.every((r) => r.btn === '恢复'), JSON.stringify(deletedRows.map((r) => r.btn)));

    const orderOk = await page.evaluate(() => {
      const box = document.getElementById('fm-conversations');
      const archived = box.querySelector('.fm-conv-row[data-archived="1"]');
      const section = box.querySelector('.fm-deleted-section');
      const last = box.lastElementChild;
      return Boolean(archived && section && last === section
        && (archived.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    ok('deleted section sits at the bottom below archived rows', orderOk);

    // #5189: restore button must reuse the standard UI Kit secondary button
    // (class / geometry / tokens), not a bespoke glass-control box button.
    await assertRestoreButtonStandard(page, 'desktop restore button');
    await assertRestoreButtonSurvivesLongTitle(page, 'desktop restore button');
    await page.screenshot({ path: resolve(EVIDENCE_DIR, 'after.png') });

    // Restore del-temp-1
    await page.locator('.fm-deleted-row[data-session-id="del-temp-1"] .fm-deleted-restore').click();
    await page.waitForFunction(() => !document.querySelector('.fm-deleted-row[data-session-id="del-temp-1"]'), null, { timeout: 5000 });
    await settle(page, 400);
    ok('restore POST hit the API', calls.restore.includes('del-temp-1'), JSON.stringify(calls.restore));
    const deletedAfterRestore = await page.locator('#fm-conversations .fm-deleted-row').count();
    ok('restored session leaves the deleted section', deletedAfterRestore === 1, `count=${deletedAfterRestore}`);

    // Back to normal list: restored session appears
    await page.locator('.fm-archive-back-btn').click();
    await settle(page, 500);
    const restoredVisible = await page.locator('#fm-conversations .fm-conv-row[data-session-id="del-temp-1"]').count();
    ok('restored session is back in the normal list', restoredVisible === 1, `count=${restoredVisible}`);

    // Soft-delete the restored temp session via context menu
    await page.locator('#fm-conversations .fm-conv-row[data-session-id="del-temp-1"]').click({ button: 'right' });
    await page.locator('.fm-context-menu button', { hasText: '删除' }).click();
    await page.locator('.conv-delete-confirm-title').waitFor({ state: 'visible' });
    const tempConfirmDesc = (await page.locator('.conv-delete-confirm-desc').textContent() || '').trim();
    ok('temp delete confirm copy mentions 7-day restore', tempConfirmDesc.includes('7 天内可恢复'), tempConfirmDesc);
    await page.screenshot({ path: resolve(EVIDENCE_DIR, 'after-confirm.png') });
    await page.locator('.conv-delete-confirm-btn-danger').click();
    await page.waitForFunction(() => !document.querySelector('#fm-conversations .fm-conv-row[data-session-id="del-temp-1"]'), null, { timeout: 5000 });
    await settle(page, 400);
    ok('soft-delete used DELETE /api/sessions/:id', calls.delete.some((c) => c.sid === 'del-temp-1' && !c.url.includes('permanent')), JSON.stringify(calls.delete));
    ok('soft-delete never called clear-history', calls.clearHistory.length === 0, JSON.stringify(calls.clearHistory));

    // Delete the archived bot session from the archive panel
    await page.locator('[data-bot-fab="messages-archive"] button').click();
    await page.locator('#fm-conversations .fm-conv-row[data-session-id="bot-sess-b1"]').waitFor({ state: 'visible', timeout: 5000 });
    await settle(page, 400);
    await page.locator('#fm-conversations .fm-conv-row[data-session-id="bot-sess-b1"]').click({ button: 'right' });
    await page.locator('.fm-context-menu button', { hasText: '删除' }).click();
    await page.locator('.conv-delete-confirm-desc').waitFor({ state: 'visible' });
    const botConfirmDesc = (await page.locator('.conv-delete-confirm-desc').textContent() || '').trim();
    ok('bot delete confirm copy mentions 7-day restore', botConfirmDesc.includes('7 天内可恢复'), botConfirmDesc);
    await page.locator('.conv-delete-confirm-btn-danger').click();
    await page.waitForFunction(() => Boolean(document.querySelector('.fm-deleted-row[data-session-id="bot-sess-b1"]')), null, { timeout: 5000 });
    await settle(page, 300);
    ok('bot delete used DELETE /api/sessions/:id (not clear-history)',
      calls.delete.some((c) => c.sid === 'bot-sess-b1') && calls.clearHistory.length === 0,
      JSON.stringify({ delete: calls.delete, clearHistory: calls.clearHistory }));

    // English locale
    await page.evaluate(async () => {
      const m = await import('/js/i18n.js');
      m.setLocale('en');
    });
    await page.locator('.fm-archive-back-btn').click();
    await settle(page, 300);
    await page.locator('[data-bot-fab="messages-archive"] button').click();
    await page.locator('.fm-deleted-section').waitFor({ state: 'visible', timeout: 5000 });
    await settle(page, 600);
    const enHeader = (await page.locator('.fm-deleted-header').textContent() || '').trim();
    const enSub = (await page.locator('.fm-deleted-row .fm-row-sub').first().textContent() || '').trim();
    const enBtn = (await page.locator('.fm-deleted-restore').first().textContent() || '').trim();
    ok('English locale renders Recently Deleted section', enHeader === 'Recently Deleted' && /^\d+ (days|hours) left$/.test(enSub) && enBtn === 'Restore',
      JSON.stringify({ enHeader, enSub, enBtn }));
    await page.screenshot({ path: resolve(EVIDENCE_DIR, 'after-en.png') });

    await ctx.close();

    // #5189: mobile (390px) restore button must match the same standard button
    // geometry and stay inside the deleted row (mobile layer + light theme).
    const mctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
      colorScheme: 'light',
      isMobile: true,
      hasTouch: true,
    });
    await mctx.addInitScript(buildWsInitScript());
    const mpage = await mctx.newPage();
    mpage.on('pageerror', (e) => console.error('[mobile pageerror]', e.message));
    await mpage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await openArchiveView(mpage, { mobile: true });
    await assertRestoreButtonStandard(mpage, 'mobile restore button');
    await assertRestoreButtonSurvivesLongTitle(mpage, 'mobile restore button');
    await mpage.screenshot({ path: resolve(EVIDENCE_DIR, 'after-mobile.png') });
    await mctx.close();

    console.log(`ALL CHECKS PASSED (${checks} assertions)`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
