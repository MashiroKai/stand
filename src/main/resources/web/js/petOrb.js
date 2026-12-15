// petOrb.js — 语音气泡的**宠物形象面**（宠物形象系统 B3，#4868）。
//
// 作者裁定（原话）：形象落实到头像和语音气泡；要对接上语音气泡的状态和会话的状态。
// 本文件只做语音气泡这一面（头像面是 B2，复用 js/petAssets.js）。
//
// ── 显示判据（三条同时成立，缺一条就走原来的球）────────────────────────────
//   1. 当前会话**归属**某个 Bot（会话自带 botId，或它就是 Bot 本体会话）；
//   2. 该 Bot 的 `pet` 声明存在且通过校验；
//   3. 精灵表取得到（200）。
//   没有形象 = 关（作者裁定 2：不另做开关）。任何一条不成立 ⇒ **零节点**：
//   气泡 DOM 与改动前逐字节相同（不是 display:none 占位）。
//
// ── 图怎么来 ───────────────────────────────────────────────────────────────
//   节点由本文件**惰性创建**（不进 index.html / chatUi.js 模板 —— 录音面板批同触
//   模板文件，且「没形象零节点」要求节点不能预先存在）。几何在 CSS（.pet-sprite，
//   显示基准与探出倍率是两个可调变量），帧/行的位移在 JS（帧数、行号是 pet 数据，
//   不进样式表）。
//
// ── 什么时候播哪一行 ───────────────────────────────────────────────────────
//   状态源 = 气泡 wrap 上既有的 9 个 `s-*` 状类（micOrb 在每次 apply/renderSurface
//   时摘净再挂一个），本文件只**看**这个既有信号：一个 MutationObserver 盯 class
//   属性，读到 `s-*` ⇒ 九态键 ⇒ `stateMap` 选行。状态不变 ⇒ 不写 DOM。
//   一个调度源：整个应用只有一个 rAF 循环驱动帧步进，没有宠物/停播时立刻停表。
//   `once` 的动作播一遍后**回到 idle 动作继续播**（报告口径）；
//   连 idle 都没有 ⇒ 不显示宠物（引擎契约）。
//   prefers-reduced-motion: reduce ⇒ 停在 idle 首帧，不建观察者、不起循环。

import state from './state.js';
import { EVENTS } from './events.js';
import { getBotBySessionId, ensureBotsLoaded } from './botMode.js';
import { getMicOrb, STATES } from './micOrb.js';
import { fetchBotPet, petSheetUrl, probePetSheet, resolvePetAction } from './petAssets.js';

/** 主输入条的语音气泡（社交窗/全双工是别的面，本批不接）。 */
const WRAP_ID = 'mic-orb-wrap';

/** `s-*` 状类 → 九态键。单源自 micOrb.STATES（不另抄一张状态表）。 */
const CLASS_TO_KEY = new Map(STATES.map((s) => [s.cls, s.k]));

const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');

/**
 * @typedef {Object} PetLayer
 * @property {string} botId
 * @property {import('./petAssets.js').BotPetConfig} pet
 * @property {string} url
 * @property {number} updatedAt
 * @property {HTMLElement} wrap
 * @property {HTMLElement} el
 * @property {import('./petAssets.js').PetAction|null} action
 * @property {number} idx  当前帧序号
 * @property {number} acc  帧内累计毫秒
 * @property {boolean} hold true = 停住不再推进（once 末尾 / reduced-motion）
 * @property {number} fw 单帧显示宽（px）
 * @property {number} fh 单帧显示高（px）
 * @property {MutationObserver|null} obs
 */

/** @type {PetLayer|null} */
let layer = null;
/** 单调度源：一个 rAF 句柄 + 上一帧时间戳。 @type {number} */
let raf = 0;
let lastTs = 0;
/** 刷新竞态令牌（后到的请求赢，旧的 await 之后一律作废）。 */
let seq = 0;
let inited = false;

/* ── 状态 → 动作 → 帧 ───────────────────────────────────────────────────── */

/**
 * 从 wrap 的状类读出九态键（micOrb 的单一状态信号）。读不到 = 'idle'。
 * @param {HTMLElement} wrap
 * @returns {string}
 */
function stateKeyOf(wrap) {
  for (const cls of wrap.classList) {
    const k = CLASS_TO_KEY.get(cls);
    if (k) return k;
  }
  return 'idle';
}

/** 单帧显示宽高（元素盒子就是一帧）+ 背景图总尺寸（cols×rows 网格）。 */
function measure() {
  const l = layer;
  if (!l) return;
  const w = l.el.offsetWidth || 0;
  const h = l.el.offsetHeight || 0;
  if (!w || !h) return;
  l.fw = w;
  l.fh = h;
  l.el.style.backgroundSize = `${w * l.pet.cols}px ${h * l.pet.rows}px`;
  paint();
}

