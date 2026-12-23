// botAvatar.js — **Bot 头像唯一解析器**（2026-12-19 作者令：宠物头像 → 动态头像，所有展示面统一）。
//
// 全站任何展示 Bot 头像的地方都必须调用 `resolveBotAvatar(bot, opts)`；禁止各自取
// `bot.avatarUrl` / 自建 `<img>` / 自画像素 SVG（`scripts/check-bot-avatar-source.mjs` 静态拦截）。
//
// 优先级（沿用产品现有行为，pet 优先于上传图）：
//   1. 动态头像（`bot.pet` 合法 + 资源可取）：
//      · 场景允许动画（`mode:'animated'`，或 `mode:'auto'` 且 size ≥ 24 且未 reduce-motion）
//        → 动态精灵表 `/api/bots/<id>/pet/sheet.png?v=<updatedAt>`（九态实时切换）；
//      · 静态场景（`mode:'static'`，或 `auto` 的小尺寸/降动效）→ 静态形象
//        `/api/bots/<id>/pet/static.png?v=<updatedAt>`；旧 Bot 只有精灵表时回落取精灵表
//        idle 首帧（同一 `?v=` 版本，静态不播）。
//   2. 没有动态头像 → 上传头像 `bot.avatarUrl`（`/api/bots/...` 补 `?v=<updatedAt>` + 设备路由）。
//   3. 都没有 → Bot 身份标识（像素 SVG `renderBotAvatarSvg(bot.avatar)`）；**不回落首字母**。
//
// 返回形状：同步返回可直接塞进 DOM 的 `HTMLElement`（首帧不等待网络：立即可见上传图或
// 身份标识），解析到动态/静态形象后**就地替换**该节点（`replaceWith`）；任何一步失败
// （无 pet / 网络错误 / 资源 404 / 节点已脱离文档）都保持原节点不动，绝不破图、不空白。
//
// 版本与缓存：`updatedAt` 是唯一版本键。`fetchBotPet(id, {version})` 按版本自愈（#5424
// 修复：null 答案同样带版本，Bot 写回形象后版本变 ⇒ 强制重取）；所有资源 URL 带
// `?v=<updatedAt>`，Bot 更新后静态形象与动态形象一起换版、旧 URL 缓存自然失效。
//
// 状态源（动态面实时动作）：复用既有会话状态单源 `sessionStatusSnapshot()`，经
// `composerCapsules.petStateKeyForSession` 注入 `opts.getStateKey`；`syncPetAvatars()`
// 由既有状态事件 / WS 帧驱动，不另造状态机。

import {
  fetchBotPet,
  petSheetUrl,
  petStaticUrl,
  petSheetImageShared,
  probePetStaticShared,
  resolvePetAction,
} from './petAssets.js';
import { renderBotAvatarSvg } from './botAvatarMark.js';
import { appendDeviceRouteQuery } from './deviceScope.js';

/** @typedef {import('./petAssets.js').BotPetConfig} BotPetConfig */
/** @typedef {import('./petAssets.js').PetAction} PetAction */
/** @typedef {'auto'|'static'|'animated'} BotAvatarMode */

/**
 * @typedef {Object} BotAvatarOptions
 * @property {BotAvatarMode} [mode='auto']   auto = 场景允许动画时动态，否则静态
 * @property {number} [size=36]             头像槽位边长（px）
 * @property {number} [tierSize]            分档输入（#5512）= 挂载槽位外径；缺省用 size 回落
 * @property {() => string} [getStateKey]   动态面九态键来源（缺省恒 'idle'）
 * @property {string} [surface]             展示面标识（写入 data-bot-avatar-surface，供盘点/门禁）
 * @property {(node: HTMLElement) => void} [onSettled] 异步升级落定后回调一次（入参 = 最终在位
 *                                          节点；成功/失败都调）。资料卡头像环等需要「按
 *                                          最终节点补样式」的面用它，天然不与就地替换竞态
 *                                          （2026-12-21 报障修复：取代旧的「静态腿保留
 *                                          上传图」img-兜底旗标）。
 * @property {string} [alt]                 图片 alt（缺省取 bot.name）
 */

/** `auto` 模式允许动画的最小槽位边长：行内小头像（@提及/胶囊 16px）用静态形象。 */
export const AUTO_ANIMATE_MIN_SIZE = 24;

/** 会话内消息行头像档（群入站行 / 群作者槽；2026-12-21 尺寸统一批）。
 *  CSS 槽单点 = friends.css `.fm-msg-avatar` 的 `--bot-avatar-msg`，两侧同值互为镜像，
 *  改档必须两边一起改（design-system.css 令牌族注释同律）。 */
export const AVATAR_SIZE_MESSAGE_ROW = 28;

/** 行内 Bot 头像档（@ 提及芯片 / 代发 footer 胶囊 / 输入 chips / @ 补全下拉；
 *  2026-12-21 报障统一批：原 14/16/18/20 四档收敛为一档，bot/friend/group/device
 *  四类同档 —— 混排行内不允许按 kind 分叉）。
 *  CSS 侧单点 = chat.css `.bot-mention-avatar-*` 的 `--bot-avatar-pill`。**SVG 腿
 *  （身份标识）不吃 JS inline 尺寸（只有 width 属性，CSS 类钳宽会赢）**，故 CSS 值
 *  必须与本档同值，否则同一面里「有上传图/静态形象的 bot」与「只有身份标识的 bot」
 *  头像大小不一（报障「历史里好几种头像大小」的机械根源之一）。 */
