// swReg.js — 控制台温访问秒开注册器（console-load-perf 批 2026-10-21）。
//
// 注册 /sw.js（scope=/）。注册这个动作被刻意推到 window load 之后：SW 安装
// 线程与缓存填充不挤占首开关键路径（温访问收益在下一次导航兑现）。
//
// 降级与逃生门（任何一条不满足 = 页面行为与无 SW 时代逐字节一致）：
//  · 引擎未重启（/sw.js 路由未上，404）⇒ register 被拒 ⇒ 静默空转零影响——
//    本文件可以先行合入，激活完全等重启窗；
//  · localStorage `<lower>_sw`='0' ⇒ 反向注销现存注册并跳过；
//  · 硬刷新（Cmd/Ctrl+Shift+R）浏览器原生绕过 SW；URL 带 ?nfsw=0 同效；
//  · 本函数任何异常都被吞掉——注册面永远不能影响主功能。
//
// 陈旧防护链与缓存面 allowlist 见 sw.js 文件头。

import { syncAssetConfigToSw } from './localAssetReuse.js';
import state from './state.js';
import { hasActiveUploads } from './attachUpload.js';
import { showToast } from './modal.js';
import { t } from './i18n.js';
import { hasUnsavedEdits } from './canvas.js';
import { onDeviceSwitch } from './deviceScope.js';

onDeviceSwitch(() => {
  try {
    if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_DEVICE_CACHES' });
    }
  } catch { /* ignore */ }
});

let messageListenerBound = false;
let lastHandledIndexHash = '';
/** 「已为该 hash 升过一次」台账的有效窗（跨 reload）。 */
const SW_UPGRADE_LEDGER_MS = 60000;

/** 阻塞判据的测试缝（与 takeoverModal._officialSiteTestHooks 同族）：单测在无
 *  canvas 模型的环境里驱动「画布有未保存编辑」这一条件，替身只在本对象上注入，
 *  生产零注入 = 真 canvas 面谓词（hasUnsavedEdits）。 */
export const _swRegTestHooks = {
  /** @type {null | (() => boolean)} */
  hasUnsavedEdits: null,
};

/**
 * 用户**当前所在**会话 id（升级让位判据的身份面）：
 * `state.activeSessionId`（各面打开会话时写入的唯一身份）优先，`viewForUserAction`
 * 兜底（chatView.js 注入的单一口径）；两者皆无 ⇒ 空串（无会话可被打断）。
 * @returns {string}
 */
function currentSessionId() {
  try {
    const sid = state.activeSessionId;
    if (sid) return String(sid);
  } catch { /* 状态面不可读 ⇒ 走兜底 */ }
  try {
    const pick = state.viewForUserAction ? state.viewForUserAction() : null;
    const sid = pick && pick.sessionId;
    return sid ? String(sid) : '';
  } catch {
    return '';
  }
}

/**
 * 「用户当前打开的会话正在流式输出」——升级刷新唯一的让位判据（作者 2026-12-13
 * 12:33 裁定转修，`#4630` 后续账：「后台有活跃 Delegate 但当前会话空闲时不得拦住
 * 自动升级」）。
 *
 * 修前判据是 `busySessionIds.size > 0 || activeDelegates > 0`：本机后台长期有
 * Delegate 在跑（它的会话就在 `busySessionIds` 里），该条几乎恒真 ⇒ 自动刷新被
 * 永远拦住、只弹 toast，热更后旧前端再也升不了级。现在只认**当前会话**：
 * 后台 Delegate / 其他会话在跑绝不阻塞（整页重载后它们由 WS 重连 + 历史重放恢复），
 * 而用户正看着的那个会话在流式输出时照旧安全延迟，不打断输出。
 * @returns {boolean}
 */
export function isCurrentSessionStreaming() {
  const sid = currentSessionId();
  if (!sid) return false;
  const busy = state.busySessionIds;
  return Boolean(busy && typeof busy.has === 'function' && busy.has(sid));
}

