// recordingVoiceprints.js — 录音面板批 2b：声纹管理窗（列出 / 改名 / 删除 / 登记）。
//
// 形态 = 弹窗族（.ds-overlay 透明承接 + 实底卡 .recording-vp-dialog；与设置 /
// 自我资料卡 / cfg-modal 同配方）：桌面卡体实底 var(--ds-surface) + 标题条 T1
// （.cfg-modal-title）+ 居中标题胶囊 + 左上 .ui-close-btn；手机层同 DOM 收编
// （mobileSheetBack 注入左上返回钮，标题由共享胶囊承载）。
//
// 数据面全归批 1 后端（契约冻结）：
//   GET    /api/voiceprints                       列表 + 阈值/最小语音时长读数
//   PATCH  /api/voiceprints/:vid                  改名
//   DELETE /api/voiceprints/:vid                  删除
//   POST   /api/recordings/:id/speakers/:label/register-voiceprint   登记
// 登记只对「已完成且有该说话人声纹向量」的录音开放（后端 VOICEPRINT_UNAVAILABLE
// 会原样带出 code 与原因，界面照搬不吞）。

import { t } from '../i18n.js';
import { escapeHtml, statusIcon } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import {
  listVoiceprints, renameVoiceprint, deleteVoiceprint, registerVoiceprint, getRecording,
  updateRecordingSettings,
} from './recordingApi.js';
import {
  voiceprintRowView, voiceprintCandidates, speakerLabelsOf, formatClock,
} from './recordingPanelCore.js';
import { createStandSelect } from '../components/standSelect.js';
import { isMobileLayer, mobileSheetBack } from '../mobile/popSheet.js';

const OVERLAY_ID = 'recording-vp-overlay';

/** @type {{items: any[], threshold: number, minSpeechS: number, loading: boolean, error: any, busy: string, renameId: string, deleteArmed: string, pickRecording: string, pickSpeaker: string, formName: string, actionError: any, recordings: any[]}} */
const state = {
  items: [],
  threshold: 0,
  minSpeechS: 0,
  loading: false,
  error: null,
  busy: '',
  renameId: '',
  deleteArmed: '',
  pickRecording: '',
  pickSpeaker: '',
  formName: '',
  actionError: null,
  /** @type {any[]} 侧栏列表快照（登记时的录音候选） */
  recordings: [],
};

function overlayEl() {
  return document.getElementById(OVERLAY_ID);
}

function errLine(err) {
  const e = /** @type {any} */ (err);
  const code = String(e?.code || '');
  const detail = String(e?.detail || e?.message || '');
  return `<div class="recording-vp-error" role="alert">${escapeHtml(t('recording.list.errorLine', { code }))}`
    + `<span class="recording-vp-error-detail">${escapeHtml(detail)}</span></div>`;
}

/** 一行声纹：名字（或改名输入框）+ 模型/容量读数 + 动作（改名/删除）。 */
function rowHtml(vp) {
  const v = voiceprintRowView(vp);
  const renaming = state.renameId === v.id;
  const nameCell = renaming
    ? `<input class="recording-vp-input nf-field" id="recording-vp-rename" type="text" value="${escapeHtml(v.name)}" autocomplete="off" spellcheck="false">`
    : `<span class="recording-vp-name">${escapeHtml(v.name)}</span>`;
  const metaParts = [];
  if (v.model) metaParts.push(v.model);
  if (v.speechS) metaParts.push(t('recording.voiceprint.speechLabel', { time: formatClock(v.speechS) }));
  if (v.sourceTitle) metaParts.push(t('recording.voiceprint.sourceLabel', { title: v.sourceTitle }));
  const actions = renaming
    ? `<button type="button" class="ds-btn-row__item ds-btn-row__item--primary" data-vp-act="rename-save" data-vp-id="${escapeHtml(v.id)}">${escapeHtml(t('recording.voiceprint.saveBtn'))}</button>`
      + `<button type="button" class="ds-btn-row__item" data-vp-act="rename-cancel">${escapeHtml(t('recording.voiceprint.cancelBtn'))}</button>`
    : `<button type="button" class="ds-btn-row__item" data-vp-act="rename" data-vp-id="${escapeHtml(v.id)}">${escapeHtml(t('recording.voiceprint.renameBtn'))}</button>`
      + `<button type="button" class="ds-btn-row__item" data-vp-act="delete" data-vp-id="${escapeHtml(v.id)}">${escapeHtml(
        state.deleteArmed === v.id ? t('recording.voiceprint.deleteConfirmBtn') : t('recording.voiceprint.deleteBtn'),
      )}</button>`;
  return `<div class="recording-vp-row" data-vp-row="${escapeHtml(v.id)}">`
    + `<div class="recording-vp-main">${nameCell}`
    + `<span class="recording-vp-meta">${escapeHtml(metaParts.join(' · '))}</span></div>`
    + `<div class="ds-btn-row recording-vp-actions" role="group" aria-label="${escapeHtml(t('recording.voiceprint.rowActions'))}">${actions}</div>`
    + `</div>`;
}

