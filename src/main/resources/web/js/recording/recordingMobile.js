// recordingMobile.js — 录音面板批 2c：手机层两页（整页列表 / 整页文稿）。
//
// 复用 2b 的纯逻辑与接口层（recordingPanelCore / recordingApi / recordingApiCore），
// 本模块只做手机端的布局与导航差异。两面都是 push 页（navController 注入
// push / pop）：
//   · recordings       列表（引擎胶囊 / 搜索 / 导入 / 按日分组 / 行 / 声纹入口）
//   · recording-detail 文稿（播放条 / 说话人胶囊 / 逐句 / 动作组 / 右下主按钮）
//
// 数据与判定全部走 2b（recordStatusView / progressView / recordMetaParts /
// transcriptBlocks / speakerDisplayName / forwardSourceOf …）；进度实时更新 =
// subscribeRecordingUpdates 的 recordingUpdated 帧（与电脑端同一订阅面）。
//
// 模块纪律：不 import navController（push/pop 由 navController 注入，meFace 同款）；
// 叶子面 = 无回边。

import { t } from '../i18n.js';
import { escapeHtml, statusIcon } from '../utils.js';
import { FORWARD_ICON } from '../forwardIcon.js';
import { setHtmlTree } from '../dom.js';
import {
  listRecordings, getRecording, uploadRecordingAudio, importRecording, retryRecording,
  cancelRecording, deleteRecording, exportRecording, renameRecording, summarizeRecording, renameSpeakers, registerVoiceprint,
  listVoiceprints, listRecordingEngines, setEngineRoles, subscribeRecordingUpdates,
  RecordingApiError, listProjectNames,
} from './recordingApi.js';
import {
  recordStatusView, recordMetaParts, engineShortName, formatClock, progressView,
  transcriptBlocks, transcriptPlainText, forwardSourceOf, speakerDisplayName, speakerLabelsOf, audioUrlOf,
  playableAudioUrl, revokePlayableAudioUrl, summaryView,
} from './recordingPanelCore.js';
import { errorView, engineUsable } from './recordingApiCore.js';
import { openVoiceprintDialog } from './recordingVoiceprints.js';
import { buildFieldShell } from '../socialSearchCore.js';
import { setSearchValue } from '../searchFieldGuard.js';
import { toggleHTML, setToggleState } from '../toggle.js';
import { createStandSelect } from '../components/standSelect.js';
import { setPanelTitleCapsuleHtml } from '../mobile/panelHeader.js';
import '../mdRender.js';
import {
  captureElapsedS, startCapture, stopCapture, cancelCapture, isCapturing, titleStamp,
} from './recordingCapture.js';
import {
  enhanceSwipeRow, closeActiveSwipe, bindSwipeListContainer,
} from '../components/swipeActions.js';
import {
  canForwardRecording, forwardRecording, exportMarkdownForRecording, RECORDING_ICON,
} from './recordingActions.js';

/** 手机端两页的路由 id（navController 的 PAGES 同值）。 */
export const MOBILE_LIST_PAGE = 'recordings';
export const MOBILE_DETAIL_PAGE = 'recording-detail';

/** @type {{items: any[], loaded: boolean, loading: boolean, error: any, importing: boolean, actionError: any, softNotice: string, busyId: string, query: string, searchOpen: boolean, engine: {loaded: boolean, engines: any[], defaultEngineId: string|null, backupEngineId: string|null}, engineSheet: any, menuId: string, renameSheet: any, projectId: string, projects: any[], projectsLoaded: boolean, capture: {active: boolean, busy: boolean, startedAtMs: number, error: any, timer: any}}} */
const list = {
  items: [],
  loaded: false,
  loading: false,
  error: null,
  importing: false,
  actionError: null,
  // #5766：幽灵行（后端已不存在/无归属）清除后的**非报错**提示——不再红字报死。
  softNotice: '',
  busyId: '',
  query: '',
  searchOpen: false,
  engine: { loaded: false, engines: [], defaultEngineId: null, backupEngineId: null },
  engineSheet: null,
  /** 长按原位菜单打开中的行 id（空串 = 无）。 */
  menuId: '',
  /** 重命名底部卡状态（{id, title, busy, error} | null）。 */
  renameSheet: null,
  /** 导入关联项目（项目名 / 空串 = 不关联；与桌面端共用同一个记忆键）。 */
  projectId: '',
  projects: [],
  projectsLoaded: false,
  /** 直录状态（开始/停止/上传中/错误）。 */
  capture: { active: false, busy: false, startedAtMs: 0, error: null, timer: null },
};

/** 导入时关联的项目名（与桌面端 recordingSidebar 共用，同一个记忆）。 */
const MOBILE_PROJECT_KEY = 'nebflow_recording_project_v1';

/** @type {any} */
const detail = {
  id: '',
  data: null,
  summary: null,
  loading: false,
  error: null,
  exported: null,
  busy: '',
  actionError: null,
  notice: '',
  deleteArmed: false,
  vpNames: {},
  sheet: null,
  findOpen: false,
  query: '',
  playing: false,
  currentS: 0,
  /** 原文 / 整理稿视图（成稿不在时强制回原文）。 */
  summaryMode: 'original',
};

/** 列表页 DOM 句柄（buildRecordingListFace 建）。 */
let listHost = null;
/** 详情页 DOM 句柄（buildRecordingDetailFace 建）。 */
let detailHost = null;
/** 列表页项目选择器实例（重挂时销毁旧实例）。 */
/** @type {any} */
let mobileProjectPicker = null;
/** 注入的导航（navController 给）。 */
let nav = { push: /** @type {(id: string) => void} */ (() => {}), pop: /** @type {() => void} */ (() => {}) };
/** 从列表点进来的待打开录音 id（详情页入栈时消费）。 */
let pendingId = '';
let wired = false;
/** @type {null | (() => void)} */
let unsubscribe = null;
/** 播放器（Audio 实例独立于页面 DOM，重画不打断播放）。 */
/** @type {HTMLAudioElement|null} */
let audio = null;
let audioUrl = '';
let audioSrc = '';
let audioPending = '';
let audioToken = 0;
let activeTurnIdx = -1;

