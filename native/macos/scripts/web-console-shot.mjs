// web 控制台无头 CDP 对照截图脚手架（B-12 ①② 落仓版）。
//
// 考古结论（B-12 ①）：B-9 的 web-console-shot-b9.mjs（18/18 跑通）只存在于
// .stand/tmp/app-native-b9-20261224/transfer/（仓外临时面）——B-10/B-11 「未定位」
// 的根因即脚本从未进仓。本批落仓 native/macos/scripts/ 并泛化（面板/主题参数化
// 与 B-9 同 CLI）。
//
// 无头 WS 断连根因与修法（B-12 ②，B-8 回执 NOT-RUN 登记项）：
//   根因：web WS 握手鉴权骑 HttpOnly 会话 cookie（ws.js:1047/:2038）；localStorage
//   长效令牌只写非 HttpOnly cookie（ws.js:2010），原生 WebSocket 带不了 Authorization
//   ——无头全新 profile 无会话 cookie ⇒ 列表恒「连接断开 · 正在重连」。
//   修法：引擎自带 break-glass 兑换链零改动直用——
//     1. POST /api/auth/console-ticket（Bearer 文件令牌，AuthAdminRoutes.scala:45-64）
//        ⇒ {"ticket","expiresInSec"}（120s 一次性，origin=local-ticket）
//     2. 无头浏览器 GET /?ticket=<t>（ConsoleTicketRoutes.scala:53-170）
//        ⇒ verifyAndConsume ⇒ 303 + Set-Cookie（HttpOnly 会话 cookie；
//          plain-http 腿不挂 Secure，#522）
//     3. 落地 / 后 WS 握手带会话 cookie ⇒ 会话列表出行（readiness 闸读真话）
// 纪律：token/ticket 只进内存与请求（token 仅 Authorization 头、ticket 仅 CDP 导航
// URL）——全程不打印不落盘；stdout 只有进度行与截图路径。
//
// 用法: node web-console-shot.mjs <out.png> <light|dark> <panel>
//       panel ∈ messages|contacts|recordings|favorites|files|projects|plugins|usage|settings
// 环境: EDGE_BIN（缺省 Windows Edge 路径）· ENGINE_URL（缺省 http://127.0.0.1:6138）
//       CDP_PORT（缺省 9334）· AUTH_JSON（缺省 ~/.stand/auth.json）· SKIP_WS_GATE=1 跳过会话行闸
//       B-13 对照旋钮（panel=usage 时）：WEB_USAGE_DRILL=1 点当日格 + 展开「展开当日明细」
//       下钻表；WEB_USAGE_MENU=1 张开模型级联菜单（provider 分组二级）。
// 跑位: 引擎所在机（本机 :6138）——node ≥22（内建 fetch/WebSocket）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOME = os.homedir();
const AUTH = process.env.AUTH_JSON || path.join(HOME, '.stand', 'auth.json');
const EDGE = process.env.EDGE_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const ENGINE = (process.env.ENGINE_URL || 'http://127.0.0.1:6138').replace(/\/$/, '');
const DEBUG_PORT = process.env.CDP_PORT || '9334';
const OUT = process.argv[2] || 'web-console-shot.png';
const THEME = process.argv[3] || 'light';
const PANEL = process.argv[4] || 'messages';
const SKIP_WS_GATE = process.env.SKIP_WS_GATE === '1';

// rail 按钮 id 映射（web index.html 静态 DOM，B-9 同表；plugins = #agents-btn「Plugins」）。
const BTN = {
  messages: 'messages-btn', contacts: 'contacts-btn', recordings: 'recording-btn',
  favorites: 'favorites-btn', files: 'files-btn', projects: 'projects-btn',
  plugins: 'agents-btn', usage: 'usage-btn', settings: 'settings-btn',
};

function readToken() {
  const raw = fs.readFileSync(AUTH, 'utf8');
  let v;
  try { v = JSON.parse(raw); } catch { v = raw.trim(); }
  if (typeof v === 'object' && v) v = v.token ?? v.value ?? '';
  if (typeof v !== 'string' || !v) throw new Error('auth.json no token');
  return v;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** break-glass 兑换链第 1 步：文件令牌铸 120s 一次性会话票（值不打印）。 */
async function mintConsoleTicket(token) {
  const res = await fetch(`${ENGINE}/api/auth/console-ticket`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`console-ticket mint HTTP ${res.status}`);
  const body = await res.json();
  if (!body.ticket) throw new Error('console-ticket response missing ticket');
  return body.ticket;
}

async function getPageWs() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* edge not up yet */ }
    await sleep(250);
  }
  throw new Error('no page target');
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true });
    return r?.result?.value;
  }
}

