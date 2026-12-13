#!/usr/bin/env node
// replay-watchdog.mjs — watchdog 事件离线回放（kill-gate 变更 P0 验收工具，2026-12-12）。
//
// 【为什么需要它】P0 的四项止血（P0-a 子会话活动桥接 / P0-b Subagent 授权上报 /
// P0-d 熔断形态计数 / P0-e 活跃子会话豁免）都必须用**真实事故段**证明「改造后一次
// stop 都不会开」。判据链本身不依赖真实 LLM，因此可以拿 `stuck-fire` / `stuck-detected`
// 两面的结构化读数做机械回放——这正是 tasks.md「P0 验收」与 design §15.2「离线回放」
// 要求的同一件工具。
//
// 【能吃什么】`<dataRoot>/logs/watchdog/*_events.jsonl`（每行一条事件）。两段**必须
// 同时**在场，缺一段即视为未验收（tasks.md P0 验收原话）。
//
// 【判据（P0 面，逐条可机械求值）】
//   D1 `deadline-report`（P0-b）：`toolName == "Subagent"` 且 `toolPhaseMs <= 960s`
//      （= 工具自身授权 900s + 宽限 60s）⇒ 改造后看门狗不会开火（工具自己的 15min
//      兜底先动手）。这是 12-11/12-12 两段的**主导形态**。
//   D2 `child-active-form`（P0-a/P0-e，**形态判据**）：`toolName == null`（本拍没有在飞
//      工具 ⇒ 看门狗观测面上没有任何可判对象）且 `branch == "agent-stale"` ⇒ 这一形态
//      正是「父在等子」的形态；P0-e 对「有活跃子会话」的会话单拍豁免据此覆盖它。
//      ⚠ 诚实说明：watchdog 日志本身**不记**子会话活跃字段，故 D2 是**形态判据**而非
//      直接证据；P2 接判官后由证据包（`childActivity`）取代。`--no-form-clause` 可关掉
//      它做严格对照（那时 D2 命中会算作 residual）。
//   其余 stop 一律记 residual（→ 非零退出）。
//
// 【退出码】0 = 两段都跑过且 residual = 0；1 = 有 residual / 段缺失；2 = SKIP（日志目录
// 不在本机，例如 CI 容器）——绝不静默通过。
//
// Usage:
//   node scripts/replay-watchdog.mjs                       # 两段默认口径 + 人读报告
//   node scripts/replay-watchdog.mjs --json                # 机读
//   node scripts/replay-watchdog.mjs --no-form-clause      # 只认 D1（严格对照）
//   node scripts/replay-watchdog.mjs --log-dir <dir>       # 换日志目录（隔离实例取证）

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_LOG_DIR = process.env.STAND_WATCHDOG_LOG_DIR || 'D:/stand-data/logs/watchdog';

// 工具侧真值（与 `Defaults.SubagentToolAuthorizationMs` / `ToolDeadlineSlackMs` 同值；
// 本脚本在 Node 侧独立运行，故在注释里登记来源）。漂移由 `SubagentAuthorizationReportSpec` 兜。
const SUBAGENT_AUTH_MS = 900_000;
const DEADLINE_SLACK_MS = 60_000;
const SUBAGENT_EFFECTIVE_MS = SUBAGENT_AUTH_MS + DEADLINE_SLACK_MS;

// 两段事故口径（tasks.md P0 验收 + proposal §2 的事故统计）。local 时间。
const SEGMENTS = [
  {
    id: '12-11',
    file: '2026-12-11_events.jsonl',
    from: '2026-12-11T00:00:00',
    to: '2026-12-12T00:23:00',
    note: '12-11 事故段（作者 00:23 手动取消才停；Subagent 形态 105 次 level=stop）'
  },
  {
    id: '12-12-czt',
    file: '2026-12-12_events.jsonl',
    from: '2026-12-12T01:18:00',
    to: '2026-12-12T06:30:00',
    note: '12-12 01:18–06:30 CZT 双循环段（#4627 30 次 / #4628 29 次）'
  }
];

