// recordingApi.js — 录音面板的**接口客户端层**：录音 / 引擎配置 / 声纹三组 REST +
// 转写进度 WS 订阅。传输面（fetch / onMessage）在本文件；纯判定（错误归一、载荷
// 整形、能力表、进度帧解析）在 recordingApiCore.js（可单测）。
//
// 契约权威 = 批 1 后端（`RestApiRoutes` 挂在 `/api` 前缀下）：
//   /api/recordings*           导入 → 异步转写 → 文稿 → 改名/登记声纹 → 导出 → 删除
//   /api/recording-engines*    引擎配置 / 默认-备用角色 / 连通测试
//   /api/voiceprints*          本机声纹库
//   /api/recording-settings    声纹阈值与最短时长
//   WS `{type:'recordingUpdated', recording:<summary>}`
// 冻结纪律：**只读这套契约**——前端不改路由、字段与语义；缺口报作者裁定。
//
// 导出面（2b / 2c 直接用这一层，不要再造第二套 fetch）：
//   RecordingApiError                     统一错误（code / message / status 原样带出）
//   录音：listRecordings / getRecording / importRecording / retryRecording /
//         cancelRecording / renameRecording / renameSpeakers / registerVoiceprint /
//         getTranscript / exportRecording / deleteRecording / uploadRecordingAudio
//   直录草稿（批 2）：createCapture / putCaptureChunk / finalizeCapture /
//         discardCapture / listUnfinishedCaptures
//   引擎：listRecordingEngines / createRecordingEngine / updateRecordingEngine /
//         deleteRecordingEngine / setEngineRoles / testRecordingEngine /
//         updateRecordingSettings
//   声纹：listVoiceprints / renameVoiceprint / deleteVoiceprint
//   进度：subscribeRecordingUpdates
//
// 错误纪律：所有失败一律抛 RecordingApiError（含 HTTP 非 2xx、`{ok:false}` 信封、
// 网络失败）；调用方按 `err.code` 分态显示，绝不吞成一句「失败了」。

import { authHeaders } from '../flowHelpers.js';
import { onMessage } from '../ws.js';
import { normalizeApiError, parseRecordingFrame } from './recordingApiCore.js';

const API = '/api';

/** 统一错误对象（后端的 code 与 error 原文原样带出，供界面显示）。 */
export class RecordingApiError extends Error {
  /**
   * @param {{code: string, message: string, status: number}} err
   */
  constructor(err) {
    super(err.message || err.code);
    this.name = 'RecordingApiError';
    /** 后端错误码（未改动；`{ok:false,code}` 原值） @type {string} */
    this.code = err.code;
    /** 后端原因原文 @type {string} */
    this.detail = err.message;
    /** HTTP 状态码；0 = 网络层失败 @type {number} */
    this.status = err.status;
  }
}

/**
 * 解析响应体（JSON 才解析；空体/非 JSON 返回 null——错误面再兜底）。
 * @param {Response} resp
 * @returns {Promise<any>}
 */
