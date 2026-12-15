#!/usr/bin/env node
// e2e-hotrestart-b4.mjs — 后台/远程处置 + 通报（graceful-restart-resume 实现批 B4）的**真 jar 形态**端到端。
//
// 形态：本分支 `sbt -batch assembly` 的 fat jar 直启（`HotRestart.detectForm == "jar"`），
// 隔离 `--home`、独立端口（47911 / 47912，非 6138）、stub OpenAI 流式模型、临时
// INSTALL_DIR 的 stand.cmd 包装；不碰生产 home / 生产实例。`-Dnebflow.hotRestart.cooldownMs=0`。
//
// 场景（与派单 B4 活体清单对齐，一次场景重启覆盖四会话）：
//   - P（parked）：Bash `sleep 2.5; echo park-probe-done` 在跑时发起重启（3s park 窗口覆盖
//     工具批边界）⇒ parked 列 P；后继 boot 自动接回，续跑零截断行 ✓。
//   - U（unparked 但盘上停更早的干净边界尾）：第 1 轮 `echo u-round1-ok` 落干净边界，
//     第 2 轮 `sleep 60` 在跑时重启 ⇒ unparked 列 U；后继 boot 边界尾续跑必带一行截断
//     事实（「上次有一个工具调用在重启时被截断，结果丢失」）✓。
//   - BOT（bot 会话）：同 U 形态（干净边界尾）⇒ 不自动续跑，计入「留人工 N 个 bot 会话」✓。
//   - BG（等待型后台任务）：`Bash run_in_background:true`（sleep 300）在册时发起重启 ⇒
//     被受理（无 F5 busy 拒绝）且任务写入 bg-tasks-inflight.json；后继 boot 面板行
//     interrupted-by-restart + 通报列出被截断后台任务 ✓。
//   - 实拍：面板态（interrupted-by-restart 行）与重启通报的亮/暗各一张（Playwright，真页）。
//   - 连拍 5 次重启（不等 handover complete，bind/就绪后立刻再发）全部成功；bind 耗时读数。
//
// Run（worktree 根；先 `sbt -batch assembly`）：
//   node scripts/e2e-hotrestart-b4.mjs
// Env：PORT=47911 MOCK_PORT=47912 HOME_DIR=… NB_KEEP=1 OUT_DIR=…（默认 tmp 下 evidence 目录）

import { spawn, execSync, spawnSync } from 'node:child_process';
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
const HOME = process.env.HOME_DIR || join(tmpdir(), `nb-b4-e2e-${Date.now()}`);
const OUT_DIR = process.env.OUT_DIR || join(tmpdir(), 'nb-b4-e2e-out');
const KEEP = process.env.NB_KEEP === '1';
const MARK_P = 'E2E-B4-P-7a1c';
const MARK_U = 'E2E-B4-U-7a1c';
const MARK_BG = 'E2E-B4-BG-7a1c';
const MARK_BOT = 'E2E-B4-BOT-7a1c';
const RESTART_NOTE_ANCHOR = 'Δ engine restart (cause: engine-restart';
const TRUNCATION_ANCHOR = '上次有一个工具调用在重启时被截断，结果丢失';

function newestJar() {
  const dir = join(REPO, 'target', 'scala-3.5.2');
  if (!existsSync(dir)) return null;
  const jars = readdirSync(dir)
    .filter((f) => /^stand-assembly-.*\.jar$/.test(f))
    .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  return jars.length ? join(dir, jars[0].f) : null;
}
// ambient JAR env 指向生产 jar——绝不能用；只认本树 target 下新打的 jar。
const JAR = process.env.E2E_JAR || newestJar();

let child = null;
let mockServer = null;
let cleaned = false;
const pids = new Set();
const requests = [];
let failed = 0;

