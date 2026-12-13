// anchored-menu-and-subpanel.spec.mjs — task#4749 阶段 2 真渲染验收：
//   ① 手机 390×844（亮/暗）：消息类长按菜单 = 锚定浮层（跟随主题）——自己/对方
//      气泡、贴顶翻下、贴底翻上、长列表、真计时腿长按、点外/Esc/选项收口、
//      引用 → 输入栏胶囊、触击域 ≥44、user-select 抑制；
//   ② 桌面 1440×900 / 1280×800（亮/暗）：资料页次级面板方案 A 换板——Bot Soul/
//      人设、好友自我介绍：hidden ⇒ computed display:none、子面板独占 frame、
//      ‹ 与 Esc 两条返回腿。
// 基架 = scripts/lib/visual-harness（loadPlaywright/launchBrowser）+ 阶段 1
// capture-task4749.mjs 同款静态树桩（fm_api_mock 种子 + WS 帧），零后端、非 6138。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = join(ROOT_DIR, 'src', 'main', 'resources', 'web');
const EVIDENCE_DIR = join(ROOT_DIR, '..', '..', 'tmp', 'task-4749-7daf0461', 'evidence', 'phase2');
mkdirSync(EVIDENCE_DIR, { recursive: true });

let checks = 0;
function ok(name, cond, detail = '') {
  if (!cond) {
    console.error(`FAIL ${name} :: ${detail}`);
    throw new Error(name);
  }
  checks++;
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}
const errors = [];

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const SID = 'task4749-p2-session';
const shot = (page, name) => page.screenshot({ path: join(EVIDENCE_DIR, `${name}.png`) });

const BOT = {
  id: 'bot-1', name: '小星', sessionId: 'bot-sess-1', isDefault: false,
  intro: '负责日常问答与资料整理的测试智能体。', avatar: null, avatarUrl: '',
  plugins: [], projectIds: [], modelRef: null, subagentModelRef: null,
  createdAt: Date.now() - 86400e3, updatedAt: Date.now() - 3600e3,
};
const BOT_PROFILE = {
  bot: BOT,
  soul: '# 身份\n你是「小星」，一个耐心、简洁的日常助手。\n\n# 行为边界\n- 只回答与任务相关的问题；\n- 不主动推送未经确认的操作。',
  intro: BOT.intro,
  projects: [], plugins: [], modelRef: null, subagentModelRef: null,
};
const FRIEND = { userId: 'u-p', neblinkId: 'pagfriend', name: '分页君', avatarUrl: '', since: Date.now() - 86400e3 };
// 好友会话 12 条（长列表 + 顶端/底端极限机位的行程余量），自己/对方交替。
const FM_MESSAGES = Array.from({ length: 12 }, (_, i) => ({
  id: 100 + i,
  senderId: i % 2 === 0 ? 'u-p' : 'me',
  kind: 'text',
  body: i % 3 === 0
    ? `这是第 ${i + 1} 条较长的正文：用于观察锚定浮层在贴顶与贴底两种极限位置下的翻转表现，以及多行气泡下三角尾始终指向长按的那只气泡。`
    : `短消息 ${i + 1}`,
  createdAt: Date.now() - (12 - i) * 60e3,
}));
// 主会话历史（msgQuote 腿：引用/复制/转发/多选）。
const HIST = Array.from({ length: 10 }, (_, i) => ({
  type: i % 2 === 0 ? 'user' : 'ai',
  text: i % 3 === 0
    ? `主会话长正文 ${i + 1}：锚定浮层同样服务 Bot/主会话行——这条专门给主会话引用链路用，点击「引用」后输入栏应出现引用胶囊。`
    : `主会话短消息 ${i + 1}`,
  timestamp: Date.now() - (10 - i) * 120e3,
}));