export const AVATAR_SIZE_INLINE = 16;

/** @type {MediaQueryList} */
const REDUCED = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : /** @type {any} */ ({ matches: false });

/* ── 动态角色动画调度（全页面单 rAF；静态形象不入表） ───────────────────── */

/**
 * @typedef {Object} PetAvatarAnim
 * @property {HTMLElement} el
 * @property {BotPetConfig} pet
 * @property {PetAction} action
 * @property {string} stateKey
 * @property {() => string} getStateKey
 * @property {number} idx
 * @property {number} acc
 * @property {boolean} hold
 * @property {number} fw
 * @property {number} fh
 */

/** @type {Set<PetAvatarAnim>} */
const active = new Set();
let raf = 0;
let lastTs = 0;

/** @param {PetAvatarAnim} e */
function paint(e) {
  e.el.style.backgroundPosition = `${-e.idx * e.fw}px ${-e.action.row * e.fh}px`;
}

/** @param {PetAvatarAnim} e @returns {boolean} */
function canAdvance(e) {
  return !!e.action && e.action.count > 1 && !e.hold && !!e.el && e.el.isConnected;
}

function prune() {
  for (const e of active) {
    if (!e.el || !e.el.isConnected) active.delete(e);
  }
}

function ensureLoop() {
  if (raf || REDUCED.matches) return;
  prune();
  let any = false;
  for (const e of active) {
    if (canAdvance(e)) { any = true; break; }
  }
  if (!any) return;
  lastTs = 0;
  raf = requestAnimationFrame(step);
}

/** @param {PetAvatarAnim} e @param {number} dt */
function advance(e, dt) {
  const a = e.action;
  if (!a || a.count <= 1 || e.hold) return;
  e.acc += dt;
  let changed = false;
  let guard = 0;
  while (e.acc >= a.frameMs && guard++ < 8) {
    e.acc -= a.frameMs;
    if (e.idx + 1 < a.count) {
      e.idx += 1;
      changed = true;
    } else if (a.once) {
      const idle = resolvePetAction(e.pet, 'idle');
      if (idle && idle.name !== a.name) {
        e.action = idle;
        e.idx = 0;
        e.acc = 0;
        paint(e);
        return;
      }
      e.hold = true;
      e.acc = 0;
      break;
    } else {
      e.idx = 0;
      changed = true;
    }
  }
  if (changed) paint(e);
}

/** @param {number} ts */
function step(ts) {
  raf = 0;
  if (REDUCED.matches) {
    lastTs = 0;
    return;
  }
  const dt = lastTs ? Math.min(ts - lastTs, 250) : 16;
  lastTs = ts;
  let again = false;
  for (const e of [...active]) {
    if (!e.el || !e.el.isConnected) {
      active.delete(e);
      continue;
    }
    advance(e, dt);
    if (canAdvance(e)) again = true;
  }
  if (again) raf = requestAnimationFrame(step);
  else lastTs = 0;
}

/** @param {(() => string) | undefined} getStateKey @returns {string} */
function safeKey(getStateKey) {
  try {
    const k = typeof getStateKey === 'function' ? getStateKey() : '';
    return k ? String(k) : 'idle';
  } catch {
    return 'idle';
  }
}

/** @param {PetAvatarAnim} e */
function syncEntry(e) {
  const key = safeKey(e.getStateKey);
  if (key === e.stateKey) return;
  e.stateKey = key;
  const action = resolvePetAction(e.pet, key);
  if (!action) return;
  if (e.action && e.action.name === action.name && !e.hold) return;
  e.action = action;
  e.idx = 0;
  e.acc = 0;
  e.hold = false;
  paint(e);
  ensureLoop();
}

/** 重新对位全部在文档里的动态头像（既有状态事件 / WS 帧驱动；reduce-motion ⇒ no-op）。 */
export function syncPetAvatars() {
  if (REDUCED.matches) return;
  prune();
  for (const e of [...active]) syncEntry(e);
}

let reducedBound = false;
function bindReducedMotion() {
  if (reducedBound) return;
  reducedBound = true;
  if (!REDUCED || typeof REDUCED.addEventListener !== 'function') return;
  REDUCED.addEventListener('change', () => {
    if (REDUCED.matches) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      lastTs = 0;
      for (const e of active) {
        const idle = resolvePetAction(e.pet, 'idle');
        if (!idle) continue;
        e.action = idle;
        e.idx = 0;
        e.acc = 0;
        e.hold = true;
        paint(e);
      }
    } else {
      for (const e of active) e.stateKey = '';
      syncPetAvatars();
      ensureLoop();
    }
  });
}

/* ── 节点构造 ──────────────────────────────────────────────────────────── */

