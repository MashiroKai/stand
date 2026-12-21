// session-switch-reading-position.spec.mjs — 「切换会话，保留会话阅读进度」（作者令 2026-12-21 10:50）
//
// 作者原话：「我们切换会话，保留会话阅读进度，以及切换canvas标签页，保留阅读进度，
// 好像还没落实」。核实：主聊天窗此前**没有**任何按会话的阅读位记账（2026-12-16
// 01:17 裁定「点击一个会话都应该从底部开始」钉死了落底行为，open-session-bottom.spec.mjs
// S2-S8 是它的合同面）；本批在该裁定之上补「停在中段历史的读者」一条腿 —— 贴底离开
// 再回来仍落底，中段离开再回到离开时的位置（chat/readingPosition.js）。
//
// 验收口径（与消息页 C2 同构，作者 2026-12-17 22:10 裁定的姊妹件）：
//   D1/M1  会话 A 滚到中部 → 切到 B（B 无记录 ⇒ 落底，裁定不变）→ 切回 A ⇒ 回到
//          离开时的锚行 + 像素偏移（锚 = 首个带 data-mid 的可见行，±6px）；
//   D2     深锚（滚到会话顶，旧页已按补页链装载）→ 切走再切回 ⇒ 驱动沿 beforeIndex
//          补页链拉到锚点页再落位（分页恢复，不与上滑回跳类修复冲突）；
//   D3/M3  贴底离开 → 切回 ⇒ 仍落底（2026-12-16 裁定对常态不变）；
//   D4     重复点开当前会话（显式「回最新」手势）⇒ 落底 + 已存锚清账；
//   D5/M5  滚到中段 → 整页刷新 ⇒ 冷启动进场回位（localStorage 持久，与消息页/
//          canvas「开窗恢复」同口径）。
//
// Zero-port harness（scripts/lib/visual-harness.mjs）：静态 web 树 + MockWS 驱动真
// ws.js；getHistory 应答回显 requestId 并按 beforeIndex 分页（补页链真实走通）。
// 手机腿 = 同一 SPA + mobile-layer（375×812，isMobile+hasTouch）。
//
// 运行：node tests/session-switch-reading-position.spec.mjs

import assert from 'node:assert/strict';
import { createSession, loadPlaywright } from '../scripts/lib/visual-harness.mjs';

const ROOT = 'sess-root-main';
const TEMP = 'sess-temp-1';
const NOW = 1797000000000;

function makeHistory(sid, count) {
  return Array.from({ length: count }, (_, i) => (i % 2 === 0
    ? { type: 'user', text: `${sid} USER_${i} 一行用来把会话撑出多屏滚动区域的文字。`.repeat(2), timestamp: NOW + i * 60000 }
    : { type: 'ai', text: `${sid} AI_${i} 对应的回复内容，同样带足量文字保证行高稳定。`.repeat(2), timestamp: NOW + i * 60000 + 1000 }));
}

const HISTORIES = {
  [ROOT]: makeHistory(ROOT, 140),
  [TEMP]: makeHistory(TEMP, 60),
};

const SESSIONS = [
  { id: ROOT, name: 'Nebula', agentName: 'Nebula', updatedAt: NOW + 10 },
  { id: TEMP, name: '临时对话', sessionKind: 'temp', agentName: 'Nebula', updatedAt: NOW + 9, lastPreview: '临时会话预览', lastMessageAt: NOW + 9 },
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

const FM_SEED = {
  self: { userId: 'me', username: 'me', email: 'me@example.com', displayName: 'Me', avatar: '' },
  users: [], friends: [], incoming: [], outgoing: [],
  conversations: [], messages: {}, groups: [], groupInvites: [], groupMembers: {},
};

const playwright = loadPlaywright().mod;
const browser = await playwright.chromium.launch({ headless: true });

function log(...args) { console.log(...args); }

async function boot({ mobile }) {
  const s = await createSession(browser, {
    width: mobile ? 375 : 1440,
    height: mobile ? 812 : 900,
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
  }, JSON.stringify(FM_SEED));
  await page.goto('http://localhost:8765/', { waitUntil: 'domcontentloaded' });
  await wireHistoryMock(page, HISTORIES);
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

/** getHistory 回显 requestId 并按 beforeIndex 分页（补页链真实走通）。 */
async function wireHistoryMock(page, histories) {
  await page.waitForFunction(() => window.__wsMock, null, { timeout: 20000 });
  await page.evaluate((hist) => {
    window.__H = hist;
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
  }, histories);
  await page.evaluate(() => {
    window.__wsMock.readyState = 1;
    if (window.__wsMock.onopen) window.__wsMock.onopen();
  });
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
    return {
      scrollTop: Math.round(chat.scrollTop * 100) / 100,
      scrollHeight: chat.scrollHeight,
      clientHeight: chat.clientHeight,
      gap: Math.round((chat.scrollHeight - chat.clientHeight - chat.scrollTop) * 100) / 100,
      rows: rows.length,
      lastText: last ? (last.innerText || '').trim().slice(0, 40) : '',
    };
  });
}