async function readJson(resp) {
  let text = '';
  try {
    text = await resp.text();
  } catch {
    return null;
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * @param {string} path
 * @param {{method?: string, body?: unknown}} [opts]
 * @returns {Promise<any>}
 */
async function request(path, opts = {}) {
  const method = opts.method || 'GET';
  const headers = /** @type {Record<string, string>} */ ({ ...authHeaders() });
  /** @type {RequestInit} */
  const init = { method, headers, cache: 'no-store' };
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  /** @type {Response} */
  let resp;
  try {
    resp = await fetch(API + path, init);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new RecordingApiError(normalizeApiError(0, null, reason));
  }
  const body = await readJson(resp);
  if (!resp.ok || (body && body.ok === false)) {
    throw new RecordingApiError(normalizeApiError(resp.status, body));
  }
  return body || {};
}

/**
 * 查询串（空值不发）。
 * @param {Record<string, unknown>} params
 * @returns {string}
 */
function qs(params) {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const text = String(value ?? '').trim();
    if (text) sp.set(key, text);
  }
  const out = sp.toString();
  return out ? `?${out}` : '';
}

// ── 录音域 ──────────────────────────────────────────────────────────────────

/**
 * 录音列表（可选关键词过滤，后端按标题匹配）。
 * @param {{q?: string}} [opts]
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function listRecordings(opts = {}) {
  const body = await request(`/recordings${qs({ q: opts.q })}`);
  return Array.isArray(body.recordings) ? body.recordings : [];
}

/**
 * 单条录音详情（含分段、改名映射、能力标记；声纹向量不出网）。
 * @param {string} id
 * @returns {Promise<Record<string, any>>}
 */
export async function getRecording(id) {
  const body = await request(`/recordings/${encodeURIComponent(id)}`);
  return body.recording || null;
}

/**
 * 导入一条录音并异步转写（HTTP 202）。
 *
 * `path` 是**已上传到 recordings scope 的文件名**（先调 uploadRecordingAudio 拿
 * `resourceKey`）；火山直链导入用 `sourceUrl`。本地音频引擎必须给 path。
 * @param {{
 *   path?: string, sourceUrl?: string, title?: string, projectId?: string,
 *   hotwords?: string[], engineId?: string,
 * }} payload
 * @returns {Promise<Record<string, any>>} 录音摘要（status = queued）
 */
export async function importRecording(payload) {
  /** @type {Record<string, unknown>} */
  const body = {};
  for (const key of ['path', 'sourceUrl', 'title', 'projectId', 'engineId']) {
    const text = String(/** @type {any} */ (payload)?.[key] ?? '').trim();
    if (text) body[key] = text;
  }
  const hotwords = Array.isArray(payload?.hotwords) ? payload.hotwords.filter((h) => String(h ?? '').trim()) : [];
  if (hotwords.length) body.hotwords = hotwords;
  const resp = await request('/recordings/import', { method: 'POST', body });
  return resp.recording || null;
}

/**
 * 重跑一条失败的转写（可指定引擎；不给走默认引擎）。
 * @param {string} id
 * @param {string} [engineId]
 * @returns {Promise<Record<string, any>>}
 */
export async function retryRecording(id, engineId) {
  /** @type {Record<string, string>} */
  const body = {};
  if (String(engineId ?? '').trim()) body.engineId = String(engineId).trim();
  const resp = await request(`/recordings/${encodeURIComponent(id)}/retry`, { method: 'POST', body });
  return resp.recording || null;
}

/**
 * 取消一条在飞的转写。
 * @param {string} id
 * @returns {Promise<Record<string, any>>}
 */
export async function cancelRecording(id) {
  const resp = await request(`/recordings/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  return resp.recording || null;
}

/**
 * 改一条录音的标题（后端 trim、非空、长度上限与创建时一致，并刷新 updatedAtMs）。
 * @param {string} id
 * @param {string} title
 * @returns {Promise<Record<string, any>>}
 */
export async function renameRecording(id, title) {
  const resp = await request(`/recordings/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { title: String(title ?? '').trim() },
  });
  return resp.recording || null;
}

/**
 * 批量改说话人显示名（原始标签 → 显示名）。
 * @param {string} id
 * @param {Record<string, string>} renames
 * @returns {Promise<Record<string, any>>}
 */
export async function renameSpeakers(id, renames) {
  const resp = await request(`/recordings/${encodeURIComponent(id)}/speakers`, {
    method: 'PATCH',
    body: { renames: renames || {} },
  });
  return resp.recording || null;
}

/**
 * 把某段录音里的说话人登记进本机声纹库（须该引擎返回过这个人的向量）。
 * @param {string} id
 * @param {string} speakerLabel 原始标签（S01…）
 * @param {string} name 名字
 * @returns {Promise<{voiceprint: Record<string, any>, recording: Record<string, any>, warning: string|null}>}
 */
export async function registerVoiceprint(id, speakerLabel, name) {
  const resp = await request(
    `/recordings/${encodeURIComponent(id)}/speakers/${encodeURIComponent(speakerLabel)}/register-voiceprint`,
    { method: 'POST', body: { name } },
  );
  return {
    voiceprint: resp.voiceprint || null,
    recording: resp.recording || null,
    warning: typeof resp.warning === 'string' ? resp.warning : null,
  };
}

/**
 * 文稿 Markdown（改名与自动认人的名字已应用）。
 * @param {string} id
 * @returns {Promise<string>}
 */
export async function getTranscript(id) {
  const body = await request(`/recordings/${encodeURIComponent(id)}/transcript?format=json`);
  return typeof body.markdown === 'string' ? body.markdown : '';
}

/**
 * 导出：生成 md + 落成 uploads 文件 + 返回统一转发载荷（文件卡、整理要求、术语表）。
 * @param {string} id
 * @returns {Promise<Record<string, any>>}
 */
export async function exportRecording(id) {
  return request(`/recordings/${encodeURIComponent(id)}/export`, { method: 'POST' });
}

