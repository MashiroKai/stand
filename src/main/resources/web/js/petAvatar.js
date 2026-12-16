// petAvatar.js — 头像面的宠物形象挂载器（宠物形象系统 B2，#4868）。
//
// 作者裁定：形象落实到**头像**和**语音气泡**。语音气泡面是 js/petOrb.js（B3，
// 行为保持不动）；本文件是头像面（B2），只做一件事：把 `renderBotAvatarNode()`
// 已经同步返回的**可回落头像节点**，在该 Bot 有合法 `pet` 声明 **且** 精灵表
// 200 时换成宠物单帧盒（取帧与 B3 完全同一套：petAssets 的 fetchBotPet /
// petSheetUrl / probePetSheetShared / resolvePetAction，不另造素材或帧规则）。
//
// 显示判据（与 B3 同口径，三条同时成立，缺一条保持原头像不动）：
//   1. 传入的头像对象带 Bot id；
//   2. `GET /api/bots/:id` 返回的 `pet` 通过 normalizePet 且能解析出 idle 动作；
//   3. 精灵表探测 200（`probePetSheetShared` 一次探测全页面共享，不按头像重复）。
//
// 回落纪律：任何一步不成立（无 pet / 无 idle / 探测失败 / 网络错误）⇒ **不碰
// 回落节点**（像素头像或图片头像原样保留，绝不破图、不空白）。探测成功但节点
// 已脱离文档（重渲染竞态）⇒ 放弃替换，不把宠物节点挂到别处。
//
// 帧动画：一个全页面共用的 rAF 调度源驱动所有在文档里的宠物头像（与 petOrb
// 同思路，各自独立不互抢）；`prefers-reduced-motion: reduce` ⇒ 只画 idle 首帧、
// 不起循环。单帧 / `once` 动作按帧语义停住，不空转。

import { fetchBotPet, petSheetUrl, probePetSheetShared, resolvePetAction } from './petAssets.js';

/** @typedef {import('./petAssets.js').BotPetConfig} BotPetConfig */
/** @typedef {import('./petAssets.js').PetAction} PetAction */

/**
 * @typedef {Object} PetAvatarAnim
 * @property {HTMLElement} el
 * @property {PetAction} action
 * @property {number} idx
 * @property {number} acc
 * @property {boolean} hold
 * @property {number} fw
 * @property {number} fh
 */

/**
 * @typedef {Object} BotLike
 * @property {unknown} [id]
 * @property {unknown} [updatedAt]
 */

/** @type {MediaQueryList} */
const REDUCED = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : /** @type {any} */ ({ matches: false });

/** 在文档里的动画条目（离开文档的会在下一拍/起表时剔除）。 @type {Set<PetAvatarAnim>} */
const active = new Set();
/** 单调度源：一个 rAF 句柄 + 上一帧时间戳。 @type {number} */
let raf = 0;
let lastTs = 0;

/**
 * Bot 快照的 `updatedAt` 版本记忆：快照更新（PUT/PUT sheet 会 bump）⇒ 强制重取
 * `fetchBotPet`，否则 404 或无 pet 的缓存会把旧答案留在页面上（与 petOrb 同法）。
 * @type {Map<string, number>}
 */
const lastVersion = new Map();

/** 写一次背景偏移（帧位移的唯一写点）。 @param {PetAvatarAnim} e */
function paint(e) {
  e.el.style.backgroundPosition = `${-e.idx * e.fw}px ${-e.action.row * e.fh}px`;
}

/** @param {PetAvatarAnim} e @returns {boolean} */
function canAdvance(e) {
  return !!e.action && e.action.count > 1 && !e.hold && !!e.el && e.el.isConnected;
}

/** 剔除脱离文档的条目（列表重渲染后的旧头像不留在集合里）。 */
function prune() {
  for (const e of active) {
    if (!e.el || !e.el.isConnected) active.delete(e);
  }
}

/** 起单调度源（已在跑 / reduced-motion / 无事可播 ⇒ no-op）。 */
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
  let guard = 0; // 一帧内最多结算 8 个帧边界（后台标签页回来不追帧）
  while (e.acc >= a.frameMs && guard++ < 8) {
    e.acc -= a.frameMs;
    if (e.idx + 1 < a.count) {
      e.idx += 1;
      changed = true;
    } else if (a.once) {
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
    else active.delete(e);
  }
  if (again) raf = requestAnimationFrame(step);
  else lastTs = 0;
}

if (REDUCED && typeof REDUCED.addEventListener === 'function') {
  REDUCED.addEventListener('change', () => {
    if (REDUCED.matches) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      lastTs = 0;
    } else {
      ensureLoop();
    }
  });
}

/**
 * 建宠物头像节点（单帧盒；尺寸 = 头像槽位 size，整帧等比映射到该盒子）。
 * @param {BotPetConfig} pet
 * @param {PetAction} action
 * @param {string} url
 * @param {number} size
 * @returns {{ el: HTMLElement, anim: PetAvatarAnim }}
 */
function buildPetEl(pet, action, url, size) {
  const s = Number.isFinite(size) && size > 0 ? Math.floor(size) : 36;
  const el = document.createElement('span');
  el.className = 'bot-avatar-pet';
  el.setAttribute('aria-hidden', 'true');
  el.style.width = `${s}px`;
  el.style.height = `${s}px`;
  el.style.backgroundImage = `url("${url}")`;
  el.style.backgroundSize = `${s * pet.cols}px ${s * pet.rows}px`;
  const anim = { el, action, idx: 0, acc: 0, hold: false, fw: s, fh: s };
  paint(anim);
  return { el, anim };
}

/**
 * 给已有的可回落头像节点挂宠物（异步；无 pet / 表 404 时不替换，原节点原样）。
 * 调用方同步拿到的仍是原头像节点 —— 首帧不等待网络，宠物到位再就地替换。
 * @param {HTMLElement} fallbackNode
 * @param {BotLike|null|undefined} bot
 * @param {number} [size]
 */
export function attachPetAvatar(fallbackNode, bot, size = 36) {
  if (!fallbackNode || !bot || typeof bot !== 'object') return;
  const rawId = bot.id;
  if (typeof rawId !== 'string' && typeof rawId !== 'number') return;
  const id = String(rawId).trim();
  if (!id) return;

  const ver = Number(bot.updatedAt) || 0;
  let force = false;
  if (ver > 0) {
    const prev = lastVersion.get(id);
    if (prev !== undefined && prev !== ver) force = true;
    lastVersion.set(id, ver);
  }

  fetchBotPet(id, force ? { force: true } : undefined)
    .then(async (entry) => {
      if (!entry || !entry.pet) return;
      const action = resolvePetAction(entry.pet, 'idle');
      if (!action) return;
      const url = petSheetUrl(id, entry.updatedAt);
      const ok = await probePetSheetShared(url);
      if (!ok) return;
      if (!fallbackNode.isConnected) return;
      const { el, anim } = buildPetEl(entry.pet, action, url, size);
      fallbackNode.replaceWith(el);
      if (anim.action.count > 1 && !REDUCED.matches) {
        active.add(anim);
        ensureLoop();
      }
    })
    .catch(() => {
      // 任何异常都只意味着「保持原头像」，不向调用方抛（头像渲染不允许破图）。
    });
}

/** 测试/诊断用：当前在播的头像宠物节点数（只读）。 */
export function petAvatarActiveCount() {
  prune();
  return active.size;
}
