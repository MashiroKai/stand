#!/usr/bin/env node
// e2e-finish-terminal.mjs — retire-report-block PR-A 的真端到端（作者验证项 5）。
//
// 链路（全真：真引擎进程 + 真 actor + 真工具管线 + 真转录落盘，只有模型是 stub）：
//   Nebula 会话 turn → stub 回 `Delegate(nebflow, task=MARKER)` → 子会话首轮
//   → stub 回 `Finish(done, 五字段)` → 引擎收口（**不再调模型**）→ 父会话收到完成通知。
//
// 断言：
//   ① 子会话转录尾部是 `tool_use(Finish)` + `tool_result("accepted")` 成对；
//   ② Finish 之后零模型调用（stub 请求账本：子会话只有 1 次请求；之后没有任何请求
//      携带那条 tool_result）；
//   ③ 父会话拿到完成载荷，且五字段（summary / artifacts / verification / issues /
//      status）都在其中；
//   ④ 引擎**没有**为子会话再开一轮（转录里 Finish 之后没有新 assistant 消息）。
//
// 隔离纪律：独立 --home（tmp 下，删除守卫）+ 端口 ≠ 6138 + java 直启（禁 sbt run，
// 因为 sbt 会占本工作树的锁）+ trap cleanup（只杀自己 spawn 的进程组）。
//
// Run（worktree 根；先 `sbt 'export Compile / fullClasspath'`）：
//   node scripts/e2e-finish-terminal.mjs
// Env：PORT=47353 MOCK_PORT=47354 HOME=... NB_KEEP=1（默认不留 fixture）

import { spawn, execSync } from 'node:child_process';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, openSync, cpSync, appendFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 47353);
const MOCK_PORT = Number(process.env.MOCK_PORT || 47354);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = process.env.HOME_DIR || join(tmpdir(), `nb-finish-e2e-${Date.now()}`);
const KEEP = process.env.NB_KEEP === '1';
const CP_FILE = join(REPO, 'target', 'streams', 'compile', 'fullClasspath', '_global', 'streams', 'export');
const MARKER = 'E2E-FINISH-PROBE-7c1a';
const SUMMARY = `${MARKER} summary: the delegate ran \`date\` and reported its stdout.`;
const ARTIFACT = join(HOME, 'deliverable.txt').replace(/\\/g, '/');
const VERIFICATION = 'stub: one model round, then Finish (no round after)';
const ISSUE = `${MARKER} issue: none`;

let child = null;
let mockServer = null;
let cleaned = false;
const requests = [];
let finishedChild = false;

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
      const reqNo = requests.length + 1;
      requests.push({
        n: reqNo,
        hasFinishTool,
        hasDelegateTool,
        lastRole: last?.role,
        carriesAccepted: JSON.stringify(msgs).includes('"accepted"'),
        tools,
      });
      appendFileSync(join(HOME, 'stub-requests.jsonl'), JSON.stringify(requests[requests.length - 1]) + '\n');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      if (hasFinishTool) {
        // 执行面（delegate / subagent / node）——一轮就 Finish。
        if (finishedChild) {
          // 引擎若在 Finish 之后又调模型，这里如实记账（正是要被证伪的形态）。
          console.log('[stub] !! model round AFTER Finish');
          return res.end(textOk('unexpected extra round'));
        }
        finishedChild = true;
        console.log('[stub] executor face → Finish(done, five fields)');
        return res.end(done([
          chunk({ role: 'assistant', content: '' }),
          chunk(toolCall('call_finish', 'Finish', {
            status: 'done',
            summary: SUMMARY,
            artifacts: [{ path: ARTIFACT, kind: 'report', note: 'the e2e deliverable' }],
            verification: VERIFICATION,
            issues: [ISSUE],
          })),
          chunk({}, 'tool_calls'),
        ]));
      }
      // 父会话（root）：第一次回 Delegate，拿到子会话结果后回文本收尾。
      if (last?.role === 'tool' || JSON.stringify(msgs).includes('Finish(summary')) {
        console.log('[stub] root → final text');
        return res.end(textOk(`${MARKER} done: the delegate called Finish.`));
      }
      if (hasDelegateTool) {
        console.log('[stub] root → Delegate(nebflow)');
        return res.end(done([
          chunk({ role: 'assistant', content: '' }),
          chunk(toolCall('call_delegate', 'Delegate', {
            task: `${MARKER}: run \`date\` with Bash and report its stdout. Then end with Finish.`,
            description: 'e2e finish probe',
            executor: 'nebflow',
          })),
          chunk({}, 'tool_calls'),
        ]));
      }
      return res.end(textOk(`${MARKER} no-op`));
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
          apiKey: 'sk-mock-e2e',
          protocol: 'openai',
          models: [{ id: 'mock-1', maxTokens: 8192, contextWindow: 200000 }],
        },
      },
      fallback: { preferred: 'mock/mock-1', fallbacks: [] },
    },
    fleet: { enforceExplicitDevice: false },
    // 插件分配器在 fixture 里没有可用链 ⇒ 显式 fail-open（生产配置同键为 true，
    // 否则 Delegate 会因为一次分配器 LLM 调用失败而被拒，e2e 变成测分配器）。
    plugins: { failOpenOnAllocationError: true, trust: {} },
  }, null, 2);
  // 品牌 configFileName 双写（旧名 nebflow.json / 现名 stand.json 两种读面都命中）
  writeFileSync(join(HOME, 'nebflow.json'), cfg);
  writeFileSync(join(HOME, 'stand.json'), cfg);
  writeFileSync(join(HOME, 'deliverable.txt'), `${MARKER} deliverable payload\n`);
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

