/**
 * WS 应用层分帧 · 客户端核心（ws-frame-chunking 批 2026-12-23）。
 *
 * ── 背景（作者报障）─────────────────────────────────────────────────────────
 * 网页控制台里长消息（Bot 回复、甚至作者自己的消息回显）到一定长度后结尾出现
 * `… [truncated for WebSocket frame size]` —— 服务端把「单帧载入预算」当成了
 * 「内容上限」，超预算文本被掐头加占位符（WsSessionChatHandlers
 * .compactOversizedMessageJson 单点）。本模块是修复的客户端半边：与服务端
 * （WsFrameChunking.scala，同一协议同一常量）互为镜像。
 *
 * ── 协议 ────────────────────────────────────────────────────────────────────
 * 超触发线（1 MiB UTF-8）的帧不再整体上 socket，改为逐片发
 *   {"type":"frameChunk","cx":1,"cid":"<uuid>","i":0,"n":N,"body":"<原帧序列化文本的一片>"}
 * 接收侧按 cid 聚片、补齐后按序拼接 = 原帧序列化文本（字节恒等）。切点避开
 * UTF-16 代理对（splitForSend），任何码点都不会被劈进两片。
 * 能力申报：握手 query `?caps=frameChunk`（服务端据此开两条腿；未申报的中继/
 * 移动/老前端走既有压缩腿逐字节不变）。
 *
 * ── 边界 ────────────────────────────────────────────────────────────────────
 * 零依赖零副作用叶子（无 DOM / 无 state / 无网络 —— node 可直测，见
 * scripts/tests/ws-frame-chunk.test.mjs）。发送侧只决定「怎么切」；「何时发」
 * 仍由 ws.js 的三条写路（sendWs / sendWsIfOpen / flushPendingSends）负责。
 */

/** 出向分片触发线：序列化帧 UTF-8 字节数（与服务端 ChunkTriggerBytes 同值）。 */
export const CHUNK_TRIGGER_BYTES = 1024 * 1024;

/** 单片字符预算（与服务端 ChunkPartChars 同值）：192K 字符 × 最坏 4B/字符 = 768KiB。 */
export const CHUNK_PART_CHARS = 192 * 1024;

/** 入向重组单组片数上限（与服务端 MaxGroupParts 同值）。 */
export const MAX_GROUP_PARTS = 256;

/** 入向重组单组字符上限（失控熔断，≈96MiB，远超 64MB 入帧硬墙）。 */
export const MAX_GROUP_CHARS = 48 * 1024 * 1024;

/** 并发在途组上限。 */
export const MAX_GROUPS = 8;

/** 残组回收宽限（重发换新 cid，旧组到点即弃）。 */
export const GROUP_TTL_MS = 120_000;

const CHUNK_TEXT_PREFIX = '{"type":"frameChunk"';

/** 零解析快判：服务端分片帧键序钉死 type 在首（单一构造点），前缀即契约。 */
export function isChunkFrameText(raw) {
  return typeof raw === 'string' && raw.startsWith(CHUNK_TEXT_PREFIX);
}

/** UTF-8 字节数（触发线度量口径 = 帧大小语义）。 */
export function utf8Bytes(s) {
  return new TextEncoder().encode(s).length;
}

/**
 * 把序列化文本按 CHUNK_PART_CHARS 切片；拼接恒等于原文。切点避开代理对
 * （非 BMP 字符成对随行）。空文本 ⇒ []（调用方不该走到：空帧永不超触发线）。
 * @returns {string[]} 片数组（各片 ≤ CHUNK_PART_CHARS 字符）
 */
export function splitForSend(text) {
  if (!text) return [];
  const out = [];
  const len = text.length;
  let start = 0;
  while (start < len) {
    let end = Math.min(start + CHUNK_PART_CHARS, len);
    // 尾边界劈代理对 ⇒ 回退一格（end - start > 1 保证不退成空片）
    if (
      end < len && end - start > 1 &&
      Character.isHighSurrogate(text, end - 1) &&
      Character.isLowSurrogateAt(text, end)
    ) {
      end -= 1;
    }
    out.push(text.slice(start, end));
    start = end;
  }
  return out;
}

// —— 代理对判定（内联小件，零依赖叶子不 import polyfill）——
const Character = {
  isHighSurrogate(s, idx) {
    const c = s.charCodeAt(idx);
    return c >= 0xd800 && c <= 0xdbff;
  },
  isLowSurrogateAt(s, idx) {
    const c = s.charCodeAt(idx);
    return c >= 0xdc00 && c <= 0xdfff;
  },
};

