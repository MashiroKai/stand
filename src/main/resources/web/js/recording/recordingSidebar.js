// recordingSidebar.js — 录音面板（电脑端侧栏列表，批 2b + 批 2c 审计补齐）。
//
// 宿主机制照收藏面板（index.html 的 #panel-recordings + activityBar.js 的
// registerSidePanel/showSidePanel/initSidePanels）：本模块只负责把列表画进
// #panel-recordings，侧栏的显隐/激活态全归 activityBar 的注册表。
//
// 结构（示意 v2 画面 a）：
//   · 头：panel-title「录音」+ 右上 32px 毛玻璃胶囊（[录音 toggle][导入]；点导入选文件 / 也可把音频直接拖进面板）
//   · 体：当前引擎胶囊（名字 + 在线状态点；点开列引擎 + 末项「管理转写引擎…」；
//     一条都没配 = 「配置转写引擎」引导钮）→ 搜索框 → 录音卡片列表
//   · 活动栏图标右上绿色数字丸 = 已完成还没打开看过的条数（localStorage 记 seen）
// 交互：点卡片 → 看板文稿页（recordingTranscriptTab.js）；失败行原地重试。
// 进度实时更新：唯一数据源 = 批 1 的 WS 推送（subscribeRecordingUpdates）。

import { t } from '../i18n.js';
import { escapeHtml, statusIcon } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import {
  listRecordings, uploadRecordingAudio, importRecording, retryRecording, deleteRecording, renameRecording,
  subscribeRecordingUpdates, listRecordingEngines, setEngineRoles, testRecordingEngine,
  listProjectNames,
  createCapture, putCaptureChunk, finalizeCapture, discardCapture, listUnfinishedCaptures,
} from './recordingApi.js';
import {
  recordStatusView, recordMetaParts, engineShortName, formatClock, formatBytes, progressView,
} from './recordingPanelCore.js';
import { errorView, engineUsable } from './recordingApiCore.js';
import { openRecordingTab, broadcastRecordingFrame } from './recordingTranscriptTab.js';
import { createStandSelect } from '../components/standSelect.js';
import { pcmCaptureSupported, startPcmCapture, titleStamp } from './recordingCapture.js';
import { createDraftUploader, defaultChunkStore, resumePendingCaptures } from './recordingDraftQueue.js';
import { enhanceSwipeRow, closeActiveSwipe } from '../components/swipeActions.js';
import { showPopupMenu } from '../contextMenu.js';
import { FORWARD_ICON } from '../forwardIcon.js';
import {
  canForwardRecording, forwardRecording, exportMarkdownForRecording,
  confirmDeleteRecording, openRenameDialog, RECORDING_ICON,
} from './recordingActions.js';

const PANEL_ID = 'panel-recordings';
const LIST_ID = 'recording-panel-list';
const ENGINE_HOST_ID = 'recording-engine-host';
const PROJECT_HOST_ID = 'recording-project-host';
const CAPTURE_HOST_ID = 'recording-capture-host';
const SEARCH_INPUT_ID = 'recording-search-input';
/** 已看过的录音 id（「已完成还没看过」= 不在本表里的 completed 条数）。 */
const SEEN_KEY = 'nebflow_recording_seen_v1';
/** 导入时关联的项目名（项目术语表来源；可选，空 = 不关联）。 */
const PROJECT_KEY = 'nebflow_recording_project_v1';
/** 引擎在线探测节流（真实 /test 探测，每引擎 60 秒最多一次）。 */
const PROBE_TTL_MS = 60000;

/** @type {{items: any[], loaded: boolean, loading: boolean, error: any, actionError: any, importing: boolean, query: string, dragOver: boolean}} */
const state = {
  items: [],
  loaded: false,
  loading: false,
  error: null,
  actionError: null,
  importing: false,
  query: '',
  dragOver: false,
};

/** @type {{loaded: boolean, loading: boolean, error: any, engines: any[], defaultEngineId: string|null, backupEngineId: string|null, menuOpen: boolean, busy: string}} */
const engineState = {
  loaded: false,
  loading: false,
  error: null,
  engines: [],
  defaultEngineId: null,
  backupEngineId: null,
  menuOpen: false,
  busy: '',
};

/** @type {Map<string, {ok: boolean, atMs: number, maxDurationS?: number}>} 引擎在线状态（最近一次真实探测）。 */
const probes = new Map();

let mounted = false;
/** @type {null | (() => void)} */
let unsubscribe = null;
/** @type {any} */
let projectPicker = null;
/** 导入关联项目（项目名 / 空串 = 不关联）。 */
let projectId = '';
/** @type {string[]} */
let projects = [];
let projectsLoaded = false;
/** 应用内直录状态（批 2：分块落盘 + 音量 + 样本计时 + 暂停 + 找回）。 */
const capture = {
  active: false,
  paused: false,
  busy: false,
  startedAtMs: 0,
  /** @type {any} */
  session: null,
  /** @type {any} */
  uploader: null,
  captureId: '',
  /** @type {Promise<any> | null} */
  draftPromise: null,
  /** @type {any[]} 草稿建好之前到达的块（按理 5s 内不会，防御） */
  preDraft: [],
  savedBytes: 0,
  savedDurationMs: 0,
  saveState: '',
  /** @type {null | {code: string, message: string}} */
  saveError: null,
  level: 0,
  maxDurationS: 14400,
  limitWarned: false,
  title: '',
  /** 批次代号：丢弃后让在途的 createCapture 回调失效并删掉刚建好的草稿。 */
  gen: 0,
  /** @type {Promise<any>} */
  chain: Promise.resolve(),
  /** @type {any} 草稿创建失败原因 */
  draftError: null,
  /** @type {null | {code: string, message: string}} */
  error: null,
  /** @type {any} */
  timer: null,
  /** @type {any[]} 中断找回卡的草稿（服务端未完成草稿） */
  recoverDrafts: [],
  recoverBusy: '',
  /** @type {null | {code: string, message: string}} */
  recoverError: null,
};

function listHost() {
  return document.getElementById(LIST_ID);
}

// ── 未读数字丸（活动栏图标）───────────────────────────────────────────────

function seenSet() {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch { return new Set(); }
}

function saveSeen(set) {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...set].slice(-500))); } catch { /* 存不了只影响下次 */ }
}

function unreadCount() {
  const seen = seenSet();
  return state.items.filter((r) => String(r?.status || '') === 'completed'
    && !seen.has(String(r?.id || ''))).length;
}

function paintBadge() {
  const btn = document.getElementById('recording-btn');
  if (!btn) return;
  // 角标槽在 index.html 的按钮里（.activity-badge = 全站统一绿色计数丸，零新样式）。
  const badge = btn.querySelector('.activity-badge');
  if (!(badge instanceof HTMLElement)) return;
  const n = unreadCount();
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n <= 0;
}

/** 打开过一份录音的文稿（转写完成）= 记入 seen ⇒ 数字丸减一。 */
export function markRecordingSeen(id) {
  const recId = String(id || '');
  if (!recId) return;
  const seen = seenSet();
  if (seen.has(recId)) return;
  seen.add(recId);
  saveSeen(seen);
  paintBadge();
}

// ── 列表 ──────────────────────────────────────────────────────────────────

