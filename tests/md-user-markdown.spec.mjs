// md-user-markdown.spec.mjs — 批「用户侧 Markdown 可读性（#5505 补充，作者 2026-12-19
// 16:10「这张图就是用户侧发Md的内容会显示不清楚，特别是表格类」）」回归闸。
//
// 驱动真实前端（真 marked / highlight / 真实 CSS / 真实布局），静态服务 + page.route
// 模拟引擎端点 + WS 帧桩；不登录、不启隔离实例、不碰宿主数据与 :6138。
//
// 审计面（三类会话 × 用户侧 + 对方 + 引用）：
//   · Bot 会话：historyPage 历史恢复腿（.bubble.user / .bubble.ai）+ live 发送腿
//     （input.js → renderUserBubble）+ 引用块（m.quote）；
//   · 好友会话：我方（.fm-msg-bubble.bubble.user.ours）+ 好友（.theirs）+ 引用回复；
//   · 群聊会话：我方（ours）+ 群成员（.theirs）+ 成员引用回复。
//
// 判据（390 / 1440 × 亮 / 暗）：
//   M1 结构：用户侧含 markdown 语法的正文渲染为真实 DOM（table/pre/ul/blockquote/
//      任务列表 checkbox/行内 code），无原 md 标记残留；纯文本不改面。
//   M2 表格：容器 overflow-x:auto 且真实可横滚（scrollLeft 可改）、滚到最右末列可达
//      （不裁切）、无 mask-image、单元格 nowrap + min-width>0（不竖排不逐字换行）、
//      字号/行高 = 所在气泡正文、表头/边框/斑马纹层级存在且暗色非写死、文本对比度
//      ≥ 4.5；溢出时宿主带 .nf-has-xscroll + ::before '↔' 提示；1440 窄表不被拉满。
//   M3 代码块：pre overflow-x:auto 可横滚、pre code 撑宽（溢出计入 scrollWidth）、
//      无 mask、滚到最右右侧内距保留（行尾不贴边不裁切）；工具条按钮在容器内不溢出；
//      溢出时工具条 ::before '↔'；换行/行号开关切换正常并联动徽标。
//   M4 代码块/列表/引用/任务列表/行内代码的内距与行高与同档 Bot AI 气泡一致。
//   M5 引用块（含被引用的用户侧内容）在行内不溢出、不越视口、不压气泡。
//   M6 页面级无横向溢出；气泡自身无横向溢出；全程无未捕获 pageerror。
//   M7 SHOTS_DIR 提供时输出 390/1440 × 亮/暗 × 三类会话修后/修前截图。
//
// 运行：node tests/md-user-markdown.spec.mjs
// 可选 env：SHOTS_DIR=<dir>  SHOT_PREFIX=after|before
//          MD_BASELINE_REF=<git ref>  按该 ref 提供本次改动的 7 个文件 ⇒ 修前取证
//          MD_CAPTURE_ONLY=1          只截图/采证，不因修前不合判据而失败
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, extname, join, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB_ROOT = resolve(ROOT, 'src/main/resources/web');
const SHOTS_DIR = process.env.SHOTS_DIR ? resolve(process.env.SHOTS_DIR) : '';
const SHOT_PREFIX = process.env.SHOT_PREFIX || 'after';
const BASELINE_REF = process.env.MD_BASELINE_REF || '';
const CAPTURE_ONLY = process.env.MD_CAPTURE_ONLY === '1';
const MODIFIED_FILES = [
  'src/main/resources/web/css/chat.css',
  'src/main/resources/web/css/friends.css',
  'src/main/resources/web/css/mobileLayer.css',
  'src/main/resources/web/js/chat.js',
  'src/main/resources/web/js/dom.js',
  'src/main/resources/web/js/persistence.js',
  'src/main/resources/web/js/utils.js',
];
const BASELINE_OVERRIDES = new Map();
if (BASELINE_REF) {
  for (const rel of MODIFIED_FILES) {
    try {
      BASELINE_OVERRIDES.set(rel, execFileSync('git', ['show', `${BASELINE_REF}:${rel}`], { cwd: ROOT }));
    } catch { /* absent at ref: fall through to worktree */ }
  }
}
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

/* ─────────────── 夹具 ─────────────── */

const MARKDOWN = [
  '## 今日联调结论',
  '',
  '**结论**：三端一致，下面是要点与明细：',
  '',
  '- 联调项：登录态 `renderSessionWindow` 已一致',
  '- 待办一：补齐 390 宽表格可读性',
  '- 待办二：代码块可横向滚动',
  '',
  '- [x] 已完成：嵌入测试',
  '- [ ] 未完成：暗色回归',
  '',
  '> 引用：用户侧发送的 Markdown 也要清楚可读。',
  '',
  '| 模块 | 负责方 | 状态 | 接口路径 | 备注 |',
  '| --- | --- | --- | --- | --- |',
  '| 会话窗 | 前端组 | 已完成 | `/api/conversations/messages` | 需要 390 宽可读 |',
  '| 消息气泡 | 设计组 | 联调中 | `/api/v1/render/session-window` | 表格不得挤成竖排 |',
  '| 附件卡片 | 后端组 | 待验证 | `/api/attachments/download` | 长路径不得裁切 |',
  '',
  '```js',
  'export function renderSessionWindowMarkdown(content, options = {}) {',
  '  const normalized = content.replace(/\\r\\n/g, "\\n").trim();',
  '  return renderMarkdownWithMath(normalized, false, { safe: true });',
  '}',
  '```',
  '',
  '详见 [联调文档](https://example.com/session-window)。',
].join('\n');

const NARROW = [
  '这是一段足够宽的说明文字用来撑开气泡宽度，让后面的窄表面对容器宽度做判定。',
  '',
  '| 项 | 值 |',
  '| --- | --- |',
  '| 模式 | 亮色 |',
  '| 宽度 | 390 |',
].join('\n');

const LIVE = '**实时发送**：用户侧 `code()` 与表格\n\n| 列甲 | 列乙 |\n| --- | --- |\n| 甲 | 乙 |';

