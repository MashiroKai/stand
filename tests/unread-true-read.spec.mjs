import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

// 真未读批（2026-12-12 作者三项裁定）验收：G1–G6 各一条，桌面 1280×860 + 手机 390×844。
//
// 夹具协议与 tests/unread-jump-earliest-top.spec.mjs 同源（历史帧：行类 `ai` /
// `status:'ok'` / `requestId` 回显 / `pageFingerprint`）—— 那是现行客户端的唯一
// 在途历史请求追踪口径，缺一项就停在「加载中」。
const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const BOT_SID = 'bot-sess-bot-default';
const HISTORY_ROWS = 14;

/** 主会话历史帧：每轮「用户问 + 长回答」，用来撑出可滚动高度并留出离底空间。 */
function historyFrames() {
  const hist = [];
  for (let i = 1; i <= HISTORY_ROWS; i++) {
    hist.push({ type: 'user', text: `历史提问 ${i}`, timestamp: 1700000000000 + i * 2000 });
    hist.push({ type: 'ai', text: `历史回答 ${i}：` + '这是一段用于撑开滚动区高度的回答正文。'.repeat(10), timestamp: 1700000000000 + i * 2000 + 1000 });
  }
  return hist;
}

async function bootApp(page, viewport) {
  await page.setViewportSize(viewport);
  const bots = [{
    id: 'bot-default', name: 'Stand', intro: '默认助手', sessionId: BOT_SID,
    avatar: { color: '#10b981', pattern: [] }, avatarUrl: null, isDefault: true,
    projectIds: [], plugins: [], updatedAt: 1700000000000,
  }];
  const sessions = [{
    id: BOT_SID, name: bots[0].name, sessionKind: 'bot', botId: bots[0].id,
    createdAt: 1700000000000, updatedAt: 1700000000000, lastMessageAt: 1700000000000, lastPreview: '你好',
  }];
  const mockSeed = {
    self: { userId: 'kai-1', neblinkId: 'nb-kai', name: 'Kai', avatarUrl: '' },
    friends: [], incoming: [], outgoing: [], conversations: [], messages: {}, groups: [], groupInvites: [], groupMembers: {},
  };
  await page.addInitScript(({ seedJson }) => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('neblink_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('fm_api_mock', '1');
    localStorage.setItem('fm_api_mock_seed', seedJson);
    localStorage.setItem('fm_api_mock_delay', '0');
    localStorage.setItem('stand_sw', '0');
    localStorage.setItem('nebflow_theme', 'light');
    localStorage.removeItem('session_unread_counts');
    localStorage.removeItem('nfSessionHistCacheV1');
    localStorage.removeItem('marked_unread');
  }, { seedJson: JSON.stringify(mockSeed) });

  /** @type {any[]} 本用例存活的 WS 连接（帧注入用）。 */
  const sockets = [];
  await page.routeWebSocket(/\/ws/, (ws) => {
    sockets.push(ws);
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{"friends":false}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', activeId: BOT_SID, sessions, folders: [] }));
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'getConfig') sendConfig();
        else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
        else if (msg.type === 'getPendingAsks') {
          ws.send(JSON.stringify({ type: 'pendingAsksSnapshot', asks: [], covers: ['askUser', 'askPermission'] }));
        } else if ((msg.type === 'getHistory' || msg.type === 'subscribeSession') && typeof msg.beforeIndex !== 'number') {
          const hist = historyFrames();
          ws.send(JSON.stringify({
            type: 'historyPage',
            status: 'ok',
            sessionId: msg.sessionId,
            messages: hist,
            total: hist.length,
            offset: 0,
            hasMore: false,
            ...(msg.requestId ? { requestId: msg.requestId } : {}),
            pageFingerprint: { total: hist.length, offset: 0, pageLen: hist.length, last: hist.length - 1, lastAt: hist[hist.length - 1].timestamp },
          }));
        }
      } catch (_) {}
    });
    ws.send(JSON.stringify({ type: 'serverConfig', version: 'test', thinkMode: 'medium', thinking: 'medium' }));
    sendConfig();
    sendSessions();
  });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/api/neblink/status') return route.fulfill({ json: { loggedIn: true, userId: 'kai-1', device: { id: 'dev-1', displayName: 'Kai' }, peers: [] } });
    if (p === '/api/bots') return route.fulfill({ json: { bots } });
    if (p === '/api/sessions') return route.fulfill({ json: { sessions } });
    if (p.startsWith('/api/')) return route.fulfill({ json: {} });
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const file = normalize(join(web, rel));
    if (!file.startsWith(normalize(web))) return route.fulfill({ status: 403, body: '' });
    try {
      return route.fulfill({ status: 200, contentType: mime[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: '' });
    }
  });

  await page.goto('http://127.0.0.1/');
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await page.waitForTimeout(500);
  // 手机层进场（批 A 2026-12-13）：应用真实入口 = `uiBridge.focusMobileChatDock`
  // （js/mobile/navController.js:3461 → openMobileChat）。不进这一步就停在 `.live` 的
  // 「消息」根页（不透明全屏 z=156）上 —— 聊天根被整层盖住，胶囊看不见、坐标点击
  // 落在别页上（改前正是靠 `el.click()` 绕过遮挡才「通过」）。桌面无手机层，零命中。
  if (await page.evaluate(() => document.body.classList.contains('mobile-layer'))) {
    await page.evaluate(async () => {
      const s = await import('/js/state.js');
      s.uiBridge.focusMobileChatDock?.();
    });
    await page.waitForFunction(() => (window.__nfMobileNav?.top) === 'chat', null, { timeout: 15000 });
    await page.waitForTimeout(400);
  }
  const push = (frame) => { for (const s of sockets) s.send(JSON.stringify(frame)); };
  return { push };
}

