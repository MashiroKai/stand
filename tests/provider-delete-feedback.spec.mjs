#!/usr/bin/env node
// provider-delete-feedback.spec.mjs — 删除 provider 的可见反馈回归（#5213）
//
// 作者现场（2026-12-17 22:22–22:23:40）：设置页点「删除 provider」像没反应；
// 访问日志无配置类 HTTP 请求（LLM 删除走 WS updateConfig），但服务端 22:23:03
// 实际成功删掉了 IricalGemini。根因 = 确认后 UI 先 await refreshProjections()
// （两个 GET）才重画 + toast；连接池被后台慢请求占满时，这俩 GET 排队数十秒，
// 期间卡片不动、无进度、无提示 =「点了没用」。
//
// 本 spec 用真浏览器 + 路由拦截（投影 GET 人为拖慢 4s）锁三条：
//   D1 删除确认后卡片立刻消失（≤800ms，不等慢 GET）+ 成功 toast 出现；
//   D2 WS updateConfig 带 requestId 且载荷含 `<name>: null`（服务端可回执）；
//   D3 引擎拒绝回执（error 帧带 requestId）⇒ 卡片回滚恢复 + 错误 toast（不假装成功）。
//
// Run: node tests/provider-delete-feedback.spec.mjs
// 证据输出：PROVIDER_DELETE_OUT 或 evidence/provider-delete-feedback-20261217/

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const OUT = process.env.PROVIDER_DELETE_OUT || join(ROOT, 'evidence', 'provider-delete-feedback-20261217');
mkdirSync(OUT, { recursive: true });

const SID = 'provider-delete-feedback';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = { domains: [{ id: 'llm', enabledSwitch: false }, { id: 'imagegen', enabledSwitch: true }], adapters: { llm: ['anthropic', 'openai'], imagegen: ['cogview', 'openai-images'] } };
const IMG = { enabled: true, compiledIn: true, defaultProvider: 'zhipu', providers: { zhipu: { type: 'cogview', model: 'cogview-4', keyConfigured: true } } };
const CFG = JSON.stringify({
  features: {},
  llm: {
    providers: {
      alpha: { baseUrl: 'https://api.example.test/v1/', apiKey: '<redacted>', protocol: 'openai', models: [{ id: 'alpha-1', contextWindow: 128000 }] },
      beta: { baseUrl: 'https://api.example.test/v1/', apiKey: '<redacted>', protocol: 'openai', models: [{ id: 'beta-1', contextWindow: 128000 }] },
    },
  },
  imagegen: { enabled: true, providers: {} },
});

let pass = 0, fail = 0;
const lines = [];
function ok(name, cond, detail = '') {
  const line = `${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`;
  console.log(line); lines.push(line);
  if (cond) pass++; else fail++;
}

/**
 * 起一页：web 源树 + WS 帧桩。opts.projectionDelayMs 让 /api/config/provider-types 与
 * /api/config/imagegen 延迟响应（模拟浏览器连接池里排队的慢请求）。
 */
