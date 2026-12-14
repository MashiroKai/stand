// temp-session-footer-consistency.spec.mjs — 临时会话 (sessionKind='temp') 与常驻 Bot 同源及 footer 一致性回归
// 🔴 2026-12-14 作者裁定翻转：temp 显示面与根会话完全同口径（零块终态折进角标、
// footer 只跟回复内容走）；非根 bot 对照组逐字维持自由面（零回归）。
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

function buildMixedHistory({ legacyRoot = true } = {}) {
  const now = Date.now();
  const rootFlag = legacyRoot ? { isRoot: true } : { isRoot: false };
  return [
    // 1. 普通用户消息
    { type: 'user', text: '第一轮：你好', timestamp: now - 60_000 },
    // 2. 无 <report> 块、无 durationMs 的 AI 消息
    { type: 'ai', text: '普通对话回复（无 report 块，无 durationMs）。', ...rootFlag, timestamp: now - 55_000 },
    // 3. 带 <report> 块、带 durationMs 的 AI 消息
    { type: 'ai', text: '<report>\n带 report 块的回复。\n</report>', terminal: true, durationMs: 820, model: 'stub-m', ...rootFlag, timestamp: now - 50_000 },
    // 4. 第二轮用户消息
    { type: 'user', text: '第二轮：继续', timestamp: now - 40_000 },
    // 5. 无 <report> 块、带 durationMs 的 AI 终态消息
    { type: 'ai', text: '第二轮普通对话回复（无 report 块，有 durationMs）。', terminal: true, durationMs: 540, model: 'stub-m', ...rootFlag, timestamp: now - 35_000 },
  ];
}

async function bootSpecialSession(page, { sessionId, sessionKind, history }) {
  const { server, port } = await startWebServer();
  page.once('close', () => {
    server.closeAllConnections?.();
    server.close();
  });
  // 2026-12-14 批：与 _chat-face-harness.bootChat 同款启动前置——无令牌时登录闸
  // 挡住聊天渲染（基线实测：#chat .row 永不出现，快照停在「登录」按钮面）。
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
        // 🔴 真机形态批（2026-12-14，#4754 验收退回单）：temp 行**不带 agentName**
        // ——真机 temp 清单行的身份事实只有 `sessionKind: 'temp'`（_index.json 实测
        // 127 条 temp 行 0 条带 agentName）；此前写死的 'Nebula' 把 temp 建模成根
        // Agent 会话，真机不生效被测成绿。非根 bot 对照行带 'TestBot'。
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
          // requestId 回显必须：matchHistoryResponse（chat/historyPagination.js）按
          // 在飞请求的 requestId 对账，缺回显 = 帧被判 stale 整帧丢弃（基线红根因）。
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
        };
      }),
    };
  });
}

