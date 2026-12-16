// recordingSidebar.js — 录音面板（电脑端侧栏列表，批 2b + 批 2c 审计补齐）。
//
// 宿主机制照收藏面板（index.html 的 #panel-recordings + activityBar.js 的
// registerSidePanel/showSidePanel/initSidePanels）：本模块只负责把列表画进
// #panel-recordings，侧栏的显隐/激活态全归 activityBar 的注册表。
//
// 结构（示意 v2 画面 a）：
//   · 头：panel-title「录音」+ 右上玻璃圆钮导入（点开选文件 / 也可把音频直接拖进面板）
//   · 体：当前引擎胶囊（名字 + 在线状态点；点开列引擎 + 末项「管理转写引擎…」；
//     一条都没配 = 「配置转写引擎」引导钮）→ 搜索框 → 录音卡片列表
//   · 活动栏图标右上绿色数字丸 = 已完成还没打开看过的条数（localStorage 记 seen）
// 交互：点卡片 → 看板文稿页（recordingTranscriptTab.js）；失败行原地重试。
// 进度实时更新：唯一数据源 = 批 1 的 WS 推送（subscribeRecordingUpdates）。

import { t } from '../i18n.js';
import { escapeHtml, statusIcon } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import {
  listRecordings, uploadRecordingAudio, importRecording, retryRecording,
  subscribeRecordingUpdates, listRecordingEngines, setEngineRoles, testRecordingEngine,
  listProjectNames,
} from './recordingApi.js';
import {
  recordStatusView, recordMetaParts, engineShortName, formatClock, formatBytes, progressView,
} from './recordingPanelCore.js';
import { errorView, engineUsable } from './recordingApiCore.js';
import { openRecordingTab, broadcastRecordingFrame } from './recordingTranscriptTab.js';
import { createStandSelect } from '../components/standSelect.js';
import {
  captureSupported, captureElapsedS, startCapture, stopCapture, cancelCapture, isCapturing, titleStamp,
} from './recordingCapture.js';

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

