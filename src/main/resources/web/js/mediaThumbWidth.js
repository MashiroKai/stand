// mediaThumbWidth.js — 媒体缩略宽度与 GIF 规则的**叶子单源**（媒体压缩批 P0，2026-12-16）。
//
// 契约（设计稿 §2.2.2 / §3 参数表）：
//   · 媒体脸缩略宽度按**盒子**取：`clamp(ceil(boxW * dpr), 96, 1600)`；盒子尚未量到
//     （元素未入 DOM）时退到旧的视口口径 `previewWidth()`（clamp(vw*dpr, 240, 1600)）。
//   · `?w=` 只对**位图**扩展名发（视频/音频/SVG 等诚实走原图腿；服务端也只对位图
//     扩展名进缩略腿，双保险）。
//   · GIF：≤ 2 MiB 动图直出（**不**传 width，保持动画）；> 2 MiB 才取服务端首帧静态
//     缩略（传 width），点开仍取原 GIF。
//
// 本模块零依赖（不 import 任何业务模块），可被 popArtifacts / mdImagePass /
// attachmentFace 等叶子或重模块共用，不制造环。

export const THUMB_W_MIN = 96;
export const THUMB_W_MAX = 1600;

/** GIF 气泡/正文直出动图（不缩）的字节上限：≤ 此值走原图（保持动画）。 */
export const GIF_INLINE_MAX_BYTES = 2 * 1024 * 1024;

const BITMAP_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|tif?f|avif|heic|heif)$/i;
const GIF_EXT_RE = /\.gif$/i;

function baseNameOf(p) {
  return String(p || '').split(/[?#]/)[0].split(/[\\/]/).pop() || '';
}

/** 该文件名/路径是否位图（`?w=` 缩略腿只接受位图）。 */
export function isBitmapName(nameOrPath) {
  return BITMAP_EXT_RE.test(baseNameOf(nameOrPath));
}

/** 该文件名/路径是否 GIF。 */
export function isGifName(nameOrPath) {
  return GIF_EXT_RE.test(baseNameOf(nameOrPath));
}

/** 字节数人类可读（与 popArtifacts.humanSize 同式；灯箱「查看原图 2.4 MB」单源）。 */
export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) + ' KB';
  return (n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
}

/** 把像素宽度夹到缩略腿区间（非正/非法 ⇒ 0）。 */
export function clampThumbWidth(px) {
  const n = Number(px);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.max(Math.round(n), THUMB_W_MIN), THUMB_W_MAX);
}

/** 旧的视口口径（无盒子可量时的回落；媒体脸首屏默认宽）。 */
export function previewWidth() {
  const vw = typeof window !== 'undefined' ? Number(window.innerWidth) || 0 : 0;
  const dpr = (typeof window !== 'undefined' && Number(window.devicePixelRatio)) || 1;
  const px = Math.round(vw * dpr);
  return Math.min(Math.max(px, 240), THUMB_W_MAX);
}

/**
 * 按元素盒子量缩略宽：显式 `data-nf-thumb-w` 优先 → 已连接的布局盒 → 0（未量到）。
 * @param {Element|null|undefined} el
 * @returns {number} 0 = 未量到（调用方走 [[previewWidth]] 或等布局）
 */
export function thumbWidthForBox(el) {
  if (!el) return 0;
  const elAny = /** @type {any} */ (el);
  const ds = elAny.dataset && elAny.dataset.nfThumbW;
  if (ds) {
    const explicit = clampThumbWidth(ds);
    if (explicit > 0) return explicit;
  }
  if (typeof el.getBoundingClientRect === 'function') {
    const rect = el.getBoundingClientRect();
    const w = Number(rect && rect.width);
    if (Number.isFinite(w) && w > 0) {
      const dpr = (typeof window !== 'undefined' && Number(window.devicePixelRatio)) || 1;
      return clampThumbWidth(Math.ceil(w * dpr));
    }
  }
  return 0;
}

/**
 * 解析元素的缩略宽：能同步量到就同步返回；未入 DOM 时等两帧布局（无 rAF 环境
 * 直接回落）。永不 reject。
 * @param {Element|null|undefined} el
 * @param {number} [fallback]
 * @returns {Promise<number>}
 */
export function resolveThumbWidth(el, fallback) {
  const fb = clampThumbWidth(fallback) || previewWidth();
  const sync = thumbWidthForBox(el);
  if (sync > 0) return Promise.resolve(sync);
  if (typeof requestAnimationFrame === 'function' && el && el.isConnected !== false) {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        const now = thumbWidthForBox(el);
        if (now > 0) { resolve(now); return; }
        requestAnimationFrame(() => resolve(thumbWidthForBox(el) || fb));
      });
    });
  }
  return Promise.resolve(fb);
}

/**
 * 路径级的缩略宽判定（`?w=` 是否发、发多少）：
 *   · 非位图（视频/音频/SVG/文档）⇒ 0（走原图腿）；
 *   · GIF 且体积 ≤ 2 MiB（或未知）⇒ 0（动图直出，不缩）；
 *   · GIF 且体积 > 2 MiB ⇒ fallbackW（服务端首帧静态缩略）；
 *   · 其余位图 ⇒ fallbackW。
 * @param {string} path
 * @param {number} [sizeBytes] 原图字节数（未知传 0）
 * @param {number} [fallbackW]
 * @returns {number} 0 = 不发 ?w=（取原图）
 */
export function thumbWidthForPath(path, sizeBytes, fallbackW) {
  const w = clampThumbWidth(fallbackW) || previewWidth();
  if (!path || !isBitmapName(path)) return 0;
  if (isGifName(path)) {
    const sz = Number(sizeBytes) || 0;
    return sz > GIF_INLINE_MAX_BYTES ? w : 0;
  }
  return w;
}

export default {
  formatBytes,
  THUMB_W_MIN,
  THUMB_W_MAX,
  GIF_INLINE_MAX_BYTES,
  isBitmapName,
  isGifName,
  clampThumbWidth,
  previewWidth,
  thumbWidthForBox,
  resolveThumbWidth,
  thumbWidthForPath,
};
