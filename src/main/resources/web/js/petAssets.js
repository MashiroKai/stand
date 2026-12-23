// petAssets.js — Bot 动态头像（pet 形象）的**只读资产层**（#4868；2026-12-19 改名「动态头像」）。
//
// 职责只有五件（渲染面 = 唯一解析器 js/botAvatar.js，复用本文件）：
//   1. `fetchBotPet(botId)`  按 botId 取 `bot.pet` 并缓存（同一次刷屏不重复打 HTTP；
//                            `GET /api/bots/:id` 是契约面，**不读** botMode 的 bots 快照
//                            —— 快照是 compact 投影，形象字段不进快照）；
//   2. `petSheetUrl(...)`    拼动态精灵表地址（`/api/bots/<id>/pet/sheet.png?v=<updatedAt>`）；
//   3. `petStaticUrl(...)`   拼静态形象地址（`/api/bots/<id>/pet/static.png?v=<updatedAt>`，
//                            与精灵表同版本；转发卡 / footer / 通知 / 导出 / 渠道腿等
//                            静态场景使用）；
//   4. `probePetSheet(url)` / `probePetStatic(url)` 判资源取不取得到（200 / 404），按 URL 共享；
//   5. `resolvePetAction(...)` 九态键 → 动作（stateMap 缺该态或映射到不存在的动作 ⇒
//                            回落 idle；连 idle 都没有 ⇒ null = 不显示动态头像）。
//
// 纪律：本文件**只管数据与 URL**，不碰 DOM、不建节点、不认识 micOrb。pet 声明里的
// 一切数值都当不可信输入（插件写回、手改 bots.json）—— `normalizePet()` 是唯一闸口，
// 越界值一律按「没有形象」处理，绝不让坏数据把渲染面炸成半帧。

import { authHeaders } from './flowHelpers.js';
import { appendDeviceRouteQuery } from './deviceScope.js';

const API_BASE = '/api/bots';

/** 判表探测的单次超时（毫秒）。停滞路径（relay bulk stall，2026-12-23 作者报障
 *  IMG_2875）下 Image 不发 error，探测必须自带上限 —— 否则 upgrade 的 await 永不
 *  落定、首帧头像节点永挂 pending（群窗 Bot 行恒空白的直因之一）。健康路径 1.3MB
 *  精灵表在本地/局域网秒级完成，12s 上限不触碰正常面。 */
const PROBE_TIMEOUT_MS = 12000;

/** 九态键（逐字，与引擎 `BotPetConfig.StateKeys` 同序同拼写）。 */
export const PET_STATE_KEYS = Object.freeze([
  'idle',
  'listening',
  'processing',
  'nebula-busy',
  'bg-agents',
  'frozen',
  'frozen-error',
  'mic-error',
  'offline',
]);

/**
 * @typedef {Object} PetAction
 * @property {string} name  动作名（「画什么」）
 * @property {number} row   精灵表行号
 * @property {number} count 帧数（1..cols）
 * @property {number} frameMs 每帧毫秒
 * @property {boolean} once 只播一遍
 */

/**
 * @typedef {Object} BotPetConfig
 * @property {string} kind
 * @property {number} frameSize 单帧边长（素材 2 倍出图：128 ⇔ 显示 64px）
 * @property {number} baseline  帧内脚底 y
 * @property {number} cols
 * @property {number} rows
 * @property {PetAction[]} actions
 * @property {Record<string, string>} stateMap 九态键 → 动作名
 */

/**
 * @typedef {Object} BotPetEntry
 * @property {BotPetConfig} pet
 * @property {number} updatedAt
 */

/**
 * 已取过的 Bot 记录：命中即返回（`null` = 该 Bot **确实没有**形象，不是「还没取」）。
 * `version` 是取用时 Bot 的 `updatedAt`（`null` 答案同样带）—— 调用方快照版本与它
 * 不一致就说明 Bot 变了（含「无形象」→「有形象」），旧答案作废、必须重新 GET。
 * @type {Map<string, { entry: BotPetEntry|null, version: number }>}
 */