async function newCtx(browser, { width, height, theme } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: width || 1440, height: height || 900 },
    deviceScaleFactor: 2,
    hasTouch: (width || 1440) < 768,
    colorScheme: theme === 'light' ? 'light' : 'dark',
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push({ scope: `${width}x${height}-${theme}`, text: String(e).slice(0, 300) }));
  await page.addInitScript(({ theme, FRIEND_SEED, FM_SEED }) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    localStorage.setItem('fm_api_mock', '1');
    localStorage.setItem('fm_api_mock_seed', JSON.stringify({
      self: { userId: 'me', neblinkId: 'me@example.com', name: 'Me', avatarUrl: '' },
      users: [], friends: [FRIEND_SEED], incoming: [], outgoing: [],
      conversations: [{ conversationId: 'c-p', friend: FRIEND_SEED, lastMessage: FM_SEED[FM_SEED.length - 1], unreadCount: 0, pendingAskCount: 0 }],
      messages: { 'c-p': FM_SEED },
    }));
    document.documentElement.dataset.theme = theme;
  }, { theme, FRIEND_SEED: FRIEND, FM_SEED: FM_MESSAGES });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/agents/Nebula/agent.json') return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      if (p === '/api/neblink/status') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ loggedIn: true, device: { id: 'd1', name: '本机', platform: 'windows', userDescription: '', avatarUrl: '', email: 'me@example.com', displayName: 'Me' }, peers: [] }) });
      if (p === '/api/bots') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [BOT] }) });
      if (p === '/api/bots/bot-1/profile') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(BOT_PROFILE) });
      if (p === '/api/bots/bot-1/feishu') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: false, configured: false }) });
      if (p === '/api/projects') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projects: [{ id: 'p1', name: '演示项目' }] }) });
      if (p === '/api/models') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [{ id: 'm1', label: '演示模型 A' }] }) });
      if (p === '/api/plugins?type=bot') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plugins: [] }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB_ROOT, p));
    if (!file.startsWith(normalize(WEB_ROOT))) return route.fulfill({ status: 403, body: '' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const cfg = () => ws.send(JSON.stringify({ type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done' }));
    const ses = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    cfg(); ses();
    ws.onMessage((raw) => {
      let p; try { p = JSON.parse(raw); } catch { return; }
      if (p.type === 'getConfig') cfg();
      else if (p.type === 'getSessions' || p.type === 'listSessions') ses();
      else if (p.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: p.sessionId, messages: HIST, hasMore: false, offset: 0, total: HIST.length }));
    });
  });
  await page.goto('http://localhost:1/');
  await page.waitForFunction(async (sid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === sid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 25000 });
  await page.waitForTimeout(700);
  return { ctx, page };
}

/** 行选择：index = 0 起自顶；-1 = 最底行。 */
async function pickRow(page, rowSel, index) {
  return page.evaluate(({ rowSel, index }) => {
    const rows = [...document.querySelectorAll(rowSel)];
    const row = index === -1 ? rows[rows.length - 1] : rows[index];
    if (!row) throw new Error(`row not found: ${rowSel}[${index}] (have ${rows.length})`);
    return null;
  }, { rowSel, index });
}

/** 可见行选择：只允许长按**视口内**的行（会话打开即贴底滚动，早期行滚出视口——
 *  锚定浮层的 trackPopoverPosition 对「锚离场」自动收口，这是设计行为）。
 *  可见性按**气泡矩形**判定（行矩形含 footer/留白，不足以代表锚）；
 *  side = 'theirs' | 'ours' | null，from = 'bottom' | 'top'。返回解析到的 index。 */
async function pickVisibleRow(page, rowSel, { side = null, from = 'bottom' } = {}) {
  return page.evaluate(({ rowSel, side, from }) => {
    const rows = [...document.querySelectorAll(rowSel)];
    const vh = window.innerHeight;
    const vis = [];
    rows.forEach((row, i) => {
      const b = row.querySelector('.bubble');
      if (!b) return;
      if (side && !b.classList.contains(side)) return;
      const r = b.getBoundingClientRect();
      if (r.top >= 8 && r.bottom <= vh - 8 && r.height > 0) vis.push(i);
    });
    if (!vis.length) throw new Error(`no visible row (side=${side}) in ${rowSel}`);
    return from === 'bottom' ? vis[vis.length - 1] : vis[0];
  }, { rowSel, side, from });
}

/** 计时腿真长按：touchstart → 750ms（> 600ms 阈值）→ touchend（单 evaluate 内
 *  完成计时窗，避免跨 evaluate 的时序差）。 */
async function longPress(page, rowSel, index = -1) {
  await page.evaluate(async ({ rowSel, index }) => {
    const rows = [...document.querySelectorAll(rowSel)];
    const row = index === -1 ? rows[rows.length - 1] : rows[index];
    if (!row) throw new Error(`row not found: ${rowSel}[${index}] (have ${rows.length})`);
    const r = row.getBoundingClientRect();
    const x = Math.round(r.left + Math.min(r.width / 2, 140));
    const y = Math.round(r.top + r.height / 2);
    const mk = (type) => new TouchEvent(type, {
      bubbles: true, cancelable: true,
      touches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: row, clientX: x, clientY: y })],
      targetTouches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: row, clientX: x, clientY: y })],
      changedTouches: [new Touch({ identifier: 1, target: row, clientX: x, clientY: y })],
    });
    window.__nfP2Anchor = row.querySelector('.bubble') || row;
    row.dispatchEvent(mk('touchstart'));
    await new Promise((res) => setTimeout(res, 750));
    row.dispatchEvent(mk('touchend'));
  }, { rowSel, index });
  await page.waitForTimeout(250);
}

