// tests/recording-capture.test.mjs — 应用内直录（recordingCapture.js）纯函数单测。
//
// 覆盖：16k 单声道 PCM16 WAV 封装（RIFF/fmt/data 头字段与采样裁剪）、
// 容器格式选择在无 MediaRecorder 环境下的安全兜底、时间戳格式。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  encodeWavPcm16, pickRecorderFormat, captureSupported, captureElapsedS,
  isCapturing, fileStamp, titleStamp,
  pcmFloatToPcm16, pcm16ToBytes, rmsLevel, smoothLevel, samplesToSeconds,
  resampleLinear, wavHeaderBytes, buildWavFromPcmChunks,
  CAPTURE_SAMPLE_RATE, CHUNK_SAMPLES, CHUNK_BYTES,
} from '../src/main/resources/web/js/recording/recordingCapture.js';

function ascii(view, start, len) {
  let s = '';
  for (let i = 0; i < len; i += 1) s += String.fromCharCode(view.getUint8(start + i));
  return s;
}

test('encodeWavPcm16：RIFF/WAVE 头字段正确（16k 单声道 16-bit）', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1.5, -1.5]);
  const wav = encodeWavPcm16(samples, 16000);
  assert.equal(wav.length, 44 + samples.length * 2);
  const dv = new DataView(wav.buffer);
  assert.equal(ascii(dv, 0, 4), 'RIFF');
  assert.equal(dv.getUint32(4, true), 36 + samples.length * 2);
  assert.equal(ascii(dv, 8, 4), 'WAVE');
  assert.equal(ascii(dv, 12, 4), 'fmt ');
  assert.equal(dv.getUint32(16, true), 16);
  assert.equal(dv.getUint16(20, true), 1);        // PCM
  assert.equal(dv.getUint16(22, true), 1);        // mono
  assert.equal(dv.getUint32(24, true), 16000);    // sampleRate
  assert.equal(dv.getUint32(28, true), 32000);    // byteRate = rate * channels * 2
  assert.equal(dv.getUint16(32, true), 2);        // blockAlign
  assert.equal(dv.getUint16(34, true), 16);       // bits
  assert.equal(ascii(dv, 36, 4), 'data');
  assert.equal(dv.getUint32(40, true), samples.length * 2);
  // 采样值：0 ⇒ 0；0.5/-0.5 对称；越界值裁剪到满幅
  assert.equal(dv.getInt16(44, true), 0);
  assert.equal(dv.getInt16(46, true), Math.round(0.5 * 0x7fff));
  assert.equal(dv.getInt16(48, true), Math.round(-0.5 * 0x8000));
  assert.equal(dv.getInt16(50, true), 0x7fff);
  assert.equal(dv.getInt16(52, true), -0x8000);
});

test('encodeWavPcm16：空输入仍产出合法 44 字节 WAV 头', () => {
  const wav = encodeWavPcm16([], 16000);
  assert.equal(wav.length, 44);
  const dv = new DataView(wav.buffer);
  assert.equal(ascii(dv, 0, 4), 'RIFF');
  assert.equal(dv.getUint32(4, true), 36);
  assert.equal(dv.getUint32(40, true), 0);
});

test('pickRecorderFormat：无 MediaRecorder 环境安全兜底为 webm 扩展名', () => {
  const fmt = pickRecorderFormat();
  assert.equal(typeof fmt.mimeType, 'string');
  assert.equal(fmt.ext, 'webm');
});

test('能力/状态探针：node 下无声卡环境不抛错', () => {
  assert.equal(typeof captureSupported(), 'boolean');
  assert.equal(isCapturing(), false);
  assert.equal(captureElapsedS(), 0);
});

test('fileStamp / titleStamp：本地时间两档格式', () => {
  const d = new Date(2026, 11, 16, 9, 5, 7);
  assert.equal(fileStamp(d), '20261216-090507');
  assert.equal(titleStamp(d), '2026-12-16 09:05');
});

// ── 批 2：PCM 分块采集纯函数 ────────────────────────────────────────────────

test('pcmFloatToPcm16：裁剪越界、NaN 归零、正负半幅口径', () => {
  const pcm = pcmFloatToPcm16([0, 0.5, -0.5, 1.5, -1.5, NaN, Infinity, -Infinity]);
  assert.equal(pcm.length, 8);
  assert.equal(pcm[0], 0);
  assert.equal(pcm[1], Math.round(0.5 * 0x7fff));
  assert.equal(pcm[2], Math.round(-0.5 * 0x8000));
  assert.equal(pcm[3], 0x7fff);
  assert.equal(pcm[4], -0x8000);
  assert.equal(pcm[5], 0);
  assert.equal(pcm[6], 0);
  assert.equal(pcm[7], 0);
});

test('pcm16ToBytes：小端字节序与长度', () => {
  const bytes = pcm16ToBytes(new Int16Array([0x0102, -2]));
  assert.equal(bytes.length, 4);
  assert.equal(bytes[0], 0x02);
  assert.equal(bytes[1], 0x01);
  assert.equal(bytes[2], 0xfe);
  assert.equal(bytes[3], 0xff);
});

