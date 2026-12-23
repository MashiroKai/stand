/**
 * pcControl.js — 控制台「电脑控制」Canvas 页（2026-12-23 批）。
 *
 * 上半 = 实时桌面（JPEG 帧流 over /ws/pc-screen；?input=1 时鼠标/滚轮/键盘回注）；
 * 下半 = 内置终端（ConPTY over /ws/pc-terminal；shell 下拉=平台白名单分段钮）。
 *
 * 安全边界（与后端闸对齐）：
 *  · 人点「启动」才连（无自动连）；「停止」/关页即断（断开即回收会话）；
 *  · 仅网关本机；未登录/未授权 → WS 403（status 错误帧透出）；
 *  · 服务端 allowInput/enabled 热读——前端只透出服务端判定（status.input）。
 *
 * xterm 装载：vendored-and-pinned（web/vendor/xterm/，台账见 package.json
 * vendorAssets）；首个启动动作时注入 script（单飞），零 CDN、零运行期拉包。
 */
import {
  isCanvasOpen,
  openCanvas,
  openTab,
  hasTab,
  setActiveTab,
  getTabPane,
  registerCanvasPanelButton,
} from './canvas.js';
import { t } from './i18n.js';
import { createIconsIn } from './utils.js';

let started = false;

/** Activity-bar 入口注册（模块被 main.js 静态导入即生效；同 plugins.js 形）。 */
export function initPcControl() {
  if (started) return;
  started = true;
  registerCanvasPanelButton('pc-control', 'pc-control-btn', () => openPcControl());
}

/* ── 打开/渲染 ──────────────────────────────────────────────────────────── */

export function openPcControl() {
  if (!isCanvasOpen()) openCanvas();
  if (hasTab('pc-control')) {
    setActiveTab('pc-control');
  } else {
    openTab('pc-control', t('activity.pcControl'), { type: 'pc-control', closable: true });
  }
  renderPcControl();
}

function pcContentEl() {
  const pane = getTabPane('pc-control');
  if (!pane) return null;
  let el = pane.querySelector('#pc-control-content');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pc-control-content';
    el.className = 'pc-control-page';
    pane.appendChild(el);
  }
  return el;
}

function platformShells() {
  const ua = navigator.userAgent || '';
  if (/Win/i.test(ua)) return ['powershell', 'cmd'];
  if (/Mac|Darwin/i.test(ua)) return ['bash', 'zsh'];
  return ['bash'];
}

let state = null;

function renderPcControl() {
  const host = pcContentEl();
  if (!host) return;
  if (host.dataset.rendered === '1') return;
  host.dataset.rendered = '1';

  const shells = platformShells();
  host.innerHTML = `
    <div class="pc-ctl-bar">
      <div class="pc-ctl-title">${t('pcControl.title')}</div>
      <div class="pc-ctl-shells" id="pc-ctl-shells"></div>
      <div class="pc-ctl-actions">
        <button id="pc-ctl-start" class="pc-ctl-btn pc-ctl-primary">${t('pcControl.start')}</button>
        <button id="pc-ctl-stop" class="pc-ctl-btn" disabled>${t('pcControl.stop')}</button>
      </div>
      <span class="pc-ctl-status" id="pc-ctl-status"></span>
    </div>
    <div class="pc-ctl-note">${t('pcControl.note')}</div>
    <div class="pc-ctl-screen">
      <img id="pc-ctl-img" alt="live desktop" draggable="false" tabindex="0" />
      <div class="pc-ctl-screen-empty" id="pc-ctl-screen-empty">${t('pcControl.screenIdle')}</div>
    </div>
    <div class="pc-ctl-term"><div id="pc-ctl-term"></div></div>`;

  const shellsEl = host.querySelector('#pc-ctl-shells');
  let selectedShell = shells[0];
  shells.forEach((sh, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pc-ctl-btn pc-ctl-shell' + (i === 0 ? ' pc-ctl-active' : '');
    b.textContent = shellLabel(sh);
    b.addEventListener('click', () => {
      if (state) return; // 会话进行中不切换（停止后再换）
      selectedShell = sh;
      shellsEl.querySelectorAll('.pc-ctl-shell').forEach((x) => x.classList.remove('pc-ctl-active'));
      b.classList.add('pc-ctl-active');
    });
    shellsEl.appendChild(b);
  });

  host.querySelector('#pc-ctl-start').addEventListener('click', () => startControl(host, selectedShell));
  host.querySelector('#pc-ctl-stop').addEventListener('click', () => stopControl());
  createIconsIn(host);
}

