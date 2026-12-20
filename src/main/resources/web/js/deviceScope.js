import { EVENTS } from './events.js';
// deviceScope.js — 跨设备切换控制台全量数据隔离命名空间与切换总线（leaf 模块，零环依赖）。
//
// 同源（如 https://link.mystand.space）下切换设备时，浏览器共享同一份
// localStorage / sessionStorage / IndexedDB / HTTP 缓存。本模块提供：
//   1. 按 deviceId 分区的存储键生成（deviceScopedKey / deviceScopedRawKey）；
//   2. 跨设备切换检测（setActiveDeviceId）：当新连接的 deviceId !== lastActiveDeviceId
//      时触发全部订阅者（清空上一设备内存残留 + 重绘头像/会话/草稿/面板状态）；
//   3. URL 设备指纹附加（appendDeviceQuery）：为头像与身份探针附加 ?d=<deviceId>。
//   4. **手选作用域 vs 引擎自报身份**（2026-12-13 设备切换稳定性批，作者报障「切到
//      对端后消息串台 + 过一会自动弹回原设备」）：
//      · 用户手选（`setActiveDeviceId(id,{explicit:true})`，唯一调用面 =
//        `deviceSwitch.switchToDevice`）写手选标记并随作用域持久化；
//      · 引擎自报身份只走 `seedActiveDeviceId`（`/api/health`、`/api/portal/status`、
//        `serverConfig.deviceId`）——**有手选标记就绝不覆写**，只在「本浏览器从未手选」
//        时允许播种（旧行为零回归）；
//      · `serverConfig.deviceId` 改作**帧来源守卫**（`evaluateConfigFrameSource`）：
//        来源 ≠ 手选作用域 ⇒ 丢帧 + 一条明确诊断，绝不静默；
//      · `admitInboundFrame` 供 `ws.js` 在来源确认窗口内挂起来历未明的设备作用域帧
//        （旧设备的 sessionList/configData 不得渲染进新作用域）；
//      · `getDeviceScopeEpoch`/`isDeviceScopeCurrent` 供在途 HTTP 请求守卫丢弃过期响应。

import { key, getDeviceScopeId, setDeviceScopeId } from './branding.js';

import { EVENTS } from './events.js';
const TAB_DEVICE_KEY = key('tab_device_id');
/** 本标签页**用户手选**的作用域（值 = deviceId；存在即「手选过」）。 */
const TAB_CHOICE_KEY = key('tab_device_choice');
/** 本浏览器**用户手选过**的作用域（跨标签页；「本浏览器从未手选」的唯一判据）。 */
const BROWSER_CHOICE_KEY = key('device_choice');
/** 本模块自己播种的作用域（非用户意图）——刷新后据它区分「我们自己写的 URL」与外部给的 `?device=`。 */
const TAB_SEED_KEY = key('tab_device_seed');

function storeRead(store, k) {
  try {
    return store && typeof store.getItem === 'function' ? (store.getItem(k) || '') : '';
  } catch { return ''; }
}

function storeWrite(store, k, v) {
  try { if (store && typeof store.setItem === 'function') store.setItem(k, v); } catch { /* ignore */ }
}

/** @returns {{deviceId: string, fromUrl: boolean}} */
function readInitialDeviceId() {
  let hasTicketWithoutDevice = false;
  try {
    if (typeof window !== 'undefined' && window.location && window.location.search) {
      const sp = new URLSearchParams(window.location.search);
      const q = (sp.get('device') || sp.get('deviceId') || sp.get('d') || '').trim();
      if (q) return { deviceId: q, fromUrl: true };
      if (sp.has('ticket')) hasTicketWithoutDevice = true;
    }
  } catch { /* ignore */ }
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (hasTicketWithoutDevice) {
        sessionStorage.removeItem(TAB_DEVICE_KEY);
      } else {
        const tabId = (sessionStorage.getItem(TAB_DEVICE_KEY) || '').trim();
        if (tabId) return { deviceId: tabId, fromUrl: false };
      }
    }
  } catch { /* ignore */ }
  try {
    if (typeof window !== 'undefined') {
      const injected = /** @type {any} */ (window).__NF_DEVICE_ID__;
      if (typeof injected === 'string' && injected.trim()) return { deviceId: injected.trim(), fromUrl: false };
    }
  } catch { /* ignore */ }
  return { deviceId: '', fromUrl: false };
}

