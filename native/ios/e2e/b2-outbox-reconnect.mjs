// B-2 发件箱与重连同步 wire E2E（自足）：真连本机引擎，钉「重连补发按序落地 /
// 同幂等键重发不重复（messageDuplicate 收据）/ 撤回失效与未成恢复」四组腿。
// 发送走真 WS immediateInput 腿（clientMessageId 幂等键全链）——与原生端
// EngineWebSocketChannel 同一帧面（SendFrameFactory 对齐锚点）。
//
// 沙盒纪律：全部写腿走自建临时会话，结束时 DELETE 清理（与 B-1 L3 同规）。
// 凭据纪律：STANDKIT_GATEWAY_TOKEN 由调用方从引擎数据根 auth.json 注入（环境变量）；
// 本脚本零打印、零落盘、零上报该值；证据只出现「已配置/未配置」布尔与计数。
//
// 用法：
//   STANDKIT_ENGINE_URL=http://127.0.0.1:6138 STANDKIT_GATEWAY_TOKEN=… \
//     node native/ios/e2e/b2-outbox-reconnect.mjs --out <evidenceDir>
//
// 退出码：全部腿过 = 0；任一腿败 = 1（证据 JSON 照写）。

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

// ── REST 面（与 B-1 同形）─────────────────────────────────────────────

function authHeaders(withCred) {
  const h = { Accept: 'application/json' };
  if (withCred) h.Authorization = `Bearer ${TOKEN}`;
  return h;
}

async function get(pathname, query) {
  const url = new URL(BASE + pathname);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers: authHeaders(true) });
  let body = null;
  try { body = await res.json(); } catch { /* 非 JSON 也算读数 */ }
  return { status: res.status, body };
}

async function post(pathname, payload) {
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { ...authHeaders(true), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  let body = null;
  try { body = await res.json(); } catch { /* keep null */ }
  return { status: res.status, body };
}

async function del(pathname) {
  const res = await fetch(BASE + pathname, { method: 'DELETE', headers: authHeaders(true) });
  return res.status;
}

// ── 最小 RFC6455 WS 客户端（node 内置，无第三方依赖；Bearer 握手轨）────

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
    this.onclose = null;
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
      const timer = setTimeout(() => {
        req.destroy(new Error('ws upgrade timeout'));
      }, timeoutMs);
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
        socket.on('close', () => this.#closed());
        socket.on('error', () => this.#closed());
        resolve();
      });
      req.on('response', (res) => {
        clearTimeout(timer);
        reject(new Error(`ws upgrade refused: HTTP ${res.statusCode}`));
      });
      req.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      req.end();
    });
  }

  #closed() {
    if (!this.open) return;
    this.open = false;
    this.onclose?.();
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

  /** 客户端→服务端帧必须掩码（RFC6455 §5.3）。 */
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

  /** 服务端→客户端帧解包（含分片聚合与 ping 应答）。 */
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
        // ping → pong（掩码）
        this.socket.write(MiniWS.encodeFrame(payload, 0xa));
      } else if (opcode === 0x8) {
        this.#closed();
        return;
      } else if (opcode === 0x1) {
        this.onmessage?.(payload.toString('utf8'));
      }
      // 0x0 continuation/0x2 binary：引擎 B-2 面不发，忽略
    }
  }
}

// ── 等待助手 ─────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs, everyMs = 250) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await sleep(everyMs);
  }
}

/** 等一条 WS 收据（谓词匹配；超时返回 null）。 */
function waitForReceipt(ws, pred, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      ws.onmessage = null;
      resolve(null);
    }, timeoutMs);
    ws.onmessage = (text) => {
      let frame = null;
      try { frame = JSON.parse(text); } catch { return; }
      if (pred(frame)) {
        clearTimeout(timer);
        ws.onmessage = null;
        resolve(frame);
      }
    };
  });
}

/** 历史 poll：等谓词命中（断言用 latest=true 尾窗）。 */
async function waitForHistory(sid, pred, timeoutMs) {
  return waitUntil(async () => {
    const r = await get(`/api/sessions/${encodeURIComponent(sid)}/history`, { latest: 'true', limit: 50 });
    if (r.status !== 200 || !r.body?.messages) return null;
    return pred(r.body) ? r.body : null;
  }, timeoutMs);
}