function shellLabel(sh) {
  return { powershell: 'PowerShell', cmd: 'CMD', bash: 'bash', zsh: 'zsh' }[sh] || sh;
}

function setStatus(msg, isError) {
  const el = document.getElementById('pc-ctl-status');
  if (el) {
    el.textContent = msg || '';
    el.classList.toggle('pc-ctl-status-err', !!isError);
  }
}

/* ── 会话生命周期 ───────────────────────────────────────────────────────── */

function stopControl() {
  if (state) {
    try { state.termWs && state.termWs.close(); } catch { /* noop */ }
    try { state.screenWs && state.screenWs.close(); } catch { /* noop */ }
    try { state.term && state.term.dispose(); } catch { /* noop */ }
    state = null;
  }
  const host = document.getElementById('pc-control-content');
  if (host) {
    const btn = host.querySelector('#pc-ctl-stop');
    if (btn) btn.disabled = true;
    const start = host.querySelector('#pc-ctl-start');
    if (start) start.disabled = false;
    const img = host.querySelector('#pc-ctl-img');
    if (img) img.removeAttribute('src');
    const empty = host.querySelector('#pc-ctl-screen-empty');
    if (empty) empty.style.display = '';
  }
  setStatus(t('pcControl.stopped'), false);
}

async function startControl(host, shell) {
  stopControl();
  host.querySelector('#pc-ctl-start').disabled = true;
  host.querySelector('#pc-ctl-stop').disabled = false;
  setStatus(t('pcControl.starting'), false);

  try {
    await ensureXterm();
  } catch (e) {
    setStatus(t('pcControl.xtermFail'), true);
    return;
  }
  startTerminal(host, shell);
  startScreen(host);
}

/* ── 终端（下半）────────────────────────────────────────────────────────── */