/** @param {any} bot */
function botIdOf(bot) {
  if (!bot || typeof bot !== 'object') return '';
  const raw = bot.id != null ? bot.id : bot.botId;
  return (typeof raw === 'string' || typeof raw === 'number') ? String(raw).trim() : '';
}

/** 上传头像 URL（带版本 + 设备路由）。 @param {any} bot @returns {string} */
function uploadedAvatarUrl(bot) {
  const raw = bot && typeof bot.avatarUrl === 'string' ? bot.avatarUrl.trim() : '';
  if (!raw) return '';
  let src = raw;
  const ver = bot && bot.updatedAt ? String(bot.updatedAt) : '';
  if (ver && src.startsWith('/api/bots/') && !src.includes('v=')) {
    src += (src.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(ver);
  }
  if (src.startsWith('/api/')) src = appendDeviceRouteQuery(src);
  return src;
}

/* ── 上传像素 PNG 的内容归一（2026-12-23 作者报障 IMG_2887「像素头像一大一小」②）──
 * 根因：botMode 像素导出 PNG 自带透明边距（网格 bake 边距 + 画布内留白），实测默认鸭
 * 256×256 内容 bbox 仅 112×112（≈43.75% 圆径），`object-fit: cover` 原样显示 ⇒ 与身份
 * 标识 SVG（定边距 7/11 ≈ 63.6%）同列表一大一小。
 * 修法：解码后 canvas 量 alpha bbox —— **有真实透明边距**（像素导出形态）就 1:1 裁剪到
 * 「bbox ± max 边/14」（与 botAvatarMark.js 的 SVG 内容 viewBox 同一目标占比 ≈7/8，像素
 * 不重采样、不发糊）；**不透明照片**（无 alpha）与**满幅内容**（≥97%）零改动（cover 契约
 * 不变）。结果按源 URL 会话内缓存（一次量测，跨重渲/跨面复用）；任何一步失败都回 null
 * = 原图原样，绝不破图。 */
/** 归一结果缓存：源 URL -> dataURL（null = 不适用/失败，保持原图）。 @type {Map<string, Promise<string|null>>} */
const normalizedUploads = new Map();
/** 缓存上限（FIFO；头像 URL 数远小于此，正常永不触发）。 */
const NORMALIZED_UPLOAD_CAP = 256;
/** 量测/裁剪只处理像素导出量级（botMode 导出 = 256px）；大图按照片对待零改动。 */
const UPLOAD_NORM_MAX_EDGE = 512;

/**
 * 源上传图的内容归一形态（异步；null = 保持原图）。
 * @param {string} src 上传图 URL（/api/… 或 data:）
 * @returns {Promise<string|null>}
 */
function uploadedPixelNormalized(src) {
  const key = String(src || '');
  if (!key || /^(?:blob|mailto|tel):/i.test(key)) return Promise.resolve(null);
  const hit = normalizedUploads.get(key);
  if (hit) return hit;
  const job = new Promise((resolve) => {
    const probe = new Image();
    const fail = () => resolve(null);
    const timer = setTimeout(fail, 8000); // 与载入看门狗同上限：停滞不解归一
    probe.onload = () => {
      clearTimeout(timer);
      try {
        const w = probe.naturalWidth;
        const h = probe.naturalHeight;
        if (!w || !h || w > UPLOAD_NORM_MAX_EDGE || h > UPLOAD_NORM_MAX_EDGE) { resolve(null); return; }
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (!g) { resolve(null); return; }
        g.drawImage(probe, 0, 0);
        const d = g.getImageData(0, 0, w, h).data; // 跨域图此处抛错 ⇒ null = 原样
        let x0 = w, y0 = h, x1 = -1, y1 = -1, transparent = false;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const a = d[(y * w + x) * 4 + 3];
            if (a < 8) transparent = true;
            else {
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              if (y > y1) y1 = y;
            }
          }
        }
        if (!transparent || x1 < 0) { resolve(null); return; } // 照片（无 alpha）：零改动
        const bw = x1 - x0 + 1;
        const bh = y1 - y0 + 1;
        if (Math.max(bw, bh) >= Math.min(w, h) * 0.97) { resolve(null); return; } // 满幅内容：零改动
        // 相对边距 = max(内容宽,高)/14 每侧 ⇒ 裁后内容占比 7/8，与 SVG 身份标识同值。
        const pad = Math.floor(Math.max(bw, bh) / 14);
        const sx = Math.max(0, x0 - pad);
        const sy = Math.max(0, y0 - pad);
        const sw = Math.min(w, x1 + 1 + pad) - sx;
        const sh = Math.min(h, y1 + 1 + pad) - sy;
        if (sw <= 0 || sh <= 0) { resolve(null); return; }
        const out = document.createElement('canvas');
        out.width = sw;
        out.height = sh;
        const og = out.getContext('2d');
        if (!og) { resolve(null); return; }
        og.imageSmoothingEnabled = false; // 1:1 裁剪不重采样，像素风保 crisp
        og.drawImage(probe, sx, sy, sw, sh, 0, 0, sw, sh);
        resolve(out.toDataURL('image/png'));
      } catch {
        resolve(null); // 受限/异常 ⇒ 原图原样，绝不破图
      }
    };
    probe.onerror = () => { clearTimeout(timer); resolve(null); };
    probe.src = key;
  });
  normalizedUploads.set(key, job);
  if (normalizedUploads.size > NORMALIZED_UPLOAD_CAP) {
    const first = normalizedUploads.keys().next();
    if (!first.done) normalizedUploads.delete(first.value);
  }
  return job;
}

