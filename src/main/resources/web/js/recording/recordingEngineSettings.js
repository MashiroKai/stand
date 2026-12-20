// recordingEngineSettings.js — 设置页「录音转写引擎」节（第二批节点 2a）。
//
// 位置：`renderSettings()` 的「通用」卡里，紧跟现有「语音输入（听写）」行之后
// （设计稿 §5「转写引擎怎么配」第一条；听写与录音转写各配各的，互不影响）。
// 电脑端与手机端共用这一份实现：手机层的设置页读同一份 renderSettings()，
// 本节的折叠体经 js/mobile/settingsSub.js 注册为下一层级全屏页
// （id = settings-recording-engines，bodyId = recording-section-body）。
//
// 结构单源：行/卡/chevron 走 js/settingsRows.js（setNavRow / setRow），
// 协议类型与用途 = 标准单选胶囊（js/uiKit.js createUiSegmentedBar），
// 成组动作钮走 .ds-btn-row（按钮族标准），落 DOM 走 js/dom.js setHtmlTree
// （组件契约 R5 合规写法）。本模块**不自造**第二套行壳 / 切换条 / 按钮族。
//
// 面前缀：本节的面 = `recording`（css/recordingEngines.css 的主导类前缀）。
// 本模块在 `js/recording/` 下，故 `#recording-…` 是**同面**直查（组件契约 R2 放行）。
//
// 失败面（设计稿 §6，逐条落到这里）：
//   · 凭据缺失 → 该引擎不可选为默认/备用并说明怎么配（engineCredentialGap）；
//   · 火山 45000030 → 「去控制台开通服务，不用重填 Key」（isServiceNotGranted）；
//   · 连通测试不通 → 提示机器没开机/服务没起，并允许改用其它引擎；
//   · 选云引擎 → 就地上屏「录音会上传到某厂商」。
//
// 导出面：
//   renderRecordingEngineSection()  —— 该节的 HTML 串（塞进「通用」卡的 setGroup 里）
//   initRecordingEngineSection(root) —— 重渲后重绑 + 读一次服务端配置
//   recordingEngineSnapshot()       —— 只读读数（引擎列表 + 默认/备用槽位）

import { t, getLocale } from '../i18n.js';
import { escapeHtml, statusIcon } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import { setNavRow } from '../settingsRows.js';
import { createUiSegmentedBar } from '../uiKit.js';
import { copyToClipboard } from '../clipboard.js';
import { localMossDeployPrompt } from './recordingMossPrompt.js';
import {
  RECORDING_PROTOCOLS,
  buildEnginePatch,
  capabilityRows,
  engineCapabilities,
  engineCredentialGap,
  engineRoleOf,
  engineRowStatus,
  errorView,
  formatLatencyLabel,
  mergeCapabilities,
  protocolMeta,
  roleLabelKey,
  validateEngineForm,
} from './recordingApiCore.js';
import {
  createRecordingEngine,
  deleteRecordingEngine,
  listRecordingEngines,
  setEngineRoles,
  testRecordingEngine,
  updateRecordingEngine,
} from './recordingApi.js';

const BODY_ID = 'recording-section-body';
const LIST_ID = 'recording-list';
const EDITOR_ID = 'recording-editor';

/**
 * 本节模块状态（跨设置页重渲保留；不落盘——权威是 `GET /api/recording-engines`）。
 * @type {{
 *   expanded: boolean,
 *   loading: boolean,
 *   loadError: null|{code: string, message: string},
 *   engines: Array<Record<string, any>>,
 *   defaultEngineId: string|null,
 *   backupEngineId: string|null,
 *   editingId: string|null,
 *   draft: null|Record<string, any>,
 *   tests: Map<string, {ok: boolean, capabilities: Record<string, boolean>, latencyMs: number, detail?: string, capabilitySource?: string, error?: {code: string, message: string, status: number}}>,
 *   busy: boolean,
 *   deleteArmed: boolean,
 * }}
 */
const state = {
  expanded: false,
  loading: false,
  loadError: null,
  engines: [],
  defaultEngineId: null,
  backupEngineId: null,
  editingId: null,
  draft: null,
  tests: new Map(),
  busy: false,
  deleteArmed: false,
};

