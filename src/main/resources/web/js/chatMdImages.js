// chatMdImages.js — 聊天消息气泡的正文图片「第三消费面」
// （chat-markdown-inline-images 原型批，2026-12-15）。
//
// 与 Canvas 文档查看器（viewers/markdown.js 字符串级 pass）、Ask 回答正文
// （askDialog.js DOM 级 pass）共用同一个 mdImagePass.js 实现：
//   · 候选路径 / 批量铸票 / 账本单点 / 失败占位 / onerror 级联自愈全部复用；
//   · 本模块只做「聊天气泡」专属的两件事：
//       ① DOM 级 pass 的挂点（resolveRelativeImages；docPath = '' ⇒ 聊天没有
//          文档上下文：绝对路径 / `~` 走铸票端点，相对路径落既有「无文档上下文」
//          占位，零网络）；
//       ② 版式包装：把「独占一个段落的图片」包成块级 figure（满宽、圆角与消息卡
//          一致、alt 作小字次要色图注、加载中有稳定占位）；行内图保持既有小图档。
// 点击放大不新增第三方库：renderMarkdownWithMath 已给每枚 markdown 图打
// `.nf-zoom-img`，lightbox.js 的文档级委托 + mediaOpenRoute.routeMediaClick
// 已覆盖（手机/桌面画廊 + 双指/滚轮缩放；见 lightbox.js / mediaZoom.js）。
//
// 安全口径与 Canvas / Ask 一致：字节只经 `/api/nf-file?path&ticket`（票据由
// `/api/nf-ticket` 铸，端点自带凭据路径拒绝），前端不直连文件系统；SVG 同样按
// 图片字节走 <img> 上下文（不在页面脚本上下文执行）；`security:'external'` 的
// 外部内容走 safe 渲染器（图片降级为外链 chip，不产出 <img>），天然不进本管线。
//
// 开关：featureFlags.chatMarkdownImagesEnabled()（缺省 ON；显式
// `features.chatMarkdownImages:false` 整块关闭）。

import { resolveRelativeImages } from './mdImagePass.js';
import { chatMarkdownImagesEnabled } from './featureFlags.js';
import { h } from './dom.js';

/** 聊天消息正文宿主（思考过程气泡不在此列：那是逐帧重渲的过程面）。 */
const CHAT_BUBBLE_SEL = '.bubble.ai:not(.thinking-bubble), .bubble.injected';

/**
 * 独占一个段落的图片（或气泡直挂图片）→ 块级图。行内图原样留给既有小图档。
 * @param {HTMLImageElement} img
 */
function isBlockImage(img) {
  const parent = img.parentElement;
  if (!parent) return false;
  if (parent.tagName !== 'P' && !(parent.classList && parent.classList.contains('bubble'))) return false;
  for (const node of Array.from(parent.childNodes)) {
    if (node === img) continue;
    if (node.nodeType === 3 && !String(node.nodeValue || '').trim()) continue;
    return false;
  }
  return true;
}

/**
 * 给块级图套 figure：满宽框 + 加载占位 + alt 图注。
 * @param {HTMLImageElement} img
 */
function wrapFigure(img) {
  const parent = img.parentElement;
  if (!parent || img.closest('.nf-md-figure')) return;
  const replaceParent = parent.tagName === 'P' && isBlockImage(img);
  const wrap = h('div', { class: 'nf-md-img-wrap is-loading' });
  const loader = h('span', { class: 'nf-md-img-loading', 'aria-hidden': 'true' });
  wrap.appendChild(loader);
  const figure = h('figure', { class: 'nf-md-figure' });
  figure.appendChild(wrap);
  if (replaceParent) {
    parent.replaceWith(figure);
  } else {
    parent.insertBefore(figure, img);
  }
  wrap.appendChild(img); // 把 img 移进 100% 宽框（脱离原段落 / 原位）
  const alt = String(img.getAttribute('alt') || '').trim();
  if (alt) figure.appendChild(h('figcaption', { class: 'nf-md-figcaption', text: alt }));

  const markLoaded = () => {
    wrap.classList.remove('is-loading');
    wrap.classList.add('is-loaded');
    const nw = Number(img.naturalWidth || 0);
    const nh = Number(img.naturalHeight || 0);
    if (nw > 0 && nh > 0) wrap.style.aspectRatio = nw + ' / ' + nh;
  };
  const markFailed = () => {
    wrap.classList.remove('is-loading');
    wrap.classList.add('is-failed');
  };
  img.addEventListener('load', markLoaded);
  img.addEventListener('error', markFailed);
  if (img.complete && img.naturalWidth > 0) markLoaded();
}

