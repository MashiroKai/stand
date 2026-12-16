// recordingCapture.js — 应用内「开始录音（直录）」：浏览器麦克风采集 → 16k 单声道 WAV。
//
// 直录产出统一为 WAV（PCM16，16kHz 单声道）——与导入链路的白名单直通格式同源，
// 不依赖本机 ffmpeg。MediaRecorder 只在浏览器内用作采集容器（webm/mp4 均可被
// decodeAudioData 解码），随后经 OfflineAudioContext 重采样到 16k 并封装 WAV；
// 浏览器解码失败时退回上传原始容器（后端按 webm/m4a 转码兜底）。
//
// 模块不碰 DOM/i18n：错误码由界面翻译（MIC_DENIED / MIC_UNAVAILABLE /
// CAPTURE_UNSUPPORTED / CAPTURE_FAILED）。

/** @type {null | {stream: MediaStream, recorder: any, chunks: Blob[], mimeType: string, ext: string, startedAtMs: number, stopPromise: Promise<any>|null}} */
let active = null;

function captureError(code, message) {
  const err = /** @type {any} */ (new Error(message || code));
  err.code = code;
  return err;
}

/** 浏览器是否具备直录能力（getUserMedia + MediaRecorder）。 */
export function captureSupported() {
  return typeof navigator !== 'undefined'
    && !!navigator.mediaDevices
    && typeof navigator.mediaDevices.getUserMedia === 'function'
    && typeof MediaRecorder !== 'undefined';
}

/** 选容器格式（MediaRecorder 支持的优先级：webm/opus → webm → mp4 → ogg）。 */
export function pickRecorderFormat() {
  const candidates = [
    ['audio/webm;codecs=opus', 'webm'],
    ['audio/webm', 'webm'],
    ['audio/mp4', 'm4a'],
    ['audio/ogg;codecs=opus', 'ogg'],
  ];
  if (typeof MediaRecorder === 'undefined') return { mimeType: '', ext: 'webm' };
  for (const [mimeType, ext] of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mimeType)) return { mimeType, ext };
    } catch { /* 老浏览器无 isTypeSupported：继续下一档 */ }
  }
  return { mimeType: '', ext: 'webm' };
}

/** 是否正在录音。 */
export function isCapturing() {
  return !!active;
}

/** 已录秒数（未在录 = 0）。 */
export function captureElapsedS() {
  return active ? Math.max(0, (Date.now() - active.startedAtMs) / 1000) : 0;
}

/**
 * 开始直录（申请麦克风权限 + 起 MediaRecorder）。
 * @returns {Promise<{startedAtMs: number}>}
 */
