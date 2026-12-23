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
import { getPortalUrl } from './brand.js';
// ws.js 单点判据（isLocalConsoleOrigin）：本机/本地直连源判别。ws.js 的传递闭包
// 不含本模块（deviceSwitch 只被 activityBar / navController 消费）⇒ 无环。
import { isLocalConsoleOrigin } from './ws.js';

/** @typedef {{id: string, name: string, platform: string, version: string, kind: string,
 *   lastSeen: number|null, online: boolean|null, current: boolean}} SwitchableDevice */

/** 测试缝（officialSite.js 同款）：生产零注入 = 真 `window.location`。 */
export const _deviceSwitchTestHooks = {
  /** @type {null | ((url: string) => void)} */
  assign: null,
};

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
 * 本地直连源的对端切换**门户交接**（桌面壳切换控制台修复批，2026-12-23）。
 *
 * 根因（作者 2026-12-23 17:58 飞书报障「Mac 桌面端切换控制台一直切换不到其他设备」，
 * Mac daemon.out 实锤）：桌面壳把控制台开在本引擎自伺服面
 * （`http://127.0.0.1:<port>?<ticket>`），就地切对端只会让 WS 带着作用域
 * `?device=<peer>` 重连**本引擎**——引擎不是中继，无法按作用域路由到目标设备
 * （引擎侧只 WARN 一条 `[device-scope] ws upgrade scope=… 未由本机身份满足`，
 * WebSocketRoutes.logDeviceScopeUpgrade），旧设备帧又被前端来源守卫
 * （`deviceScope.evaluateConfigFrameSource` / `admitInboundFrame`，2026-12-13 批）
 * 永久拒绝 ⇒ 控制台永远停在加载态。作用域路由只存在于**中继伺服的控制台面**
 * （link.mystand.space 的 `/ws?device=`）。
 *
 * 修法 = 复用作者 2026-12-22 登录先行链的门户控制台入口：导航到
 * `<portalUrl>?device=<peerId>`（portal 自动为该设备铸一次性 console-ticket 并
 * 导航到其控制台；门户/中继面按作用域路由，就地切换在其上照常工作）。切回本机
 * 时中继面上的就地切换 + 近路探测（ws.js attemptLoopbackNearPath）会自动跳回
 * 本地直连面——本地快速通道（文件零隧道）不回退。
 *
 * 闸 = `isLocalConsoleOrigin()`（ws.js 单点判据：`http:` 源或环回主机）∧
 * 目标 ≠ 本引擎自身 deviceId（就地切回**本机**是恢复路径，不走交接）。桌面壳
 * （127.0.0.1）、手机壳本地原点（capacitor://localhost）、LAN 直连外的环回面
 * 一并覆盖；中继面（https 域名源）不受影响，零回归。
 *
 * @param {SwitchableDevice} peer 目标设备读数（已过滤：在线引擎设备）
 * @returns {boolean} 是否发起了门户交接（true = 调用方不得再做就地切换）
 */
function handoffPeerToPortal(peer) {
  const portal = getPortalUrl();
  if (!portal) return false;
  let url = portal;
  try {
    const parsed = new URL(portal);
    parsed.searchParams.set('device', peer.id);
    url = parsed.toString();
  } catch {
    return false;
  }
  const assign = _deviceSwitchTestHooks.assign || ((u) => window.location.assign(u));
  try {
    console.info(
      `[device-switch] 本地直连源无法按作用域路由到对端（WS 只回本引擎，中继未按 ` +
        `?device= 路由）⇒ 交给门户控制台入口：${url}`
    );
  } catch { /* 不可观测面绝不反噬交接 */ }
  assign(url);
  return true;
}

/**
 * 切换到目标设备（只允许**在线**对端；当前设备或离线/未知设备直接忽略）。
 * 三条副作用 = 本仓切换语义的全部：设备作用域换键（`deviceScope`，其订阅面负责
 * 按设备键重建）、WS 强制重连（`ws.forceReconnect`，不整页刷新）、状态拍刷新。
 * 本地直连源（桌面壳 / 手机壳环回原点）上切**对端**例外：不发就地切换，改走
 * 门户交接（[[handoffPeerToPortal]]；就地切换在引擎自伺服面上结构性不可达）。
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
  // 本地直连源的对端切换 = 门户交接（根因与链路见 handoffPeerToPortal 注释）。
  // 本机目标（引擎自身 deviceId）不受此闸：就地切回本机面是恢复路径。
  const st = getNeblinkState();
  const selfId = st && st.device && typeof st.device.deviceId === 'string' ? st.device.deviceId.trim() : '';
  if (targetId !== selfId && isLocalConsoleOrigin() && handoffPeerToPortal(peer)) {
    if (typeof onSwitch === 'function') onSwitch(peer);
    return;
  }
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