/**
 * 对聊天消息正文执行图片增强（第三消费面入口）。幂等：已绑定过的 img 跳过。
 * 调用时机：DOM 落地后同步调用（resolveRelativeImages 的 Pass 1 同步摘 src，
 * 不让浏览器对相对/本机路径发一轮注定 404 的页面请求）；异步结果按节点存活判据
 * 弃写（旧气泡被重渲后不再回填）。
 *
 * @param {Element} scope 气泡体或其中的正文容器
 * @param {{ docPath?: string, pane?: Element, alive?: () => boolean }} [opts]
 * @returns {Promise<void>}
 */
export function enhanceChatMarkdownImages(scope, opts = {}) {
  if (!scope || !scope.querySelectorAll) return Promise.resolve();
  if (!chatMarkdownImagesEnabled()) return Promise.resolve();
  // 尚未接入主文档的节点不在此刻绑定（resolveRelativeImages 的 Pass 3 以
  // isConnected 为存活判据）；等它落地后由 MutationObserver 兜底挂点接住。
  if (scope.isConnected === false) return Promise.resolve();
  const imgs = Array.from(scope.querySelectorAll('img.nf-zoom-img'))
    .filter((el) => !(/** @type {HTMLElement} */ (el).dataset.nfMdChatBound));
  if (!imgs.length) return Promise.resolve();
  for (const el of imgs) {
    const img = /** @type {HTMLImageElement} */ (el);
    img.dataset.nfMdChatBound = '1';
    // 先记录块级判据（wrapFigure 会移动节点），再包裹。
    if (isBlockImage(img)) wrapFigure(img);
  }
  return resolveRelativeImages(scope, {
    docPath: opts.docPath || '',
    pane: opts.pane || scope,
    alive: opts.alive,
  }).catch(() => { /* 铸票/取数失败 ⇒ mdImagePass 落失败占位；这里不再加面 */ });
}

let _observerInstalled = false;

/**
 * 兜底挂点（document 级轻量 MutationObserver）：聊天气泡的渲染腿很多
 * （live / 历史回放 / rAF 升级批 / outputTag 展开/收起 / 侧栏弹窗），显式调用覆盖
 * 主热路径，这里兜住所有「节点落到气泡里」的路径（含 outputTag 内部 setHtmlTree）。
 * 只在出现未绑定的 `img.nf-zoom-img` 且宿主是聊天气泡时触发；自身写 DOM 幂等不循环。
 */
export function installChatMdImagesObserver() {
  if (_observerInstalled || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  _observerInstalled = true;
  const mo = new MutationObserver((records) => {
    if (!chatMarkdownImagesEnabled()) return;
    /** @type {Set<Element>} */
    const bubbles = new Set();
    const addBubble = (el) => {
      if (!el || !el.isConnected) return;
      if (el.matches && el.matches(CHAT_BUBBLE_SEL)) bubbles.add(el);
      const host = el.closest ? el.closest(CHAT_BUBBLE_SEL) : null;
      if (host) bubbles.add(host);
    };
    for (const rec of records) {
      for (const node of Array.from(rec.addedNodes)) {
        if (node.nodeType !== 1) continue;
        const el = /** @type {Element} */ (node);
        addBubble(el);
        if (el.querySelectorAll) {
          for (const b of Array.from(el.querySelectorAll(CHAT_BUBBLE_SEL))) bubbles.add(b);
        }
      }
    }
    for (const bubble of bubbles) {
      if (!bubble.querySelector('img.nf-zoom-img:not([data-nf-md-chat-bound])')) continue;
      void enhanceChatMarkdownImages(bubble);
    }
  });
  const root = document.documentElement || document.body;
  if (root) mo.observe(root, { childList: true, subtree: true });
}
