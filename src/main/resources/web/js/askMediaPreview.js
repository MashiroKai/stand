// askMediaPreview.js — AskUser 选项「媒体预览」的数据形态 + 渲染单点
// （askuser-media 批 2026-11-18；作者令 17:52 逐字「要能填充图片和视频 并且支持
// 多张叠卡显示 … 这个也可以给待办应用上」）。
//
// ── 为什么单独一个模块（而不是塞回 chat.js）────────────────────────────────
//  ① **可复用是硬要求**：作者要「这个也可以给待办应用上」⇒ 形态与渲染入口必须
//     离开 `showOptions` 的闭包，才能被第二个宿主（待办决策卡 / 其它面板）import。
//     复用入口 = 本模块导出的 [[buildAskMediaGroup]] + [[askPreviewMediaItems]]
//     （见文件末「复用入口」段）。
//  ② **叠卡不新造**：媒体组（≥2 件）直接喂消息面既有组件 `buildMediaStack`
//     （popArtifacts.js，几何/扇形/拖划/横滑/展开列/键盘全在那一份；
//     形在 design-system.css ⑨ `.ds-media-stack` 族）。本模块**零第二套叠卡**。
//
// ── 数据形态（本批对外契约）──────────────────────────────────────────────
//   pv = { type, colors?, src?, poster?, items? }
//     type='swatch' + colors[1..5]                     → 色带（既有形态，**未动**）
//     type='image'  + src                              → 单图小缩略 56×40（既有形态；本地路径
//                                                         走 hydrateMedia 票腿 + 失败可见 #5236 A）
//     type='video'  + src [+ poster]                   → 单段视频大面（静帧 + 点击播放）
//     type='media'  + items[{kind,src,poster?,name?,path?}] → 媒体组（1 件 = 单件大面；
//                                                             ≥2 件 = 叠卡组）
//
//   `src` / `poster` 两种来源都支持：
//     · 本地路径（Windows 盘符 `D:/…`/`D:\…`、UNC `\\server\share`、`/abs/x.png`、
//       `~/x.png`）**先于** URL scheme 判定（`D:` 是盘符不是协议）⇒ 折进 `path` /
//       `posterPath`，走消息面既有票腿（`hydrateMedia` 的 `/api/nf-file` 链）
//       ——字节永不进模型上下文；
//     · 其余带 scheme 的真 URL（`https://…` / `data:…` / `blob:…`）→ 元素 `src` /
//       `poster` 直取。
//     判据单点 = 本文件的 [[normalizeAskMedia]] + `popArtifacts.isLocalMediaPath`。
//
// ── 视频交互形态（本批选定，附理由）────────────────────────────────────
//   **静帧 + 可播放**（不是自动静音循环）：
//     · 静帧 = `poster`（给了就用）/ 消息面既有「内容封面」抓帧（videoCover.js，
//       含跨域与解码失败的静默降级）/ 兜底黑底 + 播放键；
//     · 播放 = 点击 `.play-ring` 或原生控件（媒体组件既有行为，非本模块新造）。
//   为什么不自动静音循环：决策卡里同时可能有多段视频，自动播放会**互相争抢**
//   并盖住「哪个选项更适合」的判读；静帧在视觉上与图片面同族（一眼可比），
//   要点开才动 —— 与消息面视频件的既有语义**逐字一致**（同源优先）。
//
// 媒体区独立于选项选择：媒体操作打开共享画廊或操作叠卡，不触发选项。

import {
  buildMediaStack, buildMediaFlat, openMediaLightbox, isLocalMediaPath,
  hydrateMedia, clearMediaFailure, noteMediaFailure,
} from './popArtifacts.js';
import { t } from './i18n.js';

/** 带 scheme 的串 = URL（`https:` / `data:` / `blob:` …）；但本地路径判定必须先
 *  行（`D:` 是 Windows 盘符，不是协议 `d:`）—— 见 [[normalizeAskMedia]]。 */
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** True URL (non-local-path with a scheme) that the element may take directly. */
/** @param {string} s @returns {boolean} */
function isDirectUrl(s) {
  return !!s && !isLocalMediaPath(s) && URL_SCHEME.test(s);
}

