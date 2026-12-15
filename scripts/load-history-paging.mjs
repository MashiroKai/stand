#!/usr/bin/env node
// load-history-paging.mjs — 卡顿防回归 E 面：隔离实例上的「并发打开大会话 + 翻页」压测脚本。
//
// 用途：
//   - 对**隔离实例**（临时 home、非生产端口）起 N 个并发 WS 客户端，每个客户端：
//     打开目标会话取尾页（getHistory 一页）→ 按返回 offset 连续向前翻 --pages 页
//     （携带 expectedTrimVersion，验证并发/翻页下不出现 cursor_stale）；
//   - 统计吞吐（req/s）、延迟 p50/p95/p99、错误率与错误码分布、响应字节；
//   - 只读：只发 getHistory，不创建/修改任何会话或数据，不写磁盘。
//
// 边界（硬纪律）：
//   - **只对隔离实例跑**：目标主机必须是 loopback（127.0.0.1 / localhost / ::1），
//     端口 6138 / 6191（生产网关/中继）**无条件硬拒**（无放行开关）；
//   - 不读写 D:\stand-data；凭证只走 --token / --home/auth.json / --cookie / --ticket；
//   - **只做脚本，不接 CI**（不进 node --test / 不进构建门；由人手动对隔离实例跑）。
//
// 用法：
//   node scripts/load-history-paging.mjs --help
//   node scripts/load-history-paging.mjs --port 8097 --home /tmp/nb-iso \
//     --session <sid> --clients 4 --pages 4 --limit 50
//   node scripts/load-history-paging.mjs --self-test   # 进程内假 WS 服务器自检（零实例）
//
// 参数：--url / --port / --home / --session / --clients / --pages / --limit /
//       --timeout / --token / --cookie / --ticket / --json / --self-test / --help
//
// 退出码：0 全部请求成功；1 有请求失败/连接错误；2 参数或安全守卫拒绝。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';

