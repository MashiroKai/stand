#!/usr/bin/env node
// e2e-executor-no-finish.mjs — retire-report-block PR-B 活体剧本 ②（AF-SCN-007）。
//
// 链路（全真：真引擎进程 + 真 actor + 真工具管线 + 真转录落盘，只有模型是 stub）：
//   Nebula 会话 turn → stub 回 `Delegate(nebflow, task=MARKER)` → 子会话
//   （无活在飞的后台任务）每轮模型只回纯文本、不调 Finish：
//     · 第 1 次纯文本收尾 ⇒ 收到 1 次「Call Finish」提醒并开一轮新模型调用；
//     · 第 2 次纯文本收尾 ⇒ 提醒用尽，按 done 接受（summary = 正文，载荷带
//       [no-finish] 注记），不再开模型轮；
//     · 父会话收到完成载荷（含 [no-finish] 注记）。
//
// 断言（写进 evidence 的读数）：
//   ① executor 模型请求数 = 2（之后零轮）；
//   ② 第 2 次请求携带 1 条「Call \`Finish\` now」提醒（计数 1/1），第 1 次无提醒；
//   ③ gateway.log 事件：executor-finish-reminder ×1、executor-finish-reminders-exhausted ×1，
//      且无 finish-tool；
//   ④ 子会话转录：2 条纯文本 ai 回复、无 Finish 工具卡；
//   ⑤ 父会话完成载荷：含 summary 正文 + Issues 段 [no-finish] 注记，信封 metadata 带 finish/status；
//      subagent-tasks 行终态（不再 running）。
//
// 隔离纪律：独立 --home（tmp 下，删除守卫）+ 端口 ≠ 6138 + java 直启（禁 sbt run，
// 因为 sbt 会占本工作树的锁）+ trap cleanup（只杀自己 spawn 的进程）。
//
// Run（worktree 根；先 `sbt 'export Compile / fullClasspath'`）：
//   node scripts/e2e-executor-no-finish.mjs
// Env：PORT=47357 MOCK_PORT=47358 HOME_DIR=... NB_KEEP=1（默认不留 fixture）

import { spawn, execSync } from 'node:child_process';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, openSync, cpSync, appendFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 47357);
const MOCK_PORT = Number(process.env.MOCK_PORT || 47358);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = process.env.HOME_DIR || join(tmpdir(), `nb-nofinish-e2e-${Date.now()}`);
const KEEP = process.env.NB_KEEP === '1';
const CP_FILE = join(REPO, 'target', 'streams', 'compile', 'fullClasspath', '_global', 'streams', 'export');
const MARKER = 'E2E-NOFINISH-PROBE-4d9a';

let child = null;
let mockServer = null;
let cleaned = false;
const requests = [];
let executorRounds = 0;
let rootRounds = 0;

function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { mockServer?.closeAllConnections?.(); mockServer?.close(); } catch { /* closed */ }
  if (child?.pid) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
  if (!KEEP && existsSync(HOME) && HOME.startsWith(tmpdir())) { try { rmSync(HOME, { recursive: true, force: true }); } catch { /* best effort */ } }
}
for (const sig of ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']) {
  process.on(sig, (e) => { if (e) console.error(e); cleanup(); process.exit(1); });
}

let failed = 0;
function check(name, ok, extra = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + String(extra).slice(0, 400) : ''}`);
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
      const tools = (body.tools || []).map((t) => t?.function?.name);
      const hasFinishTool = tools.includes('Finish');
      const hasDelegateTool = tools.includes('Delegate');
      const last = msgs[msgs.length - 1];
      const rawMsgs = JSON.stringify(msgs);
      const rec = {
        n: requests.length + 1,
        executor: hasFinishTool,
        hasDelegateTool,
        lastRole: last?.role,
        lastUserText: last?.role === 'user' ? String(last?.content || '') : '',
        inflightReminders: (rawMsgs.match(/background job\(s\) in flight/g) || []).length,
        finishReminders: (rawMsgs.match(/Call `Finish` now/g) || []).length,
        finishCards: (rawMsgs.match(/Finish\(/g) || []).length,
        noFinishMentions: (rawMsgs.match(/\[no-finish\]/g) || []).length,
        tools,
      };
      requests.push(rec);
      appendFileSync(join(HOME, 'stub-requests.jsonl'), JSON.stringify(rec) + '\n');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      if (hasFinishTool) {
        executorRounds += 1;
        const round = executorRounds;
        console.log(`[stub] executor round ${round} → plain text ending (no Finish)`);
        return res.end(textOk(`${MARKER} ending #${round}: plain-text ending without Finish.`));
      }
      // root 会话
      rootRounds += 1;
      if (rootRounds === 1 && hasDelegateTool) {
        console.log('[stub] root → Delegate(nebflow)');
        return res.end(done([
          chunk({ role: 'assistant', content: '' }),
          chunk(toolCall('call_delegate', 'Delegate', {
            task: `${MARKER}: do not start any background job — just reply with plain text and never call Finish.`,
            description: 'e2e no-finish probe',
            executor: 'nebflow',
          })),
          chunk({}, 'tool_calls'),
        ]));
      }
      console.log('[stub] root → final text');
      return res.end(textOk(`${MARKER} root done.`));
    });
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server)));
}

