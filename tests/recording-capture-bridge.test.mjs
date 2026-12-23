// tests/recording-capture-bridge.test.mjs — 壳内原生麦克风桥（ShellBridge mic*）适配单测。
//
// 背景：独立 App 的控制台页在 http://<局域网IP>:6138（非安全上下文）里没有
// navigator.mediaDevices，Web 采集全灭；ShellBridge 原生桥（iOS AVAudioEngine /
// Android AudioRecord）补 16k PCM16 分块采集。这里用 fake 桥验证：
//   · 探测（shellMicBridge / pcmCaptureSupported / captureSupported）与旧版 App 降级
//   · 新核心 startPcmCapture 走桥：chunk 解码、seq/样本/时长、暂停、stop 回吐最后半块
//   · 旧链路 startCapture/stopCapture 走桥：拼 16k WAV、错误码映射（权限拒绝等）
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BRIDGE_CHUNK_SAMPLES,
  CAPTURE_SAMPLE_RATE,
  cancelCapture, captureElapsedS, captureSupported, isCapturing,
  cancelPcmCapture, isPcmCapturing, openBridgeMicSession, pcm16BytesToFloat32,
  pcmFloatToPcm16, pcm16ToBytes, pcmCaptureSupported, startPcmCapture,
  shellMicBridge, standShellWithoutMicBridge, startCapture, stopCapture,
} from '../src/main/resources/web/js/recording/recordingCapture.js';

const bytesToB64 = (bytes) => Buffer.from(bytes).toString('base64');

/** 构造 fake 壳桥插件：micStart 后可用 emit() 推 micChunk/micLevel 事件。 */
function makeFakeBridge() {
  const listeners = new Map();
  const calls = [];
  const state = { started: false, paused: false, chunkSamples: 0, sampleRate: 0 };
  let seq = 0;
  const plugin = {
    micStart: async (opts) => {
      calls.push(['micStart', opts]);
      if (state.started) return { ok: false, error: 'busy' };
      state.started = true;
      state.chunkSamples = Number(opts && opts.chunkSamples) || 0;
      state.sampleRate = Number(opts && opts.sampleRate) || 0;
      return { ok: true };
    },
    micPause: async () => { calls.push(['micPause']); state.paused = true; return { ok: true }; },
    micResume: async () => { calls.push(['micResume']); state.paused = false; return { ok: true }; },
    micStop: async () => {
      calls.push(['micStop']);
      const pending = state.pending || null;
      state.pending = null;
      state.started = false;
      return {
        ok: true,
        samples: state.samples,
        durationS: state.samples / CAPTURE_SAMPLE_RATE,
        chunks: seq,
        ...(pending ? { lastChunk: pending } : {}),
      };
    },
    micCancel: async () => { calls.push(['micCancel']); state.started = false; state.pending = null; return { ok: true }; },
    addListener: (ev, fn) => {
      const arr = listeners.get(ev) || [];
      arr.push(fn);
      listeners.set(ev, arr);
      return Promise.resolve({ remove: () => { const a = listeners.get(ev) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } });
    },
  };
  const emit = (ev, data) => { for (const fn of listeners.get(ev) || []) fn(data); };
  /** 推一块 1s 静音/正弦 PCM16 块。 */
  const pushChunk = ({ samples = CAPTURE_SAMPLE_RATE, last = false } = {}) => {
    const payload = { seq, samples, durationMs: Math.round((samples / CAPTURE_SAMPLE_RATE) * 1000), b64: bytesToB64(new Uint8Array(samples * 2).fill(7)) };
    seq += 1;
    state.samples = (state.samples || 0) + samples;
    if (last) state.pending = payload;
    else emit('micChunk', payload);
    return payload;
  };
  const listenerCount = (ev) => (listeners.get(ev) || []).length;
  return { plugin, emit, pushChunk, state, calls, listenerCount };
}

function installShell(bridge) {
  globalThis.window = {
    Capacitor: bridge ? { Plugins: { ShellBridge: bridge } } : undefined,
  };
}