const petCache = new Map();
/** 同 Bot 的并发单飞。 @type {Map<string, Promise<BotPetEntry|null>>} */
const inflight = new Map();

/** @param {unknown} v @returns {number} */
function posInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * pet 声明的唯一校验/归一闸口。任何一条不成立 ⇒ null（= 当作没有形象，走原来的球）。
 * 判据与引擎侧 `BotPetConfig.validate` 同一套（此处是渲染前的自我防护，不是第二套规则）。
 * @param {any} raw
 * @returns {BotPetConfig|null}
 */
export function normalizePet(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (String(raw.kind || '') !== 'pet') return null; // 本期唯一种类（人形集未做）
  const frameSize = posInt(raw.frameSize);
  const cols = posInt(raw.cols);
  const rows = posInt(raw.rows);
  if (!frameSize || !cols || !rows) return null;
  const baseline = Number(raw.baseline);
  if (!Number.isFinite(baseline) || baseline < 0) return null;

  const seen = new Set();
  /** @type {PetAction[]} */
  const actions = [];
  for (const a of Array.isArray(raw.actions) ? raw.actions : []) {
    if (!a || typeof a !== 'object') continue;
    const name = String(a.name || '').trim();
    const row = Number(a.row);
    const count = posInt(a.count);
    const frameMs = posInt(a.frameMs);
    if (!name || seen.has(name)) continue;
    if (!Number.isFinite(row) || row < 0 || row >= rows) continue;
    if (!count || count > cols || !frameMs) continue;
    seen.add(name);
    actions.push({ name, row: Math.floor(row), count, frameMs, once: a.once === true });
  }
  if (actions.length === 0) return null;

  /** @type {Record<string, string>} */
  const stateMap = {};
  const rawMap = raw.stateMap && typeof raw.stateMap === 'object' ? raw.stateMap : {};
  for (const k of Object.keys(rawMap)) {
    const key = String(k).trim();
    const val = String(rawMap[k] == null ? '' : rawMap[k]).trim();
    // 映射到未声明动作的条目直接丢弃 —— 与引擎 validate 的拒收同义，只是降级而非报错。
    if (key && val && seen.has(val)) stateMap[key] = val;
  }

  return { kind: 'pet', frameSize, baseline, cols, rows, actions, stateMap };
}

/**
 * 按 botId 取形象声明。
 * - 命中缓存直接返回（含 `null` 这一「确实没有形象」的答案）；`opts.version`（调用方
 *   手里 Bot 快照的 `updatedAt`）与缓存记录版本不一致 ⇒ 视为过期，强制重取；
 * - 404 / 网络失败**不写缓存**，下一轮还会再问（Bot 可能是刚被删、也可能是断线）；
 * - `force` = 配置或表刚更新（调用方已经知道 `updatedAt` 变了）。
 * @param {string} botId
 * @param {{ force?: boolean, version?: number }} [opts]
 * @returns {Promise<BotPetEntry|null>}
 */
export function fetchBotPet(botId, opts = {}) {
  const id = String(botId || '');
  if (!id) return Promise.resolve(null);
  const ver = Number(opts.version) || 0;
  const cached = petCache.get(id);
  const stale = !!cached && ver > 0 && cached.version !== ver;
  if (!opts.force && !stale && cached) return Promise.resolve(cached.entry || null);
  if (!opts.force && !stale) {
    const pending = inflight.get(id);
    if (pending) return pending;
  }
  const job = (async () => {
    try {
      const res = await fetch(`${API_BASE}/${encodeURIComponent(id)}`, {
        method: 'GET',
        // 同源默认（same-origin）就会带上 cookie；显式的 Authorization 由
        // authHeaders 提供 —— 与 botMode 的读腿同一套鉴权面。
        headers: { ...authHeaders() },
      });
      if (!res.ok) return null; // Bot 不在 / 鉴权未过：不落缓存
      const data = await res.json().catch(() => null);
      const bot = data && data.bot ? data.bot : null;
      if (!bot) return null;
      const pet = normalizePet(bot.pet);
      const botUpdatedAt = Number(bot.updatedAt) || 0;
      const entry = pet ? { pet, updatedAt: botUpdatedAt } : null;
      petCache.set(id, { entry, version: botUpdatedAt });
      return entry;
    } catch {
      return null; // fetch 抛错同样不落缓存
    } finally {
      inflight.delete(id);
    }
  })();
  inflight.set(id, job);
  return job;
}

