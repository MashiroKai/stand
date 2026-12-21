// open-session-bottom.spec.mjs — 「点击一个会话都应该从底部开始」（作者令 2026-12-16 01:17）
//
// Pins: opening ANY main-chat session (main/root, temp, bot) from ANY entry (list row click,
// returning from another panel/session, refresh restore) lands at the bottom: the newest row
// is fully visible above the composer.
//
// 会话阅读进度批修订（作者令 2026-12-21 10:50「切换会话，保留会话阅读进度」）：
// 上面这条裁定对两个常态不变 —— ① 贴底离开再回来（S1/S2/S3/D3）；② 重复点开当前
// 会话（显式「回最新」手势，S5/S8）。**中段离开再回来**改为回位到离开时的阅读锚
// （S4/S6/S7 按新合同重钉；机制与验收细节见 tests/session-switch-reading-position.spec.mjs）。
//
// Message-page conversations (friend/group/device): first visit (no saved position) also lands
// at the bottom (C1); a conversation that was scrolled up before leaving reopens at the saved
// reading position instead (C2 — author ruling 2026-12-17 22:10, 「改回记录我们上次查看消息的位置」).
//
// Zero-port harness (scripts/lib/visual-harness.mjs): static web tree served from disk,
// MockWS feeds the real ws.js dispatch path; the mock answers getHistory with the
// requestId echoed (matchHistoryResponse requires it).
//
// Run: node tests/open-session-bottom.spec.mjs

import assert from 'node:assert/strict';
import { createSession, settle, loadPlaywright } from '../scripts/lib/visual-harness.mjs';

const ROOT = 'sess-root-main';
const TEMP = 'sess-temp-1';
const BOT = 'bot-sess-b1';
const NOW = 1797000000000;

function makeHistory(sid, count) {
  return Array.from({ length: count }, (_, i) => (i % 2 === 0
    ? { type: 'user', text: `${sid} USER_${i} 一行用来把会话撑出多屏滚动区域的文字。`.repeat(2), timestamp: NOW + i * 60000 }
    : { type: 'ai', text: `${sid} AI_${i} 对应的回复内容，同样带足量文字保证行高稳定。`.repeat(2), timestamp: NOW + i * 60000 + 1000 }));
}

const HISTORIES = {
  [ROOT]: makeHistory(ROOT, 60),
  [TEMP]: makeHistory(TEMP, 60),
  [BOT]: makeHistory(BOT, 60),
};

const SESSIONS = [
  { id: ROOT, name: 'Nebula', agentName: 'Nebula', updatedAt: NOW + 10 },
  { id: TEMP, name: '临时对话', sessionKind: 'temp', agentName: 'Nebula', updatedAt: NOW + 9, lastPreview: '临时会话预览', lastMessageAt: NOW + 9 },
  { id: BOT, name: '小助手', sessionKind: 'bot', botId: 'b1', agentName: 'Nebula', updatedAt: NOW + 8, lastPreview: 'Bot 会话预览', lastMessageAt: NOW + 8 },
];

const CONFIG = {
  llm: { providers: {} },
  features: { bot: true, friends: true },
};

const NEBLINK_STATUS = {
  loggedIn: true,
  device: { deviceId: 'd1', id: 'd1', name: 'This Device', platform: 'windows', userDescription: '', avatarUrl: '' },
  peers: [],
};

// Friends API mock seed: an empty but successful roster keeps the messages list out of
// the error state, so the bot/temp session rows are rendered.
const FM_SEED = {
  self: { userId: 'me', username: 'me', email: 'me@example.com', displayName: 'Me', avatar: '' },
  users: [],
  friends: [],
  incoming: [],
  outgoing: [],
  conversations: [],
  messages: {},
  groups: [],
  groupInvites: [],
  groupMembers: {},
};

const playwright = loadPlaywright().mod;
const browser = await playwright.chromium.launch({ headless: true });

function log(...args) { console.log(...args); }

