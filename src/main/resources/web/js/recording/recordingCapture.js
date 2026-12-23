// recordingCapture.js — 应用内「开始录音（直录）」的采集核心。
//
// 三条采集路径（按可用性择一，壳内原生桥最优先）：
//
// 0) 壳内原生桥（`openBridgeMicSession`）：独立 App（Capacitor 壳）把控制台页加载在
//    http://<局域网IP>:6138 —— 非安全上下文里 WKWebView/Chromium 不暴露
//    navigator.mediaDevices（getUserMedia 仅限安全上下文），Web 采集全灭，录音页只剩
//    「浏览器不支持」。App 壳的 ShellBridge 原生插件（iOS AVAudioEngine / Android
//    AudioRecord）因此提供 16k 单声道 PCM16 分块采集，方法/事件契约见
//    openBridgeMicSession 注释。桥不存在（普通浏览器 / 旧版 App）⇒ 照旧走下面两条。
//
// 1) 批 2 电脑端直录核心（`startPcmCapture`）：
//    麦克风 → AudioContext(16k 优先) → AudioWorklet（内联 Blob URL 模块；不支持时
//    ScriptProcessor 兜底）→ 主线程累积 16k 单声道 Float32 样本 → 每 5s（80000 样本 /
//    160KB）切一块 16k PCM16 裸字节交给 `onChunk({seq, bytes, samples, durationMs})`。
//    · 计时 = 累计已采样本数 ÷ 16000（单调，不看墙钟；暂停期间不计数）。
//    · 音量 = 每帧 RMS（满幅正弦归一到 1）经平滑后交给 `onLevel(0..1)`。
//    · 暂停 = 暂停期间到达的帧直接丢弃（不计时、不出块）；已累积的半块原样保留，
//      继续后从原偏移续写（块内无样本丢失），nextSeq 连续。
//    纯函数（pcmFloatToPcm16 / pcm16ToBytes / rmsLevel / smoothLevel / samplesToSeconds /
//    resampleLinear / buildWavFromPcmChunks / wavHeaderBytes）单独导出可单测。
//
// 2) 旧 MediaRecorder 链路（`captureSupported` / `startCapture` / `stopCapture` /
//    `cancelCapture` / `pickRecorderFormat` / `blobToWav16k`）：手机端 recordingMobile.js
//    仍在用，批 5 迁移后删除。不要在这条链路上加新功能。
//
// 模块不碰 DOM/i18n：错误码由界面翻译（MIC_DENIED / MIC_UNAVAILABLE /
// CAPTURE_UNSUPPORTED / CAPTURE_FAILED）。

// ── 批 2：PCM 分块采集核心 ─────────────────────────────────────────────────

export const CAPTURE_SAMPLE_RATE = 16000;
export const CAPTURE_CHANNELS = 1;
/** 每块目标 5 秒（16000 * 5 样本；PCM16 = 160000 字节，约 160KB）。 */
export const CHUNK_SAMPLES = CAPTURE_SAMPLE_RATE * 5;
export const CHUNK_BYTES = CHUNK_SAMPLES * 2;
const WORKLET_NAME = 'nebflow-pcm-tap';
const WORKLET_SOURCE = [
  'class NebflowPcmTap extends AudioWorkletProcessor {',
  '  process(inputs) {',
  '    const input = inputs[0];',
  '    const ch = input && input[0];',
  '    if (ch && ch.length) {',
  '      const copy = new Float32Array(ch.length);',
  '      copy.set(ch);',
  '      this.port.postMessage(copy, [copy.buffer]);',
  '    }',
  '    return true;',
  '  }',
  '}',
  "registerProcessor('nebflow-pcm-tap', NebflowPcmTap);",
].join('\n');

/** 当前活动的新核心会话（单槽；防重复起麦）。 */
/** @type {null | any} */
let activePcm = null;

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : (n > 1 ? 1 : n);
}

/**
 * Float32 样本（-1..1，越界裁剪、NaN/Infinity 归零）⇒ PCM16（纯函数）。
 * 负半幅乘 0x8000、正半幅乘 0x7fff，与旧 encodeWavPcm16 逐字节同口径。
 * @param {Float32Array|number[]} samples
 * @returns {Int16Array}
 */
