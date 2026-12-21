// input/pasteDrop.js — 共享附件粘贴 / 拖放行为原语（主会话 / 社交对话框 / Ask 对话框 / AskUser 卡片同源）。
//
// 零依赖纯 DOM 叶子模块，避免循环依赖。各消费面通过 `filter` 与 `onFiles`
// 声明各自后端能力边界（如 Ask 对话框仅接 image/*；主会话 / 社交 / AskUser 接全文件）。

/**
 * 从 ClipboardEvent 中提取文件列表。
 * @param {ClipboardEvent} e
 * @param {(file: File) => boolean} [filter]
 * @returns {File[]}
 */
export function extractClipboardFiles(e, filter) {
  const out = [];
  const items = (e && e.clipboardData && e.clipboardData.items) || [];
  for (const item of items) {
    if (item && item.kind === 'file') {
      const f = item.getAsFile();
      if (f && (!filter || filter(f))) out.push(f);
    }
  }
  return out;
}

// ── 复制会话带图消息的图片恢复（copied-image-message 批 2026-12-21）──────────
// 断点：复制带图会话消息（Ctrl+C / 手机长按复制）落进剪贴板的是 text/html +
// text/plain，**没有 Files 项**；extractClipboardFiles 因此拿不到任何东西，图片
// 被静默丢弃（Bot 永远收不到——只有右键「复制图片」的位图档才有 Files 项，
// 这正是「有时候能发出去」的来源）。本节补一条「剪贴板 HTML <img> → 附件来源」
// 的纯提取腿：字符串级解析（与 nfFilePathsIn 同风格，零 DOM 依赖），内容图交给
// 消费方的 onImageSources 钩子走既有附件管线（fetch 字节 + 自愈见
// input/clipboardImages.js）。

const IMG_TAG_RE = /<img\b[^>]*>/gi;

/** 非内容图（头像 / Logo / 装饰图标）排除启发式：class / id / src 命中即跳过。
 *  复制一整条消息行常把行头头像一并带进剪贴板 HTML——不过滤的话每次复制纯文本
 *  消息都会凭空多出一张「头像附件」。 */
const CHROME_IMG_RE = /avatar|logo|favicon|emoji|icon|pet[-_]?asset|pixel[-_]?avatar|\bqr\b|badge|open-apps/i;

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** 属性值实体解码（浏览器剪贴板 HTML 把 URL 里的 & 序列化成 &amp;，不解码则
 *  path=/ticket= 参数切分全错）。覆盖命名实体 + 十/十六进制数字实体。 */
export function decodeHtmlEntities(s) {
  const str = String(s == null ? '' : s);
  if (str.indexOf('&') === -1) return str;
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body.charAt(0) === '#') {
      const code = body.charAt(1) === 'x' || body.charAt(1) === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : whole;
  });
}

/** 取 img 标签里某个属性的值（双引号 / 单引号 / 裸值；浏览器序列化恒为双引号，
 *  单引号与裸值兜底手拼 HTML 的形态）。 */
function tagAttr(tag, name) {
  const m = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
  if (!m) return '';
  return m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] || ''));
}

/** 从 nf-file 源 URL 取 path 参数（decodeURIComponent 安全兜底）。 */
function pathFromNfFileSrc(src) {
  const m = /[?&]path=([^&]+)/.exec(src);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

/**
 * 从剪贴板 text/html 提取内容图来源（`{src, path}` 列表）。
 * path 优先 data-nf-md-path / data-nf-path 属性（账本图 blob src 失效时的自愈键），
 * 否则从 nf-file src 的 path= 参数解出。
 * @param {string} html
 * @returns {Array<{src: string, path: string}>}
 */
export function imageSourcesFromHtml(html) {
  const out = [];
  const seen = new Set();
  const tags = String(html || '').match(IMG_TAG_RE) || [];
  for (const tag of tags) {
    if (/\saria-hidden\s*=\s*("true"|'true'|true)/i.test(tag)) continue;
    const finger = (tagAttr(tag, 'class') + ' ' + tagAttr(tag, 'id') + ' ' + tagAttr(tag, 'src'));
    if (CHROME_IMG_RE.test(finger)) continue;
    const w = parseInt(tagAttr(tag, 'width'), 10);
    const h = parseInt(tagAttr(tag, 'height'), 10);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= 20 && h <= 20) continue;
    const raw = tagAttr(tag, 'src');
    if (!raw) continue; // 流式中间态（data-nf-keep-src 改写）没有 src，无从取字节
    const src = decodeHtmlEntities(raw).trim();
    if (!src || /^(javascript|vbscript):/i.test(src)) continue;
    if (seen.has(src)) continue;
    seen.add(src);
    const path = decodeHtmlEntities(tagAttr(tag, 'data-nf-md-path') || tagAttr(tag, 'data-nf-path') || pathFromNfFileSrc(src)).trim();
    out.push({ src, path });
  }
  return out;
}

/**
 * 从 paste 事件剪贴板提取内容图来源（text/html 载荷；无 HTML ⇒ 空数组）。
 * @param {ClipboardEvent} e
 * @returns {Array<{src: string, path: string}>}
 */
export function extractClipboardImageSources(e) {
  const html = (e && e.clipboardData && typeof e.clipboardData.getData === 'function')
    ? (e.clipboardData.getData('text/html') || '')
    : '';
  return imageSourcesFromHtml(html);
}