/** readiness 闸（B-12 ②）：会话行数 + 顶栏断连横幅 + 列表同步态——闸读真话，不假绿。
 *  行容器 = #fm-conversations（#panel-messages 内，index.html:801-803）；行 =
 *  .fm-conv-row[data-conversation-id]（messages.js:671/1963）。控制台落地默认视图
 *  可为文件浏览器，故轮询内反复点 messages-btn。同步态（messages.js:2372-2382）：
 *  offline 提示条 = 引擎社交上游对账事实（upstreamOk=false），如实上读数行、不判 FAIL
 *  ——会话行出现 + 无 WS 断连横幅即本闸判据（B-8 症状 = 恒「连接断开 · 正在重连」）。 */
const WS_PROBE = `(() => {
  const rows = document.querySelectorAll('#fm-conversations .fm-conv-row[data-conversation-id]').length;
  const banner = (document.body && document.body.innerText || '').includes('连接断开');
  const sync = document.getElementById('fm-conversations')?.dataset.syncState || '-';
  return JSON.stringify({ rows, banner, sync });
})()`;

const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${DEBUG_PORT}`,
  `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'nf-shot12-'))}`,
  '--no-first-run', '--disable-gpu', '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' });

try {
  const token = readToken();
  const ticket = await mintConsoleTicket(token);
  console.log(`TICKET minted ttl=120s (value in-memory only)`);

  const wsUrl = await getPageWs();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const cdp = new CDP(ws);

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: THEME }],
  });

  // 兑换链第 2 步：带票导航 → 303 + Set-Cookie（HttpOnly 会话 cookie）→ 落地 /。
  await cdp.send('Page.navigate', { url: `${ENGINE}/?ticket=${encodeURIComponent(ticket)}` });
  await sleep(2500);

  // 长效令牌补注（B-9 同款 localStorage 面：web 面板 REST/身份显示消费）→ 重载生效。
  const quoted = JSON.stringify(token);
  await cdp.eval(`localStorage.setItem('nebflow_token', ${quoted}); 'ok'`);
  await cdp.send('Page.reload', { ignoreCache: false });

  // readiness 闸：等 WS 会话行（无头断连修复 = rows>0 且无断连横幅；SKIP_WS_GATE=1 跳过）。
  // 每轮重点 messages-btn（幂等；落地默认视图可为文件浏览器，且 app 引导完成前的
  // 一次性点击会被丢——轮询内重试保证面板切换落上）。
  let probe = { rows: 0, banner: true };
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    await cdp.eval(`document.getElementById('messages-btn')?.click(); 'ok'`);
    await sleep(1000);
    try { probe = JSON.parse(await cdp.eval(WS_PROBE) || '{}'); } catch { /* booting */ }
    if (probe.rows > 0 && !probe.banner) break;
  }
  console.log(`WS-PROBE rows=${probe.rows ?? 0} banner=${probe.banner ?? '?'} sync=${probe.sync ?? '-'} gate=${SKIP_WS_GATE ? 'skipped' : (probe.rows > 0 && !probe.banner ? 'PASS' : 'FAIL')}`);
  if (!SKIP_WS_GATE && !(probe.rows > 0 && !probe.banner)) {
    throw new Error('WS readiness gate failed — session rows did not appear (web leg reads truth)');
  }

  const click = await cdp.eval(`(() => {
    const id = ${JSON.stringify(BTN[PANEL] || 'messages-btn')};
    const btn = document.getElementById(id);
    if (!btn) return 'no-btn:' + id;
    btn.click();
    return 'clicked:' + id;
  })()`);
  console.log(`RAIL ${click ?? JSON.stringify({})}`);
  // 浮层面（usage/settings）打开动画 + REST 取数窗口；侧栏/页签同理。
  await sleep(4500);

  // B-13 对照旋钮（panel=usage）：下钻腿 = 点当日格 → 「展开当日明细」；
  // 级联菜单腿 = 张开模型二级菜单（provider 分组）。
  if (PANEL === 'usage' && process.env.WEB_USAGE_DRILL === '1') {
    const cell = await cdp.eval(`(() => {
      const cells = [...document.querySelectorAll('#usage-grid .ud-cell[data-date]')];
      const key = new Date().toLocaleDateString('sv-SE'); // 本地 YYYY-MM-DD
      const c = cells.find((n) => n.dataset.date === key) || cells[cells.length - 1];
      if (!c) return 'no-cell';
      c.click();
      return 'cell:' + c.dataset.date;
    })()`);
    await sleep(1500);
    const drill = await cdp.eval(`(() => {
      const b = document.querySelector('.ud-drill-open');
      if (!b) return 'no-drill-btn';
      b.click();
      return 'drill-open';
    })()`);
    await sleep(1800);
    console.log(`USAGE-DRILL ${cell} → ${drill}`);
  }
  if (PANEL === 'usage' && process.env.WEB_USAGE_MENU === '1') {
    const menu = await cdp.eval(`(() => {
      const t = document.getElementById('usage-filter-model');
      if (!t) return 'no-trigger';
      t.click();
      return 'menu-open';
    })()`);
    await sleep(800);
    console.log(`USAGE-MENU ${menu}`);
  }

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log(`SHOT-OK ${OUT} bytes=${fs.statSync(OUT).size}`);
  ws.close();
} finally {
  edge.kill();
}