/** 把主会话视口上移（真实用户动作：wheel + scroll），制造「离底」。 */
async function scrollUpAway(page, px = 700) {
  await page.evaluate((delta) => {
    const chat = document.querySelector('#chat');
    chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
    chat.scrollTop = Math.max(0, chat.scrollTop - delta);
    chat.dispatchEvent(new Event('scroll'));
  }, px);
  await page.waitForTimeout(120);
}

/** 推一个**完整回合**：busy{true} → N 段正文（roundComplete 切段）→ done。 */
async function pushTurn(page, push, { segments = 1, longText = '' } = {}) {
  push({ type: 'sessionBusy', busy: true, sessionId: BOT_SID });
  for (let i = 0; i < segments; i++) {
    const body = longText || `回合正文第 ${i + 1} 段：` + '这段回答用来撑开行高，制造真实的新消息行。'.repeat(30);
    push({ type: 'textDelta', sessionId: BOT_SID, delta: body });
    if (i < segments - 1) push({ type: 'roundComplete', sessionId: BOT_SID });
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(80);
  push({ type: 'done', sessionId: BOT_SID });
  await page.waitForTimeout(400);
}

/** 未读角标读数：botUnread 的持久键带设备前缀 ⇒ 按后缀扫全部键（不猜前缀）。 */
async function badgeCount(page, sid) {
  return page.evaluate((sessionId) => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || '';
      if (!k.endsWith('session_unread_counts')) continue;
      let counts = {};
      try { counts = JSON.parse(localStorage.getItem(k) || '{}'); } catch { continue; }
      if (counts && Object.prototype.hasOwnProperty.call(counts, sessionId)) return Number(counts[sessionId]);
    }
    return null;
  }, sid);
}

const pillSel = '.scroll-new-pill[data-nf-unread-jump="main"]';

async function pillState(page) {
  return page.evaluate((sel) => {
    const pill = document.querySelector(sel);
    const chat = document.querySelector('#chat');
    return {
      present: !!pill,
      hidden: pill ? pill.classList.contains('hidden') : true,
      unread: pill ? pill.dataset.unread : '',
      text: pill ? pill.textContent.trim() : '',
      distBottom: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
    };
  }, pillSel);
}

/** 点胶囊：**真实坐标级点击**（批 A 2026-12-13 作者令：严禁 `el.click()` 绕过遮挡）。
 *  先在胶囊中心做 `document.elementFromPoint` 命中读数 —— 落点不是胶囊或其子元素就
 *  直接失败（那说明它被上层节点压住，真人的手指点不到），命中自证后才发真实指针事件。
 *  命中失败 = 用例红，**不再**用元素级 click 掩盖。 */
async function clickPill(page) {
  const h = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const at = document.elementFromPoint(cx, cy);
    const stack = (document.elementsFromPoint(cx, cy) || []).slice(0, 4).map((n) => ({
      tag: n.tagName, id: n.id || null,
      cls: (typeof n.className === 'string' ? n.className : '').trim().slice(0, 48) || null,
      z: getComputedStyle(n).zIndex,
    }));
    return {
      cx: +cx.toFixed(1), cy: +cy.toFixed(1),
      w: +r.width.toFixed(1), h: +r.height.toFixed(1),
      inViewport: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      hitSelf: at === el || !!(at && el.contains(at)),
      atCls: at ? (String(at.className || '') || at.tagName) : null,
      stack,
    };
  }, pillSel);
  expect(h, '胶囊不存在').not.toBeNull();
  expect(h.inViewport, `胶囊不在视口内：${JSON.stringify(h)}`).toBe(true);
  expect(h.hitSelf, `胶囊中心被上层节点压住（命中=${h.atCls}）：${JSON.stringify(h.stack)}`).toBe(true);
  await page.mouse.click(h.cx, h.cy);
  return h;
}