/** @type {{items: any[], loaded: boolean, loading: boolean, error: any, importing: boolean, query: string, dragOver: boolean}} */
const state = {
  items: [],
  loaded: false,
  loading: false,
  error: null,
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

/** @type {Map<string, {ok: boolean, atMs: number}>} 引擎在线状态（最近一次真实探测）。 */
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
/** 应用内直录状态（开始/停止/上传中/错误）。 */
const capture = {
  active: false,
  busy: false,
  startedAtMs: 0,
  /** @type {null | {code: string, message: string}} */
  error: null,
  /** @type {any} */
  timer: null,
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

/** 一张录音卡片：标题 / 元信息 / 状态（/进度/失败原因）+ 右侧缩略块；失败行原地重试。 */
function rowHtml(summary) {
  const id = String(summary?.id || '');
  const title = String(summary?.title || id);
  const st = recordStatusView(summary);
  const pv = progressView(summary);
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
  const reason = errorReasonOf(st);
  const err = reason ? `<div class="recording-item-error">${escapeHtml(reason)}</div>` : '';
  const thumbIcon = String(summary?.status || '') === 'completed' ? 'audio-lines' : 'mic';
  const retry = st.errorCode
    ? `<button type="button" class="recording-item-retry" data-rec-retry="${escapeHtml(id)}" title="${escapeHtml(t('recording.doc.retryBtn'))}" aria-label="${escapeHtml(t('recording.doc.retryBtn'))}">${statusIcon('rotate-ccw', 16)}</button>`
    : `<span class="recording-item-thumb" aria-hidden="true">${statusIcon(thumbIcon, 16)}</span>`;
  return `<div class="recording-row recording-tone--${st.tone}" data-rec-row="${escapeHtml(id)}">`
    + `<button type="button" class="recording-item" data-recording-open="${escapeHtml(id)}">`
    + `<span class="recording-item-main">`
    + `<span class="recording-item-title">${escapeHtml(title)}</span>`
    + `<span class="recording-item-meta">${escapeHtml(metaLine(summary))}</span>`
    + `<span class="recording-item-status">${escapeHtml(statusText)}</span>`
    + `${progress}${err}`
    + `</span>`
    + `</button>`
    + `${retry}`
    + `</div>`;
}

function visibleItems() {
  const q = state.query.trim().toLowerCase();
  const list = q
    ? state.items.filter((r) => String(r?.title || '').toLowerCase().includes(q))
    : state.items;
  return list.slice().sort((a, b) => Number(b?.createdAtMs || 0) - Number(a?.createdAtMs || 0));
}

/** 重画列表体（空/载入/失败/正常四态）。 */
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
  setHtmlTree(host, items.map(rowHtml).join(''));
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
  if (summary.status === 'running' || summary.status === 'queued' || summary.status === 'submitting') {
    const at = state.items.findIndex((r) => String(r?.id || '') === id);
    if (at > 0) {
      const [row] = state.items.splice(at, 1);
      state.items.unshift(row);
    }
  }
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
    .then((res) => { probes.set(id, { ok: !!res, atMs: Date.now() }); })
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

function captureErrorText(err) {
  const code = String(err?.code || '');
  const key = code === 'MIC_DENIED' ? 'recording.record.micDenied'
    : code === 'MIC_UNAVAILABLE' ? 'recording.record.micUnavailable'
      : code === 'CAPTURE_UNSUPPORTED' ? 'recording.record.unsupported'
        : 'recording.record.failed';
  return { code: code || 'CAPTURE_FAILED', message: t(key) };
}

function captureBarHtml() {
  if (!capture.active && !capture.busy && !capture.error) return '';
  let body = '';
  if (capture.busy) {
    body = `<span class="recording-capture-text">${escapeHtml(t('recording.record.uploading'))}</span>`;
  } else if (capture.active) {
    body = `<span class="recording-capture-dot" aria-hidden="true"></span>`
      + `<span class="recording-capture-text" data-rec-capture-time>${escapeHtml(t('recording.record.recording', { time: formatClock(captureElapsedS()) }))}</span>`
      + `<div class="ds-btn-row recording-capture-actions">`
      + `<button type="button" class="ds-btn-row__item ds-btn-row__item--primary" data-rec-capture="stop">${escapeHtml(t('recording.record.stopBtn'))}</button>`
      + `<button type="button" class="ds-btn-row__item" data-rec-capture="cancel">${escapeHtml(t('recording.record.cancelBtn'))}</button>`
      + `</div>`;
  } else if (capture.error) {
    body = `<span class="recording-capture-text recording-item-error" role="alert">${escapeHtml(capture.error.message)}</span>`;
  }
  return `<div class="recording-capture-bar${capture.active ? ' is-live' : ''}" role="status">${body}</div>`;
}

function paintCapture() {
  const host = document.getElementById(CAPTURE_HOST_ID);
  if (host) setHtmlTree(host, captureBarHtml());
  paintRecordBtn();
}

function paintRecordBtn() {
  const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('recording-record-btn'));
  if (!btn) return;
  btn.setAttribute('aria-pressed', capture.active ? 'true' : 'false');
  btn.disabled = capture.busy || state.importing;
  const label = capture.active ? t('recording.record.stopBtn') : t('recording.record.startBtn');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  if (btn.dataset.iconState !== (capture.active ? 'stop' : 'mic')) {
    btn.dataset.iconState = capture.active ? 'stop' : 'mic';
    setHtmlTree(btn, statusIcon(capture.active ? 'square' : 'mic', 16));
  }
}

function startCaptureClock() {
  if (capture.timer) clearInterval(capture.timer);
  capture.timer = setInterval(() => {
    const host = document.getElementById(CAPTURE_HOST_ID);
    const timeEl = host ? host.querySelector('[data-rec-capture-time]') : null;
    if (timeEl) {
      timeEl.textContent = t('recording.record.recording', { time: formatClock(captureElapsedS()) });
    }
  }, 1000);
}

function stopCaptureClock() {
  if (capture.timer) { clearInterval(capture.timer); capture.timer = null; }
}

async function beginDirectRecording() {
  if (capture.active || capture.busy) return;
  capture.error = null;
  paintCapture();
  try {
    const started = await startCapture();
    capture.active = true;
    capture.startedAtMs = Number(started?.startedAtMs) || Date.now();
    startCaptureClock();
  } catch (err) {
    capture.error = captureErrorText(err);
  }
  paintCapture();
}

async function finishDirectRecording() {
  if (!capture.active || capture.busy) return;
  capture.busy = true;
  stopCaptureClock();
  paintCapture();
  try {
    const result = await stopCapture();
    capture.active = false;
    if (result && result.blob) {
      const up = await uploadRecordingAudio(result.blob, {
        name: result.filename,
        mimeType: result.mimeType || 'audio/wav',
      });
      await importRecording({
        path: up.resourceKey,
        title: t('recording.record.defaultTitle', { stamp: titleStamp(new Date()) }),
        projectId: projectId || undefined,
      });
      await reloadRecordingList();
    }
  } catch (err) {
    capture.active = false;
    capture.error = captureErrorText(err);
  } finally {
    capture.busy = false;
    capture.startedAtMs = 0;
    paintCapture();
  }
}

function discardDirectRecording() {
  if (capture.busy) return;
  if (isCapturing()) cancelCapture();
  capture.active = false;
  capture.startedAtMs = 0;
  capture.error = null;
  stopCaptureClock();
  paintCapture();
}

function toggleDirectRecording() {
  if (capture.active) { void finishDirectRecording(); return; }
  void beginDirectRecording();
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
    else if (kind === 'cancel') discardDirectRecording();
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
      + `<span class="ds-btn-row ds-btn-row--icon recording-panel-head-actions">`
      + `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon recording-record-btn g2-fab" id="recording-record-btn"`
      + ` aria-pressed="false" title="${escapeHtml(t('recording.record.startBtn'))}" aria-label="${escapeHtml(t('recording.record.startBtn'))}">`
      + `${statusIcon('mic', 16)}</button>`
      + `<button type="button" class="ds-btn-row__item ds-btn-row__item--icon recording-import-btn g2-fab" id="recording-import-btn"`
      + ` title="${escapeHtml(t('recording.mobile.importBtn'))}" aria-label="${escapeHtml(t('recording.mobile.importBtn'))}">`
      + `${statusIcon('upload', 16)}</button>`
      + `</span>`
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
