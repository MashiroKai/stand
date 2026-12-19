// chat/historyArchive.js — 分段历史归档（裁定 ⑥/⑧）前端消费的单点。
//
// 后端 WS/REST 历史响应新增五个字段（增量、向后兼容）：
//   archivedCount / lostBefore / lostBeforeUnknown / windowBaseOrdinal / archiveDegraded
// 前端只消费它们：写入 view.pagination、驱动到顶文案（遗失告知）与归档段标记；
// 分页协议（beforeIndex = pagination.offset）与上滑交互不变。

export const HISTORY_META_FIELDS = [
  'archivedCount',
  'lostBefore',
  'lostBeforeUnknown',
  'windowBaseOrdinal',
  'archiveDegraded',
];

/** 从帧 / 缓存条目里摘出归档元数据字段（缺席字段不带，供缓存与 replay 透传）。 */
export function pickHistoryMeta(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const k of HISTORY_META_FIELDS) {
    if (k in src && src[k] !== undefined) out[k] = src[k];
  }
  return out;
}

/** 把一帧历史页的归档元数据写入 view.pagination（缺字段 = 保留旧值，旧客户端/旧帧兼容）。 */
export function applyHistoryMeta(pagination, frame) {
  if (!pagination || !frame || typeof frame !== 'object') return;
  if (typeof frame.archivedCount === 'number') {
    pagination.archivedCount = frame.archivedCount;
    if (typeof frame.windowBaseOrdinal !== 'number' && pagination.windowBaseOrdinal == null) {
      pagination.windowBaseOrdinal = frame.archivedCount;
    }
  }
  if (typeof frame.windowBaseOrdinal === 'number') pagination.windowBaseOrdinal = frame.windowBaseOrdinal;
  if ('lostBefore' in frame) pagination.lostBefore = frame.lostBefore;
  if (typeof frame.lostBeforeUnknown === 'boolean') pagination.lostBeforeUnknown = frame.lostBeforeUnknown;
  if (typeof frame.archiveDegraded === 'boolean') pagination.archiveDegraded = frame.archiveDegraded;
}

/** 归档段与活跃窗口的分界全局序号（< 该序号的行来自历史归档）；未知返回 null。 */
export function archiveBelowOrdinalOf(src) {
  if (!src || typeof src !== 'object') return null;
  if (typeof src.windowBaseOrdinal === 'number') return src.windowBaseOrdinal;
  if (typeof src.archivedCount === 'number') return src.archivedCount;
  return null;
}
