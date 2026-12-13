#!/usr/bin/env node
// kill-gate **离线回放 / 盲杀取证**工具（#4670 P6；design §13「盲杀为零」+ §15 离线回放）。
//
// 两个模式，都以**日志文本**为唯一输入，**不调 LLM、不连实例、不改任何东西**：
//
//   1) `--logs <file...> [--from "<ts>" --to "<ts>"]`
//      「盲杀为零」取证：扫 `kill-gate-permit` 行的 `source=`，凡不在
//      `judge|human|agent|lifecycle` 的（即检测器自签的过渡票/根本没有票的执行）⇒ 盲杀，
//      非零退出。加了时间窗就只判窗内。
//
//   2) `--replay <file...> [--from ... --to ...]`
//      离线回放**判据链**：把窗口内的检测器开火事件（`TaskStuckWatcher` / `kill-gate-suspect`）
//      逐条过一遍链（结构动作集裁剪 → 有判词按判词，无判词 ⇒ 转人工 = 零动作），
//      统计「零动作放行 / 转人工 / 真动手」三类。验收口径 = 两段历史窗口**零 stop**
//      （12-11 段、12-12 01:18–06:30 段），出现动手即非零退出并列出明细。
//
// 为什么是脚本而不是测试：真实取证对象是**运行日志**（`~/.stand/logs/stand.*.log`，几十 MB/份），
// 且要能对任何一段历史随时重放；把它钉成单测就得把日志塞进仓库。
//
// Usage:
//   node scripts/replay-kill-gate.mjs --logs   ~/.stand/logs/stand.2026-12-12.1.log
//   node scripts/replay-kill-gate.mjs --replay ~/.stand/logs/stand.2026-12-11.1.log \
//        --from "2026-12-11 00:00" --to "2026-12-11 23:59" --expect-zero-stops
// Exit codes: 0 = 通过；1 = 盲杀 / 出现动手；2 = 用法或读取错误。

import { readFileSync, existsSync } from 'node:fs';

const ALLOWED_SOURCES = new Set(['judge', 'human', 'agent', 'lifecycle']);
const DESTRUCTIVE = new Set([
  'FreezeSession',
  'CancelSession',
  'StopChild',
  'TerminateTurn',
  'TransportAbort',
  'SuspendAndResume',
  'ReclaimProcesses',
  'TerminalizeNode',
]);
// 受保护形态（bot/temp/ask）禁 freeze/硬恢复/整会话取消（design §5 结构动作集）。
const PROTECTED_KINDS = new Set(['bot', 'temp', 'ask']);

const args = process.argv.slice(2);
const mode = args.includes('--selftest')
  ? 'selftest'
  : args.includes('--replay')
    ? 'replay'
    : args.includes('--logs')
      ? 'logs'
      : null;
const files = [];
let from = null;
let to = null;
let expectZero = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--logs' || a === '--replay' || a === '--selftest') continue;
  if (a === '--from') { from = args[++i]; continue; }
  if (a === '--to') { to = args[++i]; continue; }
  if (a === '--expect-zero-stops') { expectZero = true; continue; }
  if (a.startsWith('--')) { console.error(`unknown flag ${a}`); process.exit(2); }
  files.push(a);
}
if (!mode || (files.length === 0 && mode !== 'selftest')) {
  console.error('usage: node scripts/replay-kill-gate.mjs (--logs|--replay) <logfile...> [--from "<ts>" --to "<ts>"] [--expect-zero-stops]');
  process.exit(2);
}

const inWindow = (line) => {
  if (!from && !to) return true;
  const ts = line.slice(0, 19); // 2026-12-12 01:18:02
  if (from && ts < from) return false;
  if (to && ts > to) return false;
  return true;
};

const field = (line, name) => {
  const m = line.match(new RegExp(`\\b${name}=([^\\s]+)`));
  return m ? m[1] : null;
};

let totalLines = 0;
let windowLines = 0;

