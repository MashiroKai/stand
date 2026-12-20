// chat/historyPagination.js — Request-ID + view-generation matched history pagination helper.
// Ensures late/out-of-order frames (A -> B -> A), timeouts, disconnects, and server errors
// never clobber existing rows/cache, never advance the cursor, and never show a false end.

import { sendWs } from '../ws.js';
import { matchHistoryResponseState } from './historyMatch.js';
// #5519 批 1b（2026-12-19）：保留窗常量与 historyEndKind 单一源迁到共享组件
// `chat/historyStatus.js`；这里只做 re-export 兼容（既有调用方/文档引用不变）。
import { HISTORY_RETENTION_WINDOW, historyEndKind } from './historyStatus.js';
export { HISTORY_RETENTION_WINDOW, historyEndKind };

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

  const baseTimeoutMs = (typeof window !== 'undefined' && Number(window.__NF_HISTORY_TIMEOUT_MS) > 0)
    ? Number(window.__NF_HISTORY_TIMEOUT_MS)
    : DEFAULT_REQUEST_TIMEOUT_MS;
  // P1-1（2026-12-16 弱网自适应）：重试轮次越多给越宽的等待（×1 / ×1.5 / ×2），
  // 避免弱网下刚发出的重试被同一紧超时再次打断；首轮保持基础值不变。
  const timeoutMs = Math.round(baseTimeoutMs * (1 + Math.min(pag.retryCount || 0, 2) * 0.5));

  pag.activeRequestTimer = setTimeout(() => {
    if (view.pagination !== pag || pag.viewGen !== expectedGen || pag.activeRequestId !== requestId) return;
    pag.activeRequestTimer = null;
    pag.activeRequestId = null;
    // 超时放弃 ≠ 丢弃（#5250 reload-vanish 批 2026-12-17）：记下这枚「最新一次请求」
    // 的 requestId / 游标 —— 它若之后迟到，matchHistoryResponse 仍放行恢复（见
    // chat/historyMatch.js）；被更新请求取代的旧帧照旧丢弃。
    pag.lastTimedOutRequestId = requestId;
    pag.lastTimedOutCursor = pag.activeRequestCursor;
    const willRetry = !!(hooks.onRetry && (pag.retryCount || 0) < MAX_AUTO_RETRIES);
    // 不要静默隐藏 loading：仍有自动重试时保持 loading 指示可见（重试定时器到点续跑）；
    // 重试耗尽才交还 onFailed 显示可见失败态（含手动重试）。
    pag.loading = willRetry;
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
    try { hooks.onTimeout?.(view, sessionId, requestId, opts, willRetry); } catch (_) {}
    if (willRetry) {
      const scheduled = scheduleHistoryRetry(view, sessionId, opts, hooks);
      if (!scheduled) {
        pag.loading = false;
        pag.pendingInitialLoad = false;
        pag.pendingReconcile = false;
        try { hooks.onFailed?.(view, sessionId, requestId, opts); } catch (_) {}
      }
    } else {
      pag.loading = false;
      try { hooks.onFailed?.(view, sessionId, requestId, opts); } catch (_) {}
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
  // 指数退避 + 上限（弱网自适应）：base, base×2, base×4 ... 封顶 max(base*4, 5000ms)
  // 避免固定间隔在拥堵链路上制造重试风暴；单测注入的小基数（100ms）仍保持 100/200。
  const exp = baseDelay * Math.pow(2, pag.retryCount - 1);
  const maxDelay = Math.max(baseDelay * 4, 5000);
  const delay = Math.min(exp, maxDelay);

  pag.retryTimer = setTimeout(() => {
    if (view.pagination !== pag || pag.viewGen !== expectedGen || view.sessionId !== sessionId) return;
    pag.retryTimer = null;
    // 已有在飞请求（非超时空闲态）才跳过——loading 在等待重试期间保持 true，不能作为判据。
    if (pag.activeRequestId) return;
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
  if (!matchHistoryResponseState(pag, msg, view?.sessionId)) return false;
  clearPaginationTimers(pag);
  return true;
}

export function releaseInFlightPagination(view, onRelease) {
  const pag = view?.pagination;
  if (!pag) return;
  const hadInFlight = !!(pag.loading || pag.activeRequestId || pag.activeRequestTimer || pag.retryTimer);
  clearPaginationTimers(pag);
  pag.activeRequestId = null;
  pag.loading = false;
  pag.lastTimedOutRequestId = null;
  pag.lastTimedOutCursor = null;
  if (hadInFlight) {
    try { onRelease?.(); } catch (_) {}
  }
}
