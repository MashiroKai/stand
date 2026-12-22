/** Statuses where runtime clocks stop: a failed / interrupted-awaiting-recovery /
 *  normally ended session is not "still running". Single source for the popup chip,
 *  the popup 1s ticker, the manage footer and the next-turn note. */
export const TERMINAL_STATUSES = new Set(['done', 'failed', 'stopped', 'pending-recovery']);

/** True when the status is terminal or interrupted (clock must not tick). */
export function isTerminalStatus(status) {
  return TERMINAL_STATUSES.has(String(status || ''));
}

/** Restart-loss fingerprint written by SubAgentStartupRecovery/recoverOne (kept in
 *  sync with DelegateLedgerReconcile.RestartLossFingerprint on the engine side). */
export const RESTART_LOSS_FINGERPRINT = 'process restart during in-flight task';

/** True when a durable store row is restorable through POST /api/delegates/restore
 *  (pending-recovery, or a failed row that died in a process restart — not an honest
 *  self-failure). Mirrors the engine's `restorable` flag for rows that lack it. */
export function isRestorableRow(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.restorable === true) return true;
  const status = String(row.status || '');
  if (status === 'pending-recovery') return true;
  return status === 'failed' && String(row.lastError || row.failureReason || '').startsWith(RESTART_LOSS_FINGERPRINT);
}

/** Failure / interruption reason for display (terminalReason wins over lastError). */
export function failureReasonOf(row) {
  if (!row || typeof row !== 'object') return '';
  return String(row.failureReason || row.terminalReason || row.lastError || '').trim();
}

/** Work-strip fallback when the popup has no live snapshot entry (durable task row):
 *  terminal / interrupted states carry their real word + reason instead of "no data".
 *  Returns { kind, reason, labelKey } or null (active/idle rows still need live data). */
export function workStripActivity(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const status = String(meta.status || '');
  const reason = failureReasonOf(meta);
  if (status === 'pending-recovery') return { kind: 'pending-recovery', reason, labelKey: 'delegate.pendingRecovery' };
  if (status === 'failed') return { kind: 'failed', reason, labelKey: 'bg.failed' };
  if (status === 'done') return { kind: 'done', reason, labelKey: 'bg.completed' };
  return null;
}

/** Precise durable phase labels; an interrupted run is not a business failure. */
export function taskExecutionPresentation(task) {
  if (task?.suspectedLostTerminal === true) {
    return { label: '疑似丢终态 · 需要人工处理', state: 'error',
      reason: '未找到可信完成证据，任务未自动终态化。', phase: task.executionStatus || task.status || 'unknown' };
  }
  if (!task?.executionStatus) return null;
  const phase = String(task.executionStatus);
  const interrupted = phase === 'interrupted' || phase === 'pending-recovery';
  const labels = {
    starting: 'Starting', running: 'Running', finished: 'Finished',
    // 三态批（2026-12-20 作者裁定①）：部分完成 ≠ 失败——有交付但有被拒动作/非零退出。
    partial: '部分完成',
    cancelled: 'Cancelled', failed: 'Failed',
    interrupted: 'Interrupted · state uncertain',
    'pending-recovery': 'Interrupted · state uncertain',
  };
  const label = interrupted
    ? 'Interrupted · state uncertain' + (task.incomplete ? ' · Result collection abnormal' : '')
    // 外置执行器显示批（2026-12-22，#5894）：取消轮被 killRun 中断在流中，incomplete 结构性
    // 必真（协议终态帧不可能再达）——取消行保持「Cancelled」词档，不折成 Result collection abnormal。
    : phase === 'cancelled' ? (labels[phase] || phase)
      : task.incomplete ? 'Result collection abnormal' : (labels[phase] || phase);
  // 同批：state 同序——cancelled 先于 incomplete 判定，出独立 'cancelled' 档（面板行与
  // 弹窗页脚的既有 'cancelled' 词档直接承接）；不再把取消折成 error=「失败」/ done=「已完成」。
  const state = interrupted ? 'pending-recovery'
    : phase === 'cancelled' ? 'cancelled'
      : task.incomplete || phase === 'failed' ? 'error'
        : phase === 'finished' || phase === 'partial' ? 'done' : 'active';
  const reason = String(task.terminalReason || '');
  return { label, state, reason, phase };
}

/** Per-task durable ordering; transport/request counters are never task cursors. */
export function taskRevision(row) {
  const value = row && row.committedRevision;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Snapshot rows are complete state; live revisions are invalidations, not replay data. */
export function observeTaskRevision(previous, incoming, snapshot = false) {
  const revision = taskRevision(incoming);
  const before = taskRevision(previous);
  if (revision === null) return { accept: before === null, resync: before !== null };
  if (before !== null && revision < before) return { accept: false, resync: true };
  if (before !== null && revision === before) return { accept: snapshot, resync: false };
  const runChanged = !!(previous?.runId && incoming?.runId && previous.runId !== incoming.runId);
  return { accept: true, resync: !snapshot && (before === null || revision > before + 1 || runChanged) };
}
