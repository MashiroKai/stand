// mediaApi.js — 媒体统一索引接口适配层（媒体查看器统一索引批 P3，2026-12-18）
//
// 接口契约以定稿 §2.2 为准（只认 itemId，不接受客户端路径）：
//   GET /api/media?scope=bot|temp|ask|friend|group|device&id=<sid|convId>&before=<cursor>&limit=100
//       → { items: [{ itemId, ts, media_kind, origin, name, available }], hasMore, nextCursor, status }
//       默认 100 条、最大 500；before 游标 = (ts, ord) 的不透明编码。
//   GET /api/media/{itemId}?w=<px> → 字节流（ETag=sha256；404 未知 / 410 已知但永不可得）。
//
// 本地假数据适配层（定稿允许「后端未就绪前可切换的本地假数据适配层」）：
//   **显式开发开关 = localStorage['nf_media_mock'] === '1'（或 window.__NF_MEDIA_MOCK__ === true）**
//   默认关闭 ⇒ 永远走真接口。开关**只**在开发/演示/自测显式置位时启用，绝不自动回退：
//   真接口失败 ⇒ 抛错由游标降级到当前 DOM 项（不伪造数据）。
//   可选：localStorage['nf_media_mock_count'] 控制假数据总数（默认 250）。

export const MEDIA_MOCK_FLAG = 'nf_media_mock';
export const MEDIA_PAGE_LIMIT = 100;
export const MEDIA_PAGE_MAX = 500;

/**
 * 显式开发开关：默认关闭（生产/测试全部走真接口）。
 * @returns {boolean}
 */
export function mediaMockEnabled() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(MEDIA_MOCK_FLAG) === '1') return true;
  } catch (e) { /* storage unavailable */ }
  return !!(/** @type {any} */ (globalThis).__NF_MEDIA_MOCK__ === true);
}

/**
 * 分页列表 URL（只认 scope + id；不传路径）。
 * @param {{scope: string, id: string, before?: string, limit?: number}} q
 * @returns {string}
 */
export function buildMediaListUrl({ scope, id, before, limit }) {
  const p = new URLSearchParams();
  p.set('scope', String(scope || ''));
  p.set('id', String(id || ''));
  if (before !== undefined && before !== null && before !== '') p.set('before', String(before));
  const lim = Math.min(MEDIA_PAGE_MAX, Math.max(1, Math.floor(Number(limit) || MEDIA_PAGE_LIMIT)));
  p.set('limit', String(lim));
  return `/api/media?${p.toString()}`;
}

/**
 * 字节/缩略 URL（只认 itemId；w 可选）。
 * @param {string} itemId
 * @param {number} [w]
 * @returns {string}
 */
export function mediaItemUrl(itemId, w) {
  const base = `/api/media/${encodeURIComponent(String(itemId || ''))}`;
  const width = Number(w);
  return Number.isFinite(width) && width > 0 ? `${base}?w=${Math.floor(width)}` : base;
}

/**
 * API 行 → 画廊项（itemId 是身份；字节统一走 /api/media/{itemId}）。
 * @param {any} raw
 * @returns {any|null}
 */
function normalizeApiItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const itemId = String(raw.itemId || raw.item_id || '');
  if (!itemId) return null;
  const kindRaw = String(raw.media_kind || raw.mediaKind || '').toLowerCase();
  const kind = kindRaw === 'video' ? 'video' : (kindRaw === 'image' ? 'image' : 'image');
  return {
    itemId,
    mediaId: itemId,
    kind,
    name: String(raw.name || ''),
    ts: Number(raw.ts) || 0,
    origin: String(raw.origin || ''),
    available: raw.available !== false,
    msgKey: String(raw.msgKey || raw.msg_key || raw.mid || ''),
    // 收藏真腿接线（2026-12-20）：后端列表行在媒体本地确有独立文件时给 path
    //（本地绝对路径 = 收藏身份既有口径，favKeyOf 只认 absPath 形）。收进 favPath
    // —— **不占 item.path**：画廊显示腿仍走 /api/media/{itemId}，不因本地路径
    // 存在而切到票据/内容寻址腿。
    favPath: String(raw.path || ''),
    // 上滑循环修复批 2026-12-20：外观键（msgKey+ord）与字节身份键（sha256）随行——
    // 分页层去重（mediaCursor.dedupeIds）据此跳过「同图不同 itemId」的换键副本行。
    ord: Number(raw.ord) || 0,
    sha256: String(raw.sha256 || ''),
    src: mediaItemUrl(itemId),
    // 台账 #5591：/api/media/{itemId}（不带 w）给的就是原字节 —— 画廊「查看原图」
    // 对该类项以「原图」chip 呈现（已在本面），不再整钮消失（视频件另有画质 chip 面）。
    atOriginal: kind === 'image',
  };
}