/** 视口顶边锚 = 首个（部分）可见的 data-mid 行（与 chat/readingPosition.js 同判据）。 */
async function anchorOf(page) {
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

async function storedPos(page, sid) {
  return page.evaluate((key) => {
    try { return JSON.parse(localStorage.getItem('nebflow.sessionReadingPositions.v1') || '{}')[key] || null; } catch { return null; }
  }, sid);
}

async function scrollUpUser(page, px = 900) {
  const chat = page.locator('#chat');
  await chat.hover();
  await page.mouse.wheel(0, -px);
  await page.waitForTimeout(300);
  const m = await chatMetrics(page);
  assert.ok(m.gap > 150, `precondition: user scrolled up (gap=${m.gap})`);
  return m;
}

/** 滚回最底（多次下滚直到贴底；贴底 wheel-down 会自动恢复跟随意图）。 */
async function scrollDownToBottom(page) {
  const chat = page.locator('#chat');
  await chat.hover();
  for (let i = 0; i < 14; i++) {
    const m = await chatMetrics(page);
    if (m.gap <= 2) return m;
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(140);
  }
  const m = await chatMetrics(page);
  assert.ok(m.gap <= 2, `precondition: scrolled back to bottom (gap=${m.gap})`);
  return m;
}

/** 滚到会话顶并等补页链收口（offset 归零 / hasMore 断）。
 *  🔴 必须反复上滚：补页前挂带锚补偿（persistence.captureHistoryAnchor），读者钉在
 *  原行 ⇒ scrollTop 被抬回 400px 预取线之上，单发一次大滚轮只会拉到一页。 */
async function scrollToTop(page) {
  const chat = page.locator('#chat');
  await chat.hover();
  for (let i = 0; i < 14; i++) {
    const done = await page.evaluate(async () => {
      const pv = (await import('/js/chatView.js')).chatViews.primary;
      const p = pv && pv.pagination;
      return !!p && (p.offset === 0 || !p.hasMore);
    });
    if (done) break;
    await page.mouse.wheel(0, -4000);
    await page.waitForTimeout(320);
  }
  const done = await page.evaluate(async () => {
    const pv = (await import('/js/chatView.js')).chatViews.primary;
    const p = pv && pv.pagination;
    return !!p && (p.offset === 0 || !p.hasMore);
  });
  assert.ok(done, 'precondition: older-page chain exhausted (offset 0 or hasMore false)');
  await page.waitForFunction(() => !document.getElementById('chat').querySelector('.history-loader'), null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(500);
  const m = await chatMetrics(page);
  assert.ok(m.gap > 150, `precondition: parked at history top (gap=${m.gap})`);
  return m;
}

async function switchTo(page, sid, mobile) {
  await page.evaluate(async (target) => {
    const m = await import('/js/sidebar.js');
    m.switchToSession(target);
  }, sid);
  await page.waitForFunction(async (target) => (await import('/js/state.js')).default.activeSessionId === target, sid, { timeout: 10000 });
  await page.waitForTimeout(700);
  if (mobile) await enterMobileChat(page);
}

async function waitChatLoaded(page, marker) {
  await page.waitForFunction((mk) => {
    const c = document.getElementById('chat');
    return c && c.textContent.includes(mk);
  }, marker, { timeout: 15000 });
  await page.waitForTimeout(500);
}

/** 等回位收敛：锚行在视口顶边 offset ±6px（settleAnchor 武装窗收敛后读数稳定）。 */
async function waitRestore(page, want, timeout = 20000) {
  await page.waitForFunction((w) => {
    const chat = document.getElementById('chat');
    const cr = chat.getBoundingClientRect();
    const esc = (window.CSS && typeof CSS.escape === 'function') ? CSS.escape(w.mid) : w.mid;
    const el = chat.querySelector(`.row[data-mid="${esc}"]`);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return Math.abs((r.top - cr.top) - w.offset) <= 6;
  }, want, { timeout, polling: 150 });
  const now = await anchorOf(page);
  return now;
}

function assertBottom(m, label) {
  assert.ok(m.rows > 0, `${label}: rows rendered`);
  assert.ok(m.gap <= 2, `${label}: must land at the bottom (gap=${m.gap}, scrollTop=${m.scrollTop})`);
  assert.ok((m.lastText || '').length > 0, `${label}: newest row renders`);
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

// ── 桌面 1440×900 ────────────────────────────────────────────────────────────
{
  const tag = 'desktop-1440x900';
  let s = null;
  try {
    s = await boot({ mobile: false });
    const { page } = s;

    await check(`${tag} D0 fresh boot lands at bottom (no saved position)`, async () => {
      const m = await chatMetrics(page);
      record(`${tag}-D0-boot`, m);
      assertBottom(m, 'fresh boot');
    });

    await check(`${tag} D1 mid-history leave -> switch away -> back restores anchor`, async () => {
      await scrollUpUser(page, 900);
      await page.waitForTimeout(400); // 节流落盘（120ms）收口
      const anchor = await anchorOf(page);
      assert.ok(anchor.found, 'precondition: mid-history anchor row visible');
      const saved = await storedPos(page, ROOT);
      record(`${tag}-D1-leave`, { anchor, saved });
      assert.ok(saved && saved.mid === anchor.mid, `saver persisted the anchor (${JSON.stringify(saved)})`);

      await switchTo(page, TEMP, false);
      await waitChatLoaded(page, `${TEMP} AI_59`);
      const tempMetrics = await chatMetrics(page);
      record(`${tag}-D1-temp-open`, tempMetrics);
      assertBottom(tempMetrics, 'temp open (no saved position -> bottom, ruling 2026-12-16)');

      await switchTo(page, ROOT, false);
      await waitChatLoaded(page, `${ROOT} AI_139`);
      const restored = await waitRestore(page, anchor);
      const m = await chatMetrics(page);
      record(`${tag}-D1-back`, { want: anchor, got: restored, metrics: m });
      assert.ok(restored.found && restored.mid === anchor.mid, `anchor row restored (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `must NOT land at bottom (gap=${m.gap})`);
    });

    await check(`${tag} D2 deep anchor (history top) -> back restores via paging`, async () => {
      await scrollToTop(page);
      const anchor = await anchorOf(page);
      assert.ok(anchor.found, 'precondition: top anchor row visible');
      record(`${tag}-D2-leave`, anchor);

      await switchTo(page, TEMP, false);
      await waitChatLoaded(page, `${TEMP} AI_59`);
      await switchTo(page, ROOT, false);
      await waitChatLoaded(page, `${ROOT} AI_139`);
      const restored = await waitRestore(page, anchor, 25000);
      const m = await chatMetrics(page);
      record(`${tag}-D2-back`, { want: anchor, got: restored, metrics: m });
      assert.ok(restored.found && restored.mid === anchor.mid, `deep anchor restored via paging (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `must NOT land at bottom (gap=${m.gap})`);
    });

    await check(`${tag} D3 bottom leave -> back lands at bottom (ruling 2026-12-16)`, async () => {
      await scrollDownToBottom(page);
      await page.waitForTimeout(400);
      const saved = await storedPos(page, ROOT);
      record(`${tag}-D3-bottom`, { saved });
      assert.equal(saved, null, `bottom leave clears the saved anchor (${JSON.stringify(saved)})`);

      await switchTo(page, TEMP, false);
      await waitChatLoaded(page, `${TEMP} AI_59`);
      await switchTo(page, ROOT, false);
      await waitChatLoaded(page, `${ROOT} AI_139`);
      await page.waitForTimeout(1200);
      const m = await chatMetrics(page);
      record(`${tag}-D3-back`, m);
      assertBottom(m, 'bottom leave -> back');
    });

    await check(`${tag} D4 re-clicking the active session clears the anchor and lands bottom`, async () => {
      await scrollUpUser(page, 900);
      await page.waitForTimeout(400);
      const saved = await storedPos(page, ROOT);
      assert.ok(saved, `precondition: anchor saved (${JSON.stringify(saved)})`);
      await page.evaluate(async (target) => {
        const m = await import('/js/sidebar.js');
        m.switchToSession(target);
      }, ROOT);
      await page.waitForTimeout(900);
      const m = await chatMetrics(page);
      const after = await storedPos(page, ROOT);
      record(`${tag}-D4-reclick`, { metrics: m, after });
      assertBottom(m, 'same-session re-click');
      assert.equal(after, null, `explicit latest gesture clears the anchor (${JSON.stringify(after)})`);
    });

    await check(`${tag} D5 mid-history leave -> refresh -> boot restores anchor`, async () => {
      await scrollUpUser(page, 900);
      await page.waitForTimeout(400);
      const anchor = await anchorOf(page);
      assert.ok(anchor.found, 'precondition: anchor visible before reload');
      record(`${tag}-D5-leave`, anchor);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await wireHistoryMock(page, HISTORIES);
      await page.waitForTimeout(150);
      await s.frame({ type: 'sessionList', sessionId: ROOT, activeId: ROOT, folders: [], sessions: SESSIONS });
      await s.frame({ type: 'configData', config: JSON.stringify(CONFIG), configured: true, onboarding: 'done' });
      await page.waitForFunction((mk) => document.getElementById('chat').textContent.includes(mk), `${ROOT} AI_139`, { timeout: 20000 });
      const restored = await waitRestore(page, anchor, 20000);
      const m = await chatMetrics(page);
      record(`${tag}-D5-back`, { want: anchor, got: restored, metrics: m });
      assert.ok(restored.found && restored.mid === anchor.mid, `boot restores the saved anchor (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `must NOT land at bottom (gap=${m.gap})`);
    });
  } catch (e) {
    failures += 1;
    log(`FATAL ${tag} — ${e.stack || e}`);
  } finally {
    if (s) await s.close().catch(() => {});
  }
}

// ── 手机 375×812 ─────────────────────────────────────────────────────────────
{
  const tag = 'mobile-375x812';
  let s = null;
  try {
    s = await boot({ mobile: true });
    const { page } = s;

    await check(`${tag} M1 mid-history leave -> switch away -> back restores anchor`, async () => {
      await scrollUpUser(page, 900);
      await page.waitForTimeout(400);
      const anchor = await anchorOf(page);
      assert.ok(anchor.found, 'precondition: mid-history anchor row visible');
      const saved = await storedPos(page, ROOT);
      record(`${tag}-M1-leave`, { anchor, saved });
      assert.ok(saved && saved.mid === anchor.mid, `saver persisted the anchor (${JSON.stringify(saved)})`);

      await switchTo(page, TEMP, true);
      await waitChatLoaded(page, `${TEMP} AI_59`);
      const tempMetrics = await chatMetrics(page);
      record(`${tag}-M1-temp-open`, tempMetrics);
      assertBottom(tempMetrics, 'temp open (no saved position -> bottom)');

      await switchTo(page, ROOT, true);
      await waitChatLoaded(page, `${ROOT} AI_139`);
      const restored = await waitRestore(page, anchor);
      const m = await chatMetrics(page);
      record(`${tag}-M1-back`, { want: anchor, got: restored, metrics: m });
      assert.ok(restored.found && restored.mid === anchor.mid, `anchor row restored (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `must NOT land at bottom (gap=${m.gap})`);
    });

    await check(`${tag} M3 bottom leave -> back lands at bottom`, async () => {
      await scrollDownToBottom(page);
      await page.waitForTimeout(400);
      await switchTo(page, TEMP, true);
      await waitChatLoaded(page, `${TEMP} AI_59`);
      await switchTo(page, ROOT, true);
      await waitChatLoaded(page, `${ROOT} AI_139`);
      await page.waitForTimeout(1200);
      const m = await chatMetrics(page);
      record(`${tag}-M3-back`, m);
      assertBottom(m, 'bottom leave -> back (mobile)');
    });

    await check(`${tag} M5 mid-history leave -> refresh -> boot restores anchor`, async () => {
      await scrollUpUser(page, 900);
      await page.waitForTimeout(400);
      const anchor = await anchorOf(page);
      assert.ok(anchor.found, 'precondition: anchor visible before reload');
      record(`${tag}-M5-leave`, anchor);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await wireHistoryMock(page, HISTORIES);
      await page.waitForTimeout(150);
      await s.frame({ type: 'sessionList', sessionId: ROOT, activeId: ROOT, folders: [], sessions: SESSIONS });
      await s.frame({ type: 'configData', config: JSON.stringify(CONFIG), configured: true, onboarding: 'done' });
      await page.waitForFunction((mk) => document.getElementById('chat').textContent.includes(mk), `${ROOT} AI_139`, { timeout: 20000 });
      const restored = await waitRestore(page, anchor, 20000);
      const m = await chatMetrics(page);
      record(`${tag}-M5-back`, { want: anchor, got: restored, metrics: m });
      assert.ok(restored.found && restored.mid === anchor.mid, `boot restores the saved anchor (${JSON.stringify(restored)})`);
      assert.ok(m.gap > 150, `must NOT land at bottom (gap=${m.gap})`);
    });
  } catch (e) {
    failures += 1;
    log(`FATAL ${tag} — ${e.stack || e}`);
  } finally {
    if (s) await s.close().catch(() => {});
  }
}

log(`\n[summary] failures=${failures} records=${results.length}`);
await browser.close();
process.exit(failures ? 1 : 0);