export function pcmFloatToPcm16(samples) {
  const n = samples ? samples.length : 0;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i += 1) {
    let s = Number(samples[i]);
    if (!Number.isFinite(s)) s = 0;
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

/**
 * Int16Array ⇒ 小端 PCM16 字节（纯函数）。
 * @param {Int16Array} int16
 * @returns {Uint8Array}
 */
export function pcm16ToBytes(int16) {
  const n = int16 ? int16.length : 0;
  const out = new Uint8Array(n * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < n; i += 1) dv.setInt16(i * 2, int16[i], true);
  return out;
}

/**
 * 小端 PCM16 字节 ⇒ Float32 样本（-1..1；pcmFloatToPcm16 的逆变换，纯函数）。
 * 负半幅 ÷0x8000、正半幅 ÷0x7fff，与正向编码对称。奇数尾字节丢弃。
 * 消费方：voiceEngine 壳桥腿（桥事件 b64 → 字节 → Float32 → 切片管线）。
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {Float32Array}
 */
export function pcm16BytesToFloat32(bytes) {
  const src = bytes instanceof Uint8Array ? bytes
    : bytes instanceof ArrayBuffer ? new Uint8Array(bytes)
      : new Uint8Array(0);
  const n = Math.floor(src.byteLength / 2);
  const out = new Float32Array(n);
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  for (let i = 0; i < n; i += 1) {
    const s = dv.getInt16(i * 2, true);
    out[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
  }
  return out;
}

/**
 * 一帧音频的 RMS 电平（0..1 纯函数）：静音 = 0；满幅正弦（RMS = 1/√2）≈ 1；
 * 满幅方波/削波夹到 1。空帧/非数 = 0。
 * @param {Float32Array|number[]} samples
 * @returns {number}
 */
export function rmsLevel(samples) {
  const n = samples ? samples.length : 0;
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const s = Number(samples[i]);
    if (!Number.isFinite(s)) continue;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / n);
  return clamp01(rms * Math.SQRT2);
}

/**
 * 电平平滑（纯函数）：上升快（0.5）、回落慢（0.2），无 NaN/越界。
 * @param {number} prev
 * @param {number} raw
 * @returns {number}
 */
export function smoothLevel(prev, raw) {
  const p = clamp01(prev);
  const r = clamp01(raw);
  const k = r > p ? 0.5 : 0.2;
  return clamp01(p + (r - p) * k);
}

/**
 * 样本数 ⇒ 秒（纯函数；可传自定义采样率）。
 * @param {number} samples
 * @param {number} [sampleRate]
 * @returns {number}
 */
export function samplesToSeconds(samples, sampleRate = CAPTURE_SAMPLE_RATE) {
  const n = Number(samples);
  const rate = Number(sampleRate);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(rate) || rate <= 0) return 0;
  return n / rate;
}

/**
 * 线性插值重采样（纯函数；同采样率原样返回拷贝）。AudioContext 拿不到 16k 时兜底。
 * @param {Float32Array} input
 * @param {number} inRate
 * @param {number} outRate
 * @returns {Float32Array}
 */
