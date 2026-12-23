// bot-group-readonly-label-seal.spec.mjs — Bot 入群只读封条两件定向回归（作者 2026-12-23
// 20:16 网页控制台报障批 · fix/group-name-and-input-shadow-20261223）。
//
// 被测面（两件）：
//   ① 跳转胶囊群名（js/chat/botGroupReadonly.js groupLabelOf）：「{Bot} 在「{群}」待命」
//      的 {群} **禁裸 grp-<uuid>**——取值三腿有序：
//        · 会话镜像群行（messages.js conversationSnapshot，kind:'group' 同
//          conversationId）⇒ friendGroups.groupTitleOf（活名单真源，改名即跟）；
//        · 镜像未达/无行 ⇒ 服务端绑定 title（bot.group.title，GroupBotReconciler 唯一写）；
//        · 两者皆空 ⇒ 既有占位 messages.groupUntitled（「群聊」，与群域兜底同口径）。
//   ② 只读封条不再铺底（css/chat.css .bot-group-readonly-seal）：封条 background 全透明
//      ——原 etched 薄纱把被封的输入框区域画成一块输入框形状的残影（胶囊背后的
//      「输入框底色投影/虚化残留」）；指针闸职责保留（挡下输入框区全部指针），
//      03:32 中断腿让位与 22:25 结构原样令一并回归断言。
//
// 🔴 驱动面：真 web 树（真 index.html / 真模块图 / 真 CSS）+ route 桩（REST/WS 零后端）
//   —— 范式参照 tests/group-panel-merge.spec.mjs。零宿主实例依赖（不碰 :6138 / :8787）。
//
// 证据：修后截图落
//   D:\stand\stand\.stand\tmp\grp-name-input-shadow-20261223\evidence\（GRNIS_EVIDENCE_DIR
//   可覆盖；修前同目录 before-*.png 由同款夹具在改前树上采集）。
//
// Run: node tests/bot-group-readonly-label-seal.spec.mjs   （退出码 0 = 全绿）

import { chromium } from 'playwright';
import http from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const EVIDENCE_DIR = process.env.GRNIS_EVIDENCE_DIR
  || 'D:\\stand\\stand\\.stand\\tmp\\grp-name-input-shadow-20261223\\evidence';
mkdirSync(EVIDENCE_DIR, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

// ── 夹具（作者报障现场的 grp-<uuid> 形状；三只 Bot 覆盖群名三腿）──────────
const T0 = Date.now();
const GRP_ID = 'grp-6fdfae60-64d0-4b6f-83c2-837822ee98c7'; // 截图原样裸 id（镜像腿）
const GRP_GONE_ID = 'grp-11111111-2222-3333-4444-555555555555'; // 无镜像行（绑定 title 腿）
const GRP_VOID_ID = 'grp-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'; // 无镜像行 + 绑定 title 空（占位腿）
const SELF_ID = 'me-account';
const svgAv = (bg, ch) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="14" fill="${bg}"/>` +
  `<text x="32" y="43" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="30" fill="#ffffff" text-anchor="middle">${ch}</text></svg>`,
);
const AV_ME = svgAv('#7a5fd0', '我');

const GROUPS = [
  { groupId: GRP_ID, title: '产品设计评审组', role: 'owner', memberCount: 3, unreadCount: 0, selfUserId: SELF_ID, memberAvatars: [], lastMessage: null },
];

const OWN_BOTS = [
  {
    id: 'bot-a', name: 'Auto', isDefault: false, intro: '作者现场的 Bot', avatar: null,
    sessionId: 'bot-sess-a',
    // 🔴 绑定 title 为空 = 作者现场（服务端未带 title）⇒ 群名须走镜像腿
    group: { conversationId: GRP_ID, title: '', displayName: 'Auto', joinedAt: T0 - 1800e3, hostDeviceId: 'self-1' },
  },
  {
    id: 'bot-b', name: '速记助手', isDefault: false, intro: '', avatar: null,
    sessionId: 'bot-sess-b',
    // 绑定 title 在、镜像无此行（如群已不在名单）⇒ 落绑定 title，禁裸 id
    group: { conversationId: GRP_GONE_ID, title: '绑定快照群名', displayName: '速记助手', joinedAt: T0 - 1800e3, hostDeviceId: 'self-1' },
  },
  {
    id: 'bot-c', name: '日程管家', isDefault: false, intro: '', avatar: null,
    sessionId: 'bot-sess-c',
    // 绑定 title 空 + 镜像无此行 ⇒ 既有占位「群聊」，禁裸 id
    group: { conversationId: GRP_VOID_ID, title: '', displayName: '日程管家', joinedAt: T0 - 1800e3, hostDeviceId: 'self-1' },
  },
];
/** 群绑定夹具原值（出群腿置空后由本值归还 —— 桩数组是进程级单件）。 */
const GROUP_BINDINGS = new Map(OWN_BOTS.map((b) => [b.id, b.group]));

let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.error(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
};

const originServer = http.createServer((_req, res) => { res.writeHead(200); res.end('fixture-origin'); });
const ORIGIN = await new Promise((resolve) => {
  originServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${originServer.address().port}`));
});

