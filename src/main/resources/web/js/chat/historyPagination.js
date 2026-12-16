// chat/historyPagination.js — Request-ID + view-generation matched history pagination helper.
// Ensures late/out-of-order frames (A -> B -> A), timeouts, disconnects, and server errors
// never clobber existing rows/cache, never advance the cursor, and never show a false end.

import { sendWs } from '../ws.js';

let _historyReqSeq = 0;
const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_RETRY_DELAY_MS = 600;
export const MAX_AUTO_RETRIES = 2;

export function clearPaginationTimers(pag) {
  if (!pag) return;
  if (pag.activeRequestTimer) {
    clearTimeout(pag.activeRequestTimer);
    pag.activeRequestTimer = null;
  }
  if (pag.retryTimer) {
    clearTimeout(pag.retryTimer);
    pag.retryTimer = null;
  }
}

export function sendTrackedGetHistory(view, sessionId, opts = {}, hooks = {}) {
  if (!view?.pagination || !sessionId) return null;
  const pag = view.pagination;
  clearPaginationTimers(pag);

  const requestId = `hp-${++_historyReqSeq}`;
  const expectedGen = pag.viewGen;
  pag.activeRequestId = requestId;
  pag.activeRequestCursor = opts.beforeIndex ?? null;

  const timeoutMs = (typeof window !== 'undefined' && Number(window.__NF_HISTORY_TIMEOUT_MS) > 0)
    ? Number(window.__NF_HISTORY_TIMEOUT_MS)
    : DEFAULT_REQUEST_TIMEOUT_MS;

  pag.activeRequestTimer = setTimeout(() => {
    if (view.pagination !== pag || pag.viewGen !== expectedGen || pag.activeRequestId !== requestId) return;
    pag.activeRequestTimer = null;
    pag.activeRequestId = null;
    pag.loading = false;
    const willRetry = !!(hooks.onRetry && (pag.retryCount || 0) < MAX_AUTO_RETRIES);
    // 手机端上滑刷不出历史（2026-12-16 复发）：初载/对账的 settle 标志
    // （pendingInitialLoad / pendingReconcile）只由匹配的 historyPage 帧清零，
    // 而超时放弃后迟到的帧会被 matchHistoryResponse 按 requestId 拒绝 ⇒
    // 若超时只清 activeRequestId/loading，标志永久残留，_primScrollGate 之后
    // 永不再发补页 getHistory。放弃请求（无重试可排）时一并释放这两个标志，
    // 让滚动门与后续补页能自愈。
    if (!willRetry) {
      pag.pendingInitialLoad = false;
      pag.pendingReconcile = false;
    }
    try { hooks.onTimeout?.(view, sessionId, requestId, opts); } catch (_) {}
    if (willRetry) {
      if (!scheduleHistoryRetry(view, sessionId, opts, hooks)) {
        pag.pendingInitialLoad = false;
        pag.pendingReconcile = false;
      }
    }
  }, timeoutMs);

  const payload = {
    type: 'getHistory',
    sessionId,
    requestId,
    ...(opts.limit != null ? { limit: opts.limit } : {}),
    ...(opts.beforeIndex != null ? { beforeIndex: opts.beforeIndex } : {}),
    ...(opts.maxBytes != null ? { maxBytes: opts.maxBytes } : {}),
    ...(opts.knownFingerprint ? { knownFingerprint: opts.knownFingerprint } : {}),
    ...(opts.beforeIndex != null && pag.trimVersion != null
      ? { expectedTrimVersion: pag.trimVersion }
      : {}),
  };
  sendWs(payload);
  return requestId;
}

export function scheduleHistoryRetry(view, sessionId, opts = {}, hooks = {}) {
  if (!view?.pagination || !sessionId) return false;
  const pag = view.pagination;
  if ((pag.retryCount || 0) >= MAX_AUTO_RETRIES) return false;
  if (pag.retryTimer) {
    clearTimeout(pag.retryTimer);
    pag.retryTimer = null;
  }
  pag.retryCount = (pag.retryCount || 0) + 1;
  const expectedGen = pag.viewGen;
  const baseDelay = (typeof window !== 'undefined' && Number(window.__NF_HISTORY_RETRY_DELAY_MS) >= 0)
    ? Number(window.__NF_HISTORY_RETRY_DELAY_MS)
    : DEFAULT_RETRY_DELAY_MS;
  const delay = baseDelay * pag.retryCount;

  pag.retryTimer = setTimeout(() => {
    if (view.pagination !== pag || pag.viewGen !== expectedGen || view.sessionId !== sessionId) return;
    pag.retryTimer = null;
    if (pag.loading) return;
    try { hooks.onRetry?.(view, sessionId, opts); } catch (_) {}
  }, delay);
  return true;
}

/**
 * Validate whether an incoming `historyPage` or `historyPageError` frame belongs to
 * the currently active request on `view`.
 * Returns true if accepted (and clears timers/requestId), false if stale/mismatched.
 */
export function matchHistoryResponse(view, msg) {
  const pag = view?.pagination;
  if (!pag) return false;
  if (msg?.sessionId && view.sessionId && msg.sessionId !== view.sessionId) return false;
  if (pag.activeRequestId) {
    if (!msg?.requestId || pag.activeRequestId !== msg.requestId) return false;
  } else if (msg?.requestId) {
    return false;
  }
  clearPaginationTimers(pag);
  pag.activeRequestId = null;
  if (msg?.type === 'historyPage' && msg?.status !== 'error' && msg?.ok !== false) {
    pag.retryCount = 0;
    pag.activeRequestCursor = null;
  }
  if (typeof msg?.windowVersion === 'number') pag.windowVersion = msg.windowVersion;
  if (typeof msg?.trimVersion === 'number') pag.trimVersion = msg.trimVersion;
  return true;
}

export function releaseInFlightPagination(view, onRelease) {
  const pag = view?.pagination;
  if (!pag) return;
  const hadInFlight = !!(pag.loading || pag.activeRequestId || pag.activeRequestTimer || pag.retryTimer);
  clearPaginationTimers(pag);
  pag.activeRequestId = null;
  pag.loading = false;
  if (hadInFlight) {
    try { onRelease?.(); } catch (_) {}
  }
}
