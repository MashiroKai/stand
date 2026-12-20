// clientHandshake.js — 客户端版本握手 + 超窗只读降级 / 升级提示（去主机化设计稿
// §6.1「兼容 + 提示升级」，作者 2026-12-05 17:36 裁定逐字「加版本握手，能提示升级」；
// 段 1 ①「协议版本与兼容窗口」）。
//
// 结构：判定面在 clientVersionGate.js（纯函数，node 单测）；本文件只做三件副作用事
// ——读本页被 serve 时注入的版本、发一次握手请求、把判定结果落成：
//   · 超窗（新引擎，窗口声明在场）⇒ 置顶升级入口 + 只读降级（clientReadOnly.js）；
//   · 老引擎（无窗口声明）⇒ 既有可关的顶栏通知（向上兼容，不降级只读）。
//
// 四条边界（对应验收③「协议红线」）：
//  1. **不硬拦**：握手失败/超时/载荷形状不对/老引擎没有该键 ⇒ 全部静默返回，
//     零 throw、零重试、零门禁。它不在任何业务链路上（boot 后独立腿）。
//  2. **不整页阻断**：超窗只禁用发送与执行类操作（查看照常）；老引擎提示落在现役
//     #notification-banner。
//  3. **升级即恢复**：升级后新页面握手回到窗口内（upgrade=false）⇒ 只读状态归零。
//  4. **版本号单一真源**：本文件一行版本串都不写，只读 `window.__NF_CLIENT_VERSION__`
//     ——该值由引擎在 serve index.html 时从 `VERSION` 注入（见
//     `StaticRoutes.clientVersionScriptTag`）。

import { addNotification } from './notificationBanner.js';
import { t } from './i18n.js';
import { DISMISSED_KEY, evaluateUpgradeHint } from './clientVersionGate.js';
import { applyClientReadOnly } from './clientReadOnly.js';
import { seedActiveDeviceId } from './deviceScope.js';

/** 与引擎 `ClientVersionHandshake.HeaderName` 同一字面量（协议面）。 */
const VERSION_HEADER = 'X-Nf-Client-Version';
const TIMEOUT_MS = 8000;

/** 本页被 serve 时注入的客户端包版本（老引擎不注入 ⇒ 空串）。 */
export function clientVersion() {
  const v = /** @type {any} */ (window).__NF_CLIENT_VERSION__;
  return typeof v === 'string' ? v.trim() : '';
}

function dismissedTier() {
  try {
    return localStorage.getItem(DISMISSED_KEY) || '';
  } catch (_) {
    return ''; // 隐私模式 / 被禁 ⇒ 无档位（提示会再出现一次，宁可多一次也不报错）
  }
}

function rememberTier(tier) {
  try {
    localStorage.setItem(DISMISSED_KEY, tier);
  } catch (_) {
    /* 存不进就算了：本次会话内 addNotification 的去重已足够，不因此报错 */
  }
}

/**
 * 发一次握手（`GET /api/health` + 版本头），拿到服务端读数后按判定面落位。
 * 缺本端版本（老引擎未注入）⇒ 不发请求（无版本可报，发了也只能静默）。
 * @returns {Promise<ReturnType<typeof evaluateUpgradeHint>|null>}
 */
export async function handshake() {
  const own = clientVersion();
  if (!own) return null;
  /** @type {any} */
  let payload = null;
  try {
    const res = await fetch('/api/health', {
      headers: { [VERSION_HEADER]: own },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      payload = await res.json();
      if (payload && typeof payload.deviceId === 'string' && payload.deviceId.trim()) {
        // 引擎自报身份 ≠ 用户手选的控制台作用域（2026-12-13 设备切换稳定性批）：
        // 移动端页面回前台/重连都会跑这条握手，修前它无条件 setActiveDeviceId，
        // 把切到对端的作用域按回原设备（报障「过一会儿自动弹回」）。改为播种：
        // 只有「本浏览器从未手选」才落地，手选后一律不动。
        seedActiveDeviceId(payload.deviceId);
      }
    }
  } catch (_) {
    return null; // 断网/超时/老引擎 404 ⇒ 静默（老服务端不认识该头也不报错）
  }
  const verdict = evaluateUpgradeHint(payload, own, dismissedTier());
  // 只读降级只认「新引擎 + 超窗」判定；其余（窗口内 / 老引擎 / 不可判定）原样还原。
  applyClientReadOnly(verdict.readOnly, verdict);
  if (verdict.show && verdict.legacy) {
    addNotification(
      'client',
      t('clientVersion.upgradeNotice', { client: verdict.reported || own, min: verdict.min }),
      { onDismiss: () => rememberTier(verdict.min) }
    );
  }
  return verdict;
}

/**
 * boot 腿：卡片窗/嵌入式 frame 不跑（内容卡面没有顶栏通知位，跑了也无处显示）。
 * 全部失败静默——这条腿永远不许把 boot 拽红。
 */
export function initClientVersionHandshake() {
  try {
    const doc = document.documentElement;
    if (doc && (doc.dataset.nfEmbedded === '1' || doc.classList.contains('card-window-boot'))) return;
  } catch (_) {
    /* 无 DOM 的测试环境：照常尝试（handshake 自身已静默） */
  }
  handshake().catch(() => {});
}
