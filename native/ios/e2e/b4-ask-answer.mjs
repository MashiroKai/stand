// B-4 askUser 作答通道 wire E2E（自足）：真连本机引擎，钉「askUser 卡到站帧 /
// askUserAnswer 作答帧 / 作答落库行（answerOf=requestId 的 user 行）」三腿。
//
//   L0  Bearer 轨 WS 握手（原生端 EngineWebSocketChannel 同轨）
//   L1  immediateInput 诱导引擎调 AskUserQuestion 工具 → askUser 卡帧到达
//       （硬腿：type=askUser、requestId 非空、items 数组非空——作答通道的寻址面）
//   L2  askUserAnswer 作答帧（answers=[选项] + requestId）→ 引擎落库 →
//       REST history 读回 user 行 answerOf==requestId 且 text 含答案
//       （硬腿：作答 wire 读数——原生 App answerAsk 的同款帧形）
//   L3  askUserClosed 帧计数（软腿：收口行为因模式而异，只记读数）
//
// 沙盒纪律：全部写腿走自建临时会话，结束时 DELETE 清理（与 B-1/B-2/B-3 同规）。
// 凭据纪律：STANDKIT_GATEWAY_TOKEN 由调用方从引擎数据根 auth.json 注入（环境变量）；
// 本脚本零打印、零落盘、零上报该值；证据只出现「已配置/未配置」布尔与帧计数。
//
// 用法：
//   STANDKIT_ENGINE_URL=http://127.0.0.1:6138 STANDKIT_GATEWAY_TOKEN="$(cat auth.json|解析)" \
//     node native/ios/e2e/b4-ask-answer.mjs --out <evidenceDir>
//
// 退出码：全部硬腿过 = 0；任一硬腿败 = 1（证据 JSON 照写）。

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const argOut = (() => {
  const i = process.argv.indexOf('--out');
  return i > 0 ? process.argv[i + 1] : 'evidence';
})();
const BASE = (process.env.STANDKIT_ENGINE_URL || 'http://127.0.0.1:6138').replace(/\/$/, '');
const TOKEN = (process.env.STANDKIT_GATEWAY_TOKEN || '').trim();
const hasCred = TOKEN.length > 0;

const results = [];
const leg = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
  return pass;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── REST 面（与 B-1/B-2/B-3 同形）─────────────────────────────────────

function authHeaders() {
  return { Accept: 'application/json', Authorization: `Bearer ${TOKEN}` };
}

async function post(pathname, payload) {
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  let body = null;
  try { body = await res.json(); } catch { /* keep null */ }
  return { status: res.status, body };
}

async function get(pathname) {
  const res = await fetch(BASE + pathname, { headers: authHeaders() });
  let body = null;
  try { body = await res.json(); } catch { /* keep null */ }
  return { status: res.status, body };
}

async function del(pathname) {
  const res = await fetch(BASE + pathname, { method: 'DELETE', headers: authHeaders() });
  return res.status;
}

// ── 最小 RFC6455 WS 客户端（B-2/B-3 MiniWS 同形；Bearer 握手轨）────────

class MiniWS {
  constructor(urlStr, extraHeaders = {}) {
    const u = new URL(urlStr);
    this.host = u.hostname;
    this.port = u.port || (u.protocol === 'wss:' ? 443 : 80);
    this.path = u.pathname + u.search;
    this.extraHeaders = extraHeaders;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.open = false;
    this.onmessage = null;
  }

