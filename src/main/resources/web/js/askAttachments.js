import { setHtmlTree } from './dom.js';
// askAttachments.js — AskUser 卡片作用域的**答复附件**面（askuser-dragdrop 实施批
// 2026-10-19，批 #551；设计稿 = 20261019_askuser-dragdrop-design，作者三修正后实施）。
//
// 入口纪律（作者修正①②，推翻设计稿「附件与选项共存」推荐）：
//   · **只给开放题**：卡内全部题都带 options（选择题卡）⇒ 不渲染任何附件入口；
//     至少一道开放题（无 options）才挂附件区。
//   · **不支持附件的场景一律静默隐藏**：secret 卡（fail-closed）、dirPicker 卡
//     （答案只由选择面写入）、选择题卡、已终结卡——无按钮、无禁用态、无提示、
//     无拒绝反馈；拖拽/粘贴落在这类卡上零动作（只 preventDefault 防浏览器开门）。
//     服务端（上传端点 403 / 答案侧终验）仍保留 fail-closed 校验——纵深防御。
//   · **多文件真支持**（作者修正③）：拖入一次多件、粘贴一次多件、点选多选，
//     全部逐件入队（≤9 个/卡、单文件 ≤100MB——与后端同一口径的客户端预检）。
//
// 上传时机 = 拖入即传（设计稿 §2.6）：XHR（带上传进度）POST
// /api/askuser/attachments?requestId=…，发送帧只带已落盘引用（path/sha256/size/mime）。
// 失败 chip：红描边 + 重试钮；上传中 chip：进度条 + 百分比，发送钮置灰显示上传中。
// 移除 = abort（上传中的 XHR 一并掐断）；已发送卡无 ×。
// 样式全部 inline（本批不动任何 CSS 文件——renderAskAttachments 先例同一纪律）。

import { t } from './i18n.js';
import { isMobileLayer } from './mobile/popSheet.js';
import { openMediaDirect } from './mediaOpenRoute.js';
import { extractClipboardFiles, extractClipboardImageSources, pasteLandingElement } from './input/pasteDrop.js';
// copied-image-message 批（2026-12-21）：复制会话带图消息 → 剪贴板无 Files 项的
// 图片恢复腿（与主会话同一实现，见 input/clipboardImages.js）。
import { attachClipboardImageSources } from './input/clipboardImages.js';
import { renderAttachmentFace, attachmentRemoveButton, attachmentProgressRing, updateAttachmentProgressRing } from './chat/attachmentFace.js';
import { uiBridge } from './state.js';

const MAX_FILES = 9;
const MAX_BYTES = 100 * 1024 * 1024; // 100MB（与后端 MaxAttachmentBytes 同值口径）

/** 活卡注册表：document 级 paste 监听按 hover/focus 派发到唯一目标卡。 */
const liveCards = new Set();
let pasteListenerInstalled = false;

function installPasteListener() {
  if (pasteListenerInstalled) return;
  pasteListenerInstalled = true;
  // 捕获相位：先于主输入框的 document 级 paste 监听判定落点，命中活卡即独占这次粘贴，
  // 避免剪贴板图片被主输入框先收走（#5181）。
  document.addEventListener('paste', (e) => {
    if (e.defaultPrevented) return;
    const landing = pasteLandingElement(e);
    if (uiBridge.isInsideAskDock?.(landing) || uiBridge.isInsideAskDock?.(e.target)
      || (landing instanceof Element && landing.closest('.selection-dock'))) return;
    if (!liveCards.size) return;
    // 自清：卡已被替换/移除（reclaimAskUserCards / closeAskUserCard 走 DOM 移除，
    // 不逐个调 destroy）⇒ 断连卡就地出册，注册表不随会话时长泄漏。
    [...liveCards].forEach(c => { if (!c.box.isConnected) liveCards.delete(c); });
    if (!liveCards.size) return;
    const cardOf = (el) => (el instanceof Element
      ? [...liveCards].find(c => c.box === el.closest('.option-box'))
      : null);
    const target =
      cardOf(landing) ||
      cardOf(document.activeElement) ||
      [...liveCards].find(c => c.box.matches(':hover'));
    if (!target) return;
    const files = extractClipboardFiles(e);
    if (files.length) {
      e.preventDefault(); // 命中活卡（焦点/选区或悬停）⇒ 文件进附件管线
      e.stopPropagation(); // 主输入框的 document 级监听不得二次消费
      enqueueFiles(target, files);
      return;
    }
    // copied-image-message 批（2026-12-21）：复制带图会话消息 = 无 Files 项但
    // text/html 带内容图 ⇒ 取字节入答复附件管线（enqueueFiles 单点）。正文同时
    // 在场且卡内没有答复输入可落面时放弃拦截（文本照常默认粘贴，不开「丢文换图」
    // 的口子）；纯图粘贴才全拦。
    const sources = extractClipboardImageSources(e);
    if (!sources.length) return; // 文本粘贴走浏览器默认，不拦（设计稿 §2.4）
    const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    const answerInput = target.box.querySelector('textarea, input[type="text"]');
    if (text.trim() && !answerInput) return;
    e.preventDefault();
    e.stopPropagation();
    void attachClipboardImageSources({
      sources,
      text,
      input: answerInput,
      onFiles: (file) => enqueueFiles(target, [file]),
      onError: (msg) => toast(msg),
    });
  }, true);
}

