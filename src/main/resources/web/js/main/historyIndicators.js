// main.js 抽取(FE组件化批次七 2026-09-28):history 指示器族 模块(行为保持)。
import { chatViews, activeView } from '../chatView.js';
import { t } from '../i18n.js';

function targetPrimaryChat() {
  return chatViews.primary?.dom?.chat || activeView?.dom?.chat;
}

// --- History pagination indicators ---
function setLoaderContent(loader) {
  const spinner = document.createElement('div');
  spinner.className = 'history-spinner';
  const label = document.createElement('span');
  label.textContent = t('chat.loading');
  loader.replaceChildren(spinner, label);
}

function ensureHistoryLoader(chat) {
  let loader = chat.querySelector(':scope > .history-loader');
  if (!loader) {
    loader = document.createElement('div');
    loader.className = 'history-loader';
    setLoaderContent(loader);
    loader.style.visibility = 'hidden';
    chat.prepend(loader);
  }
  return loader;
}

// ── 面向**任意聊天容器**的同一条指示器（delegate 窗口显示批 2026-12-14）────────
// 作者令：「上滑加载消息的时候 不要做第二套设计，和主会话的spinner保持一致」。
// 主会话的这一条 = `.history-loader` + `.history-spinner`（本文件 setLoaderContent）。
// 子代理弹窗此前自画了一支按钮文案（`.bgagent-load-more-btn`「正在加载更早的消息…」），
// 那是第二套设计。这里把**同一份 DOM 与同一个函数**开到容器入参上：弹窗传入自己的
// 聊天容器即得同一枚 spinner —— 不复制 DOM、不复制样式、不另起组件。
/** 在指定聊天容器里显示「加载更早消息」的等待指示（与主会话同一枚 spinner）。 */
export function showHistoryLoaderIn(chat) {
  if (!chat) return;
  const loader = ensureHistoryLoader(chat);
  setLoaderContent(loader);
  loader.dataset.nfHistoryState = 'loading';
  loader.style.visibility = 'visible';
}

/** 在指定聊天容器里收起等待指示（保留可见的「没有更多」面）。 */
export function hideHistoryLoaderIn(chat) {
  if (!chat) return;
  const loader = chat.querySelector(':scope > .history-loader');
  if (!(loader instanceof HTMLElement)) return;
  // 只保留「没有更多」终态面（state=end）；失败态面（state=failed，同样带
  // `.history-end` 文本）应能被收起 —— 迟到帧放行后由主处理器收面并落新行。
  if (loader.dataset.nfHistoryState === 'end') return;
  loader.dataset.nfHistoryState = 'idle';
  loader.style.visibility = 'hidden';
  // #5250：初载/对账窗把同一条 loader 暂挂到流尾（见 showInitialHistoryLoadingIn）；
  // 收起时归位到规范位（首个子节点），否则后续 append 的行会排在隐藏的 36px loader
  // 之后留一条空档。
  if (chat.firstElementChild !== loader) chat.prepend(loader);
}

/**
 * 初载/对账等待指示（#5250 reload-vanish 批 2026-12-17）：复用同一条 `.history-loader`
 * （同一 DOM / 同一 `t('chat.loading')` 令牌 / 同一 CSS，无第二套设计），但挂到聊天流
 * 末尾 —— 缓存快照已铺满视口且贴底时，顶部那枚在视口外，用户看不到任何「载入中」。
 * 只用于「已有内容」的初载/对账窗；空线程仍走顶部 showHistoryLoader()。
 */
export function showInitialHistoryLoadingIn(chat) {
  if (!chat) return;
  const loader = ensureHistoryLoader(chat);
  if (chat.lastElementChild !== loader) chat.append(loader);
  setLoaderContent(loader);
  loader.dataset.nfHistoryState = 'loading';
  loader.style.visibility = 'visible';
}

