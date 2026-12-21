// 斜杠命令·插件加载（slash-plugin-load 批 2026-12-21）：候选数据面 + 挂载执行面。
// 作者令：「`/` 给 bot 加载 bot 型插件，temp 加载非 bot 型插件（除去 canvas 型插件）」。
// 过滤纯函数在 ./slashPluginFilter.js（零依赖可 node --test）；本模块只做接线：
// 会话种类判定、available 数据缓存、POST /api/plugins/mount、可见反馈（toast + 会话内系统气泡）。
import state from '../state.js';
import { key } from '../branding.js';
import { t } from '../i18n.js';
import { renderSystemBubble } from '../chat.js';
import { filterPluginCandidates, interpretMountReceipt } from './slashPluginFilter.js';

// ---------- 会话种类（镜像 activeSessionRestore.sessionKindOf + 后端前缀判据） ----------

/**
 * 当前活跃会话的种类：'bot' / 'temp' / ''（标准会话）。
 * 优先读 `state.sessions` 行的 `sessionKind`；缺失时按 id 前缀兜底（与引擎
 * BotIdentityResolver 的 temp- / bot-sess- 前缀判据同形）。
 */
export function activeSessionKind() {
  const sid = state.activeSessionId ? String(state.activeSessionId) : '';
  if (!sid) return '';
  const list = Array.isArray(state.sessions) ? state.sessions : [];
  const meta = list.find((s) => s && s.id === sid);
  if (meta && typeof meta.sessionKind === 'string' && meta.sessionKind) return meta.sessionKind;
  if (sid.startsWith('bot-sess-')) return 'bot';
  if (sid.startsWith('temp-')) return 'temp';
  return '';
}

// ---------- available 数据面（GET /api/plugins/available?session=<sid>） ----------

const CACHE_TTL_MS = 5000;
let slashPluginCache = null; // { sessionId, data, at }
let slashPluginInflight = null;

function authedFetch(path, opts = {}) {
  const tok = localStorage.getItem(key('token')) || '';
  if (tok) opts.headers = { ...(opts.headers || {}), Authorization: `Bearer ${tok}` };
  return fetch(path, opts);
}

/** 挂载成功/幂等命中后清缓存——下一次 `/` 重新拉取，mounted 徽标如实。 */
export function invalidateSlashPluginCache(sessionId) {
  if (!slashPluginCache) return;
  if (!sessionId || slashPluginCache.sessionId === String(sessionId)) slashPluginCache = null;
}

/** 数据是否已就绪（本会话缓存命中——未就绪时 `/` 先出命令组，数据落地后补渲插件组）。 */
export function slashPluginDataReady(sessionId = state.activeSessionId) {
  return !!slashPluginCache && slashPluginCache.sessionId === String(sessionId || '');
}

/** 拉取（单飞 + 5s TTL 缓存；失败返回 null 且不缓存——下次输入重试）。 */
export function ensureSlashPluginData(sessionId) {
  const sid = sessionId ? String(sessionId) : '';
  if (!sid) return Promise.resolve(null);
  if (slashPluginCache && slashPluginCache.sessionId === sid && Date.now() - slashPluginCache.at < CACHE_TTL_MS) {
    return Promise.resolve(slashPluginCache.data);
  }
  if (slashPluginInflight) return slashPluginInflight;
  slashPluginInflight = (async () => {
    try {
      const resp = await authedFetch(`/api/plugins/available?session=${encodeURIComponent(sid)}`);
      if (!resp.ok) return null;
      const data = await resp.json();
      slashPluginCache = { sessionId: sid, data, at: Date.now() };
      return data;
    } catch (e) {
      return null;
    } finally {
      slashPluginInflight = null;
    }
  })();
  return slashPluginInflight;
}

/** 当前会话有资格加载的插件候选（同步读缓存；未拉取 ⇒ 空——由下拉层异步补渲）。 */
export function slashPluginItems(query, sessionKind = activeSessionKind()) {
  if (!slashPluginCache) return [];
  const entries = Array.isArray(slashPluginCache?.data?.available) ? slashPluginCache.data.available : [];
  return filterPluginCandidates(entries, sessionKind, query);
}

// ---------- 挂载执行面（POST /api/plugins/mount） ----------

/**
 * 执行加载并给可见反馈（toast + 会话内系统气泡）。挂载回执三态：
 *   mounted ⇒ success（scope=bot 提示「已加入 Bot 插件」）；
 *   already-loaded / already-mounted ⇒ info（幂等命中）；
 *   其余 ⇒ error（引擎回执的可读原因原文透传：类型不符/不存在/已封禁/已加载等）。
 * @returns {Promise<boolean>} 是否不是硬失败（success/already 都算 true）。
 */
export async function runSlashPluginMount(name) {
  const pluginName = String(name || '').trim();
  if (!pluginName) return false;
  const sid = state.activeSessionId ? String(state.activeSessionId) : '';
  if (!sid) {
    window.__showToast?.(t('slash.pluginNoSession'), 'error');
    return false;
  }
  // 确认卡档位下 POST 会等人工放行（最长 NEBFLOW_PERMISSION_WAIT_TIMEOUT_SEC）——
  // 先给一条进行中提示，卡片出现在会话里。
  window.__showToast?.(t('slash.pluginLoading', { name: pluginName }), 'info');
  let data = null;
  let ok = false;
  let httpStatus = 0;
  try {
    const resp = await authedFetch('/api/plugins/mount', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: sid, plugin: pluginName }),
    });
    ok = resp.ok;
    httpStatus = resp.status;
    try {
      data = await resp.json();
    } catch (e) {
      data = null;
    }
  } catch (e) {
    data = null;
  }
  const verdict = interpretMountReceipt(data, ok, httpStatus);
  if (verdict.kind === 'success') {
    invalidateSlashPluginCache(sid);
    const msg =
      verdict.scope === 'bot'
        ? t('slash.pluginBotMountedToast', { name: pluginName })
        : t('slash.pluginMountedToast', { name: pluginName });
    window.__showToast?.(msg, 'success');
    renderSystemBubble(t('slash.pluginMountedBubble', { name: pluginName }));
  } else if (verdict.kind === 'already') {
    invalidateSlashPluginCache(sid);
    window.__showToast?.(t('slash.pluginAlreadyToast', { name: pluginName }), 'info');
  } else {
    window.__showToast?.(t('slash.pluginFailedToast', { name: pluginName, reason: verdict.detail }), 'error');
  }
  return verdict.kind !== 'error';
}

/**
 * `handleSlash` 兜底腿：命令表未命中的 `/<插件名>` 与**当前会话有资格加载**的候选
 * 精确匹配 ⇒ 执行挂载（数据未拉取时不猜——与下拉面同一数据源）。命中返回 true。
 * 仅当输入**恰为** `/插件名`（无后续文本）才派发——带后文的 `/name ...` 是用户要
 * 发送的消息，不是加载指令。
 */
export function dispatchSlashPluginByName(text) {
  const trimmed = String(text || '').trim();
  const cmd = trimmed.split(/\s/)[0] || '';
  if (!cmd.startsWith('/') || cmd.length < 2) return false;
  if (trimmed !== cmd) return false;
  if (!state.activeSessionId) return false;
  const name = cmd.slice(1);
  const hit = slashPluginItems('').find((it) => it.name === name);
  if (!hit) return false;
  runSlashPluginMount(name);
  return true;
}
