// recordingTranscriptTab.js — 录音面板批 2b：看板页签里的「录音文稿」页。
//
// 页签机制与 projectTab.js / askEditReview.js 同源（canvas.js 无渲染器注册表）：
// openTab(id, title, { type }) 只建一个空 pane + data-type 钩子，内容由本模块
// 经 getTabPane(id) 自己画；刷新/重启后 canvas.js 重建 pane 并派发
// `canvas-tab-restore`，本模块按 id 认领（否则恢复出来是空壳）。
//
// 页面内容：标题 + 状态读数（进行中显示进度与预计剩余）+ 说话人分块正文
// （说话人名 · 时间戳）+ 动作组（导出 / 交给智能体 / 重试 / 取消 / 删除）。
// 「交给智能体」复用统一转发弹窗（forwardPicker.js）——录音转写作为一条可转发
// 数据源，整理要求取导出腿给的 suggestedPrompt。

import { t } from '../i18n.js';
import { escapeHtml } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import { openTab, getTabPane, closeTab } from '../canvas.js';
import {
  getRecording, exportRecording, retryRecording, cancelRecording, deleteRecording,
  listVoiceprints, subscribeRecordingUpdates, RecordingApiError,
} from './recordingApi.js';
import {
  recordStatusView, recordMetaParts, progressView, transcriptBlocks, transcriptPlainText,
  forwardSourceOf, formatClock,
} from './recordingPanelCore.js';
import { errorView } from './recordingApiCore.js';

const TAB_PREFIX = 'recording:';
const PANE_ID = 'recording-doc';

/** 每份录音的页面状态：详情、导出结果、本地动作错误、进行中的动作。 */
/** @type {Map<string, {detail: any, loading: boolean, loadError: any, exported: any, busy: string, actionError: any}>} */
const pages = new Map();

function tabIdOf(recordingId) {
  return `${TAB_PREFIX}${recordingId}`;
}

function recordingIdOf(tabId) {
  const s = String(tabId || '');
  return s.startsWith(TAB_PREFIX) ? s.slice(TAB_PREFIX.length) : '';
}

/** 声纹 id → 声纹名（autoNamedBy 只给 id，界面显示人名；取一次全量缓存）。 */
let vpNames = {};
let vpNamesLoading = null;

/** @returns {Promise<Record<string, string>>} */
function ensureVpNames() {
  if (!vpNamesLoading) {
    vpNamesLoading = listVoiceprints()
      .then((body) => {
        /** @type {Record<string, string>} */
        const map = {};
        for (const vp of Array.isArray(body?.voiceprints) ? body.voiceprints : []) {
          const id = String(vp?.id || '');
          if (id) map[id] = String(vp?.name || '');
        }
        vpNames = map;
        return map;
      })
      .catch(() => {
        vpNamesLoading = null; // 网络抖动：下次打开再试
        return {};
      });
  }
  return vpNamesLoading;
}

function pageState(id) {
  let st = pages.get(id);
  if (!st) {
    st = { detail: null, loading: false, loadError: null, exported: null, busy: '', actionError: null };
    pages.set(id, st);
  }
  return st;
}

/** 状态读数 + 进度（进行中时）。 */
function statusLineHtml(summary) {
  const st = recordStatusView(summary);
  const pv = progressView(summary);
  const label = st.usedBackup
    ? `${t(st.statusKey)} · ${t('recording.list.backupBadge')}`
    : t(st.statusKey);
  const progress = pv.running
    ? `<div class="recording-doc-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pv.pct}">`
      + `<span class="recording-doc-progress-fill" style="width:${pv.pct}%"></span></div>`
      + `<span class="recording-doc-progress-text">${escapeHtml(
        pv.etaLabel
          ? t('recording.list.progressEta', { pct: String(pv.pct), eta: pv.etaLabel })
          : t('recording.list.progressOnly', { pct: String(pv.pct) }),
      )}</span>`
    : '';
  return `<div class="recording-doc-status recording-tone--${st.tone}">${escapeHtml(label)}</div>${progress}`;
}

/** 元信息行（时长 · 说话人 · 段数 · 引擎 · 转写于）。 */
function metaLineHtml(summary) {
  const m = recordMetaParts(summary);
  const parts = [];
  if (m.durationS) parts.push(formatClock(m.durationS));
  if (m.speakerCount) parts.push(t('recording.list.speakerCount', { n: String(m.speakerCount) }));
  if (m.segmentCount) parts.push(t('recording.list.segmentCount', { n: String(m.segmentCount) }));
  if (m.engineName) parts.push(m.usedBackup ? t('recording.list.engineBackup', { name: m.engineName }) : m.engineName);
  return parts.join(' · ');
}