function errInfo(err) {
  const e = /** @type {any} */ (err);
  return { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
}

function initialOf(name) {
  const s = String(name || '').trim();
  return s ? s.charAt(0).toUpperCase() : '?';
}

/** 手机端两页共用的单一事件接线（WS 订阅 + 语言切换重画）。 */
function wire() {
  if (wired) return;
  wired = true;
  unsubscribe = subscribeRecordingUpdates((frame) => {
    if (frame && frame.recording) applyFrame(frame.recording);
  });
  window.addEventListener('locale-changed', onLocaleChanged);
}

function onLocaleChanged() {
  paintEngine();
  paintList();
  paintDetail();
  mountMobileProjectSelect();
  paintCapture();
}

// ── 列表数据面 ──────────────────────────────────────────────────────────────

async function reloadList() {
  list.loading = true;
  list.error = null;
  list.softNotice = '';
  paintList();
  try {
    const items = await listRecordings();
    list.items = Array.isArray(items) ? items : [];
    list.loaded = true;
  } catch (err) {
    list.error = errInfo(err);
  } finally {
    list.loading = false;
    paintList();
  }
}

async function loadEngine() {
  try {
    const cfg = await listRecordingEngines();
    list.engine = {
      loaded: true,
      engines: Array.isArray(cfg.engines) ? cfg.engines : [],
      defaultEngineId: cfg.defaultEngineId || null,
      backupEngineId: cfg.backupEngineId || null,
    };
  } catch (err) {
    list.engine = { loaded: true, engines: [], defaultEngineId: null, backupEngineId: null };
    list.actionError = errInfo(err);
  }
  paintEngine();
}

function engineById(id) {
  return (list.engine.engines || []).find((e) => String(e?.id || '') === String(id || '')) || null;
}

/** WS 帧落地：更新列表项（进行中置顶）+ 详情页同源消费。 */
function applyFrame(rec) {
  const id = String(rec?.id || '');
  if (!id) return;
  const idx = list.items.findIndex((r) => String(r?.id || '') === id);
  const summary = { ...(rec || {}) };
  if (idx >= 0) {
    list.items[idx] = {
      ...list.items[idx], ...summary,
      segments: list.items[idx].segments, speakerProfiles: list.items[idx].speakerProfiles,
    };
  } else {
    list.items = [summary, ...list.items];
  }
  if (summary.status === 'running' || summary.status === 'queued' || summary.status === 'submitting') {
    const at = list.items.findIndex((r) => String(r?.id || '') === id);
    if (at > 0) {
      const [row] = list.items.splice(at, 1);
      list.items.unshift(row);
    }
  }
  paintList();
  if (detail.id === id) {
    if (detail.data) {
      detail.data = {
        ...detail.data, ...summary,
        segments: detail.data.segments, speakerNames: detail.data.speakerNames,
        autoNamedBy: detail.data.autoNamedBy, speakerProfiles: detail.data.speakerProfiles,
      };
    }
    if (String(summary.status || '') === 'completed') void loadDetail(id);
    else paintDetail();
  }
}

function isTodayMs(ms) {
  const d = new Date(Number(ms) || 0);
  const now = new Date();
  return d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
}

function isBusyStatus(status) {
  const s = String(status || '');
  return s === 'running' || s === 'queued' || s === 'submitting';
}

/** 列表排序：运行中（running/queued/submitting）置顶，其余按创建时间倒序。
 *  WS 帧落地 unshift 后会被重画时的排序覆盖 —— 这里统一收口，不再两处相左。 */
function filteredSortedItems() {
  const q = list.query.trim().toLowerCase();
  const base = q
    ? list.items.filter((r) => String(r?.title || '').toLowerCase().includes(q))
    : list.items.slice();
  return base.sort((a, b) => {
    const ar = isBusyStatus(a?.status) ? 1 : 0;
    const br = isBusyStatus(b?.status) ? 1 : 0;
    if (ar !== br) return br - ar;
    return Number(b?.createdAtMs || 0) - Number(a?.createdAtMs || 0);
  });
}

/** 列表行：标题 + 元信息（时长 · 人数 · 引擎短名）+ 状态（/进度/失败原因）+ 右侧图标。 */
function rowHtml(summary) {
  const id = String(summary?.id || '');
  const title = String(summary?.title || id);
  const st = recordStatusView(summary);
  const pv = progressView(summary);
  const m = recordMetaParts(summary);
  const parts = [];
  if (m.durationS) parts.push(formatClock(m.durationS));
  if (m.speakerCount) parts.push(t('recording.list.speakerCount', { n: String(m.speakerCount) }));
  if (m.engineName) {
    const short = engineShortName(m.engineName);
    parts.push(m.usedBackup ? t('recording.list.engineBackup', { name: short }) : short);
  }
  // #5766：重启打断有明确出路（录音还在，重试即可）——状态行直接给实情
  // 「转写被重启打断」，不再套「失败」泛称；副行降级为「该怎么办」提示。
  const statusText = st.interrupted
    ? t('recording.err.interruptedTitle')
    : st.usedBackup
      ? `${t(st.statusKey)} · ${t('recording.list.backupBadge')}`
      : t(st.statusKey);
  const progress = pv.running
    ? `<span class="rm-prog" role="progressbar" data-rm-progress="${pv.pct}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pv.pct}">`
      + `<span class="rm-prog-fill" style="width:${pv.pct}%"></span></span>`
      + `<span class="rm-row-eta">${escapeHtml(pv.etaLabel
        ? t('recording.list.progressEta', { pct: String(pv.pct), eta: pv.etaLabel })
        : t('recording.list.progressOnly', { pct: String(pv.pct) }))}</span>`
    : '';
  let errText = '';
  if (st.errorCode || st.errorMessage) {
    const ev = errorView({ code: st.errorCode, message: st.errorMessage });
    errText = ev.through
      ? st.errorMessage
      : (st.interrupted ? (ev.hintKey ? t(ev.hintKey) : '') : t(ev.titleKey));
  }
  const err = errText ? `<span class="rm-row-err">${escapeHtml(errText)}</span>` : '';
  const busy = isBusyStatus(summary?.status) || pv.running;
  const note = busy
    ? `<span class="rm-row-note">${statusIcon('info', 14)}<span>${escapeHtml(t('recording.list.runningNote'))}</span></span>`
    : '';
  const thumbIcon = String(summary?.status || '') === 'completed' ? 'audio-lines' : 'mic';
  const retry = (st.errorCode || st.errorMessage)
    ? `<button type="button" class="rm-row-retry" data-rm-retry="${escapeHtml(id)}" title="${escapeHtml(t('recording.doc.retryBtn'))}" aria-label="${escapeHtml(t('recording.doc.retryBtn'))}">${statusIcon('rotate-ccw', 18)}</button>`
    : '';
  return `<div class="rm-row rm-tone--${st.tone}${busy ? ' rm-row--running' : ''}" data-rm-row="${escapeHtml(id)}">`
    + `<button type="button" class="rm-row-open" data-rm-open="${escapeHtml(id)}">`
    + `<span class="rm-row-main">`
    + `<span class="rm-row-title">${escapeHtml(title)}</span>`
    + `<span class="rm-row-meta">${escapeHtml(parts.join(' · '))}</span>`
    + `<span class="rm-row-status">${escapeHtml(statusText)}</span>`
    + `${progress}${err}${note}`
    + `</span>`
    + `<span class="rm-row-thumb" aria-hidden="true">${statusIcon(thumbIcon, 18)}</span>`
    + `</button>`
    + `${retry}`
    + `</div>`;
}

function vpRowHtml() {
  return `<button type="button" class="rm-vp-row" data-rm-vp="1">`
    + `<span class="rm-vp-row-ic" aria-hidden="true">${statusIcon('users', 18)}</span>`
    + `<span class="rm-vp-row-label">${escapeHtml(t('recording.mobile.voiceprintsBtn'))}</span>`
    + `<span class="rm-chev" aria-hidden="true">${statusIcon('chevron-right', 14)}</span>`
    + `</button>`;
}

function isCaptureLocked() {
  return Boolean(list.capture.active || list.capture.busy);
}

function summaryById(id) {
  return list.items.find((r) => String(r?.id || '') === String(id || '')) || null;
}

/** 长按原位菜单 HTML：占满原行盒（两侧由 CSS 留 16px）、不带标题、4 钮。 */
function inlineMenuHtml(summary) {
  const id = String(summary?.id || '');
  const canForward = canForwardRecording(summary);
  const item = (act, icon, label, cls = '', disabled = false) => `<button type="button" role="menuitem"`
    + ` class="${cls}" data-rm-menu-act="${act}" data-rm-menu-id="${escapeHtml(id)}"`
    + ` title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${disabled ? ' disabled' : ''}>`
    + `${icon}<span>${escapeHtml(label)}</span></button>`;
  return `<div class="rm-inline-menu" role="menu" aria-label="${escapeHtml(t('recording.doc.actionsLabel'))}">`
    + item('rename', RECORDING_ICON.rename(18), t('recording.doc.renameBtn'))
    + item('forward', RECORDING_ICON.forward(18), t('recording.doc.forwardBtn'), '', !canForward)
    + item('export', RECORDING_ICON.export(18), t('recording.action.export'))
    + item('delete', RECORDING_ICON.delete(18), t('recording.doc.deleteBtn'), 'danger')
    + `</div>`;
}

/** 运行中行的橡皮筋位移（左滑不出操作栏，只 -8px 反馈后回弹）。 */
function attachLockedPull(row) {
  let pid = null;
  let sx = 0;
  let sy = 0;
  let pulling = false;
  row.addEventListener('pointerdown', (e) => {
    if (isCaptureLocked()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target;
    if (target instanceof Element && target.closest('.swipe-actions')) return;
    pid = e.pointerId;
    sx = e.clientX;
    sy = e.clientY;
    pulling = false;
  });
  row.addEventListener('pointermove', (e) => {
    if (pid === null || e.pointerId !== pid) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) && dx < 0) {
      pulling = true;
      row.classList.add('is-pulling');
    } else if (Math.abs(dy) >= Math.abs(dx) || dx >= 0) {
      row.classList.remove('is-pulling');
    }
  });
  const end = () => {
    pid = null;
    pulling = false;
    row.classList.remove('is-pulling');
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', end);
}

/** 长按 500ms 打开原位菜单（触屏）；桌面右键同样落到这一菜单。 */
function attachLongPress(row, id, busy) {
  let timer = 0;
  let sx = 0;
  let sy = 0;
  const clear = () => {
    if (timer) { clearTimeout(timer); timer = 0; }
  };
  const open = () => {
    if (isCaptureLocked() || busy) return;
    clear();
    list.menuId = id;
    paintList();
  };
  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (row.classList.contains('is-open') || row.classList.contains('is-swiping')) return;
    const target = e.target;
    if (target instanceof Element && target.closest('.swipe-actions, .rm-row-retry')) return;
    sx = e.clientX;
    sy = e.clientY;
    clear();
    timer = setTimeout(open, 500);
  });
  row.addEventListener('pointermove', (e) => {
    if (!timer) return;
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clear();
  });
  row.addEventListener('pointerup', clear);
  row.addEventListener('pointercancel', clear);
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    open();
  });
}

/** 给列表行挂左滑操作（通用 swipeActions 驱动）+ 长按原位菜单。 */
function wireListRows() {
  if (!listHost) return;
  const rows = listHost.listBody.querySelectorAll('[data-rm-row]');
  for (const row of rows) {
    const id = row.getAttribute('data-rm-row') || '';
    const summary = summaryById(id);
    if (!summary) continue;
    const busy = isBusyStatus(summary.status);
    const canForward = canForwardRecording(summary);
    const isMenu = list.menuId === id;
    enhanceSwipeRow(row, {
      equalWidth: false,
      revealMode: 'margin',
      locked: () => isCaptureLocked() || isBusyStatus(summary.status),
      actions: busy ? [] : [
        {
          key: 'rename',
          label: t('recording.doc.renameBtn'),
          icon: RECORDING_ICON.rename(18),
          tone: 'neutral',
          className: 'rm-swipe-btn rm-swipe-btn--three',
          fallbackWidth: 84,
          onClick: () => {
            if (isCaptureLocked()) return;
            openRenameSheet(id, summary);
          },
        },
        {
          key: 'forward',
          label: t('recording.doc.forwardBtn'),
          icon: RECORDING_ICON.forward(18),
          tone: 'neutral',
          className: 'rm-swipe-btn rm-swipe-btn--three',
          fallbackWidth: 84,
          disabled: () => !canForward || isCaptureLocked(),
          onClick: async () => { await forwardFromList(summary); },
        },
        {
          key: 'delete',
          label: t('recording.doc.deleteBtn'),
          icon: RECORDING_ICON.delete(18),
          danger: true,
          className: 'rm-swipe-btn rm-swipe-btn--three',
          fallbackWidth: 84,
          confirm: true,
        },
      ],
      confirm: 'inline',
      confirmActionKey: 'delete',
      inlineConfirm: {
        cancelLabel: t('recording.voiceprint.cancelBtn'),
        confirmLabel: t('recording.delete.confirm'),
        cancelIcon: RECORDING_ICON.cancel(18),
        confirmIcon: RECORDING_ICON.delete(18),
        cancelClassName: 'rm-swipe-btn rm-swipe-btn--cancel swipe-btn--cancel swipe-btn--neutral',
        confirmClassName: 'rm-swipe-btn rm-swipe-btn--confirm swipe-btn--confirm',
        cancelWidth: 68,
        confirmWidth: 112,
        onConfirm: async () => { await deleteFromList(id); },
      },
    });
    if (isMenu) {
      row.classList.add('is-menu');
      row.insertAdjacentHTML('beforeend', inlineMenuHtml(summary));
    }
    if (busy) attachLockedPull(row);
    attachLongPress(row, id, busy);
  }
}

async function forwardFromList(summary) {
  if (!summary || isCaptureLocked() || !canForwardRecording(summary)) return;
  const id = String(summary.id || '');
  list.actionError = null;
  try {
    await forwardRecording(id, summary);
  } catch (err) {
    if (isGhostNotFound(err)) dropGhostRow(id);
    else list.actionError = errInfo(err);
  }
  paintList();
}

async function exportFromList(summary) {
  if (!summary || isCaptureLocked()) return;
  list.actionError = null;
  try {
    await exportMarkdownForRecording(String(summary.id || ''), { title: String(summary.title || ''), download: true });
  } catch (err) {
    list.actionError = errInfo(err);
  }
  paintList();
}

async function deleteFromList(id) {
  const recId = String(id || '');
  if (!recId || list.busyId) return;
  const summary = summaryById(recId);
  if (isCaptureLocked() || isBusyStatus(summary?.status)) {
    list.actionError = { code: 'ALREADY_RUNNING', message: t('recording.list.captureLockNote') };
    paintList();
    return;
  }
  list.busyId = recId;
  list.actionError = null;
  try {
    await deleteRecording(recId);
    list.items = list.items.filter((r) => String(r?.id || '') !== recId);
    list.menuId = '';
    paintList();
  } catch (err) {
    // #5794：删除打到幽灵行（后端已清行/记录已缺）⇒ 行就地移除，不红字报死。
    if (isGhostNotFound(err)) {
      dropGhostRow(recId);
      list.menuId = '';
    } else {
      list.actionError = errInfo(err);
    }
    paintList();
  } finally {
    list.busyId = '';
  }
}

function paintList() {
  if (!listHost) return;
  const host = listHost.listBody;
  listHost.listBody.classList.toggle('is-capture-locked', isCaptureLocked());
  if (list.loading && !list.items.length) {
    setHtmlTree(host, `<div class="rm-note">${escapeHtml(t('recording.list.loading'))}</div>`);
    return;
  }
  if (list.error) {
    setHtmlTree(
      host,
      `<div class="rm-note rm-note--err">${escapeHtml(t('recording.list.loadFailed', { code: String(list.error.code || '') }))}</div>`
      + (list.error.message ? `<div class="rm-note">${escapeHtml(String(list.error.message))}</div>` : '')
      + vpRowHtml(),
    );
    return;
  }
  const items = filteredSortedItems();
  // #5766：幽灵行清理提示走**中性** rm-note（非 rm-note--err）——列表/详情遇到缺失
  // 录音要优雅降级，不红字报死（作者令 2026-12-22）。
  const softNotice = list.softNotice
    ? `<div class="rm-note">${escapeHtml(list.softNotice)}</div>`
    : '';
  const actionErr = list.actionError
    ? `<div class="rm-note rm-note--err" role="alert">${escapeHtml(list.actionError.code
      ? t('recording.list.errorLine', { code: String(list.actionError.code) })
      : String(list.actionError.message || ''))}${list.actionError.message ? ` · ${escapeHtml(String(list.actionError.message))}` : ''}</div>`
    : '';
  if (!items.length) {
    const emptyKey = list.query.trim() ? 'recording.mobile.noMatch' : 'recording.list.empty';
    setHtmlTree(host, softNotice + actionErr + `<div class="rm-note">${escapeHtml(t(emptyKey))}</div>` + vpRowHtml());
    return;
  }
  if (list.menuId && !items.some((r) => String(r?.id || '') === list.menuId)) list.menuId = '';
  const today = [];
  const earlier = [];
  for (const it of items) (isTodayMs(it?.createdAtMs) ? today : earlier).push(it);
  let html = softNotice + actionErr;
  if (today.length) {
    html += `<div class="rm-glabel">${escapeHtml(t('recording.mobile.today'))}</div>` + today.map(rowHtml).join('');
  }
  if (earlier.length) {
    html += `<div class="rm-glabel">${escapeHtml(t('recording.mobile.earlier'))}</div>` + earlier.map(rowHtml).join('');
  }
  html += vpRowHtml();
  setHtmlTree(host, html);
  wireListRows();
}