const userRows = (body, cmid) =>
  (body.messages || []).filter((m) => m.type === 'user' && m.messageId === cmid);

// ── 主腿 ─────────────────────────────────────────────────────────────

async function main() {
  const wsUrl = BASE.replace(/^http/, 'ws') + '/ws';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  // ── 腿 0：Bearer 轨 WS 握手（非浏览器客户端轨 = 原生端握手轨）。
  let ws = new MiniWS(wsUrl, { Authorization: `Bearer ${TOKEN}` });
  let handshakeOk = true;
  try { await ws.connect(); } catch { handshakeOk = false; }
  leg('L0 ws handshake via Bearer rail', handshakeOk, { engine: BASE, credentialConfigured: hasCred });

  // ── 沙盒临时会话（全部写腿在此；结束 DELETE）。
  const created = await post('/api/sessions', { name: `B2-E2E 发件箱沙盒 ${stamp}`, sessionKind: 'temp' });
  const sid = created.body?.id;
  if (created.status !== 200 || !sid) {
    leg('sandbox session create', false, { createStatus: created.status });
    ws.close();
    return finish(false);
  }

  // ── 腿 1：在线发送 → messageId 对账落地（送达确认腿②的引擎侧事实）。
  const cmid1 = `b2e2e-${crypto.randomUUID()}`;
  let leg1Pass = false;
  if (handshakeOk) {
    ws.send(JSON.stringify({ type: 'immediateInput', sessionId: sid, content: 'B2-E2E 在线首发', clientMessageId: cmid1 }));
    const body = await waitForHistory(sid, (b) => userRows(b, cmid1).length >= 1, 30000);
    leg1Pass = !!body;
    leg('L1 online send lands with messageId', leg1Pass, {
      cmid: cmid1,
      historyStatus: 200,
      matchedRows: body ? userRows(body, cmid1).length : 0,
      total: body?.total ?? null,
    });
  } else {
    leg('L1 online send lands with messageId', false, { reason: 'handshake failed' });
  }

  // ── 腿 2：同幂等键重发（断线重连补发的重复帧形态）→ messageDuplicate 收据 + 不重复。
  let leg2Pass = false;
  if (handshakeOk) {
    // 模拟重连：断开 → 重握手 → 同 cmid 再发。
    ws.close();
    await sleep(300);
    ws = new MiniWS(wsUrl, { Authorization: `Bearer ${TOKEN}` });
    await ws.connect();
    const dupWait = waitForReceipt(ws, (f) => f.type === 'messageDuplicate', 30000);
    ws.send(JSON.stringify({ type: 'immediateInput', sessionId: sid, content: 'B2-E2E 在线首发', clientMessageId: cmid1 }));
    const dup = await dupWait;
    const body = await waitForHistory(sid, (b) => userRows(b, cmid1).length >= 1, 15000);
    const rowCount = body ? userRows(body, cmid1).length : 0;
    leg2Pass = !!dup && rowCount === 1;
    leg('L2 resend same clientMessageId deduped', leg2Pass, {
      cmid: cmid1,
      duplicateReceipt: dup ? { sessionId: dup.sessionId, clientMessageId: dup.clientMessageId } : null,
      historyRowsWithCmid: rowCount,
      expectExactlyOne: true,
    });
  } else {
    leg('L2 resend same clientMessageId deduped', false, { reason: 'handshake failed' });
  }

  // ── 腿 3：断网队列 → 重连按序补发（三条本地排队帧，连上后按序逐条发）。
  let leg3Pass = false;
  {
    // 断网段：本地 outbox 排队（引擎零接触）。
    const queued = [1, 2, 3].map((n) => ({
      cmid: `b2e2e-${crypto.randomUUID()}`,
      content: `B2-E2E 离线排队第${n}条`,
    }));
    ws.close();
    await sleep(300);
    // 重连（= 模拟器/App 的 connected 事件 → 按序补发触发点）。
    ws = new MiniWS(wsUrl, { Authorization: `Bearer ${TOKEN}` });
    let reconnected = true;
    try { await ws.connect(); } catch { reconnected = false; }
    if (reconnected) {
      for (const q of queued) {
        ws.send(JSON.stringify({ type: 'immediateInput', sessionId: sid, content: q.content, clientMessageId: q.cmid }));
      }
      const allThere = await waitForHistory(
        sid,
        (b) => queued.every((q) => userRows(b, q.cmid).length === 1),
        45000);
      let orderOk = false;
      if (allThere) {
        const texts = (allThere.messages || []).filter((m) => m.type === 'user').map((m) => m.text);
        const idx = queued.map((q) => texts.indexOf(q.content));
        orderOk = idx.every((i) => i >= 0) && idx[0] < idx[1] && idx[1] < idx[2];
      }
      leg3Pass = !!allThere && orderOk;
      leg('L3 offline queue ordered resend after reconnect', leg3Pass, {
        queuedCount: queued.length,
        allLandedExactlyOnce: !!allThere,
        orderOk,
        cmids: queued.map((q) => q.cmid),
      });
    } else {
      leg('L3 offline queue ordered resend after reconnect', false, { reason: 'reconnect failed' });
    }
  }

  // ── 腿 4：撤回失效——recallMessage → messageRecalled success → 尾窗不再有该行。
  let leg4Pass = false;
  {
    const cmidR = `b2e2e-${crypto.randomUUID()}`;
    ws.send(JSON.stringify({ type: 'immediateInput', sessionId: sid, content: 'B2-E2E 待撤回行', clientMessageId: cmidR }));
    const landed = await waitForHistory(sid, (b) => userRows(b, cmidR).length === 1, 30000);
    const beforeCount = landed ? userRows(landed, cmidR).length : 0;
    const recallWait = waitForReceipt(ws, (f) => f.type === 'messageRecalled', 15000);
    ws.send(JSON.stringify({ type: 'recallMessage', sessionId: sid }));
    const receipt = await recallWait;
    const gone = await waitForHistory(sid, (b) => userRows(b, cmidR).length === 0, 15000);
    leg4Pass = beforeCount === 1 && receipt?.success === true && !!gone;
    leg('L4 recall invalidates last user row', leg4Pass, {
      cmid: cmidR,
      landedBeforeRecall: beforeCount,
      recalledSuccess: receipt?.success ?? null,
      rowGoneAfterRecall: !!gone,
    });
  }

  // ── 腿 5：撤回未成恢复——空会话 recall（无 user 行）→ success=false（镜像不动，回读收平）。
  let leg5Pass = false;
  {
    const created2 = await post('/api/sessions', { name: `B2-E2E 空会话 ${stamp}`, sessionKind: 'temp' });
    const sid2 = created2.body?.id;
    if (created2.status === 200 && sid2) {
      const recallWait = waitForReceipt(ws, (f) => f.type === 'messageRecalled' && f.sessionId === sid2, 15000);
      ws.send(JSON.stringify({ type: 'recallMessage', sessionId: sid2 }));
      const receipt = await recallWait;
      leg5Pass = receipt?.success === false;
      leg('L5 recall with nothing to delete fails softly', leg5Pass, {
        success: receipt?.success ?? null,
        expectFalse: true,
      });
      await del(`/api/sessions/${encodeURIComponent(sid2)}`);
    } else {
      leg('L5 recall with nothing to delete fails softly', false, { createStatus: created2.status });
    }
  }

  // ── 清理：删沙盒会话。
  const cleanupStatus = await del(`/api/sessions/${encodeURIComponent(sid)}`);
  leg('cleanup sandbox sessions', cleanupStatus >= 200 && cleanupStatus < 300, { cleanupStatus });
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
  fs.writeFileSync(path.join(outDir, 'b2-outbox-reconnect.json'), JSON.stringify(summary, null, 2));
  console.log(`\nALL ${allPass ? 'PASS' : 'FAIL'}  (${results.filter((r) => r.pass).length}/${results.length})  evidence: ${path.join(outDir, 'b2-outbox-reconnect.json')}`);
  process.exit(allPass ? 0 : 1);
}

main().catch((e) => {
  console.error('E2E crashed:', e && e.message);
  finish(false);
});
