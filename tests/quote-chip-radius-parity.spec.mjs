// quote-chip-radius-parity.spec.mjs — 引用牌圆角四窗一致钉（2026-12-14 msgmenu S2 D1
// 旁效核实批的回归钉）。
//
// 根因：friends.css `.fm-quote-block[data-quote-jump="ready"]` 曾声明
// `border-radius: inherit`（quotejump 批）——那是引用牌还在**气泡内**的时代语义
// （「本体」= 宿主气泡 16/16/4）。消息行统一批把引用牌挪进泡外 `.msg-quote-composite`
// 独立牌面（与主会话 bot 窗同构）后，复合盒无 radius ⇒ inherit 把 fm 三窗（好友 /
// 群 / 设备）的牌角吃成 0px，而 bot 窗牌（无 `fm-quote-block` 类）吃类单源
// `.msg-quote-block { border-radius: var(--ds-radius-button) }` = 10px —— 四窗 10/0/0/0。
// 修复 = 删 stale 的 inherit，牌角回归类单源。
//
// 本钉（真渲染 + computed 读数）：
//   ① bot 窗（bootChat 真 #chat + renderUserBubble ref 附件腿）；
//   ② 好友 / 群 / 设备窗（fm_api_mock 真会话窗 + WS configData features.friends 帧
//      + 真开窗入口 openConversation；牌面 `data-quote-jump="ready"` 在场 —— inherit
//      规则只在 ready 态命中，钉子必须踩在回归条件上）；
//   ③ 等值链：四窗 computed borderRadius 逐窗相等，且 == 独立 `.msg-quote-block`
//      探针（类单源值，不硬编码 px 档 —— 令牌漂移时钉的是「四窗一致」而非旧数值）。
//
// Run: node '<repo>/node_modules/playwright/cli.js' test tests/quote-chip-radius-parity.spec.mjs

import { test, expect } from '@playwright/test';
import { bootChat } from './_chat-face-harness.mjs';
import { readFileSync } from 'node:fs';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });
test.setTimeout(60000);

const QUOTE_BODY_FM = '> [引用 #1] 被引用的那句原文。\n\n这是一条带引用的回复。';

/** 静态资源 + /api 契约镜像（fm_api_mock 会话窗腿；WS configData 开 features.friends）。 */
async function routeApp(page) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], activeId: 'qa-s' }) });
      if (p === '/api/neblink/status') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ loggedIn: true, device: { id: 'd1', deviceId: 'd1', name: '本机', platform: 'win32', userDescription: '', avatarUrl: '', email: 'me@example.com', displayName: 'QA' }, peers: [] }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB) + sep) && file !== normalize(WEB)) return route.fulfill({ status: 403, body: 'x' });
    try {
      return route.fulfill({ status: 200, contentType: { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' }[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch { return route.fulfill({ status: 404, body: 'x' }); }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const cfg = () => ws.send(JSON.stringify({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done' }));
    const sess = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'qa-s', name: 'root', agentName: 'Nebula' }], folders: [], activeId: 'qa-s' }));
    cfg(); sess();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') cfg();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sess();
      else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
  });
}

/** 独立 `.msg-quote-block` 探针 = 类单源圆角（钉「四窗 == 单源」，不钉旧 px 数值）。 */
async function singleSourceRadius(page) {
  return page.evaluate(() => {
    const d = document.createElement('div');
    d.className = 'msg-quote-block';
    d.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
    document.body.appendChild(d);
    const r = getComputedStyle(d).borderRadius;
    d.remove();
    return r;
  });
}

