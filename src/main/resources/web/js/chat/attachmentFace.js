// chat/attachmentFace.js — 附件面单源组件（无后端依赖的纯 DOM 叶子模块）。
//
// 社交同标准批（2026-11-30，作者令「附件……跟主会话使用一个标准 最好是复用」）：
// 从 js/chat.js 原地上收为本模块 —— 附件 chip 的唯一渲染实现，消费方：
//   · 主会话输入条附件条（chat.js renderAttachmentPreviewInner）；
//   · AskUser 卡附件区（chat.js renderAskAttachments 一族）；
//   · 消息窗（好友/群/设备三面）composer 的预发送附件条（js/messages/fmComposer.js）。
// 机械判据 = 「多处附件渲染共用同一组件（grep 无第二份实现）」的本体；搬动为
// move-only（语句同序、类名同字面），行为零变化。
//
// 依赖全部是既有单点（无 messages.js / chat.js 回指，无环）：
//   i18n（文案）/ utils（escapeHtml）/ fileViewers（类型判据）/
//   popArtifacts（图标族 + 缩略字节账本）/ reference（✕ 字形单源）。

import { t } from '../i18n.js';
import { escapeHtml } from '../utils.js';
import { itemTypeForFileName } from '../fileViewers.js';
import { fileIconStyle, extOf, hydrateMedia, clearMediaFailure, openMediaItemClick } from '../popArtifacts.js';
import { CLOSE_X_SVG } from '../reference.js';
import { setHtmlTree } from '../dom.js';

/** ✕ 删除圆盘（`.att-remove`）：附件条与引用 chip 同一枚角标（input.css 单块）。
 *  图形 = 几何对称 SVG ✕（修正②，作者 2026-09-19 04:22）—— 形心 == 圆盘中心。
 *  点击行为由调用方注入（各面的移除语义不同，本组件只造面）。
 *  @param {(e?: Event) => void} onRemove
 *  @param {string} [label] 可访问名（缺省 = common.remove）
 */
export function attachmentRemoveButton(onRemove, label) {
  const rm = document.createElement('button');
  rm.type = 'button';
  rm.className = 'att-remove';
  setHtmlTree(rm, CLOSE_X_SVG);
  const text = label || t('common.remove');
  rm.setAttribute('aria-label', text);
  rm.title = text;
  rm.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onRemove?.(e);
  });
  return rm;
}

/** ── 附件面单源组件（ui-unification-20261103-askuser-attach）──────────────
 *  输入框附件条（renderAttachmentPreviewInner）与 AskUser 卡附件区
 *  （renderAskAttachments）**同一函数**产出附件面 —— 机械断言 a)「两处附件渲染
 *  共用同一组件/函数（grep 无第二份实现）」的本体：
 *   · 图片档 ⇒ `.att-thumb` 真缩略帧（同一 28px 几何档，桌面/手机层各自由 CSS
 *     接管尺寸）。字节源两档同构：`src` = data:/blob: 直显（输入框即时选中的
 *     本地 File；消息窗预发送条 = URL.createObjectURL）；`path` = 绝对路径（卡区）
 *     ⇒ 同一 `hydrateMedia` 账本腿取字节 —— 与灯箱共用一份字节，预览后再点开
 *     零重复抓取。
 *   · 其余/图无源 ⇒ `.att-file` chip（glyph + 色族块 `.fc-icon` + 文件名；图标
 *     语言 = fileIcon.js 色族单源）。
 *  attachment-thumb-unify 批（作者令 2026-11-05 12:57：「附件这里添加的图片文件等
 *  应该用我们输入框同款的小图标/缩略图」）：卡区媒体档改走本函数的图片档（此前
 *  走卡语言 220px 媒体卡 —— 竖图被放大成 220×476 的大卡，见批文档前后对照）。
 *  可点面（role/tabIndex/Enter·Space）与 ✕ 角标**两档同法**挂根元素 ⇒ 图片档与
 *  文件档的交互语义同源，不各写一套。
 *  composer-quote-attachment-unify 批（作者令 2026-12-12）—— 输入框内的附件只有
 *  **纯缩略图 / 文件类型图标**两态，文件名不上屏（只在 title / aria-label 里作
 *  hover 与读屏提示）：`opts.iconOnly` 开关由输入框族（主会话附件条 / 消息窗三面
 *  composer 预发送条 / 引用携带附件组）显式打开；AskUser 卡仍走带名 chip（缺省
 *  `iconOnly:false`），本轮不动卡区语义。
 *  @param {{name:string, src?:string, mime?:string, path?:string, fill?:(img:HTMLImageElement, onFail:()=>void)=>void}} att
 *    fill = **dry 字节腿**（无同步 URL 的鉴权 id 路由：好友/群附件的取字节只走应用内
 *    鉴权路由，前端拼不出可直读的 URL）——面先出，调用方随后填 `img.src`；失败交回
 *    本组件既有的失败态（虚线盒 + 重试钮），故传 `onFail` 让调用方落同一终态。
 *  @param {{rm?:HTMLElement, onClick?:EventListener, className?:string, ariaLabel?:string,
 *           iconOnly?:boolean}} [opts]
 *  @returns {HTMLElement}
 */
