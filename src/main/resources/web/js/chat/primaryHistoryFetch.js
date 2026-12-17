// chat/primaryHistoryFetch.js — 主会话历史取数的共享入口（初载/对账/补页/重连）。
//
// #5250（reload-vanish 批 2026-12-17）：从 main.js 抽出 fetchPrimaryHistory /
// showPrimaryHistoryFailure，让 sidebar.js 的初载腿与 main.js 的补页/重连腿共用
// 同一套 hooks —— onRetry（自动重发）/ onFailed（可见失败态「加载失败 · 点击重试」）/
// onTimeout（仍有重试时保持 loader 可见）。旧实现里 sidebar 初载腿只挂了
// `onTimeout → hideHistoryLoader()`：超时后无重试、无失败态、迟到帧被丢弃 ⇒ 缓存
// 旧快照/空白永久滞留。主会话补页腿（fetchPrimaryHistory 既有语义，#4962）不变。

import state from '../state.js';
import { t } from '../i18n.js';
import { showHistoryLoader, showHistoryLoadFailed } from '../main/historyIndicators.js';
import { sendTrackedGetHistory } from './historyPagination.js';

export function showPrimaryHistoryFailure(view, sid, retryOpts) {
  if (!view || !view.pagination || view.sessionId !== sid) return;
  showHistoryLoadFailed(t('bgagent.historyLoadFailed'), () => {
    if (view.sessionId !== sid) return;
    view.pagination.retryCount = 0;
    view.pagination.loading = true;
    if (retryOpts?.beforeIndex == null) {
      // 初载/对账重试：把 pending 标志重新立起来，重试回来的全量帧才会走初载重放
      // （否则 isInitialLoad=false 会被「无进展」守卫当旧帧跳过）。
      view.pagination.pendingInitialLoad = true;
      view.pagination.pendingReconcile = true;
    } else {
      view.pagination.pendingReconcile = false;
    }
    showHistoryLoader();
    fetchPrimaryHistory(view, sid, retryOpts);
  });
}

/** 主会话历史取数（初载 / 对账 / 补页 / 重连共用；带自动重试 + 可见失败态 hooks）。 */
export function fetchPrimaryHistory(view, sid, opts = {}) {
  if (!view?.pagination || !sid) return null;
  if (opts.beforeIndex != null) {
    view.pagination.loading = true;
    showHistoryLoader();
  }
  return sendTrackedGetHistory(view, sid, opts, {
    onTimeout: (_v, _sid, _rid, _opts, willRetry) => {
      if (willRetry) showHistoryLoader(); // 保持 loading 可见，不静默隐藏
    },
    onFailed: (v, targetSid, _rid, retryOpts) => {
      if (state.activeSessionId !== targetSid || v.sessionId !== targetSid) return;
      showPrimaryHistoryFailure(v, targetSid, retryOpts);
    },
    onRetry: (v, targetSid, retryOpts) => {
      if (state.activeSessionId !== targetSid || v.sessionId !== targetSid) return;
      if (retryOpts.beforeIndex != null && (!v.pagination.hasMore || v.pagination.offset <= 0)) return;
      fetchPrimaryHistory(v, targetSid, retryOpts);
    },
  });
}