/**
 * 上传图头像节点（手机面板头像一致性批 2026-12-22 重写自愈语义）。
 *
 * 背景（作者报障 2026-12-22 22:13「后台智能体头像一半有一半无」）：换包重启 / 网络抖动
 * 窗口内发起的头像请求会一次性失败；旧实现 error once ⇒ 就地永久回落像素身份标识——
 * 行集稳定期无重渲、bot 数据无变化也无 BOT_CACHE_UPDATED ⇒ 失败行永久停在回落态，
 * 与后渲染成功的行**同列表两副面孔**。
 *
 * 语义（零视觉回归）：
 *   · 失败**或停滞**（看门狗 8s 内无 load/error）立即回落身份标识（不破图——停滞
 *     腿为 2026-12-23 作者报障新增：relay bulk stall 下 <img> 无 error 事件，旧实现
 *     第一帧永久 pending = 恒空白）；
 *   · 回落同时安排**有界退避重试**：2s（原 URL，命中缓存可即愈）→ 6s（cache-bust）
 *     → 15s（cache-bust），三拍封顶；img 在**脱管**态加载，成功才回插（回落期间
 *     槽位恒有身份标识，不再出现 pending 二次白圈）；
 *   · 重试成功（load）= img 留在 DOM，不再回落；再失败 = 再回落并进入下一拍；
 *   · 节点/占位已脱离 DOM（行重渲 patch 摘除、面板关闭）⇒ 重试链放弃——重建节点
 *     自带全新重试链，无定时器泄漏；三拍耗尽维持回落态，等下一次全量重挂自愈。
 * @param {any} bot @param {number} size @param {string} [alt] @param {(n: HTMLElement) => void} [onFallback] @returns {HTMLElement}
 */
function buildUploadedAvatarEl(bot, size, alt, onFallback) {
  const base = uploadedAvatarUrl(bot);
  const img = document.createElement('img');
  img.className = 'bot-avatar-img';
  img.src = base;
  img.alt = alt || ((bot && bot.name) ? String(bot.name) : 'Bot');
  img.width = size;
  img.height = size;
  img.style.width = `${size}px`;
  img.style.height = `${size}px`;
  img.style.borderRadius = '50%';
  img.style.objectFit = 'cover';
  img.style.aspectRatio = '1 / 1';
  img.style.display = 'block';
  img.style.flexShrink = '0';
  img.draggable = false;
  if (!base) return img; // 无 URL 不应走到本构造器（buildFallbackEl 已分流）；防御空转

  /** 内容归一换源（像素导出 PNG 裁边距；照片/失败 = 原样）：只在 img **在场且已落定**
   *  时换（重试拍脱管期不碰，避免与回插链竞态）；换出的 dataURL 加载不走网络、不走
   *  看门狗（settled 已成立），error 兜底对它保持 no-op（settled ⇒ fallbackNow 直返）。 */
  const applyNormalizedSrc = () => {
    void uploadedPixelNormalized(base)
      .then((u) => {
        if (u && settled && img.isConnected && img.getAttribute('src') !== u) img.src = u;
      })
      .catch(() => { /* 归一失败 = 原图原样 */ });
  };

  const RETRY_DELAYS = [2000, 6000, 15000];
  /** 载入看门狗：字节请求**停滞**时 <img> 不发 error 也不发 load（引擎 relay bulk
   *  stall：2026-12-22 22:38 WARN「pipelined frame did not complete within 80000ms —
   *  bulk writer still draining」，作者报障 2026-12-23 IMG_2875 群窗 Bot 行头像/药丸
   *  恒空白）——无看门狗则第一帧永久 pending，回落与升级链全不触发。超时按失败进入
   *  回落/下一拍；健康路径（字节秒回）永不触碰。 */
  const IMG_LOAD_WATCHDOG_MS = 8000;
  let attempt = 0; // 已发起的重试拍数
  let settled = false; // 成功加载后不再回落
  /** @type {HTMLElement|null} 当前回落占位（身份标识）。 */
  let placeholder = null;
  /** @type {number} 载入看门狗句柄（0 = 未布防）。 */
  let watchdog = 0;
  /** @type {number} 下一拍重试句柄。 */
  let retryTimer = 0;

  const disarmWatchdog = () => { if (watchdog) { clearTimeout(watchdog); watchdog = 0; } };
  const armWatchdog = () => {
    disarmWatchdog();
    watchdog = setTimeout(() => {
      watchdog = 0;
      if (settled) return;
      if (img.isConnected) fallbackNow(); // 首帧在位 ⇒ 就地回落身份标识
      else scheduleRetry(); // 重试拍在途（img 脱管）⇒ 本拍作废，进下一拍
    }, IMG_LOAD_WATCHDOG_MS);
  };

  /** 下一拍重试：img 保持**脱管**加载，成功才回插 —— 回落期间槽位恒有身份标识，
   *  不再出现「img 先回插、pending 期间二次白圈」的无像窗口（同上 2026-12-23 报障）。 */
  const scheduleRetry = () => {
    if (settled) return;
    if (attempt >= RETRY_DELAYS.length) return; // 三拍耗尽：维持回落态
    const delay = RETRY_DELAYS[attempt];
    const bust = attempt >= 1; // 第 2 拍起 cache-bust（首拍先信浏览器缓存）
    attempt += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      if (settled) return;
      if (!placeholder || !placeholder.isConnected) return; // 行重渲/摘除 ⇒ 放弃
      img.src = bust ? base + (base.includes('?') ? '&' : '?') + '_r=' + Date.now() : base;
      armWatchdog();
      // error 态 img 重设 src 后浏览器不会自动重载——显式 load() 强制重新请求
      // （同 URL 可命中 HTTP 缓存；网络已恢复 ⇒ 200 → onload → 回插 + settled）。
      try { img.load(); } catch { /* 老内核无 load() ⇒ 维持现状，等下一拍 bust */ }
    }, delay);
  };

  /** 回落：img → 身份标识（保持 surface 数据集），并按拍安排重试。 */
  const fallbackNow = () => {
    if (settled || !img.isConnected) return;
    disarmWatchdog();
    const mark = buildIdentityMarkEl(bot, size, alt);
    if (img.dataset.botAvatarSurface) mark.dataset.botAvatarSurface = img.dataset.botAvatarSurface;
    img.replaceWith(mark);
    placeholder = mark;
    if (onFallback) onFallback(mark);
    scheduleRetry();
  };

  img.addEventListener('load', () => {
    settled = true;
    disarmWatchdog();
    clearTimeout(retryTimer);
    // 重试拍脱管加载成功 ⇒ 此刻才回插（身份标识换回真头像）；onFallback 兼作
    // 「当前节点变更」通道，holder/upgrade 面拿到的 node 不留陈旧引用。
    if (!img.isConnected && placeholder && placeholder.isConnected) {
      const ph = placeholder;
      placeholder = null;
      ph.replaceWith(img);
      if (onFallback) onFallback(img);
    }
    // 内容归一（像素导出裁边距；量测/裁剪异步一跳，warm 缓存命中时同步换源）。
    applyNormalizedSrc();
  }, { once: true });
  img.addEventListener('error', () => {
    if (img.isConnected) fallbackNow(); // 首帧失败 ⇒ 回落
    else scheduleRetry(); // 重试拍失败 ⇒ 下一拍（占位身份标识保持在场）
  });
  armWatchdog();
  applyNormalizedSrc(); // 缓存已热 ⇒ 构建即换源（免首帧闪原图边距）
  return img;
}