export const ATT_RING_CIRCUMFERENCE = 2 * Math.PI * 13;

/** 视频扩展名兜底（itemTypeForFileName 注册表未就绪/未认领时的判据；不新增扩展名真源：
 *  注册表声明优先，本表只接常见视频档）。 */
const ATT_VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|ogv|mkv|avi)$/i;
/** 拖拽/横滑判定阈值（与 lightbox 框图打开的防误触闸同档口径）：起手到落点位移
 *  超过该值即视为拖动/滑动，不触发打开。 */
const ATT_DRAG_SLOP_PX = 10;
const ATT_FACE_CONTROL_SEL = '.att-remove, .att-thumb-retry, .att-retry-btn, .att-progress-ring';

/**
 * 带进度的上传环（单源：主会话附件条与 AskUser 卡片附件共用同一 DOM/类名）。
 * @param {number} pct
 * @param {{finalizing?: boolean, finalizingLabel?: string}} [opts]
 * @returns {HTMLElement}
 */
export function attachmentProgressRing(pct, opts) {
  const o = opts || {};
  const finalizing = !!o.finalizing;
  const shown = finalizing ? 99 : Math.min(99, Math.max(0, Math.round(pct || 0)));
  const ring = document.createElement('span');
  ring.className = 'att-progress-ring';
  ring.setAttribute('role', 'progressbar');
  ring.setAttribute('aria-valuemin', '0');
  ring.setAttribute('aria-valuemax', '100');
  ring.setAttribute('aria-valuenow', String(shown));
  ring.dataset.uploadPhase = finalizing ? 'finalizing' : 'uploading';
  if (finalizing) ring.classList.add('att-finalizing');

  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('class', 'att-progress-svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');

  const track = document.createElementNS(svgNs, 'circle');
  track.setAttribute('class', 'att-progress-track');
  track.setAttribute('cx', '16');
  track.setAttribute('cy', '16');
  track.setAttribute('r', '13');

  const arc = document.createElementNS(svgNs, 'circle');
  arc.setAttribute('class', 'att-progress-arc');
  arc.setAttribute('cx', '16');
  arc.setAttribute('cy', '16');
  arc.setAttribute('r', '13');
  arc.style.strokeDasharray = `${ATT_RING_CIRCUMFERENCE.toFixed(2)}`;
  arc.style.strokeDashoffset = `${(ATT_RING_CIRCUMFERENCE * (1 - shown / 100)).toFixed(2)}`;

  svg.append(track, arc);

  const pctEl = document.createElement('span');
  pctEl.className = 'att-progress-pct';
  pctEl.textContent = finalizing ? (o.finalizingLabel || '') : `${shown}%`;

  ring.append(svg, pctEl);
  return ring;
}

/**
 * 原地更新上传环（不重建 DOM，保留焦点与节点身份）。
 * @param {Element|null} ring
 * @param {number} pct
 * @param {{finalizing?: boolean, finalizingLabel?: string}} [opts]
 */
export function updateAttachmentProgressRing(ring, pct, opts) {
  const el = ring instanceof HTMLElement ? ring : null;
  if (!el) return;
  const o = opts || {};
  const finalizing = !!o.finalizing;
  const shown = finalizing ? 99 : Math.min(99, Math.max(0, Math.round(pct || 0)));
  el.setAttribute('aria-valuenow', String(shown));
  el.dataset.uploadPhase = finalizing ? 'finalizing' : 'uploading';
  el.classList.toggle('att-finalizing', finalizing);
  const arc = /** @type {SVGElement|null} */ (el.querySelector('.att-progress-arc'));
  if (arc) arc.style.strokeDashoffset = `${(ATT_RING_CIRCUMFERENCE * (1 - shown / 100)).toFixed(2)}`;
  const pctEl = el.querySelector('.att-progress-pct');
  if (pctEl) pctEl.textContent = finalizing ? (o.finalizingLabel || '') : `${shown}%`;
}