/**
 * 该节的 HTML（放进「通用」卡的 setGroup 里）。
 * @returns {string}
 */
export function renderRecordingEngineSection() {
  return `<div class="set-group" id="recording-section" role="group">
  ${setNavRow({
    icon: statusIcon('audio-lines', 16),
    title: t('recording.engine.title'),
    id: 'recording-advance-toggle',
    expand: true,
    expanded: state.expanded,
    controls: BODY_ID,
    value: escapeHtml(sectionValueText()),
    valueTitle: sectionValueText(),
    valueId: 'recording-section-status',
  })}
  <div class="set-collapse-body" id="${BODY_ID}" ${state.expanded ? '' : 'hidden'}>
    <div class="set-row-hint">${escapeHtml(t('recording.engine.listHint'))}</div>
    <div id="${LIST_ID}"></div>
    <div id="${EDITOR_ID}" hidden></div>
  </div>
</div>`;
}

/**
 * 折叠行右侧那一格读数（只放一个：默认引擎名，或未配置）。
 * @returns {string}
 */
function sectionValueText() {
  if (state.loadError) return t('recording.engine.summaryError');
  if (state.loading && !state.engines.length) return t('recording.engine.summaryLoading');
  const def = state.engines.find((e) => e.id === state.defaultEngineId);
  if (def) return t('recording.engine.summaryDefault', { name: String(def.name || '') });
  if (state.engines.length) return t('recording.engine.summaryNoDefault', { n: state.engines.length });
  return t('recording.engine.summaryNone');
}

/**
 * 重渲后重绑。`root` = `#settings-content`（renderSettings 每次重建整页）。
 * @param {ParentNode|null|undefined} root
 */
export function initRecordingEngineSection(root) {
  const host = root || document;
  const toggle = /** @type {HTMLElement|null} */ (host.querySelector('#recording-advance-toggle'));
  const body = /** @type {HTMLElement|null} */ (host.querySelector(`#${BODY_ID}`));
  if (!toggle || !body) return;

  toggle.addEventListener('click', () => {
    state.expanded = !state.expanded;
    body.hidden = !state.expanded;
    toggle.setAttribute('aria-expanded', String(state.expanded));
  });

  // 节点每次重渲都是新的 ⇒ 每次挂一份委托（新节点上不会有旧监听）。
  body.addEventListener('click', onBodyClick);
  body.addEventListener('input', onBodyInput);
  body.addEventListener('change', onBodyInput);

  paintList();
  paintEditor();
  // 每次重渲都读一次配置：引擎可能被另一台设备改过（配置在服务端）。
  void reload();
}

/**
 * 委托点击（一次挂载覆盖列表与编辑面所有动作钮）。
 * @param {Event} ev
 */
function onBodyClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const editBtn = target.closest('[data-recording-edit]');
  if (editBtn) {
    openEditor(editBtn.getAttribute('data-recording-edit') || '');
    return;
  }
  if (target.closest('[data-recording-add]')) {
    openEditor('new');
    return;
  }
  if (target.closest('#recording-test')) {
    void runTest();
    return;
  }
  if (target.closest('#recording-moss-copy')) {
    void copyMossPrompt();
    return;
  }
  if (target.closest('#recording-save')) {
    void runSave();
    return;
  }
  if (target.closest('#recording-delete')) {
    void runDelete();
    return;
  }
  if (target.closest('#recording-cancel')) {
    closeEditor();
  }
}

/**
 * 委托输入：草稿随输入实时落模块状态 ⇒ 设置页因 WS echo 重渲时不丢用户已敲的内容。
 * @param {Event} ev
 */
function onBodyInput(ev) {
  if (!state.draft) return;
  const field = ev.target instanceof HTMLInputElement ? ev.target : null;
  if (!field || !field.id) return;
  if (field.id === 'recording-name') state.draft.name = field.value;
  else if (field.id === 'recording-endpoint') state.draft.endpoint = field.value;
  else if (field.id === 'recording-model') state.draft.model = field.value;
  else if (field.id === 'recording-apikey') state.draft.apiKey = field.value;
  else if (field.id === 'recording-appid') state.draft.appId = field.value;
  else if (field.id === 'recording-token') state.draft.accessToken = field.value;
}