/** 卡是否可以有附件入口（修正①②的单一判据；渲染与拖拽 armed 共用）。 */
export function answerAttachmentsAllowed(questions) {
  if (!Array.isArray(questions) || questions.length === 0) return false;
  if (questions.some(q => q && q.secret === true)) return false; // secret 卡 fail-closed
  if (questions.some(q => q && q.merge)) return false; // structured answers cannot be replaced by attachments
  if (questions.some(q => q && q.dirPicker === true)) return false; // 选择面写入的卡不带
  // 至少一道开放题（无 options）——选择题卡不显示入口（修正①）。
  return questions.some(q => q && !(q.options && q.options.length > 0));
}

function toast(msg, type) {
  window.__showToast?.(msg, type || 'error');
}

const SVG_PAPERCLIP =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
const SVG_IMAGE =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>';

/**
 * Open the preview of one reply attachment through the shared attachment routes: the system viewer on the
 * mobile layer, a Canvas tab on desktop. The bytes are the File the user picked, which is still in memory
 * whether or not the upload has finished. A type nothing can render is reported, never ignored.
 * @param {{requestId: string}} c
 * @param {{name: string, size: number, file: File}} item
 */
function openReplyAttachment(c, item) {
  const failed = () => toast(t('messages.attachPreviewFailed'));
  if (item.file && /^(image|video|audio)\//.test(String(item.file.type || ''))) {
    const kind = item.file.type.split('/')[0];
    import('./lightbox.js').then(lb => {
      if (!lb.openImageGallery([{ kind, name: item.name, blob: item.file }], 0)) failed();
    }).catch(failed);
    return;
  }
  if (isMobileLayer()) {
    // mobile-image-lightbox 批（2026-11-17 作者令「手机端点图片…像微信那样的弹窗
    // 就行了」）：图片改开应用内画廊（字节 = 手上的同一枚 File，objectURL 生命
    // 周期归画廊统一回收）；其他类型照旧系统直开。
    if (item.file && String(item.file.type || '').startsWith('image/')) {
      import('./lightbox.js')
        .then((lb) => { if (!lb.openImageGallery([{ kind: 'image', name: item.name, blob: item.file }], 0)) failed(); })
        .catch(failed);
      return;
    }
    void openMediaDirect({ blob: item.file, name: item.name }).then((ok) => { if (!ok) failed(); }, failed);
    return;
  }
  void import('./attachmentPreview.js')
    .then((preview) => preview.previewBlob({
      id: 'askreply:' + c.requestId + ':' + item.name + ':' + item.size,
      title: item.name,
      blob: item.file,
      fileName: item.name,
    }))
    .then((outcome) => {
      if (outcome === 'unsupported') toast(t('messages.attachPreviewUnsupported', { name: item.name }));
      else if (outcome !== 'ok') failed();
    })
    .catch(failed);
}

// ---- chip 管线（多文件：逐件独立入队——修正③）----
// 模块级（2026-10-19 W1-W3 修复）：原嵌在 mountAnswerAttachments 闭包内，
// document 级 paste 监听引用不到 ⇒ 运行时 ReferenceError（checkJs TS2304 同根因）。
// 下列函数本就全参数化（ctx 显式传参、零闭包捕获），整链提升即对齐作用域，行为不变。
function enqueueFiles(c, files) {
  if (c.locked || !files || !files.length) return;
  let changed = false;
  for (const file of files) {
    if (c.items.length >= MAX_FILES) {
      toast(t('askUser.attachTooMany', { n: String(MAX_FILES) }));
      break;
    }
    if (file.size > MAX_BYTES) {
      toast(t('askUser.attachTooLarge', { name: file.name }));
      continue;
    }
    if (c.items.some(i => i.name === file.name && i.size === file.size)) {
      toast(t('askUser.attachDuplicate', { name: file.name }), 'info');
      continue;
    }
    addChip(c, file);
    changed = true;
  }
  if (changed) c.onChange();
}