function uninstallShell() {
  delete globalThis.window;
}

test('shellMicBridge：无壳/旧版 App（缺 micStart）探测为 null，带 micStart 的插件对象才算桥', () => {
  uninstallShell();
  assert.equal(shellMicBridge(), null);
  installShell(null);
  assert.equal(shellMicBridge(), null);
  installShell({ micStart: () => {} });
  assert.equal(typeof shellMicBridge().micStart, 'function');
  installShell({}); // 旧版 ShellBridge 只有 info/probe/checkUpdate
  assert.equal(shellMicBridge(), null);
  uninstallShell();
});

test('能力探测：有桥 ⇒ pcmCaptureSupported / captureSupported 为真，且无需 getUserMedia/AudioContext', () => {
  uninstallShell();
  assert.equal(pcmCaptureSupported(), false);
  assert.equal(captureSupported(), false);
  installShell({ micStart: () => {} });
  assert.equal(pcmCaptureSupported(), true);
  assert.equal(captureSupported(), true);
  uninstallShell();
});

test('startPcmCapture 走桥：micStart 参数 16k 单声道 1s 块，micChunk 解码转发（seq/样本/时长/字节）', async () => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  const chunks = [];
  const levels = [];
  const session = await startPcmCapture({ onChunk: (c) => chunks.push(c), onLevel: (l) => levels.push(l) });
  assert.equal(session.source, 'bridge');
  assert.deepEqual(fake.calls[0], ['micStart', { sampleRate: CAPTURE_SAMPLE_RATE, channels: 1, chunkSamples: BRIDGE_CHUNK_SAMPLES }]);
  fake.pushChunk();
  fake.pushChunk();
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks.map((c) => c.seq), [0, 1]);
  assert.deepEqual(chunks.map((c) => c.samples), [16000, 16000]);
  assert.deepEqual(chunks.map((c) => c.durationMs), [1000, 1000]);
  assert.deepEqual([...chunks[0].bytes.slice(0, 3)], [7, 7, 7]);
  assert.equal(chunks[0].bytes.length, 32000);
  assert.equal(session.totalSamples(), 32000);
  assert.ok(Math.abs(session.elapsedS() - 2) < 1e-9);
  await session.stop();
  assert.equal(isPcmCapturing(), false);
  uninstallShell();
});

test('startPcmCapture 停止：micStop 回吐的最后半块按 onChunk 补发后再 resolve，监听全部移除', async (t) => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  const chunks = [];
  const session = await startPcmCapture({ onChunk: (c) => chunks.push(c) });
  fake.pushChunk();
  fake.pushChunk({ last: true });
  const totals = await session.stop();
  assert.deepEqual(chunks.map((c) => c.seq), [0, 1]);
  assert.equal(chunks[1].bytes.length, 32000);
  assert.equal(totals.samples, 32000);
  assert.equal(totals.chunks, 2);
  assert.ok(Math.abs(totals.durationS - 2) < 1e-9);
  // 监听已移除：迟到事件不再转发
  fake.pushChunk();
  assert.equal(chunks.length, 2);
  // 二次 stop 幂等
  const again = await session.stop();
  assert.equal(again.samples, 32000);
  uninstallShell();
});

test('startPcmCapture 暂停/恢复：调 micPause/micResume，暂停期音量归零、恢复后继续计数', async () => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  const levels = [];
  const session = await startPcmCapture({ onLevel: (l) => levels.push(l) });
  session.pause();
  session.pause(); // 幂等
  assert.deepEqual(fake.calls.find((c) => c[0] === 'micPause'), ['micPause']);
  assert.equal(session.isPaused(), true);
  assert.equal(levels[levels.length - 1], 0);
  fake.emit('micLevel', { level: 0.9 }); // 暂停期音量事件被忽略
  assert.equal(levels[levels.length - 1], 0);
  session.resume();
  assert.deepEqual(fake.calls.find((c) => c[0] === 'micResume'), ['micResume']);
  fake.emit('micLevel', { level: 0.5 });
  assert.ok(levels[levels.length - 1] > 0 && levels[levels.length - 1] <= 1);
  await session.stop();
  uninstallShell();
});