/** 登记区：录音 → 说话人 → 名字。候选只含「已完成且有声纹」的录音。 */
function registerHtml() {
  const candidates = voiceprintCandidates(state.recordings);
  if (!candidates.length) {
    return `<div class="recording-vp-note">${escapeHtml(t('recording.voiceprint.registerEmpty'))}</div>`;
  }
  const current = candidates.find((c) => c.id === state.pickRecording) || candidates[0];
  return `<div class="recording-vp-register">`
    + `<div class="recording-vp-register-title">${escapeHtml(t('recording.voiceprint.registerTitle'))}</div>`
    + `<div class="recording-vp-register-fields">`
    + `<label class="recording-vp-field"><span>${escapeHtml(t('recording.voiceprint.recordingLabel'))}</span>`
    + `<span class="recording-vp-select-host" id="recording-vp-rec-host"></span></label>`
    + `<label class="recording-vp-field"><span>${escapeHtml(t('recording.voiceprint.speakerLabel'))}</span>`
    + `<span class="recording-vp-select-host" id="recording-vp-speaker-host"></span></label>`
    + `<label class="recording-vp-field"><span>${escapeHtml(t('recording.voiceprint.nameLabel'))}</span>`
    + `<input class="recording-vp-input nf-field" id="recording-vp-name" type="text" value="${escapeHtml(state.formName)}" placeholder="${escapeHtml(t('recording.voiceprint.namePlaceholder'))}" autocomplete="off" spellcheck="false"></label>`
    + `</div>`
    + `<div class="recording-vp-note">${escapeHtml(t('recording.voiceprint.registerHint', { min: formatClock(state.minSpeechS) }))}</div>`
    + `<div class="ds-btn-row recording-vp-register-actions">`
    + `<button type="button" class="ds-btn-row__item ds-btn-row__item--primary" id="recording-vp-register-btn">${escapeHtml(
      state.busy === 'register' ? t('recording.voiceprint.registering') : t('recording.voiceprint.registerBtn'),
    )}</button>`
    + `</div>`
    + `</div>`;
}

/** 整窗 HTML。 */
function dialogHtml() {
  const thresholdValue = state.threshold ? String(Math.round(state.threshold * 100) / 100) : '';
  const list = state.loading && !state.items.length
    ? `<div class="recording-vp-note">${escapeHtml(t('recording.list.loading'))}</div>`
    : state.items.length
      ? state.items.map(rowHtml).join('')
      : `<div class="recording-vp-note">${escapeHtml(t('recording.voiceprint.empty'))}</div>`;
  const closeBtn = isMobileLayer()
    ? ''
    : `<button type="button" class="recording-vp-close ui-close-btn nf-glass" data-vp-act="close" aria-label="${escapeHtml(t('recording.voiceprint.close'))}">${statusIcon('x', 16)}</button>`;
  return `<div class="recording-vp-dialog ds-layer" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('recording.voiceprint.title'))}">`
    + `<div class="cfg-modal-title recording-vp-head">${closeBtn}`
    + `<span class="recording-vp-title nf-glass">${escapeHtml(t('recording.voiceprint.title'))}</span>`
    + `</div>`
    + `<div class="recording-vp-body">`
    + `<div class="recording-vp-threshold-row">`
    + `<label class="recording-vp-threshold-label" for="recording-vp-threshold-input">${escapeHtml(t('recording.voiceprint.thresholdLabel'))}</label>`
    + `<input class="nf-field recording-vp-threshold-input" id="recording-vp-threshold-input" type="number" min="0.3" max="0.95" step="0.05" inputmode="decimal" value="${escapeHtml(thresholdValue)}" aria-label="${escapeHtml(t('recording.voiceprint.thresholdLabel'))}">`
    + `<div class="ds-btn-row recording-vp-threshold-actions">`
    + `<button type="button" class="ds-btn-row__item" data-vp-act="threshold-save">${escapeHtml(t('recording.voiceprint.thresholdSave'))}</button>`
    + `</div>`
    + `</div>`
    + (state.error ? errLine(state.error) : '')
    + `<div class="recording-vp-list">${list}</div>`
    + (state.actionError ? errLine(state.actionError) : '')
    + registerHtml()
    + `</div>`
    + `</div>`;
}