function syncTabDeviceUrl(deviceId) {
  const clean = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!clean) return;
  try {
    if (typeof window === 'undefined' || !window.location || !window.history || typeof window.history.replaceState !== 'function') return;
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('device') === clean) return;
    url.searchParams.set('device', clean);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  } catch { /* ignore */ }
}

/** 首帧来源确认窗口（ms）：切设备后等目标设备的 serverConfig 帧自证来源；
 *  窗口内来历未明的设备作用域帧一律挂起（宁缺不串台），窗口过后放行（绝不永久冻屏）。 */
const SOURCE_CONFIRM_WINDOW_MS = 8000;

/**
 * 「用户手选过作用域」标记（2026-12-13 设备切换作用域稳定性批）。
 * 判据（任一成立 = 手选）：
 *   · 本标签页手选标记（TAB_CHOICE_KEY）；
 *   · 本浏览器手选标记（BROWSER_CHOICE_KEY，跨标签页）；
 *   · 初始作用域来自外部给定的 URL `?device=`（票据/链接/手改地址栏），且**不是**本模块自己
 *     上次播种后写回 URL 的那个值（后者记在 TAB_SEED_KEY，刷新后据此识别为播种而非手选）。
 * 引擎自报身份（`/api/health`、`serverConfig.deviceId`）永远只是「播种」——没有手选标记时
 * 才允许落地，绝不覆盖手选（作者 2026-12-13 报障：切到对端后弹回原设备 = 这两处无条件覆写）。
 */
function readExplicitChoice(initial) {
  const tabChoice = storeRead(/** @type {any} */ (typeof sessionStorage !== 'undefined' ? sessionStorage : null), TAB_CHOICE_KEY).trim();
  if (tabChoice) return true;
  const browserChoice = storeRead(/** @type {any} */ (typeof localStorage !== 'undefined' ? localStorage : null), BROWSER_CHOICE_KEY).trim();
  if (browserChoice) return true;
  if (initial.fromUrl && initial.deviceId) {
    // URL 上的作用域：本模块自己播种后写回的 URL 与 TAB_SEED_KEY 一致 ⇒ 播种；否则 = 外部意图。
    const seeded = storeRead(/** @type {any} */ (typeof sessionStorage !== 'undefined' ? sessionStorage : null), TAB_SEED_KEY).trim();
    return seeded !== initial.deviceId;
  }
  return false;
}

const initialDevice = readInitialDeviceId();
let activeDeviceId = initialDevice.deviceId;
let explicitChoice = readExplicitChoice(initialDevice);
/** 作用域纪元：每次作用域变更（播种/切换）自增——在途请求据此丢弃过期响应。 */
let scopeEpoch = 0;
/** 入站帧来源信任态：'unknown'（未确认）| 'trusted' | 'foreign'。 */
let frameTrust = 'unknown';
/** 首帧来源确认截止时刻（切设备/带手选作用域启动时开窗）。 */
let sourceConfirmUntil = 0;
/** 是否处于显式切换后的「等待目标设备自证来源」态（仅切换打开；启动/正常态为 false）。 */
let awaitingDeviceSource = false;
/** 已记录过的「来源 ≠ 作用域」诊断键（每组合一次，绝不刷屏）。 */
const staleSourceNoted = new Set();

function markExplicitChoice(clean) {
  explicitChoice = true;
  storeWrite(/** @type {any} */ (typeof sessionStorage !== 'undefined' ? sessionStorage : null), TAB_CHOICE_KEY, clean);
  storeWrite(/** @type {any} */ (typeof localStorage !== 'undefined' ? localStorage : null), BROWSER_CHOICE_KEY, clean);
}