export function resampleLinear(input, inRate, outRate) {
  const src = input || new Float32Array(0);
  const srcLen = src.length;
  if (!srcLen) return new Float32Array(0);
  if (!Number.isFinite(inRate) || !Number.isFinite(outRate) || inRate <= 0 || outRate <= 0 || inRate === outRate) {
    return new Float32Array(src);
  }
  const outLen = Math.max(1, Math.round(srcLen * outRate / inRate));
  const out = new Float32Array(outLen);
  const ratio = inRate / outRate;
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(srcLen - 1, i0 + 1);
    const frac = pos - i0;
    const a = Number(src[i0]) || 0;
    const b = Number(src[i1]) || 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * 44 字节 RIFF/WAVE 头（PCM16 单声道/多声道；纯函数）。
 * @param {number} dataSize 字节数
 * @param {number} [sampleRate]
 * @param {number} [channels]
 * @returns {Uint8Array}
 */
export function wavHeaderBytes(dataSize, sampleRate = CAPTURE_SAMPLE_RATE, channels = CAPTURE_CHANNELS) {
  const size = Math.max(0, Math.floor(Number(dataSize) || 0));
  const rate = Number(sampleRate) || CAPTURE_SAMPLE_RATE;
  const ch = Math.max(1, Math.floor(Number(channels) || 1));
  const out = new Uint8Array(44);
  const dv = new DataView(out.buffer);
  const ascii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) out[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  dv.setUint32(4, 36 + size, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, ch, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * ch * 2, true);
  dv.setUint16(32, ch * 2, true);
  dv.setUint16(34, 16, true);
  ascii(36, 'data');
  dv.setUint32(40, size, true);
  return out;
}

/**
 * 把若干 PCM16 裸字节块按顺序拼成合法 WAV（纯函数；与后端 finalize 同布局）。
 * @param {Array<Uint8Array|ArrayBuffer|Int16Array>} chunks
 * @param {number} [sampleRate]
 * @param {number} [channels]
 * @returns {Uint8Array}
 */
export function buildWavFromPcmChunks(chunks, sampleRate = CAPTURE_SAMPLE_RATE, channels = CAPTURE_CHANNELS) {
  const parts = (chunks || []).map((c) => {
    if (c instanceof Uint8Array) return c;
    if (c instanceof ArrayBuffer) return new Uint8Array(c);
    if (c && ArrayBuffer.isView(c)) return new Uint8Array(c.buffer, c.byteOffset, c.byteLength);
    return new Uint8Array(0);
  });
  const dataSize = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(44 + dataSize);
  out.set(wavHeaderBytes(dataSize, sampleRate, channels), 0);
  let offset = 44;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** 是否具备批 2 的 PCM 分块采集能力（壳内原生桥，或 getUserMedia + AudioContext）。 */
export function pcmCaptureSupported() {
  if (shellMicBridge()) return true;
  if (typeof navigator === 'undefined' || !navigator.mediaDevices
    || typeof navigator.mediaDevices.getUserMedia !== 'function') return false;
  return !!resolveAudioContextCtor();
}

function resolveAudioContextCtor() {
  if (typeof window !== 'undefined') {
    const win = /** @type {any} */ (window);
    const ctor = win.AudioContext || win.webkitAudioContext;
    if (ctor) return ctor;
  }
  if (typeof AudioContext !== 'undefined') return AudioContext;
  return null;
}

function resolveWorkletNodeCtor() {
  if (typeof window !== 'undefined' && typeof window.AudioWorkletNode === 'function') return window.AudioWorkletNode;
  if (typeof AudioWorkletNode === 'function') return AudioWorkletNode;
  return null;
}

function pcmError(code, message) {
  const err = /** @type {any} */ (new Error(message || code));
  err.code = code;
  return err;
}

// ── 壳内原生麦克风桥（独立 App；App 页面在 http://局域网 非安全上下文）─────────
//
// 契约（ShellBridge 语义 JSON 方法 + Capacitor 事件；原生实现在 mobile/ 两端壳里）：
//   micStart({sampleRate, channels, chunkSamples}) -> {ok:true} | {ok:false, error}
//   micPause() / micResume() / micCancel()         -> {ok:true}
//   micStop()  -> {ok:true, samples, durationS, chunks,
//                  lastChunk?: {seq, samples, durationMs, b64}}  // 最后半块随结果回吐（顺序确定）
//   事件 micChunk {seq, samples, durationMs, b64}                 // 16k 单声道 PCM16 小端裸字节 base64
//        micLevel {level}                                        // 原始 RMS 0..1（约 10Hz，JS 侧平滑）
//        micError {error}                                        // 中断等致命错误（会话即终）
// 与 Web 核心同语义：seq 连续（暂停期间原生不产块）、暂停不计样本、停止补发最后半块。
// 消费方两处：录音面板（startPcmCapture / startCapture）与 voiceEngine 云转写腿
// （聊天语音球；openBridgeMicSession 直连，chunkSamples 传 4000 = 250ms 细粒度段切）。
// 本模块不做任何静态 import，只做运行时特征探测；无桥（普通浏览器/旧版 App）不生效。

/** 桥每块目标样本数：1 秒（16000 样本 = 32KB PCM16 → base64 ~43KB，桥消息保持轻量）。 */
export const BRIDGE_CHUNK_SAMPLES = CAPTURE_SAMPLE_RATE;

/** 取壳内原生麦克风桥（存在且具备 micStart 才算）；无壳/旧版 App 返回 null。 */
export function shellMicBridge() {
  if (typeof window === 'undefined') return null;
  const cap = window.Capacitor;
  const plugin = cap && cap.Plugins ? cap.Plugins.ShellBridge : null;
  return plugin && typeof plugin.micStart === 'function' ? plugin : null;
}

/**
 * 独立 App 壳在跑、但壳里没有原生麦克风桥（0.4.0 (2) 等旧版 App）：页面又在
 * http://局域网 非安全上下文里 ⇒ Web 采集同样起不来，升级壳之前应用内录音必然
 * 失败。抛错方用 LEGACY_SHELL 区分于普通浏览器的 CAPTURE_UNSUPPORTED，让用户
 * 看到真因（升级 App）而不是「浏览器不支持」。普通浏览器（无 Capacitor）不算。
 */
export function standShellWithoutMicBridge() {
  if (typeof window === 'undefined') return false;
  return !!window.Capacitor && !shellMicBridge();
}

/** base64 → 字节（WKWebView / Chromium / Node 16+ 都有 atob）。 */
function b64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}

/** 原生错误串 → 页面错误码（与 Web getUserMedia 的映射同面：MIC_DENIED / MIC_UNAVAILABLE / CAPTURE_FAILED）。 */
function bridgeMicErrorCode(err) {
  const s = String((err && (err.error || err.message)) || err || '').toLowerCase();
  if (s.includes('permission') || s.includes('denied')) return 'MIC_DENIED';
  if (s.includes('unavailable')) return 'MIC_UNAVAILABLE';
  return 'CAPTURE_FAILED';
}

/** 壳桥调用结果解包（个别桥实现会包一层 {value}）。 */
async function unwrapBridgeResult(p) {
  const r = await Promise.resolve(p);
  if (r && typeof r === 'object' && 'value' in r && r.value && typeof r.value === 'object') return r.value;
  return r;
}

/**
 * 打开壳内原生直录会话（表面与 Web 核心会话完全一致；`source: 'bridge'`）。
 * 消费方：录音面板（新核心 `startPcmCapture` / 旧链路 `startCapture`）与
 * voiceEngine 云转写腿（聊天语音球，同一套 ShellBridge mic* 契约，不另设第二接口）。
 *
 * 时序约定：micStop 调用后、resolve 前在途的 micChunk 事件照常转发与计数；micStop
 * 结果里的最后半块（lastChunk）按 onChunk 补发后再返回，onChunk 总产出与返回的
 * totals 一致。resolve 之后移除全部监听，迟到的边界事件按丢弃处理（草稿字节以已
 * 转发为准，与 totals 最多差边界上 ≤1 块）。
 *
 * @param {{
 *   onChunk?: (chunk: {seq: number, bytes: Uint8Array, samples: number, durationMs: number}) => void,
 *   onLevel?: (level: number) => void,
 *   onState?: (state: {paused: boolean}) => void,
 *   onError?: (err: any) => void,
 *   chunkSamples?: number,
 * }} [opts]
 */
export async function openBridgeMicSession(opts = {}) {
  const bridge = shellMicBridge();
  if (!bridge) throw pcmError('CAPTURE_UNSUPPORTED', 'shell mic bridge is unavailable');
  const onChunk = typeof opts.onChunk === 'function' ? opts.onChunk : () => {};
  const onLevel = typeof opts.onLevel === 'function' ? opts.onLevel : () => {};
  const onState = typeof opts.onState === 'function' ? opts.onState : () => {};
  const onError = typeof opts.onError === 'function' ? opts.onError : () => {};
  const chunkSamples = Math.max(160, Math.floor(Number(opts.chunkSamples) || BRIDGE_CHUNK_SAMPLES));
  const started = await unwrapBridgeResult(bridge.micStart({
    sampleRate: CAPTURE_SAMPLE_RATE,
    channels: 1,
    chunkSamples,
  }));
  if (!started || started.ok === false) {
    throw pcmError(bridgeMicErrorCode(started && started.error), String((started && started.error) || 'microphone unavailable'));
  }

  let samples = 0;
  let level = 0;
  let paused = false;
  let finalized = false;
  let stopPromise = null;
  /** @type {Promise<any>[]} */
  const handles = [];
  const trackListener = (ev, fn) => {
    if (typeof bridge.addListener !== 'function') return;
    try { handles.push(Promise.resolve(bridge.addListener(ev, fn))); } catch { /* 桥不可监听 ⇒ 无块，停时按空录音处理 */ }
  };
  const removeListeners = () => {
    for (const h of handles.splice(0)) {
      Promise.resolve(h)
        .then((x) => { try { if (x && typeof x.remove === 'function') x.remove(); } catch { /* ignore */ } })
        .catch(() => { /* ignore */ });
    }
  };

  const chunkFromPayload = (data) => {
    const seq = Math.floor(Number(data && data.seq));
    if (!Number.isFinite(seq) || seq < 0) return null;
    const count = Math.max(0, Math.floor(Number(data && data.samples) || 0));
    let bytes;
    try {
      bytes = b64ToBytes(data && data.b64);
    } catch (err) {
      try { onError(err); } catch { /* ignore */ }
      return null;
    }
    return { seq, bytes, samples: count, durationMs: Math.round(samplesToSeconds(count) * 1000) };
  };
  const forward = (data) => {
    if (finalized) return; // micStop resolve 之后的迟到事件：丢弃（见时序约定）
    const chunk = chunkFromPayload(data);
    if (!chunk) return;
    samples += chunk.samples;
    try { onChunk(chunk); } catch (err) { try { onError(err); } catch { /* ignore */ } }
  };
  trackListener('micChunk', (data) => forward(data));
  trackListener('micLevel', (data) => {
    if (finalized || paused) return;
    level = smoothLevel(level, clamp01(Number(data && data.level) || 0));
    try { onLevel(level); } catch { /* ignore */ }
  });
  trackListener('micError', (data) => {
    if (finalized) return;
    finalized = true;
    removeListeners();
    if (activePcm === session) activePcm = null;
    try { bridge.micCancel(); } catch { /* ignore */ }
    try { onError(pcmError(bridgeMicErrorCode(data && data.error), String((data && data.error) || 'microphone interrupted'))); } catch { /* ignore */ }
  });

  const session = {
    kind: 'pcm',
    source: 'bridge',
    inputRate: CAPTURE_SAMPLE_RATE,
    sampleRate: CAPTURE_SAMPLE_RATE,
    pause() {
      if (finalized || paused) return;
      paused = true;
      level = 0;
      try { bridge.micPause(); } catch { /* 原生不停流 ⇒ 暂停退化为继续计数（字节/时长仍一致） */ }
      try { onLevel(0); } catch { /* ignore */ }
      try { onState({ paused: true }); } catch { /* ignore */ }
    },
    resume() {
      if (finalized || !paused) return;
      paused = false;
      try { bridge.micResume(); } catch { /* ignore */ }
      try { onState({ paused: false }); } catch { /* ignore */ }
    },
    isPaused() { return paused; },
    elapsedS() { return samplesToSeconds(samples); },
    totalSamples() { return samples; },
    async stop() {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        // 先等原生结果：等待期间的在途 micChunk 照常转发（finalized 还没置位）。
        let result = null;
        try { result = await unwrapBridgeResult(bridge.micStop()); } catch { result = null; }
        finalized = true;
        removeListeners();
        if (activePcm === session) activePcm = null;
        const last = result && result.lastChunk ? chunkFromPayload(result.lastChunk) : null;
        if (last) {
          samples += last.samples;
          try { onChunk(last); } catch (err) { try { onError(err); } catch { /* ignore */ } }
        }
        const total = Math.max(0, Math.floor(Number(result && result.samples) || 0)) || samples;
        return {
          samples: total,
          durationS: samplesToSeconds(total),
          chunks: Math.max(0, Math.floor(Number(result && result.chunks) || 0)),
        };
      })();
      return stopPromise;
    },
    cancel() {
      if (stopPromise) return; // 已在收尾
      finalized = true;
      removeListeners();
      if (activePcm === session) activePcm = null;
      try { bridge.micCancel(); } catch { /* ignore */ }
    },
  };
  return session;
}

