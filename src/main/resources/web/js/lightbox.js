import { setHtmlTree } from './dom.js';
// lightbox.js — Click-to-zoom preview for chat bubbles and Canvas viewers.
//
// Trigger surfaces:
//   1. Markdown images tagged .nf-zoom-img by renderMarkdownWithMath
//      (chat bubbles + canvas markdown viewer) — document click delegation.
//      媒体点击统一批 P16（2026-11-11 作者令「电脑端的媒体统一都是canvas打开，
//      手机端的媒体统一都是直接打开」）起，本类入口经 mediaOpenRoute.routeMediaClick
//      分流：手机 = 系统直开；桌面带 path（nf-file URL / 原始本机路径）= Canvas
//      页签；灯箱降为桌面 pathless（data:/远程图）的兜底面。
//   2. Frames this app renders — the Canvas HTML viewer and the chat Card
//      (both inject viewers/shared.js `imgClickScript()`) — post
//      { _nfImagePreview: { src, path, alt } } to the parent window.
//      同一 P16 分流（手机直开 / 桌面 path→Canvas / pathless→灯箱兜底）。
//   3. mermaid / inline-SVG fence diagrams (mermaid-viewer-stability 批
//      2026-11-06，作者令逐字「你气泡里渲染的 要点击能变成大图查看 canvas里的
//      也要能支持」) — the ONE fence slot (js/fenceKit.js) marks itself
//      `.nf-fence-done` and carries a real `.nf-figure-open` button; clicking the
//      diagram body goes through the same delegation with a drag/selection guard.
//      Both faces (chat bubble + Canvas document) ride the SAME fence renderer,
//      so this is one entry point, not two components.
// Close: ESC / backdrop click / close button.
//   4. 手机层图片画廊（mobile-image-lightbox 批 2026-11-17 作者令逐字：「现在手机
//      端点图片为什么会单独打开一个标签页 我想的是像微信那样的弹窗就行了」）——
//      P16 的「手机媒体 = 系统直开」由本批收窄为「图片进画廊、视频/其他附件照旧
//      直开」：routeMediaClick 手机腿动态 import 本模块 openImageGallery（画廊 =
//      既有浮层的图片模式 + 滑动切图/页码/下滑关闭/「在标签页打开」次级入口，
//      见下方画廊块；动态 import 是既有防环先例——mediaOpenRoute 已被本模块静态
//      import，utils.js 同款）。
//
// ── 两种内容模式，一个组件（不造第二个查看器）───────────────────────────
//   mode 'img'  —— 图片：既有路径逐字保留（账本单点取字节 / 票据纪律 / 失败面）。
//   mode 'svg'  —— 框图：**克隆**已经消毒并落在 DOM 里的那枚 SVG（矢量，零二次
//                  传输、零重新渲染），提供缩放 / 平移 / 复位 / 关闭。克隆时把
//                  mermaid 内部 `<style>` 与 `url(#id)` 引用的 id 整体改名，
//                  避免与文档里那一份撞 id（同一 id 的 CSS 会命中两份，且原图
//                  卸载后 marker 引用会断）。
// 缩放手势与控件刻意自成一套（不复用 viewers/zoom.js）：那是 Canvas 窗格内的
// 悬挂工具条 + ctrl/cmd+滚轮语义（普通滚轮留给文档滚动）；全屏浮层的语义相反
// ——浮层里没有别的可滚内容，普通滚轮/捏合/拖动都该直接作用于图。两套语义共存
// 于不同宿主，互不覆盖。

import { t } from './i18n.js';
import { pushLayer, popLayer } from './focusTrap.js';
import { createIconsIn } from './utils.js';
import {
  reMint, decodePathParam, contentAddressedUrl, objUrlPath, ticketRejects, ticketSizeOf, videoPosterUrl, ticketUrl,
  cidOf, videoPreviewUrlOf, videoPreviewUrl,
} from './nfTicket.js';
// 媒体压缩批 P1（2026-12-16）：字节格式化与 L1 缩略宽度单源。
import { formatBytes, thumbWidthForPath } from './mediaThumbWidth.js';
import { figureSize } from './fenceKit.js';
// 媒体点击统一批（P16 · 2026-11-11 作者令「电脑端的媒体统一都是canvas打开，手机端
// 的媒体统一都是直接打开」）：markdown 气泡图与帧消息图片两类入口的分流单点。
// 灯箱本体降为兜底面（桌面 pathless / 手机直开链尽空），不再是这两类入口的一级行为。
import { routeMediaClick, mediaDirectUrl } from './mediaOpenRoute.js';
// mobile-download 批（2026-11-18 作者令）：画廊「下载」键落点单点——手机层图片/视频
// 走系统分享（可入相册）/ 其它「存储到文件」（可指定位置）；能力不支持 ⇒ 原下载 + 落点提示。
import { saveFileBlob, notifyLanding } from './downloadSave.js';
// 二次加载清剿批（2026-10-24 · #816 同法）：本地路径的字节改经 **nfFileCache 账本
// 单点**先行——`nf:<path>` 命中零抓取直显（气泡/文档渲染已入账的同件）；未命中 =
// 账本票据链取数 + 入账（恰一次）。失败回落既有 reMint 直取腿（下方逐字保留）。
import { nfViewerSource, nfViewerSourceSync, nfCacheDrop } from './nfFileCache.js';
// 媒体查看器缩放批（2026-11-18 作者令逐字「媒体素材 图片 视频这些 手机端要支持手势
// 放大缩小 电脑端也要支持鼠标滚轮以及触控板手势」）：缩放/平移的**纯算术与判定表**
// 在 js/mediaZoom.js（零 DOM，可被 node --test 直接断言）；本文件只做事件分流与
// DOM 读写。坐标系与边界口径见该模块头注（视口中心为原点）。
import {
  ZOOM_MIN, PINCH_MIN_DIST, EDGE_SWITCH_PX,
  clampZoom, axisBounds, rubber, overrun, anchorZoom, pinchView, fitDragOutcome,
  createWheelClassifier, wheelPanDelta, wheelZoomFactor, doubleTapTarget, createDoubleTapTracker,
} from './mediaZoom.js';
// 弹窗退场批（作者令 2026-10-31②）：手机层灯箱补左上返回（灯箱本已全屏；桌面零变化）。
import { registerOverlayBack } from './gesture/backSwipe.js';
import { FAVORITES_CHANGE_EVENT, FAV_STAR_PATH, isFavoritePath, toggleFavoritePath } from './canvasFavorites.js';
import { quoteEntryIconNode } from './quoteLogo.js';

let overlayEl = null;   // lazily-created singleton
let imgEl = null;
let statusEl = null;
let lastFocus = null;   // focus restore target
// Blob URL currently backing the previewed image (see openLightbox), and an
// open-sequence guard so a slow fetch cannot paint over a newer open.
let objectUrl = null;
let openSeq = 0;
/** 本次打开的递增序号（落成 overlay 上的 data-nf-open-seq 读数）：验收据此断言
 *  「一次点击只开一次」——重复绑定会跳过两次。 */
let openCount = 0;

/* ── 图形（SVG 框图）模式的状态 ─────────────────────────────────────── */
/** 当前内容模式：'img' | 'svg'。 */
let lmode = 'img';
let stageEl = null;      // .nf-lightbox-stage —— 图形舞台（平移/缩放的作用面）
let canvasEl = null;     // .nf-lightbox-canvas —— 承载 scale/translate 的容器
let barEl = null;        // 缩放控件条
let pctEl = null;
/** @type {{scale: number, tx: number, ty: number, min: number, max: number}|null} */
let figState = null;
/** 拖动/捏合的指针登记（pointerId → 坐标）。 */
/** @type {Map<number, {x: number, y: number}>} */
const pointers = new Map();
/** 主指针拖动起点；移动超过 DRAG_SLOP 记为「拖动过」（用于抑制误触打开）。 */
let figDrag = null;
/** 文档级「起手→落点」位移登记（框图误触闸②的数据面）。 */
/** @type {{x: number, y: number, moved: number, hadSelection: boolean}|null} */
let pendingFigClick = null;
/** 全局委托只装一次（见 initLightbox 的幂等闸）。 */
let initDone = false;
/** 舞台拖动累计位移（用于「拖完松手那一下不许关浮层」）。 */
let stageDragMoved = 0;
const FIG_MIN = 0.3;
const FIG_MAX = 6;
/** 拖动容差（px）：起手在图上滑一下不等于点开（作者令「避免…拖动误触打开」）。 */
const DRAG_SLOP = 8;

/* ── 画廊模式（mobile-image-lightbox 批 2026-11-17）─────────────────────
   作者令逐字：「现在手机端点图片为什么会单独打开一个标签页 我想的是像微信
   那样的弹窗就行了」——手机层图片点击不再走 mediaOpenRoute 的系统直开腿，
   改开本组件的画廊面：
   · 遮罩 + 居中大图；进/退场 = 平滑淡入淡出（既有 .nf-lightbox-img 的 loaded
     过渡面；缩略图缩放起飞**不做**——申报制）；
   · 多图（图组）左右滑**跟手**切图；下滑**跟手**关闭（图随指
     位移 + 淡出，松手过阈提交）；
   · 底层滚动锁：既有 body.nf-lightbox-open{overflow:hidden} 之外，手机页体
     的真实滚动容器 .mobile-page-body 补一条锁（见 lightbox.css——手机层页
     不滚在 body 上）；锁 = overflow:hidden，scrollTop 不动 ⇒ 关闭回原滚动位；
   · 返回键/右滑返 = 既有 mobileSheetBack 链路（openImageGallery 每开幂等补注，
     兼容跨档重排后首开 DOM 早于手机层的时序）；
   · 「在标签页打开」显式钮 = 原 openMediaDirect 腿原样保留（P16 原能力降级为
     次级入口，不静默丢）。
   桌面零变化：画廊只由 routeMediaClick 的手机腿进入；openLightbox /
   openDiagramLightbox 两条既有面逐字不动（画廊态在单图面/图形面进入时清零）。 */
/** @type {{kind: string, name?: string, src?: string, path?: string,
 *          resolver?: (p: string) => string, blob?: Blob}[]|null} 画廊组；null = 非画廊。 */
/** @type {?Array<{kind: string, name?: string, src?: string, path?: string, resolver?: (p: string) => string, blob?: Blob, onQuote?: (text: string) => void, previewReady?: (el: Element) => void, previewSrc?: string, poster?: string}>} */
let galItems = null;
let galIndex = 0;
/** 媒体统一索引批 P3（2026-12-18）：全历史游标（mediaCursor.createMediaCursor）。
 *  null = 无游标（旧调用方直接传数组）；非 null 时列表/索引以游标为准，打开与滑动
 *  零新增 getHistory，滑到最早且 hasMore 时自动加载更早页。 */
/** @type {any|null} */
let galCursor = null;
/** @type {(() => void)|null} */
let galCursorUnsub = null;
/** 媒体统一索引批 P6：查看器顶部「定位到消息」钮（仅画廊态且当前项可定位时显示）。 */
let galLocateBtnEl = null;
/** @type {((item: any) => any)|null} */
let galLocateHandler = null;
/** .nf-lightbox-opentab 「在标签页打开」次级入口钮。 */
let galTabBtnEl = null;
let galPrevBtnEl = null;
let galNextBtnEl = null;
let favBtnEl = null;
/** @type {{path: string, title: string}|null} */
let currentFavTarget = null;
let quoteBtnEl = null;
/** 媒体压缩批 P1（§2.6）：「查看原图」胶囊 + 视频大小提示 chip（单例，ensureDom 建）。 */
let origBtnEl = null;
let mediaMetaEl = null;
/** 'hidden' | 'available' | 'loading' | 'loaded' | 'error' */
let origState = 'hidden';
let origAction = null;
let origLoadArgs = null;
/** 原图加载序号：切图/关闭/重试时作废在飞的旧加载回答。 */
let origSeq = 0;
/** 媒体压缩批 P2（§5.3）：画廊视频默认「流畅 720p」预览码流（`?vp=1`），可切「原画质」。 */
let galVideoMode = 'smooth'; // 'smooth' | 'original'
let galVideoSmoothUrl = '';
let galVideoOrigUrl = '';
let galVideoRawSize = 0;
let galVideoSwitchSeq = 0;
/** @type {((item: any, index: number) => any)|null} */
let currentQuoteHandler = null;
/** @type {((item: any, index: number) => any)|null} */
let galQuoteHandler = null;
/** 台账 #5591（2026-12-20）：游标项的「按消息引用」腿（opts.onQuoteMessage）——
 *  项自己带 msgKey/mid 而没有行级 onQuote 时（上滑加载的更早媒体），按**那条消息**
 *  引用，而不是落在打开画廊时的行闭包上（那是另一条消息，引了就张冠李戴）。 */
/** @type {((mid: string) => any)|null} */
let galQuoteMessageHandler = null;
/** 顶部动作条容器（台账 #5591：顶栏按钮从「逐钮绝对定位 + 手工档位」改为左右两组
 *  flex——按钮数量变化不再需要改 CSS 档位；溢出时次要动作收进「更多」菜单）。 */
/** @type {{bar: HTMLElement|null, left: HTMLElement|null, right: HTMLElement|null}} */
let galTopbar = { bar: null, left: null, right: null };
/** 「更多」溢出菜单（⋯ 钮 + 弹层；只收次要动作——当前唯一候选 = 下载）。 */
let galMoreBtnEl = null;
let galMenuEl = null;
let galMenuOpen = false;
let galMediaEl = null;
/** 画廊临时接管的预览媒体元素（同源复用）：{ el, parent, next, classes, controls,
 *  hadAutoplay, autoplay, hadPoster, poster }。接管 = 原元素搬进浮层（缓冲/已下字节
 *  随元素走，点开零重取）；收尾由 [[restoreAdoptedMedia]] 原位放回。 */
/** @type {{el: HTMLMediaElement, parent: Node|null, next: Node|null, classes: string[],
 *   controls: boolean, hadAutoplay: boolean, autoplay: boolean,
 *   hadPoster: boolean, poster: string}|null} */
let galAdopted = null;
const GAL_HEAL_BACKOFF_MS = [300, 1000, 3000];
const galPrefetched = new Set();
/* ── 缩放/平移态（媒体查看器缩放批 2026-11-18）─────────────────────────
   (galZoom, galPanX, galPanY) 是唯一真值，坐标 = **视口中心相对**；galGesture 是
   「跟手层」（既有横滑/下滑的实时位移与淡出），绘画时与缩放态合成 ⇒ 变换只有一个
   写点。改前，拖动直接覆写 imgEl.style.transform，与缩放态互相打架：放大后横滑会
   把缩放整块抹掉，且桌面拖动只看得到「有没有放大」而看不到放大到哪 —— 这是本批
   修掉的根因，不是新加的花样。 */
let galZoom = 1, galPanX = 0, galPanY = 0;
/** @type {{dx: number, dy: number, ds: number, opacity: number}|null} 跟手层（null = 恒等）。 */
let galGesture = null;
let galMouseDrag = null;
/** 滑切换序号：慢腿（blob 铸 URL 等）不得盖掉更新的滑。 */
let galSlideSeq = 0;
/** 更早页加载中的滑切闸（防连续右滑重复发页请求）。 */
let galOlderSlidePending = false;
let galEdgeTimer = 0;
let galEdgeClassTimer = 0;
let galWheelAccX = 0;
let galWheelQuietTimer = 0;
let galWheelSuppressedUntil = 0;
const GAL_WHEEL_STEP_PX = 56;
const GAL_WHEEL_QUIET_MS = 160;
const prefersReducedMotion = () => typeof window !== 'undefined'
  && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
/** 本组 item.blob 腿铸出的 objectURL（关闭/换组时统一回收）。 */
const galBlobUrls = [];
/** 跟手拖动态：{id,x0,y0,t0,axis,mode,dx,dy,tx0,ty0,over}；axis=0 未定轴。 */
let galDrag = null;
/** 遮罩「刚拖完」一次性闸：成轴拖动松手时置位，由随后的那一枚合成 click 消费
 *  （见 ensureDom 的遮罩点按处理器）。
 *  为什么是**一次性旗标而不是时间窗**（媒体查看器缩放批 2026-11-18 修）：改前用的是
 *  `Date.now() - galDragEndAt < 160`，而 galDragEndAt 是模块级时刻、**关灯箱/重开都
 *  不清零** ⇒ 上一轮拖动的收尾时刻会漏到下一轮：只要「拖完松手 → 关 → 重开 → 点背景」
 *  整串落在 160ms 内，重开后的第一次点背景就被当成上一轮拖动的余波吞掉（本批实测
 *  读数 delta=158ms：同一份源码快机跑红、慢机跑绿 = 间歇红的唯一变量）。闸的语义本来
 *  就是「拖动收尾续派的那一枚 click」，与墙上时钟无关 —— 改成一次性消费即确定。 */
let galSuppressBackdrop = false;
/** 触屏指针登记（pointerId → 视口坐标）：≥2 即进入捏合会话。 */
/** @type {Map<number, {x: number, y: number}>} */
const galPts = new Map();
/** 捏合会话基线（视口中心相对坐标）：baseS/baseTx/baseTy + baseMid/baseDist。 */
/** @type {{baseS: number, baseTx: number, baseTy: number,
 *          baseMid: {x: number, y: number}, baseDist: number}|null} */
let galPinch = null;
/** 捏合收束挂起旗：双指同时离屏时（后一枚 pointerup 紧跟），收束权挂到那一枚上。 */
let galPendingPinch = false;
/** 收尾 click 吞掉旗（放大态拖动松手会续派一次 click：不当作遮罩关闭，
 *  也不当作视频「点画面切换播放」）。 */
let galSwallowClick = false;
/** 滚轮判别器（有状态：触控板会话粘连；见 mediaZoom.js 的判定次序）。 */
const galClassifyWheel = createWheelClassifier();
/** 最近一次 pointerdown 的指针类型：桌面鼠标 dblclick 腿与触屏 tap 腿的分流闸
 *  （图像查看统一手势批 2026-12-15：触屏双击走 tap 判定，浏览器合成的 dblclick
 *  让路，两路不会各触发一次）。 */
let galPointerType = 'mouse';
/** 触屏双击判定器（两次 tap 间隔 ≤ DOUBLE_TAP_MS 且位移 ≤ DOUBLE_TAP_SLOP_PX）。
 *  纯状态机在 mediaZoom.js；这里只在纯点按收尾喂 tap，成轴拖动/双指/取消时 cancel。 */
const galTap = createDoubleTapTracker();
/** 双击手势读数序号（落 data-nf-lb-dbl-seq，供验收区分「无双击」与「已双击过」）。 */
let galDblSeq = 0;
/** 手势判定轨迹（仅内存读数组，供实拍/触摸序列读数：事件时刻 + 判定结果）。
 *  上限 400 条，防长会话无界增长。 */
function galLog(entry) {
  if (typeof window === 'undefined') return;
  const w = /** @type {any} */ (window);
  const log = w.__nfLightboxGestureLog || (w.__nfLightboxGestureLog = []);
  log.push({ t: Math.round(performance.now()), ...entry });
  if (log.length > 400) log.shift();
}

/** The proxied local path behind an /api/nf-file URL ('' when not one).
 *  cid URL（`/api/nf-obj/<cid>/<name>`）本身不携带 path 字形 ⇒ 反查已铸票缓存
 *  （objUrlPath；本页发过的 cid ⇒ 真实路径），查不到才落空。 */
