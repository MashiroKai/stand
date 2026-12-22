// restart-recovery-display.test.mjs — #5132 重启中断/失败行的状态呈现回归（node --test，无浏览器）。
//
// 报障：任务 #5088 被重启收殓判 failed 后，弹窗状态胶囊显示「失败 · 6h 12m」一直计时，
// 「会话在做什么」条显示「暂无状态数据（快照未覆盖）」，失败原因不可见，面板且无恢复入口。
// 契约链（纯函数 + 静态源码双档）：
//   ① subagentRevision.js 提供单点判词：TERMINAL_STATUSES / isRestorableRow / failureReasonOf /
//      workStripActivity——failed / pending-recovery 是终态/中断档（不走运行时钟）、可恢复行
//      带真实原因；
//   ② bgAgentPopup.js / managePanel.js 的时长腿改读 TERMINAL_STATUSES（不再 `status !== 'done'`）；
//   ③ 弹窗工作条无快照读数时用 durable meta 兜底（真实状态 + 原因），不再显示「暂无状态数据」；
//   ④ 面板行（bgTaskRowHtml / bgStoreChildHtml）对重启丢失 failed 行给恢复钮 + 原因短注；
//   ⑤ 弹窗重试钮对可恢复 delegate 行走 REST restoreDelegate（旧 WS restartAgent soft 是死入口）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TERMINAL_STATUSES,
  isTerminalStatus,
  isRestorableRow,
  failureReasonOf,
  workStripActivity,
  taskExecutionPresentation,
  RESTART_LOSS_FINGERPRINT,
} from '../src/main/resources/web/js/subagentRevision.js';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web', 'js');
const read = (f) => readFileSync(join(WEB, f), 'utf8');
const FINGERPRINT_ERR = `${RESTART_LOSS_FINGERPRINT} — result lost; parent NOT notified (zero-notify by author order)`;

test('① TERMINAL_STATUSES：failed / pending-recovery 都是停止计时档（不再只排 done）', () => {
  for (const s of ['done', 'failed', 'stopped', 'pending-recovery']) {
    assert.equal(TERMINAL_STATUSES.has(s), true, `${s} must stop the clock`);
    assert.equal(isTerminalStatus(s), true);
  }
  for (const s of ['running', 'thinking', 'tool', 'responding', 'waiting', 'frozen', '']) {
    assert.equal(isTerminalStatus(s), false, `${s} must keep the clock running/unchanged`);
  }
});

test('② failureReasonOf：terminalReason 优先、回落 lastError；空串归一', () => {
  assert.equal(failureReasonOf({ terminalReason: 'A', lastError: 'B' }), 'A');
  assert.equal(failureReasonOf({ failureReason: 'F', terminalReason: 'A', lastError: 'B' }), 'F');
  assert.equal(failureReasonOf({ lastError: 'B' }), 'B');
  assert.equal(failureReasonOf({ terminalReason: '  ' }), '');
  assert.equal(failureReasonOf(null), '');
});

test('③ isRestorableRow：pending-recovery / 重启丢失 failed 可恢复；自然失败不可恢复', () => {
  assert.equal(isRestorableRow({ status: 'pending-recovery' }), true);
  assert.equal(isRestorableRow({ status: 'failed', lastError: FINGERPRINT_ERR }), true);
  assert.equal(isRestorableRow({ status: 'failed', lastError: 'LLM stream error' }), false);
  assert.equal(isRestorableRow({ status: 'failed', lastError: 'LLM stream error', restorable: true }), true);
  assert.equal(isRestorableRow({ status: 'failed', failureReason: FINGERPRINT_ERR }), true);
  assert.equal(isRestorableRow({ status: 'completed' }), false);
  assert.equal(isRestorableRow(null), false);
});

test('④ workStripActivity：无快照时 failed/pending-recovery 带真实状态与原因；在飞行仍 null', () => {
  const failed = workStripActivity({ status: 'failed', failureReason: FINGERPRINT_ERR });
  assert.deepEqual(failed, { kind: 'failed', reason: FINGERPRINT_ERR, labelKey: 'bg.failed' });
  const pending = workStripActivity({ status: 'pending-recovery', terminalReason: 'Boot revival deferred' });
  assert.deepEqual(pending, { kind: 'pending-recovery', reason: 'Boot revival deferred', labelKey: 'delegate.pendingRecovery' });
  const done = workStripActivity({ status: 'done' });
  assert.deepEqual(done, { kind: 'done', reason: '', labelKey: 'bg.completed' });
  assert.equal(workStripActivity({ status: 'running' }), null);
  assert.equal(workStripActivity(null), null);
});

