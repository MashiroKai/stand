#!/usr/bin/env node
// pc-control-proto-smoke.mjs — 「电脑控制」WS 面真链路冒烟（终端 PTY + 桌面流）。
//
// 前置：一个已登录的隔离/本地实例（建议用 tests/harness/isolated-browser.mjs up 起的，
// 免打扰宿主）。鉴权走 WsAuth 文件令牌 Bearer（header），Origin 须落在
// HealthRoutes.allowedProbeOrigins 白名单（127.0.0.1/localhost）。
//
// 断言：
//   T1 /ws/pc-terminal?shell=powershell → status ready（PTY 会话开）
//   T2 发 resize + echo 命令 → o 帧里见到命令回显（ConPTY 桥真输出）
//   S1 /ws/pc-screen?input=1 → status ready（采集 worker 起来）
//   S2 收到 JPEG 帧（data 长度 > 1000）
//   S3 input 帧（mouse move）不被拒（回注链路通；AV 拦截场景在此显形）
//
// 用法：node tests/pc-control-proto-smoke.mjs <baseURL> <fileToken>

import WebSocket from 'ws';

const BASE = process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:8300';
const TOKEN = process.argv[3] || process.env.TOKEN || '';
const port = new URL(BASE).port || (BASE.startsWith('https') ? 443 : 80);
const results = [];
const check = (name, ok, extra = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  return !!ok;
};

function openWs(path) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
      headers: TOKEN ? { Authorization: `Bearer ${TOKEN}`, Origin: `http://127.0.0.1:${port}` } : {},
    });
    const to = setTimeout(() => reject(new Error('ws open timeout ' + path)), 15000);
    ws.on('open', () => { clearTimeout(to); resolve(ws); });
    ws.on('error', (e) => { clearTimeout(to); reject(e); });
  });
}

function framesFor(ws, ms, onFrame) {
  return new Promise((resolve) => {
    const got = [];
    const h = (raw) => {
      try {
        const m = JSON.parse(raw.toString('utf8'));
        got.push(m);
        if (onFrame) onFrame(m);
      } catch { /* non-JSON */ }
    };
    ws.on('message', h);
    setTimeout(() => { ws.off('message', h); resolve(got); }, ms);
  });
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

// ── T1/T2 终端 ──────────────────────────────────────────────────────────────
let termOk = false;
try {
  const ws = await openWs('/ws/pc-terminal?shell=powershell');
  // 立即发首帧 resize（服务端据此开窗；2s 兜底）。
  ws.send(JSON.stringify({ type: 'resize', cols: 110, rows: 30 }));
  const readyP = new Promise((res) => {
    const h = (raw) => {
      try {
        const m = JSON.parse(raw.toString('utf8'));
        if (m.type === 'status' && m.ready) { ws.off('message', h); res(m); }
        if (m.type === 'status' && m.error) { ws.off('message', h); res(m); }
      } catch { /* ignore */ }
    };
    ws.on('message', h);
    setTimeout(() => res({ type: 'status', error: 'ready-timeout' }), 20000);
  });
  const ready = await readyP;
  termOk = check('T1 terminal status ready', ready.ready === true, JSON.stringify(ready).slice(0, 120));

  if (termOk) {
    const marker = 'PC-TERM-SMOKE-9137';
    const chunks = [];
    const collect = framesFor(ws, 9000, (m) => { if (m.type === 'o' && m.d) chunks.push(m.d); });
    await new Promise((r) => setTimeout(r, 1500)); // 等 prompt 渲染完
    ws.send(JSON.stringify({ type: 'i', d: b64(`echo ${marker}\r\n`) }));
    await collect;
    const text = Buffer.concat(chunks.map((d) => Buffer.from(d, 'base64'))).toString('utf8');
    check('T2 terminal echo roundtrip', text.includes(marker), `bytes=${text.length}`);
  }
  ws.close();
} catch (e) {
  check('T1 terminal status ready', false, String(e).slice(0, 140));
}

// ── S1-S3 桌面流 ────────────────────────────────────────────────────────────
try {
  const ws = await openWs('/ws/pc-screen?input=1');
  let readyFrame = null;
  let jpegLen = 0;
  const collect = framesFor(ws, 25000, (m) => {
    if (m.type === 'status' && m.ready && !readyFrame) readyFrame = m;
    if (m.type === 'frame' && m.frame && m.frame.data) jpegLen = Math.max(jpegLen, m.frame.data.length);
    if (m.type === 'status' && m.error && !readyFrame) readyFrame = m;
  });
  // S3：先发一个 input 帧（mouse move 到帧中心；若 worker 被杀/未起，错误会走 status）
  setTimeout(() => ws.send(JSON.stringify({ type: 'input', mouse: { x: 50, y: 50, button: 'left', action: 'move' } })), 8000);
  await collect;
  check('S1 screen status ready', !!readyFrame && readyFrame.ready === true, JSON.stringify(readyFrame || {}).slice(0, 140));
  check('S2 screen jpeg frame received', jpegLen > 1000, `maxB64Len=${jpegLen}`);
  const rejected = (readyFrame && readyFrame.error && /input|未启用/.test(readyFrame.error)) || false;
  check('S3 input frame not policy-rejected', !rejected, readyFrame && readyFrame.error ? readyFrame.error.slice(0, 80) : '');
  ws.close();
} catch (e) {
  check('S1 screen status ready', false, String(e).slice(0, 140));
  check('S2 screen jpeg frame received', false, 'skipped');
  check('S3 input frame not policy-rejected', false, 'skipped');
}

const pass = results.filter(Boolean).length;
console.log(`\npc-control-proto-smoke: ${pass}/${results.length} passed`);
process.exit(pass === results.length && results.length > 0 ? 0 : 1);
