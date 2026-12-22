import { setHtmlTree } from './dom.js';
// popArtifacts.js — the Pop tool's chat-stream artifact faces (pop-upgrade
// batch, 2026-10-03 author ruling 「去掉card工具,然后对Pop工具进行升级」+
// 「Pop要支持一次工具调用多个Pop文件」).
//
// The backend PopTool returns its artifact payload as the tool result:
//   ___POP_JSON___{"fileRefs":…,"warnings":…,"items":[…]}
// AgentCore forwards the verbatim string as frontendContent (ToolEnd frame +
// .ui.json history), so live rendering (chat.js renderTool) and history
// replay (persistence.js) both land here — one parser, one renderer, no
// second copy of the payload contract.
//
// Two faces (the author-approved preview demo lives at demo/pop-upgrade-demo.html;
//   that path is git-ignored — `.gitignore:38` `*demo*.html` — so it is an
//   author-side preview, not a tracked deliverable):
//   - MEDIA (image / video / audio) — no Canvas tab. Several items in one call
//     render as ONE WeChat-style fan stack (2026-10-30 作者令: fixed 220×280
//     card face for every entry, `object-fit: cover`; back layers fan out
//     poker-style with slight rotate + offset, not a plain overlap): front card
//     + fanning layers to the right, the 「展开 N」 pill beside the stack on the
//     sender side (user rows: left; LLM rows: right — 三修 ①, 2026-10-06); drag
//     switches; a click
//     on the collapsed stack opens Canvas with the SHOWN (front) card — swipe
//     to the Nth card and the click opens N (复报令 2026-10-06 19:43 A-1;
//     三修 ③'s first-item face is the no-swipe case), and an
//     expanded row's whole-face click opens Canvas with THAT item (复验令
//     2026-10-06 16:47 — expanded was the last lightbox leg, and the collapsed
//     binding itself was dead on real clicks, see buildMediaStack); expand
//     flattens to one card per row at each media's OWN ratio (「收起」 re-stacks;
//     展开态不受扇形影响). A single media item
//     renders flat with no stack at all, and its whole-card click opens Canvas
//     like a file card (三修 ②, pathless inline bytes keep the lightbox zoom).
//     (canvas-media Wave2, 2026-10-05
//     author ruling OD-1 = (b): audio joins the face video already had —
//     native <audio controls> strip, ticket leg like video, no stack chrome.)
//   - FILE (documents / HTML animations / everything else) — file cards in the
//     artifact row beside the media faces: filename + a forward button whose
//     hover text is 「在 Canvas 打开」. The row carries `.row.pop-artifact`
//     (deliberately NOT `.row.tool`): turnGroup's tuck set is
//     `.row.tool` + thinking rows only, so the artifact survives the
//     turn-process collapse, and utils.countsAsRealMessage counts it like a
//     `.row.card-content` deliverable (D4 parity).
//
// Byte legs (shared FileRefs policy, one definition with the backend):
//   - `src` present  → the bytes ride in the payload (data: URI) — renders
//     with no request, replays from history.
//   - `src` absent   → the item carries its absolute path; the frontend mints
//     an /api/nf-file ticket (nfTicket.ticketUrl — the single URL builder)
//     and re-mints once on a load error. No URL is built anywhere else.
//
// Legacy history rows (the pre-batch Pop card / retired Card tool) keep their
// old render paths in chat.js / persistence.js — this module only owns the
// sentinel payload face.

import { t } from './i18n.js';
// Event names come from the registry (R3 single source): dispatch sites below
// use EVENTS.* instead of string literals.
import { EVENTS } from './events.js';
import state from './state.js';
import { escapeHtml, smartScroll, localizeToolLabel, localizeToolSummary } from './utils.js';
import { ticketUrl, reMint, ticketRejects, ticketSizeOf, videoPosterUrl } from './nfTicket.js';
// 媒体压缩批 P0（2026-12-16）：缩略宽度单源（按盒子取 ?w=）与 GIF 规则（叶子模块，零环）。
import { resolveThumbWidth, thumbWidthForPath, formatBytes } from './mediaThumbWidth.js';
// 跨机 Pop 批（2026-11-29）：远端引用件的媒体水合腿——每次渲染回来源设备重验
// 授权/新鲜度后取新鲜 pickup 落点（叶子模块，零环）。
import { popReadRemote } from './popRemoteRead.js';
// 媒体点击统一批（P16 · 2026-11-11 作者令「电脑端的媒体统一都是canvas打开，手机端
// 的媒体统一都是直接打开」）：媒体点击分流单点（手机系统直开 / 桌面 Canvas / 灯箱兜底）。
import { routeMediaClick, mediaKind } from './mediaOpenRoute.js';
// 手机层兜底面返回键（弹窗退场批同款注入器）：openMediaLightbox 成为手机层
// 「直开链全尽空」的罕见兜底面后，同样不吃「桌面弹层原样弹出」的例外。
// imgdoor 二次加载批（2026-10-24）：图片脸字节进 nfFileCache 账本——预览取数即入账，
// Canvas 打开账本命中零取数（预览 + 打开 = 恰一次网络抓取）。账本模块只 import
// state/branding，本边不成环。nfViewerSource = 取字节单点（手机端长按退役批的
// footer 下载键同腿复用，零新增取字节路）。
import { nfViewerUrl, nfCacheDrop, nfViewerSource, previewWidth } from './nfFileCache.js';
// mobile-download 批（2026-11-18 作者令）：下载落点单点——手机层的媒体/文件下载键
// 统一经此选路（图片/视频→系统分享→相册；其它→分享「存储到文件」；能力不支持→原下载
// + 落点提示）；桌面层逐字保留原行为。
import { saveFileBlob, notifyLanding } from './downloadSave.js';
// quote-message 一期（2026-10-09）：用户媒体/文件卡行挂消息 id + 右键「引用」。
// 摘要 = [图片]/[文件] 文件名（spec §2.5 表）。挂点在本 builder ⇒ live 发送、
// 历史恢复（persistence.buildUserAttachmentRows）、attachmentsSaved 原位重渲
// （patchUserMediaRow 走 replaceWith ⇒ 重建后仍带 id/菜单）三路同构。
import { attachQuoteMenu, nextChatMsgId, createMsgQuoteButton, quoteMenuItemForRow } from './msgQuote.js';
// Pop 文件卡右键菜单（pop-file-card-ctx 批 2026-12-01 作者令「支持右键复制路径…
// 支持在所在设备的文件浏览器打开」）：菜单壳 = 全站通用 showPopupMenu（手机层
// 自动变全屏动作表）；「在文件管理器打开」的 REST 单点 = revealPath.js（canvas
// 页签同一份，含远端 device 腿）。两模块都不回 import 本文件（零环）。
import { showPopupMenu, showAnchoredMenu } from './contextMenu.js';
import { isMobileInteractionLayer } from './messageLongPress.js';
import { revealCapability, revealNow, revealProbe, revealRefusalText, REVEAL_LABEL_KEY } from './revealPath.js';
// footer 信息条族（手机端长按退役批 2026-10-31 作者令）：媒体行 footer 与文本
// 消息底部信息条同族徽章（时间 + 常用操作），durationBadges 是唯一 builder。
// 消息条目统一批 2026-11-18：叠卡 footer 分态与附件区容器的基座单点（chatItem.js）。
import { attachmentArea, stackCardFooter, stackGroupFooter } from './chatItem.js';
// 消息行**唯一装配器**（作者令 2026-12-12 批3）：bot 窗 Pop/媒体交付行改由它装配
// （行壳 / 气泡 / 附件区 / footer 归属 / 叠卡展开态监听单点）。依赖方向单向：
// popArtifacts → messageRow；messageRow **不**回头 import 本文件（防环）。
import { messageRow } from './chat/messageRow.js';
// Pop 交付行 footer 星标收藏（pop-favorite-star 批 2026-12-01 作者令「pop 的文件 以及
// 图片视频 都可以直接收藏 不需要点开 在 footer 加一个星星的收藏按钮就行」）：星钮构建、
// 星态与写链单点在 popFavoriteStar.js（叶子模块，零环）——本处只装配。
import { createPopFavoriteStarButton } from './popFavoriteStar.js';
// Pop 交付卡 footer 批（作者令 2026-11-01 16:19）：行引用描述符的 senderName
// 与 AI 文本行同源（rootName.js 叶子模块，零环风险）。
import { rootDisplayName } from './rootName.js';
// 叠卡封面内容感知取景批（作者令 2026-11-01 21:40 ①）：收拢卡脸 cover 裁剪
// 改显著区域滑窗择优（熵/方差/边缘密度 + 截图类顶部偏置，按 src 缓存，失败
// 回落几何中心）。叶子模块（零 import）不成环；只挂叠卡收拢层，平铺/展开行
// （contain 真实比）与视频脸零感知。
import { applySmartCrop } from './smartCrop.js';
// 视频内容封面（video-cover 批 2026-11-05）：视频面在出帧前不许是黑块/灰块。
// 叶子模块（只 import dom.js）⇒ 零环。
import { attachVideoCover } from './videoCover.js';
// 叠卡共用手势模块（问卡叠卡与 Pop 叠卡共用同一套手势逻辑）。
import { attachStackSwipe, stackTarget } from './gesture/stackSwipe.js';

export const POP_SENTINEL = '___POP_JSON___';

/** Window-role motion switch (UI-G, author 2026-10-03 19:59 ruling). Read
 *  through the view that owns the row, falling back to the active view — this
 *  module renders for both the main window and the subagent popups (history
 *  replay targets whichever view is active), so it must not hard-code one.
 *  The decision itself lives in chatView.js (`isMainWindow` →
 *  `view.motionEnabled`); this module only consumes it, so popArtifacts.js
 *  keeps its existing dependency direction (no chatView.js import edge). */
function motionEnabled(view) {
  const v = view || (state.getActiveView ? state.getActiveView() : null);
  return typeof v?.motionEnabled === 'function' ? v.motionEnabled() : true;
}

/** True when a tool result IS a Pop artifact payload (position 0 — legacy
 *  pre-2026-12-16 URL results were plain text and never match). */
export function isPopPayload(content) {
  return typeof content === 'string' && content.startsWith(POP_SENTINEL);
}

/** Parse the payload JSON. The truncated-preview shape (a persisted-output
 *  window) yields null — callers fall back to the safe placeholder paths. */
export function parsePopPayload(content) {
  if (!isPopPayload(content)) return null;
  try {
    const p = JSON.parse(content.substring(POP_SENTINEL.length));
    return Array.isArray(p.items) ? p : null;
  } catch {
    return null;
  }
}

/** The click-to-open path shared by the file-card face and search results —
 *  moved here from chat.js (chat.js re-exports it) so popArtifacts cannot
 *  import chat.js (that would close chat.js → popArtifacts → chat.js).
 *
 *  跨机 Pop 批（2026-11-29）：远端引用件（payload item 带 device/remotePath）
 *  的 `filePath` 是**本机 pickup 副本**——页签身份恒用 pickup（PointerPickup
 *  幂等键按 (deviceId, path) 哈希 ⇒ 同路径不同来源天然不同页签，任何 dedupe
 *  版本下都不串源）；`srcPath` + `device` 保来源身份，打开/刷新回到来源设备
 *  重验授权与新鲜度（openOptimisticFile 的 device 腿），绝不把 pickup 冒充
 *  原件路径。本地件四参缺省 ⇒ detail 形态与改前逐字节同值。 */
export function openPopArtifact(filePath, title, device, srcPath, project) {
  // URL card / legacy URL row (2026-12-16 URL card batch): clicking the card
  // opens the Canvas iframe tab via the same single workspace-open-item point
  // (detail shape = the retired WS popFile push: id `url:<url>`, itemType url).
  // Only a human click reaches here — nothing opens this tab by itself.
  if (!device && typeof filePath === 'string' && /^https?:\/\//i.test(filePath.trim())) {
    const url = filePath.trim();
    const label = title || url;
    window.dispatchEvent(new CustomEvent(EVENTS.WORKSPACE_OPEN_ITEM, {
      detail: { id: 'url:' + url, itemType: 'url', title: label, url, pinned: true },
    }));
    return;
  }
  const sourcePath = srcPath || filePath;
  const fileName = sourcePath.split(/[\\/]/).pop() || sourcePath;
  const remote = !!device && !!srcPath;
  /** @type {{id: string, title: string, itemType: string, content: string,
   *   absPath: string|null, pinned: boolean, optimisticOpen: boolean, project?: any,
   *   path?: string, device?: string, remotePath?: string,
   *   pointer?: {device: string, path: string}}} */
  const detail = {
    id: remote ? `remote:${device}:${sourcePath}` : 'file:' + filePath,
    title: title || fileName,
    // Local files need the empty-type dispatch contract: Canvas then reads the
    // bytes through pop.readFile / the ticketed optimistic opener. A guessed
    // Markdown/image type with empty content bypasses both paths and renders blank.
    itemType: remote ? (/\.(md|markdown)$/i.test(sourcePath) ? 'markdown' : /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(sourcePath) ? 'image' : '') : '',
    content: '',
    absPath: remote ? null : filePath,
    pinned: true,
    optimisticOpen: true,
    ...(project ? { project } : {}),
  };
  if (remote) {
    detail.optimisticOpen = false;
    detail.path = sourcePath;
    detail.device = device;
    detail.remotePath = sourcePath;
    detail.pointer = { device, path: sourcePath };
  }
  window.dispatchEvent(new CustomEvent(EVENTS.WORKSPACE_OPEN_ITEM, { detail }));
}

/** The openable-artifact predicate shared with the search results click —
 *  array-aware for the batch face (a search hit opens the FIRST file of the
 *  batch). Legacy 'Card' labels stay accepted: old histories keep their
 *  pre-retirement rows searchable.
 *
 *  跨机 Pop 批：数组元素现在也接受 `{"device","path"}` 引用对象（字符串优先，
 *  全无字符串时取第一个合法引用对象）——搜索结果重开远端件走同一 openPopArtifact
 *  远端腿（此入口没有 pickup 路径，占位页签以来源路径为身份额，取到应答后由
 *  openOptimisticFile 的落点修正贴齐 pickup 身份）。 */
export function popArtifactFromInput(label, inputJson) {
  const name = label ? label.split('(')[0].split('\n')[0].trim() : '';
  if ((name !== 'Pop' && name !== 'Card') || !inputJson) return null;
  let filePath = '';
  let device = '';
  let title = '';
  try {
    const inp = typeof inputJson === 'string' ? JSON.parse(inputJson) : inputJson;
    let v = inp.filePath || '';
    if (Array.isArray(v)) {
      const str = v.find(p => typeof p === 'string' && p.trim()) || '';
      if (str) v = str;
      else {
        const ref = v.find(p => p && typeof p === 'object' && typeof p.path === 'string' && p.path.trim()
          && typeof p.device === 'string' && p.device.trim());
        v = ref ? ref.path : '';
        if (ref) device = ref.device;
      }
    } else if (v && typeof v === 'object') {
      if (typeof v.path === 'string' && v.path.trim() && typeof v.device === 'string' && v.device.trim()) {
        device = v.device;
        v = v.path;
      } else v = '';
    }
    filePath = typeof v === 'string' ? v : '';
    title = inp.title || '';
  } catch { /* malformed input → no openable artifact */ }
  if (!filePath) return null;
  return device ? { filePath, title, device } : { filePath, title };
}

/* ─────────────── shared bits ─────────────── */

function humanSize(bytes) {
  return formatBytes(bytes);
}

/** Icon glyph + color family for a file-card icon (by extension). Exported for
 *  the att-ref-card 语言统一批 (2026-10-26): the user-side ref card reuses the
 *  SAME icon spec — one family, zero second source.
 *
 *  引用牌图标化批（2026-11-02）：表体抽到叶子模块 `fileIcon.js`（quoteLogo.js 也要
 *  用同一张表，住这里会把既有三环扩成四环）；本文件 **re-export** 保持既有 import
 *  点（attachUpload.js / reference.js / chat.js 等）逐字不动、单一来源不变。 */
export { fileIconStyle, extOf } from './fileIcon.js';
// 本文件内部消费者（buildFileCard / popItemFromAttachment / buildImageRefMediaFace）
// 也要这两个符号：`export ... from` 只做转发、不建本地绑定 ⇒ 另起一条具名 import
// （同一模块、同一份实现，零第二套表）。
import { fileIconStyle, extOf } from './fileIcon.js';
// 统一转发图标（作者 2026-12-19 14:22 裁定）：Canvas 角键 / 文件卡 Canvas 键与全部
// 转发入口共用同一份曲线箭头字形（叶子模块单源，禁手抄 path）。
import { FORWARD_ICON } from './forwardIcon.js';

/** 预览目标宽单源在 nfFileCache.previewWidth（Pop 叠卡 / 消息内联图 / 文档内联图
 *  共用一枚，保证同一 path 的脸 URL 逐字相同）；此处转发供既有导入面使用。 */
export { previewWidth };

/** Error handlers installed by the last `hydrateMedia` run per element (see the retry note inside). */
const hydrationHandlers = new WeakMap();
/** Pending backoff retry timers per element, cancelled on retry/success/teardown. */
const hydrationTimers = new WeakMap();
const POP_HEAL_BACKOFF_MS = [300, 1000, 3000];
const NON_RETRYABLE_REASONS = new Set(['not-found', 'outside-root', 'path-denied', 'forbidden-ext', 'too-large', 'invalid-path']);

/** 铸票/取件判决 reason → **如实的一句话**（nf-ticket refetch 批 2026-12-20，
 *  台账 #5667）。失败注记不再只印原始 token：已认识的 reason 翻成可行动的人话；
 *  未认识的维持原 token（不发明语义）。`pickup-expired` = 引擎侧文件（PointerPickup
 *  取件）的本地副本被 7 天 TTL 清扫且端点重取腿未成功——是「已过期需重取」，
 *  不是读取/上传失败；设备恢复在线后点重试（端点会按指针注记自动从来源设备取回）。
 *  @type {Record<string, () => string>} */
