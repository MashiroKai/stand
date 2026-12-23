import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import shellCore from "../www/assets/shell-core.js";

const { OFFICIAL_ORIGIN, OFFICIAL_ENTRY_URL, OFFICIAL_LOGIN_URL, OFFICIAL_SETTINGS_URL } = shellCore;

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFile(path.join(here, p), "utf8");

// ---- official entry points（台账 #5872：登录面/控制台面 = 官网页面本身） ----

test("official entry points are https on the official origin", () => {
  assert.equal(OFFICIAL_ORIGIN, "https://mystand.space");
  assert.equal(OFFICIAL_ENTRY_URL, "https://mystand.space/portal");
  assert.equal(OFFICIAL_LOGIN_URL, "https://mystand.space/login");
  assert.equal(OFFICIAL_SETTINGS_URL, "https://mystand.space/settings");
});

// ---- splash 合同：落地即前往官网 /portal 智能路由，壳内零自造界面 ----

test("splash auto-navigates to the official /portal smart router", async () => {
  const html = await read("../www/index.html");
  const js = await read("../www/assets/shell.js");
  // 入口 = 官网 /portal（stand web proxy.ts portalGate）：未登录 302 → /login?next=
  // （登录面 = 官网登录页）；已登录 302 → /settings#devices（控制台面 = 官网我的设备页）。
  assert.match(js, /OFFICIAL_ENTRY_URL/);
  assert.match(html, /assets\/shell-core\.js/);
  assert.match(html, /assets\/shell\.js/);
});

test("splash uses location.replace so back never returns to it", async () => {
  const js = await read("../www/assets/shell.js");
  assert.match(js, /location\.replace/);
  assert.doesNotMatch(js, /location\.href\s*=/);
});

test("no self-made login face or hardcore connect panel remains", async () => {
  const html = await read("../www/index.html");
  const js = await read("../www/assets/shell.js");
  const css = await read("../www/assets/shell.css");
  // #5862 自造 .nfc 登录卡（作者 2026-12-22 17:19 否）与其按钮/链接全部退役
  assert.doesNotMatch(html, /nfc|btn-login|link-home/);
  // 13:13 令已收进高级项的「服务器选择」硬核连接面随 splash 化一并退役
  assert.doesNotMatch(html, /服务器选择|btn-probe/);
  assert.doesNotMatch(js, /probe|checkUpdate|normalizeServerUrl/);
  assert.doesNotMatch(css, /nfc|g2-pill|adv-panel/);
});
