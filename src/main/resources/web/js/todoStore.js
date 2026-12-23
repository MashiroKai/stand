// todoStore.js — 自动任务（EventTask）前端状态仓
import state from './state.js';
import { EVENTS } from './events.js';
import { sendWs, onMessage, onReconnect } from './ws.js';
// 本地优先（体验铁律①「加载过的东西不再重复加载」，标准
// openspec/specs/app-local-first-storage/spec.md [R2]）：EventTask 板此前是
// 全仓最后一个**零持久化**的面（开板/重连都冷拉整表 ⇒ 先渲缓存后对账的
// 反例）。这里把**最后一次权威 list 帧**按作用域镜像进 localStore 名册池，
// 开板（init）先渲镜像再后台拉权威帧；镜像粒度 = bot/session 作用域键。
import { isLocalStoreEnabled, readRoster, writeRoster } from './localStore.js';

const FRAME = {
  listEvent: 'listEventTasks',
  createEvent: 'createEventTask',
  updateEvent: 'updateEventTask',
  toggleEvent: 'toggleEventTask',
  deleteEvent: 'deleteEventTask',
  fireEventNow: 'fireEventTaskNow',
  previewEvent: 'previewEventTask',
};

/** @type {Array<any>} */
let eventTasks = [];
let pullStarted = false;
let pullAnswered = false; // 权威 list 帧是否已到（水合重渲只补「权威未到」的窗口）
let wired = false;

/** 镜像作用域键：与 scopeFields() 同源的 bot/session 隔离（#5168 同律）。
 *  空作用域用空段占位（键仍按 acct 分区隔离，不跨账号）。 */
function cacheKind() {
  return `eventTasks:${String(currentSessionId())}|${String(currentBotId())}`;
}

/** 先渲腿：本地镜像（如有）落进 eventTasks 并渲染；权威帧未到前顶住空场。
 *  返回是否真正种上了数据（测试/诊断读数）。 */
function seedFromStore() {
  if (!isLocalStoreEnabled() || eventTasks.length) return false;
  const hit = readRoster(cacheKind());
  const rows = hit && Array.isArray(hit.payload) ? hit.payload : null;
  if (!rows || !rows.length) return false;
  eventTasks = rows.slice();
  emit();
  return true;
}

const listeners = new Set();
const previewListeners = new Set();
function emit() {
  for (const fn of listeners) {
    try { fn(); } catch { /* listener 断链不传染 */ }
  }
}
function emitPreview(msg) {
  for (const fn of previewListeners) {
    try { fn(msg); } catch { /* listener 断链不传染 */ }
  }
}

function currentSessionId() { return (state && state.activeSessionId) || ''; }
function currentBotId() { return (state && state.activeBotId) || ''; }

/** Bot-isolation scope attached to every event-task frame (#5168). */
function scopeFields() {
  const out = {};
  const sid = String(currentSessionId()).trim();
  if (sid) out.sessionId = sid;
  const bid = String(currentBotId()).trim();
  if (bid) out.botId = bid;
  return out;
}

function matchesCurrentBotScope(task) {
  if (!task) return false;
  const bid = currentBotId();
  const sid = currentSessionId();
  if (!bid && !sid) return true;
  const tBid = String(task.botId || '').trim();
  const tSid = String(task.targetSessionId || task.sessionId || '').trim();
  if (bid) {
    if (tBid) return tBid === bid;
    return bid === 'bot-default' || (sid && tSid === sid);
  }
  return !sid || tSid === sid;
}

function refreshEventTasks() {
  sendWs({ type: FRAME.listEvent, ...scopeFields() });
}

function eventTaskListHandler(msg) {
  eventTasks = Array.isArray(msg?.tasks) ? msg.tasks.slice() : [];
  pullAnswered = true;
  // 写镜像（火后不理；writeRoster 自带 L1/L2 关闭判据，禁写时静默 false）。
  // 与展示同竞态窗：list 应答不回显作用域 ⇒ 按处理器时刻的作用域键落镜，
  // 与既有「无 scope 回显只按当前作用域渲染」的现状一致，不新增语义。
  void writeRoster(cacheKind(), eventTasks);
  emit();
}

function eventTaskUpsertHandler(msg) {
  const t = msg && msg.task;
  if (!t || !t.id) return;
  const i = eventTasks.findIndex((x) => x.id === t.id);
  if (i >= 0) eventTasks[i] = t;
  else eventTasks.unshift(t);
  emit();
}

function eventTaskDeletedHandler(msg) {
  const id = msg && msg.id;
  if (!id) return;
  eventTasks = eventTasks.filter((x) => x.id !== id);
  emit();
}

function wire() {
  if (wired) return;
  wired = true;
  onMessage('eventTaskList', eventTaskListHandler);
  onMessage('eventTaskCreated', eventTaskUpsertHandler);
  onMessage('eventTaskUpdated', eventTaskUpsertHandler);
  onMessage('eventTaskDeleted', eventTaskDeletedHandler);
  onMessage('eventTasksUpdated', () => refreshEventTasks());
  onMessage('eventTaskPreview', (msg) => emitPreview({ ok: true, ...msg }));
  onMessage('eventTaskFormFallback', (msg) => emitPreview({ ok: false, ...msg }));
  onReconnect(() => refreshEventTasks());
  // 镜像水合补种（localStore 预热是异步的：init 时镜像可能尚未从 IDB 落进
  // 内存）——水合事件到达时若权威帧仍未到且板上还是空的，补一次先渲腿。
  // messages.js 同一事件的既有消费面同型（nf-local-store-hydrated 单发）。
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener(EVENTS.LOCAL_STORE_HYDRATED, () => {
      if (!pullAnswered) seedFromStore();
    });
  }
}