// ── 取数与列表 ──────────────────────────────────────────────────────────────

/** 读一次引擎配置并重画。 */
async function reload() {
  state.loading = true;
  paintList();
  try {
    const cfg = await listRecordingEngines();
    state.engines = cfg.engines;
    state.defaultEngineId = cfg.defaultEngineId;
    state.backupEngineId = cfg.backupEngineId;
    state.loadError = null;
  } catch (err) {
    const view = errorView(err);
    state.loadError = { code: view.code, message: view.message };
  } finally {
    state.loading = false;
    paintList();
    paintNavValue();
  }
}

/** 折叠行的副值单点刷新（只改一个字节点，不重画整节）。 */
function paintNavValue() {
  const el = document.getElementById('recording-section-status');
  if (!el) return;
  const text = sectionValueText();
  el.textContent = text;
  el.setAttribute('title', text);
}

/** 列表区重画（引擎行 + 添加引擎行）。 */
function paintList() {
  const host = document.getElementById(LIST_ID);
  if (!host) return;
  if (state.loadError) {
    const view = errorView({ code: state.loadError.code, message: state.loadError.message });
    setHtmlTree(host, `<div class="set-row-hint recording-warn">${escapeHtml(errorLineText(view))}</div>`
      + addRowHtml());
    return;
  }
  if (state.loading && !state.engines.length) {
    setHtmlTree(host, `<div class="set-row-hint">${escapeHtml(t('recording.engine.summaryLoading'))}</div>`);
    return;
  }
  if (!state.engines.length) {
    setHtmlTree(host, `<div class="set-row-hint">${escapeHtml(t('recording.engine.empty'))}</div>`
      + addRowHtml());
    return;
  }
  setHtmlTree(host, state.engines.map(engineRowHtml).join('') + addRowHtml());
}

/**
 * 一条引擎行（可点进编辑）。
 * @param {Record<string, any>} engine
 * @returns {string}
 */
function engineRowHtml(engine) {
  const id = String(engine.id || '');
  const role = engineRoleOf(state, id);
  const status = engineRowStatus(engine, state.tests.get(id));
  const statusText = status.params ? t(status.key, status.params) : t(status.key);
  const value = role === 'none' ? statusText : `${t(roleLabelKey(role))} · ${statusText}`;
  const icon = protocolMeta(engine.protocol).cloud
    ? statusIcon('cloud', 16)
    : statusIcon('server', 16);
  return setNavRow({
    icon,
    title: escapeHtml(String(engine.name || id)),
    id: `recording-row-${id}`,
    value: `<span class="recording-status recording-status--${status.tone}">${escapeHtml(value)}</span>`,
    valueTitle: `${String(engine.name || '')} · ${value}`,
    attrs: `data-recording-edit="${escapeHtml(id)}"`,
  });
}

/** 「添加引擎」行（同一行形态，图标位是加号）。 */
function addRowHtml() {
  return setNavRow({
    icon: statusIcon('plus', 16),
    title: t('recording.engine.add'),
    id: 'recording-add-row',
    attrs: 'data-recording-add="1"',
  });
}

// ── 编辑面 ──────────────────────────────────────────────────────────────────

/**
 * 打开编辑面（id='new' 为新建）。
 * @param {string} id
 */
function openEditor(id) {
  const engine = id === 'new' ? null : state.engines.find((e) => String(e.id) === id) || null;
  if (id !== 'new' && !engine) return;
  state.editingId = id;
  state.deleteArmed = false;
  state.draft = engine
    ? {
      id: String(engine.id || ''),
      name: String(engine.name || ''),
      protocol: protocolMeta(engine.protocol).value,
      endpoint: String(engine.endpoint || ''),
      model: String(engine.model || ''),
      apiKey: '',
      apiKeySaved: engine.hasKey === true,
      accessToken: '',
      tokenSaved: engine.hasToken === true,
      appId: String(engine.appId || ''),
      role: engineRoleOf(state, String(engine.id || '')),
    }
    : {
      id: '',
      name: '',
      protocol: 'openai',
      endpoint: '',
      model: '',
      apiKey: '',
      apiKeySaved: false,
      accessToken: '',
      tokenSaved: false,
      appId: '',
      role: 'none',
    };
  paintList();
  paintEditor();
}

