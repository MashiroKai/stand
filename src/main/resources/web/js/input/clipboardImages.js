// input/clipboardImages.js — 剪贴板 HTML 图片 → 附件 File 恢复腿
// （copied-image-message 批 2026-12-21）。
//
// 断点回顾：复制带图会话消息（Ctrl+C / 手机长按复制）落进剪贴板的是 text/html +
// text/plain，没有 Files 项 ⇒ extractClipboardFiles 拿不到东西，图片被静默丢弃
// （Bot 收不到）。上游提取 = input/pasteDrop.js extractClipboardImageSources
// （纯字符串级，零依赖）；本模块负责取字节 + 票据自愈 + 入既有附件管线。
//
// 字节通道纪律（与全站一致，不新造通道）：
//   · data: / blob: / 同源 /api/*  → fetch 直取（blob 账本图失效时用 path 属性自愈）；
//   · 外部 http(s)                 → 同源图片代理 /api/link/img?u=<enc>
//     （与 mdLinkImages / linkLayer 同一约定，前端不直连外部字节）；
//   · 带票 /api/nf-file?path=…    → 401/403 时 reMint 重铸恰一次（nfTicket 既有
//     「403 → re-mint once → retry」自愈语义，复制旧消息的过期票由此恢复）。
//
// 失败可见性（作者令「不能静默丢图」）：任何一张提取失败都计入失败数，由调用方
// 落可见 toast / 附件条错误；成功批落横幅提示。文本部分（复制整条消息的正文）
// 照常插回输入框，图与文都不丢。

import { nameForMime } from './uploader.js';

// i18n 懒加载腿：i18n.js 顶层读 localStorage，静态 import 会把 node 单测/非浏览器
// 环境炸掉；t() 只在提示落点用一次，动态 import 成本可忽略。测试用 opts.tImpl 注入。
async function tMsg(key, params, tImpl) {
  if (typeof tImpl === 'function') return tImpl(key, params);
  try {
    const mod = await import('../i18n.js');
    return mod.t(key, params);
  } catch { return key; }
}

/** 同源 nf-file 票据 URL 判定。 */
function isNfFileSrc(src) {
  return /\/api\/nf-file\?/.test(src);
}