function subscribePreview(fn) {
  init();
  previewListeners.add(fn);
  return () => previewListeners.delete(fn);
}

/** @param {{ originalInput?: string, cron?: string, timeZone?: string }} [task] */
function previewEventTask({ originalInput, cron, timeZone } = {}) {
  const frame = {
    type: FRAME.previewEvent,
    originalInput: String(originalInput || cron || '').trim(),
  };
  if (cron) frame.cron = String(cron).trim();
  if (timeZone) frame.timeZone = timeZone;
  sendWs(frame);
}

function init() {
  wire();
  seedFromStore(); // 先渲（缓存命中即瞬时出榜；无命中/本层关闭 = 原冷拉路径）
  if (!pullStarted) {
    pullStarted = true;
    refreshEventTasks(); // 后台对账（权威帧到了整替 + 回写镜像）
  }
}

function subscribe(fn) {
  init();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** @param {{ title?: string, content?: string, kind?: string, triggerAt?: number|null, repeat?: string|null, cron?: string|null, probeParam?: string|null, intervalMs?: number|null, targetSessionId?: string|null, botId?: string|null }} [opts] */
function createEventTask({ title, content, kind = 'scheduled', triggerAt, repeat, cron, probeParam, intervalMs, targetSessionId, botId } = {}) {
  const cleanContent = String(content || title || '').trim();
  if (!cleanContent) return false;
  const cleanTitle = String(title || '').trim() || cleanContent.split('\n')[0].slice(0, 48);
  const frame = {
    type: FRAME.createEvent,
    title: cleanTitle,
    content: cleanContent,
    kind,
  };
  if (Number.isFinite(triggerAt)) frame.triggerAt = triggerAt;
  if (repeat) frame.repeat = repeat;
  if (cron) frame.cron = String(cron).trim();
  if (probeParam) frame.probeParam = probeParam;
  if (Number.isFinite(intervalMs)) frame.intervalMs = intervalMs;
  const sid = targetSessionId || currentSessionId();
  if (sid) frame.targetSessionId = sid;
  const bid = botId || currentBotId();
  if (bid) frame.botId = bid;
  sendWs(frame);
  return true;
}

/** @param {string} id
 * @param {{ title?: string, content?: string, kind?: string, triggerAt?: number|null, repeat?: string|null, cron?: string|null, probeParam?: string|null, intervalMs?: number|null }} [patch]
 */
function updateEventTask(id, patch = {}) {
  if (!id) return;
  /** @type {{ type: string, id: string, sessionId?: string, botId?: string, title?: string, content?: string, kind?: string, triggerAt?: number|null, repeat?: string|null, cron?: string|null, probeParam?: string, intervalMs?: number|null }} 事件任务更新帧（与 createEventTask 帧族同字段） */
  const frame = { type: FRAME.updateEvent, id, ...scopeFields() };
  if (typeof patch.title === 'string' && patch.title.trim()) frame.title = patch.title.trim();
  if (typeof patch.content === 'string' && patch.content.trim()) frame.content = patch.content.trim();
  if (typeof patch.kind === 'string') frame.kind = patch.kind;
  if (Number.isFinite(patch.triggerAt)) frame.triggerAt = patch.triggerAt;
  if ('repeat' in patch) frame.repeat = patch.repeat || null;
  if ('cron' in patch) frame.cron = patch.cron ? String(patch.cron).trim() : null;
  if (typeof patch.probeParam === 'string' && patch.probeParam.trim()) frame.probeParam = patch.probeParam.trim();
  if (Number.isFinite(patch.intervalMs)) frame.intervalMs = patch.intervalMs;
  sendWs(frame);
}

function toggleEventTask(id) {
  if (!id) return;
  const t = eventTasks.find((x) => x.id === id);
  if (t) {
    t.status = t.status === 'running' ? 'paused' : 'running';
    emit();
  }
  sendWs({ type: FRAME.toggleEvent, id, ...scopeFields() });
}

function deleteEventTask(id) {
  if (!id) return;
  eventTasks = eventTasks.filter((x) => x.id !== id);
  emit();
  sendWs({ type: FRAME.deleteEvent, id, ...scopeFields() });
}

function fireEventTaskNow(id) {
  if (!id) return;
  const t = eventTasks.find((x) => x.id === id);
  if (t) {
    t.lastFiredAt = Date.now();
    t.lastResultSummary = '已立即转发至 Bot 会话';
    emit();
  }
  sendWs({ type: FRAME.fireEventNow, id, ...scopeFields() });
}

export const todoStore = {
  init,
  subscribe,
  subscribePreview,
  items: () => [],
  openItems: () => [],
  eventTasks: () => eventTasks.filter(matchesCurrentBotScope),
  refreshEventTasks,
  previewEventTask,
  createEventTask,
  updateEventTask,
  toggleEventTask,
  deleteEventTask,
  fireEventTaskNow,
};