/** 单个分片帧对象（键序钉死 type 在首 —— 前缀快判契约，勿改序）。 */
export function chunkFrame(cid, i, n, body) {
  return { type: 'frameChunk', cx: 1, cid, i, n, body };
}

/**
 * 发送侧决策：短帧 → 原样单发；长帧 → 分片帧数组（同一 cid 顺次发送）。
 * @param {string} serialized 已序列化的帧文本
 * @param {() => string} [newId] 组 id 生成器（默认 crypto.randomUUID；测试注入）
 * @returns {string[]} 要逐条 ws.send 的帧文本数组（长度恒 ≥1）
 */
export function frameTextsForSend(serialized, newId) {
  if (!serialized) return [serialized];
  if (utf8Bytes(serialized) <= CHUNK_TRIGGER_BYTES) return [serialized];
  const parts = splitForSend(serialized);
  const n = parts.length;
  const cid = newId ? newId() : (crypto.randomUUID ? crypto.randomUUID() : `c${Date.now()}-${Math.random().toString(36).slice(2)}`);
  return parts.map((body, i) => JSON.stringify(chunkFrame(cid, i, n, body)));
}

/** 解析一个入向分片帧；键缺/型错/序号越界/组 id 非法 ⇒ null。 */
export function parseChunkFrame(raw) {
  let j;
  try { j = JSON.parse(raw); } catch (_) { return null; }
  return validateChunk(j);
}

function validateChunk(j) {
  if (!j || j.type !== 'frameChunk' || typeof j.cid !== 'string' || !j.cid || j.cid.length > 128) return null;
  const i = j.i, n = j.n;
  if (!Number.isInteger(i) || !Number.isInteger(n) || i < 0 || n <= 0 || i >= n) return null;
  if (typeof j.body !== 'string') return null;
  return { cid: j.cid, i, n, body: j.body };
}

/**
 * 入向重组器（每连接一个；有界四闸：组数/片数/字符/TTL）。
 * `ingestText(raw)` 喂一条快判命中的帧文本；返回完整文本（该组补齐）或 null
 * （半组在途 / 重复片 / 坏片 / 超限组）。完整文本 = 各片按序拼接 = 原帧序列化
 * 文本（字节恒等）。
 */
export class ChunkReassembler {
  constructor(opts) {
    const o = opts || {};
    this.maxGroups = o.maxGroups || MAX_GROUPS;
    this.maxGroupParts = o.maxGroupParts || MAX_GROUP_PARTS;
    this.maxGroupChars = o.maxGroupChars || MAX_GROUP_CHARS;
    this.groupTtlMs = o.groupTtlMs != null ? o.groupTtlMs : GROUP_TTL_MS;
    this.now = o.now || (() => Date.now());
    /** @type {Map<string, {n:number, parts:(string|null)[], filled:number, chars:number, at:number}>} */
    this.groups = new Map();
  }

  ingestText(raw) {
    this.sweep();
    const part = parseChunkFrame(raw);
    if (!part) return null;
    if (part.n > this.maxGroupParts) return null;
    let g = this.groups.get(part.cid);
    if (!g || g.n !== part.n) {
      // 新组，或同 cid 异 n（坏帧/协议错位）⇒ 整组重置 —— 被污染的半组不留。
      g = { n: part.n, parts: new Array(part.n).fill(null), filled: 0, chars: 0, at: this.now() };
      this.groups.set(part.cid, g);
      this.evictOverflow();
    }
    if (g.parts[part.i] !== null) return null; // 重复片：幂等忽略
    g.chars += part.body.length;
    if (g.chars > this.maxGroupChars) {
      this.groups.delete(part.cid);
      return null;
    }
    g.parts[part.i] = part.body;
    g.filled += 1;
    if (g.filled < part.n) return null;
    this.groups.delete(part.cid);
    return g.parts.join('');
  }

  /** 诊断读数：在途组数。 */
  pendingGroups() {
    return this.groups.size;
  }

  /** TTL 过期回收 + 超量淘汰（最旧优先）；ingest 入口顺带触发。 */
  sweep() {
    if (this.groups.size === 0) return;
    const now = this.now();
    for (const [cid, g] of this.groups) {
      if (now - g.at > this.groupTtlMs) this.groups.delete(cid);
    }
    this.evictOverflow();
  }

  /** 组数硬顶：超限逐出最旧（线性扫，组数有界，一次扫便宜）。 */
  evictOverflow() {
    while (this.groups.size > this.maxGroups) {
      let oldestKey = null;
      let oldestAt = Infinity;
      for (const [cid, g] of this.groups) {
        if (g.at < oldestAt) { oldestAt = g.at; oldestKey = cid; }
      }
      if (oldestKey === null) break;
      this.groups.delete(oldestKey);
    }
  }
}
