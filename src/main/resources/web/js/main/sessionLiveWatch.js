// #5102 顶部胶囊分端 + CU / BU「查看」按需出现 · 会话级现场入口（BU / CU 只读）。
//
// 设计稿：task-5094《顶部胶囊分端与CU/BU查看按需出现》 §2.1 / §2.2 / §3 / §4 / §7。
//   · 显示谓词由引擎在 liveSessions 投影里单点给出（msg.liveView），前端零推导：
//     无活跃现场（liveView.visible !== true）时**不渲染按钮**（不存在 disabled 灰钮占位）；
//     出现本身不开签；
//   · 一个入口：同一会话永远 1 枚按钮 + 计数徽标 N（>99 显示 99+）；按身份键去重由引擎完成；
//   · 视觉顺序固定：live-view(P1) 占胶囊最左位；电脑端允许 >3（空闲 3 / 活跃 4），
//     手机端整容器 ≤3（活跃时由 chatChrome 让位 P4 自动任务，本模块只发状态事件）；
//   · 点击单目标 → 前台聚焦直达只读查看页（乐观打开：立即开签加载态 → ticket 到达填充）；
//     多目标 → 选择层（桌面锚定浮层 role=menu / 手机底部面板 mobileSheetBack + 标题胶囊）；
//   · S4 宽限：空轮询连续 2 次或 >5s 才隐藏，宽限内恢复保持显示；
//   · WS 断线 fail-closed 立即隐藏；ticket 失败在占位签内给明确失败态 + 重试（补充需求）并 toast。
import { sendWs, sendWsIfOpen, onMessage, onDisconnect, onReconnect } from '../ws.js';
import { EVENTS } from '../events.js';
import { nfIconEl } from '../iconButtons.js';
import { t } from '../i18n.js';
import { placeStandPopover } from '../components/standSelect.js';
import { liveAgentDisplayName, requestCuWatchTicket, cuRowTitle } from './liveSessions.js';
import { mobileSheetBack } from '../mobile/popSheet.js';

const BUTTON_ID = 'session-live-watch-btn';
const POLL_MS = 1000;

let initialized = false;
let btnEl = null;
let menuEl = null;
let sheetEl = null;
let sheetPanelEl = null;
let activeSid = '';
let activeKind = '';
let anchorHost = null;
let pollTimer = null;
let probeTimer = null;

// 当前投影（可能是宽限期内的上一份保持值）
let liveView = { visible: false, count: 0, kinds: [], targets: [] };
let liveViewShown = false;
let emptyPolls = 0;
let lastVisibleAt = 0;
// 选择层打开瞬间的行快照（失活行置灰「已失活」用）
let menuSnapshot = [];
let menuKey = '';

// BU 索票入口由 bgAgents.js 装配（requestBrowserWatchTicket）——避免双向 import 环。
let browserWatchRequester = null;

/** 装配缝：bgAgents 把自己的 BU 索票函数挂进来（单点消费 browserWatchTicketResult）。 */
export function setBrowserWatchRequester(fn) {
  browserWatchRequester = typeof fn === 'function' ? fn : null;
}

function targetId(t) {
  return t ? `${t.kind}:${t.taskSessionId || ''}:${t.deviceId || 'local'}:${t.targetKey || ''}` : '';
}

function activeViewableTargets(view) {
  const list = Array.isArray(view && view.targets) ? view.targets : [];
  return list.filter((t) => t && t.taskSessionId === activeSid && t.active && t.viewable);
}

function dispatchLiveViewState(visible, count) {
  window.dispatchEvent(new CustomEvent(EVENTS.NF_LIVE_VIEW_STATE, { detail: { visible: !!visible, count: count || 0 } }));
}