/**
 * 检查当前是否存在会因自动刷新而丢失/中断的活跃任务：
 *   1. 输入框有未发送文字
 *   2. **当前打开的会话**正在流式输出（后台 Delegate / 其他会话不算，见
 *      [[isCurrentSessionStreaming]]）
 *   3. 画布有未保存内容
 *   4. 有审批卡未答
 *   5. 有后台上传在进行
 * @returns {string[]} 命中的阻塞项标识列表；为空表示页面空闲可自动刷新。
 */
export function getIndexUpdateBlockers() {
  /** @type {string[]} */
  const blockers = [];
  if (typeof document !== 'undefined') {
    if (document.documentElement && document.documentElement.classList && document.documentElement.classList.contains('nf-boot-gate')) {
      blockers.push('boot-in-progress');
    }
    const inputEl = /** @type {HTMLInputElement|HTMLTextAreaElement|null} */ (document.getElementById('msg-input'));
    if (inputEl && typeof inputEl.value === 'string' && inputEl.value.trim().length > 0) {
      blockers.push('unsent-input');
    }
    if ((_swRegTestHooks.hasUnsavedEdits || hasUnsavedEdits)()) {
      blockers.push('unsaved-canvas');
    }
    if (document.querySelector('.option-box:not(.resolved)')) {
      blockers.push('pending-approval');
    }
    if (document.querySelector('.ask-att-uploading, [data-upload-state="uploading"]')) {
      blockers.push('uploading');
    }
  }
  if (isCurrentSessionStreaming()) {
    blockers.push('streaming-reply');
  }
  if (!blockers.includes('uploading') && hasActiveUploads()) {
    blockers.push('uploading');
  }
  return blockers;
}

/**
 * 处理 Service Worker 发来的消息（如 INDEX_UPDATED）。
 * 空闲时自动刷新换新；存在任一阻塞条件时一律不许自动刷新，仅弹提示。
 * @param {any} data
 * @param {{ getBlockers?: () => string[], reload?: () => void, notify?: (msg: string) => void }} [deps]
 * @returns {'ignored'|'notified'|'reloaded'}
 */
export function handleSwMessage(data, deps = {}) {
  if (!data || data.type !== 'INDEX_UPDATED') return 'ignored';
  const hash = typeof data.hash === 'string' ? data.hash : '';
  if (hash && hash === lastHandledIndexHash) return 'ignored';
  // 同一版本**跨 reload 也只升一次**（预览空白修复批 2026-12-05「刷新必须可解释」）：
  // 修前去重只在**本页内存**（`lastHandledIndexHash` 随 reload 清零），若 INDEX_UPDATED
  // 在同一个 hash 上被重复投递（SW 更新竞态 / 多标签同 hash 各推一次），页面会
  // reload→新页再收同 hash→再 reload —— 作者 21:51 口径「控制台一直在跳和刷新」。
  // 现在把「已为该 hash 升过一次」记进 sessionStorage（跨 reload 存活，60s 过期，
  // 与 sessionGate 的冷却同域）：同一 hash 只兑现一次刷新。
  const LEDGER = 'stand_sw_index_upgraded';
  if (hash) {
    try {
      const at = Number(sessionStorage.getItem(LEDGER + ':' + hash)) || 0;
      if (at && Date.now() - at < SW_UPGRADE_LEDGER_MS) { lastHandledIndexHash = hash; return 'ignored'; }
      sessionStorage.setItem(LEDGER + ':' + hash, String(Date.now()));
    } catch (e) { /* 无存储域：退回本页去重（与修前一致） */ }
  }
  if (hash) lastHandledIndexHash = hash;

  const blockers = (deps.getBlockers || getIndexUpdateBlockers)();
  if (blockers.length > 0) {
    const notify = deps.notify || ((msg) => showToast(msg, 'info'));
    notify(t('sw.indexUpdatedPending'));
    // #5885 追补：阻塞 ≠ 丢弃。sw.js 对 `/` 的 SWR 缓存优先把旧壳送回屏时，
    // INDEX_UPDATED / buildUpgrade 恰在旧壳 boot 窗口到达（`boot-in-progress` 恒在
    // 场）——改前只弹 toast：阻塞条件几秒后就清了，但 SW 对同一个 hash 不二次广播
    // （远端 index 未再变）、hotStamp 的基线又取自**当前引擎**（SW 直出旧壳时逐拍
    // 判「same」）⇒ 这次刷新被永久吞掉，旧壳整段会话无人治（作者 20:24-20:25 实拍
    // 现场：接管 import 七连 404）。现在阻塞即挂起：每 2s 重查判据，清了补刷新
    // （台账去重照旧，同一 hash 60s 只兑现一次，不构成循环）；30 拍（60s）到限放弃，
    // 回「手动刷新」语义。
    armDeferredUpgradeReload(hash, deps);
    return 'notified';
  }
  const reload = deps.reload || (() => location.reload());
  reload();
  return 'reloaded';
}

