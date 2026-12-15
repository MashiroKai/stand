#!/usr/bin/env node
// probe-history-lag.mjs — 端到端合成探针（卡顿防回归 B 面）：走真实手机端路径取一页历史。
//
// 用途：
//   1) 更新/重启后的金丝雀步骤：连到中继（https://link.mystand.space）→ 打开 WS
//      （/ws?device=<已配对设备>）→ 发一次 getHistory（一页）→ 等回包 → 关闭；
//      每轮输出耗时与 PASS/FAIL，汇总 p50/p95，不达标退出码非 0；
//   2) 指向隔离实例（--port <隔离端口> 或 --url http://127.0.0.1:<port>）做本机
//      冒烟：直接连网关 /ws（Bearer / --home auth.json / --ticket）。
//
// 边界（硬纪律）：
//   - 只读：只发 getHistory 一页（默认 limit=50），不创建/修改任何数据，不写磁盘；
//   - 不碰生产：目标端口 6138 / 6191 默认硬拒，必须显式 --allow-prod 才放行
//     （脚本本身不会默认对生产跑）；不读写 D:\stand-data；
//   - 低频：--rounds 缺省 3、上限 20；每轮都是一次独立连接（连接→一页→关闭）；
//   - 不自造协议：沿用网关 WS 协议（JSON {type:"getHistory",...} → historyPage）。
//
// 用法：
//   node scripts/probe-history-lag.mjs --help
//   # 隔离实例（推荐先跑）：
//   node scripts/probe-history-lag.mjs --port 8097 --home /tmp/nb-iso --session <sid> \
//     --rounds 3 --timeout 10000
//   # 中继链路（手机真实路径；ticket 由门户/本机铸票提供）：
//   node scripts/probe-history-lag.mjs --url https://link.mystand.space \
//     --device <deviceId> --ticket <one-time-ticket> --session <sid> --rounds 3
//   自检（零外网、零实例）：node scripts/probe-history-lag.mjs --self-test
//
// 参数：--url / --port / --device / --session / --rounds / --timeout / --limit /
//       --before-index / --token / --home / --cookie / --ticket / --p95-ms / --max-bytes /
//       --json / --self-test / --help
//
// 退出码：0 全部 PASS 且 p95/maxBytes 达标；1 有轮次 FAIL 或连接/协议错误；
//         2 轮次都 PASS 但 p95 或响应字节超阈值；3 参数/安全守卫拒绝。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';

const DEFAULT_ROUNDS = 3;
const MAX_ROUNDS = 20;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const DEFAULT_TIMEOUT_MS = 10000;
// 与主代码 LagThresholds 同源（LagScorecard.scala）：
const DEFAULT_P95_MS = 2000;
const DEFAULT_MAX_BYTES = 2560 * 1024; // 2.5 MiB（服务端默认钳 2 MiB + 32 KiB）
const BLOCKED_PORTS = new Set(['6138', '6191']);

function usage() {
  console.log(`probe-history-lag.mjs — 卡顿端到端合成探针（getHistory 一页，只读）

用法:
  node scripts/probe-history-lag.mjs --port <port> --home <dir> --session <sid> [options]
  node scripts/probe-history-lag.mjs --url <baseUrl> --session <sid> [options]
  node scripts/probe-history-lag.mjs --self-test

目标/鉴权:
  --url <base>           目标基址（http://127.0.0.1:8097 或 https://link.mystand.space）
  --port <n>             等价 --url http://127.0.0.1:<n>（与 --url 二选一）
  --device <deviceId>    relay 路由的已配对设备 id（作为 /ws?device=... 参数；自检模式可省）
  --token <token>        WS Bearer 凭据（缺省读 NEBFLOW_TOKEN 或 --home/auth.json）
  --home <dir>           隔离实例 home 目录（仅读其中 auth.json 取 token/路径；不写）
  --cookie <cookie>      WS Cookie 头（手机/门户会话腿；与 --ticket 二选一）
  --ticket <ticket>      一次性控制台票：先 GET /?ticket=... 兑换会话 Cookie 再连 WS
  --allow-prod           放行 6138/6191（默认硬拒：探针不默认对生产跑）

探针参数:
  --session <sid>        目标会话 id（必填）
  --rounds <n>           轮次（缺省 ${DEFAULT_ROUNDS}，上限 ${MAX_ROUNDS}）
  --timeout <ms>         单轮超时（缺省 ${DEFAULT_TIMEOUT_MS}）
  --limit <n>            每页条数（缺省 ${DEFAULT_LIMIT}，上限 ${MAX_LIMIT}；只取一页）
  --before-index <n>     可选：取 beforeIndex 之前的一页（默认尾页）
  --p95-ms <ms>          p95 达标线（缺省 ${DEFAULT_P95_MS}）
  --max-bytes <n>        单页响应字节上限（缺省 ${DEFAULT_MAX_BYTES}）
  --json                 输出汇总 JSON（仍打印每轮行）
  --self-test            进程内假 WS 服务器自检（零外网/零实例）
  --help                 本帮助

退出码: 0=PASS 达标; 1=有 FAIL/连接错误; 2=轮次 PASS 但 p95/字节超阈; 3=参数/安全拒绝`);
}