/** 盲杀判定（纯函数；`--logs` 与 `--self-test` 共用同一份判定）。 */
const classifyPermitLines = (lines) => {
  const execs = [];
  const blind = [];
  for (const line of lines) {
    // 只有**审计行**算数（本行必须带 `permitId=` 字段）：日志里到处是「落 kill-gate-permit
    // 审计行」这类**提及**该事件名的普通文本行（工具回显、说明文字），不能被当成执行证据。
    if (!line.includes('kill-gate-permit')) continue;
    if (!/\bpermitId=/.test(line)) continue;
    const permitId = field(line, 'permitId');
    const source = (field(line, 'source') || '').toLowerCase();
    const action = field(line, 'executedAction') || field(line, 'action');
    const target = field(line, 'target') || field(line, 'suspectId');
    execs.push({ permitId, source, action, target });
    if (!ALLOWED_SOURCES.has(source)) blind.push({ permitId, source, action, target });
  }
  return { execs, blind };
};

// ── 模式 0：自检（CI 用；不依赖任何真实日志）───────────────────────────────────
if (mode === 'selftest') {
  const cases = [
    {
      name: 'judge/human/agent/lifecycle are authorized executions',
      lines: [
        '2026-12-13 01:00:00.000 INFO nebflow.core.processor.KillGate - kill-gate-permit permitId=p1 source=judge action=CancelInflight suspectId=s1 reason=r executedAction=CancelInflight target=s1',
        '2026-12-13 01:00:01.000 INFO nebflow.core.processor.KillGate - kill-gate-permit permitId=p2 source=human action=StopChild suspectId=s2 reason=r executedAction=StopChild target=s2',
        '2026-12-13 01:00:02.000 INFO nebflow.core.processor.KillGate - kill-gate-permit permitId=p3 source=lifecycle action=CancelSession suspectId=s3 reason=r executedAction=CancelSession target=s3',
      ],
      blind: 0,
    },
    {
      name: 'a detector self-signed permit is a blind kill',
      lines: [
        '2026-12-13 01:00:00.000 INFO nebflow.core.processor.KillGate - kill-gate-permit permitId=p9 source=detector action=FreezeSession suspectId=s9 reason=r executedAction=FreezeSession target=s9',
      ],
      blind: 1,
    },
    {
      name: 'prose that merely mentions the event name is not evidence',
      lines: [
        '2026-12-13 01:00:00.000 INFO x - grep -rn "kill-gate-exec\\|kill-gate-permit" --include=*.scala OK (771ms)',
      ],
      blind: 0,
      permits: 0,
    },
  ];
  let failed = 0;
  for (const c of cases) {
    const { execs, blind } = classifyPermitLines(c.lines);
    const ok = blind.length === c.blind && (c.permits === undefined || execs.length === c.permits);
    console.log(`[selftest] ${ok ? 'ok  ' : 'FAIL'} ${c.name}`);
    if (!ok) failed++;
  }
  console.log(`[selftest] ${failed === 0 ? 'PASS' : `${failed} case(s) failed`}`);
  process.exit(failed === 0 ? 0 : 1);
}

// ── 模式 1：盲杀取证 ───────────────────────────────────────────────────────────
if (mode === 'logs') {
  const execs = [];
  const blind = [];
  for (const file of files) {
    if (!existsSync(file)) { console.error(`missing log file: ${file}`); process.exit(2); }
    const lines = readFileSync(file, 'utf8').split('\n');
    totalLines += lines.length;
    const windowed = lines.filter((l) => inWindow(l));
    windowLines += windowed.filter((l) => /\bpermitId=/.test(l) && l.includes('kill-gate-permit')).length;
    const r = classifyPermitLines(windowed);
    execs.push(...r.execs);
    blind.push(...r.blind.map((b) => ({ file, ...b })));
  }
  console.log(`[blind-kill] files=${files.length} lines=${totalLines} window=${from || '*'}..${to || '*'} permit-lines=${windowLines}`);
  const bySource = execs.reduce((acc, e) => ((acc[e.source || '(none)'] = (acc[e.source || '(none)'] || 0) + 1), acc), {});
  console.log(`[blind-kill] executions by source: ${JSON.stringify(bySource)}`);
  if (blind.length === 0) {
    console.log('[blind-kill] OK — every execution carries judge|human|agent|lifecycle');
    process.exit(0);
  }
  console.error(`[blind-kill] FAIL — ${blind.length} blind execution(s):`);
  for (const b of blind.slice(0, 40)) {
    console.error(`  ${b.source || '(no-source)'} ${b.action || '?'} ${b.target || '?'} permit=${b.permitId || '?'}`);
  }
  process.exit(1);
}