function parseArgs(argv) {
  const out = { logDir: DEFAULT_LOG_DIR, json: false, formClause: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--log-dir') { out.logDir = argv[++i]; }
    else if (a === '--json') { out.json = true; }
    else if (a === '--no-form-clause') { out.formClause = false; }
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

function readEvents(dir, file) {
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

function inSegment(event, seg) {
  const from = new Date(seg.from).getTime();
  const to = new Date(seg.to).getTime();
  const ts = Number(event.ts);
  return Number.isFinite(ts) && ts >= from && ts <= to;
}

function verdictOf(fire, formClause) {
  const toolName = fire.toolName;
  const toolPhaseMs = Number(fire.toolPhaseMs) || 0;
  if (toolName === 'Subagent' && toolPhaseMs <= SUBAGENT_EFFECTIVE_MS) {
    return { verdict: 'D1-deadline-report', reason: `Subagent in flight ${Math.round(toolPhaseMs / 1000)}s ≤ 960s (tool's own 15min authorisation)` };
  }
  if (toolName === null || toolName === undefined) {
    if (fire.branch === 'agent-stale') {
      return formClause
        ? { verdict: 'D2-child-active-form', reason: 'no in-flight tool this tick (nothing for the watchdog to judge) + agent-stale = the waiting-on-child form (P0-e)' }
        : { verdict: 'residual', reason: 'no in-flight tool but the form clause is disabled (--no-form-clause)' };
    }
    return { verdict: 'residual', reason: `no in-flight tool, unexpected branch=${fire.branch}` };
  }
  return { verdict: 'residual', reason: `tool ${toolName} in flight ${Math.round(toolPhaseMs / 1000)}s` };
}

function replaySegment(dir, seg, opts) {
  const events = readEvents(dir, seg.file);
  if (events === null) return { seg, missing: true };
  const inSeg = events.filter(e => inSegment(e, seg));
  const fires = inSeg.filter(e => e.type === 'stuck-fire');
  const stops = fires.filter(e => e.level === 'stop');
  const verdicts = stops.map(fire => ({ fire, ...verdictOf(fire, opts.formClause) }));
  const residual = verdicts.filter(v => v.verdict === 'residual');
  const byVerdict = new Map();
  for (const v of verdicts) byVerdict.set(v.verdict, (byVerdict.get(v.verdict) || 0) + 1);
  const detections = inSeg.filter(e => e.type === 'stuck-detected').length;
  const exempt = inSeg.filter(e => e.type === 'stuck-exempt-child-active').length;
  return { seg, missing: false, detections, exempt, fires: fires.length, stops: stops.length, byVerdict: [...byVerdict], residual };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.logDir)) {
    console.log(`[replay-watchdog] SKIP: watchdog log dir not present on this machine: ${opts.logDir}`);
    process.exit(2);
  }
  const results = SEGMENTS.map(seg => replaySegment(opts.logDir, seg, opts));
  const missing = results.filter(r => r.missing);
  const residuals = results.flatMap(r => (r.missing ? [] : r.residual.map(v => ({ seg: r.seg.id, ...v }))));

  if (opts.json) {
    console.log(JSON.stringify({
      logDir: opts.logDir,
      formClause: opts.formClause,
      subagentEffectiveMs: SUBAGENT_EFFECTIVE_MS,
      segments: results.map(r => r.missing
        ? { id: r.seg.id, missing: true, file: r.seg.file }
        : {
            id: r.seg.id, file: r.seg.file, from: r.seg.from, to: r.seg.to, note: r.seg.note,
            detections: r.detections, stops: r.stops, exemptEvents: r.exempt,
            byVerdict: Object.fromEntries(r.byVerdict),
            residual: r.residual.map(v => ({ ts: v.fire.ts, sessionId: v.fire.sessionId, toolName: v.fire.toolName, toolPhaseMs: v.fire.toolPhaseMs, reason: v.reason }))
          })
    }, null, 2));
  } else {
    for (const r of results) {
      if (r.missing) {
        console.error(`[replay-watchdog] SEGMENT MISSING: ${r.seg.id} (${r.seg.file}) — 缺段视为未验收`);
        continue;
      }
      console.log(`[replay-watchdog] segment ${r.seg.id}: ${r.seg.from} .. ${r.seg.to}`);
      console.log(`  ${r.seg.note}`);
      console.log(`  stuck-detected rows: ${r.detections}; stuck-exempt-child-active rows: ${r.exempt}`);
      console.log(`  stuck-fire rows: ${r.fires}; level=stop: ${r.stops}`);
      for (const [verdict, count] of r.byVerdict) console.log(`    ${verdict}: ${count}`);
      for (const v of r.residual) {
        console.log(`    RESIDUAL ${new Date(Number(v.fire.ts)).toISOString()} ${v.fire.sessionId} — ${v.reason}`);
      }
      console.log(`  verdict: ${r.residual.length === 0 ? 'PASS (0 residual stops under the P0 predicates)' : `FAIL (${r.residual.length} residual stop(s))`}`);
    }
  }

  if (missing.length) process.exit(1);
  if (residuals.length) process.exit(1);
  process.exit(0);
}

main();