/** 副行读数（时长 · 说话人 · 段数 · 引擎 · 体积），缺席项不出。 */
function metaLine(summary) {
  const m = recordMetaParts(summary);
  const parts = [];
  if (m.durationS) parts.push(formatClock(m.durationS));
  if (m.speakerCount) parts.push(t('recording.list.speakerCount', { n: String(m.speakerCount) }));
  if (m.segmentCount) parts.push(t('recording.list.segmentCount', { n: String(m.segmentCount) }));
  if (m.engineName) {
    const short = engineShortName(m.engineName);
    parts.push(m.usedBackup ? t('recording.list.engineBackup', { name: short }) : short);
  }
  if (m.sizeBytes) parts.push(formatBytes(m.sizeBytes));
  return parts.join(' · ');
}

/** 失败原因（错误码映射的标题句；未收录的码原样带原因）。 */
function errorReasonOf(st) {
  if (!st.errorCode && !st.errorMessage) return '';
  const ev = errorView({ code: st.errorCode, message: st.errorMessage });
  if (ev.through) return st.errorMessage || t('recording.list.errorLine', { code: st.errorCode });
  const hint = ev.hintKey ? ` ${t(ev.hintKey)}` : '';
  return `${t(ev.titleKey)}${hint}`;
}

function isBusyStatus(status) {
  const s = String(status || '');
  return s === 'running' || s === 'queued' || s === 'submitting';
}

/** 一张录音卡片：标题 / 元信息 / 状态（/进度/失败原因）+ 右侧缩略块（悬停换 ⋯ 钮）；
 *  失败行原地重试。 */
function rowHtml(summary) {
  const id = String(summary?.id || '');
  const title = String(summary?.title || id);
  const st = recordStatusView(summary);
  const pv = progressView(summary);
  const busy = isBusyStatus(summary?.status) || pv.running;
  const statusText = st.usedBackup
    ? `${t(st.statusKey)} · ${t('recording.list.backupBadge')}`
    : t(st.statusKey);
  const progress = pv.running
    ? `<div class="recording-progress" role="progressbar" data-recording-progress="${pv.pct}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pv.pct}">`
      + `<span class="recording-progress-fill" style="width:${pv.pct}%"></span></div>`
      + `<div class="recording-item-progress-text">${escapeHtml(
        pv.etaLabel
          ? t('recording.list.progressEta', { pct: String(pv.pct), eta: pv.etaLabel })
          : t('recording.list.progressOnly', { pct: String(pv.pct) }),
      )}</div>`
    : '';
  const note = busy
    ? `<div class="recording-item-note">${statusIcon('info', 12)}<span>${escapeHtml(t('recording.list.runningNote'))}</span></div>`
    : '';
  const reason = errorReasonOf(st);
  const err = reason ? `<div class="recording-item-error">${escapeHtml(reason)}</div>` : '';
  const thumbIcon = String(summary?.status || '') === 'completed' ? 'audio-lines' : 'mic';
  const retry = st.errorCode
    ? `<button type="button" class="recording-item-retry" data-rec-retry="${escapeHtml(id)}" title="${escapeHtml(t('recording.doc.retryBtn'))}" aria-label="${escapeHtml(t('recording.doc.retryBtn'))}">${statusIcon('rotate-ccw', 16)}</button>`
    : `<span class="recording-item-thumb" aria-hidden="true">${statusIcon(thumbIcon, 16)}</span>`;
  return `<div class="recording-row recording-tone--${st.tone}${busy ? ' recording-row--running' : ''}" data-rec-row="${escapeHtml(id)}">`
    + `<button type="button" class="recording-item" data-recording-open="${escapeHtml(id)}">`
    + `<span class="recording-item-main">`
    + `<span class="recording-item-title">${escapeHtml(title)}</span>`
    + `<span class="recording-item-meta">${escapeHtml(metaLine(summary))}</span>`
    + `<span class="recording-item-status">${escapeHtml(statusText)}</span>`
    + `${progress}${err}${note}`
    + `</span>`
    + `</button>`
    + `${retry}`
    + `<button type="button" class="row-more" data-rec-more="${escapeHtml(id)}" title="${escapeHtml(t('recording.action.more'))}" aria-label="${escapeHtml(t('recording.action.more'))}">${RECORDING_ICON.more(16)}</button>`
    + `</div>`;
}

function visibleItems() {
  const q = state.query.trim().toLowerCase();
  const list = q
    ? state.items.filter((r) => String(r?.title || '').toLowerCase().includes(q))
    : state.items;
  return list.slice().sort((a, b) => {
    const ar = isBusyStatus(a?.status) ? 1 : 0;
    const br = isBusyStatus(b?.status) ? 1 : 0;
    if (ar !== br) return br - ar;
    return Number(b?.createdAtMs || 0) - Number(a?.createdAtMs || 0);
  });
}

/** 重画列表体（空/载入/失败/正常四态），并给每行挂横拖操作 + 悬停/右键菜单。 */
function paintList() {
  const host = listHost();
  if (!host) return;
  if (state.loading && !state.items.length) {
    setHtmlTree(host, `<div class="recording-list-note">${escapeHtml(t('recording.list.loading'))}</div>`);
    return;
  }
  if (state.error) {
    setHtmlTree(
      host,
      `<div class="recording-list-note recording-list-note--err">${escapeHtml(
        t('recording.list.loadFailed', { code: String(state.error.code || '') }),
      )}</div>`
      + `<div class="recording-list-note recording-list-note--detail">${escapeHtml(String(state.error.message || ''))}</div>`,
    );
    return;
  }
  if (!state.items.length) {
    setHtmlTree(host, `<div class="recording-list-note">${escapeHtml(t('recording.list.empty'))}</div>`);
    return;
  }
  const items = visibleItems();
  if (!items.length) {
    setHtmlTree(host, `<div class="recording-list-note">${escapeHtml(t('recording.mobile.noMatch'))}</div>`);
    return;
  }
  const actionErr = state.actionError
    ? `<div class="recording-list-note recording-list-note--err" role="alert">${escapeHtml(state.actionError.code
      ? t('recording.list.errorLine', { code: String(state.actionError.code) })
      : String(state.actionError.message || ''))}${state.actionError.message && state.actionError.code ? ` · ${escapeHtml(String(state.actionError.message))}` : ''}</div>`
    : '';
  setHtmlTree(host, actionErr + items.map(rowHtml).join(''));
  wireSidebarRows(host);
}

function captureLocked() {
  return Boolean(capture.active || capture.busy);
}

function rowMenuItems(summary) {
  const id = String(summary?.id || '');
  const locked = captureLocked();
  const busy = isBusyStatus(summary?.status) || locked;
  const canForward = canForwardRecording(summary);
  return [
    {
      label: t('recording.doc.renameBtn'),
      icon: 'pencil',
      disabled: locked,
      onClick: () => { openRenameFor(summary); },
    },
    {
      label: t('recording.doc.forwardBtn'),
      // 台账 5766：统一转发入口（forwardIcon.js 单源，contextMenu 的 iconSvg 槽优先），
      // 不再走 lucide 'forward' 字形。
      iconSvg: FORWARD_ICON,
      disabled: !canForward || locked,
      onClick: () => { void forwardFromRow(summary); },
    },
    {
      label: t('recording.doc.exportBtn'),
      icon: 'download',
      disabled: locked,
      onClick: () => { void exportFromRow(summary); },
    },
    { divider: true },
    {
      label: t('recording.doc.deleteBtn'),
      icon: 'trash',
      danger: true,
      disabled: busy,
      onClick: () => { confirmDeleteFromRow(summary); },
    },
  ];
}

