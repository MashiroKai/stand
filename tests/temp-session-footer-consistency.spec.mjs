// temp-session-footer-consistency.spec.mjs — 临时会话 (sessionKind='temp') 与常驻 Bot 的 footer 一致性回归
// retire-report-block PR B（design §5）：报告面 / 零块面 / isRoot 帧戳退役 —— 所有助手
// 文本行原文直通、始终可见，footer（时长/时间/复制）只跟回复内容走。temp 与 bot 同口径。
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function startWebServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/api/bots') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        bots: [{ id: 'bot-1', name: 'TestBot', sessionId: 'bot-session-1', intro: 'test bot' }],
      }));
      return;
    }
    if (p.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    const target = normalize(join(WEB, p.replace(/^\/+/, '')));
    if (!target.startsWith(WEB + sep) && target !== WEB) {
      res.writeHead(403); res.end(); return;
    }
    try {
      const body = readFileSync(target);
      res.writeHead(200, { 'Content-Type': MIME[extname(target)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function buildMixedHistory() {
  const now = Date.now();
  return [
    // 1. 普通用户消息
    { type: 'user', text: '第一轮：你好', timestamp: now - 60_000 },
    // 2. 无 durationMs 的 AI 消息（原文直通）
    { type: 'ai', text: '普通对话回复（无 durationMs）。', timestamp: now - 55_000 },
    // 3. 带 durationMs 的 AI 消息（原文直通）
    { type: 'ai', text: '\n带 report 字样的回复。\n', terminal: true, durationMs: 820, model: 'stub-m', timestamp: now - 50_000 },
    // 4. 第二轮用户消息
    { type: 'user', text: '第二轮：继续', timestamp: now - 40_000 },
    // 5. 带 durationMs 的 AI 终态消息（原文直通）
    { type: 'ai', text: '第二轮普通对话回复（有 durationMs）。', terminal: true, durationMs: 540, model: 'stub-m', timestamp: now - 35_000 },
  ];
}

async function bootSpecialSession(page, { sessionId, sessionKind, history }) {
  const { server, port } = await startWebServer();
  page.once('close', () => {
    server.closeAllConnections?.();
    server.close();
  });
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });

  let wsHandle = null;
  await page.routeWebSocket(/\/ws/, (ws) => {
    wsHandle = ws;
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{"bot":true}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [(() => {
        const row = {
          id: sessionId,
          name: sessionKind === 'temp' ? '新对话' : 'TestBot',
          sessionKind,
          botId: sessionKind === 'bot' ? 'bot-1' : undefined,
        };
        if (sessionKind !== 'temp') row.agentName = 'TestBot';
        return row;
      })()],
      folders: [],
      activeId: sessionId,
    }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') {
        ws.send(JSON.stringify({
          type: 'historyPage',
          sessionId: m.sessionId,
          requestId: m.requestId,
          messages: history,
          hasMore: false,
          offset: 0,
          total: history.length,
        }));
      }
    });
  });

  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector(`#main[data-session-kind="${sessionKind}"]`, { timeout: 20000 });
  if (history.length > 0) {
    await page.waitForSelector('#chat .row', { timeout: 20000 });
  } else {
    await page.waitForSelector('#input', { state: 'visible', timeout: 20000 });
  }
  await page.waitForTimeout(500);
  return { getWs: () => wsHandle };
}

async function collectRowFooterStats(page) {
  return page.evaluate(() => {
    const mainKind = document.getElementById('main')?.dataset?.sessionKind || '';
    const msgRows = [...document.querySelectorAll('#chat > .row.user, #chat > .row.ai:not(.thinking-row)')];
    return {
      mainKind,
      rows: msgRows.map((row, idx) => {
        const rowStyle = getComputedStyle(row);
        const bubble = row.querySelector('.bubble');
        const badge = row.querySelector(':scope > .duration-badge');
        const badgeStyle = badge ? getComputedStyle(badge) : null;
        const badgeRect = badge ? badge.getBoundingClientRect() : null;
        const timeEl = badge ? badge.querySelector('.duration-badge-time') : null;
        const copyEl = badge ? badge.querySelector('.msg-copy') : null;
        return {
          idx,
          role: row.classList.contains('user') ? 'user' : 'ai',
          rowDisplay: rowStyle.display,
          hasZeroStamp: !!(bubble && bubble.hasAttribute('data-nf-zero-output')),
          hasEmptyStamp: !!(bubble && bubble.hasAttribute('data-nf-empty-output')),
          hasBadge: !!badge,
          badgeDisplay: badgeStyle ? badgeStyle.display : null,
          badgeHeight: badgeRect ? +badgeRect.height.toFixed(2) : 0,
          badgeWidth: badgeRect ? +badgeRect.width.toFixed(2) : 0,
          hasTime: !!(timeEl && timeEl.textContent.trim().length > 0),
          hasCopy: !!copyEl,
          text: (bubble && bubble.innerText || '').replace(/\s+/g, ' ').trim(),
        };
      }),
    };
  });
}