function parseArgs(argv) {
  const opts = {
    url: '',
    port: '',
    device: '',
    session: '',
    rounds: DEFAULT_ROUNDS,
    timeout: DEFAULT_TIMEOUT_MS,
    limit: DEFAULT_LIMIT,
    beforeIndex: null,
    token: '',
    home: '',
    cookie: '',
    ticket: '',
    p95Ms: DEFAULT_P95_MS,
    maxBytes: DEFAULT_MAX_BYTES,
    json: false,
    selfTest: false,
    allowProd: false,
    help: false,
  };
  const takesValue = new Map(Object.entries({
    '--url': 'url', '--port': 'port', '--device': 'device', '--session': 'session',
    '--rounds': 'rounds', '--timeout': 'timeout', '--limit': 'limit',
    '--before-index': 'beforeIndex', '--token': 'token', '--home': 'home',
    '--cookie': 'cookie', '--ticket': 'ticket', '--p95-ms': 'p95Ms', '--max-bytes': 'maxBytes',
  }));
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { opts.help = true; continue; }
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--self-test') { opts.selfTest = true; continue; }
    if (a === '--allow-prod') { opts.allowProd = true; continue; }
    const key = takesValue.get(a);
    if (!key) throw new Error(`unknown argument: ${a}`);
    const v = argv[++i];
    if (v === undefined) throw new Error(`missing value for ${a}`);
    if (['rounds', 'timeout', 'limit', 'beforeIndex', 'p95Ms', 'maxBytes'].includes(key)) {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error(`${a} must be a number`);
      opts[key] = key === 'timeout' ? Math.max(1, Math.round(n)) : Math.round(n);
    } else {
      opts[key] = String(v);
    }
  }
  return opts;
}

export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function resolveTarget(opts) {
  let base = opts.url;
  if (!base && opts.port) base = `http://127.0.0.1:${opts.port}`;
  if (!base) throw new Error('must pass --url or --port');
  let parsed;
  try { parsed = new URL(base); } catch { throw new Error(`invalid --url: ${base}`); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('--url must be http(s)');
  if (!opts.allowProd && BLOCKED_PORTS.has(parsed.port)) {
    throw new Error(`refusing production port ${parsed.port} (pass --allow-prod explicitly if intended)`);
  }
  return base.replace(/\/+$/, '');
}

function resolveToken(opts) {
  if (opts.token) return opts.token.trim();
  if (process.env.NEBFLOW_TOKEN) return process.env.NEBFLOW_TOKEN.trim();
  if (opts.home) {
    try {
      const raw = JSON.parse(readFileSync(join(opts.home, 'auth.json'), 'utf8'));
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
    } catch { /* fall through */ }
  }
  return '';
}

function buildWsUrl(base, device) {
  const u = new URL(base);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/ws';
  u.search = '';
  if (device) u.searchParams.set('device', device);
  return u.toString();
}

async function redeemTicket(base, ticket, device) {
  const u = new URL(base + '/');
  u.searchParams.set('ticket', ticket);
  if (device) u.searchParams.set('device', device);
  const resp = await fetch(u, { redirect: 'manual' });
  const setCookies = typeof resp.headers.getSetCookie === 'function'
    ? resp.headers.getSetCookie()
    : [resp.headers.get('set-cookie') || ''];
  const pair = setCookies
    .map((s) => (s || '').split(';')[0].trim())
    .filter((s) => s.includes('='))
    .join('; ');
  if (!pair) throw new Error(`ticket redemption returned no session cookie (status ${resp.status})`);
  return { cookie: pair, status: resp.status };
}

function openSocket(url, { token, cookie }) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    else if (token) headers.Authorization = `Bearer ${token}`;
    const ws = new WebSocket(url, { headers, handshakeTimeout: 8000 });
    let settled = false;
    const onErr = (e) => {
      if (settled) return;
      settled = true;
      reject(new Error(`WS connect failed: ${e.message || e.type || 'error'}`));
    };
    ws.once('open', () => {
      if (settled) return;
      settled = true;
      resolve(ws);
    });
    ws.once('error', onErr);
    ws.once('unexpected-response', (_req, res) => onErr(new Error(`handshake HTTP ${res.statusCode}`)));
  });
}