function paintEngine() {
  if (!listHost) return;
  const host = listHost.engineHost;
  const eng = list.engine;
  if (!eng.loaded) {
    setHtmlTree(host, `<button type="button" class="rm-engine" disabled><span class="rm-dot" aria-hidden="true"></span>`
      + `<span class="rm-engine-name">${escapeHtml(t('recording.engine.summaryLoading'))}</span></button>`);
    return;
  }
  const def = engineById(eng.defaultEngineId);
  if (!def) {
    setHtmlTree(host, `<button type="button" class="rm-engine rm-engine--guide" data-rm-act="engine">`
      + `<span class="rm-engine-name">${escapeHtml(t('recording.mobile.engineNone'))}</span>`
      + `<span class="rm-chev" aria-hidden="true">${statusIcon('chevron-right', 14)}</span></button>`);
    return;
  }
  const online = engineUsable(def);
  setHtmlTree(host, `<button type="button" class="rm-engine" data-rm-act="engine" aria-haspopup="dialog">`
    + `<span class="rm-dot ${online ? 'is-on' : 'is-off'}" aria-hidden="true"></span>`
    + `<span class="rm-engine-name">${escapeHtml(engineShortName(String(def.name || '')))}</span></button>`);
}

function paintImportState() {
  if (listHost && listHost.importBtn) listHost.importBtn.disabled = list.importing || list.capture.busy;
  paintRecordBtn();
}

// ── 导入关联项目（可选）────────────────────────────────────────────────────

function saveProjectId() {
  try {
    if (list.projectId) localStorage.setItem(MOBILE_PROJECT_KEY, list.projectId);
    else localStorage.removeItem(MOBILE_PROJECT_KEY);
  } catch { /* 存不了只影响下次 */ }
}

function loadSavedProjectId() {
  try { return String(localStorage.getItem(MOBILE_PROJECT_KEY) || ''); } catch { return ''; }
}

function mountMobileProjectSelect() {
  if (!listHost || !listHost.projectHost) return;
  const host = listHost.projectHost;
  if (mobileProjectPicker) { try { mobileProjectPicker.destroy(); } catch { /* ignore */ } mobileProjectPicker = null; }
  setHtmlTree(host, '');
  const options = [{ value: '', label: t('recording.project.none') }]
    .concat(list.projects.map((name) => ({ value: name, label: name })));
  mobileProjectPicker = createStandSelect({
    options,
    value: list.projectId,
    placeholder: t('recording.project.none'),
    fullWidth: true,
    className: 'recording-project-select',
    ariaLabel: t('recording.project.aria'),
    onChange: (val) => {
      list.projectId = String(val || '');
      saveProjectId();
    },
  });
  host.appendChild(mobileProjectPicker.el);
}

async function loadProjects() {
  if (list.projectsLoaded) return;
  list.projectsLoaded = true;
  list.projects = await listProjectNames();
  if (list.projectId && !list.projects.includes(list.projectId)) {
    list.projectId = '';
    saveProjectId();
  }
  if (listHost && listHost.projectRow) listHost.projectRow.hidden = !list.projects.length;
  mountMobileProjectSelect();
}

async function pickAndImport() {
  if (list.importing || list.capture.busy) return;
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
  list.importing = true;
  list.actionError = null;
  paintImportState();
  try {
    const up = await uploadRecordingAudio(file, { name: file.name, mimeType: file.type || undefined });
    await importRecording({
      path: up.resourceKey,
      title: file.name.replace(/\.[^.]+$/, ''),
      projectId: list.projectId || undefined,
    });
    await reloadList();
    void loadEngine();
  } catch (err) {
    list.actionError = errInfo(err);
  } finally {
    list.importing = false;
    paintImportState();
    paintList();
  }
}

// ── 应用内直录（列表页）────────────────────────────────────────────────────

function captureErrorText(err) {
  const code = String(err?.code || '');
  const key = code === 'MIC_DENIED' ? 'recording.record.micDenied'
    : code === 'MIC_UNAVAILABLE' ? 'recording.record.micUnavailable'
      : code === 'CAPTURE_UNSUPPORTED' ? 'recording.record.unsupported'
        : code === 'LEGACY_SHELL' ? 'recording.record.unsupportedLegacyShell'
          : 'recording.record.failed';
  return { code: code || 'CAPTURE_FAILED', message: t(key) };
}

function captureBarHtml() {
  const cp = list.capture;
  if (!cp.active && !cp.busy && !cp.error) return '';
  let body = '';
  if (cp.busy) {
    body = `<span class="recording-capture-text">${escapeHtml(t('recording.record.uploading'))}</span>`;
  } else if (cp.active) {
    body = `<span class="recording-capture-dot" aria-hidden="true"></span>`
      + `<span class="recording-capture-text" data-rm-capture-time>${escapeHtml(t('recording.record.recording', { time: formatClock(captureElapsedS()) }))}</span>`
      + `<div class="ds-btn-row recording-capture-actions">`
      + `<button type="button" class="ds-btn-row__item ds-btn-row__item--primary" data-rm-capture="stop">${escapeHtml(t('recording.record.stopBtn'))}</button>`
      + `<button type="button" class="ds-btn-row__item" data-rm-capture="cancel">${escapeHtml(t('recording.record.cancelBtn'))}</button>`
      + `</div>`;
  } else if (cp.error) {
    body = `<span class="recording-capture-text rm-note--err" role="alert">${escapeHtml(cp.error.message)}</span>`;
  }
  return `<div class="recording-capture-bar${cp.active ? ' is-live' : ''}" role="status">${body}</div>`;
}

function paintCapture() {
  const cp = list.capture;
  if (listHost && listHost.captureHost) {
    const lockNote = cp.active
      ? `<div class="rm-lock-note" role="note">${statusIcon('lock', 14)}<span>${escapeHtml(t('recording.list.captureLockNote'))}</span></div>`
      : '';
    setHtmlTree(listHost.captureHost, captureBarHtml() + lockNote);
  }
  if (listHost && listHost.listBody) {
    listHost.listBody.classList.toggle('is-capture-locked', isCaptureLocked());
  }
  if (cp.active) {
    closeActiveSwipe();
    if (list.menuId) {
      list.menuId = '';
      paintList();
    }
  }
  paintRecordBtn();
}

function paintRecordBtn() {
  const btn = listHost && listHost.recordBtn;
  if (!btn) return;
  const cp = list.capture;
  btn.hidden = cp.active || cp.busy;
  btn.setAttribute('aria-pressed', cp.active ? 'true' : 'false');
  btn.disabled = cp.busy || list.importing;
  const label = t('recording.record.startBtn');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  if (btn.dataset.iconState !== 'mic') {
    btn.dataset.iconState = 'mic';
    setHtmlTree(btn, `${statusIcon('mic', 18)}<span class="rm-fab-primary-label">${escapeHtml(label)}</span>`);
  }
}

function startCaptureClock() {
  stopCaptureClock();
  list.capture.timer = setInterval(() => {
    const el = listHost && listHost.captureHost
      ? listHost.captureHost.querySelector('[data-rm-capture-time]') : null;
    if (el) {
      el.textContent = t('recording.record.recording', { time: formatClock(captureElapsedS()) });
    }
  }, 1000);
}

function stopCaptureClock() {
  if (list.capture.timer) { clearInterval(list.capture.timer); list.capture.timer = null; }
}

async function beginDirectRecording() {
  const cp = list.capture;
  if (cp.active || cp.busy) return;
  cp.error = null;
  paintCapture();
  try {
    const started = await startCapture();
    cp.active = true;
    cp.startedAtMs = Number(started?.startedAtMs) || Date.now();
    startCaptureClock();
  } catch (err) {
    cp.error = captureErrorText(err);
  }
  paintCapture();
}

async function finishDirectRecording() {
  const cp = list.capture;
  if (!cp.active || cp.busy) return;
  cp.busy = true;
  stopCaptureClock();
  paintCapture();
  try {
    const result = await stopCapture();
    cp.active = false;
    if (result && result.blob) {
      const up = await uploadRecordingAudio(result.blob, {
        name: result.filename,
        mimeType: result.mimeType || 'audio/wav',
      });
      await importRecording({
        path: up.resourceKey,
        title: t('recording.record.defaultTitle', { stamp: titleStamp(new Date()) }),
        projectId: list.projectId || undefined,
      });
      await reloadList();
    }
  } catch (err) {
    cp.active = false;
    cp.error = captureErrorText(err);
  } finally {
    cp.busy = false;
    cp.startedAtMs = 0;
    paintCapture();
  }
}

function discardDirectRecording() {
  const cp = list.capture;
  if (cp.busy) return;
  if (isCapturing()) cancelCapture();
  cp.active = false;
  cp.startedAtMs = 0;
  cp.error = null;
  stopCaptureClock();
  paintCapture();
}

function toggleDirectRecording() {
  if (list.capture.active) { void finishDirectRecording(); return; }
  void beginDirectRecording();
}

/** #5766：`RECORDING_NOT_FOUND`（404）判定——幽灵行就地清除，不红字报死。 */
function isGhostNotFound(err) {
  return errInfo(err).code === 'RECORDING_NOT_FOUND';
}

/** #5766：列表/详情遇到后端已不存在的录音 ⇒ 行就地移除 + 中性提示；详情态同步复位。 */
function dropGhostRow(id) {
  const recId = String(id || '');
  if (!recId) return;
  list.items = list.items.filter((r) => String(r?.id || '') !== recId);
  list.softNotice = t('recording.list.ghostRemoved');
  if (detail.id === recId) {
    detail.id = '';
    detail.data = null;
    detail.summary = null;
    pendingId = '';
    destroyAudio();
  }
}

async function retryFromList(id) {
  if (!id || list.busyId) return;
  list.busyId = id;
  list.actionError = null;
  try {
    await retryRecording(id);
    await reloadList();
  } catch (err) {
    if (isGhostNotFound(err)) dropGhostRow(id);
    else list.actionError = errInfo(err);
    paintList();
  } finally {
    list.busyId = '';
  }
}

// ── 列表页骨架 + 顶栏动作胶囊 ──────────────────────────────────────────────

function buildActionCapsule(items) {
  const cap = document.createElement('div');
  cap.className = 'rm-act nf-glass';
  cap.setAttribute('role', 'group');
  const btns = {};
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rm-act-btn';
    b.dataset.rmAct = it.act;
    b.title = it.label;
    b.setAttribute('aria-label', it.label);
    setHtmlTree(b, statusIcon(it.icon, 18));
    cap.appendChild(b);
    btns[it.act] = b;
  }
  return { cap, btns };
}

