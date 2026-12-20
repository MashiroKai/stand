// anchored-menu-and-subpanel.spec.mjs — task#4749 终审真渲染验收（作者令 2026-12-14
// 09:54 选款 + 09:56 真实内容令）：
//   ① 手机 390×844（亮/暗）：消息类长按菜单 = 锚定浮层（跟随主题）——四项横排
//      一格一项（复制/转发/引用/多选转发，「转发给 agent」删）、标签单行、自己/对方
//      气泡、贴顶翻下、真计时腿长按、点外/Esc/选项收口、引用 → 输入栏胶囊、
//      触击域 ≥44、user-select 抑制、尾尖 elementFromPoint 可见性（上/下两姿态）；
//   ② 桌面 1440×900 / 1280×800（亮/暗）：次级面板壳定稿——通用标准框面（头部分隔
//      线 + 内容铺平）、面板名居中胶囊、<> 源码切换左下圆钮、编辑视图右下角圆形
//      悬浮保存钮、父面板 ×/✓ 底栏子页期间隐藏、无小字说明；hidden ⇒ computed
//      display:none、子面板独占 frame、‹ 与 Esc 两条返回腿。
// 夹具 = 真实内容（真名/真实工作对话/真实时间戳，作者令 09:56）；修前对照证据在
// evidence/phase2/（p2-*，禁覆盖）；修后实拍落 evidence/phase4/（p4-*）。
// 基架 = scripts/lib/visual-harness（loadPlaywright/launchBrowser）+ 阶段 1
// capture-task4749.mjs 同款静态树桩（fm_api_mock 种子 + WS 帧），零后端、非 6138。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = join(ROOT_DIR, 'src', 'main', 'resources', 'web');
// 修后实拍落 phase4/（phase2/ 的 p2-* 是修前证据——终审对照用，禁覆盖）。
const EVIDENCE_DIR = join(ROOT_DIR, '..', '..', 'tmp', 'task-4749-7daf0461', 'evidence', 'phase4');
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
  intro: '值守部署巡检与告警跟进，异常时先给结论再给证据。', avatar: null, avatarUrl: '',
  plugins: [], projectIds: [], modelRef: null, subagentModelRef: null,
  createdAt: Date.now() - 86400e3, updatedAt: Date.now() - 3600e3,
};
const BOT_PROFILE = {
  bot: BOT,
  soul: '# 身份\n你是「小星」，值守部署巡检与告警跟进的助手：先给结论，再给证据。\n\n# 行为边界\n- 只回答与部署、告警、回滚相关的问题；\n- 涉及生产变更必须先列出影响面，等确认再执行；\n- 不主动推送未经确认的操作。',
  intro: BOT.intro,
  projects: [], plugins: [], modelRef: null, subagentModelRef: null,
};
// 真实内容夹具（作者令 2026-12-14 09:56「演示全部换成真实的内容」）：真名、
// 真实工作对话、真实时间戳（真实时钟回溯）——零「短消息 N」式占位串。
const FRIEND = { userId: 'u-linxm', neblinkId: 'linxiaoman', name: '林小满', avatarUrl: '', since: Date.now() - 86400e3 * 30 };
// 好友会话 12 条（长列表 + 顶端/底端极限机位的行程余量），自己/对方交替。
const FM_MESSAGES = Array.from({ length: 12 }, (_, i) => ({
  id: 100 + i,
  senderId: i % 2 === 0 ? 'u-linxm' : 'me',
  kind: 'text',
  body: [
    '下午的评审改到三点了吗？我看日历上还是两点半',
    '改了，三点 A 区会议室。纪要我整理好发你',
    '收到。那份 Bot 网关的重试策略我看了，第 3 节的指数退避建议改成 250ms 起步——现在 500ms 首重太保守，长尾会拖到 8s 以上。我把对比数据整理如下：\n\n- 500ms / 2s / 8s：P95 = 7.4s\n- 250ms / 1s / 4s：P95 = 3.1s\n\n下午碰一下？',
    '好，我把两档参数都做成配置项，评审现场切换演示',
    '另外 gateway 的健康检查阈值记得从 30s 收到 10s，灰度两台先观察',
    '已经在灰度了，error 率没有抬升，明天全量',
    'Q4-巡检报告.xlsx 我放共享盘了，第 2 页有长尾分布图',
    '看到了，3.1s 那条曲线就是我们讨论的目标档',
    '回滚脚本我再过一遍，命名统一成 rollback-v2',
    '命名统一没问题，脚本里的超时也一起改成 4s 档',
    '行，那下午三点见',
    '见，我把白板图也带上',
  ][i],
  createdAt: Date.now() - (12 - i) * 7 * 60e3,
}));
// 主会话历史（桌面 Bot 资料卡的背景会话）。
const HIST = [
  { type: 'user', text: '把 gateway 的健康检查阈值从 30s 调到 10s，灰度两台先观察', timestamp: Date.now() - 22 * 60e3 },
  { type: 'ai', text: '已下发灰度配置（两台）：阈值 30s → 10s。当前 error 率 0.02%，无抬升。观察一个探测周期后我再同步全量。', timestamp: Date.now() - 18 * 60e3 },
  { type: 'user', text: '重试策略那份文档第 3 节的退避参数也一起改，250ms 起步', timestamp: Date.now() - 9 * 60e3 },
  { type: 'ai', text: '退避档位已改为 250ms / 1s / 4s（原 500ms / 2s / 8s）。P95 预期从 7.4s 降到 3.1s，与林小满整理的对比数据一致。', timestamp: Date.now() - 6 * 60e3 },
];