/** 证据截图（可选）：`NF_UNREAD_SHOTS=<dir>` 时落盘，常规跑测零副作用。
 *  实拍前置（作者令 批 A 2026-12-13）：`#chat` 必须可见、可视尺寸非零，且其中心点上
 *  的命中节点仍在 `#main` 子树内 —— 否则拍出来是「别的页 / 空白整页」，不算证据。
 *  前置不成立直接失败，不再退回整页截图冒充。 */
async function shot(page, name) {
  const dir = process.env.NF_UNREAD_SHOTS;
  if (!dir) return;
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true });
  const ready = await page.evaluate(() => {
    const chat = document.querySelector('#chat');
    const main = document.getElementById('main');
    if (!chat || !main) return { ok: false, why: '#chat/#main 缺件' };
    const c = getComputedStyle(chat);
    const b = chat.getBoundingClientRect();
    const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return {
      ok: c.display !== 'none' && c.visibility === 'visible' && b.width > 0 && b.height > 0
        && !!at && (at === main || main.contains(at)),
      w: +b.width.toFixed(1), h: +b.height.toFixed(1), display: c.display, visibility: c.visibility,
      atCls: at ? (String(at.className || '') || at.tagName) : null,
    };
  });
  expect(ready.ok, `实拍前置不成立（#chat 不可拍/被整层盖住）：${JSON.stringify(ready)}`).toBe(true);
  await page.locator('#chat').screenshot({ path: `${dir}/${name}.png`, timeout: 5000 });
}

const VIEWPORTS = [
  { label: '桌面 1280x860', viewport: { width: 1280, height: 860 } },
  { label: '手机 390x844', viewport: { width: 390, height: 844 } },
];