/**
 * 列表页面体（navController.buildSection 注入；page 壳顶栏已由共享工厂建好）。
 * @param {HTMLElement} body .mobile-page-body
 * @param {{push: (id: string) => void, pop: () => void}} ctx
 * @returns {() => void} 卸载回调（navController 记入 unsubs）
 */
export function buildRecordingListFace(body, ctx) {
  if (ctx && typeof ctx.push === 'function') nav = { push: ctx.push, pop: typeof ctx.pop === 'function' ? ctx.pop : nav.pop };
  const page = body.closest('.mobile-page');
  const root = document.createElement('div');
  root.className = 'rm-list';
  // 长按原位菜单：点空白（列表外/页体/底栏任意处）收回。
  const dismissInlineMenu = (ev) => {
    if (!list.menuId) return;
    const t = ev.target;
    if (t instanceof Element && t.closest('.rm-inline-menu')) return;
    list.menuId = '';
    paintList();
  };
  document.addEventListener('pointerdown', dismissInlineMenu, true);
  const engineHost = document.createElement('div');
  engineHost.className = 'rm-engine-host';
  const projectRow = document.createElement('div');
  projectRow.className = 'rm-project-row';
  projectRow.hidden = true;
  const projectLabel = document.createElement('span');
  projectLabel.className = 'rm-project-label';
  projectLabel.textContent = t('recording.project.label');
  const projectHost = document.createElement('div');
  projectHost.className = 'rm-project-host';
  projectRow.append(projectLabel, projectHost);
  const captureHost = document.createElement('div');
  captureHost.className = 'rm-capture-host';
  const searchRow = document.createElement('div');
  searchRow.className = 'rm-search-row';
  const searchInput = document.createElement('input');
  const { shell } = buildFieldShell(searchInput, { placeholder: t('recording.mobile.listFindPlaceholder') });
  shell.classList.add('rm-search-field');
  searchRow.appendChild(shell);
  const listBody = document.createElement('div');
  listBody.className = 'rm-list-body';
  root.append(engineHost, projectRow, captureHost, searchRow, listBody);
  body.appendChild(root);

  const actionsHost = page ? page.querySelector('.mobile-panel-actions') : null;
  let searchBtn = null;
  let recordBtn = null;
  let importBtn = null;
  let actListener = null;
  let capsule = null;
  if (actionsHost) {
    const built = buildActionCapsule([
      { act: 'search', icon: 'search', label: t('recording.mobile.searchBtn') },
      { act: 'import', icon: 'upload', label: t('recording.mobile.importBtn') },
    ]);
    capsule = built.cap;
    searchBtn = built.btns.search;
    importBtn = built.btns.import;
    searchBtn.setAttribute('aria-expanded', 'false');
    actionsHost.appendChild(capsule);
    actListener = (ev) => {
      const btn = ev.target instanceof Element ? ev.target.closest('[data-rm-act]') : null;
      if (!btn) return;
      const act = btn.getAttribute('data-rm-act');
      if (act === 'search') toggleSearch();
      else if (act === 'import') void pickAndImport();
    };
    capsule.addEventListener('click', actListener);
  }

  // 底部居中悬浮「开始录音」主 FAB（作者 2026-12-19 14:13「居中悬浮吧」）。
  // 台账 5777（作者 2026-12-22 07:41「录音面板下面那个开始录音的按钮 也要优化」）：
  // 旧档只挂 .rm-fab-primary.stand-fab--bc 落位、无材质/几何单源（UA 默认钮壳，
  // svg display:block 把图标和文字竖叠）；几何/材质/主色/六态改挂共享
  // .g2-fab.ui-fab-primary 单源（glass.css + ui-kit.css：--band-d 48 高 pill、
  // sapphire 实底白字、--btn-shadow、hover/按压弹簧/禁用/焦点环），零私有样式。
  const fabBtn = document.createElement('button');
  fabBtn.type = 'button';
  fabBtn.className = 'rm-fab-primary stand-fab--bc g2-fab ui-fab-primary';
  fabBtn.dataset.rmAct = 'record';
  fabBtn.setAttribute('aria-pressed', 'false');
  fabBtn.title = t('recording.record.startBtn');
  fabBtn.setAttribute('aria-label', t('recording.record.startBtn'));
  setHtmlTree(fabBtn, `${statusIcon('mic', 18)}<span class="rm-fab-primary-label">${escapeHtml(t('recording.record.startBtn'))}</span>`);
  fabBtn.dataset.iconState = 'mic';
  fabBtn.addEventListener('click', () => toggleDirectRecording());
  if (page) page.appendChild(fabBtn);
  else body.appendChild(fabBtn);
  recordBtn = fabBtn;

  // 底部卡挂在 body 级（页面栈上下文 z=2 < 常驻 dock z=200）：fixed 幕布 + 底部卡
  // 才能压过 dock；离页时 syncRecordingMobileFaces 关掉。
  const sheetWrap = document.createElement('div');
  sheetWrap.className = 'rm-sheet-wrap';
  document.body.appendChild(sheetWrap);

  listHost = {
    page, engineHost, projectRow, projectHost, captureHost, searchRow, searchInput,
    searchBtn, recordBtn, importBtn, listBody, sheetWrap, fabBtn,
  };

  searchInput.addEventListener('input', () => {
    list.query = searchInput.value || '';
    paintList();
  });
  searchInput.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    toggleSearch(false);
  });
  root.addEventListener('click', onListClick);
  sheetWrap.addEventListener('click', onListClick);
  sheetWrap.addEventListener('input', onListInput);
  const scrollBox = page ? page.querySelector('.mobile-page-body') : null;
  bindSwipeListContainer(scrollBox);
  wire();
  paintEngine();
  paintList();
  if (!list.projectId) list.projectId = loadSavedProjectId();
  paintCapture();
  paintImportState();
  paintListSheet();
  void loadProjects();
  return () => {
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    wired = false;
    window.removeEventListener('locale-changed', onLocaleChanged);
    document.removeEventListener('pointerdown', dismissInlineMenu, true);
    stopCaptureClock();
    if (mobileProjectPicker) { try { mobileProjectPicker.destroy(); } catch { /* ignore */ } mobileProjectPicker = null; }
    root.remove();
    if (capsule) capsule.remove();
    fabBtn.remove();
    sheetWrap.remove();
    listHost = null;
  };
}

function toggleSearch(force) {
  const open = typeof force === 'boolean' ? force : !list.searchOpen;
  if (list.searchOpen === open) return;
  list.searchOpen = open;
  if (listHost) {
    listHost.searchRow.classList.toggle('is-open', open);
    if (listHost.searchBtn) listHost.searchBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  if (open) {
    requestAnimationFrame(() => listHost?.searchInput?.focus({ preventScroll: true }));
  } else if (list.query) {
    setSearchValue(listHost.searchInput, ''); // input 事件收口：list.query 与列表一起回位
  }
}

function onListInput(ev) {
  const target = ev.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (target.classList.contains('rm-sheet-name') && list.renameSheet) {
    list.renameSheet.title = target.value;
  }
}

function onListClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const menuAct = target.closest('[data-rm-menu-act]');
  if (menuAct) {
    void handleInlineMenuAct(
      menuAct.getAttribute('data-rm-menu-act') || '',
      menuAct.getAttribute('data-rm-menu-id') || '',
    );
    return;
  }
  if (list.menuId && !target.closest('.rm-inline-menu')) {
    list.menuId = '';
    paintList();
    return;
  }
  const open = target.closest('[data-rm-open]');
  if (open) {
    openDetailFromList(open.getAttribute('data-rm-open') || '');
    return;
  }
  const retry = target.closest('[data-rm-retry]');
  if (retry) {
    void retryFromList(retry.getAttribute('data-rm-retry') || '');
    return;
  }
  if (target.closest('[data-rm-vp]')) {
    openVoiceprintDialog({ recordings: list.items });
    return;
  }
  const capAct = target.closest('[data-rm-capture]');
  if (capAct) {
    const kind = capAct.getAttribute('data-rm-capture');
    if (kind === 'stop') void finishDirectRecording();
    else if (kind === 'cancel') discardDirectRecording();
    return;
  }
  const pick = target.closest('[data-rm-engine-pick]');
  if (pick) {
    void pickEngine(pick.getAttribute('data-rm-engine-pick') || '');
    return;
  }
  const act = target.closest('[data-rm-act]');
  if (!act) return;
  const kind = act.getAttribute('data-rm-act');
  if (kind === 'engine') {
    if (!list.engine.engines.length) nav.push('settings-recording-engines');
    else {
      list.engineSheet = { error: null };
      paintListSheet();
    }
    return;
  }
  if (kind === 'engine-manage') {
    list.engineSheet = null;
    paintListSheet();
    nav.push('settings-recording-engines');
    return;
  }
  if (kind === 'sheet-close' || kind === 'sheet-cancel') {
    list.engineSheet = null;
    list.renameSheet = null;
    paintListSheet();
    return;
  }
  if (kind === 'rename-save') {
    void saveRenameSheet();
  }
}

async function handleInlineMenuAct(kind, id) {
  const summary = summaryById(id);
  if (!summary || isCaptureLocked()) return;
  const row = listHost?.listBody.querySelector(`[data-rm-row="${CSS.escape(id)}"]`) || null;
  if (kind === 'rename') {
    list.menuId = '';
    paintList();
    openRenameSheet(id, summary);
    return;
  }
  if (kind === 'forward') {
    if (!canForwardRecording(summary)) return;
    list.menuId = '';
    paintList();
    await forwardFromList(summary);
    return;
  }
  if (kind === 'export') {
    list.menuId = '';
    paintList();
    await exportFromList(summary);
    return;
  }
  if (kind === 'delete') {
    list.menuId = '';
    if (row) {
      row.classList.remove('is-menu');
      const menu = row.querySelector('.rm-inline-menu');
      if (menu) menu.remove();
      const rowAny = /** @type {any} */ (row);
      if (typeof rowAny.__openSwipe === 'function') {
        rowAny.__openSwipe();
        if (typeof rowAny.__enterSwipeConfirm === 'function') rowAny.__enterSwipeConfirm();
        return;
      }
    }
    paintList();
  }
}

/** 列表重命名底部卡（与 06a/06b 同一动作栏）。 */
function renameSheetHtml() {
  const sh = list.renameSheet;
  if (!sh) return '';
  const err = sh.error
    ? `<div class="rm-note rm-note--err" role="alert">${escapeHtml(sh.error.code
      ? (sh.error.code === 'TITLE_REQUIRED' ? String(sh.error.message || '') : t('recording.list.errorLine', { code: String(sh.error.code) }))
      : String(sh.error.message || ''))}${sh.error.message && sh.error.code !== 'TITLE_REQUIRED' ? ` · ${escapeHtml(String(sh.error.message))}` : ''}</div>`
    : '';
  return `<div class="rm-sheet-scrim nf-glass-scrim" data-rm-act="sheet-close"></div>`
    + `<div class="rm-sheet nf-glass" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('recording.rename.title'))}">`
    + `<div class="rm-grab" aria-hidden="true"></div>`
    + `<div class="rm-sheet-title">${escapeHtml(t('recording.rename.title'))}</div>`
    + `<div class="rm-sheet-row rm-sheet-row--field">`
    + `<input class="nf-field rm-sheet-name" type="text" value="${escapeHtml(String(sh.title || ''))}"`
    + ` placeholder="${escapeHtml(t('recording.rename.placeholder'))}"`
    + ` aria-label="${escapeHtml(t('recording.rename.title'))}" autocomplete="off" spellcheck="false">`
    + `</div>`
    + err
    + `<div class="rm-sheet-actions">`
    + `<button type="button" class="rm-sheet-act rm-sheet-act--secondary" data-rm-act="sheet-cancel">${escapeHtml(t('recording.voiceprint.cancelBtn'))}</button>`
    + `<button type="button" class="rm-sheet-act rm-sheet-act--primary" data-rm-act="rename-save"${sh.busy ? ' disabled' : ''}>${escapeHtml(t('recording.voiceprint.saveBtn'))}</button>`
    + `</div>`
    + `</div>`;
}