const FAIL_REASON_TEXT = {
  'pickup-expired': () => t('chat.popMediaPickupExpired'),
};

/** reason → 如实文案（未认识 / 空 ⇒ ''，调用方回落既有 label）。 */
function reasonTextOf(reason) {
  const f = reason && FAIL_REASON_TEXT[String(reason).trim()];
  return f ? f() : '';
}

/**
 * True when `p` is a local filesystem path — Windows drive (`D:/…` / `D:\…`),
 * UNC (`\\server\share`), POSIX absolute (`/…`) or home-relative (`~/…`).
 *
 * 🔴 The drive-letter colon is NOT a URL scheme: local-path detection must run
 * BEFORE any scheme test (same order as mdLinkImages.WIN_ABS_RE — `D:` is a
 * drive, not protocol `d:`). A local path in a media `src` rides the
 * `/api/nf-file` ticket leg exactly like `path`; assigning it to `el.src`
 * directly makes the browser resolve scheme `d:` and fail with zero server
 * requests (AskUser video previews, 2026-12-17).
 * @param {unknown} p
 * @returns {boolean}
 */
export function isLocalMediaPath(p) {
  if (typeof p !== 'string') return false;
  const s = p.trim();
  if (!s) return false;
  if (/^[a-zA-Z]:[\\/]/.test(s)) return true; // Windows drive absolute
  if (/^\\\\[^\\]/.test(s)) return true;      // UNC \\server\share
  if (s.startsWith('/')) return true;         // POSIX absolute (also //server/share)
  if (s.startsWith('~/')) return true;        // home-relative
  return false;
}

/** HTMLMediaElement.error.code → its spec name (readable in the failure note). */
/** @type {Record<number, string>} */
const MEDIA_ERR_NAMES = {
  1: 'MEDIA_ERR_ABORTED',
  2: 'MEDIA_ERR_NETWORK',
  3: 'MEDIA_ERR_DECODE',
  4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
};

/** Reason string for a direct-src load failure: video/audio carry a media
 *  error code; `<img>` has none ⇒ the stable token `direct-src-load-failed`. */
function directSrcFailureReason(el) {
  const mediaEl = /** @type {{ error?: { code?: number } | null }} */ (/** @type {any} */ (el));
  const code = mediaEl.error && typeof mediaEl.error.code === 'number' ? mediaEl.error.code : 0;
  return MEDIA_ERR_NAMES[code] || 'direct-src-load-failed';
}

/** Failure face for the direct `src` leg (never silent): same failed state and
 *  note line as the ticket leg, and the note carries the source + reason via
 *  `dataset.nfFailSource` / `dataset.nfFailReason` (read by appendFailureNote). */
function failDirectMedia(el, onFail, src) {
  if (el.dataset && el.dataset.nfMediaFailed === '1') return;
  const reason = directSrcFailureReason(el);
  el.classList.add('nf-img-failed');
  if (el.dataset) {
    el.dataset.nfMediaFailed = '1';
    el.dataset.nfFailSource = src;
    el.dataset.nfFailReason = reason;
  }
  if (el.tagName === 'IMG') el.removeAttribute('src');
  if (typeof onFail === 'function') {
    onFail(el);
    return;
  }
  // No caller onFail (e.g. quote strips): still leave a visible note line.
  const host = el.closest('.pop-media') || el.parentElement;
  if (host) noteMediaFailure(el, host, t('chat.popMediaFailed'), src + ' · ' + reason, null);
}

function cancelHydrationTimer(el) {
  const tid = hydrationTimers.get(el);
  if (tid) {
    clearTimeout(tid);
    hydrationTimers.delete(el);
  }
}

function healBackoffDelays() {
  const custom = /** @type {any} */ (window).__nfPopHealBackoffMs;
  return Array.isArray(custom) ? custom : POP_HEAL_BACKOFF_MS;
}

/** Hydrate one media element's bytes. `src` (a real URL / data URI) is set
 *  directly — and a load error there is still a visible failure note (source +
 *  reason), never silent; a `src` that looks like a local path (Windows drive
 *  / UNC / POSIX absolute / `~/…`) falls back to the ticket leg. Otherwise the
 *  path rides an /api/nf-file ticket, re-minted once on a load error. On the
 *  TERMINAL failure the element is marked (`nf-img-failed` +
 *  `dataset.nfMediaFailed`) and `onFail` runs — the .pop-img/.pop-video family
 *  carries its own placeholder style now (the neighbouring `.bubble.ai img`
 *  rule never applied to a Pop row, which is the 缺陷 D this fixes), and the
 *  caller appends the plain-text note line once the face is assembled.
 *
 *  两条腿的分工与回落（mediaface-resolver-fallback 批 2026-10-22，#665 续）：
 *  - resolver 腿（用户附件面，uploads 路由）= 快路；**URL 出错不再是终态** ——
 *    旧标签页会话 cookie 滑动窗过期时 StaticAuth（session-only 轨）对 /uploads/
 *    一律 403（WS 长链不回签 ⇒ 页面看着在线、媒体全灭）；网关重启窗 404/连接错
 *    同理。此前此处直接 fail()，自愈腿永远等不到出场。
 *  - 票腿（nf-file 铸票）= 自愈路：自带 reMint 一次 + 铸票 401/403 的 Bearer
 *    真令牌重试（nfTicket.js）+ 旧根字面路径双读（NfFilePolicy.scala,
 *    b9ed91bb6）。**双腿都败**才落终态 fail —— 与 媒体统一适配批「resolver
 *    拒答（null）回落票腿；票腿也 404 才是终态」的既定语义补全成同一形状。 */
/** 字节水合腿（导出：附件批 2026-10-31 —— msgQuote 引用块缩略带动态 import 复用
 *  本函数，与 Pop 脸同一取字节链；静态 import 会成环，故走动态导入）。 */
export function hydrateMedia(el, item, onFail) {
  if (item.src) {
    const directSrc = String(item.src).trim();
    if (isLocalMediaPath(directSrc)) {
      // 兜底：本地路径形态的 src 不得直连（浏览器把 `D:` 当 URL scheme `d:`）
      // —— 折进票腿，与 item.path 同一条取字节链。
      item = { ...item, src: '', path: item.path || directSrc };
    } else {
      // 真 URL 直连腿：失败不得静默 —— error 监听给可见失败占位 + 注记
      // （来源 = 该 src，原因 = 媒体错误码 / direct-src-load-failed）。
      const onDirectError = () => {
        el.removeEventListener('error', onDirectError);
        failDirectMedia(el, onFail, directSrc);
      };
      el.addEventListener('error', onDirectError);
      el.dataset.nfHydrated = '1';
      el.src = directSrc;
      return;
    }
  }
  // dry 腿（fm-att-card-unify 批 2026-11-02）：`item.dry` = 面先出、字节由调用方自填
  // （社交三窗的鉴权 id 路由 / 设备字节源都是异步腿，拿不到同步 URL）——本函数对
  // dry 面**零动作**（不挂 error 监听、不进任何取字节路），调用方随后直填 `el.src`；
  // load 事件照常驱动 `natural` 上报（fitLayer 出真比）。主会话链路零命中本分支。
  if (item.dry) return;
  // 跨机 Pop 批（2026-11-29）：远端引用件每次渲染都先回到**来源设备**重验授权
  // 与新鲜度（popReadRemote → 服务端探测/缓存-拉取腿 → 新鲜 pickup 落点），
  // 再进既有票腿；绝不拿 payload 里的 pickup 直读——那是 Pop 时刻的旧字节，
  // TTL 内可能已陈旧、来源授权可能已撤销（TTL 不是权限撤销的替代品）。
  // 失败 = 可见失败态（诚实提示），绝不静默回落本机 pickup 直读。
  // 本地件 `path` 语义不变（let 仅为远端腿的落点回填）。
  let path = item.path;
  el.dataset.nfHydrated = '1';
  cancelHydrationTimer(el);
  // A retry runs this function again for the same element: drop the listeners of the previous run so
  // handlers never stack (a stacked error handler would re-mint twice per failure).
  for (const [type, handler] of hydrationHandlers.get(el) || []) el.removeEventListener(type, handler);
  /** @type {Array<[string, EventListener]>} */
  const handlers = [];
  hydrationHandlers.set(el, handlers);
  const listen = (type, handler) => { handlers.push([type, handler]); el.addEventListener(type, handler); };
  let healAttempt = 0;
  let healing = false;
  const fail = () => {
    cancelHydrationTimer(el);
    // 终态闩：双腿各有一次出场机会，fail 只落一次（appendFailureNote 已有
    // 幂等守卫，这里是 class/dataset 面的同款保险）。
    if (el.dataset.nfMediaFailed === '1') return;
    el.classList.add('nf-img-failed');
    el.dataset.nfMediaFailed = '1';
    if (el.tagName === 'IMG') el.removeAttribute('src');
    if (typeof onFail === 'function') onFail(el);
  };
  const successEvent = el.tagName === 'IMG' ? 'load' : 'loadedmetadata';
  listen(successEvent, () => {
    healAttempt = 0;
    healing = false;
    cancelHydrationTimer(el);
    if (el.dataset.nfMediaFailed === '1') clearMediaFailure(el);
  });
  // 跨机 Pop 批（2026-11-29）：远端引用件每次渲染都先回到**来源设备**重验授权
  // 与新鲜度（popReadRemote → 服务端探测/缓存-拉取腿 → 新鲜 pickup 落点），
  // 再进既有票腿；绝不拿 payload 里的 pickup 直读——那是 Pop 时刻的旧字节，
  // TTL 内可能已陈旧、来源授权可能已撤销（TTL 不是权限撤销的替代品）。
  // 失败 = 可见失败态（诚实提示），绝不静默回落本机 pickup 直读。
  // 本地件 `path` 语义不变（let 仅为远端腿的落点回填）。
  const pointer = item.pointer || (item.device && item.remotePath ? { device: item.device, path: item.remotePath } : null);
  if (pointer) {
    import('./remotePointer.js').then(({ readRemotePointer }) =>
      readRemotePointer(pointer)
    ).then((fetched) => {
      if (!el.isConnected) { URL.revokeObjectURL(fetched.url); return; }
      el.src = fetched.url;
      const owner = el.closest('.pop-stack-area');
      if (owner) /** @type {any} */ (owner).__remotePointerObjectUrls?.add(fetched.url);
    }).catch(() => fail());
    return;
  }
  // #491 主题三: user attachments ride the uploads route, NOT the nf-file
  // ticket — a resolver on the item replaces the ticket leg entirely.
  // 媒体统一适配批（2026-10-20）：resolver **拒答**（null）不再是终态 —— 该路径
  // 不属 uploads URL 族（社交通道入站媒体的指针登记落 media 根），回落**同一**
  // nf-file 票腿（2026-10-07 撤门后同域判据，与 agent Pop 媒体同路由）；票腿也
  // 404 才是终态失败。uploads 族路径仍由 resolver 命中，行为逐字不变。
  if (typeof item.resolver === 'function') {
    let url = null;
    try { url = item.resolver(path); } catch { url = null; }
    if (url) {
      // resolver URL 出错 ⇒ 摘本监听、进票腿（见函数头注）。不用 `once`：
      // 票腿自己要接 error 事件链；本监听出手后必须让位，否则同一 error
      // 会串两条监听（回落票腿后再触发 fail 的终态误伤）。
      const onResolverError = () => {
        el.removeEventListener('error', onResolverError);
        startTicketLeg();
      };
      listen('error', onResolverError);
      el.src = url;
      return;
    }
  }
  startTicketLeg();

  function startTicketLeg() {
    const scheduleHeal = () => {
      if (el.dataset.nfMediaFailed === '1' || !el.isConnected) return;
      const reason = ticketRejects().get(path);
      // 终态注记要能说真话（nf-ticket refetch 批 2026-12-20）：把铸票判决的
      // reason 带在元素上（appendFailureNote 读 `dataset.nfFailReason`，认识的
      // reason 翻成如实文案）。已写过的 direct-src 原因不覆盖。
      if (reason && !el.dataset.nfFailReason) el.dataset.nfFailReason = reason;
      if (reason && NON_RETRYABLE_REASONS.has(reason)) { fail(); return; }
      const delays = healBackoffDelays();
      if (healAttempt >= delays.length) { fail(); return; }
      const delayMs = Math.max(0, Number(delays[healAttempt++]) || 0);
      healing = true;
      cancelHydrationTimer(el);
      const tid = setTimeout(async () => {
        hydrationTimers.delete(el);
        if (!el.isConnected || el.dataset.nfMediaFailed === '1') return;
        try {
          if (el.src && el.src.startsWith('blob:')) {
            const w = Number(el.dataset.nfThumbUsed) || previewWidth();
            await Promise.all([
              nfCacheDrop('nf:' + path),
              nfCacheDrop('nf:' + path + '@w' + w),
            ]);
          }
          const url = await reMint(path);
          if (!el.isConnected || el.dataset.nfMediaFailed === '1') return;
          if (/[?&]ticket=/.test(url)) {
            healing = false;
            el.src = url;
          } else {
            scheduleHeal();
          }
        } catch {
          scheduleHeal();
        }
      }, delayMs);
      hydrationTimers.set(el, tid);
    };

    listen('error', () => {
      scheduleHeal();
    });
    if (el.tagName !== 'IMG') {
      legacyTicketFace();
      return;
    }

    // 媒体压缩批 P0（修 G3）：缩略宽按**盒子**取（clamp(ceil(boxW*dpr),96,1600)）——
    // 28px 附件格不拉 240px、气泡不拉整屏宽；GIF ≤2MiB 直Serve 原图（保持动画）。
    resolveThumbWidth(el, previewWidth()).then((boxW) => {
      const sizeHint = Number(item.size) || ticketSizeOf(path) || 0;
      const width = thumbWidthForPath(path, sizeHint, boxW);
      el.dataset.nfThumbUsed = String(width || 0);
      return nfViewerUrl({ absPath: path, objectUrl: null, pane: el, width });
    })
      .then(url => { if (el.isConnected && !healing && !el.dataset.nfMediaFailed) el.src = url; })
      .catch(() => { if (!healing && !el.dataset.nfMediaFailed) legacyTicketFace(); });

    function legacyTicketFace() {
      ticketUrl(path)
        .then(url => {
          if (!el.isConnected || healing || el.dataset.nfMediaFailed) return;
          if (/[?&]ticket=/.test(url)) el.src = url;
          else scheduleHeal();
        })
        .catch(() => scheduleHeal());
    }
  }
}

/* ─────────────── media face ─────────────── */

/** A plain-text failure note line appended under a failed media face: the Pop
 *  row had NO visible failure sign at all before (缺陷 D), and a subagent
 *  (static) window shows no animation chrome to hint with — the note is pure
 *  text, so it reads identically in both window roles (UI-C family). */
function appendFailureNote(face, el, retry) {
  if (!face || face.querySelector('.nf-media-failed-note')) return;
  const name = (el && (el.alt || el.dataset.nfName)) || '';
  // Direct-src failures carry their source + reason (set by failDirectMedia);
  // ticket-leg terminal failures carry the mint verdict reason (stamped by
  // scheduleHeal). A KNOWN reason gets the truthful localized sentence as the
  // label (nf-ticket refetch 批 2026-12-20: pickup-expired = 「已过期需重取」),
  // unknown ones keep the generic label with the raw token in the detail.
  const reasonLabel = reasonTextOf(el && el.dataset && el.dataset.nfFailReason);
  const extra = el && el.dataset
    ? [el.dataset.nfFailSource || '', el.dataset.nfFailReason || ''].filter(Boolean).join(' · ')
    : '';
  const detail = [name, extra].filter(Boolean).join(' · ');
  noteMediaFailure(el, face, reasonLabel || t('chat.popMediaFailed'), detail, retry);
}

/** What is shown, per failed element, besides the failed state itself: the note line and the retry
 *  control. Kept so that `clearMediaFailure` can take both away again. */
const failureParts = new WeakMap();

/** Append the plain-text note and, when `retry` is given, a retry button as a SIBLING of the note (the
 *  note's own text stays exactly the sentence, so what reads it keeps reading the same thing).
 *  Exported (#5236 A) so the AskUser single-image thumb slot (askMediaPreview.js
 *  `buildThumbPreview`) reuses the ONE failure face `.nf-media-failed-note` +
 *  `.nf-media-retry` instead of inventing a second style; `clearMediaFailure`
 *  removes both again. */
export function noteMediaFailure(el, host, label, name, retry) {
  const note = document.createElement('div');
  note.className = 'nf-media-failed-note';
  // The name is appended here (not interpolated) so the locale string stays a
  // plain sentence and an item with no name shows no dangling separator.
  note.textContent = name ? label + ' — ' + name : label;
  host.appendChild(note);
  const parts = /** @type {HTMLElement[]} */ ([note]);
  if (typeof retry === 'function') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'nf-media-retry';
    button.textContent = t('messages.retry');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      clearMediaFailure(el);
      retry();
    });
    host.appendChild(button);
    parts.push(button);
  }
  failureParts.set(el, parts);
}

/** Take the failed state of one media element away (class, flags, note, retry control) so that the item
 *  can be loaded again. Only this element is touched. */
export function clearMediaFailure(el) {
  if (!el) return;
  cancelHydrationTimer(el);
  el.classList.remove('nf-img-failed');
  if (el.dataset) {
    delete el.dataset.nfMediaFailed;
    delete el.dataset.nfReminted;
    delete el.dataset.nfBlobRetried;
  }
  for (const part of failureParts.get(el) || []) part.remove();
  failureParts.delete(el);
}

