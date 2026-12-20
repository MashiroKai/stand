// main/historyIndicators.js — 主聊天容器的历史状态指示入口。
// #5519 批 1b（2026-12-19）：指示器族（DOM / CSS 单源 / 保留窗判据）整体收口到
// `chat/historyStatus.js` 共享组件（主聊天 / 好友 / 群聊 / 子代理弹窗同一份）。
// 本文件只剩「主聊天容器寻址 + 既有导出名兼容」这一层薄封装 —— 禁第二份 DOM/样式。
import { chatViews, activeView } from '../chatView.js';
import {
  ensureHistoryStatusIn,
  showHistoryLoadingIn,
  showHistoryFailedIn,
  showHistoryEndIn as showHistoryEndStatusIn,
  hideHistoryStatusIn,
} from '../chat/historyStatus.js';

function targetPrimaryChat() {
  return chatViews.primary?.dom?.chat || activeView?.dom?.chat;
}

// ── 面向任意聊天容器的同一条指示器（delegate 窗口显示批 2026-12-14）────────
// 作者令：「上滑加载消息的时候 不要做第二套设计，和主会话的spinner保持一致」。
// 现在这同一份 DOM 也开到好友 / 群聊会话（`js/messages.js` 直接调共享组件）。
/** 在指定聊天容器里显示「加载更早消息」的等待指示（与主会话同一枚 spinner）。 */
export function showHistoryLoaderIn(chat) {
  showHistoryLoadingIn(chat, { position: 'keep' });
}

/** 在指定聊天容器里收起等待指示（保留可见的「没有更多」面）。 */
export function hideHistoryLoaderIn(chat) {
  hideHistoryStatusIn(chat);
}

/**
 * 初载/对账等待指示（#5250 reload-vanish 批 2026-12-17）：复用同一条 `.history-loader`
 * （同一 DOM / 同一 `t('chat.loading')` 令牌 / 同一 CSS，无第二套设计），但挂到聊天流
 * 末尾 —— 缓存快照已铺满视口且贴底时，顶部那枚在视口外，用户看不到任何「载入中」。
 * 只用于「已有内容」的初载/对账窗；空线程仍走顶部 showHistoryLoader()。
 */
export function showInitialHistoryLoadingIn(chat) {
  showHistoryLoadingIn(chat, { position: 'last' });
}

/**
 * 失败面：同一条 `.history-loader` 行，同族文字 + 行内「重试」（共享组件单源），
 * 点整行重试。`label` 入参随批 1b 退役（文案由组件统一取 locale）。
 */
export function showHistoryLoadFailedIn(chat, onRetry) {
  showHistoryFailedIn(chat, onRetry);
}

/**
 * 在指定聊天容器里显示到顶面（共享组件同一 `.history-end` 面，禁第二份 DOM/样式）。
 * `meta`（可选）= 分页元数据对象（#5529 归档三态裁定：lostBefore / lostBeforeUnknown
 * 优先）或纯 total 数字（#5519 批 1 historyEndKind 启发式）；判据单源在
 * chat/historyStatus.js showHistoryEndIn。
 */
export function showHistoryEndIn(chat, meta) {
  showHistoryEndStatusIn(chat, meta);
}

export function showHistoryLoader() {
  showHistoryLoadingIn(targetPrimaryChat(), { position: 'keep' });
}

/**
 * 顶部位（规范位）的加载指示：把同一条 `.history-loader` 归位到首个子节点并显示。
 * 用于「加载更早消息」（上滑补页）——补页挂载腿按 `loader.after(container)` 把旧页
 * 插在 loader 之后，依赖 loader 在首位的规范位；初载对账窗可能把它暂挂到了流尾
 * （showInitialHistoryLoadingIn），补页入口必须先归位，不能把旧页接到流尾。
 */
export function showHistoryLoaderAtTop() {
  showHistoryLoadingIn(targetPrimaryChat(), { position: 'first' });
}

/** 主会话容器可见失败态（P1-1：超时/重试耗尽后显示同族失败面 + 行内重试）。 */
export function showHistoryLoadFailed(onRetry) {
  showHistoryFailedIn(targetPrimaryChat(), onRetry);
}

export function hideHistoryLoader() {
  // 收窄批（delegate 窗口显示批 2026-12-14）：指示器现在也存在于子代理弹窗自己的
  // 聊天容器里，主会话的「收指示器」不能顺手动它 —— 改为主会话容器定向。
  hideHistoryStatusIn(targetPrimaryChat());
}

export function showHistoryEnd(meta) {
  // #5529 合入：调用方可显式传分页元数据（含归档三态字段）；缺省时取主会话 /
  // 当前视图的 pagination —— 纯数字 total（旧调用方）同样兼容。
  const pv = chatViews.primary;
  showHistoryEndIn(targetPrimaryChat(), meta || pv?.pagination || activeView?.pagination);
}

export function clearHistoryIndicators() {
  const chat = targetPrimaryChat();
  if (!chat) return;
  chat.querySelectorAll('.history-loader, .history-end').forEach(el => el.remove());
  ensureHistoryStatusIn(chat);
}

// --- 初载骨架卡（audit ②27，2026-10-25）→ 已整件退役（作者令 2026-11-05 12:28）---
// 作者逐字：「我们目前的逻辑是通过一个卡片来显示加载过程 进来就应该是加载好的
// 这个占位逻辑多余了」。实拍（IMG_1744）形态 = 4 条大圆角占位泡（i=1 红色侧 =
// 用户位绿泡）+ 渐变 shimmer，挂在聊天流顶部。
//
// 🔴 根因（本条是真 bug，不只是冗余）：挂载腿（sidebar.js renderMessages 的
// `else if (sid)` 支）在**每次重渲**都挂一次，而摘除只发生在 historyPage 帧
// ⇒ 已经渲染出真消息的会话在重渲后「占位泡与真内容同框」，且若此后没有新的
// historyPage 帧到达，占位**永不退场**（作者实拍即此形态：上面 4 个空泡，下面
// 是真实对话）。
//
// 退役处理：形态删除，三档判据保留 —— 线程**真空**（真正一条消息都还没渲染）
// 时给一条既有细加载行 `.history-loader`（spinner + 「加载中…」，非卡片/非气泡
// 形态，与翻页加载同一个件）；有内容时零占位；失败态与空态各有自己的面
// （.fm-list-error / 各面空态），不吃本条。