function nfPathOf(src) {
  if (typeof src !== 'string') return '';
  const objPath = objUrlPath(src);
  if (objPath) return objPath;
  if (src.indexOf('/api/nf-file?') === -1) return '';
  const m = /[?&]path=([^&]*)/.exec(src);
  if (!m) return '';
  // imgref batch (2026-09-18): the ONE discipline, imported — a bare `+` in a
  // query string means a space (the JVM form encoder's spelling of a space),
  // so `decodeURIComponent` alone named a path that does not exist and the
  // re-mint asked for the wrong file.
  const p = decodePathParam(m[1]);
  return p === null ? '' : p;
}

/** 离线判定（S0-3 判据「未浏览媒体给明确离线提示」）：浏览器明确离线时
 *  取图失败不是文件坏了，而是网络不可用 —— 文案要说明原因，别只说「加载失败」。
 *  `navigator.onLine === false` 才走离线文案（与 ws.js isBrowserOffline 同口径的
 *  无法区分网络不可达时的保守侧：在线但主机不可达仍按既有 loadError）。 */
function loadErrorText() {
  return (typeof navigator !== 'undefined' && navigator.onLine === false)
    ? t('lightbox.loadOffline')
    : t('lightbox.loadError');
}

/** True when `src` is the contentWindow of a frame THIS APP renders: a chat
 *  Card iframe (`data-nf-card-id`) or a Canvas HTML viewer iframe
 *  (`data-nf-canvas-html`).
 *
 *  card-image-zoom batch (2026-09-28): the `_nfImagePreview` channel used to be
 *  accepted from any same-origin window, and from any frame at all when the
 *  origin was opaque (the srcdoc case). Both the Canvas viewer and the Card are
 *  now producers, so the receiving side states the whitelist explicitly — the
 *  SAME discipline `viewers/shared.js` `isRenderedFrame` and `viewers/html.js`
 *  apply to `_nfOpenLocalFile` / `_nfZoomWheel` / `_nfRefPick`. A foreign
 *  window (another app window, a popup, a page that guessed the message shape)
 *  cannot open the viewer, and the Canvas leg stays in the whitelist.
 *  @param {Window|null} src @returns {boolean} */
function isAppFrameSource(src) {
  if (!src) return false;
  const frames = document.querySelectorAll(
    'iframe[data-nf-card-id], .canvas-tab-pane iframe[data-nf-canvas-html]'
  );
  for (const f of frames) {
    if (/** @type {HTMLIFrameElement} */ (f).contentWindow === src) return true;
  }
  return false;
}

/** The path gate: may `src` be opened as a viewer entry?
 *
 *  Rule (card-image-zoom batch): a `path`-BEARING payload is accepted only when
 *  that path is one the SENDER frame actually renders — i.e. it is the decoded
 *  `path=` value of an `<img>` in that frame's own document, which is the set
 *  of references resolved/ticketed at that card's render time. An arbitrary
 *  path handed over from outside never becomes a viewer entry through the
 *  `path` field.
 *
 *  🔴 Scope, measured (round-1 review, 2026-09-28): this gate constrains the
 *  `path` FIELD ONLY. A payload that omits `path` is passed through
 *  unconditionally (`!msg.path`), and `openLightbox` below then derives the
 *  entry from `nfPathOf(src)` — so a frame that is already an app frame CAN
 *  still name a file it does not render by sending a src-only payload
 *  (`{src: '/api/nf-file?path=%2Fetc%2F…'}`, no `path`). That is the
 *  pre-existing `src` fallback (present on e6d2e0e8 and exercised by every
 *  data-URI / remote-URL preview), not an entry this batch added: the batch
 *  NARROWED the channel (a sender must now be an app frame at all, and a
 *  `path` field must be a path that frame renders) without closing this leg.
 *  Closing it — gating src-only payloads by requiring that the frame renders
 *  that same `currentSrc` — is deferred to its own batch; it is not done here
 *  because the data-URI leg of this batch rides on precisely this fallback.
 *
 *  Returns false only for a path the frame does not render, or one that cannot
 *  be verified (fail closed).
 *  @param {Window} win @returns {(msg: {src: string, path?: unknown}) => boolean} */
function senderRendersPath(win) {
  /** @type {Set<string>} */
  let paths;
  try {
    const doc = /** @type {Document|null} */ (/** @type {any} */ (win).document);
    if (!doc) return () => false;
    paths = new Set();
    doc.querySelectorAll('img').forEach((img) => {
      const p = nfPathOf(/** @type {HTMLImageElement} */ (img).currentSrc
        || /** @type {HTMLImageElement} */ (img).getAttribute('src') || '');
      if (p) paths.add(p);
    });
  } catch (e) {
    // Unreadable frame (navigated cross-origin, discarded context): nothing can
    // be verified, so a path-bearing payload is refused rather than trusted.
    return (msg) => !msg.path;
  }
  return (msg) => !msg.path || paths.has(String(msg.path));
}

/** Drop the blob URL backing the current preview (it is ours to free). */
function releaseObjectUrl() {
  if (!objectUrl) return;
  try { URL.revokeObjectURL(objectUrl); } catch (e) { /* already revoked */ }
  objectUrl = null;
}

/* ── 可视屏幕对位（mermaid-inline-center 批 2026-11-07）─────────────────
   作者令逐字：「使用跟图片一样的点击打开后的查看逻辑。然后点开后要相对屏幕居中，
   现在有点歪。」

   两件事，一件是根因修复（不在这里 —— 舞台被 css/chat.css 的同名裸选择器钉成
   1100×810 左上角，见 css/lightbox.css 的批次注），另一件是「屏幕」到底指哪个
   屏幕：手机上 `position:fixed; inset:0` 盖的是**布局视口**，而用户看到的是
   **可视视口**（浏览器栏展开、地址栏收起、软键盘弹起时两者差几十至几百 px）。
   按布局视口居中 = 图在可视屏幕里偏上/被浏览器栏吃掉。

   所以浮层的盒改成读 `visualViewport` 的真值：可视视口相对布局视口有偏移或内缩
   时，把浮层的四边钉到可视区域（`syncViewportPin`），图仍然由舞台 flex 居中 ——
   中心 = 可视屏幕中心。桌面与「两者完全一致」的场合一律清掉内联盒，走 CSS
   （零行为变化，也不引入每帧计算）。 */
let viewportArmed = false;

/** 可视视口相对布局视口的真实盒；一致（桌面常态）时返回 null。 */
function visualBox() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv) return null;
  const w = Number(vv.width);
  const h = Number(vv.height);
  if (!(w > 0 && h > 0)) return null;
  const inset =
    Math.abs(w - window.innerWidth) > 1 ||
    Math.abs(h - window.innerHeight) > 1 ||
    Math.abs(Number(vv.offsetLeft) || 0) > 0.5 ||
    Math.abs(Number(vv.offsetTop) || 0) > 0.5 ||
    Math.abs((Number(vv.scale) || 1) - 1) > 0.01;
  return inset
    ? { left: Number(vv.offsetLeft) || 0, top: Number(vv.offsetTop) || 0, width: w, height: h }
    : null;
}

/** 把浮层钉到可视视口（或清空内联盒回到 CSS 整屏）。读数落 data-*，供验收断言。 */
function syncViewportPin() {
  if (!overlayEl) return;
  const box = visualBox();
  if (!box) {
    overlayEl.style.left = '';
    overlayEl.style.top = '';
    overlayEl.style.width = '';
    overlayEl.style.height = '';
    overlayEl.setAttribute('data-nf-vv-pinned', '0');
    return;
  }
  overlayEl.style.left = box.left + 'px';
  overlayEl.style.top = box.top + 'px';
  overlayEl.style.width = box.width + 'px';
  overlayEl.style.height = box.height + 'px';
  overlayEl.setAttribute('data-nf-vv-pinned', '1');
}

/** 视口变化（旋转 / 浏览器栏 / 键盘 / 页面捏合）：重钉浮层，图形模式重算图纸盒。 */
function armViewportPin() {
  if (viewportArmed || typeof window === 'undefined') return;
  viewportArmed = true;
  const on = () => {
    syncViewportPin();
    syncTopbarOverflow();
    // 只在「图形模式且浮层真的开着」时重算图纸盒：关着时舞台盒是 0，重算没意义。
    if (lmode === 'svg' && overlayEl && overlayEl.classList.contains('on')) fitDiagramCanvas();
  };
  window.addEventListener('resize', on);
  window.addEventListener('orientationchange', on);
  const vv = window.visualViewport;
  if (vv && vv.addEventListener) {
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
  }
  syncViewportPin();
}

function syncLightboxFav(target) {
  currentFavTarget = target && target.path ? { path: target.path, title: target.title || '' } : null;
  if (overlayEl) overlayEl.dataset.nfLbFav = currentFavTarget ? 'on' : 'off';
  if (!favBtnEl) return;
  // 台账 #5591（作者报障「收藏被挤掉」）：画廊态滑到无本地 path 的项（游标/API 项、
  // 服务器源附件）时，收藏钮**不再消失**——置灰 + 原因，工具栏形状跨滑稳定；收藏
  // 身份纪律不变（popFavoriteStar 先例：无 path 不是可收藏对象，不造假收藏）。单图
  // 面维持原样（无 target = 隐藏），避免波及 Ask 附图等 pathless 单画面。
  const galOn = !!overlayEl && overlayEl.getAttribute('data-nf-lb-gallery') === 'on';
  if (!currentFavTarget) {
    favBtnEl.classList.remove('is-on');
    favBtnEl.setAttribute('aria-pressed', 'false');
    if (galOn) {
      favBtnEl.disabled = true;
      favBtnEl.title = t('lightbox.favUnavailable');
      favBtnEl.setAttribute('aria-label', t('lightbox.favUnavailable'));
      favBtnEl.style.display = '';
    } else {
      favBtnEl.disabled = false;
      favBtnEl.style.display = 'none';
    }
    return;
  }
  const on = isFavoritePath(currentFavTarget.path);
  favBtnEl.disabled = false;
  favBtnEl.style.display = '';
  favBtnEl.classList.toggle('is-on', on);
  favBtnEl.setAttribute('aria-pressed', on ? 'true' : 'false');
  const lbl = t(on ? 'chat.popFav.remove' : 'chat.popFav.add');
  favBtnEl.title = lbl;
  favBtnEl.setAttribute('aria-label', lbl);
}

function syncLightboxQuote(handler) {
  currentQuoteHandler = typeof handler === 'function' ? handler : null;
  if (overlayEl) overlayEl.dataset.nfLbQuote = currentQuoteHandler ? 'on' : 'off';
  if (!quoteBtnEl) return;
  quoteQuoteSync();
}

/** 引用钮的统一显隐/可用态（台账 #5591）：引用腿按当前项解析（行级 onQuote →
 *  按消息腿 galQuoteMessageHandler → 组级 galQuoteHandler 兜底）；画廊态无腿 = 置灰
 *  + 原因（形状稳定纪律，同收藏钮），单图面无腿 = 隐藏（原样）。 */
function quoteLegOf(item) {
  if (item && typeof item.onQuote === 'function') return { fn: item.onQuote, arg: item, idx: true };
  const mid = item && (item.messageId || item.msgId
    || (item.msgKey ? String(item.msgKey).split(':').pop() : ''));
  if (mid && typeof galQuoteMessageHandler === 'function') return { fn: galQuoteMessageHandler, arg: mid };
  if (typeof currentQuoteHandler === 'function') return { fn: currentQuoteHandler, arg: item, idx: true };
  return null;
}

function quoteQuoteSync() {
  const item = (galItems && galItems[galIndex]) || null;
  const leg = quoteLegOf(item);
  const galOn = !!overlayEl && overlayEl.getAttribute('data-nf-lb-gallery') === 'on';
  if (leg) {
    quoteBtnEl.disabled = false;
    quoteBtnEl.style.display = '';
    quoteBtnEl.title = t('messages.quote');
    quoteBtnEl.setAttribute('aria-label', t('messages.quote'));
    return;
  }
  if (galOn) {
    quoteBtnEl.disabled = true;
    quoteBtnEl.title = t('lightbox.quoteUnavailable');
    quoteBtnEl.setAttribute('aria-label', t('lightbox.quoteUnavailable'));
    quoteBtnEl.style.display = '';
  } else {
    quoteBtnEl.disabled = false;
    quoteBtnEl.style.display = 'none';
  }
}

function syncMobileLightboxFabs() {
  const on = document.body.classList.contains('mobile-layer');
  for (const btn of [overlayEl?.querySelector('.nf-lightbox-close'), favBtnEl, quoteBtnEl, galTabBtnEl, galLocateBtnEl, galMoreBtnEl]) {
    if (btn) btn.classList.toggle('g2-fab', on);
  }
}

function ensureDom() {
  if (overlayEl) { syncMobileLightboxFabs(); return; }
  overlayEl = document.createElement('div');
  overlayEl.className = 'nf-lightbox';
  overlayEl.tabIndex = -1;
  overlayEl.style.outline = 'none';
  overlayEl.setAttribute('role', 'dialog');
  overlayEl.setAttribute('aria-modal', 'true');

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'nf-lightbox-close';
  closeBtn.title = t('lightbox.close');
  closeBtn.setAttribute('aria-label', t('lightbox.close'));
  setHtmlTree(closeBtn, '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>');
  closeBtn.addEventListener('click', closeLightbox);

  favBtnEl = document.createElement('button');
  favBtnEl.type = 'button';
  favBtnEl.className = 'nf-lightbox-fav';
  favBtnEl.style.display = 'none';
  favBtnEl.setAttribute('aria-pressed', 'false');
  {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [k, v] of Object.entries({ width: '18', height: '18', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
      svg.setAttribute(k, v);
    }
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', FAV_STAR_PATH);
    svg.appendChild(p);
    favBtnEl.appendChild(svg);
  }
  favBtnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!currentFavTarget) return;
    const nowOn = toggleFavoritePath(currentFavTarget);
    syncLightboxFav(currentFavTarget);
    window.__showToast?.(t(nowOn ? 'canvas.fav.added' : 'canvas.fav.removed'), 'success');
  });
  window.addEventListener(FAVORITES_CHANGE_EVENT, () => {
    if (overlayEl && overlayEl.classList.contains('on') && currentFavTarget) {
      syncLightboxFav(currentFavTarget);
    }
  });

  quoteBtnEl = document.createElement('button');
  quoteBtnEl.type = 'button';
  quoteBtnEl.className = 'nf-lightbox-quote';
  quoteBtnEl.style.display = 'none';
  quoteBtnEl.title = t('messages.quote');
  quoteBtnEl.setAttribute('aria-label', t('messages.quote'));
  {
    const qIcon = quoteEntryIconNode();
    if (qIcon) quoteBtnEl.replaceChildren(qIcon);
  }
  quoteBtnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = (galItems && galItems[galIndex]) || null;
    const leg = quoteLegOf(item);
    if (!leg) return;
    const idx = galIndex;
    closeLightbox();
    // 行级/组级腿收 (item, idx)；按消息腿收 (mid, item) —— item 让聊天侧用完整
    // msgKey 解析身份（quoteLegOf 的尾段参数对 `<ts>:<role>:<fp>` 形 mid 键会截成
    // 指纹，台账 #5835；好友窗腿只读第一参，零影响）。
    Promise.resolve(leg.idx ? leg.fn(leg.arg, idx) : leg.fn(leg.arg, item)).catch(() => {});
  });

  imgEl = document.createElement('img');
  imgEl.className = 'nf-lightbox-img';
  imgEl.draggable = false;
  imgEl.alt = '';

  statusEl = document.createElement('div');
  statusEl.className = 'nf-lightbox-status';

  // 媒体压缩批 P1（§2.6）：底部居中胶囊「查看原图 N MB」（点击才取原件）——只在
  // 确实存在更大原件时出现（判据见 shouldOfferOriginal）；加载完变「原图」chip。
  origBtnEl = document.createElement('button');
  origBtnEl.type = 'button';
  origBtnEl.className = 'nf-lightbox-origin';
  origBtnEl.style.display = 'none';
  origBtnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (origState === 'loading' || origState === 'loaded') return;
    if (typeof origAction === 'function') origAction();
  });
  // 视频大小 / Phase 2 画质切换的底部提示 chip（图片态隐藏）。
  mediaMetaEl = document.createElement('div');
  mediaMetaEl.className = 'nf-lightbox-media-meta';
  mediaMetaEl.style.display = 'none';

  overlayEl.append(closeBtn, favBtnEl, quoteBtnEl, imgEl, statusEl, origBtnEl, mediaMetaEl);
  // 顶部动作条（台账 #5591）：close 进左组，quote/fav 进右组（视觉序 = 引用、收藏，
  // 与改前 right:16/54 的桌面排布一致；画廊批再把下载/⋯追加到右组尾）。按钮本体
  // 类名不变——既有选择器/门禁/验收读数全部照旧，只是定位从逐钮 absolute 收归容器。
  {
    const bar = document.createElement('div');
    bar.className = 'nf-lightbox-topbar';
    const left = document.createElement('div');
    left.className = 'nf-lightbox-topbar-group nf-lightbox-topbar-left';
    const right = document.createElement('div');
    right.className = 'nf-lightbox-topbar-group nf-lightbox-topbar-right';
    left.append(closeBtn);
    right.append(quoteBtnEl, favBtnEl);
    bar.append(left, right);
    overlayEl.append(bar);
    galTopbar = { bar, left, right };
  }
  // Backdrop click closes; clicks on the image itself do not.
  // 画廊态多一道「刚拖完」闸：跟手拖动松手会续派一次 click 到遮罩（指针捕获把它
  // 重定向到浮层），那一枚不当作关闭 —— 闸是**一次性旗标**（拖动收尾置位、这一枚
  // click 消费掉），不是时间窗；非画廊路径走不到这里（旗标恒为 false）。
  overlayEl.addEventListener('click', (e) => {
    if (galSuppressBackdrop) { galSuppressBackdrop = false; return; }
    if (e.target !== overlayEl) return;
    // 触屏点按图片：指针捕获会把随后的合成 click 重定向到遮罩（e.target = overlayEl）。
    // 落点实际仍在媒体盒上 ⇒ 这不是点遮罩，不关闭（单击图面零动作；双击由 tap 腿判）。
    if (galItems && lmode === 'img' && (e.clientX || e.clientY)) {
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      const el = galTarget();
      if (el && hit && (hit === el || el.contains(hit))) return;
    }
    closeLightbox();
  });
  // 「更多」菜单的外点收合（capture：先于遮罩点按关闭语义判定）。
  overlayEl.addEventListener('pointerdown', (e) => {
    if (!galMenuOpen) return;
    const t = /** @type {Element} */ (e.target);
    if (t instanceof Element && (galMenuEl?.contains(t) || galMoreBtnEl?.contains(t))) return;
    toggleGalleryMenu(false);
  }, true);
  document.body.appendChild(overlayEl);
  syncMobileLightboxFabs();
  registerOverlayBack('lightbox', closeLightbox, overlayEl);
  // 画廊跟手手势（只在画廊态起作用；非画廊的点击/滚轮语义零变化）。
  bindGalleryGestures();
  // 浮层落 DOM 后再对位：`syncViewportPin` 只改内联盒，无观测、无回环。
  armViewportPin();
}

/* ── 图形模式：DOM / 缩放 / 平移 / 指针手势 ──────────────────────────── */