/** 最终回落：Bot 身份标识像素 SVG（装饰性 aria-hidden；alt 语义挂包裹面）。 @param {any} bot @param {number} size @param {string} [_alt] 调用面传入的可读文本，仅用于未来包裹层挂载，SVG 本体保持 aria-hidden @returns {HTMLElement} */
function buildIdentityMarkEl(bot, size, _alt) {
  const avatarObj = bot && bot.avatar ? bot.avatar : (bot && (bot.pattern || bot.palette) ? bot : null);
  return /** @type {any} */ (renderBotAvatarSvg(avatarObj, size));
}

/** 同步首帧节点：有上传图用上传图，否则身份标识。 @param {any} bot @param {number} size @param {string} [alt] @param {(n: HTMLElement) => void} [onFallback] */
function buildFallbackEl(bot, size, alt, onFallback) {
  const url = uploadedAvatarUrl(bot);
  if (url) return buildUploadedAvatarEl(bot, size, alt, onFallback);
  return buildIdentityMarkEl(bot, size, alt);
}

/**
 * 尺寸分档判定（#5512，作者 2026-12-20 11:12 裁定；唯一档位边界落点；随动态头像统一
 * 从 petAvatar.js 移入本文件，语义逐字不变）。
 * 输入 = 头像挂载槽位边长（槽位外径优先，无槽位读数时用单帧盒边长回落）：
 *   ≥40 full（H1 全参：双层贴身影 + 落地椭圆 + 浮起）；28–39 single（单层贴身影）；
 *   24–27 faint（极淡单层，作者裁定 24 是极淡影不是无影）；≤23 none（不画影，
 *   产品面即 ≤20 胶囊 / @提及）。
 * 档位值写进节点的 data-pet-shadow 属性，CSS 端唯一分档落点在 botMode.css。
 * @param {number} px 槽位/节点边长
 * @returns {'full'|'single'|'faint'|'none'}
 */
export function petShadowTier(px) {
  const v = Number(px);
  if (!Number.isFinite(v) || v <= 0) return 'full';
  if (v >= 40) return 'full';
  if (v >= 28) return 'single';
  if (v >= 24) return 'faint';
  return 'none';
}

