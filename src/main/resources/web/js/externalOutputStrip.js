// externalOutputStrip.js — 外置执行器详情弹窗的「实时输出」条（外置执行器卡片状态批 2026-12-18；
// 输出可读批 2026-12-20 作者裁定③重做渲染面）。
//
// 作者诉求：「使用外置执行器 qoder，显示已中断，我不知道它在没在跑」——除卡片状态修正
// （DelegateCard 活性口径 ∪ ExternalOutputStore）外，详情弹窗里要能直接看见它在产出什么。
// 输出可读批（2026-12-20）：headless stream-json 是逐行 JSON 事件流，原样渲染 = 满屏原始
// JSON、权限拒绝完全不可读——改为**投影摘要渲染**（引擎 ExternalOutputProjection 单行
// 分类 + 计数；本条只做文案映射与渲染）：
//   · meta 行 = 「状态 · 可读 N 行 · 事件 M 行」；
//   · tail 默认渲染可读事件（权限拒绝与结果各一行摘要）；
//   · raw 原文折叠进「查看原文」切换（toggle 按钮）。
//
// 数据面 = 既有 `GET /api/delegates/:id/output?offset=N`（[[delegateApi.fetchDelegateOutput]]，
// 引擎侧 [[ExternalOutputStore]] 缓冲 + 投影）——零新协议、零新页面；运行中 ~2s 增量轮询，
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
const MAX_READABLE_EVENTS = 500;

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
.bgeos-toggle {
  flex-shrink: 0;
  margin-left: auto;
  border: none;
  background: none;
  padding: 0;
  font: inherit;
  color: var(--color-accent, var(--color-text-muted));
  cursor: pointer;
}
.bgeos-toggle:disabled { cursor: default; opacity: 0.6; }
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

// 引擎 wire kind → 渲染类与 i18n 键（ExternalOutputProjection.Kind productPrefix）。
const KIND_KEYS = {
  AssistantText: 'text',
  ToolCall: 'tool',
  PermissionDenied: 'denied',
  Result: 'result',
  Other: 'other',
  Noise: 'noise',
};

/** 单个可读事件 → 一段摘要行（权限拒绝与结果各一行摘要；助手文本逐字）。 */
function renderEventLine(ev) {
  const kind = KIND_KEYS[ev && ev.kind] || 'other';
  const label = String((ev && ev.label) || '').trim();
  const detail = String((ev && ev.detail) || '').trim();
  if (kind === 'text') return detail; // 助手文本逐字渲染
  if (kind === 'denied') return `[${t('externalOutput.kindDenied')}]${label ? ' ' + label : ''}${detail ? '：' + detail : ''}`;
  if (kind === 'tool') return `[${t('externalOutput.kindTool')}]${label ? ' ' + label : ''}${detail ? '：' + detail : ''}`;
  if (kind === 'result') return `[${t('externalOutput.kindResult')}]${detail ? ' ' + detail : ''}`;
  if (kind === 'noise') return detail ? `[${t('externalOutput.kindNoise')}] ${detail}` : '';
  return ''; // other（init/协议事件）不渲染——只计入事件行数
}

function metaText(status, counts) {
  const parts = [];
  if (status) parts.push(statusLabel(status));
  if (Number.isFinite(Number(counts.readable)) && Number(counts.readable) > 0) {
    parts.push(t('externalOutput.readableLines', { n: Number(counts.readable).toLocaleString() }));
  }
  if (Number.isFinite(Number(counts.event)) && Number(counts.event) > 0) {
    parts.push(t('externalOutput.eventLines', { n: Number(counts.event).toLocaleString() }));
  }
  // 旧引擎回退（无投影字段）：退回既有总行数键，meta 恒有数字。
  if (
    parts.length === 1 &&
    Number.isFinite(Number(counts.totalLines)) &&
    Number(counts.totalLines) > 0
  ) {
    parts.push(t('externalOutput.lines', { lines: Number(counts.totalLines).toLocaleString() }));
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
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'bgeos-toggle bgeos-hidden';
  toggle.textContent = t('externalOutput.viewRaw');
  head.append(label, meta, toggle);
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
    toggle,
    offset: 0,
    text: '',
    readable: [],
    rawMode: false,
    counts: { readable: NaN, event: NaN, totalLines: NaN },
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

  const toggleHandler = () => {
    state.rawMode = !state.rawMode;
    toggle.textContent = state.rawMode ? t('externalOutput.viewReadable') : t('externalOutput.viewRaw');
    paint();
  };
  toggle.addEventListener('click', toggleHandler);

  const paint = () => {
    const shown = state.rawMode ? state.text : state.readable.map(renderEventLine).filter(Boolean).join('\n');
    const stickBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
    if (pre.textContent !== shown) pre.textContent = shown;
    if (stickBottom) pre.scrollTop = pre.scrollHeight;
    const hasText = shown.length > 0;
    if (empty) empty.classList.toggle('bgeos-hidden', hasText);
    toggle.classList.toggle('bgeos-hidden', state.text.length === 0);
    const text = metaText(state.lastStatus, state.counts);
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
    // 投影面（输出可读批 ③）：计数用引擎累计值；本切片事件追加进可读列表（尾窗 cap）。
    if (Number.isFinite(Number(res.readableLines))) state.counts.readable = Number(res.readableLines);
    if (Number.isFinite(Number(res.eventLines))) state.counts.event = Number(res.eventLines);
    if (Number.isFinite(Number(res.totalLines))) state.counts.totalLines = Number(res.totalLines);
    if (Array.isArray(res.events) && res.events.length) {
      state.readable = state.readable.concat(res.events).slice(-MAX_READABLE_EVENTS);
    }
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
