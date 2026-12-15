#!/usr/bin/env node
// e2e-park-window.mjs — 边界让出（park）窗口的真端到端（graceful-restart-resume 实现批 B2）。
//
// 链路（全真：真引擎进程 + 真 actor + 真工具管线 + 真转录落盘，只有模型是 stub）：
//   ① PARKER 会话：stub 回 `Bash sleep 0.4`（该平台 Bash 启动开销约 0.8s），工具在跑时我们
//      发起重启 ⇒ 工具批在 3s 窗口内收尾，执行器在**工具批边界**看到 park 信号并停住
//      ⇒ 回执 receipts.parked 列名；
//   ② STUCK 会话：stub 对它的**首个请求**就挂住不回（单次长 LLM 调用）⇒ 窗口到期仍未到
//      边界 ⇒ receipt.unparked 列名，重启照走（B 分支）；
//   ③ 本实例是 classpath 直启（无 jar）⇒ 后继 spawn 必失败 ⇒ 走既有中止腿；中止腿必须
//      **把已 park 的会话放回去继续**（零停机的成交面，见 GRR-6b）——本脚本以 stub 请求
//      账本证明 PARKER 在 abort 之后又拿到了一轮模型请求（携带那条工具结果）。
//
// 读数：`receipt`（parked / unparked / parkWindowMs / phase / ok）与「发起 → 回执」的
// 每次墙钟耗时（park 段；bind 段给不出的原因见交付说明）。
//
// 隔离纪律：独立 --home（tmp 下，删除守卫）+ 端口 ≠ 6138 + java 直启 + cleanup 只杀
// 自己 spawn 的那个 pid。参考 `scripts/e2e-finish-terminal.mjs`（PR-A 分支，只读）。
//
// Run（worktree 根；先 `sbt 'export Compile / fullClasspath'`）：
//   node scripts/e2e-park-window.mjs
// Env：PORT=47901 MOCK_PORT=47902 HOME_DIR=... NB_KEEP=1

import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, openSync, cpSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 47901);
const MOCK_PORT = Number(process.env.MOCK_PORT || 47902);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = process.env.HOME_DIR || join(tmpdir(), `nb-park-e2e-${Date.now()}`);
const KEEP = process.env.NB_KEEP === '1';
const CP_FILE = join(REPO, 'target', 'streams', 'compile', 'fullClasspath', '_global', 'streams', 'export');
const PARKER = 'E2E-PARKER-91f2';
const STUCK = 'E2E-STUCK-91f2';

let child = null;
let mockServer = null;
let cleaned = false;
const requests = [];
const hangs = [];
let failed = 0;

function check(name, ok, extra = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + String(extra).slice(0, 400) : ''}`);
}

function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { mockServer?.closeAllConnections?.(); mockServer?.close(); } catch { /* closed */ }
  if (child?.pid) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
  if (!KEEP && existsSync(HOME) && HOME.startsWith(tmpdir())) {
    try { require('node:fs').rmSync(HOME, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
for (const sig of ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']) {
  process.on(sig, (e) => { if (e) console.error(e); cleanup(); process.exit(1); });
}

// ── stub LLM（OpenAI 兼容流式）────────────────────────────────────────────
function chunk(delta, finish) {
  return 'data: ' + JSON.stringify({
    id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-1',
    choices: [{ index: 0, delta, finish_reason: finish ?? null }],
  }) + '\n\n';
}
const done = (events) => [...events, 'data: [DONE]\n\n'].join('');
const textOk = (t) => done([chunk({ role: 'assistant', content: '' }), chunk({ content: t }), chunk({}, 'stop')]);
const toolCall = (id, name, args) => ({
  tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});
const toolRound = (id, name, args) => done([
  chunk({ role: 'assistant', content: '' }), chunk(toolCall(id, name, args)), chunk({}, 'tool_calls'),
]);

function startMock() {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !(req.url === '/v1/chat/completions' || req.url === '/chat/completions')) {
      return res.writeHead(404).end();
    }
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* tolerate */ }
      const msgs = body.messages || [];
      const flat = JSON.stringify(msgs);
      const last = msgs[msgs.length - 1];
      const carriesToolResult = last?.role === 'tool' || flat.includes('"tool_result"');
      const who = flat.includes(PARKER) ? 'parker' : flat.includes(STUCK) ? 'stuck' : 'other';
      const n = requests.length + 1;
      requests.push({ n, who, carriesToolResult, tools: (body.tools || []).map((t) => t?.function?.name) });
      appendFileSync(join(HOME, 'stub-requests.jsonl'), JSON.stringify(requests[requests.length - 1]) + '\n');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      if (who === 'parker') {
        if (carriesToolResult) return res.end(textOk(`${PARKER} the sleep finished; park probe done.`));
        console.log('[stub] parker → Bash sleep 0.4');
        return res.end(toolRound('call_park_sleep', 'Bash', { command: 'sleep 0.4; echo park-probe-done' }));
      }
      if (who === 'stuck') {
        // 单次长 LLM 调用（首个请求就挂住）：窗口内永远到不了下一个工具边界（= unparked）。
        console.log('[stub] stuck → hanging (no response; park window must expire)');
        hangs.push({ who, n, at: Date.now() });
        return; // 故意不回
      }
      return res.end(textOk('no-op'));
    });
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server)));
}

// ── fixture home ──────────────────────────────────────────────────────────
function seed() {
  mkdirSync(HOME, { recursive: true });
  for (const root of [join(homedir(), '.stand', 'agents'), join(homedir(), '.nebflow', 'agents')]) {
    if (!existsSync(root)) continue;
    for (const a of ['Nebula', 'nebflow', 'general']) {
      const src = join(root, a);
      if (existsSync(src) && !existsSync(join(HOME, 'agents', a))) cpSync(src, join(HOME, 'agents', a), { recursive: true });
    }
    break;
  }
  const cfg = JSON.stringify({
    llm: {
      providers: {
        mock: {
          baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1/`,
          apiKey: '<redacted>',
          protocol: 'openai',
          models: [{ id: 'mock-1', maxTokens: 8192, contextWindow: 200000 }],
        },
      },
      fallback: { preferred: 'mock/mock-1', fallbacks: [] },
    },
    fleet: { enforceExplicitDevice: false },
    plugins: { failOpenOnAllocationError: true, trust: {} },
  }, null, 2);
  writeFileSync(join(HOME, 'nebflow.json'), cfg);
  writeFileSync(join(HOME, 'stand.json'), cfg);
}