const ATTACH_REASON_KEYS = {
  ASKUSER_ATTACH_AUTH_REQUIRED: 'askUser.attachAuthRequired',
  ASKUSER_CARD_NOT_LIVE: 'askUser.attachCardClosed',
  ASKUSER_ATTACH_SECRET_CARD: 'askUser.attachNotAllowed',
  ASKUSER_ATTACH_TOO_MANY: 'askUser.attachLimitReached',
  ASKUSER_ATTACH_TOO_LARGE: 'askUser.attachFileTooLarge',
  ASKUSER_ATTACH_BUSY: 'askUser.attachBusy',
  ASKUSER_ATTACH_IO: 'askUser.attachServerError',
  Unauthorized: 'askUser.attachAuthRequired',
};

function addChip(c, file) {
  const item = {
    name: file.name,
    size: file.size,
    mime: file.type || 'application/octet-stream',
    file, // File 本体（重试复用同一引用）
    status: 'uploading',
    pct: 0,
    xhr: null,
    path: null,
    sha256: '',
    seq: 0,
    localUrl: null,
    errorCode: null,
    face: null,
    ring: null,
  };
  c.items.push(item);

  // The preview control is the button around the face; the chip itself is only a group. The remove and retry
  // controls therefore do not sit inside another interactive element (the children of a button are presentational for
  // assistive technology, so controls nested in one would be lost to it).
  const previewBtn = document.createElement('button');
  previewBtn.type = 'button';
  previewBtn.className = 'ask-answer-attach-open';
  previewBtn.setAttribute('aria-label', t('askUser.attachmentPreview', { name: file.name }));
  const chip = document.createElement('div');
  chip.className = 'ask-answer-attach-chip';
  // Not a tab stop of its own: the preview button is the control for the chip's action, and a focusable group that
  // does nothing on Enter would be a dead stop in front of it.
  chip.setAttribute('role', 'group');
  chip.setAttribute('aria-label', file.name);
  chip.dataset.uploadState = 'uploading';
  // A click anywhere on the chip opens the attachment, except on its own remove and retry controls.
  chip.addEventListener('click', (e) => {
    const control = e.target instanceof Element ? e.target.closest('button') : null;
    if (control && control !== previewBtn) return;
    openReplyAttachment(c, item);
  });

  const isImage = (item.mime || '').startsWith('image/');
  if (isImage) {
    try { item.localUrl = URL.createObjectURL(file); } catch { /* ignore */ }
  }
  const face = renderAttachmentFace(
    { name: file.name, mime: item.mime, ...(item.localUrl ? { src: item.localUrl } : {}) },
    // 外层 previewBtn（button.ask-answer-attach-open）就是这枚芯片的预览控件：
    // 关闭单源默认激活，避免嵌套交互控件与双开（打开动作仍走 openReplyAttachment
    // 的同一灯箱/预览路径）。
    { iconOnly: true, activate: false },
  );
  previewBtn.appendChild(face);

  const rm = attachmentRemoveButton(() => removeChip(c, item), t('askUser.removeAttachment', { name: file.name }));
  rm.classList.add('ask-answer-attach-rm');

  // 视觉隐藏的真文件名（供读屏与结构断言；面上与主会话一致只留缩略图/类型图标）。
  const srName = document.createElement('span');
  srName.className = 'ask-answer-attach-name bg-row-sr';
  srName.textContent = file.name;

  chip.append(previewBtn, rm, srName);
  c.els.chips.appendChild(chip);
  item.chip = chip;
  item.face = face;

  upload(c, item);
  refreshHead(c);
}

function removeChip(c, item) {
  if (c.locked) return;
  if (item.xhr) {
    try { item.xhr.abort(); } catch { /* already done */ }
  }
  if (item.localUrl) URL.revokeObjectURL(item.localUrl);
  if (item.chip) item.chip.remove();
  c.items = c.items.filter(i => i !== item);
  refreshHead(c);
  c.onChange();
}

function refreshHead(c) {
  const n = c.items.length;
  c.els.headCount.textContent = n ? n + ' / ' + MAX_FILES : '';
  c.els.emptyBtn.style.display = n ? 'none' : '';
  refreshSummary(c);
}

