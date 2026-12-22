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
// #5820（常驻进程面板按 Bot 区分）：组名走 Bot 快照缓存（botMode 单源），头像走
// botAvatarMark 生成头像（与 Bot 身份体系同一渲染源）；到达经 BOT_CACHE_UPDATED
// 事件驱动重渲；Bot 未知名回退原始 id，未归属组殿后。
import { EVENTS } from './events.js';
import { ensureBotsLoaded, getCachedBots } from './botMode.js';
import { renderBotAvatarSvg } from './botAvatarMark.js';

// ── Inline icons（与自动任务面板同族的内联描边图标，无 lucide 依赖）──
const ICON_PLAY = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>`;
const ICON_STOP = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;
const ICON_RESTART = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`;
const ICON_LOG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>`;
const ICON_SLIDERS = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="16" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/></svg>`;
const ICON_TRASH = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
const ICON_CLOSE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;

// ── State ──────────────────────────────────────────────────
let daemons = [];
let pollTimer = null;
/** @type {string|null} 日志弹层当前展示的 daemon id。 */
let logDaemonId = null;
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

/** Signature of the fields we display — used to skip pointless re-renders.
 *  #5820：exitCode（状态语义化的红档判据）与 ownerBotId（分组归属）都在展示面
 *  上，变化必须触发重渲。 */