/**
 * 精灵表地址。`updatedAt` 变了 ⇒ URL 变了 ⇒ 浏览器不会拿旧表（表资源是
 * `private, no-cache`，但 `?v=` 让「同一 Bot 换了表」这件事在 CSS 侧立即可见）。
 *
 * 设备路由（2026-12-23 作者报障 IMG_2887 修复）：本地址的请求面是 `new Image()`
 * （loadPetSheetImage）——**绕过** window.fetch 设备拦截器（deviceScope.js 只拦
 * fetch），是全站唯一不带 `?device=` 的头像类请求 ⇒ 设备作用域面（手机经 relay）
 * 上表/静态形象请求失配，upgrade 静默保持首帧回落节点，「消息列表看不到动态头像」
 * （桌面直连 no-op，零回归）。与其他头像面（上传图 uploadedAvatarUrl / 好友头像
 * appendDeviceQuery）同一路由规则，单点收敛在本构造器（含 static 形象腿与未来消费方）。
 * @param {string} botId
 * @param {number} [updatedAt]
 * @returns {string}
 */
export function petSheetUrl(botId, updatedAt = 0) {
  const id = String(botId || '');
  if (!id) return '';
  const v = Number(updatedAt) > 0 ? Math.floor(Number(updatedAt)) : 0;
  return appendDeviceRouteQuery(`${API_BASE}/${encodeURIComponent(id)}/pet/sheet.png?v=${v}`);
}

/**
 * 静态形象地址（与动态精灵表同版本，同一份 `updatedAt` 版本键）。
 * 插件 `pet_apply.py` 与动态精灵表一起写回 `static.png`；Bot 更新 ⇒ `updatedAt`
 * 变 ⇒ URL 变 ⇒ 浏览器缓存自然失效（同 sheet 的 `?v=` 语义）。
 * @param {string} botId
 * @param {number} [updatedAt]
 * @returns {string}
 */
export function petStaticUrl(botId, updatedAt = 0) {
  const id = String(botId || '');
  if (!id) return '';
  const v = Number(updatedAt) > 0 ? Math.floor(Number(updatedAt)) : 0;
  return appendDeviceRouteQuery(`${API_BASE}/${encodeURIComponent(id)}/pet/static.png?v=${v}`);
}

/**
 * 载入并**保活**精灵表 Image（小尺寸清晰批 2026-12-23）：渲染面（botAvatar.js）要把
 * 解码位图烘进 canvas 做高质量预缩，所以本层把 Image 本体（不只是 200/404 布尔）
 * 交给渲染面。路由是 `private, no-cache` 且无 ETag —— 每次新建 Image 都会整表重拉
 * （Mashiro 表实测 1.2MB），因此探测与烘焙**必须**共用同一次加载。
 * 停滞路径（relay bulk stall，2026-12-23 作者报障 IMG_2875）Image 不发 error：无超时
 * 则 upgrade 的 await 永不落定、首帧节点永挂 pending。超时按「表不可用」（null）处理。
 * @param {string} url
 * @returns {Promise<HTMLImageElement|null>}
 */
