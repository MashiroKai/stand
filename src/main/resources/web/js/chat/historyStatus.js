// chat/historyStatus.js — #5519 批 1b（2026-12-19）：历史状态指示统一组件。
//
// 单一实现：主聊天 / 好友会话 / 群聊会话（同为 `.history-loader` 一行）/ 子代理弹窗
// 共用这一份 DOM 与 css/chat.css 里同一套规则（`.history-loader` / `.history-spinner`
// / `.history-label` / `.history-end` / `.history-retry`）。
//
// 四种状态（所有会话种类同 DOM、同视觉）：
//   loading  `.history-loader[data-nf-history-state="loading"]`
//              > `.history-spinner` + `<span class="history-label">加载中...</span>`
//              （细字分隔线样式 = 主聊天到顶提示同族，不是按钮）
//   end      `.history-loader[data-nf-history-state="end"]`
//              > `.history-end[data-nf-history-end="start|retention"]`（批 1 的两句到顶文案）
//   failed   `.history-loader[data-nf-history-state="failed"]`
//              > `.history-end[role="button"]`「加载失败 · <span class="history-retry">重试</span>」
//              （同族文字 + 行内重试，点整行也可重试）
//   idle     无可见指示：hideHistoryStatusIn（隐藏保留节点，主聊天旧语义）或
//            removeHistoryStatusIn（整件移除，社交流）
//
// 第二套设计禁令：任何会话不得再自画「加载更早消息」按钮行 / 自写 CSS 规则。
// 保留窗常量与到底判据 historyEndKind 也是本文件单一源，historyPagination.js 只做
// re-export 兼容。

import { t } from '../i18n.js';

// #5519：主聊天保留窗上限的默认值（后端 SessionStore.MaxStoredUiMessages 缺省 1600；
// 服务端帧不带这个上限字段）。当 offset===0 && !hasMore 且 total>=1600 时，说明回放档
// 很可能已被前裁 ⇒ 不能用「没有更多消息」冒充「已到最早一条」，改为诚实提示
// 「更早的消息需要归档接口」。#5317 B2 落地后服务端会带 archivedCount/lostBefore，
// 届时以服务端字段为准。
export const HISTORY_RETENTION_WINDOW = 1600;

/** 到底提示的种类：'retention' = 保留窗顶端（可能还有更早），'start' = 真到最早一条。 */
export function historyEndKind(total) {
  return Number(total) >= HISTORY_RETENTION_WINDOW ? 'retention' : 'start';
}

function setLoadingContent(loader) {
  const spinner = document.createElement('div');
  spinner.className = 'history-spinner';
  const label = document.createElement('span');
  label.className = 'history-label';
  label.textContent = t('chat.loading');
  loader.replaceChildren(spinner, label);
}

/** 取（或创建并置顶）容器直属的 `.history-loader` 行 —— 同一 DOM 单点。 */
export function ensureHistoryStatusIn(container) {
  if (!container) return null;
  let loader = container.querySelector(':scope > .history-loader');
  if (!loader) {
    loader = document.createElement('div');
    loader.className = 'history-loader';
    setLoadingContent(loader);
    loader.style.visibility = 'hidden';
    container.prepend(loader);
  }
  return loader;
}

/**
 * 「加载中」状态（所有会话同一枚 spinner + `chat.loading` 细字行）。
 * `position`：
 *   'first'（默认）—— 归位首个子节点（上滑补页 / 社交会话滚顶加载）；
 *   'last'  —— 暂挂流尾（主聊天初载/对账窗，贴底时也在视口内，见 #5250）；
 *   'keep'  —— 不挪位置（主聊天既有 `showHistoryLoaderIn` 语义）。
 */
export function showHistoryLoadingIn(container, { position = 'first' } = {}) {
  if (!container) return null;
  const loader = ensureHistoryStatusIn(container);
  if (position === 'last') {
    if (container.lastElementChild !== loader) container.append(loader);
  } else if (position === 'first') {
    if (container.firstElementChild !== loader) container.prepend(loader);
  }
  setLoadingContent(loader);
  loader.dataset.nfHistoryState = 'loading';
  loader.style.visibility = 'visible';
  return loader;
}

