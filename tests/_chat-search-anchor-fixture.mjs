// _chat-search-anchor-fixture.mjs — 聊天检索验收件的共用底座（批1 复审打回补强，2026-12-12）
//
// 两件事必须三份用例（b0 / b1 / 跨会话）**同源**，否则各测各的、mock 与真后端漂移：
//
// ① `answerLocateAnchor()` —— 按 **Scala 真实语义**实现 `locateHistoryAnchor` 的应答：
//    带 `mid` ⇒ 只走身份腿（`mid` 精确 → 角色+指纹+≤2000ms 容差），未命中即
//    `found=false`；**不回落** textPrefix 腿。只有没带 `mid` 的请求才走批0 的
//    textPrefix 兼容腿（`lastIndexWhere` 语义：取最后一条命中）。页面窗口按
//    `WsSessionChatHandlers.handleLocateHistoryAnchor` 的 `currentOffset` 分支：
//      · `currentOffset` 在场且 `idx < curOff && curOff - max(0, idx-10) <= MaxHistoryPage`
//        ⇒ `replace=false`（**前置补页**：before=curOff，startIdx=max(0, idx-10)，limit=curOff-startIdx）；
//      · 否则 ⇒ `replace=true`（窗口 max(idx+25,50) .. idx-25，limit=min(Max, max(50, endIdx-startIdx))）。
//    旧夹具永远回 `replace=true`，于是「前置补页」这条真路径根本没被跑到——复审打回的
//    高亮不可见正是**只**在这条路径上出现。
//
// ② `flashMetrics()` / `waitFlashVisible()` / `flashStillVisible()` —— 「跳转成功」的
//    判据不再只是「`.search-hit-flash` 存在」，而是：目标行 `rect` **完整落在聊天滚动
//    容器可视区内**，且 1.5s 后仍在。行存在但停在视口外 5500px 属于**没跳过去**。

/** `WsSessionChatHandlers.MaxHistoryPage`（私有常量，逐字对齐）。 */
export const MAX_HISTORY_PAGE = 500;

const norm = (s) => String(s ?? '').replace(/[^\p{L}\p{Nd}]/gu, '').toLowerCase();

function roleOk(row, role) {
  if (!role) return true;
  return role === 'user' ? row.type === 'user' : row.type !== 'user';
}

/** mid 容差腿：角色相同 + 指纹相同 + |Δts| ≤ 2000ms（`SessionStore.locateUiMessageIndexByMid`）。 */
function matchByMid(dataset, wantMid, parseMid, midOfRow) {
  const exact = dataset.findIndex((m) => midOfRow(m) === wantMid);
  if (exact >= 0) return { idx: exact, canonical: wantMid };
  const want = parseMid(wantMid);
  if (!want) return { idx: -1, canonical: '' };
  let best = -1;
  let bestDelta = Infinity;
  dataset.forEach((m, i) => {
    const cand = parseMid(midOfRow(m));
    if (!cand || cand.role !== want.role || cand.fingerprint !== want.fingerprint) return;
    const delta = Math.abs(cand.ts - want.ts);
    if (delta <= 2000 && delta < bestDelta) { best = i; bestDelta = delta; }
  });
  return best >= 0 ? { idx: best, canonical: midOfRow(dataset[best]) } : { idx: -1, canonical: '' };
}

/** 旧 textPrefix 腿：先要求时间戳也相同，再放宽（与批0 夹具一致）。
 *  **取最后一条命中**——Scala `SessionStore.locateUiMessageIndex` 用的是 `lastIndexWhere`
 *  （`SessionStore.scala:3245-3253`），取首条会把命中带到更早的同文案行。
 *  `textMatcher` 可覆盖正文比对（批0 需要保留 `B0_BACKEND=prefix` 的「压平形态」对照腿）。
 *
 *  历史消息检索图片修复批（2026-12-21）夹具保真修正：真后端 `locateUiMessageIndex`
 *  的匹配谓词是 `roleOk && tsOk && textOk`，`textOk = normPrefix.forall(…) ⇒ **空前缀恒
 *  真**——即「只带 ts+role、不带 textPrefix」的定位（媒体卡「查看消息」腿正是这个
 *  形状）在真后端按 ts+role 落点。旧夹具 `if (!prefix) return -1` 比真后端更严，会把
 *  这条腿错判成 not-found；改为与前缀为空、ts 在场时按 ts+role 匹配（空 textMatcher
 *  默认 `includes('')` 恒真，与 Scala 同口径）。带前缀的既有用例不受影响。 */
function matchByPrefix(dataset, msg, textMatcher) {
  const prefix = String(msg.textPrefix || '');
  const ts = Number(msg.ts) || 0;
  if (!prefix && ts <= 0) return -1;
  const sameText = textMatcher || ((m) => norm(m.text).includes(norm(prefix)));
  // `lastIndexWhere` 语义：扫到底、留最后一条命中。
  const lastAt = (requireTs) => dataset.reduce((acc, m, i) => {
    if (!roleOk(m, msg.role)) return acc;
    if (requireTs && !(ts > 0 && m.timestamp === ts)) return acc;
    return sameText(m) ? i : acc;
  }, -1);
  const strict = ts > 0 ? lastAt(true) : -1;
  return strict >= 0 ? strict : lastAt(false);
}

