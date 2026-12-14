// recordingSidebar.js — 录音面板批 2b：侧栏录音列表（电脑端）。
//
// 宿主机制照收藏面板（index.html 的 #panel-favorites + activityBar.js 的
// registerSidePanel/showSidePanel/initSidePanels）：本模块只负责把列表画进
// #panel-recordings，侧栏的显隐/激活态全归 activityBar 的注册表。
//
// 结构（两段，单例）：
//   · 头：panel-header / panel-title（与 #panel-favorites 同族）
//   · 体：#recording-panel-list（行 = 标题 + 状态读数 + 副行读数 + 进度条）
// 交互：点行 → 看板文稿页（recordingTranscriptTab.js）；「导入音频」→ 上传 +
// 建任务（批 1 的 POST /api/uploads/single + POST /api/recordings/import）；
// 「声纹」→ 声纹管理窗（recordingVoiceprints.js）。
//
// 进度实时更新：唯一数据源 = 批 1 的 WS 推送（subscribeRecordingUpdates，
// 事件 recordingUpdated）；每拍只重画变化的那一行，不做整表重取。

import { t } from '../i18n.js';
import { escapeHtml, statusIcon } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import {
  listRecordings, uploadRecordingAudio, importRecording, subscribeRecordingUpdates,
} from './recordingApi.js';
import {
  recordStatusView, recordMetaParts, engineShortName, formatClock, formatBytes, progressView,
} from './recordingPanelCore.js';
import { openRecordingTab, broadcastRecordingFrame } from './recordingTranscriptTab.js';
import { openVoiceprintDialog } from './recordingVoiceprints.js';

const PANEL_ID = 'panel-recordings';
const LIST_ID = 'recording-panel-list';

/** @type {{items: any[], loaded: boolean, loading: boolean, error: any, importing: boolean}} */
const state = {
  items: [],
  loaded: false,
  loading: false,
  error: null,
  importing: false,
};

let mounted = false;
/** @type {null | (() => void)} */
let unsubscribe = null;

/** 面板体宿主（未挂载 ⇒ null）。 */
function listHost() {
  return document.getElementById(LIST_ID);
}

/** 副行读数（时长 · 说话人 · 段数 · 引擎 · 体积），缺席项不出。 */
function metaLine(summary) {
  const m = recordMetaParts(summary);
  const parts = [];
  if (m.durationS) parts.push(formatClock(m.durationS));
  if (m.speakerCount) parts.push(t('recording.list.speakerCount', { n: String(m.speakerCount) }));
  if (m.segmentCount) parts.push(t('recording.list.segmentCount', { n: String(m.segmentCount) }));
  if (m.engineName) {
    // 窄栏：括注截在词中间比截掉更难看（裁定 2026-12-15），只留不截词的短名。
    const short = engineShortName(m.engineName);
    parts.push(m.usedBackup
      ? t('recording.list.engineBackup', { name: short })
      : short);
  }
  if (m.sizeBytes) parts.push(formatBytes(m.sizeBytes));
  return parts.join(' · ');
}

/** 行 HTML：一条录音 = 标题 + 状态读数 + 副行 + （进行中）进度条。 */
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
  const err = st.errorCode
    ? `<div class="recording-item-error">${escapeHtml(t('recording.list.errorLine', { code: st.errorCode }))}</div>`
    : '';
  return `<button type="button" class="recording-item recording-tone--${st.tone}" data-recording-open="${escapeHtml(id)}" title="${escapeHtml(title)}">`
    + `<span class="recording-item-main">`
    + `<span class="recording-item-title">${escapeHtml(title)}</span>`
    + `<span class="recording-item-status">${escapeHtml(statusText)}</span>`
    + `<span class="recording-item-meta">${escapeHtml(metaLine(summary))}</span>`
    + `${progress}${err}`
    + `</span>`
    + `<span class="recording-item-chev">${statusIcon('chevron-right', 14)}</span>`
    + `</button>`;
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
  const vpRow = `<button type="button" class="recording-item recording-item--utility" id="recording-vp-btn">`
    + `<span class="recording-item-main"><span class="recording-item-title">${escapeHtml(t('recording.list.voiceprintBtn'))}</span>`
    + `<span class="recording-item-meta">${escapeHtml(t('recording.list.voiceprintHint'))}</span></span>`
    + `<span class="recording-item-chev">${statusIcon('users', 14)}</span>`
    + `</button>`;
  if (!state.items.length) {
    setHtmlTree(host, `<div class="recording-list-note">${escapeHtml(t('recording.list.empty'))}</div>` + vpRow);
    return;
  }
  setHtmlTree(host, state.items.map(rowHtml).join('') + vpRow);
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
    paintToolbar();
  }
}

/** 工具栏（导入中 / 导入失败就地说明）。 */
function paintToolbar() {
  const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('recording-import-btn'));
  if (btn) {
    btn.disabled = state.importing;
    btn.textContent = state.importing ? t('recording.list.importing') : t('recording.list.importBtn');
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
  // 进行中 ⇒ 置顶（新任务出现在最上面，符合「刚倒进来的在最前」）。
  if (summary.status === 'running' || summary.status === 'queued' || summary.status === 'submitting') {
    const at = state.items.findIndex((r) => String(r?.id || '') === id);
    if (at > 0) {
      const [row] = state.items.splice(at, 1);
      state.items.unshift(row);
    }
  }
  paintList();
  // 文稿页同源消费（同一帧，不重复订阅）。
  broadcastRecordingFrame(summary);
}

/** 导入：选文件 → 上传（uploads/single）→ 建任务（recordings/import）。 */
async function pickAndImport() {
  if (state.importing) return;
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
  paintToolbar();
  try {
    const up = await uploadRecordingAudio(file, { name: file.name, mimeType: file.type || undefined });
    // 契约（批 1）：导入腿认 `path` = 上传腿回来的 resourceKey（uploads 的
    // recordings 作用域里的裸文件名；后端按 takeWhile('/') 取段校验归属）。
    await importRecording({
      path: up.resourceKey,
      title: file.name.replace(/\.[^.]+$/, ''),
    });
    await reloadRecordingList();
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.error = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    paintList();
  } finally {
    state.importing = false;
    paintToolbar();
  }
}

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
      `<div class="panel-header"><span class="panel-title">${escapeHtml(t('recording.list.title'))}</span>`
      + `<button type="button" class="recording-panel-btn" id="recording-import-btn">${escapeHtml(t('recording.list.importBtn'))}</button>`
      + `</div>`
      + `<div class="recording-panel-body" id="${LIST_ID}"></div>`,
    );
    panel.addEventListener('click', onPanelClick);
    unsubscribe = subscribeRecordingUpdates((frame) => {
      if (frame && frame.recording) applyFrame(frame.recording);
    });
    window.addEventListener('locale-changed', () => {
      paintToolbar();
      paintList();
    });
  }
  if (!state.loaded) void reloadRecordingList();
}

/** 委托点击：行 → 文稿页；导入 / 声纹 / 显式刷新。 */
function onPanelClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const row = target.closest('[data-recording-open]');
  if (row) {
    openRecordingTab(row.getAttribute('data-recording-open') || '');
    return;
  }
  if (target.closest('#recording-import-btn')) {
    void pickAndImport();
    return;
  }
  if (target.closest('#recording-vp-btn')) {
    openVoiceprintDialog({ recordings: state.items });
  }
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