// ── 模式 2：判据链离线回放 ─────────────────────────────────────────────────────
// 每条开火事件 = {ts, kind, sessionId, ladder, verdict}
// 链（与 `KillGate.request` 同序、同判据）：
//   a. 结构动作集裁剪：bot/temp/ask 去掉 FreezeSession / SuspendAndResume / CancelSession；
//   b. 阶梯被裁空 ⇒ 零动作；
//   c. 无判词（判官未装配/历史段没有判官）⇒ 转人工（零动作）；
//   d. 判词 pass ⇒ 零动作；escalate ⇒ 转人工（零动作）；
//   e. 只有判词 act ⇒ 恰好一个动作（**唯一**会出现 stop 的分支）。
const fires = [];
for (const file of files) {
  if (!existsSync(file)) { console.error(`missing log file: ${file}`); process.exit(2); }
  const text = readFileSync(file, 'utf8');
  const verdicts = new Map();
  for (const line of text.split('\n')) {
    totalLines++;
    if (!inWindow(line)) continue;
    if (line.includes('kill-gate-verdict')) {
      const sid = field(line, 'suspect');
      if (sid) verdicts.set(sid, (field(line, 'verdict') || '').toLowerCase());
      continue;
    }
    if (line.includes('kill-gate-suspect') || line.includes('TaskStuckWatcher')) {
      const sid = field(line, 'suspect') || field(line, 'suspectId') || (line.match(/delegate-[0-9a-f]+|subagent-[0-9a-f]+|ask-[0-9a-f]+/g) || [''])[0];
      const rawKind = (field(line, 'kind') || '').toLowerCase();
      const sessionKind = (line.match(/\bkind=(bot|temp|ask)\b/) || [null, ''])[1] || rawKind;
      fires.push({ ts: line.slice(0, 23), suspectId: sid, kind: rawKind || 'unknown', sessionKind });
    }
  }
  windowLines += 0;
  for (const f of fires) {
    if (!f.verdict && verdicts.has(f.suspectId)) f.verdict = verdicts.get(f.suspectId);
  }
}

const clampLadder = (sessionKind) => {
  // 回放只关心「还会不会冻结/取消整会话」：受保护形态这三种结构动作一律被摘掉。
  const base = ['CancelInflight', 'StopChild', 'FreezeSession', 'CancelSession', 'SuspendAndResume'];
  return PROTECTED_KINDS.has(sessionKind)
    ? base.filter((a) => !['FreezeSession', 'CancelSession', 'SuspendAndResume'].includes(a))
    : base;
};

const tally = { zeroAction: 0, escalate: 0, acted: 0, actedDetail: [] };
for (const fire of fires) {
  const ladder = clampLadder(fire.sessionKind);
  if (ladder.length === 0) { tally.zeroAction++; continue; }
  const verdict = fire.verdict;
  if (verdict === 'act') {
    tally.acted++;
    tally.actedDetail.push(`${fire.ts} ${fire.kind} ${fire.suspectId} -> ${ladder[0]}`);
  } else if (verdict === 'pass') tally.zeroAction++;
  else tally.escalate++;
}

console.log(`[replay] files=${files.length} lines=${totalLines} window=${from || '*'}..${to || '*'}`);
console.log(`[replay] detector fires replayed=${fires.length}`);
console.log(`[replay] chain outcomes: zero-action=${tally.zeroAction} escalate-to-human=${tally.escalate} acted(stop)=${tally.acted}`);
if (tally.acted > 0) {
  console.log('[replay] stops (each requires a judge `act` verdict):');
  for (const d of tally.actedDetail.slice(0, 40)) console.log(`  ${d}`);
}
if (expectZero && tally.acted > 0) {
  console.error(`[replay] FAIL — expected zero stops, got ${tally.acted}`);
  process.exit(1);
}
console.log(`[replay] ${expectZero ? 'OK — zero stop in this window' : 'done'}`);
process.exit(0);