/* ── 小尺寸清晰度：精灵表按设备像素一次性高质量预缩（2026-12-23 作者报障）──────────
 * 根因（实测）：帧源 128px（素材 2 倍出图），CSS 端把**整表**缩到 size×cols ——
 * 槽位 40px 时是 3.2× 降采样，而 `.bot-avatar-pet` 系的 `image-rendering: pixelated`
 * 让浏览器按最近邻采样：每输出像素只取 ~1/3.2² 的源像素，发丝/五官/描边全部丢掉
 * ⇒ 小头像发糊。NN 只该用于「放大」像素风；本管线帧 128 → 显示 ≤64 恒为缩小，NN 必错。
 * 修法：挂载前用 canvas `imageSmoothingQuality:'high'` 把整表**一次性**预缩到
 * 「size × devicePixelRatio」设备像素尺寸（同 (表,帧宽) 会话内只烘一次），帧层/影层
 * 改贴烘焙表 —— paint 时 CSS px→设备 px 成为 ~1:1 映射，合成器不再重采样，高质量
 * 降采样在烘焙时一次做足。烘焙失败（canvas 受限/异常）⇒ 回退原始表 URL，行为=修前，
 * 绝不破图。采样口径随本批由 pixelated 改为平滑（botMode.css 三处声明同步退役，
 * 先例：nav.css 退役像素 logo 的 pixelated、sidebar.css 同款注记）。 */

/** 烘焙产物缓存：`<表URL>|<帧宽>` -> dataURL（null = 烘焙失败，已回退原始 URL）。 @type {Map<string, string|null>} */
const bakedSheets = new Map();
/** 缓存上限（FIFO 淘汰；dataURL 字符串无撤销语义，直接弃引用即可）。 */
const BAKED_SHEET_CAP = 64;

/**
 * 把已解码的精灵表一次性预缩到设备像素帧宽，返回可直接做 CSS 背景的 dataURL。
 * @param {HTMLImageElement} img petSheetImageShared 保活的解码位图
 * @param {BotPetConfig} pet
 * @param {number} size 槽位边长（CSS px）
 * @returns {string|null} dataURL；不可烘焙（异常/受限）⇒ null，调用方回退原始 URL
 */
function bakePetSheet(img, pet, size) {
  const s = Number.isFinite(size) && size > 0 ? Math.floor(size) : 36;
  const dpr = Math.max(1, Math.min(4, (typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1)));
  const fw = Math.max(1, Math.round(s * dpr));
  const key = `${img.currentSrc || img.src}|${fw}`;
  if (bakedSheets.has(key)) return bakedSheets.get(key);
  let out = null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = fw * pet.cols;
    canvas.height = fw * pet.rows;
    const g = canvas.getContext('2d');
    if (g) {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      // 整表一次 drawImage：与旧 CSS `backgroundSize: size*cols × size*rows` 同一
      // 几何（不匹配的表同样被拉伸），只在烘焙时把降采样质量做足。
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      out = canvas.toDataURL('image/png');
    }
  } catch {
    out = null; // 受限/异常 ⇒ 回退原始 URL（行为=修前），绝不破图
  }
  if (bakedSheets.size >= BAKED_SHEET_CAP) {
    const first = bakedSheets.keys().next();
    if (!first.done) bakedSheets.delete(first.value);
  }
  bakedSheets.set(key, out);
  return out;
}

/**
 * 动态精灵表节点（三件套：容器 + 剪影层 + 动画帧层；帧位移由 paint() 写帧层）。
 * 贴身影画在剪影层（静态 idle 首帧 + brightness(0) + drop-shadow，botMode.css 分档
 * 规则管剂量）——影恒定不随帧抖，动画帧层零 filter。
 * 背景贴**烘焙表**（小尺寸清晰批 2026-12-23）：`url` 入参已是烘焙 dataURL（烘焙失败
 * 时 = 原始表 URL）；采样口径 inline 平滑（不继承，子层各自声明）。源表 URL 由调用方
 * 写在容器 `data-pet-sheet`（版本断言/诊断面，`?v=` 语义不变）。
 * @param {BotPetConfig} pet
 * @param {string} url 烘焙表 dataURL（或回退的原始表 URL）
 * @param {number} size
 * @param {number} [tierSize] 槽位边长（分档输入；缺省用 size 回落）
 * @returns {HTMLElement} 容器（.bot-avatar-pet；帧层用 .bot-avatar-pet-frame 取）
 */
function buildPetEl(pet, url, size, tierSize) {
  const s = Number.isFinite(size) && size > 0 ? Math.floor(size) : 36;
  const el = document.createElement('span');
  el.className = 'bot-avatar-pet';
  el.setAttribute('aria-hidden', 'true');
  el.dataset.petShadow = petShadowTier(Number(tierSize) > 0 ? Number(tierSize) : s);
  el.style.width = `${s}px`;
  el.style.height = `${s}px`;

  // 剪影层（z 0）：静态 idle 首帧，影的唯一来源（恒定）。
  const shadow = document.createElement('i');
  shadow.className = 'bot-avatar-pet-shadow';
  shadow.style.backgroundImage = `url("${url}")`;
  shadow.style.backgroundSize = `${s * pet.cols}px ${s * pet.rows}px`;
  shadow.style.imageRendering = 'auto';
  const idle = resolvePetAction(pet, 'idle');
  shadow.style.backgroundPosition = `0px ${-(idle ? idle.row : 0) * s}px`;

  // 动画帧层（z 1）：paint() 写 backgroundPosition，零 filter。
  const frame = document.createElement('i');
  frame.className = 'bot-avatar-pet-frame';
  frame.style.backgroundImage = `url("${url}")`;
  frame.style.backgroundSize = `${s * pet.cols}px ${s * pet.rows}px`;
  frame.style.imageRendering = 'auto';

  el.append(shadow, frame);
  return el;
}