  connect(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: this.host,
        port: this.port,
        path: this.path,
        headers: {
          Host: `${this.host}:${this.port}`,
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
          ...this.extraHeaders,
        },
      });
      const timer = setTimeout(() => req.destroy(new Error('ws upgrade timeout')), timeoutMs);
      req.on('upgrade', (res, socket) => {
        clearTimeout(timer);
        if (res.headers['sec-websocket-accept'] === undefined) {
          socket.destroy();
          reject(new Error('ws upgrade missing accept'));
          return;
        }
        this.socket = socket;
        this.open = true;
        socket.on('data', (chunk) => this.#feed(chunk));
        socket.on('close', () => { this.open = false; });
        socket.on('error', () => { this.open = false; });
        resolve();
      });
      req.on('response', (res) => {
        clearTimeout(timer);
        reject(new Error(`ws upgrade refused: HTTP ${res.statusCode}`));
      });
      req.on('error', (e) => reject(e));
      req.end();
    });
  }

  send(text) {
    if (!this.open) throw new Error('ws not open');
    this.socket.write(MiniWS.encodeFrame(Buffer.from(text, 'utf8'), 0x1));
  }

  close() {
    if (this.socket) {
      try { this.socket.write(MiniWS.encodeFrame(Buffer.alloc(0), 0x8)); } catch { /* best-effort */ }
      this.socket.destroy();
    }
    this.open = false;
  }

  static encodeFrame(payload, opcode) {
    const len = payload.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
    return Buffer.concat([header, mask, masked]);
  }

  #feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      let len = this.buffer[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buffer.length < off + 2) return;
        len = this.buffer.readUInt16BE(off);
        off += 2;
      } else if (len === 127) {
        if (this.buffer.length < off + 8) return;
        len = Number(this.buffer.readBigUInt64BE(off));
        off += 8;
      }
      let maskKey = null;
      if (masked) {
        if (this.buffer.length < off + 4) return;
        maskKey = this.buffer.subarray(off, off + 4);
        off += 4;
      }
      if (this.buffer.length < off + len) return;
      let payload = this.buffer.subarray(off, off + len);
      if (maskKey) {
        const un = Buffer.alloc(len);
        for (let i = 0; i < len; i++) un[i] = payload[i] ^ maskKey[i % 4];
        payload = un;
      }
      this.buffer = this.buffer.subarray(off + len);
      if (opcode === 0x9) {
        this.socket.write(MiniWS.encodeFrame(payload, 0xa));
      } else if (opcode === 0x8) {
        this.open = false;
        return;
      } else if (opcode === 0x1) {
        this.onmessage?.(payload.toString('utf8'));
      }
    }
  }
}

/** 帧收集器（B-4 askUser 作答通道面）。 */
function armCollector(ws) {
  const state = {
    counts: {},
    askCards: [],
    askClosed: [],
    textDeltas: [],
    done: null,
  };
  ws.onmessage = (text) => {
    let frame = null;
    try { frame = JSON.parse(text); } catch { return; }
    if (!frame?.type) return;
    state.counts[frame.type] = (state.counts[frame.type] || 0) + 1;
    switch (frame.type) {
      case 'askUser':
        if (frame.sessionId) state.askCards.push(frame);
        break;
      case 'askUserClosed':
        state.askClosed.push(frame);
        break;
      case 'textDelta':
        if (frame.sessionId && typeof frame.delta === 'string') state.textDeltas.push(frame);
        break;
      case 'done':
        if (frame.sessionId) state.done = frame;
        break;
      default:
        break;
    }
  };
  return state;
}

// ── 主腿 ─────────────────────────────────────────────────────────────