function rowSignature(d) {
  return `${d.id}|${normalizeStatus(d.status)}|${d.port ?? ''}|${d.autoStart ? 1 : 0}|${d.name || ''}|${d.portOpen ? 1 : 0}|${d.exitCode ?? ''}|${String(d.ownerBotId || '')}`;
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
/** #5820 ① 状态语义化：退出码 0 = 自行正常退出（不是真异常）⇒ 面上走中性
 *  「已退出」档（红点红字不再出现）；非零（或未知）退出码才算崩溃语义。
 *  返回值只用于**点/徽章的 CSS 档位**；文案语义仍按原始状态分流（pillLabel）。 */
function daemonDisplayStatus(d) {
  const st = normalizeStatus(d.status);
  if (st !== 'crashed') return st;
  return typeof d.exitCode === 'number' && d.exitCode === 0 ? 'stopped' : 'crashed';
}

function pillLabel(d) {
  const st = normalizeStatus(d.status);
  if (st === 'running') return t('bg.daemon.running');
  if (st === 'starting') return t('bg.daemon.starting');
  if (st === 'crashed') {
    // 零值不红不占位（#5820 ①）：「异常退出 (0)」这种自相矛盾的零值档退役。
    if (typeof d.exitCode === 'number' && d.exitCode === 0) return t('bg.daemon.exited');
    const exitHint = d.exitCode != null ? ` (${d.exitCode})` : '';
    return t('bg.daemon.crashed') + exitHint;
  }
  return t('bg.daemon.stopped');
}

/** #5820 ③：daemon command 归一（后端 List[String] → JSON 数组；旧手写配置可能
 *  是单字符串）→ 去空分段。 */
function daemonCommandParts(command) {
  const raw = Array.isArray(command) ? command : String(command || '').split(/\s+/);
  return raw.map((s) => String(s).trim()).filter(Boolean);
}

/** #5820 ③：命令行收敛显示 —— 只亮可执行名（裸路径只显示文件名），完整命令
 *  收进 title tooltip 与日志弹层，不再整条裸奔。 */
function daemonCommandLabel(parts) {
  if (parts.length === 0) return '';
  const first = parts[0];
  const base = /[\\/]/.test(first) ? (first.split(/[\\/]/).pop() || first) : first;
  return parts.length > 1 ? `${base} · ${t('bg.daemon.argsN', { n: parts.length - 1 })}` : base;
}

/** @param {any} d 一行常驻进程（状态点 · 名 · 状态词 · 端口链 / 命令 · 自启动开关 · 动作排）。 */
function daemonRowHtml(d) {
  const st = daemonDisplayStatus(d);
  const isRunning = st === 'running';
  const isStarting = st === 'starting';
  const portHtml = d.port && d.portOpen
    ? `<a class="bg-daemon-port" href="http://localhost:${esc(d.port)}" target="_blank" rel="noopener noreferrer">localhost:${esc(d.port)} ↗</a>`
    : '';
  const cmdParts = daemonCommandParts(d.command);
  const cmdFull = cmdParts.join(' ');
  const cmdHtml = cmdFull
    ? `<code class="bg-daemon-cmd" title="${esc(cmdFull)}">${esc(daemonCommandLabel(cmdParts))}</code>`
    : '';
  const recent = lastOutputLine(d.recentOutput);
  // #5820 ①：「自启动 已开启」文字段删除 —— 右侧开关本身就是这一状态的唯一
  // affordance，零值不再重复占一行；有最近输出才保留该段。
  const lastLine = recent ? `${esc(t('bg.daemon.lastOutput'))}: ${esc(recent)}` : '';

  const primaryAction = (isRunning || isStarting)
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="stop" data-id="${esc(d.id)}" title="${esc(t('daemons.stop'))}" aria-label="${esc(t('daemons.stop'))}">${ICON_STOP}</button>`
    : `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="start" data-id="${esc(d.id)}" title="${esc(t('daemons.start'))}" aria-label="${esc(t('daemons.start'))}">${ICON_PLAY}</button>`;
  const configBtn = d.hasConfigPanel
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="config" data-id="${esc(d.id)}" title="${esc(t('daemons.config'))}" aria-label="${esc(t('daemons.config'))}">${ICON_SLIDERS}</button>`
    : '';
  const deleteBtn = (!isRunning && !isStarting)
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab bg-daemon-danger" data-daemon-act="delete" data-id="${esc(d.id)}" title="${esc(t('daemons.delete'))}" aria-label="${esc(t('daemons.delete'))}">${ICON_TRASH}</button>`
    : '';

  return `
    <div class="bg-daemon-row" data-daemon-id="${esc(d.id)}" role="listitem">
      <div class="bg-task-info">
        <div class="bg-task-line bg-daemon-line1">
          <span class="bg-daemon-dot ${st}"></span>
          <span class="bg-task-name" title="${esc(d.name || d.id)}">${esc(d.name || d.id)}</span>
          <span class="bg-daemon-badge is-${esc(st)}">${esc(pillLabel(d))}</span>
          ${portHtml}
          ${lastLine ? `<span class="bg-daemon-uptime">${lastLine}</span>` : ''}
        </div>
        ${cmdHtml ? `<div class="bg-task-line bg-daemon-line2">${cmdHtml}</div>` : ''}
      </div>
      <div class="bg-daemon-controls">
        ${toggleHTML({ on: !!d.autoStart, label: t('bg.daemon.autoStart'), attrs: `data-daemon-act="autostart" data-id="${esc(d.id)}"` })}
        <div class="ds-btn-row ds-btn-row--icon">
          ${primaryAction}
          <button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="restart" data-id="${esc(d.id)}" title="${esc(t('daemons.restart'))}" aria-label="${esc(t('daemons.restart'))}">${ICON_RESTART}</button>
          <button type="button" class="ds-btn-row__item ds-btn-row__item--icon g2-fab" data-daemon-act="log" data-id="${esc(d.id)}" title="${esc(t('bg.daemon.log'))}" aria-label="${esc(t('bg.daemon.log'))}">${ICON_LOG}</button>
          ${configBtn}
          ${deleteBtn}
        </div>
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
            <span class="bg-daemon-badge is-${esc(daemonDisplayStatus(d))}">${esc(pillLabel(d))}</span>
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

/**
 * #5820：daemon 按 Bot 分组。归属字段 = `ownerBotId`（daemons.json 稀疏键，
 * GET /api/daemons 加性出键）；组名/头像走 Bot 快照缓存（botMode 单源），Bot
 * 未知名回退原始 id。组头复用野节点分组头语言（main/bgAgents.js bgOrphanGroup
 * 同款：**标签不是行** —— 不占行集、不入「签 == 行数」计数）。全都没有归属时
 * 不出组头（现状零回归）；只要有一条有归属，未归属条目归「未归属 / 全局」殿后。
 * @param {any[]} daemons
 * @returns {{groups: {key: string, owner: string, bot: any, rows: any[]}[], anyAssigned: boolean}}
 */
function daemonGroups(daemons) {
  const botById = new Map();
  for (const b of getCachedBots()) {
    const id = b && b.id != null ? String(b.id) : '';
    if (id && !botById.has(id)) botById.set(id, b);
  }
  /** @type {Map<string, {key: string, owner: string, bot: any, rows: any[]}>} */
  const groups = new Map();
  for (const d of daemons) {
    const owner = String(d.ownerBotId || '').trim();
    const key = owner || '__unassigned__';
    if (!groups.has(key)) {
      groups.set(key, { key, owner, bot: owner ? (botById.get(owner) || null) : null, rows: [] });
    }
    groups.get(key).rows.push(d);
  }
  const list = [...groups.values()];
  const anyAssigned = list.some((g) => g.owner);
  const ordered = anyAssigned
    ? [...list.filter((g) => g.owner), ...list.filter((g) => !g.owner)]
    : list;
  return { groups: ordered, anyAssigned };
}

/** 组头（标签面）：头像槽（注水后出镜）+ 组名；计数只进 aria 语义不上屏
 *  （与野节点组头同口径）。@param {{key: string, owner: string, bot: any, rows: any[]}} g */
function daemonGroupHeadHtml(g) {
  const botName = g.bot && typeof g.bot.name === 'string' ? g.bot.name.trim() : '';
  const name = botName || g.owner || t('bg.daemon.unassigned');
  const avatar = g.bot
    ? `<span class="bg-daemon-group-avatar" data-daemon-bot-avatar="${esc(g.key)}"></span>`
    : '';
  return '<div class="bg-orphan-group bg-daemon-group" data-bg-orphan-group="1" role="presentation" aria-label="' +
    esc(`${name} · ${g.rows.length}`) + '">' + avatar +
    '<span class="bg-orphan-group-name">' + esc(name) + '</span>' +
    '</div>';
}

/** #5820：Bot 组头像注水 —— 骨架由模板给出，节点走 botAvatarMark 生成头像
 *  （renderBotAvatarSvg：与 Bot 身份体系同一渲染源，avatar 缺省走默认档）。
 *  @param {Element|null} list */
function hydrateDaemonGroupAvatars(list) {
  if (!list || !list.querySelectorAll) return;
  const slots = list.querySelectorAll('.bg-daemon-group-avatar[data-daemon-bot-avatar]');
  if (slots.length === 0) return;
  const bots = getCachedBots();
  for (const slot of slots) {
    const key = slot.getAttribute('data-daemon-bot-avatar') || '';
    const bot = bots.find((b) => b && b.id != null && String(b.id) === key);
    if (!bot) continue;
    const node = renderBotAvatarSvg(bot && bot.avatar ? bot.avatar : null, 14);
    if (node) {
      slot.textContent = '';
      slot.appendChild(node);
    }
  }
}

function renderSection() {
  const carrier = document.getElementById('bg-dropdown');
  const list = carrier?.querySelector('.bg-section-daemons .bg-daemon-list');
  if (!carrier || !list) return;
  const runningCount = daemons.filter((d) => normalizeStatus(d.status) === 'running').length;
  const label = carrier.querySelector('.bg-section-daemons .mh-bg-grp');
  if (label) label.textContent = `${t('bg.sectionDaemons')} · ${runningCount}`;
  const { groups, anyAssigned } = daemonGroups(daemons);
  setHtmlTree(list, groups.map((g) => (anyAssigned ? daemonGroupHeadHtml(g) : '') + g.rows.map(daemonRowHtml).join('')).join(''));
  hydrateDaemonGroupAvatars(list);
  renderLogModal();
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
  const id = btn.getAttribute('data-id');
  if (!id) return;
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

  // #5820：Bot 快照懒加载 —— 有归属 daemon 才需要组名/头像。分节首渲可能早于
  // Bot 快照到达（组头先回退原始 id），快照落缓存后由 BOT_CACHE_UPDATED 重渲
  // 出组名/头像（渲染幂等）。监听**恒挂**、不套 botEnabled 闸 —— 快照缓存是
  // 事件源（setCachedBots 无条件广播），ensureBotsLoaded 内部自带 botEnabled 闸
  // （关档时零开销）。失败静默：组头回退原始 id / 未归属语。与分节同页面生命
  // 周期常驻（initBgMergedPanel 同款），无需退订。
  ensureBotsLoaded().catch(() => {});
  window.addEventListener(EVENTS.BOT_CACHE_UPDATED, () => renderSection());

  // 面板开着才轮询（旧自动任务面板挂载期常开轮询的收敛）；5s 与旧面板同拍。
  // 开合真源 = 载体 .hidden 类（main.js toggle；不是 .open —— #reminder-panel 才用）。
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (document.visibilityState !== 'hidden' && !carrier.classList.contains('hidden')) {
      refreshDaemons();
    }
  }, 5000);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && logDaemonId) closeLogModal();
  });
  carrier.addEventListener('click', onSectionClick);
  window.addEventListener('locale-changed', () => renderSection());
  void unsub; // 分节随载体页面生命周期常驻（initBgMergedPanel 同生命周期），无需退订
}
