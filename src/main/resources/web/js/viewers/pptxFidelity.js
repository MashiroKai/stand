// pptxFidelity.js — PPTX 保真渲染引擎（office-viewer-fidelity 批 2026-12-21）。
//
// 两条保真腿 + 一个回退，供 viewers/pptx.js 的渲染阶梯调用：
//   1. fetchConvertedPdf(absPath)：服务端转换腿 GET /api/nf-office（soffice→整件 PDF，
//      服务端缓存；canvas-pptx-convert 批 2026-10-24「服务端转换优先」的复活）。
//      转换器缺席（501）/转换失败（502）/无票据/网络错 ⇒ 一律返回 null（调用方落下一条腿，
//      本模块绝不抛错、绝不登出）。
//   2. renderSlidesInStaging(buf)：纯前端静态渲染腿（路线 A，作者 2026-10-06 拍板令的原
//      架构原样复活）：vendored @aiden0z/pptx-renderer 在 staging 帧内离屏渲染 → 中和
//      序列化 → { unitsHtml, slideDims }。staging 帧 sandbox="allow-scripts"（opaque
//      origin）+ 帧内 CSP 网络层硬断，产物永不进宿主同源 DOM。
//   3. buildSlideShell()：中和产物 → 单页沙箱壳页（sandbox="" 产物帧 / 缩略图 iframe 共用）。
//
// 中和纪律不变（路线 A 问题 5）：canvas→dataURL 快照、blob:→data: 重写、外链 img→占位 /
// a[href] 剥导航 / style url() 剥除——白名单不透传，产物自包含零远端字节。

import { ZIP_BUDGET } from './shared.js';
import { mintTickets } from '../nfTicket.js';

/** 渲染库资产 URL（懒加载单飞，不进开屏包；版本 pin 见 vendor/pptx-renderer/README.md）。 */
const LIB_URL = '/vendor/pptx-renderer/aiden0z-pptx-renderer.browser.es.js';

/** 服务端转换腿取数超时：服务端单腿 150s ＋ 启动/轮询余量。 */
const OFFICE_CONVERT_TIMEOUT_MS = 180000;

/** staging 渲染闸：源件上限（与路线 A MAX_SOURCE_BYTES 同值）。 */
const MAX_RENDER_BYTES = 50 * 1024 * 1024;

/** @type {Promise<string>|null} 单飞：库源码字符串（每 tab 渲染复用，不重复 fetch）。 */
let _libSrcReady = null;
function loadPptxRendererSource() {
  if (_libSrcReady) return _libSrcReady;
  _libSrcReady = (async () => {
    const resp = await fetch(LIB_URL);
    if (!resp.ok) throw new Error('renderer asset fetch HTTP ' + resp.status);
    return await resp.text();
  })();
  return _libSrcReady;
}

/** 外链占位（不落任何远端字节）。 */
const EXTERNAL_PLACEHOLDER =
  'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="64">' +
    '<rect width="100%" height="100%" fill="#f0f0f0" rx="8"/>' +
    '<text x="120" y="37" text-anchor="middle" font-size="12" fill="#999">' +
    'external reference — not loaded in preview</text></svg>');

/** staging 帧头 CSP——网络层硬闸：除 data:/blob:（自包含内联）外一律禁载。 */
const STAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' data:; " +
  'img-src data: blob:; media-src data: blob:; font-src data: blob:; ' +
  "connect-src blob:; worker-src 'none'; base-uri 'none'; form-action 'none'";

/** staging 帧内主函数（经 .toString() 内嵌进 srcdoc，必须完全自包含、不闭包任何外部量）。
 *  职责：收 render 请求 → 帧内 blob-module import 库 → open 渲染 → 三遍中和序列化 → 回传。 */