/** 回到列表。 */
function closeEditor() {
  state.editingId = null;
  state.draft = null;
  state.deleteArmed = false;
  paintEditor();
  paintList();
}

/** 编辑面重画（隐藏时清空内容）；协议/用途胶囊在重画后挂载。 */
function paintEditor() {
  const host = document.getElementById(EDITOR_ID);
  const listHost = document.getElementById(LIST_ID);
  if (!host) return;
  if (!state.draft || !state.editingId) {
    host.hidden = true;
    setHtmlTree(host, '');
    if (listHost) listHost.hidden = false;
    return;
  }
  host.hidden = false;
  if (listHost) listHost.hidden = true;
  setHtmlTree(host, editorHtml(state.draft));
  mountSegBar('recording-proto', RECORDING_PROTOCOLS.map((p) => ({
    value: p.value,
    label: t(p.labelKey),
    disabled: p.disabled,
    title: p.disabled ? t(p.unavailableKey || 'recording.protocol.unavailable') : undefined,
  })), protocolMeta(state.draft.protocol).value, (value) => {
    if (!state.draft) return;
    state.draft.protocol = value;
    paintProtocolNotes();
    paintCredFields();
    paintCapabilities();
    mountRoleBar();
    paintRoleHint();
  }, t('recording.engine.protocolLabel'));
  mountRoleBar();
  paintProtocolNotes();
  paintCredFields();
  paintCapabilities();
  paintRoleHint();
  paintTestLine();
  paintDeleteButton();
}

/**
 * 窄视口判定（与手机层的 520px 断点同源）：只影响本节胶囊的尺寸变体。
 * @returns {boolean}
 */
function isNarrowViewport() {
  try {
    return window.matchMedia('(max-width: 520px)').matches;
  } catch {
    return false;
  }
}

/**
 * 挂一条标准单选胶囊（协议 / 用途共用）。
 * @param {string} hostId
 * @param {Array<{value: string, label: string, disabled?: boolean, title?: string}>} items
 * @param {string} value
 * @param {(value: string) => void} onChange
 * @param {string} ariaLabel
 */
function mountSegBar(hostId, items, value, onChange, ariaLabel) {
  const host = document.getElementById(hostId);
  if (!host) return;
  setHtmlTree(host, '');
  const safeValue = items.some((i) => i.value === value && !i.disabled) ? value : (items.find((i) => !i.disabled)?.value || '');
  host.appendChild(createUiSegmentedBar({
    items,
    value: safeValue,
    role: 'radiogroup',
    ariaLabel,
    // 窄屏（手机层 390px）四条协议词面会被压成两行、胶囊高度溢出 ⇒ 走组件自带的
    // compact 变体（字号/内距收一档），词面仍单行。电脑端保持标准尺寸。
    compact: isNarrowViewport(),
    onChange,
  }));
}

/** 用途胶囊（默认/备用在凭据缺失时不可选——设计稿 §6「该引擎不可选」）。 */
function mountRoleBar() {
  if (!state.draft) return;
  const gap = engineCredentialGap(draftAsEngine());
  mountSegBar('recording-role', [
    { value: 'none', label: t('recording.engine.roleNoneOption') },
    { value: 'default', label: t('recording.engine.roleDefaultOption'), disabled: gap !== null },
    { value: 'backup', label: t('recording.engine.roleBackupOption'), disabled: gap !== null },
  ], String(state.draft.role || 'none'), (value) => {
    if (!state.draft) return;
    state.draft.role = value;
  }, t('recording.engine.roleLabel'));
}

/**
 * 编辑面 HTML。
 * @param {Record<string, any>} draft
 * @returns {string}
 */