export function renderAttachmentFace(att, opts) {
  const o = opts || {};
  const nameText = String(att.name || '');
  const src = String(att.src || '');
  const pathText = String(att.path || '');
  const mimeText = String(att.mime || '');
  const dryFill = typeof att.fill === 'function' ? att.fill : null;
  const isImage = /^image\//.test(mimeText) || itemTypeForFileName(nameText) === 'image';
  const isVideo = !isImage && (
    /^video\//.test(mimeText) || itemTypeForFileName(nameText) === 'video' || ATT_VIDEO_EXT_RE.test(nameText)
  );
  const mediaKind = isImage ? 'image' : (isVideo ? 'video' : '');
  const withClass = (cls) => cls + (o.className ? ' ' + o.className : '');
  let root;
  if (isImage && (src || pathText || dryFill)) {
    root = document.createElement('div');
    root.className = withClass('att-thumb-wrap');
    // 纯缩略图档（输入框族）：面上没有文件名，名字退到 title（hover）——
    // 图片档的读屏名由 img.alt 承担（同一名字，零静默丢失）。
    if (o.iconOnly) root.title = nameText;
    const img = document.createElement('img');
    img.className = 'att-thumb';
    img.alt = nameText;
    img.draggable = false;
    // 媒体压缩批 P0（修 G3）：28px 附件格按盒子取缩略宽（96px = clamp(28*2,96,1600)）。
    img.dataset.nfThumbW = '96';
    const thumbRoot = root;
    // A thumbnail that cannot be shown stays in the strip as a failed item; its retry control loads this
    // one thumbnail again and touches nothing else.
    const showThumbFailed = () => {
      if (thumbRoot.classList.contains('is-failed')) return;
      thumbRoot.classList.add('is-failed');
      img.style.display = 'none';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'att-thumb-retry';
      retry.title = t('messages.retry');
      retry.setAttribute('aria-label', t('messages.retry') + (nameText ? ' ' + nameText : ''));
      const svgNs = 'http://www.w3.org/2000/svg';
      const icon = document.createElementNS(svgNs, 'svg');
      for (const [name, value] of Object.entries({
        viewBox: '0 0 24 24', width: '14', height: '14', fill: 'none', stroke: 'currentColor',
        'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
      })) icon.setAttribute(name, value);
      for (const d of ['M21 12a9 9 0 1 1-3-6.7', 'M21 3v6h-6']) {
        const path = document.createElementNS(svgNs, 'path');
        path.setAttribute('d', d);
        icon.appendChild(path);
      }
      retry.appendChild(icon);
      retry.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        retry.remove();
        thumbRoot.classList.remove('is-failed');
        img.style.display = '';
        if (src) {
          img.removeAttribute('src');
          img.src = src;
        } else if (pathText) {
          clearMediaFailure(img);
          hydrateMedia(img, { path: pathText }, showThumbFailed);
        } else {
          clearMediaFailure(img);
          dryFill(img, showThumbFailed);
        }
      });
      thumbRoot.appendChild(retry);
    };
    if (src) {
      img.src = src;
      img.onerror = showThumbFailed;
    } else if (pathText) {
      // Ticket / ledger leg (popArtifacts.hydrateMedia); its terminal failure lands in the same failed item.
      hydrateMedia(img, { path: pathText }, showThumbFailed);
    } else {
      // Dry leg: the caller owns the bytes (authenticated id route) and reports failure back
      // through the same failed item, so a failed quoted thumbnail stays retryable in place.
      dryFill(img, showThumbFailed);
    }
    root.appendChild(img);
  } else {
    root = document.createElement('div');
    const iconSpec = fileIconStyle(extOf(nameText));
    const iconHtml = '<span class="att-file-icon fc-icon ' + iconSpec.cls + '" aria-hidden="true">'
      + escapeHtml(iconSpec.label) + '</span>';
    // 纯类型图标档（输入框族：主会话附件条 / 消息窗 composer 附件条 / 引用携带附件组）：
    // 面上只有色族扩展名块（fileIconStyle 单源），**无文件名** —— 名称只进 title 与
    // aria-label（hover/读屏仍可读全名，禁静默丢信息）。
    if (o.iconOnly) {
      root.className = withClass('att-file is-icon');
      root.title = nameText;
      setHtmlTree(root, iconHtml);
      root.setAttribute('aria-label', nameText);
      return finishFace(root, mediaKind);
    }
    root.className = withClass('att-file');
    root.title = nameText;
    setHtmlTree(root, '<svg class="att-file-glyph" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>'
      + iconHtml
      + '<span class="att-file-name">' + escapeHtml(nameText) + '</span>');
  }
  return finishFace(root, mediaKind);

  /** 单源默认打开：一个图片/视频附件面被点击（或键盘 Enter/Space）时，走与正常图片、
   *  视频消息消息卡**同一条**打开链路（popArtifacts.openMediaItemClick →
   *  mediaOpenRoute.routeMediaClick → lightbox.openImageGallery 统一画廊；图片
   *  可视/视频播放共用一个查看器，不新造第二套）。调用方显式 `opts.onClick` 优先；
   *  `opts.activate === false` 关闭默认激活（外层已有交互控件的宿主，如答复附件
   *  的预览钮）。 */
  function defaultActivate(el, kind) {
    if (!kind || el.classList.contains('is-failed')) return;
    // 面被嵌在既有交互控件（button / role=button / 链接）里 ⇒ 动作归外层控件，
    // 避免嵌套交互语义与双开（如 AskUser 答复芯片的预览钮）。
    const hostControl = el.parentElement && el.parentElement.closest('button, [role="button"], a[href]');
    if (hostControl) return;
    const liveImg = el.querySelector('img.att-thumb');
    const liveSrc = liveImg && !el.classList.contains('is-failed') ? (liveImg.currentSrc || liveImg.src || '') : '';
    const blob = att.blob && typeof att.blob.size === 'number' && att.blob.size > 0 ? att.blob : null;
    const itemSrc = src || liveSrc || '';
    if (!itemSrc && !pathText && !blob) return;
    const item = {
      kind,
      name: nameText,
      src: itemSrc,
      path: pathText,
      ...(mimeText ? { mime: mimeText } : {}),
      ...(blob ? { blob } : {}),
    };
    openMediaItemClick(item, undefined, el);
  }

  /** 可点面（role/tabIndex/Enter·Space）与 ✕ 角标：两档同法挂根元素。 */
  function finishFace(el, kind) {
    const explicitClick = o.onClick;
    const wantDefault = !explicitClick && o.activate !== false && !!kind && !!(
      src || pathText || att.blob || (kind === 'image' && dryFill)
    );
    if (explicitClick || wantDefault) {
      el.classList.add('is-clickable');
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      if (o.ariaLabel) el.setAttribute('aria-label', o.ariaLabel);
      else if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', nameText);
      if (explicitClick) {
        const clickHandler = /** @type {EventListener} */ (/** @type {any} */ (explicitClick));
        el.addEventListener('click', clickHandler);
        el.addEventListener('keydown', (e) => {
          if (e.target !== el) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); explicitClick(e); }
        });
      } else {
        // 拖拽 / 横滑 / 滑动返回防误触：起手到落点位移超阈值不打开；✕/重试/进度控件
        // 的点击不触发打开（删除按钮自身亦 stopPropagation，双闸）。
        let down = null;
        const isControl = (target) => target instanceof Element && !!target.closest(ATT_FACE_CONTROL_SEL);
        el.addEventListener('pointerdown', (e) => {
          down = isControl(e.target) ? null : { x: e.clientX, y: e.clientY };
        });
        el.addEventListener('pointercancel', () => { down = null; });
        el.addEventListener('click', (e) => {
          if (isControl(e.target)) return;
          let moved = 0;
          if (down) {
            moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
            down = null;
          }
          if (moved > ATT_DRAG_SLOP_PX) return;
          defaultActivate(el, kind);
        });
        el.addEventListener('keydown', (e) => {
          if (e.target !== el) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            defaultActivate(el, kind);
          }
        });
      }
    }
    if (o.rm) el.appendChild(o.rm);
    return el;
  }
}