function ensureInit() {
  if (initialized) return;
  initialized = true;
  btnEl = document.createElement('button');
  btnEl.type = 'button';
  btnEl.id = BUTTON_ID;
  btnEl.className = 'bot-pill-btn session-live-watch-btn';
  btnEl.setAttribute('data-pill-item', 'live-view');
  btnEl.setAttribute('data-pill-priority', '1');
  btnEl.hidden = true;
  const glyph = document.createElement('span');
  glyph.className = 'live-watch-glyph';
  const icon = nfIconEl('watch');
  if (icon) glyph.appendChild(icon);
  const dot = document.createElement('span');
  dot.className = 'bot-pill-badge live-watch-dot';
  dot.setAttribute('aria-hidden', 'true');
  const countEl = document.createElement('span');
  countEl.className = 'bot-pill-badge live-watch-count';
  countEl.hidden = true;
  countEl.setAttribute('aria-hidden', 'true');
  btnEl.append(glyph, dot, countEl);
  btnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    onButtonClick();
  });

  // 桌面多目标选择层：锚定浮层（材质/定位复用 .stand-select-menu 单源）
  menuEl = document.createElement('div');
  menuEl.id = 'session-live-watch-menu';
  menuEl.className = 'stand-select-menu session-live-watch-menu';
  menuEl.setAttribute('role', 'menu');
  menuEl.hidden = true;
  document.body.appendChild(menuEl);

  // 手机多目标选择层：底部面板（mobileSheetBack 共享返回钮 + 标题胶囊）
  sheetEl = document.createElement('div');
  sheetEl.id = 'session-live-watch-sheet';
  sheetEl.className = 'live-sessions-backdrop session-live-watch-sheet';
  sheetEl.setAttribute('role', 'dialog');
  sheetEl.setAttribute('aria-modal', 'true');
  sheetEl.hidden = true;
  sheetPanelEl = document.createElement('div');
  sheetPanelEl.className = 'session-live-watch-sheet-panel';
  sheetEl.appendChild(sheetPanelEl);
  sheetEl.addEventListener('click', (e) => {
    if (e.target === sheetEl) closeSelection();
  });
  document.body.appendChild(sheetEl);

  document.addEventListener('click', (e) => {
    if (!menuEl || menuEl.hidden) return;
    if (menuEl.contains(e.target) || (btnEl && btnEl.contains(e.target))) return;
    closeSelection();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isSelectionOpen()) {
      closeSelection();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!menuEl || menuEl.hidden) return;
      const rows = [...menuEl.querySelectorAll('.session-live-watch-row')];
      if (!rows.length) return;
      e.preventDefault();
      const idx = rows.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown'
        ? (idx < 0 ? 0 : (idx + 1) % rows.length)
        : (idx <= 0 ? rows.length - 1 : idx - 1);
      rows[next].focus();
    }
  });
  window.addEventListener('focus', () => scheduleProbe(200));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleProbe(200);
  });
  window.addEventListener('resize', () => {
    if (menuEl && !menuEl.hidden) positionMenu();
  });

  onMessage('liveSessionsResult', (msg) => {
    if (!activeSid) return;
    applyProjection(msg);
  });
  onMessage('toolEnd', (msg) => {
    if (!activeSid || !msg || String(msg.sessionId || '') !== activeSid) return;
    scheduleProbe(200);
  });
  // 动词开始即探测：CU / BU 现场活跃条件成立时 ≤1s 出现（真实使用路径通常 <200ms）。
  onMessage('toolStart', (msg) => {
    if (!activeSid || !msg || (msg.sessionId && String(msg.sessionId) !== activeSid)) return;
    scheduleProbe(0);
  });
  // WS 断线 fail-closed：立即隐藏（不展示过期计数）；重连后由投影重新判定。
  onDisconnect(() => {
    liveView = { visible: false, count: 0, kinds: [], targets: [] };
    emptyPolls = 0;
    renderButton();
    closeSelection();
    dispatchLiveViewState(false, 0);
  });
  onReconnect(() => scheduleProbe(0));
}

