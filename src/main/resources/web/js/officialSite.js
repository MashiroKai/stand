// officialSite.js — 官网跳转单点（登录架构落地批 A，2026-12-02；手机登录入口批
// 2026-12-21 增登录页出口）。
//
// 作者架构口径：控制台零登录/退出 UI、入口只有官网；检测到未登录一律跳官网
// （未登录即 bug，控制台不提供任何登录/注册面）。本模块是「跳官网」的**唯一**
// 实现，两类落地标：
//   · `jumpOfficialProfile` / `exitToOfficialProfile` — 官网个人主页：用户显式
//     入口（活动栏账号菜单）与 neblink.js 的身份面未登录读数沿用。
//   · `jumpOfficialLogin` / `exitToOfficialLogin` — 官网登录页
//     （`/login?next=%2Fportal`，手机登录入口批 2026-12-21 作者令）：控制台
//     **未入座**的自动出口（ws.js showTicketEntry / sessionGate C4）——进入即
//     登录页，登录后官网经 /portal 自动铸票回控制台，链路零手填引擎地址。
//   · `officialProfileAllowed(data)` — 隔离闸读数判据（两类落地标共用）。只认
//     **显式** `false` 的 `enrollIsolated`（网关 `/api/neblink/status` 加法字段，
//     登录架构批 C 侧）：旧网关 / 测试桩 / 隔离实例缺该键或为 true ⇒ 不跳 ——
//     版本偏斜安全，e2e 与隔离开发实例不误跳产线域。
//
// 测试缝：`_officialSiteTestHooks` 供 Playwright / 单测注入 `assign` 与 `fetchImpl`；
// 生产零注入 = 真 `window.location` / 真 `fetch`。
import { getProfileUrl, getWebsiteLoginUrl } from './brand.js';

/** 单飞冷却：跳转后短时间内不重复 assign（多路并发触发同一未登录读数时只走一次）。 */
const JUMP_COOLDOWN_MS = 4000;

let lastJumpAt = 0;

/** 隔离闸判据：仅显式 `false`（缺键 = 旧形状 = 不跳）。 */
export function officialProfileAllowed(data) {
  return !!data && data.enrollIsolated === false;
}

export const _officialSiteTestHooks = {
  /** @type {null | ((url: string) => void)} */
  assign: null,
  /** @type {null | ((url: string) => Promise<Response>)} */
  fetchImpl: null,
};

/**
 * 未登录 → 官网个人主页（同窗导航）。判据不过 / 冷却中 ⇒ `false`（调用方自行兜底）。
 *
 * `opts.explicit === true` = **用户主动点了「官网个人主页」**（活动栏账号菜单）：
 * 跳过隔离闸判据（隔离实例的浏览器也不该被自动弹走，但用户自己点就要去），
 * 单飞冷却照旧。自动腿（`neblink.js` 未登录读数、`exitToOfficialProfile`）一律
 * 不传 —— 自动腿只在**数据根非隔离**时跳（`enrollIsolated === false`）。
 * @param {{enrollIsolated?: boolean}} data `/api/neblink/status` 读数
 * @param {{explicit?: boolean}} [opts]
 * @returns {boolean} 是否发起了跳转
 */
/** 单飞 + 隔离闸之后共用的 assign 腿（落地标 URL 与日志行由调用方给定）。 */
function assignOfficial(url, logLine) {
  const now = Date.now();
  if (now - lastJumpAt < JUMP_COOLDOWN_MS) return false;
  lastJumpAt = now;
  const assign = _officialSiteTestHooks.assign || ((url) => window.location.assign(url));
  try { console.info(logLine); } catch (_) { /* 不可观测面绝不反噬跳转 */ }
  assign(url);
  return true;
}

export function jumpOfficialProfile(data, opts) {
  const explicit = !!(opts && opts.explicit === true);
  if (!explicit && !officialProfileAllowed(data)) return false;
  return assignOfficial(getProfileUrl(), '[official-site] 未登录读数 ⇒ 跳官网个人主页（控制台零登录 UI，入口只有官网）');
}

/**
 * 手机登录入口批（作者 2026-12-21 23:09 令）：未入座/重座失败的**自动**出口 =
 * 官网登录页（`/login?next=%2Fportal`）。登录页即作者截图那页（官网 Logto 面，
 * 控制台自身零登录 UI 的架构裁定不变——本函只是把自动跳转的**落地标**从个人
 * 主页改成登录页）；登录成功后官网按 `next=%2Fportal` 落 /portal（控制台进入
 * 路由）：自动为账号已绑定设备铸一次性 console-ticket 并导航 consoleUrl ⇒
 * 控制台。整条链路（进站 → 登录 → 控制台）零手填引擎地址。隔离闸与跳转单飞
 * 同 `jumpOfficialProfile`（`enrollIsolated === false` 才跳；隔离实例/旧网关
 * 形状/冷却中 ⇒ false，调用方落既有可见面）。
 * @param {{enrollIsolated?: boolean}} data `/api/neblink/status` 读数
 * @returns {boolean} 是否发起了跳转
 */
export function jumpOfficialLogin(data) {
  if (!officialProfileAllowed(data)) return false;
  return assignOfficial(getWebsiteLoginUrl(), '[official-site] 未入座读数 ⇒ 跳官网登录页（登录后经 /portal 铸票回控制台；手机登录入口批 2026-12-21）');
}

/**
 * 重座失败出口（sessionGate C4）：本函仅在 401/403 鉴权被拒且静默重座失败后
 * 调用，说明当前浏览器标签页的 `nebflow_session` 已失效/缺失；`/api/neblink/status`
 * 的 `loggedIn` 只代表宿主守护进程持有的设备凭证，不代表浏览器持有效会话 cookie。
 * 因此只要隔离闸允许（`enrollIsolated === false`）即跳官网个人主页重铸一次性票据；
 * status 不可达 / 隔离实例 ⇒ `false`（留在控制台，横幅照旧）。
 * @returns {Promise<boolean>} 是否发起了跳转
 */
export async function exitToOfficialProfile() {
  const doGet = _officialSiteTestHooks.fetchImpl || ((url) => fetch(url));
  try {
    const resp = await doGet('/api/neblink/status');
    if (!resp.ok) return false;
    const data = await resp.json();
    return jumpOfficialProfile(data);
  } catch (e) {
    return false;
  }
}

/**
 * 未入座出口（ws.js `showTicketEntry` + sessionGate C4，手机登录入口批
 * 2026-12-21）：同 `exitToOfficialProfile` 的取数与判据（`/api/neblink/status`
 * + 隔离闸 + 跳转单飞），落地标 = 官网登录页（`jumpOfficialLogin`）。
 * @returns {Promise<boolean>} 是否发起了跳转
 */
export async function exitToOfficialLogin() {
  const doGet = _officialSiteTestHooks.fetchImpl || ((url) => fetch(url));
  try {
    const resp = await doGet('/api/neblink/status');
    if (!resp.ok) return false;
    const data = await resp.json();
    return jumpOfficialLogin(data);
  } catch (e) {
    return false;
  }
}