/**
 * 建立采集链路：优先 AudioWorklet（内联模块），失败/不支持时退回 ScriptProcessor。
 * @param {any} ctx
 * @param {any} source
 * @param {(frame: Float32Array) => void} onFrame
 */
async function attachAudioTap(ctx, source, onFrame) {
  const WorkletNodeCtor = resolveWorkletNodeCtor();
  const canWorklet = !!(
    WorkletNodeCtor
    && ctx.audioWorklet
    && typeof ctx.audioWorklet.addModule === 'function'
    && typeof Blob !== 'undefined'
    && typeof URL !== 'undefined'
    && typeof URL.createObjectURL === 'function'
  );
  if (canWorklet) {
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      const node = new WorkletNodeCtor(ctx, WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
      });
      if (!node || !node.port || typeof node.port.postMessage !== 'function') {
        throw new Error('worklet node port unavailable');
      }
      node.port.onmessage = (ev) => {
        const data = ev && ev.data;
        if (data && typeof data.length === 'number') onFrame(data);
      };
      source.connect(node);
      if (typeof node.connect === 'function' && ctx.destination) node.connect(ctx.destination);
      return { kind: 'worklet', node };
    } catch {
      // 退回 ScriptProcessor（不让 Worklet 的兼容问题打断录音）。
    } finally {
      if (url) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
    }
  }
  if (typeof ctx.createScriptProcessor === 'function') {
    const node = ctx.createScriptProcessor(4096, 1, 1);
    node.onaudioprocess = (ev) => {
      const buf = ev && ev.inputBuffer;
      if (!buf || typeof buf.getChannelData !== 'function') return;
      onFrame(buf.getChannelData(0));
    };
    source.connect(node);
    if (ctx.destination) node.connect(ctx.destination);
    return { kind: 'script', node };
  }
  throw pcmError('CAPTURE_UNSUPPORTED', 'neither AudioWorklet nor ScriptProcessor is available');
}