const DEFAULT_CLIENTS = 4;
const MAX_CLIENTS = 32;
const DEFAULT_PAGES = 4;
const MAX_PAGES = 200;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const DEFAULT_TIMEOUT_MS = 15000;
const BLOCKED_PORTS = new Set(['6138', '6191']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function usage() {
  console.log(`load-history-paging.mjs — 隔离实例并发打开大会话翻页压测（只读，不接 CI）

用法:
  node scripts/load-history-paging.mjs --port <port> --session <sid> [options]
  node scripts/load-history-paging.mjs --self-test

目标/鉴权（仅 loopback 隔离实例；6138/6191 无条件拒绝）:
  --url <base>          目标基址（http://127.0.0.1:<port>，仅 loopback）
  --port <n>            等价 --url http://127.0.0.1:<n>
  --session <sid>       目标大会话 id（必填）
  --token <token>       WS Bearer 凭据（缺省读 NEBFLOW_TOKEN 或 --home/auth.json）
  --home <dir>          隔离实例 home 目录（只读 auth.json 取 token）
  --cookie <cookie>     WS Cookie 头（与 --ticket 二选一）
  --ticket <ticket>     一次性控制台票：先 GET /?ticket=... 兑换会话 Cookie

压测参数:
  --clients <n>         并发客户端数（缺省 ${DEFAULT_CLIENTS}，上限 ${MAX_CLIENTS}）
  --pages <n>           每客户端 getHistory 请求数（含首屏尾页；缺省 ${DEFAULT_PAGES}，上限 ${MAX_PAGES}）
  --limit <n>           每页条数（缺省 ${DEFAULT_LIMIT}，上限 ${MAX_LIMIT}）
  --timeout <ms>        单请求超时（缺省 ${DEFAULT_TIMEOUT_MS}）
  --json                输出汇总 JSON（仍打印每客户端行）
  --self-test           进程内假 WS 服务器自检（零外网/零实例）
  --help                本帮助

退出码: 0=全部成功; 1=有请求失败/连接错误; 2=参数或安全拒绝`);
}

function parseArgs(argv) {
  const opts = {
    url: '',
    port: '',
    home: '',
    session: '',
    clients: DEFAULT_CLIENTS,
    pages: DEFAULT_PAGES,
    limit: DEFAULT_LIMIT,
    timeout: DEFAULT_TIMEOUT_MS,
    token: '',
    cookie: '',
    ticket: '',
    json: false,
    selfTest: false,
    help: false,
  };
  const takesValue = new Map(Object.entries({
    '--url': 'url', '--port': 'port', '--home': 'home', '--session': 'session',
    '--clients': 'clients', '--pages': 'pages', '--limit': 'limit', '--timeout': 'timeout',
    '--token': 'token', '--cookie': 'cookie', '--ticket': 'ticket',
  }));
  const numeric = new Set(['clients', 'pages', 'limit', 'timeout']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { opts.help = true; continue; }
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--self-test') { opts.selfTest = true; continue; }
    const key = takesValue.get(a);
    if (!key) throw new Error(`unknown argument: ${a}`);
    const v = argv[++i];
    if (v === undefined) throw new Error(`missing value for ${a}`);
    if (numeric.has(key)) {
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
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`refusing non-loopback host ${parsed.hostname} (isolated instance only)`);
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  if (BLOCKED_PORTS.has(port)) {
    throw new Error(`refusing production port ${port} (isolated instance only; no override)`);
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

/** 在一条已连上的 WS 上发一次 getHistory 并等回包。返回读数（不抛）。 */
function requestPage(ws, { base, device, token, cookie, session, limit, beforeIndex, expectedTrimVersion, timeoutMs, requestId }) {
  const payload = { type: 'getHistory', sessionId: session, limit, requestId };
  if (beforeIndex !== null && beforeIndex !== undefined) payload.beforeIndex = beforeIndex;
  if (expectedTrimVersion !== null && expectedTrimVersion !== undefined) {
    payload.expectedTrimVersion = expectedTrimVersion;
  }
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (out) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.removeListener('message', onMessage);
      ws.removeListener('close', onClose);
      ws.removeListener('error', onError);
      resolve(out);
    };
    const onMessage = (data) => {
      const raw = data.toString();
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      const isHistory = msg.type === 'historyPage' || msg.type === 'historyPageError';
      const isError = msg.type === 'error';
      if ((isHistory && msg.requestId === requestId) ||
          (isHistory && !msg.requestId && msg.sessionId === session) ||
          (isError && !msg.sessionId)) {
        const ms = Date.now() - started;
        const bytes = Buffer.byteLength(raw, 'utf8');
        if (msg.type === 'historyPage' && (msg.status === 'ok' || msg.status === '')) {
          finish({
            ok: true, ms, bytes, errorCode: '',
            offset: typeof msg.offset === 'number' ? msg.offset : null,
            hasMore: msg.hasMore === true,
            trimVersion: typeof msg.trimVersion === 'number' ? msg.trimVersion : null,
            messages: Array.isArray(msg.messages) ? msg.messages.length : 0,
          });
        } else {
          const code = msg.type === 'historyPageError'
            ? `historyPageError:${msg.errorCode || 'unknown'}`
            : `error:${String(msg.message || 'unknown').slice(0, 60)}`;
          finish({ ok: false, ms, bytes, errorCode: code, offset: null, hasMore: false, trimVersion: null, messages: 0 });
        }
      }
    };
    const onClose = (code) => {
      finish({ ok: false, ms: Date.now() - started, bytes: 0, errorCode: `ws-closed:${code}`, offset: null, hasMore: false, trimVersion: null, messages: 0 });
    };
    const onError = (e) => {
      finish({ ok: false, ms: Date.now() - started, bytes: 0, errorCode: `ws-error:${(e && e.message) || 'error'}`, offset: null, hasMore: false, trimVersion: null, messages: 0 });
    };
    const timer = setTimeout(() => {
      finish({ ok: false, ms: Date.now() - started, bytes: 0, errorCode: 'timeout', offset: null, hasMore: false, trimVersion: null, messages: 0 });
    }, timeoutMs);
    ws.on('message', onMessage);
    ws.once('close', onClose);
    ws.once('error', onError);
    ws.send(JSON.stringify(payload));
  });
}

/** 单个客户端：打开 WS → 尾页 → 按 offset 连续翻页（带 expectedTrimVersion）→ 关闭。 */
async function runClient(clientId, ctx) {
  const { target, device, token, cookie, session, pages, limit, timeoutMs } = ctx;
  const results = [];
  let ws = null;
  const connectStart = Date.now();
  try {
    ws = await openSocket(buildWsUrl(target, device), { token, cookie });
  } catch (e) {
    for (let p = 0; p < pages; p++) {
      results.push({
        ok: false, ms: Date.now() - connectStart, bytes: 0,
        errorCode: `connect:${(e && e.message) || 'failed'}`.slice(0, 80),
        offset: null, hasMore: false, trimVersion: null, messages: 0,
      });
    }
    return { clientId, results };
  }
  let beforeIndex = null;
  let trimVersion = null;
  for (let p = 0; p < pages; p++) {
    const requestId = `load-${Date.now()}-c${clientId}-p${p}`;
    const r = await requestPage(ws, {
      base: target, device, token, cookie, session, limit,
      beforeIndex, expectedTrimVersion: beforeIndex === null ? null : trimVersion,
      timeoutMs, requestId,
    });
    results.push(r);
    if (!r.ok) break;
    if (r.trimVersion !== null) trimVersion = r.trimVersion;
    if (!r.hasMore || r.offset === null || r.offset <= 0) break;
    beforeIndex = r.offset;
  }
  try { ws.close(); } catch { /* ignore */ }
  return { clientId, results };
}

function summarize(target, opts, perClient, wallMs) {
  const all = perClient.flatMap((c) => c.results);
  const ok = all.filter((r) => r.ok);
  const failed = all.filter((r) => !r.ok);
  const latencies = all.map((r) => r.ms);
  const bytes = all.map((r) => r.bytes);
  const errorCounts = {};
  for (const r of failed) errorCounts[r.errorCode] = (errorCounts[r.errorCode] || 0) + 1;
  const throughput = wallMs > 0 ? (all.length * 1000) / wallMs : 0;
  return {
    target,
    session: opts.session,
    clients: opts.clients,
    requestedPagesPerClient: opts.pages,
    requests: all.length,
    ok: ok.length,
    failed: failed.length,
    errorRate: all.length ? failed.length / all.length : 0,
    throughputReqPerSec: Number(throughput.toFixed(2)),
    wallMs,
    p50Ms: percentile(latencies, 0.50),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    maxMs: latencies.length ? Math.max(...latencies) : 0,
    p95Bytes: percentile(bytes, 0.95),
    maxBytes: bytes.length ? Math.max(...bytes) : 0,
    errorCodes: errorCounts,
  };
}

function fmtErrorCodes(map) {
  const entries = Object.entries(map);
  return entries.length ? entries.map(([k, v]) => `${k}:${v}`).join(',') : '-';
}

async function runLoad(opts, target) {
  const token = resolveToken(opts);
  let cookie = opts.cookie;
  if (!cookie && opts.ticket) {
    const redeemed = await redeemTicket(target, opts.ticket, '');
    cookie = redeemed.cookie;
  }
  if (!token && !cookie) {
    throw new Error('no credential: pass --token/--home (Bearer) or --cookie/--ticket (cookie)');
  }
  const ctx = {
    target,
    device: '',
    token,
    cookie,
    session: opts.session,
    pages: opts.pages,
    limit: opts.limit,
    timeoutMs: opts.timeout,
  };
  const started = Date.now();
  const perClient = await Promise.all(
    Array.from({ length: opts.clients }, (_, i) => runClient(i + 1, ctx))
  );
  const wallMs = Math.max(1, Date.now() - started);
  for (const c of perClient) {
    const ok = c.results.filter((r) => r.ok).length;
    const fail = c.results.length - ok;
    const ms = c.results.reduce((a, r) => a + r.ms, 0);
    const lastCode = c.results.filter((r) => !r.ok).map((r) => r.errorCode)[0] || '-';
    console.log(`CLIENT ${c.clientId} requests=${c.results.length} ok=${ok} failed=${fail} sumMs=${ms} lastError=${lastCode}`);
  }
  const summary = summarize(target, opts, perClient, wallMs);
  console.log(
    `SUMMARY clients=${summary.clients} requests=${summary.requests} ok=${summary.ok} failed=${summary.failed} ` +
    `errorRate=${(summary.errorRate * 100).toFixed(1)}% throughput=${summary.throughputReqPerSec}req/s ` +
    `p50=${summary.p50Ms}ms p95=${summary.p95Ms}ms p99=${summary.p99Ms}ms max=${summary.maxMs}ms ` +
    `p95Bytes=${summary.p95Bytes} maxBytes=${summary.maxBytes} errors=${fmtErrorCodes(summary.errorCodes)}`
  );
  if (opts.json) console.log(JSON.stringify(summary));
  return summary.failed === 0 ? 0 : 1;
}

async function selfTest() {
  // 进程内假 WS 服务器：模拟 1600 条会话的分页（尾页 offset=1550，向前每页 -50）。
  // 零外网、零数据根访问；校验并发翻页请求数、未触发 cursor_stale、指标计算正确。
  const total = 1600;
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
      const limit = Math.min(Math.max(Number(msg.limit) || 50, 1), 500);
      const before = typeof msg.beforeIndex === 'number' ? msg.beforeIndex : null;
      const offset = before === null ? Math.max(0, total - limit) : Math.max(0, before - limit);
      const trimVersion = 0;
      const stale = typeof msg.expectedTrimVersion === 'number' && msg.expectedTrimVersion !== trimVersion;
      const body = stale
        ? { type: 'historyPageError', errorCode: 'cursor_stale', sessionId: msg.sessionId, requestId: msg.requestId }
        : {
            type: 'historyPage', status: 'ok', sessionId: msg.sessionId, requestId: msg.requestId,
            messages: Array.from({ length: Math.min(limit, total) }, (_, i) => ({ type: 'user', text: `m${i}` })),
            total, offset, hasMore: offset > 0, trimVersion,
          };
      ws.send(JSON.stringify(body));
    });
  });
  try {
    const opts = parseArgs([
      '--port', String(port), '--session', 'self-test-session', '--token', 'self-test-only',
      '--clients', '3', '--pages', '4', '--limit', '50', '--timeout', '3000',
    ]);
    const target = resolveTarget(opts);
    console.log(`SELF-TEST fake gateway on 127.0.0.1:${port} (in-process, isolated)`);
    const rc = await runLoad(opts, target);
    const expectedGets = opts.clients * opts.pages;
    const p50 = percentile([10, 20, 30, 40, 50], 0.50);
    const p95 = percentile([10, 20, 30, 40, 50], 0.95);
    const p99 = percentile([10, 20, 30, 40, 50], 0.99);
    const pOk = p50 === 30 && p95 === 50 && p99 === 50;
    // 生产端口硬拒自检
    let blocked = false;
    try { parseArgs(['--port', '6138', '--session', 'x']); resolveTarget(parseArgs(['--port', '6138', '--session', 'x'])); }
    catch { blocked = true; }
    console.log(`SELF-TEST percentile p50=${p50} p95=${p95} p99=${p99} ${pOk ? 'PASS' : 'FAIL'}`);
    console.log(`SELF-TEST requests=${gets} expected=${expectedGets} prodGuard=${blocked ? 'PASS' : 'FAIL'} exit=${rc}`);
    const ok = rc === 0 && gets === expectedGets && pOk && blocked;
    console.log(`SELF-TEST ${ok ? 'PASS' : 'FAIL'}`);
    return ok ? 0 : 1;
  } finally {
    await new Promise((resolve) => wss.close(resolve));
  }
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(`REFUSED ${e.message}`);
    process.exit(2);
  }
  if (opts.help) { usage(); process.exit(0); }
  if (opts.selfTest) { process.exit(await selfTest()); }
  if (!opts.session) { console.error('REFUSED --session is required'); process.exit(2); }
  if (opts.clients < 1 || opts.clients > MAX_CLIENTS) {
    console.error(`REFUSED --clients must be 1..${MAX_CLIENTS}`); process.exit(2);
  }
  if (opts.pages < 1 || opts.pages > MAX_PAGES) {
    console.error(`REFUSED --pages must be 1..${MAX_PAGES}`); process.exit(2);
  }
  if (opts.limit < 1 || opts.limit > MAX_LIMIT) {
    console.error(`REFUSED --limit must be 1..${MAX_LIMIT}`); process.exit(2);
  }
  let target;
  try { target = resolveTarget(opts); } catch (e) {
    console.error(`REFUSED ${e.message}`);
    process.exit(2);
  }
  try {
    process.exit(await runLoad(opts, target));
  } catch (e) {
    console.error(`FAIL ${e.message || e}`);
    process.exit(1);
  }
}

main();