/**
 * 预览形态分类（chat.js 据此决定「旧小缩略」还是「新媒体面」）：
 *   `'swatch'` | `'thumb'`（旧单图 56×40）| `'media'`（视频 / 媒体组）| `null`（无预览）。
 */
export function askPreviewKind(pv) {
  if (!pv || typeof pv !== 'object') return null;
  const type = String(pv.type || '').toLowerCase();
  if (type === 'swatch') {
    const colors = Array.isArray(pv.colors) ? pv.colors.filter((c) => typeof c === 'string' && c.trim()) : [];
    return colors.length ? 'swatch' : null; // 空色板 ⇒ 无预览（既有 E3 语义）
  }
  if (type === 'image') {
    return typeof pv.src === 'string' && pv.src.trim() ? 'thumb' : null; // 旧小缩略，形态零改
  }
  if (type === 'video' || type === 'media') {
    return askPreviewMediaItems(pv).length ? 'media' : null;
  }
  return null;
}

/**
 * 一件媒体件的**规范化形态**（对外契约；待办等宿主按同一形状造数据即可复用）。
 * @param {any} m
 * @param {string} [fallbackKind]
 * @returns {{kind:'image'|'video', src:string, path:string, poster:string, posterPath:string, name:string}|null}
 */
export function normalizeAskMedia(m, fallbackKind) {
  if (!m || typeof m !== 'object') return null;
  const kind = String(m.kind || m.type || fallbackKind || 'image').toLowerCase();
  if (kind !== 'image' && kind !== 'video') return null;
  const src = typeof m.src === 'string' && m.src.trim() ? m.src.trim() : '';
  const path = typeof m.path === 'string' && m.path.trim() ? m.path.trim() : '';
  // 本地路径先于 scheme 判定（`D:/…` 的 `D:` 是盘符，不是 URL scheme `d:`）。
  const srcIsUrl = isDirectUrl(src);
  if (!src && !path) return null;
  const posterRaw = typeof m.poster === 'string' && m.poster.trim() ? m.poster.trim() : '';
  const posterIsUrl = isDirectUrl(posterRaw);
  return {
    kind,
    src: srcIsUrl ? src : '',
    // 本地路径（盘符 / UNC / POSIX 绝对 / ~/）⇒ 折进 path 走票腿；显式 path 优先。
    path: path || (srcIsUrl ? '' : src),
    poster: posterIsUrl ? posterRaw : '',
    // 本地 poster 与媒体同一票腿（poster 同理，不再把盘符路径直接塞给 video.poster）。
    posterPath: posterRaw && !posterIsUrl ? posterRaw : '',
    name: typeof m.name === 'string' ? m.name : '',
  };
}

/**
 * 预览 → 媒体组（规范化后的件数组）。非媒体形态（swatch / 无预览）⇒ `[]`。
 * 这是**复用入口之一**：宿主拿到数组即可自己接管渲染。
 */
export function askPreviewMediaItems(pv) {
  if (!pv || typeof pv !== 'object') return [];
  const type = String(pv.type || '').toLowerCase();
  if (type === 'swatch' || type === 'image') return []; // 旧两形态不走媒体面
  if (Array.isArray(pv.items)) {
    return pv.items.map((m) => normalizeAskMedia(m, 'image')).filter(Boolean);
  }
  if (type === 'video' || type === 'media') {
    const one = normalizeAskMedia(pv, type === 'video' ? 'video' : 'image');
    return one ? [one] : [];
  }
  return [];
}

/* ── 旧两形态的渲染（自 chat.js 原样搬来，markup 逐字不变 ⇒ 零回归）──────── */

