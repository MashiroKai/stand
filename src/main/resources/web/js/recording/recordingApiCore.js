// recordingApiCore.js — 录音面板接口层的**纯逻辑**（无 DOM、无网络、无全局副作用）。
//
// 为什么单分一份：错误归一、载荷整形、能力默认表、进度帧解析都是可单测的判定；
// 传输面（fetch / WS 订阅）在 recordingApi.js。两份的对外面见各自头部注释。
//
// 契约权威 = 批 1 后端（`RecordingRoutes.scala` / `RecordingModels.scala` /
// `RecordingEngineStore.scala` / `VoiceprintStore.scala`），本模块只做**前端侧**的
// 归一与整形，不改字段名、不改语义：
//   · 成功信封 `{ok:true, ...}`；错误信封 `{ok:false, code, error}`。
//   · 引擎响应体凭据只见布尔（hasKey / hasToken），明文永不回传。
//   · 转写进度 WS 帧 `{type:'recordingUpdated', recording:<summary>}`。
//
// 导出面（2b / 2c 直接复用；改这里等于改所有消费面）：
//   RECORDING_PROTOCOLS, protocolMeta, isCloudProtocol
//   RECORDING_CAPABILITY_KEYS, capabilityLabelKey, DEFAULT_CAPABILITIES,
//   engineCapabilities, capabilityRows, mergeCapabilities
//   engineCredentialGap, engineUsable, engineRoleOf, roleLabelKey, engineRowStatus,
//   buildEnginePatch, validateEngineForm
//   normalizeApiError, errorView, isServiceNotGranted
//   recordingStatusKey, recordingStatusTone, parseRecordingFrame,
//   formatDurationLabel, formatLatencyLabel

/** 四类能力的键（顺序 = 界面胶囊顺序）。 */
export const RECORDING_CAPABILITY_KEYS = Object.freeze([
  'diarization', 'timestamps', 'terms', 'voiceprint',
]);

/**
 * 能力 → i18n 键。
 * @param {string} key
 * @returns {string}
 */
export function capabilityLabelKey(key) {
  return `recording.capability.${key}`;
}

/**
 * 协议表（顺序 = 协议单选胶囊的顺序）。
 * 批 1 后端只认 openai / volcano；tianguo、tencent 是**留位**——未实测，
 * 界面上不可选并注明（设计稿 §5「协议类型用标准单选胶囊…通义听悟、腾讯云留位置」）。
 * cloud=true 的协议在编辑面明示「录音会上传到某厂商」（设计稿 §5「约束」）。
 * @type {ReadonlyArray<{value: string, labelKey: string, cloud: boolean, disabled: boolean, unavailableKey?: string}>}
 */
export const RECORDING_PROTOCOLS = Object.freeze([
  { value: 'openai', labelKey: 'recording.protocol.openai', cloud: false, disabled: false },
  { value: 'volcano', labelKey: 'recording.protocol.volcano', cloud: true, disabled: false },
  { value: 'tianguo', labelKey: 'recording.protocol.tianguo', cloud: true, disabled: true,
    unavailableKey: 'recording.protocol.unavailable' },
  { value: 'tencent', labelKey: 'recording.protocol.tencent', cloud: true, disabled: true,
    unavailableKey: 'recording.protocol.unavailable' },
]);

/**
 * 协议元数据（未知协议按 OpenAI 兼容处理——后端只会给出这两个值，未知值说明
 * 配置被手改坏了，降级比崩掉好）。
 * @param {unknown} value
 * @returns {{value: string, labelKey: string, cloud: boolean, disabled: boolean, unavailableKey?: string}}
 */
export function protocolMeta(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return RECORDING_PROTOCOLS.find((p) => p.value === raw) || RECORDING_PROTOCOLS[0];
}

/**
 * 是否云引擎（= 录音会上传到厂商）。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isCloudProtocol(value) {
  return protocolMeta(value).cloud;
}

/**
 * 协议默认能力表（与后端 `RecordingEngine.defaultCapabilities` 同值；后端加了
 * 新协议时这里跟进）。实测结果由 `mergeCapabilities` 覆盖。
 * @type {Readonly<Record<string, {diarization: boolean, timestamps: boolean, terms: boolean, voiceprint: boolean}>>}
 */