function persistScope(clean, seed) {
  storeWrite(/** @type {any} */ (typeof sessionStorage !== 'undefined' ? sessionStorage : null), TAB_DEVICE_KEY, clean);
  storeWrite(/** @type {any} */ (typeof sessionStorage !== 'undefined' ? sessionStorage : null), TAB_SEED_KEY, seed ? clean : '');
  setDeviceScopeId(clean);
  syncTabDeviceUrl(clean);
}

try {
  if (activeDeviceId) {
    persistScope(activeDeviceId, !explicitChoice);
    // 启动即「来源待证」只在**手选切换**时开窗（见 setActiveDeviceId）：一次切换
    // 必然伴随 WS 重连，新连接自带完整初始态帧，窗口内丢掉旧连接的帧不丢信息。
    // 启动不清零信任态——本连接本来就是中继路由给本作用域的那条，帧照常落地；
    // 若引擎自报身份与手选作用域不符，`evaluateConfigFrameSource` 仍会丢帧 + 记诊断
    // （只记不冻，避免把一次性初始帧永久吞掉造成空控制台）。
  }
} catch { /* ignore */ }

/** @type {Set<(newId: string, prevId: string) => void>} */
const switchListeners = new Set();

export function getActiveDeviceId() {
  return activeDeviceId;
}

/** 当前作用域纪元（在途请求守卫：发起时取，落地时比对）。 */
export function getDeviceScopeEpoch() {
  return scopeEpoch;
}

/** 在途响应是否仍属当前作用域（false = 过期响应，调用方必须丢弃）。 */
export function isDeviceScopeCurrent(epoch) {
  return epoch === scopeEpoch;
}

/** 本浏览器（本标签页）是否由用户手选过控制台作用域。 */
export function isExplicitDeviceChoice() {
  return explicitChoice;
}

/**
 * 引擎自报身份播种作用域（`/api/health`、`/api/portal/status` 等自报腿）。
 * 与 [[setActiveDeviceId]] 的区别：**手选过就绝不覆盖**——自报身份不是用户意图。
 * @param {string} nextId
 * @returns {boolean} 作用域是否因此变更
 */
export function seedActiveDeviceId(nextId) {
  const clean = typeof nextId === 'string' ? nextId.trim() : '';
  if (!clean) return false;
  if (explicitChoice) return false;
  if (clean === activeDeviceId) {
    storeWrite(/** @type {any} */ (typeof sessionStorage !== 'undefined' ? sessionStorage : null), TAB_SEED_KEY, clean);
    return false;
  }
  return setActiveDeviceId(clean);
}

/**
 * `serverConfig` 帧的来源守卫（替代原来「每帧无条件 setActiveDeviceId(msg.deviceId)」）。
 *   · 帧无 deviceId（老引擎）⇒ 放行，来源按可信处理（零回归）；
 *   · 帧来源 == 当前作用域 ⇒ 放行并确认来源；
 *   · 帧来源 ≠ 当前作用域且用户从未手选 ⇒ 播种（等价旧行为）；
 *   · 帧来源 ≠ 当前作用域且用户手选过 ⇒ **丢弃**（不覆写作用域）+ 明确诊断日志。
 * @param {unknown} sourceId
 * @returns {{accept: boolean, action: 'no-source'|'match'|'seeded'|'stale-source', source?: string, scope?: string}}
 */
