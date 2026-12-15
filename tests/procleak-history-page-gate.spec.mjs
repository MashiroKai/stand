#!/usr/bin/env node
// procleak-history-page-gate.spec.mjs — 补页腿「过程行 / 注入行」显示档门禁 spec
// （procleak 批 2026-12-01；retire-report-block PR B 改为过程行语义）。
//
// retire-report-block PR B（design §5 B4）：报告面 / 零块面退役；设置两项只控制
// 「事件注入消息」（nf-hide-main-blue）与「过程行」（nf-hide-main-process：tool /
// thinking / bgwait / turn-header）。助手文本行一律原文可见。
//
// 判据（真实浏览器 + 真实模块图 + 真实 CSS + 几何读数；零实例、零登录 —— WS 帧镜像
// 桩；本 spec 自带**多页** getHistory 桩以驱动补页腿）：
//   S0  缺省（localStorage 无开关值）⇒ html 挂 nf-hide-main-process 与 nf-hide-main-blue。
//   A5  初载腿：注入行按蓝门显隐、定时卡常显、助手文本行常显；
//       过程行（tool）开关关时 display:none，开关开时不被该门隐藏（仍按既有 tuck 折叠）。
//   A3  补页腿：.history-page 内注入行按蓝门显隐；定时卡常显；助手文本行常显。
//   A4  补页腿：过程行（tool / thinking）开关关时 display:none，开关开时不挂 display:none。
//   A6  回归卫兵：补页注入行仍被蓝门选择器盖住；补页定时卡照常常显。
//   A7+ 开关打开（mainBlueMessages=1 / mainNonReport=1）：注入行可见、过程行不被门隐藏。
//
// 运行：node tests/procleak-history-page-gate.spec.mjs
//   SHOT_DIR=<绝对目录> 落截图；CHATFACE_WEB_ROOT=<web 树> 指向被测树（负控腿用）。
// 视口：桌面 1280×800 + 手机 390×844 各一遍（手机面 = matchMedia(max-width:768px)）。

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.CHATFACE_WEB_ROOT
  ? normalize(process.env.CHATFACE_WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');
const SID = 'procleak-hpg-session';
const SHOT_DIR = process.env.SHOT_DIR || '';

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

// --- 夹具：旧页（补页载荷 → .history-page 容器）+ 填充（撑出滚动）+ 初载尾 ---
const T0 = Date.now() - 600_000;
const long = '这一段是较长的正文填充，用于把消息列撑出可滚动高度，使滚动到顶能触发上滑补页、加载历史上一页。';
const fillers = [];
for (let i = 1; i <= 10; i++) {
  fillers.push({ type: 'user', text: `填充第${i}问：请展开说明并给结论。`, timestamp: T0 + i * 12_000 });
  fillers.push({ type: 'ai', text: `\n填充第${i}答：${long.repeat(4)}\n`, timestamp: T0 + i * 12_000 + 500 });
}
const initialTail = [
  { type: 'ai', text: '初载腿助手文本：retire-report-block PR B 后原文直通，始终可见。', timestamp: T0 + 130_000 },
  { type: 'user', injected: true, source: 'delegate', text: '初载注入：委托完成', header: 'DELEGATE · TEST · COMPLETED', eventType: 'delegate.completed', timestamp: T0 + 130_500 },
  { type: 'user', injected: true, source: 'schedule', text: '初载定时卡：巡检提醒', schedule: { name: '巡检', time: '12:00' }, timestamp: T0 + 131_000 },
  { type: 'user', text: '初载收尾前的用户行。', timestamp: T0 + 131_500 },
];
const olderPage = [
  { type: 'user', text: '旧页开场：翻历史看过程行。', timestamp: T0 + 0 },
  { type: 'ai', text: '旧页助手文本：原文直通，始终可见。', timestamp: T0 + 1_000 },
  { type: 'user', text: '旧页：思考与工具。', timestamp: T0 + 4_000 },
  { type: 'ai', thinking: '旧页思考内容：过程行（补页腿，归 nf-hide-main-process 门管）。', timestamp: T0 + 5_000 },
  { type: 'tool', label: 'Bash', summary: '旧页工具：npm run check:static', timestamp: T0 + 6_000 },
  { type: 'user', injected: true, source: 'delegate', text: '旧页注入：委托完成', header: 'DELEGATE · TEST · COMPLETED', eventType: 'delegate.completed', timestamp: T0 + 7_000 },
  { type: 'user', injected: true, source: 'schedule', text: '旧页定时卡：每日提醒喝水', schedule: { name: '喝水提醒', time: '09:30', repeat: 'daily' }, timestamp: T0 + 8_000 },
  { type: 'user', text: '旧页收尾用户行。', timestamp: T0 + 9_000 },
];
const ALL = [...olderPage, ...fillers, ...initialTail];
const INITIAL_COUNT = ALL.length - olderPage.length; // 初载页 = 末 24 条

// --- 被测树指纹（结果文件溯源） ---
function cssFingerprint() {
  try {
    const css = readFileSync(join(WEB, 'css', 'chat.css'), 'utf8');
    return {
      processGate: css.includes('.nf-hide-main-process #chat .row.tool'),
      retiredReportFace: /nf-main-no-report|nf-main-filtered|nf-main-original|data-nf-zero-output/.test(css),
    };
  } catch (e) { return { error: String(e) }; }
}

function startWebServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(p === '/api/sessions'
        ? JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID })
        : '{}');
      return;
    }
    const file = normalize(join(WEB, p));
    if (file !== WEB && !file.startsWith(WEB + sep)) { res.writeHead(403); res.end('forbidden'); return; }
    try {
      const body = readFileSync(file); // 先读后写头：缺文件（favicon 等）走 404，不打崩 server
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end('not found'); }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.unref(); resolve({ server, port: server.address().port }); });
  });
}

