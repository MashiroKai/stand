// delegateCard.js — Lightweight live status card for Delegate tool calls.
// Shares the Handoff card design language (AskUser card surface tokens) in a
// compact two-line form, synced live via WebSocket agent events and hydrated
// from GET /api/delegates/:id/card on refresh / history replay.

import { onMessage } from './ws.js';
import { authHeaders } from './flowHelpers.js';
import state from './state.js';
import { t } from './i18n.js';
import { createCounterScheduler, createSecondTicker } from './chat/liveCounterScheduler.js';
import {
  formatCompactTokens,
  normalizeTokenUsage,
  createUsageTracker,
  applyServerUsage,
  applyRoundUsage,
  trackerUsage,
  trackerLastRound,
} from './delegateUsage.js';

export { formatCompactTokens, normalizeTokenUsage };

/**
 * @typedef {Object} DelegateCardState
 * @property {string} delegateId
 * @property {string} name
 * @property {string} project
 * @property {string} task
 * @property {string} executor
 * @property {string} status
 * @property {string} phase
 * @property {string} currentTool
 * @property {string} waitingMode
 * @property {string} freezeReason
 * @property {string} errorFirstLine
 * @property {string} resultSummary
 * @property {string} model
 * @property {{ additions: number, deletions: number, files?: number } | null} diffStats
 * @property {{ inputTokens: number, outputTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number, totalTokens: number, rounds?: number } | null} tokenUsage
 * @property {ReturnType<typeof createUsageTracker>} usageTracker 用量累计器（#5531 会话累计卡批：applyServerUsage/trackerUsage 单源）
 * @property {{ inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number, rounds: number } | null} liveUsage
 * @property {{ additions: number, deletions: number, paths: Set<string> } | null} localDiff
 * @property {{ additions: number, deletions: number, files: number } | null} serverDiffStats
 * @property {{ inputTokens: number, outputTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number, rounds?: number } | null} lastRoundUsage 上一轮用量快照（#5531 会话累计卡批：末轮读数展示）
 * @property {number} startedAt
 * @property {number} completedAt
 * @property {number} lastWsEventAt
 */

/** @type {Map<string, DelegateCardState>} */
const delegateStates = new Map();

/** @type {Map<string, Set<HTMLElement>>} */
const cardElements = new Map();

/** @type {Map<string, Promise<void>>} */
const inflightHydrations = new Map();

/** @type {Map<string, number>} */
const throttledRefreshTimers = new Map();

const STREAM_THROTTLE_MS = 1500;

let wsSubscribed = false;
/** @type {ReturnType<typeof createSecondTicker>|null} */
let elapsedTicker = null;

/** @type {Set<string>} */
const pendingStatRefreshes = new Set();
let statWindowFocused = true;
let statListenersBound = false;

function statRefreshPaused() {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'hidden' || !statWindowFocused;
}

// 实时计数（token/diff）走 #4864 同款帧合并调度：事件到 → 每动画帧最多写一次 DOM，
// 页面隐藏/窗口失焦期间零渲染，恢复可见时一次性对齐最新值；零定时器、零轮询。
const statRefreshScheduler = createCounterScheduler({
  raf: (cb) => requestAnimationFrame(cb),
  caf: (id) => cancelAnimationFrame(id),
  isPaused: statRefreshPaused,
  apply: () => {
    const ids = Array.from(pendingStatRefreshes);
    pendingStatRefreshes.clear();
    // 计数更新只刷 meta 行（数字/翻转字），不重走整卡文本写入——避免
    // token/diff 帧打断耗时走字或造成无谓的 DOM/布局抖动。
    for (const id of ids) refreshStatsForId(id);
  },
});

function ensureStatVisibilityBinding() {
  if (statListenersBound || typeof window === 'undefined') return;
  statListenersBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeStatRefresh();
  });
  window.addEventListener('focus', () => {
    statWindowFocused = true;
    resumeStatRefresh();
  });
  window.addEventListener('blur', () => {
    statWindowFocused = false;
  });
}

function resumeStatRefresh() {
  if (statRefreshPaused()) return;
  statRefreshScheduler.resume();
  elapsedTicker?.resume();
  tickElapsedCards();
}

function setTextIfChanged(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

/** 统计数字刷新队列：按 delegate 去重，下一动画帧统一落地。 */
function scheduleStatRefresh(delegateId) {
  if (!delegateId) return;
  ensureStatVisibilityBinding();
  pendingStatRefreshes.add(delegateId);
  statRefreshScheduler.push(delegateId);
}

const STATUS_LABELS = {
  running: '运行中',
  waiting: '等待中',
  standby: '待命',
  frozen: '已暂停',
  restarting: '恢复中',
  'pending-recovery': '待恢复',
  interrupted: '已中断',
  blocked: '受阻',
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
  cancelled: '已取消',
  'ready-to-merge': '待合并',
  unknown: '未知',
};

const TERMINAL_STATUSES = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
  'ready-to-merge',
]);