/** 失败面单点（fm-att-component-lib 批 2026-11-02 导出）：字节终态失败的媒体元素
 *  落**主会话同款**失败占位（`.nf-img-failed` 虚线盒 + 纯文本注记行）——dry 腿宿主
 *  （社交三窗叠卡层等）与 hydrateMedia 内部失败腿同一张失败脸，禁第二套失败样式。
 *  `noteHost` = 注记行宿主（叠卡层 = `.media-layer`；缺省 = 元素父节点）；
 *  `noteText` = 注记文案覆写（缺省 = 既有「加载失败」键——如叠卡成员 410 过期传
 *  「附件已过期」，同一结构、准确语义）。 */
export function markMediaFailed(el, noteHost, noteText, retry) {
  if (!el) return;
  if (el.dataset && el.dataset.nfMediaFailed === '1') return;
  el.classList.add('nf-img-failed');
  if (el.dataset) el.dataset.nfMediaFailed = '1';
  const host = noteHost || el.parentElement;
  if (!host || host.querySelector('.nf-media-failed-note')) return;
  const name = (el && (el.alt || el.dataset.nfName)) || '';
  noteMediaFailure(el, host, noteText || t('chat.popMediaFailed'), name, retry);
}

/** One media card face for `item`: <img>/<video>/<audio> + the video overlay face.
 *  `owner` (a view or the active view) supplies the window-role motion switch;
 *  it is not read here today — the face is static in both roles — but the
 *  parameter keeps the call shape ready for role-dependent chrome.
 *
 *  zcode-484 D1/D3: `natural` receives the media's intrinsic size as soon as it
 *  is known (image `load`, video `loadedmetadata`) so the CALLER can give the
 *  surrounding box the media's own aspect ratio — the box's ratio is what makes
 *  the un-cropped `object-fit: contain` face fill its frame instead of
 *  letterboxing inside a mismatched one.
 *
 *  canvas-media Wave2 (2026-10-05 OD-1 = (b)): an AUDIO item has no intrinsic
 *  frame at all — the native controls strip IS the face. `natural` is never
 *  called for it (nothing to report: audio has no width/height), the box keeps
 *  its CSS fallback and the strip is centered inside it; native controls carry
 *  play state + progress, so no ring / progress / duration-chip chrome is
 *  layered on (克制). Controls are on in BOTH faces: unlike video, an audio
 *  strip without controls is an empty bar — there is no ring affordance to
 *  replace them. Controls clicks are stopPropagation'd so tapping play in the
 *  stack face does not also drive the bring-to-front pager. */
function mediaFace(item, interactive, natural, hydrate = true) {
  const wrap = document.createElement('div');
  wrap.className = 'pop-media' + (item.kind === 'audio' ? ' is-audio' : '');
  const report = (w, h) => {
    if (typeof natural === 'function' && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      natural(w, h);
    }
  };
  if (item.kind === 'audio') {
    const audio = document.createElement('audio');
    audio.className = 'pop-audio';
    audio.preload = 'metadata';
    audio.controls = true;
    audio.dataset.nfName = item.name || item.path || '';
    audio.addEventListener('click', e => e.stopPropagation());
    // Same two legs as img/video: `src` wins, else the /api/nf-file ticket,
    // re-minted once on a load error, terminal failure → note line (缺陷 D).
    const failedAudio = (el) => appendFailureNote(wrap, el, () => hydrateMedia(audio, item, failedAudio));
    if (hydrate) hydrateMedia(audio, item, failedAudio);
    wrap.appendChild(audio);
  } else if (item.kind === 'video') {
    const expandedFace = interactive === 'expanded';
    const video = document.createElement('video');
    video.className = 'pop-video';
    // 媒体压缩批 P1（§2.3.1 / AC-5）：首屏**零视频字节** —— preload=none，封面由
    // 持久 poster（`?poster=1`）承担；点播放/点开才走 `/api/nf-file` 票据 Range 流式。
    video.preload = 'none';
    video.playsInline = true;
    video.dataset.nfName = item.name || item.path || '';
    // askuser-media 批（2026-11-18）：`item.poster` = 调用方自带的**静帧封面**
    // （远端 URL 或本地路径）。它是 video 元素的原生 poster 属性——只在「尚未解出
    // 任何一帧」时显示，故与既有「内容封面」抓帧（videoCover.js，解出帧后覆盖层
    // 淡出让位）天然分工：poster 先行、抓帧随后、两者都缺 ⇒ 现状黑底 + 播放键。
    // 单点在此 ⇒ 叠卡面 / 展开面 / 单件 flat 面三个宿主同时获得该支持。
    const posterRaw = typeof item.poster === 'string' && item.poster.trim() ? item.poster.trim() : '';
    const posterPathRaw = typeof item.posterPath === 'string' && item.posterPath.trim()
      ? item.posterPath.trim()
      : (isLocalMediaPath(posterRaw) ? posterRaw : '');
    const ownPoster = posterRaw && !posterPathRaw ? posterRaw : '';
    if (ownPoster) video.poster = ownPoster;
    // Expanded face: native controls from the start. Stack face: the ring is
    // the affordance while paused; controls appear while playing.
    video.controls = expandedFace;
    // The note is appended through the callback (the face must already be in
    // the DOM — `wrap` is by the time the async failure resolves).
    const failedVideo = (el) => appendFailureNote(wrap, el, () => hydrateMedia(video, item, failedVideo));
    if (hydrate) hydrateMedia(video, item, failedVideo);
    const ring = document.createElement('div');
    ring.className = 'play-ring';
    const chip = document.createElement('div');
    chip.className = 'dur-chip';
    chip.textContent = '';
    // 媒体压缩批 P1（§2.6.7）：气泡面显示视频大小（微信式带字节数）；大小未知则隐藏。
    const sizeChip = document.createElement('div');
    sizeChip.className = 'media-size-chip';
    {
      const rawSize = Number(item.size) || (item.path ? ticketSizeOf(item.path) : 0) || 0;
      sizeChip.textContent = rawSize > 0 ? t('media.videoSize', { size: formatBytes(rawSize) }) : '';
      sizeChip.style.display = rawSize > 0 ? '' : 'none';
    }
    video.addEventListener('loadedmetadata', () => {
      // The video's own frame ratio drives the box (zcode-484 D1/D3) — and it
      // is the ONLY point where `videoWidth/videoHeight` are known, so the
      // expand height can also be re-measured here (D4).
      report(video.videoWidth, video.videoHeight);
      const d = Math.round(video.duration);
      if (Number.isFinite(d) && d > 0) {
        chip.textContent = Math.floor(d / 60) + ':' + String(d % 60).padStart(2, '0');
      }
    });
    const progress = document.createElement('div');
    progress.className = 'vd-progress';
    const sync = () => {
      const playing = !video.paused && !video.ended;
      wrap.classList.toggle('playing', playing);
      if (!expandedFace) video.controls = playing;
      if (video.duration > 0 && video.currentTime > 0) {
        progress.style.width = (video.currentTime / video.duration) * 100 + '%';
      }
    };
    video.addEventListener('play', sync);
    video.addEventListener('pause', sync);
    video.addEventListener('ended', sync);
    video.addEventListener('timeupdate', sync);
    if (!expandedFace) {
      ring.addEventListener('click', e => { e.stopPropagation(); video.play().catch(() => {}); });
    } else {
      ring.style.display = 'none';
    }
    wrap.append(video, ring, chip, sizeChip, progress);
    // video-cover 批（2026-11-05）：播放面/叠卡面/展开面**同一处**挂内容封面
    // （本函数是视频面的唯一出口 ⇒ 三个宿主零第二套实现）。封面插在 video 之后、
    // ring 之前：DOM 层序即视觉层序（播放键与时长仍在封面上方）。
    // 懒加载/失败降级/跨域判定全在 videoCover.js；这里只负责「挂」。
    // UI-G 闸（与本文件 883/896 行的 motionEnabled 同一条口径）：子代理/流程弹窗
    // = 静态窗，零额外工作 —— 抓帧是一次 seek 解码 + 一条 seek 守卫定时器，属装饰性
    // 工作，静态窗一律不挂（代价：静态窗的视频面仍是现状面，已在本批报告申报）。
    //
    // 媒体压缩批 P1（§2.3.1，AC-5）：封面优先级 = 调用方自带 poster → 服务端持久
    // poster（`?poster=1`，内容寻址 immutable）→ 无 poster 才回退 videoCover 抓帧
    // （历史视频首见会拉一次 metadata；抓到后回传登记 → 第二台设备 0 字节）。
    {
      let coverAttached = false;
      const attachCover = () => {
        if (coverAttached || !motionEnabled()) return;
        coverAttached = true;
        attachVideoCover(video, { alt: item.name || '', path: item.path || '' });
      };
      const probeServerPoster = () => {
        if (!item.path) { attachCover(); return; }
        videoPosterUrl(item.path).then((url) => {
          if (!url || !video.isConnected) { if (!url) attachCover(); return; }
          // 先探一张图确认 poster 存在（404 ⇒ 静默回退抓帧；浏览器按 immutable 缓存）。
          const probe = new Image();
          probe.onload = () => { if (video.isConnected) video.poster = url; };
          probe.onerror = () => attachCover();
          probe.src = url;
        }).catch(() => attachCover());
      };
      if (ownPoster) {
        // 调用方已有 URL 封面：不抓帧（避免 preload=none 下无意义的 4s 等待）。
      } else if (posterPathRaw) {
        // 本地 poster 与媒体同一票腿（不再把盘符路径直接塞给 video.poster）；
        // 铸票失败 ⇒ 回退既有内容封面腿（服务端 ?poster=1 → 抓帧）。
        ticketUrl(posterPathRaw).then((url) => {
          if (!video.isConnected) return;
          if (/[?&]ticket=/.test(url)) video.poster = url;
          else probeServerPoster();
        }).catch(() => probeServerPoster());
      } else {
        probeServerPoster();
      }
    }
  } else {
    const img = document.createElement('img');
    img.className = 'pop-img';
    img.alt = item.name || '';
    img.draggable = false;
    img.dataset.nfName = item.name || item.path || '';
    // `loading=lazy` + a definite box: the ratio is pinned on the layer as soon
    // as the bytes arrive, so a lazy image swaps in without a layout jump
    // (zcode-484 D4) instead of the old fixed 256px box.
    img.loading = 'lazy';
    img.draggable = false;
    img.addEventListener('load', () => report(img.naturalWidth, img.naturalHeight));
    const failedImage = (el) => appendFailureNote(wrap, el, () => hydrateMedia(img, item, failedImage));
    if (hydrate) hydrateMedia(img, item, failedImage);
    wrap.appendChild(img);
  }
  return wrap;
}

/** The card language's ONE ratio arithmetic — pure packing of `w×h` into
 *  `maxW×maxH`, never upscaled (fm-att-card-unify 批 2026-11-02 导出：社交三窗的
 *  读数面复用同一份算术，禁第二套比例实现。`fitLayer` 是唯一行为消费方）。 */
export function fitBoxNum(w, h, maxW, maxH) {
  const scale = Math.min(maxW / w, maxH / h, 1);
  return { w: Math.round(w * scale), h: +(h * scale).toFixed(2) };
}
/** The flat single's packing, bound to the card language's own allowances
 *  (STACK_MAX.w × EXPAND_MAX.h) — the shape a `.pop-media-flat` takes once its
 *  bytes report. Exported for the social windows' reading face. */
export function fitMediaBox(w, h) {
  return fitBoxNum(w, h, STACK_MAX.w, EXPAND_MAX.h);
}

/** Give `layer` the media's OWN aspect ratio, scaled to fit `maxW`×`maxH`. The
 *  box ratio then equals the media ratio exactly, so the un-cropped
 *  `object-fit: contain` face is flush — no letterbox bars, no crop. Called
 *  again whenever a face reports its intrinsic size, which is why every box has
 *  a definite size even before its bytes are in (the CSS fallback ratio holds
 *  until then). */
function fitLayer(layer, w, h, maxW, maxH) {
  const box = fitBoxNum(w, h, maxW, maxH);
  layer.style.width = box.w + 'px';
  layer.style.aspectRatio = w + ' / ' + h;
  layer.dataset.nfRatio = w + 'x' + h;
}
/** The flat single's box allowance (its width cap; its height cap pairs with
 *  the expanded rows' EXPAND_MAX). The 2026-10-30 fan order retired the
 *  collapsed stack's per-media fit — the stack is a fixed 220×280 face in
 *  chat.css — so this no longer governs the stack, only buildMediaFlat. */
const STACK_MAX = { w: 220, h: 320 };
/** The expanded column's per-item allowance — full column width, taller cap. */
const EXPAND_MAX = { w: 220, h: 420 };

/** Media previews share the gallery; failure is reported there, never Canvas. */
export function openMediaLightbox(item, group, index, opts = null) {
  if (!item || !['image', 'video', 'audio'].includes(item.kind)) return;
  const items = Array.isArray(group) && group.length ? group : [item];
  const start = Number.isInteger(index) && index >= 0 && index < items.length
    ? index
    : Math.max(0, items.indexOf(item));
  const lbOpts = opts && typeof opts.onQuote === 'function' ? { onQuote: opts.onQuote } : undefined;
  import('./lightbox.js').then(lb => lb.openImageGallery(items, start, lbOpts)).catch(() => {
    window.__showToast?.(t('messages.attachPreviewFailed'), 'error');
  });
}

export function closeMediaLightbox() {
  import('./lightbox.js').then(lb => lb.closeLightbox()).catch(() => {});
}

/** The per-card Canvas secondary entry (ruling: 「卡片…上的显式入口」). Rendered
 *  on flat media faces and expanded stack layers — the collapsed stack keeps
 *  click-to-advance (the retained R8 invariant), its zoom/Canvas entries live
 *  one 「展开」 away. Null when the item has no absolute path to open.
 *  附件卡角键统一批（2026-12-14 作者裁定「统一成在 Canvas 打开」）：`opts.onClick`
 *  = 调用方等价开件腿覆盖位（无 `path` 的条目——fm 附件 id 路由件——走自己的
 *  Canvas 等价动作，字形/chrome/标题语义与主会话**同一工厂零分叉**；不传 =
 *  既有主会话行为逐字不变）。 */
function canvasCornerButton(item, opts) {
  if (!item) return null;
  const customOpen = opts && typeof opts.onClick === 'function';
  if (!item.path && !customOpen) return null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pop-media-canvas';
  btn.setAttribute('aria-label', item.name || 'Media');
  btn.title = item.name || 'Media';
  setHtmlTree(btn, FORWARD_ICON);
  btn.addEventListener('click', e => {
    e.stopPropagation();
    if (customOpen) { opts.onClick(); return; }
    openMediaItemClick(item, undefined, btn.closest('.pop-media-flat, .pop-stack-area') || btn);
  });
  return btn;
}

/** 三修 ② (2026-10-06 10:59 作者截图令): a media card's WHOLE-face click is the
 *  CANVAS open — the exact same single point (openPopArtifact) and detail shape
 *  the file card's whole-card click uses; no second open path is minted. An
 *  item without an absolute path (a live user attachment whose bytes ride
 *  inline — Canvas cannot open a pathless file) keeps the #491 主题三 lightbox
 *  zoom: same face that case had before this ruling, no bogus open dispatch.
 *  媒体点击统一批（P16 · 2026-11-11 作者令「电脑端的媒体统一都是canvas打开，
 *  手机端的媒体统一都是直接打开」）：分流上收 mediaOpenRoute.routeMediaClick
 *  单点——手机层一切媒体点击 = 系统直开（桌面行为逐字保留；pathless 桌面腿
 *  仍灯箱，理由见 mediaOpenRoute 头注）。
 *  （导出：附件批 2026-10-31 —— msgQuote 引用块缩略点击同款单点，动态 import
 *    复用；静态 import 会成环。）
 *  mobile-image-lightbox 批（2026-11-17）：`group` = 所属图组（叠卡整组/引用块
 *  所在组），只被手机画廊腿消费（左右滑切图）；桌面行为逐字不变。 */
export function openMediaItemClick(item, group, anchorEl) {
  routeMediaClick(item, openPopArtifact, () => openMediaLightbox(item), group, undefined, anchorEl);
}

/* ── 触控板横滑翻页（2026-10-22 作者令「除了长按左右拖动来切换，mac的双指
   左右滑动也要支持」）——同图谱胶囊环批手法（canvas.js initCapsuleRing 环上滚轮：
   wheel deltaX 横滑累积 + 阈值步进 + 动量抑制，交互语言全站一致）：
   · 步进阈值与环同档（两指一次横扫的 deltaX 量级）；
   · 动量抑制：翻页后进入抑制窗，事件流静默 ≥ POP_SWIPE_QUIET_MS 才重新武装
     ——惯性滚动尾巴不再重复翻页（一次动量窗口只翻一页；连续慢滚按累积量翻页）；
   · 纵滚放行：竖向主导不劫持不 preventDefault（叠卡嵌在聊天流里，双指上下滚
     继续滚聊天列），同时清累积 = 触控板微 deltaX 抖动过滤（竖滚斜漂噪声不攒出
     误翻）；Shift+纵滚 = 显式横意（环同款仲裁）。 */
/* ─────────────── media stack (≥2 items) ─────────────── */

