// tests/recording-capture.test.mjs — 应用内直录（recordingCapture.js）纯函数单测。
//
// 覆盖：16k 单声道 PCM16 WAV 封装（RIFF/fmt/data 头字段与采样裁剪）、
// 容器格式选择在无 MediaRecorder 环境下的安全兜底、时间戳格式。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  encodeWavPcm16, pickRecorderFormat, captureSupported, captureElapsedS,
  isCapturing, fileStamp, titleStamp,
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
