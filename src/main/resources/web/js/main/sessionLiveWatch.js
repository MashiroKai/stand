// bot / temp 现场可视批（2026-12-15 · D2）· 会话级「现场」入口（BU / CU 只读）。
//
// 缺口：browserWatch 快照投影只算 activeAgents 行（Delegate / Flow），bot / temp 主会话
// 不在行集 → 没有「每会话」的现场入口。本模块在 bot / temp 会话头部工具栏放一枚
// monitor 图标钮（nf-ic-btn / data-nf-ic="watch" 族）：
//   · 数据面复用既有 `{type:'liveSessions', agentSessionId}`（handler 已有 filterAgentSid
//     分支；BU target 由 watchableSessionsOf 登记，CU target 由 D3 自动登记）；
//   · 仅当本会话有在线 target 时可点；点击展开轻量列表（复用 liveSessions 行样式），
//     点某行按既有流程索票 → browser-watch / cu-watch 只读 Canvas 页签（background=true：
//     不自动开签、不抢焦点，未读点由 canvas markTabUnread 记账 —— canvas-tab-no-auto 裁定）；
//   · 刷新时机：会话切换、本会话 toolEnd、窗口 focus/可见性变化、8s 轻轮询。
import { sendWs, sendWsIfOpen, onMessage } from '../ws.js';
import { nfIconEl } from '../iconButtons.js';
import { t } from '../i18n.js';
import { placeStandPopover } from '../components/standSelect.js';
import { liveAgentDisplayName, requestCuWatchTicket, cuRowTitle } from './liveSessions.js';

const BUTTON_ID = 'session-live-watch-btn';

let initialized = false;
let btnEl = null;
let menuEl = null;
let activeSid = '';
let activeKind = '';
let targets = [];
let pollTimer = null;
let probeTimer = null;
// BU 索票入口由 bgAgents.js 装配（requestBrowserWatchTicketBackground）——避免
// sessionLiveWatch ↔ bgAgents 的双向 import 环。
let browserWatchRequester = null;

/** 装配缝：bgAgents 把自己的 background 索票函数挂进来（单点消费 browserWatchTicketResult）。 */
export function setBrowserWatchRequester(fn) {
  browserWatchRequester = typeof fn === 'function' ? fn : null;
}

function ensureInit() {
  if (initialized) return;
  initialized = true;
  // 挂载锚点由 botMode.syncMainSessionChrome 传入（temp-bg-tasks-btn/Pill 宿主），
  // 本模块不直查 header 面 DOM（component-contract R2 cross-face-dom）。
  btnEl = document.createElement('button');
  btnEl.type = 'button';
  btnEl.id = BUTTON_ID;
  btnEl.className = 'nf-ic-btn nf-ic-key session-live-watch-btn';
  btnEl.setAttribute('data-nf-ic', 'watch');
  btnEl.setAttribute('aria-haspopup', 'true');
  btnEl.setAttribute('aria-expanded', 'false');
  btnEl.hidden = true;
  btnEl.disabled = true;
  const icon = nfIconEl('watch');
  if (icon) btnEl.appendChild(icon);
  const label = () => t('liveSessions.entryTitle') || '本会话现场';
  btnEl.title = label();
  btnEl.setAttribute('aria-label', label());
  btnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  menuEl = document.createElement('div');
  menuEl.id = 'session-live-watch-menu';
  // 材质 / 固定定位 / 层级 / 圆角 / 溢出滚动全部复用 .stand-select-menu 单源（standSelect.css + glass.css）
  menuEl.className = 'stand-select-menu session-live-watch-menu';
  menuEl.setAttribute('role', 'menu');
  menuEl.hidden = true;
  document.body.appendChild(menuEl);

  document.addEventListener('click', (e) => {
    if (!menuEl || menuEl.hidden) return;
    if (menuEl.contains(e.target) || (btnEl && btnEl.contains(e.target))) return;
    closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });
  window.addEventListener('focus', () => scheduleProbe(200));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleProbe(200);
  });

  onMessage('liveSessionsResult', (msg) => {
    if (!activeSid) return;
    const list = Array.isArray(msg && msg.sessions) ? msg.sessions : [];
    targets = list.filter((s) => s && s.taskSessionId === activeSid && s.connection !== 'closed');
    syncButtonState();
    if (menuEl && !menuEl.hidden) renderMenu();
  });
  onMessage('toolEnd', (msg) => {
    if (!activeSid || !msg || String(msg.sessionId || '') !== activeSid) return;
    scheduleProbe(450);
  });
  window.addEventListener('resize', () => {
    if (menuEl && !menuEl.hidden) positionMenu();
  });
}

function probe() {
  if (!activeSid) return;
  sendWsIfOpen({ type: 'liveSessions', agentSessionId: activeSid });
}

function scheduleProbe(delay = 0) {
  if (!activeSid || probeTimer) return;
  probeTimer = setTimeout(() => {
    probeTimer = null;
    probe();
  }, Math.max(0, delay));
}

function startPoll() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (!activeSid) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    probe();
  }, 8000);
}

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function syncButtonState() {
  if (!btnEl) return;
  const show = !!activeSid && (activeKind === 'bot' || activeKind === 'temp');
  btnEl.hidden = !show;
  if (!show) {
    closeMenu();
    return;
  }
  const enabled = targets.length > 0;
  btnEl.disabled = !enabled;
  const label = t('liveSessions.entryTitle') || '本会话现场';
  btnEl.title = label;
  btnEl.setAttribute('aria-label', label);
  btnEl.classList.toggle('has-live-target', enabled);
}