/** 失败汇总行：与主会话附件条同一 `.att-upload-summary` / `.att-retry-all-btn` 视觉与动作。 */
function refreshSummary(c) {
  const zone = c.els && c.els.zone;
  if (!zone) return;
  let summary = zone.querySelector('.ask-answer-attach-summary');
  const failed = c.items.filter(i => i.status === 'failed');
  if (!failed.length) {
    if (summary) summary.remove();
    return;
  }
  if (!summary) {
    summary = document.createElement('div');
    summary.className = 'att-upload-summary is-error ask-answer-attach-summary';
    c.els.chips.after(summary);
  }
  summary.textContent = '';
  const label = document.createElement('span');
  label.className = 'att-upload-summary-text';
  const reason = t(ATTACH_REASON_KEYS[failed[0].errorCode] || 'askUser.attachUploadFailed');
  label.textContent = reason + (failed.length > 1 ? ' (' + failed.length + ')' : '');
  const retryAll = document.createElement('button');
  retryAll.type = 'button';
  retryAll.className = 'att-retry-all-btn';
  retryAll.textContent = t('askUser.attachRetry');
  retryAll.addEventListener('click', (e) => {
    e.stopPropagation();
    if (c.locked) return;
    failed.forEach(i => upload(c, i));
  });
  summary.append(label, retryAll);
}

/** 拖入即传（XHR 带上传进度；fetch 无上传进度面）。鉴权与 /api 域同 rail
  * （authHeaders 同款：localStorage 令牌在场则 Bearer，会话 cookie 恒自动携带）。 */
function upload(c, item) {
  const xhr = new XMLHttpRequest();
  item.xhr = xhr;
  item.status = 'uploading';
  item.errorCode = null;
  item.pct = 0;
  if (item.chip) item.chip.dataset.uploadState = 'uploading';
  if (item.face) {
    item.face.classList.remove('att-upload-error');
    item.face.classList.add('att-uploading');
    const staleRetry = item.chip?.querySelector('.att-retry-btn');
    if (staleRetry) staleRetry.remove();
    let ring = item.face.querySelector('.att-progress-ring');
    if (!ring) {
      ring = attachmentProgressRing(0);
      item.face.appendChild(ring);
    }
    item.ring = ring;
    updateAttachmentProgressRing(ring, 0);
  }
  xhr.open('POST', '/api/askuser/attachments?requestId=' + encodeURIComponent(c.requestId));
  const token = localStorage.getItem('token') || '';
  if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
  xhr.responseType = 'json';
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable && item.status === 'uploading' && item.xhr === xhr) {
      item.pct = Math.round((e.loaded / e.total) * 100);
      updateAttachmentProgressRing(item.ring, item.pct);
    }
  };
  xhr.onerror = () => fail();
  xhr.onabort = () => { /* 用户移除触发的 abort——无动作 */ };
  xhr.onload = () => {
    if (item.xhr !== xhr) return;
    const body = xhr.response || {};
    if (xhr.status >= 200 && xhr.status < 300 && body && body.ok) {
      item.status = 'done';
      item.path = body.path;
      item.sha256 = body.sha256 || '';
      item.seq = body.seq || 0;
      item.mime = body.mime || item.mime;
      if (item.ring) item.ring.remove();
      item.ring = null;
      if (item.face) item.face.classList.remove('att-uploading', 'att-upload-error');
      if (item.chip) item.chip.dataset.uploadState = 'done';
      refreshHead(c);
      c.onChange();
    } else {
      fail(body && body.error);
    }
  };
  function fail(code) {
    if (item.xhr !== xhr) return;
    item.status = 'failed';
    item.errorCode = code || null;
    if (item.ring) item.ring.remove();
    item.ring = null;
    if (item.face) {
      item.face.classList.remove('att-uploading');
      item.face.classList.add('att-upload-error');
    }
    if (item.chip) {
      item.chip.dataset.uploadState = 'failed';
      // 重试钮挂在 chip 内、预览钮之外（按钮不可嵌套）；复用既有 .att-retry-btn 样式。
      if (!item.chip.querySelector('.att-retry-btn')) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'att-retry-btn';
        retry.textContent = '↻';
        retry.title = t('askUser.attachRetry');
        retry.setAttribute('aria-label', t('askUser.attachRetry') + ' ' + item.name);
        retry.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!c.locked) upload(c, item);
        });
        item.chip.appendChild(retry);
      }
    }
    toast(t('askUser.attachUploadFailedToast', { name: item.name }));
    refreshHead(c);
    c.onChange();
  }
  const fd = new FormData();
  fd.append('file', item.file, item.name);
  xhr.send(fd);
}