function wireSidebarRows(host) {
  const rows = host.querySelectorAll('.recording-row[data-rec-row]');
  for (const row of rows) {
    const id = row.getAttribute('data-rec-row') || '';
    const summary = state.items.find((r) => String(r?.id || '') === id) || null;
    if (!summary) continue;
    const busy = isBusyStatus(summary.status);
    const canForward = canForwardRecording(summary);
    enhanceSwipeRow(row, {
      equalWidth: false,
      revealMode: 'margin',
      ignoreSelector: '.row-more',
      locked: () => captureLocked() || isBusyStatus(summary.status),
      bindContextMenu: true,
      contextMenu: () => rowMenuItems(summary),
      actions: [
        {
          key: 'more',
          label: t('recording.action.more'),
          ariaLabel: t('recording.action.more'),
          icon: RECORDING_ICON.more(18),
          tone: 'neutral',
          className: 'recording-swipe-btn',
          fallbackWidth: 36,
          onClick: () => {
            const r = row.getBoundingClientRect();
            showPopupMenu(Math.round(r.right - 12), Math.round(r.top + 8), rowMenuItems(summary));
          },
        },
        {
          key: 'forward',
          label: t('recording.doc.forwardBtn'),
          ariaLabel: t('recording.doc.forwardBtn'),
          icon: RECORDING_ICON.forward(18),
          tone: 'neutral',
          className: 'recording-swipe-btn',
          fallbackWidth: 36,
          disabled: () => !canForward || captureLocked(),
          onClick: async () => { await forwardFromRow(summary); },
        },
        {
          key: 'delete',
          label: t('recording.doc.deleteBtn'),
          ariaLabel: t('recording.doc.deleteBtn'),
          icon: RECORDING_ICON.delete(18),
          danger: true,
          className: 'recording-swipe-btn',
          fallbackWidth: 36,
          disabled: () => busy || captureLocked(),
          onClick: () => { confirmDeleteFromRow(summary); },
        },
      ],
    });
    // row-more 需相对行盒绝对定位（不能被 .swipe-content 的定位盒吞掉）。
    const more = row.querySelector('.row-more');
    if (more) row.appendChild(more);
    row.addEventListener('pointerenter', () => row.classList.add('is-hover'));
    row.addEventListener('pointerleave', () => row.classList.remove('is-hover'));
  }
}

function openRenameFor(summary) {
  if (!summary || captureLocked()) return;
  const id = String(summary.id || '');
  openRenameDialog({
    value: String(summary.title || ''),
    onSave: async (title) => {
      const rec = await renameRecording(id, title);
      const patch = rec && typeof rec === 'object' ? rec : { id, title };
      state.items = state.items.map((r) => (String(r?.id || '') === id ? { ...r, ...patch } : r));
      paintList();
      broadcastRecordingFrame({ ...summary, ...patch });
    },
  });
}

async function forwardFromRow(summary) {
  const id = String(summary?.id || '');
  if (!id || captureLocked()) return;
  state.actionError = null;
  try {
    await forwardRecording(id, summary);
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.actionError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    paintList();
  }
}

async function exportFromRow(summary) {
  const id = String(summary?.id || '');
  if (!id || captureLocked()) return;
  state.actionError = null;
  try {
    await exportMarkdownForRecording(id, { title: String(summary?.title || ''), download: true });
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.actionError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    paintList();
  }
}

function confirmDeleteFromRow(summary) {
  const id = String(summary?.id || '');
  if (!id) return;
  if (captureLocked() || isBusyStatus(summary?.status)) {
    state.actionError = { code: 'ALREADY_RUNNING', message: t('recording.list.captureLockNote') };
    paintList();
    return;
  }
  void confirmDeleteRecording({
    title: String(summary?.title || ''),
    onConfirm: async () => {
      try {
        await deleteRecording(id);
        state.actionError = null;
        state.items = state.items.filter((r) => String(r?.id || '') !== id);
        paintList();
        paintBadge();
        void import('./recordingTranscriptTab.js')
          .then((m) => { if (typeof m.closeRecordingTab === 'function') m.closeRecordingTab(id); })
          .catch(() => {});
      } catch (err) {
        const e = /** @type {any} */ (err);
        state.actionError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
        paintList();
      }
    },
  });
}

/** 读一次列表（打开面板 / 手动刷新 / 导入完成后）。 */
export async function reloadRecordingList() {
  state.loading = true;
  state.error = null;
  paintList();
  try {
    const items = await listRecordings();
    state.items = Array.isArray(items) ? items : [];
    state.loaded = true;
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.error = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
  } finally {
    state.loading = false;
    paintList();
    paintImportBtn();
    paintBadge();
  }
}

/** WS 帧落地：就地替换该录音的行（列表未加载过则整表取一次）。 */
function applyFrame(rec) {
  const id = String(rec?.id || '');
  if (!id) return;
  const idx = state.items.findIndex((r) => String(r?.id || '') === id);
  const summary = { ...(rec || {}) };
  if (idx >= 0) state.items[idx] = { ...state.items[idx], ...summary, segments: state.items[idx].segments };
  else state.items = [summary, ...state.items];
  paintList();
  paintBadge();
  broadcastRecordingFrame(summary);
}

// ── 引擎胶囊（当前引擎 + 在线点 + 下拉）───────────────────────────────────

function engineById(id) {
  return engineState.engines.find((e) => String(e?.id || '') === String(id || '')) || null;
}

async function reloadEngines() {
  engineState.loading = true;
  engineState.error = null;
  paintEngine();
  try {
    const cfg = await listRecordingEngines();
    engineState.engines = Array.isArray(cfg.engines) ? cfg.engines : [];
    engineState.defaultEngineId = cfg.defaultEngineId || null;
    engineState.backupEngineId = cfg.backupEngineId || null;
    engineState.loaded = true;
  } catch (err) {
    const e = /** @type {any} */ (err);
    engineState.error = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    engineState.loaded = true;
  } finally {
    engineState.loading = false;
  }
  paintEngine();
  probeDefaultEngine();
}

/** 当前默认引擎的在线状态 = 一次真实 /test 探测（60 秒节流；结果只读，不写回配置）。 */
function probeDefaultEngine() {
  const def = engineById(engineState.defaultEngineId);
  if (!def || !engineUsable(def)) {
    paintEngine();
    return;
  }
  const id = String(def.id);
  const last = probes.get(id);
  if (last && Date.now() - last.atMs < PROBE_TTL_MS) return;
  probes.set(id, { ok: false, atMs: 0 }); // 在途占位（避免并发翻倍）
  void testRecordingEngine(id)
    .then((res) => {
      probes.set(id, { ok: !!res, atMs: Date.now(), maxDurationS: Number(res?.maxDurationS) || 0 });
    })
    .catch(() => { probes.set(id, { ok: false, atMs: Date.now() }); })
    .finally(() => { paintEngine(); });
}