export function evaluateConfigFrameSource(sourceId) {
  const src = typeof sourceId === 'string' ? sourceId.trim() : '';
  if (!src) {
    // 老引擎不带来源：无法守卫 ⇒ 按可信放行，绝不把控制台冻在空态。
    frameTrust = 'trusted';
    sourceConfirmUntil = 0;
    awaitingDeviceSource = false;
    return { accept: true, action: 'no-source' };
  }
  if (!activeDeviceId) {
    seedActiveDeviceId(src);
    frameTrust = 'trusted';
    sourceConfirmUntil = 0;
    awaitingDeviceSource = false;
    return { accept: true, action: 'seeded', source: src };
  }
  if (src === activeDeviceId) {
    frameTrust = 'trusted';
    sourceConfirmUntil = 0;
    awaitingDeviceSource = false;
    return { accept: true, action: 'match', source: src };
  }
  if (!explicitChoice) {
    setActiveDeviceId(src);
    frameTrust = 'trusted';
    sourceConfirmUntil = 0;
    awaitingDeviceSource = false;
    return { accept: true, action: 'seeded', source: src };
  }
  // 用户手选过：本帧来自旧设备（重连还没走到目标设备）⇒ 丢弃 + 一次明确诊断。
  frameTrust = 'foreign';
  const key2 = `${src}->${activeDeviceId}`;
  if (!staleSourceNoted.has(key2)) {
    staleSourceNoted.add(key2);
    console.warn(
      `[deviceScope] serverConfig 帧来源 deviceId=${src} ≠ 当前作用域 ${activeDeviceId}` +
        `（连接仍在旧设备上）；已丢弃该帧、不覆盖手选作用域，等待目标设备的帧自证来源。`
    );
  }
  return { accept: false, action: 'stale-source', source: src, scope: activeDeviceId };
}

/** 帧免检白名单：来源确认/心跳/接管协议帧任何时刻都必须到达（否则连接判死或无法解除顶出）。 */
const FRAME_GATE_ALLOWED = new Set([
  'serverConfig', 'pong', 'ping',
  'takeover', 'takeoverResult', 'consoleRecovery', 'consoleRecoveryClear', 'takeoverClear',
]);

/**
 * 入站帧设备闸（`ws.js` 单点调用）：**手选切设备**后，来历未明或明确来自旧设备
 * 的连接所发的设备作用域帧（sessionList / configData / 历史帧 …）一律不落地，
 * 防止旧控制台的内容渲染进新作用域（#5156 作者报障「切换控制台残留上一个控制台
 * 内容」的帧侧根因）。
 *
 * 旧形态的「窗口过后放行」漏洞：来源确认窗口（8s）一过，即便本帧来自 foreign
 * 旧设备也照样放行 —— 中继未按 `?device=` 路由时旧连接持续送帧，新作用域永久
 * 残留旧内容。现在：
 *   · `trusted`（目标设备 serverConfig 已自证来源 / 老引擎无来源字段）⇒ 放行；
 *   · `foreign`（明确来自旧设备）⇒ **永久拒绝**，直到目标设备的 serverConfig
 *     自证来源（`evaluateConfigFrameSource` 置 trusted）；
 *   · `unknown`（显式切换后的确认窗口内）⇒ 拒绝；窗口过后仍无自证 ⇒ 继续拒绝，
 *     由控制台加载态 + 重试按钮（sidebar.js `resetConsoleForDeviceSwitch`）兜底，
 *     宁缺不串台。
 * 免检白名单（心跳/接管协议）恒放行，连接判死与顶出解除不受影响。
 * @param {string} type
 */
export function admitInboundFrame(type) {
  if (frameTrust === 'trusted') return true;
  if (FRAME_GATE_ALLOWED.has(type)) return true;
  // 明确来自旧设备（切换后重连仍落在旧连接）⇒ 永久拒绝，等目标设备 serverConfig 自证。
  if (frameTrust === 'foreign') return false;
  // 显式切换后的确认窗口内（unknown + awaiting）⇒ 挂起来历未明的设备帧；
  // 启动/无切换（awaiting=false）⇒ 放行（旧行为零回归，首帧 configData 不被吞）。
  if (awaitingDeviceSource) return false;
  return true;
}

/** 帧来源信任态只读读数（诊断 / 控制台加载态用）。 */
export function getDeviceFrameTrust() {
  return { trust: frameTrust, scope: activeDeviceId, confirmUntil: sourceConfirmUntil, awaiting: awaitingDeviceSource };
}

/** 是否处于「等待目标设备自证来源」态（切换后加载态判据）。 */
export function isAwaitingDeviceSource() {
  return awaitingDeviceSource || frameTrust === 'foreign';
}