function projectFromMessage(msg) {
  const lv = msg && msg.liveView;
  if (lv && typeof lv === 'object') {
    const rawTargets = (Array.isArray(lv.targets) ? lv.targets : []).filter(
      (t) => t && t.taskSessionId === activeSid
    );
    // 防御性按身份键去重（引擎已按槽去重；同一目标 N 次调用不新增条目/计数）。
    const seen = new Set();
    const targets = [];
    for (const t of rawTargets) {
      const k = `${t.kind}:${t.taskSessionId || ''}:${t.deviceId || 'local'}:${t.targetKey || ''}`;
      if (seen.has(k)) continue;
      seen.add(k);
      targets.push(t);
    }
    const live = targets.filter((t) => t.active && t.viewable);
    return {
      visible: live.length > 0,
      count: live.length,
      kinds: [...new Set(live.map((t) => t.kind))].sort(),
      targets,
    };
  }
  // 兼容旧 mock/旧载荷（无 liveView 字段）：按 sessions 逐条判 canObserve && connection=live。
  const list = Array.isArray(msg && msg.sessions) ? msg.sessions : [];
  const targets = list
    .filter((s) => s && s.taskSessionId === activeSid && s.connection !== 'closed')
    .map((s) => ({
      ...s,
      label: s.title || s.targetKey || '',
      active: s.canObserve && s.connection === 'live',
      viewable: s.canObserve && s.connection === 'live',
    }));
  const live = targets.filter((t) => t.active && t.viewable);
  return {
    visible: live.length > 0,
    count: live.length,
    kinds: [...new Set(live.map((t) => t.kind))].sort(),
    targets,
  };
}

function applyProjection(msg) {
  if (msg && msg.error && !msg.liveView && !Array.isArray(msg.sessions)) return;
  const next = projectFromMessage(msg);
  const nowMs = Date.now();
  if (next.visible) {
    emptyPolls = 0;
    lastVisibleAt = nowMs;
    liveView = next;
    liveViewShown = true;
  } else if (liveViewShown) {
    // S4 宽限：空轮询连续 2 次或时长 >5s 才退出；宽限内保持上一份显示。
    emptyPolls += 1;
    if (emptyPolls >= 2 || (nowMs - lastVisibleAt) > 5000) {
      liveView = next;
      liveViewShown = false;
      emptyPolls = 0;
    }
  } else {
    liveView = next;
    liveViewShown = false;
  }
  renderButton();
  if (isSelectionOpen()) {
    if (!liveViewShown || !activeViewableTargets(liveView).length) closeSelection();
    else renderSelection();
  }
  dispatchLiveViewState(liveViewShown, liveView.count);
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
  }, POLL_MS);
}

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** 放置按钮：胶囊内最左位（P1）。手机层用手机胶囊容器，电脑端用桌面胶囊/临时会话动作胶囊。 */
function placeButton() {
  if (!btnEl) return;
  const mobile = document.body.classList.contains('mobile-layer');
  let pill = null;
  if (activeKind === 'bot') {
    pill = document.getElementById(mobile ? 'bot-mobile-topbar-pill' : 'bot-topbar-pill');
  } else if (activeKind === 'temp') {
    pill = document.getElementById(mobile ? 'temp-mobile-topbar-pill' : '');
  }
  if (pill) {
    if (btnEl.parentNode !== pill || pill.firstElementChild !== btnEl) {
      pill.insertBefore(btnEl, pill.firstElementChild);
    }
    return;
  }
  // 电脑端 temp 会话：插入 #header-actions-pill 最左位（视觉顺序：现场(条件) → 搜索 → …）。
  const tempAnchor = document.getElementById('temp-bg-tasks-btn');
  const host = tempAnchor?.parentNode || anchorHost;
  if (host && host.parentNode) {
    if (btnEl.parentNode !== host || host.firstElementChild !== btnEl) {
      host.insertBefore(btnEl, host.firstElementChild);
    }
  } else if (btnEl.isConnected) {
    btnEl.remove();
  }
}