function start() {
  const cp = readFileSync(CP_FILE, 'utf8').trim();
  const log = join(HOME, 'gateway.log');
  const out = openSync(log, 'a');
  child = spawn('java', ['-Xmx1g', '-cp', cp, 'nebflow.Main', '--home', HOME, '--port', String(PORT), '--no-browser', '--foreground', 'start'], {
    cwd: REPO, detached: false, stdio: ['ignore', out, out],
    env: { ...process.env, GATEWAY_PORT: String(PORT), NEBFLOW_GATEWAY_PORT: String(PORT) },
  });
  console.log(`[phase] gateway pid=${child.pid} home=${HOME} port=${PORT} log=${log}`);
}

async function token() {
  for (let i = 0; i < 600; i++) {
    const p = join(HOME, 'auth.json');
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        return typeof raw === 'string' ? { token: raw } : raw;
      } catch { /* mid-write */ }
    }
    await sleep(500);
  }
  throw new Error('auth.json never appeared');
}

async function api(path, method = 'GET', body, timeoutMs = 30000) {
  const t = await token();
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${t.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

async function waitReady(timeoutMs = 600000) {
  const t0 = Date.now();
  let n = 0;
  while (Date.now() - t0 < timeoutMs) {
    n++;
    try {
      const r = await api('/api/sessions');
      if (r.status === 200) { console.log(`[poll] ready after ${Math.round((Date.now() - t0) / 1000)}s`); return true; }
      if (n % 8 === 0) console.log(`[poll] #${n} ${Math.round((Date.now() - t0) / 1000)}s status=${r.status} ${JSON.stringify(r.json).slice(0, 160)}`);
    } catch (e) {
      if (n % 8 === 0) console.log(`[poll] #${n} ${Math.round((Date.now() - t0) / 1000)}s error ${String(e).slice(0, 160)}`);
    }
    await sleep(3000);
  }
  return false;
}

const logTail = (n = 6000) => {
  try { return readFileSync(join(HOME, 'gateway.log'), 'utf8').slice(-n); } catch { return ''; }
};
const logHas = (needle) => logTail(200000).includes(needle);

async function waitFor(desc, ms, cond) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await cond()) return true;
    await sleep(300);
  }
  console.log(`[timeout] ${desc}`);
  return false;
}

// ── 主链 ──────────────────────────────────────────────────────────────────
if (!existsSync(CP_FILE)) {
  console.error(`classpath export missing: ${CP_FILE} — run sbt 'export Compile / fullClasspath' first`);
  process.exit(2);
}
seed();
mockServer = await startMock();
console.log(`[phase] stub LLM on :${MOCK_PORT}`);
start();
if (!(await waitReady())) {
  console.error('gateway never became ready');
  console.error(logTail(4000));
  cleanup();
  process.exit(1);
}