/** 写一次背景偏移（帧位移的唯一写点）。 */
function paint() {
  const l = layer;
  if (!l || !l.action) return;
  l.el.style.backgroundPosition = `${-l.idx * l.fw}px ${-l.action.row * l.fh}px`;
}

/** 还有没有帧可推进（没有 ⇒ 表就该停，别空转 60fps）。 */
function canAdvance() {
  const l = layer;
  return !!l && !!l.action && l.action.count > 1 && !l.hold;
}

/** 起单调度源（已在跑 / reduced-motion / 无事可播 ⇒ no-op）。 */
function ensureLoop() {
  if (raf || REDUCED.matches || !canAdvance()) return;
  lastTs = 0;
  raf = requestAnimationFrame(step);
}

function stopLoop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  lastTs = 0;
}

/** @param {number} ts */
function step(ts) {
  raf = 0;
  const l = layer;
  if (!l || REDUCED.matches) {
    lastTs = 0;
    return;
  }
  const dt = lastTs ? Math.min(ts - lastTs, 250) : 16;
  lastTs = ts;
  advance(l, dt);
  if (canAdvance()) raf = requestAnimationFrame(step);
}

/**
 * 帧步进：动作换了才重算，`once` 播完回 idle 继续播（没有 idle 就停在末帧）。
 * @param {PetLayer} l
 * @param {number} dt
 */
function advance(l, dt) {
  const a = l.action;
  if (!a) return;
  if (a.count <= 1) return; // 单帧动作：不动
  l.acc += dt;
  let guard = 0; // 一帧内最多结算 8 个帧边界（后台标签页回来不追帧）
  while (l.acc >= a.frameMs && guard++ < 8) {
    l.acc -= a.frameMs;
    if (l.idx + 1 < a.count) {
      l.idx += 1;
    } else if (a.once) {
      const idle = resolvePetAction(l.pet, 'idle');
      if (idle && idle.name !== a.name) {
        l.action = idle;
        l.idx = 0;
        l.acc = 0;
        paint();
        return;
      }
      l.hold = true; // 没有可回落的 idle：停在末帧
      l.acc = 0;
      return;
    } else {
      l.idx = 0;
    }
    paint();
  }
}

/** 按 wrap 当前状态选动作并复位帧（状态不变 ⇒ 一次 DOM 都不写）。 */
function syncState() {
  const l = layer;
  if (!l) return;
  const action = resolvePetAction(l.pet, stateKeyOf(l.wrap));
  // 有 idle 保底时这里永不为 null（build() 的入场闸）；真为 null 就保持当前动作
  // ——「连 idle 都没有 ⇒ 不显示宠物」是入场判据，不是逐态判据。
  if (!action) return;
  if (l.action && l.action.name === action.name && !l.hold) return;
  l.action = action;
  l.idx = 0;
  l.acc = 0;
  l.hold = false;
  paint();
  ensureLoop();
}

/** reduced-motion：停在 idle 首帧（不看当前状态）。 */
function paintIdleFirstFrame() {
  const l = layer;
  if (!l) return;
  const idle = resolvePetAction(l.pet, 'idle');
  if (!idle) return;
  l.action = idle;
  l.idx = 0;
  l.acc = 0;
  l.hold = true;
  paint();
}

/**
 * 观察开关：只在「有宠物 + 允许动」时挂 MutationObserver（没有宠物 ⇒ 零开销）。
 * @param {boolean} on
 */
function observeState(on) {
  const l = layer;
  if (!l) return;
  if (!on) {
    if (l.obs) l.obs.disconnect();
    l.obs = null;
    return;
  }
  if (l.obs) return;
  l.obs = new MutationObserver(() => {
    if (layer) syncState();
  });
  l.obs.observe(l.wrap, { attributes: true, attributeFilter: ['class'] });
}

/** 重新对位到当前状态（reduced-motion 切换 / 表未变但配置变了时的廉价腿）。 */
function reapply() {
  if (!layer) return;
  stopLoop();
  if (REDUCED.matches) {
    observeState(false);
    paintIdleFirstFrame();
    return;
  }
  observeState(true);
  syncState();
}

/* ── 挂载 / 摘除 ────────────────────────────────────────────────────────── */

/** 摘掉宠物层：节点、观察者、调度源、光球让位标记全部还原。 */
function removeLayer() {
  const l = layer;
  layer = null;
  stopLoop();
  if (l) {
    if (l.obs) l.obs.disconnect();
    if (l.el.parentNode) l.el.parentNode.removeChild(l.el);
  }
  const orb = getMicOrb();
  if (orb) orb.setPetOn(false);
}

