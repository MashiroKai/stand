#!/usr/bin/env node
/**
 * ws 应用层分帧 · 客户端核心（ws-frame-chunking 批 2026-12-23）。
 *
 * ── 背景（作者报障）─────────────────────────────────────────────────────────
 * 控制台长消息尾接 `… [truncated for WebSocket frame size]` 占位符 —— 服务端把
 * 单帧载入预算当内容上限掐头加占位符。修法 = 超触发线（1MiB UTF-8）的帧按
 * `frameChunk` 协议逐片走 socket，接收侧按 cid 聚片、按序拼接（字节恒等）。
 *
 * ── 本测钉的契约 ────────────────────────────────────────────────────────────
 *  1. 字节恒等往返：任意内容（ASCII / CJK / emoji 代理对）serialize → split →
 *     逐片重组 → 拼接 == 原文本（逐字节），JSON.parse 后深等于原对象。
 *  2. 切点安全：任何片内都不含孤立代理项（高代理后必跟低代理）。
 *  3. 阈值语义：≤1MiB 原样单发（返回长度 1 且为原文）；>1MiB 才分片，每片
 *     ≤ 192K 字符、UTF-8 ≤ 1MiB。
 *  4. 重组器：乱序补齐、重复片幂等、坏片丢弃、换 n 重置、组数上限淘汰最旧、
 *     TTL 过期回收（注入时钟）。
 *  5. 前缀快判：`{"type":"frameChunk"` 命中、其它帧不误判。
 *
 * 纯逻辑直测：wsFrameChunk.js 零依赖零副作用（ws.js 本身带 DOM 副作用，无法
 * 在 node 里 import）。零网络、零浏览器、零实例。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_TRIGGER_BYTES,
  CHUNK_PART_CHARS,
  isChunkFrameText,
  splitForSend,
  chunkFrame,
  frameTextsForSend,
  parseChunkFrame,
  ChunkReassembler,
  utf8Bytes,
} from '../../src/main/resources/web/js/wsFrameChunk.js';

test('阈值语义：短帧原样单发，长帧才分片且每片有界', () => {
  const small = JSON.stringify({ type: 'historyPage', messages: ['hi'] });
  const direct = frameTextsForSend(small, () => 'cid-x');
  assert.equal(direct.length, 1);
  assert.equal(direct[0], small);

  const bigBody = '中'.repeat(400 * 1024); // 1.2MB UTF-8
  const big = JSON.stringify({ type: 'historyPage', messages: [bigBody] });
  assert.ok(utf8Bytes(big) > CHUNK_TRIGGER_BYTES, 'fixture must exceed trigger');
  const chunks = frameTextsForSend(big, () => 'cid-big');
  assert.ok(chunks.length >= 2, 'long frame must be split');
  for (const c of chunks) {
    assert.ok(isChunkFrameText(c), 'every outgoing part is a frameChunk frame');
    const parsed = parseChunkFrame(c);
    assert.ok(parsed, 'part parses');
    assert.ok(parsed.body.length <= CHUNK_PART_CHARS, 'char budget per part');
    assert.ok(utf8Bytes(c) <= CHUNK_TRIGGER_BYTES, 'each part frame stays under trigger');
  }
  const cids = new Set(chunks.map((c) => parseChunkFrame(c).cid));
  assert.equal(cids.size, 1, 'one group id per send');
});

test('字节恒等往返：ASCII / CJK / emoji 混合内容分片重组后逐字节相等', () => {
  const seg = (s, n) => s.repeat(n);
  const content =
    seg('a', 100_000) + seg('中', 80_000) + seg('😀', 40_000) + '{"k":"v"}\n' + seg('é', 50_000);
  const original = JSON.stringify({ type: 'historyPage', messages: [{ text: content }] });
  const parts = splitForSend(original);
  const joined = parts.join('');
  assert.equal(joined, original, 'split→join is the identity');
  assert.equal(Buffer.byteLength(joined, 'utf8'), Buffer.byteLength(original, 'utf8'), 'byte length equal');
  assert.deepEqual(JSON.parse(joined), JSON.parse(original), 'JSON round trip deep-equal');
});

test('切点安全：任何片都不含孤立代理项（高代理后必跟低代理）', () => {
  // 纯 emoji：代理对密集，最易被字符预算劈开
  const text = '😀'.repeat(200_000); // 400K chars, 1.2MB UTF-8
  const parts = splitForSend(text);
  for (const p of parts) {
    for (let k = 0; k < p.length; k++) {
      const c = p.charCodeAt(k);
      const isHigh = c >= 0xd800 && c <= 0xdbff;
      const isLow = c >= 0xdc00 && c <= 0xdfff;
      if (isHigh) {
        assert.ok(k + 1 < p.length && p.charCodeAt(k + 1) >= 0xdc00 && p.charCodeAt(k + 1) <= 0xdfff,
          'high surrogate must be followed by its low surrogate in the same part');
      }
      if (isLow) {
        assert.ok(k > 0 && p.charCodeAt(k - 1) >= 0xd800 && p.charCodeAt(k - 1) <= 0xdbff,
          'low surrogate must follow its high surrogate in the same part');
      }
    }
  }
  assert.equal(parts.join(''), text);
});

test('重组器：乱序到达补齐、重复片幂等、坏片丢弃、换 n 重置', () => {
  const r = new ChunkReassembler();
  const mk = (cid, i, n, body) => JSON.stringify(chunkFrame(cid, i, n, body));
  assert.equal(r.ingestText(mk('g1', 2, 3, 'C')), null, 'out-of-order part buffers');
  assert.equal(r.ingestText(mk('g1', 0, 3, 'A')), null);
  assert.equal(r.ingestText(mk('g1', 0, 3, 'A')), null, 'duplicate part is idempotent');
  assert.equal(r.ingestText(mk('g1', 9, 3, 'x')), null, 'out-of-range i dropped (parse guard)');
  assert.equal(r.ingestText(mk('g1', 1, 3, 'B')), 'ABC', 'completion returns joined text');
  assert.equal(r.pendingGroups(), 0, 'group removed after completion');
  // 同 cid 异 n = 坏帧/协议错位 ⇒ 整组重置（被污染的半组不留），后续片重开新组
  assert.equal(r.ingestText(mk('g1', 0, 4, 'x')), null);
  assert.equal(r.pendingGroups(), 1, 'mismatched n starts a fresh group');
});

test('重组器：字符熔断与组数上限（最旧淘汰）', () => {
  const small = new ChunkReassembler({ maxGroupChars: 10, now: () => 0 });
  const mk = (cid, i, n, body) => JSON.stringify(chunkFrame(cid, i, n, body));
  assert.equal(small.ingestText(mk('f', 0, 2, '0123456789')), null);
  assert.equal(small.ingestText(mk('f', 1, 2, 'x')), null, 'over-budget group dropped whole');

  const capped = new ChunkReassembler({ maxGroups: 2, now: () => 0 });
  capped.ingestText(mk('a', 0, 2, 'A'));
  capped.ingestText(mk('b', 0, 2, 'B'));
  assert.equal(capped.pendingGroups(), 2);
  capped.ingestText(mk('c', 0, 2, 'C')); // third group → oldest ('a') evicted
  assert.equal(capped.pendingGroups(), 2);
  assert.equal(capped.ingestText(mk('b', 1, 2, 'b')), 'Bb', 'surviving group still completes');
  assert.equal(capped.ingestText(mk('a', 1, 2, 'a')), null, 'evicted group lost its parts');
});

test('重组器：TTL 过期回收（注入时钟）', () => {
  let now = 0;
  const r = new ChunkReassembler({ now: () => now });
  const mk = (cid, i, n, body) => JSON.stringify(chunkFrame(cid, i, n, body));
  r.ingestText(mk('t', 0, 2, 'A'));
  now = 1000;
  r.ingestText(mk('t', 1, 2, 'B')); // same group within TTL completes
  assert.equal(r.pendingGroups(), 0);
  r.ingestText(mk('u', 0, 2, 'A'));
  now = 1000 + 120_000 + 1;
  assert.equal(r.ingestText(mk('u', 1, 2, 'B')), null, 'stale group expired, part starts a fresh group');
  assert.equal(r.pendingGroups(), 1, 'late part legitimately opens a fresh half-group');
});

test('前缀快判：分片帧命中，业务帧不误判', () => {
  assert.ok(isChunkFrameText('{"type":"frameChunk","cx":1,"cid":"c","i":0,"n":1,"body":"x"}'));
  assert.ok(!isChunkFrameText('{"type":"historyPage","messages":[]}'));
  assert.ok(!isChunkFrameText(''));
  assert.ok(!isChunkFrameText(null));
  assert.ok(!isChunkFrameText(undefined));
  assert.ok(!isChunkFrameText(123));
});