const FIXED = Date.now() - 3600 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const FRIEND = { userId: 'u-p', neblinkId: 'pagfriend', name: '分页君', avatarUrl: '', remark: null, since: iso(FIXED - 86400000) };
const MEMBER = { userId: 'u-m', neblinkId: 'member', name: '群成员甲', avatarUrl: '' };
const SOCIAL_MSGS = {
  cF: [
    { id: 101, senderId: 'me', kind: 'text', body: MARKDOWN, createdAt: iso(FIXED), attachments: [] },
    { id: 102, senderId: 'u-p', kind: 'text', body: MARKDOWN, createdAt: iso(FIXED + 60000), attachments: [] },
    { id: 103, senderId: 'me', kind: 'text', body: '> [引用 #101] 我 · 用户侧 Markdown：表格不得挤成竖排\n\n回复引用：表格与代码块都需要可读。', createdAt: iso(FIXED + 120000), attachments: [] },
    { id: 104, senderId: 'me', kind: 'text', body: NARROW, createdAt: iso(FIXED + 180000), attachments: [] },
  ],
  'g-1': [
    { id: 201, senderId: 'me', kind: 'text', body: MARKDOWN, createdAt: iso(FIXED), attachments: [] },
    { id: 202, senderId: 'u-m', kind: 'text', body: MARKDOWN, createdAt: iso(FIXED + 60000), attachments: [] },
    { id: 203, senderId: 'u-m', kind: 'text', body: '> [引用 #201] 我 · 用户侧 Markdown 表格\n\n- 收到引用\n- 表格已复验', createdAt: iso(FIXED + 120000), attachments: [] },
    { id: 204, senderId: 'me', kind: 'text', body: NARROW, createdAt: iso(FIXED + 180000), attachments: [] },
  ],
};
const CONVS = [{ conversationId: 'cF', friend: FRIEND, lastMessage: SOCIAL_MSGS.cF[0], unreadCount: 0 }];
const GROUPS = [{ groupId: 'g-1', title: '项目群', unreadCount: 0, memberCount: 3, role: 'owner', memberAvatars: [MEMBER], lastMessage: SOCIAL_MSGS['g-1'][0] }];
const BOT_HISTORY = [
  { type: 'user', text: MARKDOWN, timestamp: FIXED },
  { type: 'ai', text: MARKDOWN, timestamp: FIXED + 5000 },
  {
    type: 'user',
    text: '回复引用：用户侧表格与代码块已复验。',
    quote: { refMessageId: 'h-u1', excerpt: '用户侧 ExCERPT 表格不得挤成竖排', senderRole: 'user', senderName: '我' },
    timestamp: FIXED + 8000,
  },
  { type: 'user', text: NARROW, timestamp: FIXED + 12000 },
  { type: 'ai', text: NARROW, timestamp: FIXED + 14000 },
];

/* ─────────────── 静态服务（支持修前覆盖） ─────────────── */