/** 色带槽（既有形态；markup 与改前逐字一致）。
 *  构建走 **DOM 构建器**（不是裸 innerHTML）：本文件是**新文件**，组件契约闸 R5 对
 *  新文件要求五项计数全 0（`scripts/check-component-contract.mjs`）；DOM 构建产物与
 *  改前的字符串拼装**逐节点等价**（同 class、同内联样式）。 */
function buildSwatchPreview(pv) {
  const colors = Array.isArray(pv.colors) ? pv.colors.filter((c) => typeof c === 'string' && c.trim()) : [];
  if (!colors.length) return null;
  const span = document.createElement('span');
  span.className = 'option-preview';
  span.setAttribute('aria-hidden', 'true');
  colors.forEach((c, i) => {
    const stripe = document.createElement('span');
    stripe.className = 'preview-swatch';
    stripe.style.background = c.trim();
    if (i > 0) stripe.style.borderLeft = '1px solid var(--color-surface)';
    span.appendChild(stripe);
  });
  return span;
}

/** 单图小缩略槽（既有形态；markup 与改前逐字一致，含 §6 淡入）。
 *  #5236 A：本地路径（盘符 `D:/…` / `D:\…`、UNC、POSIX 绝对、`~/…`）不再直设
 *  `img.src`（浏览器把 `D:` 当协议 `d:`，零服务端请求），改走与媒体面（#5235）
 *  同一条票腿 `hydrateMedia` → `/api/nf-ticket` → `/api/nf-file?...&ticket=`；
 *  真 URL 与 `data:`（含 viewBox-only SVG 兼容 [[normalizeSvgDataUri]]）保持直连。
 *  失败态与 #5235 一致：不静默隐藏 — `.nf-media-failed-note`（含来源 + 原因）
 *  + `.nf-media-retry` 可见，重试恢复后重新显示。 */
function buildThumbPreview(pv) {
  if (typeof pv.src !== 'string' || !pv.src.trim()) return null;
  const item = normalizeAskMedia({
    kind: 'image',
    src: pv.src,
    name: typeof pv.name === 'string' ? pv.name : '',
  }, 'image');
  if (!item) return null;
  const span = document.createElement('span');
  span.className = 'option-preview';
  span.setAttribute('aria-hidden', 'true');
  const img = document.createElement('img');
  img.className = 'preview-img';
  img.alt = item.name || '';
  img.loading = 'lazy';
  img.addEventListener('load', () => {
    img.classList.add('nf-loaded');
    span.style.display = '';
  });
  // 图像查看统一批（2026-12-15）：旧单图缩略也点开统一灯箱（同一套手势/双击缩放）；
  // 媒体操作独立于选项选择 —— stopPropagation 防冒泡触发选项选中，preventDefault 防默认动作。
  img.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMediaLightbox(item, [item], 0);
  });
  span.appendChild(img);

  const source = item.path || item.src;
  const retry = () => {
    clearMediaFailure(img);
    span.style.display = '';
    img.classList.remove('nf-loaded');
    mount();
  };
  const fail = (el) => {
    span.style.display = 'none';
    const extra = el && el.dataset
      ? [el.dataset.nfFailSource || '', el.dataset.nfFailReason || ''].filter(Boolean).join(' · ')
      : '';
    const detail = [item.name || '', source, extra].filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .join(' · ');
    // 失败说明挂在选项文字块里（`.option-preview` 56×40 且 overflow:hidden，
    // 挂它会裁掉）；找不到文字块时退回槽本身。
    const host = span.closest('.option-btn')?.querySelector('.option-text') || span;
    noteMediaFailure(el || img, host, t('chat.popMediaFailed'), detail, retry);
  };
  const mount = () => {
    // `item.src` 仅真 URL / data:；本地路径在 `item.path` ⇒ hydrateMedia 票腿。
    const payload = item.src ? { ...item, src: normalizeSvgDataUri(item.src) } : item;
    hydrateMedia(img, payload, fail);
  };
  mount();
  return span;
}

/** Compat fallback for viewBox-only SVG data-URI previews (author report
 *  2026-09-07) — 自 chat.js 原样搬来，行为与注释逐字不变。 */