for (const vp of VIEWPORTS) {
  test.describe(`真未读：${vp.label}`, () => {
    // G1：点一次即清，且胶囊不得原地变脸为「回到底部」；只有用户真实滚动后才按 320px 规则出现。
    test('G1 点击后未读立即清空且不变脸；真实滚动后 320px 规则恢复', async ({ page }) => {
      const { push } = await bootApp(page, vp.viewport);
      await scrollUpAway(page);
      await pushTurn(page, push, { segments: 3 });
      const before = await pillState(page);
      expect(before.hidden).toBe(false);
      expect(Number(before.unread)).toBeGreaterThan(0);

      await clickPill(page);
      await page.waitForTimeout(80);
      const justAfter = await pillState(page);
      expect(justAfter.unread).toBe('0');
      expect(justAfter.text).not.toContain('未读');
      expect(justAfter.hidden).toBe(true);        // 不原地变脸

      await shot(page, `after-${vp.label.replace(/[^0-9a-z]/gi, '')}-g1-click`);
      await page.waitForTimeout(1200);            // 跳转自身的平滑滚动还在跑
      const settled = await pillState(page);
      expect(settled.hidden).toBe(true);          // 依旧不许变脸
      expect(settled.distBottom).toBeGreaterThan(320);

      // 用户真实滚动 ⇒ 320px 规则恢复，「回到底部」这才允许出现。
      await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        chat.dispatchEvent(new Event('scroll'));
      });
      await page.waitForTimeout(200);
      const afterUserScroll = await pillState(page);
      expect(afterUserScroll.hidden).toBe(false);
      expect(afterUserScroll.text).toContain('回到底部');
    });

    // G2：点击后同一回合内新增行不计未读、不弹；回合结束只弹一次。
    test('G2 回合进行中不弹、回合结束弹一次', async ({ page }) => {
      const { push } = await bootApp(page, vp.viewport);
      await scrollUpAway(page);
      await pushTurn(page, push, { segments: 1 });
      await clickPill(page);
      await page.waitForTimeout(300);
      expect((await pillState(page)).hidden).toBe(true);
      // 跳转落点在最上面那条未读 ⇒ 用户此刻在未读区顶部；再往上离开底部（真实滚动，
      // 同时解除 G1 抑制闩），这样本回合新增行才有「不在屏内」的真未读资格。
      await scrollUpAway(page, 500);

      // 回合进行中：两段正文落地
      push({ type: 'sessionBusy', busy: true, sessionId: BOT_SID });
      await page.waitForTimeout(120);
      expect((await pillState(page)).unread).toBe('0');
      push({ type: 'textDelta', sessionId: BOT_SID, delta: '回合中第一段正文：' + '过程内容。'.repeat(30) });
      await page.waitForTimeout(250);
      const midTurn = await pillState(page);
      // 「不弹」的口径 = 未读档不出现（此刻可能合法地显示「回到底部」这一档：
      // 用户刚刚真实滚动过、离底 ≥320px）。判据只看未读读数与文案。
      expect(midTurn.unread).toBe('0');
      expect(midTurn.text).not.toContain('未读');
      push({ type: 'roundComplete', sessionId: BOT_SID });
      push({ type: 'textDelta', sessionId: BOT_SID, delta: '回合中第二段正文：' + '过程内容。'.repeat(30) });
      await page.waitForTimeout(250);
      expect((await pillState(page)).unread).toBe('0');

      // 回合结束 = 引擎权威终态 ⇒ 一次性结算并只弹一次
      push({ type: 'done', sessionId: BOT_SID });
      await page.waitForTimeout(600);
      await shot(page, `after-${vp.label.replace(/[^0-9a-z]/gi, '')}-g2-turn-end`);
      const endTurn = await pillState(page);
      expect(endTurn.hidden).toBe(false);
      expect(Number(endTurn.unread)).toBeGreaterThanOrEqual(2);
    });

    // G3：点击后任何增量补齐/重放/流重建都不许把点击前已存在的行重新计入。
    test('G3 点击后重放不复活已读行', async ({ page }) => {
      const { push } = await bootApp(page, vp.viewport);
      await scrollUpAway(page);
      await pushTurn(page, push, { segments: 2 });
      expect(Number((await pillState(page)).unread)).toBeGreaterThan(0);

      await clickPill(page);
      await page.waitForTimeout(300);
      expect((await pillState(page)).unread).toBe('0');

      // ① 会话列表刷新（开窗基线重算腿的触发面）② 历史整页重放 ③ 一次真新回合
      push({ type: 'sessionList', activeId: BOT_SID, sessions: [{ id: BOT_SID, name: 'Stand', sessionKind: 'bot', botId: 'bot-default', createdAt: 1, updatedAt: 1, lastMessageAt: 1, lastPreview: '你好' }], folders: [] });
      await page.waitForTimeout(200);
      expect((await pillState(page)).unread).toBe('0');

      const hist = historyFrames();
      push({
        type: 'historyPage', status: 'ok', sessionId: BOT_SID, messages: hist,
        total: hist.length, offset: 0, hasMore: false,
        pageFingerprint: { total: hist.length, offset: 0, pageLen: hist.length, last: hist.length - 1, lastAt: hist[hist.length - 1].timestamp },
      });
      await page.waitForTimeout(500);
      expect((await pillState(page)).unread).toBe('0');
      expect((await pillState(page)).hidden).toBe(true);
    });

    // G4：读数随阅读逐条递减（不整体清空），到达即完整在屏内的行不进未读集。
    test('G4 逐条递减；到达即完整在屏内不计未读', async ({ page }) => {
      const { push } = await bootApp(page, vp.viewport);
      await scrollUpAway(page);
      await pushTurn(page, push, { segments: 3 });
      const start = Number((await pillState(page)).unread);
      expect(start).toBeGreaterThanOrEqual(3);

      // 一步一步往下读：读数必须**单调不增**，且中途出现「减少但不归零」
      const steps = [];
      for (let i = 0; i < 12; i++) {
        await page.evaluate(() => {
          const chat = document.querySelector('#chat');
          chat.dispatchEvent(new WheelEvent('wheel', { deltaY: 160, bubbles: true }));
          chat.scrollTop = Math.min(chat.scrollHeight - chat.clientHeight, chat.scrollTop + Math.round(chat.clientHeight * 0.3));
          chat.dispatchEvent(new Event('scroll'));
        });
        await page.waitForTimeout(120);
        steps.push(Number((await pillState(page)).unread));
        if (steps[steps.length - 1] === 0) break;
      }
      for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeLessThanOrEqual(steps[i - 1]);
      expect(steps[0]).toBeLessThanOrEqual(start);
      await shot(page, `after-${vp.label.replace(/[^0-9a-z]/gi, '')}-g4-decrement`);
      expect(steps.some((n) => n > 0 && n < start)).toBe(true);   // 逐条递减，不是整体清空
      // 读到最底 ⇒ 归零（最后几行可能高于可视区：越过它们同样是读过，见 G5）。
      await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        chat.dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true }));
        chat.scrollTop = chat.scrollHeight;
        chat.dispatchEvent(new Event('scroll'));
      });
      await page.waitForTimeout(250);
      expect(Number((await pillState(page)).unread)).toBe(0);

      // 到达即完整在屏内 ⇒ 不计（贴底时到达的一条必须一直是 0）
      await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        chat.scrollTop = chat.scrollHeight;
        chat.dispatchEvent(new Event('scroll'));
      });
      await page.waitForTimeout(200);
      await pushTurn(page, push, { segments: 1 });
      expect(Number((await pillState(page)).unread)).toBe(0);
    });

    // G5：高于可视区的长消息：滚过即已读，不得永久挂起。
    test('G5 长消息滚过即已读', async ({ page }) => {
      const { push } = await bootApp(page, vp.viewport);
      await scrollUpAway(page);
      const huge = '超长正文：' + '长消息内容用于制造高于可视区的行。'.repeat(160);
      await pushTurn(page, push, { segments: 1, longText: huge });
      const before = await pillState(page);
      expect(before.hidden).toBe(false);
      expect(Number(before.unread)).toBeGreaterThan(0);

      // 行高必须真的超过可视区（否则本用例测不到 G5）：挑**最高的**那条（回合收口后
      // 尾部还会跟一条短汇总行，按「最后一条」取会取错）。
      const g5geom = await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const rows = [...chat.querySelectorAll('.row.ai')];
        let tall = null;
        for (const r of rows) {
          const h = r.getBoundingClientRect().height;
          if (!tall || h > tall.h) tall = { h, len: (r.textContent || '').length };
        }
        return { taller: tall ? Math.round(tall.h - chat.clientHeight) : -1, tallest: tall, count: rows.length };
      });
      const taller = g5geom.taller;
      expect(taller).toBeGreaterThan(0);

      // 沿长消息往下读：行顶进过可视区、随后被滚过 ⇒ 该条已读（不得永久挂起）
      for (let i = 0; i < 12; i++) {
        await page.evaluate(() => {
          const chat = document.querySelector('#chat');
          chat.dispatchEvent(new WheelEvent('wheel', { deltaY: 220, bubbles: true }));
          chat.scrollTop = Math.min(chat.scrollHeight - chat.clientHeight, chat.scrollTop + Math.round(chat.clientHeight * 0.5));
          chat.dispatchEvent(new Event('scroll'));
        });
        await page.waitForTimeout(120);
        if (Number((await pillState(page)).unread) === 0) break;
      }
      expect(Number((await pillState(page)).unread)).toBe(0);
    });

    // G6：角标与胶囊读同一份未读集合（多行回合：正文行逐条计入，不按回合 +1，不把已读行标未读）。
    test('G6 角标与胶囊同源', async ({ page }) => {
      const { push } = await bootApp(page, vp.viewport);
      await scrollUpAway(page);
      await pushTurn(page, push, { segments: 3 });
      const pill = Number((await pillState(page)).unread);
      expect(pill).toBeGreaterThanOrEqual(3);

      const badge = await badgeCount(page, BOT_SID);
      expect(badge).not.toBeNull();
      expect(badge).toBe(pill);   // 多行回合：3 段正文 ⇒ 角标 3（不是回合数 1）

      // 读掉一部分 ⇒ 角标与胶囊同步递减（同一份集合，不是两个计数器）。
      // 每一步都验同源：两边的读数必须相等（多行回合的正文行逐条计入/逐条读掉）。
      let pill2 = pill;
      let badge2 = badge;
      for (let i = 0; i < 10 && pill2 >= pill; i++) {
        await page.evaluate(() => {
          const chat = document.querySelector('#chat');
          chat.dispatchEvent(new WheelEvent('wheel', { deltaY: 160, bubbles: true }));
          chat.scrollTop = Math.min(chat.scrollHeight - chat.clientHeight, chat.scrollTop + Math.round(chat.clientHeight * 0.5));
          chat.dispatchEvent(new Event('scroll'));
        });
        await page.waitForTimeout(180);
        pill2 = Number((await pillState(page)).unread);
        badge2 = (await badgeCount(page, BOT_SID)) ?? 0;
        expect(badge2).toBe(pill2 === 0 ? 0 : pill2);
      }
      expect(pill2).toBeLessThan(pill);
    });
  });
}
