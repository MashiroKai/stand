// deviceKinds.js — 设备 kind 归一 + 分组（段 1 ④：控制台设备列表显示侧；纯函数、
// 零 import、零 DOM，node 单测直接 import）。
//
// 跨车道契约（不要改名）：
//   · kind 取值 = `engine` / `desktop-client` / `mobile-client`，缺省 `engine`；
//   · 缺 kind / 未知 kind 一律按 engine 处理（旧数据兼容，引擎行行为不变）；
//   · 纯客户端（desktop-client / mobile-client）只展示：不上 relay 隧道、不铸控制台票、
//     不参与远端更新、不出现在控制台切换目标里（渲染面只贴只读行，不挂 switchToDevice）。

export const DEVICE_KIND = Object.freeze({
  ENGINE: 'engine',
  DESKTOP: 'desktop-client',
  MOBILE: 'mobile-client',
});

/**
 * 归一设备 kind（缺省/未知 ⇒ engine）。
 * @param {unknown} raw
 * @returns {'engine'|'desktop-client'|'mobile-client'}
 */
export function normalizeDeviceKind(raw) {
  if (typeof raw !== 'string') return DEVICE_KIND.ENGINE;
  const k = raw.trim().toLowerCase();
  if (k === DEVICE_KIND.DESKTOP || k === DEVICE_KIND.MOBILE) return /** @type {'desktop-client'|'mobile-client'} */ (k);
  return DEVICE_KIND.ENGINE;
}

/** 是否纯客户端（非引擎）。 */
export function isClientKind(raw) {
  return normalizeDeviceKind(raw) !== DEVICE_KIND.ENGINE;
}

/**
 * 按 kind 分组（保持输入顺序；每组条目带归一后的 `kind`）。
 * @template T
 * @param {readonly (T & {kind?: string})[]} devices
 * @returns {{engine: (T & {kind: string})[], 'desktop-client': (T & {kind: string})[], 'mobile-client': (T & {kind: string})[]}}
 */
export function groupDevices(devices) {
  /** @type {{engine: any[], 'desktop-client': any[], 'mobile-client': any[]}} */
  const out = { engine: [], 'desktop-client': [], 'mobile-client': [] };
  for (const d of Array.isArray(devices) ? devices : []) {
    if (!d || typeof d !== 'object') continue;
    const kind = normalizeDeviceKind(/** @type {any} */ (d).kind);
    out[kind].push({ ...d, kind });
  }
  return out;
}
