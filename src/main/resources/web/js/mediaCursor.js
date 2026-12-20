// mediaCursor.js — 媒体查看器全历史游标（媒体查看器统一索引批 P3，2026-12-18）
//
// 定稿 §7.2：打开时先用 DOM 项零延迟出图（previewSrc 原样复用），并行取
// `GET /api/media?scope=…&id=…&limit=100` 首页；DOM 项与 API 项按
// `(ts, ord)` / `mid` / itemId 去重合并；维护游标；距已知最早可用项 ≤10 条时预取
// 更早页；滑到已知最早且 hasMore → ensureOlder() 自动加载更早页继续滑；只有
// hasMore=false 才给「已经是第一张」边界反馈；hasMore 未知（接口未就绪/失败）不
// 误报到头。接口失败 ⇒ 退化到 DOM 项，可正常看图（不伪造数据）。
//
// 上滑循环修复批（2026-12-20）：
//   · 分页层防重复兜底 —— 分页去重键从单 itemId 扩为
//     {itemId, msgKey+ord 外观位, sha256 字节身份} 任一命中已加载集合即跳过
//     （同图换键副本行：社交 psha→真实 sha 换键先后两行 / 跨来源同字节行）；
//   · 终止守卫 —— hasMore=true 但 nextCursor 缺席、或游标不前进且无新项 ⇒ 按
//     到头收口（hasMore=false），「上滑到最早一张」必停住，不空转不重拉首页。
//
// 查看器列表只含 available:true 项（state=missing 由接口层剔除，跳过不占位）。
//
// 本模块零 DOM，可被 node --test 直接断言；lightbox.js 通过开放接口消费：
//   cursor.items / cursor.index / cursor.hasMore
//   cursor.subscribe(fn) / cursor.setIndex(i) / cursor.ensureOlder() / cursor.prefetch(i)

import { fetchMediaPage, MEDIA_PAGE_LIMIT } from './mediaApi.js';
import { MID_TS_TOLERANCE_MS } from './messageIdentity.js';

/**
 * @typedef {Object} MediaCursorOptions
 * @property {string} [scope] bot|temp|ask|friend|group|device
 * @property {string} [id] 会话 id（Bot/临时 = sid；社交 = convId）
 * @property {any[]} [domItems] 当前 DOM 项（已归一化的画廊项，含 previewSrc 等）
 * @property {number} [index] 起始下标（相对 domItems）
 * @property {number} [limit] 每页条数（默认 100，最大 500）
 * @property {(o: any) => Promise<any>} [fetchPage] 取页实现（测试注入）
 * @property {number} [prefetchWindow] 距最早项多少条内预取更早页（默认 10）
 */

const PREFETCH_WINDOW = 10;

/** 稳定时间升序（上滑循环修复批 2026-12-20：平局键对齐后端 (ts, ord, item_id)
 *  全序 —— 同秒消息/同消息多图不再按页内倒序反转，上滑序列与分页序一致）。
 *  @param {any[]} a @returns {any[]} */
function sortAsc(a) {
  return a.map((it, i) => ({ it, i }))
    .sort((x, y) => ((Number(x.it.ts) || 0) - (Number(y.it.ts) || 0))
      || ((Number(x.it.ord) || 0) - (Number(y.it.ord) || 0))
      || (String(x.it.itemId || '') < String(y.it.itemId || '') ? -1 : String(x.it.itemId || '') > String(y.it.itemId || '') ? 1 : 0)
      || (x.i - y.i))
    .map((x) => x.it);
}

/**
 * 条目身份键（重排/合并后保持当前项身份不变）。
 * @param {any} it
 * @param {WeakMap<object, string>} [domKeyMap]
 * @returns {string}
 */