export const DEFAULT_CAPABILITIES = Object.freeze({
  openai: Object.freeze({ diarization: true, timestamps: true, terms: true, voiceprint: false }),
  volcano: Object.freeze({ diarization: true, timestamps: true, terms: true, voiceprint: false }),
});

/**
 * 一条引擎的能力（缺字段的脏数据按协议默认补齐，不让界面拿到 undefined）。
 * @param {{protocol?: unknown, capabilities?: unknown} | null | undefined} engine
 * @returns {{diarization: boolean, timestamps: boolean, terms: boolean, voiceprint: boolean}}
 */
export function engineCapabilities(engine) {
  const meta = protocolMeta(engine?.protocol);
  const base = DEFAULT_CAPABILITIES[meta.value] || DEFAULT_CAPABILITIES.openai;
  const given = (engine && /** @type {any} */ (engine).capabilities) || {};
  /** @type {{diarization: boolean, timestamps: boolean, terms: boolean, voiceprint: boolean}} */
  const out = { ...base };
  for (const key of RECORDING_CAPABILITY_KEYS) {
    if (typeof given[key] === 'boolean') out[key] = given[key];
  }
  return out;
}

/**
 * 实测结果覆盖默认能力（「点测试连通时用实测结果覆盖」）；实测缺席的键保留默认。
 * @param {{diarization?: unknown, timestamps?: unknown, terms?: unknown, voiceprint?: unknown} | null | undefined} base
 * @param {{diarization?: unknown, timestamps?: unknown, terms?: unknown, voiceprint?: unknown} | null | undefined} tested
 * @returns {{diarization: boolean, timestamps: boolean, terms: boolean, voiceprint: boolean}}
 */
export function mergeCapabilities(base, tested) {
  /** @type {{diarization: boolean, timestamps: boolean, terms: boolean, voiceprint: boolean}} */
  const out = {
    diarization: base?.diarization === true,
    timestamps: base?.timestamps === true,
    terms: base?.terms === true,
    voiceprint: base?.voiceprint === true,
  };
  if (tested) {
    for (const key of RECORDING_CAPABILITY_KEYS) {
      if (typeof tested[key] === 'boolean') out[key] = tested[key];
    }
  }
  return out;
}

/**
 * 能力胶囊读数（on=false 的显示为「不支持」——面板按能力裁剪的依据，见设计稿
 * §5「面板按能力裁剪」）。
 * @param {{diarization?: boolean, timestamps?: boolean, terms?: boolean, voiceprint?: boolean} | null | undefined} caps
 * @returns {Array<{key: string, labelKey: string, on: boolean}>}
 */
export function capabilityRows(caps) {
  return RECORDING_CAPABILITY_KEYS.map((key) => ({
    key,
    labelKey: capabilityLabelKey(key),
    on: !!(caps && caps[key] === true),
  }));
}

/**
 * 凭据缺口：后端 `validateEngine` 只对火山强制凭据（accessToken 或 apiKey）；
 * OpenAI 兼容允许留空（本地自建服务无需 Key）。缺口存在时该引擎**不可选**为默认/
 * 备用，并说明怎么配（设计稿 §6「凭据缺失：该引擎不可选，并说明怎么配」）。
 * @param {{protocol?: unknown, hasKey?: unknown, hasToken?: unknown} | null | undefined} engine
 * @returns {null | {code: string, hintKey: string}}
 */
export function engineCredentialGap(engine) {
  const meta = protocolMeta(engine?.protocol);
  if (meta.value !== 'volcano') return null;
  const hasToken = engine?.hasToken === true;
  const hasKey = engine?.hasKey === true;
  if (hasToken || hasKey) return null;
  return { code: 'CREDENTIALS_MISSING', hintKey: 'recording.engine.credentialMissingHint' };
}

/**
 * 该引擎能否被选为默认/备用。
 * @param {{protocol?: unknown, hasKey?: unknown, hasToken?: unknown} | null | undefined} engine
 * @returns {boolean}
 */
export function engineUsable(engine) {
  return engineCredentialGap(engine) === null;
}