function editorHtml(draft) {
  const isNew = !draft.id;
  return `<div class="cfg-form-group recording-form">
  <div class="recording-form-head">
    <span class="recording-form-title">${escapeHtml(t(isNew ? 'recording.engine.newTitle' : 'recording.engine.editTitle'))}</span>
  </div>
  <label class="cfg-label" for="recording-name">${escapeHtml(t('recording.engine.nameLabel'))}</label>
  <input class="cfg-input" id="recording-name" type="text" value="${escapeHtml(draft.name || '')}" placeholder="${escapeHtml(t('recording.engine.namePlaceholder'))}" autocomplete="off" spellcheck="false">
  <div class="cfg-label">${escapeHtml(t('recording.engine.protocolLabel'))}</div>
  <div id="recording-proto"></div>
  <div class="set-row-hint" id="recording-proto-note"></div>
  <div class="recording-moss-help" id="recording-moss-help" hidden>
    <div class="set-row-hint">${escapeHtml(t('recording.moss.hint'))}</div>
    <button class="cfg-btn set-btn" id="recording-moss-copy" type="button">${escapeHtml(t('recording.moss.copyBtn'))}</button>
  </div>
  <label class="cfg-label" for="recording-endpoint">${escapeHtml(t('recording.engine.endpointLabel'))}</label>
  <input class="cfg-input" id="recording-endpoint" type="text" value="${escapeHtml(draft.endpoint || '')}" placeholder="${escapeHtml(t('recording.engine.endpointPlaceholder'))}" autocomplete="off" spellcheck="false">
  <label class="cfg-label" for="recording-model">${escapeHtml(t('recording.engine.modelLabel'))}</label>
  <input class="cfg-input" id="recording-model" type="text" value="${escapeHtml(draft.model || '')}" placeholder="${escapeHtml(t('recording.engine.modelPlaceholder'))}" autocomplete="off" spellcheck="false">
  <div id="recording-cred-fields"></div>
  <div class="cfg-label">${escapeHtml(t('recording.engine.roleLabel'))}</div>
  <div id="recording-role"></div>
  <div class="set-row-hint" id="recording-role-hint">${escapeHtml(t('recording.engine.roleHint'))}</div>
  <div class="recording-caps" id="recording-caps"></div>
  <div class="recording-test" id="recording-test-line"></div>
  <div class="ds-btn-row recording-form-actions">
    <button class="ds-btn-row__item" id="recording-test" type="button">${escapeHtml(t('recording.engine.testBtn'))}</button>
    <button class="ds-btn-row__item ds-btn-row__item--primary" id="recording-save" type="button">${escapeHtml(t('recording.engine.saveBtn'))}</button>
    <button class="ds-btn-row__item recording-danger" id="recording-delete" type="button"${isNew ? ' hidden' : ''}>${escapeHtml(t('recording.engine.deleteBtn'))}</button>
  </div>
  <div class="set-actions">
    <button class="cfg-btn set-btn set-btn-block" id="recording-cancel" type="button">${escapeHtml(t('recording.engine.cancelLabel'))}</button>
  </div>
</div>`;
}

/**
 * API Key 字段（OpenAI 兼容：只进密钥库、界面不回显、本地自建可留空）。
 * @param {Record<string, any>} draft
 * @param {string} placeholder
 * @returns {string}
 */
function apiKeyFieldHtml(draft, placeholder, hintKey = 'recording.engine.apiKeyHint') {
  const saved = draft.apiKeySaved
    ? `<span class="stt-key-configured">${escapeHtml(t('recording.engine.apiKeySaved'))}</span>`
    : '';
  const hint = hintKey
    ? `<div class="set-row-hint">${escapeHtml(t(hintKey))}</div>`
    : '';
  return `<label class="cfg-label" for="recording-apikey">${escapeHtml(t('recording.engine.apiKeyLabel'))} ${saved}</label>
  <input class="cfg-input" id="recording-apikey" type="password" value="${escapeHtml(String(draft.apiKey || ''))}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off">
  ${hint}`;
}

/**
 * 火山字段（老控制台 AppID + 访问令牌 / 新控制台 API Key，二者其一即可）。
 * @param {Record<string, any>} draft
 * @returns {string}
 */