test('rmsLevel：静音 = 0；满幅正弦/噪声明显上升且不越界（无 NaN）', () => {
  assert.equal(rmsLevel(new Float32Array(128)), 0);
  assert.equal(rmsLevel([]), 0);
  assert.equal(rmsLevel([NaN, NaN]), 0);
  // 满幅正弦（一个周期 100 点）：RMS = 1/√2 ⇒ 归一后 = 1。
  const sine = new Float32Array(100);
  for (let i = 0; i < 100; i += 1) sine[i] = Math.sin((2 * Math.PI * i) / 100);
  const lvlSine = rmsLevel(sine);
  assert.ok(Math.abs(lvlSine - 1) < 1e-6, `sine level=${lvlSine}`);
  // 小幅正弦明显低于满幅且 > 0。
  const quiet = new Float32Array(100);
  for (let i = 0; i < 100; i += 1) quiet[i] = 0.05 * Math.sin((2 * Math.PI * i) / 100);
  const lvlQuiet = rmsLevel(quiet);
  assert.ok(lvlQuiet > 0 && lvlQuiet < 0.1, `quiet level=${lvlQuiet}`);
  // 噪声/满幅方波夹到 1。
  assert.equal(rmsLevel(new Float32Array(64).fill(1)), 1);
  assert.equal(rmsLevel(new Float32Array(64).fill(-1)), 1);
  assert.ok(!Number.isNaN(rmsLevel([0.1, -0.1, 0.2])));
});

test('smoothLevel：上升快、回落慢，输出恒在 0..1 且无 NaN', () => {
  const up = smoothLevel(0, 1);
  assert.ok(up > 0 && up < 1, `up=${up}`);
  const up2 = smoothLevel(up, 1);
  assert.ok(up2 > up, `up2=${up2}`);
  const down = smoothLevel(1, 0);
  assert.ok(down > 0 && down < 1, `down=${down}`);
  assert.ok(down > 1 - up, 'release should be slower than attack');
  for (const v of [smoothLevel(NaN, 0.5), smoothLevel(0.5, NaN), smoothLevel(2, -1), smoothLevel(-1, 2)]) {
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `v=${v}`);
  }
});

test('samplesToSeconds：计时只由样本数 / 16000 决定（不读 Date.now）', () => {
  assert.equal(samplesToSeconds(0), 0);
  assert.equal(samplesToSeconds(16000), 1);
  assert.equal(samplesToSeconds(80000), 5);
  assert.equal(samplesToSeconds(48000, 16000), 3);
  assert.equal(samplesToSeconds(-5), 0);
  assert.equal(samplesToSeconds(NaN), 0);
  // 跨时间调用结果相同（无墙钟依赖）。
  const a = samplesToSeconds(123456);
  const b = samplesToSeconds(123456);
  assert.equal(a, b);
  assert.equal(a, 123456 / 16000);
});

test('分块常量：16k 单声道 PCM16 约 5s/块（160KB）', () => {
  assert.equal(CAPTURE_SAMPLE_RATE, 16000);
  assert.equal(CHUNK_SAMPLES, 80000);
  assert.equal(CHUNK_BYTES, 160000);
  assert.equal(samplesToSeconds(CHUNK_SAMPLES), 5);
});

test('resampleLinear：48k→16k 长度与幅值保形；同率原样拷贝', () => {
  const in48 = new Float32Array(480);
  for (let i = 0; i < 480; i += 1) in48[i] = i / 480;
  const out = resampleLinear(in48, 48000, 16000);
  assert.equal(out.length, 160);
  assert.ok(Math.abs(out[0]) < 1e-6);
  assert.ok(Math.abs(out[159] - (159 * 3) / 480) < 0.02);
  const same = new Float32Array([0.1, 0.2, 0.3]);
  const copied = resampleLinear(same, 16000, 16000);
  assert.notEqual(copied, same);
  assert.ok(Math.abs(copied[0] - 0.1) < 1e-6 && Math.abs(copied[2] - 0.3) < 1e-6);
  assert.equal(resampleLinear(new Float32Array(0), 48000, 16000).length, 0);
});

test('buildWavFromPcmChunks：44 字节头字段正确 + 多块顺序拼接', () => {
  const c0 = new Uint8Array([1, 0, 2, 0]); // 2 samples
  const c1 = new Uint8Array([3, 0, 4, 0, 5, 0]); // 3 samples
  const wav = buildWavFromPcmChunks([c0, c1], 16000, 1);
  assert.equal(wav.length, 44 + 10);
  const dv = new DataView(wav.buffer);
  assert.equal(ascii(dv, 0, 4), 'RIFF');
  assert.equal(dv.getUint32(4, true), 36 + 10);
  assert.equal(ascii(dv, 8, 4), 'WAVE');
  assert.equal(dv.getUint32(16, true), 16);
  assert.equal(dv.getUint16(20, true), 1);
  assert.equal(dv.getUint16(22, true), 1);
  assert.equal(dv.getUint32(24, true), 16000);
  assert.equal(dv.getUint32(28, true), 32000);
  assert.equal(dv.getUint16(32, true), 2);
  assert.equal(dv.getUint16(34, true), 16);
  assert.equal(ascii(dv, 36, 4), 'data');
  assert.equal(dv.getUint32(40, true), 10);
  assert.deepEqual([...wav.slice(44)], [1, 0, 2, 0, 3, 0, 4, 0, 5, 0]);
  // 与 wavHeaderBytes 口径一致（空数据 44 字节）。
  assert.deepEqual([...wavHeaderBytes(0, 16000, 1)], [...buildWavFromPcmChunks([], 16000, 1)]);
});