/** Canvas Mermaid 使用图片画廊；聊天及其他图形保留原来的查看器。 */
function openCanvasMermaidOrDiagram(svg) {
  if (!svg.closest('.canvas-md-viewer .nf-mermaid')) {
    openDiagramLightbox(svg);
    return;
  }
  const clone = svg.cloneNode(true);
  const sourceNodes = [svg, ...svg.querySelectorAll('*')];
  const copyNodes = [clone, ...clone.querySelectorAll('*')];
  const properties = ['color', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity',
    'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'font-family', 'font-size',
    'font-weight', 'font-style', 'letter-spacing', 'text-anchor', 'dominant-baseline', 'visibility'];
  sourceNodes.forEach((node, i) => {
    const style = getComputedStyle(node);
    for (const property of properties) copyNodes[i].style.setProperty(property, style.getPropertyValue(property));
  });
  const rect = svg.getBoundingClientRect();
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(Math.max(1, rect.width)));
  clone.setAttribute('height', String(Math.max(1, rect.height)));
  clone.style.maxWidth = 'none';
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' });
  openImageGallery([{ kind: 'image', name: 'diagram.svg', blob }], 0);
}

/** 图形模式的舞台与控件（惰性建一次，随后复用；不随图片模式出现）。 */
function ensureFigureDom() {
  ensureDom();
  if (stageEl) return;
  stageEl = document.createElement('div');
  stageEl.className = 'nf-lightbox-stage';
  stageEl.setAttribute('aria-hidden', 'false');
  canvasEl = document.createElement('div');
  canvasEl.className = 'nf-lightbox-canvas';
  stageEl.appendChild(canvasEl);

  barEl = document.createElement('div');
  barEl.className = 'nf-lightbox-bar';
  const mkBtn = (icon, label, action, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'nf-lightbox-ctl';
    b.dataset.action = action;
    b.title = label;
    b.setAttribute('aria-label', label);
    const i = document.createElement('i');
    i.setAttribute('data-lucide', icon);
    b.appendChild(i);
    b.addEventListener('click', fn);
    return b;
  };
  barEl.appendChild(mkBtn('maximize-2', t('lightbox.zoomFit'), 'fit', figFit));
  barEl.appendChild(mkBtn('download', t('lightbox.downloadSvg'), 'download-svg', () => downloadDiagram('svg')));
  barEl.appendChild(mkBtn('image-down', t('lightbox.downloadPng'), 'download-png', () => downloadDiagram('png')));

  overlayEl.append(stageEl, barEl);
  createIconsIn(barEl);
  bindFigureGestures();
}

/** Export the mounted, sanitized diagram with its computed appearance frozen. */
async function downloadDiagram(format) {
  const svg = canvasEl && canvasEl.querySelector('svg');
  if (!svg) return;
  try {
    const clone = svg.cloneNode(true);
    const sourceNodes = [svg, ...svg.querySelectorAll('*')];
    const copyNodes = [clone, ...clone.querySelectorAll('*')];
    const properties = ['color', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity',
      'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'font-family', 'font-size',
      'font-weight', 'font-style', 'letter-spacing', 'text-anchor', 'dominant-baseline', 'visibility'];
    sourceNodes.forEach((node, i) => {
      const style = getComputedStyle(node);
      for (const property of properties) copyNodes[i].style.setProperty(property, style.getPropertyValue(property));
    });
    const rect = svg.getBoundingClientRect();
    const scale = figState ? figState.scale : 1;
    const width = Math.max(1, rect.width / scale);
    const height = Math.max(1, rect.height / scale);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    clone.style.background = getComputedStyle(canvasEl).backgroundColor;
    const xml = new XMLSerializer().serializeToString(clone);
    let blob = new Blob([xml], { type: 'image/svg+xml' });
    if (format === 'png') {
      const url = URL.createObjectURL(blob);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * 3);
        canvas.height = Math.round(height * 3);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        blob = await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG export failed')), 'image/png'));
      } finally { URL.revokeObjectURL(url); }
    }
    notifyLanding(await saveFileBlob(blob, 'diagram.' + format));
  } catch (error) {
    console.error('Diagram export failed', error);
    window.__showToast?.(t('lightbox.downloadError'), 'error');
  }
}

/** 适配盒分数（`--nf-lb-fit-w/h`，单源在 css/lightbox.css —— 图片模式与图形模式
 *  同一档；这里只读，不另写一套数）。读不到时回落到同值。 */
function fitFractions() {
  const cs = overlayEl ? getComputedStyle(overlayEl) : null;
  const frac = (raw, fallback) => {
    const m = /^([\d.]+)%$/.exec(String(raw || '').trim());
    if (!m) return fallback;
    const v = Number(m[1]) / 100;
    return v > 0 && v <= 1 ? v : fallback;
  };
  return {
    w: frac(cs && cs.getPropertyValue('--nf-lb-fit-w'), 0.92),
    h: frac(cs && cs.getPropertyValue('--nf-lb-fit-h'), 0.88),
  };
}

/**
 * 把图纸盒按「舞台实盒 × 适配盒分数」摆正（居中由舞台 flex 完成，不写死坐标）。
 *
 * 与图片模式同一条规则：整幅可见、比例不变、相对可视屏幕居中（作者令「使用跟图片
 * 一样的点击打开后的查看逻辑」「点开后要相对屏幕居中」）。
 * 舞台盒读的是**实测**矩形而不是 `innerWidth/innerHeight`：浮层会被
 * `syncViewportPin()` 钉到可视视口（手机浏览器栏/键盘），按布局视口算就会算出屏幕
 * 外的高宽 —— 旧实现既有这一条，也同时在横向超出舞台（实测 1152 > 1100）。
 * 图纸 padding 从计算样式读回来并扣掉：否则纸面内距会把图二次缩小、还让纸面
 * 越过适配盒。
 */
function fitDiagramCanvas() {
  if (!canvasEl || !stageEl) return;
  const r = stageEl.getBoundingClientRect();
  const f = fitFractions();
  const padX = parseFloat(getComputedStyle(canvasEl).paddingLeft || '0') * 2 || 0;
  const padY = parseFloat(getComputedStyle(canvasEl).paddingTop || '0') * 2 || 0;
  const boxW = Math.max(1, r.width * f.w - padX);
  const boxH = Math.max(1, r.height * f.h - padY);
  // Use the same maximum fit area as the image viewer for the paper itself.
  // The SVG's preserveAspectRatio=meet keeps its artwork contained inside it.
  let w = boxW;
  let h = boxH;
  // 不取整：像素取整会把纸面中心推离屏幕中心（±0.5px 的肉眼「歪」，验收是 1px 级）。
  // 纸面是 border-box（css/base.css 全局）⇒ 写回去的是「内容盒 + padding」；
  // 只写内容尺寸会让 padding 吃掉高度（实测 36:1 的宽图内容高被压成 0）。
  canvasEl.style.width = (w + padX) + 'px';
  canvasEl.style.height = (h + padY) + 'px';
}

/** 把一段 SVG 克隆进舞台：id 整体改名（防与文档里那份撞 id），尺寸交给舞台盒。
 *  矢量克隆 = 零二次传输、零重新渲染，放大不糊（作者令「保留 SVG 清晰度」）。 */
function mountDiagram(/** @type {Element} */ svg) {
  const clone = /** @type {Element} */ (svg.cloneNode(true));
  const oldId = clone.getAttribute('id') || '';
  if (oldId) retargetIds(clone, oldId, oldId + '-lb');
  clone.removeAttribute('style');           // mermaid 的 max-width 是给行内槽的
  clone.removeAttribute('height');
  clone.setAttribute('width', '100%');
  clone.setAttribute('height', '100%');
  clone.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  clone.removeAttribute('data-probe-k');
  canvasEl.replaceChildren(clone);

  // 100% = 「整幅可见」这一档（拟合盒），缩放从这个基准往上走。
  fitDiagramCanvas();
}

/** 克隆树里的 id 全部改名，并同步改 `<style>` 文本与 `url(#…)` / `href="#…"` 引用。 */
function retargetIds(/** @type {Element} */ root, /** @type {string} */ oldId, /** @type {string} */ newId) {
  const walk = (el) => {
    for (const at of Array.from(el.attributes)) {
      if (at.value.indexOf(oldId) === -1) continue;
      el.setAttribute(at.name, at.value.split(oldId).join(newId));
    }
    if (el.localName === 'style') {
      const txt = el.textContent || '';
      if (txt.indexOf(oldId) !== -1) el.textContent = txt.split(oldId).join(newId);
    }
    for (const c of Array.from(el.children)) walk(c);
  };
  walk(root);
}

function figApply() {
  if (!canvasEl || !figState) return;
  canvasEl.style.transform = `translate3d(${figState.tx}px, ${figState.ty}px, 0) scale(${figState.scale})`;
  if (pctEl) pctEl.textContent = Math.round(figState.scale * 100) + '%';
}

/** @param {number} factor @param {number} [cx] @param {number} [cy] 锚点（视口坐标） */
function figZoomAt(factor, cx, cy) {
  if (!figState || !stageEl) return;
  const next = Math.min(FIG_MAX, Math.max(FIG_MIN, figState.scale * factor));
  if (next === figState.scale) return;
  const r = stageEl.getBoundingClientRect();
  const ox = r.left + r.width / 2;
  const oy = r.top + r.height / 2;
  const ax = typeof cx === 'number' ? cx : ox;
  const ay = typeof cy === 'number' ? cy : oy;
  // 光标下的内容点保持不动（CAD 式锚点缩放）。
  const px = (ax - ox - figState.tx) / figState.scale;
  const py = (ay - oy - figState.ty) / figState.scale;
  figState.scale = next;
  figState.tx = ax - ox - px * next;
  figState.ty = ay - oy - py * next;
  figApply();
}

function figFit() {
  if (!figState) return;
  figState.scale = 1;
  figState.tx = 0;
  figState.ty = 0;
  figApply();
}

function bindFigureGestures() {
  // 滚轮：浮层里没有别的可滚内容 ⇒ 普通滚轮直接缩放（与 Canvas 窗格的
  // ctrl/cmd 语义刻意不同，理由见文件头注）。
  stageEl.addEventListener('wheel', (e) => {
    if (lmode !== 'svg') return;
    e.preventDefault();
    figZoomAt(Math.pow(1.0015, -e.deltaY), e.clientX, e.clientY);
  }, { passive: false });

  const pinch = () => {
    const list = [...pointers.values()];
    if (list.length < 2) return null;
    return {
      d: Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y),
      cx: (list[0].x + list[1].x) / 2,
      cy: (list[0].y + list[1].y) / 2,
    };
  };
  let pinchBase = null;

  stageEl.addEventListener('pointerdown', (e) => {
    if (lmode !== 'svg') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { stageEl.setPointerCapture(e.pointerId); } catch (err) { /* 已释放 */ }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { pinchBase = { ...pinch(), scale: figState ? figState.scale : 1 }; return; }
    if (pointers.size === 1) figDrag = { x: e.clientX, y: e.clientY, moved: 0 };
  });
  stageEl.addEventListener('pointermove', (e) => {
    if (lmode !== 'svg' || !pointers.has(e.pointerId) || !figState) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2 && pinchBase) {
      const now = pinch();
      if (!now || !now.d) return;
      const next = Math.min(FIG_MAX, Math.max(FIG_MIN, pinchBase.scale * (now.d / (pinchBase.d || now.d))));
      if (next === figState.scale) return;
      const r = stageEl.getBoundingClientRect();
      const ox = r.left + r.width / 2;
      const oy = r.top + r.height / 2;
      const px = (now.cx - ox - figState.tx) / figState.scale;
      const py = (now.cy - oy - figState.ty) / figState.scale;
      figState.scale = next;
      figState.tx = now.cx - ox - px * next;
      figState.ty = now.cy - oy - py * next;
      figApply();
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    figState.tx += dx;
    figState.ty += dy;
    if (figDrag) figDrag.moved += Math.abs(dx) + Math.abs(dy);
    stageDragMoved += Math.abs(dx) + Math.abs(dy);
    figApply();
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchBase = null;
    if (pointers.size === 0) figDrag = null;
  };
  stageEl.addEventListener('pointerup', endPointer);
  stageEl.addEventListener('pointercancel', endPointer);
  stageEl.addEventListener('lostpointercapture', endPointer);

  // 空白处关闭：舞台铺满全屏，所以「点空白」落在舞台自己身上（不是 overlay）。
  // 拖完松手那一下不算 —— 平移结束时手指抬起同样会派发 click。
  stageEl.addEventListener('click', (e) => {
    if (lmode !== 'svg') return;
    if (stageDragMoved > DRAG_SLOP) return;
    if (e.target !== stageEl) return;
    closeLightbox();
  });
}

/** 图形模式下的键盘面：+/−/0 缩放复位，方向键平移（与 ESC 关闭并存）。 */
function onFigureKey(e) {
  if (lmode !== 'svg' || !overlayEl || !overlayEl.classList.contains('on')) return;
  if (!figState) return;
  const step = 40;
  if (e.key === '+' || e.key === '=') { e.preventDefault(); figZoomAt(1.25); return; }
  if (e.key === '-' || e.key === '_') { e.preventDefault(); figZoomAt(1 / 1.25); return; }
  if (e.key === '0') { e.preventDefault(); figFit(); return; }
  if (e.key === 'ArrowLeft') { e.preventDefault(); figState.tx += step; figApply(); return; }
  if (e.key === 'ArrowRight') { e.preventDefault(); figState.tx -= step; figApply(); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); figState.ty += step; figApply(); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); figState.ty -= step; figApply(); }
}

/** 切内容模式（图片 / 图形）。两模式共用同一个浮层节点 —— 不造第二个查看器。 */
function setMode(/** @type {'img'|'svg'} */ next) {
  lmode = next;
  if (!overlayEl) return;
  overlayEl.setAttribute('data-nf-lb-mode', next);
  if (imgEl) imgEl.style.display = next === 'img' ? '' : 'none';
  if (stageEl) stageEl.style.display = next === 'svg' ? '' : 'none';
  if (barEl) barEl.style.display = next === 'svg' ? '' : 'none';
  if (next === 'img' && canvasEl) canvasEl.replaceChildren();
}

/**
 * 打开框图大图查看（气泡 / Canvas 文档同一入口）。
 * @param {Element} svg 已经消毒并落在 DOM 里的那枚 SVG（克隆进浮层，零二次传输）
 */
export function openDiagramLightbox(svg) {
  if (!svg) return;
  ensureFigureDom();
  const wasOn = overlayEl.classList.contains('on');
  if (!wasOn) lastFocus = document.activeElement;
  openCount += 1;
  overlayEl.setAttribute('data-nf-open-seq', String(openCount));
  overlayEl.setAttribute('aria-label', t('lightbox.diagramLabel'));
  setMode('svg');
  syncLightboxFav(null);
  overlayEl.classList.add('on');
  if (statusEl) statusEl.style.display = 'none';
  imgEl.classList.remove('loaded');
  imgEl.removeAttribute('src');
  releaseObjectUrl();
  openSeq += 1;               // 作废任何在飞的图片取字节
  // 先对位（浮层 = 可视屏幕），再算图纸盒 —— 顺序反了就会按旧舞台尺寸摆图。
  syncViewportPin();
  mountDiagram(svg);
  figState = { scale: 1, tx: 0, ty: 0, min: FIG_MIN, max: FIG_MAX };
  figApply();
  if (!wasOn) {
    pushLayer(overlayEl, { name: 'lightbox' });
    document.body.classList.add('nf-lightbox-open');
  }
  overlayEl.focus({ preventScroll: true });
}

/**
 * @param {string} src
 * @param {string} [alt]
 * @param {string|{path?: string, onQuote?: (text: string) => void,
 *   previewReady?: (el: Element) => void, previewSrc?: string,
 *   poster?: string}} [pathOrOpts] proxied local path (derived from `src` when omitted) 或选项包
 */
/* ── 「查看原图」与视频 meta（媒体压缩批 P1 · 设计稿 §2.6 / AC-3 / AC-4）────────
   · 按钮门槛（§3）：原件 ≥ 100 KiB **且** 原件 ≥ 显示图字节 × 1.5（小图/无原图场景
     自动隐藏 —— 主会话破坏性压缩后原件与显示图同一份 ⇒ 1.5× 不成立）；
   · 快路① 账本命中原件 ⇒ 直显原图、不出现按钮（0 请求复用保留）；
   · 快路② 预览已解码 ⇒ 立即显示压缩图，**不再后台自动拉原图** —— 等用户点按钮；
   · 加载中显示 `原图加载中 N%`（Content-Length 可得则百分比）；失败变
     `查看原图 · 重试` + 状态行 loadError，不阻断压缩图浏览；成功变 `原图` chip。 */
const ORIG_MIN_BYTES = 100 * 1024;
const ORIG_SCALE = 1.5;

function shouldOfferOriginal(originalSize, displayedBytes) {
  const orig = Number(originalSize) || 0;
  if (orig < ORIG_MIN_BYTES) return false;
  const disp = Number(displayedBytes) || 0;
  if (!(disp > 0)) return false;
  return orig >= disp * ORIG_SCALE;
}

/** 正在显示的图字节数：data: 算术 / blob: 本地读（零网络）/ 已缓存的 ?w= 内容寻址 URL。 */
async function displayedBytesOf(src) {
  if (typeof src !== 'string' || !src) return 0;
  if (src.startsWith('data:')) {
    const i = src.indexOf(',');
    if (i < 0) return 0;
    return Math.floor((src.length - i - 1) * 3 / 4);
  }
  try {
    if (src.startsWith('blob:')) {
      const r = await fetch(src);
      return (await r.blob()).size;
    }
    if (/^\/api\/nf-obj\//.test(src)) {
      // 同一 URL 浏览器 immutable 缓存命中（零网络）；取不到则按未知处理。
      const r = await fetch(src, { credentials: 'same-origin' });
      if (!r.ok) return 0;
      return (await r.blob()).size;
    }
  } catch (e) { /* 未知 ⇒ 0 */ }
  return 0;
}

function resetOriginUi() {
  origState = 'hidden';
  origAction = null;
  origLoadArgs = null;
  origSeq += 1;
  if (origBtnEl) {
    origBtnEl.style.display = 'none';
    origBtnEl.className = 'nf-lightbox-origin';
    origBtnEl.disabled = false;
    origBtnEl.textContent = '';
  }
  if (mediaMetaEl) { mediaMetaEl.style.display = 'none'; mediaMetaEl.style.pointerEvents = ''; mediaMetaEl.textContent = ''; }
  galVideoMode = 'smooth';
  galVideoSmoothUrl = '';
  galVideoOrigUrl = '';
  galVideoRawSize = 0;
  galVideoSwitchSeq += 1;
  if (overlayEl) {
    overlayEl.removeAttribute('data-nf-lb-orig');
    overlayEl.removeAttribute('data-nf-lb-orig-shown');
  }
}

function setMediaMeta(text) {
  if (!mediaMetaEl) return;
  mediaMetaEl.textContent = text || '';
  mediaMetaEl.style.display = text ? '' : 'none';
}

