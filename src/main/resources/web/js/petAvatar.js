// petAvatar.js — 头像面的宠物形象挂载器（宠物形象系统 B2/B2.5，#4868）。
//
// 作者裁定（2026-12-16 15:37）：宠物只在「对话头像」（主会话窗头
// #bot-header-avatar）与「消息列表头像」（消息面板 Bot 会话行头像）显示；
// 语音气泡不再显示宠物（原光球已恢复）；联系人列表 / Bot 资料卡 / 转发列表 /
// Bot 身份胶囊等其它头像面一律回落原头像。
//
// 本文件只做一件事：把调用方交给它的**可回落头像节点**，在该 Bot 有合法 `pet`
// 声明 **且** 精灵表 200 时换成宠物单帧盒（取帧与 URL/动作完全同一套：petAssets
// 的 fetchBotPet / petSheetUrl / probePetSheetShared / resolvePetAction，不另造
// 素材或帧规则）。
//
// 显示判据（三条同时成立，缺一条保持原头像不动）：
//   1. 传入的头像对象带 Bot id；
//   2. `GET /api/bots/:id` 返回的 `pet` 通过 normalizePet 且能解析出 idle 动作；
//   3. 精灵表探测 200（`probePetSheetShared` 一次探测全页面共享，不按头像重复）。
//
// 回落纪律：任何一步不成立（无 pet / 无 idle / 探测失败 / 网络错误）⇒ **不碰**
// 回落节点（像素头像或图片头像原样保留，绝不破图、不空白）。探测成功但节点
// 已脱离文档（重渲染竞态）⇒ 放弃替换，不把宠物节点挂到别处。
//
// 动态 + 实时状态（作者 2026-12-16 15:37「也要是动态的。显示实时状态的」）：
//   · 帧推进：全页面共用一个 rAF 调度源驱动所有在文档里的宠物头像，没有可播
//     帧时立刻停表；
//   · 状态源：复用既有会话状态单源 `sessionStatusSnapshot()`（输入条状态胶囊与
//     消息列表共用），经既有 `bubbleStateClass()` → `micOrb.STATES` 的 `s-*` →
//     九态键映射（`petStateKeyForStatus`）选 `stateMap` 行，不另造状态机/状态词；
//   · 实时切换：调用方（js/botMode.js ensurePetAvatarLive）订阅既有状态事件 / WS
//     帧后在状态变化时调 `syncPetAvatars()`，状态变即换动作行并复位帧；`once`
//     动作播完回 idle 继续播；
//   · prefers-reduced-motion: reduce ⇒ 只画 idle 首帧、不起循环、不订阅状态。

import { fetchBotPet, petSheetUrl, probePetSheetShared, resolvePetAction } from './petAssets.js';

/** @typedef {import('./petAssets.js').BotPetConfig} BotPetConfig */
/** @typedef {import('./petAssets.js').PetAction} PetAction */

/**
 * @typedef {Object} PetAvatarAnim
 * @property {HTMLElement} el
 * @property {BotPetConfig} pet
 * @property {PetAction} action
 * @property {string} stateKey  上一次同步的 pet 九态键
 * @property {() => string} getStateKey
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

/**
 * @typedef {Object} AttachOpts
 * @property {number} [size] 单帧盒边长（槽位内径）
 * @property {number} [tierSize] 分档输入 = 挂载槽位外径；缺省用 size 回落
 * @property {() => string} [getStateKey]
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
      // once 播完回 idle 继续播（没有可回落的 idle 就停在末帧）。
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

/* ── 状态 → 动作（实时切换） ─────────────────────────────────────────────── */

/** @param {(() => string) | undefined} getStateKey @returns {string} */
function safeKey(getStateKey) {
  try {
    const k = typeof getStateKey === 'function' ? getStateKey() : '';
    return k ? String(k) : 'idle';
  } catch {
    return 'idle';
  }
}

/**
 * 按条目当前状态选动作并复位帧（状态键未变 ⇒ 一次 DOM 都不写；同动作不重排）。
 * @param {PetAvatarAnim} e
 */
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

/** 重新对位全部在文档里的宠物头像（既有状态事件/WS 帧驱动；reduced-motion ⇒ no-op）。 */
export function syncPetAvatars() {
  if (REDUCED.matches) return;
  prune();
  for (const e of [...active]) syncEntry(e);
}

/** reduced-motion 运行期切换：reduce ⇒ 全部停 idle 首帧；放开 ⇒ 重新对位并起表。 */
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