/**
 * 失败面：同一条 `.history-loader` 行，只把内容换成「加载失败 · 点击重试」文本
 * （零第二套版式：仍是这一行、这个字号、这个位置），点整行重试。
 */
export function showHistoryLoadFailedIn(chat, label, onRetry) {
  if (!chat) return;
  const loader = ensureHistoryLoader(chat);
  const text = document.createElement('span');
  text.className = 'history-end';
  text.textContent = label;
  text.setAttribute('role', 'button');
  text.tabIndex = 0;
  const retry = () => { if (typeof onRetry === 'function') onRetry(); };
  text.addEventListener('click', retry);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); retry(); }
  });
  loader.replaceChildren(text);
  loader.dataset.nfHistoryState = 'failed';
  loader.style.visibility = 'visible';
}

// 到顶文案三态（裁定 ⑧）：无缺口 → 现有「— 没有更多消息 —」；更早被裁 → N 条；
// 上线前已裁且无法推算 → 数量未知（不编造精确数字）。旧帧无字段 = 旧文案。
function historyEndText(meta) {
  if (meta && meta.lostBeforeUnknown === true) return t('chat.historyLostUnknown');
  const lost = meta && meta.lostBefore;
  if (typeof lost === 'number' && lost > 0) return t('chat.historyLostBefore', { n: lost });
  return t('chat.noMoreMessages');
}

/** 在指定聊天容器里显示「已加载全部消息」（主会话同一 `.history-end` 面）。 */
export function showHistoryEndIn(chat, meta) {
  if (!chat) return;
  const loader = ensureHistoryLoader(chat);
  const end = document.createElement('span');
  end.className = 'history-end';
  end.textContent = historyEndText(meta);
  if (meta && meta.lostBeforeUnknown === true) end.dataset.lostBeforeUnknown = '1';
  else if (meta && typeof meta.lostBefore === 'number') end.dataset.lostBefore = String(meta.lostBefore);
  loader.replaceChildren(end);
  loader.dataset.nfHistoryState = 'end';
  loader.style.visibility = 'visible';
}

export function showHistoryLoader() {
  showHistoryLoaderIn(targetPrimaryChat());
}

/**
 * 顶部位（规范位）的加载指示：把同一条 `.history-loader` 归位到首个子节点并显示。
 * 用于「加载更早消息」（上滑补页）——补页挂载腿按 `loader.after(container)` 把旧页
 * 插在 loader 之后，依赖 loader 在首位的规范位；初载对账窗可能把它暂挂到了流尾
 * （showInitialHistoryLoadingIn），补页入口必须先归位，不能把旧页接到流尾。
 */
export function showHistoryLoaderAtTop() {
  const chat = targetPrimaryChat();
  if (!chat) return;
  const loader = ensureHistoryLoader(chat);
  if (chat.firstElementChild !== loader) chat.prepend(loader);
  setLoaderContent(loader);
  loader.dataset.nfHistoryState = 'loading';
  loader.style.visibility = 'visible';
}

/** 主会话容器可见失败态（P1-1：超时/重试耗尽后显示「加载失败 · 点击重试」）。 */
export function showHistoryLoadFailed(label, onRetry) {
  showHistoryLoadFailedIn(targetPrimaryChat(), label, onRetry);
}

export function hideHistoryLoader() {
  // 收窄批（delegate 窗口显示批 2026-12-14）：指示器现在也存在于子代理弹窗自己的
  // 聊天容器里，主会话的「收指示器」不能顺手动它 —— 改为主会话容器定向。
  hideHistoryLoaderIn(targetPrimaryChat());
}

export function showHistoryEnd(meta) {
  const pv = chatViews.primary;
  showHistoryEndIn(targetPrimaryChat(), meta || pv?.pagination || activeView?.pagination);
}

export function clearHistoryIndicators() {
  const chat = targetPrimaryChat();
  if (!chat) return;
  chat.querySelectorAll('.history-loader, .history-end').forEach(el => el.remove());
  ensureHistoryLoader(chat);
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