/**
 * 静态形象节点（场景不允许动画时）：优先 `static.png`（静态形象），失败时由调用方
 * 回落「精灵表 idle 首帧」——同为静态、同版本 URL。
 * @param {string} url
 * @param {number} size
 * @param {string} [alt]
 * @returns {HTMLImageElement}
 */
function buildStaticImgEl(url, size, alt) {
  const img = document.createElement('img');
  img.className = 'bot-avatar-img bot-avatar-static-img';
  img.src = url;
  img.alt = alt || 'Bot';
  img.width = size;
  img.height = size;
  img.style.width = `${size}px`;
  img.style.height = `${size}px`;
  img.style.borderRadius = '50%';
  img.style.objectFit = 'cover';
  img.style.aspectRatio = '1 / 1';
  img.style.display = 'block';
  img.style.flexShrink = '0';
  img.draggable = false;
  return img;
}

/**
 * 旧 Bot 静态兜底：从精灵表取 idle 首帧（同一 `?v=<updatedAt>`，静态不播）。
 * @param {BotPetConfig} pet
 * @param {string} sheetUrl
 * @param {PetAction} idle
 * @param {number} size
 * @returns {HTMLElement}
 */
function buildStaticFrameEl(pet, sheetUrl, idle, size) {
  const s = Number.isFinite(size) && size > 0 ? Math.floor(size) : 36;
  const el = document.createElement('span');
  el.className = 'bot-avatar-pet bot-avatar-pet-static';
  el.setAttribute('aria-hidden', 'true');
  el.style.width = `${s}px`;
  el.style.height = `${s}px`;
  el.style.backgroundImage = `url("${sheetUrl}")`;
  el.style.backgroundSize = `${s * pet.cols}px ${s * pet.rows}px`;
  el.style.backgroundPosition = `0px ${-idle.row * s}px`;
  el.style.imageRendering = 'auto';
  return el;
}

/** @param {BotAvatarMode} mode @param {number} size @returns {boolean} */
function shouldAnimate(mode, size) {
  if (mode === 'animated') return true;
  if (mode === 'static') return false;
  // auto：≥24 走精灵表三件套——reduce-motion 时帧层停在 idle 首帧、不进循环（upgrade
  // 内部已处理），但剪影层的 H1 落地柔影是**静态装饰**，不能因 reduce 而消失
  // （#5512/H1 口径；pet-avatar-h1-shadow.spec 的 reduce 用例即此契约）。更小尺寸
  // 行内头像（≤23，档位 none）与显式 mode:'static' 走静态形象。
  return size >= AUTO_ANIMATE_MIN_SIZE;
}

/** 盘点标签随替身走（2026-12-21 一致性批）：首帧节点上的 `data-bot-avatar-surface`
 *  在就地升级/回退的每一次 replaceWith 后必须还在场 —— img-error 回退腿原本就带，
 *  升级三腿（动画面 / 静态形象 / 旧 Bot 精灵表首帧）此前漏带，盘点面会丢失该节点
 *  的展示面归属。 @param {HTMLElement} prev @param {HTMLElement} next */
function carrySurface(prev, next) {
  if (prev && prev.dataset && prev.dataset.botAvatarSurface && next && next.dataset) {
    next.dataset.botAvatarSurface = prev.dataset.botAvatarSurface;
  }
}

/**
 * 解析并就地升级为动态头像 / 静态形象（异步；失败保持原节点不动）。
 * @param {{ node: HTMLElement }} holder 已挂载的同步首帧节点（上传图或身份标识；上传图失败时由内部更新）
 * @param {any} bot
 * @param {string} id
 * @param {number} size
 * @param {BotAvatarMode} mode
 * @param {BotAvatarOptions} opts
 */