/** 正文（说话人分块 + 时间戳）；无正文时按状态给出提示。 */
function bodyHtml(detail) {
  const summary = detail || {};
  const st = recordStatusView(summary);
  if (st.running) {
    return `<div class="recording-doc-note">${escapeHtml(t('recording.doc.runningNote'))}</div>`;
  }
  if (st.errorCode) {
    const notGranted = st.errorCode === 'SERVICE_NOT_GRANTED' || /45000030/.test(st.errorMessage);
    return `<div class="recording-doc-error" role="alert">`
      + `<div class="recording-doc-error-title">${escapeHtml(t('recording.doc.failedTitle'))}</div>`
      + `<div class="recording-doc-error-code">${escapeHtml(t('recording.list.errorLine', { code: st.errorCode }))}</div>`
      + `<div class="recording-doc-error-reason">${escapeHtml(st.errorMessage)}</div>`
      + `<div class="recording-doc-error-hint">${escapeHtml(
        notGranted ? t('recording.doc.errNotGrantedHint') : t('recording.doc.errGenericHint'),
      )}</div>`
      + `</div>`;
  }
  const blocks = transcriptBlocks(summary, vpNames);
  if (!blocks.length) {
    return `<div class="recording-doc-note">${escapeHtml(t('recording.doc.emptyNote'))}</div>`;
  }
  const head = summary.truncated
    ? `<div class="recording-doc-warn">${escapeHtml(t('recording.doc.truncatedWarn'))}</div>`
    : '';
  return head + blocks.map((b) => `<section class="recording-doc-block">`
    + `<header class="recording-doc-block-head">`
    + `<span class="recording-doc-speaker">${escapeHtml(b.name || b.speaker || t('recording.doc.unknownSpeaker'))}</span>`
    + `<span class="recording-doc-at">${escapeHtml(b.at)}</span>`
    + `</header>`
    + `<p class="recording-doc-text">${escapeHtml(b.text)}</p>`
    + `</section>`).join('');
}

/** 动作组（.ds-btn-row：并排文本钮的共享族，等距/玻璃壳/nowrap 全由族给）。 */
function actionsHtml(summary) {
  const st = recordStatusView(summary);
  const buttons = [];
  if (st.running) {
    buttons.push(`<button type="button" class="ds-btn-row__item" data-recording-act="cancel">${escapeHtml(t('recording.doc.cancelBtn'))}</button>`);
  } else {
    buttons.push(`<button type="button" class="ds-btn-row__item" data-recording-act="export">${escapeHtml(t('recording.doc.exportBtn'))}</button>`);
    buttons.push(`<button type="button" class="ds-btn-row__item ds-btn-row__item--primary" data-recording-act="forward">${escapeHtml(t('recording.doc.forwardBtn'))}</button>`);
    buttons.push(`<button type="button" class="ds-btn-row__item" data-recording-act="retry">${escapeHtml(t('recording.doc.retryBtn'))}</button>`);
    buttons.push(`<button type="button" class="ds-btn-row__item" data-recording-act="delete">${escapeHtml(t('recording.doc.deleteBtn'))}</button>`);
  }
  return `<div class="ds-btn-row recording-doc-actions" role="group" aria-label="${escapeHtml(t('recording.doc.actionsLabel'))}">${buttons.join('')}</div>`;
}

/** 面板整页 HTML。 */
function pageHtml(id) {
  const st = pageState(id);
  const detail = st.detail;
  const title = String(detail?.title || t('recording.doc.title'));
  const head = `<div class="recording-doc-head">`
    + `<div class="recording-doc-title-row">`
    + `<h2 class="recording-doc-title">${escapeHtml(title)}</h2>`
    + `${detail ? statusLineHtml(detail) : ''}`
    + `</div>`
    + `<div class="recording-doc-meta">${escapeHtml(detail ? metaLineHtml(detail) : '')}</div>`
    + `</div>`;
  if (st.loading && !detail) {
    return `<div class="recording-doc" id="${PANE_ID}">${head}<div class="recording-doc-note">${escapeHtml(t('recording.doc.loading'))}</div></div>`;
  }
  if (st.loadError && !detail) {
    return `<div class="recording-doc" id="${PANE_ID}">${head}`
      + `<div class="recording-doc-error" role="alert"><div class="recording-doc-error-title">${escapeHtml(t('recording.doc.loadFailedTitle'))}</div>`
      + `<div class="recording-doc-error-code">${escapeHtml(t('recording.list.errorLine', { code: String(st.loadError.code || '') }))}</div>`
      + `<div class="recording-doc-error-reason">${escapeHtml(String(st.loadError.message || ''))}</div></div></div>`;
  }
  const actionError = st.actionError
    ? `<div class="recording-doc-error" role="alert"><div class="recording-doc-error-code">${escapeHtml(
      t('recording.list.errorLine', { code: String(st.actionError.code || '') }),
    )}</div><div class="recording-doc-error-reason">${escapeHtml(String(st.actionError.message || ''))}</div></div>`
    : '';
  const exported = st.exported
    ? `<div class="recording-doc-exported">${escapeHtml(t('recording.doc.exportedLine', { path: String(st.exported.markdownPath || '') }))}</div>`
    : '';
  return `<div class="recording-doc cv-safe-pad" id="${PANE_ID}">`
    + head
    + actionsHtml(detail || {})
    + actionError + exported
    + `<div class="recording-doc-body">${bodyHtml(detail || {})}</div>`
    + `</div>`;
}