function enginePillHtml() {
  if (!engineState.loaded && engineState.loading) {
    return `<button type="button" class="recording-engine" disabled><span class="recording-engine-dot"></span>`
      + `<span class="recording-engine-name">${escapeHtml(t('recording.engine.summaryLoading'))}</span></button>`;
  }
  const def = engineById(engineState.defaultEngineId);
  if (!def) {
    return `<button type="button" class="recording-engine recording-engine--guide" data-rec-engine-act="manage">`
      + `<span class="recording-engine-name">${escapeHtml(t('recording.list.engineNone'))}</span>`
      + `<span class="recording-item-chev" aria-hidden="true">${statusIcon('chevron-right', 14)}</span></button>`;
  }
  const usable = engineUsable(def);
  const probe = probes.get(String(def.id));
  const dotCls = !usable ? 'is-off' : (probe && probe.atMs ? (probe.ok ? 'is-on' : 'is-off') : '');
  return `<button type="button" class="recording-engine" id="recording-engine-btn" data-rec-engine-act="toggle"`
    + ` aria-haspopup="listbox" aria-expanded="${engineState.menuOpen ? 'true' : 'false'}">`
    + `<span class="recording-engine-dot ${dotCls}" aria-hidden="true"></span>`
    + `<span class="recording-engine-name" title="${escapeHtml(String(def.name || ''))}">${escapeHtml(engineShortName(String(def.name || '')))}</span>`
    + `</button>`;
}

function engineMenuHtml() {
  if (!engineState.menuOpen) return '';
  const rows = engineState.engines.map((e) => {
    const id = String(e?.id || '');
    const isDef = id === String(engineState.defaultEngineId || '');
    const isBackup = id === String(engineState.backupEngineId || '');
    const usable = engineUsable(e);
    const tag = isDef
      ? t('recording.engine.roleDefault')
      : (isBackup ? t('recording.engine.roleBackup')
        : (usable ? t('recording.engine.configured') : t('recording.engine.credentialMissing')));
    return `<button type="button" class="recording-engine-item${isDef ? ' is-on' : ''}" role="option" aria-selected="${isDef ? 'true' : 'false'}"`
      + ` data-rec-engine-pick="${escapeHtml(id)}"${usable ? '' : ' disabled'}>`
      + `<span class="recording-engine-dot ${usable ? 'is-on' : 'is-off'}" aria-hidden="true"></span>`
      + `<span class="recording-engine-item-name">${escapeHtml(String(e?.name || id))}</span>`
      + `<span class="recording-engine-item-tag">${escapeHtml(tag)}</span>`
      + `${isDef ? statusIcon('check', 14) : ''}</button>`;
  }).join('');
  const err = engineState.error
    ? `<div class="recording-list-note recording-list-note--err" role="alert">${escapeHtml(
      t('recording.list.errorLine', { code: String(engineState.error.code || '') }),
    )}${engineState.error.message ? ` · ${escapeHtml(String(engineState.error.message))}` : ''}</div>`
    : '';
  return `<div class="recording-engine-menu" role="listbox" aria-label="${escapeHtml(t('recording.mobile.engineSheetTitle'))}">`
    + (rows || `<div class="recording-list-note">${escapeHtml(t('recording.engine.empty'))}</div>`)
    + err
    + `<button type="button" class="recording-engine-item recording-engine-item--manage" data-rec-engine-act="manage">`
    + `<span class="recording-engine-item-name">${escapeHtml(t('recording.list.engineManage'))}</span>`
    + `${statusIcon('chevron-right', 14)}</button>`
    + `</div>`;
}

function paintEngine() {
  const host = document.getElementById(ENGINE_HOST_ID);
  if (!host) return;
  setHtmlTree(host, enginePillHtml() + engineMenuHtml());
}

async function pickEngine(id) {
  if (!id || engineState.busy) return;
  if (String(engineState.defaultEngineId || '') === id) { engineState.menuOpen = false; paintEngine(); return; }
  engineState.busy = id;
  engineState.error = null;
  const backup = String(engineState.backupEngineId || '');
  try {
    await setEngineRoles({ defaultEngineId: id, backupEngineId: backup === id ? null : (backup || null) });
    engineState.menuOpen = false;
    await reloadEngines();
  } catch (err) {
    const e = /** @type {any} */ (err);
    engineState.error = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    paintEngine();
  } finally {
    engineState.busy = '';
  }
}

/** 「管理转写引擎…」/「配置转写引擎」⇒ 设置面板的录音转写引擎节。 */
async function openEngineSettings() {
  engineState.menuOpen = false;
  paintEngine();
  try {
    const { openSettingsPanel } = await import('../sidebar.js');
    if (typeof openSettingsPanel === 'function') openSettingsPanel();
  } catch { /* 设置面板打不开时保持原位 */ }
  requestAnimationFrame(() => {
    const body = document.getElementById('recording-section-body');
    const toggle = document.getElementById('recording-advance-toggle');
    if (body && body.hidden && toggle) toggle.click();
    const sec = document.getElementById('recording-section');
    if (sec && typeof sec.scrollIntoView === 'function') sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
}

// ── 导入（玻璃圆钮 / 拖入面板 / 应用内直录）──────────────────────────────

function saveProjectId() {
  try {
    if (projectId) localStorage.setItem(PROJECT_KEY, projectId);
    else localStorage.removeItem(PROJECT_KEY);
  } catch { /* 存不了只影响下次 */ }
}

function loadSavedProjectId() {
  try { return String(localStorage.getItem(PROJECT_KEY) || ''); } catch { return ''; }
}

/** 项目选择器（可选；只决定导入时带不带该项目的术语表）。 */
function mountProjectSelect() {
  const host = document.getElementById(PROJECT_HOST_ID);
  if (!host) return;
  if (projectPicker) { try { projectPicker.destroy(); } catch { /* ignore */ } projectPicker = null; }
  setHtmlTree(host, '');
  const options = [{ value: '', label: t('recording.project.none') }]
    .concat(projects.map((name) => ({ value: name, label: name })));
  projectPicker = createStandSelect({
    options,
    value: projectId,
    placeholder: t('recording.project.none'),
    fullWidth: true,
    className: 'recording-project-select',
    ariaLabel: t('recording.project.aria'),
    onChange: (val) => {
      projectId = String(val || '');
      saveProjectId();
    },
  });
  host.appendChild(projectPicker.el);
}

async function loadProjects() {
  if (projectsLoaded) return;
  projectsLoaded = true;
  projects = await listProjectNames();
  if (projectId && !projects.includes(projectId)) {
    projectId = '';
    saveProjectId();
  }
  const row = document.getElementById('recording-project-row');
  if (row instanceof HTMLElement) row.hidden = !projects.length;
  mountProjectSelect();
}

function paintImportBtn() {
  const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('recording-import-btn'));
  if (btn) btn.disabled = state.importing || capture.busy;
  paintRecordBtn();
}

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : (n > 1 ? 1 : n);
}

