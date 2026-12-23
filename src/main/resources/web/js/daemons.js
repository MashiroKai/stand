// daemons.js — 常驻进程数据面（DaemonService 管家进程的 REST 客户端 + 后台面板分节渲染）。
//
// 常驻进程统一批（2026-12-21，作者令「常驻进程是需要跟随stand启动而启动的」）：
//   · 常驻进程**唯一入口** = 后台面板（#bg-dropdown）的「常驻进程」分节（分节骨架
//     由 bgMergedPanel.js 建，本文件渲染行 + 动作）；旧的顶栏 #daemon-panel（早已
//     无入口的死面）与自动任务面板的常驻进程页签一并退役。
//   · 边界口径：自动任务面板 = 定时/条件触发的任务（转发给 Bot）；常驻进程 =
//     跟随 Stand 启动的长期服务（daemons.json 持久化定义：命令/cwd/env/端口/
//     自启动，boot 扇出拉起，崩溃走 Crashed 可见面 + auto-restart）。
//   · 数据面 = HTTP GET /api/daemons（分节载体开启时 5s 一拍 + 动作后即时刷新）。
//     旧 WS `daemonStatus` 帧后端从未发出过（全仓零广播点），监听随之删除。

import { setHtmlTree } from './dom.js';
import { t } from './i18n.js';
import { toggleHTML } from './toggle.js';
import { key } from './branding.js';
import { openDaemonConfig } from './daemonPanel.js';