/** contextmenu 腿（Android 原生补发同一入口；JS 合成事件走同一 onOpen）。 */
async function ctxMenu(page, rowSel, index = -1) {
  await page.evaluate(({ rowSel, index }) => {
    const rows = [...document.querySelectorAll(rowSel)];
    const row = index === -1 ? rows[rows.length - 1] : rows[index];
    if (!row) throw new Error(`row not found: ${rowSel}[${index}] (have ${rows.length})`);
    const b = row.querySelector('.bubble') || row;
    const r = b.getBoundingClientRect();
    window.__nfP2Anchor = b;
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: Math.round(r.left + Math.min(r.width / 2, 120)),
      clientY: Math.round(r.top + r.height / 2),
    }));
  }, { rowSel, index });
  await page.waitForTimeout(200);
}

/** 锚定浮层几何/样式探针：菜单矩形、**真实锚**矩形（派发时记入 __nfP2Anchor）、
 *  尾向、令牌底色、抑制与触击域。 */
async function probeMenu(page) {
  return page.evaluate(() => {
    const menu = document.querySelector('.nf-anchor-menu');
    if (!menu) return { found: false };
    const mr = menu.getBoundingClientRect();
    const items = [...menu.querySelectorAll('button')];
    const bs = getComputedStyle(menu);
    const btn0 = items[0] ? getComputedStyle(items[0]) : null;
    const tail = getComputedStyle(menu, '::after');
    const ar = window.__nfP2Anchor ? window.__nfP2Anchor.getBoundingClientRect() : null;
    const anchorRect = ar ? { top: Math.round(ar.top), bottom: Math.round(ar.bottom), left: Math.round(ar.left), right: Math.round(ar.right) } : null;
    return {
      found: true,
      display: bs.display,
      background: bs.backgroundColor,
      userSelect: bs.userSelect,
      itemText: items.map((b) => b.textContent.trim()),
      itemMinH: btn0 ? parseFloat(btn0.minHeight) : 0,
      tailWidth: parseFloat(tail.width) || 0,
      menuRect: { top: Math.round(mr.top), bottom: Math.round(mr.bottom), left: Math.round(mr.left), right: Math.round(mr.right) },
      anchorRect,
      belowClass: menu.classList.contains('nf-anchor-below'),
      role: menu.getAttribute('role'),
    };
  });
}