/**
 * 更新当前标签页活跃设备 ID；若与本标签页上一活跃设备不同，触发全量设备切换清理。
 * 标签页身份锁在 sessionStorage + URL `?device=`，绝不被同源其他标签页的 localStorage 覆盖。
 * @param {string} nextId
 * @param {{explicit?: boolean}} [opts] `explicit:true` = 用户手选（记手选标记，此后引擎自报不再覆盖）
 * @returns {boolean} 是否发生了设备切换
 */
export function setActiveDeviceId(nextId, opts = {}) {
  const clean = typeof nextId === 'string' ? nextId.trim() : '';
  if (!clean) return false;
  const explicit = opts && opts.explicit === true;
  if (explicit) markExplicitChoice(clean);
  const prev = activeDeviceId;
  scopeEpoch++;
  if (clean === prev) {
    persistScope(clean, !explicitChoice);
    return false;
  }
  activeDeviceId = clean;
  persistScope(clean, !explicitChoice);
  if (explicit) {
    // 显式切换：新连接必须自证来源，确认前/窗口内来历未明的帧一律挂起。
    frameTrust = 'unknown';
    awaitingDeviceSource = true;
    sourceConfirmUntil = Date.now() + SOURCE_CONFIRM_WINDOW_MS;
  }
  if (prev && prev !== clean) {
    for (const fn of [...switchListeners]) {
      try { fn(clean, prev); } catch (e) { console.error('[deviceScope] switch listener failed:', e); }
    }
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(EVENTS.NF_DEVICE_SWITCHED, { detail: { deviceId: clean, prevDeviceId: prev } }));
      }
    } catch { /* ignore */ }
    return true;
  }
  return false;
}

/**
 * 订阅设备切换事件（newId !== prevId 时触发）。
 * @param {(newId: string, prevId: string) => void} fn
 * @returns {() => void} 退订函数
 */
export function onDeviceSwitch(fn) {
  if (typeof fn !== 'function') return () => {};
  switchListeners.add(fn);
  return () => switchListeners.delete(fn);
}

/**
 * 生成按 deviceId 隔离的 branding 存储键：
 *   有 deviceId → `<brand>_dev_<deviceId>_<suffix>`
 *   无 deviceId → `<brand>_<suffix>`（兼容无设备上下文的单元测试）
 * @param {string} suffix
 * @param {string} [deviceId]
 */
export function deviceScopedKey(suffix, deviceId = activeDeviceId) {
  const clean = typeof deviceId === 'string' ? deviceId.trim() : '';
  return clean ? key(`dev_${clean}_${suffix}`) : key(suffix);
}

/**
 * 为非 branding 前缀的裸存储键追加设备后缀。
 * @param {string} rawKey
 * @param {string} [deviceId]
 */
export function deviceScopedRawKey(rawKey, deviceId = activeDeviceId) {
  const clean = typeof deviceId === 'string' ? deviceId.trim() : '';
  return clean ? `${rawKey}::dev:${clean}` : rawKey;
}

/**
 * 为接口 URL 附加设备查询参数 `?d=<deviceId>&device=<deviceId>`（及可选版本指纹 `v=<sha>`）。
 * 保留 `d=` 兼容既有头像缓存/单测，同时附带 `device=` 供 link-server 显式路由。
 * @param {string} url
 * @param {{ v?: string, deviceId?: string }} [opts]
 */