/** 单轮：新连接 → 发一页 getHistory → 等回包 → 关闭。返回读数（不抛）。 */
async function probeRound({ base, device, token, cookie, session, limit, beforeIndex, timeoutMs, round }) {
  const requestId = `lag-probe-${Date.now()}-${round}`;
  const started = Date.now();
  let ws = null;
  let bytes = 0;
  let type = '';
  let status = '';
  let messages = 0;
  let ms = 0;
  let error = '';
  let pass = false;
  try {
    ws = await openSocket(buildWsUrl(base, device), { token, cookie });
    const connectMs = Date.now() - started;
    const payload = { type: 'getHistory', sessionId: session, limit, requestId };
    if (beforeIndex !== null && beforeIndex >= 0) payload.beforeIndex = beforeIndex;
    const sendAt = Date.now();
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
      const finish = (msg, raw) => { clearTimeout(timer); resolve({ msg, raw }); };
      ws.on('message', (data) => {
        const raw = data.toString();
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        const ridMatch = msg.requestId === requestId;
        const isHistory = msg.type === 'historyPage' || msg.type === 'historyPageError';
        const isError = msg.type === 'error';
        // requestId 回显优先；老服务端无回显时按 sessionId 命中 historyPage/historyPageError
        if ((isHistory && ridMatch) || (isHistory && !msg.requestId && msg.sessionId === session) || (isError && !msg.sessionId)) {
          finish(msg, raw);
        }
      });
      ws.on('close', (code) => { clearTimeout(timer); reject(new Error(`socket closed before reply (code ${code})`)); });
      ws.on('error', (e) => { clearTimeout(timer); reject(new Error(`socket error: ${e.message}`)); });
      ws.send(JSON.stringify(payload));
    });
    ms = Date.now() - sendAt;
    bytes = Buffer.byteLength(reply.raw, 'utf8');
    type = String(reply.msg.type || '');
    status = String(reply.msg.status || '');
    if (Array.isArray(reply.msg.messages)) messages = reply.msg.messages.length;
    if (type === 'historyPage' && (status === 'ok' || status === '')) pass = true;
    else if (type === 'historyPageError') error = `errorCode=${reply.msg.errorCode || '?'}`;
    else if (type === 'error') error = `error=${reply.msg.message || '?'}`;
    else error = `unexpected reply type=${type}`;
    return { round, pass, ms, connectMs, bytes, messages, type, status, error, requestId };
  } catch (e) {
    ms = Date.now() - started;
    return { round, pass: false, ms, connectMs: -1, bytes, messages, type, status, error: e.message || String(e), requestId };
  } finally {
    if (ws) { try { ws.close(); } catch { /* ignore */ } }
  }
}

function fmtRound(r) {
  const base = `${r.pass ? 'PASS' : 'FAIL'} round=${r.round} ms=${r.ms} connectMs=${r.connectMs} bytes=${r.bytes} messages=${r.messages} type=${r.type || '-'} status=${r.status || '-'}`;
  return r.error ? `${base} error=${r.error}` : base;
}