/**
 * 开始批 2 的 PCM 分块直录。
 *
 * @param {{
 *   onChunk?: (chunk: {seq: number, bytes: Uint8Array, samples: number, durationMs: number}) => void,
 *   onLevel?: (level: number) => void,
 *   onState?: (state: {paused: boolean}) => void,
 *   onError?: (err: any) => void,
 *   chunkSamples?: number,
 * }} [opts]
 * @returns {Promise<{pause: () => void, resume: () => void, stop: () => Promise<{samples: number, durationS: number, chunks: number}>, cancel: () => void, isPaused: () => boolean, elapsedS: () => number, totalSamples: () => number}>}
 */
export async function startPcmCapture(opts = {}) {
  if (activePcm) return activePcm;
  const onChunk = typeof opts.onChunk === 'function' ? opts.onChunk : () => {};
  const onLevel = typeof opts.onLevel === 'function' ? opts.onLevel : () => {};
  const onState = typeof opts.onState === 'function' ? opts.onState : () => {};
  const onError = typeof opts.onError === 'function' ? opts.onError : () => {};
  const chunkSamples = Math.max(160, Math.floor(Number(opts.chunkSamples) || CHUNK_SAMPLES));
  // 壳内（独立 App）⇒ 原生桥优先：控制台页在 http://局域网 非安全上下文里
  // navigator.mediaDevices 不存在，Web 路径起不来。桥块长固定 1s（BRIDGE_CHUNK_SAMPLES）。
  if (shellMicBridge()) {
    const bridgeSession = await openBridgeMicSession({ onChunk, onLevel, onState, onError });
    activePcm = bridgeSession;
    return bridgeSession;
  }
  const AudioCtxCtor = resolveAudioContextCtor();
  if (!pcmCaptureSupported() || !AudioCtxCtor) {
    // 旧版 App（壳在、桥不在）：非安全上下文里 Web 采集起不来，唯一出路是升级壳——报真因。
    if (standShellWithoutMicBridge()) {
      throw pcmError('LEGACY_SHELL', 'stand app lacks the native mic bridge; update the app');
    }
    throw pcmError('CAPTURE_UNSUPPORTED', 'microphone capture is not supported in this browser');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (err) {
    const name = String(err && /** @type {any} */ (err).name || '');
    const code = name === 'NotAllowedError' || name === 'SecurityError' ? 'MIC_DENIED' : 'MIC_UNAVAILABLE';
    throw pcmError(code, String(err && /** @type {any} */ (err).message || 'microphone unavailable'));
  }
  let ctx;
  try {
    try {
      ctx = new AudioCtxCtor({ sampleRate: CAPTURE_SAMPLE_RATE });
    } catch {
      ctx = new AudioCtxCtor();
    }
  } catch (err) {
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    throw pcmError('CAPTURE_FAILED', String(err && /** @type {any} */ (err).message || 'AudioContext init failed'));
  }
  const inputRate = Number(ctx.sampleRate) > 0 ? Number(ctx.sampleRate) : CAPTURE_SAMPLE_RATE;
  let source;
  try {
    source = ctx.createMediaStreamSource(stream);
  } catch (err) {
    try { await ctx.close(); } catch { /* ignore */ }
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    throw pcmError('CAPTURE_FAILED', String(err && /** @type {any} */ (err).message || 'media source init failed'));
  }

  let samples = 0;
  let nextSeq = 0;
  let block = new Float32Array(chunkSamples);
  let blockFill = 0;
  let level = 0;
  let paused = false;
  let stopped = false;
  /** @type {any} */
  let tap = null;

  const emitBlock = () => {
    if (blockFill <= 0) return;
    const slice = block.subarray(0, blockFill);
    const bytes = pcm16ToBytes(pcmFloatToPcm16(slice));
    const len = blockFill;
    blockFill = 0;
    if (block.length !== chunkSamples) block = new Float32Array(chunkSamples);
    const chunk = {
      seq: nextSeq,
      bytes,
      samples: len,
      durationMs: Math.round(samplesToSeconds(len) * 1000),
    };
    nextSeq += 1;
    try { onChunk(chunk); } catch (err) { try { onError(err); } catch { /* ignore */ } }
  };

  const handleFrame = (incoming) => {
    if (stopped || paused) return;
    const raw = incoming && typeof incoming.length === 'number' ? incoming : null;
    if (!raw || !raw.length) return;
    let at16k;
    if (inputRate === CAPTURE_SAMPLE_RATE) {
      at16k = raw instanceof Float32Array ? raw : Float32Array.from(raw);
    } else {
      at16k = resampleLinear(raw, inputRate, CAPTURE_SAMPLE_RATE);
    }
    level = smoothLevel(level, rmsLevel(at16k));
    try { onLevel(level); } catch { /* ignore */ }
    let offset = 0;
    while (offset < at16k.length) {
      const room = chunkSamples - blockFill;
      const take = Math.min(room, at16k.length - offset);
      for (let i = 0; i < take; i += 1) block[blockFill + i] = at16k[offset + i];
      blockFill += take;
      samples += take;
      offset += take;
      if (blockFill >= chunkSamples) emitBlock();
    }
  };

  try {
    tap = await attachAudioTap(ctx, source, handleFrame);
  } catch (err) {
    try { await ctx.close(); } catch { /* ignore */ }
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    throw err && /** @type {any} */ (err).code ? err : pcmError('CAPTURE_FAILED', String(err && /** @type {any} */ (err).message || 'audio tap init failed'));
  }

  const teardown = async () => {
    try { if (tap && tap.node) { if (tap.node.port) tap.node.port.onmessage = null; if (tap.node.onaudioprocess !== undefined) tap.node.onaudioprocess = null; } } catch { /* ignore */ }
    try { if (tap && tap.node && typeof tap.node.disconnect === 'function') tap.node.disconnect(); } catch { /* ignore */ }
    try { if (source && typeof source.disconnect === 'function') source.disconnect(); } catch { /* ignore */ }
    try { stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
    try { if (ctx && typeof ctx.close === 'function') await ctx.close(); } catch { /* ignore */ }
  };

  /** @type {Promise<{samples: number, durationS: number, chunks: number}> | null} */
  let stopPromise = null;
  const session = {
    kind: 'pcm',
    inputRate,
    sampleRate: CAPTURE_SAMPLE_RATE,
    pause() {
      if (stopped || paused) return;
      paused = true;
      level = 0;
      try { onLevel(0); } catch { /* ignore */ }
      try { onState({ paused: true }); } catch { /* ignore */ }
    },
    resume() {
      if (stopped || !paused) return;
      paused = false;
      try { onState({ paused: false }); } catch { /* ignore */ }
    },
    isPaused() { return paused; },
    elapsedS() { return samplesToSeconds(samples); },
    totalSamples() { return samples; },
    async stop() {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        if (!stopped) {
          stopped = true;
          emitBlock();
          await teardown();
          if (activePcm === session) activePcm = null;
        }
        return { samples, durationS: samplesToSeconds(samples), chunks: nextSeq };
      })();
      return stopPromise;
    },
    cancel() {
      if (stopped) return;
      stopped = true;
      blockFill = 0;
      if (activePcm === session) activePcm = null;
      void teardown();
    },
  };
  activePcm = session;
  return session;
}