// ── Inline icons（与自动任务面板同族的内联描边图标，无 lucide 依赖）──
const ICON_PLAY = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>`;
const ICON_STOP = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;
const ICON_RESTART = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`;
const ICON_LOG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>`;
const ICON_SLIDERS = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="16" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/></svg>`;
const ICON_TRASH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
const ICON_CLOSE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
/* 「更多 ⋯」触发钮图标（手机层动作收拢批 2026-12-23）：实心三点，与行内描边图标同 14px 档。 */
const ICON_MORE = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>`;

// ── State ──────────────────────────────────────────────────
let daemons = [];
let pollTimer = null;
/** @type {string|null} 日志弹层当前展示的 daemon id。 */
let logDaemonId = null;
/** @type {string|null} 更多动作单当前展示的 daemon id（手机层行内「⋯」触发的单）。 */
let moreDaemonId = null;
/** @type {Set<() => void>} */
const daemonListeners = new Set();

function notifyDaemonSubscribers() {
  for (const fn of daemonListeners) {
    try { fn(); } catch {}
  }
}

export function getDaemons() { return daemons.slice(); }
export function normalizeDaemonStatus(raw) { return normalizeStatus(raw); }
export function subscribeDaemons(fn) {
  if (typeof fn !== 'function') return () => {};
  daemonListeners.add(fn);
  return () => daemonListeners.delete(fn);
}

// ── Helpers ────────────────────────────────────────────────
function getToken() {
  try { return localStorage.getItem(key('token')) || ''; } catch { return ''; }
}
function authHeaders() {
  const tok = getToken();
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** Signature of the fields we display — used to skip pointless re-renders. */
function rowSignature(d) {
  return `${d.id}|${normalizeStatus(d.status)}|${d.port ?? ''}|${d.autoStart ? 1 : 0}|${d.name || ''}|${d.portOpen ? 1 : 0}`;
}

function daemonListSignature(list) {
  return list.map(d => `${rowSignature(d)}|${String(d.recentOutput || '').length}`).join(';');
}

/** Defensive status normalize — backend DaemonStatus may serialize as an
 *  object ({"Running": {}}) instead of a plain string ("running"). */
function normalizeStatus(raw) {
  const s = raw || 'stopped';
  return typeof s === 'object'
    ? (Object.keys(s)[0] || '').toLowerCase() || 'stopped'
    : String(s).toLowerCase();
}

/** @param {string} [output] 行内「最近输出」只取最后一行（长行截断）。 */
function lastOutputLine(output) {
  const lines = String(output || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length === 0) return '';
  const last = lines[lines.length - 1];
  return last.length > 68 ? `${last.slice(0, 65)}...` : last;
}

// ── API ────────────────────────────────────────────────────
/** Generic JSON API call. Returns parsed body (or null). Never throws. */
async function apiCall(method, path, body) {
  try {
    const opts = { method, headers: { ...authHeaders(), 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const resp = await fetch(path, opts);
    if (!resp.ok) return null;
    try { return await resp.json(); } catch { return null; }
  } catch { return null; }
}

async function fetchDaemons() {
  try {
    const resp = await fetch('/api/daemons', { headers: authHeaders() });
    if (!resp.ok) return;
    const data = await resp.json();
    const next = Array.isArray(data) ? data : (data.daemons || []);
    const sigChanged = daemonListSignature(daemons) !== daemonListSignature(next);
    daemons = next;
    if (sigChanged) notifyDaemonSubscribers();
  } catch { /* 网络态不炸分节：保留上一帧数据 */ }
}

export async function refreshDaemons() {
  await fetchDaemons();
  return daemons.slice();
}

export async function toggleDaemonAutoStart(id) {
  const d = daemons.find(x => x.id === id);
  if (!d) return false;
  const next = !d.autoStart;
  d.autoStart = next;
  notifyDaemonSubscribers();
  const res = await apiCall('PUT', `/api/daemons/${encodeURIComponent(id)}`, { autoStart: next });
  if (!res) {
    d.autoStart = !next;
    notifyDaemonSubscribers();
    return false;
  }
  await refreshDaemons();
  return true;
}

export async function runDaemonAction(id, act) {
  if (act !== 'start' && act !== 'stop' && act !== 'restart') return false;
  const target = daemons.find(x => x.id === id);
  if (target) {
    target.status = act === 'stop' ? 'stopped' : 'starting';
    notifyDaemonSubscribers();
  }
  await apiCall('POST', `/api/daemons/${encodeURIComponent(id)}/${act}`);
  await refreshDaemons();
  return true;
}

export async function removeDaemon(id) {
  const res = await apiCall('DELETE', `/api/daemons/${encodeURIComponent(id)}`);
  if (res) {
    daemons = daemons.filter(x => x.id !== id);
    notifyDaemonSubscribers();
    return true;
  }
  return false;
}

export { openDaemonConfig };

// ── 后台面板分节渲染（唯一入口）────────────────────────────
function pillLabel(d) {
  const st = normalizeStatus(d.status);
  if (st === 'running') return t('bg.daemon.running');
  if (st === 'starting') return t('bg.daemon.starting');
  const exitHint = st === 'crashed' && d.exitCode != null ? ` (${d.exitCode})` : '';
  return (st === 'crashed' ? t('bg.daemon.crashed') : t('bg.daemon.stopped')) + exitHint;
}

/** @param {any} d 一行常驻进程（状态点 · 名 · 状态词 · 端口链 / 命令 · 自启动开关 · 动作排）。 */
function daemonRowHtml(d) {
  const st = normalizeStatus(d.status);
  const isRunning = st === 'running';
  const isStarting = st === 'starting';
  // 手机层动作收拢（作者令 2026-12-23「多个并排按钮可以合并呀」）：行内只留
  // 「更多 ⋯」一颗圆钮，全量动作进动作单（renderMoreSheet）；桌面行宽充足，维持展开。
  const isMobileLayer = document.body.classList.contains('mobile-layer');
  const portHtml = d.port && d.portOpen
    ? `<a class="bg-daemon-port" href="http://localhost:${esc(d.port)}" target="_blank" rel="noopener noreferrer">localhost:${esc(d.port)} ↗</a>`
    : '';
  // 命令行：title 常驻全值 + 点击展开（手机无 hover，靠点击；.is-open 换回换行态）。
  const cmdHtml = d.command ? `<code class="bg-daemon-cmd" title="${esc(d.command)}" data-daemon-act="cmd">${esc(d.command)}</code>` : '';
  const recent = lastOutputLine(d.recentOutput);
  const autoText = `${esc(t('bg.daemon.autoStart'))} ${d.autoStart ? t('bg.daemon.autoOn') : t('bg.daemon.autoOff')}`;
  const lastLine = recent ? `${autoText} · ${esc(t('bg.daemon.lastOutput'))}: ${esc(recent)}` : autoText;

  const primaryAction = (isRunning || isStarting)
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="stop" data-id="${esc(d.id)}" title="${esc(t('daemons.stop'))}" aria-label="${esc(t('daemons.stop'))}">${ICON_STOP}</button>`
    : `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="start" data-id="${esc(d.id)}" title="${esc(t('daemons.start'))}" aria-label="${esc(t('daemons.start'))}">${ICON_PLAY}</button>`;
  const configBtn = d.hasConfigPanel
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="config" data-id="${esc(d.id)}" title="${esc(t('daemons.config'))}" aria-label="${esc(t('daemons.config'))}">${ICON_SLIDERS}</button>`
    : '';
  const deleteBtn = (!isRunning && !isStarting)
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab bg-daemon-danger" data-daemon-act="delete" data-id="${esc(d.id)}" title="${esc(t('daemons.delete'))}" aria-label="${esc(t('daemons.delete'))}">${ICON_TRASH}</button>`
    : '';
  // 状态点与名字绑成一件（.bg-daemon-id）：flex-wrap 挤行时圆点不可能孤行——
  // 作者实拍（2026-12-23 10:23）信息列被挤窄后第一行就是那颗孤点。
  const actionsHtml = isMobileLayer
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="more" data-id="${esc(d.id)}" title="${esc(t('bg.daemon.more'))}" aria-label="${esc(t('bg.daemon.more'))}">${ICON_MORE}</button>`
    : `${primaryAction}
          <button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="restart" data-id="${esc(d.id)}" title="${esc(t('daemons.restart'))}" aria-label="${esc(t('daemons.restart'))}">${ICON_RESTART}</button>
          <button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="log" data-id="${esc(d.id)}" title="${esc(t('bg.daemon.log'))}" aria-label="${esc(t('bg.daemon.log'))}">${ICON_LOG}</button>
          ${configBtn}
          ${deleteBtn}`;

  return `
    <div class="bg-daemon-row" data-daemon-id="${esc(d.id)}" role="listitem">
      <div class="bg-task-info">
        <div class="bg-task-line bg-daemon-line1">
          <span class="bg-daemon-id"><span class="bg-daemon-dot ${st}"></span><span class="bg-task-name" title="${esc(d.name || d.id)}">${esc(d.name || d.id)}</span></span>
          <span class="bg-daemon-badge is-${esc(st)}">${esc(pillLabel(d))}</span>
          ${portHtml}
          <span class="bg-daemon-uptime">${lastLine}</span>
        </div>
        ${cmdHtml ? `<div class="bg-task-line bg-daemon-line2">${cmdHtml}</div>` : ''}
      </div>
      <div class="bg-daemon-controls">
        ${toggleHTML({ on: !!d.autoStart, label: t('bg.daemon.autoStart'), attrs: `data-daemon-act="autostart" data-id="${esc(d.id)}"` })}
        <div class="ds-btn-row ds-btn-row--icon">${actionsHtml}</div>
      </div>
    </div>
  `;
}

/** 日志弹层（body 级：后台面板载体 overflow:hidden，弹层必须逃出包含块）。 */
function renderLogModal() {
  const existing = document.getElementById('bg-daemon-log-overlay');
  if (!logDaemonId) {
    if (existing) existing.remove();
    return;
  }
  const d = daemons.find((x) => x.id === logDaemonId);
  if (!d) {
    if (existing) existing.remove();
    return;
  }
  const output = String(d.recentOutput || '').trim();
  const html = `
    <div class="bg-daemon-log-backdrop" data-daemon-act="close-log">
      <div class="bg-daemon-log-dialog" role="dialog" aria-modal="true" aria-label="${esc(t('bg.daemon.logTitle'))}">
        <div class="bg-daemon-log-head">
          <button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab ui-close-btn" data-daemon-act="close-log" title="${esc(t('bg.daemon.logClose'))}" aria-label="${esc(t('bg.daemon.logClose'))}">${ICON_CLOSE}</button>
          <div class="bg-daemon-log-title-wrap">
            <span class="bg-daemon-log-title">${esc(d.name || d.id)}</span>
            <span class="bg-daemon-badge is-${esc(normalizeStatus(d.status))}">${esc(pillLabel(d))}</span>
          </div>
        </div>
        ${d.command ? `<div class="bg-daemon-log-cmd"><code class="bg-daemon-cmd">${esc(d.command)}</code></div>` : ''}
        <pre class="bg-daemon-log-pre">${output ? esc(output) : esc(t('bg.daemon.noOutput'))}</pre>
      </div>
    </div>
  `;
  if (existing) setHtmlTree(existing, html);
  else {
    const overlay = document.createElement('div');
    overlay.id = 'bg-daemon-log-overlay';
    setHtmlTree(overlay, html);
    document.body.appendChild(overlay);
  }
}

function closeLogModal() {
  logDaemonId = null;
  renderLogModal();
}

/** 更多动作单（body 级，与日志弹层同一逃包含块理由：后台面板载体 overflow:hidden）。
 *  手机层行内只留「⋯」触发，全量动作（启停/重启/日志/配置/删除）收进单里。
 *  动作条目沿用 data-daemon-act 属性表 → 与行内按钮走同一 onSectionClick 分发臂。 */
function renderMoreSheet() {
  const existing = document.getElementById('bg-daemon-more-overlay');
  if (!moreDaemonId) {
    if (existing) existing.remove();
    return;
  }
  const d = daemons.find((x) => x.id === moreDaemonId);
  if (!d) {
    moreDaemonId = null;
    if (existing) existing.remove();
    return;
  }
  const st = normalizeStatus(d.status);
  const actionable = st === 'running' || st === 'starting';
  const items = [
    {
      act: actionable ? 'stop' : 'start',
      label: t(actionable ? 'daemons.stop' : 'daemons.start'),
      icon: actionable ? ICON_STOP : ICON_PLAY,
    },
    { act: 'restart', label: t('daemons.restart'), icon: ICON_RESTART },
    { act: 'log', label: t('bg.daemon.log'), icon: ICON_LOG },
  ];
  if (d.hasConfigPanel) items.push({ act: 'config', label: t('daemons.config'), icon: ICON_SLIDERS });
  if (!actionable) items.push({ act: 'delete', label: t('daemons.delete'), icon: ICON_TRASH, danger: true });
  const html = `
    <div class="bg-daemon-more-backdrop" data-daemon-act="close-more">
      <div class="bg-daemon-more-sheet" role="menu" aria-label="${esc(t('bg.daemon.more'))}">
        <div class="bg-daemon-more-title">${esc(d.name || d.id)}</div>
        ${items.map((it) => `
          <button type="button" role="menuitem" class="bg-daemon-more-item${it.danger ? ' is-danger' : ''}" data-daemon-act="${it.act}" data-id="${esc(d.id)}">${it.icon}<span>${esc(it.label)}</span></button>
        `).join('')}
        <button type="button" role="menuitem" class="bg-daemon-more-item" data-daemon-act="close-more"><span>${esc(t('bg.daemon.moreCancel'))}</span></button>
      </div>
    </div>
  `;
  if (existing) setHtmlTree(existing, html);
  else {
    const overlay = document.createElement('div');
    overlay.id = 'bg-daemon-more-overlay';
    setHtmlTree(overlay, html);
    document.body.appendChild(overlay);
  }
}

function closeMoreSheet() {
  moreDaemonId = null;
  renderMoreSheet();
}

function renderSection() {
  const carrier = document.getElementById('bg-dropdown');
  const list = carrier?.querySelector('.bg-section-daemons .bg-daemon-list');
  if (!carrier || !list) return;
  const runningCount = daemons.filter((d) => normalizeStatus(d.status) === 'running').length;
  const label = carrier.querySelector('.bg-section-daemons .mh-bg-grp');
  if (label) label.textContent = `${t('bg.sectionDaemons')} · ${runningCount}`;
  setHtmlTree(list, daemons.map(daemonRowHtml).join(''));
  renderLogModal();
  renderMoreSheet();
}

function onSectionClick(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const btn = target.closest('[data-daemon-act]');
  if (!btn) return;
  const act = btn.getAttribute('data-daemon-act');
  if (act === 'close-log') {
    if (btn.classList.contains('bg-daemon-log-backdrop') && target !== btn) return;
    closeLogModal();
    return;
  }
  if (act === 'close-more') {
    // 背衬自点才收单；点在单内（非条目）穿透忽略 —— 与 close-log 同一守卫形。
    if (btn.classList.contains('bg-daemon-more-backdrop') && target !== btn) return;
    closeMoreSheet();
    return;
  }
  if (act === 'cmd') {
    // 命令行点击展开/收起（title 常驻全值；手机无 hover 靠点击，桌面同链路）。
    if (btn instanceof HTMLElement) btn.classList.toggle('is-open');
    return;
  }
  const id = btn.getAttribute('data-id');
  if (!id) return;
  if (act === 'more') {
    moreDaemonId = id;
    renderMoreSheet();
    return;
  }
  if (moreDaemonId) closeMoreSheet(); // 实动作一律先收单（动作单开着时点条目）
  if (act === 'autostart') {
    toggleDaemonAutoStart(id);
    return;
  }
  if (act === 'start' || act === 'stop' || act === 'restart') {
    runDaemonAction(id, act);
    return;
  }
  if (act === 'log') {
    logDaemonId = id;
    refreshDaemons();
    renderLogModal();
    return;
  }
  if (act === 'config') {
    openDaemonConfig(id, btn);
    return;
  }
  if (act === 'delete') {
    const name = daemons.find(x => x.id === id)?.name || id;
    window.__showConfirm?.(t('daemons.deleteTitle'), t('daemons.deleteConfirm', { name }), async () => {
      await removeDaemon(id);
    });
  }
}

/**
 * 后台面板「常驻进程」分节接线（main.js 启动期调一次）：渲染 + 订阅 + 载体开启
 * 时低频轮询 + 日志弹层的 Escape 退出。
 */
export function initBgResidentSection() {
  const carrier = document.getElementById('bg-dropdown');
  const list = carrier?.querySelector('.bg-section-daemons .bg-daemon-list');
  if (!carrier || !list) return;

  renderSection();
  // 启动即取数（fire-and-forget）：常驻进程「随 Stand 启动而启动」的面板侧镜像 ——
  // 不能等首个 5s 轮询或一次动作才见到列表（否则开面就是「· 0」空节）。
  void refreshDaemons();
  const unsub = subscribeDaemons(() => renderSection());

  // 面板开着才轮询（旧自动任务面板挂载期常开轮询的收敛）；5s 与旧面板同拍。
  // 开合真源 = 载体 .hidden 类（main.js toggle；不是 .open —— #reminder-panel 才用）。
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (document.visibilityState !== 'hidden' && !carrier.classList.contains('hidden')) {
      refreshDaemons();
    }
  }, 5000);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && moreDaemonId) { closeMoreSheet(); return; }
    if (e.key === 'Escape' && logDaemonId) closeLogModal();
  });
  // 动作单是 body 级浮层（与日志弹层同一逃包含块理由）——载体上的 onSectionClick
  // 收不到它的点击；这里给单内点击开一条到**同一分发臂**的路（条目动作/背衬自点）。
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target || !target.isConnected) return;
    if (!target.closest('.bg-daemon-more-backdrop')) return;
    onSectionClick(e);
  });
  carrier.addEventListener('click', onSectionClick);
  window.addEventListener('locale-changed', () => renderSection());
  void unsub; // 分节随载体页面生命周期常驻（initBgMergedPanel 同生命周期），无需退订
}
