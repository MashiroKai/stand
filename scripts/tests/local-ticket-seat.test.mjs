#!/usr/bin/env node
/**
 * 本机直连控制台的「握手前续期会话」腿 · localTicketSeat（作者 2026-12-14 20:15）。
 *
 * ── 事故 ────────────────────────────────────────────────────────────────────
 * 2026-12-14 18:55:15 页面 WS 握手被拒（stand.log：`WebSocket auth failed from
 * 127.0.0.1`，iPhone UA，origin=http://127.0.0.1:6138，那一发**没有 Cookie 头**），
 * 而同一页面的 REST 带 `Authorization: Bearer`（localStorage 里的本机 file token）
 * 照常可用 ⇒「消息能发、面板连不上、永远加载中」。浏览器无法给 `new WebSocket()`
 * 加 Authorization 头，WS 面只能走会话 cookie（gateway WsAuth 不许出现无鉴权的
 * WS），所以修法不是放宽握手，而是**握手前用同一份凭据把会话续上**。
 *
 * ── 本测钉的契约 ────────────────────────────────────────────────────────────
 *   1. 无 token ⇒ 不铸票（保持修前形态：票门/登录面），且绝不发裸请求；
 *   2. 有 token ⇒ 铸票请求打既有端点 `POST /api/auth/console-ticket`，凭据在
 *      Authorization 头里（Bearer），**URL 里零凭据**（日志面因此零凭据）；
 *   3. ticket 兑换 URL = 同源根路径 + `?ticket=`（既有兑换面 `/`），票值不重复、
 *      不夹带其它凭据；
 *   4. 空票 / 异形 location / 空 location ⇒ null（调用方落既有失败面，绝不瞎跳）；
 *   5. 红（旧规则）：旧行为在无 cookie 时直接落票门 —— 本测断言旧规则的「不做
 *      任何续期」被新规则取代，而不是断言它继续存在。
 *
 * Run: node --test scripts/tests/local-ticket-seat.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  MINT_URL,
  localTicketMintRequest,
  localTicketSeatUrl,
} from "../../src/main/resources/web/js/localTicketSeat.js";

const LOCAL_PAGE = "http://127.0.0.1:6138/";
const TOKEN = "file-token-T0K3N";

test("1. 无 token ⇒ 不铸票（保持修前形态，不发裸请求）", () => {
  assert.equal(localTicketMintRequest(""), null);
  assert.equal(localTicketMintRequest("   "), null);
  assert.equal(localTicketMintRequest(null), null);
  assert.equal(localTicketMintRequest(undefined), null);
  // 红：旧规则下这条腿不存在 ⇒ 页面必然落票门。新规则只在「有凭据」时才动手。
  assert.equal(localTicketMintRequest(42), null, "非字符串一律不铸票");
});

test("2. 有 token ⇒ 既有铸票端点 + Bearer 头，URL 零凭据", () => {
  const req = localTicketMintRequest(`  ${TOKEN}  `);
  assert.deepEqual(req, {
    url: MINT_URL,
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(MINT_URL, "/api/auth/console-ticket", "铸票端点必须是既有那条（BearerFileOnly）");
  assert.ok(!req.url.includes(TOKEN), "URL 里不得出现凭据");
  assert.ok(!JSON.stringify(req.url).includes("ticket="), "铸票 URL 不带 query");
});

test("3. 兑换 URL = 同源根路径 + ?ticket=（既有兑换面）", () => {
  const seat = localTicketSeatUrl("T1ck+t", LOCAL_PAGE);
  assert.ok(seat, "有票就必须给出兑换 URL");
  const u = new URL(seat);
  assert.equal(u.origin, "http://127.0.0.1:6138", "必须同源（cookie 要落在本 origin）");
  assert.equal(u.pathname, "/", "兑换面就是 /（ConsoleTicketRoutes）");
  assert.equal(u.searchParams.get("ticket"), "T1ck+t", "票值原样（URL 编码由 URL 对象负责）");
  assert.equal(u.searchParams.getAll("ticket").length, 1, "票值只出现一次");
  // 旧域回跳批的域闸在 ws.js 侧复用 consoleNavAllowed：这里只保证同源根路径，
  // 因此任何把异源写死进来的实现都会被这条断言抓住。
  assert.ok(!seat.includes("mystand.space"), "本地腿不得把票带去官网域");
});

test("4. 空票 / 异形 location ⇒ null（落既有失败面，不瞎跳）", () => {
  assert.equal(localTicketSeatUrl("", LOCAL_PAGE), null);
  assert.equal(localTicketSeatUrl("   ", LOCAL_PAGE), null);
  assert.equal(localTicketSeatUrl(null, LOCAL_PAGE), null);
  assert.equal(localTicketSeatUrl("T", ""), null);
  assert.equal(localTicketSeatUrl("T", "not a url"), null);
  assert.equal(localTicketSeatUrl("T", undefined), null);
  // 异形 location 绝不抛（叶子纪律：调用方据此静默回落到既有失败面）
  assert.doesNotThrow(() => localTicketSeatUrl("T", "::::"));
});

test("5. 卡窗页：兑换 URL 只给根路径，卡窗契约由既有 reseatTarget 补齐（不在这里夹带）", () => {
  const seat = localTicketSeatUrl("T2", "http://127.0.0.1:6138/?card-window=1&path=%2Fa.md&title=A");
  const u = new URL(seat);
  assert.equal(u.pathname, "/");
  assert.equal(u.searchParams.get("card-window"), null, "本模块不复制卡窗契约（单一出口在 reseatTarget）");
  assert.deepEqual([...u.searchParams.keys()], ["ticket"]);
});