function itemKey(it, domKeyMap) {
  if (!it) return '';
  if (it.itemId) return 'id:' + String(it.itemId);
  if (it.mediaId) return 'id:' + String(it.mediaId);
  if (it.msgKey && it.name) return `mk:${it.msgKey}|${it.kind || ''}|${it.name}`;
  if (it.kind || it.ts || it.name || it.path || it.src) {
    return `f:${it.kind || ''}|${Number(it.ts) || 0}|${it.name || ''}|${it.path || it.src || ''}`;
  }
  if (domKeyMap && it && typeof it === 'object') {
    const k = domKeyMap.get(it);
    if (k) return k;
  }
  return '';
}

/**
 * 条目的候选身份键集合（合并后保持当前项身份：itemId / mediaId / msgKey+kind+name /
 * 字段键 任一命中即同一项）。
 * @param {any} it
 * @param {WeakMap<object, string>} [domKeyMap]
 * @returns {string[]}
 */
function itemIdentityKeys(it, domKeyMap) {
  if (!it) return [];
  const keys = [];
  if (it.itemId) keys.push('id:' + String(it.itemId));
  if (it.mediaId) keys.push('id:' + String(it.mediaId));
  if (it.msgKey) keys.push(`mk:${it.msgKey}|${it.kind || ''}|${it.name || ''}`);
  keys.push(`f:${it.kind || ''}|${Number(it.ts) || 0}|${it.name || ''}|${it.path || it.src || ''}`);
  const fk = itemKey(it, domKeyMap);
  if (fk) keys.push(fk);
  return keys;
}

/**
 * 去重合并：API 行为基座，匹配到的 DOM 项叠加其零延迟视觉字段（src/previewSrc/
 * previewEl/onQuote/anchor 等）；未匹配的 DOM 项按 ts 插入或（无 ts）追加在尾。
 * @param {any[]} domItems
 * @param {any[]} apiItems 已按时间升序
 * @param {WeakMap<object, string>} domKeyMap
 * @returns {any[]}
 */
function mergeItems(domItems, apiItems, domKeyMap) {
  if (!apiItems.length) return domItems.slice();
  const pool = domItems.map((item, i) => ({ item, i, used: false }));
  // 两段匹配：先强身份（itemId / msgKey / 同名同类型+容差）认领，再对余项做
  // 「同类型+最近 ts」弱匹配——避免弱容差抢先吞掉后续强身份项。
  const merged = new Array(apiItems.length);
  const weak = [];
  for (let ai = 0; ai < apiItems.length; ai++) {
    const api = apiItems[ai];
    const hit = matchDom(api, pool, false);
    if (hit) { hit.used = true; merged[ai] = mergeOne(hit.item, api); }
    else weak.push(ai);
  }
  for (const ai of weak) {
    const api = apiItems[ai];
    const hit = matchDom(api, pool, true);
    if (hit) { hit.used = true; merged[ai] = mergeOne(hit.item, api); }
    else merged[ai] = api;
  }
  const unmatched = pool.filter((d) => !d.used);
  const withTs = [];
  const noTs = [];
  for (const d of unmatched) {
    if ((Number(d.item && d.item.ts) || 0) > 0) withTs.push(d.item);
    else noTs.push(d.item);
  }
  for (const item of withTs) {
    const ts = Number(item.ts) || 0;
    let pos = merged.length;
    for (let i = 0; i < merged.length; i++) {
      if ((Number(merged[i].ts) || 0) > ts) { pos = i; break; }
    }
    merged.splice(pos, 0, item);
  }
  // 无 ts 的 DOM 项 = 最新且尚未入索引的尾项：追加在尾（保留 DOM 顺序）。
  if (noTs.length) merged.push(...noTs);
  // 保证时间升序（上滑循环修复批 2026-12-20）：尾项规则只收「无 itemId 的 DOM 项」
  // —— 改前 `ts<=0` 的 API 行（归档段缺时间戳的媒体行）也被甩到尾项 = 被排到列表
  // 末尾（最新端）：上滑方向永远到不了它们（「上滑到最早一张」破洞），回滑又在新
  // 端撞见早已看过的同一组图（「重复出现同一组图片」的观感来源之一）。API 行
  // （有 itemId）按 (ts, ord, itemId) 升序正常归位，ts=0 即最早端。
  const ordered = sortAsc(merged.filter((it) => (Number(it && it.ts) || 0) > 0 || !!it.itemId));
  const tail = merged.filter((it) => !((Number(it && it.ts) || 0) > 0) && !it.itemId);
  return ordered.concat(tail);
}

