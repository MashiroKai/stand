// searchQuery.js — 对话检索面的**唯一查询构造与结果形状**（聊天检索统一批2，
// 2026-12-13；scope #4630 批2「统一检索面」）。
//
// 为什么需要这个模块（批2 之前的三处各自为政）：
//   · 聊天页放大镜（js/chatSearch.js）自己拼 `/api/search/chat` 的 URL、自己从
//     `hits[].extra` 里逐个抠 `mid/full/origin/replayable`；
//   · 消息页 Bot 腿（js/socialSearchCore.js）又拼了一遍同一组参数、又抠了一遍
//     同一组字段（批0 接索引时是原样复制过去的）；
//   · 服务端应答体的合法性判据也写了两份（一份严：hits/total/indexGeneration，
//     一份只认 hits）。
// 三份同源代码必然漂移——批1 就吃过这个亏：`wrapItem` 白名单漏字段导致定位腿
// 收不到身份。所以「查询怎么构造」「命中长什么样」各自只留**一个**出口，任何
// 入口（聊天页放大镜 / 消息页搜索条 / 桌面消息面板 / 手机搜索页）都从这里过。
//
// 边界（刻意不做的事）：本模块只管**参数与形状**，不碰渲染、不碰 DOM、不碰
// 会话分组——渲染模型各入口自己那套是它们的地盘（放大镜有媒体网格，消息页有
// 会话分组），本模块一律不介入。服务端唯一入口见
// `nebflow/core/search/chat/ChatSearchSurface.scala`（同一份词汇表的 Scala 半边）。

/** 对话检索索引端点（唯一字符串常量；服务端 = ChatSearchRoutes）。 */
export const CHAT_SEARCH_PATH = '/api/search/chat';

/** 单次请求的命中上限（服务端 clamp ≤200；与 ChatSearchRoutes 同档）。 */
export const CHAT_SEARCH_MAX_LIMIT = 200;
export const CHAT_SEARCH_DEFAULT_LIMIT = 25;

/**
 * 命中承载的消息类型（与 Scala `ChatMessageIdentity.partsOf` 的承载面同一集合）。
 * kind 词汇对齐前端 messageKind（user|agent|ai|tool）——索引片只有 message|tool
 * 两档，message 的角色由 `extra.role` 投影。
 */
export const CHAT_HIT_ROLES = Object.freeze(['user', 'assistant']);

function clampLimit(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return CHAT_SEARCH_DEFAULT_LIMIT;
  return Math.min(CHAT_SEARCH_MAX_LIMIT, n);
}

/**
 * 查询构造（**唯一**构造点）：所有入口用同一个函数把「想搜什么」变成参数表。
 *
 * 服务端参数面（ChatSearchRoutes）：q / kinds / sid / since / until / limit /
 * cursor。谓词纪律（设计稿 §4.1 纪律 3）：kinds/sid/since/until 至少一个——
 * 客户端不代劳校验，缺谓词由服务端 503 触发既有回落。
 *
 * 空值一律**不发**（而不是发空串）：`q=""` 与「没有 q」在服务端的可观测行为
 * 相同，但少一个键就让 ETag/缓存键的规范化少一档歧义。
 * @param {{q?: string, kinds?: string[], sid?: string, since?: number|string|null,
 *          until?: number|string|null, limit?: number, cursor?: string}} spec
 * @returns {URLSearchParams}
 */
export function buildChatSearchParams(spec) {
  const s = (spec && typeof spec === 'object') ? spec : {};
  const params = new URLSearchParams();
  const q = String(s.q == null ? '' : s.q).trim();
  if (q) params.set('q', q);
  const kinds = (Array.isArray(s.kinds) ? s.kinds : [])
    .map((k) => String(k == null ? '' : k).trim())
    .filter(Boolean);
  if (kinds.length) params.set('kinds', kinds.join(','));
  if (s.sid) params.set('sid', String(s.sid));
  if (s.since) params.set('since', String(s.since));
  if (s.until) params.set('until', String(s.until));
  params.set('limit', String(clampLimit(s.limit)));
  if (s.cursor) params.set('cursor', String(s.cursor));
  return params;
}

/**
 * 查询 URL（首屏与续取页同一个构造点：`cursor` 只是参数之一，禁第二套拼装）。
 * @param {object} spec 同 buildChatSearchParams
 * @returns {string}
 */