async function api(path, method = 'GET', body) {
  const t = token();
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${t}`, ...(body ? { 'content-type': 'application/json' } : {}) },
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

const sess = await api('/api/sessions', 'POST', { name: 'e2e-finish', agentName: 'Nebula' });
const sid = sess.json?.id ?? sess.json?.sessionId;
check('S0 Nebula 会话已建', sess.status === 200 && !!sid, `status=${sess.status} sid=${sid}`);
if (!sid) { cleanup(); process.exit(1); }

const turn = await api(`/api/sessions/${sid}/turn`, 'POST', {
  content: `${MARKER}: delegate the date probe with the Delegate tool (executor nebflow), then relay its result.`,
  timeoutSec: 240,
});
check('S1 root turn 结束（Delegate→Finish 全链跑完）', turn.status === 200, `status=${turn.status} ${JSON.stringify(turn.json).slice(0, 200)}`);

// ── 取证：转录（history 端点 = 引擎渲染面；磁盘 json 转录已退役）──
// 子会话 id = delegate id。
const delegatesDir = join(HOME, 'delegates');
const delegateIds = existsSync(delegatesDir)
  ? readdirSync(delegatesDir).filter((f) => f.endsWith('.json') && f.startsWith('delegate-nebflow-')).map((f) => f.replace(/\.json$/, ''))
  : [];
const childSid = delegateIds[0] || '';
check('S2 delegate 会话已建', !!childSid, childSid || 'no delegate-nebflow-*');

async function history(sessionId) {
  const r = await api(`/api/sessions/${encodeURIComponent(sessionId)}/history`);
  return { status: r.status, raw: JSON.stringify(r.json ?? null) };
}

if (childSid) {
  const child = await history(childSid);
  writeFileSync(join(HOME, 'evidence-child-history.json'), child.raw);
  check('S3 子会话 history 可读', child.status === 200, `status=${child.status}`);
  // Finish 的转录对在渲染面上就是一张 terminal 工具卡：label=Finish(done) +
  // content="accepted"（= tool_result 的内容），input = 五字段参数（= tool_use 的输入）。
  const card = (() => {
    try { return (JSON.parse(child.raw).messages || []).find((m) => String(m?.label || '').startsWith('Finish(')) || null; }
    catch { return null; }
  })();
  check('S4 转录里有 Finish 工具卡（tool_use 输入 + tool_result 内容成对）', !!card, card ? card.label : 'no Finish card');
  check('S5 tool_result 内容是 "accepted"、非错误', card?.content === 'accepted' && card?.isError === false, String(card?.content));
  let input = {};
  try { input = JSON.parse(card?.input || '{}'); } catch { /* keep {} */ }
  check('S6 五字段齐备（status/summary/artifacts/verification/issues）',
    input.status === 'done' && String(input.summary || '').includes(MARKER) && Array.isArray(input.artifacts) &&
      input.artifacts.length === 1 && typeof input.verification === 'string' && Array.isArray(input.issues) && input.issues.length === 1,
    JSON.stringify(input).slice(0, 240));
}

// ── 取证：模型轮次账本（Finish 之后零轮）──
const stubLog = existsSync(join(HOME, 'stub-requests.jsonl'))
  ? readFileSync(join(HOME, 'stub-requests.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];
const childRounds = stubLog.filter((r) => r.hasFinishTool);
const roundsCarryingAccepted = stubLog.filter((r) => r.carriesAccepted);
check('S7 执行面只跑了一轮模型（Finish 之后零轮）', childRounds.length === 1, `executor rounds=${childRounds.length}`);
check('S8 没有任何模型请求携带那条 accepted tool_result', roundsCarryingAccepted.length === 0, `carrying=${roundsCarryingAccepted.length}`);

// ── 取证：父会话收到的完成载荷（等后台任务收口）──
const taskFile = join(HOME, 'subagent-tasks', `${sid}.json`);
let row = null;
for (let i = 0; i < 40; i++) {
  try {
    const rows = JSON.parse(readFileSync(taskFile, 'utf8'));
    row = rows.find((r) => r.taskId === childSid) || null;
    if (row && row.status !== 'running') break;
  } catch { /* not written yet */ }
  await sleep(1000);
}
check('S9 后台任务收口为终态（不再是 running）', !!row && row.status !== 'running', row ? `status=${row.status} completedAt=${row.completedAt}` : 'no row');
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
          if (t.includes('Artifacts') && t.includes('Verification') && t.includes(MARKER)) payloadHits.push(q);
        } catch { /* locked / binary — not a payload carrier we can read */ }
      }
    }
  };
  walk(base);
}
check('S10 完成载荷（父会话投递面）含 summary/Artifacts/Verification/Issues 四块', payloadHits.length > 0,
  payloadHits.slice(0, 3).join(', '));
const envelope = payloadHits.find((q) => q.includes(`${childSid}`) && q.includes('terminal-')) || payloadHits[0];
if (envelope) {
  const env = readFileSync(envelope, 'utf8');
  writeFileSync(join(HOME, 'evidence-terminal-envelope.json'), env);
  check('S11 载荷 textPayload 形态正确（"<description>": 起头 + 三段可选块）',
    env.includes(`"E2E-FINISH-PROBE-7c1a`) && env.includes('Artifacts:') && env.includes('Verification:') && env.includes('Issues:'),
    env.slice(0, 240));
  check('S12 信封 metadata 带结构化 finish 载荷', env.includes('"finish"') && env.includes('"status"'), envelope);
}

console.log(`\n[summary] requests=${stubLog.length} executorRounds=${childRounds.length} failed=${failed}`);
console.log(`[evidence] home=${HOME}${KEEP ? '' : ' (removed)'}`);
console.log(failed === 0 ? 'E2E RESULT: PASS' : 'E2E RESULT: FAIL');
cleanup();
process.exit(failed === 0 ? 0 : 1);