export async function startCapture() {
  if (active) return { startedAtMs: active.startedAtMs };
  if (!captureSupported()) {
    throw captureError('CAPTURE_UNSUPPORTED', 'microphone capture is not supported in this browser');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (err) {
    const name = String(err && /** @type {any} */ (err).name || '');
    const code = name === 'NotAllowedError' || name === 'SecurityError' ? 'MIC_DENIED' : 'MIC_UNAVAILABLE';
    throw captureError(code, String(err && /** @type {any} */ (err).message || 'microphone unavailable'));
  }
  const fmt = pickRecorderFormat();
  let recorder;
  try {
    recorder = fmt.mimeType ? new MediaRecorder(stream, { mimeType: fmt.mimeType }) : new MediaRecorder(stream);
  } catch (err) {
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    throw captureError('CAPTURE_FAILED', String(err && /** @type {any} */ (err).message || 'recorder init failed'));
  }
  const cap = {
    stream,
    recorder,
    /** @type {Blob[]} */
    chunks: [],
    mimeType: String(recorder.mimeType || fmt.mimeType || 'audio/webm'),
    ext: fmt.ext || 'webm',
    startedAtMs: Date.now(),
    stopPromise: /** @type {Promise<any>|null} */ (null),
  };
  recorder.ondataavailable = (ev) => {
    if (ev && ev.data && ev.data.size) cap.chunks.push(ev.data);
  };
  try {
    recorder.start(1000);
  } catch (err) {
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    throw captureError('CAPTURE_FAILED', String(err && /** @type {any} */ (err).message || 'recorder start failed'));
  }
  active = cap;
  return { startedAtMs: cap.startedAtMs };
}

/**
 * 停止直录并返回可上传的音频文件。
 * @returns {Promise<null | {blob: Blob, filename: string, mimeType: string, durationS: number}>}
 */
export async function stopCapture() {
  const cap = active;
  if (!cap) return null;
  if (cap.stopPromise) return cap.stopPromise;
  cap.stopPromise = new Promise((resolve, reject) => {
    let settled = false;
    const finish = async () => {
      if (settled) return;
      settled = true;
      if (active === cap) active = null;
      try { cap.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
      const rawType = String(cap.mimeType || 'audio/webm');
      const rawBlob = new Blob(cap.chunks, { type: rawType.split(';')[0] || 'audio/webm' });
      if (!rawBlob.size) {
        reject(captureError('CAPTURE_FAILED', 'empty recording'));
        return;
      }
      const stamp = fileStamp(new Date(cap.startedAtMs));
      const durationS = Math.max(0, (Date.now() - cap.startedAtMs) / 1000);
      try {
        const wav = await blobToWav16k(rawBlob);
        resolve({ blob: wav, filename: `recording-${stamp}.wav`, mimeType: 'audio/wav', durationS });
      } catch {
        // 浏览器解码不了容器 ⇒ 原样上传，后端按 webm/m4a 转码（需本机 ffmpeg）。
        const ext = cap.ext || (rawType.includes('mp4') ? 'm4a' : 'webm');
        const mime = ext === 'webm' ? 'audio/webm' : (ext === 'm4a' ? 'audio/mp4' : rawType);
        resolve({ blob: new Blob([rawBlob], { type: mime }), filename: `recording-${stamp}.${ext}`, mimeType: mime, durationS });
      }
    };
    cap.recorder.onstop = () => { void finish(); };
    cap.recorder.onerror = () => {
      if (settled) return;
      settled = true;
      if (active === cap) active = null;
      try { cap.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
      reject(captureError('CAPTURE_FAILED', 'recorder error'));
    };
    try {
      if (cap.recorder.state !== 'inactive') cap.recorder.stop();
      else void finish();
    } catch {
      void finish();
    }
  });
  return cap.stopPromise;
}

/** 取消直录（丢弃已采数据，释放麦克风）。 */
export function cancelCapture() {
  const cap = active;
  if (!cap) return;
  active = null;
  try { if (cap.recorder.state !== 'inactive') cap.recorder.stop(); } catch { /* ignore */ }
  try { cap.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
}

/**
 * PCM16 WAV 封装（纯函数，可单测）：16-bit 单声道。
 * @param {Float32Array|number[]} samples -1..1
 * @param {number} sampleRate
 * @returns {Uint8Array}
 */
export function encodeWavPcm16(samples, sampleRate) {
  const n = samples ? samples.length : 0;
  const dataSize = n * 2;
  const out = new Uint8Array(44 + dataSize);
  const dv = new DataView(out.buffer);
  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) out[offset + i] = text.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true); // byteRate
  dv.setUint16(32, 2, true); // blockAlign
  dv.setUint16(34, 16, true); // bits
  writeAscii(36, 'data');
  dv.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < n; i += 1, offset += 2) {
    let s = Number(samples[i]) || 0;
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    dv.setInt16(offset, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return out;
}

/**
 * 任意浏览器可解码的容器（webm/mp4/ogg）→ 16kHz 单声道 PCM16 WAV Blob。
 * @param {Blob} blob
 * @returns {Promise<Blob>}
 */
export async function blobToWav16k(blob) {
  const buf = await blob.arrayBuffer();
  const AudioCtx = /** @type {any} */ (window).AudioContext || /** @type {any} */ (window).webkitAudioContext;
  if (!AudioCtx) throw new Error('AudioContext unavailable');
  const actx = new AudioCtx();
  let decoded;
  try {
    decoded = await actx.decodeAudioData(buf.slice(0));
  } finally {
    try { await actx.close(); } catch { /* ignore */ }
  }
  const OFF = /** @type {any} */ (window).OfflineAudioContext || /** @type {any} */ (window).webkitOfflineAudioContext;
  if (!OFF) throw new Error('OfflineAudioContext unavailable');
  const rate = 16000;
  const frames = Math.max(1, Math.ceil(Number(decoded.duration || 0) * rate));
  const off = new OFF(1, frames, rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start(0);
  const rendered = await off.startRendering();
  const samples = rendered.getChannelData(0);
  return new Blob([encodeWavPcm16(samples, rate)], { type: 'audio/wav' });
}

/** 文件时间戳（本地时区，`YYYYMMDD-HHMMSS`）。 */
export function fileStamp(d) {
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 录音默认标题的时间戳（本地时区，`YYYY-MM-DD HH:mm`）。 */
export function titleStamp(d) {
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