function renderButton() {
  if (!btnEl) return;
  const count = liveViewShown ? (liveView.count || 0) : 0;
  const show = !!activeSid && (activeKind === 'bot' || activeKind === 'temp') && liveViewShown && count > 0;
  if (!show) {
    if (btnEl.isConnected) btnEl.remove();
    btnEl.hidden = true;
    btnEl.setAttribute('aria-expanded', 'false');
    return;
  }
  placeButton();
  btnEl.hidden = false;
  // aria-label 含数量：如「查看现场（2 个活跃目标）」；徽标 aria-hidden（数量已在 label）。
  const label = t('liveSessions.viewLabel', { count }) || `查看现场（${count} 个活跃目标）`;
  btnEl.title = label;
  btnEl.setAttribute('aria-label', label);
  const mobile = document.body.classList.contains('mobile-layer');
  if (count > 1) {
    btnEl.setAttribute('aria-haspopup', mobile ? 'dialog' : 'menu');
  } else {
    btnEl.removeAttribute('aria-haspopup');
    btnEl.setAttribute('aria-expanded', 'false');
  }
  const countEl = btnEl.querySelector('.live-watch-count');
  if (countEl) {
    countEl.textContent = count > 99 ? '99+' : String(count);
    countEl.hidden = count <= 0;
  }
  const dot = btnEl.querySelector('.live-watch-dot');
  if (dot) dot.hidden = count <= 0;
}

function isSelectionOpen() {
  return !!((menuEl && !menuEl.hidden) || (sheetEl && !sheetEl.hidden));
}

function positionMenu() {
  if (!btnEl || !menuEl) return;
  placeStandPopover(menuEl, btnEl, { align: 'right', minWidth: 260, maxWidth: 340 });
}

function closeSelection() {
  const wasOpen = isSelectionOpen();
  if (menuEl) menuEl.hidden = true;
  if (sheetEl) sheetEl.hidden = true;
  // 面板关闭即恢复页面壳胶囊（打开时让位，避免与标题胶囊重叠）。
  document.body.classList.remove('live-watch-sheet-open');
  if (btnEl) {
    btnEl.setAttribute('aria-expanded', 'false');
    if (wasOpen && btnEl.isConnected) btnEl.focus();
  }
}

function onButtonClick() {
  const visibleTargets = activeViewableTargets(liveView);
  if (!liveViewShown || !visibleTargets.length) {
    // empty re-check：已归零则直接回到 S0，不显示空列表。
    liveViewShown = false;
    renderButton();
    closeSelection();
    return;
  }
  if (visibleTargets.length === 1) {
    closeSelection();
    openTarget(visibleTargets[0]);
    return;
  }
  if (isSelectionOpen()) {
    closeSelection();
    return;
  }
  menuSnapshot = visibleTargets.slice();
  menuKey = menuSnapshot[0]?.kind || '';
  const mobile = document.body.classList.contains('mobile-layer');
  if (mobile) {
    sheetEl.hidden = false;
    document.body.classList.add('live-watch-sheet-open');
    // 手机底部面板：共享返回钮（mobileSheetBack）+ 标题胶囊「本会话现场（N）」
    mobileSheetBack(sheetEl, () => closeSelection(), {
      title: t('liveSessions.sheetTitle', { count: visibleTargets.length }) || `本会话现场（${visibleTargets.length}）`,
    });
  } else {
    menuEl.hidden = false;
  }
  btnEl.setAttribute('aria-expanded', 'true');
  renderSelection();
  if (!mobile) positionMenu();
  const firstRow = selectionContainer()?.querySelector('.session-live-watch-row');
  if (firstRow && !mobile) firstRow.focus();
  // 不在此处强制重拉：列表数据来自已持有的 liveView 投影（周期轮询原地更新行并保留焦点）。
}