test('⑤ taskExecutionPresentation：failed 或 interrupted 的 durable 行不是「在跑」', () => {
  const failed = taskExecutionPresentation({
    executionStatus: 'failed', status: 'failed', terminalReason: FINGERPRINT_ERR, incomplete: false,
  });
  assert.equal(failed.state, 'error');
  assert.equal(failed.reason, FINGERPRINT_ERR);
  const interrupted = taskExecutionPresentation({
    executionStatus: 'interrupted', status: 'pending-recovery', terminalReason: 'Boot revival deferred', incomplete: true,
  });
  assert.equal(interrupted.state, 'pending-recovery');
});

test('⑥ 弹窗与页脚：时长腿统一读 TERMINAL_STATUSES（不再 status !== done / 本地终态表）', () => {
  const popup = read('bgAgentPopup.js');
  assert.match(popup, /import \{[^}]*TERMINAL_STATUSES[^}]*\} from '\.\/subagentRevision\.js'/);
  assert.doesNotMatch(popup, /const BG_TERMINAL_STATUSES\s*=/);
  assert.doesNotMatch(popup, /status !== 'done'\) \? fmtUptime/);
  assert.match(popup, /!TERMINAL_STATUSES\.has\(status\)\) \? fmtUptime/);
  const manage = read('managePanel.js');
  assert.match(manage, /import \{ TERMINAL_STATUSES \} from '\.\/subagentRevision\.js'/);
  assert.match(manage, /!TERMINAL_STATUSES\.has\(status\)/);
  assert.doesNotMatch(manage, /if \(started && status !== 'done'\)/);
  assert.match(manage, /status === 'pending-recovery'/);
});

test('⑦ 弹窗：pending-recovery 保持待恢复态（不折成已取消），原因进 tooltip，且可恢复位随行带入', () => {
  const popup = read('bgAgentPopup.js');
  assert.doesNotMatch(popup, /execution\.state === 'pending-recovery' \? 'stopped'/);
  assert.match(popup, /execution\.state === 'pending-recovery' \? 'pending-recovery'/);
  assert.match(popup, /entry\.meta\.failureReason = failureReasonOf\(row\)/);
  assert.match(popup, /entry\.meta\.restorable = row\.restorable === true \|\| isRestorableRow\(row\)/);
  assert.match(popup, /status === 'pending-recovery' \? t\('delegate\.pendingRecovery'\)/);
  assert.match(popup, /const reason = String\(entry\.meta\?\.failureReason \|\| ''\)\.trim\(\)/);
});

test('⑧ 弹窗工作条：无快照读数时用 durable meta 兜底（真实状态 + 原因），并把 fallbackEntry 传入', () => {
  const strip = read('bgAgentWorkStrip.js');
  assert.match(strip, /import \{ workStripActivity \} from '\.\/subagentRevision\.js'/);
  assert.match(strip, /const fb = workStripActivity\(fallbackEntry && fallbackEntry\.meta\)/);
  assert.match(strip, /t\(fb\.labelKey\)/);
  assert.match(strip, /function renderStrip\(stripEl, nodeSessionId, fallbackEntry = null\)/);
  assert.match(strip, /mountSessionWorkStrip\(nodeSessionId, modal, chatContainer, fallbackEntry = null\)/);
  const popup = read('bgAgentPopup.js');
  assert.match(popup, /mountSessionWorkStrip\(nodeSessionId, stripHost, stripAnchor, entry\)/);
});

test('⑨ 弹窗重试钮：可恢复 delegate 行改走 REST restoreDelegate（WS soft 对无活体 delegate 无效）', () => {
  const popup = read('bgAgentPopup.js');
  assert.match(popup, /import \{[^}]*restoreDelegate[^}]*\} from '\.\/delegateApi\.js'/);
  assert.match(popup, /if \(isDelegateDomainId\(sid\) && meta && meta\.restorable === true\)/);
  assert.match(popup, /const r = await restoreDelegate\(sid\)/);
  const manage = read('managePanel.js');
  assert.match(manage, /export function bindManageActions\(bar, getSessionId, getTargetMeta, opts = \{\}\)/);
  assert.match(manage, /if \(opts && typeof opts\.onRetry === 'function'\)/);
  assert.match(manage, /opts\.onRetry\(sid, meta\)/);
});

