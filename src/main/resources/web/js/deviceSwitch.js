// deviceSwitch.js — 设备切换**本体**（读数 + 触发；零渲染）。
//
// 由来（作者 2026-12-12 裁定①）：`profileDevices.js` 的只读清单（`buildDeviceList` /
// `paintDeviceList` / `ensureDeviceListLive` 及 `.pd-*` 行结构）随入口迁移**整件退役**，
// 但切换本体还活着并被两个消费面消费 ⇒ 本体迁驻本模块，渲染各自归属消费面：
//   · 桌面 = `activityBar.js openAccountMenu`（头像菜单设备段）
//   · 手机 = `mobile/navController.js toggleMobileDeviceSwitchDropdown`（就地下拉）
// 消费面只允许「读清单 + 调 switchToDevice」，不得自成第二份取数链。
//
// ══ 数据纪律 ══════════════════════════════════════════════════════════════
// 读数源 = `neblink.js getNeblinkState()`（上游 = `GET /api/neblink/status`）：
//   · 本机 = `state.device`：deviceId / deviceName / platform
//   · 引擎对端 = `state.peers[]`：deviceId / deviceName / platform / lastSeen / online / kind
//   · 客户端设备 = `state.clients[]`（#5540 三车道契约）：已登记桌面/手机客户端快照
//     {deviceId, deviceName, kind, platform, version, channel, online, lastSeen}；
//     旧网关无此键 ⇒ 空数组（分组头自然不出现，旧版布局保持）。
//   · 在线态 = 上游读数直显，本模块不推算、不补值（读不到 = `online: null`）。
// 叶子纪律：只 import neblink / deviceScope，零 DOM、零 i18n、零回边成环。
//
// ══ 可见范围（作者 2026-12-12 裁定②）══════════════════════════════════════
// 切换清单只显示 **本机 + 在线对端**：离线与未知对端由消费面按 `online === true`
// 过滤掉整行（不渲染、不出置灰行）。本模块仍如实返回三态读数（过滤是渲染面的决定，
// 读数不撒谎），因此将来若要恢复「离线可见」不需要动这里。

import { fetchNeblinkStatus, getNeblinkState } from './neblink.js';
import { getActiveDeviceId, setActiveDeviceId } from './deviceScope.js';
import { DEVICE_KIND, normalizeDeviceKind } from './deviceKinds.js';

/** @typedef {{id: string, name: string, platform: string, version: string, kind: string,
 *   lastSeen: number|null, online: boolean|null, current: boolean}} SwitchableDevice */

/**
 * 当前设备清单读数（同步；源 = 状态拍，禁第二份取数）。
 * 本机恒在首位（`current:true`），其后为对端（上游已做本机自过滤）。
 * 本机读数优先按“本标签页当前作用域”落位：作用域指向某个对端时，该对端被提为 current。
 * @returns {{current: SwitchableDevice|null, peers: SwitchableDevice[], clients: SwitchableDevice[]}}
 */
export function getDeviceList() {
  const st = getNeblinkState();
  const d = st && st.device;
  const rawSelfId = d && d.deviceId ? String(d.deviceId) : '';
  const activeId = String(getActiveDeviceId() || '').trim();
  /** @type {SwitchableDevice|null} */
  const hostEntry = rawSelfId
    ? {
        id: rawSelfId,
        name: String(d.deviceName || rawSelfId),
        platform: String(d.platform || ''),
        version: String(d.version || ''),
        kind: normalizeDeviceKind(d.kind),
        lastSeen: null,
        online: st.loggedIn === true ? true : null, // 本机在线 = 自己的登录态；未登录 ⇒ 未知
        current: true,
      }
    : null;
  // 引擎行只读 peers（#5540：客户端设备改读 clients，避免混入切换目标）。
  const peers = (Array.isArray(st && st.peers) ? st.peers : [])
    .filter((p) => p && typeof p.deviceId === 'string' && p.deviceId)
    .map((p) => ({
      id: String(p.deviceId),
      name: String(p.deviceName || p.deviceId),
      platform: String(p.platform || ''),
      version: String(p.version || p.clientVersion || ''),
      kind: normalizeDeviceKind(p.kind),
      lastSeen: Number.isFinite(Number(p.lastSeen)) ? Number(p.lastSeen) : null,
      online: typeof p.online === 'boolean' ? p.online : null,
      current: false,
    }))
    .filter((p) => p.kind === DEVICE_KIND.ENGINE);
  // 客户端设备清单（桌面/手机）：只展示、不切换；分组由消费面按 kind 做。
  const clients = (Array.isArray(st && st.clients) ? st.clients : [])
    .filter((c) => c && typeof c.deviceId === 'string' && c.deviceId)
    .map((c) => ({
      id: String(c.deviceId),
      name: String(c.deviceName || c.deviceId),
      platform: String(c.platform || ''),
      version: String(c.version || ''),
      kind: normalizeDeviceKind(c.kind),
      lastSeen: Number.isFinite(Number(c.lastSeen)) ? Number(c.lastSeen) : null,
      online: typeof c.online === 'boolean' ? c.online : null,
      current: false,
    }));
  if (activeId && hostEntry && activeId !== rawSelfId) {
    const idx = peers.findIndex((p) => p.id === activeId);
    if (idx >= 0) {
      const [picked] = peers.splice(idx, 1);
      const current = {
        ...picked,
        current: true,
        lastSeen: null,
        online: picked.online ?? (st.loggedIn === true ? true : null),
      };
      return { current, peers: [{ ...hostEntry, current: false }, ...peers], clients };
    }
  }
  return { current: hostEntry, peers, clients };
}

/**
 * 切换到目标设备（只允许**在线**对端；当前设备或离线/未知设备直接忽略）。
 * 三条副作用 = 本仓切换语义的全部：设备作用域换键（`deviceScope`，其订阅面负责
 * 按设备键重建）、WS 强制重连（`ws.forceReconnect`，不整页刷新）、状态拍刷新。
 * @param {string} deviceId
 * @param {((dev: SwitchableDevice) => void) | null} [onSwitch] 调用者自用的回调（可为空）
 */
export function switchToDevice(deviceId, onSwitch) {
  const targetId = String(deviceId || '').trim();
  if (!targetId) return;
  const { current, peers } = getDeviceList();
  if (current && current.id === targetId) return;
  const peer = peers.find((p) => p.id === targetId);
  if (!peer || peer.online !== true) return;
  // 段 1 ④：纯客户端（desktop-client / mobile-client）只展示，不出现在控制台切换目标里。
  if (peer.kind !== DEVICE_KIND.ENGINE) return;
  if (typeof onSwitch === 'function') onSwitch(peer);
  // 设备作用域重建的**唯一**总线 = `deviceScope.setActiveDeviceId`（内部按
  // `branding.setDeviceScopeId` 通知全部订阅面 + 派 `nf-device-switched`）⇒ 本函
  // 不另派自定义事件（`nf-device-switcher-select` 全仓零监听，2026-12-12 清除）。
  // `explicit:true`（2026-12-13 稳定性批）= 用户手选：此后引擎自报身份
  // （`/api/health`、`serverConfig.deviceId`）只作来源守卫，绝不再覆写本作用域。
  setActiveDeviceId(targetId, { explicit: true });
  void import('./ws.js').then((m) => {
    if (typeof m.forceReconnect === 'function') m.forceReconnect();
  }).catch(() => {});
  void fetchNeblinkStatus();
}
