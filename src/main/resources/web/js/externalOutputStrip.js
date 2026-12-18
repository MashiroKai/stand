// externalOutputStrip.js — 外置执行器详情弹窗的「实时输出」条（外置执行器卡片状态批 2026-12-18）。
//
// 作者诉求：「使用外置执行器 qoder，显示已中断，我不知道它在没在跑」——除卡片状态修正
// （DelegateCard 活性口径 ∪ ExternalOutputStore）外，详情弹窗里要能直接看见它在产出什么。
//
// 数据面 = 既有 `GET /api/delegates/:id/output?offset=N`（[[delegateApi.fetchDelegateOutput]]，
// 引擎侧 [[ExternalOutputStore]] 缓冲）——零新协议、零新页面；运行中 ~2s 增量轮询，
// 终态收一拍后停；弹窗关闭卸载（closeStepPopup 调用 [[unmountExternalOutputStrip]]）。
// 位置/样式同 bgAgentWorkStrip 窄条族：弹窗头下、聊天体上；玻璃语言 + 既有 CSS 变量。
// XSS 纪律：动态文本一律 textContent。

import { t } from './i18n.js';
import { setHtmlTree } from './dom.js';
import { fetchDelegateOutput } from './delegateApi.js';
import { statusLabel } from './chat/delegateRefCard.js';

const CSS_ID = 'bgagent-external-output-css';
const REFRESH_MS = 2000;
const MAX_TAIL_CHARS = 8000;
const MAX_TAIL_LINES = 120;
const MAX_FAILS = 5;

const STRIP_CSS = `<style id="${CSS_ID}">
.bgeos {
  border-bottom: 1px solid var(--glass-border);
  padding: var(--ds-space-1h) var(--ds-space-4);
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-1);
  flex-shrink: 0;
  font: 400 var(--ds-fs-meta) -apple-system, BlinkMacSystemFont, sans-serif;
  color: var(--color-text-muted);
}
.bgeos-head { display: flex; align-items: center; gap: var(--ds-space-1h); min-width: 0; }
.bgeos-label { flex-shrink: 0; font-weight: 500; color: var(--color-frame-text-dim, var(--color-text-muted)); }
.bgeos-meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.bgeos-tail {
  margin: 0;
  max-height: 120px;
  overflow-y: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  word-break: break-all;
  font-family: ui-monospace, SFMono-Regular, monospace;
  font-size: var(--ds-fs-meta);
  color: var(--color-text);
}
.bgeos-tail:empty { display: none; }
.bgeos-empty { color: var(--color-frame-text-dim, var(--color-text-muted)); }
.bgeos-hidden { display: none; }
</style>`;

let mounted = null;

function ensureCss() {
  if (!document.getElementById(CSS_ID)) {
    const holder = document.createElement('div');
    setHtmlTree(holder, STRIP_CSS);
    document.head.appendChild(holder.firstElementChild);
  }
}

function trimTail(text) {
  let out = text;
  if (out.length > MAX_TAIL_CHARS) out = out.slice(out.length - MAX_TAIL_CHARS);
  const lines = out.split('\n');
  if (lines.length > MAX_TAIL_LINES) out = lines.slice(lines.length - MAX_TAIL_LINES).join('\n');
  return out;
}

function metaText(status, totalLines) {
  const parts = [];
  if (status) parts.push(statusLabel(status));
  if (Number.isFinite(Number(totalLines)) && Number(totalLines) > 0) {
    parts.push(t('externalOutput.lines', { lines: Number(totalLines).toLocaleString() }));
  }
  return parts.join(' · ');
}

/**
 * 在详情弹窗聊天体上方挂一条外置执行器实时输出（仅 external-* 会话）。
 * @param {string} sessionId
 * @param {HTMLElement} modal
 * @param {HTMLElement} chatContainer
 */
export function mountExternalOutputStrip(sessionId, modal, chatContainer) {
  unmountExternalOutputStrip();
  if (!sessionId || !String(sessionId).startsWith('external-') || !modal || !chatContainer) return;
  ensureCss();

  const root = document.createElement('div');
  root.className = 'bgeos';
  root.setAttribute('aria-label', t('externalOutput.aria'));
  const head = document.createElement('div');
  head.className = 'bgeos-head';
  const label = document.createElement('span');
  label.className = 'bgeos-label';
  label.textContent = t('externalOutput.title');
  const meta = document.createElement('span');
  meta.className = 'bgeos-meta';
  head.append(label, meta);
  const pre = document.createElement('pre');
  pre.className = 'bgeos-tail';
  const empty = document.createElement('div');
  empty.className = 'bgeos-empty';
  empty.textContent = t('externalOutput.empty');
  root.append(head, pre, empty);
  modal.insertBefore(root, chatContainer);

  const state = {
    sessionId,
    root,
    pre,
    meta,
    empty,
    offset: 0,
    text: '',
    timer: null,
    closed: false,
    fails: 0,
    lastStatus: '',
  };
  mounted = state;

  const stop = () => {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  };

  const paint = () => {
    const stickBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
    if (pre.textContent !== state.text) pre.textContent = state.text;
    if (stickBottom) pre.scrollTop = pre.scrollHeight;
    const hasText = state.text.length > 0;
    if (empty) empty.classList.toggle('bgeos-hidden', hasText);
    const text = metaText(state.lastStatus, state.totalLines);
    if (meta.textContent !== text) meta.textContent = text;
  };

  const tick = async () => {
    if (state.closed || mounted !== state) return;
    const res = await fetchDelegateOutput(sessionId, state.offset);
    if (state.closed || mounted !== state) return;
    if (!res) {
      state.fails += 1;
      if (state.fails >= MAX_FAILS) {
        state.empty.textContent = t('externalOutput.unavailable');
        state.empty.classList.remove('bgeos-hidden');
        stop();
      } else {
        state.timer = setTimeout(tick, REFRESH_MS);
      }
      return;
    }
    state.fails = 0;
    if (typeof res.output === 'string' && res.output) state.text = trimTail(state.text + res.output);
    if (Number.isFinite(Number(res.nextOffset))) state.offset = Number(res.nextOffset);
    if (typeof res.status === 'string') state.lastStatus = res.status;
    if (Number.isFinite(Number(res.totalLines))) state.totalLines = Number(res.totalLines);
    paint();
    if (state.lastStatus && state.lastStatus !== 'running') {
      stop();
      return;
    }
    state.timer = setTimeout(tick, REFRESH_MS);
  };

  paint();
  void tick();
}

/** 卸载（closeStepPopup 调用）：停轮询、摘元素。幂等。 */
export function unmountExternalOutputStrip() {
  if (!mounted) return;
  mounted.closed = true;
  if (mounted.timer) clearTimeout(mounted.timer);
  if (mounted.root && mounted.root.isConnected) mounted.root.remove();
  mounted = null;
}
