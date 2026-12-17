// chat/historyMatch.js — historyPage 响应的「过期」判定（零依赖叶子，node 单测直测）。
//
// 从 chat/historyPagination.js 的 matchHistoryResponse 拆出纯数据判据（#5250
// reload-vanish 批 2026-12-17）：historyPagination.js 依赖 ws.js（浏览器环境），
// 判据本身不依赖 DOM/定时器，单独成叶后 tests/history-match-late-frame.test.mjs
// 可在 node 里直接锁住两种「过期」形态。
//
// 两种「过期」必须分清：
//   ① 超时放弃（activeRequestId 已清）后，仍属「最新一次请求」（lastTimedOutRequestId）
//      的迟到**成功** historyPage 帧 → 接受恢复：超时放弃 ≠ 丢弃，迟到的权威帧仍要
//      落账（不再静默丢弃让旧快照/空白永久滞留）。若它是最新一次初载/对账请求
//      （lastTimedOutCursor == null），超时放弃时清掉的 pendingInitialLoad /
//      pendingReconcile 一并还原 —— 否则 main.js 的 isInitialLoad=false 会把全量帧
//      当「无进展」跳过（无缓存时永久空白）。
//   ② 已被更新请求取代的旧请求帧（activeRequestId 指向别的请求，或 requestId 既不是
//      在飞请求也不是最新放弃的那一枚）→ 照旧丢弃，不碰任何状态（A -> B -> A 等）。
//
// 伴随字段（都挂在 view.pagination 上，见 chatView.js resetPagination）：
//   lastTimedOutRequestId / lastTimedOutCursor —— 超时放弃瞬间记下的「最新一次请求」。
//   任一次响应被接受（在飞匹配或迟到恢复）即清空：同一枚请求的帧只放行一次。

/** 成功 historyPage 帧（非 error 旗标）。 */
function isSuccessHistoryPage(msg) {
  return msg?.type === 'historyPage' && msg?.status !== 'error' && msg?.ok !== false;
}

/**
 * 判定并落账一帧 historyPage / historyPageError 的匹配结果（纯数据，无 DOM/定时器）。
 *
 * @param {Record<string, any>} pag  view.pagination
 * @param {Record<string, any>} msg  入站帧
 * @param {string | undefined} viewSessionId  视图当前会话 id
 * @returns {boolean} true = 接受并已更新 pag；false = 过期/不匹配，pag 原样未动
 */
export function matchHistoryResponseState(pag, msg, viewSessionId) {
  if (!pag) return false;
  if (msg?.sessionId && viewSessionId && msg.sessionId !== viewSessionId) return false;

  let lateRecovery = false;
  if (pag.activeRequestId) {
    if (!msg?.requestId || pag.activeRequestId !== msg.requestId) return false;
  } else if (msg?.requestId) {
    const isNewestTimedOut = !!pag.lastTimedOutRequestId && msg.requestId === pag.lastTimedOutRequestId;
    if (!(isNewestTimedOut && isSuccessHistoryPage(msg))) return false;
    lateRecovery = true;
  }

  pag.activeRequestId = null;
  if (isSuccessHistoryPage(msg)) {
    pag.retryCount = 0;
    pag.activeRequestCursor = null;
  }
  if (typeof msg?.windowVersion === 'number') pag.windowVersion = msg.windowVersion;
  if (typeof msg?.trimVersion === 'number') pag.trimVersion = msg.trimVersion;

  if (lateRecovery) {
    // 超时放弃时（#4962 自愈）清掉的初载/对账标志还回来：迟到的全量帧必须走初载
    // 重放，而不是被 main.js 的「无进展」守卫跳过。补页（beforeIndex）请求不动标志。
    if (pag.lastTimedOutCursor == null) {
      pag.pendingInitialLoad = true;
      pag.pendingReconcile = true;
    }
  }
  pag.lastTimedOutRequestId = null;
  pag.lastTimedOutCursor = null;
  return true;
}