/** The stacked media group (≥2 items), 2026-10-30 fan design (作者令 12:47
 *  「参考微信的叠卡…强制放缩所有尺寸的卡片到一个大小…像扑克一样轻微旋转
 *  展开 而不是重叠」): the collapsed stack is ONE fixed 220×280 card face —
 *  every entry (any image/video ratio) is force-fit onto it via the
 *  stack-scoped `object-fit: cover`; the back layers fan out poker-style
 *  (translateX + slight rotate, pure CSS transforms — chat.css). The pill rides
 *  the conversation CENTER-AXIS side of the stack, per sender (user rows left /
 *  LLM rows right, 三修 ①). A pointer drag of >38px goes next / previous; a
 *  trackpad two-finger horizontal swipe (wheel deltaX, 2026-10-22 作者令) goes
 *  next / previous too — threshold + momentum-window suppression, coexisting
 *  with the drag (separate decision windows); 「展开 N」 flattens (each row back
 *  to its OWN ratio + contain, 展开态不受扇形影响), 「收起」 re-stacks. A click on
 *  the COLLAPSED stack opens Canvas with the SHOWN (front) card — swipe to the
 *  Nth card and the click follows the swipe (复报令 2026-10-06 19:43 A-1); the
 *  first card before any swipe (三修 ③). An EXPANDED row's whole-face click opens
 *  Canvas with THAT row's item (复验令 16:47) — the lightbox survives only as
 *  openMediaItemClick's pathless-inline fallback. ≤3 layers all show; a 4th+
 *  item is-buried into the 「展开 N」 (zcode-484 D2).
 *
 *  **标准组件 API**（fm-att-component-lib 批 2026-11-02 · 作者令「把主会话用的组件
 *  直接做成标准组件库让各面板调用」）：叠卡媒体组与 flat/file 卡同属卡语言组件库，
 *  数据参数化入、DOM 出；缺省 opts = 主会话行为**逐字不变**。
 *   · `opts.onOpen(item, index)`：开件动作（折叠态整面点击 = 当前 front 张，index =
 *     翻页序；展开态整行点击 = 该行）。缺省 = `openMediaItemClick`（Canvas/灯箱
 *     单点）；传自定义 fn = 宿主面板自管（如社交三窗的鉴权预览腿）——**只换动作，
 *     不换形态**（禁宿主再包第二层卡 DOM）。
 *   · `opts.cornerFor(item, index)`：展开行角标元素工厂。缺省 = `canvasCornerButton`
 *     （Canvas 次级入口）；返回 null/undefined = 该行不挂角标。
 *   · `area.popFaces`：字节填充句柄（dry 腿宿主用）——`[{item, index, els}]`，
 *     `els` = 该件的全部媒体元素（折叠层 + 展开层各一枚，文档序），调用方按序
 *     直填 `el.src`（`item.dry` 约定不变，见 hydrateMedia 头注）。
 *   · `opts.quoteDescFor(item, index)`：该张的引用描述符工厂（单张引用批 2026-11-02）。
 *     产物不挂在面上，只经 `area.popQuoteState()` 暴露（见下）；缺席 ⇒ null。
 *   · `area.popQuoteState()`：`{index, total, desc}` —— **当前张 = front**（拖动/横滑
 *     翻到的那张 = 折叠面显示卡 = 整面点击打开的卡）+ 该张描述符。footer 引用入口
 *     （msgQuote.initQuoteItemButton）消费本接驳点；面上零引用钮（作者令 2026-11-02
 *     11:00「图片引用在footer显示就行了。不需要hover图片的时候也显示一个图标」）。
 *
 *  🔴 **「展开 N」钮的位置不是 API 参数位**（fm-stack-pill-align 批 2026-11-02 ·
 *  作者令「把 buildMediaStack 的展开钮默认位改回与主会话逐字同款（同角、同边距、
 *  同形态），fm 调用点不许传位置类 opts 覆盖」）：钮的**默认位 = 主会话逐字同款**
 *  —— 组件默认 DOM 序 [pill, view] 即「钮在栈卡**朝会话中轴**一侧、垂直居中」，
 *  侧别镜像（用户侧/出向 = 钮在左 + margin-right 32px + 扇形朝左；LLM 侧/入向 =
 *  `order:3` + 钮在右 + margin-left 32px + 扇形朝右）与 220×280 卡面几何**全部**
 *  在 chat.css 单源（`.pop-stack-area` / `.row.pop-artifact.user` /
 *  `.row.pop-artifact:not(.user)` 族），宿主面板只做**同值镜像**（friends.css 的
 *  `.fm-msg.out/.in` 族）。⇒ 本组件的 opts **不得**长出位置类键（如 pillSide /
 *  钮角位 / 边距覆盖）——面板「钮位置不对」的修法是修宿主镜像或组件默认，绝不
 *  在调用点传覆盖参数（那会重新长出第二套几何算术，正是本批要挡的漂移形态）。
 *  fm 三窗（好友/群聊/设备）的调用点 = `messages.js::buildMediaStackGroup`，只传
 *  `onOpen` + `cornerFor`（动作 + 角标），零位置类键。 */
function buildMediaStack(items, opts) {
  // 缺省开件动作带图组（mobile-image-lightbox 批）：整组 items 递给
  // openMediaItemClick ⇒ 手机画廊可整组滑动切图；桌面腿不消费组，逐字不变。
  const openItem = (opts && typeof opts.onOpen === 'function')
    ? opts.onOpen
    : (it) => openMediaItemClick(it, items);
  const cornerFor = (opts && typeof opts.cornerFor === 'function') ? opts.cornerFor : null;
  // 引用入口移入 footer 批（2026-11-02 11:00 作者令「图片引用在footer显示就行了。
  // 不需要hover图片的时候也显示一个图标」）：叠卡面上**不再长**任何引用钮，改为把
  // 「当前张 + 该张引用描述符」暴露成接驳点 `area.popQuoteState()`（见下方），
  // footer 入口（msgQuote.initQuoteItemButton）消费 —— 面上零按钮，引用入口与
  // 文本/文件行同族（composer footer 动作行）。**只用动作位，不长相位置键**
  // （与 onOpen/cornerFor 同一纪律，见头注「展开 N 钮位置不是 API 参数位」）。
  const quoteDescFor = (opts && typeof opts.quoteDescFor === 'function') ? opts.quoteDescFor : null;
  // 展开态每卡独立 footer 的供给位（消息条目统一批 2026-11-18）：基座 =
  // chatItem.stackCardFooter；本组件只负责「何时存在」+ 状态标记。**合起态整组
  // footer** 由消费方按 stackGroupFooter 装配并挂在本组件派发的 NF_POP_EXPANDED
  // 事件上（唯一态机 = 本组件；不把 footer 塞进 `.pop-stack-area` 的横排行里，
  // 免得改动折叠卡几何与「展开 N」钮位）。
  const cardFooterFor = (opts && typeof opts.cardFooterFor === 'function') ? opts.cardFooterFor : null;
  const disableSwipe = Boolean(opts && opts.disableSwipe);
  const hideCardFavorite = Boolean(opts && opts.hideCardFavorite);
  // 自定义载荷（expando）面：lib.dom 无这些属性 —— 同一处声明类型，两个消费者
  // （popFaces 字节填充 / popQuoteState 引用接驳点）读同一份形状。
  const area = /** @type {HTMLDivElement & {
   *   popFaces?: Array<{item: any, index: number, els: Element[]}>,
   *   popQuoteState?: () => {index: number, total: number, desc: any},
   *   popExpanded?: () => boolean,
   *   __remotePointerObjectUrls?: Set<string>,
   * }} */ (document.createElement('div'));
  // UI 统一批（ui-unification-20261103-canvas-overlay）：形唯一家 = design-system.css
  // ⑨ .ds-media-stack 族；旧类保留为 DOM 寻址钩子（msgQuote/messages/smartCrop/
  // friends.css 镜像与既有 spec 全兼容）。
  area.className = 'pop-stack-area ds-media-stack' + (disableSwipe ? ' is-no-swipe' : '');
  area.__remotePointerObjectUrls = new Set();
  const cleanupPointerUrls = () => {
    for (const url of area.__remotePointerObjectUrls || []) URL.revokeObjectURL(url);
    area.__remotePointerObjectUrls?.clear();
  };
  const pointerUrlObserver = new MutationObserver(() => {
    if (!area.isConnected) { cleanupPointerUrls(); pointerUrlObserver.disconnect(); }
  });
  if (document.documentElement) pointerUrlObserver.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('beforeunload', cleanupPointerUrls, { once: true });
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'pill ds-media-stack__pill';
  pill.textContent = t('chat.popExpand', { n: items.length });
  const view = document.createElement('div');
  view.className = 'pop-stack-view ds-media-stack__view';
  const expandView = document.createElement('div');
  expandView.className = 'pop-expand-view ds-media-stack__expand';
  area.append(pill, view, expandView);

  /** 展开行宽度上限 = **本节点折叠卡脸宽度**（卡面尺度单源；宿主可把卡面收小）：
   *  主会话/好友窗卡脸 220 ⇒ min(220, EXPAND_MAX.w) = EXPAND_MAX.w，逐字不变；
   *  宿主收小卡面（引用牌 96 档，chat.css「引用牌 · 多图叠卡」）时展开行跟着收，
   *  不横向顶出宿主。读 view.offsetWidth（尚未布局时回落 EXPAND_MAX.w）。
   *  两条写入腿（load 回调的首次 fit / 展开动作前的 refit）**同一取值口**——
   *  只收在一条腿上会被另一条覆盖（实测：load 晚于展开时旧值 220 反写回来）。 */
  let faceWSeen = 0;   // 最近一次**可见**的卡脸宽度（展开后 view 被 display:none，offsetWidth 为 0）
  const expandMaxW = () => {
    const w = view.offsetWidth;
    if (w > 0) faceWSeen = w;
    return Math.min(faceWSeen || EXPAND_MAX.w, EXPAND_MAX.w);
  };

  let front = 0;
  let expanded = false;
  // 2026-10-30 fan order: the collapsed stack is ONE fixed 220×280 card face
  // (chat.css .pop-stack-view) with the stack-scoped `object-fit: cover` crop —
  // every entry, whatever its own ratio, is force-fit onto that face. No
  // fitLayer drives the stack box anymore; a face's natural ratio is only
  // consumed by its EXPANDED row (own-ratio fit, contain — 展开态不受扇形影响).
  const layers = items.map((item, i) => {
    const layer = document.createElement('div');
    layer.className = 'media-layer ds-media-card';
    layer.appendChild(mediaFace(item, 'stack', (w, h) => {
      fitLayer(expandLayers[i], w, h, EXPAND_MAX.w, EXPAND_MAX.h);
      if (expanded) settleExpandHeight();
      // 内容感知取景（作者令 2026-11-01 21:40 ①）：图片脸 load 报告点即取景点
      // —— 卡脸实测同比喂给滑窗择优 object-position（首报时盒子可能未布局，
      // 兜底 220/280 设计比）；视频脸无 img，零感知。中心回落与缓存都在
      // applySmartCrop 内（跨域污染/解码失败 = 不写内联样式 = 原几何中心）。
      const face = /** @type {HTMLImageElement|null} */ (layer.querySelector('img.pop-img'));
      if (face) {
        const box = view.getBoundingClientRect();
        applySmartCrop(face, box.height > 4 ? box.width / box.height : 220 / 280);
      }
    }, i < 3));
    view.appendChild(layer);
    return layer;
  });
  const expandLayers = items.map((item, i) => {
    const layer = document.createElement('div');
    layer.className = 'media-layer ds-media-card';
    layer.appendChild(mediaFace(item, 'expanded', (w, h) => {
      fitLayer(layer, w, h, expandMaxW(), EXPAND_MAX.h);
      if (expanded) settleExpandHeight();
    }, false));
    // 复验令 (2026-10-06 16:47 作者核查令; amends the 三修-era "expanded keeps
    // its zoom click" reading): an expanded row's WHOLE-face click opens CANVAS
    // with ITS item — the same single point as every other face. The expand
    // view has no pointer-capture drag leg, so a real click does reach this
    // layer (unlike the collapsed view — see the view-level binding below).
    layer.addEventListener('click', () => openItem(item, i));
    const canvasBtn = cornerFor ? cornerFor(item, i) : canvasCornerButton(item);
    if (canvasBtn) layer.appendChild(canvasBtn);
    // 叠卡面上零引用钮（引用入口移入 footer 批 2026-11-02 11:00 作者令）：单张
    // 引用改由 footer 入口按 `area.popQuoteState()` 取「当前张」——手势仲裁面
    // 因此更窄：拖动翻页/双指横滑仍是折叠盒唯一的两条手势，展开列只剩整面点击
    // （= 打开该张）与 Canvas 角标。
    // 展开后每个媒体项拥有自己的 footer 引用入口；描述符仅包含本项，
    // 身份仍由 startItemQuote 从所属行统一解析。
    const itemQuote = quoteDescFor ? quoteDescFor(item, i) : null;
    const card = document.createElement('div');
    card.className = 'pop-expanded-card';
    if (itemQuote) /** @type {any} */ (card).__nfItemQuoteDesc = itemQuote;
    card.appendChild(layer);
    // 展开态每卡独立 footer（消息条目统一批 2026-11-18）：基座 = chatItem
    // .stackCardFooter；下载键优先取调用方的 cardFooterFor（fm 面 = 鉴权下载键），
    // 否则回落主会话媒体下载键。字段/排列变体，基座一处。
    const cardDl = cardFooterFor ? cardFooterFor(item, i) : null;
    const cardFav = (!hideCardFavorite && item && item.path) ? createPopFavoriteStarButton([item]) : null;
    if (itemQuote || cardDl || cardFav) {
      const footer = stackCardFooter({
        download: cardDl || createMediaDownloadButton(item),
        favorite: cardFav,
        quote: itemQuote ? createMsgQuoteButton(itemQuote) : null,
      });
      card.appendChild(footer);
    }
    expandView.appendChild(card);
    return layer;
  });
  // 字节填充句柄（dry 腿宿主，见头注）：每件 = 折叠层 + 展开层两枚媒体元素。
  const faceElOf = (layer) => layer.querySelector('img, video, audio');
  area.popFaces = items.map((item, i) => ({
    item, index: i,
    els: [faceElOf(layers[i]), faceElOf(expandLayers[i])].filter(Boolean),
  }));

  // zcode-484 D2: only the front card and its two peeking neighbours are
  // painted. Every item past the third used to land on `layer-back` at the same
  // z-index as the third, so 4+ items overlapped indistinguishably (and clicks
  // could hit a buried card). The parked items are `display:none`.
  const VISIBLE_LAYERS = 3;
  // 翻页播报（冒泡）：拖动 / 双指横滑换「当前张」时通知宿主，footer 引用入口据此
  // 即时更新文案（不吃缓存）。零第二套状态 —— 每次 applyLayers（= front 变更的
  // 唯一落点）都发，宿主侧幂等去重。
  const announceFront = () => {
    area.dispatchEvent(new CustomEvent(EVENTS.NF_QUOTE_FRONT, { bubbles: true, detail: { index: front } }));
  };
  const ensureLayerHydrated = (layer, i) => {
    const item = items[i];
    if (!item) return;
    const media = /** @type {HTMLImageElement|HTMLVideoElement|HTMLAudioElement|null} */ (
      layer.querySelector('img.pop-img, video.pop-video, audio.pop-audio')
    );
    if (!media || media.src || media.currentSrc || media.dataset.nfHydrated === '1' || media.dataset.nfMediaFailed === '1') return;
    const wrap = media.closest('.pop-media') || layer;
    const failed = (el) => appendFailureNote(wrap, el, () => hydrateMedia(media, item, failed));
    hydrateMedia(media, item, failed);
  };
  const applyLayers = () => {
    layers.forEach((layer, i) => {
      const p = (i - front + layers.length) % layers.length;
      layer.classList.remove('layer-front', 'layer-mid', 'layer-back');
      layer.classList.add(['layer-front', 'layer-mid', 'layer-back'][Math.min(p, 2)]);
      layer.style.zIndex = String(3 - Math.min(p, 2));
      const buried = p > VISIBLE_LAYERS - 1;
      layer.classList.toggle('is-buried', buried);
      if (!buried || p === layers.length - 1) ensureLayerHydrated(layer, i);
    });
    announceFront();
  };
  applyLayers();

  // 引用接驳点（引用入口移入 footer 批 2026-11-02 11:00 作者令）：footer 入口问
  // 「这一组此刻是第几张、它的引用描述符是什么」——**当前张 = `front`**，即拖动
  // 翻页 / 双指横滑翻到的那一张（与折叠面显示卡、整面点击打开的卡同一序 ⇒ 零
  // 第二套「当前」定义）。`desc` 由宿主传入的 `quoteDescFor(index)` 产出，缺席
  // （旧宿主 / fm 三窗）⇒ null，footer 入口据此隐藏（零死入口）。
  area.popQuoteState = () => ({
    index: front,
    total: items.length,
    desc: quoteDescFor ? quoteDescFor(items[front], front) : null,
  });
  // Footer 引用粒度跟随可见形态：折叠时宿主引用整组，展开后逐行引用。
  area.popExpanded = () => expanded;

  // 三修 ③ (2026-10-06 10:59 作者截图令), 复验修正 (16:47 作者核查令), 复报令
  // A-1 修 (2026-10-06 19:43 作者截图令): a click on the COLLAPSED stack opens
  // CANVAS with the SHOWN (front) card — the same single point the flat face
  // and the file card share (三修 ②). The old tap-advance retires; switching
  // cards stays on drag/swipe, and a real drag's suppressClick window keeps
  // the swipe from also firing this open.
  //
  // The listener lives on `view`, NOT on the layers — the 复验 root cause: the
  // drag leg calls view.setPointerCapture() on pointerdown, and per the
  // pointer-events spec the click synthesized after a captured pointer fires
  // at the CAPTURE target. Every layer-level click listener was therefore dead
  // code for real clicks (trace: pointerup@view, click@view, NO click@layer) —
  // a JS element.click() skips the pointer sequence entirely, which is exactly
  // why the 10:59 三修 read green in the spec yet never fired for the author.
  // `view` IS the front card's box (layers are inset:0), so a click here is a
  // click on the collapsed stack. (`stack` is declared below; the body only
  // runs on real events, after the declaration.)
  //
  // A-1 病根 (复报令 19:43): the 复验 rebinding hardcoded items[0] — the swipe
  // index (`front`, the same variable applyLayers paints from) never reached
  // the click path, so after a swipe to the Nth card the click still opened
  // the first. Read `front` live: swipe to N → click opens N. Before any
  // swipe front === 0 — the 三修 ③ first-item face, unchanged. (`front` is a
  // `let` captured by this closure; TDZ is unreachable because a click can
  // only fire after the builder returned.)
  view.addEventListener('click', () => {
    if (stack.suppressClick) return;
    openItem(items[front], front);
  });

  /** The expanded column's natural height: the sum of its layers plus the
   *  column gap. Every layer has a definite height (its own ratio × the column
   *  width) even while its bytes are still loading, so the value is stable.
   *  手机端展开态（chat.css `body.mobile-layer … :has(> .pop-expand-view.show)`）
   *  把栈区改成列向、胶囊落在栈底独立一行 ⇒ 过渡高度同时带上行缝与胶囊高度，
   *  否则高度过渡终点少算一行（过渡结束清 height 时跳高）。桌面横排零变化。 */
  const expandHeight = () => {
    const base = Array.from(expandView.children).reduce((s, c) => {
      const el = /** @type {HTMLElement} */ (c);
      return s + el.offsetHeight;
    }, 0) + 20 * (expandView.children.length - 1);
    const cs = getComputedStyle(area);
    if (cs.flexDirection !== 'column' || !pill.offsetHeight) return base;
    return base + (parseFloat(cs.rowGap) || 0) + pill.offsetHeight;
  };

  /** 展开列宽度 = **折叠卡脸宽度**（卡面尺度单源）：主会话/好友窗的卡脸是 220
   *  ⇒ 与 EXPAND_MAX.w 同值、逐字不变；宿主把卡面尺度收小（引用牌 96 档，
   *  chat.css「引用牌 · 多图叠卡」）时展开行跟着收，不横向顶出宿主。
   *  展开行宽是 fitLayer 写在每个 layer 上的**内联 px**（首次由 load 腿按
   *  220 上限写入），故展开动作前按 dataset.nfRatio 重算一次 —— 几何算术仍只在
   *  组件内（零宿主参数、零 !important）。 */
  const refitExpanded = () => {
    expandLayers.forEach((layer) => {
      const r = String(layer.dataset.nfRatio || '').split('x').map(Number);
      if (r.length === 2 && r[0] > 0 && r[1] > 0) {
        fitLayer(layer, r[0], r[1], expandMaxW(), EXPAND_MAX.h);
      }
    });
  };

  /** zcode-484 D4: a media that reports its ratio AFTER the expand animation
   *  started would grow the column mid-flight (the old code summed a lazy
   *  image's 0-height box and then jumped). Re-target the live height instead —
   *  a single transition, no jump. No-op outside the animated expand window. */
  const settleExpandHeight = () => {
    if (!expanded || !motionEnabled()) return;
    if (!area.style.height) return; // the transition already settled
    area.style.height = expandHeight() + 'px';
  };

  // `motion` is read per toggle (not captured) so the same builder serves the
  // main window and a subagent popup without a second code path.
  const setExpanded = v => {
    if (expanded === v) return;
    expanded = v;
    if (v) expandLayers.forEach((layer, i) => {
      const item = items[i];
      const media = /** @type {HTMLImageElement|HTMLVideoElement|HTMLAudioElement|null} */ (layer.querySelector('img.pop-img, video.pop-video, audio.pop-audio'));
      if (media && !media.currentSrc) {
        const failed = (el) => appendFailureNote(layer, el, () => hydrateMedia(media, item, failed));
        hydrateMedia(media, item, failed);
      }
    });
    area.dispatchEvent(new CustomEvent(EVENTS.NF_POP_EXPANDED, { bubbles: true, detail: { expanded: v } }));
    pill.textContent = v ? t('chat.popCollapse') : t('chat.popExpand', { n: items.length });
    // 展开前把展开行宽度对到本节点的卡脸宽度（见 refitExpanded 头注）。
    if (v) refitExpanded();
    if (!motionEnabled()) {
      // UI-G static window: no height transition and NO settle timer — the
      // two faces swap in one frame and the element keeps its natural height.
      // Same visible result (克制 ≠ 破功), zero periodic work added.
      area.style.height = '';
      view.style.display = v ? 'none' : '';
      expandView.classList.toggle('show', v);
      return;
    }
    const h0 = area.offsetHeight;
    view.style.display = v ? 'none' : '';
    expandView.classList.toggle('show', v);
    const h1 = v ? expandHeight() : view.offsetHeight;
    area.style.height = h0 + 'px';
    void area.offsetHeight;
    area.style.height = h1 + 'px';
    setTimeout(() => { area.style.height = ''; smartScroll(); }, 460);
  };
  pill.addEventListener('click', () => setExpanded(!expanded));

  // Drag-to-switch (pointer events; a real drag suppresses the click so a
  // swipe does not double-fire as a bring-to-front).
  const stack = { suppressClick: false };
  let switching = false;
  const pendingSteps = [];
  const reduceStackMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Animate only the two participating cards; commit the new fan slots together.
  // 有边界（#5825 作者令「我觉得还是要有到底和到顶这个设计」）：到顶/到底**不回绕**
  // （改前 (front+step+n)%n 首尾循环切卡废除）。键盘/滚轮腿的边界反馈 = 栈面闪
  // data-nf-stack-edge + 前卡沿手势反向轻弹微移（与灯箱 nf-gal-edge-* 同语；
  // 触屏拖动腿的阻尼+回弹在 stackSwipe，经 isEdgeAt/onEdgeBlocked 接驳）。
  const EDGE_NUDGE_PX = 14;
  const EDGE_FLASH_MS = 900;
  let stackEdgeTimer = 0;
  const flashStackEdge = (step) => {
    view.setAttribute('data-nf-stack-edge', step < 0 ? 'first' : 'last');
    if (stackEdgeTimer) clearTimeout(stackEdgeTimer);
    stackEdgeTimer = setTimeout(() => {
      stackEdgeTimer = 0;
      view.removeAttribute('data-nf-stack-edge');
    }, EDGE_FLASH_MS);
  };
  const stackEdgeFeedback = (step) => {
    flashStackEdge(step);
    const layer = layers[front];
    if (!layer || reduceStackMotion() || !motionEnabled() || typeof layer.animate !== 'function') return;
    // 轻弹方向与灯箱同语：试图越出的一侧，卡被「顶回来」（step<0 在第一张往左，
    // 卡向右弹 +14px；step>0 在最后一张往右，卡向左弹 −14px）。
    const nx = step < 0 ? EDGE_NUDGE_PX : -EDGE_NUDGE_PX;
    layer.animate([
      { transform: 'translate3d(0,0,0) scale(1)' },
      { transform: `translate3d(${nx}px,0,0) scale(.99)`, offset: 0.4 },
      { transform: 'translate3d(0,0,0) scale(1)' },
    ], { duration: 240, easing: 'ease-out' });
  };
  const switchFront = (step) => {
    if (!step) return;
    if (switching) { pendingSteps.push(step); return; }
    const target = stackTarget(front, step, layers.length);
    if (target.blocked) { stackEdgeFeedback(step); return; }   // 到顶/到底：弹一下，不切
    const layer = layers[front];
    const next = layers[target.index];
    const finish = () => {
      layers.forEach(el => { el.style.visibility = ''; });
      layer.style.transform = '';
      layer.style.willChange = '';
      front = target.index;
      applyLayers();
      switching = false;
      view.classList.remove('is-switching');
      stack.suppressClick = false;
      if (pendingSteps.length) switchFront(pendingSteps.shift());
    };
    if (reduceStackMotion() || !motionEnabled()) { finish(); return; }
    switching = true;
    stack.suppressClick = true;
    view.classList.add('is-switching');
    const from = layer.style.transform || 'translate3d(0,0,0) rotate(0deg) scale(1)';
    const motionStyle = getComputedStyle(view);
    const duration = parseFloat(motionStyle.getPropertyValue('--ds-dur-stack-switch')) * 1000;
    const easing = motionStyle.getPropertyValue('--ds-ease-stack-switch').trim();
    const options = { duration, easing };
    // Establish final slot geometry before starting, then animate every visible
    // final slot from behind the incoming face to its actual fan transform.
    const oldFront = front;
    layer.style.transform = '';
    front = target.index;
    applyLayers();
    front = oldFront;
    const targets = layers.map(el => getComputedStyle(el).transform);
    const outgoingBuried = layer.classList.contains('is-buried');
    layer.classList.remove('is-buried');
    const direction = step > 0 ? -1 : 1;
    const animations = [];
    for (const el of layers) {
      if (el === layer || el === next || el.classList.contains('is-buried')) continue;
      animations.push(el.animate([
        { transform: 'translate3d(0,0,0) scale(.90)' },
        { transform: targets[layers.indexOf(el)] },
      ], { ...options, fill: 'both' }));
    }
    // 出场卡单一连续路径：沿手势方向飞离到顶点（画外扇面之外、与其余层零
    // 重叠的窗口），层级在顶点窗口翻转（像素不可见），再沿连续曲线回到终态
    // 槽位。旧实现把顶点后的行程折叠成 45%→46% 一帧的离散重定位（画外→
    // 终态槽位 + z 4→0 同时翻）—— 几何跳变已删，两端 t=0/t=1 几何不变。
    // 埋层卡顶点后回到全遮挡口袋位（与第三卡同款 scale(.90) 起点槽），终态
    // 的 display:none 在完全遮挡处接手 —— 不再有画外卡整卡显隐。
    const flyout = `translate3d(${direction * 120}%,0,0) scale(.94)`;
    const outgoingTarget = outgoingBuried ? 'translate3d(0,0,0) scale(.90)' : targets[layers.indexOf(layer)];
    animations.push(layer.animate([
      { transform: from, zIndex: 4, offset: 0 },
      { transform: flyout, zIndex: 4, offset: .45 },
      { transform: flyout, zIndex: 0, offset: .46 },
      // A shared mirrored envelope keeps the visible return balanced until the
      // final slot handoff; the existing target still owns the settled fan.
      { transform: `translate3d(${direction * 14}px,0,0) scale(.92)`, zIndex: 0, offset: .981 },
      { transform: outgoingTarget, zIndex: 0, offset: 1 },
    ], { ...options, fill: 'both' }));
    animations.push(next.animate([
      { transform: `translate3d(${-direction * 12}%,0,0) scale(.94)` },
      { transform: 'translate3d(0,0,0) scale(1)' },
    ], { ...options, fill: 'both' }));
    Promise.allSettled(animations.map(a => a.finished)).then(() => { finish(); animations.forEach(a => a.cancel()); });
  };
  attachStackSwipe({
    view,
    getFrontLayer: () => layers[front],
    getFrontIndex: () => front,
    getLayerCount: () => layers.length,
    isSwitching: () => switching,
    isMotionEnabled: () => motionEnabled(),
    isDisabled: () => disableSwipe,
    switchFront,
    // 有边界接驳（#5825）：拖动腿的越界判定与切卡共用 stackTarget 单源——越界侧
    // 拖动被阻尼、松手不切卡只回弹 + 闪边界状态（视觉回弹由 snapBack 承担）。
    isEdgeAt: (s) => stackTarget(front, s, layers.length).blocked,
    onEdgeBlocked: flashStackEdge,
    onOpenCurrent: () => openItem(items[front], front),
    state: stack,
  });

  return area;
}
export { buildMediaStack };