test('四窗引用牌圆角相等：bot == 好友 == 群 == 设备 == .msg-quote-block 单源', async ({ page }) => {
  // ── ① bot 窗（主会话真 #chat；ref 附件腿 = 生产引用信封同形状）──
  await bootChat(page, { history: [{ type: 'ai', text: '<report>\n钉子种子行。\n</report>' }] });
  await page.evaluate(async () => {
    const chatMod = await import('/js/chat.js');
    chatMod.renderUserBubble('这是一条带引用的回复。', [{
      type: 'ref', refType: 'chat-message',
      source: { messageId: 'q-target', senderRole: 'user', senderName: '阿友' },
      content: { excerpt: '被引用的那句原文。' },
    }], Date.now(), { msgId: 'q-radius-bot' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const bot = await page.evaluate(() => {
    const q = document.querySelector('#chat .row[data-msg-id="q-radius-bot"] .msg-quote-block');
    return q ? { radius: getComputedStyle(q).borderRadius, classes: String(q.className), jump: q.dataset.quoteJump || '' } : null;
  });
  expect(bot, 'bot 窗引用牌在场').toBeTruthy();
  const single = await singleSourceRadius(page);

  // ── ② 好友 / 群 / 设备窗（fm_api_mock 真会话窗；牌面 jump=ready ⇒ 踩在回归条件上）──
  const fmReadings = {};
  for (const convKey of ['friend', 'group', 'device']) {
    const page2 = await page.context().newPage();
    await routeApp(page2);
    const convId = { friend: 'c-shot', group: 'g-shot', device: 'dev:shot' }[convKey];
    await page2.addInitScript(({ convId, convKey }) => {
      localStorage.setItem('nebflow_token', 'qa-token');
      localStorage.setItem('nebflow_locale', 'zh-CN');
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
      localStorage.setItem('fm_api_mock', '1');
      const convBase = convKey === 'group'
        ? { conversationId: convId, kind: 'group', name: '对照群', memberCount: 3 }
        : convKey === 'device'
          ? { conversationId: convId, kind: 'device', name: 'KAI', device: { id: 'd-shot', deviceId: 'd-shot', deviceName: 'KAI', platform: 'windows' } }
          : { conversationId: convId, friend: { userId: 'u-p', neblinkId: 'pagfriend', name: '阿友', avatarUrl: '' } };
      const msgs = convKey === 'device'
        ? [
            { id: 1, senderDeviceId: 'd-shot', kind: 'text', body: '被引用的那句原文。', createdAtMs: Date.now() - 3600e3 },
            { id: 2, senderDeviceId: 'd1', kind: 'text', body: '> [引用 #1] 被引用的那句原文。\n\n这是一条带引用的回复。', createdAtMs: Date.now() },
          ]
        : [
            { id: 1, senderId: 'u-p', kind: 'text', body: '被引用的那句原文。', createdAt: Date.now() - 3600e3 },
            { id: 2, senderId: 'me', kind: 'text', body: '> [引用 #1] 被引用的那句原文。\n\n这是一条带引用的回复。', createdAt: Date.now() },
          ];
      localStorage.setItem('fm_api_mock_seed', JSON.stringify({
        self: { userId: 'me', neblinkId: 'me@example.com', name: 'Me', avatarUrl: '' },
        users: [], friends: [{ userId: 'u-p', neblinkId: 'pagfriend', name: '阿友', avatarUrl: '', since: Date.now() - 86400e3 }],
        incoming: [], outgoing: [],
        conversations: [{ ...convBase, lastMessage: { id: 2, senderId: 'me', kind: 'text', body: '这是一条带引用的回复。', createdAt: Date.now() }, unreadCount: 0, pendingAskCount: 0 }],
        messages: { [convId]: msgs },
      }));
    }, { convId, convKey });
    await page2.goto('http://localhost:1/');
    await page2.waitForTimeout(1100);
    for (let i = 0; i < 6 && !(await page2.$('#fm-chat-overlay .fm-modal')); i++) {
      await page2.evaluate((id) => import('/js/messages.js').then((m) => m.openConversation(id)), convId).catch(() => {});
      await page2.waitForTimeout(900);
    }
    await page2.waitForFunction(() => !!document.querySelector('#fm-chat-overlay .fm-modal'), null, { timeout: 6000 }).catch(() => {});
    await page2.waitForTimeout(1200);
    const reading = await page2.evaluate(() => {
      const q = document.querySelector('.fm-flow .fm-quote-block');
      if (!q) return null;
      return {
        radius: getComputedStyle(q).borderRadius,
        classes: String(q.className),
        jump: q.dataset.quoteJump || '',
        parentClass: q.parentElement ? String(q.parentElement.className) : '',
      };
    });
    await page2.close();
    fmReadings[convKey] = reading;
  }

  // ── ③ 等值链：四窗逐窗相等 + == 类单源 ──
  expect(fmReadings.friend, '好友窗引用牌在场').toBeTruthy();
  expect(fmReadings.group, '群窗引用牌在场').toBeTruthy();
  expect(fmReadings.device, '设备窗引用牌在场').toBeTruthy();
  // 踩在回归条件上：fm 牌面必须 jump=ready 且在复合盒里（inherit 规则的命中前提）
  for (const [k, v] of Object.entries(fmReadings)) {
    expect(v.jump, `${k} 窗牌面 data-quote-jump=ready`).toBe('ready');
    expect(v.parentClass, `${k} 窗牌面宿主 = 复合盒`).toContain('msg-quote-composite');
  }
  const radii = { bot: bot.radius, friend: fmReadings.friend.radius, group: fmReadings.group.radius, device: fmReadings.device.radius };
  expect(radii.friend, `四窗圆角相等（实际 ${JSON.stringify(radii)}）`).toBe(radii.bot);
  expect(radii.group, `四窗圆角相等（实际 ${JSON.stringify(radii)}）`).toBe(radii.bot);
  expect(radii.device, `四窗圆角相等（实际 ${JSON.stringify(radii)}）`).toBe(radii.bot);
  expect(radii.bot, `四窗圆角 == .msg-quote-block 类单源（单源=${single}）`).toBe(single);
  expect(radii.friend, `四窗圆角 == .msg-quote-block 类单源（单源=${single}）`).toBe(single);
});