async function makePage(browser, opts, ledger) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|fetching the script/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    if (navigator.serviceWorker) Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  });
  const delay = Number(opts.projectionDelayMs) || 0;
  await page.route('**/*', async (route) => {
    const req = route.request();
    let p = decodeURIComponent(new URL(req.url()).pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
      if (p === '/api/config/provider-types') {
        if (delay > 0) await sleep(delay);
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TYPES) });
      }
      if (p === '/api/config/imagegen') {
        if (delay > 0 && req.method() === 'GET') await sleep(delay);
        if (req.method() === 'PUT') { ledger.sectionPuts.push(JSON.parse(req.postData() || '{}')); return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(IMG) });
      }
      if (p === '/api/provider/quota') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"supported":false}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try { return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) }); }
    catch { return route.fulfill({ status: 404, body: 'not found' }); }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    // 服务端配置真值：成功 updateConfig 后按深合并删键语义（null = 删键）更新，
    // 随后的 getConfig（configUpdated 触发）回的是新配置而不是初始夹具。
    let cfgState = JSON.parse(CFG);
    const config = () => ws.send(JSON.stringify({ type: 'configData', config: JSON.stringify(cfgState), configured: true, onboarding: 'done', models: [], defaults: {} }));
    const sessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    config(); sessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      else if (m.type === 'getConfig') config();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sessions();
      else if (m.type === 'updateConfig') {
        let parsed = null;
        try { parsed = JSON.parse(m.config); } catch { /* ignore */ }
        ledger.configUpdates.push({ requestId: m.requestId || '', raw: m.config || '', parsed });
        if (ledger.failConfig) {
          ws.send(JSON.stringify({
            type: 'error',
            msgType: 'updateConfig',
            requestId: m.requestId,
            message: 'Provider deletion not persisted for: alpha (a concurrent config write restored them — retry the removal)',
          }));
        } else {
          const apply = () => {
            if (parsed && parsed.llm && parsed.llm.providers) {
              for (const [k, v] of Object.entries(parsed.llm.providers)) {
                if (v === null) delete cfgState.llm.providers[k];
              }
            }
            ws.send(JSON.stringify({ type: 'configUpdated', requestId: m.requestId, success: true }));
          };
          // 模拟引擎侧配置写入排队（compute-blocker 被慢接口扰动时）：回执与随后
          // 的 configData echo 都会晚到；用户确认后的乐观反馈不应依赖这条回执。
          const ackDelay = Number(ledger.ackDelayMs) || 0;
          if (ackDelay > 0) setTimeout(apply, ackDelay);
          else apply();
        }
      } else if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0, total: 0 }));
    });
  });
  await page.goto('http://127.0.0.1:8393/');
  await page.waitForFunction(async (sid) => { const s = (await import('/js/state.js')).default; return s.activeSessionId === sid && s.ws?.readyState === 1; }, SID, { timeout: 20000 });
  return { page, errors };
}

async function openProviderPanel(page) {
  await sleep(500);
  await page.evaluate(async () => { (await import('/js/sidebar.js')).openSettingsPanel?.(); });
  await sleep(400);
  await page.evaluate(() => document.querySelector('[data-settings-disclosure="providers"]')?.click());
  await page.waitForFunction(() => document.querySelectorAll('#provider-list .cfg-card[data-provider]').length >= 2, null, { timeout: 8000 });
}

async function clickDeleteAndConfirm(page, name) {
  await page.evaluate((n) => {
    const card = [...document.querySelectorAll('#provider-list .cfg-card[data-provider]')].find((c) => c.dataset.provider === n);
    card?.querySelector('.cfg-card-remove')?.click();
  }, name);
  await page.waitForSelector('#delete-box', { state: 'visible', timeout: 3000 });
  return Date.now();
}

async function cardVisible(page, name) {
  return page.evaluate((n) => !!document.querySelector(`#provider-list .cfg-card[data-provider="${n}"]`), name);
}

async function waitGoneOrTimeout(page, name, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (!(await cardVisible(page, name))) return Date.now() - t0;
    await sleep(25);
  }
  return -1;
}

async function waitToastContaining(page, re, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const texts = await toastTexts(page);
    if (texts.some((x) => re.test(x))) return Date.now() - t0;
    await sleep(25);
  }
  return -1;
}

async function waitVisibleOrTimeout(page, name, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await cardVisible(page, name)) return Date.now() - t0;
    await sleep(25);
  }
  return -1;
}

async function toastTexts(page) {
  // 桌面 canvas-open 态下 showToast 走 canvasNotify（.cnx-pill-title），其他面走
  // .nebflow-toast-msg——两处合并取证，不依赖宿主形态。
  return page.evaluate(() => [...document.querySelectorAll('.nebflow-toast-msg, .cnx-pill-title')]
    .map((el) => (el.textContent || '').trim())
    .filter(Boolean));
}

async function toastDiag(page) {
  return page.evaluate(() => ({
    hasShowToast: typeof window.__showToast === 'function',
    toastCount: document.querySelectorAll('.nebflow-toast, .cnx-pill').length,
    stack: document.querySelector('.nebflow-toast-stack, #canvas-notify-host')?.textContent?.trim() || '',
  }));
}