function volcanoFieldsHtml(draft) {
  const tokenSaved = draft.tokenSaved
    ? `<span class="stt-key-configured">${escapeHtml(t('recording.engine.apiKeySaved'))}</span>`
    : '';
  return `<label class="cfg-label" for="recording-appid">${escapeHtml(t('recording.engine.appIdLabel'))}</label>
  <input class="cfg-input" id="recording-appid" type="text" value="${escapeHtml(draft.appId || '')}" placeholder="${escapeHtml(t('recording.engine.appIdPlaceholder'))}" autocomplete="off" spellcheck="false">
  <label class="cfg-label" for="recording-token">${escapeHtml(t('recording.engine.tokenLabel'))} ${tokenSaved}</label>
  <input class="cfg-input" id="recording-token" type="password" value="${escapeHtml(String(draft.accessToken || ''))}" placeholder="${escapeHtml(draft.tokenSaved ? t('recording.engine.apiKeyKeepPlaceholder') : t('recording.engine.apiKeyPlaceholder'))}" autocomplete="off" spellcheck="false" autocapitalize="off" autocorrect="off">
  ${apiKeyFieldHtml(draft, draft.apiKeySaved ? t('recording.engine.apiKeyKeepPlaceholder') : t('recording.engine.apiKeyPlaceholder'), null)}
  <div class="set-row-hint">${escapeHtml(t('recording.engine.volcanoHint'))}</div>`;
}

/** 协议说明行（云引擎明示「录音会上传到某厂商」；留位协议说明不可选原因）。 */
function paintProtocolNotes() {
  const el = document.getElementById('recording-proto-note');
  if (!el || !state.draft) return;
  const meta = protocolMeta(state.draft.protocol);
  if (meta.disabled) el.textContent = t(meta.unavailableKey || 'recording.protocol.unavailable');
  else if (meta.cloud) el.textContent = t('recording.engine.cloudNotice', {
    vendor: t(`recording.vendor.${meta.value}`),
  });
  else el.textContent = t('recording.engine.openaiNotice');
  // 本地 MOSS 部署提示词只在 OpenAI 兼容协议（自建服务）下出现，紧邻协议说明。
  const mossHelp = document.getElementById('recording-moss-help');
  if (mossHelp) mossHelp.hidden = meta.value !== 'openai';
}

/** 用途行的提示：该引擎不可选时说明怎么配（设计稿 §6「凭据缺失」）。 */
function paintRoleHint() {
  const hint = document.getElementById('recording-role-hint');
  if (!hint || !state.draft) return;
  const gap = engineCredentialGap(draftAsEngine());
  hint.textContent = gap ? t(gap.hintKey) : t('recording.engine.roleHint');
  hint.classList.toggle('recording-warn', gap !== null);
}

/** 草稿 → 引擎形状（供能力/凭据判定复用同一套纯函数）。 */
function draftAsEngine() {
  const draft = state.draft || {};
  return {
    id: draft.id || '',
    protocol: draft.protocol,
    hasKey: draft.apiKeySaved === true || String(draft.apiKey || '').length > 0,
    hasToken: draft.tokenSaved === true || String(draft.accessToken || '').length > 0,
  };
}

/** 能力胶囊（默认能力 / 实测能力两类来源，面板按能力裁剪的依据）。 */
function paintCapabilities() {
  const host = document.getElementById('recording-caps');
  if (!host || !state.draft) return;
  const id = String(state.draft.id || '');
  const test = id ? state.tests.get(id) : null;
  const base = engineCapabilities(draftAsEngine());
  const caps = test && test.ok ? mergeCapabilities(base, test.capabilities) : base;
  const source = test && test.ok ? t('recording.engine.capsTested') : t('recording.engine.capsDefault');
  const pills = capabilityRows(caps).map((row) => `<span class="recording-cap${row.on ? ' is-on' : ' is-off'}" `
    + `title="${escapeHtml(t(row.labelKey))}">${escapeHtml(t(row.labelKey))}`
    + `${row.on ? '' : `<em>${escapeHtml(t('recording.engine.capsUnsupported'))}</em>`}</span>`).join('');
  setHtmlTree(host, `<div class="recording-caps-head">${escapeHtml(source)}</div>`
    + `<div class="recording-caps-row">${pills}</div>`);
}