export function appendDeviceQuery(url, opts = {}) {
  const dev = (typeof opts.deviceId === 'string' ? opts.deviceId : activeDeviceId).trim();
  const ver = typeof opts.v === 'string' ? opts.v.trim() : '';
  const hashIdx = url.indexOf('#');
  const base = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const hash = hashIdx === -1 ? '' : url.slice(hashIdx);
  const params = [];
  if (dev) {
    if (!/[?&]d=/.test(base)) params.push(`d=${encodeURIComponent(dev)}`);
    if (!/[?&](?:device|deviceId)=/.test(base)) params.push(`device=${encodeURIComponent(dev)}`);
  }
  if (ver && !/[?&]v=/.test(base)) params.push(`v=${encodeURIComponent(ver)}`);
  if (!params.length) return url;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}${params.join('&')}${hash}`;
}

/**
 * 为同源路由 URL（WS / 文件 / 上传 / 头像 / 媒体）附加 `?device=<deviceId>`。
 * 若 URL 非同源或已显式携带 `device=` / `deviceId=` 则原样返回。
 * @param {string} url
 * @param {string} [deviceId]
 */
export function appendDeviceRouteQuery(url, deviceId = activeDeviceId) {
  if (typeof url !== 'string' || !url) return url;
  const clean = (typeof deviceId === 'string' ? deviceId : activeDeviceId).trim();
  if (!clean) return url;
  if (/^(?:data|blob|mailto|tel):/i.test(url)) return url;
  try {
    if (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin !== 'null') {
      const parsed = new URL(url, window.location.href);
      if (parsed.origin !== window.location.origin) return url;
    }
  } catch { /* ignore relative edge cases */ }
  const hashIdx = url.indexOf('#');
  const base = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const hash = hashIdx === -1 ? '' : url.slice(hashIdx);
  if (/[?&](?:device|deviceId)=/.test(base)) return url;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}device=${encodeURIComponent(clean)}${hash}`;
}

const ROUTE_QUERY_PATH_RE = /^\/(?:api\/(?:nf-file|uploads|bots|avatars|neblink\/avatar|agents)|uploads\/)/;

let fetchInterceptorInstalled = false;

/**
 * 安装同源 fetch 设备路由拦截器（幂等）：
 * 自动为所有同源请求附加 `X-Neblink-Device-Id: <activeDeviceId>` 请求头，
 * 并为文件/上传/头像等资源路径附带 `?device=<activeDeviceId>`，彻底摆脱共享 Cookie 串扰。
 */
export function installDeviceFetchInterceptor() {
  if (fetchInterceptorInstalled) return;
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  fetchInterceptorInstalled = true;
  const rawFetch = window.fetch.bind(window);
  window.fetch = function deviceRoutedFetch(input, init) {
    const dev = activeDeviceId || getDeviceScopeId();
    if (!dev) return rawFetch(input, init);
    let rawUrl = '';
    try {
      rawUrl = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input && typeof input.url === 'string'
            ? input.url
            : '';
    } catch { /* ignore */ }
    if (!rawUrl) return rawFetch(input, init);
    let parsed;
    try {
      parsed = new URL(rawUrl, window.location.origin);
    } catch {
      return rawFetch(input, init);
    }
    if (parsed.origin !== window.location.origin) {
      return rawFetch(input, init);
    }
    let nextUrl = rawUrl;
    if (ROUTE_QUERY_PATH_RE.test(parsed.pathname) && !parsed.searchParams.has('device') && !parsed.searchParams.has('deviceId')) {
      nextUrl = appendDeviceRouteQuery(rawUrl, dev);
    }
    if (typeof Request !== 'undefined' && input instanceof Request) {
      const headers = new Headers(input.headers);
      if (init && init.headers) {
        new Headers(init.headers).forEach((v, k) => headers.set(k, v));
      }
      if (!headers.has('X-Neblink-Device-Id')) {
        headers.set('X-Neblink-Device-Id', dev);
      }
      const nextInit = init ? { ...init, headers } : { headers };
      const req = nextUrl !== rawUrl ? new Request(nextUrl, input) : input;
      return rawFetch(req, nextInit);
    }
    const headers = new Headers(init && init.headers ? init.headers : undefined);
    if (!headers.has('X-Neblink-Device-Id')) {
      headers.set('X-Neblink-Device-Id', dev);
    }
    const nextInit = init ? { ...init, headers } : { headers };
    const nextInput = input instanceof URL && nextUrl !== rawUrl ? new URL(nextUrl) : nextUrl;
    return rawFetch(nextInput, nextInit);
  };
}

installDeviceFetchInterceptor();