async function newCtx(browser, { width, height, theme } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: width || 1440, height: height || 900 },
    deviceScaleFactor: 2,
    hasTouch: (width || 1440) < 768,
    colorScheme: theme === 'light' ? 'light' : 'dark',
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push({
    scope: `${width}x${height}-${theme}`,
    text: String(e).slice(0, 300),
    stack: e && e.stack ? String(e.stack).slice(0, 1200) : '',
  }));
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
    // 守卫：initScript 也会跑进 documentElement 为 null 的辅助文档（about:blank
    // 等无 <html> 的早期文档）——不守卫则每场景 1 条 "reading 'dataset'" 噪声
    // （终审③证据：evidence/baseline-noise.json 基线 tip 同栈、noise-probe-guard
    // 守卫变体 0 错，来源=本夹具而非 app）。
    if (document.documentElement) document.documentElement.dataset.theme = theme;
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

/** 真触腿（验收退回 ③ 2026-12-14）：CDP Input.dispatchTouchEvent 走真输入管线
 *  ——modality=touch ⇒ 开层后落焦首项不命中 :focus-visible，与真手指同判据
 *  （in-page 合成 TouchEvent 不更新输入模态，实拍会误现 UA 焦点环）。 */
async function longPressReal(page, rowSel, index = -1) {
  const pt = await page.evaluate(({ rowSel, index }) => {
    const rows = [...document.querySelectorAll(rowSel)];
    const row = index === -1 ? rows[rows.length - 1] : rows[index];
    if (!row) throw new Error(`row not found: ${rowSel}[${index}] (have ${rows.length})`);
    const b = row.querySelector('.bubble') || row;
    const r = b.getBoundingClientRect();
    // 触点必须 elementFromPoint 真命中本行（输入坞/悬浮件遮挡时换点重试）。
    const candidates = [
      [r.left + r.width * 0.5, r.top + r.height * 0.5],
      [r.left + r.width * 0.35, r.top + r.height * 0.4],
      [r.left + r.width * 0.65, r.top + r.height * 0.6],
      [r.left + 12, r.top + r.height * 0.5],
    ];
    for (const [cx, cy] of candidates) {
      const hit = document.elementFromPoint(Math.round(cx), Math.round(cy));
      if (hit && row.contains(hit)) {
        window.__nfP2Anchor = b;
        return { x: Math.round(cx), y: Math.round(cy) };
      }
    }
    throw new Error(`no unobstructed point on row ${index} (rect ${JSON.stringify(r)})`);
  }, { rowSel, index });
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y }] });
  await page.waitForTimeout(750);
  const diag = await page.evaluate(() => ({
    arming: !!document.querySelector('.nf-lp-arming'),
    firing: !!document.querySelector('.nf-lp-firing'),
    menu: !!document.querySelector('.nf-anchor-menu'),
  }));
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach().catch(() => {});
  await page.waitForTimeout(250);
  if (!diag.menu) console.error('LONGPRESS-REAL DIAG', JSON.stringify({ pt, diag }));
  return diag;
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
 *  尾向、令牌底色、抑制与触击域。尾可见性用 **尾尖命中测试**：elementFromPoint
 *  在尾尖那一点必须命中浮层本体（::after 属宿主元素——被外层 overflow 裁掉时
 *  该点命中的是浮层下面的元素；computed width 量不出裁剪，阶段 2 终审拍板）。 */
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
    const below = menu.classList.contains('nf-anchor-below');
    // 尾尖 = 尾件 12×12 旋转 45° 的出框尖角方向 4px 处（diamond 半对角 8.49px，
    // 4px 深处横截仍有 ~9px 宽，容 ±4px 误差）。x：--nf-tail-x 相对 padding box，
    // 加 1px 左描边校准。
    const tailX = parseFloat(bs.getPropertyValue('--nf-tail-x')) || mr.width / 2;
    const tipX = mr.left + (parseFloat(bs.borderLeftWidth) || 0) + tailX;
    const tipY = below ? mr.top - 4 : mr.bottom + 4;
    const hit = document.elementFromPoint(tipX, tipY);
    const scroll = menu.querySelector('.nf-anchor-scroll');
    return {
      found: true,
      display: bs.display,
      overflowMenu: `${bs.overflowX}/${bs.overflowY}`,
      scrollDisplay: scroll ? getComputedStyle(scroll).display : null,
      scrollOverflowY: scroll ? getComputedStyle(scroll).overflowY : null,
      background: bs.backgroundColor,
      backdropFilter: bs.backdropFilter || bs.webkitBackdropFilter || 'none',
      radius: bs.borderRadius,
      userSelect: bs.userSelect,
      itemText: items.map((b) => b.textContent.trim()),
      itemMinH: btn0 ? parseFloat(btn0.minHeight) : 0,
      tailWidth: parseFloat(tail.width) || 0,
      tailTipHit: !!(hit && hit instanceof Element && (hit === menu || hit.closest('.nf-anchor-menu') === menu)),
      tailTipHitTag: hit ? `${hit.tagName}.${String(hit.className).slice(0, 40)}` : null,
      tailTip: { x: Math.round(tipX), y: Math.round(tipY) },
      menuRect: { top: Math.round(mr.top), bottom: Math.round(mr.bottom), left: Math.round(mr.left), right: Math.round(mr.right) },
      anchorRect,
      belowClass: below,
      role: menu.getAttribute('role'),
    };
  });
}

