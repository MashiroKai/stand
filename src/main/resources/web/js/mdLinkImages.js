// mdLinkImages.js — Markdown 链接形式图片（ChatGPT 式「以链接放图并渲染」批，2026-12-16）
//
// 作者令（2026-12-16 10:22 原话）：「关于我们 Markdown 图文并茂的设计，我看 ChatGPT
// 好像支持以链接形式放图片并进行渲染，我希望我们也能支持这个功能」。
//
// 口径（单点；不改标准图片语法 `![alt](url)`）：
//   · 识别 = markdown 链接 token（`[说明](…)` 与 GFM 自动链接的裸 URL）的 href：
//       - 远端：http/https，**pathname**（去 query/#、解码后）以 MD_IMG_EXT_RE 的
//         图片扩展名结尾；字节经既有同源图片代理 `/api/link/img?u=<encoded>` 取
//         （CSP `img-src 'self'` 零放宽；SSRF 防护 / content-type 嗅探 / 正负缓存都在
//         端点一侧 ⇒ 前端不 HEAD、不预嗅探、不重复下载；非图片 content-type 由代理
//         判 415 ⇒ 前端回退普通链接）；
//       - 本地/相对：无 scheme 的相对 / POSIX 绝对 / Windows 绝对路径且扩展名是图片；
//         交给既有图片管线（Canvas 文档候选表 + 铸票 + 账本；聊天/Ask DOM 级 pass），
//         零第二套实现；
//       - 其它 scheme（javascript:/data:/blob:/file:/mailto:…）与无图片扩展名的一律
//         不转换，保持普通链接。
//   · 安全：只对 trusted 档启用；safe 档（外部消息 security:'external'）完全不动
//     （外部输入不自动取图）。产出只有 `<img src alt class data-nf-link-*>`：不产出
//     内联 SVG；SVG 也只在 <img> 上下文加载（脚本天然不执行），并照旧经
//     sanitizeMarkdownHtml 净化边界；回退链接只允许 http(s) 或安全相对路径。
//   · 失败回退（mdImagePass.js）：远端代理失败 / 本地终局失败 ⇒ 换回普通 <a> 链接。
//   · 开关：复用既有 `features.chatMarkdownImages`（缺省 ON；显式 false 整块关闭
//     链接图转换与流式图片抑制）。
//   · 流式：stream 帧（opts.stream）里链接图同样被吞掉（零出图、零代理请求），
//     定稿帧一次出图（与标准图片语法同一口径）。

import { MD_IMG_EXT_RE, stripFileScheme } from './mdImagePass.js';
import { buildProxiedImageUrl } from './linkLayer.js';

const MAX_LINK_HREF_LEN = 2048;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
// Windows 绝对路径先于 scheme 判定（`C:` 是盘符不是协议）。/i：保护批写入的
// 大写 `%5C`（前端 utils.js protectWinPathDests 的编码形态）与小写都算盘符分隔。
const WIN_ABS_RE = /^[A-Za-z]:(?:[\\/]|%5c|%2f)/i;

/** @param {string} s */
function escAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** marked 链接 label 的 HTML → 纯文本（alt / 回退链接文本 / 图注单点）。 */
function plainLabel(/** @type {string} */ html) {
  return String(html == null ? '' : html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @typedef {Object} ImageLinkInfo
 * @property {string} href 原始链接（回退 <a> 用）
 * @property {string} src  <img> 的字节地址（远端 = 同源代理 URL；本地 = 原引用）
 * @property {boolean} remote true = 远端 http(s)（走同源代理）
 */

/**
 * 判断一个 markdown 链接 href 是否「图片链接」。
 * @param {string} rawHref
 * @returns {ImageLinkInfo|null}
 */
export function classifyImageLink(rawHref) {
  const raw = String(rawHref == null ? '' : rawHref).trim();
  if (!raw || raw.length > MAX_LINK_HREF_LEN || CONTROL_CHARS_RE.test(raw)) return null;
  if (raw.startsWith('//') || raw.startsWith('\\')) return null;
  // file:// 形态（markdown-image-path-robustness 批 2026-12-21）：剥前缀按本地
  // 路径档判定（图片扩展名照查）；src 保留原 href 形态，解码/剥前缀统一由
  // mdImagePass 候选链做（零第二套）。
  const fileForm = stripFileScheme(raw);
  if (fileForm !== raw) {
    const fp = fileForm.split(/[?#]/, 1)[0];
    return MD_IMG_EXT_RE.test(fp) ? { href: raw, src: raw, remote: false } : null;
  }
  // Windows 绝对路径先于 scheme 判定（`C:` 是盘符不是协议）。
  if (WIN_ABS_RE.test(raw)) {
    const p = raw.split(/[?#]/, 1)[0];
    return MD_IMG_EXT_RE.test(p) ? { href: raw, src: raw, remote: false } : null;
  }
  const scheme = SCHEME_RE.exec(raw);
  if (scheme) {
    const proto = scheme[1].toLowerCase();
    if (proto !== 'http' && proto !== 'https') return null;
    let url;
    try { url = new URL(raw); } catch { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    let pathname = url.pathname || '';
    try { pathname = decodeURIComponent(pathname); } catch { /* 保留原 pathname */ }
    if (!MD_IMG_EXT_RE.test(pathname)) return null;
    const proxied = buildProxiedImageUrl(raw);
    if (!proxied) return null;
    return { href: raw, src: proxied, remote: true };
  }
  // 相对路径 / `~` / POSIX 绝对路径。
  const pathOnly = raw.split(/[?#]/, 1)[0];
  if (!pathOnly) return null;
  let decoded = pathOnly;
  try { decoded = decodeURIComponent(pathOnly); } catch { /* 保留原文 */ }
  const norm = decoded.replace(/\\/g, '/');
  if (norm.split('/').includes('..')) return null; // 不把遍历路径当图片链接
  if (!MD_IMG_EXT_RE.test(norm)) return null;
  return { href: raw, src: raw, remote: false };
}

/**
 * 把链接 token 渲染成链接图 <img>；非图片链接返回 null（调用方走默认链接渲染）。
 * @param {string} href marked 链接 href
 * @param {string|null|undefined} title
 * @param {string} labelHtml marked 已渲染的链接 label HTML
 * @returns {string|null}
 */
export function renderImageLinkMarkup(href, title, labelHtml) {
  const info = classifyImageLink(href);
  if (!info) return null;
  const rawLabel = plainLabel(labelHtml);
  const label = rawLabel.length > 300 ? rawLabel.slice(0, 299) + '…' : rawLabel;
  const urlLike = !label || label === info.href || /^https?:\/\//i.test(label);
  const alt = urlLike ? '' : label;
  const fallbackText = urlLike ? info.href : label;
  const titleStr = String(title == null ? '' : title).trim();
  let html = `<img class="nf-zoom-img nf-md-link-img" src="${escAttr(info.src)}" alt="${escAttr(alt)}"`;
  if (titleStr) html += ` title="${escAttr(titleStr)}"`;
  html += ` data-nf-link-href="${escAttr(info.href)}" data-nf-link-text="${escAttr(fallbackText)}"`;
  if (titleStr) html += ` data-nf-link-title="${escAttr(titleStr)}"`;
  return html + '>';
}