function selectionContainer() {
  if (document.body.classList.contains('mobile-layer')) return sheetPanelEl;
  return menuEl;
}

function rowMeta(item) {
  const kind = item.kind === 'cu' ? 'CU' : 'BU';
  const title = String(item.title || item.label || item.targetKey || '');
  // 列表行次行 = 归属 + 设备（只读标记在行右）；连接态不进次行（活跃才是可查看，失活行有置灰态）。
  const subParts = [liveAgentDisplayName(item), item.deviceId && item.deviceId !== 'local' ? item.deviceId : ''];
  return { kind, title, sub: subParts.filter(Boolean).join(' · ') };
}

function renderSelection() {
  const container = selectionContainer();
  if (!container) return;
  const mobile = document.body.classList.contains('mobile-layer');
  // 投影原地更新时保留键盘焦点行（↑↓ 导航中重渲不丢焦点）
  const prevRows = [...container.querySelectorAll('.session-live-watch-row')];
  const prevIdx = prevRows.indexOf(document.activeElement);
  if (mobile && sheetPanelEl) {
    // mobileSheetBack 注入的返回钮/标题胶囊挂在 sheetEl 上层，只清行容器
    sheetPanelEl.replaceChildren();
  } else {
    container.replaceChildren();
    const head = document.createElement('div');
    head.className = 'session-live-watch-head';
    head.textContent = t('liveSessions.entryTitle') || '本会话现场';
    container.appendChild(head);
  }
  const latest = liveView.targets || [];
  const rows = menuSnapshot.length ? menuSnapshot : activeViewableTargets(liveView);
  if (!rows.length) return;
  rows.forEach((snap) => {
    const current = latest.find((x) => targetId(x) === targetId(snap));
    const inactive = !current || !current.active || !current.viewable;
    const item = current || snap;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `live-session-row session-live-watch-row${inactive ? ' is-inactive' : ''}`;
    row.setAttribute('role', mobile ? 'button' : 'menuitem');
    row.setAttribute('aria-disabled', inactive ? 'true' : 'false');
    if (!mobile) row.tabIndex = -1;
    if (inactive) row.setAttribute('title', t('liveSessions.inactive') || '已失活');
    const meta = document.createElement('span');
    meta.className = 'live-session-meta';
    const kind = document.createElement('span');
    kind.className = `live-session-kind live-session-kind-${item.kind === 'cu' ? 'cu' : 'bu'}`;
    const info = rowMeta(item);
    kind.textContent = info.kind;
    const text = document.createElement('span');
    text.className = 'live-session-text';
    const titleEl = document.createElement('span');
    titleEl.className = 'live-session-title';
    titleEl.textContent = info.title;
    const sub = document.createElement('span');
    sub.className = 'live-session-sub';
    sub.textContent = [info.sub, inactive ? (t('liveSessions.inactive') || '已失活') : (t('liveSessions.readonlyTag') || '只读')]
      .filter(Boolean)
      .join(' · ');
    text.append(titleEl, sub);
    meta.append(kind, text);
    const action = document.createElement('span');
    action.className = 'live-session-actions';
    action.textContent = inactive ? (t('liveSessions.inactive') || '已失活') : (t('liveSessions.readonlyTag') || '只读');
    row.append(meta, action);
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      if (inactive) return; // 失活行置灰：不打开查看页
      closeSelection();
      openTarget(item);
    });
    if (!mobile) {
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (!inactive) {
            closeSelection();
            openTarget(item);
          }
        }
      });
    }
    container.appendChild(row);
  });
  if (!mobile && menuEl && !menuEl.hidden && prevIdx >= 0) {
    const nowRows = [...menuEl.querySelectorAll('.session-live-watch-row')];
    const target = nowRows[Math.min(prevIdx, nowRows.length - 1)];
    if (target) target.focus();
  }
}