/**
 * 凭据字段（协议切换要换整套：OpenAI 兼容 = API Key 一枚；火山 = AppID + 访问令牌
 * 或新控制台 API Key）。已存凭据后端不回传 ⇒ 回填只来自本次输入的草稿，密码框
 * 仍以 placeholder 说明「留空不改」。
 */
function paintCredFields() {
  const host = document.getElementById('recording-cred-fields');
  const draft = state.draft;
  if (!host || !draft) return;
  const meta = protocolMeta(draft.protocol);
  if (meta.value === 'volcano') {
    setHtmlTree(host, volcanoFieldsHtml(draft));
    return;
  }
  const keyPlaceholder = draft.apiKeySaved
    ? t('recording.engine.apiKeyKeepPlaceholder')
    : t('recording.engine.apiKeyPlaceholder');
  setHtmlTree(host, apiKeyFieldHtml(draft, keyPlaceholder));
}

/** 测试连通结果行（成功 = 耗时 + 实测能力；失败 = 原因 + 该怎么办，原文不吞）。 */
function paintTestLine() {
  const host = document.getElementById('recording-test-line');
  if (!host) return;
  const id = state.draft ? String(state.draft.id || '') : '';
  const test = id ? state.tests.get(id) : null;
  if (!test) {
    host.textContent = '';
    host.className = 'recording-test';
    return;
  }
  if (test.ok) {
    const latency = formatLatencyLabel(test.latencyMs);
    // 后端 detail 是诊断英文（"probed with short audio"），不进用户文案：能力读数
    // 来源是「短探」时补一句本地化说明（作者裁定 2026-12-15：后端加
    // capabilitySource 字段，界面只在来源 = probe 时提示；字段缺席的老后端按
    // detail 兜底，避免升级窗口里提示消失）。
    const probe = test.capabilitySource
      ? test.capabilitySource === 'probe'
      : /probe/i.test(String(test.detail || ''));
    const suffix = probe ? t('recording.engine.testedProbeSuffix') : '';
    host.textContent = `${t('recording.engine.testedOkLine', { ms: latency || '—' })}${suffix}`;
    host.className = 'recording-test is-ok';
  } else {
    host.textContent = errorLineText(errorView(test.error));
    host.className = 'recording-test is-err';
  }
}

/** 删除钮的两段式确认（第二击即确认位；与设置页既有的两段式一致）。 */
function paintDeleteButton() {
  const btn = document.getElementById('recording-delete');
  if (!btn) return;
  btn.textContent = state.deleteArmed
    ? t('recording.engine.deleteConfirmBtn')
    : t('recording.engine.deleteBtn');
  btn.classList.toggle('is-armed', state.deleteArmed);
}

// ── 动作 ────────────────────────────────────────────────────────────────────

/** 复制本地 MOSS 部署提示词（按当前界面语言取中/英文本；成功失败都走 toast）。 */
async function copyMossPrompt() {
  const ok = await copyToClipboard(localMossDeployPrompt(getLocale()));
  window.__showToast?.(
    t(ok ? 'recording.moss.copiedToast' : 'recording.moss.copyFailedToast'),
    ok ? 'success' : 'error',
  );
}

/** 测试连通：一次真实探测，结果覆盖能力胶囊；失败按错误码分态显示。 */
async function runTest() {
  if (!state.draft || state.busy) return;
  const id = String(state.draft.id || '');
  if (!id) {
    window.__showToast?.(t('recording.engine.testNeedsSave'), 'error');
    return;
  }
  const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('recording-test'));
  state.busy = true;
  if (btn) { btn.disabled = true; btn.textContent = t('recording.engine.testing'); }
  try {
    const result = await testRecordingEngine(id);
    state.tests.set(id, {
      ok: true,
      capabilities: result.capabilities || {},
      latencyMs: result.latencyMs,
      detail: result.detail,
      // 能力读数来源（health = 健康检查读数 / probe = 短音频实测）：带上后端字段，
      // 界面优先按字段判断，不再靠 detail 英文兜底。
      capabilitySource: result.capabilitySource || '',
    });
  } catch (err) {
    const view = errorView(err);
    state.tests.set(id, {
      ok: false,
      capabilities: {},
      latencyMs: 0,
      error: { code: view.code, message: view.message, status: view.status },
    });
  } finally {
    state.busy = false;
    if (btn) { btn.disabled = false; btn.textContent = t('recording.engine.testBtn'); }
    paintTestLine();
    paintCapabilities();
    paintList();
  }
}