const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
try {
  // ── A. 手机 390×844 × 暗/亮：锚定浮层 ────────────────────────────────────
  for (const theme of ['dark', 'light']) {
    const tag = `p2-m-${theme}`;
    const { ctx, page } = await newCtx(browser, { width: 390, height: 844, theme });
    try {
      await page.waitForFunction(() => window.__nfMobileLayer && window.__nfMobileLayer.active === true, { timeout: 15000 });
      await page.locator('.mobile-page[data-page="messages"] .mobile-page-body #fm-conversations .fm-conv-row').first().click();
      await page.waitForFunction(() => !!document.querySelector('.mobile-page[data-page="conversation"].live'));
      await page.waitForTimeout(700);
      const CONV_ROWS = '.mobile-page[data-page="conversation"] .row';

      // A1 对方气泡（视口内可见行）：上方浮层 + 尾在下缘 + 跟随主题底色。
      const a1 = await pickVisibleRow(page, CONV_ROWS, { side: 'theirs' });
      await longPress(page, CONV_ROWS, a1);
      try {
        await page.waitForSelector('.nf-anchor-menu', { timeout: 5000 });
      } catch (e) {
        const dbg = await page.evaluate(() => ({
          bodyClass: document.body.className.slice(0, 80),
          convRows: document.querySelectorAll('.mobile-page[data-page="conversation"] .row').length,
          rowsAnywhere: document.querySelectorAll('.row').length,
          rowParents: [...new Set([...document.querySelectorAll('.row')].map((r) => (r.parentElement?.id || r.parentElement?.className || '').slice(0, 50)))].slice(0, 6),
          arming: !!document.querySelector('.nf-lp-arming, .nf-lp-firing'),
          plainMenu: !!document.querySelector('.nf-anchor-menu'),
          menuClass: document.querySelector('.nf-anchor-menu')?.className || null,
        }));
        console.error('A1 DEBUG', JSON.stringify(dbg), 'PAGEERRORS', JSON.stringify(errors.slice(0, 4)));
        throw e;
      }
      await page.waitForTimeout(300);
      let p = await probeMenu(page);
      ok(`${tag} 菜单出现且 role=menu`, p.found && p.role === 'menu', String(p.role));
      ok(`${tag} 网格展示（display:grid）`, p.display === 'grid', p.display);
      ok(`${tag} 菜单项集合零增删（5 项）`, p.itemText.length === 5, JSON.stringify(p.itemText));
      ok(`${tag} 项触击域 ≥44px`, p.itemMinH >= 44, String(p.itemMinH));
      ok(`${tag} 菜单本体 user-select:none`, p.userSelect === 'none', p.userSelect);
      ok(`${tag} 三角尾存在（12px）`, p.tailWidth === 12, String(p.tailWidth));
      const themeBg = theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(28, 31, 39)';
      ok(`${tag} 底色跟随主题（--ds-surface=${themeBg}）`, p.background === themeBg, p.background);
      ok(`${tag} 浮层在锚上方且不遮锚`, p.anchorRect && p.menuRect.bottom <= p.anchorRect.top + 2, JSON.stringify({ menu: p.menuRect, anchor: p.anchorRect }));
      ok(`${tag} 未翻面（尾在下缘）`, !p.belowClass, String(p.belowClass));
      ok(`${tag} 横向钳在视口内`, p.menuRect.left >= 8 && p.menuRect.right <= 382, JSON.stringify(p.menuRect));
      await shot(page, `${tag}-01-other-bubble-menu`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.nf-anchor-menu', { state: 'detached', timeout: 5000 });
      ok(`${tag} Esc 收口`, true);

      // A2 自己气泡（视口内可见行）：同形态。
      const a2 = await pickVisibleRow(page, CONV_ROWS, { side: 'ours' });
      await longPress(page, CONV_ROWS, a2);
      await page.waitForSelector('.nf-anchor-menu', { timeout: 5000 });
      await page.waitForTimeout(300);
      p = await probeMenu(page);
      ok(`${tag} 自己气泡同壳`, p.found && p.display === 'grid' && p.itemText.length === 5, JSON.stringify(p.itemText));
      await shot(page, `${tag}-02-self-bubble-menu`);

      // A3 引用 → 输入栏胶囊（链路零改动的端到端证据）。
      await page.locator('.nf-anchor-menu button', { hasText: '引用' }).first().click();
      try {
        await page.waitForSelector('.att-strip-quotes .att-ref', { timeout: 5000, state: 'attached' });
      } catch (e) {
        const dbg = await page.evaluate(() => {
          const strip = document.querySelector('.att-strip-quotes');
          return {
            menuOpen: !!document.querySelector('.nf-anchor-menu'),
            stripAny: !!strip,
            stripHTML: strip ? strip.innerHTML.slice(0, 160) : null,
            stripDisplay: strip ? getComputedStyle(strip).display : null,
            stripInPreview: !!document.querySelector('#attachment-preview .att-strip-quotes'),
          };
        });
        console.error('A3 DEBUG', JSON.stringify(dbg), 'PAGEERRORS', JSON.stringify(errors.slice(-3)));
        throw e;
      }
      await page.waitForSelector('.att-strip-quotes .att-ref', { timeout: 5000 });
      await page.waitForTimeout(300);
      await shot(page, `${tag}-03-quote-capsule`);
      ok(`${tag} 引用胶囊出现`, true);
      await page.evaluate(() => document.querySelector('.att-strip-quotes .att-remove')?.click());
      await page.waitForTimeout(250);

      // A4 点外关闭。
      await ctxMenu(page, CONV_ROWS, -1);
      await page.waitForSelector('.nf-anchor-menu', { timeout: 5000 });
      await page.mouse.click(12, Math.round(844 / 2));
      await page.waitForSelector('.nf-anchor-menu', { state: 'detached', timeout: 5000 });
      ok(`${tag} 点外关闭`, true);

      // A5 贴顶：滚到顶后再下滚 60px——首泡距顶仅 ~44px，上方空间 < 菜单高
      // ⇒ 空间不足翻下方（尾在上缘）。直接贴顶时首泡距顶 ~104px 恰好容得下
      // 89px 菜单（合法上方落位），不足以触发翻转，故补这一段位移。
      await page.evaluate(() => {
        const row = document.querySelector('.mobile-page[data-page="conversation"] .row');
        let cur = row?.parentElement;
        while (cur && cur !== document.body) {
          const st = getComputedStyle(cur);
          if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 4) { cur.scrollTop = 0; break; }
          cur = cur.parentElement;
        }
      });
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const row = document.querySelector('.mobile-page[data-page="conversation"] .row');
        let cur = row?.parentElement;
        while (cur && cur !== document.body) {
          const st = getComputedStyle(cur);
          if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 4) { cur.scrollTop = 60; break; }
          cur = cur.parentElement;
        }
      });
      await page.waitForTimeout(400);
      await ctxMenu(page, CONV_ROWS, 0);
      await page.waitForSelector('.nf-anchor-menu', { timeout: 5000 });
      await page.waitForTimeout(250);
      p = await probeMenu(page);
      ok(`${tag} 贴顶翻下方（.nf-anchor-below）`, p.belowClass, JSON.stringify({ menuTop: p.menuRect.top, anchor: p.anchorRect }));
      ok(`${tag} 翻下后不遮锚`, p.anchorRect && p.menuRect.top >= p.anchorRect.bottom - 2, JSON.stringify({ menu: p.menuRect, anchor: p.anchorRect }));
      await shot(page, `${tag}-04-top-flip-below`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);

      // A6 主会话腿（msgQuote 分支）在本静态夹具**不可达**：手机层 #chat 主会话流
      // 依赖的懒挂载链在纯静态桩下不渲染（history-loader 不完成，#chat .row = 0，
      // 基线 tip 同样如此——夹具限制，非本批回归）。msgQuote 的手机分支只比
      // messages.js 分支多一个锚元素命中器（anchorElForMenu，与桌面右键同一
      // 门控面），壳/构建/定位全部同一条 showAnchoredMenu——朋友面 A1–A5 已
      // 端到端覆盖；桌面右键（showPopupMenu 桌面腿）在 bot-profile 套件覆盖。
    } catch (e) {
      await shot(page, `${tag}-99-error`).catch(() => {});
      throw e;
    }
    await ctx.close();
  }

  // ── B. 桌面 1440×900 与 1280×800 × 暗/亮：次级面板换板 ───────────────────
  for (const [width, height] of [[1440, 900], [1280, 800]]) {
    for (const theme of ['dark', 'light']) {
      const tag = `p2-d${width}-${theme}`;
      const { ctx, page } = await newCtx(browser, { width, height, theme });
      try {
        // B1 Bot 资料页 → Soul 子面板：hidden ⇒ computed display:none。
        await page.evaluate(async () => {
          const m = await import('/js/botMode.js');
          m.openBotProfileModal({ id: 'bot-1', name: '小星', sessionId: 'bot-sess-1', isDefault: false, intro: '', avatarUrl: '', plugins: [], projectIds: [] });
        });
        await page.waitForSelector('.bot-profile-modal', { timeout: 8000 });
        await page.waitForTimeout(500);
        await page.click('.bot-profile-soul-nav');
        await page.waitForSelector('.bot-profile-subpage-panel[data-profile-subpage="soul"]', { timeout: 5000 });
        await page.waitForTimeout(400);
        const probe = await page.evaluate(() => {
          const frame = document.querySelector('.bot-profile-modal-frame');
          const parent = frame?.querySelector('.bot-modal:not(.bot-profile-subpage-panel)') || null;
          const sub = frame?.querySelector('.bot-profile-subpage-panel') || null;
          const disp = (n) => (n ? getComputedStyle(n).display : null);
          const fr = frame?.getBoundingClientRect();
          const sr = sub?.getBoundingClientRect();
          return {
            parentHidden: parent?.hidden ?? null,
            parentDisplay: disp(parent),
            subDisplay: disp(sub),
            subTop: sr ? Math.round(sr.top) : null,
            subH: sr ? Math.round(sr.height) : null,
            frameTop: fr ? Math.round(fr.top) : null,
            fabVisible: !!document.querySelector('#bot-profile-source-fab'),
          };
        });
        ok(`${tag} 父面板 hidden ⇒ display:none`, probe.parentHidden === true && probe.parentDisplay === 'none', JSON.stringify(probe));
        ok(`${tag} 子面板可见且独占 frame`, probe.subDisplay !== 'none' && probe.subH > 200 && probe.subTop === probe.frameTop, JSON.stringify(probe));
        ok(`${tag} 子面板操作条 FAB 在场`, probe.fabVisible, '');
        await shot(page, `${tag}-01-bot-soul-subpage`);

        // B2 Esc 返回腿：父面板还原（display:flex）。
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        const restoredEsc = await page.evaluate(() => {
          const parent = document.querySelector('.bot-profile-modal-frame .bot-modal:not(.bot-profile-subpage-panel)');
          return {
            backdrop: !!document.querySelector('.bot-modal-backdrop'),
            subStill: !!document.querySelector('.bot-profile-subpage-panel'),
            frame: !!document.querySelector('.bot-profile-modal-frame'),
            parent: parent ? { hidden: parent.hidden, display: getComputedStyle(parent).display } : null,
          };
        });
        ok(`${tag} Esc 返回还原父面板`, restoredEsc.parent && restoredEsc.parent.hidden === false && restoredEsc.parent.display === 'flex', JSON.stringify(restoredEsc));

        // B3 ‹ 返回腿（kit 返回头）+ 人设子面板。
        await page.click('.bot-profile-intro-nav');
        await page.waitForSelector('.bot-profile-subpage-panel[data-profile-subpage="intro"]', { timeout: 5000 });
        await page.waitForTimeout(300);
        await page.click('.profile-subpage-back-btn');
        await page.waitForTimeout(300);
        const restoredBtn = await page.evaluate(() => {
          const parent = document.querySelector('.bot-profile-modal-frame .bot-modal:not(.bot-profile-subpage-panel)');
          return parent ? { hidden: parent.hidden, display: getComputedStyle(parent).display } : null;
        });
        ok(`${tag} ‹ 返回还原父面板`, restoredBtn && restoredBtn.hidden === false && restoredBtn.display === 'flex', JSON.stringify(restoredBtn));
        await shot(page, `${tag}-02-bot-profile-restored`);

        // B4 好友资料页 → 自我介绍子面板（同一 kit 机制的第二消费方）。
        await page.evaluate(() => document.querySelector('.bot-modal-backdrop')?.remove());
        await page.evaluate(async () => {
          const m = await import('/js/profileFace.js');
          const seed = JSON.parse(localStorage.getItem('fm_api_mock_seed'));
          await m.openFriendProfile(seed.friends[0]);
        });
        await page.waitForTimeout(900);
        const bioNav = await page.$('[data-pf-nav="bio"]');
        ok(`${tag} 好友资料页打开`, !!bioNav, '');
        if (bioNav) {
          await bioNav.click();
          await page.waitForSelector('#profile-face-overlay .profile-subpage-panel', { timeout: 5000 });
          await page.waitForTimeout(400);
          const fprobe = await page.evaluate(() => {
            const ov = document.querySelector('#profile-face-overlay');
            const sub = ov?.querySelector('.profile-subpage-panel') || null;
            const parent = ov?.querySelector('.pf-modal') || null;
            return {
              parentHidden: parent?.hidden ?? null,
              parentDisplay: parent ? getComputedStyle(parent).display : null,
              subDisplay: sub ? getComputedStyle(sub).display : null,
            };
          });
          ok(`${tag} 好友自我介绍换板（hidden ⇒ display:none）`, fprobe.parentHidden === true && fprobe.parentDisplay === 'none' && fprobe.subDisplay !== 'none', JSON.stringify(fprobe));
          await shot(page, `${tag}-03-friend-bio-subpage`);
          const back = await page.$('.profile-subpage-back-btn');
          if (back) { await back.click(); await page.waitForTimeout(300); }
        }
        await page.evaluate(() => document.querySelector('#profile-face-overlay')?.remove());
      } catch (e) {
        await shot(page, `${tag}-99-error`).catch(() => {});
        throw e;
      }
      await ctx.close();
    }
  }

  ok('全场景 0 新增 pageerror（已知 mock 噪声除外）',
    errors.filter((e) => !e.text.includes("reading 'dataset'") && !e.text.includes('ResizeObserver loop')).length === 0,
    JSON.stringify(errors));
  writeFileSync(join(EVIDENCE_DIR, 'phase2-spec-report.json'), JSON.stringify({ checks, errors, at: new Date().toISOString() }, null, 2));
  console.log(`\nALL PASSED (${checks} checks)`);
} finally {
  await browser.close();
}