/** A single media item renders flat — no pill, no stack, no switching. Its box
 *  takes the media's own ratio (zcode-484 D1/D3), so a lone wide screenshot is
 *  not cropped into a portrait box. An AUDIO item has no ratio to report — the
 *  `is-audio` class retires the fallback ratio box so the flat face collapses
 *  to the controls strip (chat.css) instead of a mostly-empty 4/3 frame.
 *  三修 ② (2026-10-06 10:59 作者截图令): a click on the whole image card opens
 *  CANVAS (openMediaItemClick = the file card's single point when a path
 *  exists, the 主题三 lightbox for pathless inline bytes). The corner button
 *  stays as the explicit entry — same handler, same single point. */
/** Single media item — flat, no stack, no switching. (Rendering出口：fm-att-card-unify
 *  批 2026-11-02 起好友/群/设备三窗的图片附件卡同接本面 —— 主会话卡语言的**唯一**家，
 *  禁第二套媒体卡实现。视频/音频件同走本面（item.kind 驱动面内 `<video>`/`<audio>`，
 *  形态与主会话 Pop 媒体卡逐字同款）。)
 *  **标准组件 API**（fm-att-component-lib 批 2026-11-02）`opts`（可省；省略/无键 =
 *  主会话既有行为**逐字不变**）：
 *   · `opts.onOpen(item)`：整面点击动作。缺省 = `openMediaItemClick`（Canvas/灯箱
 *     单点）；传 `null` = 不挂面内点击（调用方自己在宿主根上挂，如社交三窗的可点面）；
 *     `opts.onClick` = 旧名兼容位（onOpen 在场即优先）；
 *   · `opts.corner`：面角标元素（替代默认 Canvas 角标）；`null` = 不挂角标；
 *   · `box.popFaces`：字节填充句柄（dry 腿宿主用）——`[{item, index:0, els:[mediaEl]}]`。 */
function buildMediaFlat(item, opts) {
  const box = document.createElement('div');
  box.className = 'pop-media-flat' + (item.kind === 'audio' ? ' is-audio' : '');
  box.appendChild(mediaFace(item, 'expanded', (w, h) => fitLayer(box, w, h, STACK_MAX.w, EXPAND_MAX.h)));
  const click = opts && ('onOpen' in opts ? opts.onOpen : ('onClick' in opts ? opts.onClick : undefined));
  if (typeof click === 'function') box.addEventListener('click', () => click(item));
  else if (click === undefined) box.addEventListener('click', () => openMediaItemClick(item, undefined, box));
  let corner = opts && 'corner' in opts ? opts.corner : undefined;
  if (corner === undefined) corner = canvasCornerButton(item);
  if (corner) box.appendChild(corner);
  const mediaEl = box.querySelector('img, video, audio');
  // 自定义载荷面（expando，lib.dom 无此属性）：与 buildMediaStack 的 area 同形状。
  if (mediaEl) /** @type {any} */ (box).popFaces = [{ item, index: 0, els: [mediaEl] }];
  return box;
}
export { buildMediaFlat };

/* ─────────────── file-card face ─────────────── */

// ── Pop 文件卡右键菜单（pop-file-card-ctx 批 2026-12-01 · 作者令）────────────
// 作者令逐字：「我们需要对Pop的文件的右键的能力进行增强，比如可以支持右键复制路径
// （这个我应该做了，但是没有合并），支持在所在设备的文件浏览器打开。」
//
// 契约：
//   ① 「复制路径」：git 全史（--all/-S/stash/worktree）未找到作者所说已做未合并的
//      实现 ⇒ 本批新做。跨机卡复制 remotePath（文件的真实路径——`path` 只是本机
//      pickup 副本身份），本机卡复制 path；
//   ② 「在所在设备的文件浏览器中打开」：本机卡走 /api/reveal-path（引擎 argv 执行，
//      与 canvas 页签同一份 REST 单点）；跨机卡带 device 走同一端点的远端腿（引擎
//      经设备通道让**对端**执行同样的定位——对端两道闸 = Pop 跨设备引用同一套：
//      共享白名单 EgressWhitelist + nf-file 凭据阶梯）。对端引擎过旧
//      （peer-too-old）或无打开器（peer-unsupported）⇒ toast 显式文案，不静默；
//   ③ 文件不存在（探测 dryRun 同一套判据）⇒ 点了给「文件已不存在」提示，不假装成功；
//   ④ 入口：桌面右键 + Android 长按原生补发的 contextmenu 同一入口；iOS/不补发
//      contextmenu 的触屏走 600ms 长按计时器（与行引用菜单 attachQuoteMenu 同参数）；
//      菜单壳 = 全站通用 showPopupMenu（手机层自动变全屏动作表 + 返回键）。

/** 复制路径的取值单点：跨机卡 = remotePath（对端真实路径）；本机卡 = path。 */
function fileCardCopyText(item) {
  const remote = typeof item.remotePath === 'string' ? item.remotePath.trim() : '';
  const local = typeof item.path === 'string' ? item.path.trim() : '';
  return remote || local;
}

/** Pop 文件卡挂右键/长按菜单（本机卡与跨机卡同函数；`item.device && item.remotePath`
 *  在场 = 跨机卡——与 defaultOpen 的跨机判据同键）。 */