/** 是否有一个批 2 PCM 采集会话在跑（不含已停止）。 */
export function isPcmCapturing() {
  return !!activePcm;
}

/** 取消当前批 2 PCM 会话（测试/异常收尾用）。 */
export function cancelPcmCapture() {
  const s = activePcm;
  if (!s) return;
  try { s.cancel(); } catch { /* ignore */ }
  activePcm = null;
}

// ── 批 2 兼容：旧 MediaRecorder 链路（手机端 recordingMobile.js 仍在用；批 5 删除）──
// 壳内（ShellBridge 桥存在）自动改走原生采集（startBridgeLegacyCapture）：
// App 的页面在非安全上下文里没有 navigator.mediaDevices，MediaRecorder 链路本就起不来。

/** @type {null | {stream: MediaStream, recorder: any, chunks: Blob[], mimeType: string, ext: string, startedAtMs: number, stopPromise: Promise<any>|null}} */
let active = null;

function captureError(code, message) {
  const err = /** @type {any} */ (new Error(message || code));
  err.code = code;
  return err;
}

/** 是否具备旧直录能力（壳内原生桥，或 getUserMedia + MediaRecorder；手机端旧链路）。 */
export function captureSupported() {
  if (shellMicBridge()) return true;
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

/** 是否正在录音（旧链路）。 */
export function isCapturing() {
  return !!active;
}

/** 已录秒数（旧链路；未在录 = 0）。新核心请用会话的 elapsedS()。 */
export function captureElapsedS() {
  return active ? Math.max(0, (Date.now() - active.startedAtMs) / 1000) : 0;
}

/** 旧链路的壳桥会话：原生 16k PCM16 分块在手边累积，stop 时拼 WAV（无 MediaRecorder）。 */
async function startBridgeLegacyCapture() {
  const cap = {
    kind: 'bridge',
    session: null,
    /** @type {Uint8Array[]} */
    chunks: [],
    mimeType: 'audio/wav',
    ext: 'wav',
    startedAtMs: Date.now(),
    stopPromise: /** @type {Promise<any>|null} */ (null),
  };
  cap.session = await openBridgeMicSession({
    onChunk: (chunk) => { cap.chunks.push(chunk.bytes); },
    onError: () => { /* 会话中断：已到手的块照旧，stop 时按部分音频收尾 */ },
  });
  active = cap;
}

/**
 * 开始直录（旧 MediaRecorder 链路，手机端仍在用）。
 * @returns {Promise<{startedAtMs: number}>}
 */
export async function startCapture() {
  if (active) return { startedAtMs: active.startedAtMs };
  if (!captureSupported()) {
    // 旧版 App（壳在、桥不在）：报 LEGACY_SHELL 让界面引导升级，而非「浏览器不支持」。
    if (standShellWithoutMicBridge()) {
      throw captureError('LEGACY_SHELL', 'stand app lacks the native mic bridge; update the app');
    }
    throw captureError('CAPTURE_UNSUPPORTED', 'microphone capture is not supported in this browser');
  }
  if (shellMicBridge()) {
    await startBridgeLegacyCapture();
    return { startedAtMs: active.startedAtMs };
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
 * 停止旧链路直录并返回可上传的音频文件。
 * @returns {Promise<null | {blob: Blob, filename: string, mimeType: string, durationS: number}>}
 */
export async function stopCapture() {
  const cap = active;
  if (!cap) return null;
  if (cap.kind === 'bridge') return stopBridgeLegacyCapture(cap);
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

/** 取消旧链路直录（丢弃已采数据，释放麦克风）。 */
export function cancelCapture() {
  const cap = active;
  if (!cap) return;
  active = null;
  if (cap.kind === 'bridge') {
    try { cap.session.cancel(); } catch { /* ignore */ }
    return;
  }
  try { if (cap.recorder.state !== 'inactive') cap.recorder.stop(); } catch { /* ignore */ }
  try { cap.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } }); } catch { /* ignore */ }
}

/** 旧链路壳桥收尾：把累积的 16k PCM16 块拼成 WAV（已是目标格式，跳过 blobToWav16k 重解码）。 */
function stopBridgeLegacyCapture(cap) {
  if (cap.stopPromise) return cap.stopPromise;
  cap.stopPromise = (async () => {
    let totals = null;
    try {
      totals = await cap.session.stop();
    } finally {
      if (active === cap) active = null;
    }
    if (!cap.chunks.length) {
      throw captureError('CAPTURE_FAILED', 'empty recording');
    }
    const wav = buildWavFromPcmChunks(cap.chunks);
    return {
      blob: new Blob([wav], { type: 'audio/wav' }),
      filename: `recording-${fileStamp(new Date(cap.startedAtMs))}.wav`,
      mimeType: 'audio/wav',
      durationS: totals ? totals.durationS : Math.max(0, (Date.now() - cap.startedAtMs) / 1000),
    };
  })();
  return cap.stopPromise;
}

/**
 * PCM16 WAV 封装（纯函数，可单测）：16-bit 单声道。
 * @param {Float32Array|number[]} samples -1..1
 * @param {number} sampleRate
 * @returns {Uint8Array}
 */
export function encodeWavPcm16(samples, sampleRate) {
  const pcm = pcmFloatToPcm16(samples);
  const dataSize = pcm.length * 2;
  const out = new Uint8Array(44 + dataSize);
  out.set(wavHeaderBytes(dataSize, sampleRate, 1), 0);
  const dv = new DataView(out.buffer);
  let offset = 44;
  for (let i = 0; i < pcm.length; i += 1, offset += 2) dv.setInt16(offset, pcm[i], true);
  return out;
}

/**
 * 任意浏览器可解码的容器（webm/mp4/ogg）→ 16kHz 单声道 PCM16 WAV Blob（旧链路）。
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
  const rate = CAPTURE_SAMPLE_RATE;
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