/**
 * 解析 paste 事件的落点元素：粘贴没有坐标，部分引擎（Safari / 移动端键盘）即使焦点
 * 在控件里也会把事件派发到 document.body，因此按「事件目标 → 焦点元素 → 选区锚点」
 * 依次回落，确保按焦点/选区而不是只看 body 路由。
 * @param {ClipboardEvent} e
 * @returns {Element|null}
 */
export function pasteLandingElement(e) {
  const t = e && e.target;
  const isDocRoot = t === document || t === document.body || t === document.documentElement;
  if (t instanceof Element && !isDocRoot) return t;
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (active instanceof Element && active !== document.body && active !== document.documentElement) return active;
  const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
  const anchor = sel && sel.anchorNode;
  if (anchor) {
    const el = anchor.nodeType === 1 ? /** @type {Element} */ (anchor) : anchor.parentElement;
    if (el instanceof Element) return el;
  }
  return t instanceof Element ? t : null;
}

/**
 * 当前粘贴是否落在 AskUser 卡片的答复面（自由输入/附件区）。
 * 判据以卡片内已挂载的答复附件区为准；主输入框的 document 级 paste 监听据此让路。
 * @param {ClipboardEvent} e
 * @returns {boolean}
 */
export function isAskUserAnswerPaste(e) {
  const el = pasteLandingElement(e);
  if (!el) return false;
  const box = el.closest('.option-box');
  if (!box) return false;
  return !!box.querySelector('.ask-answer-attach-zone, .ask-answer-attach-chips');
}

/**
 * 判断 DragEvent 是否携带文件。
 * @param {DragEvent} e
 * @returns {boolean}
 */
export function hasTransferFiles(e) {
  return !!(e && e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
}

/**
 * 为输入框绑定统一的粘贴附件行为。
 * 剪贴板含匹配文件时阻止默认行为并交给 `onFiles`；无 Files 项但 text/html 带
 * 内容图（复制会话带图消息的形态）时交给 `onImageSources`（消费方取字节入附件
 * 管线）；纯文本粘贴交给浏览器默认或 `onTextPaste`。
 * @param {HTMLElement} input
 * @param {{
 *   onFiles: (files: File[]) => void,
 *   filter?: (file: File) => boolean,
 *   onTextPaste?: (e: ClipboardEvent, text: string) => void,
 *   onImageSources?: (e: ClipboardEvent, sources: Array<{src: string, path: string}>, text: string) => void,
 *   stopPropagation?: boolean,
 *   isEnabled?: () => boolean,
 * }} opts
 */
export function bindComposerPaste(input, opts) {
  if (!input) return;
  input.addEventListener('paste', (e) => {
    if (opts.isEnabled && !opts.isEnabled()) return;
    const files = extractClipboardFiles(e, opts.filter);
    if (files.length === 0) {
      // 复制会话带图消息的恢复腿：剪贴板没有 Files 项但 text/html 带内容图 ⇒
      // 拦下默认粘贴（默认只落纯文本，图必丢），交给消费方异步取字节入附件管线。
      if (opts.onImageSources) {
        const sources = extractClipboardImageSources(e);
        if (sources.length > 0) {
          e.preventDefault();
          if (opts.stopPropagation) e.stopPropagation();
          const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
          opts.onImageSources(e, sources, text);
          return;
        }
      }
      if (opts.onTextPaste) {
        const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
        opts.onTextPaste(e, text);
      }
      return;
    }
    e.preventDefault();
    if (opts.stopPropagation) e.stopPropagation();
    opts.onFiles(files);
  });
}

/**
 * 为输入容器绑定统一的文件拖放与高亮行为。
 * @param {HTMLElement} target
 * @param {{
 *   onFiles: (files: File[]) => void,
 *   filter?: (file: File) => boolean,
 *   stopPropagation?: boolean,
 *   activeClass?: string,
 *   highlightEl?: HTMLElement|null,
 *   isEnabled?: () => boolean,
 * }} opts
 */
export function bindComposerDrop(target, opts) {
  if (!target) return;
  const activeClass = opts.activeClass || 'drag-over';
  const highlight = opts.highlightEl || target;
  const clearHighlight = () => {
    if (highlight && activeClass) highlight.classList.remove(activeClass);
  };

  target.addEventListener('dragover', (e) => {
    if (opts.isEnabled && !opts.isEnabled()) return;
    if (!hasTransferFiles(e)) return;
    e.preventDefault();
    if (opts.stopPropagation) e.stopPropagation();
    if (highlight && activeClass) highlight.classList.add(activeClass);
  });

  target.addEventListener('dragleave', (e) => {
    const rel = e.relatedTarget;
    if (rel instanceof Node && target.contains(rel)) return;
    clearHighlight();
  });

  target.addEventListener('drop', (e) => {
    clearHighlight();
    if (opts.isEnabled && !opts.isEnabled()) return;
    if (!hasTransferFiles(e)) return;
    const raw = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    const files = opts.filter ? raw.filter(opts.filter) : raw;
    if (files.length === 0) return;
    e.preventDefault();
    if (opts.stopPropagation) e.stopPropagation();
    opts.onFiles(files);
  });
}