/**
 * 定位腿应答（真语义）。`midApi` 由调用方注入（`messageIdentity.js` 的 `parseMid` /
 * `midOfMessage`），避免本模块反向依赖 web 资源路径。
 * @returns {{frame: object, mode: 'replace'|'prepend', idx: number, window?: object}}
 */
export function answerLocateAnchor(msg, dataset, midApi, opts = {}) {
  const { parseMid, midOfMessage } = midApi;
  const base = { type: 'historyAnchorResult', sessionId: msg.sessionId, requestId: msg.requestId };
  let idx = -1;
  let canonical = '';
  const wantMid = String(msg.mid || '');
  if (wantMid) {
    // 带 mid ⇒ 身份腿是**唯一**裁决者：未命中即 `found=false`，**不回落** textPrefix
    // 腿（与 `WsSessionChatHandlers.shouldUseTextFallback` 逐字同语义，三审打回项）。
    const hit = matchByMid(dataset, wantMid, parseMid, midOfMessage);
    idx = hit.idx;
    canonical = hit.canonical;
  } else {
    // 没带 mid（旧客户端 / 其它入口）才走批0 的 textPrefix 兼容腿。
    idx = matchByPrefix(dataset, msg, opts.textMatcher);
  }
  if (idx < 0) return { frame: { ...base, found: false }, mode: 'not-found', idx: -1 };

  const total = dataset.length;
  const curOff = Number.isFinite(msg.currentOffset) ? Number(msg.currentOffset) : null;
  let win;
  if (curOff !== null && idx < curOff && (curOff - Math.max(0, idx - 10)) <= MAX_HISTORY_PAGE) {
    const startIdx = Math.max(0, idx - 10);
    win = { replace: false, before: curOff, startIdx, endIdx: curOff };
  } else {
    const endIdx = Math.min(total, Math.max(idx + 25, 50));
    const startIdx = Math.max(0, idx - 25);
    win = { replace: true, before: Math.min(endIdx, total), startIdx, endIdx: Math.min(endIdx, total) };
  }
  const frame = {
    ...base, found: true, index: idx, total, replace: win.replace,
    ...(canonical ? { mid: canonical } : {}),
    page: {
      type: 'historyPage', sessionId: msg.sessionId,
      messages: dataset.slice(win.startIdx, win.endIdx),
      offset: win.startIdx, total, hasMore: win.startIdx > 0, status: 'ok',
    },
  };
  return { frame, mode: win.replace ? 'replace' : 'prepend', idx, window: win };
}

/** 聊天滚动容器 + 指定行的几何读数（页面侧执行；`selector` 缺省取高亮行）。 */
export async function rowMetrics(page, selector = '.search-hit-flash') {
  return page.evaluate((sel) => {
    const row = document.querySelector(sel);
    const chat = document.querySelector('#chat');
    if (!row || !chat) return { hasFlash: !!row, hasChat: !!chat, selector: sel };
    const rr = row.getBoundingClientRect();
    const cr = chat.getBoundingClientRect();
    const inside = rr.height > 0 && rr.top >= cr.top - 0.5 && rr.bottom <= cr.bottom + 0.5;
    return {
      hasFlash: true,
      hasChat: true,
      selector: sel,
      rowKey: row.getAttribute('data-mid') || row.getAttribute('data-key') || '',
      row: { top: Math.round(rr.top), bottom: Math.round(rr.bottom), height: Math.round(rr.height) },
      container: {
        top: Math.round(cr.top), bottom: Math.round(cr.bottom), height: Math.round(cr.height),
        scrollTop: Math.round(chat.scrollTop), clientHeight: chat.clientHeight,
        scrollHeight: chat.scrollHeight,
      },
      inside,
      rowText: (row.textContent || '').replace(/\s+/g, ' ').slice(0, 60),
    };
  }, selector);
}

export const flashMetrics = (page) => rowMetrics(page, '.search-hit-flash');

/** 等「高亮行完整落在聊天容器可视区内」，返回耗时与该刻读数。
 *  超时时返回**最后一次行在场时的读数**（行可能因为高亮有时限而消失——那本身就是
 *  「跳到了屏幕外」的症状，读数不能丢成 `hasFlash:false` 而看不出几何事实）。 */
export async function waitFlashVisible(page, limitMs = 3000) {
  const t0 = Date.now();
  const deadline = t0 + limitMs;
  let last = null;
  let lastPresent = null;
  while (Date.now() < deadline) {
    last = await flashMetrics(page);
    if (last.hasFlash) lastPresent = last;
    if (last.hasFlash && last.inside) return { elapsed: Date.now() - t0, metrics: last };
    await new Promise((r) => setTimeout(r, 40));
  }
  return { elapsed: null, metrics: lastPresent || last };
}

/** 1.5s 后复检：**同一行**（按 `data-mid`/`data-key` 找回，不依赖 1.8s 就消失的高亮类）
 *  是否仍在聊天容器可视区内。 */
export async function flashStillVisible(page, { rowKey = '', waitMs = 1500 } = {}) {
  await new Promise((r) => setTimeout(r, waitMs));
  const selector = rowKey ? `[data-mid="${rowKey}"]` : '.search-hit-flash';
  return rowMetrics(page, selector);
}
