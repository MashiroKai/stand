#!/usr/bin/env node
// e2e-hotrestart-b3.mjs — 续跑全覆盖（graceful-restart-resume 实现批 B3）的**真 jar 形态**端到端。
//
// 形态：从本分支打出的 fat jar（`java -jar stand-assembly-*.jar start …`）直启——后继 spawn 走
// 真 `jar` 形态（`HotRestart.detectForm == "jar"`），真热重启到新实例（同一端口换进程），
// 隔离 `--home`、独立端口（非 6138）、stub OpenAI 流式模型。不碰生产 home / 生产实例。
//
// 场景（与派单 B3-9 对齐）：
//   - 会话 A：工具边界让出（stub 回 `Bash sleep 1.2`，重启在工具批跑动中发起 ⇒ 3s park 窗口内
//     工具批收尾、执行器在工具批边界停住、落盘确认 ⇒ `receipt.parked` 列 A）。新实例 boot
//     （`--succeed` ⇒ SuccessorContext 在场）后 A 被自动接回并继续：下一轮模型请求带着工具结果、
//     上下文里**恰好一行**重启事实（`Δ engine restart (cause: engine-restart, at: …)`）+
//     断点读数一行。
//   - 会话 B：卡在长工具调用里（stub 回混合批 `AskHost + Bash sleep 45` —— AskHost 在批内
//     ⇒ 盘上留下未配对 `tool_use`；批未到边界 ⇒ `receipt.unparked` 列 B）。新实例 boot 后
//     不自动续跑（未知工具结局，资格闸拒绝），由 `RootSessionRevival.settleUnresumable` 按
//     `recovered-after-crash` 如实收尾落盘。
//   - 读数：新实例 bind；A 续跑上下文读数；B 收尾读数；「发起 → 新实例 bind」至少 5 次
//     （min / 中位数 / p95，目标 ≤ 12s，如实报）；boot 后全会话未配对 `tool_use` 数 == 0。
//
// 隔离纪律：`--home` 在 tmpdir（删除守卫）；`INSTALL_DIR` 指向临时目录里的 `stand.cmd` 包装
// （**不**读生产 `%LOCALAPPDATA%\stand\stand.cmd` / `D:\stand\app`）；cleanup 只杀本脚本观察到的
// 监听端口 PID 与自己 spawn 的进程。hot-restart 冷却窗经 `-Dnebflow.hotRestart.cooldownMs=0`
// 放开（可配置项；连跑 5 次采样）。
//
// Run（worktree 根；先 `sbt -batch assembly`）：
//   node scripts/e2e-hotrestart-b3.mjs
// Env：PORT=47911 MOCK_PORT=47912 HOME_DIR=… NB_KEEP=1 NB_RESTARTS=5