function captureErrorText(err, fallbackKey) {
  const code = String(err?.code || '');
  const key = fallbackKey
    || (code === 'MIC_DENIED' ? 'recording.record.micDenied'
      : code === 'MIC_UNAVAILABLE' ? 'recording.record.micUnavailable'
        : code === 'CAPTURE_UNSUPPORTED' ? 'recording.record.unsupported'
          : code === 'STORAGE_FAILED' || code === 'SAVE_FAILED' ? 'recording.record.saveFailed'
            : code === 'NO_CHUNKS' ? 'recording.record.noUnsentChunk'
              : code === 'CAPTURE_FINALIZE_FAILED' || code === 'CHUNKS_INCOMPLETE' ? 'recording.record.finalizeFailed'
                : 'recording.record.failed');
  return { code: code || 'CAPTURE_FAILED', message: t(key) };
}

/** 找回卡上的短时间戳（`12-17 14:32`，语言无关）。 */
function formatShortTime(ms) {
  const d = new Date(Number(ms) || 0);
  const p = (v) => String(v).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 直录中「已保存 / 保存中 / 重试中 / 保存失败」的状态句。 */
function saveNoteText() {
  if (capture.saveState === 'retrying') return t('recording.record.saveRetrying');
  if (capture.saveState === 'failed') return t('recording.record.saveFailed');
  if (capture.savedDurationMs > 0) {
    return t('recording.record.saved', { time: formatClock(capture.savedDurationMs / 1000) });
  }
  return t('recording.record.saving');
}

/** 引擎时长上限（探测读数 > 引擎配置 > 后端默认 14400s = 4h）。 */
function resolveMaxDurationS() {
  const def = engineById(engineState.defaultEngineId);
  const probe = def ? probes.get(String(def.id)) : null;
  const fromProbe = Number(probe && probe.maxDurationS);
  if (Number.isFinite(fromProbe) && fromProbe > 0) return fromProbe;
  const fromEngine = Number(def && def.maxDurationS);
  if (Number.isFinite(fromEngine) && fromEngine > 0) return fromEngine;
  return 14400;
}

function captureBarHtml() {
  const out = [];
  if (capture.active) {
    if (capture.busy) {
      return `<div class="recording-capture-bar is-live is-busy" role="status">`
        + `<span class="recording-capture-text">${escapeHtml(t('recording.record.uploading'))}</span></div>`;
    }
    const elapsed = capture.session ? Number(capture.session.elapsedS()) || 0 : 0;
    const pct = Math.round(clamp01(capture.level) * 100);
    const paused = capture.paused;
    const title = paused ? t('recording.record.pausedTitle') : t('recording.record.recordingTitle');
    // 采集传输主控（capture-transport-spec §2）：动作行只有两枚 —— 停止（主操作
    // 40×40 墨色实底圆钮 + 实心方块 18px）与取消（文字钮，最右）；paused 时位置不变。
    // 暂停/继续只归顶栏 toggle，录制条不再出现 pause/resume 文字钮。
    const stopLabel = escapeHtml(t('recording.record.stopBtn'));
    const actions = `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon ds-btn-row__item--primary" data-rec-capture="stop"`
      + ` title="${stopLabel}" aria-label="${stopLabel}">${statusIcon('square', 18)}</button>`
      + `<button type="button" class="ds-btn-row__item" data-rec-capture="cancel">${escapeHtml(t('recording.record.cancelBtn'))}</button>`;
    const errCls = capture.saveState === 'failed' || capture.saveState === 'retrying' ? ' is-err' : '';
    const note = escapeHtml(saveNoteText());
    const warn = capture.limitWarned
      ? `<div class="recording-capture-note is-warn" data-rec-limit-warn>${escapeHtml(t('recording.record.limitSoon'))}</div>`
      : '';
    out.push(
      `<div class="recording-capture-bar is-live${paused ? ' is-paused' : ''}" role="status" aria-label="${escapeHtml(title)}">`
      + `<div class="recording-capture-head">`
      + `<span class="recording-capture-dot" aria-hidden="true"></span>`
      + `<span class="recording-capture-title">${escapeHtml(title)}</span>`
      + `<span class="recording-capture-time" data-rec-capture-time>${escapeHtml(formatClock(elapsed))}</span>`
      + `</div>`
      + `<div class="recording-capture-volume" role="meter" data-rec-volume aria-label="${escapeHtml(t('recording.record.level'))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">`
      + `<span class="recording-capture-volume-fill" data-rec-volume-fill style="width:${pct}%"></span>`
      + `</div>`
      + `<div class="recording-capture-note${errCls}" data-rec-save-note>${note}</div>`
      + warn
      + `<div class="ds-btn-row recording-capture-actions">${actions}</div>`
      + `</div>`
    );
    return out.join('');
  }
  if (capture.error) {
    out.push(`<div class="recording-capture-bar is-error" role="status">`
      + `<span class="recording-capture-text recording-item-error" role="alert">${escapeHtml(capture.error.message)}</span></div>`);
  }
  for (const d of (capture.recoverDrafts || [])) {
    const id = String(d?.captureId || '');
    if (!id) continue;
    const busy = capture.recoverBusy === id;
    const dur = formatClock((Number(d.durationMs) || 0) / 1000);
    const size = formatBytes(Number(d.bytes) || 0) || '0 KB';
    const when = formatShortTime(d.lastChunkAtMs);
    out.push(
      `<div class="recording-capture-bar is-recover" role="status" data-rec-recover="${escapeHtml(id)}">`
      + `<div class="recording-capture-head">`
      + `<span class="recording-capture-recover-ic" aria-hidden="true">${statusIcon('clock', 14)}</span>`
      + `<span class="recording-capture-title">${escapeHtml(t('recording.record.recoverTitle'))}</span>`
      + `<span class="recording-capture-time">${escapeHtml(dur)}</span>`
      + `</div>`
      + `<div class="recording-capture-note" data-rec-recover-meta>${escapeHtml(t('recording.record.savedAt', { size, when }))}</div>`
      + `<div class="ds-btn-row recording-capture-actions">`
      + `<button type="button" class="ds-btn-row__item ds-btn-row__item--primary" data-rec-recover-act="finalize" data-rec-recover-id="${escapeHtml(id)}"${busy ? ' disabled' : ''}>${escapeHtml(busy ? t('recording.record.uploading') : t('recording.record.recoverTranscribe'))}</button>`
      + `<button type="button" class="ds-btn-row__item" data-rec-recover-act="discard" data-rec-recover-id="${escapeHtml(id)}"${busy ? ' disabled' : ''}>${escapeHtml(t('recording.record.recoverDiscard'))}</button>`
      + `</div></div>`
    );
  }
  if (capture.recoverError) {
    out.push(`<div class="recording-capture-bar is-error" role="status">`
      + `<span class="recording-capture-text recording-item-error" role="alert">${escapeHtml(capture.recoverError.message)}</span></div>`);
  }
  return out.join('');
}

function paintCapture() {
  const host = document.getElementById(CAPTURE_HOST_ID);
  if (host) setHtmlTree(host, captureBarHtml());
  if (capture.active || capture.busy) closeActiveSwipe();
  paintRecordBtn();
}

function paintRecordBtn() {
  const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('recording-record-btn'));
  if (!btn) return;
  // 唯一 toggle 三态（capture-transport-spec §1）：idle=mic 开始 / live=pause 暂停 /
  // paused=play 继续；aria-pressed 语义 = 处于采集中（live/paused 皆 true）。
  const sess = !capture.active ? 'idle' : (capture.paused ? 'paused' : 'live');
  const icon = sess === 'idle' ? 'mic' : (sess === 'paused' ? 'play' : 'pause');
  const labelKey = sess === 'idle' ? 'recording.record.startBtn'
    : (sess === 'paused' ? 'recording.record.resumeBtn' : 'recording.record.pauseBtn');
  btn.setAttribute('aria-pressed', capture.active ? 'true' : 'false');
  btn.disabled = capture.busy || state.importing;
  const label = t(labelKey);
  btn.title = label;
  btn.setAttribute('aria-label', label);
  if (btn.dataset.iconState !== icon) {
    btn.dataset.iconState = icon;
    setHtmlTree(btn, statusIcon(icon, 16));
  }
}

