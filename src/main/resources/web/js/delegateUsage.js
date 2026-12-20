// delegateUsage.js — shared token-usage view model for the delegate receipt card
// and the delegate session status bar (横栏). Pure functions only (no DOM / no
// module side effects) so they can be unit-tested directly under node --test.
//
// Caliber (author ruling 2026-12-19, card ruling A + bar supplement):
//   · 合计 / cumulative total = inputTokens + outputTokens (input already
//     includes cacheRead/cacheWrite; output already includes reasoning — never
//     sum four buckets).
//   · headline (card + bar) shows the SESSION CUMULATIVE total.
//   · secondary "净消耗" keeps the old headline formula:
//       netTokens = max(0, inputTokens - cacheReadTokens) + outputTokens
//   · server snapshots are authoritative cumulative values; live per-round
//     `usageUpdate` frames only add an increment on top. A late server
//     snapshot never lowers an already-displayed cumulative value.

/** Compact token count for badges (e.g. 12.3k / 4.56M). */
export function formatCompactTokens(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1000) return `${Math.round(n)}`;
  if (n < 1_000_000) {
    const k = n / 1000;
    const str = k >= 100 ? Math.round(k).toString() : k.toFixed(1).replace(/\.0$/, '');
    return `${str}k`;
  }
  if (n < 1_000_000_000) {
    const m = n / 1_000_000;
    return `${m.toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  const b = n / 1_000_000_000;
  return `${b.toFixed(2).replace(/\.?0+$/, '')}B`;
}

/**
 * Normalize a session usage summary / live usage object.
 * `displayTokens` is ALWAYS the cumulative total (input + output), matching the
 * dashboard ✓; `netTokens` carries the old net formula for the subline.
 */
export function normalizeTokenUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const inputTokens = Math.max(0, Number(raw.inputTokens ?? 0) || 0);
  const outputTokens = Math.max(0, Number(raw.outputTokens ?? 0) || 0);
  const cacheReadTokens = Math.max(0, Number(raw.cacheReadTokens ?? 0) || 0);
  const cacheWriteTokens = Math.max(0, Number(raw.cacheWriteTokens ?? 0) || 0);
  const hasTotal = raw.totalTokens !== undefined && raw.totalTokens !== null && Number.isFinite(Number(raw.totalTokens));
  const totalTokens = hasTotal
    ? Math.max(0, Number(raw.totalTokens))
    : inputTokens + outputTokens;
  const hasNetTokens =
    raw.netTokens !== undefined &&
    raw.netTokens !== null &&
    Number.isFinite(Number(raw.netTokens));
  const legacyNet = Math.max(0, inputTokens - cacheReadTokens) + outputTokens;
  const netTokens = hasNetTokens ? Math.max(0, Number(raw.netTokens)) : legacyNet;
  const rounds = Math.max(0, Number(raw.rounds ?? 0) || 0);
  const estimatedInputTokens = Math.max(0, Number(raw.estimatedInputTokens ?? 0) || 0);
  const estimatedOutputTokens = Math.max(0, Number(raw.estimatedOutputTokens ?? 0) || 0);
  if (totalTokens <= 0 && legacyNet <= 0) return null;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    netTokens,
    /** Headline value: cumulative total (input + output), same as card/panel. */
    displayTokens: totalTokens,
    hasNetTokens,
    rounds,
    estimatedInputTokens,
    estimatedOutputTokens,
  };
}

function zeroAcc() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    rounds: 0,
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
  };
}

function nonNeg(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Cumulative usage tracker:
 *   view = base (server-confirmed cumulative) + pending (live round deltas
 *   received after that snapshot); lastRound = most recent single-round delta
 *   (secondary "本轮" readout).
 */
export function createUsageTracker() {
  return { base: zeroAcc(), pending: zeroAcc(), lastRound: null };
}

function displayedAccumulator(tracker) {
  const b = tracker.base;
  const p = tracker.pending;
  return {
    inputTokens: b.inputTokens + p.inputTokens,
    outputTokens: b.outputTokens + p.outputTokens,
    cacheReadTokens: b.cacheReadTokens + p.cacheReadTokens,
    cacheWriteTokens: b.cacheWriteTokens + p.cacheWriteTokens,
    rounds: b.rounds + p.rounds,
    estimatedInputTokens: b.estimatedInputTokens + p.estimatedInputTokens,
    estimatedOutputTokens: b.estimatedOutputTokens + p.estimatedOutputTokens,
  };
}

/** Apply an authoritative server cumulative snapshot (card fetch / delegateStatsUpdate). */
export function applyServerUsage(tracker, raw) {
  const next = normalizeTokenUsage(raw);
  if (!next) return false;
  const wasEmpty = tracker.base.inputTokens === 0 && tracker.base.outputTokens === 0 &&
    tracker.pending.inputTokens === 0 && tracker.pending.outputTokens === 0;
  const cur = displayedAccumulator(tracker);
  const server = {
    inputTokens: next.inputTokens,
    outputTokens: next.outputTokens,
    cacheReadTokens: next.cacheReadTokens,
    cacheWriteTokens: next.cacheWriteTokens,
    rounds: next.rounds,
    estimatedInputTokens: next.estimatedInputTokens,
    estimatedOutputTokens: next.estimatedOutputTokens,
  };
  tracker.base = server;
  // A server snapshot that is behind the live display (race: ws frame arrived
  // before the jsonl write it summarizes) must not lower the visible total —
  // keep the positive difference as pending.
  tracker.pending = {
    inputTokens: wasEmpty ? 0 : Math.max(0, cur.inputTokens - server.inputTokens),
    outputTokens: wasEmpty ? 0 : Math.max(0, cur.outputTokens - server.outputTokens),
    cacheReadTokens: wasEmpty ? 0 : Math.max(0, cur.cacheReadTokens - server.cacheReadTokens),
    cacheWriteTokens: wasEmpty ? 0 : Math.max(0, cur.cacheWriteTokens - server.cacheWriteTokens),
    rounds: wasEmpty ? 0 : Math.max(0, cur.rounds - server.rounds),
    estimatedInputTokens: wasEmpty ? 0 : Math.max(0, cur.estimatedInputTokens - server.estimatedInputTokens),
    estimatedOutputTokens: wasEmpty ? 0 : Math.max(0, cur.estimatedOutputTokens - server.estimatedOutputTokens),
  };
  return true;
}

/** Apply one live per-round `usageUpdate` delta (inputTokens/outputTokens of that round). */
export function applyRoundUsage(tracker, delta) {
  if (!delta || typeof delta !== 'object') return false;
  const inTok = nonNeg(delta.inputTokens);
  const outTok = nonNeg(delta.outputTokens);
  const crTok = nonNeg(delta.cacheReadTokens);
  const cwTok = nonNeg(delta.cacheWriteTokens);
  if (inTok === 0 && outTok === 0) return false;
  const p = tracker.pending;
  p.inputTokens += inTok;
  p.outputTokens += outTok;
  p.cacheReadTokens += crTok;
  p.cacheWriteTokens += cwTok;
  p.rounds += 1;
  tracker.lastRound = {
    inputTokens: inTok,
    outputTokens: outTok,
    total: inTok + outTok,
  };
  return true;
}

/** Normalized usage view for rendering (null when nothing has been recorded yet). */
export function trackerUsage(tracker) {
  if (!tracker) return null;
  const a = displayedAccumulator(tracker);
  return normalizeTokenUsage({
    inputTokens: a.inputTokens,
    outputTokens: a.outputTokens,
    cacheReadTokens: a.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens,
    totalTokens: a.inputTokens + a.outputTokens,
    netTokens: Math.max(0, a.inputTokens - a.cacheReadTokens) + a.outputTokens,
    rounds: a.rounds,
    estimatedInputTokens: a.estimatedInputTokens,
    estimatedOutputTokens: a.estimatedOutputTokens,
  });
}

/** Most recent single-round delta total (for 「本轮 Y」); null when none seen. */
export function trackerLastRound(tracker) {
  return tracker && tracker.lastRound ? tracker.lastRound : null;
}

/** Convert a normalized usage into a base accumulator (test/seed helper). */
export function usageAccumulatorFrom(usage, estimatedInput = 0, estimatedOutput = 0) {
  if (!usage) return null;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    rounds: usage.rounds || 0,
    estimatedInputTokens: estimatedInput || 0,
    estimatedOutputTokens: estimatedOutput || 0,
  };
}