/**
 * 拉一页媒体列表（真接口；显式开关打开时用本地假数据）。
 * @param {{scope?: string, id?: string, before?: string, limit?: number,
 *          fetchImpl?: any}} [opts]
 * @returns {Promise<{items: any[], hasMore: boolean|null, nextCursor: string, status: string}>}
 */
export async function fetchMediaPage(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const scope = String(o.scope || '');
  const id = String(o.id || '');
  const limit = Math.min(MEDIA_PAGE_MAX, Math.max(1, Math.floor(Number(o.limit) || MEDIA_PAGE_LIMIT)));
  if (!scope || !id) {
    return { items: [], hasMore: false, nextCursor: '', status: 'no-scope' };
  }
  if (mediaMockEnabled()) return mockMediaPage({ scope, id, before: o.before, limit });
  const impl = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!impl) throw new Error('media list: fetch unavailable');
  const res = await impl(buildMediaListUrl({ scope, id, before: o.before, limit }), {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (!res || !res.ok) throw new Error(`media list HTTP ${res ? res.status : 0}`);
  const body = await res.json();
  if (!body || typeof body !== 'object' || !Array.isArray(body.items)) {
    throw new Error('media list malformed');
  }
  const items = body.items
    .map(normalizeApiItem)
    .filter((it) => !!(it && it.itemId && it.available !== false));
  const hasMore = body.hasMore === true ? true : (body.hasMore === false ? false : null);
  return {
    items,
    hasMore,
    nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : '',
    status: typeof body.status === 'string' ? body.status : '',
  };
}

/** 假数据单页（只由显式开关开启；确定性、可跨页）。 */
function mockMediaPage({ scope, id, before, limit }) {
  let count = 250;
  try {
    const n = Number(localStorage.getItem('nf_media_mock_count'));
    if (Number.isFinite(n) && n > 0) count = Math.min(2000, Math.floor(n));
  } catch (e) { /* storage unavailable */ }
  const all = Array.from({ length: count }, (_, i) => mockItem(i, scope, id));
  let start = all.length;
  if (before) {
    const m = /^m:(\d+)$/.exec(String(before));
    if (m) start = Math.max(0, Math.min(all.length, Number(m[1])));
  }
  const sliceStart = Math.max(0, start - limit);
  const items = all.slice(sliceStart, start);
  return {
    items,
    hasMore: sliceStart > 0,
    nextCursor: `m:${sliceStart}`,
    status: 'mock',
  };
}

/** 假数据项（真 SVG 字节，可直接显示便于开发/截图）。 */
function mockItem(i, scope, id) {
  const ts = 1760000000000 + i * 60000;
  const itemId = `mi_mock_${String(i).padStart(4, '0')}`;
  const palette = ['steelblue', 'seagreen', 'goldenrod', 'indianred', 'mediumpurple'];
  const fill = palette[((i % palette.length) + palette.length) % palette.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" viewBox="0 0 320 220">`
    + `<rect width="320" height="220" fill="${fill}"/>`
    + `<text x="16" y="44" fill="white" font-family="sans-serif" font-size="22">MOCK ${i}</text>`
    + `<text x="16" y="76" fill="white" font-family="sans-serif" font-size="13">${String(scope)} / ${String(id)}</text>`
    + `</svg>`;
  return {
    itemId,
    mediaId: itemId,
    kind: 'image',
    name: `mock-${i}.svg`,
    ts,
    origin: 'user',
    available: true,
    msgKey: `mock:${i}`,
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
  };
}