function paint() {
  const ov = overlayEl();
  if (!ov) return;
  setHtmlTree(ov, dialogHtml());
  // 手机层：注入左上返回钮 + 共享标题胶囊（桌面不注入，零 DOM 变化）。
  mobileSheetBack(ov, closeDialog);
  mountSelects();
}

/**
 * 把「录音 / 说话人」两个共享选择器挂进宿主（S5：原生 <select> 一律走
 * createStandSelect）。换录音 ⇒ 说话人候选随之换（级联），名字框内容保留。
 */
function mountSelects() {
  const candidates = voiceprintCandidates(state.recordings);
  if (!candidates.length) return;
  const current = candidates.find((c) => c.id === state.pickRecording) || candidates[0];
  if (!state.pickRecording) state.pickRecording = current.id;
  const recHost = document.getElementById('recording-vp-rec-host');
  if (recHost) {
    setHtmlTree(recHost, '');
    const picker = createStandSelect({
      options: candidates.map((c) => ({ value: c.id, label: c.title || c.id })),
      value: current.id,
      fullWidth: true,
      className: 'recording-vp-select',
      ariaLabel: t('recording.voiceprint.recordingLabel'),
      onChange: (val) => {
        state.pickRecording = String(val || '');
        state.pickSpeaker = '';
        paint();
      },
    });
    recHost.appendChild(picker.el);
  }
  const spkHost = document.getElementById('recording-vp-speaker-host');
  if (spkHost) {
    setHtmlTree(spkHost, '');
    const speaker = current.speakers.includes(state.pickSpeaker) ? state.pickSpeaker : current.speakers[0];
    state.pickSpeaker = speaker;
    const picker = createStandSelect({
      options: current.speakers.map((sp) => ({ value: sp, label: sp })),
      value: speaker,
      fullWidth: true,
      className: 'recording-vp-select',
      ariaLabel: t('recording.voiceprint.speakerLabel'),
      onChange: (val) => { state.pickSpeaker = String(val || ''); },
    });
    spkHost.appendChild(picker.el);
  }
}

/** 读一次声纹库。 */
async function reload() {
  state.loading = true;
  state.error = null;
  paint();
  try {
    const body = await listVoiceprints();
    state.items = Array.isArray(body.voiceprints) ? body.voiceprints : [];
    state.threshold = Number(body.threshold) || 0;
    state.minSpeechS = Number(body.minSpeechS) || 0;
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.error = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
  } finally {
    state.loading = false;
    paint();
  }
}

/** 登记用的录音候选：补全每个候选的说话人（列表投影没有 segments ⇒ 逐个取详情）。 */
async function ensureCandidates(seed) {
  state.recordings = Array.isArray(seed) ? seed.slice() : [];
  // 列表摘要不带 segments/speakerProfiles ⇒ 必须按录音本体重取。注意 voiceprintCandidates
  // 会把「还没说话人」的项滤掉，所以待补清单要从摘要原表来（用它会把待补项全滤空）。
  const pending = state.recordings
    .filter((r) => r && String(r.status || '') === 'completed' && !speakerLabelsOf(r).length)
    .map((r) => ({ id: String(r.id || '') }))
    .filter((c) => c.id);
  for (const c of pending.slice(0, 20)) {
    try {
      const detail = await getRecording(c.id);
      if (detail) {
        const idx = state.recordings.findIndex((r) => r.id === c.id);
        if (idx >= 0) state.recordings[idx] = { ...state.recordings[idx], ...detail };
      }
    } catch { /* 单份取不到不阻断整窗 */ }
  }
}

function closeDialog() {
  const ov = overlayEl();
  if (!ov) return;
  ov.classList.remove('is-open');
  ov.remove();
  document.removeEventListener('keydown', onKey);
}

function onKey(ev) {
  if (ev.key === 'Escape') closeDialog();
}

/**
 * 打开声纹管理窗。
 * @param {{recordings?: any[]}} [opts]
 */
export function openVoiceprintDialog(opts = {}) {
  const existing = overlayEl();
  if (existing) {
    existing.classList.add('is-open');
    return;
  }
  state.renameId = '';
  state.deleteArmed = '';
  state.actionError = null;
  state.pickRecording = '';
  state.pickSpeaker = '';
  state.formName = '';
  const ov = document.createElement('div');
  ov.id = OVERLAY_ID;
  ov.className = 'ds-overlay recording-vp-overlay is-open';
  ov.addEventListener('click', (ev) => {
    if (ev.target === ov) closeDialog();
  });
  document.body.appendChild(ov);
  document.addEventListener('keydown', onKey);
  paint();
  void (async () => {
    await ensureCandidates(opts.recordings || []);
    await reload();
  })();
}

