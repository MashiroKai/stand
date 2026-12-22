// canvas-file-open-deadline.spec.mjs — 打开等待的有界化回归（file-open-deadline 批
// 2026-12-22，perf/file-open-rust-20261222）。
//
// 被测真实链路（前端零替身，WS/REST 替身）：workspace-open-item → canvas.js
// openWorkspaceItem → renderProgressPane（带 15s deadline）→ WS pop.readFile …
//
// 两个场景（同一批实测背景：入队帧在 WS 断连/重连梯窗口可等 45s+，占位无限转圈）：
//   ① deadline：WS 活着但对 pop.readFile 永不应答 ⇒ 占位 15s 到点换「打开超时」
//      失败面 + 重试键（不再无限转圈）；点重试 ⇒ 替身开始应答 ⇒ 出文。
//   ② 入队即意图早试踢（ws.js）：连续 3 次 flap 把退避梯抬到 8s 档后，在静默窗里
//      打开文件 ⇒ 入队帧 2.5s 触发 forceReconnect（第 4 条连接 ≤5.5s 到达；无踢时
//      只能等 8s 梯拍）⇒ 该连接存活并应答 ⇒ 出文。
//
// 运行：node tests/canvas-file-open-deadline.spec.mjs   （PORT 可 env 覆盖）

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const WEB_DIR = resolve(ROOT, 'src/main/resources/web');
const PORT = Number(process.env.PORT || 8177);
const BASE = `http://127.0.0.1:${PORT}`;
const FIX_DIR = join(tmpdir(), 'nf-file-open-deadline-fixtures');
const SHOTS_DIR = process.env.SHOTS_DIR ||
  resolve(ROOT, '.stand/tmp/perf-file-open-20261222/evidence/deadline-spec-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : ` — ${detail}`}`);
  return !!cond;
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.md': 'text/markdown', '.woff2': 'font/woff2' };
const webServer = createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => webServer.listen(PORT, '127.0.0.1', r));

/* ───────────── 夹具：一段 markdown（deadline 与 nudge 两场景共用） ───────────── */
mkdirSync(FIX_DIR, { recursive: true });
mkdirSync(SHOTS_DIR, { recursive: true });
const mdPath = join(FIX_DIR, 'deadline-sample.md');
writeFileSync(mdPath, '# DEADLINE-SAMPLE-MARKER\n\n等待有界化回归夹具。\n');

/* ───────────── WS 替身（参数化：应答开关 / 前 N 连即关） ───────────── */
async function boot(browser, { answerReadFile = true, closeFirstN = 0, seedTabs = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const state = { answer: answerReadFile, connections: 0, closed: 0, readFileFrames: 0, connAt: [], fileContentSent: 0, consoleTail: [] };
  page.on('console', (m) => {
    const t = m.text();
    if (/chunk|GL Driver|ReadPixels|Download the React DevTools/.test(t)) return;
    state.consoleTail.push(`${m.type()}: ${t.slice(0, 160)}`);
    if (state.consoleTail.length > 40) state.consoleTail.shift();
  });
  page.on('pageerror', (e) => state.consoleTail.push(`pageerror: ${String(e).slice(0, 200)}`));
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  // 服务端权威存档替身（恢复腿：文件签恢复为待取件态，readFile 推迟到 onopen）。
  // 注册在 catch-all 之后 ⇒ Playwright 最近注册优先。
  if (seedTabs) {
    await page.route('**/api/canvas-tabs*', (r) => r.fulfill({ json: seedTabs }));
  }
  await page.routeWebSocket(/\/ws/, (ws) => {
    const idx = ++state.connections;
    state.connAt.push(Date.now());
    ws.onClose(() => { state.closed = idx; });
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') {
        return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
      if (m.type !== 'pop.readFile') return;
      state.readFileFrames += 1;
      if (idx <= closeFirstN || !state.answer) return; // 静默吞帧：deadline/nudge 的被测面
      const rawPath = String(m.path || '');
      let msg;
      try {
        const buf = readFileSync(rawPath);
        msg = { type: 'fileContent', requestId: m.requestId, path: rawPath, absPath: rawPath, itemType: 'markdown', fileName: rawPath.split(/[\\/]/).pop(), size: buf.length, content: buf.toString('utf8') };
      } catch (e) {
        msg = { type: 'fileContent', requestId: m.requestId, error: String((e && e.message) || e), path: rawPath, absPath: rawPath };
      }
      state.fileContentSent += 1;
      ws.send(JSON.stringify(msg));
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
    if (idx <= closeFirstN) setTimeout(() => ws.close(), 50);
  });
  await page.goto(BASE + '/');
  await page.waitForSelector('#activity-bar', { timeout: 20000 });
  await page.evaluate(() => { document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove()); });
  await sleep(400);
  return { ctx, page, state };
}

function openPath(page, absPath) {
  return page.evaluate((abs) => {
    window.dispatchEvent(new CustomEvent('workspace-open-item', {
      detail: { id: 'file:' + abs, itemType: '', content: '', absPath: abs, size: 0, title: abs.split(/[\\/]/).pop() },
    }));
  }, absPath);
}
const shot = (page, name) => page.screenshot({ path: join(SHOTS_DIR, name), fullPage: false });