async function boot({ mobile, fmSeed = FM_SEED }) {
  const s = await createSession(browser, {
    width: mobile ? 390 : 1440,
    height: mobile ? 844 : 900,
    isMobile: mobile,
    hasTouch: mobile,
    userAgent: mobile
      ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
      : undefined,
    colorScheme: 'light',
    apiStubs: {
      '/api/neblink/status': { body: NEBLINK_STATUS },
      '/api/bots': { body: { bots: [] } },
      '/api/nf-authcheck': { status: 204 },
    },
  });
  const { page } = s;
  await page.addInitScript((seed) => {
    try {
      localStorage.setItem('fm_api_mock', '1');
      localStorage.setItem('fm_api_mock_seed', seed);
      localStorage.setItem('fm_api_mock_delay', '0');
      localStorage.setItem('nebfow_locale', 'zh-CN');
    } catch { /* ignore */ }
  }, JSON.stringify(fmSeed));
  await page.goto('http://localhost:8765/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__wsMock, null, { timeout: 20000 });
  await page.evaluate((histories) => {
    window.__H = histories;
    const ws = window.__wsMock;
    const origSend = ws.send.bind(ws);
    ws.send = (data) => {
      origSend(data);
      let f = null;
      try { f = JSON.parse(data); } catch { return; }
      if (!f || typeof f !== 'object' || f.type !== 'getHistory') return;
      const all = window.__H[f.sessionId] || [];
      const limit = Number(f.limit) > 0 ? Number(f.limit) : 20;
      const before = f.beforeIndex != null ? Number(f.beforeIndex) : all.length;
      const offset = Math.max(0, before - limit);
      const messages = all.slice(offset, before);
      const frame = {
        type: 'historyPage',
        sessionId: f.sessionId,
        requestId: f.requestId,
        status: 'ok',
        messages,
        offset,
        total: all.length,
        hasMore: offset > 0,
        pageFingerprint: {
          total: all.length,
          offset,
          pageLen: messages.length,
          last: messages.length ? offset + messages.length - 1 : -1,
          lastAt: messages.length ? messages[messages.length - 1].timestamp : 0,
        },
      };
      if (f.beforeIndex != null) frame.requestedBeforeIndex = f.beforeIndex;
      setTimeout(() => {
        try { ws.onmessage && ws.onmessage({ data: JSON.stringify(frame) }); } catch { /* closed */ }
      }, 0);
    };
  }, HISTORIES);
  await page.evaluate(() => {
    window.__wsMock.readyState = 1;
    if (window.__wsMock.onopen) window.__wsMock.onopen();
  });
  await page.waitForTimeout(200);
  await s.frame({ type: 'sessionList', sessionId: ROOT, activeId: ROOT, folders: [], sessions: SESSIONS });
  await s.frame({
    type: 'configData',
    config: JSON.stringify(CONFIG),
    configured: true,
    onboarding: 'done',
  });
  await page.waitForFunction(async (sid) => {
    const st = (await import('/js/state.js')).default;
    return st.activeSessionId === sid && st.ws && st.ws.readyState === 1;
  }, ROOT, { timeout: 15000 });
  if (mobile) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
  }
  await page.waitForSelector('#chat .row', { timeout: 15000 });
  if (mobile) await enterMobileChat(page);
  await page.waitForTimeout(600);
  return s;
}