test.describe('临时会话与常驻 Bot 对话窗 footer 一致性（retire-report-block PR B）', () => {
  test('历史回放：temp 与 bot 同口径，所有文本行原文可见且 footer 完整', async ({ page }) => {
    await bootSpecialSession(page, { sessionId: 'temp-session-1', sessionKind: 'temp', history: buildMixedHistory() });
    const tempStats = await collectRowFooterStats(page);
    expect(tempStats.mainKind).toBe('temp');
    expect(tempStats.rows).toHaveLength(5);
    expect(tempStats.rows[2].text).toContain('带 report 字样的回复。');
    expect(tempStats.rows[1].text).toContain('普通对话回复（无 durationMs）。');
    expect(tempStats.rows[4].text).toContain('第二轮普通对话回复（有 durationMs）。');
    for (const r of tempStats.rows) {
      expect(r.rowDisplay, `temp row[${r.idx}] (${r.role}) visible`).not.toBe('none');
      expect(r.hasZeroStamp, `temp row[${r.idx}] no zero stamp`).toBe(false);
      expect(r.hasEmptyStamp, `temp row[${r.idx}] no empty stamp`).toBe(false);
      expect(r.hasBadge, `temp row[${r.idx}] has footer`).toBe(true);
      expect(r.badgeDisplay, `temp row[${r.idx}] footer visible`).not.toBe('none');
      expect(r.badgeHeight, `temp row[${r.idx}] footer height > 0`).toBeGreaterThan(0);
      expect(r.hasTime, `temp row[${r.idx}] footer has timestamp`).toBe(true);
      expect(r.hasCopy, `temp row[${r.idx}] footer has copy`).toBe(true);
    }

    await bootSpecialSession(page, { sessionId: 'bot-session-1', sessionKind: 'bot', history: buildMixedHistory() });
    const botStats = await collectRowFooterStats(page);
    expect(botStats.mainKind).toBe('bot');
    expect(botStats.rows).toHaveLength(5);
    for (const r of botStats.rows) {
      expect(r.rowDisplay, `bot row[${r.idx}] (${r.role}) should be visible`).not.toBe('none');
      expect(r.hasZeroStamp, `bot row[${r.idx}] should not carry data-nf-zero-output`).toBe(false);
      expect(r.hasEmptyStamp, `bot row[${r.idx}] should not carry data-nf-empty-output`).toBe(false);
      expect(r.hasBadge, `bot row[${r.idx}] should have .duration-badge`).toBe(true);
      expect(r.badgeDisplay, `bot row[${r.idx}] footer must not be display:none`).not.toBe('none');
      expect(r.badgeHeight, `bot row[${r.idx}] footer height > 0`).toBeGreaterThan(0);
      expect(r.badgeWidth, `bot row[${r.idx}] footer width > 0`).toBeGreaterThan(0);
      expect(r.hasTime, `bot row[${r.idx}] footer has timestamp`).toBe(true);
      expect(r.hasCopy, `bot row[${r.idx}] footer has copy`).toBe(true);
    }
    for (const idx of [0, 1, 2, 3, 4]) {
      expect(
        tempStats.rows[idx].hasBadge === botStats.rows[idx].hasBadge
          && tempStats.rows[idx].hasTime === botStats.rows[idx].hasTime
          && tempStats.rows[idx].hasCopy === botStats.rows[idx].hasCopy,
        `row[${idx}] 与 bot 对照 footer 结构一致`
      ).toBe(true);
    }
  });

  test('实时流：temp 两轮文本行原文可见且 footer 照常', async ({ page }) => {
    const { getWs } = await bootSpecialSession(page, {
      sessionId: 'temp-session-live',
      sessionKind: 'temp',
      history: [],
    });

    const ws = getWs();
    expect(ws).toBeTruthy();

    await page.fill('#input', '实时问题一');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);

    ws.send(JSON.stringify({ type: 'status', status: 'Processing', sessionId: 'temp-session-live' }));
    ws.send(JSON.stringify({ type: 'textDelta', delta: '实时普通文本回复（无 report）。', sessionId: 'temp-session-live' }));
    ws.send(JSON.stringify({ type: 'done', sessionId: 'temp-session-live', durationMs: 320, model: 'stub-m' }));
    ws.send(JSON.stringify({ type: 'status', status: 'Idle', sessionId: 'temp-session-live' }));
    await page.waitForTimeout(300);

    await page.fill('#input', '实时问题二');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);

    ws.send(JSON.stringify({ type: 'status', status: 'Processing', sessionId: 'temp-session-live' }));
    ws.send(JSON.stringify({ type: 'textDelta', delta: '\n实时带 report 字样回复。\n', sessionId: 'temp-session-live' }));
    ws.send(JSON.stringify({ type: 'done', sessionId: 'temp-session-live' }));
    ws.send(JSON.stringify({ type: 'status', status: 'Idle', sessionId: 'temp-session-live' }));
    await page.waitForTimeout(300);

    const liveStats = await collectRowFooterStats(page);
    expect(liveStats.mainKind).toBe('temp');
    expect(liveStats.rows).toHaveLength(4);
    expect(liveStats.rows[1].text).toContain('实时普通文本回复（无 report）。');
    expect(liveStats.rows[3].text).toContain('实时带 report 字样回复。');
    for (const r of liveStats.rows) {
      expect(r.rowDisplay, `live row[${r.idx}] (${r.role}) visible`).not.toBe('none');
      expect(r.hasZeroStamp, `live row[${r.idx}] no zero stamp`).toBe(false);
      expect(r.hasEmptyStamp, `live row[${r.idx}] no empty stamp`).toBe(false);
      expect(r.hasBadge, `live row[${r.idx}] has footer`).toBe(true);
      expect(r.badgeDisplay, `live row[${r.idx}] footer visible`).not.toBe('none');
      expect(r.badgeHeight, `live row[${r.idx}] footer height > 0`).toBeGreaterThan(0);
      expect(r.hasTime, `live row[${r.idx}] footer has time`).toBe(true);
      expect(r.hasCopy, `live row[${r.idx}] footer has copy`).toBe(true);
    }
  });
});
