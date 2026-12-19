// messages-reading-position.spec.mjs — 「消息」页进入会话回到上次查看位置（作者 2026-12-17 22:12）
//
// 验收面（作者口径逐条）：
//   R1 首次进入（无记录）落最底部（桌面 1440 / 手机 375）。
//   R2 滚到中部 → 离开 → 再进入：回到原锚点消息（视口顶边偏移 ±2px）；滚动中节流
//      已落盘、离开时同步收口。
//   R3 锚点消息在更早一页（本地窗口只留尾部 200 条）：按既有分页链拉旧页后定位；
//      恢复完成前不闪底部（rAF 轨迹无「未载入锚点且贴底」采样）。
//   R4 记录失效（锚点消息不存在）：清记录并落最底部。
//   R5 手机宽度 375×812 同一口径（R1/R2/R3/R4）。
//   R6 未读胶囊 / 回到底部按钮 / 新消息不拽走等既有行为不变。
//   R7 群聊会话同口径（统一行为）。
//
// Run: node tests/messages-reading-position.spec.mjs
// 证据：READING_POS_EVIDENCE_DIR（缺省 .stand/tmp/last-view-position-20261217/evidence）

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSession, loadPlaywright } from '../scripts/lib/visual-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const EVIDENCE = process.env.READING_POS_EVIDENCE_DIR
  || join(ROOT, '..', '..', 'tmp', 'last-view-position-20261217', 'evidence');
mkdirSync(EVIDENCE, { recursive: true });

const ROOT_SID = 'sess-root-main';
const NOW = 1797000000000;
const STORE_KEY = 'nebflow.convReadingPositions.v1';

const NEBLINK_STATUS = {
  loggedIn: true,
  device: { deviceId: 'd1', id: 'd1', name: 'This Device', platform: 'windows', userDescription: '', avatarUrl: '' },
  peers: [],
};
const CONFIG = { llm: { providers: {} }, features: { bot: true, friends: true } };

function msg(id, senderId, body, minutesAgo) {
  return { id, senderId, kind: 'text', body, createdAt: new Date(NOW - minutesAgo * 60000).toISOString() };
}
function makeMsgs(startId, count, prefix) {
  return Array.from({ length: count }, (_, i) => msg(
    startId + i,
    i % 2 ? 'u-lin' : 'me',
    `${prefix} ${i + 1}: readable text for scroll position anchoring ${i + 1}`,
    count - i,
  ));
}

const LIN_MSGS = makeMsgs(100, 40, 'lin message');
const WANG_MSGS = makeMsgs(500, 8, 'wang message');
const BIG_MSGS = makeMsgs(1000, 320, 'big message');
const GROUP_MSGS = makeMsgs(200, 40, 'group message');

const FM_SEED = {
  self: { userId: 'me', username: 'me', email: 'me@example.com', displayName: 'Me', avatar: '' },
  users: [],
  friends: [
    { userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '', since: new Date(NOW).toISOString() },
    { userId: 'u-wang', neblinkId: 'wang@example.com', name: '王二', avatarUrl: '', since: new Date(NOW).toISOString() },
    { userId: 'u-big', neblinkId: 'big@example.com', name: '长历史', avatarUrl: '', since: new Date(NOW).toISOString() },
  ],
  incoming: [], outgoing: [],
  conversations: [
    { conversationId: 'c-lin', friend: { userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '' }, lastMessage: LIN_MSGS[LIN_MSGS.length - 1], unreadCount: 0 },
    { conversationId: 'c-wang', friend: { userId: 'u-wang', neblinkId: 'wang@example.com', name: '王二', avatarUrl: '' }, lastMessage: WANG_MSGS[WANG_MSGS.length - 1], unreadCount: 0 },
    { conversationId: 'c-big', friend: { userId: 'u-big', neblinkId: 'big@example.com', name: '长历史', avatarUrl: '' }, lastMessage: BIG_MSGS[BIG_MSGS.length - 1], unreadCount: 0 },
  ],
  messages: { 'c-lin': LIN_MSGS, 'c-wang': WANG_MSGS, 'c-big': BIG_MSGS, 'g-1': GROUP_MSGS },
  groups: [{ groupId: 'g-1', title: '项目群', role: 'owner', memberCount: 2, lastMessage: GROUP_MSGS[GROUP_MSGS.length - 1], unreadCount: 0, lastMessageId: 239, createdAt: NOW }],
  groupInvites: [],
  groupMembers: {
    'g-1': [
      { userId: 'me', username: 'me', display_name: 'Me', avatar: null, role: 'owner', joinedAt: NOW },
      { userId: 'u-lin', username: 'lin', display_name: '林小满', avatar: null, role: 'member', joinedAt: NOW },
    ],
  },
};

