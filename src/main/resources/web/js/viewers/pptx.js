import { setHtmlTree } from '../dom.js';
// pptx.js — PowerPoint (.pptx) 保真查看器（office-viewer-fidelity 批 2026-12-21）。
//
// 渲染阶梯（zip 魔数 .pptx；2026-12-21 作者报障「pptx 只剩纯文字大纲」）：
//   1. 服务端 PDF 腿：GET /api/nf-office（soffice→整件 PDF，服务端缓存；absPath 在场才有）
//      → 复用 vendored pdf.js 在保真舞台内按页渲染＋真实页缩略图。转换器缺席（501，本机
//      Windows 无 soffice 的常态）⇒ 静默落下一条腿。
//   2. 前端静态渲染腿：vendored @aiden0z/pptx-renderer 经 pptxFidelity.renderSlidesInStaging
//      （路线 A 沙箱 staging 管线，作者 2026-10-06 拍板令复活）→ 保真舞台逐页产物帧＋真实
//      缩略图 iframe。零服务端依赖，objectUrl（附件预览）腿同样可用。
//   3. 大纲视图（原轻量视图，DOM 原样保留）：保真腿全败时自动回退并挂横幅明示原因；
//      也可经左下角 FAB 手动切换（回退开关）。
// 演讲备注（parsePptxDeck 从 notesSlideN.xml 抽取）与写回（POST /api/office/pptx/save-notes）
// 与渲染腿无关，全腿可用。旧版 .ppt（CFB 魔数）仍走人话占位卡。

import { escapeHtml } from '../utils.js';
import { createOfficeShell, OFFICE_FAB_ICONS, readOfficeBlob } from './officeShell.js';
import { buildSlideShell, fetchConvertedPdf, renderSlidesInStaging } from './pptxFidelity.js';
import { loadPdfJs } from './pdf.js';

function readUint16LE(u8, off) {
  return u8[off] | (u8[off + 1] << 8);
}