test('⑩ 面板行：重启丢失 failed 行有恢复钮 + 原因短注（scoped 行与 store 子行两链）', () => {
  const bg = read('main/bgAgents.js');
  assert.match(bg, /restorable: rowState === 'pending-recovery' \|\| !!\(info && info\.restorable\)/);
  assert.match(bg, /const restorable = pendingRecovery \|\| isRestorableRow\(c\)/);
  assert.match(bg, /bgRowActionsHtml\(\{ rowKey: sid, state, restorable \}\)/);
  assert.match(bg, /function bgFailureReasonHtml\(reason, visible\)/);
  assert.match(bg, /failureReason: failureReasonOf\(c\)/);
  assert.match(bg, /restorable: isRestorableRow\(c\)/);
  assert.match(bg, /bgStatusHtml\(statusState, \{ label: statusLabel, title: rowState === 'stale' \? t\('subagents\.staleSince'\) : \(info\.failureReason/);
  assert.match(bg, /title: lossTip \|\| failureReason/);
  assert.match(bg, /bg-task-fail-reason/);
  const provider = read('delegateChainProvider.js');
  assert.match(provider, /failureReason: String\(src\.failureReason \|\| src\.terminalReason \|\| src\.lastError \|\| ''\)\.trim\(\)/);
  assert.match(provider, /restorable: src\.restorable === true \|\| String\(src\.status \|\| ''\) === 'pending-recovery'/);
});

test('⑪ 手机胶囊：pending-recovery 走等待态词「重启中断 · 待恢复」（不在活跃档走表）', () => {
  const chrome = read('bgAgentMobileChrome.js');
  assert.match(chrome, /if \(status === 'pending-recovery'\) return \{ tone: 'waiting', word: t\('delegate\.pendingRecovery'\) \}/);
});

// 外置执行器显示批（2026-12-22，#5894）：取消即取消。实证行 subagent-tasks/bot-sess-*.json
// executionStatus=cancelled + incomplete=true（AgentControl cancel → killRun 流中截断，协议
// 终态帧结构性缺席）——「实时输出」条读 ExternalOutputStore 的已取消，弹窗页脚却把
// cancelled(+incomplete) 折成 error=「失败」红点，两处当场互相打架。
test('⑫ 取消即取消：cancelled(+incomplete) 出独立 cancelled 档（不折 error/done），页脚词同实时取消腿', () => {
  const cancelled = taskExecutionPresentation({
    executionStatus: 'cancelled', status: 'cancelled', terminalReason: 'Cancelled', incomplete: true,
  });
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.label, 'Cancelled');
  assert.equal(cancelled.reason, 'Cancelled');
  const clean = taskExecutionPresentation({ executionStatus: 'cancelled', status: 'cancelled', incomplete: false });
  assert.equal(clean.state, 'cancelled');
  // 非取消相位的既有判词不回退：incomplete 仍折 error，finished/partial 干净行仍 done。
  assert.equal(taskExecutionPresentation({ executionStatus: 'failed', incomplete: true }).state, 'error');
  assert.equal(taskExecutionPresentation({ executionStatus: 'finished', incomplete: true }).state, 'error');
  assert.equal(taskExecutionPresentation({ executionStatus: 'finished', incomplete: false }).state, 'done');
  assert.equal(taskExecutionPresentation({ executionStatus: 'partial', incomplete: false }).state, 'done');
  // 弹窗页脚：durable cancelled 行 → stopped（与实时取消腿 onCancelResult 同词「已取消」）。
  const popup = read('bgAgentPopup.js');
  assert.match(popup, /execution\.state === 'cancelled' \? 'stopped'/);
  // 面板终态折叠/活链判据把 cancelled 计入终态档（组头默认收起 / 行终态 / chainLive 延续）。
  const bg = read('main/bgAgents.js');
  assert.match(bg, /st === 'done' \|\| st === 'error' \|\| st === 'cancelled'/);
  assert.match(bg, /bgRowState\(g\.info\) === 'cancelled'/);
});