/** 音量条就地更新（每帧调用，不重画整条 capture bar）。 */
function updateVolumeDom(level) {
  const host = document.getElementById(CAPTURE_HOST_ID);
  if (!host) return;
  const pct = Math.round(clamp01(level) * 100);
  const meter = host.querySelector('[data-rec-volume]');
  if (meter) meter.setAttribute('aria-valuenow', String(pct));
  const fill = host.querySelector('[data-rec-volume-fill]');
  if (fill instanceof HTMLElement) fill.style.width = `${pct}%`;
}

/** 保存状态行就地更新（避免每块都重画按钮）。 */
function updateSaveNoteDom() {
  if (!capture.active || capture.busy) return;
  const host = document.getElementById(CAPTURE_HOST_ID);
  const noteEl = host ? host.querySelector('[data-rec-save-note]') : null;
  if (!noteEl) { paintCapture(); return; }
  const isErr = capture.saveState === 'failed' || capture.saveState === 'retrying';
  noteEl.classList.toggle('is-err', isErr);
  noteEl.textContent = saveNoteText();
}

function startCaptureClock() {
  stopCaptureClock();
  capture.timer = setInterval(() => {
    const session = capture.session;
    if (!capture.active || !session) return;
    const elapsed = Number(session.elapsedS()) || 0;
    const host = document.getElementById(CAPTURE_HOST_ID);
    const timeEl = host ? host.querySelector('[data-rec-capture-time]') : null;
    if (timeEl) timeEl.textContent = formatClock(elapsed);
    const limit = Number(capture.maxDurationS) || 0;
    if (limit > 0 && !capture.busy) {
      if (elapsed >= limit) {
        // 到点自动停（后端 maxDurationS 预检同口径，避免白录）。
        void finishDirectRecording();
      } else if (elapsed >= limit * 0.95 && !capture.limitWarned) {
        capture.limitWarned = true;
        paintCapture();
      }
    }
  }, 1000);
}

function stopCaptureClock() {
  if (capture.timer) { clearInterval(capture.timer); capture.timer = null; }
}

function onUploaderState(st) {
  const prevState = capture.saveState;
  capture.savedBytes = Number(st?.totalBytes) || capture.savedBytes;
  capture.savedDurationMs = Number(st?.totalDurationMs) || capture.savedDurationMs;
  capture.saveState = String(st?.state || '');
  capture.saveError = st?.error || null;
  if (!capture.active) return;
  if (prevState !== capture.saveState && (capture.saveState === 'failed' || capture.saveState === 'retrying')) {
    paintCapture();
  } else {
    updateSaveNoteDom();
  }
}

/** 一块 PCM 到手：串行写入本地队列（IndexedDB）并触发后台上传。 */
function handleChunk(chunk) {
  if (!chunk || !chunk.bytes) return;
  const seq = Number(chunk.seq);
  if (!Number.isFinite(seq)) return;
  const uploader = capture.uploader;
  if (!uploader) {
    if (capture.active) capture.preDraft.push({ seq, bytes: chunk.bytes });
    return;
  }
  capture.chain = capture.chain.then(async () => {
    try {
      await uploader.enqueueChunk(seq, chunk.bytes);
    } catch (err) {
      if (capture.uploader !== uploader) return;
      capture.saveState = 'failed';
      capture.saveError = { code: String(err?.code || 'SAVE_FAILED'), message: String(err?.message || '') };
      if (capture.active) paintCapture();
    }
  });
}

function resetCaptureSession() {
  capture.active = false;
  capture.busy = false;
  capture.paused = false;
  capture.session = null;
  capture.uploader = null;
  capture.captureId = '';
  capture.draftPromise = null;
  capture.preDraft = [];
  capture.startedAtMs = 0;
  capture.level = 0;
  capture.saveState = '';
  capture.saveError = null;
  capture.draftError = null;
  capture.limitWarned = false;
  capture.chain = Promise.resolve();
}

async function beginDirectRecording() {
  if (capture.active || capture.busy) return;
  capture.error = null;
  capture.recoverError = null;
  paintCapture();
  if (!pcmCaptureSupported()) {
    capture.error = { code: 'CAPTURE_UNSUPPORTED', message: t('recording.record.unsupported') };
    paintCapture();
    return;
  }
  let session;
  try {
    session = await startPcmCapture({
      onChunk: (chunk) => { handleChunk(chunk); },
      onLevel: (lvl) => { capture.level = clamp01(lvl); updateVolumeDom(capture.level); },
    });
  } catch (err) {
    capture.error = captureErrorText(err);
    paintCapture();
    return;
  }
  const gen = ++capture.gen;
  capture.active = true;
  capture.paused = false;
  capture.busy = false;
  capture.session = session;
  capture.startedAtMs = Date.now();
  capture.captureId = '';
  capture.uploader = null;
  capture.preDraft = [];
  capture.chain = Promise.resolve();
  capture.draftError = null;
  capture.savedBytes = 0;
  capture.savedDurationMs = 0;
  capture.saveState = '';
  capture.saveError = null;
  capture.level = 0;
  capture.limitWarned = false;
  capture.maxDurationS = resolveMaxDurationS();
  capture.title = t('recording.record.defaultTitle', { stamp: titleStamp(new Date()) });
  startCaptureClock();
  paintCapture();
  // 拿麦成功后才建草稿（权限被拒 ⇒ 不产生任何草稿）。
  capture.draftPromise = (async () => {
    try {
      const created = await createCapture({
        mimeType: 'audio/pcm',
        sampleRate: 16000,
        channels: 1,
        title: capture.title,
        projectId: projectId || undefined,
      });
      const id = String(created.captureId || '');
      if (capture.gen !== gen || !capture.active || !id) {
        if (id) { try { await discardCapture(id); } catch { /* ignore */ } }
        return null;
      }
      const uploader = createDraftUploader({
        captureId: id,
        api: { putCaptureChunk },
        store: defaultChunkStore(),
        onState: onUploaderState,
      });
      capture.captureId = id;
      capture.uploader = uploader;
      const queued = capture.preDraft.splice(0);
      for (const c of queued) handleChunk(c);
      if (capture.active) paintCapture();
      return uploader;
    } catch (err) {
      capture.draftError = err;
      if (capture.gen === gen) {
        capture.saveState = 'failed';
        capture.saveError = { code: String(err?.code || 'CREATE_FAILED'), message: String(err?.detail || err?.message || '') };
        if (capture.active) paintCapture();
      }
      return null;
    }
  })();
}