/**
 * 失败状态：同一条 `.history-loader` 行里放 `.history-end[role="button"]`——
 * 同族文字 `chat.historyLoadFailed` + 行内 `chat.retry`（`.history-retry`），点整行重试。
 */
export function showHistoryFailedIn(container, onRetry) {
  if (!container) return null;
  const loader = ensureHistoryStatusIn(container);
  const text = document.createElement('span');
  text.className = 'history-end';
  text.setAttribute('role', 'button');
  text.tabIndex = 0;
  const retry = document.createElement('span');
  retry.className = 'history-retry';
  retry.textContent = t('chat.retry');
  text.replaceChildren(document.createTextNode(`${t('chat.historyLoadFailed')} · `), retry);
  const run = () => { if (typeof onRetry === 'function') onRetry(); };
  text.addEventListener('click', run);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(); }
  });
  loader.replaceChildren(text);
  loader.dataset.nfHistoryState = 'failed';
  loader.style.visibility = 'visible';
  return loader;
}

/**
 * 到顶状态（同一 `.history-end` 面，#5519 批 1 启发式 + #5529 归档三态裁定合入）：
 *   · meta 带归档元数据（裁定 ⑧）：lostBeforeUnknown ⇒ 「已无法恢复（数量未知）」；
 *     lostBefore > 0 ⇒ 「更早的 N 条已无法恢复」；并把对应 dataset 落在面上；
 *   · 无归档元数据（旧会话 / 纯 total 数字 / meta.total）：走 historyEndKind 启发式 ——
 *     total >= HISTORY_RETENTION_WINDOW ⇒ 保留窗顶端（更早的消息需要归档接口）；
 *     否则（或 total 缺省）⇒ 真到最早一条（没有更多消息）。
 * 入参兼容三种形态：分页元数据对象（含 total/lostBefore/lostBeforeUnknown）、
 * 纯 total 数字（旧调用方）、undefined。
 */
export function showHistoryEndIn(container, meta) {
  if (!container) return null;
  const loader = ensureHistoryStatusIn(container);
  const end = document.createElement('span');
  end.className = 'history-end';
  let text = null;
  if (meta && typeof meta === 'object') {
    // #5529 三态（裁定 ⑧）：响应带归档元数据时以服务端字段为准，不编造数字。
    if (meta.lostBeforeUnknown === true) {
      text = t('chat.historyLostUnknown');
      end.dataset.lostBeforeUnknown = '1';
    } else if (typeof meta.lostBefore === 'number' && meta.lostBefore > 0) {
      text = t('chat.historyLostBefore', { n: meta.lostBefore });
      end.dataset.lostBefore = String(meta.lostBefore);
    }
  }
  if (text == null) {
    const total = typeof meta === 'number' ? meta : meta && typeof meta.total === 'number' ? meta.total : undefined;
    const kind = historyEndKind(total);
    text = t(kind === 'retention' ? 'chat.historyRetentionTop' : 'chat.noMoreMessages');
    end.dataset.nfHistoryEnd = kind;
  }
  end.textContent = text;
  loader.replaceChildren(end);
  loader.dataset.nfHistoryState = 'end';
  loader.style.visibility = 'visible';
  return loader;
}

/**
 * 收起状态（主聊天旧语义）：只保留「没有更多」终态面（state=end）；其余隐藏归位首位
 * （#5250：初载窗把同一条 loader 暂挂流尾，收起时归位，否则后续 append 的行排在
 * 隐藏的 36px loader 之后留空档）。失败态面应能被收起（迟到帧放行后收面落新行）。
 */
export function hideHistoryStatusIn(container) {
  if (!container) return;
  const loader = container.querySelector(':scope > .history-loader');
  if (!(loader instanceof HTMLElement)) return;
  if (loader.dataset.nfHistoryState === 'end') return;
  loader.dataset.nfHistoryState = 'idle';
  loader.style.visibility = 'hidden';
  if (container.firstElementChild !== loader) container.prepend(loader);
}

/** 整件移除容器里的历史状态行（社交会话 idle：不占位、不留 36px 空档）。 */
export function removeHistoryStatusIn(container) {
  if (!container) return;
  container.querySelectorAll(':scope > .history-loader').forEach((el) => el.remove());
}