async function enterMobileChat(page) {
  await page.evaluate(async () => {
    const m = await import('/js/mobile/navController.js');
    m.focusMobileChatDock();
  });
  await page.waitForFunction(() => {
    const main = document.getElementById('main');
    return !!main && !document.querySelector('#mobile-pages .mobile-page.live');
  }, null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(150);
}

async function chatMetrics(page) {
  return page.evaluate(() => {
    const chat = document.getElementById('chat');
    const rows = chat.querySelectorAll('.row');
    const last = rows[rows.length - 1] || null;
    const input = document.getElementById('input-area');
    const chatRect = chat.getBoundingClientRect();
    const lastRect = last ? last.getBoundingClientRect() : null;
    const inputRect = input ? input.getBoundingClientRect() : null;
    return {
      scrollTop: Math.round(chat.scrollTop * 100) / 100,
      scrollHeight: chat.scrollHeight,
      clientHeight: chat.clientHeight,
      maxScroll: Math.round((chat.scrollHeight - chat.clientHeight) * 100) / 100,
      gap: Math.round((chat.scrollHeight - chat.clientHeight - chat.scrollTop) * 100) / 100,
      rows: rows.length,
      lastText: last ? (last.innerText || '').trim().slice(0, 40) : '',
      lastBottomVsChatBottom: lastRect ? Math.round((lastRect.bottom - chatRect.bottom) * 100) / 100 : null,
      lastBottomVsInputTop: lastRect && inputRect ? Math.round((lastRect.bottom - inputRect.top) * 100) / 100 : null,
    };
  });
}

async function userIdleState(page) {
  return page.evaluate(async () => {
    const v = (await import('/js/chatView.js')).activeView;
    return {
      userPausedFollow: !!v?.stream?.userPausedFollow,
      scrollSnapped: !!v?.stream?.scrollSnapped,
    };
  });
}

// ── 会话阅读进度批（2026-12-21）辅助：主聊天窗的已存锚读数与视口锚采集 ──────
async function storedSessionPos(page, sid) {
  return page.evaluate((key) => {
    try {
      return JSON.parse(localStorage.getItem('nebflow.sessionReadingPositions.v1') || '{}')[key] || null;
    } catch { return null; }
  }, sid);
}

/** 视口顶边锚 = 首个（部分）可见的 data-mid 行（与 chat/readingPosition.js 同判据）。 */
async function chatAnchorOf(page) {
  return page.evaluate(() => {
    const chat = document.getElementById('chat');
    const cr = chat.getBoundingClientRect();
    for (const el of chat.querySelectorAll('.row[data-mid]')) {
      const r = el.getBoundingClientRect();
      if (r.height <= 0) continue;
      if (r.bottom > cr.top + 0.5) {
        return { found: true, mid: el.getAttribute('data-mid'), offset: Math.round((r.top - cr.top) * 100) / 100 };
      }
    }
    return { found: false };
  });
}

/** 等回位收敛：锚行到视口顶边的偏移 ±6px（settleAnchor 武装窗收敛后读数稳定）。 */
async function waitChatRestore(page, want, timeout = 15000) {
  await page.waitForFunction((w) => {
    const chat = document.getElementById('chat');
    const cr = chat.getBoundingClientRect();
    const esc = (window.CSS && typeof CSS.escape === 'function') ? CSS.escape(w.mid) : w.mid;
    const el = chat.querySelector(`.row[data-mid="${esc}"]`);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return Math.abs((r.top - cr.top) - w.offset) <= 6;
  }, want, { timeout, polling: 150 });
  return chatAnchorOf(page);
}

async function scrollUpUser(page, px = 900) {
  const chat = page.locator('#chat');
  await chat.hover();
  await page.mouse.wheel(0, -px);
  await page.waitForTimeout(250);
  const m = await chatMetrics(page);
  assert.ok(m.gap > 150, `precondition: user scrolled up (gap=${m.gap})`);
  const st = await userIdleState(page);
  assert.equal(st.userPausedFollow, true, 'precondition: wheel up pauses follow');
  return m;
}

async function openMessagesTab(page, mobile) {
  if (mobile) {
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await page.waitForFunction(() => {
      const sec = document.querySelector('#mobile-pages .mobile-page[data-page="messages"]');
      return !!sec && sec.classList.contains('live');
    }, null, { timeout: 10000 });
  } else {
    if (!(await page.locator('#fm-conversations .fm-conv-row').first().isVisible().catch(() => false))) {
      await page.locator('#messages-btn').click();
    }
  }
  await page.waitForTimeout(150);
}

async function clickSessionRow(page, sid) {
  const row = page.locator(`#fm-conversations .fm-conv-row[data-session-id="${sid}"]`);
  await row.waitFor({ state: 'visible', timeout: 10000 });
  await row.click();
  await page.waitForFunction(async (target) => (await import('/js/state.js')).default.activeSessionId === target, sid, { timeout: 10000 });
  await page.waitForTimeout(700);
}

async function waitChatLoaded(page, marker) {
  await page.waitForFunction((mk) => {
    const c = document.getElementById('chat');
    return c && c.textContent.includes(mk);
  }, marker, { timeout: 10000 });
  await page.waitForTimeout(700);
}

function assertBottom(m, label) {
  assert.ok(m.rows > 0, `${label}: rows rendered`);
  assert.ok(m.gap <= 2, `${label}: must land at the bottom (gap=${m.gap}, scrollTop=${m.scrollTop}, max=${m.maxScroll})`);
  const last = m.lastText || '';
  assert.ok(last.length > 0, `${label}: newest row renders`);
  if (m.lastBottomVsInputTop != null) {
    assert.ok(m.lastBottomVsInputTop <= 2, `${label}: newest row clear of composer (bottom-vs-input=${m.lastBottomVsInputTop})`);
  }
}

const results = [];
function record(name, data) {
  results.push({ name, ...data });
  log(`[read] ${name} ${JSON.stringify(data)}`);
}

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    log(`PASS  ${name}`);
  } catch (e) {
    failures += 1;
    log(`FAIL  ${name} — ${e.message}`);
  }
}