function attachFileCardContextMenu(card, item) {
  if (!card || !item) return;
  const device = typeof item.device === 'string' ? item.device.trim() : '';
  const remotePath = typeof item.remotePath === 'string' ? item.remotePath.trim() : '';
  const isRemote = !!(device && remotePath);
  const copyText = fileCardCopyText(item);
  const revealPath = isRemote ? remotePath : copyText;

  const openMenu = (x, y) => {
    // 远端卡与平台能力无关（打开器在对端）；本机卡先问引擎（GET，缓存单点）——
    // 本机无打开器 ⇒ 本项不出现（与 canvas 页签同一判据）。
    const ready = isRemote ? Promise.resolve({ supported: true, target: '' }) : revealCapability();
    ready.then((cap) => {
      const items = [];
      if (copyText) {
        items.push({
          icon: 'copy',
          label: t('chat.popCopyPath'),
          onClick: () => {
            navigator.clipboard?.writeText(copyText)
              .then(() => window.__showToast?.(t('chat.copied'), 'success'))
              .catch(() => {});
          },
        });
      }
      if (isRemote || (cap && cap.supported)) {
        const label = isRemote
          ? t('chat.popRevealOnDevice')
          : t(REVEAL_LABEL_KEY[cap.target] || REVEAL_LABEL_KEY['file-manager']);
        // 探测先发不等：点下时按探测结果决定「执行」还是给原因（同一份判据在
        // 引擎侧——远端卡在对端跑同一套闸）。
        const probe = revealProbe(revealPath, isRemote ? device : undefined);
        items.push({
          icon: 'external-link',
          label,
          onClick: () => {
            Promise.resolve(probe).then((v) => {
              if (v && v.ok) revealNow(revealPath, isRemote ? device : undefined);
              else window.__showToast?.(revealRefusalText(v), 'error');
            });
          },
        });
      }
      if (isRemote) {
        items.push({
          icon: 'save',
          label: t('chat.popSaveSourceCopy'),
          onClick: async () => {
            try {
              const { readRemotePointer } = await import('./remotePointer.js');
              const { blob } = await readRemotePointer({ device, path: remotePath });
              const landed = await saveFileBlob(blob, item.name || remotePath.split(/[\\/]/).pop() || 'file');
              notifyLanding(landed);
            } catch (err) {
              console.warn('[popArtifacts] remote source save failed', err);
              window.__showToast?.(t('messages.attachUnavailable'), 'error');
            }
          },
        });
      }
      const rowEl = card.closest('.row');
      // 逐件批（作者令 2026-12-12「每个文件都应该有 footer」·「绝不串项」）：卡下
      // footer 的引用钮与右键菜单「引用」必须指同一件——描述符由装配点挂在卡上
      // （`__nfItemQuoteDesc`，与叠卡展开卡同一载荷名）；无标注（旧行/非 Pop 调用方）
      // ⇒ 回落行级描述符（改前语义，零回归）。
      const itemDesc = /** @type {any} */ (card).__nfItemQuoteDesc || null;
      const quoteItem = rowEl ? quoteMenuItemForRow(rowEl, itemDesc) : null;
      // icon 字段（task#4749 阶段 2，加性）：锚定浮层网格的图标位；桌面玻璃面板路径忽略。
      if (quoteItem) items.push({ ...quoteItem, icon: 'quote' });
      if (items.length) {
        // 手机层 = 锚定浮层（task#4749 阶段 2 · 作者令「只换消息类菜单的壳」②⑤）：
        // 锚 = 文件卡本体（桌面右键 + Android 原生补发 contextmenu、iOS 计时腿
        // 同一 openMenu 收口，两条腿都命中本分支）；桌面右键玻璃面板逐字不变。
        if (isMobileInteractionLayer()) showAnchoredMenu(card, x, y, items);
        else showPopupMenu(x, y, items);
      }
    });
  };

  // 桌面右键 + Android 长按（系统原生补发 contextmenu）同一入口；后者在移动层
  // 也放行（本批任务面③明确手机长按可用——与 attachQuoteMenu 的移动层放行不同，
  // 本菜单就是要给手机的）。
  let lpTimer = 0;
  let lpFired = false;
  let lpX = 0;
  let lpY = 0;
  const lpCancel = () => { if (lpTimer) clearTimeout(lpTimer); lpTimer = 0; };
  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    lpCancel();          // 原生腿已接管：掐掉 JS 计时腿（防同一按两次开）
    lpFired = true;      // 随后的 touchend 吞掉（长按不派发卡片的打开 click）
    openMenu(e.clientX, e.clientY);
  });
  // iOS / 不补发 contextmenu 的触屏：长按计时腿（600ms 静置，10px 内移动不动）。
  card.addEventListener('touchstart', (e) => {
    lpCancel();
    lpFired = false;
    if (e.touches.length !== 1) return;
    lpX = e.touches[0].clientX;
    lpY = e.touches[0].clientY;
    lpTimer = setTimeout(() => {
      lpTimer = 0;
      lpFired = true;
      openMenu(lpX, lpY);
    }, 600);
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    const touch = e.touches[0];
    if (!touch || Math.hypot(touch.clientX - lpX, touch.clientY - lpY) > 10) lpCancel();
  }, { passive: true });
  card.addEventListener('touchend', (e) => {
    lpCancel();
    if (lpFired) { e.preventDefault(); lpFired = false; }
  }, { passive: false });
  card.addEventListener('touchcancel', () => { lpCancel(); }, { passive: true });
}

/** File card（渲染出口：fm-att-card-unify 批 2026-11-02 起三窗文件附件卡同接本面 ——
 *  名称/大小/footer 信息行与打开交互的**唯一**家，禁第二套文件卡实现。）
 *  **标准组件 API**（fm-att-component-lib 批 2026-11-02）`opts`（可省）：
 *   · `opts.subNote`：footer 信息行的**追加段**（状态语义，如「已过期」）——信息结构
 *     等价适配（fm-att-card-unify 批申报）：`[类型, 大小, 追加段] · join`；
 *   · `opts.extras`：附加行元素数组（**整行折行**挂卡尾之前——上传进度条/状态注记行
 *     等全宽挂件的标准参数位；宿主卡根需自持 `flex-wrap`）；
 *   · `opts.ctxMenu`：Pop 文件卡右键菜单（pop-file-card-ctx 批 2026-12-01，见
 *     [[attachFileCardContextMenu]]）——只由 Pop 交付行装配点传入，其余调用方
 *     （上传 chips / 三窗附件卡）零感知。
 *
 *  🔴 消息行统一批（作者令 2026-12-12，R2）：**「打开」是 item 的能力**，不是调用方
 *  的覆盖位 —— `trailing` / `onOpen` 两个公开覆盖位已从本 API 撤除（门禁
 *  scripts/check-message-item-unify.mjs M14 断言覆盖数 = 0）。
 *   · `item.open` = 函数 ⇒ 整卡点击**与**卡尾键都执行它（好友窗 = previewAttachmentOf
 *     流式开 Canvas，bot 窗 = openPopArtifact；卡不知道区别）；
 *   · `item.open === false` ⇒ 该件**不可打开**：不挂卡尾键、不挂卡级点击（上传芯片等
 *     尚无 path 的中间态；禁「可点但点了没反应」的死键）；
 *   · 缺省（无键）+ 有 path/pointer ⇒ 主会话口径 openPopArtifact（逐字保留）。
 *   卡尾恒为「在 Canvas 打开」圆键；**下载统一进行 footer**（`.msg-copy.msg-dl`，
 *   多件走整组键），本卡不再携带下载键。
 */
function buildFileCard(item, opts) {
  const card = document.createElement('div');
  card.className = 'file-card';
  const icon = fileIconStyle(item.ext);
  const meta = document.createElement('div');
  meta.className = 'fc-meta';
  const name = document.createElement('div');
  name.className = 'fc-name';
  name.textContent = item.name || (item.path || '').split('/').pop() || item.path || '';
  name.title = item.path || '';
  const sub = document.createElement('div');
  sub.className = 'fc-sub';
  const sizeText = humanSize(item.size);
  const pointer = item.pointer || (item.device && item.remotePath ? { device: item.device, path: item.remotePath } : null);
  const legacyPickupNote = item.remotePointer && pointer && item.path && item.path !== pointer.path
    ? '旧远端附件副本 · 只读 · 重开回源'
    : '';
  sub.textContent = [String(icon.label), sizeText, legacyPickupNote, (opts && opts.subNote) || ''].filter(Boolean).join(' · ');
  if (legacyPickupNote) card.dataset.legacyRemotePickup = 'readonly';
  /** 默认点击动作（主会话口径）：有 path 才动作；无 path 渲染但不动作。
   *  跨机 Pop 批：远端引用件（item.device/remotePath 在场）把来源身份一并交给
   *  openPopArtifact —— `item.path`（pickup 副本）只是页签身份，打开/重开走
   *  openOptimisticFile 的来源设备取件腿重验授权与新鲜度。 */
  const defaultOpen = () => {
    const ptr = item.pointer || (item.device && item.remotePath ? { device: item.device, path: item.remotePath } : null);
    if (!item.path && !ptr) return;
    if (ptr) openPopArtifact(ptr.path, item.name, ptr.device, ptr.path, item.project);
    else openPopArtifact(item.path, item.name, undefined, undefined, item.project);
  };
  // 打开能力 = item 的（R2）；显式 false ⇒ 无能力（禁死键）。
  const openable = item.open !== false;
  const openAction = typeof item.open === 'function'
    ? () => item.open(item)
    : defaultOpen;
  if (openable) card.addEventListener('click', () => openAction());
  let btn = null;
  if (openable) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fwd-btn';
    btn.setAttribute('aria-label', t('chat.popOpenCanvas'));
    setHtmlTree(btn, FORWARD_ICON + '<span class="fwd-tip">' + escapeHtml(t('chat.popOpenCanvas')) + '</span>');
    // #491 主题三: a card without an absolute path (a live user attachment whose
    // bytes ride inline, path unknown until the backend resolves it) renders but
    // opens nothing — never a bogus workspace-open-item with an empty path.
    btn.addEventListener('click', e => {
      e.stopPropagation();
      openAction();
    });
  }
  const iconEl = document.createElement('div');
  iconEl.className = 'fc-icon ' + icon.cls;
  iconEl.textContent = icon.label;
  // Pop 文件卡的逐卡引用图标已回滚（作者令 2026-12-01「为什么我们pop的文件旁边
  // 多了一个引用的图标，这个样式需要回滚」）：20b357f6b 在此追加的 `quoteRef` ⇒
  // `.fc-quote-btn` 卡尾引用键整体撤下；行级引用入口仍在 footer 信息条（行
  // attachQuoteMenu 挂点，本函数零参与）。右键能力（复制路径/在文件浏览器打开）
  // 由 opts.ctxMenu 承载，见 attachFileCardContextMenu。
  card.append(iconEl, meta);
  if (Array.isArray(opts && opts.extras)) opts.extras.forEach(x => { if (x) card.appendChild(x); });
  if (btn) card.appendChild(btn);
  meta.append(name, sub);
  if (opts && opts.ctxMenu) attachFileCardContextMenu(card, item);
  return card;
}
export { buildFileCard };

/** True when a Pop payload item is a URL card (2026-12-16 URL card batch:
 *  `kind === 'url'` / `itemType === 'url'` or a non-empty `url` field). */
function isUrlItem(item) {
  return !!item && (item.kind === 'url' || item.itemType === 'url'
    || (typeof item.url === 'string' && item.url.trim() !== ''));
}

/** URL card face: the SAME `.file-card` skeleton and click affordance as a file
 *  card (icon + title + address line + 「在 Canvas 打开」 button). Clicking the
 *  card or its button opens the Canvas iframe tab via openPopArtifact — no
 *  Canvas tab opens by itself (same contract as file cards). */
function buildUrlCard(item) {
  const url = String(item.url || '').trim();
  let host = '';
  try { host = new URL(url).host; } catch { /* keep raw url as label */ }
  const label = item.name || item.title || host || url;
  const address = url.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || url;
  const card = buildFileCard({
    kind: 'url', name: label, path: url, ext: 'url',
    open: () => openPopArtifact(url, label),
  }, { subNote: address });
  card.classList.add('url-card');
  card.dataset.url = url;
  return card;
}

/* ── 存量「已存至」兼容渲染（媒体统一适配批 2026-10-20）──────────────────
 * 社交通道入站媒体统一前的存量行是**纯文本**注入：「[图片] 已存至 <path>
 * （原始文件名 n），可用 Read 查看」（WeixinIlinkBridgePlugin.mediaLine 两种
 * 拼装——微信腿存量 + 飞书腿现役同款）。识别器把该行**换算**成媒体附件
 * （kind 标签→image/video/file，原始文件名→name，路径→path），让存量行走与
 * 新登记行**同一张媒体气泡面**（buildUserMediaRow），文本气泡随之隐去。
 * 严格匹配 = fail-open：不匹配/缺路径 ⇒ null（调用方保持原文本行渲染，零回归）。
 * 识别纯前端（后端不迁移存量行）；文件已亡 ⇒ 媒体面自身的失败占位与控制台
 * 失败脸同款（路径仍在灯箱/Canvas 可读）。 */

/** mediaLine 的严格形状（两种拼装各一例）：
 *   「[图片] 已存至 /root/m1-pic.png（原始文件名 pic.png），可用 Read 查看」
 *   「[视频] 已存至 /root/m2-clip.mp4，可用 Read 查看」 */
const LEGACY_MEDIA_LINE = /^\[(图片|视频|文件)\] 已存至 (.+?)(?:（原始文件名 (.+)）)?，可用 Read 查看$/;

/** kind 标签 → 附件 type（识别是**恢复**不是分类：kind 原样带回最富形态——
 * 新登记行的 type 判据仍是控制台管线的 image|file，两侧各守其源）。 */
const LEGACY_MEDIA_TYPE = { '图片': 'image', '视频': 'video', '文件': 'file' };

/** @returns {Array|null} 换算出的媒体附件数组；非媒体行 ⇒ null。 */
export function legacyMediaAttsOf(text) {
  if (typeof text !== 'string') return null;
  const m = LEGACY_MEDIA_LINE.exec(text.trim());
  if (!m) return null;
  const path = (m[2] || '').trim();
  if (!path || path.includes('..')) return null;
  const name = (m[3] || '').trim() || path.split('/').pop() || 'file';
  return [{ type: LEGACY_MEDIA_TYPE[m[1]] || 'file', name, path }];
}

/** Live 渲染/历史恢复共用的行级换算：附件在场 ⇒ 原样；否则试存量识别。
 *  返回 {atts, text} —— atts = 有效附件；text = 仍需文本气泡的内容
 *  （媒体接管 ⇒ ''，与控制台纯图发送同形）。 */
export function unifyUserMediaFace(text, attachments) {
  const atts = Array.isArray(attachments) ? attachments.filter(a => a && typeof a === 'object') : [];
  if (atts.length) return { atts, text: text || '' };
  const legacy = legacyMediaAttsOf(text);
  return legacy ? { atts: legacy, text: '' } : { atts, text: text || '' };
}

/* ─────────────── row assembly ─────────────── */

/* ── #491 主题三: user attachments on the Pop faces (AC-S2/S3/S4) ──────────
 * The author's 2026-10-05 12:14 ruling: user input media/files behave EXACTLY
 * like the LLM Pop faces — small file cards (Canvas open), WeChat multi-image
 * stacking, and INDEPENDENT card placement (「不是放消息的下面了，而是像LLM
 * Pop的那样是单独的卡片」). One mapping + one row builder, both sharing the
 * exact face builders above, so the two sides cannot drift apart. */

/** File-name → extension (no dot → ''). (导出：fm-att-card-unify 批 —— 三窗文件卡
 *  同一扩展名单点，禁第二份 ext 解析。) 实现 = 叶子模块 `fileIcon.js`（同一份
 *  re-export，见上方 fileIconStyle 段）。 */

/** UiMessage.User.attachment → the pop-item shape the faces consume.
 *  `resolver` (optional) replaces the ticket leg for user bytes: the uploads
 *  route is a different URL family than /api/nf-file, and byte-leg unification
 *  is explicitly a LATER batch (PLAN §4 — 登记不承诺本期).
 *  ref/taskRef attachments return null — they keep their in-bubble face. */
export function popItemFromAttachment(att, resolver) {
  if (!att || typeof att !== 'object') return null;
  if (att.type === 'ref' || att.type === 'taskRef') return null;
  const name = String(att.name || '');
  const path = typeof att.path === 'string' ? att.path : '';
  const size = Number(att.size) || undefined;
  const media = mediaKind({ name, path, mime: att.mime, kind: att.type });
  if (media) {
    return {
      kind: media,
      name,
      // Inline preview wins (the live send always carries one); after a cache
      // strip the uploads resolver takes over via `path`.
      src: (typeof att.preview === 'string' && att.preview.startsWith('data:')) ? att.preview : '',
      path,
      ext: extOf(name),
      size,
      resolver,
    };
  }
  if (!name && !path) return null;
  return { kind: 'file', name: name || path.split('/').pop() || 'file', path, ext: extOf(name), size };
}

/** 叠卡单张的引用描述符（2026-11-02 单图引用批）：只带**这一张**的附件
 *  （引用牌的缩略/文件名 = 被引那张），并带 itemIndex/itemTotal 作位置标注
 *  ⇒ 同组三张的引用牌彼此可区分（摘要「第 N/total 张」+ 单张缩略）。宿主身份
 *  （messageId/sessionId/sender）不走这里 —— msgQuote.startItemQuote 从行级
 *  描述符统一解析（挂点零身份算术）。 */
function stackItemQuoteDesc(item, index, total) {
  const isMedia = item.kind === 'image' || item.kind === 'video';
  const itemPath = item.path || item.remotePath || (typeof item.url === 'string' ? item.url : '');
  const itemName = item.name || itemPath.split(/[\\/]/).pop() || '';
  return {
    kind: isMedia ? 'image' : 'file',
    fileName: itemName,
    path: itemPath,
    attachments: [{
      type: isMedia ? item.kind : 'file',
      name: itemName,
      path: itemPath,
      preview: (typeof item.src === 'string' && item.src.startsWith('data:')) ? item.src : undefined,
    }],
    itemIndex: index,
    itemTotal: total,
  };
}

/** The INDEPENDENT media row for one user message's non-ref attachments — the
 *  exact same row shape a Pop payload builds (`.row.pop-artifact` + faces), so
 *  「与 LLM Pop 卡片同层同形」 holds by construction. The `user-media` marker
 *  class is the QA/spec hook. Returns null when nothing displayable remains
 *  (refs-only messages keep the plain user row).
 *  opts.ts = 所属消息时间戳（footer 信息条时间档；live/重放/补丁三腿各自传入，
 *  0/缺席 ⇒ 无时间档——防御门，正常链路恒带）。 */
