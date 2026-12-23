// B-3 流式 live 更新 wire E2E（自足）：真连本机引擎，钉「WS 流式增量帧族 /
// sessionList 广播 / 工具收口帧形」三腿。
//
//   L0  Bearer 轨 WS 握手（原生端 EngineWebSocketChannel 同轨）
//   L1  immediateInput 起轮 → textDelta 流式增量帧到达 + done 收口帧到达
//       （引擎流式增量只经 /ws 推送——LiveUpdateEngine 的传输选择依据的 wire 面）
//   L2  toolEnd 帧形契约（若本轮有工具调用；无工具轮 = 软读数不作断言）
//   L3  sessionCreate（REST）→ WS sessionList 广播帧（sessions 数组 + activeId 键面）
//       → 帧后 REST 重取读到新行（客户端契约：帧=变更信号→重取；
//         实测引擎帧快照先于新行落库，delete 无广播——软读数记录）
//
// 沙盒纪律：全部写腿走自建临时会话，结束时 DELETE 清理（与 B-1/B-2 同规）。
// 凭据纪律：STANDKIT_GATEWAY_TOKEN 由调用方从引擎数据根 auth.json 注入（环境变量）；
// 本脚本零打印、零落盘、零上报该值；证据只出现「已配置/未配置」布尔与帧计数。
//
// 用法：
//   STANDKIT_ENGINE_URL=http://127.0.0.1:6138 STANDKIT_GATEWAY_TOKEN=… \
//     node native/ios/e2e/b3-live-streaming.mjs --out <evidenceDir>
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
const TOKEN = process.env.STANDKIT_GATEWAY_TOKEN || '';
const hasCred = TOKEN.length > 0;

const results = [];
const leg = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
  return pass;
};

// ── REST 面（与 B-1/B-2 同形）─────────────────────────────────────────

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

async function del(pathname) {
  const res = await fetch(BASE + pathname, { method: 'DELETE', headers: authHeaders() });
  return res.status;
}