const browser = await chromium.launch();
try {
  // ── D1/D2：投影 GET 拖慢 4s + 引擎回执晚到 1.2s：删除确认后卡片立刻消失 + WS 带
  // requestId + 回执到达后成功 toast（不等 4s 的投影 GET） ──
  {
    const ledger = { configUpdates: [], sectionPuts: [], failConfig: false, ackDelayMs: 1200 };
    const { page, errors } = await makePage(browser, { projectionDelayMs: 4000 }, ledger);
    await openProviderPanel(page);
    await page.screenshot({ path: join(OUT, 'before.png') });
    await clickDeleteAndConfirm(page, 'alpha');
    await page.click('#delete-confirm');
    const tClick = Date.now();
    const goneMs = await waitGoneOrTimeout(page, 'alpha', 800);
    const upd = ledger.configUpdates.find((u) => u.parsed && u.parsed.llm && u.parsed.llm.providers && Object.prototype.hasOwnProperty.call(u.parsed.llm.providers, 'alpha'));
    const wsSentMs = Date.now() - tClick;
    // 回执 1.2s 后才到；成功 toast 应在回执后立刻出现（修前要等 4s 的 refreshProjections）。
    const toastMs = await waitToastContaining(page, /已删除|deleted/i, 2200);
    await page.screenshot({ path: join(OUT, 'after.png') });
    const toasts = await toastTexts(page);
    const diag = await toastDiag(page);
    ok('D1 慢投影（4s）+ 回执慢（1.2s）下删除确认后卡片 ≤800ms 消失（乐观反馈）', goneMs >= 0, JSON.stringify({ goneMs, wsSentMs }));
    ok('D1b 成功 toast 在回执后出现（不等 4s 投影 GET）', toastMs >= 0 && toastMs < 3000, JSON.stringify({ toastMs, toasts, diag }));
    ok('D2 WS updateConfig 带 requestId 且载荷含 alpha:null', !!upd && !!upd.requestId && upd.parsed.llm.providers.alpha === null,
      JSON.stringify({ hasUpdate: !!upd, requestId: upd?.requestId || '', alpha: upd?.parsed?.llm?.providers?.alpha }));
    ok('D1c 全程零页面错误', errors.length === 0, errors.join(' | ').slice(0, 200));
    writeFileSync(join(OUT, 'd1-result.json'), JSON.stringify({ goneMs, toastMs, toasts, requestId: upd?.requestId || '' }, null, 2));
    await page.close();
  }

  // ── D3：引擎拒绝回执（error 带 requestId）⇒ 卡片回滚恢复 + 错误 toast ──
  {
    const ledger = { configUpdates: [], sectionPuts: [], failConfig: true };
    const { page, errors } = await makePage(browser, { projectionDelayMs: 0 }, ledger);
    await openProviderPanel(page);
    await clickDeleteAndConfirm(page, 'alpha');
    await page.click('#delete-confirm');
    // 先消失（乐观反馈），随后引擎拒绝 → 回滚恢复
    await sleep(500);
    const restored = await waitVisibleOrTimeout(page, 'alpha', 2000);
    const toasts = await toastTexts(page);
    const diag = await toastDiag(page);
    ok('D3 引擎拒绝删除回执 ⇒ 卡片回滚恢复', restored >= 0, JSON.stringify({ restoredMs: restored }));
    ok('D3b 拒绝时显示错误 toast（不冒充成功）', toasts.some((x) => /not persisted|并发|失败|failed/i.test(x)) && !toasts.some((x) => /已删除/.test(x)),
      JSON.stringify({ toasts, diag }));
    ok('D3c 零页面错误', errors.length === 0, errors.join(' | ').slice(0, 200));
    writeFileSync(join(OUT, 'd3-result.json'), JSON.stringify({ restored, toasts }, null, 2));
    await page.close();
  }
} catch (err) {
  ok('SPEC-ABORT', false, String(err && err.stack ? err.stack.split('\n').slice(0, 4).join(' | ') : err));
} finally {
  await browser.close();
}

const summary = `\n合计 ${pass} PASS / ${fail} FAIL`;
console.log(summary); lines.push(summary);
writeFileSync(join(OUT, 'spec-output.txt'), lines.join('\n') + '\n');
process.exit(fail > 0 ? 1 : 0);