async function upgrade(holder, bot, id, size, mode, opts) {
  const ver = Number(bot.updatedAt) || 0;
  const entry = await fetchBotPet(id, ver > 0 ? { version: ver } : undefined);
  if (!entry || !entry.pet) return;
  const idle = resolvePetAction(entry.pet, 'idle');
  if (!idle) return;
  const alt = opts.alt || (bot.name ? String(bot.name) : 'Bot');

  if (shouldAnimate(mode, size)) {
    const url = petSheetUrl(id, entry.updatedAt);
    // 探测与烘焙共用同一次加载（表路由 no-cache 无 ETag，二次加载 = 整表重拉）：
    // 拿到解码 Image 即 200 判定成立。
    const sheetImg = await petSheetImageShared(url);
    const node = holder.node;
    if (!sheetImg || !node.isConnected) return;
    bindReducedMotion();
    const reduced = !!REDUCED.matches;
    const stateKey = reduced ? 'idle' : safeKey(opts.getStateKey);
    const action = reduced ? idle : (resolvePetAction(entry.pet, stateKey) || idle);
    const baked = bakePetSheet(sheetImg, entry.pet, size);
    const el = buildPetEl(entry.pet, baked || url, size, Number(opts.tierSize) > 0 ? Number(opts.tierSize) : 0);
    el.dataset.petSheet = url; // 源表 URL（?v= 版本断言/诊断面）；背景本体是烘焙表
    // paint() 写点 = 动画帧层（剪影层建节点时已写死 idle 首帧，此后不再动）。
    const frameEl = /** @type {HTMLElement} */ (el.querySelector('.bot-avatar-pet-frame'));
    /** @type {PetAvatarAnim} */
    const anim = {
      el: frameEl || el,
      pet: entry.pet,
      action,
      stateKey,
      getStateKey: opts.getStateKey || (() => 'idle'),
      idx: 0,
      acc: 0,
      hold: reduced,
      fw: Math.floor(size),
      fh: Math.floor(size),
    };
    paint(anim);
    carrySurface(node, el);
    node.replaceWith(el);
    holder.node = el;
    active.add(anim);
    if (!reduced) ensureLoop();
    return;
  }

  // 静态场景：静态形象 static.png（同版本）→ 旧 Bot 回落精灵表 idle 首帧。
  const staticUrl = petStaticUrl(id, entry.updatedAt);
  if (staticUrl) {
    const okStatic = await probePetStaticShared(staticUrl);
    const node = holder.node;
    if (!node.isConnected) return;
    if (okStatic) {
      const img = buildStaticImgEl(staticUrl, size, alt);
      img.addEventListener('error', () => {
        if (!img.isConnected) return;
        const fb = buildFallbackEl(bot, size, alt);
        carrySurface(img, fb);
        img.replaceWith(fb);
        holder.node = fb;
      }, { once: true });
      carrySurface(node, img);
      node.replaceWith(img);
      holder.node = img;
      return;
    }
  }
  const sheetUrl = petSheetUrl(id, entry.updatedAt);
  // 与动画腿同一份共享加载（200 判定 = Image 在手），烘焙复用，零二次请求。
  const sheetImg = await petSheetImageShared(sheetUrl);
  const node2 = holder.node;
  if (!sheetImg || !node2.isConnected) return;
  // 旧 Bot 无 static.png：静态场景**一律**回落精灵表 idle 首帧（动态头像统一口径：
  // 有形象 ⇒ 形象赢，绝不为保住某个面的 <img> 契约而回退到上传图——2026-12-21 作者
  // 报障修复：删掉「保留上传图」img-兜底支，资料卡环的 img 圆角契约改由 onSettled
  // 落定回调 + markPetProfileRing 在最终节点上补齐）。
  const bakedStatic = bakePetSheet(sheetImg, entry.pet, size);
  const frameEl = buildStaticFrameEl(entry.pet, bakedStatic || sheetUrl, idle, size);
  frameEl.dataset.petSheet = sheetUrl; // 源表 URL（?v= 版本断言/诊断面）；背景本体是烘焙表
  carrySurface(node2, frameEl);
  node2.replaceWith(frameEl);
  holder.node = frameEl;
}

/**
 * **Bot 头像唯一解析器**（同步返回节点，异步升级为动态头像 / 静态形象）。
 *
 * @param {any} bot  Bot 记录 / store 解析结果（需含 `id`；可选 `updatedAt` `avatarUrl` `avatar` `name`）
 * @param {BotAvatarOptions} [opts]
 * @returns {HTMLElement} 可直接塞进 DOM 的头像节点（img / svg / span.bot-avatar-pet）
 */
export function resolveBotAvatar(bot, opts = {}) {
  const size = Number(opts.size) > 0 ? Math.floor(Number(opts.size)) : 36;
  const mode = opts.mode === 'static' || opts.mode === 'animated' ? opts.mode : 'auto';
  const surface = opts.surface ? String(opts.surface) : '';
  const alt = opts.alt || (bot && bot.name ? String(bot.name) : 'Bot');

  /** @type {{ node: HTMLElement }} */
  const holder = { node: /** @type {any} */ (null) };
  holder.node = buildFallbackEl(bot, size, alt, (next) => { holder.node = next; });
  if (surface) holder.node.dataset.botAvatarSurface = surface;

  const id = botIdOf(bot);
  if (id) {
    void upgrade(holder, bot, id, size, mode, { ...opts, alt })
      .catch(() => {
        // 任何异常都只意味着「保持首帧节点」，绝不向调用方抛（头像渲染不允许破图）。
      })
      .then(() => {
        // 升级落定（成功/失败都算）后回调一次：需要「按最终节点补样式」的面（资料卡
        // 头像环等）在这里拿到最终节点，不再与就地替换竞态（旧的「保留上传图」兜底支已删）。
        if (typeof opts.onSettled === 'function') {
          try { opts.onSettled(holder.node); } catch { /* 样式回调不允许破头像面 */ }
        }
      });
  }
  return holder.node;
}

/** 测试/诊断用：当前在播/在管的动态头像节点数（只读）。 */
export function petAvatarActiveCount() {
  prune();
  return active.size;
}