export {};

for (const mobile of [true, false]) {
  const tag = mobile ? 'mobile-390x844' : 'desktop-1440x900';
  let s = null;
  try {
    s = await boot({ mobile });
    const { page } = s;

    // ── S1: main/root session boots at the bottom ──────────────────────────
    await check(`${tag} S1 main session boots at bottom`, async () => {
      const m = await chatMetrics(page);
      record(`${tag}-S1-root-boot`, m);
      assertBottom(m, 'root boot');
    });

    // ── S2: scroll up in root -> open temp row -> bottom ───────────────────
    await check(`${tag} S2 root scrolled up -> click temp session -> bottom`, async () => {
      await scrollUpUser(page);
      await openMessagesTab(page, mobile);
      await clickSessionRow(page, TEMP);
      await waitChatLoaded(page, `${TEMP} AI_59`);
      const m = await chatMetrics(page);
      const st = await userIdleState(page);
      record(`${tag}-S2-root-to-temp`, { ...m, ...st });
      assertBottom(m, 'root->temp');
    });

    // ── S3: scroll up in temp -> open bot row -> bottom ────────────────────
    await check(`${tag} S3 temp scrolled up -> click bot session -> bottom`, async () => {
      await scrollUpUser(page);
      await openMessagesTab(page, mobile);
      await clickSessionRow(page, BOT);
      await waitChatLoaded(page, `${BOT} AI_59`);
      const m = await chatMetrics(page);
      const st = await userIdleState(page);
      record(`${tag}-S3-temp-to-bot`, { ...m, ...st });
      assertBottom(m, 'temp->bot');
    });

    // ── S4: scroll up in bot -> reopen temp (cache hit) ─────────────────────
    // 会话阅读进度批（作者 2026-12-21 10:50）：temp 在 S3 中段离开时已存锚 ⇒
    // 重开（缓存命中腿）回位到已存锚点，不再落底；「贴底离开再回来仍落底」
    // 由 S3 钉。缓存重放与回位驱动共用同一条初载腿 —— 本档兼钉两者不互搏。
    await check(`${tag} S4 bot scrolled up -> reopen cached temp session -> restores saved position`, async () => {
      await scrollUpUser(page);
      await openMessagesTab(page, mobile);
      await clickSessionRow(page, TEMP);
      await page.waitForFunction((mk) => document.getElementById('chat').textContent.includes(mk), `${TEMP} AI_59`, { timeout: 10000 });
      await page.waitForTimeout(120);
      const early = await chatMetrics(page);
      await page.waitForTimeout(900);
      const m = await chatMetrics(page);
      const saved = await storedSessionPos(page, TEMP);
      record(`${tag}-S4-bot-to-cached-temp`, { early, settled: m, saved });
      assert.ok(saved && saved.mid, `temp has a saved anchor from S3 (${JSON.stringify(saved)})`);
      const restored = await waitChatRestore(page, saved);
      assert.ok(restored.found && restored.mid === saved.mid, `cached reopen restores the anchor (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `cached reopen must not land at bottom (gap=${m.gap})`);
    });

    // ── S5: click the already active session row (same session) -> bottom ──
    await check(`${tag} S5 clicking active session again returns to bottom`, async () => {
      await scrollUpUser(page);
      await openMessagesTab(page, mobile);
      await clickSessionRow(page, TEMP);
      const m = await chatMetrics(page);
      const st = await userIdleState(page);
      record(`${tag}-S5-active-again`, { ...m, ...st });
      assertBottom(m, 'same session click');
    });

    // ── S6: scroll up -> refresh page restores active session ──────────────
    // 会话阅读进度批（2026-12-21）：刷新前进过中段（滚动节流落盘已存锚）⇒ 冷启动
    // 进场回位到已存锚点（与消息页/canvas「开窗恢复」同口径）；无记录时仍落底
    // （S1 钉）。落点会话归属判定（activeSessionRestore）不受影响。
    await check(`${tag} S6 page refresh restore keeps the saved reading position`, async () => {
      await scrollUpUser(page);
      await page.waitForTimeout(400);
      const anchor = await chatAnchorOf(page);
      assert.ok(anchor.found, `precondition: anchor visible before reload (${JSON.stringify(anchor)})`);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__wsMock, null, { timeout: 15000 });
      await page.evaluate((histories) => {
        window.__H = histories;
        const ws = window.__wsMock;
        const origSend = ws.send.bind(ws);
        ws.send = (data) => {
          origSend(data);
          let f = null;
          try { f = JSON.parse(data); } catch { return; }
          if (!f || f.type !== 'getHistory') return;
          const all = window.__H[f.sessionId] || [];
          const limit = Number(f.limit) > 0 ? Number(f.limit) : 20;
          const before = f.beforeIndex != null ? Number(f.beforeIndex) : all.length;
          const offset = Math.max(0, before - limit);
          const messages = all.slice(offset, before);
          const frame = {
            type: 'historyPage', sessionId: f.sessionId, requestId: f.requestId, status: 'ok',
            messages, offset, total: all.length, hasMore: offset > 0,
            pageFingerprint: { total: all.length, offset, pageLen: messages.length,
              last: messages.length ? offset + messages.length - 1 : -1,
              lastAt: messages.length ? messages[messages.length - 1].timestamp : 0 },
          };
          setTimeout(() => { try { ws.onmessage && ws.onmessage({ data: JSON.stringify(frame) }); } catch {} }, 0);
        };
      }, HISTORIES);
      await page.evaluate(() => {
        window.__wsMock.readyState = 1;
        if (window.__wsMock.onopen) window.__wsMock.onopen();
      });
      await page.waitForTimeout(150);
      await s.frame({ type: 'sessionList', sessionId: TEMP, activeId: TEMP, folders: [], sessions: SESSIONS });
      await s.frame({ type: 'configData', config: JSON.stringify(CONFIG), configured: true, onboarding: 'done' });
      await page.waitForFunction((mk) => document.getElementById('chat').textContent.includes(mk), `${TEMP} AI_59`, { timeout: 15000 });
      const restored = await waitChatRestore(page, anchor);
      const m = await chatMetrics(page);
      record(`${tag}-S6-refresh-restore`, { want: anchor, got: restored, metrics: m });
      assert.ok(restored.found && restored.mid === anchor.mid, `refresh restore keeps the anchor (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `refresh restore must not land at bottom (gap=${m.gap})`);
    });

    // ── S7: scrolled-up main -> switch away -> return to main ───────────────
    // 会话阅读进度批（作者 2026-12-21 10:50）：中段离开再回来 = 回位到离开时的
    // 锚点（新合同）；「贴底离开再回来仍落底」由 S3 钉、重复点开由 S5/S8 钉。
    await check(`${tag} S7 scrolled-up main -> switch away -> return to main -> restores position`, async () => {
      const switchTo = async (sid) => {
        await page.evaluate(async (target) => {
          const m = await import('/js/sidebar.js');
          m.switchToSession(target);
        }, sid);
        await page.waitForFunction(async (target) => (await import('/js/state.js')).default.activeSessionId === target, sid, { timeout: 10000 });
        await page.waitForTimeout(700);
        if (mobile) await enterMobileChat(page);
      };
      await switchTo(ROOT);
      await waitChatLoaded(page, `${ROOT} AI_59`);
      await scrollUpUser(page);
      await switchTo(TEMP);
      await waitChatLoaded(page, `${TEMP} AI_59`);
      await switchTo(ROOT);
      await waitChatLoaded(page, `${ROOT} AI_59`);
      const saved = await storedSessionPos(page, ROOT);
      assert.ok(saved && saved.mid, `root has a saved anchor from the scrolled-up leave (${JSON.stringify(saved)})`);
      const restored = await waitChatRestore(page, saved);
      const m = await chatMetrics(page);
      const st = await userIdleState(page);
      record(`${tag}-S7-return-to-root`, { want: saved, got: restored, ...m, ...st });
      assert.ok(restored.found && restored.mid === saved.mid, `return to root restores the anchor (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `return to root must not land at bottom (gap=${m.gap})`);
    });

    // ── S8 (desktop): click the active session row in the sidebar -> bottom ─
    if (!mobile) {
      await check(`${tag} S8 clicking active sidebar session row returns to bottom`, async () => {
        await scrollUpUser(page);
        const item = page.locator('#session-list .session-item').first();
        if (await item.count() > 0) {
          await item.click();
          await page.waitForTimeout(300);
        } else {
          await page.evaluate(async () => {
            const m = await import('/js/sidebar.js');
            m.switchToSession((await import('/js/state.js')).default.activeSessionId);
          });
          await page.waitForTimeout(300);
        }
        const m = await chatMetrics(page);
        const st = await userIdleState(page);
        record(`${tag}-S8-active-sidebar-row`, { ...m, ...st });
        assertBottom(m, 'active sidebar session click');
        assert.equal(st.userPausedFollow, false, 'follow intent resumes after re-opening the active session');
      });
    }
  } catch (e) {
    failures += 1;
    log(`FATAL ${tag} — ${e.stack || e}`);
  } finally {
    if (s) await s.close().catch(() => {});
  }
}

// ── Friend conversation (messages.js conversation window) ───────────────────
// Friend/group/device conversations are rendered by messages.js renderChatModal +
// renderMessages, a separate renderer from the Agent chat. Reopening a conversation
// that was left while scrolled up must also start at the bottom.
const SOCIAL_SEED = {
  self: { userId: 'me', username: 'me', email: 'me@example.com', displayName: 'Me', avatar: '' },
  users: [],
  friends: [
    { userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '', since: new Date(NOW).toISOString() },
    { userId: 'u-wang', neblinkId: 'wang@example.com', name: '王二', avatarUrl: '', since: new Date(NOW).toISOString() },
  ],
  incoming: [], outgoing: [],
  conversations: [
    { conversationId: 'c-lin', friend: { userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '' }, lastMessage: null, unreadCount: 0 },
    { conversationId: 'c-wang', friend: { userId: 'u-wang', neblinkId: 'wang@example.com', name: '王二', avatarUrl: '' }, lastMessage: null, unreadCount: 0 },
  ],
  messages: {
    'c-lin': Array.from({ length: 40 }, (_, i) => ({ id: 100 + i, senderId: i % 2 ? 'u-lin' : 'me', kind: 'text', body: `lin message ${i + 1}: readable text for scrolling`, createdAt: new Date(NOW - (40 - i) * 60000).toISOString() })),
    'c-wang': Array.from({ length: 8 }, (_, i) => ({ id: 500 + i, senderId: i % 2 ? 'u-wang' : 'me', kind: 'text', body: `wang message ${i + 1}: readable text`, createdAt: new Date(NOW - (8 - i) * 60000).toISOString() })),
  },
  groups: [], groupInvites: [], groupMembers: {},
};

async function flowMetrics(page) {
  return page.evaluate(() => {
    const flow = document.querySelector('.fm-flow');
    if (!flow) return { found: false };
    return {
      found: true,
      scrollTop: Math.round(flow.scrollTop * 100) / 100,
      scrollHeight: flow.scrollHeight,
      clientHeight: flow.clientHeight,
      maxScroll: Math.round((flow.scrollHeight - flow.clientHeight) * 100) / 100,
      gap: Math.round((flow.scrollHeight - flow.clientHeight - flow.scrollTop) * 100) / 100,
    };
  });
}

/** First message node whose bottom edge crosses the flow's top edge. */
async function readingAnchor(page) {
  return page.evaluate(() => {
    const flow = document.querySelector('.fm-flow');
    if (!flow) return { found: false };
    const fr = flow.getBoundingClientRect();
    for (const child of flow.children) {
      const id = child.dataset && child.dataset.messageId;
      if (!id) continue;
      const r = child.getBoundingClientRect();
      if (r.bottom > fr.top + 0.5) {
        return { found: true, id, top: Math.round((r.top - fr.top) * 100) / 100 };
      }
    }
    return { found: false };
  });
}

async function openConvRow(page, mobile, cid, marker) {
  await openMessagesTab(page, mobile);
  const row = page.locator(`#fm-conversations .fm-conv-row[data-conversation-id="${cid}"]`);
  await row.waitFor({ state: 'visible', timeout: 10000 });
  await row.click();
  await page.waitForFunction((mk) => {
    const flow = document.querySelector('.fm-flow');
    return !!flow && flow.textContent.includes(mk);
  }, marker, { timeout: 10000 });
  await page.waitForTimeout(700);
}

for (const mobile of [true, false]) {
  const tag = mobile ? 'mobile-390x844' : 'desktop-1440x900';
  let s = null;
  try {
    s = await boot({ mobile, fmSeed: SOCIAL_SEED });
    const { page } = s;
    await check(`${tag} C1 friend conversation opens at bottom`, async () => {
      await openConvRow(page, mobile, 'c-lin', 'lin message 40');
      const m = await flowMetrics(page);
      record(`${tag}-C1-friend-open`, m);
      assert.ok(m.found, 'friend flow rendered');
      assert.ok(m.gap <= 2, `friend open must land at bottom (gap=${m.gap})`);
    });
    await check(`${tag} C2 friend conversation scrolled up -> close -> reopen -> restores reading position`, async () => {
      const flow = page.locator('.fm-flow');
      await flow.hover();
      await page.mouse.wheel(0, -900);
      await page.waitForTimeout(250);
      const up = await flowMetrics(page);
      assert.ok(up.gap > 150, `precondition: friend flow scrolled up (gap=${up.gap})`);
      const before = await readingAnchor(page);
      assert.ok(before.found, 'precondition: anchor message visible at flow top');
      await page.evaluate(async () => {
        const m = await import('/js/messages.js');
        m.closeChat({ focusRow: false });
      });
      await page.waitForTimeout(400);
      await openConvRow(page, mobile, 'c-lin', 'lin message 40');
      const m = await flowMetrics(page);
      const after = await readingAnchor(page);
      record(`${tag}-C2-friend-reopen`, { up, before, reopened: m, after });
      assert.ok(m.found && m.gap > 150, `friend reopen must not land at bottom (gap=${m.gap})`);
      assert.equal(after.id, before.id, `reopen must restore the anchor message (${before.id} -> ${after.id})`);
      assert.ok(Math.abs(after.top - before.top) <= 2, `anchor top must restore within 2px (${before.top} -> ${after.top})`);
    });
  } catch (e) {
    failures += 1;
    log(`FATAL ${tag} social — ${e.stack || e}`);
  } finally {
    if (s) await s.close().catch(() => {});
  }
}

log(`\n[summary] failures=${failures} records=${results.length}`);
await browser.close();
process.exit(failures ? 1 : 0);