function firstLine(text) {
  if (typeof text !== 'string') return '';
  const line = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return line || '';
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function formatModelName(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const slashIdx = trimmed.indexOf('/');
  return slashIdx > 0 ? trimmed.slice(slashIdx + 1).trim() : trimmed;
}

export function normalizeDiffStats(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const additions = Number(raw.additions ?? raw.added ?? 0) || 0;
  const deletions = Number(raw.deletions ?? raw.removed ?? 0) || 0;
  const files = Number(raw.files ?? 0) || 0;
  if (additions <= 0 && deletions <= 0) return null;
  return { additions, deletions, files };
}

/** DiffUtil 结果契约（src/main/scala/nebflow/core/tools/DiffUtil.scala）：Write/Edit 成功
 *  首行 `OK:CREATED <name>, N lines` 或 `OK:UPDATED <name>, A added, R removed`。 */
const CREATED_RESULT_RE = /^OK:CREATED\s+(\S+?),\s*(\d+)\s+lines?/i;
const UPDATED_RESULT_RE = /^OK:UPDATED\s+(\S+?),\s*(\d+)\s+added,\s*(\d+)\s+removed/i;

/**
 * 解析一条 Write/Edit 成功结果（agentToolEnd.content / summary）为增删行数。
 * 无 worktree 的 delegate（seat 运行模式）靠它在前端实时累计 diff。
 * @param {unknown} text
 * @param {string} [path]
 * @returns {{ path: string, additions: number, deletions: number } | null}
 */
export function parseToolResultDiff(text, path = '') {
  if (typeof text !== 'string' || !text) return null;
  const header = text.split(/\r?\n/, 1)[0] || '';
  const updated = UPDATED_RESULT_RE.exec(header);
  if (updated) {
    return {
      path: path || updated[1],
      additions: Number(updated[2]) || 0,
      deletions: Number(updated[3]) || 0,
    };
  }
  const created = CREATED_RESULT_RE.exec(header);
  if (created) {
    return {
      path: path || created[1],
      additions: Number(created[2]) || 0,
      deletions: 0,
    };
  }
  return null;
}

/** @param {any} input */
function toolInputPath(input) {
  if (!input || typeof input !== 'object') return '';
  const raw = input.file_path || input.path || input.notebook_path || input.filePath || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Apply a server cumulative snapshot onto the state's usage tracker. */
function applyServerUsageToState(st, rawUsage) {
  if (!st.usageTracker) st.usageTracker = createUsageTracker();
  if (!applyServerUsage(st.usageTracker, rawUsage)) return false;
  st.tokenUsage = trackerUsage(st.usageTracker);
  return true;
}

/** Apply one live round delta onto the state's usage tracker. */
function applyRoundUsageToState(st, delta) {
  if (!st.usageTracker) st.usageTracker = createUsageTracker();
  if (!applyRoundUsage(st.usageTracker, delta)) return false;
  st.tokenUsage = trackerUsage(st.usageTracker);
  st.lastRoundUsage = trackerLastRound(st.usageTracker);
  return true;
}

/** 服务端 worktree diffStats 优先；无 worktree 时回落到本轮本地解析累计。 */
function applyEffectiveDiff(st) {
  if (st.serverDiffStats) {
    st.diffStats = st.serverDiffStats;
    return;
  }
  if (st.localDiff && (st.localDiff.additions > 0 || st.localDiff.deletions > 0)) {
    st.diffStats = normalizeDiffStats({
      additions: st.localDiff.additions,
      deletions: st.localDiff.deletions,
      files: st.localDiff.paths.size,
    });
  }
}

function recordLocalDiff(st, msg) {
  if (!msg || msg.isError) return false;
  const content = typeof msg.content === 'string' && msg.content
    ? msg.content
    : (typeof msg.summary === 'string' ? msg.summary : '');
  const parsed = parseToolResultDiff(content, toolInputPath(msg.input));
  if (!parsed) return false;
  if (!st.localDiff) {
    st.localDiff = { additions: 0, deletions: 0, paths: new Set() };
  }
  st.localDiff.additions += parsed.additions;
  st.localDiff.deletions += parsed.deletions;
  if (parsed.path) st.localDiff.paths.add(parsed.path);
  applyEffectiveDiff(st);
  return true;
}

function getStatusLabel(st) {
  if (st.status === 'waiting') {
    if (st.waitingMode === 'bg-task') return '等待后台';
    if (st.waitingMode === 'subagent') return '等待子代理';
    if (st.waitingMode === 'ask-host') return '等待确认';
    return STATUS_LABELS.waiting;
  }
  return STATUS_LABELS[st.status] || STATUS_LABELS.unknown;
}

function mapWireStatus(wire) {
  switch (wire) {
    case 'running':
      return 'running';
    case 'waiting':
      return 'waiting';
    case 'completed':
      return 'completed';
    case 'partial':
      return 'partial';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'ready-to-merge':
      return 'ready-to-merge';
    case 'interrupted':
      return 'interrupted';
    case 'pending-recovery':
      return 'pending-recovery';
    case 'restarting':
      return 'restarting';
    case 'standby':
      return 'standby';
    case 'blocked':
      return 'blocked';
    case 'frozen':
      return 'frozen';
    default:
      return 'unknown';
  }
}

function mapSnapshotStatus(rawStatus) {
  if (!rawStatus) return 'running';
  const s = String(rawStatus).toLowerCase();
  if (s === 'processing' || s === 'running') return 'running';
  if (s === 'waiting' || s === 'waitingforuser' || s === 'waiting-input') return 'waiting';
  if (s === 'standby') return 'standby';
  if (s === 'frozen') return 'frozen';
  if (s === 'pending-recovery') return 'pending-recovery';
  if (s === 'interrupted') return 'interrupted';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (s === 'done' || s === 'completed') return 'completed';
  return 'running';
}

function isRunningLike(status) {
  return status === 'running' || status === 'restarting';
}

function computePhaseText(st) {
  if (st.status === 'running') {
    if (st.waitingMode === 'merge') return '等待合并';
    if (st.waitingMode === 'standby') return '等待指令中';
    if (st.currentTool) return `正在调用 ${st.currentTool}`;
    if (st.phase === 'thinking') return '思考中…';
    if (st.phase === 'responding') return '生成回复中…';
    if (st.phase && st.phase !== 'tool') return st.phase;
    return firstLine(st.task) || '后台执行中…';
  }
  if (st.status === 'waiting') {
    if (st.waitingMode === 'bg-task') return '正在等待后台任务完成';
    if (st.waitingMode === 'subagent') return '正在等待子代理完成';
    if (st.waitingMode === 'ask-host') return '等待人工确认中';
    if (st.waitingMode === 'standby') return '待命中，等待进一步指令';
    return '等待继续执行';
  }
  if (st.status === 'restarting') {
    return '正在恢复执行…';
  }
  if (st.status === 'frozen') {
    return st.freezeReason ? `已暂停：${st.freezeReason}` : '已暂停，等待继续';
  }
  if (st.status === 'pending-recovery') {
    return '进程重启中断，点击查看或恢复';
  }
  if (st.status === 'interrupted') {
    return '执行已中断，点击查看详情';
  }
  if (st.status === 'blocked') {
    return st.errorFirstLine || '等待前置条件';
  }
  if (st.status === 'standby') {
    return '待命中，等待进一步指令';
  }
  if (st.status === 'failed') {
    return st.errorFirstLine || '执行失败';
  }
  if (st.status === 'cancelled') {
    return '任务已取消';
  }
  if (st.status === 'ready-to-merge') {
    return firstLine(st.resultSummary) || '产出就绪，等待合并';
  }
  if (st.status === 'completed') {
    return firstLine(st.resultSummary) || '任务已完成';
  }
  return firstLine(st.task) || '点击查看详情';
}

function computeElapsedText(st, nowMs = Date.now()) {
  if (!st.startedAt) return '';
  if (
    TERMINAL_STATUSES.has(st.status) ||
    st.status === 'interrupted' ||
    st.status === 'pending-recovery'
  ) {
    if (st.completedAt && st.completedAt >= st.startedAt) {
      return formatDuration(st.completedAt - st.startedAt);
    }
    return '';
  }
  if (isRunningLike(st.status)) {
    return formatDuration(Math.max(0, nowMs - st.startedAt));
  }
  return '';
}

function pruneOrTrackConnected(els) {
  for (const el of els) {
    if (el.isConnected) {
      el.dataset.nfMounted = '1';
    } else if (el.dataset.nfMounted === '1') {
      els.delete(el);
    }
  }
}

// 外置执行器卡片（external-*）：其完成/失败事件经 durable-task 观察者提前吞掉
// （有 taskId+runId 的 agentDone 帧不落到卡片处理器），且外置会话没有进程内
// actor 可推快照——运行中每秒拍里低频拉一次 /card，终态一到即落「已完成/失败/
// 已取消」并停拍（避免卡片永远停在「运行中」）。
const externalHydrateAt = new Map();
const EXTERNAL_HYDRATE_INTERVAL_MS = 2000;

function tickElapsedCards() {
  if (statRefreshPaused()) return;
  const now = Date.now();
  let stillRunning = false;
  for (const [id, els] of cardElements.entries()) {
    const st = delegateStates.get(id);
    if (!st) continue;
    if (!isRunningLike(st.status)) continue;
    stillRunning = true;
    if (id.startsWith('external-')) {
      const last = externalHydrateAt.get(id) || 0;
      if (now - last >= EXTERNAL_HYDRATE_INTERVAL_MS) {
        externalHydrateAt.set(id, now);
        hydrateDelegateCard(id);
      }
    }
    const text = computeElapsedText(st, now);
    for (const el of els) {
      if (el.isConnected) {
        el.dataset.nfMounted = '1';
      } else if (el.dataset.nfMounted === '1') {
        els.delete(el);
        continue;
      }
      const elapsedEl = el.querySelector('.nf-dc-elapsed');
      if (elapsedEl) setTextIfChanged(elapsedEl, text);
    }
  }
  if (!stillRunning) stopElapsedTicker();
}

function firstRunningStartedAt() {
  for (const [id, els] of cardElements.entries()) {
    if (!els || els.size === 0) continue;
    const st = delegateStates.get(id);
    if (st && isRunningLike(st.status) && st.startedAt) return st.startedAt;
  }
  return 0;
}

function stopElapsedTicker() {
  if (!elapsedTicker) return;
  elapsedTicker.stop();
  elapsedTicker = null;
}

function syncElapsedTimer() {
  ensureStatVisibilityBinding();
  let hasRunning = false;
  for (const [id, els] of cardElements.entries()) {
    pruneOrTrackConnected(els);
    if (els.size === 0) {
      cardElements.delete(id);
      externalHydrateAt.delete(id);
      continue;
    }
    const st = delegateStates.get(id);
    if (st && isRunningLike(st.status)) {
      hasRunning = true;
    }
  }

  if (!hasRunning) {
    stopElapsedTicker();
    return;
  }
  if (!elapsedTicker) {
    // 对齐秒针：整秒边界一拍（不再用固定 1000ms interval 累积漂移/跳秒）。
    elapsedTicker = createSecondTicker({
      anchor: firstRunningStartedAt,
      isPaused: statRefreshPaused,
      tick: tickElapsedCards,
    });
  }
  elapsedTicker.resume();
}

/** @type {WeakMap<HTMLElement, { sig: string, addText: string, addNum: number, delText: string, delNum: number, tokText: string, tokNum: number, cacheText: string, cacheNum: number }>} */
const prevMetaState = new WeakMap();

export function renderFlipText(targetEl, nextText, prevText, dir) {
  // 文本未变 ⇒ 一个节点都不动（帧合并后重复 push 不产生 DOM 变更）。
  if (targetEl.textContent === nextText) return;
  if (!prevText || prevText === nextText) {
    targetEl.textContent = nextText;
    return;
  }
  const flipCls = dir === 'down' ? 'is-flipping-down' : 'is-flipping-up';
  // 等长就地更新：只改变化的字符节点（不再整块清空重建——大幅压低 DOM 变异
  // 记录数与重排，数字逐格翻转也更顺）。
  const children = targetEl.childNodes;
  if (children.length === prevText.length && prevText.length === nextText.length) {
    for (let i = 0; i < nextText.length; i++) {
      const ch = nextText[i];
      const node = children[i];
      if (ch === ' ') {
        if (node.nodeType !== 3 || node.data !== ' ') {
          targetEl.replaceChild(document.createTextNode(' '), node);
        }
        continue;
      }
      let span = node.nodeType === 1 ? /** @type {HTMLElement} */ (node) : null;
      if (!span) {
        span = document.createElement('span');
        span.className = 'nf-dc-flip-char';
        targetEl.replaceChild(span, node);
      }
      if (span.textContent !== ch) {
        span.textContent = ch;
        if (/[0-9.]/.test(ch)) {
          span.dataset.prev = prevText[i] || ' ';
          const cls = `nf-dc-flip-char ${flipCls}`;
          if (span.className !== cls) span.className = cls;
        }
      } else if (span.className !== 'nf-dc-flip-char') {
        span.className = 'nf-dc-flip-char';
        if (span.dataset.prev) delete span.dataset.prev;
      }
    }
    return;
  }
  const frag = document.createDocumentFragment();
  const offset = nextText.length - prevText.length;
  for (let i = 0; i < nextText.length; i++) {
    const ch = nextText[i];
    if (ch === ' ') {
      frag.appendChild(document.createTextNode(' '));
      continue;
    }
    const span = document.createElement('span');
    span.className = 'nf-dc-flip-char';
    span.textContent = ch;
    const prevIdx = i - offset;
    const prevCh = prevIdx >= 0 && prevIdx < prevText.length ? prevText[prevIdx] : '';
    if (prevCh !== ch && /[0-9.]/.test(ch)) {
      span.dataset.prev = prevCh || ' ';
      span.classList.add(flipCls);
    }
    frag.appendChild(span);
  }
  targetEl.textContent = '';
  targetEl.appendChild(frag);
}

/** 缓存命中率文本（一位小数、去尾 .0，如 62.6 / 100）；无输入量时 null（无从算占比）。 */
function formatCachePct(usage) {
  if (!usage || !(usage.inputTokens > 0)) return null;
  const pct = (usage.cacheReadTokens / usage.inputTokens) * 100;
  if (!Number.isFinite(pct)) return null;
  return (Math.round(pct * 10) / 10).toFixed(1).replace(/\.0$/, '');
}

function renderMetaRow(el, st) {
  const modelName = formatModelName(st.model);
  const diff = normalizeDiffStats(st.diffStats);
  const usage = normalizeTokenUsage(st.tokenUsage);

  // 固定三行结构（作者裁定 2026-12-21「横幅要保持固定长度」）：meta 行常驻，
  // 空态靠 CSS min-height 预留行高——数据到达/消失只改行内内容，不改卡片行数，
  // 会话内容不因卡片高度跳动而上下位移。
  const existing = /** @type {HTMLElement|null} */ (el.querySelector('.nf-dc-meta'));
  const addText = diff && diff.additions > 0 ? `+${diff.additions}` : '';
  const delText = diff && diff.deletions > 0 ? `-${diff.deletions}` : '';
  const tokText = usage ? `${formatCompactTokens(usage.displayTokens)} tok` : '';
  const cachePct = formatCachePct(usage);
  const cacheText = cachePct != null ? `${cachePct}%` : '';
  // 行内只留三个紧凑读数（缓存命中占比 / diff / 总 token）；精确命中量等明细进 title。
  const cacheTitle = usage
    ? [
        t('usage.card.window'),
        cachePct != null
          ? t('usage.card.hitLine', {
              tokens: usage.cacheReadTokens.toLocaleString('en-US'),
              pct: cachePct,
            })
          : null,
      ].filter(Boolean).join(' · ')
    : '';
  const sig = `${modelName}|${addText}|${delText}|${tokText}|${cacheText}|${diff ? diff.files : 0}`;
  const prev = prevMetaState.get(el);
  if (prev && prev.sig === sig && existing) {
    return;
  }

  let metaEl = existing;
  if (!metaEl) {
    metaEl = document.createElement('div');
    metaEl.className = 'nf-dc-meta';
    el.appendChild(metaEl);
  }

  // 就地更新：只重建真正变化的字段（diff/token 各自独立），不整块清空 meta 行。
  let modelEl = /** @type {HTMLElement|null} */ (metaEl.querySelector('.nf-dc-model'));
  if (modelName) {
    if (!modelEl) {
      modelEl = document.createElement('span');
      modelEl.className = 'nf-dc-model';
      metaEl.insertBefore(modelEl, metaEl.firstChild);
    }
    setTextIfChanged(modelEl, modelName);
    const modelTitle = st.model && st.model !== modelName ? `${st.model}` : modelName;
    if (modelEl.title !== modelTitle) modelEl.title = modelTitle;
  } else if (modelEl) {
    modelEl.remove();
  }

  let rightEl = /** @type {HTMLElement|null} */ (metaEl.querySelector('.nf-dc-meta-right'));
  if (diff || usage) {
    if (!rightEl) {
      rightEl = document.createElement('span');
      rightEl.className = 'nf-dc-meta-right';
      metaEl.appendChild(rightEl);
    }

    // 指标一：缓存命中占比（精确命中量在 title）。行序固定 缓存 → diff → token。
    let cacheEl = /** @type {HTMLElement|null} */ (rightEl.querySelector('.nf-dc-cache'));
    if (usage) {
      if (!cacheEl) {
        cacheEl = document.createElement('span');
        cacheEl.className = 'nf-dc-cache';
        rightEl.insertBefore(cacheEl, rightEl.firstChild);
      }
      let cacheLabelEl = /** @type {HTMLElement|null} */ (cacheEl.querySelector('.nf-dc-metric-label'));
      if (!cacheLabelEl) {
        cacheLabelEl = document.createElement('span');
        cacheLabelEl.className = 'nf-dc-metric-label';
        cacheEl.appendChild(cacheLabelEl);
      }
      setTextIfChanged(cacheLabelEl, t('usage.card.cacheHitShort'));
      let cacheNumEl = /** @type {HTMLElement|null} */ (cacheEl.querySelector('.nf-dc-metric-num'));
      if (!cacheNumEl) {
        cacheNumEl = document.createElement('span');
        cacheNumEl.className = 'nf-dc-metric-num';
        cacheEl.appendChild(cacheNumEl);
      }
      if (!prev || prev.cacheText !== cacheText) {
        const cacheNum = cachePct != null ? Number(cachePct) : 0;
        const dir = prev && cacheNum < prev.cacheNum ? 'down' : 'up';
        renderFlipText(cacheNumEl, cacheText, prev ? prev.cacheText : '', dir);
      }
      if (cacheEl.title !== cacheTitle) cacheEl.title = cacheTitle;
    } else if (cacheEl) {
      cacheEl.remove();
    }

    let diffEl = /** @type {HTMLElement|null} */ (rightEl.querySelector('.nf-dc-diff'));
    if (diff) {
      if (!diffEl) {
        diffEl = document.createElement('span');
        diffEl.className = 'nf-dc-diff';
        const tokAnchor = rightEl.querySelector('.nf-dc-tokens');
        rightEl.insertBefore(diffEl, tokAnchor);
      }
      const filesPart = diff.files > 0 ? `变更 ${diff.files} 个文件 · ` : '';
      const diffTitle = `${filesPart}+${diff.additions} / -${diff.deletions}`;
      if (diffEl.title !== diffTitle) diffEl.title = diffTitle;

      let addEl = /** @type {HTMLElement|null} */ (diffEl.querySelector('.nf-dc-diff-add'));
      if (addText) {
        if (!addEl) {
          addEl = document.createElement('span');
          addEl.className = 'nf-dc-diff-add';
          diffEl.appendChild(addEl);
        }
        if (!prev || prev.addText !== addText) {
          const dir = prev && diff.additions < prev.addNum ? 'down' : 'up';
          renderFlipText(addEl, addText, prev ? prev.addText : '', dir);
        }
      } else if (addEl) {
        addEl.remove();
      }
      let delEl = /** @type {HTMLElement|null} */ (diffEl.querySelector('.nf-dc-diff-del'));
      if (delText) {
        if (!delEl) {
          delEl = document.createElement('span');
          delEl.className = 'nf-dc-diff-del';
          diffEl.appendChild(delEl);
        }
        if (!prev || prev.delText !== delText) {
          const dir = prev && diff.deletions < prev.delNum ? 'down' : 'up';
          renderFlipText(delEl, delText, prev ? prev.delText : '', dir);
        }
      } else if (delEl) {
        delEl.remove();
      }
    } else if (diffEl) {
      diffEl.remove();
    }

    let tokEl = /** @type {HTMLElement|null} */ (rightEl.querySelector('.nf-dc-tokens'));
    if (usage) {
      if (!tokEl) {
        tokEl = document.createElement('span');
        tokEl.className = 'nf-dc-tokens';
        rightEl.appendChild(tokEl);
      }
      if (!prev || prev.tokText !== tokText) {
        const dir = prev && usage.displayTokens < prev.tokNum ? 'down' : 'up';
        renderFlipText(tokEl, tokText, prev ? prev.tokText : '', dir);
      }
      const parts = [
        `${t('usage.card.window')}`,
        `${t('usage.card.total')} ${usage.totalTokens.toLocaleString('en-US')} tokens`,
        `${t('usage.input')} ${usage.inputTokens.toLocaleString('en-US')}`,
        `${t('usage.output')} ${usage.outputTokens.toLocaleString('en-US')}`,
        `${t('usage.card.net')} ${usage.netTokens.toLocaleString('en-US')}`,
      ];
      if (usage.cacheReadTokens > 0) {
        parts.push(`${t('usage.cacheHit')} ${usage.cacheReadTokens.toLocaleString('en-US')}`);
      }
      if (usage.estimatedInputTokens > 0 || usage.estimatedOutputTokens > 0) {
        parts.push(
          `${t('usage.estimated')} ${(usage.estimatedInputTokens + usage.estimatedOutputTokens).toLocaleString('en-US')}`
        );
      }
      parts.push(t('usage.card.formula'));
      const tokTitle = parts.join(' · ');
      if (tokEl.title !== tokTitle) tokEl.title = tokTitle;
    } else if (tokEl) {
      tokEl.remove();
    }
  } else if (rightEl) {
    rightEl.remove();
  }

  // 旧「整个会话 · 缓存命中 X（占 Y%）· 净消耗 Z」副行已按作者裁定 2026-12-21 移除：
  // 三个可见指标（缓存 % / diff / 总 token）并入 meta 行，净消耗/公式保留在 token title。

  prevMetaState.set(el, {
    sig,
    addText,
    addNum: diff ? diff.additions : 0,
    delText,
    delNum: diff ? diff.deletions : 0,
    tokText,
    tokNum: usage ? usage.displayTokens : 0,
    cacheText,
    cacheNum: cachePct != null ? Number(cachePct) : 0,
  });
}

function renderCardElement(el, st) {
  const status = st.status || 'unknown';
  if (el.dataset.status !== status) el.dataset.status = status;

  const nameText = st.name || st.delegateId;
  setTextIfChanged(el.querySelector('.nf-dc-name'), nameText);

  let projEl = /** @type {HTMLElement|null} */ (el.querySelector('.nf-dc-proj'));
  if (st.project) {
    if (!projEl) {
      projEl = document.createElement('span');
      projEl.className = 'nf-dc-proj';
      const statusEl = el.querySelector('.nf-dc-status');
      if (statusEl && statusEl.parentNode) {
        statusEl.parentNode.insertBefore(projEl, statusEl);
      }
    }
    setTextIfChanged(projEl, st.project);
  } else if (projEl) {
    projEl.remove();
  }

  const statusLabel = getStatusLabel(st);
  setTextIfChanged(el.querySelector('.nf-dc-status'), statusLabel);

  const phaseText = computePhaseText(st);
  const phaseEl = el.querySelector('.nf-dc-phase');
  if (phaseEl) {
    setTextIfChanged(phaseEl, phaseText);
    if (phaseEl.title !== phaseText) phaseEl.title = phaseText;
  }

  const elapsedText = computeElapsedText(st);
  setTextIfChanged(el.querySelector('.nf-dc-elapsed'), elapsedText);

  renderMetaRow(el, st);

  const aria = `${st.name || st.delegateId} · ${statusLabel} · ${phaseText}`;
  if (el.getAttribute('aria-label') !== aria) el.setAttribute('aria-label', aria);
}

/** 计数帧专用刷新：只重绘 meta 行（diff/token），其余字段与耗时走字零触碰。 */
function refreshStatsForId(delegateId) {
  const st = delegateStates.get(delegateId);
  const els = cardElements.get(delegateId);
  if (!st || !els) return;
  for (const el of els) {
    if (el.isConnected) {
      el.dataset.nfMounted = '1';
    } else if (el.dataset.nfMounted === '1') {
      els.delete(el);
      continue;
    }
    renderMetaRow(el, st);
  }
}

function refreshCardsForId(delegateId) {
  const st = delegateStates.get(delegateId);
  const els = cardElements.get(delegateId);
  if (!st || !els) return;
  for (const el of els) {
    if (el.isConnected) {
      el.dataset.nfMounted = '1';
    } else if (el.dataset.nfMounted === '1') {
      els.delete(el);
      continue;
    }
    renderCardElement(el, st);
  }
  syncElapsedTimer();
}

function scheduleThrottledRefresh(delegateId, delayMs = STREAM_THROTTLE_MS) {
  if (throttledRefreshTimers.has(delegateId)) return;
  const timerId = window.setTimeout(() => {
    throttledRefreshTimers.delete(delegateId);
    refreshCardsForId(delegateId);
  }, delayMs);
  throttledRefreshTimers.set(delegateId, timerId);
}

function flushImmediateRefresh(delegateId) {
  const pending = throttledRefreshTimers.get(delegateId);
  if (pending !== undefined) {
    window.clearTimeout(pending);
    throttledRefreshTimers.delete(delegateId);
  }
  pendingStatRefreshes.delete(delegateId);
  refreshCardsForId(delegateId);
}

function ensureState(delegateId, seed = {}) {
  let st = delegateStates.get(delegateId);
  if (!st) {
    st = {
      delegateId,
      name: seed.name || delegateId,
      project: seed.project || '',
      task: seed.task || '',
      executor: seed.executor || '',
      status: seed.status || 'running',
      phase: seed.phase || '',
      currentTool: seed.currentTool || '',
      waitingMode: '',
      freezeReason: '',
      errorFirstLine: '',
      resultSummary: '',
      model: formatModelName(seed.model || ''),
      diffStats: normalizeDiffStats(seed.diffStats),
      serverDiffStats: normalizeDiffStats(seed.diffStats),
      localDiff: null,
      tokenUsage: null,
      liveUsage: null,
      usageTracker: createUsageTracker(),
      lastRoundUsage: null,
      startedAt: seed.startedAt || Date.now(),
      completedAt: seed.completedAt || 0,
      lastWsEventAt: 0,
    };
    delegateStates.set(delegateId, st);
    if (seed.tokenUsage) applyServerUsageToState(st, seed.tokenUsage);
  } else {
    if (seed.name && (!st.name || st.name === st.delegateId)) st.name = seed.name;
    if (seed.project && !st.project) st.project = seed.project;
    if (seed.task && !st.task) st.task = seed.task;
    if (seed.executor && !st.executor) st.executor = seed.executor;
    if (seed.model && !st.model) st.model = formatModelName(seed.model);
    if (seed.tokenUsage) applyServerUsageToState(st, seed.tokenUsage);
  }
  return st;
}

function applySnapshotRowToState(st, row) {
  if (!row || typeof row !== 'object') return;
  if (row.delegateName || row.agentName || row.name) {
    st.name = row.delegateName || row.agentName || row.name;
  }
  if (row.project) st.project = row.project;
  if (row.task && !st.task) st.task = row.task;
  if (row.startedAt) st.startedAt = parseTimestampMs(row.startedAt) || st.startedAt;
  if (row.currentTool) st.currentTool = row.currentTool;
  if (row.model) st.model = formatModelName(row.model);

  const isFrozen =
    (row.freeze && typeof row.freeze === 'object' ? Boolean(row.freeze.frozen) : false) ||
    Boolean(row.frozen);
  const bgWaitingCount = Number(row.bgWaitingCount || 0) || 0;
  const outstandingSubagents = Number(row.outstandingSubagents || 0) || 0;

  if (row.ended && row.taskStatus) {
    st.status = mapWireStatus(row.taskStatus);
    st.waitingMode = '';
    st.freezeReason = '';
  } else if (row.done) {
    st.status = 'completed';
    st.waitingMode = '';
    st.freezeReason = '';
  } else if (bgWaitingCount > 0) {
    st.status = 'waiting';
    st.waitingMode = 'bg-task';
    st.freezeReason = '';
  } else if (outstandingSubagents > 0) {
    st.status = 'waiting';
    st.waitingMode = 'subagent';
    st.freezeReason = '';
  } else if (row.standbySince) {
    st.status = 'standby';
    st.waitingMode = 'standby';
    st.freezeReason = '';
  } else if (isFrozen) {
    const autoRecoverable = Boolean(row.freeze?.autoRecoverable || row.autoRecoverable);
    const reason = row.freeze?.reasonLabel || row.freeze?.reason || row.freezeReason || '';
    if (autoRecoverable) {
      st.status = 'waiting';
      st.waitingMode = '';
      st.freezeReason = '';
    } else {
      st.status = 'frozen';
      st.waitingMode = '';
      st.freezeReason = reason;
    }
  } else if (row.activeState === 'pending-recovery' || row.taskStatus === 'pending-recovery') {
    st.status = 'pending-recovery';
    st.waitingMode = '';
  } else if (row.status) {
    st.status = mapSnapshotStatus(row.status);
    if (st.status !== 'waiting' && st.status !== 'standby') {
      st.waitingMode = '';
    }
  }
}

function seedFromSessionBgAgents(delegateId) {
  const byRootMap = state.sessionBgAgents || {};
  for (const byRoot of Object.values(byRootMap)) {
    if (!byRoot || typeof byRoot !== 'object') continue;
    const row = byRoot[delegateId];
    if (!row) continue;
    const st = ensureState(delegateId);
    applySnapshotRowToState(st, row);
    return true;
  }
  return false;
}

function hydrateDelegateCard(delegateId, opts = {}) {
  if (!delegateId) return;
  if (!opts.force && inflightHydrations.has(delegateId)) return;

  const p = (async () => {
    try {
      const res = await fetch(
        `/api/delegates/${encodeURIComponent(delegateId)}/card`,
        { headers: { ...authHeaders() } }
      );
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data || data.found === false) return;

      const st = ensureState(delegateId);
      if (data.name) st.name = data.name;
      if (data.project) st.project = data.project;
      if (data.brief && !st.task) st.task = data.brief;
      if (data.executor && !st.executor) st.executor = data.executor;
      if (data.errorFirstLine) st.errorFirstLine = data.errorFirstLine;
      if (data.resultSummary) st.resultSummary = data.resultSummary;
      if (data.model) st.model = formatModelName(data.model);
      const nextDiff = normalizeDiffStats(data.diffStats);
      if (nextDiff) st.serverDiffStats = nextDiff;
      applyEffectiveDiff(st);
      // Server cumulative session total is ALWAYS the baseline (refresh / re-enter /
      // other device must show the full cumulative figure, never restart from 0).
      if (data.tokenUsage) applyServerUsageToState(st, data.tokenUsage);
      if (typeof data.waitingReason === 'string') {
        st.waitingMode = data.waitingReason;
      }

      const nextStatus = mapWireStatus(data.status);
      const createdMs = parseTimestampMs(data.createdAt);
      if (createdMs > 0) st.startedAt = createdMs;
      // statusAt = 任务行最近状态变化时刻，不是完成时刻——仅终态用它回退完成时间；
      // 中断态 completedAt 缺失时不得拿 statusAt 冒充完成时间（会算出假「0s」）。
      const completedMs = parseTimestampMs(
        data.completedAt || (TERMINAL_STATUSES.has(nextStatus) ? data.statusAt : 0)
      );
      if (completedMs > 0) st.completedAt = completedMs;
      // Do not clobber newer live WS state with an older non-terminal snapshot
      if (nextStatus !== 'unknown') {
        if (!st.lastWsEventAt || TERMINAL_STATUSES.has(nextStatus) || opts.force) {
          st.status = nextStatus;
        }
      }
      flushImmediateRefresh(delegateId);
    } catch {
      // Non-critical: offline/mock mode or transient network error
    } finally {
      inflightHydrations.delete(delegateId);
    }
  })();

  inflightHydrations.set(delegateId, p);
}

function matchMsgDelegateIds(msg) {
  const candidates = [];
  if (msg?.nodeSessionId) candidates.push(String(msg.nodeSessionId));
  if (msg?.agentId && String(msg.agentId) !== String(msg.nodeSessionId || '')) {
    candidates.push(String(msg.agentId));
  }
  if (msg?.sessionId && !candidates.includes(String(msg.sessionId))) {
    candidates.push(String(msg.sessionId));
  }
  return candidates.filter((id) => cardElements.has(id) || delegateStates.has(id));
}

function ensureWsSubscribed() {
  if (wsSubscribed) return;
  wsSubscribed = true;

  onMessage('agentStart', (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      st.status = 'running';
      st.phase = '';
      st.currentTool = '';
      st.freezeReason = '';
      st.waitingMode = '';
      if (msg.delegateName || msg.name) st.name = msg.delegateName || msg.name;
      if (msg.project) st.project = msg.project;
      if (msg.taskDescription && !st.task) st.task = msg.taskDescription;
      if (msg.model) st.model = formatModelName(msg.model);
      st.startedAt = parseTimestampMs(msg.startedAt) || st.startedAt || Date.now();
      st.completedAt = 0;
      flushImmediateRefresh(id);
    }
  });

  onMessage('agentThinking', (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      if (!TERMINAL_STATUSES.has(st.status)) {
        const unchanged =
          st.status === 'running' && st.phase === 'thinking' && !st.currentTool;
        st.status = 'running';
        st.phase = 'thinking';
        st.currentTool = '';
        st.waitingMode = '';
        if (!unchanged) scheduleThrottledRefresh(id);
      }
    }
  });

  onMessage('agentTextDelta', (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      if (!TERMINAL_STATUSES.has(st.status)) {
        const unchanged =
          st.status === 'running' && st.phase === 'responding' && !st.currentTool;
        st.status = 'running';
        st.phase = 'responding';
        st.currentTool = '';
        st.waitingMode = '';
        if (!unchanged) scheduleThrottledRefresh(id);
      }
    }
  });

  onMessage('agentToolStart', (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      if (!TERMINAL_STATUSES.has(st.status)) {
        const nextTool = msg.label ? String(msg.label).split('\n')[0].trim() : '';
        const unchanged =
          st.status === 'running' && st.phase === 'tool' && st.currentTool === nextTool;
        st.status = 'running';
        st.phase = 'tool';
        st.currentTool = nextTool;
        st.waitingMode = '';
        if (!unchanged) scheduleThrottledRefresh(id);
      }
    }
  });

  const handleToolEnd = (msg) => {
    // ws.js 对 bg-agent 帧会先派发 convertAgentEvent 产物（无 nodeSessionId，
    // sessionId=delegate id）再派发原始帧；只认原始帧，避免 diff 重复累计。
    if (!msg?.nodeSessionId) return;
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      let diffChanged = false;
      if (!TERMINAL_STATUSES.has(st.status)) {
        const unchanged = st.phase === 'thinking' && !st.currentTool;
        st.currentTool = '';
        st.phase = 'thinking';
        if (!unchanged) scheduleThrottledRefresh(id);
      }
      diffChanged = recordLocalDiff(st, msg);
      if (diffChanged) scheduleStatRefresh(id);
    }
  };
  onMessage('agentToolEnd', handleToolEnd);
  // 非子代理形态的 delegate（depth=0）ToolEnd 帧类型为 toolEnd，同样带 nodeSessionId。
  onMessage('toolEnd', handleToolEnd);

  onMessage('usageUpdate', (msg) => {
    // 同上：converted 副本（sessionId=nodeSessionId、无 nodeSessionId）不重复累计。
    if (!msg?.nodeSessionId) return;
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      let changed = false;
      if (msg.model) {
        const nextModel = formatModelName(msg.model);
        if (nextModel && nextModel !== st.model) {
          st.model = nextModel;
          changed = true;
        }
      }
      if (msg.tokenUsage !== undefined) {
        // Server cumulative snapshot (authoritative baseline).
        if (applyServerUsageToState(st, msg.tokenUsage)) changed = true;
      } else if (msg.inputTokens != null || msg.outputTokens != null) {
        // 主会话 delegate 的 usageUpdate 帧逐轮给 inputTokens/outputTokens（本轮量）：
        // 只作为增量叠加在服务端会话累计基线上（横栏/卡片显示累计，本轮只作次要信息）。
        // 缓存读/写随帧透传（三指标批 2026-12-21）：缓存命中 % 才能运行中实时更新。
        if (applyRoundUsageToState(st, {
          inputTokens: msg.inputTokens,
          outputTokens: msg.outputTokens,
          cacheReadTokens: msg.cacheReadTokens,
          cacheWriteTokens: msg.cacheWriteTokens,
        })) {
          changed = true;
        }
      }
      if (changed) scheduleStatRefresh(id);
    }
  });

  onMessage('delegateStatsUpdate', (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      let changed = false;
      if (msg.diffStats !== undefined) {
        const next = normalizeDiffStats(msg.diffStats);
        if (next) st.serverDiffStats = next;
        applyEffectiveDiff(st);
        changed = true;
      }
      if (msg.tokenUsage !== undefined) {
        // Server cumulative session summary (written after the usage record): authoritative.
        applyServerUsageToState(st, msg.tokenUsage);
        if (msg.tokenUsage?.model) {
          const nextModel = formatModelName(msg.tokenUsage.model);
          if (nextModel && nextModel !== st.model) {
            st.model = nextModel;
          }
        }
        changed = true;
      }
      if (changed) scheduleStatRefresh(id);
    }
  });

  const handleDone = (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      st.currentTool = '';
      st.waitingMode = '';
      st.completedAt = Date.now();
      if (msg.model) st.model = formatModelName(msg.model);
      if (msg.isError || msg.error || msg.status === 'failed') {
        st.status = 'failed';
        st.errorFirstLine = firstLine(msg.error || msg.summary || '');
      } else if (msg.status === 'cancelled' || msg.status === 'canceled') {
        st.status = 'cancelled';
      } else if (msg.status === 'ready-to-merge') {
        st.status = 'ready-to-merge';
        if (msg.summary) st.resultSummary = String(msg.summary);
      } else {
        st.status = 'completed';
        if (msg.summary) st.resultSummary = String(msg.summary);
      }
      flushImmediateRefresh(id);
      hydrateDelegateCard(id, { force: true });
    }
  };
  onMessage('agentDone', handleDone);
  onMessage('agentEnd', handleDone);

  onMessage('interrupted', (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      st.currentTool = '';
      st.waitingMode = '';
      st.status = 'interrupted';
      st.completedAt = Date.now();
      flushImmediateRefresh(id);
    }
  });

  const handleFreeze = (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      st.currentTool = '';
      const reason = msg.frozenReasonLabel || msg.frozenReason || msg.reason || '';
      const autoRecoverable = Boolean(msg.autoRecoverable);
      if (autoRecoverable) {
        st.status = 'waiting';
        st.waitingMode = '';
        st.freezeReason = '';
      } else {
        st.status = 'frozen';
        st.waitingMode = '';
        st.freezeReason = reason;
      }
      flushImmediateRefresh(id);
    }
  };
  onMessage('agentFrozen', handleFreeze);
  onMessage('delegateFrozen', handleFreeze);
  onMessage('delegateFrozenDormant', handleFreeze);

  const handleResume = (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      st.status = 'running';
      st.freezeReason = '';
      st.waitingMode = '';
      st.phase = 'thinking';
      st.completedAt = 0;
      flushImmediateRefresh(id);
    }
  };
  onMessage('agentResumed', handleResume);
  onMessage('delegateWoken', handleResume);

  onMessage('delegateWaiting', (msg) => {
    for (const id of matchMsgDelegateIds(msg)) {
      const st = ensureState(id);
      st.lastWsEventAt = Date.now();
      st.status = 'waiting';
      st.waitingMode = msg.mode || 'standby';
      if (msg.detail) st.phase = String(msg.detail);
      flushImmediateRefresh(id);
    }
  });

  onMessage('activeAgents', (msg) => {
    const agents = Array.isArray(msg?.agents) ? msg.agents : [];
    for (const a of agents) {
      const id = a?.sessionId || a?.agentId;
      if (!id || (!cardElements.has(id) && !delegateStates.has(id))) continue;
      const st = ensureState(id);
      if (TERMINAL_STATUSES.has(st.status) && !a.ended) continue;
      const prevKey = `${st.status}|${st.waitingMode}|${st.freezeReason}|${st.name}|${st.project}|${st.model}`;
      applySnapshotRowToState(st, a);
      const nextKey = `${st.status}|${st.waitingMode}|${st.freezeReason}|${st.name}|${st.project}|${st.model}`;
      if (prevKey !== nextKey) {
        flushImmediateRefresh(id);
      }
    }
  });
}