const playwright = loadPlaywright().mod;
const browser = await playwright.chromium.launch({ headless: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const records = [];
function record(name, data) {
  records.push({ name, ...data });
  console.log(`[read] ${name} ${JSON.stringify(data)}`);
}
async function check(name, fn) {
  try { await fn(); console.log(`PASS  ${name}`); }
  catch (e) { failures += 1; console.log(`FAIL  ${name} — ${e.message}`); }
}

async function boot({ mobile }) {
  const width = mobile ? 375 : 1440;
  const height = mobile ? 812 : 900;
  const s = await createSession(browser, {
    width,
    height,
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
      localStorage.setItem('fm_api_mock_delay', '15');
      localStorage.setItem('nebfow_locale', 'zh-CN');
      localStorage.setItem('nebflow_locale', 'zh-CN');
    } catch { /* ignore */ }
  }, JSON.stringify(FM_SEED));
  await page.goto('http://stand-fixture.test/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__wsMock, null, { timeout: 20000 });
  const ROOT_HIST = Array.from({ length: 4 }, (_, i) => ({ type: i % 2 ? 'ai' : 'user', text: `main ${i}`, timestamp: NOW + i * 1000 }));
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
        type: 'historyPage', sessionId: f.sessionId, requestId: f.requestId, status: 'ok',
        messages, offset, total: all.length, hasMore: offset > 0,
        pageFingerprint: { total: all.length, offset, pageLen: messages.length, last: messages.length ? offset + messages.length - 1 : -1, lastAt: messages.length ? messages[messages.length - 1].timestamp : 0 },
      };
      if (f.beforeIndex != null) frame.requestedBeforeIndex = f.beforeIndex;
      setTimeout(() => { try { ws.onmessage && ws.onmessage({ data: JSON.stringify(frame) }); } catch { /* closed */ } }, 0);
    };
  }, { [ROOT_SID]: ROOT_HIST });
  await page.evaluate(() => {
    window.__wsMock.readyState = 1;
    if (window.__wsMock.onopen) window.__wsMock.onopen();
  });
  await page.waitForTimeout(150);
  await s.frame({ type: 'sessionList', sessionId: ROOT_SID, activeId: ROOT_SID, folders: [], sessions: [{ id: ROOT_SID, name: 'Nebula', agentName: 'Nebula', updatedAt: NOW + 10 }] });
  await s.frame({ type: 'configData', config: JSON.stringify(CONFIG), configured: true, onboarding: 'done' });
  await page.waitForFunction(async (sid) => {
    const st = (await import('/js/state.js')).default;
    return st.activeSessionId === sid && st.ws && st.ws.readyState === 1;
  }, ROOT_SID, { timeout: 15000 });
  if (mobile) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15000 });
  }
  await page.waitForSelector('#chat .row', { timeout: 15000 });
  await page.waitForTimeout(300);
  return s;
}

async function openMessagesPanel(page, mobile) {
  if (mobile) {
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await page.waitForFunction(() => {
      const sec = document.querySelector('#mobile-pages .mobile-page[data-page="messages"]');
      return !!sec && sec.classList.contains('live');
    }, null, { timeout: 10000 });
  } else if (!(await page.locator('#fm-conversations .fm-conv-row').first().isVisible().catch(() => false))) {
    await page.locator('#messages-btn').click();
  }
  await page.waitForTimeout(200);
}

async function openConvRow(page, mobile, cid, marker) {
  await openMessagesPanel(page, mobile);
  const row = page.locator(`#fm-conversations .fm-conv-row[data-conversation-id="${cid}"]`);
  await row.waitFor({ state: 'visible', timeout: 10000 });
  await row.click();
  await page.waitForFunction(([id, mk]) => {
    const flow = document.querySelector('.fm-flow');
    return !!flow && (document.querySelector(`.fm-conv-row[data-conversation-id="${id}"]`) !== null) && flow.textContent.includes(mk);
  }, [cid, marker], { timeout: 10000 });
  await page.waitForTimeout(350);
}