const probe = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return { found: false };
  const r = el.getBoundingClientRect();
  return { found: true, display: getComputedStyle(el).display, h: Math.round(r.height * 10) / 10 };
}, sel);
const visible = (p) => p.found && p.display !== 'none' && p.h > 1;
const displayable = (p) => p.found && p.display !== 'none';

async function boot(browser, vp, { switchesOn = false } = {}) {
  const context = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
  const page = await context.newPage();
  await page.addInitScript((on) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
    if (on) {
      localStorage.setItem('nebflow_mainBlueMessages', '1');
      localStorage.setItem('nebflow_mainNonReport', '1');
    }
  }, switchesOn);
  const { server, port } = await startWebServer();
  page.once('close', () => { server.closeAllConnections?.(); server.close(); });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') return sendConfig();
      if (m.type === 'getSessions' || m.type === 'listSessions') return sendSessions();
      if (m.type === 'getHistory') {
        if (m.beforeIndex == null) {
          const start = Math.max(0, ALL.length - INITIAL_COUNT);
          ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: ALL.slice(start), hasMore: start > 0, offset: start, total: ALL.length, requestId: m.requestId }));
        } else {
          const start = Math.max(0, m.beforeIndex - 50);
          ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: ALL.slice(start, m.beforeIndex), hasMore: start > 0, offset: start, total: ALL.length, requestId: m.requestId }));
        }
      }
    });
  });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector('#chat .row', { timeout: 30000 });
  await page.waitForTimeout(800);
  return { context, page };
}

async function paginate(page) {
  await page.evaluate(() => { const c = document.getElementById('chat'); c.scrollTop = 0; });
  await page.waitForSelector('.history-page', { timeout: 20000 });
  await page.waitForSelector('.history-page .row', { timeout: 20000 });
  await page.waitForTimeout(900); // 分帧挂载 + onDone 收口
}

async function shot(page, name) {
  if (!SHOT_DIR) return;
  const { mkdirSync } = await import('node:fs');
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, name + '.png'), fullPage: false });
}

const failures = [];
const check = (id, ok, desc, actual) => {
  if (ok) console.log(`[PASS] ${id} ${desc}`);
  else { console.log(`[FAIL] ${id} ${desc} actual=${JSON.stringify(actual)}`); failures.push(id); }
};