/**
 * 角色读数（后端在每条引擎上带 `role`；配置面则以 defaultEngineId / backupEngineId
 * 为权威：本地即时刷新优先看 id 槽位）。
 * @param {{defaultEngineId?: unknown, backupEngineId?: unknown} | null | undefined} cfg
 * @param {string} engineId
 * @returns {'default'|'backup'|'none'}
 */
export function engineRoleOf(cfg, engineId) {
  if (!engineId) return 'none';
  if (String(cfg?.defaultEngineId ?? '') === engineId) return 'default';
  if (String(cfg?.backupEngineId ?? '') === engineId) return 'backup';
  return 'none';
}

/**
 * 角色 → i18n 键。
 * @param {'default'|'backup'|'none'|string} role
 * @returns {string}
 */
export function roleLabelKey(role) {
  if (role === 'default') return 'recording.engine.roleDefault';
  if (role === 'backup') return 'recording.engine.roleBackup';
  return 'recording.engine.roleNone';
}

/**
 * 一行引擎右侧的读数（角色之外的那一段）。
 * @param {{protocol?: unknown, hasKey?: unknown, hasToken?: unknown} | null | undefined} engine
 * @param {{ok?: boolean, latencyMs?: number, detail?: string} | null | undefined} test 最近一次测试连通结果
 * @returns {{key: string, params?: Record<string, string|number>, tone: 'ok'|'err'|'warn'|'muted'}}
 */
export function engineRowStatus(engine, test) {
  if (test && test.ok === true) {
    const ms = Number(test.latencyMs);
    if (Number.isFinite(ms) && ms > 0) {
      return { key: 'recording.engine.testedOkMs', params: { ms: Math.round(ms) }, tone: 'ok' };
    }
    return { key: 'recording.engine.testedOk', tone: 'ok' };
  }
  if (test && test.ok === false) return { key: 'recording.engine.testedFail', tone: 'err' };
  if (engineCredentialGap(engine)) return { key: 'recording.engine.credentialMissing', tone: 'warn' };
  if (protocolMeta(engine?.protocol).value === 'volcano') {
    return { key: 'recording.engine.configured', tone: 'muted' };
  }
  return { key: 'recording.engine.untested', tone: 'muted' };
}

/**
 * 引擎编辑表单 → 后端 patch 体（`RecordingEngineStore.parsePatch` 的字段面）。
 *
 * 省略纪律（后端 §120「省略=保留旧值；显式空=清除；设值=覆写」）：
 *   · apiKey 留空 ⇒ **整个字段不发**（保留旧 Key）；显式清空用 `clearApiKey`。
 *   · endpoint / model 留空 ⇒ 发 `null`（清除旧值）——空地址的引擎本来也没用。
 * @param {{
 *   name?: unknown, protocol?: unknown, endpoint?: unknown, model?: unknown,
 *   apiKey?: unknown, appId?: unknown, accessToken?: unknown, clearApiKey?: boolean,
 *   timeoutS?: unknown,
 * }} form
 * @returns {Record<string, unknown>}
 */
export function buildEnginePatch(form) {
  const text = (v) => String(v ?? '').trim();
  /** @type {Record<string, unknown>} */
  const patch = {
    name: text(form?.name),
    protocol: protocolMeta(form?.protocol).value,
  };
  const endpoint = text(form?.endpoint);
  const model = text(form?.model);
  patch.endpoint = endpoint || null;
  patch.model = model || null;
  if (form?.clearApiKey === true) patch.apiKey = null;
  else {
    const apiKey = text(form?.apiKey);
    if (apiKey) patch.apiKey = apiKey;
  }
  const appId = text(form?.appId);
  if (appId) patch.appId = appId;
  const accessToken = text(form?.accessToken);
  if (accessToken) patch.accessToken = accessToken;
  const timeoutS = Number(form?.timeoutS);
  if (Number.isFinite(timeoutS) && timeoutS >= 30 && timeoutS <= 21600) patch.timeoutS = Math.round(timeoutS);
  return patch;
}

/**
 * 表单本地校验（只挡明显无效的输入；后端还会再校验一次，失败按 INVALID_ENGINE 报）。
 * @param {{name?: unknown, protocol?: unknown, endpoint?: unknown}} form
 * @returns {null | string} null = 通过；否则是 i18n 错误键
 */
