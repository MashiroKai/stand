// compact-card-pingpong-suppress.spec.mjs — #5110 frontend regression.
//
// 作者 2026-12-17 报障：乒乓（pingpong）模式会话不应出现「上下文已压缩」提示卡
// （无感压缩零痕迹）；但硬守卫 emergency 帧在乒乓会话里曾渲染出
// 「✓ 上下文已压缩：282 → 21 条消息」卡（live）+ 刷新历史重放同卡。
//
// 修法（前端双查）：
//   live 腿  main.js compactComplete：msg.mode === 'pingpong' ⇒ 一律不 renderCompactDoneCard
//            （即使 emergency=true），且 saveMsg params 落 mode:'pingpong'；
//   重放腿  persistence.js restoreCompactCardRow：params.mode === 'pingpong' ⇒ null；
//   普通路径（无 mode 的 emergency 帧/条目）保持既有渲染不变。
//
// 场景（真 app + 真模块 + routeWebSocket 桩，never 真实后端）：
//   L1  live：compactComplete {emergency:true, mode:'pingpong'} → 不出现 .compact-card
//   L2  live：compactComplete {emergency:true}（普通路径）→ 出现 1 张 done 卡（守卫钉）
//   R1  replay：historyPage 同时含 pingpong 条目 + 普通 emergency 条目 →
//       只渲染普通 emergency 那 1 张卡（before=10 after=5），pingpong 条目静默
//
// Run: node tests/compact-card-pingpong-suppress.spec.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web');
const SID = 's-compact-pp-e2e';

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

let currentWs = null;
let historyMessages = [];
function wireUp(ws) {
  currentWs = ws;
  ws.onMessage(raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
    if (m.type === 'getHistory') {
      ws.send(JSON.stringify({
        type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: historyMessages,
        hasMore: false, offset: 0, total: historyMessages.length,
      }));
      return;
    }
  });
  ws.send(JSON.stringify({ type: 'configData', config: '{"features":{},"console":{"inputMode":"queue"}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
  ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: '压缩卡乒乓E2E' }], activeId: SID, folders: [] }));
}
const serverSends = (frames) => { for (const f of frames) currentWs.send(JSON.stringify(f)); };

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(WEB, path === '/' ? 'index.html' : path));
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
async function openApp() {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.route('**/api/**', r => r.fulfill({ json: {} }));
  await page.routeWebSocket(/\/ws/, ws => wireUp(ws));
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#input', { state: 'visible', timeout: 20000 });
  await sleep(1500);
  return { ctx, page, pageErrors };
}

try {
  // ── L1 / L2: live frames ────────────────────────────────────────────
  historyMessages = [];
  const live = await openApp();
  const cardCount = () => live.page.evaluate(() => document.querySelectorAll('.compact-card').length);
  const cardLabels = () => live.page.evaluate(() =>
    [...document.querySelectorAll('.compact-card-label')].map(el => el.textContent));

  // L1: pingpong-mode emergency frame must stay invisible
  serverSends([{ type: 'compactComplete', sessionId: SID, before: 282, after: 21, emergency: true, mode: 'pingpong' }]);
  await sleep(600);
  ok('L1 live pingpong-mode compactComplete renders NO card', (await cardCount()) === 0,
    `cards=${await cardCount()}`);

  // L2: ordinary emergency frame still renders the safety-valve card
  serverSends([{ type: 'compactComplete', sessionId: SID, before: 10, after: 5, emergency: true }]);
  await sleep(600);
  const labels = await cardLabels();
  ok('L2 live ordinary emergency frame still renders 1 done card', (await cardCount()) === 1 && labels.length === 1,
    `cards=${await cardCount()} labels=${JSON.stringify(labels)}`);
  ok('L2 card label carries before/after', labels[0] && labels[0].includes('10') && labels[0].includes('5'),
    JSON.stringify(labels));
  ok('L1/L2 no page errors', live.pageErrors.length === 0, live.pageErrors.join(' | '));
  await live.ctx.close();

  // ── R1: history replay ──────────────────────────────────────────────
  // Both entries carry emergency:true; only the ordinary one may rebuild a card.
  historyMessages = [
    {
      type: 'system', i18nKey: 'chat.compacted',
      content: 'Context compacted: 282 → 21 messages',
      params: { before: 282, after: 21, emergency: true, mode: 'pingpong' },
    },
    {
      type: 'system', i18nKey: 'chat.compacted',
      content: 'Context compacted: 10 → 5 messages',
      params: { before: 10, after: 5, emergency: true },
    },
  ];
  const replay = await openApp();
  for (let i = 0; i < 30 && (await replay.page.evaluate(() => document.querySelectorAll('.row').length)) === 0; i++) await sleep(200);
  await sleep(300);
  const rCount = await replay.page.evaluate(() => document.querySelectorAll('.compact-card').length);
  const rLabels = await replay.page.evaluate(() =>
    [...document.querySelectorAll('.compact-card-label')].map(el => el.textContent));
  ok('R1 replay suppresses the pingpong entry and restores only the ordinary emergency card',
    rCount === 1, `cards=${rCount} labels=${JSON.stringify(rLabels)}`);
  ok('R1 restored card is the ordinary one (10 → 5, not 282 → 21)',
    rLabels.length === 1 && rLabels[0].includes('10') && rLabels[0].includes('5') && !rLabels[0].includes('282'),
    JSON.stringify(rLabels));
  ok('R1 no page errors', replay.pageErrors.length === 0, replay.pageErrors.join(' | '));
  await replay.ctx.close();

  // ── S: static pin on the live/replay suppression gates ─────────────
  const mainSrc = await readFile(join(WEB, 'js', 'main.js'), 'utf8');
  const persistSrc = await readFile(join(WEB, 'js', 'persistence.js'), 'utf8');
  ok('S main.js gates live card rendering on pingpong mode',
    mainSrc.includes("const pingpongSilent = msg.mode === 'pingpong'") &&
    mainSrc.includes('if (msg.emergency && !pingpongSilent)'));
  ok('S persistence.js gates replay card on mode',
    persistSrc.includes("if (p.emergency && p.mode !== 'pingpong')"));
} finally {
  await browser.close();
  server.close();
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