/**
 * Parse Delegate tool input & result to extract the spawned delegate identity.
 * @param {{ label?: string, inputJson?: any, content?: string, isError?: boolean }} opts
 */
export function parseDelegateToolInfo(opts) {
  if (!opts || opts.isError) return null;
  const toolName = String(opts.label || '')
    .split('(')[0]
    .split('\n')[0]
    .trim();
  if (toolName !== 'Delegate') return null;

  const content = typeof opts.content === 'string' ? opts.content : '';
  let delegateId = '';
  let quotableName = '';

  const tokenMatch = content.match(/\{\{delegate:([^\s|}]+)(?:\|([^}]+))?\}\}/);
  if (tokenMatch) {
    delegateId = tokenMatch[1].trim();
    quotableName = (tokenMatch[2] || '').trim();
  }
  if (!delegateId) {
    const sessMatch = content.match(
      /\bsession\s+((?:delegate|external|subtask)-[A-Za-z0-9_-]+)/i
    );
    if (sessMatch) delegateId = sessMatch[1].trim();
  }
  if (!delegateId) {
    const addrMatch = content.match(/\bdelegate:([A-Za-z0-9_-]+)/);
    if (addrMatch) delegateId = addrMatch[1].trim();
  }
  if (!delegateId) return null;

  let inp = null;
  if (opts.inputJson) {
    try {
      inp =
        typeof opts.inputJson === 'string'
          ? JSON.parse(opts.inputJson)
          : opts.inputJson;
    } catch {
      inp = null;
    }
  }

  let project = (inp && typeof inp.project === 'string' ? inp.project.trim() : '');
  if (!project) {
    const projMatch = content.match(/\(project\s+'([^']+)'\)/);
    if (projMatch) project = projMatch[1].trim();
  }

  const name =
    (inp && typeof inp.name === 'string' && inp.name.trim()) ||
    quotableName ||
    delegateId;

  const task =
    (inp && typeof inp.task === 'string' && inp.task.trim()) ||
    (inp && typeof inp.prompt === 'string' && inp.prompt.trim()) ||
    '';

  let executor =
    (inp && typeof inp.executor === 'string' && inp.executor.trim()) || '';
  if (!executor) {
    const execMatch = content.match(/^Executor:\s*([^;\n]+)/m);
    if (execMatch) executor = execMatch[1].trim();
  }

  return { delegateId, name, project, task, executor };
}