function loadPetSheetImage(url) {
  return new Promise((resolve) => {
    if (!url) {
      resolve(null);
      return;
    }
    let done = false;
    const img = new Image();
    /** 单飞落定闸（load/error/超时三路只取第一发）。 */
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

/**
 * 判表是否存在（200 才算有）。共享加载里的 Image 随后设成 CSS 背景是命中。
 * 用 `Image` 而不是 `HEAD`：路由是 GET-only 的字节腿，且渲染面本来就要这份字节。
 * @param {string} url
 * @returns {Promise<boolean>}
 */
export function probePetSheet(url) {
  return loadPetSheetImage(url).then((img) => !!img);
}

/**
 * 共享解码缓存（B2 头像面）：同一 Bot 的头像可能同时出现在对话窗头与消息列表行
 * —— 每枚头像各调一次会重复建 Image / 重拉整表。本函数把「同一 URL 的加载」收敛成
 * 一次共用的 Promise（值 = 已解码 Image，探测与烘焙共用）；落定为 **null（404 或停滞
 * 超时）不钉死缓存** —— 条目就地作废，下一轮渲染可重探（停滞路径自愈后无需整页
 * 刷新即可升级；同 URL 的 `?v=` 版本变更仍会自然换键重探）。并发期（Promise 未
 * 落定）依旧共享，同一瞬间的多枚头像不会各打一发。
 * @type {Map<string, Promise<HTMLImageElement|null>>}
 */
const sheetImages = new Map();

/**
 * @param {string} url
 * @returns {Promise<HTMLImageElement|null>}
 */
export function petSheetImageShared(url) {
  const key = String(url || '');
  if (!key) return Promise.resolve(null);
  const hit = sheetImages.get(key);
  if (hit) return hit;
  const job = loadPetSheetImage(key).then((img) => {
    if (!img) sheetImages.delete(key); // null 不钉死：下一轮渲染可重探（自愈/补表）
    return img;
  });
  sheetImages.set(key, job);
  return job;
}

/**
 * @param {string} url
 * @returns {Promise<boolean>}
 */
export function probePetSheetShared(url) {
  return petSheetImageShared(url).then((img) => !!img);
}

/**
 * 静态形象的共享探测（与精灵表同一张 URL 键的缓存表：URL 带 `?v=`，版本变 ⇒
 * 新键 ⇒ 自动重新探测；旧版本的 true/false 不会污染新版本）。
 * @param {string} url
 * @returns {Promise<boolean>}
 */
export function probePetStaticShared(url) {
  return probePetSheetShared(url);
}

/**
 * 九态键 → 要播的动作。两层语义（动作名 = 画什么；stateMap = 何时播）在这里合流：
 *   该态有映射且动作存在 ⇒ 它；否则 ⇒ idle 动作；连 idle 都没有 ⇒ null（不显示宠物）。
 * 返回的是**副本**，渲染面可以放心持有/改索引，动不到 pet 声明。
 * @param {BotPetConfig|null|undefined} pet
 * @param {string} stateKey
 * @returns {PetAction|null}
 */
export function resolvePetAction(pet, stateKey) {
  if (!pet || !Array.isArray(pet.actions) || pet.actions.length === 0) return null;
  const byName = new Map(pet.actions.map((a) => [a.name, a]));
  const map = pet.stateMap && typeof pet.stateMap === 'object' ? pet.stateMap : {};
  const mapped = map[stateKey];
  const hit = (mapped && byName.get(String(mapped))) || byName.get('idle') || null;
  return hit ? { ...hit } : null;
}

/** @param {string} [botId] 省略 = 整表清空（登出 / 测试夹具） */
export function clearPetCache(botId) {
  if (botId) {
    const id = String(botId);
    petCache.delete(id);
    inflight.delete(id);
    const prefix = `${API_BASE}/${encodeURIComponent(id)}/pet/`;
    for (const k of [...sheetImages.keys()]) {
      if (k.startsWith(prefix)) sheetImages.delete(k);
    }
    return;
  }
  petCache.clear();
  inflight.clear();
  sheetImages.clear();
}