function positionMenu() {
  if (!btnEl || !menuEl) return;
  placeStandPopover(menuEl, btnEl, { align: 'right', minWidth: 260, maxWidth: 340 });
}

function closeMenu() {
  if (menuEl) menuEl.hidden = true;
  if (btnEl) btnEl.setAttribute('aria-expanded', 'false');
}

function toggleMenu() {
  if (!menuEl) return;
  if (!menuEl.hidden) {
    closeMenu();
    return;
  }
  if (!btnEl || btnEl.disabled) return;
  menuEl.hidden = false;
  btnEl.setAttribute('aria-expanded', 'true');
  renderMenu();
  positionMenu();
  sendWs({ type: 'liveSessions', agentSessionId: activeSid });
}

function openTarget(item) {
  if (!item) return;
  if (item.kind === 'bu') {
    const parts = String(item.targetKey || '').split(':');
    const bSession = parts[0] || '';
    const tabId = parts.slice(1).join(':') || '';
    const displayName = liveAgentDisplayName(item);
    if (browserWatchRequester) browserWatchRequester(item.taskSessionId, bSession, tabId, displayName);
    else {
      const msg = { type: 'browserWatchTicket', agentSessionId: item.taskSessionId };
      if (bSession) msg.session = bSession;
      if (tabId) msg.tabId = tabId;
      sendWs(msg);
    }
  } else if (item.kind === 'cu') {
    requestCuWatchTicket({
      taskSessionId: item.taskSessionId,
      deviceId: item.deviceId || 'local',
      targetKey: item.targetKey,
      generation: item.generation,
      title: cuRowTitle(item),
      background: true,
    });
  }
  closeMenu();
}

function renderMenu() {
  if (!menuEl) return;
  menuEl.replaceChildren();
  const head = document.createElement('div');
  head.className = 'session-live-watch-head';
  head.textContent = t('liveSessions.entryTitle') || '本会话现场';
  menuEl.appendChild(head);
  if (!targets.length) {
    const empty = document.createElement('div');
    empty.className = 'live-sessions-empty';
    empty.textContent = t('liveSessions.entryEmpty') || '本会话暂无在线现场目标';
    menuEl.appendChild(empty);
    return;
  }
  targets.forEach((item) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'live-session-row session-live-watch-row';
    row.setAttribute('role', 'menuitem');
    const meta = document.createElement('span');
    meta.className = 'live-session-meta';
    const kind = document.createElement('span');
    kind.className = `live-session-kind live-session-kind-${item.kind === 'cu' ? 'cu' : 'bu'}`;
    kind.textContent = item.kind === 'cu' ? 'CU' : 'BU';
    const text = document.createElement('span');
    text.className = 'live-session-text';
    const title = document.createElement('span');
    title.className = 'live-session-title';
    title.textContent = String(item.title || item.targetKey || '');
    const sub = document.createElement('span');
    sub.className = 'live-session-sub';
    sub.textContent = [liveAgentDisplayName(item), item.connection, item.controller].filter(Boolean).join(' · ');
    text.append(title, sub);
    meta.append(kind, text);
    const action = document.createElement('span');
    action.className = 'live-session-actions';
    const actIcon = nfIconEl('monitor');
    if (actIcon) action.appendChild(actIcon);
    row.append(meta, action);
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      openTarget(item);
    });
    menuEl.appendChild(row);
  });
}

/**
 * 由 botMode.syncMainSessionChrome 在每次会话壳同步时调用：非 bot / temp 会话
 * 隐藏入口并清空状态；切换会话立即探测一次。
 */
export function syncSessionLiveWatch(sid, kind, anchorEl) {
  ensureInit();
  const nextSid = String(sid || '').trim();
  const nextKind = String(kind || '').trim();
  const show = !!nextSid && (nextKind === 'bot' || nextKind === 'temp');
  if (!show) {
    if (btnEl && btnEl.isConnected) btnEl.remove();
    activeSid = '';
    activeKind = '';
    targets = [];
    stopPoll();
    syncButtonState();
    return;
  }
  if (btnEl && anchorEl) {
    const anchorIsBotPill = anchorEl.classList?.contains('bot-topbar-pill');
    if (anchorIsBotPill) {
      // 硬性约束：bot 顶部胶囊最多 3 枚按钮（搜索/自动任务/后台智能体）。现场入口
      // 必须做胶囊的兄弟节点（挂在 .header-right 内、胶囊之前），绝不能插入胶囊
      // 内部——否则会把第 3 枚 bg-agents 挤成第 4 个子节点，被
      // botMode.css `.bot-pill-btn:nth-child(n+4)` 隐藏。
      const parent = anchorEl.parentNode;
      if (parent && (btnEl.parentNode !== parent || btnEl.nextSibling !== anchorEl)) {
        parent.insertBefore(btnEl, anchorEl);
      }
    } else if (anchorEl.parentNode && (btnEl.parentNode !== anchorEl.parentNode || btnEl.nextSibling !== anchorEl)) {
      anchorEl.parentNode.insertBefore(btnEl, anchorEl);
    }
  }
  if (activeSid !== nextSid || activeKind !== nextKind) {
    activeSid = nextSid;
    activeKind = nextKind;
    targets = [];
    closeMenu();
    syncButtonState();
    scheduleProbe(0);
  } else {
    syncButtonState();
  }
  startPoll();
}