function openRenameSheet(id, summary) {
  if (!id || isCaptureLocked()) return;
  list.engineSheet = null;
  list.renameSheet = { id: String(id), title: String(summary?.title || ''), busy: false, error: null };
  paintListSheet();
  requestAnimationFrame(() => {
    const input = /** @type {HTMLInputElement|null} */ (listHost?.sheetWrap.querySelector('.rm-sheet-name') || null);
    input?.focus();
    input?.select();
  });
}

async function saveRenameSheet() {
  const sh = list.renameSheet;
  if (!sh || sh.busy || !sh.id) return;
  const input = /** @type {HTMLInputElement|null} */ (listHost?.sheetWrap.querySelector('.rm-sheet-name') || null);
  if (input) sh.title = input.value;
  const title = String(sh.title || '').trim();
  if (!title) {
    sh.error = { code: 'TITLE_REQUIRED', message: t('recording.rename.nameRequired') };
    paintListSheet();
    return;
  }
  sh.busy = true;
  sh.error = null;
  paintListSheet();
  try {
    const rec = await renameRecording(sh.id, title);
    const patch = rec && typeof rec === 'object' ? rec : { id: sh.id, title };
    list.items = list.items.map((r) => (String(r?.id || '') === sh.id ? { ...r, ...patch } : r));
    if (detail.id === sh.id) {
      if (detail.data) detail.data = { ...detail.data, ...patch };
      if (detail.summary) detail.summary = { ...detail.summary, ...patch };
      paintDetail();
    }
    list.renameSheet = null;
    paintListSheet();
    paintList();
  } catch (err) {
    sh.busy = false;
    sh.error = errInfo(err);
    paintListSheet();
  }
}

async function pickEngine(id) {
  if (!id || !list.engineSheet) return;
  const cur = list.engine;
  if (String(cur.defaultEngineId || '') === id) {
    list.engineSheet = null;
    paintListSheet();
    return;
  }
  const backup = String(cur.backupEngineId || '');
  list.engineSheet = { error: null };
  paintListSheet();
  try {
    await setEngineRoles({ defaultEngineId: id, backupEngineId: backup === id ? null : (backup || null) });
    list.engineSheet = null;
    await loadEngine();
  } catch (err) {
    list.engineSheet = { error: errInfo(err) };
    paintListSheet();
  }
}

// ── 引擎选择底部卡（列表页）─────────────────────────────────────────────────

function engineSheetHtml() {
  const es = list.engineSheet;
  if (!es) return '';
  const eng = list.engine;
  const rows = (eng.engines || []).map((e) => {
    const id = String(e?.id || '');
    const isDef = id === String(eng.defaultEngineId || '');
    const usable = engineUsable(e);
    const tag = isDef
      ? t('recording.engine.roleDefault')
      : (id === String(eng.backupEngineId || '') ? t('recording.engine.roleBackup')
        : (usable ? t('recording.engine.configured') : t('recording.engine.credentialMissing')));
    return `<button type="button" class="rm-sheet-item${isDef ? ' is-on' : ''}" data-rm-engine-pick="${escapeHtml(id)}"${usable ? '' : ' disabled'}>`
      + `<span class="rm-dot ${usable ? 'is-on' : 'is-off'}" aria-hidden="true"></span>`
      + `<span class="rm-sheet-item-name">${escapeHtml(String(e?.name || id))}</span>`
      + `<span class="rm-sheet-item-tag">${escapeHtml(tag)}</span>`
      + (isDef ? statusIcon('check', 16) : '')
      + `</button>`;
  }).join('');
  const err = es.error
    ? `<div class="rm-note rm-note--err" role="alert">${escapeHtml(t('recording.list.errorLine', { code: String(es.error.code || '') }))}${es.error.message ? ` · ${escapeHtml(String(es.error.message))}` : ''}</div>`
    : '';
  return `<div class="rm-sheet-scrim nf-glass-scrim" data-rm-act="sheet-close"></div>`
    + `<div class="rm-sheet nf-glass" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('recording.mobile.engineSheetTitle'))}">`
    + `<div class="rm-grab" aria-hidden="true"></div>`
    + `<div class="rm-sheet-title">${escapeHtml(t('recording.mobile.engineSheetTitle'))}</div>`
    + (rows || `<div class="rm-note">${escapeHtml(t('recording.engine.empty'))}</div>`)
    + err
    + `<button type="button" class="rm-sheet-item rm-sheet-item--manage" data-rm-act="engine-manage">`
    + `<span class="rm-sheet-item-name">${escapeHtml(t('recording.mobile.engineManage'))}</span>`
    + statusIcon('chevron-right', 16)
    + `</button>`
    + `<div class="rm-sheet-actions">`
    + `<button type="button" class="rm-sheet-act rm-sheet-act--secondary" data-rm-act="sheet-close">${escapeHtml(t('recording.voiceprint.cancelBtn'))}</button>`
    + `</div>`
    + `</div>`;
}

function paintListSheet() {
  if (!listHost || !listHost.sheetWrap) return;
  const renameOpen = !!list.renameSheet;
  const engineOpen = !!list.engineSheet;
  const open = renameOpen || engineOpen;
  listHost.sheetWrap.classList.toggle('is-open', open);
  setHtmlTree(listHost.sheetWrap, renameOpen ? renameSheetHtml() : (engineOpen ? engineSheetHtml() : ''));
}

// ── 详情页 ─────────────────────────────────────────────────────────────────

function openDetailFromList(id) {
  const recId = String(id || '');
  if (!recId) return;
  pendingId = recId;
  nav.push(MOBILE_DETAIL_PAGE);
}

function enterDetail(id) {
  detail.id = id;
  detail.data = null;
  detail.summary = list.items.find((r) => String(r?.id || '') === id) || null;
  detail.loading = false;
  detail.error = null;
  detail.exported = null;
  detail.busy = '';
  detail.actionError = null;
  detail.notice = '';
  detail.deleteArmed = false;
  detail.sheet = null;
  detail.findOpen = false;
  detail.query = '';
  detail.playing = false;
  detail.currentS = 0;
  detail.summaryMode = 'original';
  destroyAudio();
  paintDetail();
  void loadDetail(id);
}

function applyVoiceprints(vp) {
  /** @type {Record<string, string>} */
  const map = {};
  for (const item of Array.isArray(vp?.voiceprints) ? vp.voiceprints : []) {
    const vid = String(item?.id || '');
    if (vid) map[vid] = String(item?.name || '');
  }
  detail.vpNames = map;
}

async function refreshVoiceprints() {
  try {
    applyVoiceprints(await listVoiceprints());
  } catch { /* 抖动：保留旧表 */ }
}

async function loadDetail(id) {
  const recId = String(id || '');
  if (!recId || detail.id !== recId) return;
  detail.loading = true;
  detail.error = null;
  paintDetail();
  try {
    const [rec, vp] = await Promise.all([
      getRecording(recId),
      listVoiceprints().catch(() => null),
    ]);
    if (detail.id !== recId) return;
    if (rec) detail.data = rec;
    if (vp) applyVoiceprints(vp);
  } catch (err) {
    if (detail.id !== recId) return;
    // #5766：详情打不开（后端已不存在/无归属）⇒ 幽灵行就地清除 + 中性提示，
    // 自动退回列表——不红字报死（作者令 2026-12-22）。
    if (isGhostNotFound(err)) {
      dropGhostRow(recId);
      if (typeof nav.pop === 'function') nav.pop();
      paintList();
      return;
    }
    detail.error = errInfo(err);
  } finally {
    if (detail.id === recId) {
      detail.loading = false;
      paintDetail();
      ensureAudio();
    }
  }
}

function hasPlayer(data) {
  if (!data) return false;
  const st = recordStatusView(data);
  if (st.running || st.errorCode) return false;
  if (!audioUrlOf(data)) return false;
  const caps = data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : null;
  return !caps || caps.timestamps !== false;
}

function destroyAudio() {
  if (audio) {
    try { audio.pause(); } catch { /* 已卸载 */ }
  }
  revokePlayableAudioUrl(audioSrc);
  audio = null;
  audioUrl = '';
  audioSrc = '';
  audioPending = '';
  audioToken += 1;
  activeTurnIdx = -1;
}

async function ensureAudio() {
  if (!detailHost) return;
  const d = detail.data;
  if (!d || !hasPlayer(d)) {
    destroyAudio();
    return;
  }
  const url = audioUrlOf(d);
  if ((audio && audioUrl === url) || audioPending === url) return;
  destroyAudio();
  audioUrl = url;
  audioPending = url;
  const token = audioToken;
  const src = await playableAudioUrl(url);
  if (token !== audioToken || audioUrl !== url || !detailHost) {
    revokePlayableAudioUrl(src);
    return;
  }
  audioPending = '';
  audioSrc = src;
  try {
    audio = new Audio(src);
  } catch {
    audio = null;
    return;
  }
  audio.preload = 'metadata';
  audio.addEventListener('timeupdate', onTimeUpdate);
  audio.addEventListener('loadedmetadata', () => paintPlayer());
  audio.addEventListener('play', () => { detail.playing = true; paintPlayer(); });
  audio.addEventListener('pause', () => { detail.playing = false; paintPlayer(); });
  audio.addEventListener('ended', () => {
    detail.playing = false;
    activeTurnIdx = -1;
    paintPlayer();
    updateHighlight();
  });
  paintPlayer();
  updateHighlight();
}

function audioDuration(data) {
  if (audio && Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
  return Number(data?.durationS) || 0;
}

function onTimeUpdate() {
  if (!audio) return;
  detail.currentS = Number(audio.currentTime) || 0;
  paintPlayerProgress();
  updateHighlight();
}

function activeTurnOf(blocks, tNow) {
  let idx = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    if (Number(blocks[i]?.startS || 0) <= tNow) idx = i;
    else break;
  }
  return idx;
}

