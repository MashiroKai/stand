// userTodoStore.js — 用户待办（UserTodo，2026-12-23 作者令批：收藏下方新增待办）。
//
// 引擎侧单源 /api/user-todos（UserTodoRoutes.scala；bot 写腿 = UserTodo 工具）。
// 拉取 = GET 快照；推送 = WS `userTodosChanged` 全量帧（UserTodoStore.changedFrame
// 单源构造，KB 级整表，整表替换幂等——比收藏的版本号+重拉少一次往返）。
// badge = open 数（setActivityBadge 经动态 import 引 activityBar，防静态环）。
import { key } from './branding.js';
import { t } from './i18n.js';

export const USER_TODOS_CHANGE_EVENT = 'nebflow-usertodos-change';

/** @typedef {{id: string, title: string, detail?: string|null, sourceBot?: string|null,
 *   sourceSession?: string|null, sourceTaskId?: string|null, status: 'open'|'done'|'cancelled',
 *   createdAt: number, updatedAt: number, closedAt?: number|null, dueAt?: number|null}} UserTodo */

/** 引擎真源内存视图（引擎顺序：open 在前）。 */
let cache = /** @type {UserTodo[]} */ ([]);
let lastError = false;
let syncPromise = null;

function authHeaders() {
  const tok = localStorage.getItem(key('token')) || '';
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}

/** @returns {UserTodo[]} */
export function getUserTodos() {
  return cache;
}

/** 上一次同步是否失败（面板错误态读数；成功即清）。 */
export function hasUserTodoError() {
  return lastError;
}

export function openCount() {
  return cache.reduce((n, x) => (x && x.status === 'open' ? n + 1 : n), 0);
}

function applyList(list) {
  cache = (Array.isArray(list) ? list : []).filter((x) => x && typeof x.id === 'string');
  lastError = false;
  window.dispatchEvent(new CustomEvent(USER_TODOS_CHANGE_EVENT));
  updateBadge();
}

function applyError() {
  lastError = true;
  window.dispatchEvent(new CustomEvent(USER_TODOS_CHANGE_EVENT, { detail: { error: true } }));
  updateBadge();
}

/** badge 更新去抖（同拍多次变更只 import 一次 activityBar）。 */
let badgeQueued = false;
function updateBadge() {
  if (badgeQueued) return;
  badgeQueued = true;
  void Promise.resolve().then(() => {
    badgeQueued = false;
    const n = openCount();
    void import('./activityBar.js').then((m) => m.setActivityBadge('usertodo-btn', n, t('usertodo.badgeAria', { n })));
  });
}

/**
 * 与引擎同步（启动 / 面板打开 / WS 推送 / 重连时调用；force=true 强制重拉）。
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<void>}
 */
export function syncUserTodos(opts = {}) {
  const force = Boolean(opts && opts.force);
  if (!force && syncPromise) return syncPromise;
  const run = (async () => {
    try {
      const resp = await fetch('/api/user-todos', { headers: authHeaders(), credentials: 'same-origin' });
      if (!resp.ok) throw new Error(`status ${resp.status}`);
      const data = await resp.json().catch(() => null);
      applyList(data && data.todos);
    } catch (_) {
      applyError();
    }
  })();
  syncPromise = run;
  return run;
}

/**
 * WS `userTodosChanged` 帧处理：全量帧直接整表替换；残帧回落重拉。
 * @param {{ todos?: UserTodo[] }} [msg]
 */
export function handleUserTodosChangedFrame(msg) {
  if (msg && Array.isArray(msg.todos)) {
    applyList(msg.todos);
    return;
  }
  void syncUserTodos({ force: true });
}

/**
 * 面板写腿（勾完成 / 取消 / 重开 / 编辑 / 新建）。服务端落库成功后本地视图
 * 直接吃回包全量列表（WS 帧随后到达时整表替换幂等）；失败抛错给面板提示。
 * @param {string} op 'create'|'update'|'complete'|'cancel'|'reopen'
 * @param {Record<string, unknown>} payload（顶层字段：id/title/detail/dueAt/taskId）
 * @returns {Promise<void>}
 */
export async function mutateUserTodo(op, payload) {
  let resp;
  try {
    resp = await fetch('/api/user-todos/mutate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      credentials: 'same-origin',
      body: JSON.stringify({ op, ...payload }),
    });
  } catch (_) {
    throw new Error(t('usertodo.mutateFailed'));
  }
  if (!resp.ok) {
    const data = await resp.json().catch(() => null);
    throw new Error((data && data.error) || t('usertodo.mutateFailed'));
  }
  const data = await resp.json().catch(() => null);
  if (data && Array.isArray(data.todos)) applyList(data.todos);
  else void syncUserTodos({ force: true });
}

/** 订阅变更（面板重绘用）。@returns {() => void} 取消监听 */
export function onUserTodosChange(fn) {
  window.addEventListener(USER_TODOS_CHANGE_EVENT, fn);
  return () => window.removeEventListener(USER_TODOS_CHANGE_EVENT, fn);
}
