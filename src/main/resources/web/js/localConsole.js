// localConsole.js — 「本机控制台」能力标记（作者 2026-12-16 01:27 令）。
//
// 作者令逐字：「我们的项目现在不是可以在其他编辑器打开吗？这个功能应该只有在本机时才会显示。
// 因为如果在其他电脑上打开控制台，在本地编辑器打开是没有意义的，只能使用内置浏览器打开」
//
// 连接来源判据的**唯一来源在引擎侧**（`LocalConsole.isLocal`：真实回环 socket ∧ 非中继隧道
// 标记），前端只读 `GET /api/console-origin` 的 `local` 布尔值 —— 不自判
// `location.hostname` / `protocol`（手机、局域网、桌面 wrapper 各写一套必然误判或漏判）。
// 端点不可达 / 非 2xx ⇒ 保守按「非本机」处理（隐藏本地应用入口；内置浏览器入口不受影响，
// 服务端动作门同样兜底）。
const ORIGIN_URL = '/api/console-origin';
/** 标记往返上限：超时按非本机处理，绝不阻塞项目卡渲染。 */
const ORIGIN_TIMEOUT_MS = 4000;

/** @type {Promise<boolean> | null} */
let originPromise = null;
/** @type {boolean | null} */
let localValue = null;

/**
 * 当前是否本机控制台（未探测完成或探测失败 ⇒ false）。
 * @returns {boolean}
 */
export function isLocalConsole() {
  return localValue === true;
}

/**
 * 读一次引擎侧连接来源标记（模块级单飞 + 缓存；同一页面生命周期只探一次）。
 * @returns {Promise<boolean>}
 */
export function ensureLocalConsole() {
  if (!originPromise) {
    originPromise = fetch(ORIGIN_URL, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(ORIGIN_TIMEOUT_MS),
    })
      .then(async (resp) => {
        if (!resp.ok) return false;
        const data = await resp.json().catch(() => null);
        return Boolean(data && data.local === true);
      })
      .catch(() => false)
      .then((value) => {
        localValue = value === true;
        return localValue;
      });
  }
  return originPromise;
}

/** 测试钩子：清掉模块级缓存（仅测试用）。 */
export function resetLocalConsoleForTests() {
  originPromise = null;
  localValue = null;
}