async function snapshot(page) {
  return page.evaluate(() => {
    const flow = document.querySelector('.fm-flow');
    if (!flow) return { found: false };
    const fr = flow.getBoundingClientRect();
    const rows = [...flow.children].filter((el) => el.dataset && el.dataset.messageId);
    let anchor = null;
    for (const el of rows) {
      const r = el.getBoundingClientRect();
      if (r.height <= 0) continue;
      const top = r.top - fr.top;
      if (top + r.height > 0.5) {
        anchor = { id: el.dataset.messageId, top: Math.round(top * 100) / 100 };
        break;
      }
    }
    return {
      found: true,
      scrollTop: Math.round(flow.scrollTop * 100) / 100,
      scrollHeight: flow.scrollHeight,
      clientHeight: flow.clientHeight,
      maxScroll: Math.round((flow.scrollHeight - flow.clientHeight) * 100) / 100,
      gap: Math.round((flow.scrollHeight - flow.clientHeight - flow.scrollTop) * 100) / 100,
      anchor,
      count: rows.length,
      firstId: rows[0] ? rows[0].dataset.messageId : null,
      lastId: rows[rows.length - 1] ? rows[rows.length - 1].dataset.messageId : null,
    };
  });
}

async function storedPos(page, key) {
  return page.evaluate(([storeKey, k]) => {
    try {
      const all = JSON.parse(localStorage.getItem(storeKey) || '{}');
      return all[k] || null;
    } catch { return null; }
  }, [STORE_KEY, key]);
}

async function setStoredPos(page, key, value) {
  await page.evaluate(([storeKey, k, v]) => {
    const all = JSON.parse(localStorage.getItem(storeKey) || '{}');
    all[k] = v;
    localStorage.setItem(storeKey, JSON.stringify(all));
  }, [STORE_KEY, key, value]);
}

async function clearStoredPositions(page) {
  await page.evaluate((storeKey) => {
    try { localStorage.removeItem(storeKey); } catch { /* ignore */ }
  }, STORE_KEY);
}

async function closeConv(page) {
  await page.evaluate(async () => {
    const m = await import('/js/messages.js');
    m.closeChat({ focusRow: false });
  });
  await page.waitForFunction(() => !document.querySelector('.fm-modal'), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
}

async function wheelUpToMiddle(page, delta = 500) {
  const flow = page.locator('.fm-flow');
  await flow.hover();
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, -delta);
    await page.waitForTimeout(120);
    const m = await snapshot(page);
    if (m.scrollTop > 180 && m.gap > 260) break;
  }
  await sleep(250);
  const m = await snapshot(page);
  assert.ok(m.found && m.anchor, 'flow rendered with visible message anchor');
  assert.ok(m.scrollTop > 100, `scrolled away from top (scrollTop=${m.scrollTop})`);
  assert.ok(m.gap > 150, `scrolled away from bottom (gap=${m.gap})`);
  return m;
}

async function waitAnchor(page, expectedId, expectedTop, timeout = 7000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await snapshot(page);
    if (last.found && last.anchor && last.anchor.id === String(expectedId)
      && Math.abs(last.anchor.top - expectedTop) <= 2) return last;
    await sleep(100);
  }
  throw new Error(`anchor ${expectedId} top ${expectedTop}±2 not restored; last=${JSON.stringify(last)}`);
}

async function pillState(page) {
  return page.evaluate(() => {
    const p = document.querySelector('.fm-modal > .scroll-new-pill');
    if (!p) return { found: false };
    const hidden = p.classList.contains('hidden');
    const cs = getComputedStyle(p);
    return {
      found: true,
      hidden,
      visible: !hidden && cs.visibility !== 'hidden' && cs.display !== 'none',
      text: (p.textContent || '').trim(),
      count: p.dataset.unread,
    };
  });
}

async function shot(page, name) {
  await page.screenshot({ path: join(EVIDENCE, name), animations: 'disabled' });
}

