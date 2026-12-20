import { setHtmlTree } from '../dom.js';
import { EVENTS } from '../events.js';
// CU M2 统一活动现场列表 + Windows 窗口选择器（只读观察入口，严禁暴露人工输入/接管按钮）。
import { sendWs, onMessage } from '../ws.js';
import { escapeHtml, createIconsIn } from '../utils.js';
import { nfIconHtml } from '../iconButtons.js';
import { cuWatchTabKey } from '../viewers/cuWatch.js';
import state from '../state.js';
import { t } from '../i18n.js';

let initialized = false;
let sheetEl = null;
let lastSessions = [];
let lastLiveView = { visible: false, count: 0, kinds: [], targets: [] };
let lastItems = [];
let lastCapabilities = {
  bu: { observe: true, takeover: true },
  cu: { observe: false, takeover: false, platform: 'unknown', reason: '正在检测平台能力...' },
};
let lastWindows = [];
let cuListError = '';
let pendingCuSelectTitle = '';
// bot / temp 现场可视批（2026-12-15 · D2）+ #5102 乐观打开：cuWatchTicketResult 单点
// 消费的开签参数（标题 + 是否后台开签不抢焦点 + 乐观占位签承诺 + 重试回调）。
let pendingCuOpen = { title: '', background: false, tabId: '', optimisticOpened: Promise.resolve(null), retry: null };

// BU 围观索票入口由 bgAgents.js 装配（避免 liveSessions ↔ bgAgents 静态互引）。
let browserWatchOpener = null;
export function setBrowserWatchOpener(fn) {
  browserWatchOpener = typeof fn === 'function' ? fn : null;
}

/** 当前 liveView 投影（引擎单点给出；供面板/入口复用）。 */
export function currentLiveView() {
  return lastLiveView;
}

/** 会话种类读取（state.sessions 的 sessionKind；缺失时回退 #main 数据集）。 */
export function sessionKindOf(sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) return '';
  const hit = (state.sessions || []).find((s) => s && s.id === sid);
  if (hit && hit.sessionKind) return String(hit.sessionKind);
  if (state.activeSessionId === sid) {
    const kind = document.getElementById('main')?.dataset?.sessionKind || '';
    if (kind) return kind;
  }
  return '';
}

/** liveSessions 行展示名：后端 agentName（delegate 名 / bot 名）优先；temp 会话走 locale 标签。 */
export function liveAgentDisplayName(item) {
  const name = String(item?.agentName || '').trim();
  if (name) return name;
  if (sessionKindOf(item?.taskSessionId) === 'temp') return t('liveSessions.tempSessionName');
  return String(item?.taskSessionId || '');
}

/**
 * CU 观察票索票单点（全局面板与会话头部现场入口共用）。
 * #5102 补充需求（乐观打开）：点击瞬间先同步开占位签（加载态），ticket 到达后填充实时画面；
 * 失败在占位签内给明确失败态 + 重试（并 toast）。`background` 决定开签是否抢焦点。
 */
export function requestCuWatchTicket(meta) {
  const taskSessionId = meta.taskSessionId;
  const deviceId = meta.deviceId || 'local';
  const targetKey = meta.targetKey;
  const generation = meta.generation;
  const title = String(meta?.title || '').trim();
  const background = !!meta?.background;
  const tabId = String(meta?.tabId || '').trim() || cuWatchTabKey(taskSessionId, deviceId, targetKey);
  const retry = () => requestCuWatchTicket({ ...meta, optimistic: true });
  const optimisticOpened = meta?.optimistic === false
    ? Promise.resolve(null)
    : import('../canvas.js')
        .then((c) => (c.openOptimisticWatchTab
          ? c.openOptimisticWatchTab({ id: tabId, itemType: 'cu-watch', title })
          : null))
        .catch(() => null);
  pendingCuOpen = { title, background, tabId, optimisticOpened, retry };
  sendWs({
    type: 'cuWatchTicket',
    taskSessionId,
    deviceId,
    targetKey,
    generation,
  });
}

/** 只读观察行标题（供会话入口复用，避免面板/入口出现裸 targetKey）。 */
export function cuRowTitle(item) {
  return String(item?.title || item?.targetKey || '').trim();
}