/** 画廊视频底部信息条：有预览码流时带「流畅 720p / 原画质 N MB」切换按钮。 */
function renderVideoMeta() {
  if (!mediaMetaEl) return;
  mediaMetaEl.textContent = '';
  const size = galVideoRawSize;
  if (!galVideoSmoothUrl || !galVideoOrigUrl) {
    setMediaMeta(size > 0 ? t('media.originalVideo', { size: formatBytes(size) }) : '');
    return;
  }
  const label = document.createElement('span');
  label.textContent = galVideoMode === 'smooth'
    ? t('media.smoothStream')
    : (size > 0 ? t('media.originalVideo', { size: formatBytes(size) }) : t('media.originalQuality', { size: '' }));
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nf-lightbox-video-quality';
  btn.textContent = galVideoMode === 'smooth'
    ? t('media.originalQuality', { size: size > 0 ? formatBytes(size) : '' })
    : t('media.smoothStream');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleVideoQuality();
  });
  mediaMetaEl.append(label, btn);
  mediaMetaEl.style.display = '';
  mediaMetaEl.style.pointerEvents = 'auto';
  if (overlayEl) overlayEl.setAttribute('data-nf-lb-video-mode', galVideoMode);
}

function videoOrigUrlOf(item) {
  if (typeof item.previewSrc === 'string' && item.previewSrc) return item.previewSrc;
  if (item.path && typeof item.resolver === 'function') {
    try { const u = item.resolver(item.path); if (u) return u; } catch (e) { /* fallthrough */ }
  }
  return '';
}

function toggleVideoQuality() {
  if (!galMediaEl || galMediaEl.tagName !== 'VIDEO') return;
  const nextMode = galVideoMode === 'smooth' ? 'original' : 'smooth';
  const target = nextMode === 'smooth' ? galVideoSmoothUrl : galVideoOrigUrl;
  if (!target) return;
  galVideoMode = nextMode;
  galVideoSwitchSeq += 1;
  const sw = galVideoSwitchSeq;
  const media = /** @type {HTMLVideoElement} */ (galMediaEl);
  const keepTime = media.currentTime || 0;
  const wasPlaying = !media.paused && !media.ended;
  renderVideoMeta();
  media.addEventListener('loadedmetadata', () => {
    if (sw !== galVideoSwitchSeq || !media.isConnected) return;
    if (keepTime > 0) { try { media.currentTime = keepTime; } catch (e) { /* noop */ } }
    if (wasPlaying) media.play().catch(() => {});
  }, { once: true });
  media.addEventListener('error', () => {
    if (sw !== galVideoSwitchSeq || !media.isConnected) return;
    if (galVideoMode === 'smooth') {
      // 预览码流加载失败（含按需下载中/不可用的 503）⇒ 诚实回退原画质（不卡在黑屏）。
      galVideoMode = 'original';
      renderVideoMeta();
      if (galVideoOrigUrl) {
        media.src = galVideoOrigUrl;
        media.play().catch(() => {});
      } else {
        const cur = galItems && galItems[galIndex];
        if (cur && cur.path && typeof cur.resolver !== 'function') {
          contentAddressedUrl(cur.path).then((u) => {
            if (sw !== galVideoSwitchSeq || !media.isConnected) return;
            if (u) {
              galVideoOrigUrl = u;
              renderVideoMeta();
              media.src = u;
              media.play().catch(() => {});
            }
          }).catch(() => {});
        }
      }
    }
  }, { once: true });
  media.src = target;
}

function setOriginAvailable(sizeBytes, loaderArgs) {
  if (!origBtnEl) return;
  origLoadArgs = loaderArgs;
  origState = 'available';
  origAction = () => { void runOriginalLoad(); };
  origBtnEl.className = 'nf-lightbox-origin';
  origBtnEl.disabled = false;
  origBtnEl.textContent = Number(sizeBytes) > 0
    ? t('lightbox.viewOriginalSize', { size: formatBytes(sizeBytes) })
    : t('lightbox.viewOriginal');
  origBtnEl.style.display = '';
  if (overlayEl) overlayEl.setAttribute('data-nf-lb-orig', 'available');
}

function setOriginLoading(pct) {
  if (!origBtnEl) return;
  origState = 'loading';
  origBtnEl.className = 'nf-lightbox-origin loading';
  origBtnEl.disabled = true;
  origBtnEl.textContent = pct >= 0
    ? t('lightbox.originalProgress', { pct })
    : t('lightbox.originalLoadingUnknown');
  origBtnEl.style.display = '';
  if (overlayEl) overlayEl.setAttribute('data-nf-lb-orig', 'loading');
}

function setOriginLoaded() {
  if (!origBtnEl) return;
  origState = 'loaded';
  origAction = null;
  origBtnEl.className = 'nf-lightbox-origin chip';
  origBtnEl.disabled = true;
  origBtnEl.textContent = t('lightbox.originalLoaded');
  origBtnEl.style.display = '';
  if (overlayEl) overlayEl.setAttribute('data-nf-lb-orig', 'loaded');
}

function setOriginError() {
  if (!origBtnEl) return;
  origState = 'error';
  origAction = () => { void runOriginalLoad(); };
  origBtnEl.className = 'nf-lightbox-origin error';
  origBtnEl.disabled = false;
  origBtnEl.textContent = t('lightbox.originalRetry');
  origBtnEl.style.display = '';
  if (overlayEl) overlayEl.setAttribute('data-nf-lb-orig', 'error');
}

/** 点击「查看原图」后的加载腿（localPath ⇒ 账本/内容寻址原件；好友群 ⇒ fetchOriginal）。 */
async function runOriginalLoad() {
  const args = origLoadArgs;
  if (!args || origState === 'loading' || origState === 'loaded') return;
  const mySeq = ++origSeq;
  const seqAtStart = openSeq;
  setOriginLoading(-1);
  const onProgress = (loaded, total) => {
    if (mySeq !== origSeq || seqAtStart !== openSeq || origState !== 'loading') return;
    if (Number.isFinite(total) && total > 0) {
      const pct = Math.min(100, Math.round((Number(loaded) / total) * 100));
      setOriginLoading(pct);
    }
  };
  try {
    let url = '';
    if (args.localPath) {
      const r = await nfViewerSource({ absPath: args.localPath, objectUrl: null, pane: overlayEl, onProgress });
      url = r.url || '';
    } else if (typeof args.fetchOriginal === 'function') {
      const got = await args.fetchOriginal({ onProgress });
      const blob = got && got.blob ? got.blob : got;
      if (!blob) throw new Error('original-empty');
      url = URL.createObjectURL(blob);
    } else {
      throw new Error('original-unavailable');
    }
    if (mySeq !== origSeq || seqAtStart !== openSeq) {
      if (url && url.startsWith('blob:') && url !== objectUrl) { try { URL.revokeObjectURL(url); } catch (e) { /* noop */ } }
      return;
    }
    if (!url) throw new Error('original-empty');
    releaseObjectUrl();
    objectUrl = url;
    imgEl.classList.remove('loaded');
    imgEl.src = url;
    statusEl.style.display = 'none';
    setOriginLoaded();
    if (overlayEl) overlayEl.setAttribute('data-nf-lb-orig-shown', '1');
  } catch (e) {
    if (mySeq !== origSeq || seqAtStart !== openSeq) return;
    setOriginError();
    statusEl.className = 'nf-lightbox-status error';
    statusEl.textContent = loadErrorText();
    statusEl.style.display = '';
  }
}

export function openLightbox(src, alt, pathOrOpts) {
  if (!src || typeof src !== 'string') return;
  const path = typeof pathOrOpts === 'string' ? pathOrOpts : pathOrOpts?.path;
  const onQuote = typeof pathOrOpts === 'object' && pathOrOpts ? pathOrOpts.onQuote : null;
  clearGalleryState();        // 单图面进入 = 画廊态清零（面语义互斥；非画廊时零动作）
  ensureDom();
  setMode('img');
  syncViewportPin();          // 浮层先对位到可视屏幕（图片模式同一处入口）
  openCount += 1;
  overlayEl.setAttribute('data-nf-open-seq', String(openCount));
  overlayEl.setAttribute('aria-label', t('lightbox.ariaLabel'));
  lastFocus = document.activeElement;
  syncLightboxFav({ path: path || nfPathOf(src), title: alt || '' });
  syncLightboxQuote(onQuote);
  presentImage(src, alt, path, typeof pathOrOpts === 'object' && pathOrOpts ? pathOrOpts : undefined);

  overlayEl.classList.add('on');
  syncTopbarOverflow();
  // B4：看图大图 = 第 9 个壳（body 级 overlay）。入层栈 ⇒ Tab 不跑到背后的画布。
  pushLayer(overlayEl, { name: 'lightbox' });
  document.body.classList.add('nf-lightbox-open');
  overlayEl.focus({ preventScroll: true });
}

/**
 * 图片装载面（单图 openLightbox 与画廊滑 galGo 共用同一装载腿，字节链/失败面/
 * 自愈腿逐字同源）：置 loading 态 → 本地路径走账本单点票据纪律 / pathless 直挂
 * src。画廊滑进来时浮层已 on，本函数只换内容不碰层栈。
 * @param {string} src @param {string} [alt] @param {string} [path]
 * @param {{previewSrc?: string, originalSize?: number, previewBytes?: number, fetchOriginal?: (() => Promise<string>) | null, atOriginal?: boolean}} [opts]
 */
function presentImage(src, alt, path, opts) {
  const o = opts || {};
  if (!src && !path && !o.previewSrc) return;
  // Reset to initial fit state
  galGesture = null;
  galSnapToFit();
  delete imgEl.dataset.nfLbRetried; // 账本自愈旗标按次开清零（每开恰一次自愈机会）
  releaseObjectUrl();
  resetOriginUi();

  const seq = ++openSeq;
  const localPath = path || nfPathOf(src);
  const previewSrc = o.previewSrc || '';
  const fetchOriginal = typeof o.fetchOriginal === 'function' ? o.fetchOriginal : null;
  const fail = () => {
    if (seq !== openSeq) return;
    statusEl.className = 'nf-lightbox-status error';
    statusEl.textContent = loadErrorText();
    statusEl.style.display = '';
  };
  /** 既有直取腿（C2-20 语义逐字：本腿永远新铸票据、字节自取）——现在只由账本腿
   *  失败/自愈时出场（二次加载清剿批），修前它是本地路径的**唯一**腿：每次开图
   *  都 reMint（新票据 = 新 URL）⇒ 已在气泡/文档里显示过的同件再全量下载一次。 */
  const legacyFetch = (attempt = 0) => {
    reMint(localPath)
      .then((url) => fetch(url, { credentials: 'same-origin' }))
      .then((resp) => {
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.blob();
      })
      .then((blob) => {
        if (seq !== openSeq) return;
        objectUrl = URL.createObjectURL(blob);
        imgEl.src = objectUrl;
      })
      .catch(() => {
        if (seq !== openSeq) return;
        const rejectReason = ticketRejects().get(localPath);
        if (!rejectReason && attempt < GAL_HEAL_BACKOFF_MS.length) {
          setTimeout(() => {
            if (seq === openSeq) legacyFetch(attempt + 1);
          }, GAL_HEAL_BACKOFF_MS[attempt]);
          return;
        }
        fail();
      });
  };
  imgEl.onload = () => {
    if (seq !== openSeq) return;
    imgEl.classList.add('loaded');
    statusEl.style.display = 'none';
  };
  imgEl.onerror = () => {
    if (seq !== openSeq) return;
    // 账本 blob 解码失败（坏字节，#816 同族语义）：先逐出账本，再走既有 reMint
    // 直取腿恰一次——坏字节不粘死账本。直取腿再败 ⇒ 既有 loadError 失败面。
    if (imgEl.src && imgEl.src.startsWith('blob:') && !imgEl.dataset.nfLbRetried) {
      imgEl.dataset.nfLbRetried = '1';
      void nfCacheDrop('nf:' + localPath).catch(() => {});
      legacyFetch();
      return;
    }
    fail();
  };
  imgEl.alt = alt || '';

  const showSyncOrReady = (readyUrl) => {
    statusEl.style.display = 'none';
    imgEl.src = readyUrl;
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      imgEl.classList.add('loaded');
    } else {
      imgEl.classList.add('loaded');
    }
  };

  /** 按门槛决定是否出「查看原图」按钮（不满足 ⇒ 保持隐藏，绝不假装有原图）。 */
  const offerIfEligible = async (displaySrc, displayedBytesHint) => {
    const seqNow = seq;
    // 台账 #5591：atOriginal 项（游标/API 项）已在展示原字节 ⇒ 直接给「原图」chip
    // （loaded 态，不可点），按钮在场但诚实——没有比当前更大的原件可取。
    if (o.atOriginal) { setOriginLoaded(); return; }
    let origSize = Number(o.originalSize) || 0;
    if (!origSize && localPath) origSize = ticketSizeOf(localPath);
    if (!origSize) return;
    if (!localPath && !fetchOriginal) return;
    let dispBytes = Number(displayedBytesHint) || 0;
    if (!dispBytes) dispBytes = await displayedBytesOf(displaySrc);
    if (seqNow !== openSeq || origState !== 'hidden') return;
    if (!shouldOfferOriginal(origSize, dispBytes)) return;
    setOriginAvailable(origSize, { localPath, fetchOriginal });
  };

  if (localPath) {
    // 0ms 快路①：内存账本已有原图字节 ⇒ 同步命中，零网络请求、零转圈；已显示原图
    // ⇒ 不出现「查看原图」按钮（AC-4：0 请求复用保留）。
    const syncHit = nfViewerSourceSync({ absPath: localPath, objectUrl: null, pane: overlayEl });
    if (syncHit && syncHit.url) {
      objectUrl = syncHit.url;
      showSyncOrReady(syncHit.url);
      return;
    }
    // 0ms 快路②：聊天流/卡片预览图已解码 ⇒ 立即 0ms 显示**压缩图**；媒体压缩批 P1
    // 起**不再后台自动升级原图** —— 只按门槛显示「查看原图 N MB」胶囊，点击才取
    // 原件（AC-3：点开大图不自动请求原图）。
    const instantSrc = previewSrc || (src && !nfPathOf(src) ? src : '');
    if (instantSrc) {
      showSyncOrReady(instantSrc);
      void offerIfEligible(instantSrc, Number(o.previewBytes) || 0);
      return;
    }
    // 冷启动未缓存：先取 L1 压缩图（?w=1600，历史/兜底懒生成；GIF ≤2MiB 直出原图），
    // **不**直接拉原图。
    imgEl.classList.remove('loaded');
    imgEl.removeAttribute('src');
    statusEl.className = 'nf-lightbox-status loading';
    statusEl.textContent = t('lightbox.loading');
    statusEl.style.display = '';
    const initialSize = Number(o.originalSize) || ticketSizeOf(localPath) || 0;
    const l1Width = thumbWidthForPath(localPath, initialSize, 1600);
    nfViewerSource({ absPath: localPath, objectUrl: null, pane: overlayEl, width: l1Width })
      .then(({ url, blob }) => {
        if (seq !== openSeq) { try { URL.revokeObjectURL(url); } catch (e) { /* already dead */ } return; }
        objectUrl = url;
        imgEl.src = url;
        const shownBytes = blob && typeof blob.size === 'number' ? blob.size : 0;
        if (l1Width > 0) void offerIfEligible(url, shownBytes);
      })
      .catch(() => { if (seq === openSeq) legacyFetch(); });
  } else {
    const direct = src || previewSrc;
    imgEl.src = direct;  // remote / data: URL — nothing to mint, nothing to strip
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      imgEl.classList.add('loaded');
      statusEl.style.display = 'none';
    } else {
      imgEl.classList.remove('loaded');
      statusEl.className = 'nf-lightbox-status loading';
      statusEl.textContent = t('lightbox.loading');
      statusEl.style.display = '';
    }
    // 好友/群附件（内联预览 b64 + 原件在服务端）等 pathless 件：给 fetchOriginal 才出按钮；
    // 台账 #5591：atOriginal（游标/API 项）无 fetchOriginal/originalSize 也要进判定腿
    // —— chip 态「原图」在 offerIfEligible 里落。
    if (o.atOriginal || fetchOriginal || Number(o.originalSize) > 0) {
      void offerIfEligible(direct, Number(o.previewBytes) || 0);
    }
  }
}

export function closeLightbox() {
  if (!overlayEl || !overlayEl.classList.contains('on')) return;
  popLayer(overlayEl); // B4：出栈 + 回焦
  overlayEl.classList.remove('on');
  document.body.classList.remove('nf-lightbox-open');
  syncLightboxFav(null);
  syncLightboxQuote(null);
  clearGalleryState();            // 画廊态/页码/开标签页钮/组内 objectURL 一并收尾
  openSeq += 1;                   // invalidate any in-flight ticket fetch
  imgEl.onload = null;
  imgEl.onerror = null;
  imgEl.removeAttribute('src');   // stop any in-flight load
  releaseObjectUrl();             // and drop the blob behind it
  // 图形模式收尾：克隆撤掉、变换归零、指针登记清空（下次打开是全新一档）。
  pointers.clear();
  figDrag = null;
  if (canvasEl) { canvasEl.replaceChildren(); canvasEl.style.transform = ''; }
  if (figState) { figState.scale = 1; figState.tx = 0; figState.ty = 0; }
  figState = null;
  if (pctEl) pctEl.textContent = '100%';
  if (lastFocus && lastFocus.focus) lastFocus.focus();
  lastFocus = null;
}

/* ── 画廊模式：开/滑/页码/次级入口/手势 ──────────────────────────────── */

/** 画廊 chrome（「在标签页打开」/ 上一张 / 下一张 / 定位到消息）：惰性建一次、
 *  只在画廊态显示。底部计数已按定稿 P1 去掉（2026-12-18 作者裁定 ①）：浮层底部
 *  不再有任何计数/页码文本，内部索引 galIndex 与 data-nf-lb-gal-total 只为逻辑与
 *  验收保留。 */