/** 在未匹配 DOM 池里找与 API 行对应的项（优先最强身份，再名称+时间容差；
 *  allowTolerance=false 时跳过最后的「同类型+最近 ts」弱匹配，留给第二段）。 */
function matchDom(api, pool, allowTolerance = true) {
  if (!api) return null;
  // ① PopTool 稳定路径改写新增的加性字段 mediaId（itemId 同值）。
  if (api.itemId) {
    const byId = pool.find((d) => !d.used && d.item && (d.item.mediaId === api.itemId || d.item.itemId === api.itemId));
    if (byId) return byId;
  }
  // ② msg_key / mid 同一身份（同一消息内多图再按 kind 收窄）。
  if (api.msgKey) {
    const sameMsg = pool.filter((d) => !d.used && d.item && (d.item.msgKey === api.msgKey || d.item.mid === api.msgKey));
    const byKey = sameMsg.find((d) => !d.item.kind || d.item.kind === api.kind) || sameMsg[0];
    if (byKey) return byKey;
  }
  // ③ 同名同类型 + 时间容差内（历史载荷有 name 无 id 时）。
  if (api.name) {
    const byName = pool.find((d) => !d.used && d.item && d.item.name === api.name
      && (!d.item.kind || d.item.kind === api.kind)
      && (!(Number(d.item.ts) || 0) || !api.ts || Math.abs((Number(d.item.ts) || 0) - api.ts) <= MID_TS_TOLERANCE_MS));
    if (byName) return byName;
  }
  // ④ 同类型 + |Δts| ≤ 容差取最近（弱匹配，仅第二段允许）。
  if (allowTolerance && api.ts) {
    let best = null;
    let bestDiff = Infinity;
    for (const d of pool) {
      if (d.used || !d.item) continue;
      if ((d.item.kind || '') !== api.kind) continue;
      const dts = Number(d.item.ts) || 0;
      if (!dts) continue;
      const diff = Math.abs(dts - api.ts);
      if (diff <= MID_TS_TOLERANCE_MS && diff < bestDiff) { best = d; bestDiff = diff; }
    }
    if (best) return best;
  }
  return null;
}

/** DOM 项 + API 行合并：API 给身份/字节地址，DOM 给零延迟视觉字段。 */
function mergeOne(dom, api) {
  const out = { ...api, ...dom };
  // API 身份字段为准。
  if (api.itemId) out.itemId = api.itemId;
  out.mediaId = api.itemId || dom.mediaId || '';
  out.kind = api.kind || dom.kind;
  out.msgKey = dom.msgKey || api.msgKey || '';
  out.ts = Number(dom.ts) || Number(api.ts) || 0;
  out.name = dom.name || api.name || '';
  out.available = true;
  // 台账 #5591：合并项的画面是 DOM 自己的视觉源（多为压缩预览，零延迟腿）——
  // 「已在展示原字节」不成立，API 行的 atOriginal 不得漏进合并项；否则「查看原图
  // N MB」会错落成「原图」chip（原件资格仍由该项自己的 originalSize/fetchOriginal
  // /path 判）。
  out.atOriginal = false;
  // DOM 已水合的视觉源优先（零延迟）；DOM 无 src 才落到接口字节地址。
  if (!out.src) out.src = api.src || dom.src || '';
  if (!out.previewSrc && dom.previewSrc) out.previewSrc = dom.previewSrc;
  if (dom._anchorEl) out._anchorEl = dom._anchorEl;
  return out;
}

/**
 * 创建全历史游标。立即启动首页拉取（ready 可 await）；失败自动降级到 DOM 项。
 * @param {MediaCursorOptions} opts
 */