/**
 * 「整理」：把已落盘的转写交给现有文本模型整理成书面成稿（只读原文，失败不影响原文/音频）。
 * @param {string} id
 * @param {string} [prompt] 可选整理要求（省略 = 后端默认话术）
 * @returns {Promise<Record<string, any>>} 更新后的录音详情（含 summaryMarkdown / summaryAtMs / summaryModel）
 */
export async function summarizeRecording(id, prompt) {
  /** @type {Record<string, string>} */
  const body = {};
  const text = String(prompt ?? '').trim();
  if (text) body.prompt = text;
  const resp = await request(`/recordings/${encodeURIComponent(id)}/summarize`, { method: 'POST', body });
  return resp.recording || null;
}

/**
 * 删除录音（记录 + 音频 + 已导出的 md）。
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteRecording(id) {
  await request(`/recordings/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/**
 * 项目名清单（GET /api/projects；导入时的「项目术语表」可选项目来源）。
 * 失败 ⇒ 空清单（不阻断导入，只是没有项目术语可选）。
 * @returns {Promise<string[]>}
 */
export async function listProjectNames() {
  try {
    const body = await request('/projects');
    const list = Array.isArray(body?.projects) ? body.projects : [];
    return list.map((p) => String(p?.name ?? '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 上传一段音频到 recordings scope，返回 `resourceKey`（= 导入接口的 `path`）。
 *
 * 走现有附件通道 `POST /api/uploads/single?sessionId=recordings`；格式白名单由后端
 * 导入时裁决（M4A/AAC 需先转 WAV，见设计稿 §6）。
 * @param {File|Blob} file
 * @param {{name?: string, mimeType?: string}} [opts]
 * @returns {Promise<{resourceKey: string, name: string, size: number, sha256: string}>}
 */
export async function uploadRecordingAudio(file, opts = {}) {
  const blob = /** @type {any} */ (file);
  const name = String(opts.name || blob?.name || 'recording.wav').trim() || 'recording.wav';
  const mimeType = String(opts.mimeType || blob?.type || 'application/octet-stream').trim();
  const headers = /** @type {Record<string, string>} */ ({ ...authHeaders() });
  headers['Content-Type'] = mimeType || 'application/octet-stream';
  const url = `${API}/uploads/single${qs({ sessionId: 'recordings', name, mimeType })}`;
  /** @type {Response} */
  let resp;
  try {
    resp = await fetch(url, { method: 'POST', headers, body: /** @type {Blob} */ (file), cache: 'no-store' });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new RecordingApiError(normalizeApiError(0, null, reason));
  }
  const body = await readJson(resp);
  if (!resp.ok || (body && body.ok === false)) {
    throw new RecordingApiError(normalizeApiError(resp.status, body));
  }
  return {
    resourceKey: String(body?.resourceKey ?? ''),
    name: String(body?.name ?? name),
    size: Number(body?.size) || 0,
    sha256: String(body?.sha256 ?? ''),
  };
}

// ── 直录草稿域（设计稿 §7 第 2 批）───────────────────────────────────────────

/**
 * 创建一条直录草稿（目录 `<dataRoot>/recordings/captures/<captureId>/`）。
 * 麦克风权限被拒时**不应**调用它（界面先拿麦再建草稿）。
 * @param {{mimeType?: string, sampleRate?: number, channels?: number, title?: string,
 *   projectId?: string, hotwords?: string[], engineId?: string}} [payload]
 * @returns {Promise<{captureId: string, createdAtMs: number}>}
 */
export async function createCapture(payload = {}) {
  /** @type {Record<string, unknown>} */
  const body = {
    mimeType: String(payload?.mimeType || 'audio/pcm'),
    sampleRate: Number(payload?.sampleRate) || 16000,
    channels: Number(payload?.channels) || 1,
  };
  for (const key of ['title', 'projectId', 'engineId']) {
    const text = String(/** @type {any} */ (payload)?.[key] ?? '').trim();
    if (text) body[key] = text;
  }
  const hotwords = Array.isArray(payload?.hotwords) ? payload.hotwords.filter((h) => String(h ?? '').trim()) : [];
  if (hotwords.length) body.hotwords = hotwords;
  const resp = await request('/recordings/captures', { method: 'POST', body });
  return {
    captureId: String(resp?.captureId ?? ''),
    createdAtMs: Number(resp?.createdAtMs) || 0,
  };
}

/**
 * 写入第 seq 块（body = 16k 单声道 PCM16 裸字节）。后端要求 seq 连续；同 seq
 * 同内容幂等成功（网络重试安全）。
 * @param {string} captureId
 * @param {number} seq
 * @param {ArrayBuffer|Uint8Array|Blob} bytes
 * @returns {Promise<{seq: number, bytes: number, durationMs: number, totalBytes: number, totalDurationMs: number, duplicate: boolean}>}
 */
export async function putCaptureChunk(captureId, seq, bytes) {
  const headers = /** @type {Record<string, string>} */ ({ ...authHeaders() });
  headers['Content-Type'] = 'application/octet-stream';
  const url = `${API}/recordings/captures/${encodeURIComponent(String(captureId))}/chunks/${Number(seq)}`;
  /** @type {Response} */
  let resp;
  try {
    resp = await fetch(url, { method: 'PUT', headers, body: /** @type {BodyInit} */ (bytes), cache: 'no-store' });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new RecordingApiError(normalizeApiError(0, null, reason));
  }
  const body = await readJson(resp);
  if (!resp.ok || (body && body.ok === false)) {
    throw new RecordingApiError(normalizeApiError(resp.status, body));
  }
  return {
    seq: Number(body?.seq) || 0,
    bytes: Number(body?.bytes) || 0,
    durationMs: Number(body?.durationMs) || 0,
    totalBytes: Number(body?.totalBytes) || 0,
    totalDurationMs: Number(body?.totalDurationMs) || 0,
    duplicate: Boolean(body?.duplicate),
  };
}

/**
 * finalize 草稿：后端校验块连续 → 拼 16k 单声道 WAV 落 uploads/recordings → 建录音并
 * 入队转写 → 删草稿目录（HTTP 202）。
 * @param {string} captureId
 * @param {{title?: string, projectId?: string, hotwords?: string[], engineId?: string}} [payload]
 * @returns {Promise<{recordingId: string, recording: Record<string, any>}>}
 */
export async function finalizeCapture(captureId, payload = {}) {
  /** @type {Record<string, unknown>} */
  const body = {};
  for (const key of ['title', 'projectId', 'engineId']) {
    const text = String(/** @type {any} */ (payload)?.[key] ?? '').trim();
    if (text) body[key] = text;
  }
  const hotwords = Array.isArray(payload?.hotwords) ? payload.hotwords.filter((h) => String(h ?? '').trim()) : [];
  if (hotwords.length) body.hotwords = hotwords;
  const resp = await request(`/recordings/captures/${encodeURIComponent(String(captureId))}/finalize`, {
    method: 'POST',
    body,
  });
  return {
    recordingId: String(resp?.recordingId ?? ''),
    recording: resp?.recording || null,
  };
}

/**
 * 丢弃草稿（删目录；不产生录音记录）。
 * @param {string} captureId
 * @returns {Promise<void>}
 */
export async function discardCapture(captureId) {
  await request(`/recordings/captures/${encodeURIComponent(String(captureId))}`, { method: 'DELETE' });
}

/**
 * 当前账号未完成的直录草稿（面板挂载时的找回卡数据源）。
 * @returns {Promise<Array<{captureId: string, createdAtMs: number, lastChunkAtMs: number,
 *   durationMs: number, bytes: number, chunkCount: number, sampleRate: number}>>}
 */
export async function listUnfinishedCaptures() {
  const body = await request('/recordings/captures?status=unfinished');
  return Array.isArray(body.captures) ? body.captures : [];
}

// ── 转写引擎域 ──────────────────────────────────────────────────────────────

/**
 * 引擎配置全量读取。
 * @returns {Promise<{
 *   engines: Array<Record<string, any>>, defaultEngineId: string|null,
 *   backupEngineId: string|null, voiceprintThreshold: number, voiceprintMinSpeechS: number,
 * }>}
 */
export async function listRecordingEngines() {
  const body = await request('/recording-engines');
  return {
    engines: Array.isArray(body.engines) ? body.engines : [],
    defaultEngineId: typeof body.defaultEngineId === 'string' ? body.defaultEngineId : null,
    backupEngineId: typeof body.backupEngineId === 'string' ? body.backupEngineId : null,
    voiceprintThreshold: Number(body.voiceprintThreshold) || 0,
    voiceprintMinSpeechS: Number(body.voiceprintMinSpeechS) || 0,
  };
}

/**
 * 新建引擎（patch 体见 `buildEnginePatch`；apiKey 只进密钥库，响应只回 hasKey）。
 * @param {Record<string, unknown>} patch
 * @returns {Promise<Record<string, any>>} 引擎（含 role）
 */
export async function createRecordingEngine(patch) {
  const body = await request('/recording-engines', { method: 'POST', body: patch });
  return body.engine || null;
}

/**
 * 更新引擎（省略 = 保留旧值；显式 null = 清除）。
 * @param {string} id
 * @param {Record<string, unknown>} patch
 * @returns {Promise<Record<string, any>>}
 */
export async function updateRecordingEngine(id, patch) {
  const body = await request(`/recording-engines/${encodeURIComponent(id)}`, { method: 'PUT', body: patch });
  return body.engine || null;
}

/**
 * 删除引擎（删默认/备用时对应槽位由后端清空）。
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteRecordingEngine(id) {
  await request(`/recording-engines/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/**
 * 设默认/备用（两者不可相同；null = 清空该槽位）。
 * @param {{defaultEngineId?: string|null, backupEngineId?: string|null}} roles
 * @returns {Promise<{defaultEngineId: string|null, backupEngineId: string|null}>}
 */
export async function setEngineRoles(roles) {
  const body = await request('/recording-engines/roles', {
    method: 'PUT',
    body: {
      defaultEngineId: roles?.defaultEngineId || null,
      backupEngineId: roles?.backupEngineId || null,
    },
  });
  return {
    defaultEngineId: typeof body.defaultEngineId === 'string' ? body.defaultEngineId : null,
    backupEngineId: typeof body.backupEngineId === 'string' ? body.backupEngineId : null,
  };
}

/**
 * 测试连通：OpenAI 兼容会真发一次短探测并读出实测能力；火山不做在线探测，
 * 返回协议默认能力（「已配置」）。
 * @param {string} id
 * @returns {Promise<{capabilities: Record<string, boolean>, latencyMs: number, detail: string, maxDurationS: number|null, capabilitySource: string}>}
 */
export async function testRecordingEngine(id) {
  const body = await request(`/recording-engines/${encodeURIComponent(id)}/test`, { method: 'POST' });
  const maxDurationS = Number(body.maxDurationS);
  return {
    capabilities: body.capabilities && typeof body.capabilities === 'object' ? body.capabilities : {},
    latencyMs: Number(body.latencyMs) || 0,
    detail: typeof body.detail === 'string' ? body.detail : '',
    maxDurationS: Number.isFinite(maxDurationS) && maxDurationS > 0 ? maxDurationS : null,
    // 能力读数来源（后端 capabilitySource）：'health' = 引擎健康检查；'probe' =
    // 退化为 0.3 秒短音频实测；'' = 老后端没有这个字段（界面按 detail 兜底判断）。
    capabilitySource: body.capabilitySource === 'health' || body.capabilitySource === 'probe'
      ? body.capabilitySource
      : '',
  };
}

/**
 * 声纹比对设置（阈值 0..1、最短说话秒数 0..3600；省略 = 保留）。
 * @param {{voiceprintThreshold?: number, voiceprintMinSpeechS?: number}} patch
 * @returns {Promise<{voiceprintThreshold: number, voiceprintMinSpeechS: number}>}
 */
export async function updateRecordingSettings(patch) {
  const body = await request('/recording-settings', { method: 'PUT', body: patch || {} });
  return {
    voiceprintThreshold: Number(body.voiceprintThreshold) || 0,
    voiceprintMinSpeechS: Number(body.voiceprintMinSpeechS) || 0,
  };
}

// ── 声纹域 ──────────────────────────────────────────────────────────────────

/**
 * 本机声纹库（向量不回传，只回维度）。
 * @returns {Promise<{voiceprints: Array<Record<string, any>>, threshold: number, minSpeechS: number}>}
 */
export async function listVoiceprints() {
  const body = await request('/voiceprints');
  return {
    voiceprints: Array.isArray(body.voiceprints) ? body.voiceprints : [],
    threshold: Number(body.threshold) || 0,
    minSpeechS: Number(body.minSpeechS) || 0,
  };
}

/**
 * 改名一条声纹。
 * @param {string} id
 * @param {string} name
 * @returns {Promise<Record<string, any>>}
 */
export async function renameVoiceprint(id, name) {
  const body = await request(`/voiceprints/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } });
  return body.voiceprint || null;
}

/**
 * 删除一条声纹。
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteVoiceprint(id) {
  await request(`/voiceprints/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ── 转写进度（WS）───────────────────────────────────────────────────────────

/**
 * 订阅转写进度帧（`{type:'recordingUpdated', recording}`）。
 * @param {(frame: {id: string, status: string, progress: number, recording: Record<string, any>}) => void} handler
 * @returns {() => void} 退订
 */
export function subscribeRecordingUpdates(handler) {
  return onMessage('recordingUpdated', (msg) => {
    const frame = parseRecordingFrame(msg);
    if (frame && typeof handler === 'function') handler(frame);
  });
}