function normalizeSvgDataUri(src) {
  if (typeof src !== 'string' || !src.startsWith('data:image/svg+xml')) return src;
  const comma = src.indexOf(',');
  if (comma < 0) return src;
  const header = src.slice(0, comma + 1);
  const body = src.slice(comma + 1);
  let svg;
  if (/;base64/i.test(header)) {
    try {
      svg = new TextDecoder().decode(Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0)));
    } catch { return src; }
  } else {
    try { svg = decodeURIComponent(body); } catch { return src; }
  }
  const tag = svg.match(/<svg\b[^>]*>/i);
  if (!tag) return src;
  if (/\bwidth\s*=|\bheight\s*=/i.test(tag[0])) return src;
  const vb = tag[0].match(/\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (!vb) return src;
  const dims = (vb[1] ?? vb[2]).trim().split(/[\s,]+/).map(Number);
  if (dims.length !== 4 || dims.some((n) => !Number.isFinite(n)) || dims[2] <= 0 || dims[3] <= 0) return src;
  const fixed = svg.replace(tag[0], tag[0].replace(/^<svg/i, `<svg width="${dims[2]}" height="${dims[3]}" `));
  if (/;base64/i.test(header)) {
    const bytes = new TextEncoder().encode(fixed);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return header + btoa(bin);
  }
  return header + encodeURIComponent(fixed);
}

/* ── 新媒体面 ───────────────────────────────────────────────────────────── */

/**
 * **媒体组渲染（复用入口）** —— 1 件 = 单件大面（图/视频，同消息面 flat 卡），
 * ≥2 件 = **消息面既有叠卡组件**的一张卡脸 + 露边 + 展开 N（零第二套）。
 *
 * @param {Array<any>} items 归一化后的媒体件（[[askPreviewMediaItems]] 的产物）
 * @returns {HTMLDivElement|null}
 */
export function buildAskMediaGroup(items) {
  const list = (items || []).filter(Boolean);
  if (!list.length) return null;
  const wrap = document.createElement('div');
  wrap.className = 'option-preview-media';
  // Include the entire media rectangle, not just the stack face, in the exclusion.
  wrap.addEventListener('click', (e) => e.stopPropagation());
  if (list.length === 1) {
    wrap.classList.add('option-preview-media--single');
    const open = () => openMediaLightbox(list[0], list, 0);
    const face = buildMediaFlat(list[0], { onOpen: open, corner: null });
    face.tabIndex = 0;
    face.setAttribute('role', 'button');
    face.setAttribute('aria-label', list[0].name || t('chat.viewLargeImage'));
    face.addEventListener('keydown', (e) => {
      if (e.target === face && (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar')) {
        e.preventDefault();
        e.stopPropagation();
        open();
      }
    });
    wrap.appendChild(face);
    return wrap;
  }
  const stack = buildMediaStack(list, {
    onOpen: (item, idx) => openMediaLightbox(item, list, idx),
    cornerFor: () => null,
    hideCardFavorite: true,
  });
  stack.classList.add('option-media-stack');
  const view = stack.querySelector('.pop-stack-view');
  if (view) {
    view.setAttribute('role', 'button');
    view.setAttribute('aria-label', list[0].name || t('chat.viewLargeImage'));
  }
  wrap.appendChild(stack);
  return wrap;
}

/**
 * 选项预览的**唯一渲染入口**（chat.js 两个调用点共用）。
 * @param {any} pv `option.preview`
 * @returns {HTMLElement|null} 无预览 / 形态不可渲染 ⇒ `null`（调用方按无预览渲染）
 */
export function buildAskPreviewNode(pv) {
  switch (askPreviewKind(pv)) {
    case 'swatch': return buildSwatchPreview(pv);
    case 'thumb': return buildThumbPreview(pv);
    case 'media': return buildAskMediaGroup(askPreviewMediaItems(pv));
    default: return null;
  }
}