function startTerminal(host, shell) {
  const holder = host.querySelector('#pc-ctl-term');
  holder.innerHTML = '';
  const term = new window.Terminal({
    cursorBlink: true,
    fontFamily: 'Consolas, Menlo, monospace',
    fontSize: 13,
    scrollback: 5000,
    theme: { background: '#141820', foreground: '#d8dee9' },
  });
  const fit = new (window.FitAddon.FitAddon || window.FitAddon)();
  term.loadAddon(fit);
  term.open(holder);
  try { fit.fit(); } catch { /* 容器未布局时忽略 */ }

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/pc-terminal?shell=${encodeURIComponent(shell)}`);
  ws.binaryType = 'arraybuffer';

  // 开窗尺寸：连接即发首帧 resize（服务端据此 conhost --width/--height 开窗）。
  ws.onopen = () => {
    let dims = null;
    try { dims = fit.proposeDimensions(); } catch { /* noop */ }
    ws.send(JSON.stringify({ type: 'resize', cols: (dims && dims.cols) || 120, rows: (dims && dims.rows) || 30 }));
  };

  term.onData((data) => {
    if (ws.readyState !== 1) return;
    ws.send(JSON.stringify({ type: 'i', d: u8ToB64(new TextEncoder().encode(data)) }));
  });
  term.onResize(({ cols, rows }) => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'resize', cols, rows }));
  });

  const ro = new ResizeObserver(() => {
    try { fit.fit(); } catch { /* noop */ }
  });
  ro.observe(holder);

  ws.onmessage = (ev) => {
    let m = null;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (!m) return;
    if (m.type === 'o' && m.d) {
      term.write(b64ToU8(m.d));
    } else if (m.type === 'status') {
      if (m.ready) { term.focus(); setStatus(t('pcControl.running'), false); }
      else if (m.error) setStatus(m.error, true);
    } else if (m.type === 'exit') {
      setStatus(t('pcControl.termExit') + (m.code ?? ''), false);
      term.write('\r\n\x1b[2m— session exited —\x1b[0m\r\n');
    }
  };
  ws.onerror = () => setStatus(t('pcControl.termFail'), true);
  ws.onclose = () => { /* 停止/断开：UI 由 stopControl 或 status 负责 */ };

  state = Object.assign(state || {}, { term, termWs: ws, fit });
  term.focus();
}

/* ── 实时桌面（上半）────────────────────────────────────────────────────── */

function startScreen(host) {
  const img = host.querySelector('#pc-ctl-img');
  const emptyEl = host.querySelector('#pc-ctl-screen-empty');
  const dims = { w: 0, h: 0 };
  let inputEnabled = false;

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/pc-screen?input=1`);

  const send = (obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

  ws.onmessage = (ev) => {
    let m = null;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (!m) return;
    if (m.type === 'frame' && m.frame && m.frame.data) {
      img.src = `data:image/jpeg;base64,${m.frame.data}`;
      emptyEl.style.display = 'none';
      const md = m.frame.metadata || {};
      dims.w = md.width || 0;
      dims.h = md.height || 0;
    } else if (m.type === 'status') {
      if (m.ready) inputEnabled = !!m.input;
      if (m.error) setStatus(m.error, true);
    }
  };
  ws.onerror = () => setStatus(t('pcControl.screenFail'), true);

  const frameXY = (ev) => {
    const r = img.getBoundingClientRect();
    const fw = dims.w || img.naturalWidth || 1;
    const fh = dims.h || img.naturalHeight || 1;
    return {
      x: Math.max(0, Math.round(((ev.clientX - r.left) / r.width) * fw)),
      y: Math.max(0, Math.round(((ev.clientY - r.top) / r.height) * fh)),
    };
  };
  const mouse = (action, button, ev) => {
    if (!inputEnabled || !ev) return;
    const { x, y } = frameXY(ev);
    send({ type: 'input', mouse: { x, y, button: button || 'left', action } });
  };

  img.addEventListener('pointerdown', (ev) => {
    if (!inputEnabled) return;
    ev.preventDefault();
    img.focus();
    img.setPointerCapture(ev.pointerId);
    mouse('down', ev.button === 2 ? 'right' : ev.button === 1 ? 'middle' : 'left', ev);
  });
  img.addEventListener('pointermove', (ev) => {
    if (!inputEnabled) return;
    mouse('move', null, ev);
  });
  img.addEventListener('pointerup', (ev) => {
    if (!inputEnabled) return;
    mouse('up', ev.button === 2 ? 'right' : ev.button === 1 ? 'middle' : 'left', ev);
  });
  img.addEventListener('contextmenu', (ev) => ev.preventDefault());
  img.addEventListener('wheel', (ev) => {
    if (!inputEnabled) return;
    ev.preventDefault();
    send({ type: 'input', wheel: { delta: Math.round(ev.deltaY) } });
  }, { passive: false });

  const keyHandler = (down) => (ev) => {
    if (!inputEnabled) return;
    // 浏览器快捷键让位（转发给远端）；F5/开发者工具等系统键不拦。
    if (ev.key === 'F5' || (ev.ctrlKey && ev.key === 'F12')) return;
    if (ev.key === 'F11' || ev.key === 'F12') return;
    ev.preventDefault();
    send({ type: 'input', key: { code: ev.code, down } });
  };
  img.addEventListener('keydown', keyHandler(true));
  img.addEventListener('keyup', keyHandler(false));

  state = Object.assign(state || {}, { screenWs: ws });
}

/* ── xterm 单飞装载 ─────────────────────────────────────────────────────── */

let xtermPromise = null;
function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('load failed: ' + src));
    document.head.appendChild(s);
  });
}
function ensureXterm() {
  if (window.Terminal && window.FitAddon) return Promise.resolve();
  if (!xtermPromise) {
    xtermPromise = loadScriptOnce('/vendor/xterm/xterm.js').then(() =>
      loadScriptOnce('/vendor/xterm/addon-fit.js')
    );
  }
  return xtermPromise;
}

/* ── base64 helpers ─────────────────────────────────────────────────────── */

function b64ToU8(b64) {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function u8ToB64(u) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < u.length; i += CH) s += String.fromCharCode.apply(null, u.subarray(i, i + CH));
  return btoa(s);
}

/* 入口注册（main.js 侧效导入即生效；DOM 就绪后挂，同 plugins.js 模块级注册形）。 */
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPcControl);
} else {
  initPcControl();
}