/**
 * 建层并接到当前状态上。
 * @param {HTMLElement} wrap
 * @param {string} botId
 * @param {import('./petAssets.js').BotPetConfig} pet
 * @param {string} url
 * @param {number} updatedAt
 */
function build(wrap, botId, pet, url, updatedAt) {
  removeLayer();
  // 入场闸（引擎契约）：连 idle 动作都没有 ⇒ 这个 Bot 不该有宠物面 —— 不建节点。
  // 有此保底，运行期任何未映射/映射落空的态都回落 idle，不会把宠物抽走。
  if (!resolvePetAction(pet, 'idle')) return;
  const btn = wrap.querySelector('.micbubble');
  if (!(btn instanceof HTMLElement)) return;
  const el = document.createElement('div');
  el.className = 'pet-sprite';
  el.setAttribute('aria-hidden', 'true');
  el.style.backgroundImage = `url("${url}")`;
  el.style.setProperty('--pet-baseline-frac', String(pet.baseline / pet.frameSize));
  btn.append(el);
  layer = {
    botId,
    pet,
    url,
    updatedAt,
    wrap,
    el,
    action: null,
    idx: 0,
    acc: 0,
    hold: false,
    fw: 0,
    fh: 0,
    obs: null,
  };
  // 宠物上场 = 光球整面让位（canvas 不画、css 球不叠；两种降级下宠物照播）。
  const orb = getMicOrb();
  if (orb) orb.setPetOn(true);
  measure();
  reapply();
}

/* ── 会话 / Bot 解析 ────────────────────────────────────────────────────── */

/**
 * 当前会话归属的 Bot id。'' = 没有归属（主会话、未绑 Bot 的临时会话）。
 * @returns {string}
 */
function activeBotId() {
  const sid = String(state.activeSessionId || '');
  /** @type {any[]} */
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  const active = sessions.find((s) => s && s.id === sid) || null;
  const boundId = active && typeof active.botId === 'string' ? active.botId : '';
  const bot = getBotBySessionId(sid, boundId || null);
  return (bot && String(bot.id || '')) || boundId;
}

/** Bot 快照里的 `updatedAt`（0 = 快照没有该字段 / Bot 还没 Load 进来）。 */
function cachedUpdatedAt(sessionId, botId) {
  const bot = getBotBySessionId(sessionId, botId || null);
  const n = bot ? Number(bot.updatedAt) : 0;
  return Number.isFinite(n) ? n : 0;
}

/**
 * 刷新宠物面（会话切换 / Bot 缓存更新 / 首次挂载都走这一条）。
 * 唯一的异步竞态防线：入口取令牌，每个 await 之后对一次，后到的请求赢。
 * @returns {Promise<void>}
 */
async function refresh() {
  const my = ++seq;
  const wrap = document.getElementById(WRAP_ID);
  if (!wrap || wrap.hasAttribute('hidden')) {
    removeLayer(); // 气泡被 flag 封了 ⇒ 宠物没有舞台
    return;
  }
  // wrap 被重建（会话窗重挂输入条）⇒ 旧层已经是游离节点，按无宠物重来。
  if (layer && (layer.wrap !== wrap || !layer.el.isConnected)) removeLayer();

  const sid = String(state.activeSessionId || '');
  const botId = activeBotId();
  if (!botId) {
    removeLayer();
    ensureBotsLoaded().catch(() => {}); // Bot 列表没到就先问一次（回来会触发 BOT_CACHE_UPDATED）
    return;
  }
  const cached = cachedUpdatedAt(sid, botId);
  const stale = !!layer && layer.botId === botId && cached > 0 && cached !== layer.updatedAt;
  const entry = await fetchBotPet(botId, { force: stale });
  if (my !== seq) return;
  if (!entry) {
    removeLayer(); // 没有 pet 声明 ⇒ 原来的球
    return;
  }
  const url = petSheetUrl(botId, entry.updatedAt);
  if (layer && layer.botId === botId && layer.url === url) {
    reapply(); // 同一个 Bot、同一张表：不重建节点，只对位
    return;
  }
  const ok = await probePetSheet(url);
  if (my !== seq) return;
  if (!ok) {
    removeLayer(); // 表取不到（404 / 坏图）⇒ 原来的球
    return;
  }
  build(wrap, botId, entry.pet, url, entry.updatedAt);
}

/**
 * 挂上宠物面（幂等；由 main.js 在气泡挂载时调一次）。
 * 之后一切变化都由事件驱动：会话切换 / Bot 缓存更新 / reduced-motion 切换。
 */
export function initPetOrb() {
  if (inited) return;
  inited = true;
  window.addEventListener(EVENTS.SESSION_CHANGE, () => {
    void refresh();
  });
  window.addEventListener(EVENTS.BOT_CACHE_UPDATED, () => {
    void refresh();
  });
  REDUCED.addEventListener('change', () => reapply());
  void refresh();
}
