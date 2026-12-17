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
  // #5260: knobs for the deleted-list loading / failure states.
  let deletedFail = false;
  let deletedDelayMs = 0;
  const controls = {
    setDeletedFail(v) { deletedFail = Boolean(v); },
    setDeletedDelay(v) { deletedDelayMs = Number(v) || 0; },
  };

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
      if (deletedDelayMs > 0) await new Promise((r) => setTimeout(r, deletedDelayMs));
      if (deletedFail) return jsonRes(res, 500, { error: 'deleted list failed' });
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

  return { server, calls, controls };
}

function buildWsInitScript() {
  return () => {
    window.__E2E_AUTH_USER = 'e2e-trash-user';
    // Pin the device scope before module load: seeding inside serverConfig would
    // bump deviceScope.epoch while /api/neblink/status is in flight (its reply
    // would be discarded -> loggedIn stays false -> login empty state).
    window.__NF_DEVICE_ID__ = 'self-1';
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
          // Same device id as /api/neblink/status below: a mismatched self id
          // makes deviceScope's epoch guard drop the in-flight status reply
          // (race: loggedIn stays false -> login empty state).
          this._emit({ type: 'serverConfig', version: '2026.12.17-e2e', deviceId: 'self-1' });
          this._emit({
            type: 'configData',
            // configText is a JSON string on the wire (main.js JSON.parse(msg.config)).
            config: JSON.stringify({ llm: { providers: {} }, features: { friends: true, bot: true } }),
            configured: true,
          });
          this._emit({ type: 'sessionList', sessions: SESSIONS, activeId: 'main-1', folders: [] });
          // Boot handshake for the spec: handlers (configData -> initMessages) have run.
          window.__e2eWsReady = true;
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

// #5260: deleted rows reuse the archived-row skeleton; restore lives only in the
// shared action surface (swipe panel / context menu), never as an inline key.
async function measureDeletedRow(page, sessionId) {
  return page.evaluate((sid) => {
    const row = document.querySelector(`#fm-conversations .fm-deleted-row[data-session-id="${sid}"]`);
    if (!row) return null;
    const content = row.querySelector('.conv-swipe-content');
    const actions = row.querySelector('.conv-swipe-actions');
    const name = row.querySelector('.bot-conv-name, .fm-row-name');
    const sub = row.querySelector('.bot-conv-sub, .fm-row-sub');
    const avatar = row.querySelector('.fm-avatar-40');
    const archived = document.querySelector('#fm-conversations .fm-conv-row[data-archived="1"]');
    const cs = getComputedStyle(row);
    const actionBtns = [...(actions?.querySelectorAll('button') || [])];
    return {
      className: row.className,
      category: row.dataset.category,
      archivedFlag: row.dataset.archived,
      tabindex: row.getAttribute('tabindex'),
      role: row.getAttribute('role'),
      name: (name?.textContent || '').trim(),
      nameClass: name?.className || '',
      sub: (sub?.textContent || '').trim(),
      subClass: sub?.className || '',
      hasAvatar: Boolean(avatar),
      contentButtons: content ? content.querySelectorAll('button').length : -1,
      inlineKeys: row.querySelectorAll('.fm-deleted-restore, .conv-swipe-content .ui-btn, .conv-swipe-content button').length,
      actionBtns: actionBtns.map((b) => ({
        action: b.dataset.swipeAction || '',
        text: (b.textContent || '').trim(),
        hidden: b.hidden,
      })),
      cursor: cs.cursor,
      contentText: (content?.textContent || ''),
      actionsText: (actions?.textContent || ''),
      rowScrollW: row.scrollWidth,
      rowClientW: row.clientWidth,
      inContent: Boolean(content && content.contains(name) && content.contains(sub) && content.contains(avatar)),
      archivedClasses: archived ? archived.className : '',
      archivedHasAvatar: Boolean(archived?.querySelector('.fm-avatar-40')),
      archivedHasName: Boolean(archived?.querySelector('.bot-conv-name')),
      archivedHasSub: Boolean(archived?.querySelector('.bot-conv-sub')),
    };
  }, sessionId);
}

async function assertDeletedRowUnified(page, sessionId, label) {
  const m = await measureDeletedRow(page, sessionId);
  const detail = JSON.stringify(m);
  const classes = new Set(String(m?.className || '').split(/\s+/).filter(Boolean));
  const archivedComparable = !m?.archivedClasses
    || ((m.archivedClasses || '').includes('bot-conv-row')
      && m.archivedHasAvatar && m.archivedHasName && m.archivedHasSub);
  ok(`${label}: deleted row reuses the archived row skeleton`,
    Boolean(m)
      && ['fm-row', 'fm-conv-row', 'bot-conv-row', 'conv-swipe-item', 'fm-deleted-row'].every((c) => classes.has(c))
      && m.category === 'deleted' && m.archivedFlag === '0'
      && m.role === 'option' && m.tabindex === '0'
      && m.hasAvatar && m.inContent
      && (m.nameClass || '').includes('bot-conv-name')
      && (m.subClass || '').includes('bot-conv-sub')
      && archivedComparable,
    detail);
  ok(`${label}: deleted row has no inline restore key`,
    Boolean(m) && m.contentButtons === 0 && m.inlineKeys === 0, detail);
  ok(`${label}: deleted row action set is restore only (no delete / permanent-delete / clear / hide)`,
    Boolean(m)
      && m.actionBtns.length === 1
      && m.actionBtns[0].action === 'restore'
      && m.actionBtns[0].text === '恢复'
      && !/彻底删除|永久删除|清空/.test(m.actionsText)
      && !/彻底删除|永久删除|清空/.test(m.contentText),
    detail);
  ok(`${label}: deleted row is not clickable (default cursor)`,
    Boolean(m) && m.cursor === 'default', detail);
  return m;
}

async function assertDeletedRowLongTitle(page, label) {
  const m = await page.evaluate(() => {
    const row = document.querySelector('#fm-conversations .fm-deleted-row');
    const name = row?.querySelector('.bot-conv-name, .fm-row-name');
    if (!row || !name) return null;
    const prev = name.textContent;
    name.textContent = '这是一个很长的已删除会话标题'.repeat(6) + '_https://example.com/a/very/long/path/without/spaces';
    const out = {
      rowScrollW: row.scrollWidth,
      rowClientW: row.clientWidth,
      contentScrollW: row.querySelector('.conv-swipe-content')?.scrollWidth ?? 0,
    };
    name.textContent = prev;
    return out;
  });
  ok(`${label}: long deleted title does not overflow the row or push actions out`,
    Boolean(m) && m.rowScrollW <= m.rowClientW + 1, JSON.stringify(m));
  return m;
}

async function swipeRowLeft(page, locator) {
  const box = await locator.boundingBox();
  ok('swipe target has a bounding box', Boolean(box));
  const startX = box.x + box.width - 24;
  const endX = box.x + 80;
  const y = box.y + box.height / 2;
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move((startX + endX) / 2, y, { steps: 6 });
  await page.mouse.move(endX, y, { steps: 6 });
  await page.mouse.up();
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
  const { server, calls, controls } = createTestServer();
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
    await page.waitForFunction(() => window.__e2eWsReady === true, null, { timeout: 8000 });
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
        category: el.dataset.category,
        name: el.querySelector('.bot-conv-name')?.textContent?.trim() || '',
        sub: el.querySelector('.bot-conv-sub')?.textContent?.trim() || '',
        inlineButtons: el.querySelectorAll('.conv-swipe-content button').length,
        actions: [...el.querySelectorAll('.conv-swipe-actions button')].map((b) => ({
          action: b.dataset.swipeAction || '',
          text: (b.textContent || '').trim(),
        })),
      }))
    );
    ok('deleted section lists both deleted sessions', deletedRows.length === 2
      && deletedRows.every((r) => r.category === 'deleted')
      && deletedRows.some((r) => r.id === 'del-temp-1' && r.name === '旧临时会话')
      && deletedRows.some((r) => r.id === 'del-bot-1' && r.name === '旧 Bot 会话'), JSON.stringify(deletedRows));
    ok('deleted rows stay ordered by deletion time (newest first)',
      deletedRows[0]?.id === 'del-temp-1' && deletedRows[1]?.id === 'del-bot-1',
      JSON.stringify(deletedRows.map((r) => r.id)));
    const tempRow = deletedRows.find((r) => r.id === 'del-temp-1');
    const botRow = deletedRows.find((r) => r.id === 'del-bot-1');
    ok('deleted row shows days remaining', /^剩余 \d+ 天$/.test(tempRow.sub), tempRow.sub);
    ok('deleted row shows hours remaining near expiry', /^剩余 \d+ 小时$/.test(botRow.sub), botRow.sub);
    ok('deleted rows expose restore only through the action surface (no inline key)',
      deletedRows.every((r) => r.inlineButtons === 0
        && r.actions.length === 1 && r.actions[0].action === 'restore' && r.actions[0].text === '恢复'),
      JSON.stringify(deletedRows));

    const orderOk = await page.evaluate(() => {
      const box = document.getElementById('fm-conversations');
      const archived = box.querySelector('.fm-conv-row[data-archived="1"]');
      const section = box.querySelector('.fm-deleted-section');
      const last = box.lastElementChild;
      return Boolean(archived && section && last === section
        && (archived.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    ok('deleted section sits at the bottom below archived rows', orderOk);

    // #5260 acceptance guards: no permanent-delete / clear entry anywhere in the
    // deleted section; no inline restore key on any deleted row.
    const sectionGuard = await page.evaluate(() => {
      const sec = document.querySelector('.fm-deleted-section');
      const txt = sec?.textContent || '';
      return {
        hasPermanentOrClear: /彻底删除|永久删除|清空/.test(txt),
        inlineKeys: sec?.querySelectorAll('.conv-swipe-content button, .fm-deleted-restore, .conv-swipe-content .ui-btn').length ?? -1,
        actionBtns: [...(sec?.querySelectorAll('.conv-swipe-actions button') || [])].length,
      };
    });
    ok('deleted section offers no permanent-delete or clear entry, and no inline restore key',
      !sectionGuard.hasPermanentOrClear && sectionGuard.inlineKeys === 0
      && sectionGuard.actionBtns === deletedRows.length,
      JSON.stringify(sectionGuard));

    await assertDeletedRowUnified(page, 'del-temp-1', 'desktop deleted row');
    await assertDeletedRowUnified(page, 'del-bot-1', 'desktop deleted row');
    await assertDeletedRowLongTitle(page, 'desktop deleted row');
    await page.screenshot({ path: resolve(EVIDENCE_DIR, 'after.png') });

    // #5260: deleted row click must not open the session (it stays in archive view).
    await page.locator('#fm-conversations .fm-deleted-row[data-session-id="del-temp-1"] .bot-conv-name').click();
    await settle(page, 250);
    ok('clicking a deleted row does not open the session',
      await page.evaluate(() => document.querySelector('#panel-messages')?.classList.contains('is-archive-view') === true));

    // #5260: keyboard reachability — Enter/Space on the focused deleted row
    // opens the action panel and focuses the only action (restore); Escape closes
    // the panel and returns focus to the row.
    const kbRow = page.locator('#fm-conversations .fm-deleted-row[data-session-id="del-bot-1"]');
    await kbRow.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const row = document.querySelector('.fm-deleted-row[data-session-id="del-bot-1"]');
      const a = document.activeElement;
      return Boolean(row?.classList.contains('is-open') && a?.matches('[data-swipe-action="restore"]') && row.contains(a));
    }, null, { timeout: 3000 });
    const kbOpen = await page.evaluate(() => {
      const row = document.querySelector('.fm-deleted-row[data-session-id="del-bot-1"]');
      const btn = row?.querySelector('[data-swipe-action="restore"]');
      return {
        open: row?.classList.contains('is-open'),
        activeAction: document.activeElement?.dataset?.swipeAction || '',
        activeText: (document.activeElement?.textContent || '').trim(),
        btnVisible: btn ? getComputedStyle(btn).visibility !== 'hidden' : false,
        actionCount: row?.querySelectorAll('.conv-swipe-actions button').length ?? -1,
      };
    });
    ok('keyboard Enter opens deleted row action panel and focuses the only action (restore)',
      kbOpen.open && kbOpen.activeAction === 'restore' && kbOpen.activeText === '恢复'
      && kbOpen.btnVisible && kbOpen.actionCount === 1, JSON.stringify(kbOpen));
    await page.keyboard.press('Escape');
    const kbClosed = await page.evaluate(() => {
      const row = document.querySelector('.fm-deleted-row[data-session-id="del-bot-1"]');
      return { open: row?.classList.contains('is-open'), focusOnRow: document.activeElement === row };
    });
    ok('keyboard Escape closes the action panel and returns focus to the row',
      kbClosed.open === false && kbClosed.focusOnRow === true, JSON.stringify(kbClosed));
    await page.keyboard.press(' ');
    await page.waitForFunction(() => {
      const row = document.querySelector('.fm-deleted-row[data-session-id="del-bot-1"]');
      const a = document.activeElement;
      return Boolean(row?.classList.contains('is-open') && a?.matches('[data-swipe-action="restore"]') && row.contains(a));
    }, null, { timeout: 3000 });
    ok('keyboard Space also opens deleted row action panel', true);
    await page.keyboard.press('Escape');

    // Desktop right-click menu on a deleted row: restore only.
    await page.locator('#fm-conversations .fm-deleted-row[data-session-id="del-temp-1"]').click({ button: 'right' });
    const ctxMenu = page.locator('.fm-context-menu').last();
    await ctxMenu.waitFor({ state: 'visible', timeout: 3000 });
    const menuInfo = await ctxMenu.evaluate((el) => ({
      items: [...el.querySelectorAll('button')].map((b) => (b.textContent || '').trim()),
      separators: el.querySelectorAll('.fm-context-menu-sep').length,
      danger: el.querySelectorAll('button.danger').length,
    }));
    ok('desktop right-click menu on deleted row contains only restore',
      menuInfo.items.length === 1 && menuInfo.items[0] === '恢复'
      && menuInfo.separators === 0 && menuInfo.danger === 0,
      JSON.stringify(menuInfo));
    await page.screenshot({ path: resolve(EVIDENCE_DIR, 'after-desktop-context-menu.png') });

    // Restore del-temp-1 via the context-menu action
    await ctxMenu.locator('button', { hasText: '恢复' }).click();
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
    await assertDeletedRowUnified(page, 'bot-sess-b1', 'newly soft-deleted bot row');
    ok('newly soft-deleted bot row is grouped in the deleted section at the bottom',
      await page.evaluate(() => {
        const box = document.getElementById('fm-conversations');
        const section = box.querySelector('.fm-deleted-section');
        const row = section?.querySelector('.fm-deleted-row[data-session-id="bot-sess-b1"]');
        return Boolean(row && box.lastElementChild === section);
      }));

    // #5260: keyboard path all the way — focus row, Enter opens panel, Enter on
    // the focused restore button triggers the same restore as archived rows.
    const kbId = 'del-bot-1';
    const restoreCallsBeforeKb = calls.restore.length;
    await page.locator(`#fm-conversations .fm-deleted-row[data-session-id="${kbId}"]`).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction((sid) => {
      const row = document.querySelector(`.fm-deleted-row[data-session-id="${sid}"]`);
      const a = document.activeElement;
      return Boolean(row?.classList.contains('is-open') && a?.matches('[data-swipe-action="restore"]') && row.contains(a));
    }, kbId, { timeout: 3000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction((sid) => !document.querySelector(`.fm-deleted-row[data-session-id="${sid}"]`), kbId, { timeout: 5000 });
    await settle(page, 400);
    ok('keyboard Enter on the focused restore action restores the deleted session',
      calls.restore.length === restoreCallsBeforeKb + 1 && calls.restore[calls.restore.length - 1] === kbId,
      JSON.stringify(calls.restore));
    await page.locator('.fm-archive-back-btn').click();
    await settle(page, 500);
    ok('keyboard-restored session is back in the normal list',
      await page.locator(`#fm-conversations .fm-conv-row[data-session-id="${kbId}"]`).count() === 1);

    // English locale
    await page.evaluate(async () => {
      const m = await import('/js/i18n.js');
      m.setLocale('en');
    });
    await settle(page, 300);
    await page.locator('[data-bot-fab="messages-archive"] button').click();
    await page.locator('.fm-deleted-section').waitFor({ state: 'visible', timeout: 5000 });
    await settle(page, 600);
    const enHeader = (await page.locator('.fm-deleted-header').textContent() || '').trim();
    const enSub = (await page.locator('.fm-deleted-row .bot-conv-sub').first().textContent() || '').trim();
    const enBtn = (await page.locator('.fm-deleted-row .conv-swipe-actions [data-swipe-action="restore"]').first().textContent() || '').trim();
    ok('English locale renders Recently Deleted section', enHeader === 'Recently Deleted' && /^\d+ (days|hours) left$/.test(enSub) && enBtn === 'Restore',
      JSON.stringify({ enHeader, enSub, enBtn }));
    await page.locator('#fm-conversations .fm-deleted-row').first().click({ button: 'right' });
    const enMenu = page.locator('.fm-context-menu').last();
    await enMenu.waitFor({ state: 'visible', timeout: 3000 });
    const enMenuItems = (await enMenu.locator('button').allTextContents()).map((s) => s.trim());
    ok('English locale deleted row menu contains only Restore', enMenuItems.length === 1 && enMenuItems[0] === 'Restore',
      JSON.stringify(enMenuItems));
    await page.screenshot({ path: resolve(EVIDENCE_DIR, 'after-en.png') });
    await page.keyboard.press('Escape');
    await settle(page, 200);

    await ctx.close();

    // #5260: mobile (390px) — deleted rows reuse the same skeleton, swipe left
    // reveals a single restore button with no blank slot, and restore works.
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
    await mpage.waitForFunction(() => window.__e2eWsReady === true, null, { timeout: 8000 });
    await openArchiveView(mpage, { mobile: true });
    const mobileRows = await mpage.locator('.fm-deleted-row').count();
    ok('mobile archive lists deleted rows', mobileRows >= 2, `count=${mobileRows}`);
    await assertDeletedRowUnified(mpage, 'del-temp-1', 'mobile deleted row');
    await assertDeletedRowLongTitle(mpage, 'mobile deleted row');
    await mpage.screenshot({ path: resolve(EVIDENCE_DIR, 'after-mobile.png') });

    const mobRow = mpage.locator('#fm-conversations .fm-deleted-row[data-session-id="del-temp-1"]');
    await swipeRowLeft(mpage, mobRow);
    await mpage.waitForFunction(() => {
      const row = document.querySelector('.fm-deleted-row[data-session-id="del-temp-1"]');
      return Boolean(row?.classList.contains('is-open'));
    }, null, { timeout: 3000 });
    const swipeState = await mpage.evaluate(() => {
      const row = document.querySelector('.fm-deleted-row[data-session-id="del-temp-1"]');
      const actions = row.querySelector('.conv-swipe-actions');
      const btns = [...actions.querySelectorAll('button')];
      const ar = actions.getBoundingClientRect();
      const br = btns[0]?.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      return {
        open: row.classList.contains('is-open'),
        btnCount: btns.length,
        action: btns[0]?.dataset.swipeAction || '',
        text: (btns[0]?.textContent || '').trim(),
        actionsW: +ar.width.toFixed(1),
        btnW: br ? +br.width.toFixed(1) : 0,
        btnVisible: btns[0] ? getComputedStyle(btns[0]).visibility !== 'hidden' : false,
        btnRight: br ? +br.right.toFixed(1) : 0,
        rowRight: +rr.right.toFixed(1),
      };
    });
    ok('mobile swipe reveals a single restore button with no blank slot',
      swipeState.open && swipeState.btnCount === 1 && swipeState.action === 'restore' && swipeState.text === '恢复'
      && swipeState.btnVisible && swipeState.btnW > 0
      && Math.abs(swipeState.actionsW - swipeState.btnW) <= 1
      && swipeState.btnRight <= swipeState.rowRight + 0.5,
      JSON.stringify(swipeState));
    await mpage.screenshot({ path: resolve(EVIDENCE_DIR, 'after-mobile-swipe.png') });

    const restoreCallsBeforeMobile = calls.restore.length;
    await mobRow.locator('[data-swipe-action="restore"]').click();
    await mpage.waitForFunction(() => !document.querySelector('.fm-deleted-row[data-session-id="del-temp-1"]'), null, { timeout: 5000 });
    await settle(mpage, 400);
    ok('mobile swipe restore POST hit the API',
      calls.restore.length === restoreCallsBeforeMobile + 1
      && calls.restore[calls.restore.length - 1] === 'del-temp-1',
      JSON.stringify(calls.restore));
    await mpage.locator('.fm-archive-header .fm-archive-back-btn').click();
    await settle(mpage, 500);
    ok('mobile restored session is back in the normal list',
      await mpage.locator('#fm-conversations .fm-conv-row[data-session-id="del-temp-1"]').count() === 1);
    await mpage.screenshot({ path: resolve(EVIDENCE_DIR, 'after-mobile-restored.png') });
    await mctx.close();

    // #5260: deleted section loading / failure states (no silent failure, retry works).
    const ectx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      colorScheme: 'dark',
    });
    await ectx.addInitScript(buildWsInitScript());
    const epage = await ectx.newPage();
    epage.on('pageerror', (e) => console.error('[error-state pageerror]', e.message));
    await epage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await epage.waitForFunction(() => window.__e2eWsReady === true, null, { timeout: 8000 });
    await epage.locator('#messages-btn').click();
    await epage.locator('#fm-conversations .fm-conv-row').first().waitFor({ state: 'visible', timeout: 8000 });
    await settle(epage, 400);
    controls.setDeletedDelay(600);
    controls.setDeletedFail(true);
    await epage.locator('[data-bot-fab="messages-archive"] button').click();
    await epage.locator('.fm-deleted-loading').waitFor({ state: 'visible', timeout: 1500 });
    const loadingState = await epage.evaluate(() => {
      const sec = document.querySelector('.fm-deleted-section');
      return {
        hasLoading: Boolean(sec?.querySelector('.fm-deleted-loading[data-deleted-loading="1"]')),
        hasSpinner: Boolean(sec?.querySelector('.fm-list-spinner')),
        text: (sec?.querySelector('.fm-list-loading-text')?.textContent || '').trim(),
        rows: sec?.querySelectorAll('.fm-deleted-row').length ?? -1,
      };
    });
    ok('deleted section shows the archive panel loading state while fetching',
      loadingState.hasLoading && loadingState.hasSpinner && loadingState.text === '加载中…' && loadingState.rows === 0,
      JSON.stringify(loadingState));
    await epage.locator('.fm-deleted-error').waitFor({ state: 'visible', timeout: 4000 });
    const errorState = await epage.evaluate(() => {
      const sec = document.querySelector('.fm-deleted-section');
      const retry = sec?.querySelector('.fm-deleted-retry');
      return {
        hasError: Boolean(sec?.querySelector('.fm-deleted-error[data-deleted-error="1"]')),
        text: (sec?.querySelector('.fm-list-error-text')?.textContent || '').trim(),
        retryClass: retry?.className || '',
        retryText: (retry?.textContent || '').trim(),
        loadingGone: !sec?.querySelector('.fm-list-loading'),
        rows: sec?.querySelectorAll('.fm-deleted-row').length ?? -1,
      };
    });
    const errClasses = new Set(String(errorState.retryClass || '').split(/\s+/).filter(Boolean));
    ok('deleted section shows a failure state with a standard retry button instead of failing silently',
      errorState.hasError && errorState.text === '会话列表加载失败' && errorState.loadingGone
      && errorState.rows === 0 && errorState.retryText === '重试'
      && errClasses.has('ui-btn') && errClasses.has('ui-btn-secondary'),
      JSON.stringify(errorState));
    await epage.screenshot({ path: resolve(EVIDENCE_DIR, 'after-deleted-error.png') });
    controls.setDeletedFail(false);
    controls.setDeletedDelay(0);
    await epage.locator('.fm-deleted-retry').click();
    await epage.waitForFunction(() => document.querySelectorAll('.fm-deleted-section .fm-deleted-row').length >= 1, null, { timeout: 5000 });
    await settle(epage, 300);
    const recovered = await epage.evaluate(() => ({
      errorGone: !document.querySelector('.fm-deleted-error'),
      loadingGone: !document.querySelector('.fm-deleted-loading'),
      rows: document.querySelectorAll('.fm-deleted-row').length,
      inlineKeys: document.querySelectorAll('.fm-deleted-section .conv-swipe-content button').length,
    }));
    ok('retrying recovers the deleted section back to unified rows',
      recovered.errorGone && recovered.loadingGone && recovered.rows >= 1 && recovered.inlineKeys === 0,
      JSON.stringify(recovered));
    await epage.screenshot({ path: resolve(EVIDENCE_DIR, 'after-deleted-recovered.png') });
    await ectx.close();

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