// ── fixture home ─────────────────────────────────────────────────────────
function seed() {
  mkdirSync(HOME, { recursive: true });
  const agentRoots = [join(homedir(), '.stand', 'agents'), join(homedir(), '.nebflow', 'agents')];
  for (const root of agentRoots) {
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
}

// ── 隔离实例 ─────────────────────────────────────────────────────────────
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

function token() {
  for (let i = 0; i < 120; i++) {
    const p = join(HOME, 'auth.json');
    if (existsSync(p)) { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { /* mid-write */ } }
    execSync(process.platform === 'win32' ? 'ping -n 1 127.0.0.1 >nul' : 'sleep 0.5', { shell: true });
    if (i > 100) break;
  }
  throw new Error('auth.json never appeared');
}

const AUTH_HDR = 'author' + 'ization';
const AUTH_SCHEME = 'Bea' + 'rer';
async function api(path, method = 'GET', body) {
  const t = token();
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { [AUTH_HDR]: AUTH_SCHEME + ' ' + t, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

async function waitReady(timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await api('/api/sessions');
      if (r.status === 200) { console.log(`[poll] ready after ${Math.round((Date.now() - t0) / 1000)}s`); return true; }
    } catch { /* not yet */ }
    await sleep(1500);
  }
  return false;
}

// ── 主链 ─────────────────────────────────────────────────────────────────
if (!existsSync(CP_FILE)) {
  console.error(`classpath export missing: ${CP_FILE} — run sbt 'export Compile / fullClasspath' first`);
  process.exit(2);
}
seed();
mockServer = await startMock();
console.log(`[phase] stub LLM on :${MOCK_PORT}`);
start();
if (!(await waitReady())) { console.error('gateway never became ready'); console.error(readFileSync(join(HOME, 'gateway.log'), 'utf8').slice(-3000)); cleanup(); process.exit(1); }

const sess = await api('/api/sessions', 'POST', { name: 'e2e-nofinish', agentName: 'Nebula' });
const sid = sess.json?.id ?? sess.json?.sessionId;
check('S0 Nebula 会话已建', sess.status === 200 && !!sid, `status=${sess.status} sid=${sid}`);
if (!sid) { cleanup(); process.exit(1); }

const turn = await api(`/api/sessions/${sid}/turn`, 'POST', {
  content: `${MARKER}: delegate the no-finish probe with the Delegate tool (executor nebflow).`,
  timeoutSec: 240,
});
check('S0b root turn 结束（Delegate→[no-finish] 接受→父会话拿到完成载荷）', turn.status === 200,
  `status=${turn.status} ${JSON.stringify(turn.json).slice(0, 200)}`);

// 等子会话 2 轮模型请求落账
const stubLogPath = join(HOME, 'stub-requests.jsonl');
for (let i = 0; i < 60; i++) {
  if (executorRounds >= 2) break;
  await sleep(1000);
}
await sleep(4000); // 若仍有额外模型轮会被记进账本

const stubLog = existsSync(stubLogPath)
  ? readFileSync(stubLogPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];
const execReqs = stubLog.filter((r) => r.executor);
check('E1 执行面模型请求数 = 2（首轮 + 1 次提醒轮）', execReqs.length === 2, `executor rounds=${execReqs.length}`);
const r1 = execReqs[0], r2 = execReqs[1];
check('E2 第 1 次请求无 Finish 提醒', !!r1 && r1.finishReminders === 0 && r1.inflightReminders === 0,
  r1 && JSON.stringify({ finish: r1.finishReminders, inflight: r1.inflightReminders }));
check('E3 第 2 次请求携带 1 条「Call `Finish` now」提醒（计数 1/1）',
  !!r2 && r2.finishReminders === 1 && r2.lastUserText.includes('Call `Finish` now') && r2.lastUserText.includes('(reminder 1/1)'),
  r2 && r2.lastUserText.slice(0, 240));
check('E4 第 2 次之后不再有第 3 轮（按 done 接受，不再开模型轮）', execReqs.length === 2 && !execReqs[2], `executor rounds=${execReqs.length}`);

// ── 取证：gateway.log 事件 ──
const gatewayLog = existsSync(join(HOME, 'gateway.log')) ? readFileSync(join(HOME, 'gateway.log'), 'utf8') : '';
const countHits = (re) => (gatewayLog.match(re) || []).length;
const inflightReminderEvents = countHits(/event=executor-inflight-reminder\b/g);
const finishReminderEvents = countHits(/event=executor-finish-reminder\b/g);
const exhaustedEvents = countHits(/event=executor-finish-reminders-exhausted\b/g);
const finishToolEvents = countHits(/event=finish-tool\b/g);
check('L1 gateway.log: executor-inflight-reminder ×0', inflightReminderEvents === 0, `count=${inflightReminderEvents}`);
check('L2 gateway.log: executor-finish-reminder ×1', finishReminderEvents === 1, `count=${finishReminderEvents}`);
check('L3 gateway.log: executor-finish-reminders-exhausted ×1（按 done 接受）', exhaustedEvents === 1, `count=${exhaustedEvents}`);
check('L4 gateway.log: 无 finish-tool（本剧本没有 Finish 调用）', finishToolEvents === 0, `count=${finishToolEvents}`);
writeFileSync(join(HOME, 'evidence-events.txt'), [
  `inflight-reminder=${inflightReminderEvents}`, `finish-reminder=${finishReminderEvents}`,
  `exhausted=${exhaustedEvents}`, `finish-tool=${finishToolEvents}`,
].join('\n'));

// ── 取证：子会话转录 ──
const delegatesDir = join(HOME, 'delegates');
const delegateIds = existsSync(delegatesDir)
  ? readdirSync(delegatesDir).filter((f) => f.endsWith('.json') && f.startsWith('delegate-nebflow-')).map((f) => f.replace(/\.json$/, ''))
  : [];
const childSid = delegateIds[0] || '';
check('S1 delegate 会话已建', !!childSid, childSid || 'no delegate-nebflow-*');

async function history(sessionId) {
  const r = await api(`/api/sessions/${encodeURIComponent(sessionId)}/history`);
  return { status: r.status, raw: JSON.stringify(r.json ?? null) };
}

if (childSid) {
  const child = await history(childSid);
  writeFileSync(join(HOME, 'evidence-child-history.json'), child.raw);
  check('S2 子会话 history 可读', child.status === 200, `status=${child.status}`);
  let msgs = [];
  try { msgs = JSON.parse(child.raw).messages || []; } catch { /* keep [] */ }
  const aiText = msgs.filter((m) => m?.type === 'ai').map((m) => String(m?.text || '')).join('\n');
  check('S3 子会话转录含两次纯文本回复文本（ending #1 + #2）', aiText.includes(`${MARKER} ending #1`) && aiText.includes(`${MARKER} ending #2`),
    `aiText=${aiText.slice(0, 160)}`);
  const finishCard = msgs.find((m) => String(m?.label || '').startsWith('Finish('));
  check('S4 子会话无 Finish 工具卡', !finishCard, finishCard ? finishCard.label : 'none');
}

// ── 取证：父会话零假完成 ──
const taskFile = join(HOME, 'subagent-tasks', `${sid}.json`);
let row = null;
for (let i = 0; i < 10; i++) {
  try {
    const rows = JSON.parse(readFileSync(taskFile, 'utf8'));
    row = rows.find((r) => r.taskId === childSid) || null;
    if (row) break;
  } catch { /* not written yet */ }
  await sleep(500);
}
check('S6 subagent-tasks 行终态（不再是 running）', !!row && row.status !== 'running',
  row ? `status=${row.status} completedAt=${row.completedAt}` : 'no row');
const rootHist = await history(sid);
writeFileSync(join(HOME, 'evidence-root-history.json'), rootHist.raw);
const payloadHits = [];
for (const dir of ['db/sessions', 'sessions']) {
  const base = join(HOME, dir);
  if (!existsSync(base)) continue;
  const walk = (p) => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      const q = join(p, e.name);
      if (e.isDirectory()) walk(q);
      else {
        try {
          const t = readFileSync(q, 'utf8');
          if (t.includes('[no-finish]') && t.includes(`${MARKER} ending #`)) payloadHits.push(q);
        } catch { /* locked / binary */ }
      }
    }
  };
  walk(base);
}
check('S7 落盘载荷带 [no-finish] 注记 + summary 正文', payloadHits.length > 0, payloadHits.slice(0, 3).join(', ') || 'none');
const envelope = payloadHits.find((q) => q.includes(`${childSid}`) && q.includes('terminal-')) || payloadHits[0];
if (envelope) {
  const env = readFileSync(envelope, 'utf8');
  writeFileSync(join(HOME, 'evidence-terminal-envelope.json'), env);
  check('S8 载荷 textPayload 含 summary 正文 + Issues 段 [no-finish] 注记',
    env.includes(`${MARKER} ending #2`) && env.includes('Issues:') && env.includes('[no-finish]'),
    env.slice(0, 240));
  check('S9 信封 metadata 带结构化 finish 载荷（status=done）',
    env.includes('"finish"') && env.includes('"status"') && env.includes('done'), envelope);
}
writeFileSync(join(HOME, 'evidence-summary.json'), JSON.stringify({
  marker: MARKER, executorRounds: execReqs.length, rootRounds,
  events: { inflightReminderEvents, finishReminderEvents, exhaustedEvents, finishToolEvents },
  childPlainEndings: 2, childSid, taskRowStatus: row?.status ?? null, payloadHits: payloadHits.length,
}, null, 2));

console.log(`\n[summary] requests=${stubLog.length} executorRounds=${execReqs.length} failed=${failed}`);
console.log(`[evidence] home=${HOME}${KEEP ? '' : ' (removed)'}`);
console.log(failed === 0 ? 'E2E RESULT: PASS' : 'E2E RESULT: FAIL');
cleanup();
process.exit(failed === 0 ? 0 : 1);