function ensureSheet() {
  if (sheetEl && document.body.contains(sheetEl)) return sheetEl;
  const el = document.createElement('div');
  el.id = 'live-sessions-sheet';
  el.className = 'live-sessions-backdrop';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '活动现场与窗口观察');
  el.hidden = true;
  setHtmlTree(el, '<div class="live-sessions-dialog">'
    + '<div class="live-sessions-head">'
    + '<div class="live-sessions-title-wrap">'
    + '<span class="live-sessions-icon" aria-hidden="true">' + nfIconHtml('monitor', 16) + '</span>'
    + '<h3 class="live-sessions-title">活动现场（BU / CU 只读）</h3>'
    + '</div>'
    + '<button type="button" class="nf-ic-btn nf-ic-key live-sessions-close" data-nf-ic="delete" aria-label="关闭活动现场" title="关闭">' + nfIconHtml('delete') + '</button>'
    + '</div>'
    + '<div class="live-sessions-body">'
    + '<section class="live-sessions-section" aria-label="已登记活动现场">'
    + '<div class="live-sessions-sec-head">'
    + '<span>活动现场</span>'
    + '<button type="button" class="ui-btn ui-btn-secondary live-sessions-refresh-btn" data-live-refresh="1">刷新</button>'
    + '</div>'
    + '<div class="live-sessions-list" data-live-sessions-list="1"></div>'
    + '</section>'
    + '<section class="live-sessions-section" aria-label="Windows 窗口选择">'
    + '<div class="live-sessions-sec-head">'
    + '<span>桌面窗口（CU 只读）</span>'
    + '<button type="button" class="ui-btn ui-btn-secondary live-sessions-refresh-btn" data-cu-list-refresh="1">枚举窗口</button>'
    + '</div>'
    + '<div class="live-sessions-cu-area" data-cu-windows-area="1"></div>'
    + '</section>'
    + '</div>'
    + '</div>');
  el.addEventListener('click', e => {
    if (e.target === el || /** @type {Element} */ (e.target).closest('.live-sessions-close')) {
      closeLiveSessionsPanel();
      return;
    }
    if (/** @type {Element} */ (e.target).closest('[data-live-refresh]')) {
      sendWs({ type: 'liveSessions' });
      return;
    }
    if (/** @type {Element} */ (e.target).closest('[data-cu-list-refresh]')) {
      sendWs({ type: 'cuListWindows', deviceId: 'local' });
      return;
    }
    const obsBtn = /** @type {Element} */ (e.target).closest('[data-live-observe-idx]');
    if (obsBtn) {
      const idx = Number(obsBtn.getAttribute('data-live-observe-idx'));
      const item = lastItems[idx];
      if (!item) return;
      if (item.kind === 'bu') {
        const parts = String(item.targetKey || '').split(':');
        const bSession = item.session || parts[0] || '';
        const tabId = item.tabId || parts.slice(1).join(':') || '';
        const displayName = liveAgentDisplayName(item);
        if (browserWatchOpener) {
          browserWatchOpener({
            agentSessionId: item.taskSessionId,
            session: bSession,
            tabId,
            agentName: displayName,
            title: String(item.title || item.label || '').trim() || displayName,
            background: false,
            optimistic: true,
          });
        } else {
          sendWs({ type: 'browserWatchTicket', agentSessionId: item.taskSessionId, session: bSession, tabId });
        }
      } else if (item.kind === 'cu') {
        const kindId = `cu-watch:${String(item.taskSessionId || 'local').trim()}:${String(item.deviceId || 'local').trim()}:${String(item.targetKey || '').trim()}`;
        import('../canvas.js').then((c) => {
          const existing = c.focusWatchTab ? c.focusWatchTab(kindId) : null;
          if (existing && existing._watchState === 'live' && existing._watchGeneration === item.generation) {
            closeLiveSessionsPanel();
            return;
          }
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
      return;
    }
    const winBtn = /** @type {Element} */ (e.target).closest('[data-cu-win-idx]');
    if (winBtn) {
      const idx = Number(winBtn.getAttribute('data-cu-win-idx'));
      const w = lastWindows[idx];
      if (!w) return;
      pendingCuSelectTitle = w.title || w.app || 'CU 窗口';
      sendWs({
        type: 'cuSelectTarget',
        taskSessionId: 'local',
        deviceId: 'local',
        app: w.app,
        title: w.title,
        hwnd: w.hwnd,
        pid: w.pid,
        processStartTimeMs: w.processStartTimeMs,
      });
    }
  });
  document.body.appendChild(el);
  createIconsIn(el);
  sheetEl = el;
  return el;
}

function renderSheet() {
  if (!sheetEl || sheetEl.hidden) return;
  const listEl = sheetEl.querySelector('[data-live-sessions-list]');
  if (listEl) {
    if (!lastItems.length) {
      setHtmlTree(listEl, '<div class="live-sessions-empty">' + escapeHtml(t('liveSessions.entryEmpty') || '今天没有正在运行的可看现场。') + '</div>');
    } else {
      setHtmlTree(listEl, lastItems
        .map((s, idx) => {
          const kindBadge = s.kind === 'cu' ? 'CU' : 'BU';
          const title = escapeHtml(s.title || s.targetKey || '未命名目标');
          const sub = escapeHtml([liveAgentDisplayName(s), s.connection, s.controller].filter(Boolean).join(' · '));
          const watchBtn = s.canObserve
            ? '<button type="button" class="nf-ic-btn nf-ic-key bg-watch-btn live-session-watch-btn" data-nf-ic="monitor" data-live-observe-idx="'
              + idx
              + '" aria-label="只读观察 '
              + title
              + '" title="只读观察">'
              + nfIconHtml('monitor')
              + '</button>'
            : '';
          return (
            '<div class="live-session-row">'
            + '<div class="live-session-meta">'
            + '<span class="live-session-kind live-session-kind-' + escapeHtml(s.kind || 'bu') + '">' + kindBadge + '</span>'
            + '<div class="live-session-text">'
            + '<div class="live-session-title">' + title + '</div>'
            + '<div class="live-session-sub">' + sub + '</div>'
            + '</div>'
            + '</div>'
            + '<div class="live-session-actions">' + watchBtn + '</div>'
            + '</div>'
          );
        })
        .join(''));
    }
  }

  const cuArea = sheetEl.querySelector('[data-cu-windows-area]');
  if (cuArea) {
    if (!lastCapabilities?.cu?.observe) {
      const reason = escapeHtml(lastCapabilities?.cu?.reason || '当前平台未验证 CU 实时窗口观察，默认不开放');
      setHtmlTree(cuArea, '<div class="live-sessions-unsupported">' + reason + '</div>');
    } else if (cuListError) {
      setHtmlTree(cuArea, '<div class="live-sessions-unsupported">' + escapeHtml(cuListError) + '</div>');
    } else if (!lastWindows.length) {
      setHtmlTree(cuArea, '<div class="live-sessions-empty">点击「枚举窗口」选择要只读观察的 Windows 窗口</div>');
    } else {
      setHtmlTree(cuArea, lastWindows
        .map((w, idx) => {
          const title = escapeHtml(w.title || w.app || '窗口');
          const app = escapeHtml(w.app || '');
          const dims = w.rect ? `${w.rect.w}×${w.rect.h}` : '';
          return (
            '<div class="live-session-row">'
            + '<div class="live-session-meta">'
            + '<span class="live-session-kind live-session-kind-cu">WIN</span>'
            + '<div class="live-session-text">'
            + '<div class="live-session-title">' + title + '</div>'
            + '<div class="live-session-sub">' + escapeHtml([app, dims].filter(Boolean).join(' · ')) + '</div>'
            + '</div>'
            + '</div>'
            + '<div class="live-session-actions">'
            + '<button type="button" class="nf-ic-btn nf-ic-key bg-watch-btn cu-win-watch-btn" data-nf-ic="monitor" data-cu-win-idx="'
            + idx
            + '" aria-label="只读观察窗口 '
            + title
            + '" title="只读观察此窗口">'
            + nfIconHtml('monitor')
            + '</button>'
            + '</div>'
            + '</div>'
          );
        })
        .join(''));
    }
  }
  createIconsIn(sheetEl);
}

export function openLiveSessionsPanel(opts = {}) {
  const el = ensureSheet();
  el.hidden = false;
  renderSheet();
  sendWs({ type: 'liveSessions' });
  if (opts.preferCuPicker || lastCapabilities?.cu?.observe) {
    sendWs({ type: 'cuListWindows', deviceId: 'local' });
  }
}

export function closeLiveSessionsPanel() {
  if (sheetEl) sheetEl.hidden = true;
}

export function initLiveSessions() {
  if (initialized) return;
  initialized = true;

  window.addEventListener('stand:open-live-sessions', ev => {
    openLiveSessionsPanel(/** @type {CustomEvent} */ (ev)?.detail || {});
  });

  onMessage('liveSessionsResult', msg => {
    if (Array.isArray(msg.sessions)) lastSessions = msg.sessions;
    if (msg.capabilities) lastCapabilities = msg.capabilities;
    if (msg.liveView && typeof msg.liveView === 'object') {
      lastLiveView = {
        visible: !!msg.liveView.visible,
        count: Number(msg.liveView.count) || 0,
        kinds: Array.isArray(msg.liveView.kinds) ? msg.liveView.kinds : [],
        targets: Array.isArray(msg.liveView.targets) ? msg.liveView.targets : [],
      };
      // 面板列表复用同一 liveView.targets 投影（只列活跃且可查看的目标；去重由引擎完成）
      lastItems = lastLiveView.targets.filter(t => t && t.active && t.viewable);
    } else {
      lastItems = lastSessions.filter(s => s && s.connection !== 'closed');
    }
    // 全局面板头入口按需显示（bgAgents.js 监听）：无活跃现场 ⇒ 隐藏。
    window.dispatchEvent(new CustomEvent(EVENTS.NF_LIVE_VIEW_STATE, { detail: { visible: lastLiveView.visible, count: lastLiveView.count } }));
    renderSheet();
    if (sheetEl && !sheetEl.hidden && lastCapabilities?.cu?.observe && !lastWindows.length && !cuListError) {
      sendWs({ type: 'cuListWindows', deviceId: 'local' });
    }
  });

  onMessage('cuListWindowsResult', msg => {
    if (msg.supported === false) {
      cuListError = msg.error || '当前平台未验证 CU 实时窗口观察，默认不开放';
      lastWindows = [];
    } else if (msg.error) {
      cuListError = msg.error;
      lastWindows = [];
    } else {
      cuListError = '';
      lastWindows = Array.isArray(msg.windows) ? msg.windows : [];
    }
    renderSheet();
  });

  onMessage('cuSelectTargetResult', msg => {
    if (msg.error || !msg.summary) {
      cuListError = msg.error || msg.errorCode || '选定窗口失败';
      renderSheet();
      return;
    }
    const s = msg.summary;
    pendingCuSelectTitle = s.title || pendingCuSelectTitle;
    requestCuWatchTicket({
      taskSessionId: s.taskSessionId,
      deviceId: s.deviceId || 'local',
      targetKey: s.targetKey,
      generation: s.generation,
      title: pendingCuSelectTitle,
      background: false,
    });
  });

  onMessage('cuWatchTicketResult', msg => {
    const pending = pendingCuOpen;
    pendingCuOpen = { title: '', background: false, tabId: '', optimisticOpened: Promise.resolve(null), retry: null };
    if (msg.error || !msg.ticket) {
      cuListError = msg.error || msg.errorCode || '获取 CU 观察票失败';
      renderSheet();
      import('../modal.js')
        .then((m) => m.showToast(`${t('liveSessions.watchFailed') || '无法打开现场'}：${cuListError}`, 'error'))
        .catch(() => {});
      // 失败明确态（不空白页）：在已开占位签内给可读原因 + 重试（失败不开空签，ticket 未签发）。
      Promise.resolve(pending.optimisticOpened).then(() => {
        if (!pending.tabId) return;
        import('../canvas.js')
          .then((c) => { if (c.failWatchTab) c.failWatchTab(pending.tabId, cuListError, pending.retry); })
          .catch(() => {});
      });
      return;
    }
    closeLiveSessionsPanel();
    const tabId = pending.tabId || cuWatchTabKey(msg.taskSessionId, msg.deviceId, msg.targetKey);
    Promise.resolve(pending.optimisticOpened).then(() => {
      import('../canvas.js').then(({ openWorkspaceItem, markTabUnread }) => {
        return openWorkspaceItem({
          id: tabId,
          itemType: 'cu-watch',
          ticket: msg.ticket,
          taskSessionId: msg.taskSessionId,
          deviceId: msg.deviceId || 'local',
          targetKey: msg.targetKey,
          generation: msg.generation,
          stableId: msg.stableId,
          title: pending.title || msg.targetKey || 'CU 窗口只读观察',
          background: pending.background,
        }).then(() => {
          if (pending.background) markTabUnread?.(tabId);
        });
      }).catch(() => {});
    });
  });
}
