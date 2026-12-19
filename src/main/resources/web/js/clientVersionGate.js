// clientVersionGate.js — 客户端版本握手的**判定面**（纯函数：零 import、零 DOM、
// 零 fetch）。DOM/fetch 胶水在同批的 clientHandshake.js / clientReadOnly.js，node
// 单测只 import 本文件（与 canvasFavoritesCore.js / canvasFavorites.js 同族的
// 「判定面与副作用面分离」）。
//
// 为什么判定在服务端而不在本文件（作者 2026-12-05 17:36 裁定「加版本握手，能提示
// 升级」；段 1 ①「协议版本与兼容窗口」）：版本序比较只许有一份实现（引擎
// `gateway/ClientVersionHandshake.isOutdated` + `nebflow.Version.compareVersions`）。
// 前端**只读服务端判定**：
//   · 载荷里没有 `clientCompat`（老引擎 / 老服务端）⇒ 静默；
//   · `clientCompat.upgrade !== true`（窗口内 / 版本不可解析）⇒ 静默；
//   · 有窗口声明（新引擎）且 `upgrade === true` ⇒ 超窗：置顶升级入口 + 只读降级
//     （`readOnly:true`，不可关闭；升级到新版本后 upgrade=false ⇒ 自动恢复写能力）；
//   · 无窗口声明（老引擎）且 `upgrade === true` ⇒ 退回既有可关提示（`legacy:true`，
//     不降级只读；本机已读档位 = 同档不再出现）。
// **任何不确定都不提示、不降级**：假阳（把正常客户端报成老版本）比漏报更糟。
// 窗口常量由发布清单声明、不在前端硬编码（只读握手回包里的 `window` 读数）。

/** 服务端读数在 `/api/health` 载荷里的键（字面量单点在引擎 `ClientVersionHandshake.Key`）。 */
export const COMPAT_KEY = 'clientCompat';

/**
 * 本机「已读」档位键（设备本地 localStorage；值 = 用户关掉过的那档服务端最低版本）。
 * 只服务老引擎的可关提示（新引擎超窗条目不可关闭，不记档位）。
 */
export const DISMISSED_KEY = 'nf.clientUpgrade.dismissed';

/** 静默判定（窗口内 / 老服务端 / 不可判定）。 */
function silentVerdict() {
  return {
    show: false,
    readOnly: false,
    legacy: false,
    min: '',
    latest: '',
    reported: '',
    protocolVersion: null,
    minCompatibleEngine: '',
    window: null,
  };
}

/**
 * 是否应出升级入口 / 是否降级只读。
 * @param {unknown} payload `/api/health` 的 JSON 载荷（可为 null / 老引擎形态）
 * @param {unknown} ownVersion 本页被 serve 时注入的 `window.__NF_CLIENT_VERSION__`
 * @param {unknown} dismissedTier 本机已读档位（null / undefined = 从未关过；仅老引擎腿用）
 * @returns {{show: boolean, readOnly: boolean, legacy: boolean, min: string, latest: string,
 *   reported: string, protocolVersion: number|null, minCompatibleEngine: string,
 *   window: {min: string, latest: string, minorVersions: number|null}|null}}
 */
export function evaluateUpgradeHint(payload, ownVersion, dismissedTier) {
  const silent = silentVerdict();
  const own = typeof ownVersion === 'string' ? ownVersion.trim() : '';
  if (!own) return silent; // 老引擎不注入版本 ⇒ 本端也不知道自己是谁 ⇒ 不提示/不降级
  const compat = payload && typeof payload === 'object' ? payload[COMPAT_KEY] : null; // eslint-disable-line
  if (!compat || typeof compat !== 'object') return silent; // 老服务端没这个键 ⇒ 静默
  if (compat.upgrade !== true) return silent; // 窗口内 / 版本不可解析 ⇒ 静默
  const latest = typeof compat.latest === 'string' ? compat.latest.trim() : '';
  const reported = typeof compat.reported === 'string' ? compat.reported.trim() : own;
  const protocolVersion = Number.isInteger(compat.protocolVersion) ? compat.protocolVersion : null;
  const minCompatibleEngine = typeof compat.minCompatibleEngine === 'string' ? compat.minCompatibleEngine.trim() : '';
  const rawWindow = compat.window && typeof compat.window === 'object' ? compat.window : null;
  const winMin = rawWindow && typeof rawWindow.min === 'string' ? rawWindow.min.trim() : '';
  const compatMin = typeof compat.min === 'string' ? compat.min.trim() : '';
  const min = winMin || compatMin;
  if (!min) return silent; // 没有档位就没有升级入口（不猜）
  if (rawWindow) {
    // 新引擎：清单声明的窗口在场 ⇒ 超窗可判（置顶升级入口 + 只读降级，不可关闭）。
    const minorVersions = rawWindow && Number.isInteger(rawWindow.minorVersions) ? rawWindow.minorVersions : null;
    return {
      show: true,
      readOnly: true,
      legacy: false,
      min,
      latest: typeof rawWindow.latest === 'string' && rawWindow.latest.trim() ? rawWindow.latest.trim() : latest,
      reported,
      protocolVersion,
      minCompatibleEngine,
      window: { min, latest: typeof rawWindow.latest === 'string' ? rawWindow.latest.trim() : latest, minorVersions },
    };
  }
  // 老引擎（无窗口声明）：退回既有可关提示，不降级只读。
  if (typeof dismissedTier === 'string' && dismissedTier === min) return silent;
  return {
    show: true,
    readOnly: false,
    legacy: true,
    min,
    latest,
    reported,
    protocolVersion,
    minCompatibleEngine,
    window: null,
  };
}