function readUint32LE(u8, off) {
  return (u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16) | (u8[off + 3] << 24)) >>> 0;
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function parseZipDirectory(u8) {
  let eocd = -1;
  const minOff = Math.max(0, u8.length - 65557);
  for (let i = u8.length - 22; i >= minOff; i--) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('无效的 PPTX 压缩包');

  const totalEntries = readUint16LE(u8, eocd + 10);
  const cdOffset = readUint32LE(u8, eocd + 16);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map();

  let off = cdOffset;
  for (let i = 0; i < totalEntries && off + 46 <= u8.length; i++) {
    if (readUint32LE(u8, off) !== 0x02014b50) break;
    const method = readUint16LE(u8, off + 10);
    const compSize = readUint32LE(u8, off + 20);
    const nameLen = readUint16LE(u8, off + 28);
    const extraLen = readUint16LE(u8, off + 30);
    const commentLen = readUint16LE(u8, off + 32);
    const localOff = readUint32LE(u8, off + 42);
    const name = decoder.decode(u8.subarray(off + 46, off + 46 + nameLen));
    entries.set(name, { method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntryBytes(u8, entries, name) {
  const meta = entries.get(name);
  if (!meta) return null;
  const { method, compSize, localOff } = meta;
  if (readUint32LE(u8, localOff) !== 0x04034b50) return null;
  const nameLen = readUint16LE(u8, localOff + 26);
  const extraLen = readUint16LE(u8, localOff + 28);
  const dataStart = localOff + 30 + nameLen + extraLen;
  const slice = u8.subarray(dataStart, dataStart + compSize);
  if (method === 0) return slice;
  if (method === 8) return inflateRaw(slice);
  throw new Error(`不支持的压缩方式: ${method}`);
}

async function readZipEntryText(u8, entries, name) {
  const bytes = await readZipEntryBytes(u8, entries, name);
  if (!bytes) return null;
  return new TextDecoder('utf-8').decode(bytes);
}

function resolveRelTarget(basePath, target) {
  if (!target) return '';
  if (target.startsWith('/')) return target.slice(1);
  const baseParts = basePath.split('/').slice(0, -1);
  const relParts = target.split('/');
  const out = [...baseParts];
  for (const seg of relParts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

function parseRelsXml(xmlText) {
  const map = new Map();
  if (!xmlText) return map;
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const rels = doc.getElementsByTagName('Relationship');
  for (let i = 0; i < rels.length; i++) {
    const el = rels[i];
    const id = el.getAttribute('Id') || '';
    const type = el.getAttribute('Type') || '';
    const target = el.getAttribute('Target') || '';
    if (id && target) map.set(id, { type, target });
  }
  return map;
}

function extractParagraphTexts(containerEl) {
  const paras = [];
  const pNodes = containerEl.getElementsByTagNameNS('*', 'p');
  for (let i = 0; i < pNodes.length; i++) {
    const tNodes = pNodes[i].getElementsByTagNameNS('*', 't');
    let line = '';
    for (let j = 0; j < tNodes.length; j++) {
      line += tNodes[j].textContent || '';
    }
    const trimmed = line.trim();
    if (trimmed) paras.push(trimmed);
  }
  return paras;
}

async function parsePptxDeck(arrayBuffer, objectUrls) {
  const u8 = new Uint8Array(arrayBuffer);
  const entries = parseZipDirectory(u8);

  const presXml = await readZipEntryText(u8, entries, 'ppt/presentation.xml');
  const presRelsXml = await readZipEntryText(u8, entries, 'ppt/_rels/presentation.xml.rels');
  const presRels = parseRelsXml(presRelsXml);

  let slidePaths = [];
  if (presXml) {
    const doc = new DOMParser().parseFromString(presXml, 'application/xml');
    const sldIds = doc.getElementsByTagNameNS('*', 'sldId');
    for (let i = 0; i < sldIds.length; i++) {
      const rid = sldIds[i].getAttribute('r:id') || sldIds[i].getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const rel = rid ? presRels.get(rid) : null;
      if (rel) slidePaths.push(resolveRelTarget('ppt/presentation.xml', rel.target));
    }
  }
  if (!slidePaths.length) {
    slidePaths = Array.from(entries.keys())
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/(\d+)/)?.[1] || 0);
        const nb = Number(b.match(/(\d+)/)?.[1] || 0);
        return na - nb;
      });
  }

  const slides = [];
  for (let idx = 0; idx < slidePaths.length; idx++) {
    const slidePath = slidePaths[idx];
    const slideXml = await readZipEntryText(u8, entries, slidePath);
    const slideFile = slidePath.split('/').pop();
    const relsPath = `ppt/slides/_rels/${slideFile}.rels`;
    const slideRels = parseRelsXml(await readZipEntryText(u8, entries, relsPath));

    let title = '';
    const bullets = [];
    const images = [];

    if (slideXml) {
      const doc = new DOMParser().parseFromString(slideXml, 'application/xml');
      const spNodes = doc.getElementsByTagNameNS('*', 'sp');
      for (let i = 0; i < spNodes.length; i++) {
        const sp = spNodes[i];
        const ph = sp.getElementsByTagNameNS('*', 'ph')[0];
        const phType = ph ? ph.getAttribute('type') || '' : '';
        const paras = extractParagraphTexts(sp);
        if (!paras.length) continue;
        if (!title && (phType === 'title' || phType === 'ctrTitle')) {
          title = paras.join(' ');
        } else {
          bullets.push(...paras);
        }
      }
      if (!title && bullets.length) {
        title = bullets.shift();
      }

      const blips = doc.getElementsByTagNameNS('*', 'blip');
      for (let i = 0; i < blips.length; i++) {
        const rid = blips[i].getAttribute('r:embed') || blips[i].getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed');
        const rel = rid ? slideRels.get(rid) : null;
        if (rel) {
          const mediaPath = resolveRelTarget(slidePath, rel.target);
          const imgBytes = await readZipEntryBytes(u8, entries, mediaPath);
          if (imgBytes) {
            const ext = (mediaPath.split('.').pop() || 'png').toLowerCase();
            const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext}`;
            const url = URL.createObjectURL(new Blob([imgBytes], { type: mime }));
            objectUrls.push(url);
            images.push(url);
          }
        }
      }
    }

    let notes = '';
    for (const rel of slideRels.values()) {
      if (rel.type.endsWith('/notesSlide')) {
        const notesPath = resolveRelTarget(slidePath, rel.target);
        const notesXml = await readZipEntryText(u8, entries, notesPath);
        if (notesXml) {
          const ndoc = new DOMParser().parseFromString(notesXml, 'application/xml');
          const spNodes = ndoc.getElementsByTagNameNS('*', 'sp');
          for (let i = 0; i < spNodes.length; i++) {
            const ph = spNodes[i].getElementsByTagNameNS('*', 'ph')[0];
            if (ph && ph.getAttribute('type') === 'body') {
              notes = extractParagraphTexts(spNodes[i]).join('\n');
              break;
            }
          }
          if (!notes && spNodes.length > 1) {
            notes = extractParagraphTexts(spNodes[1]).join('\n');
          }
        }
        break;
      }
    }

    slides.push({
      index: idx + 1,
      title: title || `第 ${idx + 1} 页`,
      bullets,
      images,
      notes
    });
  }

  return slides;
}

/** 保真舞台 contain 适配：dim → 目标盒像素（父容器可用区内最大等比盒）。
 *  @param {HTMLElement} stageEl
 *  @param {{w: number, h: number}} dim */
function fitSlideBox(stageEl, dim) {
  const availW = Math.max(80, stageEl.clientWidth || 0);
  const availH = Math.max(60, stageEl.clientHeight || 0);
  const scale = Math.min(availW / dim.w, availH / dim.h);
  return {
    w: Math.max(1, Math.round(dim.w * scale)),
    h: Math.max(1, Math.round(dim.h * scale)),
    scale
  };
}

export async function viewPptx(pane, ctx) {
  const { absPath, fileName, size, objectUrl, readOnly } = ctx;
  const objectUrls = [];

  setHtmlTree(pane, '<div class="canvas-md-viewer cv-safe-pad" data-cv-hint="loading">加载 PPT 幻灯片中…</div>');

  const blob = await readOfficeBlob(pane, { absPath, objectUrl });
  const buf = await blob.arrayBuffer();
  const magic = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const isZip = magic[0] === 0x50 && magic[1] === 0x4b;

  if (!isZip) {
    const shell = createOfficeShell(pane, {
      fmt: 'pptx',
      badge: 'PPT',
      badgeClass: 'badge-pptx',
      fileName: fileName || 'presentation.ppt',
      absPath,
      readOnly: true
    });
    setHtmlTree(shell.mainEl, `<div class="ppt-workspace"><div class="ppt-stage-col"><div class="ppt-slide-frame"><div class="ppt-slide-title">${escapeHtml(fileName || 'presentation.ppt')}</div><div class="ppt-slide-body"><p class="ppt-empty-hint">旧版 .ppt 二进制格式暂不支持内嵌预览，请使用右上角「打开方式」在本地 PowerPoint / WPS 中打开查看。</p></div></div></div></div>`);
    shell.setFabItems([]);
    return;
  }

  const slides = await parsePptxDeck(buf, objectUrls);
  if (!slides.length) {
    slides.push({ index: 1, title: fileName || '空演示文稿', bullets: ['此演示文稿暂无幻灯片内容'], images: [], notes: '' });
  }

  const canEdit = !readOnly && !!absPath;
  const shell = createOfficeShell(pane, {
    fmt: 'pptx',
    badge: 'PPTX',
    badgeClass: 'badge-pptx',
    fileName: fileName || 'presentation.pptx',
    absPath,
    readOnly: !canEdit,
    openWithSide: 'right',
    onRefresh: () => viewPptx(pane, ctx)
  });

  const prevCleanup = pane._officeShellCleanup;
  /** @type {(() => void)[]} */
  const fidelityDisposers = [];
  pane._officeShellCleanup = () => {
    fidelityDisposers.forEach((fn) => {
      try { fn(); } catch {}
    });
    objectUrls.forEach((u) => {
      try { URL.revokeObjectURL(u); } catch {}
    });
    if (typeof prevCleanup === 'function') prevCleanup();
  };

  // ── 壳骨架：缩略图抽屉 + 舞台列（大纲容器与保真容器并存，按 viewMode 切换显隐）──
  const workspace = document.createElement('div');
  workspace.className = 'ppt-workspace';

  const thumbsDrawer = document.createElement('aside');
  thumbsDrawer.className = 'ppt-thumbs-drawer nf-glass';
  thumbsDrawer.setAttribute('aria-label', '幻灯片缩略图目录');
  setHtmlTree(thumbsDrawer, `
    <div class="ppt-thumbs-header">
      <span>幻灯片目录</span>
      <span class="ppt-count-badge">1 / ${slides.length}</span>
    </div>
    <div class="ppt-thumb-list"></div>
  `);

  const stageCol = document.createElement('div');
  stageCol.className = 'ppt-stage-col';

  const modeBanner = document.createElement('div');
  modeBanner.className = 'ppt-mode-banner nf-glass';
  modeBanner.hidden = true;

  const slideFrame = document.createElement('div');
  slideFrame.className = 'ppt-slide-frame is-outline';
  setHtmlTree(slideFrame, `
    <div class="ppt-slide-outline">
      <div>
        <div class="ppt-slide-kicker"></div>
        <h2 class="ppt-slide-title"></h2>
      </div>
      <div class="ppt-slide-body"></div>
    </div>
    <div class="ppt-frame-stage"></div>
    <div class="ppt-slide-footer">
      <span class="ppt-slide-docname"></span>
      <div class="ppt-slide-pager">
        <button class="ppt-pager-btn" type="button" data-ppt-nav="prev" aria-label="上一页" title="上一页">‹</button>
        <span class="ppt-slide-page"></span>
        <button class="ppt-pager-btn" type="button" data-ppt-nav="next" aria-label="下一页" title="下一页">›</button>
      </div>
    </div>
  `);

  const notesBar = document.createElement('div');
  notesBar.className = 'ppt-notes-bar nf-glass';
  setHtmlTree(notesBar, `
    <span class="ppt-notes-label">演讲备注</span>
    <textarea class="ppt-notes-input" rows="2" placeholder="点击输入当前页演讲备注…" ${canEdit ? '' : 'readonly'}></textarea>
  `);

  stageCol.append(modeBanner, slideFrame, notesBar);
  workspace.append(thumbsDrawer, stageCol);
  shell.mainEl.appendChild(workspace);

  const countBadge = thumbsDrawer.querySelector('.ppt-count-badge');
  const thumbList = thumbsDrawer.querySelector('.ppt-thumb-list');
  const kickerEl = slideFrame.querySelector('.ppt-slide-kicker');
  const titleEl = slideFrame.querySelector('.ppt-slide-title');
  const bodyEl = slideFrame.querySelector('.ppt-slide-body');
  const frameStage = /** @type {HTMLElement} */ (slideFrame.querySelector('.ppt-frame-stage'));
  const docNameEl = slideFrame.querySelector('.ppt-slide-docname');
  const pageEl = slideFrame.querySelector('.ppt-slide-page');
  const prevPageBtn = slideFrame.querySelector('[data-ppt-nav="prev"]');
  const nextPageBtn = slideFrame.querySelector('[data-ppt-nav="next"]');
  const notesInput = notesBar.querySelector('.ppt-notes-input');

  let currentIdx = 0;
  let showThumbs = true;
  let showNotes = true;
  const dirtyNotes = {};

  // ── 保真腿状态 ──
  // fidelity: null=生成中 | {kind:'slides', unitsHtml, slideDims} | {kind:'pdf', pdfDoc, pageCount, pageRatio}
  // fidelityError: 非空 = 两条保真腿全败（大纲回退 + 横幅明示）
  /** @type {{kind: string, unitsHtml?: string[], slideDims?: {w: number, h: number}[], pdfDoc?: any, pageCount?: number, pageRatio?: number}|null} */
  let fidelity = null;
  let fidelityError = '';
  let bootPhase = '';
  let viewMode = 'fidelity'; // 'fidelity' | 'outline'（保真腿全败时自动落 outline）

  const bootEpoch = { current: 0 };
  async function bootFidelity() {
    const epoch = ++bootEpoch.current;
    const alive = () => epoch === bootEpoch.current && pane.isConnected;
    // 腿 1：服务端 PDF（absPath 在场才有；缺席/失败 ⇒ null，静默落腿 2）
    if (absPath) {
      bootPhase = '正在生成保真预览（首次转换较慢，完成后有缓存）…';
      renderStage();
      const conv = await fetchConvertedPdf(absPath);
      if (!alive()) return;
      if (conv) {
        try {
          const pdfjsLib = await loadPdfJs();
          if (!alive()) return;
          const data = await conv.blob.arrayBuffer();
          const pdfDoc = await pdfjsLib.getDocument({ data }).promise;
          if (!alive()) { try { pdfDoc.destroy(); } catch {} return; }
          const p1 = await pdfDoc.getPage(1);
          const vp = p1.getViewport({ scale: 1 });
          fidelity = { kind: 'pdf', pdfDoc, pageCount: pdfDoc.numPages, pageRatio: vp.height / vp.width };
          bootPhase = '';
          renderAll();
          return;
        } catch (e) {
          if (!alive()) return;
          // PDF 腿产物不可渲染 → 记因，落腿 2
          fidelityError = 'PDF 预览不可用（' + String((e && e.message) || e) + '）';
        }
      }
    }
    // 腿 2：前端静态渲染（vendored renderer，staging 沙箱管线）
    bootPhase = '正在渲染幻灯片…';
    renderStage();
    try {
      const product = await renderSlidesInStaging(buf);
      if (!alive()) return;
      if (!product.slideDims.length) throw new Error('renderer produced no slides');
      fidelity = { kind: 'slides', unitsHtml: product.unitsHtml, slideDims: product.slideDims };
      bootPhase = '';
      fidelityError = ''; // PDF 腿的失败因随腿 2 成功作废（无横幅）
      renderAll();
      return;
    } catch (e) {
      if (!alive()) return;
      fidelityError = '保真预览不可用（' + String((e && e.message) || e) + '），已显示大纲视图';
    }
    bootPhase = '';
    if (viewMode === 'fidelity') viewMode = 'outline';
    renderAll();
  }

  // ── 大纲正文渲染（原轻量视图原样保留；标题头已上移 renderStage，两模式常驻）──
  function renderOutlineStage() {
    const s = slides[currentIdx];
    let bodyHtml = '';
    if (s.bullets.length) {
      bodyHtml += '<ul class="ppt-bullets">' + s.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('') + '</ul>';
    }
    if (s.images.length) {
      bodyHtml += '<div class="ppt-media-row">' + s.images.map((u) => `<img src="${u}" alt="" />`).join('') + '</div>';
    }
    if (!bodyHtml) {
      bodyHtml = '<p class="ppt-empty-hint">（当前页无正文文本）</p>';
    }
    setHtmlTree(bodyEl, bodyHtml);
  }

  // ── 保真舞台：pdf 腿 = canvas 按页渲染；slides 腿 = 产物帧 srcdoc ──
  let pdfStageToken = 0;
  async function renderPdfStage() {
    const token = ++pdfStageToken;
    const doc = fidelity && fidelity.pdfDoc;
    if (!doc) return;
    try {
      const page = await doc.getPage(currentIdx + 1);
      if (token !== pdfStageToken || !pane.isConnected) return;
      const vp0 = page.getViewport({ scale: 1 });
      const box = fitSlideBox(frameStage, { w: vp0.width, h: vp0.height });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: box.scale * dpr });
      setHtmlTree(frameStage, '');
      const canvas = document.createElement('canvas');
      canvas.className = 'ppt-pdf-canvas';
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      canvas.style.width = box.w + 'px';
      canvas.style.height = box.h + 'px';
      frameStage.appendChild(canvas);
      const cctx = canvas.getContext('2d');
      if (cctx) await page.render({ canvasContext: cctx, viewport: vp }).promise;
    } catch (_) { /* 单页渲染失败：保留空舞台，不拖垮翻页 */ }
  }

  function renderSlidesStage() {
    const dims = (fidelity && fidelity.slideDims) || [];
    const units = (fidelity && fidelity.unitsHtml) || [];
    const dim = dims[currentIdx] || dims[0];
    if (!dim) return;
    const box = fitSlideBox(frameStage, dim);
    setHtmlTree(frameStage, '');
    const frameBox = document.createElement('div');
    frameBox.className = 'ppt-frame-box';
    frameBox.style.width = box.w + 'px';
    frameBox.style.height = box.h + 'px';
    const prodFrame = document.createElement('iframe');
    prodFrame.className = 'ppt-frame-product';
    prodFrame.setAttribute('sandbox', '');
    prodFrame.setAttribute('title', `${fileName || 'presentation'} — 第 ${currentIdx + 1} 页`);
    frameBox.appendChild(prodFrame);
    frameStage.appendChild(frameBox);
    prodFrame.srcdoc = buildSlideShell(units[currentIdx] || '', dim, box.scale);
  }

  function renderStage() {
    thumbsDrawer.hidden = !showThumbs;
    notesBar.hidden = !showNotes;
    docNameEl.textContent = fileName || 'presentation.pptx';
    pageEl.textContent = `第 ${currentIdx + 1} 页 / 共 ${slides.length} 页`;
    if (prevPageBtn) prevPageBtn.disabled = currentIdx <= 0;
    if (nextPageBtn) nextPageBtn.disabled = currentIdx >= slides.length - 1;
    const s = slides[currentIdx];
    notesInput.value = s.notes || '';
    countBadge.textContent = `${currentIdx + 1} / ${slides.length}`;

    // 标题头两模式常驻：基线轻量视图 .ppt-slide-title 恒填当前页标题，既有回归
    // （light-office-e2e / office-viewers-objecturl）取它断言——保真腿不能开天窗。
    kickerEl.textContent = `SLIDE ${String(currentIdx + 1).padStart(2, '0')}`;
    titleEl.textContent = s.title;

    const fidelityActive = viewMode === 'fidelity';
    slideFrame.classList.toggle('is-fidelity', fidelityActive);
    slideFrame.classList.toggle('is-outline', !fidelityActive);
    // 大纲正文显隐走 is-fidelity 类（split.css）：.ppt-slide-body 自带 display:flex，
    // 会压过 UA [hidden]——同 frame-stage 陷阱，hidden 属性撑不住。
    if (!fidelityActive) {
      setHtmlTree(frameStage, '');
      renderOutlineStage();
      return;
    }
    if (!fidelity) {
      // 生成中：舞台挂等待读数（bootPhase 逐腿刷新）
      setHtmlTree(frameStage, `<div class="ppt-frame-pending">${escapeHtml(bootPhase || '正在准备保真预览…')}</div>`);
      return;
    }
    if (fidelity.kind === 'pdf') renderPdfStage();
    else renderSlidesStage();
  }

  // ── 缩略图：大纲腿 = 原文字 mini；保真腿 = 真实缩略图（iframe / 页渲染 dataURL），IO 懒挂 ──
  let thumbObserver = null;
  function tearDownThumbs() {
    if (thumbObserver) { try { thumbObserver.disconnect(); } catch {} thumbObserver = null; }
  }
  fidelityDisposers.push(tearDownThumbs);

  function mountShot(item, idx) {
    const shot = item.querySelector('.ppt-thumb-shot');
    if (!shot || shot.dataset.mounted) return;
    shot.dataset.mounted = '1';
    const boxW = Math.max(60, shot.clientWidth || 0);
    if (fidelity && fidelity.kind === 'slides') {
      const dim = fidelity.slideDims[idx] || fidelity.slideDims[0];
      const units = fidelity.unitsHtml;
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', '');
      frame.setAttribute('title', `第 ${idx + 1} 页缩略图`);
      frame.setAttribute('tabindex', '-1');
      frame.style.cssText = `border:0;display:block;width:100%;height:100%;pointer-events:none;`;
      shot.appendChild(frame);
      // 等盒子有宽度再灌 srcdoc（首帧可能尚未布局）
      requestAnimationFrame(() => {
        const w = Math.max(60, shot.clientWidth || boxW);
        frame.srcdoc = buildSlideShell(units[idx] || '', dim, w / dim.w);
      });
    } else if (fidelity && fidelity.kind === 'pdf') {
      const doc = fidelity.pdfDoc;
      // 生命周期哨兵用 shot.isConnected（不用全局 token：每枚缩略各自挂载一次，
      // dataset.mounted 防重入；dispose 后 pdfDoc.destroy 会让在飞 render 自然 reject）。
      void (async () => {
        try {
          const page = await doc.getPage(idx + 1);
          if (!shot.isConnected || !pane.isConnected) return;
          const vp0 = page.getViewport({ scale: 1 });
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const vp = page.getViewport({ scale: (boxW / vp0.width) * dpr });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const cctx = canvas.getContext('2d');
          if (!cctx) return;
          await page.render({ canvasContext: cctx, viewport: vp }).promise;
          if (!shot.isConnected || !pane.isConnected) return;
          const img = document.createElement('img');
          img.alt = `第 ${idx + 1} 页缩略图`;
          img.src = canvas.toDataURL('image/png');
          shot.appendChild(img);
        } catch (_) { /* 单页缩略失败 / dispose 摧毁 doc → 留空盒 */ }
      })();
    }
  }

  function renderThumbs() {
    tearDownThumbs();
    setHtmlTree(thumbList, '');
    const fidelityShots = !!fidelity && viewMode === 'fidelity';
    slides.forEach((slide, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ppt-thumb-item' + (idx === currentIdx ? ' is-active' : '');
      if (fidelityShots) {
        // 盒比例 = 页比例（slides 腿用该页 dim；pdf 腿用首页 viewport 比，缺省 16:9）
        let ratioStyle = 'aspect-ratio:16 / 9;';
        if (fidelity.kind === 'slides') {
          const dim = fidelity.slideDims[idx] || fidelity.slideDims[0];
          if (dim) ratioStyle = `aspect-ratio:${dim.w} / ${dim.h};`;
        } else if (fidelity.kind === 'pdf' && fidelity.pageRatio) {
          ratioStyle = `aspect-ratio:${(1 / fidelity.pageRatio).toFixed(4)};`;
        }
        setHtmlTree(btn, `
          <div class="ppt-thumb-shot" style="${ratioStyle}"></div>
          <div class="ppt-thumb-label"><span>第 ${idx + 1} 页</span></div>
        `);
      } else {
        setHtmlTree(btn, `
          <div class="ppt-thumb-mini">
            <div class="ppt-thumb-mini-title">${escapeHtml(slide.title)}</div>
            <div class="ppt-thumb-mini-lines">
              <div class="ppt-thumb-mini-bar" style="width:82%"></div>
              <div class="ppt-thumb-mini-bar" style="width:58%"></div>
            </div>
          </div>
          <div class="ppt-thumb-label"><span>第 ${idx + 1} 页</span></div>
        `);
      }
      btn.addEventListener('click', () => {
        goTo(idx);
      });
      thumbList.appendChild(btn);
    });

    if (fidelityShots) {
      if (typeof IntersectionObserver === 'function') {
        thumbObserver = new IntersectionObserver((entries) => {
          for (const en of entries) {
            if (!en.isIntersecting) continue;
            const item = /** @type {HTMLElement} */ (en.target);
            const idx = Number(item.dataset.thumbIdx || '-1');
            if (idx >= 0) mountShot(item, idx);
            thumbObserver.unobserve(item);
          }
        }, { root: thumbsDrawer, rootMargin: '240px' });
      }
      Array.from(thumbList.children).forEach((item, idx) => {
        const el = /** @type {HTMLElement} */ (item);
        el.dataset.thumbIdx = String(idx);
        if (thumbObserver) thumbObserver.observe(el);
        else mountShot(el, idx);
      });
    }
  }

  function renderBanner() {
    if (fidelityError && viewMode === 'outline') {
      modeBanner.textContent = fidelityError;
      modeBanner.hidden = false;
    } else {
      modeBanner.hidden = true;
    }
  }

  function renderAll() {
    renderStage();
    renderThumbs();
    renderBanner();
    renderFab();
  }

  /** 翻页：只重渲舞台 + 高亮/滚动当前缩略图（不重建缩略图列表——保真缩略图是
   *  真实渲染产物，全量重建既闪又重）。 */
  function goTo(idx) {
    const clamped = Math.max(0, Math.min(slides.length - 1, idx));
    currentIdx = clamped;
    renderStage();
    Array.from(thumbList.children).forEach((item, i) => {
      item.classList.toggle('is-active', i === currentIdx);
      if (i === currentIdx) item.scrollIntoView({ block: 'nearest' });
    });
  }

  async function saveNotes() {
    if (!canEdit) return;
    const keys = Object.keys(dirtyNotes);
    if (!keys.length) {
      shell.showToast('当前没有待保存的备注修改');
      return;
    }
    try {
      const resp = await fetch('/api/office/pptx/save-notes', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: absPath,
          expectedMtimeMs: shell.getMtime() || undefined,
          notes: dirtyNotes
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 409) {
        shell.showConflictBanner(data?.currentMtimeMs || 0);
        shell.showToast('外部文件已更新，请先选择重新加载或保留当前');
        return;
      }
      if (!resp.ok) {
        shell.showToast(data?.message || data?.error || '保存备注失败');
        return;
      }
      keys.forEach((k) => delete dirtyNotes[k]);
      if (data?.mtimeMs) shell.setMtime(data.mtimeMs);
      shell.setDirty(false);
      renderFab();
      shell.showToast('已保存演讲备注');
    } catch {
      shell.showToast('保存备注请求失败');
    }
  }

  function renderFab() {
    const leftItems = [
      {
        family: 'nf-pptx-slides-fab',
        iconHtml: OFFICE_FAB_ICONS.slides,
        title: showThumbs ? '隐藏幻灯片目录' : '展开幻灯片目录',
        active: showThumbs,
        onClick: () => {
          showThumbs = !showThumbs;
          renderStage();
          renderFab();
        }
      },
      {
        family: 'nf-office-toolbox-fab',
        iconHtml: OFFICE_FAB_ICONS.notes,
        title: showNotes ? '隐藏演讲备注' : '展开演讲备注',
        active: showNotes,
        onClick: () => {
          showNotes = !showNotes;
          renderStage();
          renderFab();
        }
      }
    ];
    // 回退开关挂右侧胶囊组（renderPillGroup 每侧 ≤2 枚是既定纪律——左组已被
    // 目录/备注占满；右组 canEdit 时 [开关, 保存]，只读腿 [开关]）。
    // 保真腿就绪后可手动切大纲 / 切保真（保真全败时无此项——已回退并横幅明示）。
    const modeToggle = fidelity
      ? {
          family: 'nf-office-toolbox-fab',
          iconHtml: viewMode === 'fidelity' ? OFFICE_FAB_ICONS.format : OFFICE_FAB_ICONS.preview,
          title: viewMode === 'fidelity' ? '切换大纲视图' : '切换保真视图',
          active: false,
          onClick: () => {
            viewMode = viewMode === 'fidelity' ? 'outline' : 'fidelity';
            currentIdx = Math.min(currentIdx, slides.length - 1);
            renderAll();
          }
        }
      : null;
    const rightItems = [
      modeToggle,
      ...(canEdit
        ? [
            {
              family: 'nf-office-toolbox-fab',
              iconHtml: OFFICE_FAB_ICONS.save,
              title: '保存演讲备注',
              primary: Object.keys(dirtyNotes).length > 0,
              onClick: saveNotes
            }
          ]
        : [])
    ];
    shell.setFabItems(leftItems, rightItems);
  }

  if (prevPageBtn) {
    prevPageBtn.addEventListener('click', () => {
      if (currentIdx > 0) goTo(currentIdx - 1);
    });
  }
  if (nextPageBtn) {
    nextPageBtn.addEventListener('click', () => {
      if (currentIdx < slides.length - 1) goTo(currentIdx + 1);
    });
  }

  if (canEdit) {
    notesInput.addEventListener('input', () => {
      const val = notesInput.value;
      slides[currentIdx].notes = val;
      dirtyNotes[String(currentIdx + 1)] = val;
      shell.setDirty(true);
      renderFab();
    });
  }

  // 舞台尺寸变化 → 重算 contain 盒（raf 去抖）
  let resizeRaf = 0;
  let stageRO = null;
  if (typeof ResizeObserver === 'function') {
    stageRO = new ResizeObserver(() => {
      if (!pane.isConnected || viewMode !== 'fidelity' || !fidelity) return;
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => renderStage());
    });
    stageRO.observe(frameStage);
  }
  fidelityDisposers.push(() => {
    cancelAnimationFrame(resizeRaf);
    if (stageRO) { try { stageRO.disconnect(); } catch {} stageRO = null; }
    pdfStageToken++;
  });

  // PDF 文档句柄随壳清理销毁
  fidelityDisposers.push(() => {
    if (fidelity && fidelity.pdfDoc) {
      try { fidelity.pdfDoc.destroy(); } catch {}
    }
    fidelity = null;
  });

  renderAll();
  void bootFidelity();
}

export function disposePptx(pane) {
  if (typeof pane?._officeShellCleanup === 'function') {
    try { pane._officeShellCleanup(); } catch {}
    pane._officeShellCleanup = null;
  }
}

export default {
  name: 'pptx',
  label: 'PPT 演示文稿',
  extensions: ['.ppt', '.pptx'],
  binary: true,
  priority: 100,
  render: viewPptx,
  dispose: disposePptx
};