async function newSession(name) {
  const r = await api('/api/sessions', 'POST', { name, agentName: 'Nebula' });
  return r.json?.id ?? r.json?.sessionId ?? null;
}

const parkerSid = await newSession('e2e-parker');
const stuckSid = await newSession('e2e-stuck');
check('S0 两个 Nebula 会话已建', !!parkerSid && !!stuckSid, `${parkerSid} / ${stuckSid}`);
if (!parkerSid || !stuckSid) { cleanup(); process.exit(1); }

// 两条 turn 都异步发起（HTTP 调用不 await 完成——turn 会跑几十秒）
const parkerTurn = api(`/api/sessions/${encodeURIComponent(parkerSid)}/turn`, 'POST',
  { content: `${PARKER}: run the sleep probe.`, timeoutSec: 240 }).catch((e) => ({ error: String(e) }));
const stuckTurn = api(`/api/sessions/${encodeURIComponent(stuckSid)}/turn`, 'POST',
  { content: `${STUCK}: run the echo probe.`, timeoutSec: 240 }).catch((e) => ({ error: String(e) }));
await sleep(500); // PARKER 的 Bash(sleep 0.4; 启动开销约 0.8s) 正在跑 ⇒ 窗口覆盖它的工具批边界

const latencies = [];
async function restart(tag) {
  const t0 = Date.now();
  const r = await api('/api/command', 'POST', { type: 'restart', confirm: true }, 60000);
  const ms = Date.now() - t0;
  latencies.push(ms);
  const j = r.json || {};
  check(`S-${tag} restartResult ok`, j.ok === true, `status=${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  return { ms, j };
}

const first = await restart('1');
check('S1 回执带实际生效的 park 窗口（默认 3000）', first.j.parkWindowMs === 3000, String(first.j.parkWindowMs));
check('S2 回执相位 = switching（窗口结束时切换链已启动）', first.j.phase === 'switching', String(first.j.phase));
check('S3 receipt.parked 含 PARKER（工具批边界让出）', Array.isArray(first.j.parked) && first.j.parked.includes(parkerSid),
  JSON.stringify(first.j.parked));
check('S4 receipt.unparked 含 STUCK（窗口到期仍未到边界）', Array.isArray(first.j.unparked) && first.j.unparked.includes(stuckSid),
  JSON.stringify(first.j.unparked));
check('S5 parked ∪ unparked 无漏无重', Array.isArray(first.j.parked) && Array.isArray(first.j.unparked) &&
  new Set([...first.j.parked, ...first.j.unparked]).size === first.j.parked.length + first.j.unparked.length,
  `${first.j.parked?.length}+${first.j.unparked?.length}`);
check('S6 引擎日志记了 park 窗口收尾读数', logHas('park window closed after'), 'see gateway.log');

// 中止腿（classpath 实例 spawn 不出后继）：旧实例继续服务 + 已 park 的会话被放回去继续
const aborted = await waitFor('restart aborted', 60000, async () => logHas('RESTART ABORTED'));
check('S7 后继 spawn 失败走既有中止腿（旧实例继续服务）', aborted, logHas('RESTART ABORTED'));
const serving = await api('/api/sessions');
check('S8 中止后网关仍在服务（零停机）', serving.status === 200, `status=${serving.status}`);
const parkerResumed = await waitFor('parker resumed after abort', 60000, async () =>
  requests.some((r) => r.who === 'parker' && r.carriesToolResult));
check('S9 已 park 的 PARKER 在中止后被放回去继续（携带工具结果的下一轮模型请求）', parkerResumed,
  JSON.stringify(requests.filter((r) => r.who === 'parker')));
check('S10 STUCK 从未到边界的证据：stub 挂住账本非空', hangs.length >= 1, JSON.stringify(hangs));

// 再跑两次以给 park 段一个样本（STUCK 仍挂着 ⇒ 每次都是 unparked 分支）
await restart('2');
await restart('3');
const sorted = [...latencies].sort((a, b) => a - b);
console.log(`[reading] park 段（发起 → 回执）n=${sorted.length} min=${sorted[0]}ms median=${sorted[Math.floor(sorted.length / 2)]}ms max=${sorted[sorted.length - 1]}ms`);

const parkerTurnResult = await Promise.race([parkerTurn, sleep(5000).then(() => ({ pending: true }))]);
console.log(`[reading] parker turn: ${JSON.stringify(parkerTurnResult).slice(0, 200)}`);
console.log(`[summary] failed=${failed}`);
cleanup();
process.exit(failed === 0 ? 0 : 1);