async function runViewport(tag, mobile) {
  let s = null;
  try {
    s = await boot({ mobile });
    const { page } = s;

    // ── R1 + R2: 首次进入落底；上滑到中部 → 离开 → 再进入恢复锚点 ──────────
    await check(`${tag} R1 first open (no record) lands at bottom`, async () => {
      await clearStoredPositions(page);
      await openConvRow(page, mobile, 'c-lin', 'lin message 40');
      await sleep(600);
      const m = await snapshot(page);
      record(`${tag}-R1-first-open`, m);
      assert.ok(m.found && m.count > 0, 'messages rendered');
      assert.ok(m.gap <= 2, `first open must land at bottom (gap=${m.gap})`);
      await shot(page, `${tag}-1-enter-bottom.png`);
    });

    await check(`${tag} R2 scroll middle -> leave -> reopen restores anchor (±2px)`, async () => {
      const before = await wheelUpToMiddle(page, mobile ? 420 : 600);
      assert.ok(before.gap > 150, `precondition: middle position (gap=${before.gap})`);
      await sleep(350); // throttled scroll save
      const saved = await storedPos(page, 'c-lin');
      record(`${tag}-R2-saved`, { anchor: before.anchor, stored: saved, scrollTop: before.scrollTop, gap: before.gap });
      await shot(page, `${tag}-2-scrolled-middle.png`);

      await closeConv(page);
      await shot(page, `${tag}-3-left-list.png`);
      await openConvRow(page, mobile, 'c-lin', 'lin message 40');
      const restored = await waitAnchor(page, before.anchor.id, before.anchor.top, 8000);
      record(`${tag}-R2-reopened`, { restored, expected: before.anchor, saved });
      assert.ok(restored.gap > 100, `reopen must not snap to bottom (gap=${restored.gap})`);
      assert.ok(String(restored.anchor.id) === String(before.anchor.id), `anchor id restored (${restored.anchor.id})`);
      assert.ok(Math.abs(restored.anchor.top - before.anchor.top) <= 2, `anchor top offset within ±2px (${restored.anchor.top} vs ${before.anchor.top})`);
      assert.ok(saved && String(saved.messageId) === String(before.anchor.id), `scroll throttle saved the top anchor (stored=${JSON.stringify(saved)}, anchor=${before.anchor.id})`);
      assert.ok(Math.abs(Number(saved.offset) - before.anchor.top) <= 2, `saved offset matches viewport top (${saved.offset} vs ${before.anchor.top})`);
      await sleep(350);
      await shot(page, `${tag}-4-reentered-restored.png`);
      await closeConv(page);
    });

    // ── R3: 锚点在更早一页（本地窗口只留尾 200）→ 拉页定位 + 无底部闪现 ──────
    await check(`${tag} R3 anchor on older page pulls page and locates without bottom flash`, async () => {
      await clearStoredPositions(page);
      await openConvRow(page, mobile, 'c-big', 'big message 320');
      await sleep(700);
      const first = await snapshot(page);
      assert.ok(first.gap <= 2, `c-big first open lands at bottom (gap=${first.gap})`);
      assert.equal(first.firstId, '1120', `tail page starts at 1120 (firstId=${first.firstId})`);
      // #5519 批 1b：旧按钮行退役 ⇒ 滚到顶自动加载更早一页（共享指示 loading/end）
      await page.evaluate(() => {
        const flow = document.querySelector('.fm-flow');
        flow.scrollTop = 0;
        flow.dispatchEvent(new Event('scroll', { bubbles: true }));
      });
      await page.waitForFunction(() => {
        const flow = document.querySelector('.fm-flow');
        return !!flow && flow.textContent.includes('big message 1:');
      }, null, { timeout: 10000 });
      await sleep(500);
      // 把锚点消息 1060 放到视口顶边 +6px（小于行间距 ⇒ 前一条底边已越过顶边），
      // 模拟阅读到更早页中部。
      await page.evaluate(() => {
        const flow = document.querySelector('.fm-flow');
        const node = flow.querySelector('.fm-msg[data-message-id="1060"]');
        const fr = flow.getBoundingClientRect();
        const nr = node.getBoundingClientRect();
        flow.scrollTop += (nr.top - fr.top) - 6;
        flow.dispatchEvent(new Event('scroll'));
      });
      await sleep(400);
      const before = await snapshot(page);
      record(`${tag}-R3-before-leave`, { anchor: before.anchor, scrollTop: before.scrollTop, gap: before.gap, count: before.count });
      assert.ok(before.anchor && before.anchor.id === '1060', `anchor set to 1060 (${JSON.stringify(before.anchor)})`);
      assert.ok(Math.abs(before.anchor.top - 6) <= 2, `anchor at +6px (${before.anchor.top})`);
      await sleep(250);
      const saved = await storedPos(page, 'c-big');

      await closeConv(page);
      // 轨迹：恢复完成前不得出现「视口已在底部」的采样（锚点未载入时）。
      await page.evaluate(() => {
        window.__rpTrace = [];
        const tick = () => {
          const f = document.querySelector('.fm-flow');
          if (f && f.scrollHeight > f.clientHeight + 2) {
            window.__rpTrace.push({
              gap: Math.round(f.scrollHeight - f.clientHeight - f.scrollTop),
              hasAnchor: !!f.querySelector('.fm-msg[data-message-id="1060"]'),
            });
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await openConvRow(page, mobile, 'c-big', 'big message 320');
      const restored = await waitAnchor(page, '1060', before.anchor.top, 10000);
      record(`${tag}-R3-reopened`, { restored, count: restored.count, firstId: restored.firstId, saved });
      assert.ok(restored.firstId === '1000', `older page loaded on reopen (firstId=${restored.firstId})`);
      assert.ok(Math.abs(restored.anchor.top - before.anchor.top) <= 2, `anchor restored ±2px (${restored.anchor.top} vs ${before.anchor.top})`);
      assert.ok(saved && String(saved.messageId) === '1060', `saved older-page anchor (${JSON.stringify(saved)})`);
      await sleep(400);
      const trace = await page.evaluate(() => window.__rpTrace || []);
      const bottomFlashes = trace.filter((t) => !t.hasAnchor && t.gap <= 2);
      record(`${tag}-R3-trace`, { samples: trace.length, bottomFlashes: bottomFlashes.length, first: trace.slice(0, 3), last: trace.slice(-3) });
      assert.equal(bottomFlashes.length, 0, `no bottom flash before restore (${bottomFlashes.length} samples)`);
      await shot(page, `${tag}-5-older-page-restored.png`);
      await closeConv(page);
    });

    // ── R4: 记录失效（锚点消息不存在）→ 清记录并落底 ────────────────────────
    await check(`${tag} R4 invalid record falls back to bottom and clears record`, async () => {
      await clearStoredPositions(page);
      await setStoredPos(page, 'c-lin', { messageId: '424242', offset: -20, updatedAt: Date.now() });
      await openConvRow(page, mobile, 'c-lin', 'lin message 40');
      await sleep(1200);
      const m = await snapshot(page);
      const left = await storedPos(page, 'c-lin');
      record(`${tag}-R4-invalid`, { m, storedAfter: left });
      assert.ok(m.gap <= 2, `invalid record falls back to bottom (gap=${m.gap})`);
      assert.equal(left, null, `invalid record cleared (stored=${JSON.stringify(left)})`);
      await closeConv(page);
    });

    // ── R6: 回到底部按钮 / 新消息胶囊 / 到达不拽走 ───────────────────────────
    await check(`${tag} R6 back-to-bottom and unread pill behavior unchanged`, async () => {
      await clearStoredPositions(page);
      await openConvRow(page, mobile, 'c-lin', 'lin message 40');
      await sleep(400);
      // 滚离底部（无未读）⇒ 回到底部胶囊在场；点击回底并隐藏。
      await wheelUpToMiddle(page, mobile ? 380 : 500);
      await sleep(250);
      const p1 = await pillState(page);
      record(`${tag}-R6-pill-back`, p1);
      assert.ok(p1.visible && p1.text === '回到底部', `back-to-bottom pill visible ("${p1.text}")`);
      await page.locator('.fm-modal > .scroll-new-pill:not(.hidden)').click({ force: true });
      await sleep(700);
      const afterClick = await snapshot(page);
      const p1b = await pillState(page);
      assert.ok(afterClick.gap <= 2, `click returns to bottom (gap=${afterClick.gap})`);
      assert.ok(!p1b.visible, 'pill hidden after returning to bottom');

      // 再滚离 ⇒ 新消息到达不拽走视口；胶囊换成未读档；点击跳到未读。
      const up = await wheelUpToMiddle(page, mobile ? 380 : 500);
      await s.frame({
        type: 'friend_event', event: 'message_new', conversationId: 'c-lin', messageId: 9001,
        senderId: 'u-lin', kind: 'text', body: 'new while reading up', createdAt: new Date().toISOString(),
      });
      await sleep(500);
      const afterArrive = await snapshot(page);
      const p2 = await pillState(page);
      record(`${tag}-R6-pill-unread`, { p2, upTop: up.scrollTop, afterTop: afterArrive.scrollTop, gap: afterArrive.gap });
      assert.ok(Math.abs(afterArrive.scrollTop - up.scrollTop) <= 2, `new message does not drag viewport (${afterArrive.scrollTop} vs ${up.scrollTop})`);
      assert.ok(p2.visible && p2.count === '1', `unread pill shows 1 (visible=${p2.visible}, count=${p2.count}, text=${p2.text})`);
      await page.locator('.fm-modal > .scroll-new-pill:not(.hidden)').click({ force: true });
      await sleep(700);
      const afterJump = await snapshot(page);
      const p2b = await pillState(page);
      const unreadVisible = await page.evaluate(() => {
        const flow = document.querySelector('.fm-flow');
        const row = flow && flow.querySelector('.fm-msg[data-message-id="9001"]');
        if (!flow || !row) return false;
        const fr = flow.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        return rr.top >= fr.top - 2 && rr.bottom <= fr.bottom + 2;
      });
      record(`${tag}-R6-pill-jump`, { afterJump, p2b, unreadVisible });
      assert.ok(unreadVisible, 'click jumps to first unread row (fully visible)');
      assert.ok(!p2b.visible, 'pill hidden after unread jump');
      await closeConv(page);
    });

    // ── R7: 群聊会话同口径（统一行为）──────────────────────────────────────
    await check(`${tag} R7 group conversation restores its own reading position`, async () => {
      await clearStoredPositions(page);
      await page.evaluate(async () => {
        const m = await import('/js/messages.js');
        await m.openConversation('g-1', null);
      });
      await page.waitForFunction(() => {
        const flow = document.querySelector('.fm-flow');
        return !!flow && flow.textContent.includes('group message 40');
      }, null, { timeout: 10000 });
      await sleep(650);
      const first = await snapshot(page);
      assert.ok(first.gap <= 2, `group first open bottom (gap=${first.gap})`);
      const before = await wheelUpToMiddle(page, mobile ? 420 : 600);
      await sleep(350);
      await closeConv(page);
      await page.evaluate(async () => {
        const m = await import('/js/messages.js');
        await m.openConversation('g-1', null);
      });
      const restored = await waitAnchor(page, before.anchor.id, before.anchor.top, 8000);
      record(`${tag}-R7-group`, { before: before.anchor, restored: restored.anchor });
      assert.ok(Math.abs(restored.anchor.top - before.anchor.top) <= 2, `group anchor restored ±2px (${restored.anchor.top} vs ${before.anchor.top})`);
      await closeConv(page);
    });

    // ── R8: 设备会话同口径（legacy dropbox 历史，统一行为）─────────────────
    await check(`${tag} R8 device conversation restores its own reading position`, async () => {
      await clearStoredPositions(page);
      const device = { deviceId: 'dev-kai', deviceName: 'KAI', platform: 'windows', online: true };
      const openDevice = async () => {
        await page.evaluate(async (d) => {
          const m = await import('/js/messages.js');
          m.openDeviceChat(d);
        }, device);
      };
      await openDevice();
      await sleep(350);
      await s.frame({
        type: 'dropbox-history', deviceId: 'dev-kai',
        messages: Array.from({ length: 30 }, (_, i) => ({
          msgId: `d-${i + 1}`, kind: 'text', direction: i % 2 ? 'in' : 'out',
          ts: NOW - (30 - i) * 60000, text: `device message ${i + 1}: readable text`, status: 'done',
        })),
      });
      await page.waitForFunction(() => {
        const f = document.querySelector('.fm-flow');
        return !!f && f.textContent.includes('device message 30');
      }, null, { timeout: 10000 });
      await sleep(700);
      const first = await snapshot(page);
      assert.ok(first.gap <= 2, `device first open bottom (gap=${first.gap})`);
      const before = await wheelUpToMiddle(page, mobile ? 420 : 600);
      await sleep(350);
      await closeConv(page);
      await openDevice();
      const restored = await waitAnchor(page, before.anchor.id, before.anchor.top, 8000);
      record(`${tag}-R8-device`, { before: before.anchor, restored: restored.anchor, count: restored.count });
      assert.ok(Math.abs(restored.anchor.top - before.anchor.top) <= 2, `device anchor restored ±2px (${restored.anchor.top} vs ${before.anchor.top})`);
      await closeConv(page);
    });
  } catch (e) {
    failures += 1;
    console.log(`FATAL ${tag} — ${e.stack || e}`);
  } finally {
    if (s) await s.close().catch(() => {});
  }
}

for (const [tag, mobile] of [['desktop-1440', false], ['mobile-375', true]]) {
  await runViewport(tag, mobile);
}

console.log(`\n[summary] failures=${failures} records=${records.length} evidence=${EVIDENCE}`);
await browser.close();
process.exit(failures ? 1 : 0);