/**
 * Build a `.row.card-content.nf-delegate-card-row` element for a Delegate tool call,
 * or return `null` if the tool call is not a successful Delegate launch.
 * @param {{ label?: string, inputJson?: any, content?: string, isError?: boolean, sessionId?: string }} opts
 * @returns {HTMLElement|null}
 */
export function delegateCardRowForTool(opts) {
  const info = parseDelegateToolInfo(opts);
  if (!info) return null;

  ensureWsSubscribed();

  const st = ensureState(info.delegateId, {
    name: info.name,
    project: info.project,
    task: info.task,
    executor: info.executor,
    status: 'running',
  });
  seedFromSessionBgAgents(info.delegateId);

  const row = document.createElement('div');
  row.className = 'row card-content nf-delegate-card-row';
  row.dataset.delegateCardId = info.delegateId;

  const host = document.createElement('div');
  const card = document.createElement('div');
  card.className = 'nf-delegate-card';
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  card.dataset.delegateId = info.delegateId;

  const top = document.createElement('div');
  top.className = 'nf-dc-top';

  const dot = document.createElement('span');
  dot.className = 'nf-dc-dot';
  dot.setAttribute('aria-hidden', 'true');

  const nameEl = document.createElement('span');
  nameEl.className = 'nf-dc-name';

  const statusEl = document.createElement('span');
  statusEl.className = 'nf-dc-status';

  const chevron = document.createElement('span');
  chevron.className = 'nf-dc-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '›';

  top.append(dot, nameEl, statusEl, chevron);

  const sub = document.createElement('div');
  sub.className = 'nf-dc-sub';

  const phaseEl = document.createElement('span');
  phaseEl.className = 'nf-dc-phase';

  const elapsedEl = document.createElement('span');
  elapsedEl.className = 'nf-dc-elapsed';

  sub.append(phaseEl, elapsedEl);
  card.append(top, sub);
  host.appendChild(card);
  row.appendChild(host);

  let els = cardElements.get(info.delegateId);
  if (!els) {
    els = new Set();
    cardElements.set(info.delegateId, els);
  }
  els.add(card);

  const openDetails = (e) => {
    e.stopPropagation();
    const latest = delegateStates.get(info.delegateId) || st;
    void import('./bgAgentPopup.js').then(({ openStepPopup }) => {
      openStepPopup(
        info.delegateId,
        latest.name || info.name,
        latest.task || info.task
      );
    });
  };
  card.addEventListener('click', openDetails);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openDetails(e);
    }
  });

  renderCardElement(card, st);
  syncElapsedTimer();
  hydrateDelegateCard(info.delegateId);

  return row;
}