/* ═══════════════ 场景①：deadline——恢复签的 readFile 永不应答 ⇒ 15s 失败面 ══ */
{
  console.log('\n== 场景① 恢复签 pop.readFile 永不应答 ⇒ 占位到点换失败面 ==');
  const browser = await chromium.launch();
  // 服务端存档种入文件签（作者实证形态：恢复/收藏签在取件应答前就挂着
  // 「正在打开…」占位）⇒ 恢复腿 → 激活腿占位（带 deadline）→ readFile 被吞。
  const seedTabs = { v: 2, tabs: [{ id: 'file:' + mdPath, title: 'deadline-sample.md', type: 'markdown', absPath: mdPath }] };
  const { ctx, page, state } = await boot(browser, { answerReadFile: false, seedTabs });
  // 等占位出现（恢复激活腿）——t0 从占位在场起算。
  let t0 = -1;
  try {
    await page.waitForSelector('.canvas-tab-pane.active [data-nf-progress]', { timeout: 15000 });
    t0 = Date.now();
  } catch { /* 占位缺席即败 */ }
  ok('恢复签的进度占位在场（被测腿成立）', t0 > 0);
  let faceAt = -1;
  try {
    // 失败面 = canvasNotify 通知胶囊（canvas 顶栏 chrome，带 data-nf-error +
    // 重试动作键）——canvas-tab-pane 的 load-error 统一走 publish 胶囊，pane 本体
    // 被清空（renderCanvasError 既有语义，与 F3 错误骨架同面）。
    await page.waitForSelector('[data-nf-error="1"]', { timeout: 25000 });
    faceAt = Date.now() - t0;
  } catch { /* 超时即败 */ }
  ok('deadline 失败面出现（不再无限转圈）', faceAt > 0, `faceAt=${faceAt}ms`);
  ok('deadline 在 15s 档到点（13.5–19s 窗）', faceAt >= 13500 && faceAt <= 19000, `faceAt=${faceAt}ms`);
  const paneCleared = await page.evaluate(() => {
    const pane = document.querySelector('.canvas-tab-pane.active');
    return !!pane && !pane.querySelector('[data-nf-progress]');
  });
  ok('占位已随失败面撤除（pane 不再转圈）', paneCleared);
  const retryVisible = await page.evaluate(() => !!document.querySelector('[data-nf-retry="1"]'));
  ok('重试键可见', retryVisible);
  await shot(page, 'deadline-failure-face.png');
  state.answer = true; // 重试后替身开始应答
  await page.click('[data-nf-retry="1"]');
  let paperOk = true;
  try {
    await page.waitForFunction(() => /DEADLINE-SAMPLE-MARKER/.test(document.querySelector('.canvas-tab-pane.active')?.textContent || ''), null, { timeout: 15000 });
  } catch { paperOk = false; }
  ok('点重试 ⇒ 重新取件 ⇒ 出文', paperOk, `readFileFrames=${state.readFileFrames} fileContentSent=${state.fileContentSent} tail=${state.consoleTail.slice(-6).join(' | ')}`);
  ok('重试确实补发了 readFile 帧', state.readFileFrames >= 2, `frames=${state.readFileFrames}`);
  await browser.close();
}

/* ═══════════════ 场景②：入队即意图——flap 静默窗里打开 ⇒ 2.5s 早试踢 ════════ */
{
  console.log('\n== 场景② 连续 flap 抬梯后打开 ⇒ 入队帧触发 forceReconnect ==');
  const browser = await chromium.launch();
  const { ctx, page, state } = await boot(browser, { answerReadFile: true, closeFirstN: 3 });
  // 等 3 条连接都开过且已关（退避梯此时抬到 8s 档：2+4+8，第 4 拍 ≈ 6.4–9.6s 后）
  const waitClosed = async (n, timeoutMs) => {
    const t0 = Date.now();
    while (state.closed < n) {
      if (Date.now() - t0 > timeoutMs) return false;
      await sleep(100);
    }
    return true;
  };
  const got3 = await waitClosed(3, 20000);
  ok('前置：3 次 flap 完成（梯子已抬档）', got3, `closed=${state.closed}`);
  const t0 = Date.now();
  await openPath(page, mdPath);
  // 第 4 条连接：有踢 = 入队 2.5s 后 forceReconnect；无踢 = 8s 梯拍（6.4–9.6s）。
  let conn4At = -1;
  const t1 = Date.now();
  while (Date.now() - t1 < 11000) {
    if (state.connections >= 4) { conn4At = state.connAt[3] - t0; break; }
    await sleep(50);
  }
  ok('第 4 条连接 ≤5.5s 到达（早试踢生效；梯拍要 6.4s+）', conn4At > 0 && conn4At <= 5500, `conn4At=${conn4At}ms`);
  let paperOk = true;
  try {
    await page.waitForFunction(() => /DEADLINE-SAMPLE-MARKER/.test(document.querySelector('.canvas-tab-pane.active')?.textContent || ''), null, { timeout: 15000 });
  } catch { paperOk = false; }
  ok('踢活的新连接上补发 readFile ⇒ 出文', paperOk, `readFileFrames=${state.readFileFrames} fileContentSent=${state.fileContentSent} tail=${state.consoleTail.slice(-6).join(' | ')}`);
  await shot(page, 'nudge-recovered.png');
  await browser.close();
}

webServer.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n== ${results.length - failed.length}/${results.length} 项通过 ==`);
writeFileSync(join(SHOTS_DIR, 'results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