test.describe('临时会话与常驻 Bot 对话窗同源及 footer 一致性', () => {
  // 🔴 2026-12-14 作者裁定：temp 的显示面与根会话**完全同口径**（isReportDisciplineFace
  // 三批：撤 temp 恒非纪律面例外）。本用例的 temp 期望随之翻面：
  //   · 带块行 ⇒ 块内正文 + footer 照旧（F1 同口径）；
  //   · 零块**终态**行（有 durationMs ⇒ 角标可展开）⇒ 折进角标（戳 + footer 不显），
  //     缺省「隐藏过程文本」档下整行收起——与根会话零块行同口径（作者已接受：
  //     temp 忘写块显示为空轮 + 角标）；
  //   · 无 durationMs 的零块存量行 ⇒ 无角标不折（fold=false），全文可见 footer 照旧
  //     （2026-12-13 二批跨批回归口径，root 同款）。
  // 常驻 Bot 会话（agentName='TestBot' ⇒ 非根）不走纪律面，逐字维持自由面作对照。
  // 🔴 真机形态批（同日，#4754 验收退回单）：temp 组 = **真机形态**——会话行无
  // agentName、历史行 isRoot:false（stampSourceIdentity 仍排除 temp，真机落盘恒
  // false）。纪律面判真只能来自会话清单行的 sessionKind——这正是退回单的真机场景
  // （此前夹具行带 'Nebula'，真机上不成立的形态被测成绿）。
  test('历史回放：temp 走根会话同口径面（零块终态折进角标），bot 自由面零回归', async ({ page }) => {
    // 真机形态（#4754）：temp 行无 agentName + 历史行 isRoot:false（真机落盘恒
    // false）——纪律面判真只能来自清单行 sessionKind。
    const history = buildMixedHistory({ legacyRoot: false });

    await bootSpecialSession(page, { sessionId: 'temp-session-1', sessionKind: 'temp', history });
    const tempStats = await collectRowFooterStats(page);
    expect(tempStats.mainKind).toBe('temp');
    expect(tempStats.rows).toHaveLength(5);
    // 用户行（idx 0/3）：可见 + footer 照旧。
    for (const idx of [0, 3]) {
      const r = tempStats.rows[idx];
      expect(r.role, `row[${idx}] 是用户行`).toBe('user');
      expect(r.rowDisplay, `row[${idx}] visible`).not.toBe('none');
      expect(r.hasBadge, `row[${idx}] has footer`).toBe(true);
      expect(r.badgeDisplay, `row[${idx}] footer visible`).not.toBe('none');
      expect(r.badgeHeight, `row[${idx}] footer height > 0`).toBeGreaterThan(0);
      expect(r.hasTime, `row[${idx}] footer has timestamp`).toBe(true);
      expect(r.hasCopy, `row[${idx}] footer has copy`).toBe(true);
    }
    // idx 1：无块且无 durationMs 的存量行 ⇒ 无角标不折（fold=false），全文可见 + footer。
    {
      const r = tempStats.rows[1];
      expect(r.role).toBe('ai');
      expect(r.hasZeroStamp, 'row[1] 无角标可展开 ⇒ 不打零块戳').toBe(false);
      expect(r.hasEmptyStamp, 'row[1] 不打空面戳').toBe(false);
      expect(r.rowDisplay, 'row[1] visible').not.toBe('none');
      expect(r.hasBadge, 'row[1] has footer').toBe(true);
      expect(r.badgeDisplay, 'row[1] footer visible').not.toBe('none');
      expect(r.badgeHeight, 'row[1] footer height > 0').toBeGreaterThan(0);
      expect(r.hasTime, 'row[1] footer has timestamp').toBe(true);
      expect(r.hasCopy, 'row[1] footer has copy').toBe(true);
    }
    // idx 2：带块终态行 ⇒ 块内正文面（data-nf-output），footer 照旧（F1 同口径）。
    {
      const r = tempStats.rows[2];
      expect(r.role).toBe('ai');
      expect(r.hasZeroStamp, 'row[2] 带块行不打零块戳').toBe(false);
      expect(r.hasEmptyStamp, 'row[2] 非空块不打空面戳').toBe(false);
      expect(r.rowDisplay, 'row[2] visible').not.toBe('none');
      expect(r.hasBadge, 'row[2] has footer').toBe(true);
      expect(r.badgeDisplay, 'row[2] footer visible').not.toBe('none');
      expect(r.badgeHeight, 'row[2] footer height > 0').toBeGreaterThan(0);
      expect(r.hasTime, 'row[2] footer has timestamp').toBe(true);
      expect(r.hasCopy, 'row[2] footer has copy').toBe(true);
    }
    // idx 4：零块终态行（durationMs 540 ⇒ 有角标）⇒ 折进角标 + footer 不显（同根会话）。
    {
      const r = tempStats.rows[4];
      expect(r.role).toBe('ai');
      expect(r.hasZeroStamp, 'row[4] 零块终态行折进角标（零块戳）').toBe(true);
      expect(r.hasEmptyStamp, 'row[4] 不打空面戳').toBe(false);
      expect(r.rowDisplay, 'row[4] 缺省隐藏过程文本档整行收起（同根会话零块行）').toBe('none');
      expect(r.badgeDisplay === 'none' || r.badgeHeight === 0, 'row[4] footer 不渲染（footer 只跟回复内容走）').toBe(true);
    }

    // 对照常驻 Bot 会话（非根 ⇒ 自由面零回归）：行为 100% 保持改前形态。
    // 🔴 夹具口径（2026-12-14 批）：非根 bot 对照用**真机非根形态**（isRoot:false）——
    // 判据契约③（2026-12-13 二批定稿，与本批无关）本就是「非根 + 服务端明示 true ⇒
    // 纪律面」，带 legacy isRoot:true 的行在 bot 壳同样落纪律面；原夹具的 isRoot:true
    // 会把对照组误变成第二支纪律面。temp 组自真机形态批起同样 isRoot:false（真机
    // 落盘恒 false，见上方批注）——「会话身份纠正戳错否」如今由更强的真机场景承担：
    // 戳 false + 无 agentName ⇒ 纪律面只能来自清单行 sessionKind。
    await bootSpecialSession(page, { sessionId: 'bot-session-1', sessionKind: 'bot', history: buildMixedHistory({ legacyRoot: false }) });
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
    // 面仍同源的行（用户行 + 无戳 ai 行）与 bot 对照结构一致。
    for (const idx of [0, 1, 3]) {
      expect(
        tempStats.rows[idx].hasBadge === botStats.rows[idx].hasBadge
          && tempStats.rows[idx].hasTime === botStats.rows[idx].hasTime
          && tempStats.rows[idx].hasCopy === botStats.rows[idx].hasCopy,
        `row[${idx}] 与 bot 对照 footer 结构一致`
      ).toBe(true);
    }
  });

  // 实时流（2026-12-14 同口径翻面）：零块终态轮（durationMs 320 ⇒ 有角标）折进角标
  // + footer 不显（同根会话 E1/E9 口径）；带块轮照常 footer。
  test('实时流：temp 零块终态折进角标（footer 不显），带块轮照常 footer', async ({ page }) => {
    const { getWs } = await bootSpecialSession(page, {
      sessionId: 'temp-session-live',
      sessionKind: 'temp',
      history: [],
    });

    // 通过 WS 桩模拟实时两轮对话（真机戳形态：temp 帧恒 isRoot:false——
    // stampSourceIdentity 仍排除 temp；同口径面来自会话身份，与落盘腿同据）。
    const ws = getWs();
    expect(ws).toBeTruthy();

    await page.fill('#input', '实时问题一');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);

    ws.send(JSON.stringify({ type: 'status', status: 'Processing', sessionId: 'temp-session-live' }));
    // 直播增量字段 = `delta`（live 契约，reply-empty-face.pushLiveReply 同款）；`text`
    // 字段不在增量腿上（基线实测：被丢、渲染出字面 undefined）。
    ws.send(JSON.stringify({ type: 'textDelta', delta: '实时普通文本回复（无 report）。', sessionId: 'temp-session-live', isRoot: false }));
    ws.send(JSON.stringify({ type: 'done', sessionId: 'temp-session-live', durationMs: 320, model: 'stub-m', isRoot: false }));
    ws.send(JSON.stringify({ type: 'status', status: 'Idle', sessionId: 'temp-session-live' }));
    await page.waitForTimeout(300);

    await page.fill('#input', '实时问题二');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);

    ws.send(JSON.stringify({ type: 'status', status: 'Processing', sessionId: 'temp-session-live' }));
    ws.send(JSON.stringify({ type: 'textDelta', delta: '<report>\n实时带 report 块回复。\n</report>', sessionId: 'temp-session-live', isRoot: false }));
    ws.send(JSON.stringify({ type: 'done', sessionId: 'temp-session-live', isRoot: false }));
    ws.send(JSON.stringify({ type: 'status', status: 'Idle', sessionId: 'temp-session-live' }));
    await page.waitForTimeout(300);

    const liveStats = await collectRowFooterStats(page);
    expect(liveStats.mainKind).toBe('temp');
    expect(liveStats.rows).toHaveLength(4);
    // 用户行（idx 0/2）：可见 + footer 照旧。
    for (const idx of [0, 2]) {
      const r = liveStats.rows[idx];
      expect(r.role, `live row[${idx}] 是用户行`).toBe('user');
      expect(r.rowDisplay, `live row[${idx}] visible`).not.toBe('none');
      expect(r.hasBadge, `live row[${idx}] has footer`).toBe(true);
      expect(r.badgeDisplay, `live row[${idx}] footer visible`).not.toBe('none');
      expect(r.badgeHeight, `live row[${idx}] footer height > 0`).toBeGreaterThan(0);
      expect(r.hasTime, `live row[${idx}] footer has time`).toBe(true);
      expect(r.hasCopy, `live row[${idx}] footer has copy`).toBe(true);
    }
    // idx 1：零块终态轮（durationMs ⇒ 角标可展开）⇒ 折进角标 + footer 不显（同根会话）。
    {
      const r = liveStats.rows[1];
      expect(r.role).toBe('ai');
      expect(r.hasZeroStamp, 'live row[1] 零块终态折进角标（零块戳）').toBe(true);
      expect(r.hasEmptyStamp, 'live row[1] 不打空面戳').toBe(false);
      expect(r.rowDisplay, 'live row[1] 缺省隐藏过程文本档整行收起（同根会话）').toBe('none');
      expect(r.badgeDisplay === 'none' || r.badgeHeight === 0, 'live row[1] footer 不渲染（footer 只跟回复内容走）').toBe(true);
    }
    // idx 3：带块轮 ⇒ 块内正文面 + footer 照旧。
    {
      const r = liveStats.rows[3];
      expect(r.role).toBe('ai');
      expect(r.hasZeroStamp, 'live row[3] 带块行不打零块戳').toBe(false);
      expect(r.hasEmptyStamp, 'live row[3] 非空块不打空面戳').toBe(false);
      expect(r.hasBadge, 'live row[3] has footer').toBe(true);
      expect(r.badgeDisplay, 'live row[3] footer visible').not.toBe('none');
      expect(r.badgeHeight, 'live row[3] footer height > 0').toBeGreaterThan(0);
      expect(r.hasTime, 'live row[3] footer has time').toBe(true);
      expect(r.hasCopy, 'live row[3] footer has copy').toBe(true);
    }
  });
});