// ── 被阻塞升级的重试腿（#5885 追补）────────────────────────────────────────
const DEFERRED_UPGRADE_STEP_MS = 2000;
const DEFERRED_UPGRADE_MAX_TRIES = 30;
/** @type {{ hash: string, timer: ReturnType<typeof setInterval> } | null} */
let deferredUpgrade = null;

function armDeferredUpgradeReload(hash, deps) {
  if (!hash) return;
  if (deferredUpgrade) {
    if (deferredUpgrade.hash === hash) return;
    clearInterval(deferredUpgrade.timer);
  }
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    let pending = true;
    try {
      pending = ((deps.getBlockers || getIndexUpdateBlockers)()).length > 0;
    } catch { pending = true; } // 判路面意外 = 继续等下一拍（绝不带病刷新）
    if (!pending) {
      clearInterval(timer);
      deferredUpgrade = null;
      const reload = deps.reload || (() => location.reload());
      reload();
      return;
    }
    if (tries >= DEFERRED_UPGRADE_MAX_TRIES) {
      clearInterval(timer);
      deferredUpgrade = null;
    }
  }, DEFERRED_UPGRADE_STEP_MS);
  deferredUpgrade = { hash, timer };
}

export function resetIndexUpdateStateForTest() {
  lastHandledIndexHash = '';
  if (deferredUpgrade) {
    clearInterval(deferredUpgrade.timer);
    deferredUpgrade = null;
  }
}

// ── 旧页识别腿：前端构建指纹（同 VERSION 热更 / 构建指纹变化也要认得出旧页）──
//
// 为什么要第二把尺（作者 2026-12-13 12:33 裁定转修）：版本号握手
// （`ClientVersionHandshake` ↔ `clientVersionGate`）只比 VERSION 串——本地热更
// 常常不动 VERSION，于是 `min == reported` ⇒ `verdict=ok`，旧页永远不被判定落后，
// 升级腿一次都不跑。前端构建指纹是引擎 serve index 时对**当前静态树**算的指纹
// （`StaticRoutes.fingerprintScriptTag` → `window.__WEB_FINGERPRINT__`），热更/重建
// 必然改它的值 —— 所以「本页指纹 ≠ 引擎当前指纹」是比版本号更灵的旧页判据。
// 版本号握手契约一字未动：这把尺只接在升级判路上，不改 `/api/health` 的
// `clientCompat` 载荷、不改 `evaluateUpgradeHint` 的语义。
//
// 取数口径单一：引擎当前指纹走 WS `serverConfig` 帧的 `webFingerprint` 键
// （`WebSocketRoutes` 与 `StaticRoutes.webFingerprint` 同源同算法，零额外请求）。
// 任一侧缺席（老引擎不注入 / 测试替身无该键）⇒ 'unknown' ⇒ 静默，绝不假阳。