export function createMediaCursor(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const scope = String(o.scope || '');
  const id = String(o.id || '');
  const limit = Math.min(500, Math.max(1, Math.floor(Number(o.limit) || MEDIA_PAGE_LIMIT)));
  const fetchPage = typeof o.fetchPage === 'function' ? o.fetchPage : fetchMediaPage;
  const prefetchWindow = Number.isFinite(Number(o.prefetchWindow)) ? Math.max(0, Number(o.prefetchWindow)) : PREFETCH_WINDOW;
  /** @type {WeakMap<object, string>} */
  const domKeyMap = new WeakMap();
  const domItems = (Array.isArray(o.domItems) ? o.domItems : []).filter(Boolean).slice();
  domItems.forEach((it, i) => { if (it && typeof it === 'object') domKeyMap.set(it, `dom:${i}:${it.kind || ''}:${it.src || it.path || ''}`); });

  const initialIndex = Math.max(0, Math.min(domItems.length - 1, Math.floor(Number(o.index) || 0)));
  /** @type {any[]} */ let items = domItems.slice();
  /** @type {any[]} */ let apiItems = [];
  let index = domItems.length ? initialIndex : 0;
  /** @type {boolean|null} */ let hasMore = null;
  let nextCursor = '';
  let status = 'loading'; // 'loading' | 'ready' | 'error'
  let loaded = false;
  let loadingOlder = false;
  /** @type {Promise<boolean>|null} */ let olderPromise = null;
  let disposed = false;
  /** @type {Set<(evt: {reason: string}) => void>} */
  const subs = new Set();

  function notify(reason) {
    if (disposed) return;
    for (const fn of [...subs]) {
      try { fn({ reason: reason || 'update' }); } catch (e) { /* subscriber must not break cursor */ }
    }
  }

  function rebuild() {
    const current = items[index] || null;
    items = mergeItems(domItems, apiItems, domKeyMap);
    if (!items.length) { index = 0; return; }
    if (current) {
      // 身份保值：DOM 项合并后获得 itemId，主键可能从 msgKey/字段键升为 itemId ——
      // 取任一候选身份键交集命中即同一项。
      const curKeys = itemIdentityKeys(current, domKeyMap);
      const found = items.findIndex((it) => {
        const ks = itemIdentityKeys(it, domKeyMap);
        return ks.some((k) => curKeys.includes(k));
      });
      if (found >= 0) { index = found; return; }
      const curKey = itemKey(current, domKeyMap);
      if (curKey) {
        const found2 = items.findIndex((it) => itemKey(it, domKeyMap) === curKey);
        if (found2 >= 0) { index = found2; return; }
      }
    }
    index = Math.max(0, Math.min(items.length - 1, index));
  }

  /**
   * 分页层防重复键集合（上滑循环修复批 2026-12-20）。「同一张图的换键副本行」
   * （如社交未镜像 psha 占位行 → 镜像落盘后的真实 sha 行：不同 itemId、同
   * msgKey/ord；或跨来源同字节行：不同 msgKey、同 sha256）在任一身份维度命中
   * 已加载集合即跳过：itemId（行主键）/ `ap:<msgKey>|#<ord>`（外观位：同一消息
   * 同一附件位只应有一行）/ `sha:<sha256>`（字节身份）。
   * @param {any} it
   * @returns {string[]}
   */
  function itemDedupeKeys(it) {
    const keys = [];
    if (!it || typeof it !== 'object') return keys;
    const id = String(it.itemId || '');
    if (id) keys.push('id:' + id);
    const mk = String(it.msgKey || '');
    if (mk) keys.push(`ap:${mk}|#${Number(it.ord) || 0}`);
    const sha = String(it.sha256 || '');
    if (sha) keys.push('sha:' + sha);
    return keys;
  }

  function dedupeIds(list) {
    const seen = new Set();
    for (const x of apiItems) {
      for (const k of itemDedupeKeys(x)) seen.add(k);
    }
    const out = [];
    for (const it of list) {
      const ks = itemDedupeKeys(it);
      // 无任何身份键的行不可去重也不可追溯：跳过（旧行为同样丢弃无 itemId 行）。
      if (!ks.length) continue;
      if (ks.some((k) => seen.has(k))) continue;
      for (const k of ks) seen.add(k);
      out.push(it);
    }
    return out;
  }

  async function loadFirst() {
    if (!scope || !id) { status = 'ready'; loaded = true; return; }
    try {
      const page = await fetchPage({ scope, id, limit });
      if (disposed) return;
      const fresh = dedupeIds(Array.isArray(page && page.items) ? page.items : []);
      apiItems = sortAsc(fresh);
      hasMore = page && page.hasMore === true ? true : (page && page.hasMore === false ? false : null);
      nextCursor = page && typeof page.nextCursor === 'string' ? page.nextCursor : '';
      status = 'ready';
      loaded = true;
      rebuild();
      notify('first');
    } catch (e) {
      if (disposed) return;
      // 接口未就绪/失败：退化到 DOM 项，hasMore 保持未知（null ⇒ 不误报到头）。
      status = 'error';
      loaded = true;
      hasMore = null;
      notify('error');
    }
  }

  function ensureOlder() {
    if (disposed) return Promise.resolve(false);
    if (hasMore === false) return Promise.resolve(false);
    if (status === 'error' && hasMore === null) return Promise.resolve(false);
    if (loadingOlder) return olderPromise || Promise.resolve(false);
    if (hasMore !== true && !nextCursor) return Promise.resolve(false);
    loadingOlder = true;
    const p = (async () => {
      try {
        const reqCursor = nextCursor;
        const page = await fetchPage({ scope, id, before: reqCursor || undefined, limit });
        if (disposed) return false;
        const fresh = dedupeIds(Array.isArray(page && page.items) ? page.items : []);
        if (fresh.length) apiItems = sortAsc(fresh).concat(apiItems);
        let more = page && page.hasMore === true ? true : (page && page.hasMore === false ? false : null);
        const newCursor = page && typeof page.nextCursor === 'string' ? page.nextCursor : '';
        // 终止守卫（上滑循环修复批 2026-12-20）：保证「上滑到最早一张」能停住，
        // 不许空转 ——
        // ① hasMore=true 但未给 nextCursor：无从继续翻页，按到头收口（否则空游标
        //    会退化成 `before=undefined` 反复重拉第一页）；
        // ② 游标未前进且本页经去重后无新项：分页无进展，按到头收口（防同一页
        //    无限重取）。
        if (more === true && !newCursor) more = false;
        if (more === true && !fresh.length && newCursor === reqCursor) more = false;
        hasMore = more;
        nextCursor = newCursor;
        status = 'ready';
        loaded = true;
        if (fresh.length) {
          rebuild();
          notify('older');
          return true;
        }
        notify('older');
        return false;
      } catch (e) {
        if (!disposed) { status = 'error'; hasMore = null; notify('error'); }
        return false;
      } finally {
        loadingOlder = false;
        olderPromise = null;
      }
    })();
    olderPromise = p;
    return p;
  }

  function prefetch(center) {
    if (disposed || hasMore !== true || loadingOlder) return;
    const c = Number(center);
    if (!Number.isFinite(c)) return;
    // 距已知最早可用项 ≤10 条 ⇒ 预取更早页。
    if (c <= prefetchWindow) void ensureOlder();
  }

  function setIndex(i) {
    const n = Number(i);
    if (!Number.isFinite(n)) return;
    if (!items.length) { index = 0; return; }
    index = Math.max(0, Math.min(items.length - 1, Math.floor(n)));
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subs.add(fn);
    return () => { subs.delete(fn); };
  }

  function dispose() {
    disposed = true;
    subs.clear();
  }

  const ready = loadFirst();

  return {
    scope,
    id,
    get items() { return items; },
    get index() { return index; },
    set index(v) { setIndex(v); },
    get hasMore() { return hasMore; },
    get status() { return status; },
    get loaded() { return loaded; },
    get loadingOlder() { return loadingOlder; },
    ready,
    subscribe,
    setIndex,
    ensureOlder,
    prefetch,
    dispose,
  };
}