/**
 * 在 AskUser 卡（`.option-box`）内挂附件区 + 整卡拖拽面。只在活卡（有 requestId、
 * `answerAttachmentsAllowed(questions)`）被调用。
 *
 * @param {HTMLElement} box         卡根（.option-box，需已在 DOM 内）
 * @param {{requestId:string, onChange?:Function}} opts
 * @returns controller | null：
 *   satisfyGate()   零选项卡：≥1 个已附 chip 即满足发送闸（选项卡恒 false——附件不替代选项）
 *   uploading()     有 chip 在传（发送置灰 + 文案「上传中…」）
 *   hasFailed()     有失败 chip（点发送时拦截 toast）
 *   attachments()   已附清单（发送帧的 attachments 键；只含 done 件）
 *   lock()          发送后转只读（去 ×/进度条），整卡面降级、退出活卡注册
 *   destroy()       卡被替换/移除时摘除注册与监听
 */
export function mountAnswerAttachments(box, opts) {
  const requestId = opts && opts.requestId;
  const onChange = opts && typeof opts.onChange === 'function' ? opts.onChange : () => {};
  if (!box || !requestId) return null;

  const ctx = { box, requestId, items: [], els: null, locked: false, onChange };
  liveCards.add(ctx);
  installPasteListener();

  // ---- 附件区 DOM（插位：`.option-btn-row` 之前；与 renderAskAttachments 同位）----
  const btnRow = box.querySelector('.option-btn-row');
  const zone = document.createElement('div');
  zone.className = 'ask-answer-attach-zone';
  zone.style.cssText = 'margin-top:var(--ds-space-3);';

  const head = document.createElement('div');
  head.style.cssText =
    'display:flex;align-items:center;gap:var(--ds-space-1h);font:600 var(--ds-fs-meta) -apple-system,BlinkMacSystemFont,sans-serif;' +
    'color:var(--color-text-muted,#888);letter-spacing:.3px;margin-bottom:var(--ds-space-1h);';
  const headClip = document.createElement('span');
  headClip.style.cssText = 'display:inline-flex;color:var(--color-text-muted,#888);';
  setHtmlTree(headClip, SVG_PAPERCLIP);
  const headLabel = document.createElement('span');
  headLabel.textContent = t('askUser.replyAttachTitle');
  const headCount = document.createElement('span');
  headCount.style.cssText = 'margin-left:auto;font-weight:500;color:var(--color-text-dim,#9ba0aa);';
  head.append(headClip, headLabel, headCount);

  const chips = document.createElement('div');
  // 与主会话 composer 附件条共用同一几何基座（.att-strip-atts：28px 面档 / 同一件间距）。
  chips.className = 'att-strip-atts ask-answer-attach-chips';

  const emptyBtn = document.createElement('button');
  emptyBtn.type = 'button';
  emptyBtn.className = 'ask-answer-attach-empty';
  emptyBtn.style.cssText =
    'display:flex;align-items:center;gap:var(--ds-space-1h);width:100%;padding:var(--ds-space-2) var(--ds-space-3);border-radius:var(--ds-radius-button);' +
    'border:1px dashed var(--color-border,rgba(128,128,128,0.35));background:transparent;' +
    'color:var(--color-text-muted,#888);font:inherit;font-size:var(--ds-fs-hint);cursor:pointer;text-align:left;';
  const emptyIco = document.createElement('span');
  emptyIco.style.cssText = 'display:inline-flex;flex:none;';
  setHtmlTree(emptyIco, SVG_IMAGE);
  const emptyText = document.createElement('span');
  emptyText.textContent = t('askUser.attachEmpty');
  emptyBtn.append(emptyIco, emptyText);

  // 点选兜底（触屏主路径——修正④：触屏无拖拽）：隐藏多选 input。
  const filePick = document.createElement('input');
  filePick.type = 'file';
  filePick.multiple = true;
  filePick.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  filePick.setAttribute('aria-hidden', 'true');
  filePick.tabIndex = -1;
  filePick.addEventListener('change', () => {
    const files = Array.from(filePick.files || []);
    try {
      if (files.length > 0) enqueueFiles(ctx, files);
    } finally {
      filePick.value = '';
    }
  });
  emptyBtn.addEventListener('click', () => {
    if (!ctx.locked) {
      filePick.value = '';
      filePick.click();
    }
  });

  zone.append(head, chips, emptyBtn, filePick);
  if (btnRow) btnRow.before(zone);
  else box.appendChild(zone);
  ctx.els = { zone, chips, emptyBtn, headCount };

  // ---- 卡级拖放，附件按钮独占高亮范围（与主输入框共用 .drag-over）----
  // 保留原卡级文件投递热区；描边只在实际选择输入按钮上显示，不再覆盖整卡。
  let dragDepth = 0;
  box.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (ctx.locked) return;
    if (e.target instanceof Node && emptyBtn.contains(e.target)) {
      dragDepth++;
      emptyBtn.classList.add('drag-over');
    }
  });
  box.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (!(e.target instanceof Node) || !emptyBtn.contains(e.target)) emptyBtn.classList.remove('drag-over');
  });
  box.addEventListener('dragleave', (e) => {
    if (e.target instanceof Node && emptyBtn.contains(e.target)) {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) emptyBtn.classList.remove('drag-over');
    }
  });
  box.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation(); // 不让 document 级全局拖放监听（input/attachments.js）二次消费
    dragDepth = 0;
    emptyBtn.classList.remove('drag-over');
    if (ctx.locked) return; // 已发送/已终结：静默零动作（修正②）
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    if (files.length) enqueueFiles(ctx, files);
  });

  function hasFiles(e) {
    if (!e || !e.dataTransfer) return false;
    const types = Array.from(e.dataTransfer.types || []);
    return types.includes('Files');
  }

  // ---- controller ----
  return {
    satisfyGate() {
      // 零选项卡：≥1 个 done 附件即满足发送闸；选项卡恒 false（附件不替代选项）。
      if (ctx.locked) return false;
      return ctx.items.some(i => i.status === 'done');
    },
    uploading() {
      return !ctx.locked && ctx.items.some(i => i.status === 'uploading');
    },
    hasFailed() {
      return !ctx.locked && ctx.items.some(i => i.status === 'failed');
    },
    attachments() {
      return ctx.items
        .filter(i => i.status === 'done' && i.path)
        .map(i => ({
          id: 'att-' + ctx.requestId + '-' + (i.seq || 0),
          seq: i.seq || 0,
          name: i.name,
          path: i.path,
          sha256: i.sha256,
          size: i.size,
          mime: i.mime,
          kind: (i.mime || '').startsWith('image/') ? 'image' : 'file',
        }));
    },
    lock() {
      ctx.locked = true;
      ctx.items.forEach(i => {
        if (i.xhr) { try { i.xhr.abort(); } catch { /* noop */ } }
        if (i.chip) {
          i.chip.querySelectorAll('.ask-answer-attach-rm, .att-progress-ring, .att-retry-btn').forEach(n => n.remove());
          i.chip.dataset.uploadState = i.status;
        }
        if (i.face) i.face.classList.remove('att-uploading', 'att-upload-error');
        if (i.localUrl) { URL.revokeObjectURL(i.localUrl); i.localUrl = null; }
      });
      if (ctx.els) {
        ctx.els.emptyBtn.style.display = 'none';
        ctx.els.headCount.textContent = '';
        const summary = ctx.els.zone.querySelector('.ask-answer-attach-summary');
        if (summary) summary.remove();
      }
      ctx.els?.emptyBtn.classList.remove('drag-over');
      liveCards.delete(ctx);
    },
    destroy() {
      liveCards.delete(ctx);
      ctx.items.forEach(i => {
        if (i.xhr) { try { i.xhr.abort(); } catch { /* noop */ } }
        if (i.localUrl) URL.revokeObjectURL(i.localUrl);
      });
    },
  };
}

/** 历史卡/已答卡的「已回答 · 附 N 个文件」徽标（设计稿 §2.8；渲染于 renderAskUserHistory）。 */
export function mountAnsweredBadge(box, n) {
  if (!box || !n) return;
  const badge = document.createElement('span');
  badge.className = 'ask-answer-attach-badge';
  badge.textContent = t('askUser.attachCountBadge', { n: String(n) });
  badge.style.cssText =
    'float:right;margin:0 0 var(--ds-space-1h) var(--ds-space-indent-x);font-size:var(--ds-fs-meta);font-weight:600;padding:var(--ds-space-half) var(--ds-space-2);border-radius:var(--ds-radius-pill);' +
    'letter-spacing:.3px;background:color-mix(in srgb, var(--color-primary,#07c160) 14%, transparent);' +
    'color:var(--color-primary,#07c160);';
  box.insertBefore(badge, box.firstChild);
}