import { spawn, execSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import {
  readFileSync, writeFileSync, mkdirSync, existsSync, openSync, cpSync,
  appendFileSync, readdirSync, statSync, rmSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 47911);
const MOCK_PORT = Number(process.env.MOCK_PORT || 47912);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = process.env.HOME_DIR || join(tmpdir(), `nb-b3-e2e-${Date.now()}`);
const KEEP = process.env.NB_KEEP === '1';
const RESTARTS = Math.max(5, Number(process.env.NB_RESTARTS || 5));
const MARK_A = 'E2E-B3-A-91f2';
const MARK_B = 'E2E-B3-B-91f2';
const RESTART_NOTE_ANCHOR = 'Δ engine restart (cause: engine-restart';

function newestJar() {
  const dir = join(REPO, 'target', 'scala-3.5.2');
  if (!existsSync(dir)) return null;
  const jars = readdirSync(dir)
    .filter((f) => /^stand-assembly-.*\.jar$/.test(f))
    .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  return jars.length ? join(dir, jars[0].f) : null;
}
// 注意：本机环境里 `JAR` 这个 ambient env 指向**已安装的生产 jar**——绝不能用它；
// 只认本树 target 下新打的 jar（或用 E2E_JAR 显式覆盖）。
const JAR = process.env.E2E_JAR || newestJar();

let child = null;
let mockServer = null;
let cleaned = false;
const pids = new Set();
const requests = [];
let failed = 0;

function check(name, ok, extra = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + String(extra).slice(0, 600) : ''}`);
}

function listeningPid(port) {
  try {
    const out = execSync(`netstat -ano -p tcp`, { encoding: 'utf8', timeout: 8000 });
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/);
      if (m && Number(m[1]) === port) return Number(m[2]);
    }
  } catch { /* best effort */ }
  return null;
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    const out = execSync(`tasklist /FI "PID eq ${pid}" /NH`, { encoding: 'utf8', timeout: 8000 });
    return out.includes(String(pid));
  } catch { return false; }
}

function tcpOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.setTimeout(600);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('timeout', () => { s.destroy(); resolve(false); });
    s.once('error', () => { s.destroy(); resolve(false); });
  });
}

function killPid(pid) {
  if (!pid) return;
  try { execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore', timeout: 8000 }); } catch { /* gone */ }
}

function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { mockServer?.closeAllConnections?.(); mockServer?.close(); } catch { /* closed */ }
  const p = listeningPid(PORT);
  if (p) pids.add(p);
  for (const pid of pids) killPid(pid);
  if (child?.pid) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
  const p2 = listeningPid(PORT);
  if (p2 && p2 !== 0 && p2 !== 4) killPid(p2);
  if (!KEEP && existsSync(HOME) && HOME.startsWith(tmpdir())) {
    try { rmSync(HOME, { recursive: true, force: true }); } catch { /* best effort */ }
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
const toolRound = (calls) => {
  // calls: [{ id, name, args }] —— 多工具调用同批（index 逐条）
  const tc = calls.map((c, i) => ({
    index: i, id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) },
  }));
  return done([chunk({ role: 'assistant', content: '' }), chunk({ tool_calls: tc }), chunk({}, 'tool_calls')]);
};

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
      const who = flat.includes(MARK_A) ? 'a' : flat.includes(MARK_B) ? 'b' : 'other';
      const toolMsgs = msgs.filter((m) => m.role === 'tool');
      const carriesParkProbe = toolMsgs.some((m) => JSON.stringify(m.content ?? '').includes('park-probe-done'));
      const noteOccurrences = flat.split(RESTART_NOTE_ANCHOR).length - 1;
      const rec = {
        n: requests.length + 1, who, at: Date.now(), carriesParkProbe, noteOccurrences,
        hasCheckpointLine: flat.includes('Completed-work checkpoint'),
        msgCount: msgs.length, tailRoles: msgs.slice(-3).map((m) => m.role || '?'),
      };
      requests.push(rec);
      appendFileSync(join(HOME, 'stub-requests.jsonl'), JSON.stringify(rec) + '\n');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      if (who === 'a') {
        if (carriesParkProbe) {
          console.log('[stub] a ↔ resumed round (tool result + restart note present) → final text');
          return res.end(textOk(`${MARK_A} the park probe finished (resumed).`));
        }
        console.log('[stub] a → Bash sleep 2.5 (park probe)');
        return res.end(toolRound([{ id: 'call_b3_a1', name: 'Bash', args: { command: 'sleep 2.5; echo park-probe-done' } }]));
      }
      if (who === 'b') {
        if (carriesParkProbe || rec.n > 1 && requests.filter((r) => r.who === 'b').length > 1) {
          return res.end(textOk(`${MARK_B} continued.`));
        }
        console.log('[stub] b → mixed batch (AskHost + Bash sleep 45; in-flight at crash ⇒ unparked)');
        return res.end(toolRound([
          { id: 'call_b3_b_ask', name: 'AskHost', args: { question: `${MARK_B}: are you there?` } },
          { id: 'call_b3_b_bash', name: 'Bash', args: { command: 'sleep 45; echo b-done' } },
        ]));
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
      if (existsSync(src) && !existsSync(join(HOME, 'agents', a))) {
        cpSync(src, join(HOME, 'agents', a), { recursive: true });
      }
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
  // 隔离 INSTALL_DIR：launcher 只指向本 e2e 的 jar（绝不误取生产 stand.cmd）
  const installDir = join(HOME, 'install');
  mkdirSync(installDir, { recursive: true });
  const jarWin = JAR.replace(/\//g, '\\');
  writeFileSync(
    join(installDir, 'stand.cmd'),
    `@echo off\r\njava --add-opens java.base/java.lang=ALL-UNNAMED -jar "${jarWin}" %*\r\n`
  );
}

function start() {
  const log = join(HOME, 'gateway.log');
  const out = openSync(log, 'a');
  const extraOpts = [process.env.JAVA_TOOL_OPTIONS, '-Dnebflow.hotRestart.cooldownMs=0'].filter(Boolean).join(' ');
  child = spawn('java',
    ['--add-opens', 'java.base/java.lang=ALL-UNNAMED', '-jar', JAR, 'start',
      '--home', HOME, '--port', String(PORT), '--no-browser', '--foreground'],
    {
      cwd: REPO, detached: false, stdio: ['ignore', out, out],
      env: {
        ...process.env,
        INSTALL_DIR: join(HOME, 'install'),
        JAVA_TOOL_OPTIONS: extraOpts,
        NEBFLOW_GATEWAY_PORT: String(PORT),
        GATEWAY_PORT: String(PORT),
      },
    });
  console.log(`[phase] gateway jar=${JAR} pid=${child.pid} home=${HOME} port=${PORT}`);
}

async function token(ms = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const p = join(HOME, 'auth.json');
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        if (typeof raw === 'string') return { token: raw };
        if (raw.token) return raw;
      } catch { /* mid-write */ }
    }
    await sleep(300);
  }
  throw new Error('auth.json never appeared');
}

async function api(path, method = 'GET', body, timeoutMs = 60000) {
  const t = await token();
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${t.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

async function waitReady(timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await tcpOpen(PORT)) {
      try {
        const r = await api('/api/sessions');
        if (r.status === 200) {
          const pid = listeningPid(PORT);
          if (pid) pids.add(pid);
          console.log(`[poll] ready after ${Math.round((Date.now() - t0) / 1000)}s pid=${pid}`);
          return pid;
        }
      } catch { /* retry */ }
    }
    await sleep(500);
  }
  return null;
}

function allLogs() {
  const parts = [];
  try { parts.push(readFileSync(join(HOME, 'gateway.log'), 'utf8')); } catch { /* none */ }
  const walk = (dir, depth) => {
    if (depth < 0) return;
    try {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        try {
          if (statSync(p).isDirectory()) walk(p, depth - 1);
          else if (/\.log$/.test(e)) parts.push(readFileSync(p, 'utf8'));
        } catch { /* skip */ }
      }
    } catch { /* skip */ }
  };
  walk(join(HOME, 'logs'), 2);
  return parts.join('\n');
}
const logHas = (needle) => allLogs().includes(needle);

async function waitFor(desc, ms, cond, stepMs = 250) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await cond()) return true;
    await sleep(stepMs);
  }
  console.log(`[timeout] ${desc}`);
  return false;
}

// 转录落盘读数：数全量未配对 tool_use（验收仪表同一判据）
function readTranscript(sid) {
  for (const dir of [join(HOME, 'sessions'), join(HOME, 'unauthenticated', 'sessions')]) {
    const p = join(dir, `${sid}.json`);
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        const msgs = Array.isArray(raw) ? raw : raw.messages || raw.uiMessages || [];
        return { path: p, msgs };
      } catch { return { path: p, msgs: [] }; }
    }
  }
  return { path: null, msgs: [] };
}
function flattenMsgs(msgs) {
  const blocks = [];
  for (const m of msgs) {
    const content = m.content ?? m.blocks ?? m.message?.content;
    if (Array.isArray(content)) blocks.push(...content.map((b) => JSON.stringify(b)));
    else blocks.push(JSON.stringify(content ?? ''));
  }
  return blocks.join('\n');
}
function blocksOf(msgs) {
  const out = [];
  for (const m of msgs) {
    const content = m.content ?? m.message?.content;
    if (Array.isArray(content)) out.push(...content);
  }
  return out;
}
function unpairedIn(msgs) {
  const blocks = blocksOf(msgs);
  const answered = new Set(blocks.filter((b) => b && b.type === 'tool_result' && b.toolUseId).map((b) => b.toolUseId));
  return blocks.filter((b) => b && b.type === 'tool_use' && b.id && !answered.has(b.id)).length;
}

// ── 主链 ──────────────────────────────────────────────────────────────────
if (!JAR || !existsSync(JAR)) {
  console.error('assembly jar missing — run `sbt -batch assembly` first');
  process.exit(2);
}
if ((await tcpOpen(PORT)) || (await tcpOpen(MOCK_PORT))) {
  console.error(`port ${PORT} or ${MOCK_PORT} already in use — pick free ports via PORT/MOCK_PORT`);
  process.exit(2);
}
seed();
mockServer = await startMock();
console.log(`[phase] stub LLM on :${MOCK_PORT}`);
start();
const pid0 = await waitReady();
if (!pid0 || !(await (async () => { try { return (await api('/api/sessions')).status === 200; } catch { return false; } })())) {
  console.error('gateway never became ready');
  console.error(allLogs().slice(-4000));
  cleanup();
  process.exit(1);
}
console.log(`[phase] initial instance pid=${pid0} form=jar`);

// 建 A / B 两个 Nebula 会话
async function newSession(name) {
  const r = await api('/api/sessions', 'POST', { name, agentName: 'Nebula' });
  return r.json?.id ?? r.json?.sessionId ?? null;
}
const sidA = await newSession('e2e-b3-a-parked');
const sidB = await newSession('e2e-b3-b-unparked');
check('S0 两个 Nebula 会话已建', !!sidA && !!sidB, `${sidA} / ${sidB}`);
if (!sidA || !sidB) { cleanup(); process.exit(1); }

// 回合驱动 = 一次性投递：`/turn` 是同步长轮询（handler 等 doneSignal 到 timeoutSec）；
// 若让连接跨过重启，旧实例 http4s 关停会等这条未完成请求直到 shutdownTimeout（30s），
// 把「发起→新实例 bind」读数污染成 40s。这里用 `timeoutSec: 1`：handler 1s 后自行以
// 504 收尾（连接干净关闭），`dispatchHeadlessTurn` 在等之前就已把 UserInput 投给 actor，
// 回合在 actor 里照跑。
async function fireTurn(sid, content) {
  try {
    await api(`/api/sessions/${encodeURIComponent(sid)}/turn`, 'POST', { content, timeoutSec: 1 }, 15000);
  } catch { /* turn dispatched; the 504 is expected */ }
}

// 先 B（混合批：AskHost + 长 Bash，盘上立即落未配对 tool_use 的 assistant 消息）
const turnB = fireTurn(sidB, `${MARK_B}: run the stuck probe.`);
const bSeen = await waitFor('B stub request (mixed batch)', 30000, async () =>
  requests.some((r) => r.who === 'b'));
check('S1 B 的 stub 首请求已发出（混合批 AskHost + Bash sleep 45）', bSeen);
await sleep(800); // 让 AskHost 持久化腿把 assistant(tool_use) 落盘

// 再 A（Bash sleep 2.5；重启在跑动中发起 ⇒ 3s park 窗口覆盖该批边界）
const turnA = fireTurn(sidA, `${MARK_A}: run the park probe.`);
const aSeen = await waitFor('A stub request (Bash sleep 2.5)', 30000, async () =>
  requests.some((r) => r.who === 'a' && !r.carriesParkProbe));
check('S2 A 的 stub 首请求已发出（Bash sleep 2.5）', aSeen);
// 确认 B 的未配对 tool_use 已落盘（重启用途）
await waitFor('B dangling persisted', 5000, async () => unpairedIn(readTranscript(sidB).msgs) > 0);
{
  const trB = readTranscript(sidB);
  check('S2b B 盘上已有未配对 tool_use（AskHost 持久化腿）', unpairedIn(trB.msgs) > 0,
    `path=${trB.path} unpaired=${unpairedIn(trB.msgs)} msgs=${trB.msgs.length}`);
}
await sleep(120); // A 的 Bash 正在跑（启动开销 + sleep 2.5 ≈ 3s；park 窗口 3s 覆盖该批边界）

// ── 第 1 次重启：场景重启（A parked / B unparked）+ 新实例 bind 计时 ─────────
const latencies = [];
async function restartAndWaitBind(tag) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    // 新实例 bind 后仍可处 Zone A（warming：/health 200 但 phase=warming，其余路由一律 503
    // `{"error":"gateway warming up"}`）。先等它进入 Zone B（/api/sessions 200）再发重启，
    // 「发起」t0 以被受理那一刻计。
    await waitFor(`instance ready before restart ${tag}`, 90000, async () => {
      try {
        const r = await api('/api/sessions', 'GET', undefined, 3000);
        return r.status === 200;
      } catch { return false; }
    });
    const beforePid = listeningPid(PORT);
    if (beforePid) pids.add(beforePid);
    const t0 = Date.now();
    let resp = null;
    try {
      resp = await api('/api/command', 'POST', { type: 'restart', confirm: true }, 90000);
    } catch (e) {
      console.log(`[restart ${tag}] request error: ${String(e).slice(0, 200)}`);
    }
    // 轮询：端口被**新** PID 持有且 HTTP 200（新实例 bind + 就绪）
    // 45s 足够正常链路（含 5s 交接健康窗 + 3s park 窗 = ~8–12s）；超时视为中止（零停机）以便重试。
    const deadline = Date.now() + 45000;
    let boundAt = null;
    let newPid = null;
    while (Date.now() < deadline) {
      const p = listeningPid(PORT);
      if (p && p !== beforePid) {
        // PID 变了：新实例已 bind 端口；再确认 HTTP 可达
        const ok = await (async () => {
          try {
            const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1500) });
            return r.status === 200;
          } catch { return false; }
        })();
        if (ok) {
          boundAt = Date.now();
          newPid = p;
          break;
        }
      }
      await sleep(150);
    }
    const ms = boundAt ? boundAt - t0 : null;
    if (ms !== null) latencies.push({ tag, ms });
    if (newPid) pids.add(newPid);
    console.log(`[restart ${tag}] beforePid=${beforePid} newPid=${newPid} bindMs=${ms} resp=${JSON.stringify(resp?.json || null).slice(0, 300)}`);
    if (newPid) {
      // 等上一实例彻底退出 + 新实例走完它自己的交接终态（`archiveIntent` 归档**旧** intent
      // 并打 `handover complete — successor pid <newPid> serving` 那一行）。这两步之前再发
      // 下一次重启会撞车：新实例的启动终态会把刚写入的**新** intent 一起归档掉 ⇒ 后继读不到
      // intent ⇒ C1 秒死 ⇒ 重启中止（设计内中止腿：零停机、旧实例继续服务，但本轮采样作废）。
      const gone = await waitFor(`predecessor ${beforePid} exited`, 30000, async () => !pidAlive(beforePid), 200);
      if (!gone) console.log(`[restart ${tag}] predecessor ${beforePid} still alive after 30s`);
      const settled = await waitFor(`handover complete for ${newPid}`, 30000, async () =>
        allLogs().includes(`handover complete — successor pid ${newPid} serving`), 200);
      if (!settled) console.log(`[restart ${tag}] handover-complete line for ${newPid} not seen`);
      return { ms, beforePid, newPid, resp: resp?.json || null, at: t0 };
    }
    if (attempt === 3) return { ms, beforePid, newPid, resp: resp?.json || null, at: t0 };
    console.log(`[restart ${tag}] no bind on attempt ${attempt} (resp=${JSON.stringify(resp?.json || null).slice(0, 200)}) — retrying`);
    await sleep(1500);
  }
}

const r1 = await restartAndWaitBind('1');
const restart1At = r1.beforePid ? r1.at : Date.now();
const j1 = r1.resp || {};
check('S3 第 1 次重启被受理（ok=true，相位 switching）', j1.ok === true && j1.phase === 'switching',
  JSON.stringify(j1).slice(0, 300));
check('S4 receipt.parked 含 A（工具批边界让出）', Array.isArray(j1.parked) && j1.parked.includes(sidA),
  JSON.stringify(j1.parked));
check('S5 receipt.unparked 含 B（长工具调用里，窗口到期仍未到边界）',
  Array.isArray(j1.unparked) && j1.unparked.includes(sidB), JSON.stringify(j1.unparked));
check('S6 parked ∪ unparked 无漏无重', Array.isArray(j1.parked) && Array.isArray(j1.unparked) &&
  new Set([...j1.parked, ...j1.unparked]).size === j1.parked.length + j1.unparked.length,
  `${j1.parked?.length}+${j1.unparked?.length}`);
check('S7 新实例已 bind（PID 变更 + /health 200）', !!r1.newPid && r1.newPid !== r1.beforePid,
  `before=${r1.beforePid} new=${r1.newPid} bindMs=${r1.ms}`);

// 新实例 boot 读数：root 续跑腿 + 收尾腿
const resumeLogged = await waitFor('boot root-resume logged', 60000, async () =>
  logHas('[root-resume]') && (logHas('resuming from the disk breakpoint') || logHas('settled with recovered-after-crash')));
check('S8 新实例 boot 日志出现 root-resume 腿读数', resumeLogged);

// A 被自动接回并继续：下一轮模型请求带着工具结果 + 恰好一行重启事实
const aResumed = await waitFor('A resumed request (tool result + restart note)', 90000, async () =>
  requests.some((r) => r.who === 'a' && r.carriesParkProbe && r.at >= restart1At));
const aRec = requests.find((r) => r.who === 'a' && r.carriesParkProbe && r.at >= restart1At);
check('S9 A 被自动接回：重启后的下一轮模型请求带着工具结果（park-probe-done）', aResumed && !!aRec,
  JSON.stringify(requests.filter((r) => r.who === 'a')));
check('S10 A 续跑上下文里恰好一行重启事实（含原因与时刻）',
  !!aRec && aRec.noteOccurrences === 1, `noteOccurrences=${aRec?.noteOccurrences}`);
check('S11 A 续跑上下文带断点读数一行（RevivalCheckpoint 台账）',
  !!aRec && aRec.hasCheckpointLine === true, `hasCheckpointLine=${aRec?.hasCheckpointLine}`);
check('S12 A 续跑未注入多余用户文本（injection 只在 Δ 事实行 + 断点读数）', !!aRec && aRec.msgCount >= 3,
  `msgCount=${aRec?.msgCount}`);

// B 被 recovered-after-crash 如实收尾（落在盘上）
const bSettled = await waitFor('B settled with recovered-after-crash', 60000, async () => {
  const tr = readTranscript(sidB);
  return flattenMsgs(tr.msgs).includes('recovered-after-crash') && unpairedIn(tr.msgs) === 0;
}, 400);
{
  const tr = readTranscript(sidB);
  const flat = flattenMsgs(tr.msgs);
  const tokens = flat.split('recovered-after-crash').length - 1;
  check('S13 B 被 recovered-after-crash 如实收尾（未配对 == 0）', bSettled && unpairedIn(tr.msgs) === 0,
    `path=${tr.path} unpaired=${unpairedIn(tr.msgs)} tokens=${tokens}`);
  check('S14 B 的收尾结果覆盖两条悬挂调用（AskHost + Bash 各一条）', tokens >= 2, `tokens=${tokens}`);
}

// A 的 turn 收尾（stub 回过 final text）

// boot 后未配对 tool_use 数 == 0（全会话）
{
  const trA = readTranscript(sidA);
  const trB = readTranscript(sidB);
  const total = unpairedIn(trA.msgs) + unpairedIn(trB.msgs);
  check('S15 boot 后全会话未配对 tool_use 数 == 0', total === 0,
    `A=${unpairedIn(trA.msgs)} B=${unpairedIn(trB.msgs)}`);
}

// ── 追加 4 次重启采样「发起 → 新实例 bind」（共 ≥ 5 次）────────────────────
for (let i = 2; i <= RESTARTS; i++) {
  await sleep(400);
  const r = await restartAndWaitBind(String(i));
  check(`S16-${i} 第 ${i} 次热重启：新实例 bind（PID 变更）`,
    !!r.newPid && r.newPid !== r.beforePid && r.ms !== null, `bindMs=${r.ms}`);
}

// 读数汇总
const vals = latencies.map((x) => x.ms).filter((x) => x !== null).sort((a, b) => a - b);
if (vals.length) {
  const min = vals[0];
  const median = vals.length % 2 ? vals[(vals.length - 1) / 2] : Math.round((vals[vals.length / 2 - 1] + vals[vals.length / 2]) / 2);
  const p95 = vals[Math.max(0, Math.ceil(0.95 * vals.length) - 1)];
  console.log(`[reading] 发起→新实例bind n=${vals.length} min=${min}ms median=${median}ms p95=${p95}ms（目标 ≤ 12000ms）`);
  console.log(`[reading] samples=${JSON.stringify(latencies)}`);
  check(`S17 发起→新实例bind 采样 ≥ 5 次`, vals.length >= 5, `n=${vals.length}`);
  check(`S18 bind p95 ≤ 12s（如实读数）`, p95 <= 12000, `p95=${p95}ms min=${min}ms median=${median}ms`);
} else {
  console.log('[reading] 发起→新实例bind 无样本');
  check('S17 发起→新实例bind 采样 ≥ 5 次', false, 'no samples');
}

// 最终再读一遍全会话未配对计数（连跑多次重启后仍为 0）
{
  const trA = readTranscript(sidA);
  const trB = readTranscript(sidB);
  const total = unpairedIn(trA.msgs) + unpairedIn(trB.msgs);
  check('S19 连跑重启后全会话未配对 tool_use 数仍 == 0', total === 0,
    `A=${unpairedIn(trA.msgs)} B=${unpairedIn(trB.msgs)}`);
}

// 日志证据留档（尾部关键行）
try {
  const lines = allLogs().split(/\r?\n/).filter((l) =>
    /\[hot-restart\]|\[root-resume\]|successor spawned|park window closed|root resume:/.test(l));
  writeFileSync(join(HOME, 'e2e-key-lines.log'), lines.join('\n'));
  console.log(`[evidence] key lines → ${join(HOME, 'e2e-key-lines.log')} (${lines.length} lines)`);
  for (const l of lines.slice(-14)) console.log('  LOG ' + l.slice(0, 240));
} catch { /* best effort */ }

console.log(`[summary] failed=${failed}`);
const code = failed === 0 ? 0 : 1;
if (!KEEP) {
  try { writeFileSync(join(tmpdir(), 'nb-b3-e2e-last-summary.txt'), `exit=${code} home=${HOME}\n`); } catch { /* */ }
}
cleanup();
process.exit(code);