test('startPcmCapture 取消：micCancel + 监听移除 + 会话槽清空', async () => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  const session = await startPcmCapture({});
  fake.pushChunk();
  session.cancel();
  assert.deepEqual(fake.calls.find((c) => c[0] === 'micCancel'), ['micCancel']);
  assert.equal(isPcmCapturing(), false);
  await new Promise((resolve) => setTimeout(resolve, 0)); // 监听移除走 Promise（Capacitor addListener 语义）
  assert.equal(fake.listenerCount('micChunk'), 0);
  uninstallShell();
});

test('micStart 失败映射：permission-denied ⇒ MIC_DENIED，unavailable ⇒ MIC_UNAVAILABLE，其它 ⇒ CAPTURE_FAILED', async () => {
  for (const [error, code] of [['permission-denied', 'MIC_DENIED'], ['microphone-unavailable', 'MIC_UNAVAILABLE'], ['engine-failed', 'CAPTURE_FAILED']]) {
    const plugin = { micStart: async () => ({ ok: false, error }) };
    installShell(plugin);
    await assert.rejects(() => startPcmCapture({}), (err) => err.code === code);
    assert.equal(isPcmCapturing(), false);
    uninstallShell();
  }
});

test('micStart 失败后旧链路同样拿到错误码；无桥不回归（CAPTURE_UNSUPPORTED）', async () => {
  installShell({ micStart: async () => ({ ok: false, error: 'permission-denied' }) });
  await assert.rejects(() => startCapture(), (err) => err.code === 'MIC_DENIED');
  assert.equal(isCapturing(), false);
  uninstallShell();
  await assert.rejects(() => startCapture(), (err) => err.code === 'CAPTURE_UNSUPPORTED');
});

test('旧链路走桥：startCapture → 累积块 → stopCapture 拼 16k 单声道 WAV（免重解码）', async () => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  await startCapture();
  assert.equal(isCapturing(), true);
  fake.pushChunk();
  fake.pushChunk({ last: true });
  const result = await stopCapture();
  assert.equal(isCapturing(), false);
  assert.equal(result.mimeType, 'audio/wav');
  assert.ok(result.filename.startsWith('recording-') && result.filename.endsWith('.wav'));
  assert.ok(Math.abs(result.durationS - 2) < 1e-9);
  const dv = new DataView(await result.blob.arrayBuffer());
  const ascii = (start, len) => { let s = ''; for (let i = 0; i < len; i += 1) s += String.fromCharCode(dv.getUint8(start + i)); return s; };
  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(dv.getUint16(22, true), 1);      // mono
  assert.equal(dv.getUint32(24, true), 16000);  // 16k
  assert.equal(dv.getUint32(40, true), 64000);  // 2s × 32000 字节
  uninstallShell();
});

test('旧链路走桥：cancelCapture 丢块并释放；无块 stop 报 empty recording', async () => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  await startCapture();
  fake.pushChunk();
  cancelCapture();
  assert.equal(isCapturing(), false);
  assert.deepEqual(fake.calls.find((c) => c[0] === 'micCancel'), ['micCancel']);
  await startCapture();
  await assert.rejects(() => stopCapture(), (err) => err.code === 'CAPTURE_FAILED');
  assert.equal(isCapturing(), false);
  uninstallShell();
});

test('旧链路走桥：captureElapsedS 用墙钟（旧链路无暂停）', async () => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  assert.equal(captureElapsedS(), 0);
  await startCapture();
  assert.ok(captureElapsedS() >= 0 && captureElapsedS() < 5);
  cancelCapture(); // 空录音 stop 会拒绝（parity 已在上一测覆盖），这里用取消收尾
  assert.equal(captureElapsedS(), 0);
  uninstallShell();
});