export function buildChatSearchUrl(spec) {
  return `${CHAT_SEARCH_PATH}?${buildChatSearchParams(spec).toString()}`;
}

/**
 * 一条索引命中 → 客户端统一命中形状（**唯一**归一化点）。
 *
 * 字段面固定为下表，缺字段一律落到安全默认（'' / 0 / false），不抛：
 *   · `sid`/`ord`/`kind`/`ts`/`snippet`/`stableId` —— 服务端命中投影；
 *   · `role` —— 消息角色（user|assistant），渲染侧据此定气泡方向；
 *   · `mid`/`full`/`fullCapped` —— 定位腿的身份锚与「就地摊开完整原文」（批1）；
 *   · `origin`/`replayable` —— 归档段标记（构造事实，只在压缩前归档段为
 *     `archive`/false；生产路径不预判，见 spec CS-REQ-003）；
 *   · `extra` —— 原始投影（媒体/文件/链接 tab 要用它整份直渲染）。
 *
 * 为什么 `replayable` 用 `!== false` 而不是真值判断：服务端只在归档段**显式**
 * 写 false，其余情况字段缺席 = 可回放。真值判断会把缺席当 false，等于把所有
 * 生产命中打成归档（批0 的原始缺陷形态）。
 * @param {any} h
 * @returns {{sid:string, ord:number, kind:string, ts:number, snippet:string,
 *   stableId:string, role:string, mid:string, full:string, fullCapped:boolean,
 *   origin:string, replayable:boolean, extra:object}}
 */
export function normalizeChatHit(h) {
  const hit = (h && typeof h === 'object') ? h : {};
  const extra = (hit.extra && typeof hit.extra === 'object') ? hit.extra : {};
  const ord = Math.trunc(Number(hit.ord));
  const ts = Number(hit.ts);
  return {
    sid: hit.sid == null ? '' : String(hit.sid),
    ord: Number.isFinite(ord) ? ord : 0,
    kind: typeof hit.kind === 'string' && hit.kind ? hit.kind : 'message',
    ts: Number.isFinite(ts) ? ts : 0,
    snippet: typeof hit.snippet === 'string' ? hit.snippet : '',
    stableId: typeof hit.stableId === 'string' ? hit.stableId : '',
    role: typeof extra.role === 'string' ? extra.role : '',
    mid: typeof extra.mid === 'string' ? extra.mid : '',
    full: typeof extra.full === 'string' ? extra.full : '',
    fullCapped: extra.fullCapped === true,
    origin: typeof extra.origin === 'string' ? extra.origin : '',
    replayable: extra.replayable !== false,
    extra,
  };
}

/** 命中的稳定键（`stableId` 优先，缺则 `sid:ord`）——去重/分页合并的唯一键。 */
export function chatHitKey(hit) {
  const h = normalizeChatHit(hit);
  return h.stableId || `${h.sid}:${h.ord}`;
}

/**
 * 索引应答体 → 统一分页形状；**不合法即 null**（调用方据此回落旧全扫/扫描腿，
 * 而不是把畸形体当 0 命中画出去——「传输故障」与「真空结果」必须可分辨）。
 *
 * 判据（批2 单点，两个入口此前一严一松）：`hits` 数组 + `total` 数字 +
 * `indexGeneration` 字符串。服务端 ChatSearchRoutes 的应答**恒**带这三样
 * （含 degraded 分支），所以收紧判据不会误伤正常应答；`304` 由调用方在
 * 拿到应答体之前处理，不走本函数。
 * @param {any} body
 * @returns {{hits:any[], total:number, degraded:boolean, indexGeneration:string,
 *   generationChanged:boolean, nextCursor:string}|null}
 */
export function parseChatSearchBody(body) {
  if (!body || typeof body !== 'object') return null;
  if (!Array.isArray(body.hits)) return null;
  if (typeof body.total !== 'number') return null;
  if (typeof body.indexGeneration !== 'string') return null;
  return {
    hits: body.hits.map(normalizeChatHit),
    total: body.total,
    degraded: body.degraded === true,
    indexGeneration: body.indexGeneration,
    generationChanged: body.generationChanged === true,
    nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : '',
  };
}