async function main() {
  const wsUrl = BASE.replace(/^http/, 'ws') + '/ws';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  // ── 腿 0：Bearer 轨 WS 握手。
  const ws = new MiniWS(wsUrl, { Authorization: `Bearer ${TOKEN}` });
  let handshakeOk = true;
  try { await ws.connect(); } catch { handshakeOk = false; }
  leg('L0 ws handshake via Bearer token', handshakeOk, { engine: BASE, credentialConfigured: hasCred });

  if (!handshakeOk) return finish(false);

  const collector = armCollector(ws);

  // ── 沙盒临时会话（作答腿在此；结束 DELETE）。
  const created = await post('/api/sessions', { name: `B4-E2E 作答通道沙盒 ${stamp}`, sessionKind: 'temp' });
  const sid = created.body?.id;
  if (created.status !== 200 || !sid) {
    leg('sandbox session create', false, { createStatus: created.status });
    ws.close();
    return finish(false);
  }

  // ── 腿 1：immediateInput 诱导引擎调 AskUserQuestion → askUser 卡帧。
  const cmid = `b4e2e-${crypto.randomUUID()}`;
  const prompt = `B4-E2E 作答通道探针 ${cmid}：请立即调用 AskUserQuestion 工具问我一个问题，` +
    `题目：「用哪个部署方案？」，两个选项：A=蓝绿部署、B=滚动升级。不要先输出别的文字。`;
  ws.send(JSON.stringify({ type: 'immediateInput', sessionId: sid, content: prompt, clientMessageId: cmid }));
  {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline && collector.askCards.length === 0) await sleep(300);
    const card = collector.askCards.find((f) => f.sessionId === sid) ?? collector.askCards[0] ?? null;
    const cardOk = !!card
      && typeof card.requestId === 'string' && card.requestId.length > 0
      && Array.isArray(card.items) && card.items.length > 0;
    leg('L1 askUser card frame arrives (requestId + items)', cardOk, {
      sessionId: sid,
      askCardCount: collector.askCards.length,
      requestIdPresent: !!card?.requestId,
      itemsCount: Array.isArray(card?.items) ? card.items.length : -1,
      firstQuestion: card?.items?.[0]?.question ?? null,
      firstOptionLabels: Array.isArray(card?.items?.[0]?.options)
        ? card.items[0].options.map((o) => o.label) : [],
      frameTypesSeen: Object.keys(collector.counts).sort(),
    });
    if (!cardOk) {
      await del(`/api/sessions/${encodeURIComponent(sid)}`);
      ws.close();
      return finish(false);
    }

    // ── 腿 2：askUserAnswer 作答帧 → 落库 user 行（answerOf=requestId）。
    const rid = card.requestId;
    const options = Array.isArray(card.items?.[0]?.options) ? card.items[0].options : [];
    const answerText = options.length > 0 ? String(options[0].label ?? 'A') : 'B';
    const answerFrame = {
      type: 'askUserAnswer',
      sessionId: sid,
      answers: [answerText],
      requestId: rid,
    };
    ws.send(JSON.stringify(answerFrame));
    // 轮询 history：作答行落库（AskAnswerPlacement → 提问会话）。
    let answerRow = null;
    const pollDeadline = Date.now() + 30_000;
    while (Date.now() < pollDeadline && !answerRow) {
      await sleep(1000);
      const hist = await get(`/api/sessions/${encodeURIComponent(sid)}/history?limit=50`);
      const rows = Array.isArray(hist.body?.messages) ? hist.body.messages : [];
      answerRow = rows.find((r) => r?.type === 'user' && r?.answerOf === rid) ?? null;
    }
    const answerOk = !!answerRow
      && typeof answerRow.text === 'string'
      && answerRow.text.includes(answerText);
    leg('L2 askUserAnswer frame -> persisted row answerOf=requestId', answerOk, {
      requestId: rid,
      answerSent: answerText,
      answerFrameKeys: Object.keys(answerFrame).sort(),
      answerRowKeys: answerRow ? Object.keys(answerRow).sort() : null,
      answerRowText: answerRow?.text ?? null,
      note: answerOk ? undefined : 'no answerOf row in 30s window',
    });

    // ── 腿 3（软）：askUserClosed 收口帧计数（收口行为因模式而异，只记读数）。
    await sleep(3000);
    leg('L3 askUserClosed frames (soft reading)', true, {
      askUserClosedCount: collector.askClosed.length,
      reasons: collector.askClosed.map((f) => f.reason ?? null),
      note: 'soft leg — close-frame emission varies by ask mode; card-state authority is the persisted row scan',
    });
  }

  // ── 清理：删沙盒会话。
  const cleanupStatus = await del(`/api/sessions/${encodeURIComponent(sid)}`);
  leg('cleanup sandbox session', cleanupStatus >= 200 && cleanupStatus < 300, { cleanupStatus });
  ws.close();

  return finish(results.every((r) => r.pass));
}

function finish(allPass) {
  const summary = {
    when: new Date().toISOString(),
    engine: BASE,
    credentialConfigured: hasCred,
    legs: results,
    allPass,
  };
  const outDir = path.resolve(argOut);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'b4-ask-answer.json'), JSON.stringify(summary, null, 2));
  console.log(`\nALL ${allPass ? 'PASS' : 'FAIL'}  (${results.filter((r) => r.pass).length}/${results.length})  evidence: ${path.join(outDir, 'b4-ask-answer.json')}`);
  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  console.error('E2E crashed:', e && e.message);
  finish(false);
});