/** 来源分类：data / blob / external / nf-file / internal / relative。 */
export function classifyImageSource(src) {
  const s = String(src || '');
  if (/^data:/i.test(s)) return 'data';
  if (/^blob:/i.test(s)) return 'blob';
  if (/^https?:\/\//i.test(s)) return 'external';
  if (isNfFileSrc(s)) return 'nf-file';
  if (s.charAt(0) === '/') return 'internal';
  return 'relative';
}

/** 外部图的同源代理 URL（mdLinkImages 同一形状）。 */
export function externalProxyUrl(src) {
  return '/api/link/img?u=' + encodeURIComponent(String(src || ''));
}

function resolveUrl(src, locationHref) {
  try {
    if (typeof locationHref === 'string' && locationHref) return new URL(src, locationHref).href;
    if (typeof location === 'object' && location && location.href) return new URL(src, location.href).href;
  } catch { /* 非法相对路径交由 fetch 报错 */ }
  return src;
}

/** 供本次粘贴取字节的最终 URL（外部走代理；同源/相对按页面地址解析）。 */
export function byteUrlForSource(src, locationHref) {
  const kind = classifyImageSource(src);
  if (kind === 'external') return externalProxyUrl(src);
  if (kind === 'data' || kind === 'blob') return src;
  return resolveUrl(src, locationHref);
}

/** 附件名：path 参数/属性 basename 优先（带正确扩展名），否则源 URL basename，
 *  再否则时间戳兜底；扩展名与实际 mime 由 nameForMime 校正。 */
function nameForSource(item, mime, env) {
  let base = '';
  const p = String((item && item.path) || '');
  if (p) {
    const raw = p.split(/[\\/]/).pop() || '';
    try { base = decodeURIComponent(raw); } catch { base = raw; }
  }
  if (!base) {
    const src = String((item && item.src) || '');
    const clean = src.split('#')[0].split('?')[0];
    const raw = clean.split(/[\\/]/).pop() || '';
    try { base = decodeURIComponent(raw); } catch { base = raw; }
    if (base && !/\.[a-zA-Z0-9]{2,6}$/.test(base)) base = ''; // 无扩展名的路径名（如 /files/123）不可作文件名
  }
  if (!base) {
    const stamp = typeof env.now === 'function' ? env.now() : Date.now();
    base = 'clipboard-image-' + stamp;
  }
  return nameForMime(base, mime || 'image/png');
}

function fileFromBlob(blob, mime, item, env) {
  const type = (mime || blob.type || 'application/octet-stream').trim() || 'application/octet-stream';
  const name = nameForSource(item, type, env);
  const FileCtor = env.FileCtor !== undefined ? env.FileCtor : (typeof File === 'function' ? File : null);
  if (FileCtor) {
    try { return new FileCtor([blob], name, { type }); } catch { /* 构造器拒绝（老引擎）⇒ 落 Blob */ }
  }
  blob.name = name;
  return blob;
}

/** nf-file 401/403 的重铸腿：env.reMintImpl 注入（测试），否则懒加载 nfTicket。 */
async function reMintUrl(path, env) {
  if (typeof env.reMintImpl === 'function') {
    try { return String(await env.reMintImpl(path) || ''); } catch { return ''; }
  }
  try {
    const mod = await import('../nfTicket.js');
    return String(await mod.reMint(path) || '');
  } catch { return ''; }
}

/**
 * 取单张来源的字节。成功返回 File；失败抛错（调用方计入 failures）。
 * nf-file 401/403 且带 path ⇒ reMint 一次后重试（恰一次，不成环）。
 */
async function fetchOneImageSource(item, env) {
  const fetchImpl = env.fetchImpl;
  if (typeof fetchImpl !== 'function') throw new Error('no-fetch');
  const kind = classifyImageSource(item.src);
  let url = byteUrlForSource(item.src, env.locationHref);
  let healed = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetchImpl(url);
    if (res && res.ok) {
      const headerMime = (res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type')) || '';
      const mime = String(headerMime || '').split(';')[0].trim().toLowerCase();
      if (mime && !/^image\//i.test(mime)) throw new Error('not-image: ' + mime);
      const blob = await res.blob();
      if (!blob || !blob.size) throw new Error('empty-body');
      return fileFromBlob(blob, mime, item, env);
    }
    const status = res ? res.status : 0;
    const canHeal = kind === 'nf-file' && item.path && !healed && (status === 401 || status === 403);
    if (!canHeal) throw new Error('http-' + status);
    healed = true;
    const next = await reMintUrl(item.path, env);
    if (!next) throw new Error('remint-failed');
    url = next;
  }
  throw new Error('unreachable');
}

/**
 * 逐张取来源字节（串行：与附件条逐件渲染的节奏一致，失败互不拖垮）。
 * @param {Array<{src: string, path: string}>} sources
 * @param {{fetchImpl?: Function, reMintImpl?: Function, FileCtor?: any, locationHref?: string, now?: Function}} [env]
 * @returns {Promise<{files: File[], failures: Array<{src: string, reason: string}>}>}
 */
export async function fetchImageSourceFiles(sources, env = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const files = [];
  const failures = [];
  const e = {
    fetchImpl: env.fetchImpl !== undefined ? env.fetchImpl : (typeof fetch === 'function' ? fetch.bind(typeof globalThis !== 'undefined' ? globalThis : undefined) : null),
    reMintImpl: env.reMintImpl,
    FileCtor: env.FileCtor,
    locationHref: env.locationHref,
    now: env.now,
  };
  for (const item of list) {
    try {
      const file = await fetchOneImageSource(item, e);
      files.push(file);
    } catch (err) {
      failures.push({ src: String((item && item.src) || ''), reason: (err && err.message) || 'fetch-failed' });
    }
  }
  return { files, failures };
}

/**
 * 把粘贴的正文文本插回输入框光标处（textarea/input 同款 setRangeText 腿；
 * 触发一次 input 事件让 composer 状态照常自增/自适应）。
 * @param {HTMLTextAreaElement|HTMLInputElement} input
 * @param {string} text
 * @returns {boolean}
 */
export function insertPlainTextIntoInput(input, text) {
  if (!input || typeof input.value !== 'string' || !text) return false;
  const len = input.value.length;
  const start = typeof input.selectionStart === 'number' ? Math.min(input.selectionStart, len) : len;
  const end = typeof input.selectionEnd === 'number' ? Math.min(input.selectionEnd, len) : len;
  if (typeof input.setRangeText === 'function') {
    input.setRangeText(text, start, end, 'end');
  } else {
    input.value = input.value.slice(0, start) + text + input.value.slice(end);
  }
  const caret = start + text.length;
  try { input.setSelectionRange(caret, caret); } catch { /* 非可编辑元素忽略 */ }
  try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch { /* 无事件环境忽略 */ }
  return true;
}

/**
 * 编排腿：取字节 → 过滤 → 逐件入附件管线 → 插回正文 → 可见提示。
 * 全部回调可选；失败/被过滤丢弃都计入错误提示，绝不静默。
 * @param {{
 *   sources: Array<{src: string, path: string}>,
 *   text?: string,
 *   input?: HTMLTextAreaElement|HTMLInputElement,
 *   filter?: (file: File) => boolean,
 *   onFiles?: (file: File) => void,
 *   onNotice?: (msg: string) => void,
 *   onError?: (msg: string) => void,
 *   fetchEnv?: Object,
 *   tImpl?: (key: string, params?: Object) => string,
 * }} opts
 */
export async function attachClipboardImageSources(opts) {
  const o = /** @type {NonNullable<typeof opts>} */ (opts || {});
  const sources = Array.isArray(o.sources) ? o.sources : [];
  if (!sources.length) return { files: [], failures: [] };
  const { files, failures } = await fetchImageSourceFiles(sources, o.fetchEnv || {});
  const kept = o.filter ? files.filter(o.filter) : files;
  const dropped = files.length - kept.length;
  for (const file of kept) {
    try {
      if (o.onFiles) o.onFiles(file);
    } catch { /* 单件入队失败不拖垮整批；数量以回调成功面为准 */ }
  }
  if (o.input && typeof o.text === 'string' && o.text.trim()) {
    insertPlainTextIntoInput(o.input, o.text);
  }
  if (kept.length > 0 && o.onNotice) {
    o.onNotice(await tMsg('input.pasteImagesAttached', { n: String(kept.length) }, o.tImpl));
  }
  const lost = failures.length + dropped;
  if (lost > 0 && o.onError) {
    o.onError(await tMsg('input.pasteImagesFailed', { n: String(lost) }, o.tImpl));
  }
  return { files: kept, failures };
}