function nfPptxStageMain() {
  window.addEventListener('message', (ev) => {
    const msg = ev.data || {};
    if (msg.type !== 'nf-pptx-render') return;
    const done = (m) => { try { window.parent.postMessage(m, '*'); } catch (_) { /* 帧已亡 */ } };
    (async () => {
      try {
        const modUrl = URL.createObjectURL(new Blob([msg.libSrc], { type: 'text/javascript' }));
        const lib = await import(modUrl);
        const stage = document.getElementById('stage');
        // open() 在全部 slide 挂载并 rendercomplete 之后才 resolve（不能拿回调当完成信号）。
        const viewer = await Promise.race([
          lib.PptxViewer.open(msg.buf, stage, msg.openOptions),
          new Promise((_, rej) => setTimeout(() => rej(new Error('render timeout 30s')), 30000)),
        ]);
        let blobRewrites = 0, extNeutralized = 0;
        const isExternal = (v) => /^https?:\/\//i.test(v) || /^\/\//.test(v);
        // a) canvas 像素快照（echarts 图表腿：canvas 像素不经 innerHTML 序列化）
        for (const c of Array.from(stage.querySelectorAll('canvas'))) {
          try {
            const img = document.createElement('img');
            img.src = c.toDataURL('image/png');
            if (c.className) img.className = c.className;
            const st = c.getAttribute('style');
            if (st) img.setAttribute('style', st);
            c.replaceWith(img);
          } catch (_) { /* 单 canvas 失败不拖垮整页 */ }
        }
        // b) blob: → data:（产物帧为无 allow-same-origin 沙箱，宿主 blob: 不可达）
        const blobEls = Array.from(stage.querySelectorAll('*'))
          .filter((el) => Array.from(el.attributes).some((a) => a.value.startsWith('blob:')));
        for (const el of blobEls) {
          for (const a of Array.from(el.attributes)) {
            if (!a.value.startsWith('blob:')) continue;
            try {
              const resp = await fetch(a.value);
              const blob = await resp.blob();
              el.setAttribute(a.name, await new Promise((res, rej) => {
                const fr = new FileReader();
                fr.onload = () => res(String(fr.result));
                fr.onerror = () => rej(fr.error);
                fr.readAsDataURL(blob);
              }));
              blobRewrites++;
            } catch (_) { /* blob 已失效 → 留原样，产物帧内不可达即惰性 */ }
          }
        }
        // c) 外链中和：img → SVG 占位；a[href] 剥导航；其余剥引用；style url() 剥除
        for (const el of Array.from(stage.querySelectorAll('[src], [href], [poster]'))) {
          for (const name of ['src', 'href', 'poster']) {
            const v = el.getAttribute(name);
            if (!v || !isExternal(v)) continue;
            if (name === 'href' && el.tagName === 'A') {
              el.removeAttribute('href');
              el.removeAttribute('target');
              el.setAttribute('title', 'external link — not loaded in preview');
            } else if (el.tagName === 'IMG') {
              el.setAttribute('src', msg.placeholder);
            } else {
              el.removeAttribute(name);
              el.setAttribute('data-nf-ext-stripped', '1');
            }
            extNeutralized++;
          }
        }
        for (const el of Array.from(stage.querySelectorAll('[style*="url("]'))) {
          const st = el.getAttribute('style') || '';
          const next = st.replace(/url\((['"]?)(https?:\/\/|\/\/)[^)]*\)/gi, 'none');
          if (next !== st) { el.setAttribute('style', next); extNeutralized++; }
        }
        // 切页几何（缩放/滚动几何都在父页算，产物帧内零脚本零信道）
        const units = /** @type {HTMLElement[]} */ (Array.from(stage.children));
        const slideDims = units.map((u) => {
          const f = /** @type {HTMLElement} */ (u.firstElementChild);
          const box = (f && f.style && f.style.width) ? f : u;
          return { w: box.offsetWidth || 960, h: box.offsetHeight || 720 };
        });
        const unitsHtml = units.map((u) => u.innerHTML);
        try { viewer.destroy(); } catch (_) { /* 析构幂等 */ }
        done({
          type: 'nf-pptx-product',
          payload: { unitsHtml, slideDims, blobRewrites, extNeutralized },
        });
      } catch (e) {
        done({ type: 'nf-pptx-error', message: String(e && e.message || e) });
      }
    })();
  });
}

/** staging 帧壳页（宿主壳最小化：CSP 一行 + 一条样式 + 自包含主函数）。 */
function stageShellHtml() {
  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + STAGE_CSP + '">' +
    '<style>html,body{margin:0;padding:0;background:#fff;}#stage{width:960px;}</style>' +
    '</head><body><div id="stage"></div><script>(' + nfPptxStageMain.toString() +
    ')();<' + '/script></body></html>';
}

/** 中和产物 → 单页沙箱壳页（sandbox="" 产物帧 / 缩略图 iframe 共用；零脚本零外引）。
 *  @param {string} slideHtml
 *  @param {{w: number, h: number}} dim
 *  @param {number} scale */
export function buildSlideShell(slideHtml, dim, scale) {
  const w = Math.max(1, Math.round(dim.w * scale));
  const h = Math.max(1, Math.round(dim.h * scale));
  return '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'html,body{margin:0;padding:0;background:transparent;overflow:hidden;}' +
    '.slidebox{background:#fff;overflow:hidden;}' +
    '</style></head><body>' +
    `<div class="slidebox" style="width:${w}px;height:${h}px;">` +
    `<div style="width:${dim.w}px;height:${dim.h}px;transform:scale(${scale});transform-origin:0 0;">${slideHtml || ''}</div>` +
    '</div></body></html>';
}

/** 服务端转换腿。可用 ⇒ { blob: PDF Blob, converter, cacheHit }；不可用 ⇒ null。
 *  @param {string} absPath
 *  @returns {Promise<{blob: Blob, converter: string, cacheHit: string}|null>} */
export async function fetchConvertedPdf(absPath) {
  if (!absPath) return null;
  let ticket = '';
  try {
    const map = await mintTickets([absPath]);
    ticket = map.get(absPath) || '';
  } catch (_) { /* mintTickets 契约：绝不 reject——防御性兜底 */ }
  if (!ticket) return null;
  let resp;
  try {
    resp = await fetch('/api/nf-office?path=' + encodeURIComponent(absPath) +
      '&ticket=' + encodeURIComponent(ticket), { signal: AbortSignal.timeout(OFFICE_CONVERT_TIMEOUT_MS) });
  } catch (_) {
    return null;
  }
  if (!resp.ok) return null; // 501 converter-absent / 502 conversion-failed / 415 …
  const ctype = (resp.headers.get('content-type') || '').toLowerCase();
  const blob = await resp.blob().catch(() => null);
  if (!blob) return null;
  if (ctype.includes('pdf') || blob.type === 'application/pdf') {
    return {
      blob,
      converter: resp.headers.get('x-nf-office-converter') || '',
      cacheHit: resp.headers.get('x-nf-office-cache') || ''
    };
  }
  return null;
}

/** 纯前端静态渲染腿（路线 A staging 管线）。成功 ⇒ 中和产物；任何失败 ⇒ throw（调用方
 *  落大纲回退）。本函数自持 staging 帧 + message 监听，resolve/reject 后即清理。
 *  @param {ArrayBuffer} buf 源件字节（内部使用副本，所有权不转移）
 *  @returns {Promise<{unitsHtml: string[], slideDims: {w: number, h: number}[], blobRewrites: number, extNeutralized: number}>} */
export async function renderSlidesInStaging(buf) {
  if (buf.byteLength > MAX_RENDER_BYTES) {
    throw new Error(`presentation exceeds the ${Math.round(MAX_RENDER_BYTES / 1048576)}MB in-app render cap`);
  }
  const libSrc = await loadPptxRendererSource();

  /** @type {HTMLIFrameElement|null} */ let stageFrame = null;
  /** @type {((ev: MessageEvent) => void)|null} */ let onMessage = null;
  const cleanupStage = () => {
    if (onMessage) { window.removeEventListener('message', onMessage); onMessage = null; }
    if (stageFrame) { stageFrame.remove(); stageFrame = null; }
  };
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('render pipeline timeout 60s')), 60000);
      onMessage = (ev) => {
        if (!stageFrame || ev.source !== stageFrame.contentWindow) return;
        const m = ev.data || {};
        if (m.type === 'nf-pptx-product') { clearTimeout(timer); resolve(m.payload); }
        else if (m.type === 'nf-pptx-error') { clearTimeout(timer); reject(new Error(m.message || 'staging render failed')); }
      };
      window.addEventListener('message', onMessage);
      stageFrame = document.createElement('iframe');
      stageFrame.setAttribute('sandbox', 'allow-scripts'); // opaque origin：读不到宿主任何面
      stageFrame.title = '';
      stageFrame.setAttribute('aria-hidden', 'true');
      // 帧必须保持「被合成」（不可用 visibility:hidden / display:none——实测 app 页内
      // 隐藏帧渲染到 ~12/31 页即停滞，PptxViewer.open 的 rendercomplete 永不来，这正是
      // 路线 A 头注「重 deck staging 30s 超时」的机制）。2×2 裁切帧几何上不可见但参与
      // 合成，全 31 页 ~0.3s 渲完（2026-12-21 probe-appframe 实测 S3 变体）。
      stageFrame.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;border:0;overflow:hidden;clip-path:inset(0 0 99% 99%);pointer-events:none;';
      stageFrame.srcdoc = stageShellHtml();
      document.body.appendChild(stageFrame);
      stageFrame.addEventListener('load', () => {
        // buf 传副本（postMessage 不 transfer，父侧字节保持可用——大纲回退还要用它）
        const bufCopy = buf.slice(0);
        stageFrame.contentWindow.postMessage({ type: 'nf-pptx-render', libSrc, buf: bufCopy, placeholder: EXTERNAL_PLACEHOLDER, openOptions: {
          renderMode: 'list',
          zipLimits: {
            maxEntries: 4000, // 库推荐值（entry 数上限）；预算族两值来自 shared.js
            maxEntryUncompressedBytes: ZIP_BUDGET.maxEntryBytes,
            maxTotalUncompressedBytes: ZIP_BUDGET.maxTotalBytes,
            maxMediaBytes: ZIP_BUDGET.maxTotalBytes,
          },
          fitMode: 'none',
          width: 960,
          listOptions: { windowed: false },
          pdfjs: false, // EMF-PDF 后备腿关闭：worker-src 'none' 下也不可用，EMF 如实降级
        } }, '*');
      }, { once: true });
    });
  } finally {
    cleanupStage();
  }
}