/** 把当前状态画进 pane（键为 pane 的 data-tab-id）。 */
function paint(id) {
  const tabId = tabIdOf(id);
  const pane = getTabPane(tabId);
  if (!pane || !pane.isConnected) return;
  const st = pageState(id);
  const title = String(st.detail?.title || t('recording.doc.title'));
  // 页签标题跟随录音标题（画布标签条 = 用户可见的身份）。
  if (title) {
    const label = document.querySelector(`.canvas-tab[data-tab-id="${tabId}"] .canvas-tab-label`);
    if (label && label.textContent !== title) label.textContent = title;
  }
  setHtmlTree(pane, pageHtml(id));
}

/** 读详情（打开 / 状态翻转后重取）。 */
async function loadDetail(id) {
  const st = pageState(id);
  st.loading = true;
  st.loadError = null;
  paint(id);
  try {
    // 传输层已经摊平信封：getRecording 回的就是 recording 本体（不是 {recording}）。
    const [detail] = await Promise.all([getRecording(id), ensureVpNames()]);
    st.detail = detail || null;
  } catch (err) {
    const e = /** @type {any} */ (err);
    st.loadError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
  } finally {
    st.loading = false;
    paint(id);
  }
}

/**
 * 打开（或切到）某份录音的文稿页签。
 * @param {string} id
 */
export function openRecordingTab(id) {
  const recId = String(id || '');
  if (!recId) return null;
  const tabId = tabIdOf(recId);
  const existing = pages.get(recId);
  const title = String(existing?.detail?.title || t('recording.doc.title'));
  const entry = openTab(tabId, title, { type: 'recording', closable: true });
  if (!entry) return null;
  paint(recId);
  if (!pageState(recId).detail) void loadDetail(recId);
  return entry;
}

/** 导出 markdown（POST export）：成功把路径与全文留在页面状态里（转发腿复用）。 */
async function runExport(id) {
  const st = pageState(id);
  st.busy = 'export';
  st.actionError = null;
  paint(id);
  try {
    const body = await exportRecording(id);
    st.exported = {
      markdownPath: String(body.markdownPath || ''),
      markdown: String(body.markdown || ''),
      suggestedPrompt: String(body.suggestedPrompt || ''),
    };
  } catch (err) {
    st.actionError = actionErrorOf(err);
  } finally {
    st.busy = '';
    paint(id);
  }
  return st.exported;
}

/** 「交给智能体」：先取导出件（含建议整理要求），再开统一转发弹窗。 */
async function runForward(id) {
  const st = pageState(id);
  const exported = st.exported || (await runExport(id));
  const detail = st.detail || {};
  const body = exported && exported.markdown
    ? exported.markdown
    : transcriptPlainText(detail, vpNames);
  const source = forwardSourceOf({ ...detail, id }, body);
  if (!source) {
    st.actionError = { code: 'EMPTY_TRANSCRIPT', message: t('recording.doc.forwardEmpty') };
    paint(id);
    return;
  }
  const { openForwardPicker } = await import('../forwardPicker.js');
  await openForwardPicker({
    ...source,
    defaultPrompt: exported && exported.suggestedPrompt ? exported.suggestedPrompt : '',
  });
}

/** 失败分态：错误对象原样带出 code 与原因（不吞成一句「失败了」）。 */
function actionErrorOf(err) {
  const e = /** @type {any} */ (err);
  if (err instanceof RecordingApiError || e?.code) {
    return { code: String(e.code || ''), message: String(e.detail || e.message || '') };
  }
  const view = errorView(err);
  return { code: String(view.code || ''), message: String(view.message || '') };
}