/** 本页被 serve 时注入的构建指纹（老引擎不注入 ⇒ 空串）。 */
export function ownBuildFingerprint() {
  try {
    const v = /** @type {any} */ (window).__WEB_FINGERPRINT__;
    return typeof v === 'string' ? v.trim() : '';
  } catch {
    return '';
  }
}

/**
 * 旧页判定（纯函数）。任一侧缺席 ⇒ 'unknown'（静默：假阳比漏报更糟）。
 * @param {unknown} own 本页被 serve 时注入的构建指纹
 * @param {unknown} remote 引擎当前构建指纹
 * @returns {'unknown'|'current'|'stale'}
 */
export function buildUpgradeVerdict(own, remote) {
  const a = typeof own === 'string' ? own.trim() : '';
  const b = typeof remote === 'string' ? remote.trim() : '';
  if (!a || !b) return 'unknown';
  return a === b ? 'current' : 'stale';
}

/**
 * 旧页升级判路：指纹不等 ⇒ 本页是旧前端（含「SW 缓存优先给到旧页」那种开场形态）
 * ⇒ 走与 `INDEX_UPDATED` **完全相同**的一条判路（同一让位判据
 * [[getIndexUpdateBlockers]]、同一去重台账、同一 reload/notify 分支）。
 * @param {unknown} remote 引擎当前构建指纹（`serverConfig` 帧读数）
 * @param {{ getBlockers?: () => string[], reload?: () => void, notify?: (msg: string) => void }} [deps]
 * @returns {'unknown'|'current'|'ignored'|'notified'|'reloaded'}
 */
export function handleBuildUpgrade(remote, deps = {}) {
  const verdict = buildUpgradeVerdict(ownBuildFingerprint(), remote);
  if (verdict !== 'stale') return verdict;
  // 台账键携带远端指纹：同一个「旧页 → 新构建」只兑现一次刷新（跨 reload 存活），
  // 与 INDEX_UPDATED 同台账同窗；引擎再换代（新指纹）立刻重新判定。
  return handleSwMessage({ type: 'INDEX_UPDATED', hash: `build:${String(remote).trim()}` }, deps);
}

export function initServiceWorker() {
  try {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
    const lower = (/** @type {Window & { __BRAND__?: { lowerName?: string } }} */ (window).__BRAND__?.lowerName) || 'stand';
    const flagKey = lower + '_sw';
    if (localStorage.getItem(flagKey) === '0') {
      navigator.serviceWorker.getRegistration().then((reg) => reg && reg.unregister()).catch(() => {});
      return;
    }
    if (!messageListenerBound && typeof navigator.serviceWorker.addEventListener === 'function') {
      messageListenerBound = true;
      navigator.serviceWorker.addEventListener('message', (event) => {
        handleSwMessage(event && event.data);
      });
    }
    const kick = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then((reg) => {
          // 假死座位批（2026-12-03）旧缓存自愈：登记完成立刻查一次更新——浏览器对
          // SW 脚本的 HTTP 缓存最长可达 24h，等自然更新太慢；页面每次加载都主动
          // `update()` 一拍，新版本 SW 下载后走浏览器原生 install → waiting，
          // controllerchange/INDEX_UPDATED 面接管后续（旧缓存页不依赖用户清缓存）。
          try { reg.update().catch(() => {}); } catch (_) { /* 老浏览器无 update */ }
          return navigator.serviceWorker.ready;
        })
        .then(() => syncAssetConfigToSw())
        .catch(() => {
          /* /sw.js 未上线（引擎未重启）或注册被拒：静默空转 */
        });
    };
    if (document.readyState === 'complete') kick();
    else addEventListener('load', kick, { once: true });
  } catch {
    /* 注册面任何意外都不能影响主功能 */
  }
}