/** 保存：新建或更新，然后按需落默认/备用角色。 */
async function runSave() {
  if (!state.draft || state.busy) return;
  const draft = state.draft;
  const invalid = validateEngineForm(draft);
  if (invalid) {
    window.__showToast?.(t(invalid), 'error');
    return;
  }
  const saveBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('recording-save'));
  state.busy = true;
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = t('recording.engine.saving'); }
  try {
    const patch = buildEnginePatch(draft);
    const engine = draft.id
      ? await updateRecordingEngine(String(draft.id), patch)
      : await createRecordingEngine(patch);
    const engineId = String(engine?.id || draft.id || '');
    const wantRole = String(draft.role || 'none');
    const currentRole = engineRoleOf(state, engineId);
    if (engineId && wantRole !== currentRole) {
      await setEngineRoles({
        defaultEngineId: wantRole === 'default' ? engineId : (state.defaultEngineId === engineId ? null : state.defaultEngineId),
        backupEngineId: wantRole === 'backup' ? engineId : (state.backupEngineId === engineId ? null : state.backupEngineId),
      });
    }
    window.__showToast?.(t('recording.engine.savedToast'), 'success');
    state.editingId = null;
    state.draft = null;
    paintEditor();
    await reload();
  } catch (err) {
    const view = errorView(err);
    const testHost = document.getElementById('recording-test-line');
    if (testHost) {
      testHost.textContent = errorLineText(view);
      testHost.className = 'recording-test is-err';
    } else {
      window.__showToast?.(errorLineText(view), 'error');
    }
  } finally {
    state.busy = false;
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = t('recording.engine.saveBtn'); }
  }
}

/** 删除（两段式确认；删掉默认/备用时后端清空对应槽位）。 */
async function runDelete() {
  if (!state.draft || state.busy) return;
  const id = String(state.draft.id || '');
  if (!id) return;
  if (!state.deleteArmed) {
    state.deleteArmed = true;
    paintDeleteButton();
    window.setTimeout(() => {
      if (!state.deleteArmed) return;
      state.deleteArmed = false;
      paintDeleteButton();
    }, 4000);
    return;
  }
  state.busy = true;
  try {
    await deleteRecordingEngine(id);
    state.tests.delete(id);
    state.deleteArmed = false;
    state.editingId = null;
    state.draft = null;
    window.__showToast?.(t('recording.engine.deletedToast'), 'success');
    paintEditor();
    await reload();
  } catch (err) {
    window.__showToast?.(errorLineText(errorView(err)), 'error');
  } finally {
    state.busy = false;
    paintDeleteButton();
  }
}

/**
 * 错误对象 → 一行可读文本（结论 + 该怎么办；未收录的码直出后端原文）。
 * @param {ReturnType<typeof errorView>} view
 * @returns {string}
 */
function errorLineText(view) {
  const title = view.titleKey ? t(view.titleKey) : '';
  const hint = view.hintKey ? t(view.hintKey) : '';
  const parts = [];
  if (title) parts.push(title);
  if (view.message) parts.push(view.message);
  if (!title && !view.message) parts.push(view.code);
  let text = parts.join(' · ');
  if (hint) text = `${text}（${hint}）`;
  return text;
}

/**
 * 供 2b/2c 复用的只读读数（引擎列表与默认/备用槽位；不落盘）。
 * @returns {{engines: Array<Record<string, any>>, defaultEngineId: string|null, backupEngineId: string|null}}
 */
export function recordingEngineSnapshot() {
  return {
    engines: state.engines.slice(),
    defaultEngineId: state.defaultEngineId,
    backupEngineId: state.backupEngineId,
  };
}