function togglePauseCapture() {
  const session = capture.session;
  if (!capture.active || !session || capture.busy) return;
  if (capture.paused) {
    session.resume();
    capture.paused = false;
  } else {
    session.pause();
    capture.paused = true;
    capture.level = 0;
    updateVolumeDom(0);
  }
  paintCapture();
}

async function finishDirectRecording() {
  if (!capture.active || capture.busy) return;
  capture.busy = true;
  stopCaptureClock();
  paintCapture();
  const session = capture.session;
  const draftPromise = capture.draftPromise;
  try { if (session) await session.stop(); } catch { /* ignore */ }
  try { if (draftPromise) await draftPromise; } catch { /* ignore */ }
  if (capture.draftError) {
    const err = capture.draftError;
    resetCaptureSession();
    capture.error = captureErrorText(err);
    paintCapture();
    return;
  }
  const uploader = capture.uploader;
  const captureId = capture.captureId;
  const title = capture.title;
  const noSamples = session ? Number(session.totalSamples()) <= 0 : true;
  // 先等所有块进本地队列并全部确认上传；失败 ⇒ 保留草稿进找回卡。
  let flushError = null;
  try {
    await capture.chain;
    if (noSamples) {
      if (uploader) await uploader.discard().catch(() => {});
      if (captureId) await discardCapture(captureId).catch(() => {});
    } else if (uploader) {
      await uploader.flush();
    }
  } catch (err) {
    flushError = err;
  }
  if (flushError || noSamples) {
    resetCaptureSession();
    capture.error = {
      code: noSamples ? 'NO_CHUNKS' : String(flushError?.code || 'SAVE_FAILED'),
      message: t(noSamples ? 'recording.record.noUnsentChunk' : 'recording.record.saveFailed'),
    };
    paintCapture();
    await reloadRecoverDrafts();
    return;
  }
  // finalize：服务端拼 WAV → 建录音入队 → 删草稿目录。
  try {
    await finalizeCapture(captureId, { title: title || undefined, projectId: projectId || undefined });
    resetCaptureSession();
    capture.error = null;
    paintCapture();
    await reloadRecordingList();
    await reloadRecoverDrafts();
  } catch (err) {
    resetCaptureSession();
    const code = String(err?.code || 'CAPTURE_FINALIZE_FAILED');
    capture.error = {
      code,
      message: t(code === 'NO_CHUNKS' ? 'recording.record.noUnsentChunk' : 'recording.record.finalizeFailed'),
    };
    paintCapture();
    await reloadRecoverDrafts();
  }
}

async function discardDirectRecording() {
  if (capture.busy) return;
  const session = capture.session;
  const uploader = capture.uploader;
  const captureId = capture.captureId;
  const draftPromise = capture.draftPromise;
  capture.gen += 1;
  try { if (session) session.cancel(); } catch { /* ignore */ }
  stopCaptureClock();
  resetCaptureSession();
  capture.error = null;
  paintCapture();
  try { if (draftPromise) await draftPromise; } catch { /* ignore */ }
  // 若草稿在丢弃瞬间才建好，draftPromise 的 gen 校验会删掉它；已建好的在这里删。
  try { if (uploader) await uploader.discard(); } catch { /* ignore */ }
  if (captureId) { try { await discardCapture(captureId); } catch { /* ignore */ } }
  await reloadRecoverDrafts();
}

/** 顶栏 toggle 点击分派（capture-transport-spec §1）：idle → 开始；live/paused → 暂停/继续。 */
function toggleDirectRecording() {
  if (!capture.active) { void beginDirectRecording(); return; }
  togglePauseCapture();
}

// ── 中断找回卡 ──────────────────────────────────────────────────────────────

async function reloadRecoverDrafts() {
  try {
    const list = await listUnfinishedCaptures();
    const ownId = capture.active && capture.captureId ? String(capture.captureId) : '';
    capture.recoverDrafts = (Array.isArray(list) ? list : []).filter((d) => {
      const id = String(d?.captureId || '');
      return id && id !== ownId;
    });
  } catch { /* 列表接口不可用时不打扰 */ }
  paintCapture();
}

function resumePersistedDrafts() {
  try {
    void resumePendingCaptures({
      api: { putCaptureChunk },
      store: defaultChunkStore(),
      onState: () => {},
    }).catch(() => {});
  } catch { /* ignore */ }
}

async function recoverFinalizeDraft(id) {
  if (!id || capture.recoverBusy) return;
  capture.recoverBusy = id;
  capture.error = null;
  capture.recoverError = null;
  paintCapture();
  try {
    await finalizeCapture(id, { projectId: projectId || undefined });
    capture.recoverBusy = '';
    await reloadRecordingList();
    await reloadRecoverDrafts();
  } catch (err) {
    capture.recoverBusy = '';
    const code = String(err?.code || 'CAPTURE_FINALIZE_FAILED');
    capture.recoverError = {
      code,
      message: t(code === 'NO_CHUNKS' ? 'recording.record.noUnsentChunk' : 'recording.record.finalizeFailed'),
    };
    await reloadRecoverDrafts();
  }
}

async function recoverDiscardDraft(id) {
  if (!id || capture.recoverBusy) return;
  capture.recoverBusy = id;
  capture.error = null;
  capture.recoverError = null;
  paintCapture();
  try { await discardCapture(id); } catch { /* 已被删/过期 ⇒ 刷新即无 */ }
  capture.recoverBusy = '';
  await reloadRecoverDrafts();
}

