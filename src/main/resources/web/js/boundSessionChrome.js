// boundSessionChrome.js — bound temp session header chip + per-document history dropdown.
// Standard §4: header shows object name + range; clicking the chip returns to the object
// position; chip secondary action opens the object's bound-session history (§5).

import state from './state.js';
import { onMessage, sendWs } from './ws.js';
import {
  formatAnchorRange,
  formatContextMode,
  getDocHistory,
  goToBoundDocument,
  normalizeDocRef,
} from './boundDocAsk.js';

let chipEl = null;
let chipNameEl = null;
let chipRangeEl = null;
let chipMainEl = null;
let chipMoreEl = null;
let historyEl = null;

function activeBoundDocSession() {
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  const active = sessions.find((s) => s && s.id === state.activeSessionId);
  if (!active || active.sessionKind !== 'temp') return null;
  if (!active.boundTarget || active.boundTarget.type !== 'doc') return null;
  return active;
}

function ensureChip() {
  if (chipEl && chipEl.isConnected) return chipEl;
  const center = document.querySelector('#header .header-center');
  if (!center) return null;
  const wrap = document.createElement('div');
  wrap.id = 'bound-doc-chip';
  wrap.className = 'bound-doc-chip';
  wrap.hidden = true;

  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'bound-doc-chip-main';
  main.setAttribute('data-bound-chip-action', 'goto');

  const name = document.createElement('span');
  name.className = 'bound-doc-chip-name';
  const range = document.createElement('span');
  range.className = 'bound-doc-chip-range';

  main.appendChild(name);
  main.appendChild(range);

  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'bound-doc-chip-more';
  more.setAttribute('data-bound-chip-action', 'history');
  more.title = '这份文档的问答历史';
  more.setAttribute('aria-label', '这份文档的问答历史');
  more.textContent = '▾';

  const hist = document.createElement('div');
  hist.className = 'bound-doc-history';
  hist.hidden = true;

  wrap.appendChild(main);
  wrap.appendChild(more);
  wrap.appendChild(hist);
  center.appendChild(wrap);

  chipEl = wrap;
  chipNameEl = name;
  chipRangeEl = range;
  chipMainEl = main;
  chipMoreEl = more;
  historyEl = hist;

  main.addEventListener('click', () => {
    const active = activeBoundDocSession();
    if (active) void goToBoundDocument(active.boundTarget);
    closeHistory();
  });
  more.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleHistory();
  });
  document.addEventListener('click', (e) => {
    if (!historyEl || historyEl.hidden) return;
    if (chipEl && e.target instanceof Node && chipEl.contains(e.target)) return;
    closeHistory();
  });
  return wrap;
}

function closeHistory() {
  if (historyEl) historyEl.hidden = true;
}

function renderHistoryItems(items) {
  if (!historyEl) return;
  historyEl.replaceChildren();
  if (!items || !items.length) {
    const empty = document.createElement('div');
    empty.className = 'bound-doc-history-empty';
    empty.textContent = '这份文档还没有其他问答';
    historyEl.appendChild(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'bound-doc-history-row';
    row.setAttribute('data-session-id', item.sessionId || item.id || '');
    const title = document.createElement('span');
    title.className = 'bound-doc-history-title';
    const firstQ = String(item.firstQuestion || item.lastPreview || item.name || '').trim();
    title.textContent = firstQ || item.name || '文档问答';
    const meta = document.createElement('span');
    meta.className = 'bound-doc-history-meta';
    const time = Number(item.updatedAt || item.lastMessageAt || 0);
    const when = time ? new Date(time).toLocaleString() : '';
    const turns = Number(item.turnCount || 0);
    meta.textContent = [turns ? `${turns} 轮` : '', when].filter(Boolean).join(' · ');
    row.appendChild(title);
    row.appendChild(meta);
    row.addEventListener('click', async () => {
      closeHistory();
      const sid = item.sessionId || item.id;
      const sessions = Array.isArray(state.sessions) ? state.sessions : [];
      let metaObj = sessions.find((s) => s && s.id === sid);
      if (!metaObj) {
        metaObj = {
          id: sid,
          name: item.name || '问 · 文档',
          sessionKind: 'temp',
          boundTarget: item.boundTarget || activeBoundDocSession()?.boundTarget,
          createdAt: item.createdAt || time || Date.now(),
          updatedAt: time || Date.now(),
          hasUnread: false,
        };
      }
      const botMode = await import('./botMode.js');
      botMode.openSessionInMainWindow(metaObj);
    });
    historyEl.appendChild(row);
  }
}

function localHistoryItems(active) {
  const bt = active.boundTarget;
  return getDocHistory(bt.ref, bt.device).map((s) => ({
    sessionId: s.id,
    name: s.name,
    updatedAt: s.updatedAt,
    firstQuestion: s.lastPreview || s.name,
    turnCount: Number(s.turnCount || 0),
    boundTarget: s.boundTarget,
    createdAt: s.createdAt,
  }));
}

function toggleHistory() {
  const active = activeBoundDocSession();
  if (!active) return;
  if (!historyEl) return;
  if (!historyEl.hidden) {
    closeHistory();
    return;
  }
  renderHistoryItems(localHistoryItems(active));
  historyEl.hidden = false;
  const bt = active.boundTarget;
  sendWs({
    type: 'boundDocHistory',
    ref: normalizeDocRef(bt.ref),
    device: bt.device || null,
  });
}

function updateChip() {
  const el = ensureChip();
  if (!el) return;
  const active = activeBoundDocSession();
  if (!active) {
    el.hidden = true;
    closeHistory();
    return;
  }
  const bt = active.boundTarget;
  el.hidden = false;
  el.dataset.boundPath = bt.ref || '';
  el.dataset.boundDevice = bt.device || '';
  el.dataset.contextMode = String(bt.params?.contextMode || '');
  if (chipNameEl) chipNameEl.textContent = bt.name || '文档';
  if (chipRangeEl) {
    const parts = [formatAnchorRange(bt.anchor)];
    const mode = formatContextMode(active);
    if (mode) parts.push(mode);
    chipRangeEl.textContent = parts.join(' · ');
  }
  if (chipMainEl) {
    chipMainEl.title = document.body.classList.contains('mobile-layer')
      ? '返回文档'
      : '回到文档对应位置';
    chipMainEl.setAttribute('aria-label', chipMainEl.title);
  }
}

function init() {
  if (initDone) return;
  initDone = true;
  const bind = () => {
    if (document.querySelector('#header .header-center')) updateChip();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  // Mobile identity-head moves .header-center children; chatView clears #chat and chatChrome re-inserts its head.
  const mo = new MutationObserver(() => { updateChip(); });
  mo.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('nebflow-session-change', updateChip);
  window.addEventListener('nf:session-switched', updateChip);
  window.addEventListener('sessionRenamed', updateChip);
  window.addEventListener('sessionList', updateChip);
  window.addEventListener('bound-session-anchor-updated', updateChip);
  window.addEventListener('bound-doc-context-updated', updateChip);
  onMessage('boundDocHistory', (msg) => {
    if (!historyEl || historyEl.hidden) return;
    renderHistoryItems(msg.sessions || []);
  });
  onMessage('sessionList', updateChip);
  onMessage('sessionRenamed', updateChip);
  onMessage('boundTargetUpdated', (msg) => {
    const sessions = Array.isArray(state.sessions) ? state.sessions : [];
    const s = sessions.find((x) => x && x.id === msg.sessionId);
    if (s && msg.boundTarget) s.boundTarget = msg.boundTarget;
    updateChip();
  });
}

let initDone = false;
init();

export { updateChip };
