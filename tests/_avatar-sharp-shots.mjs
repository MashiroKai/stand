#!/usr/bin/env node
// _avatar-sharp-shots.mjs — Bot 小尺寸头像「修前/修后」实拍对照（一次性交付件，
// 2026-12-23 作者报障「约 32px 的 Bot 头像 Mashiro 在列表/会话行发糊」）。
//
// 与 tests/pet-avatar-sharp.spec.mjs 的分工：spec 出判据（烘焙 dataURL/DPR 入键/
// 负控必红，跑门禁），本脚本出**人眼可看的对照图**——同一小尺寸位点（消息列表
// Bot 会话行 40px + 对话窗头 #bot-header-avatar），修前/修后 × 暗/亮四组。
//
// 手法（同 tests/_capture-input-radius-closeup.mjs 的 closeup 先例）：裸 playwright +
// page.route 全量打桩 + 真实 es 模块树；DPR=2（brief 参考口径：DPR 2 下 32px 位点
// 需要 64px 源帧）+ reduced-motion 确定性（idle 首帧定格）。visual-harness 的
// createSession 恒 DSF=1（跨机比对纪律），故此处自建 context。
//
// 数据为真：真实 Mashiro 精灵表字节（1024×1152，8×9 帧）+ 真实上传头像字节
// （256×256 JPEG）+ bots.json 原样 pet 声明；仅 /api 打桩、零端口、零生产写。
//
// 运行：
//   NEBFLOW_WEB_ROOT=<web 根> node tests/_avatar-sharp-shots.mjs <outDir> <tag>
//   例（修前）：git archive 4a366af95 src/main/resources/web | tar -x -C /tmp/nf-before
//     NEBFLOW_WEB_ROOT=/tmp/nf-before/src/main/resources/web \
//     node tests/_avatar-sharp-shots.mjs .stand/tmp/avatar-sharp/shots before
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const WEB = process.env.NEBFLOW_WEB_ROOT ? resolve(process.env.NEBFLOW_WEB_ROOT) : join(ROOT, 'src', 'main', 'resources', 'web');
const OUT = resolve(process.argv[2] || join(ROOT, '.stand', 'tmp', 'avatar-sharp', 'shots'));
const TAG = process.argv[3] || 'shot';
/** 拍摄 DPR：默认 2（brief 参考口径）；报障主区间是 DPR1（40 CSS px = 40 设备像素
 *  = 3.2× 降采样，NN 最近邻丢 ~90% 源像素的「糊」区）—— 用 AVATAR_SHOOT_DPR=1 补拍。 */