function updateHighlight(tOverride) {
  if (!detailHost || !detail.data) return;
  const blocks = transcriptBlocks(detail.data, detail.vpNames);
  const tNow = typeof tOverride === 'number' ? tOverride : (audio ? (Number(audio.currentTime) || 0) : -1);
  const next = audio ? activeTurnOf(blocks, tNow) : -1;
  activeTurnIdx = next;
  // 不按 activeTurnIdx 短路：正文重绘（paintDetail / paintTurnsOnly）会换掉 DOM 节点，
  // 旧类名随之消失，必须重新把 .is-on 落到当前节点上（否则点句跳播后高亮丢失）。
  const host = detailHost.body;
  const prev = host.querySelector('.rm-turn.is-on');
  if (prev && Number(prev.getAttribute('data-rm-turn')) !== next) prev.classList.remove('is-on');
  const turns = host.querySelectorAll('[data-rm-turn]');
  for (const node of turns) {
    const idx = Number(node.getAttribute('data-rm-turn'));
    if (idx === next) {
      node.classList.add('is-on');
      if (audio && !audio.paused && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }
}

function paintPlayer() {
  if (!detailHost || !detail.data) return;
  const host = detailHost.body.querySelector('[data-rm-player]');
  if (!host) return;
  setHtmlTree(host, playerInnerHtml(detail.data));
}

function paintPlayerProgress() {
  if (!detailHost || !detail.data) return;
  const d = detail.data;
  const dur = audioDuration(d);
  const cur = audio ? Number(audio.currentTime) || 0 : 0;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
  const fill = detailHost.body.querySelector('[data-rm-player] .rm-wave-fill');
  if (fill instanceof HTMLElement) fill.style.width = `${pct.toFixed(1)}%`;
  const time = detailHost.body.querySelector('[data-rm-time]');
  if (time) time.textContent = `${formatClock(cur)} / ${formatClock(dur)}`;
}

function playerInnerHtml(d) {
  const dur = audioDuration(d);
  const cur = audio ? Number(audio.currentTime) || 0 : 0;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
  const label = detail.playing ? t('recording.mobile.pauseAria') : t('recording.mobile.playAria');
  return `<button type="button" class="rm-play" data-rm-act="play" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${statusIcon(detail.playing ? 'pause' : 'play', 16)}</button>`
    + `<button type="button" class="rm-wave" data-rm-act="seek" title="${escapeHtml(t('recording.mobile.seekAria'))}" aria-label="${escapeHtml(t('recording.mobile.seekAria'))}">`
    + `<span class="rm-wave-fill" style="width:${pct.toFixed(1)}%"></span></button>`
    + `<span class="rm-time" data-rm-time>${escapeHtml(formatClock(cur))} / ${escapeHtml(formatClock(dur))}</span>`;
}

function speakerProfileOf(data, label) {
  const profiles = Array.isArray(data?.speakerProfiles) ? data.speakerProfiles : [];
  return profiles.find((p) => String(p?.speaker || '') === label) || null;
}

function chipsHtml(d) {
  const caps = d?.capabilities && typeof d.capabilities === 'object' ? d.capabilities : null;
  if (caps && caps.diarization === false) return '';
  const labels = speakerLabelsOf(d);
  if (!labels.length) return '';
  const auto = d?.autoNamedBy && typeof d.autoNamedBy === 'object' ? d.autoNamedBy : {};
  return `<div class="rm-chips" role="group" aria-label="${escapeHtml(t('recording.voiceprint.speakerLabel'))}">`
    + labels.map((label) => {
      const name = speakerDisplayName(d, label, detail.vpNames) || t('recording.doc.unknownSpeaker');
      const registered = !!auto[label];
      return `<button type="button" class="rm-chip" data-rm-speaker="${escapeHtml(label)}">`
        + `<span class="rm-av rm-av--sm" aria-hidden="true">${escapeHtml(initialOf(name))}</span>`
        + `<span class="rm-chip-name">${escapeHtml(name)}</span>`
        + (registered ? statusIcon('check', 14, 'rm-chip-vp') : '')
        + `</button>`;
    }).join('')
    + `</div>`;
}

function findRowHtml() {
  return `<div class="rm-find-row">`
    + `<input class="nf-field rm-find-input" type="search" value="${escapeHtml(detail.query)}"`
    + ` placeholder="${escapeHtml(t('recording.mobile.findPlaceholder'))}"`
    + ` aria-label="${escapeHtml(t('recording.mobile.findPlaceholder'))}" autocomplete="off" spellcheck="false">`
    + `</div>`;
}

function turnsHtml() {
  const d = detail.data;
  if (!d) return '';
  const st = recordStatusView(d);
  if (st.running) return `<div class="rm-note">${escapeHtml(t('recording.doc.runningNote'))}</div>`;
  if (st.errorCode || st.errorMessage) {
    const notGranted = st.errorCode === 'SERVICE_NOT_GRANTED' || /45000030/.test(st.errorMessage);
    return `<div class="rm-errbox" role="alert">`
      + `<div class="rm-errbox-title">${escapeHtml(t('recording.doc.failedTitle'))}</div>`
      + `<div class="rm-errbox-line">${escapeHtml(t('recording.list.errorLine', { code: st.errorCode }))}</div>`
      + `<div class="rm-errbox-line">${escapeHtml(st.errorMessage)}</div>`
      + `<div class="rm-errbox-line">${escapeHtml(notGranted ? t('recording.doc.errNotGrantedHint') : t('recording.doc.errGenericHint'))}</div>`
      + `</div>`;
  }
  const sv = summaryView(d, detail.summaryMode);
  if (sv.active === 'summary') {
    return `<div class="rm-summary-body" data-rm-summary>${window.renderMarkdown(sv.markdown, { security: 'external', cache: false })}</div>`;
  }
  const all = transcriptBlocks(d, detail.vpNames);
  if (!all.length) return `<div class="rm-note">${escapeHtml(t('recording.doc.emptyNote'))}</div>`;
  const q = detail.query.trim().toLowerCase();
  const picked = [];
  all.forEach((b, idx) => {
    if (!q || String(b.text || '').toLowerCase().includes(q) || String(b.name || '').toLowerCase().includes(q)) {
      picked.push({ b, idx });
    }
  });
  if (!picked.length) return `<div class="rm-note">${escapeHtml(t('recording.mobile.noMatch'))}</div>`;
  const canSeek = hasPlayer(d);
  const head = d.truncated ? `<div class="rm-note">${escapeHtml(t('recording.doc.truncatedWarn'))}</div>` : '';
  return head + picked.map(({ b, idx }) => turnHtml(b, idx, canSeek)).join('');
}

function turnHtml(b, idx, canSeek) {
  const name = b.name || b.speaker || t('recording.doc.unknownSpeaker');
  const parts = Array.isArray(b.segments) && b.segments.length
    ? b.segments
    : [{ startS: b.startS, text: b.text }];
  const textHtml = canSeek
    ? parts.map((sg) => `<span class="rm-seg" data-rm-seg-start="${escapeHtml(String(sg.startS ?? 0))}">${escapeHtml(String(sg.text || ''))}</span>`).join(' ')
    : escapeHtml(String(b.text || ''));
  if (canSeek) {
    return `<button type="button" class="rm-turn is-seek" data-rm-turn="${idx}" data-rm-start="${escapeHtml(String(b.startS ?? 0))}">`
      + `<span class="rm-av" aria-hidden="true">${escapeHtml(initialOf(name))}</span>`
      + `<span class="rm-turn-body">`
      + `<span class="rm-turn-head"><span class="rm-turn-name">${escapeHtml(name)}</span>`
      + `<span class="rm-turn-at">${escapeHtml(String(b.at || ''))}</span></span>`
      + `<span class="rm-turn-text">${textHtml}</span>`
      + `</span></button>`;
  }
  return `<div class="rm-turn">`
    + `<span class="rm-av" aria-hidden="true">${escapeHtml(initialOf(name))}</span>`
    + `<span class="rm-turn-body">`
    + `<span class="rm-turn-head"><span class="rm-turn-name">${escapeHtml(name)}</span>`
    + `<span class="rm-turn-at">${escapeHtml(String(b.at || ''))}</span></span>`
    + `<span class="rm-turn-text">${textHtml}</span>`
    + `</span></div>`;
}

function statusBlockHtml(d) {
  const st = recordStatusView(d);
  const pv = progressView(d);
  const m = recordMetaParts(d);
  const parts = [];
  if (m.durationS) parts.push(formatClock(m.durationS));
  if (m.speakerCount) parts.push(t('recording.list.speakerCount', { n: String(m.speakerCount) }));
  if (m.engineName) parts.push(m.usedBackup ? t('recording.list.engineBackup', { name: m.engineName }) : m.engineName);
  // #5766：详情页与列表行同一口径——打断态直接亮「转写被重启打断」，不套「失败」泛称。
  const label = st.interrupted
    ? t('recording.err.interruptedTitle')
    : st.usedBackup
      ? `${t(st.statusKey)} · ${t('recording.list.backupBadge')}`
      : t(st.statusKey);
  let html = `<div class="rm-dstatus rm-tone--${st.tone}">`
    + `<span class="rm-dstatus-label">${escapeHtml(label)}</span>`
    + `<span class="rm-dmeta">${escapeHtml(parts.join(' · '))}</span>`
    + `</div>`;
  if (pv.running) {
    html += `<div class="rm-prog" role="progressbar" data-rm-progress="${pv.pct}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pv.pct}">`
      + `<span class="rm-prog-fill" style="width:${pv.pct}%"></span></div>`
      + `<div class="rm-note">${escapeHtml(pv.etaLabel
        ? t('recording.list.progressEta', { pct: String(pv.pct), eta: pv.etaLabel })
        : t('recording.list.progressOnly', { pct: String(pv.pct) }))}</div>`;
  }
  return html;
}

/** 「整理」控制条（流内次按钮，不占顶栏胶囊 / 右下 FAB 行）。 */
function summaryBarHtml(d) {
  if (!d) return '';
  const st = recordStatusView(d);
  if (st.running || st.errorCode) return '';
  if (!transcriptBlocks(d, detail.vpNames).length) return '';
  const sv = summaryView(d, detail.summaryMode);
  const busy = detail.busy === 'summarize';
  const actionLabel = busy
    ? t('recording.summary.busy')
    : t(sv.hasSummary ? 'recording.summary.retry' : 'recording.summary.action');
  const actionBtn = `<button type="button" class="ds-btn-row__item" data-rm-act="summarize"${busy ? ' disabled' : ''}>${escapeHtml(actionLabel)}</button>`;
  if (!sv.hasSummary) {
    return `<div class="ds-btn-row rm-summary-row" role="group" aria-label="${escapeHtml(t('recording.summary.label'))}">${actionBtn}</div>`;
  }
  const viewBtn = (value, label) =>
    `<button type="button" class="ds-btn-row__item" data-rm-act="summary-view" data-rm-view="${value}" aria-pressed="${sv.active === value ? 'true' : 'false'}">${escapeHtml(label)}</button>`;
  return `<div class="ds-btn-row rm-summary-row" role="group" aria-label="${escapeHtml(t('recording.summary.label'))}">`
    + viewBtn('original', t('recording.summary.original'))
    + viewBtn('summary', t('recording.summary.view'))
    + actionBtn
    + `</div>`;
}

function detailHtml() {
  const parts = [];
  if (detail.loading && !detail.data) {
    parts.push(`<div class="rm-note">${escapeHtml(t('recording.doc.loading'))}</div>`);
  }
  if (detail.error && !detail.data) {
    parts.push(`<div class="rm-note rm-note--err">${escapeHtml(t('recording.doc.loadFailedTitle'))} · ${escapeHtml(t('recording.list.errorLine', { code: String(detail.error.code || '') }))}</div>`);
    if (detail.error.message) parts.push(`<div class="rm-note">${escapeHtml(String(detail.error.message))}</div>`);
  }
  const d = detail.data;
  if (d) {
    parts.push(statusBlockHtml(d));
    if (detail.notice) parts.push(`<div class="rm-note">${escapeHtml(detail.notice)}</div>`);
    if (hasPlayer(d)) parts.push(`<div class="rm-player" role="group" data-rm-player>${playerInnerHtml(d)}</div>`);
    parts.push(chipsHtml(d));
    if (detail.findOpen) parts.push(findRowHtml());
    if (detail.actionError) {
      const line = detail.actionError.code
        ? `${t('recording.list.errorLine', { code: String(detail.actionError.code) })}${detail.actionError.message ? ` · ${detail.actionError.message}` : ''}`
        : String(detail.actionError.message || '');
      parts.push(`<div class="rm-note rm-note--err" role="alert">${escapeHtml(line)}</div>`);
    }
    if (detail.exported) {
      parts.push(`<div class="rm-note">${escapeHtml(t('recording.doc.exportedLine', { path: String(detail.exported.markdownPath || '') }))}</div>`);
    }
    parts.push(summaryBarHtml(d));
    parts.push(`<div class="rm-turns" data-rm-turns>${turnsHtml()}</div>`);
  }
  return `<div class="rm-detail">${parts.join('')}</div>`;
}

/**
 * 详情页面体（navController.buildSection 注入；page 壳顶栏已由共享工厂建好）。
 * @param {HTMLElement} body .mobile-page-body
 * @param {{push: (id: string) => void, pop: () => void}} ctx
 * @returns {() => void}
 */
export function buildRecordingDetailFace(body, ctx) {
  if (ctx && typeof ctx.push === 'function') nav = { push: ctx.push, pop: typeof ctx.pop === 'function' ? ctx.pop : nav.pop };
  const page = body.closest('.mobile-page');
  const capsule = page ? page.querySelector('.mobile-panel-capsule') : null;
  const actionsHost = page ? page.querySelector('.mobile-panel-actions') : null;
  let capsuleNode = null;
  let vpBtn = null;
  if (actionsHost) {
    const built = buildActionCapsule([
      { act: 'voiceprints', icon: 'users', label: t('recording.mobile.voiceprintsBtn') },
      { act: 'export', icon: 'download', label: t('recording.doc.exportBtn') },
    ]);
    capsuleNode = built.cap;
    vpBtn = built.btns.voiceprints;
    actionsHost.appendChild(capsuleNode);
  }

  const fabbar = document.createElement('div');
  fabbar.className = 'rm-fabbar stand-fab-group is-pill action-pill-group stand-fab-group--br';
  fabbar.setAttribute('role', 'group');
  fabbar.setAttribute('aria-label', t('recording.doc.actionsLabel'));
  fabbar.hidden = true;
  const fabSearch = document.createElement('button');
  fabSearch.type = 'button';
  fabSearch.className = 'stand-fab-pill-btn';
  fabSearch.dataset.rmAct = 'find';
  fabSearch.title = t('recording.mobile.findBtn');
  fabSearch.setAttribute('aria-label', t('recording.mobile.findBtn'));
  fabSearch.setAttribute('aria-pressed', 'false');
  setHtmlTree(fabSearch, statusIcon('search', 18));
  const fabPrimary = document.createElement('button');
  fabPrimary.type = 'button';
  // 统一转发按钮标准（作者 2026-12-19 10:48 裁定②）：圆按钮、只有图标、不带文字；
  // 几何/材质/主色走共享 `.g2-fab.ui-fab-primary`（glass.css + ui-kit.css 单源）。
  fabPrimary.className = 'rm-fab-primary g2-fab ui-fab-primary';
  fabPrimary.dataset.rmAct = 'primary';
  fabbar.append(fabSearch, fabPrimary);
  if (page) page.appendChild(fabbar);

  const sheetWrap = document.createElement('div');
  sheetWrap.className = 'rm-sheet-wrap';
  document.body.appendChild(sheetWrap);

  detailHost = { page, body, capsule, capsuleNode, vpBtn, fabbar, fabSearch, fabPrimary, sheetWrap };

  if (page) {
    page.addEventListener('click', onDetailPageClick);
    page.addEventListener('input', onDetailPageInput);
  }
  sheetWrap.addEventListener('click', onDetailPageClick);
  sheetWrap.addEventListener('input', onDetailPageInput);
  paintDetail();
  return () => {
    destroyAudio();
    if (page) {
      page.removeEventListener('click', onDetailPageClick);
      page.removeEventListener('input', onDetailPageInput);
    }
    if (capsuleNode) capsuleNode.remove();
    fabbar.remove();
    sheetWrap.remove();
    detailHost = null;
  };
}

/**
 * 标题胶囊词元 HTML（内层文本盒由 panelHeader.setPanelTitleCapsuleHtml 单源构造）：
 * 文案按空格切成 `.rm-cap-tok` 词元（inline-block，换行只落在空格上）—— 日期时间
 * 「2026-12-19」不会被拆到两行；textContent 与 label 逐字相同（空格由 join(' ') 还原）。
 * @param {string} label
 * @returns {string}
 */
function titleCapsuleTokensHtml(label) {
  return label.split(' ').map((tok) => `<span class="rm-cap-tok">${escapeHtml(tok)}</span>`).join(' ');
}

function paintDetailChrome() {
  if (!detailHost) return;
  const d = detail.data || detail.summary || {};
  const title = String(d.title || t('recording.doc.title'));
  const dur = Number(d.durationS) || 0;
  const label = dur > 0 ? `${title} · ${formatClock(dur)}` : title;
  if (detailHost.capsule && detailHost.capsule.textContent !== label) {
    setPanelTitleCapsuleHtml(detailHost.capsule, titleCapsuleTokensHtml(label));
  }

  const data = detail.data;
  const st = recordStatusView(data || {});
  const blocks = data ? transcriptBlocks(data, detail.vpNames) : [];
  const canRead = !!data && !st.running && !st.errorCode;
  const showFind = canRead && blocks.length > 0;
  const showPrimary = !!data && (st.running || (canRead && blocks.length > 0));
  detailHost.fabbar.hidden = !(showFind || showPrimary);
  detailHost.fabSearch.hidden = !showFind;
  detailHost.fabSearch.setAttribute('aria-pressed', detail.findOpen && showFind ? 'true' : 'false');
  detailHost.fabPrimary.hidden = !showPrimary;
  const primaryLabel = st.running ? t('recording.doc.cancelBtn') : t('recording.doc.forwardBtn');
  // 圆按钮只有图标（作者 2026-12-19 10:48 裁定②）：转发图标 = forwardIcon.js 单源；
  // 运行态仍是取消 ×。可见文字不再渲染，语义只进 title/aria-label。
  const primaryIconHtml = st.running ? statusIcon('x', 18) : FORWARD_ICON;
  detailHost.fabPrimary.title = primaryLabel;
  detailHost.fabPrimary.setAttribute('aria-label', primaryLabel);
  const sig = `${primaryLabel}|${st.running ? 'x' : 'forward'}`;
  if (detailHost.fabPrimary.dataset.sig !== sig) {
    detailHost.fabPrimary.dataset.sig = sig;
    setHtmlTree(detailHost.fabPrimary, primaryIconHtml);
  }
}

function paintDetail() {
  if (!detailHost) return;
  paintDetailChrome();
  setHtmlTree(detailHost.body, detailHtml());
  paintDetailSheet();
  updateHighlight();
}

function paintTurnsOnly() {
  if (!detailHost) return;
  const host = detailHost.body.querySelector('[data-rm-turns]');
  if (!host) return;
  setHtmlTree(host, turnsHtml());
  updateHighlight();
}

// ── 说话人底部卡（改名 + 登记声纹）──────────────────────────────────────────

function sheetHtml() {
  const sh = detail.sheet;
  if (!sh) return '';
  const d = detail.data || {};
  const profile = speakerProfileOf(d, sh.label);
  const name = String(sh.name || '');
  let html = `<div class="rm-sheet-scrim nf-glass-scrim" data-rm-act="sheet-close"></div>`
    + `<div class="rm-sheet nf-glass" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('recording.mobile.speakerTitle'))}">`
    + `<div class="rm-grab" aria-hidden="true"></div>`
    + `<div class="rm-sheet-title">${escapeHtml(t('recording.mobile.speakerTitle'))}</div>`
    + `<div class="rm-sheet-row">`
    + `<span class="rm-av" aria-hidden="true">${escapeHtml(initialOf(name || sh.label))}</span>`
    + `<input class="nf-field rm-sheet-name" type="text" value="${escapeHtml(name)}"`
    + ` aria-label="${escapeHtml(t('recording.mobile.speakerTitle'))}" autocomplete="off" spellcheck="false">`
    + `</div>`;
  if (profile) {
    const hintText = t('recording.mobile.vpRegisterNote', {
      time: formatClock(Number(profile.speechS) || 0),
    });
    html += `<div class="rm-sheet-tog"><span>${escapeHtml(t('recording.mobile.vpToggle'))}</span>`
      + toggleHTML({ on: sh.register === true, label: t('recording.mobile.vpToggle'), attrs: 'data-rm-act="vp-toggle"' })
      + `</div>`
      + `<div class="rm-sheet-note">${escapeHtml(hintText)}</div>`;
  }
  if (sh.error) {
    const ev = errorView(sh.error);
    const text = ev.through ? String(sh.error.message || '') : t(ev.titleKey);
    html += `<div class="rm-note rm-note--err" role="alert">${escapeHtml(text)}${!ev.through && sh.error.message ? ` · ${escapeHtml(String(sh.error.message))}` : ''}</div>`;
  }
  html += `<div class="rm-sheet-actions">`
    + `<button type="button" class="rm-sheet-act rm-sheet-act--secondary" data-rm-act="sheet-cancel">${escapeHtml(t('recording.voiceprint.cancelBtn'))}</button>`
    + `<button type="button" class="rm-sheet-act rm-sheet-act--primary" data-rm-act="sheet-save"${sh.busy ? ' disabled' : ''}>${escapeHtml(t('recording.voiceprint.saveBtn'))}</button>`
    + `</div></div>`;
  return html;
}

function paintDetailSheet() {
  if (!detailHost || !detailHost.sheetWrap) return;
  const open = !!detail.sheet;
  detailHost.sheetWrap.classList.toggle('is-open', open);
  setHtmlTree(detailHost.sheetWrap, open ? sheetHtml() : '');
}

function openSpeakerSheet(label) {
  if (!label || !detail.data) return;
  const name = speakerDisplayName(detail.data, label, detail.vpNames);
  detail.sheet = {
    label,
    name: name && name !== label ? name : (name || ''),
    register: false,
    busy: false,
    error: null,
  };
  paintDetailSheet();
  requestAnimationFrame(() => {
    const input = /** @type {HTMLInputElement|null} */ (detailHost?.sheetWrap.querySelector('.rm-sheet-name') || null);
    input?.focus();
    input?.select();
  });
}

function readSheetInput() {
  if (!detail.sheet || !detailHost) return;
  const input = /** @type {HTMLInputElement|null} */ (detailHost.sheetWrap.querySelector('.rm-sheet-name') || null);
  if (input) detail.sheet.name = input.value;
}

async function saveSheet() {
  const sh = detail.sheet;
  if (!sh || sh.busy || !detail.id) return;
  readSheetInput();
  const name = String(sh.name || '').trim();
  if (!name) {
    sh.error = { code: 'NAME_REQUIRED', message: t('recording.voiceprint.nameRequired') };
    paintDetailSheet();
    return;
  }
  sh.busy = true;
  sh.error = null;
  paintDetailSheet();
  const profile = speakerProfileOf(detail.data, sh.label);
  try {
    if (sh.register && profile) {
      const res = await registerVoiceprint(detail.id, sh.label, name);
      if (res && res.recording) detail.data = res.recording;
      detail.notice = res && res.warning ? String(res.warning) : '';
    } else {
      const rec = await renameSpeakers(detail.id, { [sh.label]: name });
      if (rec) detail.data = rec;
    }
    detail.sheet = null;
    await refreshVoiceprints();
    paintDetail();
  } catch (err) {
    sh.busy = false;
    sh.error = errInfo(err);
    paintDetailSheet();
  }
}

// ── 详情页动作 ─────────────────────────────────────────────────────────────

function onDetailPageInput(ev) {
  const target = ev.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (target.classList.contains('rm-sheet-name')) {
    if (detail.sheet) detail.sheet.name = target.value;
    return;
  }
  if (target.classList.contains('rm-find-input')) {
    detail.query = target.value || '';
    paintTurnsOnly();
  }
}

function onDetailPageClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const chip = target.closest('[data-rm-speaker]');
  if (chip) {
    openSpeakerSheet(chip.getAttribute('data-rm-speaker') || '');
    return;
  }
  const turn = target.closest('[data-rm-turn]');
  if (turn) {
    const seg = target.closest('[data-rm-seg-start]');
    seekTurn(seg || turn);
    return;
  }
  const act = target.closest('[data-rm-act]');
  if (!act) return;
  void handleDetailAct(act.getAttribute('data-rm-act') || '', act, ev);
}

async function handleDetailAct(kind, el, ev) {
  if (kind === 'sheet-close' || kind === 'sheet-cancel') {
    detail.sheet = null;
    paintDetailSheet();
    return;
  }
  if (kind === 'sheet-save') { await saveSheet(); return; }
  if (kind === 'vp-toggle') {
    if (!detail.sheet) return;
    detail.sheet.register = !detail.sheet.register;
    setToggleState(el, detail.sheet.register);
    return;
  }
  if (kind === 'play') { togglePlay(); return; }
  if (kind === 'seek') { seekByClick(el, ev); return; }
  if (kind === 'find') { toggleFind(); return; }
  if (kind === 'export') { await runExport({ download: true }); return; }
  if (kind === 'summarize') { await runSummarize(); return; }
  if (kind === 'summary-view') {
    detail.summaryMode = el?.getAttribute('data-rm-view') === 'summary' ? 'summary' : 'original';
    paintDetail();
    return;
  }
  if (kind === 'forward') { await runForward(); return; }
  if (kind === 'voiceprints') {
    openVoiceprintDialog({ recordings: list.items.length ? list.items : (detail.data ? [detail.data] : []) });
    return;
  }
  if (kind === 'primary') {
    const st = recordStatusView(detail.data || {});
    if (st.running) await runCancel();
    else await runForward();
    return;
  }
  if (kind === 'retry') { await runRetry(); return; }
  if (kind === 'delete') { await runDelete(); }
}

function togglePlay() {
  if (!audio) return;
  if (audio.paused) {
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => { /* 浏览器拒绝：保持暂停态 */ });
  } else {
    audio.pause();
  }
}