function openTarget(item) {
  if (!item) return;
  if (item.kind === 'bu') {
    const parts = String(item.targetKey || '').split(':');
    const bSession = item.session || parts[0] || '';
    const tabId = item.tabId || parts.slice(1).join(':') || '';
    const displayName = liveAgentDisplayName(item);
    const title = String(item.title || item.label || '').trim() || displayName;
    requestBuWatch(item, bSession, tabId, displayName, title);
  } else if (item.kind === 'cu') {
    requestCuTarget(item);
  }
}

function cuTabKeyFor(item) {
  const s = String(item.taskSessionId || 'local').trim();
  const d = String(item.deviceId || 'local').trim();
  const k = String(item.targetKey || '').trim();
  return `cu-watch:${s}:${d}:${k}`;
}

function buTabKeyFor(item, bSession, tabId) {
  const a = String(item.taskSessionId || '').trim();
  const s = String(bSession || '').trim();
  const t = String(tabId || '').trim();
  if (s && t) return `browser-watch:${a}:${s}:${t}`;
  if (s) return `browser-watch:${a}:${s}`;
  return `browser-watch:${a}`;
}

function requestCuTarget(item) {
  const tabKey = cuTabKeyFor(item);
  import('../canvas.js').then((c) => {
    // 已开签且同一代次实时页 = 幂等聚焦，不叠第二签、不重复索票。
    const existing = c.focusWatchTab ? c.focusWatchTab(tabKey) : null;
    if (existing && existing._watchState === 'live' && existing._watchGeneration === item.generation) return;
    requestCuWatchTicket({
      taskSessionId: item.taskSessionId,
      deviceId: item.deviceId || 'local',
      targetKey: item.targetKey,
      generation: item.generation,
      title: cuRowTitle(item),
      background: false,
      optimistic: true,
    });
  }).catch(() => {});
}

function requestBuWatch(item, bSession, tabId, displayName, title) {
  const tabKey = buTabKeyFor(item, bSession, tabId);
  import('../canvas.js').then((c) => {
    const existing = c.focusWatchTab ? c.focusWatchTab(tabKey) : null;
    if (existing && existing._watchState === 'live' && existing._watchTicket) return;
    if (browserWatchRequester) {
      browserWatchRequester(item.taskSessionId, bSession, tabId, displayName, {
        background: false,
        title,
        optimistic: true,
      });
    } else {
      const msg = { type: 'browserWatchTicket', agentSessionId: item.taskSessionId };
      if (bSession) msg.session = bSession;
      if (tabId) msg.tabId = tabId;
      sendWs(msg);
    }
  }).catch(() => {});
}

/**
 * 由 botMode.syncMainSessionChrome 在每次会话壳同步时调用：非 bot / temp 会话
 * 隐藏入口并清空状态；切换会话立即探测一次。
 */
export function syncSessionLiveWatch(sid, kind, anchorEl) {
  ensureInit();
  anchorHost = anchorEl || null;
  const nextSid = String(sid || '').trim();
  const nextKind = String(kind || '').trim();
  const show = !!nextSid && (nextKind === 'bot' || nextKind === 'temp');
  if (!show) {
    if (btnEl && btnEl.isConnected) btnEl.remove();
    closeSelection();
    activeSid = '';
    activeKind = '';
    liveView = { visible: false, count: 0, kinds: [], targets: [] };
    liveViewShown = false;
    emptyPolls = 0;
    stopPoll();
    dispatchLiveViewState(false, 0);
    return;
  }
  if (activeSid !== nextSid || activeKind !== nextKind) {
    activeSid = nextSid;
    activeKind = nextKind;
    liveView = { visible: false, count: 0, kinds: [], targets: [] };
    liveViewShown = false;
    emptyPolls = 0;
    lastVisibleAt = 0;
    menuSnapshot = [];
    closeSelection();
    renderButton();
    dispatchLiveViewState(false, 0);
    scheduleProbe(0);
  } else {
    renderButton();
  }
  startPoll();
}