const server = createServer((req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    const rel = (p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
    const repoRel = `src/main/resources/web/${rel}`;
    const override = BASELINE_OVERRIDES.get(repoRel);
    if (override) {
      res.writeHead(200, { 'Content-Type': MIME[extname(rel)] || 'application/octet-stream' });
      res.end(override);
      return;
    }
    const file = resolve(WEB_ROOT, rel);
    if (!file.startsWith(WEB_ROOT + sep)) { res.writeHead(403); res.end('forbidden'); return; }
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/* ─────────────── 断言器 ─────────────── */

let passes = 0;
let failures = 0;
const check = (ok, name, detail) => {
  if (ok) {
    passes++;
    console.log(`PASS ${name}`);
  } else {
    failures++;
    console.log(`FAIL ${name}${detail !== undefined ? ' ' + JSON.stringify(detail) : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ headless: true });
const pageErrors = [];

async function createPage({ width, height, theme }) {
  const mobile = width <= 480;
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme === 'dark' ? 'dark' : 'light',
    hasTouch: mobile,
    isMobile: mobile,
    deviceScaleFactor: 1,
  });
  await context.addInitScript(({ theme }) => {
    localStorage.setItem('nebflow_token', 'test-token');
    localStorage.setItem('neblink_token', 'test-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_theme', theme);
    localStorage.setItem('neblink_theme', theme);
    localStorage.setItem('stand_input_history', '[]');
  }, { theme });
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 240)));
  await page.route('https://**/*', (r) => r.abort());
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    if (p === '/api/neblink/status') return route.fulfill({ json: {
      loggedIn: true, relay: { available: true, authRejected: false },
      device: { id: 'self-1', name: '本机', platform: 'windows', avatarUrl: '' }, peers: [],
    } });
    if (p === '/api/sessions') return route.fulfill({ json: { sessions: [{ id: 'sess-1', name: 'T', agentName: 'Nebula' }], activeId: 'sess-1' } });
    if (p === '/api/conversations') return route.fulfill({ json: CONVS });
    if (p === '/api/friends') return route.fulfill({ json: { friends: [FRIEND], incoming: [], outgoing: [] } });
    if (p === '/api/groups') return route.fulfill({ json: GROUPS });
    if (p === '/api/groups/invites') return route.fulfill({ json: { incoming: [] } });
    const gm = p.match(/^\/api\/groups\/([^/]+)\/members$/);
    if (gm) return route.fulfill({ json: { members: [{ userId: 'me', name: '我' }, MEMBER] } });
    const mm = p.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (mm) {
      const cid = decodeURIComponent(mm[1]);
      const after = Math.max(0, Math.floor(Number(u.searchParams.get('after')) || 0));
      return route.fulfill({ json: (SOCIAL_MSGS[cid] || []).filter((x) => Number(x.id) > after) });
    }
    return route.fulfill({ json: {} });
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{"friends":true}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    ws.send(JSON.stringify({
      type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: FIXED }], activeId: 'sess-1', folders: [],
    }));
    sendConfig();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      else if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getHistory') {
        ws.send(JSON.stringify({
          type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId,
          messages: BOT_HISTORY, hasMore: false, offset: 0, total: BOT_HISTORY.length,
        }));
      }
    });
  });
  return { context, page, mobile };
}

async function openApp(page) {
  await page.goto(`${BASE}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await sleep(700);
}

async function openSocial(page, mobile, convId) {
  await page.goto(`${BASE}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#chat .row', { timeout: 20000 });
  await sleep(500);
  if (mobile) {
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
  } else {
    await page.click('#messages-btn');
  }
  await page.waitForSelector(`#fm-conversations .fm-conv-row[data-conversation-id="${convId}"]`, { timeout: 10000 });
  await sleep(400);
  await page.click(`#fm-conversations .fm-conv-row[data-conversation-id="${convId}"]`);
  await page.waitForSelector('.fm-flow .fm-msg', { timeout: 10000 });
  await sleep(900);
}

// 截图净化：隐藏贴着消息行的悬浮层（会话身份头 / 搜索钮 / 输入区 / 回底胶囊 / 底部 dock），
// 保留气泡本体布局（visibility 保留占位，不触发重排）。
const CLEAN_SHOT_SELECTOR = [
  '.mh-idhead', '.mh-sess-head', '.mh-agent-head', '.g2-chat-head',
  '.mh-chrome-btn', '.g2-fab', '.fm-modal-close',
  '.fm-modal-header', '.fm-main-head', '.chat-head-actions',
  '#mobile-dock', '#input-area', '.fm-composer',
  '.fm-input-bar', '.fm-ref-strip', '.fm-select-bar',
  '.scroll-new-pill',
].join(', ');
const CLEAN_SHOT_CSS = `${CLEAN_SHOT_SELECTOR} {
  visibility: hidden !important; opacity: 0 !important; pointer-events: none !important;
}`;

/** 再兜一层：把与裁剪区相交的浮层（absolute/fixed 且 z-index ≥ 1、不属于目标行）淡化，
 *  不依赖类名清单；opacity 保留盒模型与 Playwright 可见性判定。返回命中数。 */
async function hideFloatingOverClip(page, selector, clip) {
  return page.evaluate(({ selector, clip }) => {
    const row = document.querySelector(selector);
    if (!row) return [];
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      if (el === row || el.contains(row) || row.contains(el)) continue;
      const z = parseInt(cs.zIndex, 10) || 0;
      if (z < 1) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if (r.right <= clip.x || r.left >= clip.x + clip.width || r.bottom <= clip.y || r.top >= clip.y + clip.height) continue;
      el.style.setProperty('opacity', '0', 'important');
      out.push(`${el.tagName.toLowerCase()}.${String(el.className || '').trim().split(/\s+/).join('.')}`);
    }
    return out;
  }, { selector, clip });
}

async function cleanShotOverlays(page) {
  await page.evaluate(({ css }) => {
    let s = document.getElementById('__clean-shot-style');
    if (!s) { s = document.createElement('style'); s.id = '__clean-shot-style'; document.head.appendChild(s); }
    s.textContent = css;
  }, { css: CLEAN_SHOT_CSS });
}

async function shoot(page, selector, name) {
  if (!SHOTS_DIR) return;
  try {
    await cleanShotOverlays(page);
    await sleep(60);
    const loc = page.locator(selector).first();
    // 显式把滚动容器 scrollBehavior 置 auto 后定位到行顶（app 的自动滚底是平滑动画，
    // 直接依赖 locator.screenshot 的内部滚动会在动画途中截到错位区域）。
    const scrollByDelta = async (delta) => {
      await loc.evaluate((el, d) => {
        let p = el.parentElement;
        while (p) {
          const cs = getComputedStyle(p);
          if (p.scrollHeight > p.clientHeight + 2 && /(auto|scroll)/.test(cs.overflowY)) {
            p.style.scrollBehavior = 'auto';
            p.scrollTop += d;
            return;
          }
          p = p.parentElement;
        }
      }, delta);
      await sleep(220);
    };
    const vp = page.viewportSize();
    // 可滚动祖先的可见矩形：行必须落在**容器**内（桌面好友窗的流底部高于视口底）。
    const cont = await loc.evaluate((el) => {
      let p = el.parentElement;
      while (p) {
        const cs = getComputedStyle(p);
        if (p.scrollHeight > p.clientHeight + 2 && /(auto|scroll)/.test(cs.overflowY)) {
          const r = p.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
        }
        p = p.parentElement;
      }
      return null;
    });
    const topLim = cont ? cont.top + 4 : 4;
    const bottomLim = Math.min(vp.height - 4, cont ? cont.bottom - 4 : vp.height - 4);
    for (let i = 0; i < 4; i++) {
      const b = await loc.boundingBox();
      if (!b) break;
      let delta = 0;
      if (b.y < topLim) delta = b.y - (topLim + 6);
      else if (b.y + b.height > bottomLim) delta = (b.y + b.height) - (bottomLim - 2);
      if (Math.abs(delta) < 2) break;
      await scrollByDelta(delta);
    }
    await sleep(200);
    const box = await loc.boundingBox();
    if (!box) { console.log(`SHOT-ERR ${name} no boundingBox`); return; }
    const clipTop = Math.max(0, box.y, cont ? cont.top : 0);
    const clipBottom = Math.min(vp.height, box.y + box.height, cont ? cont.bottom : vp.height);
    const clip = {
      x: Math.max(0, box.x),
      y: clipTop,
      width: Math.min(box.width, vp.width - Math.max(0, box.x)),
      height: clipBottom - clipTop,
    };
    if (clip.width < 4 || clip.height < 4) { console.log(`SHOT-ERR ${name} empty clip`); return; }
    const hidden = await hideFloatingOverClip(page, selector, clip);
    if (hidden.length) console.log(`[clean-shot] ${name} hidden overlays: ${hidden.join(' | ')}`);
    await page.screenshot({ path: join(SHOTS_DIR, `${SHOT_PREFIX}-user-md-${name}.png`), clip, timeout: 15000 });
  } catch (e) {
    console.log(`SHOT-ERR ${name} ${String(e).slice(0, 160)}`);
  }
}

/* ─────────────── 页面内读数 ─────────────── */

/** 读一屏消息行：bubble / md 结构 / 表格 / 代码块 / 引用块 / 间距 / 对比度 / 溢出。 */
const readRowsInPage = (mode) => {
  const cs = (el, pseudo) => (el ? getComputedStyle(el, pseudo || null) : null);
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1), top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1) };
  };
  const parseColor = (s) => {
    if (!s) return null;
    let m = /^rgba?\(([^)]+)\)$/.exec(s.trim());
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    }
    m = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(s.trim());
    if (m) return { r: +m[1] * 255, g: +m[2] * 255, b: +m[3] * 255, a: m[4] !== undefined ? +m[4] : 1 };
    return null;
  };
  const over = (fg, bg) => {
    if (!fg) return null;
    const a = fg.a === undefined ? 1 : fg.a;
    return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
  };
  const lum = (c) => {
    const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const contrast = (a, b) => {
    const l1 = lum(a), l2 = lum(b);
    return +((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2);
  };
  const px = (v) => parseFloat(v) || 0;

  const readRow = (row) => {
    const bubble = row.querySelector('.bubble.ai, .bubble.user, .fm-msg-bubble, .bubble');
    const md = bubble ? (bubble.matches('.md-body') ? bubble : (bubble.querySelector('.md-body, .fm-msg-md') || bubble)) : null;
    const bcs = cs(bubble);
    const mcs = cs(md);
    const text = (bubble ? bubble.textContent : row.textContent) || '';
    const out = {
      id: row.dataset.messageId || row.dataset.msgId || '',
      rowCls: row.className || '',
      bubbleCls: bubble ? bubble.className : '',
      hasBubble: !!bubble,
      hasMdClass: !!md && md !== bubble ? md.className : (bubble && bubble.matches('.md-body') ? 'self' : ''),
      bubble: rect(bubble),
      bubbleFont: bcs ? bcs.fontSize : null,
      bubbleLine: bcs ? bcs.lineHeight : null,
      bubbleBg: bcs ? bcs.backgroundColor : null,
      bubbleColor: bcs ? bcs.color : null,
      bubbleScrollW: bubble ? bubble.scrollWidth : 0,
      bubbleClientW: bubble ? bubble.clientWidth : 0,
      mdWhiteSpace: mcs ? mcs.whiteSpace : null,
      text: text.slice(0, 400),
      rawLeak: /\|\s*---\s*\|/.test(text) || /```(js|mermaid|svg)/.test(text) || /(^|\n)\s*##\s/.test(text),
      h2: md ? md.querySelectorAll('h2').length : 0,
      ul: md ? md.querySelectorAll('ul').length : 0,
      li: md ? md.querySelectorAll('li').length : 0,
      blockquote: md ? !!md.querySelector('blockquote') : false,
      checkbox: md ? !!md.querySelector('li input[type="checkbox"]') : false,
      strong: md ? md.querySelectorAll('strong').length : 0,
      link: md ? md.querySelectorAll('a').length : 0,
      tableWrap: null, table: null, code: null, spacing: null, quote: null,
    };
    if (!md) return out;

    // 表格
    const wrap = md.querySelector('.md-table-wrap');
    const tableBlock = wrap ? wrap.closest('.md-table-block') : null;
    const table = wrap ? wrap.querySelector('table') : null;
    if (wrap && table) {
      const th = table.querySelector('th');
      const td = table.querySelector('td');
      const bodyRows = [...table.querySelectorAll('tbody tr')];
      const oddTd = bodyRows[0] ? bodyRows[0].querySelector('td') : td;
      const evenTd = bodyRows[1] ? bodyRows[1].querySelector('td') : null;
      const wrapCs = cs(wrap);
      const rBefore = rect(wrap);
      wrap.scrollLeft = 80;
      const scrollable = wrap.scrollLeft > 0;
      wrap.scrollLeft = wrap.scrollWidth;
      const maxLeft = wrap.scrollLeft;
      const lastCell = (bodyRows[bodyRows.length - 1] || table).querySelector('td:last-child, th:last-child');
      const wr = wrap.getBoundingClientRect();
      const lr = lastCell ? lastCell.getBoundingClientRect() : null;
      const lastReachable = !!lr && lr.right <= wr.right + 1.5 && lr.left >= wr.left - 1.5;
      wrap.scrollLeft = 0;
      const bgOpaque = parseColor(out.bubbleBg);
      const thBgRaw = th ? cs(th).backgroundColor : null;
      const thColorRaw = th ? cs(th).color : null;
      const tdColorRaw = td ? cs(td).color : null;
      const evenBgRaw = evenTd ? cs(evenTd).backgroundColor : null;
      const oddBgRaw = oddTd ? cs(oddTd).backgroundColor : null;
      const thBg = parseColor(thBgRaw);
      const thColor = parseColor(thColorRaw);
      const tdColor = parseColor(tdColorRaw);
      const evenBg = parseColor(evenBgRaw);
      const bg = bgOpaque ? { r: bgOpaque.r, g: bgOpaque.g, b: bgOpaque.b, a: 1 } : null;
      out.table = {
        w: table.offsetWidth,
        sw: table.scrollWidth,
        scrollable,
        maxLeft,
        lastReachable,
        wrapCls: wrap.className,
        wrapOverflowX: wrapCs.overflowX,
        wrapMask: wrapCs.maskImage || wrapCs.webkitMaskImage || 'none',
        wrapClientW: wrap.clientWidth,
        wrapScrollW: wrap.scrollWidth,
        blockCls: tableBlock ? tableBlock.className : '',
        blockBefore: tableBlock ? cs(tableBlock, '::before').content : 'none',
        blockRect: rect(tableBlock),
        wrapRect: rBefore,
        tableRect: rect(table),
        font: cs(table).fontSize,
        line: cs(table).lineHeight,
        th: th ? {
          ws: cs(th).whiteSpace, minW: cs(th).minWidth, font: cs(th).fontSize, line: cs(th).lineHeight,
          pad: cs(th).padding, weight: cs(th).fontWeight, textAlign: cs(th).textAlign,
          bg: thBgRaw, color: thColorRaw, border: cs(th).borderTopWidth + ' ' + cs(th).borderTopStyle,
          contrast: bg && thBg && thColor ? contrast(over(thColor, over(thBg, bg)), over(thBg, bg)) : null,
        } : null,
        td: td ? {
          ws: cs(td).whiteSpace, minW: cs(td).minWidth, font: cs(td).fontSize, line: cs(td).lineHeight,
          pad: cs(td).padding, border: cs(td).borderTopWidth + ' ' + cs(td).borderTopStyle,
          borderColor: cs(td).borderTopColor, color: tdColorRaw,
          contrast: bg && tdColor ? contrast(tdColor, bg) : null,
        } : null,
        evenBg: evenBgRaw, oddBg: oddBgRaw,
        evenContrast: bg && evenBg && tdColor ? contrast(tdColor, over(evenBg, bg)) : null,
      };
    }

    // 代码块
    const pre = md.querySelector('pre');
    if (pre) {
      const code = pre.querySelector('code');
      const codeWrap = pre.closest('.code-block-wrap');
      const toolbar = codeWrap ? codeWrap.querySelector('.code-block-toolbar') : null;
      const preCs = cs(pre);
      pre.scrollLeft = 80;
      const preScrollable = pre.scrollLeft > 0;
      pre.scrollLeft = pre.scrollWidth;
      const pr = pre.getBoundingClientRect();
      const cr = code ? code.getBoundingClientRect() : null;
      const rightReachable = !!cr && cr.right <= pr.right + 1.5 && cr.right >= pr.right - 24;
      pre.scrollLeft = 0;
      const wr = codeWrap ? codeWrap.getBoundingClientRect() : null;
      const tb = toolbar ? rect(toolbar) : null;
      const btns = toolbar ? [...toolbar.querySelectorAll('button, .code-block-lang')].map((b) => ({
        t: (b.textContent || '').trim().slice(0, 6),
        tool: b.dataset ? b.dataset.codeTool || '' : '',
        r: rect(b),
        inside: wr ? b.getBoundingClientRect().left >= wr.left - 1 && b.getBoundingClientRect().right <= wr.right + 1 : false,
      })) : [];
      out.code = {
        preOverflowX: preCs.overflowX,
        preScrollW: pre.scrollWidth,
        preClientW: pre.clientWidth,
        preMask: preCs.maskImage || preCs.webkitMaskImage || 'none',
        preFont: preCs.fontSize,
        scrollable: preScrollable,
        rightReachable,
        codeDisplay: code ? cs(code).display : null,
        codeWs: code ? cs(code).whiteSpace : null,
        codeW: code ? +code.getBoundingClientRect().width.toFixed(1) : 0,
        codeSW: code ? code.scrollWidth : 0,
        codeCW: code ? code.clientWidth : 0,
        wrapCls: codeWrap ? codeWrap.className : '',
        wrapRect: rect(codeWrap),
        toolbar: tb ? {
          sw: toolbar.scrollWidth, cw: toolbar.clientWidth, flexWrap: cs(toolbar).flexWrap,
          before: cs(toolbar, '::before').content,
          buttons: btns, allInside: btns.length > 0 && btns.every((b) => b.inside && b.r && b.r.w > 0 && b.r.h > 0),
        } : null,
        lines: code ? code.querySelectorAll('.nf-code-line').length : 0,
      };
    }

    // 行内代码
    const inlineCode = [...md.querySelectorAll('code')].find((c) => !c.closest('pre')) || null;

    // 间距（与 Bot AI 气泡逐项比对）
    const ulEl = md.querySelector('ul');
    const liEl = ulEl ? ulEl.querySelector('li') : null;
    const bq = md.querySelector('blockquote');
    const checkbox = md.querySelector('li input[type="checkbox"]');
    const taskLi = checkbox ? checkbox.closest('li') : null;
    out.spacing = {
      ulPadLeft: ulEl ? cs(ulEl).paddingLeft : null,
      liLine: liEl ? cs(liEl).lineHeight : null,
      liMargin: liEl ? (cs(liEl).marginTop + '/' + cs(liEl).marginBottom) : null,
      bqPad: bq ? cs(bq).padding : null,
      bqBorderLeft: bq ? cs(bq).borderLeftWidth : null,
      bqLine: bq ? cs(bq).lineHeight : null,
      bqBg: bq ? cs(bq).backgroundColor : null,
      inlineCode: inlineCode ? [cs(inlineCode).fontSize, cs(inlineCode).padding, cs(inlineCode).borderRadius].join('|') : null,
      inlineCodeBg: inlineCode ? cs(inlineCode).backgroundColor : null,
      tablePad: (out.table && out.table.th && out.table.td) ? (out.table.th.pad + '|' + out.table.td.pad) : null,
      taskListStyle: taskLi ? cs(taskLi).listStyleType : null,
      checkbox: checkbox ? [+checkbox.getBoundingClientRect().width.toFixed(1), +checkbox.getBoundingClientRect().height.toFixed(1), cs(checkbox).marginRight].join('|') : null,
    };

    // 引用块（行内 .msg-quote-block，含被引用摘要；位于气泡上方）
    const quote = row.querySelector('.msg-quote-block, .fm-quote-block');
    if (quote) {
      const qText = quote.querySelector('.msg-quote-text, .fm-quote-text') || quote;
      const qr = quote.getBoundingClientRect();
      out.quote = {
        cls: quote.className,
        rect: rect(quote),
        text: quote.textContent.slice(0, 120),
        whiteSpace: cs(qText).whiteSpace,
        scrollW: quote.scrollWidth,
        clientW: quote.clientWidth,
        inViewport: qr.left >= -0.5 && qr.right <= window.innerWidth + 0.5,
        gapToBubble: bubble ? +(bubble.getBoundingClientRect().top - qr.bottom).toFixed(1) : null,
        quoteRightVsBubble: bubble ? +(qr.right - bubble.getBoundingClientRect().right).toFixed(1) : null,
        textLen: qText.textContent.trim().length,
      };
    }
    return out;
  };

  let rows;
  if (mode === 'bot') rows = [...document.querySelectorAll('#chat .row')];
  else rows = [...document.querySelectorAll('.fm-flow .fm-msg')];
  return {
    rows: rows.map(readRow).filter((r) => r.hasBubble),
    docSW: document.scrollingElement.scrollWidth,
    vw: window.innerWidth,
    pageBg: cs(document.body).backgroundColor,
  };
};

/* ─────────────── 断言组 ─────────────── */

const fmt = (r) => ({
  bubble: r.bubbleCls, table: r.table && { w: r.table.w, cw: r.table.wrapClientW, sw: r.table.wrapScrollW, ox: r.table.wrapOverflowX, block: r.table.blockCls, before: r.table.blockBefore, font: r.table.font, line: r.table.line, bubbleFont: r.bubbleFont, bubbleLine: r.bubbleLine, thMinW: r.table.th && r.table.th.minW, thWs: r.table.th && r.table.th.ws, thBg: r.table.th && r.table.th.bg, thContrast: r.table.th && r.table.th.contrast, tdBorder: r.table.td && r.table.td.border, even: r.table.evenBg, odd: r.table.oddBg, mask: r.table.wrapMask },
  code: r.code && { pre: [r.code.preScrollW, r.code.preClientW], ox: r.code.preOverflowX, mask: r.code.preMask, reach: r.code.rightReachable, codeW: r.code.codeW, codeDisp: r.code.codeDisplay, codeWs: r.code.codeWs, wrap: r.code.wrapCls, tb: r.code.toolbar && { sw: r.code.toolbar.sw, cw: r.code.toolbar.cw, before: r.code.toolbar.before, allInside: r.code.toolbar.allInside } },
});

function assertMarkdownRow(label, r, { requireMd = true, requireTable = true, requireCode = true, requireQuote = false } = {}) {
  if (requireMd) {
    check(r.hasMdClass === 'self' || /md-body|fm-msg-md/.test(r.hasMdClass || '') || /bubble ai/.test(r.bubbleCls), `${label} markdown 容器（.md-body/.fm-msg-md/.bubble.ai）`, { hasMdClass: r.hasMdClass, bubble: r.bubbleCls });
    check(r.h2 >= 1 && r.ul >= 1 && r.li >= 3 && r.strong >= 1 && r.blockquote && r.checkbox, `${label} 标题/列表/任务列表/引用/粗体 DOM 渲染`, { h2: r.h2, ul: r.ul, li: r.li, strong: r.strong, blockquote: r.blockquote, checkbox: r.checkbox });
    check(r.rawLeak === false, `${label} 无原 markdown 标记残留`, { text: r.text.slice(0, 120) });
    check(r.mdWhiteSpace === 'normal', `${label} 正文 white-space normal`, { ws: r.mdWhiteSpace });
  }
  check(r.bubbleScrollW <= r.bubbleClientW + 1, `${label} 气泡自身无横向溢出`, { sw: r.bubbleScrollW, cw: r.bubbleClientW });
  if (requireTable) {
    const t = r.table;
    check(!!t, `${label} 表格存在`, fmt(r));
    if (!t) return;
    check(t.wrapOverflowX === 'auto', `${label} 表格容器 overflow-x:auto`, { ox: t.wrapOverflowX });
    check(t.wrapMask === 'none', `${label} 表格容器无 mask 裁切`, { mask: t.wrapMask });
    const tOverflow = t.wrapScrollW > t.wrapClientW + 1;
    if (tOverflow) {
      check(t.scrollable === true, `${label} 表格可横向滚动（scrollLeft 生效）`, { maxLeft: t.maxLeft, sw: t.wrapScrollW, cw: t.wrapClientW });
      check(t.lastReachable === true, `${label} 表格滚到最右末列完整可达（不裁切）`, { maxLeft: t.maxLeft, cw: t.wrapClientW, sw: t.wrapScrollW });
      check(/nf-has-xscroll/.test(t.blockCls) && String(t.blockBefore).includes('↔'), `${label} 表格溢出显示 ↔ 横滚提示`, { cls: t.blockCls, before: t.blockBefore });
    } else {
      check(t.w <= t.wrapClientW + 1, `${label} 未溢出表格完整落在容器内`, { w: t.w, cw: t.wrapClientW });
      check(!/nf-has-xscroll/.test(t.blockCls) && String(t.blockBefore) === 'none', `${label} 未溢出表格不显示 ↔`, { cls: t.blockCls, before: t.blockBefore });
    }
    check(t.font === r.bubbleFont, `${label} 表格字号 = 气泡正文`, { table: t.font, bubble: r.bubbleFont });
    check(t.line === r.bubbleLine, `${label} 表格行高 = 气泡正文`, { table: t.line, bubble: r.bubbleLine });
    check(!!t.th && t.th.ws === 'nowrap' && px(t.th.minW) > 10, `${label} 表头 nowrap + 最小宽度 > 0`, { th: t.th && { ws: t.th.ws, minW: t.th.minW } });
    check(!!t.td && t.td.ws === 'nowrap' && px(t.td.minW) > 10, `${label} 单元格 nowrap + 最小宽度 > 0（不竖排）`, { td: t.td && { ws: t.td.ws, minW: t.td.minW } });
    check(!!t.td && t.td.font === r.bubbleFont && t.td.line === r.bubbleLine, `${label} 单元格字号/行高 = 气泡正文`, { tdFont: t.td && t.td.font, bubbleFont: r.bubbleFont, tdLine: t.td && t.td.line, bubbleLine: r.bubbleLine });
    check(!!t.th && t.th.bg !== 'rgba(0, 0, 0, 0)' && t.th.bg !== 'rgb(245, 245, 245)' && t.th.bg !== 'rgb(34, 37, 46)', `${label} 表头底色自适应（非写死 #f5f5f5/#22252e）`, { thBg: t.th && t.th.bg });
    check(!!t.th && t.th.weight === '600' && t.th.textAlign === 'left', `${label} 表头字重/对齐层级`, { weight: t.th && t.th.weight, align: t.th && t.th.textAlign });
    check(!!t.td && t.td.border.startsWith('1px solid'), `${label} 单元格边框 1px`, { border: t.td && t.td.border });
    check(t.evenBg && t.evenBg !== 'rgba(0, 0, 0, 0)' && t.evenBg !== t.oddBg, `${label} 斑马纹（偶数行与奇数行不同）`, { even: t.evenBg, odd: t.oddBg });
    check(!!t.th && t.th.contrast >= 4.5, `${label} 表头文字对比度 ≥ 4.5`, { contrast: t.th && t.th.contrast, bg: t.th && t.th.bg });
    check(!!t.td && t.td.contrast >= 4.5, `${label} 单元格文字对比度 ≥ 4.5`, { contrast: t.td && t.td.contrast });
    check(t.evenContrast >= 4.5, `${label} 斑马纹行文字对比度 ≥ 4.5`, { contrast: t.evenContrast });
  }
  if (requireCode) {
    const c = r.code;
    check(!!c, `${label} 代码块存在`, fmt(r));
    if (!c) return;
    check(c.preOverflowX === 'auto', `${label} pre overflow-x:auto`, { ox: c.preOverflowX });
    check(c.preMask === 'none', `${label} pre 无 mask 裁切`, { mask: c.preMask });
    check(c.codeDisplay === 'block' && c.codeWs === 'pre', `${label} pre code 撑宽不折行（display:block / white-space:pre）`, { disp: c.codeDisplay, ws: c.codeWs });
    check(c.codeSW <= c.codeCW + 1, `${label} pre code 自身无隐藏裁切`, { sw: c.codeSW, cw: c.codeCW });
    const cOverflow = c.preScrollW > c.preClientW + 1;
    if (cOverflow) {
      check(c.scrollable === true, `${label} 代码块 scrollLeft 生效`, { sw: c.preScrollW, cw: c.preClientW });
      check(c.rightReachable === true, `${label} 代码块滚到最右保留右侧内距（不贴边不裁切）`, { reach: c.rightReachable, codeW: c.codeW, preCW: c.preClientW, preSW: c.preScrollW });
      check(/nf-has-xscroll/.test(c.wrapCls) && c.toolbar && String(c.toolbar.before).includes('↔'), `${label} 代码块溢出工具条显示 ↔`, { cls: c.wrapCls, before: c.toolbar && c.toolbar.before });
    } else {
      check(c.codeW <= c.preClientW + 1, `${label} 未溢出代码完整落在 pre 内`, { codeW: c.codeW, preCW: c.preClientW });
      check(!/nf-has-xscroll/.test(c.wrapCls) && c.toolbar && String(c.toolbar.before) === 'none', `${label} 未溢出代码块不显示 ↔`, { cls: c.wrapCls, before: c.toolbar && c.toolbar.before });
    }
    check(!!c.toolbar && c.toolbar.sw <= c.toolbar.cw + 1, `${label} 代码工具条不溢出`, { sw: c.toolbar && c.toolbar.sw, cw: c.toolbar && c.toolbar.cw });
    const btns = c.toolbar ? c.toolbar.buttons : [];
    const hasWrap = btns.some((b) => b.tool === 'wrap');
    const hasLines = btns.some((b) => b.tool === 'linenos');
    const hasCopy = btns.some((b) => /复制/.test(b.t));
    check(c.toolbar && c.toolbar.allInside && hasWrap && hasLines && hasCopy, `${label} 工具条按钮（换行/行号/复制）均在容器内`, { btns: btns.map((b) => ({ t: b.t, tool: b.tool, inside: b.inside, w: b.r && b.r.w })) });
    check(c.lines >= 3, `${label} 代码行拆分 .nf-code-line`, { lines: c.lines });
    check(c.preFont === '12px' || c.preFont === '13px', `${label} 代码块字体走主题档（12/13px）`, { font: c.preFont });
  }
  if (requireQuote) {
    const q = r.quote;
    check(!!q && q.textLen > 0, `${label} 引用块存在且含文字`, q);
    if (!q) return;
    check(q.scrollW <= q.clientW + 1, `${label} 引用块自身无横向溢出`, { sw: q.scrollW, cw: q.clientW });
    check(q.inViewport === true, `${label} 引用块不越视口`, { rect: q.rect });
    check(q.quoteRightVsBubble <= 1.5, `${label} 引用块宽度不超过气泡（右缘）`, { delta: q.quoteRightVsBubble });
    check(q.gapToBubble !== null && q.gapToBubble >= -1, `${label} 引用块不压气泡`, { gap: q.gapToBubble });
    check(q.whiteSpace === 'normal', `${label} 引用文字正常换行`, { ws: q.whiteSpace });
  }
}

const px = (v) => parseFloat(v) || 0;

function assertSpacingParity(label, r, ref) {
  if (!r.spacing || !ref || !ref.spacing) { check(false, `${label} 间距读数可用`, { r: r.spacing, ref: ref && ref.spacing }); return; }
  for (const key of ['ulPadLeft', 'liLine', 'liMargin', 'bqPad', 'bqBorderLeft', 'bqLine', 'inlineCode', 'tablePad', 'taskListStyle', 'checkbox']) {
    check(r.spacing[key] !== null && r.spacing[key] === ref.spacing[key], `${label} 与 AI 气泡一致：${key}`, { got: r.spacing[key], ref: ref.spacing[key] });
  }
}

async function testCodeToggles(page, rowSelector, label) {
  const row = page.locator(rowSelector).first();
  const wrapBtn = row.locator('[data-code-tool="wrap"]').first();
  const lineBtn = row.locator('[data-code-tool="linenos"]').first();
  const read = () => row.evaluate((el) => {
    const wrap = el.querySelector('.code-block-wrap');
    const pre = el.querySelector('pre');
    const code = pre ? pre.querySelector('code') : null;
    const firstLine = code ? code.querySelector('.nf-code-line') : null;
    const cs = (x, p) => (x ? getComputedStyle(x, p || null) : null);
    return {
      wrapCls: wrap ? wrap.className : '',
      preSW: pre ? pre.scrollWidth : 0,
      preCW: pre ? pre.clientWidth : 0,
      codeWs: code ? cs(code).whiteSpace : null,
      codeW: code ? +code.getBoundingClientRect().width.toFixed(1) : 0,
      preBefore: pre ? cs(pre, '::before').content : null,
      lineBefore: firstLine ? cs(firstLine, '::before').content : null,
      lines: code ? code.querySelectorAll('.nf-code-line').length : 0,
    };
  });
  const before = await read();
  await wrapBtn.evaluate((el) => el.click());
  await sleep(180);
  const wrapped = await read();
  check(/nf-code-wrap/.test(wrapped.wrapCls), `${label} 换行开关挂 .nf-code-wrap`, { cls: wrapped.wrapCls });
  check(wrapped.codeWs === 'pre-wrap', `${label} 换行后 pre code white-space:pre-wrap`, { ws: wrapped.codeWs });
  check(wrapped.preSW <= wrapped.preCW + 1, `${label} 换行后代码块不再横向溢出`, { sw: wrapped.preSW, cw: wrapped.preCW });
  check(!/nf-has-xscroll/.test(wrapped.wrapCls), `${label} 换行后 ↔ 徽标随之撤销`, { cls: wrapped.wrapCls });
  await wrapBtn.evaluate((el) => el.click());
  await sleep(180);
  const unwrapped = await read();
  check(unwrapped.preSW > unwrapped.preCW + 1 && /nf-has-xscroll/.test(unwrapped.wrapCls) && unwrapped.codeWs === 'pre', `${label} 关闭换行恢复横滚与 ↔`, { sw: unwrapped.preSW, cw: unwrapped.preCW, cls: unwrapped.wrapCls, ws: unwrapped.codeWs });
  await lineBtn.evaluate((el) => el.click());
  await sleep(180);
  const lined = await read();
  check(/nf-code-linenos/.test(lined.wrapCls) && lined.lines >= 3, `${label} 行号开关挂 .nf-code-linenos`, { cls: lined.wrapCls, lines: lined.lines });
  check(lined.lineBefore && lined.lineBefore !== 'none' && lined.lineBefore !== 'normal', `${label} 行号伪元素可见`, { content: lined.lineBefore });
  await lineBtn.evaluate((el) => el.click());
  await sleep(120);
  const unlined = await read();
  check(!/nf-code-linenos/.test(unlined.wrapCls) && before.wrapCls === unlined.wrapCls, `${label} 关闭行号复原`, { cls: unlined.wrapCls });
}

/* ─────────────── 主循环：4 档配置 × 三类会话 ─────────────── */

const CONFIGS = [
  { width: 390, height: 844, theme: 'light' },
  { width: 390, height: 844, theme: 'dark' },
  { width: 1440, height: 900, theme: 'light' },
  { width: 1440, height: 900, theme: 'dark' },
];

/** 配置级颜色/对比度（跨主题做一次校验）。 */
const themeEvidence = [];

for (const cfg of CONFIGS) {
  const tag = `${cfg.width}-${cfg.theme}`;
  const { context, page, mobile } = await createPage(cfg);
  try {
    /* ── Bot 会话（历史恢复腿 + 引用块 + AI 对照 + live 发送腿） ── */
    await openApp(page);
    const bot = await page.evaluate(readRowsInPage, 'bot');
    const botUserMd = bot.rows.find((r) => /bubble user/.test(r.bubbleCls) && r.table && r.code);
    const botAi = bot.rows.find((r) => /bubble ai/.test(r.bubbleCls) && r.table && r.code);
    const botQuote = bot.rows.find((r) => /bubble user/.test(r.bubbleCls) && r.quote);
    const botNarrow = bot.rows.find((r) => /bubble user/.test(r.bubbleCls) && r.table && !r.code);
    const botAiNarrow = bot.rows.find((r) => /bubble ai/.test(r.bubbleCls) && r.table && !r.code);
    check(!!botUserMd && !!botAi && !!botQuote && !!botNarrow && !!botAiNarrow, `bot-${tag} 历史五行俱在（用户 md / AI md / 引用 / 用户窄表 / AI 窄表）`, { rows: bot.rows.map((r) => ({ cls: r.bubbleCls, table: !!r.table, code: !!r.code, quote: !!r.quote })) });
    check(bot.docSW <= bot.vw + 1, `bot-${tag} 页面级无横向溢出`, { docSW: bot.docSW, vw: bot.vw });

    if (botUserMd) {
      assertMarkdownRow(`bot-user-${tag}`, botUserMd, { requireTable: true, requireCode: true });
      if (cfg.width === 390) check(botUserMd.table.wrapScrollW > botUserMd.table.wrapClientW + 1 && botUserMd.code.preScrollW > botUserMd.code.preClientW + 1, `bot-user-${tag} 390 宽表格/代码块必须可横滚`, fmt(botUserMd));
      if (botAi) assertSpacingParity(`bot-user-${tag}`, botUserMd, botAi);
      if (botAi) {
        check(botUserMd.bubbleFont === botAi.bubbleFont && botUserMd.bubbleLine === botAi.bubbleLine, `bot-user-${tag} 正文档与 AI 气泡一致`, { user: [botUserMd.bubbleFont, botUserMd.bubbleLine], ai: [botAi.bubbleFont, botAi.bubbleLine] });
      }
      await testCodeToggles(page, '#chat .row.user', `bot-user-${tag}`);
    }
    if (botAi) assertMarkdownRow(`bot-ai-${tag}`, botAi, { requireTable: true, requireCode: true });
    if (botQuote) assertMarkdownRow(`bot-quote-${tag}`, botQuote, { requireMd: false, requireTable: false, requireCode: false, requireQuote: true });
    if (botNarrow && botNarrow.table) {
      const t = botNarrow.table;
      check(t.w <= t.wrapClientW - 1, `bot-narrow-${tag} 用户窄表按内容宽（不拉满容器）`, { tableW: t.w, wrapCW: t.wrapClientW });
      check(!/nf-has-xscroll/.test(t.blockCls) && String(t.blockBefore) === 'none', `bot-narrow-${tag} 未溢出表格不显示 ↔`, { cls: t.blockCls, before: t.blockBefore });
    }
    if (botAiNarrow && botAiNarrow.table) {
      const t = botAiNarrow.table;
      check(t.w <= t.wrapClientW - 1, `bot-ai-narrow-${tag} AI 气泡窄表不被 min-width:100% 拉满`, { tableW: t.w, wrapCW: t.wrapClientW });
      check(!/nf-has-xscroll/.test(t.blockCls) && String(t.blockBefore) === 'none', `bot-ai-narrow-${tag} 未溢出表格不显示 ↔`, { cls: t.blockCls, before: t.blockBefore });
    }
    themeEvidence.push({
      tag, surface: 'bot',
      aiBg: botAi && botAi.bubbleBg, aiColor: botAi && botAi.bubbleColor,
      thBg: botAi && botAi.table && botAi.table.th && botAi.table.th.bg,
      thContrast: botAi && botAi.table && botAi.table.th && botAi.table.th.contrast,
      tdContrast: botAi && botAi.table && botAi.table.td && botAi.table.td.contrast,
      inlineCodeBg: botAi && botAi.spacing && botAi.spacing.inlineCodeBg,
      userBg: botUserMd && botUserMd.bubbleBg, userColor: botUserMd && botUserMd.bubbleColor,
    });
    if (botUserMd) {
      // 亮暗自适应断言：AI 气泡暗档底色暗/字色亮，且同一协调器在亮暗给出不同表头色
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(botAi ? botAi.bubbleBg || '' : '');
      if (cfg.theme === 'dark') check(!m || (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 < 120, `bot-${tag} 暗色 AI 气泡深底`, { bg: botAi && botAi.bubbleBg });
      if (cfg.theme === 'light') check(!m || (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 > 180, `bot-${tag} 亮色 AI 气泡浅底`, { bg: botAi && botAi.bubbleBg });
    }
    // live 发送腿（非取证模式）
    if (!CAPTURE_ONLY) {
      try {
        const beforeCount = await page.locator('#chat .row.user').count();
        await page.fill('#input-area textarea', LIVE);
        await sleep(120);
        await page.keyboard.press('Enter');
        await sleep(900);
        const live = await page.evaluate(() => {
          const rows = [...document.querySelectorAll('#chat .row.user')];
          const row = rows[rows.length - 1];
          const bubble = row ? row.querySelector('.bubble') : null;
          const md = bubble ? bubble.querySelector('.md-body') : null;
          return {
            count: rows.length,
            cls: bubble ? bubble.className : '',
            mdCls: md ? md.className : '',
            table: md ? md.querySelectorAll('table').length : 0,
            code: md ? [...md.querySelectorAll('code')].filter((c) => !c.closest('pre')).length : 0,
            text: row ? row.textContent.slice(0, 120) : '',
            rawLeak: row ? /\| --- \|/.test(row.textContent) : false,
          };
        });
        check(live.count === beforeCount + 1, `bot-live-${tag} 实时发送新增一条用户气泡`, { before: beforeCount, after: live.count });
        check(/md-body/.test(live.mdCls) && live.table === 1 && live.code >= 1 && live.rawLeak === false, `bot-live-${tag} live 腿用户 markdown 渲染（表格+行内代码）`, live);
      } catch (e) {
        check(false, `bot-live-${tag} live 发送测试执行`, { err: String(e).slice(0, 160) });
      }
    }

    if (bot.rows.some((r) => /bubble user/.test(r.bubbleCls))) await shoot(page, '#chat .row.user', `bot-user-${tag}`);

    /* ── 好友会话（我方 + 好友 + 引用 + 窄表） ── */
    await openSocial(page, mobile, 'cF');
    const friend = await page.evaluate(readRowsInPage, 'friend');
    check(friend.docSW <= friend.vw + 1, `friend-${tag} 页面级无横向溢出`, { docSW: friend.docSW, vw: friend.vw });
    const fUser = friend.rows.find((r) => r.id === '101');
    const fPeer = friend.rows.find((r) => r.id === '102');
    const fQuote = friend.rows.find((r) => r.id === '103');
    const fNarrow = friend.rows.find((r) => r.id === '104');
    check(!!fUser && !!fPeer && !!fQuote && !!fNarrow, `friend-${tag} 四行俱在`, { ids: friend.rows.map((r) => r.id) });
    if (fUser) {
      assertMarkdownRow(`friend-user-${tag}`, fUser, { requireTable: true, requireCode: true });
      if (cfg.width === 390) check(fUser.table.wrapScrollW > fUser.table.wrapClientW + 1 && fUser.code.preScrollW > fUser.code.preClientW + 1, `friend-user-${tag} 390 宽表格/代码块必须可横滚`, fmt(fUser));
      if (botAi) assertSpacingParity(`friend-user-${tag}`, fUser, botAi);
      await shoot(page, '.fm-flow .fm-msg[data-message-id="101"]', `friend-user-${tag}`);
    }
    if (fPeer) {
      assertMarkdownRow(`friend-peer-${tag}`, fPeer, { requireTable: true, requireCode: true });
      if (botAi) assertSpacingParity(`friend-peer-${tag}`, fPeer, botAi);
    }
    if (fQuote) {
      assertMarkdownRow(`friend-quote-${tag}`, fQuote, { requireMd: false, requireTable: false, requireCode: false, requireQuote: true });
      await shoot(page, '.fm-flow .fm-msg[data-message-id="103"]', `friend-quote-${tag}`);
    }
    if (fNarrow && fNarrow.table) {
      const t = fNarrow.table;
      check(t.w <= t.wrapClientW - 1, `friend-narrow-${tag} 窄表按内容宽（不拉满容器）`, { tableW: t.w, wrapCW: t.wrapClientW });
      check(!/nf-has-xscroll/.test(t.blockCls) && String(t.blockBefore) === 'none', `friend-narrow-${tag} 未溢出表格不显示 ↔`, { cls: t.blockCls, before: t.blockBefore });
    }
    if (cfg.width === 390 && cfg.theme === 'light' && fUser) {
      await testCodeToggles(page, '.fm-flow .fm-msg[data-message-id="101"]', `friend-user-${tag}`);
    }

    /* ── 群聊会话（我方 + 群成员 + 成员引用 + 窄表） ── */
    await page.evaluate(() => { const b = document.querySelector('.fm-modal-close'); if (b) b.click(); });
    await sleep(600);
    await page.waitForSelector('#fm-conversations .fm-conv-row[data-conversation-id="g-1"]', { state: 'visible', timeout: 10000 });
    await sleep(250);
    await page.click('#fm-conversations .fm-conv-row[data-conversation-id="g-1"]');
    await page.waitForSelector('.fm-flow .fm-msg', { timeout: 10000 });
    await sleep(900);
    const group = await page.evaluate(readRowsInPage, 'group');
    check(group.docSW <= group.vw + 1, `group-${tag} 页面级无横向溢出`, { docSW: group.docSW, vw: group.vw });
    const gUser = group.rows.find((r) => r.id === '201');
    const gMember = group.rows.find((r) => r.id === '202');
    const gQuote = group.rows.find((r) => r.id === '203');
    const gNarrow = group.rows.find((r) => r.id === '204');
    check(!!gUser && !!gMember && !!gQuote && !!gNarrow, `group-${tag} 四行俱在`, { ids: group.rows.map((r) => r.id) });
    if (gUser) {
      assertMarkdownRow(`group-user-${tag}`, gUser, { requireTable: true, requireCode: true });
      if (botAi) assertSpacingParity(`group-user-${tag}`, gUser, botAi);
      await shoot(page, '.fm-flow .fm-msg[data-message-id="201"]', `group-user-${tag}`);
    }
    if (gMember) {
      assertMarkdownRow(`group-member-${tag}`, gMember, { requireTable: true, requireCode: true });
      if (botAi) assertSpacingParity(`group-member-${tag}`, gMember, botAi);
      await shoot(page, '.fm-flow .fm-msg[data-message-id="202"]', `group-member-${tag}`);
    }
    if (gQuote) {
      assertMarkdownRow(`group-quote-${tag}`, gQuote, { requireMd: false, requireTable: false, requireCode: false, requireQuote: true });
    }
    if (gNarrow && gNarrow.table) {
      const t = gNarrow.table;
      check(t.w <= t.wrapClientW - 1, `group-narrow-${tag} 窄表按内容宽（不拉满容器）`, { tableW: t.w, wrapCW: t.wrapClientW });
    }
  } catch (e) {
    check(false, `config-${tag} 执行未抛错`, { err: String(e).slice(0, 240) });
  } finally {
    await context.close();
  }
}

/* ─────────────── 跨主题证据 ─────────────── */
const aiLight = themeEvidence.find((x) => x.tag === '1440-light');
const aiDark = themeEvidence.find((x) => x.tag === '1440-dark');
check(!!aiLight && !!aiDark && aiLight.thBg !== aiDark.thBg, '亮/暗表头底色由 currentColor 自适应（值不同）', { light: aiLight && aiLight.thBg, dark: aiDark && aiDark.thBg });
check(pageErrors.length === 0, '全程无未捕获 pageerror', { errors: pageErrors.slice(0, 5) });

await browser.close();
server.close();

console.log(`\n[md-user-markdown] ${CAPTURE_ONLY ? '(capture-only) ' : ''}PASS=${passes} FAIL=${failures}`);
console.log('THEME-EVIDENCE ' + JSON.stringify(themeEvidence));
if (CAPTURE_ONLY) process.exit(0);
process.exit(failures ? 1 : 0);