async function runRetry(id) {
  const st = pageState(id);
  st.busy = 'retry';
  st.actionError = null;
  paint(id);
  try {
    await retryRecording(id);
    await loadDetail(id);
    broadcastRecordingFrame({ id, status: 'queued' });
  } catch (err) {
    st.actionError = actionErrorOf(err);
  } finally {
    st.busy = '';
    paint(id);
  }
}

async function runCancel(id) {
  const st = pageState(id);
  st.busy = 'cancel';
  st.actionError = null;
  paint(id);
  try {
    await cancelRecording(id);
    await loadDetail(id);
  } catch (err) {
    st.actionError = actionErrorOf(err);
  } finally {
    st.busy = '';
    paint(id);
  }
}

/** 删除（两段式：第二击即确认位，与设置页既有两段式一致）。 */
const armedDelete = new Set();

async function runDelete(id) {
  if (!armedDelete.has(id)) {
    armedDelete.add(id);
    paint(id);
    const btn = /** @type {HTMLElement|null} */ (
      document.querySelector(`.canvas-tab-pane[data-tab-id="${tabIdOf(id)}"] [data-recording-act="delete"]`)
    );
    if (btn) btn.textContent = t('recording.doc.deleteConfirmBtn');
    setTimeout(() => {
      if (!armedDelete.delete(id)) return;
      paint(id);
    }, 4000);
    return;
  }
  armedDelete.delete(id);
  const st = pageState(id);
  st.busy = 'delete';
  paint(id);
  try {
    await deleteRecording(id);
    closeRecordingTab(id);
    void reloadAfterDelete();
  } catch (err) {
    st.actionError = actionErrorOf(err);
    st.busy = '';
    paint(id);
  }
}

/** 删除后让侧栏同步（动态 import 防循环：侧栏 → 文稿页是静态边）。 */
async function reloadAfterDelete() {
  try {
    const mod = await import('./recordingSidebar.js');
    if (typeof mod.reloadRecordingList === 'function') await mod.reloadRecordingList();
  } catch { /* 侧栏未挂载 = 无需同步 */ }
}

/** 关闭并清掉页面状态。 */
export function closeRecordingTab(id) {
  const recId = String(id || '');
  if (!recId) return;
  pages.delete(recId);
  armedDelete.delete(recId);
  closeTab(tabIdOf(recId));
}

/** 点击委托（整页一次挂载，动作钮/删除两段式都走它）。 */
function onPaneClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const act = target.closest('[data-recording-act]');
  if (!act) return;
  const pane = act.closest('.canvas-tab-pane[data-tab-id]');
  const tabId = pane ? pane.getAttribute('data-tab-id') : '';
  const id = recordingIdOf(tabId);
  if (!id) return;
  const kind = act.getAttribute('data-recording-act');
  if (kind === 'export') void runExport(id);
  else if (kind === 'forward') void runForward(id);
  else if (kind === 'retry') void runRetry(id);
  else if (kind === 'cancel') void runCancel(id);
  else if (kind === 'delete') void runDelete(id);
}

/** 文稿页消费侧栏同一份 WS 帧：进行中只更新读数，终态则重取详情。 */
export function broadcastRecordingFrame(summary) {
  const id = String(summary?.id || '');
  if (!id) return;
  const st = pages.get(id);
  if (!st) return;
  if (st.detail) {
    st.detail = { ...st.detail, ...summary, segments: st.detail.segments, speakerNames: st.detail.speakerNames };
  }
  const status = String(summary?.status || '');
  if (status === 'completed') {
    void loadDetail(id);
  } else {
    paint(id);
  }
}

// ── 启动挂载：委托 + WS 订阅 + 恢复腿（模块随侧栏一起 load，页面生命周期一次） ──
let wired = false;

function wireOnce() {
  if (wired) return;
  wired = true;
  document.addEventListener('click', onPaneClick);
  subscribeRecordingUpdates((frame) => {
    if (frame && frame.recording) broadcastRecordingFrame(frame.recording);
  });
  // 刷新/重启后 canvas.js 重建 pane ⇒ 按 id 认领并重画（否则恢复出来是空壳）。
  const adopt = (tabId) => {
    const id = recordingIdOf(tabId);
    if (!id) return;
    paint(id);
    if (!pageState(id).detail) void loadDetail(id);
  };
  window.addEventListener('canvas-tab-restore', (e) => {
    adopt((/** @type {any} */ (e)).detail?.id || '');
  });
  window.addEventListener('locale-changed', () => {
    for (const id of pages.keys()) paint(id);
  });
}

wireOnce();

/** 供视觉闸断言：当前打开的文稿页根元素（未打开 = null）。 */
export function recordingDocEl() {
  return document.getElementById(PANE_ID);
}