/* ── 建节点 / 挂载 ──────────────────────────────────────────────────────── */

/**
 * 尺寸分档判定（#5512，作者 2026-12-20 11:12 裁定；唯一档位边界落点）。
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

/**
 * 建宠物头像节点（三件套：容器 + 剪影层 + 动画帧层；尺寸 = 头像槽位内径，整帧等比
 * 映射到该盒子）。贴身影画在剪影层（静态 idle 首帧 + brightness(0) + drop-shadow，
 * botMode.css 分档规则管剂量）——影恒定不随帧抖，动画帧层零 filter；帧位移只写
 * 帧层（paint() 唯一写点），剪影层只在建节点时写一次 idle 首帧。
 * @param {BotPetConfig} pet
 * @param {string} url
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
  const idle = resolvePetAction(pet, 'idle');
  shadow.style.backgroundPosition = `0px ${-(idle ? idle.row : 0) * s}px`;

  // 动画帧层（z 1）：paint() 写 backgroundPosition，零 filter。
  const frame = document.createElement('i');
  frame.className = 'bot-avatar-pet-frame';
  frame.style.backgroundImage = `url("${url}")`;
  frame.style.backgroundSize = `${s * pet.cols}px ${s * pet.rows}px`;

  el.append(shadow, frame);
  return el;
}

/**
 * 给已有的可回落头像节点挂宠物（异步；无 pet / 表 404 时不替换，原节点原样）。
 * 调用方同步拿到的仍是原头像节点 —— 首帧不等待网络，宠物到位再就地替换。
 * @param {Element} fallbackNode
 * @param {BotLike|null|undefined} bot
 * @param {AttachOpts} [opts]
 */
export function attachPetAvatar(fallbackNode, bot, opts = {}) {
  if (!fallbackNode || !bot || typeof bot !== 'object') return;
  const rawId = bot.id;
  if (typeof rawId !== 'string' && typeof rawId !== 'number') return;
  const id = String(rawId).trim();
  if (!id) return;

  const size = Number(opts && opts.size) > 0 ? Number(opts.size) : 36;
  const tierSize = Number(opts && opts.tierSize) > 0 ? Number(opts.tierSize) : 0;
  const getStateKey = opts && typeof opts.getStateKey === 'function'
    ? opts.getStateKey
    : () => 'idle';

  // 版本（Bot 快照的 updatedAt）交给 petAssets 缓存层比对：缓存记录（含「无形象」的
  // null）带着取用时的版本，快照版本一变 ⇒ 强制重新 GET，不再依赖本文件另记旧值
  // （首次挂载时本文件本来也没有旧值，仍能凭缓存记录里的版本识别出过期）。
  const ver = Number(bot.updatedAt) || 0;

  fetchBotPet(id, ver > 0 ? { version: ver } : undefined)
    .then(async (entry) => {
      if (!entry || !entry.pet) return;
      const idle = resolvePetAction(entry.pet, 'idle');
      if (!idle) return;
      const url = petSheetUrl(id, entry.updatedAt);
      const ok = await probePetSheetShared(url);
      if (!ok) return;
      if (!fallbackNode.isConnected) return;
      bindReducedMotion();
      const reduced = !!REDUCED.matches;
      const stateKey = reduced ? 'idle' : safeKey(getStateKey);
      const action = reduced ? idle : (resolvePetAction(entry.pet, stateKey) || idle);
      const el = buildPetEl(entry.pet, url, size, tierSize);
      // paint() 写点 = 动画帧层（剪影层建节点时已写死 idle 首帧，此后不再动）。
      const frameEl = /** @type {HTMLElement} */ (el.querySelector('.bot-avatar-pet-frame'));
      /** @type {PetAvatarAnim} */
      const anim = {
        el: frameEl || el,
        pet: entry.pet,
        action,
        stateKey,
        getStateKey,
        idx: 0,
        acc: 0,
        hold: reduced,
        fw: Math.floor(size),
        fh: Math.floor(size),
      };
      paint(anim);
      fallbackNode.replaceWith(el);
      active.add(anim);
      if (!reduced) ensureLoop();
    })
    .catch(() => {
      // 任何异常都只意味着「保持原头像」，不向调用方抛（头像渲染不允许破图）。
    });
}

/** 测试/诊断用：当前在播/在管的头像宠物节点数（只读）。 */
export function petAvatarActiveCount() {
  prune();
  return active.size;
}