const DPR = Math.max(1, Math.min(4, Number(process.env.AVATAR_SHOOT_DPR) || 2));
mkdirSync(OUT, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2' };

/** 真实字节根（Mashiro = bot-default）：表与上传头像原样喂桩，修前后共用同一份数据。 */
const REAL_DIR = process.env.AVATAR_REAL_DIR || 'D:/stand-data/bots/bot-default';
const SHEET_BYTES = readFileSync(join(REAL_DIR, 'pet', 'sheet.png'));
const AVATAR_BYTES = readFileSync(join(REAL_DIR, 'avatar'));

/** Mashiro（bot-default）真实 pet 声明（bots.json 原样；8×9 帧 128px，素材 2 倍出图）。 */
const PET = {
  kind: 'pet',
  frameSize: 128,
  baseline: 124,
  cols: 8,
  rows: 9,
  actions: [
    { name: 'idle', row: 0, count: 8, frameMs: 320, once: false },
    { name: 'listening', row: 1, count: 8, frameMs: 220, once: false },
    { name: 'processing', row: 2, count: 8, frameMs: 250, once: false },
    { name: 'nebula-busy', row: 3, count: 8, frameMs: 110, once: false },
    { name: 'bg-agents', row: 4, count: 8, frameMs: 260, once: false },
    { name: 'frozen', row: 5, count: 8, frameMs: 420, once: false },
    { name: 'frozen-error', row: 6, count: 8, frameMs: 380, once: false },
    { name: 'mic-error', row: 7, count: 8, frameMs: 160, once: false },
    { name: 'offline', row: 8, count: 8, frameMs: 450, once: false },
  ],
  stateMap: {
    idle: 'idle', listening: 'listening', processing: 'processing', 'nebula-busy': 'nebula-busy',
    'bg-agents': 'bg-agents', frozen: 'frozen', 'frozen-error': 'frozen-error',
    'mic-error': 'mic-error', offline: 'offline',
  },
};

const BOT = {
  id: 'bot-default',
  name: 'Mashiro',
  intro: '小尺寸头像清晰度实拍',
  updatedAt: 1000,
  avatarUrl: '/api/bots/bot-default/avatar',
  avatar: { color: '#f6b73c', pattern: 'dots' },
  pet: PET,
};

const SESSIONS = [
  { id: 'main-1', name: 'Nebula', agentName: 'Nebula' },
  { id: 'bot-sess-bot-default', name: 'Mashiro', sessionKind: 'bot', lastPreview: '小尺寸头像清晰度实拍', lastMessageAt: 1766480000000, updatedAt: 1000 },
];

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const shots = [];
const browser = await chromium.launch();
try {
  for (const theme of ['dark', 'light']) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      deviceScaleFactor: DPR, // 人眼评审用途（closeup 先例：_capture-input-radius-closeup.mjs）
      colorScheme: theme,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      reducedMotion: 'reduce', // idle 首帧定格，帧位移不干扰对比
    });
    const page = await context.newPage();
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
      if (p === '/api/neblink/status') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          loggedIn: true,
          relay: { available: true, authRejected: false, lastRejectedStatusCode: null, lastRejectedAt: null, selfHeal: 'not-attempted' },
          device: { id: 'self-1', name: '本机', platform: 'windows', userDescription: '', avatarUrl: '', email: 'qa@example.com' },
          peers: [],
        }) });
      }
      if (p === '/api/friends') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: [], incoming: [], outgoing: [] }) });
      if (p === '/api/groups') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      if (p === '/api/groups/invites') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"incoming":[]}' });
      if (p === '/api/conversations') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      if (p === '/api/plugins') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plugins: [], rejected: [] }) });
      if (p === '/api/models') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [] }) });
      if (p === '/api/bots') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [BOT] }) });
      if (p === '/api/bots/bot-default' || p === '/api/bots/bot-default/profile') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, bot: BOT, soul: '' }) });
      }
      if (p === '/api/bots/bot-default/pet/sheet.png') {
        return route.fulfill({ status: 200, contentType: 'image/png', body: SHEET_BYTES });
      }
      if (p === '/api/bots/bot-default/pet/static.png') {
        return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' });
      }
      if (p === '/api/bots/bot-default/avatar') {
        return route.fulfill({ status: 200, contentType: 'image/jpeg', body: AVATAR_BYTES });
      }
      if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });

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
      const sendConfig = () => send({ type: 'configData', config: JSON.stringify({ llm: { providers: {} }, features: { friends: true, bot: true } }), configured: true, onboarding: 'done', models: [], defaults: {} });
      const sendSessions = () => send({ type: 'sessionList', sessionId: 'main-1', activeId: 'bot-sess-bot-default', folders: [], sessions: SESSIONS });
      sendConfig();
      sendSessions();
      ws.onMessage((raw) => {
        let msg; try { msg = JSON.parse(raw); } catch { return; }
        if (msg.type === 'ping') { send({ type: 'pong' }); return; }
        if (msg.type === 'getConfig') sendConfig();
        else if (msg.type === 'getSessions' || msg.type === 'listSessions') sendSessions();
        else if (msg.type === 'getHistory') {
          send({ type: 'historyPage', sessionId: msg.sessionId, requestId: msg.requestId, hasMore: false, offset: 0, total: 0, messages: [] });
        }
      });
    });

    await page.goto('http://avatar-sharp.test/');
    await page.waitForFunction(async () => {
      const s = (await import('/js/state.js')).default;
      return s.activeSessionId === 'bot-sess-bot-default' && s.ws && s.ws.readyState === 1;
    }, undefined, { timeout: 20000 });
    await page.evaluate(async () => {
      const m = await import('/js/botMode.js');
      await m.ensureBotsLoaded();
    });

    // 消息面板（会话行位点）
    await page.click('#messages-btn').catch(() => {});
    await page.waitForFunction(() => !!document.querySelector('#panel-messages.active'), null, { timeout: 10000 }).catch(() => {});
    await page.waitForFunction(() => !!document.querySelector('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-default"]'), null, { timeout: 15000 });
    // 等 pet 升级落定（等 pet 节点本身，避开首帧 img 竞态）
    await page.waitForFunction(() => {
      const wrap = document.querySelector('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-default"] .bot-avatar-wrap');
      return !!(wrap && wrap.querySelector('.bot-avatar-pet'));
    }, null, { timeout: 15000 });
    await sleep(400);

    // ① 会话行整行（位点上下文）
    const row = await page.$('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-default"]');
    const rowPath = join(OUT, `${TAG}-${theme}-convrow.png`);
    await row.screenshot({ path: rowPath });
    shots.push(rowPath);

    // ② 行内头像特写（40px 槽位，DPR2 ⇒ 80px 位图）
    const wrap = await page.$('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-default"] .bot-avatar-wrap');
    const wrapPath = join(OUT, `${TAG}-${theme}-convrow-avatar.png`);
    await wrap.screenshot({ path: wrapPath });
    shots.push(wrapPath);

    // ③ 对话窗头 #bot-header-avatar（38px 槽位位点）
    const head = await page.$('#bot-header-avatar');
    if (head) {
      const headPath = join(OUT, `${TAG}-${theme}-header.png`);
      await head.screenshot({ path: headPath });
      shots.push(headPath);
    }

    // ④ 帧层特写（纯帧像素，无底色/阴影/圆框 —— 像素级对账用）
    const frameLayer = await page.$('#fm-conversations .bot-conv-row[data-session-id="bot-sess-bot-default"] .bot-avatar-pet-frame');
    if (frameLayer) {
      const framePath = join(OUT, `${TAG}-${theme}-framelayer.png`);
      await frameLayer.screenshot({ path: framePath });
      shots.push(framePath);
    }
    console.log(`[${TAG}] ${theme}: ${shots.length} shots so far`);
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(`avatar-sharp-shots: ${shots.length} shots → ${OUT}`);
for (const p of shots) console.log(`  ${p}`);