/** 标签单行探针（终审作者令 2026-12-14 09:54：文字限制在单行）：
 *  对每个项标签取文本节点做 Range 行盒解剖——全部标签行盒数 = 1（不换行）。 */
async function probeLabelLines(page) {
  return page.evaluate(() => {
    const labels = [...document.querySelectorAll('.nf-anchor-menu .ui-btn-label')];
    const perLabel = labels.map((label) => {
      const tn = label.firstChild;
      if (!tn || tn.nodeType !== Node.TEXT_NODE) return { label: label.textContent, lines: -1 };
      const r = document.createRange();
      r.selectNodeContents(tn);
      return { label: tn.textContent, lines: [...r.getClientRects()].filter((x) => x.width > 1).length };
    });
    return {
      count: labels.length,
      perLabel,
      allSingleLine: perLabel.length > 0 && perLabel.every((x) => x.lines === 1),
    };
  });
}

const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);
try {
  // ── A. 手机 390×844 × 暗/亮：锚定浮层 ────────────────────────────────────
  for (const theme of ['dark', 'light']) {
    const tag = `p4-m-${theme}`;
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
      ok(`${tag} 内层标准菜单键列表（.nf-anchor-scroll display:flex 竖排）`, p.scrollDisplay === 'flex', String(p.scrollDisplay));
      ok(`${tag} 外层零裁剪（overflow visible——尾件出框半边不被裁）`, p.overflowMenu === 'visible/visible', p.overflowMenu);
      ok(`${tag} 内层承载滚动（overflow-y:auto）`, p.scrollOverflowY === 'auto', String(p.scrollOverflowY));
      // 终审作者令 2026-12-14 09:54 裁定 1/2：四项（转发给 agent 删——统一转发入口
      // 已含 Spider/Bot；多选转发保留——全仓唯一多选入口）、横排一格一项。
      const EXPECT_ITEMS = ['复制', '转发', '引用', '多选转发'];
      ok(`${tag} 菜单项集合（4 项：复制/转发/引用/多选转发，无「转发给 agent」）`,
        p.itemText.length === 4 && EXPECT_ITEMS.every((l) => p.itemText.includes(l)) && !p.itemText.includes('转发给 agent'),
        JSON.stringify(p.itemText));
      ok(`${tag} 项触击域 ≥44px`, p.itemMinH >= 44, String(p.itemMinH));
      ok(`${tag} 菜单本体 user-select:none`, p.userSelect === 'none', p.userSelect);
      ok(`${tag} 三角尾存在（12px）`, p.tailWidth === 12, String(p.tailWidth));
      ok(`${tag} 尾尖命中浮层（elementFromPoint，上方姿态）`, p.tailTipHit, JSON.stringify({ tip: p.tailTip, hit: p.tailTipHitTag }));
      const lw = await probeLabelLines(page);
      ok(`${tag} 标签全部单行（Range 行盒数 = 1）`, lw.allSingleLine, JSON.stringify(lw.perLabel));
      // 2026-12-19 15:03 作者令（下拉弹窗里的按钮必须符合按钮设计标准）：
      // 玻璃材质单源沿用（--fab-glass-bg / --nf-glass-input-filter），内容改为竖排
      // UI Kit 标准菜单键（.ui-btn.ui-btn-menu），面板圆角随圆角菜单面板档 card-md(14px)。
      const themeGlass = theme === 'light' ? 'rgba(255, 255, 255, 0.16)' : 'rgba(24, 28, 38, 0.16)';
      ok(`${tag} 底色跟随主题（玻璃胶囊 --fab-glass-bg=${themeGlass}）`, p.background === themeGlass, p.background);
      ok(`${tag} 玻璃材质 backdrop-filter 生效`, /blur\(/.test(p.backdropFilter), p.backdropFilter);
      ok(`${tag} 圆角菜单面板档（--ds-radius-card-md 14px）`, Math.round(parseFloat(p.radius)) === 14, p.radius);
      ok(`${tag} 浮层在锚上方且不遮锚`, p.anchorRect && p.menuRect.bottom <= p.anchorRect.top + 2, JSON.stringify({ menu: p.menuRect, anchor: p.anchorRect }));
      ok(`${tag} 未翻面（尾在下缘）`, !p.belowClass, String(p.belowClass));
      ok(`${tag} 横向钳在视口内`, p.menuRect.left >= 8 && p.menuRect.right <= 382, JSON.stringify(p.menuRect));
      await shot(page, `${tag}-01-other-bubble-menu`);
      // 尾件 2× 特写：菜单与气泡边缘同框（终审拍板——平边病灶的对照证据）。
      await page.screenshot({
        path: join(EVIDENCE_DIR, `${tag}-05-tail-above-2x.png`),
        clip: {
          x: Math.max(0, Math.min(p.menuRect.left, p.anchorRect.left) - 8),
          y: Math.max(0, p.menuRect.top - 8),
          width: Math.min(390, Math.max(p.menuRect.right, p.anchorRect.right) - Math.min(p.menuRect.left, p.anchorRect.left) + 16),
          height: Math.min(844 - Math.max(0, p.menuRect.top - 8), p.anchorRect.bottom - p.menuRect.top + 16),
        },
      });
      await page.keyboard.press('Escape');
      await page.waitForSelector('.nf-anchor-menu', { state: 'detached', timeout: 5000 });
      ok(`${tag} Esc 收口`, true);

      // A2 自己气泡（视口内可见行）：同形态。**真触腿**（验收退回 ③）：CDP 真
      // touch 长按开层 ⇒ 落焦首项零 UA 焦点描边（指针/触摸不命中 :focus-visible，
      // CSS 侧 :focus:not(:focus-visible) 兜底压环；键盘开层仍画环——可达性不回退）。
      const a2 = await pickVisibleRow(page, CONV_ROWS, { side: 'ours' });
      await longPressReal(page, CONV_ROWS, a2);
      await page.waitForSelector('.nf-anchor-menu', { timeout: 5000 });
      await page.waitForTimeout(300);
      p = await probeMenu(page);
      ok(`${tag} 自己气泡同壳`, p.found && p.scrollDisplay === 'flex' && p.itemText.length === 4, JSON.stringify(p.itemText));
      const ring = await page.evaluate(() => {
        const btn = document.querySelector('.nf-anchor-menu button:focus');
        if (!btn) return { focused: false };
        const cs = getComputedStyle(btn);
        return {
          focused: true,
          outlineStyle: cs.outlineStyle,
          outlineWidth: cs.outlineWidth,
          focusVisible: btn.matches(':focus-visible'),
        };
      });
      ok(`${tag} 长按开层零焦点环（真触 + 非键盘 focus 压描边）`,
        ring.focused && (ring.outlineStyle === 'none' || parseFloat(ring.outlineWidth) === 0), JSON.stringify(ring));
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
      ok(`${tag} 尾尖命中浮层（elementFromPoint，下方姿态）`, p.tailTipHit, JSON.stringify({ tip: p.tailTip, hit: p.tailTipHitTag }));
      await shot(page, `${tag}-04-top-flip-below`);
      // 尾件 2× 特写（下方姿态：尾在上缘、尖朝气泡）。
      await page.screenshot({
        path: join(EVIDENCE_DIR, `${tag}-06-tail-below-2x.png`),
        clip: {
          x: Math.max(0, Math.min(p.menuRect.left, p.anchorRect.left) - 8),
          y: Math.max(0, p.anchorRect.top - 8),
          width: Math.min(390, Math.max(p.menuRect.right, p.anchorRect.right) - Math.min(p.menuRect.left, p.anchorRect.left) + 16),
          height: Math.min(844 - Math.max(0, p.anchorRect.top - 8), p.menuRect.bottom - p.anchorRect.top + 16),
        },
      });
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
      const tag = `p4-d${width}-${theme}`;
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
          // 终审作者令 2026-12-14 09:54：胶囊标题居中、源码切换 <> 左下圆钮、
          // 父面板 ×/✓ 药丸底栏子页期间隐藏（底部叉号退役）。
          const pill = sub?.querySelector('.profile-subpage-title-pill') || null;
          const pillRect = pill?.getBoundingClientRect();
          const headRect = sub?.querySelector('.profile-subpage-header')?.getBoundingClientRect();
          const srcFab = document.querySelector('#bot-profile-source-fab');
          const fabBar = frame?.querySelector('.bot-profile-fab-bar') || null;
          return {
            parentHidden: parent?.hidden ?? null,
            parentDisplay: disp(parent),
            subDisplay: disp(sub),
            subTop: sr ? Math.round(sr.top) : null,
            subH: sr ? Math.round(sr.height) : null,
            frameTop: fr ? Math.round(fr.top) : null,
            pillCentered: !!(pill && pillRect && headRect && Math.abs((pillRect.left + pillRect.width / 2) - (headRect.left + headRect.width / 2)) <= 2 && Math.abs((pillRect.top + pillRect.height / 2) - (headRect.top + headRect.height / 2)) <= 2),
            pillText: pill?.textContent || null,
            // 胶囊肉眼可见（验收退回 ①）：.fcv-headpill 同款玻璃配方——描边 1px、
            // 阴影在册、玻璃底（渐变发丝线或实底）。
            pillGlass: (() => {
              if (!pill) return null;
              const cs = getComputedStyle(pill);
              return {
                borderW: cs.borderTopWidth,
                borderPainted: cs.borderTopStyle !== 'none' && cs.borderTopColor !== 'rgba(0, 0, 0, 0)',
                shadow: cs.boxShadow !== 'none',
                bgPainted: cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none',
                radius: cs.borderTopLeftRadius,
              };
            })(),
            headLine: (() => {
              const head = sub?.querySelector('.profile-subpage-header');
              if (!head) return null;
              const cs = getComputedStyle(head);
              return `${cs.borderBottomWidth} ${cs.borderBottomStyle}`;
            })(),
            srcFabInSub: !!(srcFab && sub?.contains(srcFab)),
            srcFabLeftHalf: !!(srcFab && sr && srcFab.getBoundingClientRect().left < sr.left + sr.width / 2),
            fabBarHidden: !fabBar || getComputedStyle(fabBar).display === 'none',
          };
        });
        ok(`${tag} 父面板 hidden ⇒ display:none`, probe.parentHidden === true && probe.parentDisplay === 'none', JSON.stringify(probe));
        ok(`${tag} 子面板可见且独占 frame`, probe.subDisplay !== 'none' && probe.subH > 200 && probe.subTop === probe.frameTop, JSON.stringify(probe));
        ok(`${tag} 面板名居中胶囊（.profile-subpage-title-pill 视觉居中于头行）`, probe.pillCentered && probe.pillText === 'Soul.md', JSON.stringify({ pillText: probe.pillText, pillCentered: probe.pillCentered }));
        // 胶囊肉眼可见（验收退回 ① 2026-12-14）：描边 1px + 阴影在册 + 玻璃底，
        // 头部零分隔线（胶囊款头部）。
        ok(`${tag} 胶囊肉眼可见（描边+阴影+玻璃底，.fcv-headpill 同款 token）`,
          probe.pillGlass && probe.pillGlass.borderW === '1px' && probe.pillGlass.borderPainted && probe.pillGlass.shadow && probe.pillGlass.bgPainted, JSON.stringify(probe.pillGlass));
        ok(`${tag} 头部零分隔线（胶囊款头部）`, probe.headLine === '0px none', String(probe.headLine));
        ok(`${tag} <> 源码切换在子页内左下（cornerFabs.bl）`, probe.srcFabInSub && probe.srcFabLeftHalf, JSON.stringify({ srcFabInSub: probe.srcFabInSub, srcFabLeftHalf: probe.srcFabLeftHalf }));
        ok(`${tag} 父面板 ×/✓ 底栏子页期间隐藏`, probe.fabBarHidden, String(probe.fabBarHidden));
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

        // B3 ‹ 返回腿（kit 返回头）+ 人设子面板（编辑视图：右下角圆形悬浮保存钮）。
        await page.click('.bot-profile-intro-nav');
        await page.waitForSelector('.bot-profile-subpage-panel[data-profile-subpage="intro"]', { timeout: 5000 });
        await page.waitForTimeout(300);
        const introProbe = await page.evaluate(() => {
          const sub = document.querySelector('.bot-profile-subpage-panel[data-profile-subpage="intro"]');
          const subRect = sub?.getBoundingClientRect();
          const saveFab = sub?.querySelector('.profile-subpage-save-fab') || null;
          const fabRect = saveFab?.getBoundingClientRect();
          const fabBar = document.querySelector('.bot-profile-modal-frame .bot-profile-fab-bar');
          return {
            saveFabPresent: !!saveFab,
            saveFabBottomRight: !!(fabRect && subRect && fabRect.right > subRect.left + subRect.width / 2 && fabRect.bottom > subRect.top + subRect.height / 2),
            hintGone: !sub?.textContent.includes('最多 300 字'),
            fabBarHidden: !fabBar || getComputedStyle(fabBar).display === 'none',
          };
        });
        ok(`${tag} 编辑视图右下角圆形悬浮保存钮（saveFab，同一 handleSave 链）`,
          introProbe.saveFabPresent && introProbe.saveFabBottomRight, JSON.stringify(introProbe));
        ok(`${tag} 编辑视图无小字说明（03:58 作者令）+ 底栏隐藏`, introProbe.hintGone && introProbe.fabBarHidden, JSON.stringify(introProbe));
        // 保存钮两态（验收退回 ② 2026-12-14）：未修改 = 禁用灰显（disabled +
        // aria-disabled + grayscale 灰显面）；真实输入修改后 = 复亮可用。脏态门
        // = 进入时字段快照（introInput 仅本子页可编辑）∪ 保存在途（saveBtn.disabled）。
        const saveGateOff = await page.evaluate(() => {
          const saveFab = document.querySelector('.bot-profile-subpage-panel .profile-subpage-save-fab');
          if (!saveFab) return { present: false };
          const cs = getComputedStyle(saveFab);
          return {
            present: true,
            disabled: saveFab.disabled === true,
            ariaDisabled: saveFab.getAttribute('aria-disabled'),
            gray: (cs.filter || '').includes('grayscale'),
            opacity: cs.opacity,
          };
        });
        ok(`${tag} 未修改 ⇒ 保存钮禁用灰显（脏态门）`,
          saveGateOff.present && saveGateOff.disabled && saveGateOff.ariaDisabled === 'true' && saveGateOff.gray, JSON.stringify(saveGateOff));
        await shot(page, `${tag}-04-intro-save-disabled`);
        await page.fill('.bot-profile-intro-input', '明早九点前把周报发给林小满，抄送我。');
        await page.waitForTimeout(250);
        const saveGateOn = await page.evaluate(() => {
          const saveFab = document.querySelector('.bot-profile-subpage-panel .profile-subpage-save-fab');
          if (!saveFab) return { present: false };
          const cs = getComputedStyle(saveFab);
          return {
            present: true,
            disabled: saveFab.disabled === true,
            ariaDisabled: saveFab.getAttribute('aria-disabled'),
            opacity: cs.opacity,
          };
        });
        ok(`${tag} 修改后 ⇒ 保存钮复亮可用（同一 handleSave 链）`,
          saveGateOn.present && !saveGateOn.disabled && saveGateOn.ariaDisabled === 'false', JSON.stringify(saveGateOn));
        await shot(page, `${tag}-05-intro-save-enabled`);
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
          // 短标题胶囊同款玻璃面（验收退回 ①——长标题 Soul.md 由 B1 腿覆盖，此处
          // 短标题「自我介绍」同判据：描边 + 阴影在册）。
          const pillGlass = await page.evaluate(() => {
            const pill = document.querySelector('.profile-subpage-title-pill');
            if (!pill) return null;
            const cs = getComputedStyle(pill);
            return {
              text: pill.textContent,
              borderW: cs.borderTopWidth,
              borderPainted: cs.borderTopStyle !== 'none' && cs.borderTopColor !== 'rgba(0, 0, 0, 0)',
              shadow: cs.boxShadow !== 'none',
              bgPainted: cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none',
            };
          });
          ok(`${tag} 短标题胶囊同款玻璃面（描边+阴影+玻璃底）`,
            pillGlass && pillGlass.borderW === '1px' && pillGlass.borderPainted && pillGlass.shadow && pillGlass.bgPainted, JSON.stringify(pillGlass));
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

  // 已滤错误（**必须连同计数写进终报**，不得只报通过数——终审拍板 2026-12-14）：
  //   "Cannot read properties of null (reading 'dataset')" —— 每场景 1 条（6 场景 6 条），
  //     来源与基线对照证据见 evidence/baseline-noise.{json,md}：基线 tip 1936f0d19
  //     同夹具同现（加载期既有噪声，非本分支引入）。
  //   "ResizeObserver loop" —— 布局循环告警，Playwright 静态桩常见。
  const filtered = errors.filter((e) => e.text.includes("reading 'dataset'") || e.text.includes('ResizeObserver loop'));
  ok('全场景 0 新增 pageerror（已知 mock 噪声除外）',
    filtered.length === errors.length,
    JSON.stringify(errors));
  writeFileSync(join(EVIDENCE_DIR, 'phase4-spec-report.json'), JSON.stringify({ checks, errors, filtered: filtered.map((e) => e.text), at: new Date().toISOString() }, null, 2));
  console.log(`\nALL PASSED (${checks} checks)`);
} finally {
  await browser.close();
}