export function buildUserMediaRow(attachments, opts) {
  const resolver = opts && typeof opts.resolver === 'function' ? opts.resolver : undefined;
  const ts = opts && Number(opts.ts) > 0 ? Number(opts.ts) : 0;
  const items = (attachments || [])
    .map(a => popItemFromAttachment(a, resolver))
    .filter(Boolean);
  if (!items.length) return null;
  const media = items.filter(it => ['image', 'video', 'audio'].includes(it.kind));
  const files = items.filter(it => !['image', 'video', 'audio'].includes(it.kind));
  if (!media.length && !files.length) return null;
  // 行身份（引用/撤回寻址面）：msgId 在装配前生成 ⇒ 交给 messageRow 落 data-msg-id，
  // 引用菜单在装配后挂到同一行（行壳/对齐/附件区/footer 归属不再本文件拼）。
  const msgId = nextChatMsgId();
  /** @type {HTMLElement[]} 卡节点（内容仍由本文件的卡组件产出；容器由 messageRow 给） */
  const cards = [];
  if (media.length === 1) cards.push(buildMediaFlat(media[0]));
  else if (media.length > 1) {
    // 单张引用入口（2026-11-02 11:00 作者令移入 footer）：叠卡每张各自的描述符
    // —— 张数 = media 组（拖动/横滑翻页的同一序）；footer 入口按当前 front 取。
    cards.push(buildMediaStack(media, {
      quoteDescFor: (it, i) => stackItemQuoteDesc(it, i, media.length),
    }));
  }
  // 逐卡引用图标已回滚（作者令 2026-12-01）：buildFileCard 不再吃 quoteRef，
  // 文件卡回到「图标+名+信息行+在 Canvas 打开键」原形；行级引用入口 = footer 信息条。
  files.forEach(f => cards.push(buildFileCard(f)));
  // footer 信息条（手机端长按退役批 2026-10-31 作者令）：与文本消息底部信息条
  // 同族 .duration-badge——时间 + 下载（常用操作），触屏触达不再依赖长按；
  // 引用钮由 mountQuoteFooterButton（attachQuoteMenu 的 rAF 收敛）挂进同一徽章。
  // 装配单点 = buildMediaRowFooterBadge（Pop 交付卡 footer 批 2026-11-01 起，
  // 用户媒体行与 LLM Pop 行同一装配器——零第二套装配）。作为**整组 footer**交给
  // 行装配器（归属裁定与叠卡展开态监听在 messageRow 单点，禁第二套 expand 判断）。
  const badge = buildMediaRowFooterBadge(items, ts, items);
  // 行壳 / 附件区 / 整组 footer 归属 = messageRow 单点（作者令 2026-12-12 批3）。
  const row = messageRow({
    variant: 'bot-media',
    side: 'user',
    id: msgId,
    ts: ts || undefined,
    files: cards,
    groupFooter: badge,
  });
  // quote-message 一期（spec §2.1/§2.5）：媒体/文件行可引用（仅引用项，无正文
  // 可复制）。多条 stack 摘要取首项（引用对象 = 行）。
  // 附件批（2026-10-31 作者令「引用要支持你发的文件 图片等」）：描述符随带
  // **全量**附件清单（type/name/path/preview）——引用块据此渲染附件缩略带；
  // 文本行引用时经 msgQuote.siblingMediaAttsOf 按同 msgId 合入（微信整消息语义）。
  {
    const first = items[0] || {};
    const d = first.kind === 'image' || first.kind === 'video'
      ? { kind: 'image', fileName: first.name, path: first.path }
      : { kind: 'file', fileName: first.name || (first.path || '').split('/').pop(), path: first.path };
    attachQuoteMenu(row, {
      ...d,
      attachments: items.map(it => ({
        type: (it.kind === 'image' || it.kind === 'video') ? it.kind : 'file',
        name: it.name || (it.path || '').split('/').pop() || '',
        path: it.path || '',
        preview: it.src || undefined,
      })),
      senderRole: 'user', senderName: t('chat.quoteSenderMe'), ts: ts || Date.now(),
    });
  }
  return row;
}

/* ── footer 信息条装配单点（Pop 交付卡 footer 批 2026-11-01 作者令）─────────
 * 用户媒体行（buildUserMediaRow）与 LLM Pop 交付行（buildPopArtifactRow）共用：
 * 时间档 + 下载键，视觉逐字同族（.duration-badge / .duration-badge-divider /
 * .msg-copy.msg-dl 全站既有规则，零新 CSS）。引用钮不在此装配——由
 * attachQuoteMenu 的 rAF 收敛（mountQuoteFooterButton）挂进该条；Pop 交付行的这条
 * 落在卡区内（`.pop-group > .pop-stack-group-footer`），因此那里就是叠卡视角的
 * 引用入口位（与用户媒体行的整组徽章同一点装配，见 mountQuoteFooterButton 头注）。
 * 下载键只在**单件行**挂：一枚键对叠卡/多文件里哪一件负责说不清，宁缺毋假
 * （多件行 footer 仍带时间档）。字节两腿（path / 内联 data:）皆缺 ⇒ 不挂键
 * （零假按钮；attachmentsSaved 补丁腿重渲后 path 到位即补挂）。 */
function buildMediaRowFooterBadge(items, ts, favTargets) {
  // 装配单点 = chatItem.stackGroupFooter（消息条目统一批 2026-11-18）：合起态
  // 整组 footer 基座；本处只给字段（时间档 + 整组下载键）。
  const badge = stackGroupFooter({
    items,
    ts,
    downloadFor: (its) => (its && its.length > 1 ? createGroupDownloadButton(its) : createMediaDownloadButton(its && its[0])),
  });
  // 星标收藏（pop-favorite-star 批 2026-12-01）：只由 Pop 交付行（buildPopArtifactRow）
  // 传 favTargets——用户自发媒体行（buildUserMediaRow）不带星。一颗星管整组条目，
  // 每条目各成一条收藏记录；构建/星态/写链单点在 popFavoriteStar.js。
  if (Array.isArray(favTargets) && favTargets.length) {
    badge.appendChild(createPopFavoriteStarButton(favTargets));
  }
  return badge.childElementCount > 0 ? badge : null;
}

/* ── footer 下载键（手机端长按退役批 2026-10-31）──────────────────────────
 * 视觉族复用 .msg-copy（复制/引用钮同档 12px 灰键；.copied 绿勾 / .copy-failed
 * 红态规则全站既有 ⇒ 零新 CSS），.msg-dl 标记类作探针/特化钩。字节腿 =
 * nfViewerSource 账本单点（path 腿，零新增取字节路）/ 内联 data: 腿（未落盘的
 * live 图直接落盘为本地文件）；两腿皆缺 ⇒ 不挂键（零假按钮）。 */
const DOWNLOAD_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
const DL_CHECK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
// 字形导出（fm-att-card-unify 批 2026-11-02）：三窗下载键与主会话 footer 下载键
// 同一枚 SVG 单点（禁第二份拷贝——字形漂移即第二套样式）。
export { DOWNLOAD_SVG, DL_CHECK_SVG };
// 角键工厂导出（附件卡角键统一批 2026-12-14）：fm 媒体面角键与主会话同一工厂
// （同字形 FWD_ICON / 同 chrome .pop-media-canvas / 同标题语义），动作由调用方
// 给等价开件腿——禁第二份角键实现。
export { canvasCornerButton };

function hasDownloadSource(item) {
  return !!(item && ((item.device && item.remotePath) || item.path || (typeof item.src === 'string' && item.src.startsWith('data:'))));
}

// Store-only ZIP keeps the group a single download without a compression dependency.
function createGroupDownloadButton(items) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-copy msg-dl msg-group-dl';
  btn.title = t('messages.attachDownload');
  btn.setAttribute('aria-label', btn.title);
  setHtmlTree(btn, DOWNLOAD_SVG);
  if (items.some(item => !hasDownloadSource(item))) {
    btn.disabled = true;
    btn.title = t('messages.groupDownloadUnavailable');
    btn.setAttribute('aria-label', btn.title);
    return btn;
  }
  let busy = false;
  btn.addEventListener('click', async e => {
    e.stopPropagation();
    if (busy) return;
    busy = true;
    const urls = [];
    try {
      const entries = [];
      const used = new Set();
      for (const [i, item] of items.entries()) {
        let url = item.src && item.src.startsWith('data:') ? item.src : '';
        if (!url && item.path) {
          ({ url } = await nfViewerSource({ absPath: item.path, objectUrl: null, pane: null }));
          urls.push(url);
        }
        if (!url) throw new Error('Attachment has no downloadable source');
        const response = await fetch(url);
        if (!response.ok) throw new Error('Attachment download failed');
        const bytes = new Uint8Array(await response.arrayBuffer());
        let name = (item.name || String(item.path || '').split('/').pop() || `file-${i + 1}`).replace(/[\\/]/g, '_');
        while (used.has(name)) name = `${i + 1}-${name}`;
        used.add(name);
        entries.push({ name, bytes });
      }
      if (entries.length > 65535) throw new Error('Too many attachments for ZIP');
      const parts = [], central = [];
      let offset = 0;
      const encoder = new TextEncoder();
      for (const entry of entries) {
        const name = encoder.encode(entry.name);
        if (name.length > 65535 || entry.bytes.length > 0xffffffff || offset + entry.bytes.length + name.length + 30 > 0xffffffff) throw new Error('Attachment exceeds ZIP size limit');
        let crc = 0xffffffff;
        for (const byte of entry.bytes) {
          crc ^= byte;
          for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
        crc = (crc ^ 0xffffffff) >>> 0;
        const local = new Uint8Array(30 + name.length), l = new DataView(local.buffer);
        l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true);
        l.setUint32(14, crc, true); l.setUint32(18, entry.bytes.length, true); l.setUint32(22, entry.bytes.length, true);
        l.setUint16(26, name.length, true); local.set(name, 30);
        const dir = new Uint8Array(46 + name.length), d = new DataView(dir.buffer);
        d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x800, true);
        d.setUint32(16, crc, true); d.setUint32(20, entry.bytes.length, true); d.setUint32(24, entry.bytes.length, true);
        d.setUint16(28, name.length, true); d.setUint32(42, offset, true); dir.set(name, 46);
        parts.push(local, entry.bytes); central.push(dir); offset += local.length + entry.bytes.length;
      }
      const centralSize = central.reduce((sum, dir) => sum + dir.length, 0);
      const end = new Uint8Array(22), eocd = new DataView(end.buffer);
      eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, entries.length, true); eocd.setUint16(10, entries.length, true);
      eocd.setUint32(12, centralSize, true); eocd.setUint32(16, offset, true);
      const archive = new Blob([...parts, ...central, end], { type: 'application/zip' });
      // mobile-download 批（2026-11-18）：整组 zip 是一枚**普通文件** ⇒ 手机层经落点
      // 单点走分享「存储到文件」（可指定位置）/ 能力不支持时原 `<a download>` + 落点提示。
      const landed = await saveFileBlob(archive, 'attachments.zip');
      if (landed.route !== 'cancelled') { btn.classList.add('copied'); setTimeout(() => btn.classList.remove('copied'), 1500); }
      notifyLanding(landed);
    } catch (err) {
      console.warn('[popArtifacts] group download failed', err);
      btn.classList.add('copy-failed'); setTimeout(() => btn.classList.remove('copy-failed'), 2000);
    } finally {
      urls.forEach(url => URL.revokeObjectURL(url));
      busy = false;
    }
  });
  return btn;
}

/** 下载键工厂（单件行专用；不可下载 ⇒ null）。成功态复用 .copied 绿勾 1.5s
 *  自清（复制钮同节奏）；失败态复用 .copy-failed 红键 2s 自清 + console 取证。 */
function createMediaDownloadButton(item) {
  if (!item) return null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-copy msg-dl';
  const label = t('messages.attachDownload');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  setHtmlTree(btn, DOWNLOAD_SVG);
  if (!hasDownloadSource(item)) {
    btn.disabled = true;
    btn.title = t('messages.attachUnavailable');
    btn.setAttribute('aria-label', btn.title);
    return btn;
  }
  let busy = false;
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (busy) return;
    busy = true;
    const flash = (cls, svg, ms) => {
      setHtmlTree(btn, svg);
      btn.classList.add(cls);
      setTimeout(() => { setHtmlTree(btn, DOWNLOAD_SVG); btn.classList.remove(cls); }, ms);
    };
    let url = '';
    try {
      if (item.device && item.remotePath) {
        const { readRemotePointer } = await import('./remotePointer.js');
        const fetched = await readRemotePointer({ device: item.device, path: item.remotePath });
        url = fetched.url;
      } else if (item.path) {
        ({ url } = await nfViewerSource({ absPath: item.path, objectUrl: null, pane: null }));
      } else {
        url = URL.createObjectURL(await (await fetch(item.src)).blob());
      }
      const name = item.name || String(item.remotePath || item.path || '').split(/[\\/]/).pop() || 'file';
      const blob = await (await fetch(url)).blob();
      // mobile-download 批（2026-11-18）：落点收归单点——手机层图片/视频走系统分享
      // （可入相册）/ 其它文件分享到「存储到文件」（可指定位置）；能力不支持 ⇒ 原
      // `<a download>` + 落点提示。桌面层逐字保留原行为。
      const landed = await saveFileBlob(blob, name);
      if (landed.route !== 'cancelled') flash('copied', DL_CHECK_SVG, 1500);
      notifyLanding(landed);
      // blob URL 由下载侧消费；延迟回收（nfViewerSource 腿的 URL 挂 document.body
      // 不会被 canvas-tab-closed 回收，这里就是它的清理点）。
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* already dead */ } }, 60_000);
    } catch (err) {
      console.warn('[popArtifacts] media download failed', err);
      flash('copy-failed', DOWNLOAD_SVG, 2000);
    } finally {
      busy = false;
    }
  });
  return btn;
}

/* ── imageref-media（2026-10-09 修复批）：图片文件引用的消息内面 ─────────────
 * 症状（用户 2026-10-09 07:45 现场报）：「引用文件」入口（explorer 右键 引用 /
 * explorer 行拖拽 / canvas 引用——#303 P0 40c199bd1 归一）把一切文件引用成
 * refType:'file'，消息内引用面（reference.renderMessageRef）对文件引用只出
 * att-ref-card（文档图标 + 文件名 + IMG 角标[typeLabel] + 截断路径[source 行]）
 * ——图片引用没有媒体预览分支。本构建器给图片引用**同一张 Pop 媒体预览卡**
 * （buildMediaFlat 复用，零第二套面）：ref.source.path 是工作区绝对路径，字节走
 * hydrateMedia 的 nf-file 票腿（不传 resolver ⇒ 不走 uploads 腿，与 explorer /
 * Canvas 读工作区图片同一路由）；整面点击 = openMediaItemClick → openPopArtifact
 * 单点开 Canvas（ref 恒带 path，与引用跳转 jumpRef 同一动作族）。引用身份保留在
 * dataset（refType/refPath）+ .att-ref-media 标记类（spec 钩）。非图片引用不进
 * 此分支——文件卡只给非图片。 */
export function buildImageRefMediaFace(ref) {
  const src = (ref && ref.source) || {};
  const name = String(src.fileName || src.title || '');
  const path = typeof src.path === 'string' ? src.path : '';
  const item = { kind: 'image', name, path, ext: extOf(name) };
  const face = buildMediaFlat(item);
  face.classList.add('att-ref-media');
  face.dataset.refType = 'file';
  face.dataset.refPath = path;
  return face;
}

/* ── attachmentsSaved 原位补丁（用户附件点击统一批 2026-10-08）──────────────
 * live 发送腿的行渲染早于后端落盘：item 只有 data/preview、没有 `path`，于是
 * 每张脸都在「作者刚发完就看的那一条」上降级（媒体整面点击走 pathless 灯箱、
 * 文件卡点击是死的三修 ②/#491 形态）。后端在 ui.json 落盘后回传
 * `attachmentsSaved`（WebSocketRoutes.scala，载荷 = 与 ui.json 同形的
 * [{name,type,path}]），本模块——行的唯一属主——用**同一套 builders** 原位
 * 重渲该行：补丁后的行与历史恢复腿、与 Pop 行逐字节同构，打开动作仍是
 * openPopArtifact 单点，零第二套开法。 */

/** sessionId → [{row, atts, ts}] FIFO（上限 8）：等待落盘路径的 live 行。上限只是
 *  防御性保鲜——正常流里帧在发送后毫秒级到达即消费掉条目；帧丢失（旧后端）时
 *  条目随上限滚动，且 att 对象本就被在 DOM 的行闭包持有，登记不放大保留面。 */
const pendingUserMediaRows = new Map();
const PENDING_MEDIA_ROWS_CAP = 8;

/** Live 渲染登记钩子（chat.js renderUserBubble 唯一调用方）。ts = 消息时间戳，
 *  补丁腿重渲 footer 信息条时间档与 live 腿同值（手机端长按退役批 2026-10-31）。 */
export function registerUserMediaRow(sessionId, row, atts, ts) {
  if (!sessionId || !row || !Array.isArray(atts) || !atts.length) return;
  const list = pendingUserMediaRows.get(sessionId) || [];
  list.push({ row, atts, ts: Number(ts) > 0 ? Number(ts) : 0 });
  if (list.length > PENDING_MEDIA_ROWS_CAP) list.splice(0, list.length - PENDING_MEDIA_ROWS_CAP);
  pendingUserMediaRows.set(sessionId, list);
}

/** `attachmentsSaved` 消费端：`saved` 与行的 atts 顺序严格一致（同一条非 ref
 *  线上列表，index 对 index），name 逐位对表做错位防御；path 为 null（保存失败/
 *  未解析）的项保持原样——那张脸维持 pathless 现状，绝不派假 open。 */