async function newPage(browser, colorScheme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error(`pageerror[${colorScheme}]:`, e.message));
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'smoke-token');
    localStorage.setItem('neblink_token', 'smoke-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const method = route.request().method();
    if (p === '/api/neblink/status') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        loggedIn: true,
        relay: { available: true, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
        device: { id: 'self-1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: AV_ME, email: 'qa@example.com' },
        peers: [],
      }) });
    }
    if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (p === '/api/friends') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"friends":[],"incoming":[],"outgoing":[]}' });
    if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GROUPS) });
    if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });
    if (p === '/api/bots' && method === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: OWN_BOTS }) });
    }
    if (p === '/api/conversations/pinned' && method === 'PUT') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    if (/\/muted/.test(p) && method !== 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    let m = p.match(/^\/api\/groups\/([^/]+)\/bots$/);
    if (m && method === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [], selfUserId: SELF_ID }) });
    m = p.match(/^\/api\/groups\/([^/]+)\/members$/);
    if (m) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ selfUserId: SELF_ID, members: [] }) });
    m = p.match(/^\/api\/groups\/([^/]+)\/messages$/);
    if (m) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (m) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    if (/^\/agents\/[^/]+\/agent\.json$/.test(p)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'Nebula', displayName: 'Nebula' }) });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const send = (o) => ws.send(JSON.stringify(o));
    const sendConfig = () => send({ type: 'configData', config: '{"features":{"friends":true,"bot":true}}', configured: true, onboarding: 'done', models: [], defaults: {} });
    const sendSessions = () => send({
      type: 'sessionList',
      sessions: [
        { id: 'sess-1', name: '主会话', agentName: 'Nebula' },
        { id: 'bot-sess-a', name: 'Auto', agentName: 'Nebula' },
        { id: 'bot-sess-b', name: '速记助手', agentName: 'Nebula' },
        { id: 'bot-sess-c', name: '日程管家', agentName: 'Nebula' },
      ],
      folders: [], activeId: 'sess-1',
    });
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'ping') { send({ type: 'pong' }); return; }
      if (msg.type === 'getConfig') sendConfig();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
      else if (msg.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId, hasMore: false, offset: 0, total: 1,
          messages: [{ type: 'user', text: 'boot seed（只读封条定向批夹具）', timestamp: T0 - 300000 }] });
      }
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(async () => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === 'sess-1' && s.ws && s.ws.readyState === 1;
  }, undefined, { timeout: 20000 });
  await page.waitForSelector('#chat .row', { timeout: 15000 });
  await page.waitForTimeout(300);
  return { page, context };
}