function seekTurn(turn) {
  const start = Number(turn.getAttribute('data-rm-seg-start') ?? turn.getAttribute('data-rm-start')) || 0;
  if (audio) {
    try { audio.currentTime = start; } catch { /* 元数据未就绪：先高亮，就绪后再跳 */ }
    if (audio.paused) {
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }
  // 无论音频就绪与否，点句立刻把高亮落到这一句（探测/缓冲期间不丢反馈）。
  updateHighlight(start);
}

function seekByClick(el, ev) {
  if (!audio || !detail.data) return;
  const dur = audioDuration(detail.data);
  if (!(dur > 0)) return;
  const rect = el.getBoundingClientRect();
  const clientX = ev && typeof ev.clientX === 'number' ? ev.clientX : rect.left + rect.width / 2;
  const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0;
  try { audio.currentTime = ratio * dur; } catch { /* ignore */ }
}

function toggleFind() {
  detail.findOpen = !detail.findOpen;
  if (!detail.findOpen && detail.query) detail.query = '';
  paintDetail();
  if (detail.findOpen) {
    requestAnimationFrame(() => {
      const input = /** @type {HTMLInputElement|null} */ (detailHost?.body.querySelector('.rm-find-input') || null);
      input?.focus();
    });
  }
}

function triggerDownload(exported, title) {
  const md = String(exported?.markdown || '');
  if (!md) return;
  const name = String(exported?.fileCard?.name || `${title || t('recording.doc.title')}.md`);
  try {
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
  } catch { /* 下载不可用：导出记录仍留在页面上 */ }
}

async function runExport({ download = true } = {}) {
  const id = detail.id;
  if (!id || detail.busy) return null;
  detail.busy = 'export';
  detail.actionError = null;
  paintDetail();
  try {
    const body = await exportRecording(id);
    detail.exported = {
      markdownPath: String(body.markdownPath || ''),
      markdown: String(body.markdown || ''),
      suggestedPrompt: String(body.suggestedPrompt || ''),
      terms: Array.isArray(body.terms) ? body.terms : [],
      fileCard: body.fileCard && typeof body.fileCard === 'object' ? body.fileCard : null,
    };
    if (download) triggerDownload(detail.exported, String(detail.data?.title || ''));
  } catch (err) {
    detail.actionError = errInfo(err);
  } finally {
    detail.busy = '';
    paintDetail();
  }
  return detail.exported;
}

/** 「整理」：只调一次后端；失败只落 actionError，原文与当前视图不动；成功切到整理稿。 */
async function runSummarize() {
  const id = detail.id;
  if (!id || detail.busy) return;
  detail.busy = 'summarize';
  detail.actionError = null;
  paintDetail();
  try {
    const rec = await summarizeRecording(id);
    const sv = summaryView(rec, 'summary');
    if (rec) detail.data = rec;
    if (!sv.hasSummary) {
      detail.actionError = { code: 'SUMMARIZE_EMPTY', message: t('recording.summary.empty') };
    } else {
      detail.summaryMode = 'summary';
    }
  } catch (err) {
    detail.actionError = errInfo(err);
  } finally {
    detail.busy = '';
    paintDetail();
  }
}

async function runForward() {
  const id = detail.id;
  if (!id || detail.busy) return;
  let exported = detail.exported && detail.exported.markdown ? detail.exported : null;
  if (!exported) exported = await runExport({ download: false }).catch((err) => {
    // #5766：导出腿 404（录音已不存在）⇒ 幽灵行清理并退回列表，不再续跑转发。
    if (isGhostNotFound(err)) { dropGhostRow(id); if (typeof nav.pop === 'function') nav.pop(); paintList(); }
    throw err;
  });
  const d = detail.data || {};
  const bodyText = exported && exported.markdown
    ? exported.markdown
    : transcriptPlainText(d, detail.vpNames);
  // 文件卡需要 name + path（转发腿据此走 refType=file 文件卡）；durationLabel/speakers 供来源行。
  const fc = exported && exported.fileCard
    ? { ...exported.fileCard, name: String(exported.fileCard.name || ''), path: String(exported.markdownPath || ''), text: String(exported.markdown || '') }
    : null;
  const source = forwardSourceOf({ ...d, id }, bodyText, { fileCard: fc });
  if (!source) {
    detail.actionError = { code: 'EMPTY_TRANSCRIPT', message: t('recording.doc.forwardEmpty') };
    paintDetail();
    return;
  }
  try {
    const { openForwardPicker } = await import('../forwardPicker.js');
    await openForwardPicker({
      ...source,
      defaultPrompt: exported && exported.suggestedPrompt ? exported.suggestedPrompt : '',
      terms: exported && Array.isArray(exported.terms) ? exported.terms : [],
      fileCard: fc,
    });
  } catch (err) {
    detail.actionError = errInfo(err);
    paintDetail();
  }
}

async function runRetry() {
  const id = detail.id;
  if (!id || detail.busy) return;
  detail.busy = 'retry';
  detail.actionError = null;
  paintDetail();
  try {
    await retryRecording(id);
    await loadDetail(id);
  } catch (err) {
    // #5766：重试打到已不存在的录音 ⇒ 幽灵行清理 + 退回列表，不红字报死。
    if (isGhostNotFound(err)) {
      dropGhostRow(id);
      if (typeof nav.pop === 'function') nav.pop();
      paintList();
      return;
    }
    detail.actionError = errInfo(err);
  } finally {
    detail.busy = '';
    paintDetail();
  }
}

async function runCancel() {
  const id = detail.id;
  if (!id || detail.busy) return;
  detail.busy = 'cancel';
  detail.actionError = null;
  paintDetail();
  try {
    await cancelRecording(id);
    await loadDetail(id);
  } catch (err) {
    // #5766：取消打到已不存在的录音 ⇒ 同口径幽灵清理（非报错收场）。
    if (isGhostNotFound(err)) {
      dropGhostRow(id);
      if (typeof nav.pop === 'function') nav.pop();
      paintList();
      return;
    }
    detail.actionError = errInfo(err);
  } finally {
    detail.busy = '';
    paintDetail();
  }
}

async function runDelete() {
  const id = detail.id;
  if (!id || detail.busy) return;
  if (!detail.deleteArmed) {
    detail.deleteArmed = true;
    paintDetail();
    setTimeout(() => {
      if (!detail.deleteArmed) return;
      detail.deleteArmed = false;
      paintDetail();
    }, 4000);
    return;
  }
  detail.deleteArmed = false;
  detail.busy = 'delete';
  detail.actionError = null;
  paintDetail();
  try {
    await deleteRecording(id);
    detail.busy = '';
    detail.id = '';
    pendingId = '';
    destroyAudio();
    if (typeof nav.pop === 'function') nav.pop();
    await reloadList();
  } catch (err) {
    detail.busy = '';
    // #5794：删除打到幽灵行（后端已清行/记录已缺）⇒ 就地移除 + 退回列表，不红字报死。
    if (isGhostNotFound(err)) {
      dropGhostRow(id);
      if (typeof nav.pop === 'function') nav.pop();
      paintList();
      return;
    }
    detail.actionError = errInfo(err);
    if (err instanceof RecordingApiError) paintDetail();
  }
}

// ── 栈同步（navController.renderPages 汇合点）─────────────────────────────

/**
 * 手机层栈同步：列表 / 详情的首载与离页收口（navController.renderPages 调用）。
 * @param {string[]} stack 页面栈
 */
export function syncRecordingMobileFaces(stack) {
  const inList = Array.isArray(stack) && stack.includes(MOBILE_LIST_PAGE);
  const inDetail = Array.isArray(stack) && stack.includes(MOBILE_DETAIL_PAGE);
  if (inList) {
    wire();
    if (!list.loaded && !list.loading) void reloadList();
    if (!list.engine.loaded) void loadEngine();
  } else if (list.engineSheet) {
    list.engineSheet = null;
    paintListSheet();
  }
  if (inDetail) {
    wire();
    if (pendingId && detail.id !== pendingId) enterDetail(pendingId);
    else if (!detail.data && detail.id && !detail.loading) void loadDetail(detail.id);
    else { if (detail.id) paintDetail(); ensureAudio(); }
  } else if (detail.id || detail.sheet) {
    destroyAudio();
    detail.playing = false;
    if (detail.sheet) {
      detail.sheet = null;
      paintDetailSheet();
    }
  }
}

/** 供视觉闸断言：手机端列表页根元素（未建 = null）。 */
export function recordingMobileListEl() {
  return listHost ? listHost.body.querySelector('.rm-list') : null;
}

/** 供视觉闸断言：手机端详情页根元素（未建 = null）。 */
export function recordingMobileDetailEl() {
  return detailHost ? detailHost.body.querySelector('.rm-detail') : null;
}