async function runProbe(opts, target) {
  const token = resolveToken(opts);
  let cookie = opts.cookie;
  if (!cookie && opts.ticket) {
    const redeemed = await redeemTicket(target, opts.ticket, opts.device);
    cookie = redeemed.cookie;
  }
  if (!token && !cookie) {
    throw new Error('no credential: pass --token/--home (Bearer) or --cookie/--ticket (cookie)');
  }
  const rounds = [];
  for (let i = 1; i <= opts.rounds; i++) {
    const r = await probeRound({
      base: target,
      device: opts.device,
      token,
      cookie,
      session: opts.session,
      limit: opts.limit,
      beforeIndex: opts.beforeIndex,
      timeoutMs: opts.timeout,
      round: i,
    });
    rounds.push(r);
    console.log(fmtRound(r));
  }
  const okRounds = rounds.filter((r) => r.pass);
  const latencies = rounds.map((r) => r.ms);
  const p50 = percentile(latencies, 0.50);
  const p95 = percentile(latencies, 0.95);
  const maxBytes = Math.max(0, ...rounds.map((r) => r.bytes));
  const allPass = rounds.every((r) => r.pass);
  const withinBudget = p95 <= opts.p95Ms && maxBytes <= opts.maxBytes;
  const summary = {
    target,
    device: opts.device || undefined,
    session: opts.session,
    rounds: rounds.length,
    passed: okRounds.length,
    failed: rounds.length - okRounds.length,
    p50Ms: p50,
    p95Ms: p95,
    maxBytes,
    p95BudgetMs: opts.p95Ms,
    maxBytesBudget: opts.maxBytes,
    verdict: allPass && withinBudget ? 'PASS' : 'FAIL',
  };
  console.log(
    `SUMMARY verdict=${summary.verdict} rounds=${summary.rounds} passed=${summary.passed} failed=${summary.failed} ` +
    `p50=${p50}ms p95=${p95}ms<=${opts.p95Ms}ms maxBytes=${maxBytes}<=${opts.maxBytes}`
  );
  if (opts.json) console.log(JSON.stringify(summary));
  if (!allPass) return 1;
  if (!withinBudget) return 2;
  return 0;
}

async function selfTest() {
  // 进程内假 WS 服务器：只实现 getHistory → historyPage（小页），零外网、零数据根访问。
  let gets = 0;
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => wss.once('listening', resolve));
  const port = wss.address().port;
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type !== 'getHistory') return;
      gets++;
      const body = JSON.stringify({
        type: 'historyPage',
        status: 'ok',
        sessionId: msg.sessionId,
        requestId: msg.requestId,
        messages: [{ type: 'user', text: 'self-test page' }],
        total: 1,
        offset: 0,
        hasMore: false,
      });
      ws.send(body);
    });
  });
  try {
    const opts = parseArgs([
      '--port', String(port), '--session', 'self-test-session',
      '--token', 'self-test-only', '--rounds', '3', '--timeout', '3000',
    ]);
    const target = resolveTarget(opts);
    console.log(`SELF-TEST fake relay/gateway on 127.0.0.1:${port} (in-process, isolated)`);
    const rc = await runProbe(opts, target);
    // 百分位纯函数自检（nearest-rank）
    const p50 = percentile([10, 20, 30, 40, 50], 0.50);
    const p95 = percentile([10, 20, 30, 40, 50], 0.95);
    const pOk = p50 === 30 && p95 === 50;
    console.log(`SELF-TEST percentile p50=${p50} p95=${p95} ${pOk ? 'PASS' : 'FAIL'}`);
    console.log(`SELF-TEST requests=${gets} exit=${rc} ${rc === 0 && gets === 3 && pOk ? 'PASS' : 'FAIL'}`);
    return rc === 0 && gets === 3 && pOk ? 0 : 1;
  } finally {
    await new Promise((resolve) => wss.close(resolve));
  }
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(`REFUSED ${e.message}`);
    process.exit(3);
  }
  if (opts.help) { usage(); process.exit(0); }
  if (opts.selfTest) { process.exit(await selfTest()); }
  // 参数校验 + 安全守卫
  if (!opts.session) { console.error('REFUSED --session is required'); process.exit(3); }
  if (opts.rounds < 1 || opts.rounds > MAX_ROUNDS) {
    console.error(`REFUSED --rounds must be 1..${MAX_ROUNDS}`); process.exit(3);
  }
  if (opts.limit < 1 || opts.limit > MAX_LIMIT) {
    console.error(`REFUSED --limit must be 1..${MAX_LIMIT} (single page only)`); process.exit(3);
  }
  let target;
  try { target = resolveTarget(opts); } catch (e) {
    console.error(`REFUSED ${e.message}`);
    process.exit(3);
  }
  try {
    process.exit(await runProbe(opts, target));
  } catch (e) {
    console.error(`FAIL ${e.message || e}`);
    process.exit(1);
  }
}

main();