/** 切到指定 Bot 会话并等只读封条在场，回读胶囊与封条读数（一拍一评）。 */
async function engageReadonly(page, sessionId) {
  await page.waitForFunction(async (sid) => {
    const b = await import('/js/botMode.js');
    return b.getCachedBots().some((x) => x && x.sessionId === sid);
  }, sessionId, { timeout: 10000 });
  await page.evaluate(async (sid) => {
    const sb = await import('/js/sidebar.js');
    sb.switchToSession(sid);
  }, sessionId);
  await page.waitForSelector('#input-bar.is-bot-group-readonly', { timeout: 8000 });
  // 镜像晚到补脸拍：群名重绘异步于首拍，等一拍再断言（readings 稳定态）
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const bar = document.getElementById('input-bar');
    const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
    const seal = bar && bar.querySelector('.bot-group-readonly-seal');
    const pill = seal && seal.querySelector('.bot-group-readonly-bar');
    const csSeal = seal ? getComputedStyle(seal) : null;
    const sendBtn = document.getElementById('send-btn');
    const attach = document.getElementById('attach-btn');
    const orb = document.getElementById('mic-orb-wrap');
    const stop = document.getElementById('stop-btn');
    const csStop = stop ? getComputedStyle(stop) : null;
    return {
      readonlyClass: !!bar && bar.classList.contains('is-bot-group-readonly'),
      t1: (pill && pill.querySelector('.bgr-t1') && pill.querySelector('.bgr-t1').textContent) || '',
      t2: (pill && pill.querySelector('.bgr-t2') && pill.querySelector('.bgr-t2').textContent) || '',
      aria: (pill && pill.getAttribute('aria-label')) || '',
      sealInWrap: !!seal && !!bar.querySelector('#input-wrap').contains(seal),
      sealBg: csSeal ? csSeal.backgroundColor : null,
      sealEatsPointers: csSeal ? csSeal.pointerEvents !== 'none' : false,
      inputHidden: !!input && getComputedStyle(input).visibility === 'hidden',
      inputDisabled: !!input && input.disabled,
      orbVisible: !!orb && getComputedStyle(orb).visibility !== 'hidden',
      attachVisible: !!attach && getComputedStyle(attach).visibility !== 'hidden',
      sendVisible: !!sendBtn && getComputedStyle(sendBtn).visibility !== 'hidden',
      sendPointerNone: sendBtn ? getComputedStyle(sendBtn).pointerEvents === 'none' : null,
      stopNotSealed: csStop ? (csStop.pointerEvents !== 'none' && csStop.visibility !== 'hidden') : null,
    };
  });
}