/** 委托：改名/删除/关闭/登记（一次挂载覆盖整窗所有动作）。 */
async function onDialogClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const act = target.closest('[data-vp-act]');
  if (!act) {
    if (target.closest('#recording-vp-register-btn')) void runRegister();
    return;
  }
  const kind = act.getAttribute('data-vp-act');
  const id = act.getAttribute('data-vp-id') || '';
  if (kind === 'close') {
    closeDialog();
    return;
  }
  if (kind === 'threshold-save') {
    void saveThreshold();
    return;
  }
  if (kind === 'rename') {
    state.renameId = id;
    state.actionError = null;
    paint();
    const input = /** @type {HTMLInputElement|null} */ (document.getElementById('recording-vp-rename'));
    input?.focus();
    input?.select();
    return;
  }
  if (kind === 'rename-cancel') {
    state.renameId = '';
    paint();
    return;
  }
  if (kind === 'rename-save') {
    const input = /** @type {HTMLInputElement|null} */ (document.getElementById('recording-vp-rename'));
    const name = input ? input.value.trim() : '';
    if (!name) {
      state.actionError = { code: 'NAME_REQUIRED', message: t('recording.voiceprint.nameRequired') };
      paint();
      return;
    }
    state.busy = 'rename';
    paint();
    try {
      await renameVoiceprint(id, name);
      state.renameId = '';
      state.actionError = null;
    } catch (err) {
      const e = /** @type {any} */ (err);
      state.actionError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    } finally {
      state.busy = '';
      await reload();
    }
    return;
  }
  if (kind === 'delete') {
    if (state.deleteArmed !== id) {
      state.deleteArmed = id;
      paint();
      setTimeout(() => {
        if (state.deleteArmed !== id) return;
        state.deleteArmed = '';
        paint();
      }, 4000);
      return;
    }
    state.deleteArmed = '';
    state.busy = 'delete';
    paint();
    try {
      await deleteVoiceprint(id);
      state.actionError = null;
    } catch (err) {
      const e = /** @type {any} */ (err);
      state.actionError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
    } finally {
      state.busy = '';
      await reload();
    }
  }
}

/** 认人阈值可调（设计稿 327 行）：PUT /api/recording-settings 的 voiceprintThreshold。 */
async function saveThreshold() {
  const input = /** @type {HTMLInputElement|null} */ (document.getElementById('recording-vp-threshold-input'));
  const raw = input ? Number(String(input.value || '').trim()) : NaN;
  if (!Number.isFinite(raw) || raw < 0.3 || raw > 0.95) {
    state.actionError = { code: 'INVALID_THRESHOLD', message: t('recording.voiceprint.thresholdInvalid') };
    paint();
    return;
  }
  if (state.busy) return;
  state.busy = 'threshold';
  state.actionError = null;
  paint();
  try {
    await updateRecordingSettings({ voiceprintThreshold: Math.round(raw * 100) / 100 });
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.actionError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
  } finally {
    state.busy = '';
    await reload();
  }
}

/** 登记：录音 + 说话人 + 名字 ⇒ POST register-voiceprint。 */
async function runRegister() {
  const nameInput = /** @type {HTMLInputElement|null} */ (document.getElementById('recording-vp-name'));
  const recId = state.pickRecording;
  const label = state.pickSpeaker;
  const name = nameInput ? nameInput.value.trim() : '';
  state.pickRecording = recId;
  state.pickSpeaker = label;
  state.formName = name;
  if (!recId || !label) return;
  if (!name) {
    state.actionError = { code: 'NAME_REQUIRED', message: t('recording.voiceprint.nameRequired') };
    paint();
    return;
  }
  state.busy = 'register';
  paint();
  try {
    const res = await registerVoiceprint(recId, label, name);
    state.actionError = res.warning
      ? { code: 'PARTIAL', message: String(res.warning) }
      : null;
    state.formName = '';
  } catch (err) {
    const e = /** @type {any} */ (err);
    state.actionError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
  } finally {
    state.busy = '';
    await reload();
  }
}

// 委托挂载（window 级，闭包内状态单源；模块随侧栏 load 一次）。
window.addEventListener('click', (ev) => {
  const ov = overlayEl();
  if (!ov || !(ev.target instanceof Element) || !ov.contains(ev.target)) return;
  void onDialogClick(ev);
}, true);

/** 供视觉闸断言：声纹窗根元素。 */
export function voiceprintDialogEl() {
  return overlayEl();
}