export function validateEngineForm(form) {
  if (!String(form?.name ?? '').trim()) return 'recording.engine.errNameRequired';
  const endpoint = String(form?.endpoint ?? '').trim();
  if (!endpoint) return 'recording.engine.errEndpointRequired';
  if (!/^https?:\/\//i.test(endpoint)) return 'recording.engine.errEndpointScheme';
  return null;
}

/**
 * 统一错误对象：把后端的 `{ok:false, code, error}` **原样**带出（code 不改、原因
 * 不改——界面要显示真实原因），再补 status。
 * @param {number} status HTTP 状态码（0 = 网络层失败）
 * @param {unknown} body 已解析的响应体（解析失败传 null）
 * @param {string} [fallback] 网络/解析失败时的兜底原因
 * @returns {{code: string, message: string, status: number}}
 */
export function normalizeApiError(status, body, fallback) {
  const obj = (body && typeof body === 'object') ? /** @type {any} */ (body) : null;
  const code = obj && typeof obj.code === 'string' && obj.code ? obj.code : (status === 401 || status === 403 ? 'AUTH_REQUIRED' : 'REQUEST_FAILED');
  const message = obj && typeof obj.error === 'string' && obj.error
    ? obj.error
    : (typeof obj?.message === 'string' && obj.message ? obj.message : (fallback || ''));
  return { code, message, status: Number(status) || 0 };
}

/**
 * 火山「服务未开通」判定：业务码 `45000030 requested resource not granted`
 * （设计稿 §6：Key 有效但项目没开通服务，**不能**当成 Key 错误让人重填）。
 * @param {{code?: unknown, message?: unknown} | null | undefined} err
 * @returns {boolean}
 */
export function isServiceNotGranted(err) {
  if (!err) return false;
  const code = String(err.code ?? '');
  if (code === 'SERVICE_NOT_GRANTED') return true;
  const message = String(err.message ?? '');
  return /45000030|not granted|resource not granted/i.test(message);
}

/**
 * 错误码 → 界面文案（title 是短结论，hint 是"该怎么办"；键由 UI 层 t() 解析）。
 * 未收录的码不吞：title 直接用后端原文（`errorView` 里带 through=true）。
 * @type {Readonly<Record<string, {titleKey?: string, hintKey?: string, actionKey?: string}>>}
 */
export const RECORDING_ERROR_VIEWS = Object.freeze({
  AUTH_REQUIRED: { titleKey: 'recording.err.authTitle', hintKey: 'recording.err.authHint' },
  ENGINE_NOT_CONFIGURED: { titleKey: 'recording.err.noEngineTitle', hintKey: 'recording.err.noEngineHint',
    actionKey: 'recording.engine.openSettings' },
  ENGINE_UNREACHABLE: { titleKey: 'recording.err.unreachableTitle', hintKey: 'recording.err.unreachableHint' },
  AUTH_FAILED: { titleKey: 'recording.err.authFailedTitle', hintKey: 'recording.err.authFailedHint' },
  CREDENTIALS_MISSING: { titleKey: 'recording.err.credentialTitle', hintKey: 'recording.err.credentialHint' },
  SERVICE_NOT_GRANTED: { titleKey: 'recording.err.notGrantedTitle', hintKey: 'recording.err.notGrantedHint' },
  AUDIO_TOO_LONG: { titleKey: 'recording.err.tooLongTitle', hintKey: 'recording.err.tooLongHint' },
  TRUNCATED: { titleKey: 'recording.err.truncatedTitle', hintKey: 'recording.err.truncatedHint' },
  PUBLIC_URL_REQUIRED: { titleKey: 'recording.err.publicUrlTitle', hintKey: 'recording.err.publicUrlHint' },
  AUDIO_FILE_REQUIRED: { titleKey: 'recording.err.fileRequiredTitle', hintKey: 'recording.err.fileRequiredHint' },
  UPLOAD_NOT_FOUND: { titleKey: 'recording.err.uploadNotFoundTitle' },
  UNSUPPORTED_FORMAT: { titleKey: 'recording.err.formatTitle', hintKey: 'recording.err.formatHint' },
  FFMPEG_MISSING: { titleKey: 'recording.err.ffmpegTitle', hintKey: 'recording.err.ffmpegHint' },
  INVALID_ENGINE: { titleKey: 'recording.engine.errInvalidTitle' },
  ENGINE_NOT_FOUND: { titleKey: 'recording.engine.errNotFoundTitle' },
  ROLE_CONFLICT: { titleKey: 'recording.engine.errRoleConflictTitle', hintKey: 'recording.engine.errRoleConflictHint' },
  VOICEPRINT_UNAVAILABLE: { titleKey: 'recording.err.voiceprintUnavailableTitle',
    hintKey: 'recording.err.voiceprintUnavailableHint' },
  VOICEPRINT_NOT_FOUND: { titleKey: 'recording.err.voiceprintNotFoundTitle' },
  ALREADY_RUNNING: { titleKey: 'recording.err.alreadyRunningTitle' },
  ALREADY_DONE: { titleKey: 'recording.err.alreadyDoneTitle' },
  CANCELLED: { titleKey: 'recording.err.cancelledTitle' },
  INTERRUPTED: { titleKey: 'recording.err.interruptedTitle', hintKey: 'recording.err.interruptedHint' },
});

/**
 * 错误对象 → 展示面（code / message 原样带走；文本由调用方用 t() 解析键）。
 * `through=true` 表示没有收录的码：直接显示后端原文，不要编一句假结论。
 * @param {{code?: unknown, message?: unknown, status?: unknown} | null | undefined} err
 * @returns {{code: string, message: string, status: number, titleKey: string, hintKey: string, actionKey: string, through: boolean}}
 */
export function errorView(err) {
  const code = String(err?.code ?? 'REQUEST_FAILED');
  const message = String(err?.message ?? '');
  const status = Number(err?.status) || 0;
  // 火山 45000030 走独立语义（先于 code 表判定：同一码可能被包成 ENGINE_ERROR）。
  const mapped = isServiceNotGranted({ code, message })
    ? RECORDING_ERROR_VIEWS.SERVICE_NOT_GRANTED
    : RECORDING_ERROR_VIEWS[code];
  return {
    code,
    message,
    status,
    titleKey: mapped?.titleKey || '',
    hintKey: mapped?.hintKey || '',
    actionKey: mapped?.actionKey || '',
    through: !mapped,
  };
}

/**
 * 任务状态 → i18n 键。
 * @param {unknown} status
 * @returns {string}
 */
export function recordingStatusKey(status) {
  const raw = String(status ?? '').trim().toLowerCase();
  const known = ['queued', 'submitting', 'running', 'completed', 'failed', 'cancelled'];
  return `recording.status.${known.includes(raw) ? raw : 'queued'}`;
}

/**
 * 任务状态 → 语义色（与录音卡片的细进度条/失败字同源）。
 * @param {unknown} status
 * @returns {'ok'|'err'|'muted'|'busy'}
 */
export function recordingStatusTone(status) {
  const raw = String(status ?? '').trim().toLowerCase();
  if (raw === 'completed') return 'ok';
  if (raw === 'failed') return 'err';
  if (raw === 'running' || raw === 'submitting' || raw === 'queued') return 'busy';
  return 'muted';
}

/**
 * WS 帧解析：只认转写进度帧 `{type:'recordingUpdated', recording:{id,status,...}}`。
 * 其余帧返回 null（订阅面按类型单点注册，不解析无关帧）。
 * @param {unknown} msg
 * @returns {null | {id: string, status: string, progress: number, recording: Record<string, any>}}
 */
export function parseRecordingFrame(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const frame = /** @type {any} */ (msg);
  if (frame.type !== 'recordingUpdated') return null;
  const rec = frame.recording;
  if (!rec || typeof rec !== 'object' || typeof rec.id !== 'string' || !rec.id) return null;
  return {
    id: rec.id,
    status: String(rec.status ?? ''),
    progress: Number(rec.progress) || 0,
    recording: rec,
  };
}

/**
 * 时长读数（录音卡片「26:20」/ 朗读稿抬头「12 分 40 秒」共用）。
 * @param {unknown} seconds
 * @returns {string} '' = 未知（不编造）
 */
export function formatDurationLabel(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return '';
  const total = Math.round(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/**
 * 连通耗时读数（「32 ms」/「1.2 s」）。
 * @param {unknown} ms
 * @returns {string}
 */
export function formatLatencyLabel(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(1)} s`;
}