const browser = await chromium.launch();
try {
  for (const scheme of ['light', 'dark']) {
    console.log(`\n══ ${scheme} ══`);
    const { page, context } = await newPage(browser, scheme);

    // ── ① 镜像腿：绑定 title 空 + 群行在名单 ⇒ 群名来自会话镜像（禁裸 id）──
    const a = await engageReadonly(page, 'bot-sess-a');
    check(`${scheme} A1: 封条在场 + 文字输入封死（disabled + visibility:hidden）`,
      a.readonlyClass && a.inputHidden && a.inputDisabled && a.sealInWrap, JSON.stringify(a));
    check(`${scheme} A2: 胶囊首行 = 「Auto 在「产品设计评审组」待命」（镜像腿，禁 grp-<uuid>）`,
      a.t1 === 'Auto 在「产品设计评审组」待命', JSON.stringify({ t1: a.t1 }));
    check(`${scheme} A3: 副句 + aria-label 同源`,
      a.t2 === '此会话已只读 · 点按前往群里 @ 它' && a.aria === a.t1, JSON.stringify({ t2: a.t2, aria: a.aria }));
    check(`${scheme} A4: 03:32 令保持——合成腿原样显示仅封指针，中断腿可点`,
      a.orbVisible && a.attachVisible && a.sendVisible && a.sendPointerNone && a.stopNotSealed,
      JSON.stringify({ orb: a.orbVisible, attach: a.attachVisible, send: a.sendVisible, sendPe: a.sendPointerNone, stop: a.stopNotSealed }));

    // ── ② 绑定 title 腿：镜像无行 ⇒ 落服务端绑定 title（禁裸 id）──
    const b = await engageReadonly(page, 'bot-sess-b');
    check(`${scheme} B1: 胶囊首行 = 「速记助手 在「绑定快照群名」待命」（绑定 title 腿）`,
      b.t1 === '速记助手 在「绑定快照群名」待命', JSON.stringify({ t1: b.t1 }));

    // ── ③ 占位腿：绑定 title 空 + 镜像无行 ⇒ 「群聊」占位（禁裸 id）──
    const c = await engageReadonly(page, 'bot-sess-c');
    check(`${scheme} C1: 胶囊首行 = 「日程管家 在「群聊」待命」（既有占位，禁 grp-<uuid>）`,
      c.t1 === '日程管家 在「群聊」待命', JSON.stringify({ t1: c.t1 }));
    check(`${scheme} C2: 三腿读数全都不含裸 grp- 前缀 id`,
      [a.t1, b.t1, c.t1].every((s) => !s.includes('grp-')), JSON.stringify([a.t1, b.t1, c.t1]));

    // ── ④ 封条不铺底（本批 ②）：全透明 + 指针闸保留 ──
    check(`${scheme} D1: 封条 background 全透明（输入框形状残影不再铺出）`,
      a.sealBg === 'rgba(0, 0, 0, 0)', JSON.stringify({ sealBg: a.sealBg }));
    check(`${scheme} D2: 封条仍吃指针（点空白零穿透）`,
      a.sealEatsPointers, JSON.stringify({ sealEatsPointers: a.sealEatsPointers }));

    // 修后截图（同款夹具的修前件 = before-*.png，同目录对读）
    await page.evaluate(async () => {
      const sb = await import('/js/sidebar.js');
      sb.switchToSession('bot-sess-a');
    });
    await page.waitForSelector('#input-bar.is-bot-group-readonly', { timeout: 8000 });
    await page.waitForTimeout(400);
    const bar = await page.locator('#input-bar');
    const bb = await bar.boundingBox();
    await page.screenshot({ path: join(EVIDENCE_DIR, `after-composer-${scheme}.png`), clip: { x: bb.x - 8, y: bb.y - 8, width: bb.width + 16, height: bb.height + 16 } });

    // ── ⑤ 点按跳群腿照旧（镜像腿会话）：群窗打开 + 草稿预填 @ ──
    await page.click('.bot-group-readonly-bar');
    await page.waitForSelector('#fm-chat-overlay .fm-modal .fm-flow', { timeout: 8000 });
    await page.waitForSelector('.fm-main-head .fm-gs-open', { timeout: 8000 });
    const prefill = await page.evaluate(() => {
      const el = /** @type {HTMLTextAreaElement|null} */ (document.querySelector('.fm-modal textarea.fm-input'));
      return el ? el.value : '';
    });
    const headName = await page.locator('.fm-main-head .fm-modal-name').textContent();
    check(`${scheme} E1: 点按跳到对应群（群窗身份头 = 群名）+ 草稿预填「@Auto 」`,
      headName === '产品设计评审组' && prefill.startsWith('@Auto '), JSON.stringify({ name: headName, prefill }));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // ── ⑥ 出群卸载腿照旧（GBP-SCN-016）：绑定摘除 ⇒ 只读 chrome 整体卸载 ──
    await page.evaluate(async () => {
      const sb = await import('/js/sidebar.js');
      sb.switchToSession('bot-sess-a');
    });
    await page.waitForSelector('#input-bar.is-bot-group-readonly', { timeout: 8000 });
    OWN_BOTS[0].group = undefined;
    await page.evaluate(() => { window.dispatchEvent(new CustomEvent('fm-groups-changed')); });
    await page.waitForFunction(() => !document.getElementById('input-bar')?.classList.contains('is-bot-group-readonly'), undefined, { timeout: 8000 });
    const after = await page.evaluate(() => {
      const bar = document.getElementById('input-bar');
      const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
      return {
        readonlyGone: !bar?.classList.contains('is-bot-group-readonly'),
        sealGone: !bar?.querySelector('.bot-group-readonly-seal'),
        inputEnabled: !!input && !input.disabled,
        inputVisibleBack: !!input && getComputedStyle(input).visibility !== 'hidden',
      };
    });
    check(`${scheme} F1: 出群后只读 chrome 整体卸载 + 输入恢复`,
      after.readonlyGone && after.sealGone && after.inputEnabled && after.inputVisibleBack, JSON.stringify(after));
    // 夹具归还（进程级单件，禁让后续腿读到无绑定）
    OWN_BOTS[0].group = GROUP_BINDINGS.get('bot-a');
    await context.close();
  }
} catch (err) {
  failed++;
  console.error('FATAL', err && (err.stack || err.message || err));
} finally {
  await browser.close();
  originServer.close();
}

console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : 'FAILED'}  (${passed} passed, ${failed} failed)`);
process.exit(failed === 0 ? 0 : 1);