// ── 最小 RFC6455 WS 客户端（B-2 同形；Bearer 握手轨）──────────────────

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
        for (let i = 0; i < len; i++) un[i] = payload[i] ^ mask[i % 4];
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 帧收集器：全帧类型计数 + 流式事件留存。 */
function armCollector(ws) {
  const state = {
    counts: {},
    textDeltas: [],
    done: null,
    toolEnds: [],
    sessionLists: [],
    thinkingDeltas: [],
  };
  ws.onmessage = (text) => {
    let frame = null;
    try { frame = JSON.parse(text); } catch { return; }
    if (!frame?.type) return;
    state.counts[frame.type] = (state.counts[frame.type] || 0) + 1;
    switch (frame.type) {
      case 'textDelta':
        if (frame.sessionId && typeof frame.delta === 'string') state.textDeltas.push(frame);
        break;
      case 'thinkingDelta':
        state.thinkingDeltas.push(frame);
        break;
      case 'done':
        if (frame.sessionId) state.done = frame;
        break;
      case 'toolEnd':
        state.toolEnds.push(frame);
        break;
      case 'sessionList':
        state.sessionLists.push(frame);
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
  leg('L0 ws handshake via Bearer rail', handshakeOk, { engine: BASE, credentialConfigured: hasCred });

  if (!handshakeOk) return finish(false);

  const collector = armCollector(ws);

  // ── 沙盒临时会话（turn 腿在此；结束 DELETE）。
  const created = await post('/api/sessions', { name: `B3-E2E 流式沙盒 ${stamp}`, sessionKind: 'temp' });
  const sid = created.body?.id;
  if (created.status !== 200 || !sid) {
    leg('sandbox session create', false, { createStatus: created.status });
    ws.close();
    return finish(false);
  }

  // ── 腿 1：immediateInput 起轮 → textDelta 增量流 + done 收口。
  const cmid = `b3e2e-${crypto.randomUUID()}`;
  const text = `B3-E2E 流式探针 ${cmid}：请只回复一句话`;
  ws.send(JSON.stringify({ type: 'immediateInput', sessionId: sid, content: text, clientMessageId: cmid }));
  {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && !collector.done) await sleep(300);
    const streamOk = collector.textDeltas.length > 0;
    const doneOk = !!collector.done;
    leg('L1 textDelta streaming + done close frames', streamOk && doneOk, {
      sessionId: sid,
      textDeltaCount: collector.textDeltas.length,
      thinkingDeltaCount: collector.thinkingDeltas.length,
      doneArrived: doneOk,
      doneModel: collector.done?.model ?? null,
      frameTypesSeen: Object.keys(collector.counts).sort(),
    });
  }

  // ── 腿 2：toolEnd 帧形契约（软腿：无工具轮只记读数）。
  {
    const toolEnds = collector.toolEnds;
    const shapeOk = toolEnds.every((f) =>
      typeof f.sessionId === 'string' && typeof f.label === 'string' &&
      typeof f.summary === 'string' && typeof f.isError === 'boolean');
    leg('L2 toolEnd frame shape contract (soft if no tool round)', shapeOk, {
      toolEndCount: toolEnds.length,
      toolStartCount: collector.counts['toolStart'] ?? 0,
      toolArgDeltaCount: collector.counts['toolArgDelta'] ?? 0,
      note: toolEnds.length === 0 ? 'no tool invoked this round — shape unexercised, recorded' : undefined,
    });
  }

  // ── 腿 3：会话建立 → sessionList 广播（变更信号契约：帧到达即触发客户端重取）。
  {
    const before = collector.sessionLists.length;
    const created2 = await post('/api/sessions', { name: `B3-E2E 列表广播 ${stamp}`, sessionKind: 'temp' });
    const sid2 = created2.body?.id;
    let listFrame = null;
    if (created2.status === 200 && sid2) {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && collector.sessionLists.length === before) await sleep(200);
      listFrame = collector.sessionLists[collector.sessionLists.length - 1] ?? null;
      if (listFrame) {
        const shapeOk = Array.isArray(listFrame.sessions)
          && listFrame.sessions.every((s) => typeof s.id === 'string' && typeof s.updatedAt === 'number')
          && typeof listFrame.activeId !== 'undefined';
        const containsNew = Array.isArray(listFrame.sessions)
          && listFrame.sessions.some((s) => s.id === sid2);
        // 客户端契约：帧=变更信号，随后 REST 重取应读到新行（实测引擎帧快照先于新行落库）。
        const refetched = await fetch(BASE + '/api/sessions', { headers: authHeaders() });
        const rb = await refetched.json().catch(() => null);
        const rows = Array.isArray(rb) ? rb : (Array.isArray(rb?.sessions) ? rb.sessions : null);
        const refetchOk = rows ? rows.some((s) => s.id === sid2) : false;
        leg('L3 sessionList broadcast on create (signal→refetch contract)', shapeOk && refetchOk, {
          shapeOk,
          refetchContainsNew: refetchOk,
          containsNewInFrame: containsNew,
          sessionsInFrame: Array.isArray(listFrame.sessions) ? listFrame.sessions.length : -1,
          activeIdType: typeof listFrame.activeId,
          note: containsNew ? undefined : 'frame snapshot precedes row insert (engine-side race) — client contract is frame→refetch; refetch verified here',
        });
        await del(`/api/sessions/${encodeURIComponent(sid2)}`);
      } else {
        leg('L3 sessionList broadcast on create (signal→refetch contract)', false, { reason: 'no sessionList frame in 10s' });
      }
    } else {
      leg('L3 sessionList broadcast on create (signal→refetch contract)', false, { createStatus: created2.status });
    }
  }

  // ── 清理：删沙盒会话；顺带软读数：delete 是否触发 sessionList 广播。
  const cleanupStatus = await del(`/api/sessions/${encodeURIComponent(sid)}`);
  const delBefore = collector.sessionLists.length;
  await sleep(5000);
  const delBroadcastFrames = collector.sessionLists.length - delBefore;
  leg('cleanup sandbox sessions', cleanupStatus >= 200 && cleanupStatus < 300, {
    cleanupStatus,
    deleteBroadcastFramesIn5s: delBroadcastFrames,
    note: delBroadcastFrames === 0 ? 'engine did not broadcast sessionList on delete in 5s window (soft reading)' : undefined,
  });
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
  fs.writeFileSync(path.join(outDir, 'b3-live-streaming.json'), JSON.stringify(summary, null, 2));
  console.log(`\nALL ${allPass ? 'PASS' : 'FAIL'}  (${results.filter((r) => r.pass).length}/${results.length})  evidence: ${path.join(outDir, 'b3-live-streaming.json')}`);
  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  console.error('E2E crashed:', e && e.message);
  finish(false);
});