async function pickAndImport() {
  if (state.importing || capture.busy) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/*,video/mp4,video/quicktime';
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (file) void doImport(file);
  });
  input.click();
}

/** @param {File} file */
async function doImport(file) {
  state.importing = true;
  paintImportBtn();
  try {
    const up = await uploadRecordingAudio(file, { name: file.name, mimeType: file.type || undefined });
    // 契约（批 1）：导入腿认 `path` = 上传腿回来的 resourceKey。
    await importRecording({
      path: up.resourceKey,
      title: file.name.replace(/\.[^.]+$/, ''),
      projectId: projectId || undefined,
    });
    await reloadRecordingList();
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.error = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    paintList();
  } finally {
    state.importing = false;
    paintImportBtn();
  }
}

function firstAudioFile(ev) {
  const dt = ev && ev.dataTransfer;
  if (!dt || !dt.files || !dt.files.length) return null;
  for (const f of dt.files) {
    if (!f) continue;
    if (/^audio\//.test(String(f.type || '')) || /\.(wav|mp3|m4a|aac|flac|ogg|mp4|mov)$/i.test(String(f.name || ''))) return f;
  }
  return null;
}

/** 失败行原地重试。 */
async function retryFromRow(id) {
  if (!id) return;
  state.error = null;
  try {
    await retryRecording(id);
    await reloadRecordingList();
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.error = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    paintList();
  }
}

/** 拖音频进面板 = 导入。 */
function onPanelDragOver(ev) {
  if (!ev.dataTransfer) return;
  const types = Array.from(ev.dataTransfer.types || []);
  if (!types.includes('Files')) return;
  ev.preventDefault();
  if (!state.dragOver) {
    state.dragOver = true;
    document.getElementById(PANEL_ID)?.classList.add('is-dragover');
  }
}

function onPanelDragLeave(ev) {
  const panel = document.getElementById(PANEL_ID);
  if (!panel) return;
  if (ev.relatedTarget && panel.contains(/** @type {Node} */ (ev.relatedTarget))) return;
  state.dragOver = false;
  panel.classList.remove('is-dragover');
}

function onPanelDrop(ev) {
  const panel = document.getElementById(PANEL_ID);
  state.dragOver = false;
  panel?.classList.remove('is-dragover');
  const file = firstAudioFile(ev);
  if (!file) return;
  ev.preventDefault();
  void doImport(file);
}

/** 委托点击：行 → 文稿页；重试；引擎胶囊/下拉项。 */
function onPanelClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const row = target.closest('[data-recording-open]');
  if (row) {
    openRecordingTab(row.getAttribute('data-recording-open') || '');
    return;
  }
  const retryBtn = target.closest('[data-rec-retry]');
  if (retryBtn) {
    void retryFromRow(retryBtn.getAttribute('data-rec-retry') || '');
    return;
  }
  const moreBtn = target.closest('[data-rec-more]');
  if (moreBtn) {
    const id = moreBtn.getAttribute('data-rec-more') || '';
    const summary = state.items.find((r) => String(r?.id || '') === id);
    if (summary) {
      const rect = moreBtn.getBoundingClientRect();
      showPopupMenu(Math.round(rect.left), Math.round(rect.bottom + 4), rowMenuItems(summary));
    }
    return;
  }
  if (target.closest('#recording-import-btn')) {
    void pickAndImport();
    return;
  }
  if (target.closest('#recording-record-btn')) {
    toggleDirectRecording();
    return;
  }
  const capAct = target.closest('[data-rec-capture]');
  if (capAct) {
    const kind = capAct.getAttribute('data-rec-capture');
    if (kind === 'stop') void finishDirectRecording();
    else if (kind === 'cancel') void discardDirectRecording();
    return;
  }
  const recAct = target.closest('[data-rec-recover-act]');
  if (recAct) {
    const kind = recAct.getAttribute('data-rec-recover-act');
    const recId = recAct.getAttribute('data-rec-recover-id') || '';
    if (kind === 'finalize') void recoverFinalizeDraft(recId);
    else if (kind === 'discard') void recoverDiscardDraft(recId);
    return;
  }
  const pick = target.closest('[data-rec-engine-pick]');
  if (pick) {
    void pickEngine(pick.getAttribute('data-rec-engine-pick') || '');
    return;
  }
  const act = target.closest('[data-rec-engine-act]');
  if (act) {
    const kind = act.getAttribute('data-rec-engine-act');
    if (kind === 'toggle') {
      engineState.menuOpen = !engineState.menuOpen;
      paintEngine();
    } else if (kind === 'manage') {
      void openEngineSettings();
    }
    return;
  }
  // 点面板空白处收起引擎下拉
  if (engineState.menuOpen && !target.closest('.recording-engine-host')) {
    engineState.menuOpen = false;
    paintEngine();
  }
}

// ── 挂载 ──────────────────────────────────────────────────────────────────

/**
 * 面板首帧（activityBar 初始化时经动态 import 拉起一次）。
 * 幂等：已挂载则只补一次列表读取。
 */
export function mountRecordingSidebar() {
  const panel = document.getElementById(PANEL_ID);
  if (!panel) return;
  if (!mounted) {
    mounted = true;
    setHtmlTree(
      panel,
      `<div class="panel-header">`
      + `<span class="panel-title">${escapeHtml(t('recording.list.title'))}</span>`
      + `<div class="header-actions-pill recording-panel-head-actions" role="toolbar" aria-label="${escapeHtml(t('recording.list.title'))}">`
      + `<button type="button" class="recording-panel-head-btn recording-record-btn" id="recording-record-btn"`
      + ` aria-pressed="false" title="${escapeHtml(t('recording.record.startBtn'))}" aria-label="${escapeHtml(t('recording.record.startBtn'))}">`
      + `${statusIcon('mic', 16)}</button>`
      + `<button type="button" class="recording-panel-head-btn recording-import-btn" id="recording-import-btn"`
      + ` title="${escapeHtml(t('recording.mobile.importBtn'))}" aria-label="${escapeHtml(t('recording.mobile.importBtn'))}">`
      + `${statusIcon('upload', 16)}</button>`
      + `</div>`
      + `</div>`
      + `<div class="recording-panel-body" id="recording-panel-body">`
      + `<div class="recording-engine-host" id="${ENGINE_HOST_ID}"></div>`
      + `<div class="recording-project-row" id="recording-project-row" hidden>`
      + `<span class="recording-project-label">${escapeHtml(t('recording.project.label'))}</span>`
      + `<div class="recording-project-host" id="${PROJECT_HOST_ID}"></div>`
      + `</div>`
      + `<div class="recording-capture-host" id="${CAPTURE_HOST_ID}"></div>`
      + `<div class="recording-search-row">`
      + `<input class="nf-field recording-search-input" id="${SEARCH_INPUT_ID}" type="search"`
      + ` placeholder="${escapeHtml(t('recording.list.searchPlaceholder'))}" aria-label="${escapeHtml(t('recording.list.searchPlaceholder'))}"`
      + ` autocomplete="off" spellcheck="false"></div>`
      + `<div class="recording-panel-list" id="${LIST_ID}"></div>`
      + `</div>`,
    );
    panel.addEventListener('click', onPanelClick);
    panel.addEventListener('dragover', onPanelDragOver);
    panel.addEventListener('dragleave', onPanelDragLeave);
    panel.addEventListener('drop', onPanelDrop);
    const search = /** @type {HTMLInputElement|null} */ (document.getElementById(SEARCH_INPUT_ID));
    if (search) {
      search.addEventListener('input', () => {
        state.query = search.value || '';
        paintList();
      });
    }
    unsubscribe = subscribeRecordingUpdates((frame) => {
      if (frame && frame.recording) applyFrame(frame.recording);
    });
    window.addEventListener('locale-changed', () => {
      paintImportBtn();
      paintList();
      paintEngine();
      mountProjectSelect();
      paintCapture();
    });
    projectId = loadSavedProjectId();
    paintCapture();
    void loadProjects();
    void reloadRecoverDrafts();
    resumePersistedDrafts();
  }
  if (!state.loaded) void reloadRecordingList();
  if (!engineState.loaded && !engineState.loading) void reloadEngines();
  paintBadge();
}

/** 侧栏面板每次被激活时调（activityBar 的按钮点击路径）——首帧已读过则不重复取。 */
export function onRecordingPanelShown() {
  mountRecordingSidebar();
}

/** 当前列表快照（文稿页与声纹窗复用同一份数据，不再各自取一遍）。 */
export function recordingListSnapshot() {
  return state.items.slice();
}

/** 卸载（测试/热更用；正常页面生命周期不调）。 */
export function disposeRecordingSidebar() {
  if (unsubscribe) unsubscribe();
  unsubscribe = null;
  mounted = false;
}