function ensureGalleryChrome() {
  if (galTabBtnEl && galTabBtnEl.isConnected) { syncMobileLightboxFabs(); return; }

  galTabBtnEl = document.createElement('button');
  galTabBtnEl.type = 'button';
  galTabBtnEl.className = 'nf-lightbox-opentab';
  if (document.body.classList.contains('mobile-layer')) galTabBtnEl.classList.add('g2-fab');
  const label = /^zh/i.test(document.documentElement.lang || navigator.language) ? '下载' : 'Download';
  galTabBtnEl.title = label;
  galTabBtnEl.setAttribute('aria-label', label);
  const svgNs = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(svgNs, 'svg');
  for (const [name, value] of Object.entries({ width: '18', height: '18', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) icon.setAttribute(name, value);
  const path = document.createElementNS(svgNs, 'path');
  path.setAttribute('d', 'M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3');
  icon.append(path);
  galTabBtnEl.append(icon);
  galTabBtnEl.addEventListener('click', async (e) => {
    e.stopPropagation();
    const item = galItems && galItems[galIndex];
    if (!item) return;
    try {
      const url = await mediaDirectUrl(item);
      if (!url) throw new Error('No media URL');
      const response = await fetch(url, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Download failed');
      // mobile-download 批（2026-11-18）：画廊「下载」键的落点收归单点——手机层
      // 图片/视频走系统分享（可「存储到照片」入相册）/ 其它分享「存储到文件」；能力
      // 不支持 ⇒ 原 `<a download>` + 落点提示（桌面层不经画廊，逐字零触碰）。
      const landed = await saveFileBlob(await response.blob(), item.name || 'download');
      if (landed.route === 'cancelled') return;
      notifyLanding(landed);
      statusEl.textContent = label + ' ✓';
      statusEl.className = 'nf-lightbox-status'; statusEl.style.display = '';
      setTimeout(() => { if (statusEl.textContent === label + ' ✓') statusEl.style.display = 'none'; }, 2000);
    } catch {
      statusEl.textContent = label + ' failed';
      statusEl.className = 'nf-lightbox-status error'; statusEl.style.display = '';
    }
  });

  const isZh = /^zh/i.test(document.documentElement.lang || navigator.language);
  const makeNavBtn = (dir, pathD) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nf-lightbox-nav ' + (dir < 0 ? 'prev' : 'next');
    const lbl = dir < 0 ? (isZh ? '上一张' : 'Previous') : (isZh ? '下一张' : 'Next');
    btn.title = lbl;
    btn.setAttribute('aria-label', lbl);
    const svg = document.createElementNS(svgNs, 'svg');
    for (const [name, value] of Object.entries({ width: '22', height: '22', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(name, value);
    const p = document.createElementNS(svgNs, 'path');
    p.setAttribute('d', pathD);
    svg.append(p);
    btn.append(svg);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      galSlide(dir);
    });
    return btn;
  };
  galPrevBtnEl = makeNavBtn(-1, 'M15 18l-6-6 6-6');
  galNextBtnEl = makeNavBtn(1, 'M9 18l6-6-6-6');

  // 媒体统一索引批 P6（2026-12-18）：查看器顶部「定位到消息」钮。仅当当前项可定位
  // （有 msg_key / 直查行 / 调用方注入 onLocate）时显示；点击对当前项走三路跳转
  // （DOM → 保留窗 → 只读归档窗口；好友/群聊走 around 窗口）。
  // 台账 #5591（作者令「定位到聊天的那个按钮再换个图标 美化一下」）：图标由定位十字
  // （⊹，读作 GPS 打点）换为 lucide **MessageCircleReply**（聊天气泡 + 回箭头）——
  // 语义 =「回到聊天里的那条消息」，与按钮职责一一对应；单色线性（stroke
  // currentColor / 2px / 圆头），路径取自仓内 vendor/lucide.min.js 0.454.0 同名图标
  // （图标词汇单源，不新造图形）。规格仍对齐关闭/收藏/引用圆钮族，手机层 .g2-fab。
  galLocateBtnEl = document.createElement('button');
  galLocateBtnEl.type = 'button';
  galLocateBtnEl.className = 'nf-lightbox-locate';
  if (document.body.classList.contains('mobile-layer')) galLocateBtnEl.classList.add('g2-fab');
  galLocateBtnEl.style.display = 'none';
  {
    const icon = document.createElementNS(svgNs, 'svg');
    for (const [name, value] of Object.entries({ width: '18', height: '18', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) icon.setAttribute(name, value);
    const bubble = document.createElementNS(svgNs, 'path');
    bubble.setAttribute('d', 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z');
    const arrowHead = document.createElementNS(svgNs, 'path');
    arrowHead.setAttribute('d', 'm10 15-3-3 3-3');
    const arrowBody = document.createElementNS(svgNs, 'path');
    arrowBody.setAttribute('d', 'M7 12h7a2 2 0 0 1 2 2v1');
    icon.append(bubble, arrowHead, arrowBody);
    galLocateBtnEl.append(icon);
    galLocateBtnEl.title = t('lightbox.locateMessage');
    galLocateBtnEl.setAttribute('aria-label', t('lightbox.locateMessage'));
  }
  galLocateBtnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = /** @type {any} */ (galItems && galItems[galIndex]);
    if (!item) return;
    const handler = typeof item.onLocate === 'function' ? item.onLocate
      : (typeof galLocateHandler === 'function' ? galLocateHandler : null);
    if (!handler) return;
    // 先收查看器再跳转：目标行/归档窗口需要露在消息面之上；item 引用在 close 前取出。
    closeLightbox();
    Promise.resolve(handler(item)).catch(() => {});
  });

  // 「更多」溢出菜单（台账 #5591）：宽度不足时收次要动作（当前唯一候选 = 下载），
  // 主动作（查看原图/引用/收藏/关闭/定位）保持一屏直出——禁止静默丢钮或裁切。
  galMoreBtnEl = document.createElement('button');
  galMoreBtnEl.type = 'button';
  galMoreBtnEl.className = 'nf-lightbox-more';
  if (document.body.classList.contains('mobile-layer')) galMoreBtnEl.classList.add('g2-fab');
  galMoreBtnEl.style.display = 'none';
  galMoreBtnEl.setAttribute('aria-haspopup', 'menu');
  galMoreBtnEl.setAttribute('aria-expanded', 'false');
  {
    const icon = document.createElementNS(svgNs, 'svg');
    for (const [name, value] of Object.entries({ width: '18', height: '18', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) icon.setAttribute(name, value);
    for (const [cx, cy] of [[5, 12], [12, 12], [19, 12]]) {
      const dot = document.createElementNS(svgNs, 'circle');
      dot.setAttribute('cx', String(cx)); dot.setAttribute('cy', String(cy)); dot.setAttribute('r', '1');
      dot.setAttribute('fill', 'currentColor');
      icon.append(dot);
    }
    galMoreBtnEl.append(icon);
    galMoreBtnEl.title = t('lightbox.more');
    galMoreBtnEl.setAttribute('aria-label', t('lightbox.more'));
  }
  galMoreBtnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleGalleryMenu();
  });

  galMenuEl = document.createElement('div');
  galMenuEl.className = 'nf-lightbox-menu';
  galMenuEl.setAttribute('role', 'menu');
  galMenuEl.style.display = 'none';
  galMenuEl.addEventListener('click', (e) => e.stopPropagation());

  if (galTopbar.left) galTopbar.left.append(galLocateBtnEl);
  if (galTopbar.right) galTopbar.right.append(galTabBtnEl, galMoreBtnEl);
  overlayEl.append(galPrevBtnEl, galNextBtnEl, galMenuEl);
}

/** 「更多」菜单开合（台账 #5591）：开 = 定位到 ⋯ 钮下方右对齐；收 = 回焦点到 ⋯。
 *  弹层只收纳被移入的次级动作钮本体（监听器/状态随节点走，不造第二份腿）。 */
function toggleGalleryMenu(force) {
  if (!galMenuEl || !galMoreBtnEl) return;
  const open = typeof force === 'boolean' ? force : !galMenuOpen;
  galMenuOpen = open;
  galMenuEl.style.display = open ? '' : 'none';
  galMoreBtnEl.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    const ov = overlayEl.getBoundingClientRect();
    const more = galMoreBtnEl.getBoundingClientRect();
    galMenuEl.style.top = (more.bottom - ov.top + 8) + 'px';
    // 右缘夹在浮层内（极窄降级面 ⋯ 钮自身可能越过右缘——菜单不许跟着被裁）。
    galMenuEl.style.right = Math.max(8, ov.right - more.right) + 'px';
    const first = galMenuEl.querySelector('button:not([disabled])');
    if (first) first.focus();
  } else if (galMoreBtnEl.style.display !== 'none') {
    galMoreBtnEl.focus({ preventScroll: true });
  }
}

/** 溢出测量（台账 #5591）：左右两组的可见宽度 + 两侧内距放不进浮层宽 ⇒ 按降级序列
 *  把次要动作移进「更多」菜单，放得下则原位放回。序列 = 下载 → 定位到消息；主动作
 *  （查看原图/引用/收藏/关闭）**永不**入菜单——一屏直出是本批硬要求（作者点名三钮
 *  + 关闭）。降级只在极窄面发生（≥320px 全钮直出，实测）。 */
function syncTopbarOverflow() {
  const bar = galTopbar.bar;
  if (!bar || !overlayEl || !overlayEl.isConnected) return;
  // 浮层未显示（clientWidth 0）时测量必然假溢出 ⇒ 不动节点；开层后有一次显式同步
  // （openImageGallery/openLightbox 在 classList.add('on') 之后调用）。
  if (!overlayEl.classList.contains('on')) return;
  const candidates = () => [galTabBtnEl, galLocateBtnEl].filter((b) => b && b.style.display !== 'none');
  /** 节点在 顶栏 ⇄ 菜单 间搬移（搬移 = append/insertBefore 移节点，监听器随节点走）。 */
  const inMenu = (btn) => !!galMenuEl && btn.parentElement === galMenuEl;
  const move = (btn, toMenu) => {
    if (!btn || !galMenuEl || !galTopbar.right) return;
    if (toMenu && !inMenu(btn)) {
      const lbl = document.createElement('span');
      lbl.className = 'nf-lightbox-menu-label';
      lbl.textContent = btn.getAttribute('aria-label') || '';
      btn.append(lbl);
      galMenuEl.append(btn);
    } else if (!toMenu && inMenu(btn)) {
      const lbl = btn.querySelector('.nf-lightbox-menu-label');
      if (lbl) lbl.remove();
      if (btn === galTabBtnEl) galTopbar.right.insertBefore(btn, galMoreBtnEl);
      else galTopbar.left.append(btn);
    }
  };
  const widthOf = () => {
    const l = galTopbar.left ? galTopbar.left.getBoundingClientRect().width : 0;
    const r = galTopbar.right ? galTopbar.right.getBoundingClientRect().width : 0;
    return l + r;
  };
  const over = () => widthOf() + 32 > overlayEl.clientWidth;
  // 降级：放不下就按序列把下一枚收进菜单（已收的保持）。⋯ 钮随首次降级出现——
  // 先亮出来再量（否则 ⋯ 自己的出现又会制造一轮新溢出，280px 实测）。
  if (over()) {
    if (galMoreBtnEl) galMoreBtnEl.style.display = '';
    const cands = candidates();
    let idx = 0;
    while (over() && idx < cands.length) {
      const btn = cands[idx];
      idx += 1;
      if (!inMenu(btn)) move(btn, true);
    }
  } else {
    // 放得下：按逆序原位放回（定位先回左组，下载再回右组）。
    for (const btn of [galLocateBtnEl, galTabBtnEl]) {
      if (btn && inMenu(btn)) move(btn, false);
    }
  }
  if (galMoreBtnEl) {
    const menuHasItems = !!galMenuEl && galMenuEl.children.length > 0;
    galMoreBtnEl.style.display = menuHasItems ? '' : 'none';
    if (!menuHasItems && galMenuOpen) toggleGalleryMenu(false);
  }
}

/** 画廊 chrome 状态同步（无底部计数文本：定稿 P1 去掉页数显示）。当前项是否可
 *  定位驱动「定位到消息」钮显隐；index/total 同步落 data-*，供验收断言。 */
function updateGalChrome() {
  if (!galItems) return;
  const n = galItems.length;
  if (galPrevBtnEl) {
    galPrevBtnEl.style.display = n > 1 ? '' : 'none';
    galPrevBtnEl.disabled = galIndex <= 0;
  }
  if (galNextBtnEl) {
    galNextBtnEl.style.display = n > 1 ? '' : 'none';
    galNextBtnEl.disabled = galIndex >= n - 1;
  }
  const cur = /** @type {any} */ (galItems[galIndex] || null);
  const canLocate = !!cur && (typeof cur.onLocate === 'function'
    || typeof galLocateHandler === 'function'
    || !!(cur.msgKey || cur.mid || cur.messageId || cur.msg_key || cur._anchorEl));
  if (galLocateBtnEl) {
    const showLocate = canLocate && lmode === 'img';
    galLocateBtnEl.style.display = showLocate ? '' : 'none';
    galLocateBtnEl.disabled = !canLocate;
  }
  if (overlayEl) {
    overlayEl.setAttribute('data-nf-lb-gal-index', String(galIndex));
    overlayEl.setAttribute('data-nf-lb-gal-total', String(n));
    overlayEl.setAttribute('data-nf-lb-locate', canLocate ? 'on' : 'off');
  }
  quoteQuoteSync();
  syncTopbarOverflow();
}

/** 接管预览媒体元素（同源复用，作者 2026-12-16 10:21 缺陷）：
 *  卡片叠卡/平铺的 `<video>`/`<audio>` 已经把同源字节加载（甚至播完）在元素里——
 *  直接把这枚原元素搬进画廊浮层，缓冲与已下字节随元素走 ⇒ 点开零重取、零重播
 *  前的重新下载。`galMediaEl` 置为该元素；旧腿（新建元素 + loadGalleryAv）仅在无
 *  句柄/句柄不可用时出场。返回 false = 不可接管。 */
function adoptPreviewMedia(item) {
  const tag = item && item.kind === 'video' ? 'VIDEO' : item && item.kind === 'audio' ? 'AUDIO' : '';
  const el = item && item.previewEl;
  if (!tag || !(el instanceof HTMLMediaElement) || el.tagName !== tag) return false;
  if (!el.isConnected || !(el.currentSrc || el.src)) return false;
  if (el.dataset && el.dataset.nfMediaFailed === '1') return false;
  const video = tag === 'VIDEO' ? /** @type {HTMLVideoElement} */ (el) : null;
  galAdopted = {
    el,
    parent: el.parentNode,
    next: el.nextSibling,
    classes: [...el.classList],
    controls: el.controls,
    hadAutoplay: el.hasAttribute('autoplay'),
    autoplay: el.autoplay,
    hadPoster: !!video && video.hasAttribute('poster'),
    poster: video ? video.poster : '',
  };
  // 画廊态外观：卸下卡片类（`.pop-video` 的 width/height:100% 会撑破适配盒），
  // 只留 `.nf-lightbox-av` 的 contain 适配盒；controls/autoplay 按画廊语义开。
  el.className = 'nf-lightbox-av';
  el.controls = true;
  if (video) {
    if (!video.hasAttribute('playsinline')) video.setAttribute('playsinline', '');
    video.autoplay = true;
  }
  overlayEl.appendChild(el);
  galMediaEl = el;
  return true;
}

/** 接管元素原位放回（关闭/换图/换组共用）：恢复原类名/属性，放回原父节点槽位。
 *  **绝不** removeAttribute('src') / remove()——那会把卡片预览本身也一起废掉。 */
function restoreAdoptedMedia() {
  const a = galAdopted;
  if (!a) return;
  galAdopted = null;
  const el = a.el;
  try { el.pause(); } catch (e) { /* noop */ }
  el.classList.remove('nf-lightbox-av', 'nf-gal-in-left', 'nf-gal-in-right', 'nf-gal-edge-left', 'nf-gal-edge-right');
  el.style.transform = '';
  el.style.opacity = '';
  el.style.transition = '';
  // 还回原类名，同时保留接管期间由通用失败/状态处理新加的类（如 nf-img-failed）。
  const extra = [...el.classList].filter((c) => !a.classes.includes(c));
  el.classList.remove(...el.classList);
  for (const c of a.classes) el.classList.add(c);
  for (const c of extra) el.classList.add(c);
  el.controls = a.controls;
  if (a.hadAutoplay) el.autoplay = a.autoplay; else el.removeAttribute('autoplay');
  const video = el.tagName === 'VIDEO' ? /** @type {HTMLVideoElement} */ (el) : null;
  if (video) { if (a.hadPoster) video.poster = a.poster; else video.removeAttribute('poster'); }
  if (galMediaEl === el) galMediaEl = null;
  const parent = a.parent;
  if (parent && parent.isConnected) {
    if (a.next && a.next.parentNode === parent) parent.insertBefore(el, a.next);
    else parent.appendChild(el);
  }
}

/** 画廊态清零：页码/钮隐藏、组内 objectURL 回收、跟手内联样式复位。openLightbox
 *  （单图面进入）与 closeLightbox 都走这里；非画廊时除属性清零外零动作。 */
function clearGalleryState() {
  if (galCursorUnsub) {
    try { galCursorUnsub(); } catch (e) { /* already dead */ }
    galCursorUnsub = null;
  }
  galCursor = null;
  galLocateHandler = null;
  galItems = null;
  galQuoteHandler = null;
  galQuoteMessageHandler = null;
  if (galMenuOpen) toggleGalleryMenu(false);
  galIndex = 0;
  galSlideSeq += 1;               // 作废在飞的滑装载
  galOlderSlidePending = false;
  galPrefetched.clear();
  galDrag = null;
  galPts.clear();                 // 指针登记/捏合会话/跟手层一并清零
  galPinch = null;
  galGesture = null;
  galSwallowClick = false;
  galSuppressBackdrop = false;    // 关灯箱即复位：闸绝不跨「开」存活
  galPendingPinch = false;
  galPointerType = 'mouse';
  galTap.reset();
  galDblSeq = 0;
  if (galTransitionTimer) { clearTimeout(galTransitionTimer); galTransitionTimer = 0; }
  if (galEdgeTimer) { clearTimeout(galEdgeTimer); galEdgeTimer = 0; }
  if (galEdgeClassTimer) { clearTimeout(galEdgeClassTimer); galEdgeClassTimer = 0; }
  if (galWheelQuietTimer) { clearTimeout(galWheelQuietTimer); galWheelQuietTimer = 0; }
  galWheelAccX = 0;
  galWheelSuppressedUntil = 0;
  galZoom = ZOOM_MIN; galPanX = 0; galPanY = 0; galMouseDrag = null;
  restoreAdoptedMedia();          // 接管的预览元素先原位放回（不废其 src/缓冲）
  if (galMediaEl) {
    galMediaEl.pause();
    galMediaEl.removeAttribute('src');
    galMediaEl.classList.remove('nf-gal-edge-left', 'nf-gal-edge-right');
    galMediaEl.style.transition = '';
    galMediaEl.style.transform = '';
    galMediaEl.style.opacity = '';
    galMediaEl.remove();
    galMediaEl = null;
  }
  if (imgEl) {
    imgEl.classList.remove('nf-gal-edge-left', 'nf-gal-edge-right');
    imgEl.style.display = '';
    imgEl.style.transition = '';
    imgEl.style.transform = '';
    imgEl.style.opacity = '';
  }
  if (statusEl && statusEl.dataset.nfEdgeHint === '1') {
    delete statusEl.dataset.nfEdgeHint;
    statusEl.style.display = 'none';
  }
  if (!overlayEl) return;
  overlayEl.removeAttribute('data-nf-lb-gallery');
  overlayEl.removeAttribute('data-nf-lb-gal-index');
  overlayEl.removeAttribute('data-nf-lb-gal-total');
  overlayEl.removeAttribute('data-nf-lb-edge');
  overlayEl.removeAttribute('data-nf-lb-dbl-at');
  overlayEl.removeAttribute('data-nf-lb-dbl-seq');
  overlayEl.removeAttribute('data-nf-lb-locate');
  resetOriginUi();
  if (galTabBtnEl) galTabBtnEl.style.display = 'none';
  if (galPrevBtnEl) galPrevBtnEl.style.display = 'none';
  if (galNextBtnEl) galNextBtnEl.style.display = 'none';
  if (galLocateBtnEl) galLocateBtnEl.style.display = 'none';
  for (const u of galBlobUrls.splice(0)) {
    try { URL.revokeObjectURL(u); } catch (e) { /* already dead */ }
  }
}

/** 预取相邻项（i-1, i+1）：图片走 nfViewerSource 账本预热并校验 contentCid（立即
 *  释放临时 objectURL，字节留在账本）；视频走 contentAddressedUrl 预热票据与 cid。 */
function galPrefetch(center) {
  // 媒体统一索引批 P3：游标腿的预取先走（距已知最早可用项 ≤10 条 ⇒ 预取更早页；
  // 相邻项的字节由下方既有腿继续预热）。游标缺省时这里零动作。
  if (galCursor && typeof galCursor.prefetch === 'function') {
    try { galCursor.prefetch(center); } catch (e) { /* cursor must never break paint */ }
  }
  if (!galItems || galItems.length < 2) return;
  for (const idx of [center - 1, center + 1]) {
    if (idx < 0 || idx >= galItems.length) continue;
    const it = galItems[idx];
    if (!it) continue;
    const key = `${idx}:${it.kind}:${it.path || it.src || ''}`;
    if (galPrefetched.has(key)) continue;
    galPrefetched.add(key);
    if (it.kind === 'image') {
      const localPath = it.path || nfPathOf(it.src || '');
      if (localPath) {
        nfViewerSource({ absPath: localPath, objectUrl: null, pane: overlayEl })
          .then(({ url }) => { try { URL.revokeObjectURL(url); } catch (e) { /* noop */ } })
          .catch(() => {});
      } else if (typeof it.src === 'string' && it.src) {
        const pre = new Image();
        pre.src = it.src;
      }
    } else if (it.kind === 'video' && it.path && typeof it.resolver !== 'function') {
      contentAddressedUrl(it.path).catch(() => {});
    }
  }
}

/** 视频/音频装载（画廊态）：优先复用卡片已水合的 `item.previewSrc`（同源稳定 URL，
 *  直接命中浏览器已缓冲数据，零重铸、零重拉）；缺省时走 `contentAddressedUrl`
 *  （不强刷 freshMeta），失败带退避自愈重铸。视频在大图内直接可播。 */
/** @param {any} item @param {HTMLMediaElement} media @param {number} seq */
function loadGalleryAv(item, media, seq) {
  let attempt = 0;
  const fail = () => {
    if (seq !== galSlideSeq) return;
    statusEl.textContent = loadErrorText();
    statusEl.className = 'nf-lightbox-status error';
    statusEl.style.display = '';
  };
  const resolveUrl = async (forceRemint) => {
    if (!forceRemint && item.kind === 'video' && galVideoMode === 'smooth' && galVideoSmoothUrl) {
      return galVideoSmoothUrl;
    }
    if (!forceRemint && typeof item.previewSrc === 'string' && item.previewSrc) {
      return item.previewSrc;
    }
    if (item.path && typeof item.resolver !== 'function') {
      if (forceRemint) {
        const u = await reMint(item.path);
        const sep = u.includes('?') ? '&' : '?';
        return `${u}${sep}v=${Date.now()}`;
      }
      return contentAddressedUrl(item.path);
    }
    return mediaDirectUrl(item);
  };
  const start = (forceRemint) => {
    void resolveUrl(forceRemint).then(url => {
      if (seq !== galSlideSeq) return;
      if (url) {
        media.src = url;
        if (media.readyState >= 2) statusEl.style.display = 'none';
        if (item.kind === 'video') media.play().catch(() => {});
      } else {
        fail();
      }
    }).catch(() => {
      if (seq !== galSlideSeq) return;
      const rejectReason = item.path ? ticketRejects().get(item.path) : undefined;
      if (item.path && !rejectReason && attempt < GAL_HEAL_BACKOFF_MS.length) {
        const delay = GAL_HEAL_BACKOFF_MS[attempt++];
        setTimeout(() => { if (seq === galSlideSeq) start(true); }, delay);
        return;
      }
      fail();
    });
  };
  media.addEventListener('loadeddata', () => {
    if (seq !== galSlideSeq) return;
    statusEl.style.display = 'none';
  });
  media.addEventListener('error', () => {
    if (seq !== galSlideSeq) return;
    // 媒体压缩批 P2 + 按需下载：预览码流失败（含 503 ffmpeg_downloading / ffmpeg_unavailable）
    // ⇒ 静默切回原画质（同一源件），不在 UI 上报错不卡黑屏；原画质 URL 尚未异步补齐时等它到齐。
    if (item.kind === 'video' && galVideoMode === 'smooth') {
      galVideoMode = 'original';
      renderVideoMeta();
      if (galVideoOrigUrl) {
        media.src = galVideoOrigUrl;
        media.play().catch(() => {});
        return;
      }
      if (item.path && typeof item.resolver !== 'function') {
        contentAddressedUrl(item.path).then((u) => {
          if (seq !== galSlideSeq) return;
          if (u) {
            galVideoOrigUrl = u;
            renderVideoMeta();
            media.src = u;
            media.play().catch(() => {});
          } else {
            fail();
          }
        }).catch(() => { if (seq === galSlideSeq) fail(); });
        return;
      }
    }
    const rejectReason = item.path ? ticketRejects().get(item.path) : undefined;
    if (item.path && typeof item.resolver !== 'function' && !rejectReason && attempt < GAL_HEAL_BACKOFF_MS.length) {
      const delay = GAL_HEAL_BACKOFF_MS[attempt++];
      setTimeout(() => { if (seq === galSlideSeq) start(true); }, delay);
      return;
    }
    fail();
  });
  start(false);
}

/** 画廊装载第 i 张：item 取数序与 mediaOpenRoute.mediaDirectUrl 同源（src >
 *  blob > resolver > path），但本地路径走 presentImage 的账本票据腿（C2-20
 *  凭据纪律不降档）；resolver/src 的可显示 URL 直挂（与缩略图同一份 URL）。 */
function galGo(i) {
  if (!galItems || !galItems.length) return;
  galIndex = Math.min(Math.max(0, i), galItems.length - 1);
  if (galCursor && typeof galCursor.setIndex === 'function') galCursor.setIndex(galIndex);
  updateGalChrome();
  const item = /** @type {any} */ (galItems[galIndex]);
  // 收藏真腿接线（2026-12-20）：API 行（/api/media 列表）带后端 path 腿时
  // （normalizeApiItem 存为 favPath）并入收藏目标——显示腿不变（src 仍
  // /api/media/{itemId}），只有收藏身份用本地文件路径；无腿保持置灰 + 原因。
  syncLightboxFav({ path: item.path || item.favPath || nfPathOf(item.src), title: item.name || '' });
  syncLightboxQuote(typeof item.onQuote === 'function' ? item.onQuote : galQuoteHandler);
  // 换图 = 回到初始态（作者令「再次打开同一张时回到初始态」，横向切图同理）：
  // 缩放/平移档与捏合会话一并清零，再绘画一次落下 data-* 读数。
  galGesture = null;
  galPinch = null;
  galDrag = null;
  galZoom = ZOOM_MIN; galPanX = 0; galPanY = 0;
  galTap.reset();
  if (overlayEl) {
    overlayEl.removeAttribute('data-nf-lb-edge');
    overlayEl.removeAttribute('data-nf-lb-dbl-at');
  }
  if (statusEl && statusEl.dataset.nfEdgeHint === '1') {
    delete statusEl.dataset.nfEdgeHint;
    statusEl.style.display = 'none';
  }
  galPaint();
  // 媒体压缩批 P1：换图即清「查看原图」按钮 / 视频大小 chip / 在飞的原图加载。
  resetOriginUi();
  // 上一张收尾：接管的预览元素先原位放回（不摘 src/不 remove）；非接管元素照旧销毁。
  restoreAdoptedMedia();
  if (galMediaEl) { galMediaEl.pause(); galMediaEl.removeAttribute('src'); galMediaEl.remove(); galMediaEl = null; }
  imgEl.style.display = item.kind === 'image' ? '' : 'none';
  const seq = ++galSlideSeq;
  if (item.kind === 'video' || item.kind === 'audio') {
    ++openSeq;
    imgEl.removeAttribute('src'); releaseObjectUrl();
    // 媒体压缩批 P1+P2：底部显示视频大小，并在有 cid 时默认「流畅 720p」预览码流
    // （`?vp=1`）供直接播放，可一键切「原画质 N MB」；无 cid / >64MiB 诚实走原票据流。
    if (item.kind === 'video') {
      galVideoRawSize = Number(item.size) || Number(item.originalSize) || (item.path ? ticketSizeOf(item.path) : 0) || 0;
      galVideoOrigUrl = videoOrigUrlOf(item);
      galVideoSmoothUrl = item.path && typeof item.resolver !== 'function'
        ? videoPreviewUrlOf(item.path, cidOf(item.path))
        : '';
      galVideoMode = galVideoSmoothUrl ? 'smooth' : 'original';
      renderVideoMeta();
      if (item.path && typeof item.resolver !== 'function' && !galVideoOrigUrl) {
        // 原画质 URL 异步补齐（账本/内容寻址单点；流式件回落票据 URL），供画质切换用。
        const oseq = seq;
        contentAddressedUrl(item.path).then((u) => {
          if (u && oseq === galSlideSeq) {
            galVideoOrigUrl = u;
            renderVideoMeta();
          }
        }).catch(() => {});
      }
      if (item.path && typeof item.resolver !== 'function' && !galVideoSmoothUrl) {
        // cid 尚未在票据缓存（极少见）：异步补齐后仅当元素还没开始加载才切预览流。
        const prepSeq = seq;
        videoPreviewUrl(item.path).then((u) => {
          if (!u || prepSeq !== galSlideSeq || !galMediaEl || galMediaEl.tagName !== 'VIDEO') return;
          galVideoSmoothUrl = u;
          if (!galVideoMode || galVideoMode === 'original') {
            if (galMediaEl.readyState === 0 && !(galMediaEl.currentTime > 0)) {
              galVideoMode = 'smooth';
              galMediaEl.src = u;
            }
          }
          renderVideoMeta();
        }).catch(() => {});
      }
    }
    // 同源复用（作者 2026-12-16 10:21）：卡片预览元素已加载/播完同源媒体 ⇒ 直接接管
    // 原元素（缓冲与已下字节随元素走，零重取）；卡片元素自带 hydrateMedia 自愈链。
    if (adoptPreviewMedia(item)) {
      const media = galMediaEl;
      if (item.kind === 'video') {
        if (!galVideoOrigUrl) {
          const s0 = /** @type {HTMLVideoElement} */ (media).currentSrc || media.src || '';
          if (s0) galVideoOrigUrl = s0;
        }
        // 已加载/已播过原字节（同源复用批要求零重取）⇒ 保持原画质；未加载则改挂预览流。
        if (media.readyState >= 2 || media.currentTime > 0) {
          if (galVideoMode === 'smooth') {
            galVideoMode = 'original';
            renderVideoMeta();
          }
        } else if (galVideoMode === 'smooth' && galVideoSmoothUrl) {
          media.src = galVideoSmoothUrl;
        }
      }
      if (media.readyState >= 2) {
        statusEl.style.display = 'none';
      } else {
        statusEl.className = 'nf-lightbox-status loading';
        statusEl.textContent = t('lightbox.loading');
        statusEl.style.display = '';
        const hideLoading = () => {
          if (galMediaEl === media && statusEl.classList.contains('loading')) statusEl.style.display = 'none';
        };
        media.addEventListener('loadeddata', hideLoading, { once: true });
      }
      if (item.kind === 'video' && !media.ended) media.play().catch(() => {});
      galPrefetch(galIndex);
      return;
    }
    if (item.previewReady) {
      statusEl.style.display = 'none';
    } else {
      statusEl.className = 'nf-lightbox-status loading';
      statusEl.textContent = t('lightbox.loading');
      statusEl.style.display = '';
    }
    galMediaEl = document.createElement(item.kind);
    galMediaEl.className = 'nf-lightbox-av';
    galMediaEl.controls = true;
    if (item.kind === 'video') {
      galMediaEl.setAttribute('playsinline', '');
      galMediaEl.autoplay = true;
      const vid = /** @type {HTMLVideoElement} */ (galMediaEl);
      const applyPathPoster = () => {
        if (!item.path) return;
        // 媒体压缩批 P1：服务端持久 poster（`?poster=1`）先到；没有就保持现状面。
        videoPosterUrl(item.path).then((url) => {
          if (url && galMediaEl && galMediaEl.tagName === 'VIDEO') /** @type {HTMLVideoElement} */ (galMediaEl).poster = url;
        }).catch(() => {});
      };
      if (item.poster) vid.poster = item.poster;
      else if (item.posterPath) {
        // 本地 poster 走与媒体同一票腿（盘符路径不得直接当 URL）；无票 ⇒ 回退内容封面腿。
        ticketUrl(item.posterPath).then((url) => {
          if (/[?&]ticket=/.test(url) && galMediaEl && galMediaEl.tagName === 'VIDEO') /** @type {HTMLVideoElement} */ (galMediaEl).poster = url;
          else applyPathPoster();
        }).catch(applyPathPoster);
      } else applyPathPoster();
    }
    overlayEl.appendChild(galMediaEl);
    loadGalleryAv(item, galMediaEl, seq);
    galPrefetch(galIndex);
    return;
  }
  const apply = (src, path) => {
    if (seq !== galSlideSeq) return;
    presentImage(src, item.name || '', path || '', {
      previewSrc: item.previewSrc || '',
      originalSize: Number(item.originalSize) || Number(item.size) || 0,
      previewBytes: Number(item.previewBytes) || 0,
      fetchOriginal: typeof item.fetchOriginal === 'function' ? item.fetchOriginal : null,
      // 台账 #5591：游标/API 项（/api/media/{itemId}）展示的字节**就是**原件——
      // 「查看原图」以 chip（已加载原图）诚实呈现，而不是整钮消失。
      atOriginal: !!item.atOriginal,
    });
    galPrefetch(galIndex);
  };
  const fail = () => {
    if (seq !== galSlideSeq) return;
    statusEl.className = 'nf-lightbox-status error';
    statusEl.textContent = loadErrorText();
  };
  const s = typeof item.src === 'string' ? item.src : '';
  if (s) return apply(s, item.path || nfPathOf(s));
  if (item.blob && typeof item.blob.size === 'number' && item.blob.size > 0) {
    try {
      const u = URL.createObjectURL(item.blob);
      galBlobUrls.push(u);
      return apply(u, '');
    } catch (e) { /* 落下一腿 */ }
  }
  if (item.path) {
    if (typeof item.resolver === 'function') {
      try {
        const u = item.resolver(item.path);
        if (u) return apply(u, '');
      } catch (e) { /* resolver 拒答 ⇒ 落票据腿 */ }
    }
    return apply('', item.path);
  }
  fail();
}

/** 到头边界反馈：记录 data-nf-lb-edge="first|last"，轻弹微移（reduced-motion 零位移），
 *  并在未占用的状态胶囊上给出一行短提示。 */
function galBoundaryFeedback(dir) {
  if (!overlayEl || !galItems) return;
  const edge = dir < 0 ? 'first' : 'last';
  overlayEl.setAttribute('data-nf-lb-edge', edge);
  if (galEdgeTimer) clearTimeout(galEdgeTimer);
  galEdgeTimer = setTimeout(() => {
    galEdgeTimer = 0;
    if (overlayEl && overlayEl.getAttribute('data-nf-lb-edge') === edge) {
      overlayEl.removeAttribute('data-nf-lb-edge');
    }
  }, 900);

  const target = galTarget();
  if (target && !prefersReducedMotion() && galZoom <= ZOOM_MIN * 1.001) {
    const cls = dir < 0 ? 'nf-gal-edge-left' : 'nf-gal-edge-right';
    target.classList.remove('nf-gal-edge-left', 'nf-gal-edge-right');
    void target.offsetWidth;
    target.classList.add(cls);
    if (galEdgeClassTimer) clearTimeout(galEdgeClassTimer);
    galEdgeClassTimer = setTimeout(() => {
      galEdgeClassTimer = 0;
      target.classList.remove('nf-gal-edge-left', 'nf-gal-edge-right');
    }, 260);
  }

  if (statusEl && (statusEl.style.display === 'none' || statusEl.dataset.nfEdgeHint === '1')) {
    const isZh = /^zh/i.test(document.documentElement.lang || navigator.language);
    const msg = dir < 0 ? (isZh ? '已经是第一张' : 'First item') : (isZh ? '已经是最后一张' : 'Last item');
    statusEl.textContent = msg;
    statusEl.className = 'nf-lightbox-status';
    statusEl.dataset.nfEdgeHint = '1';
    statusEl.style.display = '';
    setTimeout(() => {
      if (statusEl && statusEl.dataset.nfEdgeHint === '1' && statusEl.textContent === msg) {
        delete statusEl.dataset.nfEdgeHint;
        statusEl.style.display = 'none';
      }
    }, 1200);
  }
}

/** 滑向切图（dir = +1 下一张 / -1 上一张）：新图从手势对侧带位移进场，与既有
 *  淡入过渡合成（进场档 44px / 200ms，与 .nf-lightbox-img 过渡同手感）；
 *  prefers-reduced-motion 下不挂位移动画。 */
function galSlide(dir) {
  if (!galItems) return;
  const next = galIndex + dir;
  if (next < 0 || next >= galItems.length) {
    // 媒体统一索引批 P3（定稿 §7.2）：滑到已知最早一张且游标报告 hasMore ⇒ 自动加载
    // 更早一页后继续滑；只有 hasMore=false 才给「已经是第一张」边界反馈。hasMore 未知
    // （接口未就绪/失败）不误报到头。
    if (dir < 0 && next < 0 && galCursor) {
      if (galCursor.hasMore === false) { galBoundaryFeedback(dir); return; }
      if (galCursor.hasMore !== true) return;   // 未知：不误报，也不空转
      if (galOlderSlidePending) return;
      galOlderSlidePending = true;
      const seqAtRequest = openSeq;
      Promise.resolve(galCursor.ensureOlder()).then((loaded) => {
        galOlderSlidePending = false;
        if (!galItems || seqAtRequest !== openSeq) return;
        if (loaded && galIndex > 0) { galSlide(-1); return; }
        if (galCursor && galCursor.hasMore === false) galBoundaryFeedback(-1);
      }).catch(() => { galOlderSlidePending = false; });
      return;
    }
    galBoundaryFeedback(dir);
    return;
  }
  if (prefersReducedMotion()) {
    galGo(next);
    return;
  }
  const cls = dir > 0 ? 'nf-gal-in-right' : 'nf-gal-in-left';
  imgEl.classList.add(cls);
  galGo(next);
  if (galMediaEl) galMediaEl.classList.add(cls);
  requestAnimationFrame(() => {
    imgEl.classList.remove('nf-gal-in-right', 'nf-gal-in-left');
    if (galMediaEl) galMediaEl.classList.remove('nf-gal-in-right', 'nf-gal-in-left');
  });
}

/**
 * 打开手机层图片画廊（微信式弹窗面；入口 = mediaOpenRoute.routeMediaClick 的
 * 手机图片腿——桌面不经此路，openLightbox/openDiagramLightbox 面逐字不变）。
 * 进场 = 平滑淡入淡出（既有 loaded 过渡；缩略图缩放起飞不做，申报制）。
 * @param {Array<{kind: string, name?: string, src?: string, path?: string,
 *          resolver?: (p: string) => string, blob?: Blob,
 *          onQuote?: (text: string) => void, previewReady?: (el: Element) => void,
 *          previewSrc?: string, poster?: string}>} items 图组（≥1）
 * @param {number} [index] 起始张序号
 * @param {any} [opts]
 * @returns {boolean} 是否真开（无可装载项 = false，调用方落直开兜底）
 */
export function openImageGallery(items, index, opts) {
  const cursor = opts && opts.cursor ? opts.cursor : null;
  let list = (Array.isArray(items) ? items : []).filter(
    (it) => it && ['image', 'video', 'audio'].includes(it.kind) && (it.src || it.path || it.blob),
  );
  if (cursor && Array.isArray(cursor.items) && cursor.items.length) list = cursor.items.slice();
  if (!list.length) return false;
  ensureDom();
  setMode('img');
  syncViewportPin();
  const wasOn = overlayEl.classList.contains('on');
  if (!wasOn) lastFocus = document.activeElement;
  clearGalleryState();            // 上一组的 objectURL/游标订阅/跟手内联样式先收
  galItems = list;
  galQuoteHandler = (opts && typeof opts.onQuote === 'function') ? opts.onQuote : null;
  galQuoteMessageHandler = (opts && typeof opts.onQuoteMessage === 'function') ? opts.onQuoteMessage : null;
  galLocateHandler = (opts && typeof opts.onLocate === 'function') ? opts.onLocate : null;
  galCursor = cursor;
  if (galCursor) {
    // 游标更新 = 以游标为准重取列表/索引（保持当前项身份）；视觉未变只刷 chrome，
    // 视觉源变化（如 API 项补到了 src）才重绘当前项。
    const paintKey = (it) => (it ? `${it.kind || ''}|${it.src || ''}|${it.path || ''}|${it.previewSrc || ''}` : '');
    galCursorUnsub = galCursor.subscribe(() => {
      if (!galCursor || !galItems || !overlayEl || !overlayEl.classList.contains('on')) return;
      const beforeItem = galItems[galIndex] || null;
      const beforeKey = paintKey(beforeItem);
      galItems = galCursor.items.slice();
      galIndex = Math.min(Math.max(0, galCursor.index), Math.max(0, galItems.length - 1));
      updateGalChrome();
      const after = galItems[galIndex] || null;
      if (after && paintKey(after) !== beforeKey) galGo(galIndex);
    });
  }
  openCount += 1;
  overlayEl.setAttribute('data-nf-open-seq', String(openCount));
  overlayEl.setAttribute('data-nf-lb-gallery', 'on');
  overlayEl.setAttribute('aria-label', t('lightbox.ariaLabel'));
  ensureGalleryChrome();
  galTabBtnEl.style.display = '';
  const startIndex = typeof index === 'number' ? index : (galCursor ? galCursor.index : 0);
  // 返回键/右滑返 = 既有链路；每开幂等补注（singleton 首建早于手机层跨档的时序兜底）。
  galGo(startIndex);
  overlayEl.classList.add('on');
  syncTopbarOverflow();
  if (!wasOn) {
    pushLayer(overlayEl, { name: 'lightbox' });
    document.body.classList.add('nf-lightbox-open');
  }
  overlayEl.focus({ preventScroll: true });
  return true;
}

/** 当前变换目标（图片腿 = imgEl；视频腿 = galMediaEl）。 */
function galTarget() {
  return galMediaEl || imgEl;
}

/** 浮层中心 + 内容 layout 边长。layout 尺寸不受 transform 影响 ⇒ 直接读 offset*，
 *  免得 getBoundingClientRect 把当前缩放算进去（那就是「缩放改变边界、边界改变
 *  缩放」的自锁）。 */
function galFrame() {
  const el = galTarget();
  const r = overlayEl.getBoundingClientRect();
  const vw = r.width || 1, vh = r.height || 1;
  return {
    cx: r.left + vw / 2, cy: r.top + vh / 2, vw, vh,
    w: el ? el.offsetWidth || 0 : 0,
    h: el ? el.offsetHeight || 0 : 0,
  };
}

/** 变换唯一写点：缩放态 ∘ 跟手层。恒等态**清空内联样式** —— 让
 *  .nf-lightbox-img.loaded / .nf-gal-in-{left,right} 的 CSS 过渡档重新接管
 *  （横滑切图的进场档依赖 CSS 类，内联 transform 会把它整块盖住）。 */
function galPaint() {
  if (!overlayEl) return;
  overlayEl.dataset.nfLbZoom = String(galZoom);
  overlayEl.dataset.nfLbPanX = String(Math.round(galPanX));
  overlayEl.dataset.nfLbPanY = String(Math.round(galPanY));
  const el = galTarget();
  if (!el) return;
  const g = galGesture;
  const dx = galPanX + (g ? g.dx : 0);
  const dy = galPanY + (g ? g.dy : 0);
  const s = galZoom * (g ? g.ds : 1);
  el.style.transform = (dx === 0 && dy === 0 && s === 1)
    ? ''
    : `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px) scale(${s.toFixed(4)})`;
  const opacity = g ? g.opacity : 1;
  el.style.opacity = opacity < 1 ? String(Math.max(0, opacity)) : '';
}

/** 按目标档算钳制盒（soft = 橡皮筋；pin = 触屏腿：装得下的轴钉回居中）。 */
function galClampView(s, tx, ty, pin, soft) {
  const f = galFrame();
  const x = axisBounds(f.w * s, f.vw, pin);
  const y = axisBounds(f.h * s, f.vh, pin);
  return {
    tx: soft ? rubber(tx, x.min, x.max) : Math.min(x.max, Math.max(x.min, tx)),
    ty: soft ? rubber(ty, y.min, y.max) : Math.min(y.max, Math.max(y.min, ty)),
    bounds: { x, y },
  };
}

/** 写下一档（硬钳制）并重绘；pin = 触屏腿。 */
function galSetView(s, tx, ty, pin) {
  galZoom = clampZoom(s);
  const c = galClampView(galZoom, tx, ty, pin, false);
  galPanX = c.tx;
  galPanY = c.ty;
  galPaint();
}

/** 连续缩放/平移期间关掉 transform 过渡，停手 180ms 后交还。
 *  为什么必须关：.nf-lightbox-img / .nf-lightbox-av 挂着 200ms 的 transform 过渡（进场
 *  淡入与回弹都靠它）。若滚轮逐格拉档也走这条过渡，每一次滚轮的 200ms 动画都会被下一次
 *  滚轮重新起头 ⇒ 缩放整体滞后于手（实测：一格滚轮 +120ms 才走到 1.198 而非 1.2）。
 *  所以：**跟手期间零过渡**（位移/缩放在事件那一帧就落地），**收束的一拍交还过渡**
 *  （回弹、双击还原仍然是平滑的 200ms）。 */
let galTransitionTimer = 0;
function galHoldTransition() {
  const el = galTarget();
  if (el) el.style.transition = 'none';
  if (galTransitionTimer) clearTimeout(galTransitionTimer);
  galTransitionTimer = setTimeout(() => {
    galTransitionTimer = 0;
    const t = galTarget();
    if (t) t.style.transition = '';
  }, 180);
}

/** 复位到适应档并居中（回弹 / 双击还原 / 换图的共同收束档）。内联 transition 交还
 *  CSS ⇒ 200ms 过渡由既有档位承担（reduced-motion 由 CSS 直切，不另写动画引擎）。 */
function galSnapToFit() {
  if (galTransitionTimer) { clearTimeout(galTransitionTimer); galTransitionTimer = 0; }
  const el = galTarget();
  if (el) el.style.transition = '';
  galZoom = ZOOM_MIN; galPanX = 0; galPanY = 0; galGesture = null;
  galPaint();
}

/**
 * 双击放大 / 还原（图像查看统一手势批 2026-12-15）：未放大（≤1.05×适应档）→
 * 2.5× 以双击点为锚；已放大 → 回适应屏幕居中。动画 = CSS `.nf-lightbox-img` 的
 * 200ms ease transform 过渡（reduced-motion 由 CSS 直接关掉过渡 ⇒ 无动画到位）；
 * 进行中的跟手过渡定时器先收掉并把内联 transition 交还 CSS。
 * 鼠标 dblclick 与触屏 double-tap 共用这一个收束点 ⇒ 所有入口同一套手感与参数。
 * @param {{x:number,y:number}|null} pivot 视口中心相对的双击点（null = 居中）
 */
function galDoubleTap(pivot) {
  const it = galItems ? (galItems[galIndex] || null) : null;
  if (!it || it.kind !== 'image') return;
  const next = doubleTapTarget(galZoom);
  if (galTransitionTimer) { clearTimeout(galTransitionTimer); galTransitionTimer = 0; }
  const el = galTarget();
  if (el) el.style.transition = '';
  if (overlayEl) {
    galDblSeq += 1;
    overlayEl.setAttribute('data-nf-lb-dbl-seq', String(galDblSeq));
    overlayEl.setAttribute('data-nf-lb-dbl-at',
      pivot ? `${Math.round(pivot.x)},${Math.round(pivot.y)}` : 'center');
  }
  galLog({
    type: 'dbltap', next,
    pivot: pivot ? { x: Math.round(pivot.x), y: Math.round(pivot.y) } : null,
  });
  if (next <= ZOOM_MIN) { galSnapToFit(); return; }
  const v = anchorZoom({ s: galZoom, tx: galPanX, ty: galPanY }, next, pivot);
  galSetView(v.s, v.tx, v.ty, false);
}

/** 视频/音频**原生控件带**（元素盒下沿起量）：落在这里的指针与滚轮一律交给元素
 *  自己 —— 作者令「缩放手势不得吞掉播放控件区域的操作」。取值 56px = 浏览器原生
 *  控件条的实际高度档（Chromium / Safari 48–56px）取上界，保证整条控件被让开；
 *  音频无画面 ⇒ 整件都算控件面。 */
const AV_CONTROL_BAND_PX = 56;

/** 指针/滚轮落点是否在媒体自身的原生控件带上。 */
function galOnAvControl(target, x, y) {
  const el = galMediaEl;
  if (!el || !target || !el.contains(/** @type {Node} */ (target))) return false;
  if (el.tagName === 'AUDIO') return true;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  return x >= r.left && x <= r.right && y >= r.bottom - AV_CONTROL_BAND_PX;
}

/** 画廊手势与缩放（ensureDom 装一次；只在画廊态起作用——非画廊的浮层点击/滚轮
 *  语义零变化）。作者令 2026-11-18 逐字：「媒体素材 图片 视频这些 手机端要支持
 *  手势放大缩小 电脑端也要支持鼠标滚轮以及触控板手势」。
 *
 *  ── 既有手势与新缩放手势如何共存（判定表；两态行为可不同）──────────────
 *  适应态（s=1） 单指横滑 = 切上/下一张（组端橡皮筋 ×0.3、不越组）、单指下滑
 *                跟手 + 淡出 = 关闭、其余回弹 —— 判据与改前逐字同值
 *                （阈值搬进 mediaZoom.fitDragOutcome，改前是内联算术）；
 *  放大态（s>1） 单指拖动 = 平移（界外橡皮筋、松手回弹到硬边界）；**已到该轴
 *                边界继续拖过 EDGE_SWITCH_PX(72px) = 切图**（微信同款「边界续滑」，
 *                放大态也保住左右切换）；下滑关闭在放大态**不启用**（放大态的下向
 *                拖动是平移，不是关闭；关闭仍走遮罩点按 / 返回钮 / 返回手势 / Esc）；
 *  双指（任何态） 捏合 = 以两指中点为锚缩放 + 中点位移合成为平移；下越最小档 =
 *                橡皮筋阻尼，松手回弹到适应屏幕（不是关闭，理由见报告）；
 *  视频面        单指手势在适应态不参与切图/关闭（那是画面自己的操作面），只在
 *                放大态平移；起始落在原生控件带的指针一律不被接管。
 *
 *  两条输入腿刻意分开（语义不同）：触屏腿 = pointer 多点管线；鼠标腿 = wheel /
 *  dblclick / 放大态按住拖动。 */
function bindGalleryGestures() {
  const active = () => overlayEl.getAttribute('data-nf-lb-gallery') === 'on'
    && lmode === 'img' && !!galItems;
  /** 组内当前项（可能为 null）。 */
  const current = () => (galItems ? galItems[galIndex] || null : null);
  /** 本项是否参与缩放（音频没有画面，零缩放语义 —— 它的手势与改前一样全让给元素）。 */
  const zoomable = () => {
    const it = current();
    return !!it && (it.kind === 'image' || it.kind === 'video');
  };
  const twoPts = () => [...galPts.values()].slice(0, 2);
  const distOf = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const midOf = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  /** 光标锚点（视口中心相对）；不在媒体面上（合成滚轮 / 遮罩上）⇒ null = 居中缩放。 */
  const pivotOf = (e) => {
    const el = galTarget();
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return null;
    const f = galFrame();
    return { x: e.clientX - f.cx, y: e.clientY - f.cy };
  };

  /* ── 鼠标腿 ①：滚轮 / 触控板（作者令「鼠标滚轮以及触控板手势」）────────
     分类见 mediaZoom.createWheelClassifier：ctrl/meta（触控板捏合或 ctrl+滚轮）、
     行模式、孤立大步 = 缩放；带横向分量或小步连续 = 双指平移。缩放锚点 = **光标
     位置**（「滚到哪放大哪」，不是中心缩放）。 */
  overlayEl.addEventListener('wheel', (e) => {
    if (!active() || !zoomable()) return;
    if (galOnAvControl(e.target, e.clientX, e.clientY)) return;   // 控件带上：交给元素自己
    const now = performance.now();
    const kind = galClassifyWheel(e, now);
    if (kind === 'ignore') return;
    e.preventDefault();
    if (kind === 'zoom') {
      galHoldTransition();
      const next = anchorZoom(
        { s: galZoom, tx: galPanX, ty: galPanY },
        galZoom * wheelZoomFactor(e.deltaY),
        pivotOf(e),
      );
      galSetView(next.s, next.tx, next.ty, false);
      return;
    }
    // 适应态（未放大）：横向滚轮 / 触控板双指横滑 / Shift+滚轮 = 连续切图（不把 1x 图拖偏）
    if (galZoom <= ZOOM_MIN * 1.001) {
      const horiz = e.shiftKey || Math.abs(e.deltaX || 0) > Math.abs(e.deltaY || 0);
      if (!horiz) return;
      const dx = e.shiftKey
        ? (Math.abs(e.deltaX || 0) > Math.abs(e.deltaY || 0) ? (e.deltaX || 0) : (e.deltaY || 0))
        : (e.deltaX || 0);
      if (galWheelQuietTimer) clearTimeout(galWheelQuietTimer);
      galWheelQuietTimer = setTimeout(() => {
        galWheelQuietTimer = 0;
        galWheelAccX = 0;
        galWheelSuppressedUntil = 0;
      }, GAL_WHEEL_QUIET_MS);
      if (now < galWheelSuppressedUntil) return;
      galWheelAccX += dx;
      if (Math.abs(galWheelAccX) >= GAL_WHEEL_STEP_PX) {
        const dir = galWheelAccX > 0 ? 1 : -1;
        galWheelAccX = 0;
        galWheelSuppressedUntil = now + GAL_WHEEL_QUIET_MS;
        galSlide(dir);
      }
      return;
    }
    galHoldTransition();
    const d = wheelPanDelta(e);
    galSetView(galZoom, galPanX + d.dx, galPanY + d.dy, false);
  }, { passive: false });

  /* ── 鼠标腿 ②：左键双击 fit ↔ 2.5×（锚 = 双击点；视频不夺原生双击全屏）──────
     触屏双击由下方 pointer 腿的 tap 判定接管（同一收束点 galDoubleTap）；触屏起手
     或手机层里浏览器合成的 dblclick 一律让路，避免同一次双击被两路各触发一次。 */
  overlayEl.addEventListener('dblclick', (e) => {
    if (!active()) return;
    if (e.button !== 0) return;                       // 只认鼠标左键双击
    if (galPointerType === 'touch') return;            // 触屏合成 dblclick：让给 tap 腿
    if (document.body.classList.contains('mobile-layer')) return; // 手机层单一手势管线
    const it = current();
    if (!it || it.kind !== 'image') return;
    const pivot = pivotOf(e);
    // 目标判定用**命中测试**（该点是否在媒体盒内），不只用 e.target：放大态按住
    // 拖动会 `setPointerCapture`，而指针捕获会把随后的 click/dblclick 重定向到捕获
    // 元素（实测：捕获中 e.target = .nf-lightbox 而 elementFromPoint = img）—— 只认
    // e.target === imgEl 的话，放大之后的双击还原永远收不到（本批实测逮到的真 bug）。
    // pivot 非空 = 点在媒体盒内且不受捕获影响；pivot 为空时仍保留既有的
    // 「合成 dblclick 直落在 img 上」腿（既有桌面 spec 就是这样派的）。
    if (!pivot && e.target !== galTarget()) return;
    galDoubleTap(pivot);
  });
  /* ── 键盘：←/→ 切图（既有面零改动；缩放态下同样生效） ── */
  document.addEventListener('keydown', e => {
    if (!active() || !overlayEl.classList.contains('on') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.target instanceof Element && e.target.closest('video, audio, input, textarea')) return;
    e.preventDefault(); e.stopPropagation(); galSlide(e.key === 'ArrowRight' ? 1 : -1);
  }, true);

  /* ── 指针起手：鼠标腿（放大态按住拖动平移）与触屏腿（捏合 / 单指）分流 ── */
  overlayEl.addEventListener('pointerdown', (e) => {
    if (!active()) return;
    galPointerType = e.pointerType || 'mouse';
    galSwallowClick = false;
    galSuppressBackdrop = false;   // 新手势起手：作废上一轮遗留的收尾闸
    if (e.pointerType === 'mouse' && !document.body.classList.contains('mobile-layer')) {
      // 桌面鼠标腿：只在放大态按住拖动 = 平移（既有行为逐字保留）。视频面同规，
      // 但让开原生控件带。
      if (e.button !== 0 || galZoom <= ZOOM_MIN || !zoomable()) return;
      if (galOnAvControl(e.target, e.clientX, e.clientY)) return;
      if (e.target !== galTarget()) return;
      galTap.cancel();
      galMouseDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, tx: galPanX, ty: galPanY };
      galHoldTransition();
      try { overlayEl.setPointerCapture(e.pointerId); } catch (err) { /* released */ }
      return;
    }
    // 触屏腿。
    if (galOnAvControl(e.target, e.clientX, e.clientY)) return;   // 原生控件带：不接手
    // 控件起手不进拖动（关闭/在标签页打开/返回钮自己处理点击）。
    if (e.target.closest && e.target.closest('button, .nf-lightbox-bar')) return;
    if (galPts.has(e.pointerId)) return;
    galPendingPinch = false;                // 新手势：作废上一轮挂起的收束
    const p = { x: e.clientX, y: e.clientY };
    galPts.set(e.pointerId, p);
    try { overlayEl.setPointerCapture(e.pointerId); } catch (err) { /* 已释放 */ }
    galHoldTransition();                     // 跟手期间零过渡（见 galHoldTransition）
    if (galPts.size === 2) {
      if (!zoomable()) { galPts.delete(e.pointerId); return; }
      galTap.cancel();                       // 双指手势一旦开始就不判双击
      galLog({ type: 'pinch-start', pointerType: galPointerType });
      const [a, b] = twoPts();
      const f = galFrame();
      const mid = midOf(a, b);
      galPinch = {
        baseS: galZoom, baseTx: galPanX, baseTy: galPanY,
        baseMid: { x: mid.x - f.cx, y: mid.y - f.cy },
        baseDist: Math.max(PINCH_MIN_DIST, distOf(a, b)),
      };
      galDrag = null;               // 第二指落下：单指会话让位给捏合
      return;
    }
    if (galPts.size > 1) return;    // 三指以上不定义语义（不吞、不乱动）
    // 单指会话：视频面在适应态不参与切图/关闭（那是画面自己的操作面），
    // 故只在放大态（= 平移）为它开会话。
    const mode = galZoom > ZOOM_MIN * 1.001 ? 'pan' : 'fit';
    galGesture = null;
    if (mode === 'fit') {
      const it = current();
      if (it && it.kind !== 'image' && it.kind !== 'video') return;
    }
    galDrag = {
      id: e.pointerId, x0: p.x, y0: p.y, t0: performance.now(),
      axis: 0, mode, dx: 0, dy: 0, tx0: galPanX, ty0: galPanY, over: 0,
    };
  });
  overlayEl.addEventListener('pointermove', (e) => {
    if (!active()) return;
    const cur = galPts.get(e.pointerId);
    if (cur) { cur.x = e.clientX; cur.y = e.clientY; }

    if (galMouseDrag && e.pointerId === galMouseDrag.id) {
      galHoldTransition();
      galSetView(galZoom,
        galMouseDrag.tx + (e.clientX - galMouseDrag.x),
        galMouseDrag.ty + (e.clientY - galMouseDrag.y), false);
      return;
    }

    if (cur && galPinch && galPts.size >= 2) {
      if (!zoomable()) return;
      galHoldTransition();
      const [a, b] = twoPts();
      const f = galFrame();
      const mid = midOf(a, b);
      const v = pinchView(galPinch, { baseDist: galPinch.baseDist },
        { x: mid.x - f.cx, y: mid.y - f.cy }, distOf(a, b));
      const c = galClampView(v.s, v.tx, v.ty, true, false);
      galZoom = v.s; galPanX = c.tx; galPanY = c.ty;
      galPaint();
      return;
    }

    if (!cur || !galDrag || e.pointerId !== galDrag.id) return;
    const d = galDrag;
    d.dx = e.clientX - d.x0;
    d.dy = e.clientY - d.y0;
    if (!d.axis) {
      if (Math.abs(d.dx) < DRAG_SLOP && Math.abs(d.dy) < DRAG_SLOP) return;
      d.axis = Math.abs(d.dx) > Math.abs(d.dy) ? 'x' : 'y';
      galTap.cancel();                       // 拖动起手后不再是点按：作废双击序列
      galLog({ type: 'drag-axis', axis: d.axis });
    }
    if (d.mode === 'pan') {
      // 放大态：单指平移（触屏腿 pin=true：装得下的轴钉居中；界外橡皮筋）。
      galHoldTransition();
      const wantX = d.tx0 + d.dx, wantY = d.ty0 + d.dy;
      const c = galClampView(galZoom, wantX, wantY, true, true);
      galPanX = c.tx; galPanY = c.ty;
      // 「已到该轴边界继续拖」的量（用**未阻尼**的期望值量：阻尼只是手感，
      // 不该抬高切图门槛）。
      d.over = 0;
      if (d.axis === 'x') {
        if (d.dx < 0 && wantX < c.bounds.x.min) d.over = c.bounds.x.min - wantX;
        else if (d.dx > 0 && wantX > c.bounds.x.max) d.over = wantX - c.bounds.x.max;
      }
      galPaint();
      return;
    }
    // 适应态：既有跟手档（横滑位移 / 下滑位移 + 淡出），与缩放态在绘画层合成。
    if (d.axis === 'x') {
      const atEdge = (galIndex === 0 && d.dx > 0) || (galIndex === galItems.length - 1 && d.dx < 0);
      galGesture = { dx: atEdge ? d.dx * 0.3 : d.dx, dy: 0, ds: 1, opacity: 1 };
    } else {
      const it = current();
      if (it && it.kind === 'video') return;
      const p = Math.min(1, Math.max(0, d.dy / 320));
      galGesture = { dx: 0, dy: d.dy * 0.9, ds: 1 - p * 0.15, opacity: 1 - p * 0.6 };
    }
    galPaint();
  });
  /** 捏合收束：下越最小档（橡皮筋把档位压到 ≤1）/ 取消 ⇒ 回弹到适应屏幕居中；
   *  否则把平移钳回硬边界。缓速回弹由 CSS 200ms 过渡承担。 */
  const finishPinch = () => {
    const el = galTarget();
    if (el) el.style.transition = '';
    if (galZoom <= ZOOM_MIN * 1.01) { galSnapToFit(); return; }
    galSetView(galZoom, galPanX, galPanY, true);
  };

  const end = (e, cancelled) => {
    if (galMouseDrag && e.pointerId === galMouseDrag.id) {
      galMouseDrag = null;
      galSuppressBackdrop = true;    // 平移松手续派的 click 不当作点遮罩
      const el = galTarget();
      if (el) el.style.transition = '';
      return;
    }
    const known = galPts.has(e.pointerId) || (galDrag && e.pointerId === galDrag.id) || !!galPinch;
    if (!known) return;
    galPts.delete(e.pointerId);
    try { overlayEl.releasePointerCapture(e.pointerId); } catch (err) { /* 已释放 */ }

    if (galPinch) {
      if (galPts.size >= 2) return;                 // 还在捏合中
      galPinch = null;
      const rest = [...galPts.entries()][0];
      if (rest && !cancelled) {
        // 双指 → 单指收指：残留触点接管平移（基点重置防跳变；viewers/image.js 同语义）。
        // 两指**同时**离屏时也会走这一腿（后一枚 pointerup 紧跟其后）：所以这里只把
        // 收束权挂起（galPendingPinch），由那一枚的收尾真正执行。
        galDrag = {
          id: rest[0], x0: rest[1].x, y0: rest[1].y, t0: performance.now(),
          axis: 0, mode: 'pan', dx: 0, dy: 0, tx0: galPanX, ty0: galPanY, over: 0,
        };
        galPendingPinch = true;
        return;
      }
      finishPinch();
      return;
    }

    if (!galDrag || e.pointerId !== galDrag.id) { galDrag = null; galPendingPinch = false; return; }
    const d = galDrag;
    galDrag = null;
    if (!d.axis) {
      // 纯点按：click 语义自己走；但若这一枚是捏合收束的挂起腿，收束仍要执行。
      const hadPendingPinch = galPendingPinch;
      if (galPendingPinch) { galPendingPinch = false; finishPinch(); }
      if (!cancelled && !hadPendingPinch) {
        const it = current();
        const pivot = pivotOf(e);            // 落在媒体盒内才是「点图」；落在遮罩上不算
        if (it && it.kind === 'image' && pivot) {
          const verdict = galTap.tap(e.clientX, e.clientY, performance.now());
          galLog({
            type: 'tap', x: Math.round(e.clientX), y: Math.round(e.clientY),
            pointerType: e.pointerType || galPointerType, verdict,
          });
          if (verdict === 'double') galDoubleTap(pivot);
        } else {
          galTap.cancel();                   // 点遮罩/视频/音频：作废双击序列，单击不误判
        }
      } else if (cancelled) {
        galTap.cancel();
      }
      return;
    }
    galPendingPinch = false;
    // 成轴拖动（平移或横滑/下滑）松手会续派一次 click：置一次性闸给它消费，
    // 否则那一枚会被当成「点遮罩」而误关（旧实现是 160ms 时间窗，见旗标声明处）。
    galSuppressBackdrop = true;
    if (!galItems) return;                  // 拖动途中画廊已关：无收尾动作
    const el = galTarget();
    if (el) el.style.transition = '';
    if (d.mode === 'pan') {
      galSwallowClick = true;               // 放大态拖动收尾：吃掉这一次 click
      if (!cancelled && d.over > EDGE_SWITCH_PX) { galSlide(d.dx < 0 ? 1 : -1); return; }
      if (galZoom <= ZOOM_MIN * 1.01) { galSnapToFit(); return; }   // 捏合缩到最小档的收束
      galSetView(galZoom, galPanX, galPanY, true);
      return;
    }
    if (d.mode === 'fit' && current()?.kind === 'video' && d.axis === 'y') {
      galGesture = null;
      galPaint();
      return;
    }
    const outcome = fitDragOutcome({
      dx: d.dx, dy: d.dy, dt: performance.now() - d.t0,
      atFirst: galIndex === 0, atLast: galIndex === galItems.length - 1, cancelled,
    });
    galGesture = null;
    galPaint();                             // 复位内联变换（让位给进场档 / 回弹过渡）
    if (outcome.kind === 'switch') galSlide(outcome.dir);
    else if (outcome.kind === 'close') closeLightbox();
    else if (!cancelled && d.axis === 'x' && Math.abs(d.dx) > 36) {
      if (d.dx > 0 && galIndex === 0) galBoundaryFeedback(-1);
      else if (d.dx < 0 && galIndex === galItems.length - 1) galBoundaryFeedback(1);
    }
  };
  overlayEl.addEventListener('pointerup', (e) => end(e, false));
  overlayEl.addEventListener('pointercancel', (e) => end(e, true));

  // 放大态拖动收尾的合成 click：不切开视频的播放/暂停。（遮罩点按关闭由
  // ensureDom 的 galSuppressBackdrop 一次性闸挡，见那边的点击处理器。）
  overlayEl.addEventListener('click', (e) => {
    if (!galSwallowClick) return;
    galSwallowClick = false;
    if (!galMediaEl || e.target !== galMediaEl) return;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}

/** 桌面 Canvas 单点的懒包装（媒体点击统一批 P16）：lightbox.js 是轻叶子，禁静态
 *  回指 popArtifacts（其静态闭包含 msgQuote/smartCrop 等重组件）——点击时动态
 *  import，与 utils.js:1798 工具卡图片引用件同款先例。 */
function openCanvasLazy(path, name) {
  import('./popArtifacts.js')
    .then((m) => m.openPopArtifact(path, name))
    .catch(() => { /* 打开失败已由模块自身可见面兜底 */ });
}

/** 媒体项的 path 导出（媒体点击统一批 P16）：帧消息显式 path > nf-file URL 内嵌
 *  path > 原始本机路径（md 图片可携带 /abs/path 形态的 src——Canvas readFile
 *  直接可开，比灯箱直挂相对路径更可用）。data:/blob:/http(s) ⇒ ''（pathless）。 */
function mediaPathOf(src, explicitPath) {
  if (typeof explicitPath === 'string' && explicitPath) return explicitPath;
  const s = typeof src === 'string' ? src : '';
  if (!s) return '';
  const viaTicket = nfPathOf(s);
  if (viaTicket) return viaTicket;
  if (s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/api/')) return s;
  return '';
}

export function initLightbox() {
  // 幂等（把「重复绑定」变成结构上不可能）：本函数是全局委托的安装点，重复调用
  // （模块重入、宿主重初始化）不得叠第二份监听——叠了就会一次点击开两次。
  if (initDone) return;
  initDone = true;
  // 1. Delegated click on tagged images. 图像查看统一批（2026-12-15）：本委托在
  //    **捕获阶段** —— Ask 面板在面板根上 stopPropagation（askDialog.js 的 panel
  //    click 监听），冒泡阶段到不了 document；捕获阶段先于它收到，于是 Ask 内图片
  //    （用户气泡附图 / 输入条附图 / AI 正文图）与聊天、Canvas、设置页生图测试缩略、
  //    输入队列附件缩略全部汇入同一个媒体点击单点 routeMediaClick → 统一灯箱。
  //    媒体点击统一批 P16：分流单点（图片/视频/音频一律灯箱画廊；非媒体文档走 Canvas）。
  const routeElGroup = (imgs, img) => {
    const gi = Math.max(0, imgs.indexOf(img));
    const row = /** @type {any} */ (img.closest('.row'));
    const fmWrap = !row ? /** @type {any} */ (img.closest('[data-message-id]')) : null;
    const canQuoteRow = !!(row && (row.__nfQuoteDesc || (row.dataset && row.dataset.msgId)));
    const canQuoteFm = !!(fmWrap && typeof fmWrap.__nfFmQuote === 'function');
    const quoteImgRow = canQuoteRow
      ? () => import('./msgQuote.js').then(({ quoteRow }) => quoteRow(row))
      : (canQuoteFm ? (it) => fmWrap.__nfFmQuote(it) : null);
    const group = imgs.map((im) => {
      const s = im.currentSrc || im.src;
      const p = mediaPathOf(s, (im.dataset && im.dataset.nfMdPath) || '');
      return {
        kind: 'image',
        name: im.alt || p.split('/').pop() || '',
        src: s,
        path: p,
        ...(quoteImgRow ? { onQuote: quoteImgRow } : {}),
      };
    });
    const first = group[gi] || {
      kind: 'image', name: img.alt || '', src: img.currentSrc || img.src, path: '',
      ...(quoteImgRow ? { onQuote: quoteImgRow } : {}),
    };
    routeMediaClick(
      first,
      openCanvasLazy,
      () => openLightbox(img.currentSrc || img.src, img.alt, { path: first.path || '', onQuote: quoteImgRow }),
      group,
      gi,
      img
    );
  };
  document.addEventListener('click', (e) => {
    const target = /** @type {Element} */ (e.target);
    if (!(target instanceof Element)) return;
    const img = /** @type {HTMLImageElement|null} */ (target.closest(
      'img.nf-zoom-img, img.ask-msg-img, img.ask-media-thumb, img.cfg-test-thumb, img.queue-item-att-thumb'
    ));
    if (!img) return;
    e.preventDefault();
    if (img.classList.contains('nf-zoom-img')) {
      // 画廊图组：同一消息气泡内的全部 .nf-zoom-img 为一组（微信式多图消息可左右滑）；
      // 无气泡宿主（Canvas 文档等） = 单图。Canvas 文档腿的图在 hydration 后常为
      // blob: src——真实本机路径在 data-nf-md-path（markdown viewer 改写腿写入），优先取它。
      const host = img.closest('.bubble, .fm-msg-bubble');
      const imgs = host
        ? Array.from(host.querySelectorAll(/** @type {'img'} */ ('img.nf-zoom-img')))
        : [img];
      routeElGroup(imgs, img);
      return;
    }
    if (img.classList.contains('ask-msg-img')) {
      const wrap = img.closest('.ask-msg-imgs');
      const imgs = wrap
        ? Array.from(wrap.querySelectorAll(/** @type {'img'} */ ('img.ask-msg-img')))
        : [img];
      routeElGroup(imgs, img);
      return;
    }
    if (img.classList.contains('ask-media-thumb')) {
      const chip = img.closest('.ask-media-chip');
      const strip = chip ? chip.parentElement : null;
      const imgs = strip
        ? Array.from(strip.querySelectorAll(/** @type {'img'} */ ('img.ask-media-thumb')))
        : [img];
      routeElGroup(imgs, img);
      return;
    }
    // 设置页生图测试缩略（.cfg-test-thumb）/ 输入队列附件缩略（.queue-item-att-thumb）。
    routeElGroup([img], img);
  }, true);

  // 1b. 框图（mermaid / 内联 SVG 围栏）→ 看大图。**一处接线覆盖气泡与 Canvas
  //     文档两面**：两面走同一条围栏渲染（js/fenceKit.js），DOM 形态一致，所以
  //     这里不需要按面分支。三条防误触闸（作者令「避免链接节点、图内交互与拖动
  //     误触打开」）：
  //       ① 命中链接/表单类节点 ⇒ 交给它们自己（图内链接、按钮不打开浮层）；
  //       ② 起手到落点移动超过 DRAG_SLOP ⇒ 是拖动/平移，不是点击；
  //       ③ 有文本选区 ⇒ 用户在选字，不是点击。
  document.addEventListener('pointerdown', (e) => {
    // 选区状态必须在 mousedown 的默认动作（清选区）之前读 —— 落到 click 上再读，
    // 用户在图上选完字的那一次点击永远读到「空选区」，闸就形同虚设（实测踩过）。
    const sel = window.getSelection && window.getSelection();
    const hadSelection = !!sel && !sel.isCollapsed && String(sel).length > 0;
    pendingFigClick = { x: e.clientX, y: e.clientY, moved: 0, hadSelection };
    stageDragMoved = 0;
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!pendingFigClick) return;
    pendingFigClick.moved = Math.hypot(e.clientX - pendingFigClick.x, e.clientY - pendingFigClick.y);
  }, true);
  document.addEventListener('pointerup', (e) => {
    if (!pendingFigClick) return;
    pendingFigClick.moved = Math.hypot(e.clientX - pendingFigClick.x, e.clientY - pendingFigClick.y);
  }, true);
  document.addEventListener('click', (e) => {
    const target = /** @type {Element} */ (e.target);
    // 角标钮：真按钮，键盘 Enter/Space 与点击都走这里（无障碍唯一入口）。
    const btn = target.closest('.nf-figure-open');
    if (btn) {
      const block = btn.closest('.nf-mermaid, .nf-svg');
      const svg = block ? block.querySelector('.nf-mermaid-body svg, .nf-svg-body svg') : null;
      if (svg) { e.preventDefault(); openCanvasMermaidOrDiagram(svg); }
      return;
    }
    const svg = target.closest('.nf-mermaid-body svg, .nf-svg-body svg');
    if (!svg) return;
    // ① 图内链接/交互节点自己处理。
    if (target.closest('a, button, input, textarea, select')) return;
    // ② 拖动/滑动起手 ⇒ 不打开。
    const move = pendingFigClick ? pendingFigClick.moved : 0;
    if (move > DRAG_SLOP) return;
    // ③ 起手时正在选字 ⇒ 用户在选，不是点击。
    if (pendingFigClick && pendingFigClick.hadSelection) return;
    e.preventDefault();
    openCanvasMermaidOrDiagram(svg);
  });

  // 2. Image clicks forwarded from the frames this app renders: the Canvas HTML
  //    viewer and (card-image-zoom batch, 2026-09-28) the chat Card.
  //    媒体点击统一批 P16：同一分流单点——手机 = 系统直开；桌面带 path = Canvas；
  //    桌面 pathless（data:/远程）= 灯箱。
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || !d._nfImagePreview || typeof d._nfImagePreview.src !== 'string') return;
    // srcdoc iframes report an opaque origin ('null'/'') even with
    // allow-same-origin, so a strict e.origin check would silently drop them.
    // Validate the SENDER instead: it must be a live frame this app renders —
    // Canvas HTML viewer or Card iframe. Returning early keeps a foreign window
    // (any window that guessed the message shape) from opening the viewer, for
    // same-origin senders and opaque ones alike.
    if (!isAppFrameSource(/** @type {Window|null} */ (e.source))) return;
    // Path gate: a path-bearing payload must name a reference that sender
    // frame actually renders — never an arbitrary path passed in from outside.
    if (!senderRendersPath(/** @type {Window} */ (e.source))(d._nfImagePreview)) return;
    const payload = d._nfImagePreview;
    routeMediaClick(
      { kind: 'image', name: payload.alt || '', src: payload.src, path: payload.path },
      openCanvasLazy,
      () => openLightbox(payload.src, payload.alt, payload.path)
    );
  });

  // 3. ESC closes — capture phase so canvas/sidebar ESC handlers don't
  //    also fire while the lightbox is open.
  //    台账 #5591：「更多」菜单开着时 ESC 只收菜单（第一段语义），再按才关查看器。
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !overlayEl || !overlayEl.classList.contains('on')) return;
    e.preventDefault();
    e.stopPropagation();
    if (galMenuOpen) { toggleGalleryMenu(false); return; }
    closeLightbox();
  }, true);

  // 4. 图形模式的键盘缩放/平移（ESC 已在上方统一处理）。
  document.addEventListener('keydown', onFigureKey);
}
