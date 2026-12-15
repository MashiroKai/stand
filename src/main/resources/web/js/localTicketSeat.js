// localTicketSeat.js — 本机直连控制台的「握手前续期会话」腿（作者 2026-12-14 20:15）
//
// 缺陷（今天 24 条 `WebSocket auth failed` 的主要形态，2026-12-14 18:55:15 样本）：
//   页面开在 http://127.0.0.1:6138（环回直连腿），REST 带 `Authorization: Bearer`
//  （localStorage 里的本机 file token）**照常可用**，但 /ws 握手被拒 —— 拒的那一发
//  压根没带 cookie（WsHandshakeDiagnostics 摘要里没有 Cookie 头）。成因是浏览器
//  的硬约束：`new WebSocket()` 无法携带 Authorization 头，WS 面只能靠会话 cookie
//  （gateway WsAuth 的铁律：不许出现无鉴权的 WS）。于是「消息能发、面板连不上、
//  永远加载中」。
//
// 修法（作者给的第二个方向「在握手前续期会话」，全程用**既有**机制，零新鉴权轨）：
//   1. 页面已持有本机 file token（REST 用的就是它）⇒ 用同一个 Bearer 调既有的
//      break-glass 铸票面 `POST /api/auth/console-ticket`（AuthAdminRoutes，
//      Rails.BearerFileOnly：只认 file token，会话/PAT 都不认）；
//   2. 拿回的是一次性 console ticket（120s，origin=local-ticket）；
//   3. 导向既有的兑换面 `GET /?ticket=…`（ConsoleTicketRoutes）⇒ 303 + HttpOnly
//      会话 cookie 落在本 origin；
//   4. 页面重进，WS 握手这次带着 cookie ⇒ 入座。
//
// 安全性**不弱于**现状（逐条对得上）：
//   · 铸票面只认 file token —— 与 REST 已经在用的同一份凭据，没有放宽任何一轨；
//   · ticket 一次性 + 120s，兑换即销毁（criterion 3 不变）；
//   · 会话 origin = local-ticket ⇒ GatewayAuth.localTicketOnLeg 的环回腿绑定照旧
//     （cookie 被搬去隧道/LAN/公网腿一律拒绝）；
//   · 没有 cookie ⇒ WS 握手仍旧拒绝（本模块只负责「去拿一张合法的 cookie」，
//     绝不绕过握手判据）；
//   · token 只进 Authorization 头，绝不进 URL/query（日志面因此零凭据）。
//
// 模块纪律：叶子（零 import，纯函数，不碰 DOM/网络），供 ws.js 消费、
// `tests/local-ticket-seat.test.mjs` 直接跑（node --test）。

/** 既有铸票端点（AuthAdminRoutes：`POST /api/auth/console-ticket`，BearerFileOnly）。 */
export const MINT_URL = '/api/auth/console-ticket';

/**
 * 铸票请求的形状（ws.js 侧直接把它喂给 `fetch(mint.url, { method: mint.method,
 * credentials, headers: mint.headers })`）：
 *   - `url`     `MINT_URL` 同源相对路径，凭据绝不进 URL；
 *   - `method`  恒为 `'POST'`（铸票是写操作，不接受 GET）；
 *   - `headers` `Authorization: Bearer <本机 file token>`，唯一凭据载体。
 *
 * @typedef {object} LocalTicketMintRequest
 * @property {string} url 铸票端点（同源相对路径）
 * @property {'POST'} method 恒为 POST
 * @property {Record<string, string>} headers 只含 Authorization 头
 */

/**
 * 铸票请求的判决（纯函数）。
 *
 * @param {unknown} token localStorage 里的本机 file token（非字符串/空白 ⇒ null）
 * @returns {LocalTicketMintRequest|null}
 */
export function localTicketMintRequest(token) {
  const t = typeof token === 'string' ? token.trim() : '';
  if (!t) return null; // 没凭据：保持修前形态（票门/登录面），绝不发裸请求
  return { url: MINT_URL, method: 'POST', headers: { Authorization: `Bearer ${t}` } };
}

/**
 * 兑换 URL（纯函数）：`<同源 origin>/?ticket=<票>`。
 *
 * 只回同源根路径 —— 其余 query（卡窗契约等）由 ws.js 既有的 reseatTarget 补齐，
 * 票值因此不会在 URL 里出现第二次。
 *
 * @param {unknown} ticket 铸票应答里的 ticket（非字符串/空白 ⇒ null）
 * @param {unknown} locationHref 当前页 location.href（非字符串/不可解析 ⇒ null）
 * @returns {string|null} 兑换 URL；输入不可用 ⇒ null（调用方落既有失败面）
 */
export function localTicketSeatUrl(ticket, locationHref) {
  const t = typeof ticket === 'string' ? ticket.trim() : '';
  if (!t) return null;
  let base;
  try {
    base = new URL(typeof locationHref === 'string' ? locationHref : '');
  } catch (_) {
    return null; // 异形 location：零副作用
  }
  let seat;
  try {
    seat = new URL('/', base.origin);
  } catch (_) {
    return null;
  }
  seat.searchParams.set('ticket', t);
  return seat.href;
}