export function patchUserMediaRow(sessionId, saved) {
  const list = pendingUserMediaRows.get(sessionId);
  if (!list || !list.length || !Array.isArray(saved) || !saved.length) return;
  const i = list.findIndex(e =>
    e.atts.length === saved.length &&
    saved.every((s, k) => s && e.atts[k] && s.name === e.atts[k].name));
  if (i < 0) return;
  const entry = list.splice(i, 1)[0];
  saved.forEach((s, k) => {
    if (s && typeof s.path === 'string' && s.path) entry.atts[k].path = s.path;
  });
  const fresh = buildUserMediaRow(entry.atts, { ts: entry.ts });
  if (fresh && entry.row.isConnected) {
    // 重放腿同形对齐（附件批 2026-10-31 口径的重放侧补齐）：原位重渲不换消息身份——
    // 替换行继承原行的 data-msg-id，引用寻址/兄弟行合入判据（按同 msgId 找
    // .row.user-media）在补丁后仍然成立。
    fresh.dataset.msgId = entry.row.dataset.msgId || fresh.dataset.msgId;
    entry.row.replaceWith(fresh);
  }
}

/**
 * Build the artifact row for one Pop payload: media group (stack or flat) on
 * top, file cards under it, the failed-paths chip last. Returns null when the
 * payload carries no displayable item (callers keep the plain tool row).
 *
 * opts.ts = 所属工具消息时间戳（footer 信息条时间档；live 腿 Date.now() /
 * 重放两腿 m.timestamp，0/缺席 ⇒ 无时间档——防御门）。footer/引用批（作者令
 * 2026-11-01 16:19）：LLM Pop 交付行补与文件/图片消息同族的 footer 信息条——
 * 时间档 + 下载键（单件行，装配单点 buildMediaRowFooterBadge）+ 引用钮
 * （attachQuoteMenu 同一挂点，rAF 收敛进徽章；描述符 = 首项 kind/文件名/path，
 * 全量 items 随带 ⇒ 引用块渲染缩略带，与用户媒体行同语义）。行挂自己的
 * msgId（live nextChatMsgId；重放腿由调用方覆写为 historyMsgId(i)+'-pop'）——
 * 引用寻址落卡行本体，不串到同轮的工具行。
 */
/** The payload kinds that ride the MEDIA face (stack / flat); everything else
 *  is a file card. canvas-media Wave2 adds `audio` beside image/video. */
const MEDIA_KINDS = new Set(['image', 'video', 'audio']);

export function buildPopArtifactRow(payload, opts) {
  const ts = opts && Number(opts.ts) > 0 ? Number(opts.ts) : 0;
  const items = (payload.items || []).filter(it => it && (typeof it.path === 'string' || typeof it.remotePath === 'string' || typeof it.src === 'string' || isUrlItem(it)));
  if (!items.length) return null;
  const media = items.filter(it => MEDIA_KINDS.has(it.kind));
  const files = items.filter(it => !MEDIA_KINDS.has(it.kind));
  const urlOnly = items.length === 1 && isUrlItem(items[0]);

  const row = document.createElement('div');
  row.className = 'row pop-artifact';
  // quote-message 语义（Pop 交付卡 footer 批 2026-11-01）：行可引用 + footer
  // 信息条引用钮。摘要 = [图片]/[文件] 首项文件名（§2.5 表，媒体行同款）；
  // attachments 随带全量 items ⇒ 引用块缩略带与用户媒体行同构。
  row.dataset.msgId = nextChatMsgId();
  {
    const first = items[0] || {};
    const firstPath = first.path || first.remotePath || (typeof first.url === 'string' ? first.url : '');
    const firstName = first.name || firstPath.split(/[\\/]/).pop() || '';
    const d = MEDIA_KINDS.has(first.kind)
      ? { kind: 'image', fileName: firstName, path: firstPath }
      : { kind: 'file', fileName: firstName, path: firstPath };
    attachQuoteMenu(row, {
      ...d,
      attachments: items.map(it => {
        const itPath = it.path || it.remotePath || (typeof it.url === 'string' ? it.url : '');
        return {
          type: MEDIA_KINDS.has(it.kind) && it.kind !== 'audio' ? it.kind : 'file',
          name: it.name || itPath.split(/[\\/]/).pop() || '',
          path: itPath,
          preview: (typeof it.src === 'string' && it.src.startsWith('data:')) ? it.src : undefined,
        };
      }),
      senderRole: 'ai', senderName: rootDisplayName(), ts: ts || Date.now(),
    });
  }
  const group = attachmentArea('pop-group');
  row.appendChild(group);

  // ── 逐件 footer（作者令 2026-12-12 21:48「你一次pop多个文件 每个文件都应该有
  // footer」+ 手机暗色截图：图片 + preview.html + docs-plan.md 三件里只有末尾那件
  // 下方挂了 footer）────────────────────────────────────────────────────────
  // 判据：**交付组内每一件（文件卡 / 独立媒体块 / 合起态叠卡）各有自己的 footer**，
  // 且按钮作用于**它自己**那一件（DOM 包含关系 = 动作归属关系：footer 挂在
  // `.pop-item-unit`（卡/媒体块 + footer 的竖列单元）内，`data-nf-item-path` 记身份）。
  // 与 mixed-attachment-footer 批 2026-11-28（「同一条交付行只显示一套时间/操作」）
  // 的关系 = **作者令修订**，不是回退：那次报障的实证是「N 条**完全相同**的工具栏
  // （同 ts + 同款键）」——本批两条防线让重复不再发生：
  //   ① 逐件 footer **不带时间档**（时间只在行信息条出现一次；基座 =
  //      chatItem.stackCardFooter，与叠卡展开态每卡 footer 同一枚组件）；
  //   ② 无叠卡的混排/多件组不再挂整组下载/收藏/引用操作条（它紧贴最末一张卡，正是被
  //      误读成「最后一件的 footer」的那一条），只留时间档一枚。
  // 单件交付组（items.length === 1）**逐字保留**改前形态：行信息条 = 该件的
  // 时间+下载+收藏+引用（该件的 footer 与行 footer 同作用域，无需第二枚）。
  // 叠卡（多张图折叠）合起态 = 一个可见块 ⇒ 它的**块级条就是该块唯一操作行**：
  // **时间 + ZIP + 星标 + 引用**（作者令 2026-12-13 19:47「把时间并进叠卡条，去掉
  // 多余时间行」——与用户发送的叠卡单行逐字同形，行末不再另出一枚孤立时间条），
  // 作用域 = 叠卡内各件（SFP-REQ-001 的「合起态整组下载」语义按块成立）；
  // 展开态仍是每卡自己的 footer（组件既有分态，未改），整组条退场且**时间节点移到
  // 行末时间条**（同一节点搬迁，绝不复制）；收起即回到单行。行级引用（整条消息）与
  // 逐件引用在 msgQuote 的 rAF 收敛里分流：叠卡在场 ⇒ 引用钮挂在**本条卡区操作条**
  // （`.pop-group > .pop-stack-group-footer`，与用户媒体行的整组徽章同一枚组件、
  // 同一个挂点函数 ⇒ 叠卡视角下卡片旁就是引用入口，作者令 2026-12-13 对齐）；
  // 文件件各件自己的 footer 承载逐件引用，互不串项。
  const multi = items.length > 1;
  const descOf = (item) => stackItemQuoteDesc(item, items.indexOf(item), items.length);
  /** 逐件 footer（唯一样式基座 = chatItem.stackCardFooter：下载 / 收藏 / 引用）。 */
  const perItemFooter = (item, desc) => stackCardFooter({
    download: createMediaDownloadButton(item),
    favorite: (item && typeof item.path === 'string' && item.path) ? createPopFavoriteStarButton([item]) : null,
    quote: desc ? createMsgQuoteButton(desc) : null,
  });

  let stackArea = null;
  let stackFooter = null;
  if (media.length === 1) {
    const box = buildMediaFlat(media[0]);
    if (multi) group.appendChild(buildItemUnit(box, perItemFooter(media[0], descOf(media[0])), media[0]));
    else group.appendChild(box);
  } else if (media.length > 1) {
    // 单张引用入口：叠卡每张各有描述符，footer 入口按当前 front 取该张。
    stackArea = buildMediaStack(media, {
      quoteDescFor: (it, i) => stackItemQuoteDesc(it, i, media.length),
    });
    group.appendChild(stackArea);
    // 合起态块级条 = 该叠卡的**唯一操作行**：时间 + ZIP + 星标 + 引用（作者令 2026-12-13
    // 19:47「把时间并进叠卡条，去掉多余时间行」）——时间档随 ts 传入本条，行末不再另出
    // 一枚孤立时间条；作用域 = 本叠卡内的媒体件（块 = 本叠卡的可见面）。
    if (multi) {
      stackFooter = buildMediaRowFooterBadge(media, ts, media);
      if (stackFooter) group.appendChild(stackFooter);
    }
  }
  // ctxMenu（pop-file-card-ctx 批 2026-12-01 作者令）：Pop 交付卡右键 = 复制路径 +
  // 在所在设备的文件浏览器打开（跨机卡经 device 通道让对端定位；本机卡 argv 直执行）。
  // 逐件引用描述符同时挂在卡上（`__nfItemQuoteDesc` = 右键菜单「引用」的对象，
  // 与卡下 footer 的引用钮同一件，绝不串项）。
  files.forEach((f) => {
    // URL card (2026-12-16 URL card batch): same card click-to-open contract as
    // the file card — the Canvas iframe tab opens only when the user clicks.
    const isUrl = isUrlItem(f);
    const card = isUrl ? buildUrlCard(f) : buildFileCard(f, { ctxMenu: true });
    if (!multi) {
      group.appendChild(card);
      return;
    }
    const desc = descOf(f);
    /** @type {any} */ (card).__nfItemQuoteDesc = desc;
    group.appendChild(buildItemUnit(card, perItemFooter(f, desc), f));
  });

  const failed = payload.fileRefs && Number(payload.fileRefs.failed) > 0;
  if (failed) {
    const warn = document.createElement('div');
    warn.className = 'pop-warn';
    const reasons = (payload.warnings || [])
      .map(w => (w && (w.ref || '')).split('/').pop())
      .filter(Boolean)
      .slice(0, 3)
      .join(', ');
    warn.textContent = t('chat.popFailed', { n: Number(payload.fileRefs.failed) }) + (reasons ? ' — ' + reasons : '');
    group.appendChild(warn);
  }
  // 行信息条：**叠卡在场时不再出**（时间已并入卡区条 = 单行，见上）；单件组 = 该件的
  // 全套（装配单点 buildMediaRowFooterBadge，逐字保留改前形态）；无叠卡的多件组 =
  // 只留时间档（动作逐件归各自 footer，见上方逐件批注）。
  // URL card (single-item group): timestamp + quote footer only — no download
  // key / star (a URL has no file bytes to download or favourite).
  const badge = stackArea
    ? null
    : (urlOnly || multi ? stackGroupFooter({ items: [], ts }) : buildMediaRowFooterBadge(items, ts, items));
  if (badge && badge.childElementCount > 0) row.appendChild(badge);
  // 合起态块级条的显隐由叠卡的唯一态机驱动（展开 ⇒ 块级条退场，逐卡 footer 承担）。
  // 🔴 监听挂在**块级条本身的存在性**上，不挂在行信息条上（叠卡引用入口对齐批
  // 2026-12-13）：叠卡卡区操作条是引用钮的宿主（msgQuote.mountQuoteFooterButton
  // 对 `.pop-group > .pop-stack-group-footer` 优先挂钮），无时间戳的行信息条会被弃
  // （childElementCount === 0）——若仍按 `badge` 是否入行来决定是否挂监听，这类行的
  // 块级条在展开后就不会退场，会与逐卡 footer 重复显示（作者报障的「一套工具栏」形态）。
  // 🔴 时间**只有一个节点**（绝不复制/绝不双时间行）：合起态在卡区条内（单行 = 时间 +
  // 下载 + 星标 + 引用，与用户发送的叠卡逐字同形）；展开态整组条退场 ⇒ 同一条时间节点
  // 移到行末时间条（作者令 2026-12-13 19:47 第 2 条「展开时时间不丢、收起回单行」）。
  if (stackArea && stackFooter) {
    const timeEl = stackFooter.querySelector('.duration-badge-time');
    let rowTimeBar = null;
    stackArea.addEventListener(EVENTS.NF_POP_EXPANDED, (e) => {
      const d = /** @type {CustomEvent} */ (e).detail;
      const expanded = !!(d && d.expanded);
      stackFooter.style.display = expanded ? 'none' : '';
      if (!timeEl) return;
      if (expanded) {
        if (!rowTimeBar) rowTimeBar = stackGroupFooter({ items: [], ts: 0 });
        if (!rowTimeBar.isConnected) row.appendChild(rowTimeBar);
        rowTimeBar.appendChild(timeEl);
      } else {
        if (rowTimeBar && rowTimeBar.contains(timeEl)) stackFooter.insertBefore(timeEl, stackFooter.firstChild);
        if (rowTimeBar && rowTimeBar.isConnected) rowTimeBar.remove();
      }
    });
  }
  return row;
}

/** 逐件单元（Pop 多件交付组）：卡/媒体块 + **它自己的 footer** 的竖列容器。
 *  DOM 包含关系 = 动作归属关系（作者令 2026-12-12「每个文件都应该有 footer」：
 *  点哪一件的 footer 就作用于哪一件）。单元只做竖排与身份标注（`data-nf-item-path`），
 *  卡面/媒体盒几何仍由 `.file-card` / `.pop-media-flat` 既有规则给（零新几何）。
 *  @param {HTMLElement} card 卡节点或媒体块
 *  @param {HTMLElement|null} footer 该件的 footer（chatItem.stackCardFooter 产物）
 *  @param {any} item 该件的 Pop 条目（取身份路径）
 *  @returns {HTMLElement} `.pop-item-unit` */
function buildItemUnit(card, footer, item) {
  const unit = document.createElement('div');
  unit.className = 'pop-item-unit';
  const p = item && typeof item.path === 'string' ? item.path : '';
  if (p) unit.dataset.nfItemPath = p;
  unit.appendChild(card);
  if (footer) unit.appendChild(footer);
  return unit;
}

/**
 * #491 placement note (2026-10-05 author ruling 「Pop的文件和媒体，要按时间顺序
 * 显示，不要总是在文字的最下方。而是像微信一样，按时间顺序显示」): the artifact
 * row is appended IN PLACE by its render path — `row.after(artifactRow)` in
 * chat.js renderTool, plain doc-order appends in persistence.js's two replay
 * legs. The UI-D turn-end re-anchor that used to live here
 * (placeArtifactRowsAtTurnEnd + the `_artifactsSeen` latch + the
 * `artifactsSeen()` telemetry hook) is physically removed: its semantic was
 * superseded two days after it shipped, and a dead switch would only grow
 * maintenance surface. The retained R8 invariants are structural and do not
 * need this pass: the row is `.row.pop-artifact` (never `.row.tool`), so
 * turnGroup's tuck set cannot swallow it.
 */

/**
 * The Pop tool's PROCESS row face (spinner → check, like every tool) — plain
 * icon + label, no body, no rainbow-name click-to-open (opening moved to the
 * file cards' forward buttons).
 */
export function renderPopToolRow(card, label, summary, isError) {
  const icon = isError
    ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M18 6L6 18M6 6l12 12"/></svg>'
    : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4caf50" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>';
  const parts = String(label || '').split('\n', 2);
  setHtmlTree(card, '<span class="icon ' + (isError ? 'err' : 'ok') + '">' + icon + '</span>' +
    '<div class="content"><div class="label">' + escapeHtml(parts[0] || 'Pop') + ' &mdash; ' +
    escapeHtml(summary || '') + '</div></div>');
}

/**
 * LEGACY Pop row face (pre-pop-upgrade histories): rainbow filename inline in
 * the label, whole card clickable to re-open in Canvas. Kept byte-compatible
 * with the shipped renderer (moved verbatim out of chat.js, where it lived
 * since the imgfix batch) so old sessions replay unchanged — new Pop calls
 * always carry the payload face above instead.
 * Shared between live renderTool and history restore. Returns true if the
 * card was handled (Pop tool), false otherwise.
 */
export function applyLegacyPopCard(card, label, summary, inputJson, isError) {
  const _toolName = label ? label.split('(')[0].split('\n')[0].trim() : '';
  if (_toolName !== 'Pop' || !inputJson) return false;

  const icon = isError
    ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M18 6L6 18M6 6l12 12"/></svg>'
    : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4caf50" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>';
  const art = popArtifactFromInput(label, inputJson);
  const popFilePath = art ? art.filePath : '';
  const popTitle = art ? art.title : '';
  const popFileName = popFilePath.split('/').pop() || popFilePath;
  const popLocalLabel = localizeToolLabel(label);
  const popLocalSummary = localizeToolSummary(summary, label);
  const popLabelParts = popLocalLabel.split('\n', 2);
  const rainbowName = '<span class="pop-rainbow-name">' + escapeHtml(popTitle || popFileName) + '</span>';
  const summaryHtml = escapeHtml(popLocalSummary).replace(escapeHtml(popFileName), rainbowName);
  const labelHtml = escapeHtml(popLabelParts[0]) + ' &mdash; ' + summaryHtml
    + (popLabelParts.length > 1 ? '<br><span class="tool-detail">' + escapeHtml(popLabelParts[1]) + '</span>' : '');
  card.classList.add('pop-tool-card');
  setHtmlTree(card, '<span class="icon ' + (isError ? 'err' : 'ok') + '">' + icon + '</span>' +
    '<div class="content"><div class="label">' + labelHtml + '</div></div>');
  if (popFilePath) {
    card.addEventListener('click', () => openPopArtifact(popFilePath, popTitle));
  }
  return true;
}