test('无桥纯浏览器不回归：无 mediaDevices ⇒ startPcmCapture 仍报 CAPTURE_UNSUPPORTED', async () => {
  uninstallShell();
  await assert.rejects(() => startPcmCapture({}), (err) => err.code === 'CAPTURE_UNSUPPORTED');
  installShell(null);
  await assert.rejects(() => startPcmCapture({}), (err) => err.code === 'CAPTURE_UNSUPPORTED');
  uninstallShell();
});

test('旧版 App（壳在、桥不在）：startPcmCapture / startCapture 报 LEGACY_SHELL，让用户看到「升级 App」真因', async () => {
  installShell({}); // 旧版 ShellBridge：只有 info/probe/checkUpdate，无 micStart
  assert.equal(standShellWithoutMicBridge(), true);
  await assert.rejects(() => startPcmCapture({}), (err) => err.code === 'LEGACY_SHELL');
  await assert.rejects(() => startCapture(), (err) => err.code === 'LEGACY_SHELL');
  assert.equal(isPcmCapturing(), false);
  assert.equal(isCapturing(), false);
  uninstallShell();
  assert.equal(standShellWithoutMicBridge(), false);
});

test('LEGACY_SHELL 不误伤：无壳 / window.Capacitor 为空时 startCapture 仍报 CAPTURE_UNSUPPORTED', async () => {
  uninstallShell();
  assert.equal(standShellWithoutMicBridge(), false);
  await assert.rejects(() => startCapture(), (err) => err.code === 'CAPTURE_UNSUPPORTED');
  installShell(null); // window.Capacitor = undefined 同样不算壳
  assert.equal(standShellWithoutMicBridge(), false);
  await assert.rejects(() => startCapture(), (err) => err.code === 'CAPTURE_UNSUPPORTED');
  uninstallShell();
});

test('pcm16BytesToFloat32：pcmFloatToPcm16 逆变换（负÷0x8000、正÷0x7fff），满幅端点精确、奇数尾字节丢弃', () => {
  const floats = new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]);
  const bytes = pcm16ToBytes(pcmFloatToPcm16(floats));
  const back = pcm16BytesToFloat32(bytes);
  assert.equal(back.length, floats.length);
  for (let i = 0; i < floats.length; i += 1) {
    const tol = floats[i] < 0 ? 1 / 0x8000 : 1 / 0x7fff;
    assert.ok(Math.abs(back[i] - floats[i]) <= tol, `sample ${i}: ${back[i]} vs ${floats[i]}`);
  }
  assert.equal(back[3], 1);   // 1 → 0x7fff → /0x7fff = 1（正半幅对称）
  assert.equal(back[4], -1);  // -1 → 0x8000(负) → /0x8000 = -1
  const odd = new Uint8Array(bytes.length + 1);
  odd.set(bytes);
  assert.equal(pcm16BytesToFloat32(odd).length, floats.length);
  assert.equal(pcm16BytesToFloat32(new Uint8Array(0)).length, 0);
});

test('openBridgeMicSession（语音球直连口）：chunkSamples 透传原生（缺省 1s；传 4000 = 250ms 块）', async () => {
  const fake = makeFakeBridge();
  installShell(fake.plugin);
  const s1 = await openBridgeMicSession({});
  assert.equal(fake.calls[0][1].chunkSamples, BRIDGE_CHUNK_SAMPLES);
  s1.cancel();
  await new Promise((resolve) => setTimeout(resolve, 0));

  const fake2 = makeFakeBridge();
  installShell(fake2.plugin);
  const chunks = [];
  const s2 = await openBridgeMicSession({ chunkSamples: 4000, onChunk: (c) => chunks.push(c) });
  assert.equal(fake2.calls[0][1].chunkSamples, 4000);
  fake2.pushChunk({ samples: 4000 });
  assert.equal(chunks[0].samples, 4000);
  assert.equal(chunks[0].durationMs, 250);
  assert.equal(chunks[0].bytes.length, 8000);
  s2.cancel();
  await new Promise((resolve) => setTimeout(resolve, 0));
  uninstallShell();
});