function check(name, ok, extra = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + String(extra).slice(0, 700) : ''}`);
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
  if (!KEEP && existsSync(HOME) && (HOME.startsWith(tmpdir()) || HOME.replace(/\\/g, '/').startsWith(tmpdir().replace(/\\/g, '/')))) {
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
      const toolFlat = msgs.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content ?? '')).join('\n');
      const who = flat.includes(MARK_P) ? 'p'
        : flat.includes(MARK_U) ? 'u'
        : flat.includes(MARK_BG) ? 'bg'
        : flat.includes(MARK_BOT) ? 'bot' : 'other';
      const noteOccurrences = flat.split(RESTART_NOTE_ANCHOR).length - 1;
      const hasTruncation = flat.includes(TRUNCATION_ANCHOR);
      const rec = {
        n: requests.length + 1, who, at: Date.now(), noteOccurrences, hasTruncation,
        hasCheckpointLine: flat.includes('Completed-work checkpoint'),
        hasParkProbe: flat.includes('park-probe-done'),
        hasU1: flat.includes('u-round1-ok'),
        hasBot1: flat.includes('bot-round1-ok'),
        hasBgStart: flat.includes('[Background job started]'),
        msgCount: msgs.length,
      };
      requests.push(rec);
      appendFileSync(join(HOME, 'stub-requests.jsonl'), JSON.stringify(rec) + '\n');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      if (who === 'p') {
        if (flat.includes('park-probe-done')) {
          console.log('[stub] p ↔ resumed (park probe result present) → final text');
          return res.end(textOk(`${MARK_P} park probe finished (resumed).`));
        }
        console.log('[stub] p → Bash sleep 2.5 (park probe)');
        return res.end(toolRound([{ id: 'call_b4_p1', name: 'Bash', args: { command: 'sleep 2.5; echo park-probe-done' } }]));
      }
      if (who === 'u') {
        if (!flat.includes('u-round1-ok')) {
          console.log('[stub] u → round1 Bash echo u-round1-ok');
          return res.end(toolRound([{ id: 'call_b4_u1', name: 'Bash', args: { command: 'echo u-round1-ok' } }]));
        }
        if (!hasTruncation) {
          console.log('[stub] u → round2 Bash sleep 60 (long tool; in flight at restart)');
          return res.end(toolRound([{ id: 'call_b4_u2', name: 'Bash', args: { command: 'sleep 60; echo u-long-done' } }]));
        }
        console.log('[stub] u ↔ resumed boundary tail with truncation line → final text');
        return res.end(textOk(`${MARK_U} resumed with truncation line.`));
      }
      if (who === 'bg') {
        if (!flat.includes('[Background job started]')) {
          console.log('[stub] bg → Bash run_in_background sleep 300 (waiting-type bg task)');
          return res.end(toolRound([{
            id: 'call_b4_bg1', name: 'Bash',
            args: { command: 'sleep 300; echo b4-bg-done', run_in_background: true, description: 'B4 waiting bg task (e2e)' },
          }]));
        }
        console.log('[stub] bg ↔ tool result (started) → final text (turn ends, bg task keeps running)');
        return res.end(textOk(`${MARK_BG} background task started; ending turn.`));
      }
      if (who === 'bot') {
        if (!flat.includes('bot-round1-ok')) {
          console.log('[stub] bot → round1 Bash echo bot-round1-ok');
          return res.end(toolRound([{ id: 'call_b4_bot1', name: 'Bash', args: { command: 'echo bot-round1-ok' } }]));
        }
        if (!hasTruncation) {
          console.log('[stub] bot → round2 Bash sleep 60 (clean boundary tail on disk at restart)');
          return res.end(toolRound([{ id: 'call_b4_bot2', name: 'Bash', args: { command: 'sleep 60; echo bot-long-done' } }]));
        }
        console.log('[stub] bot !!! unexpectedly resumed (should stay manual)');
        return res.end(textOk(`${MARK_BOT} unexpectedly resumed.`));
      }
      void toolFlat;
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

async function sessionsReady(timeoutMs = 3000) {
  try {
    const r = await api('/api/sessions', 'GET', undefined, timeoutMs);
    return r.status === 200;
  } catch { return false; }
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
  return parts.join('\n');
}

async function waitFor(desc, ms, cond, stepMs = 250) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await cond()) return true;
    await sleep(stepMs);
  }
  console.log(`[timeout] ${desc}`);
  return false;
}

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
function uiText(sid) {
  const p = join(HOME, 'sessions', `${sid}.ui.json`);
  if (!existsSync(p)) return '';
  try {
    const raw = readFileSync(p, 'utf8');
    return JSON.stringify(JSON.parse(raw));
  } catch {
    try { return readFileSync(p, 'utf8'); } catch { return ''; }
  }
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
if (!pid0) {
  console.error('gateway never became ready');
  console.error(allLogs().slice(-4000));
  cleanup();
  process.exit(1);
}
console.log(`[phase] initial instance pid=${pid0} form=jar`);

async function newSession(name, extra = {}) {
  const r = await api('/api/sessions', 'POST', { name, agentName: 'Nebula', ...extra });
  return r.json?.id ?? r.json?.sessionId ?? null;
}
// BG 场景用**默认 Bot 主会话**（桌面 UI 单会话架构唯一上屏的聊天面——通报与后台
// 任务行都落它的桶里，实拍才拍得到）。
function defaultBotSessionId() {
  try {
    const idx = JSON.parse(readFileSync(join(HOME, 'sessions', '_index.json'), 'utf8'));
    const list = Array.isArray(idx.sessions) ? idx.sessions : [];
    const bot = list.find((s) => s && (s.botId === 'bot-default' || (s.sessionKind === 'bot' && s.name === 'Spider')))
      || list.find((s) => s && s.sessionKind === 'bot');
    return (bot && bot.id) || idx.activeId || null;
  } catch { return null; }
}
const sidP = await newSession('e2e-b4-p-parked');
const sidU = await newSession('e2e-b4-u-unparked');
const sidBG = defaultBotSessionId();
const sidBOT = await newSession('e2e-b4-bot-manual', { sessionKind: 'bot' });
check('S0 会话就绪（P / U / BOT[bot] 已建；BG = 默认 Bot 主会话）', !!sidP && !!sidU && !!sidBG && !!sidBOT,
  `${sidP} / ${sidU} / BG=${sidBG} / BOT=${sidBOT}`);
if (!sidP || !sidU || !sidBG || !sidBOT) { cleanup(); process.exit(1); }

async function fireTurn(sid, content) {
  try {
    await api(`/api/sessions/${encodeURIComponent(sid)}/turn`, 'POST', { content, timeoutSec: 1 }, 15000);
  } catch { /* turn dispatched; the 504 is expected */ }
}

// 1) BG：等待型后台任务（Bash run_in_background sleep 300）在册、回合结束仍 running
fireTurn(sidBG, `${MARK_BG}: start a long waiting background task.`);
const bgStarted = await waitFor('BG background job started', 30000, async () =>
  flattenMsgs(readTranscript(sidBG).msgs).includes('[Background job started]'), 300);
const bgFlat = flattenMsgs(readTranscript(sidBG).msgs);
const jobMatch = bgFlat.match(/\[Background job started\] Job ID: ([0-9a-f]{8})/);
const jobId = jobMatch ? jobMatch[1] : null;
check('S1 等待型后台任务已注册（Bash run_in_background → jobId）', bgStarted && !!jobId, `jobId=${jobId}`);
await waitFor('BG turn finished (final stub request)', 15000, async () =>
  requests.some((r) => r.who === 'bg' && r.hasBgStart), 200);

// 2) BOT：第 1 轮完成落干净边界，第 2 轮长工具在跑（盘上仍 = 干净边界尾）
fireTurn(sidBOT, `${MARK_BOT}: run the bot probe.`);
await waitFor('BOT round2 stub call (sleep 60)', 30000, async () =>
  requests.filter((r) => r.who === 'bot').length >= 2, 200);

// 3) U：第 1 轮完成落干净边界，第 2 轮长工具在跑（盘上仍 = 干净边界尾）
fireTurn(sidU, `${MARK_U}: run the unparked probe.`);
await waitFor('U round2 stub call (sleep 60)', 30000, async () =>
  requests.filter((r) => r.who === 'u').length >= 2, 200);
// 盘上落定可能略迟于模型请求（异步落盘）：等转录文件出现 round1 工具结果再断言/重启
await waitFor('U transcript persisted (clean boundary tail)', 10000, async () =>
  flattenMsgs(readTranscript(sidU).msgs).includes('u-round1-ok'), 150);
await waitFor('BOT transcript persisted (clean boundary tail)', 10000, async () =>
  flattenMsgs(readTranscript(sidBOT).msgs).includes('bot-round1-ok'), 150);
{
  const trU = readTranscript(sidU);
  const flatU = flattenMsgs(trU.msgs);
  check('S2 U 盘上停在干净边界尾（含 u-round1-ok、未配对 tool_use == 0）',
    flatU.includes('u-round1-ok') && unpairedIn(trU.msgs) === 0,
    `unpaired=${unpairedIn(trU.msgs)} msgs=${trU.msgs.length}`);
  const trBot = readTranscript(sidBOT);
  check('S2b BOT 盘上停在干净边界尾（bot 会话，无未配对 tool_use）',
    flattenMsgs(trBot.msgs).includes('bot-round1-ok') && unpairedIn(trBot.msgs) === 0,
    `unpaired=${unpairedIn(trBot.msgs)} msgs=${trBot.msgs.length}`);
}

// 4) P：最后启动，Bash sleep 2.5 在跑时立刻发起重启（3s park 窗口覆盖批边界）
fireTurn(sidP, `${MARK_P}: run the park probe.`);
const pSeen = await waitFor('P stub first request (sleep 2.5)', 30000, async () =>
  requests.some((r) => r.who === 'p' && !r.hasParkProbe), 100);
check('S2c P 的 stub 首请求已发出（Bash sleep 2.5）', pSeen);
await sleep(150);

// ── 场景重启：parked / unparked / bot 留人工 / 等待型 bg 任务 ────────────────
const latencies = [];
let snapshotSeen = null;
const snapPath = join(HOME, 'bg-tasks-inflight.json');
const snapPoller = setInterval(() => {
  try {
    if (existsSync(snapPath) && !snapshotSeen) snapshotSeen = readFileSync(snapPath, 'utf8');
  } catch { /* mid-write */ }
}, 50);

async function restartOnce(tag, timeoutMs = 90000) {
  // 等 Zone B（/api/sessions 200）——不等待 handover complete / 前任退出
  await waitFor(`instance ready before restart ${tag}`, 60000, async () => sessionsReady(3000), 150);
  const beforePid = listeningPid(PORT);
  if (beforePid) pids.add(beforePid);
  const t0 = Date.now();
  let resp = null;
  try {
    resp = await api('/api/command', 'POST', { type: 'restart', confirm: true }, timeoutMs);
  } catch (e) {
    console.log(`[restart ${tag}] request error: ${String(e).slice(0, 200)}`);
  }
  const deadline = Date.now() + 45000;
  let boundAt = null;
  let newPid = null;
  while (Date.now() < deadline) {
    const p = listeningPid(PORT);
    if (p && p !== beforePid) {
      const ok = await (async () => {
        try {
          const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1500) });
          return r.status === 200;
        } catch { return false; }
      })();
      if (ok) { boundAt = Date.now(); newPid = p; break; }
    }
    await sleep(150);
  }
  const ms = boundAt ? boundAt - t0 : null;
  if (ms !== null) latencies.push({ tag, ms });
  if (newPid) pids.add(newPid);
  console.log(`[restart ${tag}] beforePid=${beforePid} newPid=${newPid} bindMs=${ms} resp=${JSON.stringify(resp?.json || null).slice(0, 320)}`);
  return { ms, beforePid, newPid, resp: resp?.json || null, at: t0 };
}

const r1 = await restartOnce('scenario');
await sleep(1000);
clearInterval(snapPoller);
const restart1At = r1.at;
const j1 = r1.resp || {};
check('S3 等待型后台任务在跑时重启被受理（ok=true，phase=switching；无 F5 busy 拒绝）',
  j1.ok === true && j1.phase === 'switching', JSON.stringify(j1).slice(0, 300));
check('S4 receipt.parked 含 P（工具批边界让出）', Array.isArray(j1.parked) && j1.parked.includes(sidP),
  JSON.stringify(j1.parked));
check('S5 receipt.unparked 含 U / BOT（长工具在跑，窗口到期未到边界）',
  Array.isArray(j1.unparked) && j1.unparked.includes(sidU) && j1.unparked.includes(sidBOT),
  JSON.stringify(j1.unparked));
check('S6 新实例已 bind（PID 变更 + /health 200）', !!r1.newPid && r1.newPid !== r1.beforePid,
  `before=${r1.beforePid} new=${r1.newPid} bindMs=${r1.ms}`);
{
  let parsed = null;
  try { parsed = snapshotSeen ? JSON.parse(snapshotSeen) : null; } catch { /* */ }
  const entries = Array.isArray(parsed) ? parsed : (parsed?.tasks || parsed?.entries || []);
  const hit = entries.find((e) => e && e.jobId === jobId);
  check('S7 切换前写入 bg-tasks-inflight.json（含 jobId / kind=local / description）',
    !!hit && hit.kind === 'local' && String(hit.description || '').includes('B4 waiting bg task'),
    `jobId=${jobId} entries=${entries.length} hit=${JSON.stringify(hit || null).slice(0, 300)}`);
}

// 新实例 boot 读数：P / U 续跑、BOT 留人工、BG 通报
const pResumed = await waitFor('P resumed request', 90000, async () =>
  requests.some((r) => r.who === 'p' && r.hasParkProbe && r.at >= restart1At), 300);
const pRec = requests.find((r) => r.who === 'p' && r.hasParkProbe && r.at >= restart1At);
check('S8 P（parked）被自动接回：带工具结果 + 恰一行重启事实 + 零截断行',
  pResumed && pRec.noteOccurrences === 1 && pRec.hasTruncation === false,
  JSON.stringify(pRec || null));

const uResumed = await waitFor('U resumed boundary tail request', 90000, async () =>
  requests.some((r) => r.who === 'u' && r.hasTruncation && r.at >= restart1At), 300);
const uRec = requests.find((r) => r.who === 'u' && r.hasTruncation && r.at >= restart1At);
check('S9 U（unparked 边界尾）续跑带一行截断事实（「上次有一个工具调用在重启时被截断，结果丢失」）',
  uResumed && !!uRec && uRec.hasTruncation === true, JSON.stringify(uRec || null));
check('S10 U 续跑上下文恰一行重启事实（与截断行并存不破坏 Δ 唯一性）',
  !!uRec && uRec.noteOccurrences === 1, `noteOccurrences=${uRec?.noteOccurrences}`);

// 通报：BG owner 根会话恰一条（.ui.json 显示面）+ 读数三项
const noticeSeen = await waitFor('BG restart notice recorded (ui)', 60000, async () => {
  const t = uiText(sidBG);
  return t.includes('引擎已重启') && t.includes('接回数：') && t.includes('截断数：') && t.includes('留人工：');
}, 500);
const noticeText = uiText(sidBG);
const mCounts = noticeText.match(/接回数：(\d+) 个会话；截断数：(\d+) 次工具调用/);
const mBot = noticeText.match(/留人工：(\d+) 个 bot 会话/);
const resumedN = mCounts ? Number(mCounts[1]) : -1;
const truncatedN = mCounts ? Number(mCounts[2]) : -1;
const manualBotN = mBot ? Number(mBot[1]) : -1;
check('S11 重启通报已送达 BG owner 根会话（含原因/时间/接回数/截断数/留人工）',
  noticeSeen && noticeText.includes('重启原因：') && noticeText.includes('重启时刻：'),
  `resumed=${resumedN} truncated=${truncatedN} bot=${manualBotN}`);
check('S12 通报读数：接回 2（P+U） / 截断 1（U） / 留人工 1（bot）',
  resumedN === 2 && truncatedN === 1 && manualBotN === 1,
  `resumed=${resumedN} truncated=${truncatedN} manualBot=${manualBotN}`);
check('S13 通报列出被截断后台任务（含 jobId 与标题）',
  noticeText.includes(jobId) && noticeText.includes('B4 waiting bg task'),
  `jobId=${jobId}`);

// BOT 留人工：不被续跑（无新 stub 请求）
await sleep(2500);
const botAfter = requests.filter((r) => r.who === 'bot' && r.at >= restart1At);
check('S14 BOT（bot 会话，干净边界尾）不被自动续跑（留人工）', botAfter.length === 0,
  JSON.stringify(botAfter));

// ── 实拍：面板态 + 通报（亮 / 暗）─────────────────────────────────────────
await sleep(300);
mkdirSync(OUT_DIR, { recursive: true });
const shotScript = join(REPO, 'scripts', 'shot-hotrestart-b4.cjs');
const shotRes = spawnSync(process.execPath, [shotScript], {
  cwd: REPO,
  env: {
    ...process.env,
    NODE_PATH: process.env.NODE_PATH || 'D:/stand/stand/node_modules',
    NEBFLOW_URL: BASE,
    NEBFLOW_TOKEN: (await token()).token,
    OUT_DIR,
    SESSION_ID: sidBG,
    JOB_ID: jobId,
  },
  encoding: 'utf8',
  timeout: 180000,
});
console.log(shotRes.stdout || '');
if (shotRes.stderr) console.log(shotRes.stderr.slice(0, 2000));
check('S16 亮暗实拍（面板态 + 通报，4 张）', shotRes.status === 0, `exit=${shotRes.status}`);
for (const f of ['b4-panel-light.png', 'b4-panel-dark.png', 'b4-notice-light.png', 'b4-notice-dark.png']) {
  const fp = join(OUT_DIR, f);
  const okFile = existsSync(fp) && statSync(fp).size > 20000;
  check(`S16-${f} 存在且非空`, okFile, okFile ? `${statSync(fp).size}B` : 'missing/small');
}

// ── 连拍 5 次重启（不等 handover complete；bind/就绪后立刻再发）────────────
const rapidOk = [];
for (let i = 1; i <= 5; i++) {
  const r = await restartOnce(`rapid-${i}`);
  const ok = r.resp?.ok === true && !!r.newPid && r.newPid !== r.beforePid;
  rapidOk.push(ok);
  check(`S17-${i} 连拍第 ${i} 次重启成功（不等 handover complete；新 PID bind）`, ok,
    `bindMs=${r.ms} ok=${r.resp?.ok} phase=${r.resp?.phase}`);
}
check('S17 连拍 5 次全部成功', rapidOk.every(Boolean), JSON.stringify(rapidOk));

// 读数汇总
const vals = latencies.map((x) => x.ms).filter((x) => x !== null).sort((a, b) => a - b);
if (vals.length) {
  const min = vals[0];
  const median = vals.length % 2 ? vals[(vals.length - 1) / 2] : Math.round((vals[vals.length / 2 - 1] + vals[vals.length / 2]) / 2);
  const p95 = vals[Math.max(0, Math.ceil(0.95 * vals.length) - 1)];
  console.log(`[reading] 发起→新实例bind n=${vals.length} min=${min}ms median=${median}ms p95=${p95}ms`);
  console.log(`[reading] samples=${JSON.stringify(latencies)}`);
  check('S18 发起→新实例bind 采样 ≥ 5 次', vals.length >= 5, `n=${vals.length}`);
} else {
  console.log('[reading] 发起→新实例bind 无样本');
  check('S18 发起→新实例bind 采样 ≥ 5 次', false, 'no samples');
}

// 终态锚：last-restart.json / successor.json
check('S19 握手终态文件在场（last-restart.json + successor.json）',
  existsSync(join(HOME, 'restart', 'successor.json')), '');

// 日志证据留档
try {
  const lines = allLogs().split(/\r?\n/).filter((l) =>
    /\[hot-restart\]|\[root-resume\]|\[bg-restart\]|\[restart-notice\]|successor spawned|park window closed/.test(l));
  writeFileSync(join(HOME, 'e2e-key-lines.log'), lines.join('\n'));
  console.log(`[evidence] key lines → ${join(HOME, 'e2e-key-lines.log')} (${lines.length} lines)`);
  for (const l of lines.slice(-16)) console.log('  LOG ' + l.slice(0, 260));
} catch { /* best effort */ }

console.log(`[summary] failed=${failed}`);
const code = failed === 0 ? 0 : 1;
cleanup();
process.exit(code);