async function runLeg(browser, vp, { switchesOn, tag }) {
  const { context, page } = await boot(browser, vp, { switchesOn });
  try {
    const cls = await page.evaluate(() => document.documentElement.className);
    const gateOn = /\bnf-hide-main-process\b/.test(cls);
    const blueOn = /\bnf-hide-main-blue\b/.test(cls);
    check(`S0a${tag}`, switchesOn ? !gateOn : gateOn, `缺省开关⇒nf-hide-main-process=${switchesOn ? '不挂' : '挂'}`, cls);
    check(`S0b${tag}`, switchesOn ? !blueOn : blueOn, `缺省开关⇒nf-hide-main-blue=${switchesOn ? '不挂' : '挂'}`, cls);

    // A5：初载腿
    const initText = await probe(page, '#chat > .row.ai:not(.thinking-row)');
    check(`A5a${tag}`, visible(initText), '初载助手文本行始终可见（原文直通）', initText);
    const initInj = await probe(page, '#chat > .row.nf-main-injected');
    check(`A5b${tag}`, initInj.found && (switchesOn ? visible(initInj) : !visible(initInj)),
      `初载注入行（蓝门）${switchesOn ? '可见' : '隐藏'}`, initInj);
    const initSched = await probe(page, '#chat > .row:has(> .bubble.injected.schedule-card)');
    check(`A5c${tag}`, visible(initSched), '初载定时卡可见（常显；bubble 是 .row 子级，须经行探针）', initSched);
    await shot(page, `hpg-init-${switchesOn ? 'on' : 'off'}-${vp.name}`);

    // 补页腿
    await paginate(page);
    const pageText = await probe(page, '.history-page .row.ai:not(.thinking-row)');
    check(`A3a${tag}`, visible(pageText), '补页助手文本行始终可见（原文直通）', pageText);
    const pageTool = await probe(page, '.history-page .row.tool');
    const pageThink = await probe(page, '.history-page .row.ai.thinking-row');
    const pageInj = await probe(page, '.history-page .row.nf-main-injected');
    const pageSched = await probe(page, '.history-page .bubble.injected.schedule-card');
    if (!switchesOn) {
      check(`A3b${tag}`, pageInj.found && !visible(pageInj), '补页注入行隐藏（蓝门类选择器）', pageInj);
      check(`A3c${tag}`, visible(pageSched), '补页定时卡可见（常显）', pageSched);
      check(`A4a${tag}`, pageTool.found && pageTool.display === 'none', '补页工具行 display:none（过程门）', pageTool);
      check(`A4b${tag}`, pageThink.found && pageThink.display === 'none', '补页思考行 display:none（过程门）', pageThink);
      await shot(page, `hpg-pag-off-${vp.name}`);
    } else {
      check(`A7${tag}`, visible(pageInj), '开关开：补页注入行可见', pageInj);
      check(`A8${tag}`, visible(pageSched), '开关开：补页定时卡可见', pageSched);
      check(`A9a${tag}`, displayable(pageTool), '开关开：补页工具行不挂 display:none（仍按既有 tuck 折叠）', pageTool);
      check(`A9b${tag}`, displayable(pageThink), '开关开：补页思考行不挂 display:none（仍按既有 tuck 折叠）', pageThink);
      await shot(page, `hpg-pag-on-${vp.name}`);
    }
  } finally {
    await context.close();
  }
}

const main = async () => {
  console.log(`[spec] procleak-history-page-gate WEB=${WEB}`);
  const fp = cssFingerprint();
  console.log(`[spec] css fingerprint=${JSON.stringify(fp)}`);
  check('F1', fp.processGate === true, 'chat.css 含 nf-hide-main-process 过程门规则', fp);
  check('F2', fp.retiredReportFace === false, 'chat.css 不含已退役报告面/零块面类名', fp);
  const browser = await chromium.launch({ headless: true });
  try {
    for (const vp of [{ name: 'desktop', w: 1280, h: 800 }, { name: 'mobile', w: 390, h: 844 }]) {
      await runLeg(browser, vp, { switchesOn: false, tag: `-off-${vp.name}` });
      await runLeg(browser, vp, { switchesOn: true, tag: `-on-${vp.name}` });
    }
  } finally {
    await browser.close();
  }
  console.log(`[spec] PASS ${failures.length === 0 ? 'ALL' : 'PARTIAL'} failures=${failures.length} ${failures.join(',')}`);
  process.exit(failures.length ? 1 : 0);
};

main().catch((e) => { console.error('[spec] fatal', e); process.exit(1); });
