// input/quoteAttachmentGroup.js — composer「引用 + 引用携带附件」**唯一**装配点
// （composer-quote-attachment-unify 批 2026-12-12，作者已确认规格逐字：
//  「引用胶囊在上；引用携带的附件独立成组，使用与普通附件相同的纯缩略图/类型图标」/
//  「移除整条引用联动清理其归属附件，单独移除某个附件仅删该附件」/「全场景一致」）。
//
// Why this module exists: 改动前两个 composer 面各写一套 ——
//   · 主会话（chat.js renderAttachmentPreviewInner）：引用牌与附件同条带平铺，被引消息
//     的 content.attachments **只活在 wire 里**，输入框面根本不显示（作者报障的形态）；
//   · 消息窗三面（messages.js renderQuoteStrip）：走 reference.js 的 `.att-ref-fm` 双行卡，
//     与主会话胶囊两种形态，且同样不显示被引消息的附件。
// 现在条带的两行结构（第一行胶囊 / 第二行全部附件）由**本模块单一实现**产出
// （composerStrip），两面的差异只剩调用方给的回调（数据面各在自己的 store 里）。
//
// 纪律（本模块只造面，不持有数据）：
//   · 胶囊本体 = reference.js `renderRefBlock(mode:'input')` 单源（图标/短名/✕/回看
//     全在那一处），本模块不重画第二枚胶囊；
//   · 附件面 = chat/attachmentFace.js `renderAttachmentFace` 单源（与普通附件逐像素同款：
//     图片 = `.att-thumb` 真缩略帧，其余 = 类型图标 `.att-file.is-icon`），文件名不上屏，
//     只进 title / aria-label；
//   · 归属 = **in-place**：被引消息的附件就挂在 `ref.content.attachments`（wire 面既有
//     字段，主会话发送帧随 ref 原样出站）——移除整条引用 ⇒ 该 ref 整个消失（附件随之
//     消失）；移除某件附件 ⇒ 只 splice 这一个 ref 的这一个下标，别的引用/别条附件零影响。
//     因此「不丢失、不串位」是数据结构本身的性质，不靠渲染序对齐来维持。

import { t } from '../i18n.js';
import { renderRefBlock } from '../reference.js';
import { renderAttachmentFace, attachmentRemoveButton } from '../chat/attachmentFace.js';

/** 引用携带附件的上限（与 msgQuote.MAX_QUOTE_ATTS / refModel 同一顶：wire 帧体积可控）。 */
export const QUOTE_ATT_MAX = 8;

/** 引用 ref 是否属于「消息引用」（canvas/file/document/task 型 ref 无附件组语义）。 */
export function isMessageQuoteRef(ref) {
  return !!ref && (ref.refType === 'chat-message' || ref.refType === 'friend-message');
}

/** 引用 ref 的归属附件（只读视图；数据本体仍是 ref.content.attachments）。 */
export function quoteAttachmentsOf(ref) {
  const raw = ref && ref.content && Array.isArray(ref.content.attachments) ? ref.content.attachments : [];
  return raw.slice(0, QUOTE_ATT_MAX);
}

/**
 * 删掉**某一个引用自己**的第 index 件附件（不碰别的引用、不碰直接附件）。
 * 认件优先按身份（同一对象），身份不可得才用下标 —— 两条都落在这个 ref 的
 * content.attachments 内，跨引用零可能串位。
 * @returns {boolean} 是否真的删掉了一件
 */
export function removeQuoteAttachment(ref, att, index) {
  const list = ref && ref.content && Array.isArray(ref.content.attachments) ? ref.content.attachments : null;
  if (!list || !list.length) return false;
  let at = att ? list.indexOf(att) : -1;
  if (at < 0 && Number.isInteger(index) && index >= 0 && index < list.length) at = index;
  if (at < 0) return false;
  list.splice(at, 1);
  return true;
}

/** 附件档 → `renderAttachmentFace` 入参（图片 = 缩略图档；其余/无字节 = 类型图标档）。 */
function attFaceInput(att) {
  const type = att && att.type;
  const name = String((att && att.name) || '');
  const preview = att && typeof att.preview === 'string' && /^data:/.test(att.preview) ? att.preview : '';
  const fill = att && typeof att.fill === 'function' ? att.fill : null;
  const media = (type === 'image' || type === 'video') && !!(preview || fill || att.path);
  return {
    // 图片档：图片 mime 直接放行缩略帧；视频/无字节件走文件类型图标档（见批文档「已知限制」）。
    ...(type === 'image' ? { mime: 'image/jpeg' } : {}),
    name,
    src: media ? preview : '',
    path: media ? String(att.path || '') : '',
    ...(media && fill && !preview && !att.path ? { fill } : {}),
  };
}

/**
 * composer 附件条的**两行装配点**（composer-quote-attachment-unify 批返修，作者验收
 * 打回 2026-12-12 逐字：「第一行（独占整行）：仅放引用胶囊；第二行（下方独立一行）：
 * 所有附件（被引用附件组 + 直接附件）整齐排在同一水平行内」）。
 *
 * 为什么必须两行：改前把「胶囊 + 其附件组」当成条带里一枚 flex item，直接附件是它的
 * 兄弟 —— 于是直接附件被挤到引用块右侧、与左下角的引用附件**上下错位**（作者截图）。
 * 现在行结构由本函数唯一产出：`.att-strip-quotes`（只放胶囊）+ `.att-strip-atts`
 * （所有附件同处一行，组内件与直接件逐像素同款）。两个宿主（主会话 #attachment-preview
 * 与消息窗 .fm-quote-strip）都只经本函数拿行，杜绝第二套拼法。
 *
 * 幂等：重复调用复用既有两行（换内容 = 调用方先清空各自行，或走 strip.reset()）。
 * @param {HTMLElement} host 条带宿主
 * @returns {{quotesRow: HTMLElement, attsRow: HTMLElement,
 *   addQuote: (ref:Object, opts:Object)=>HTMLElement|null,
 *   addDirect: (el:HTMLElement)=>HTMLElement,
 *   reset: ()=>void}}
 */
export function composerStrip(host) {
  const quotesRow = /** @type {HTMLElement} */ (host.querySelector(':scope > .att-strip-quotes')
    || host.appendChild(Object.assign(document.createElement('div'), { className: 'att-strip-quotes' })));
  const attsRow = /** @type {HTMLElement} */ (host.querySelector(':scope > .att-strip-atts')
    || host.appendChild(Object.assign(document.createElement('div'), { className: 'att-strip-atts' })));
  return {
    quotesRow,
    attsRow,
    /**
     * 挂一条消息引用：胶囊进第一行，其归属附件组进第二行（无附件则只有胶囊）。
     * @returns {HTMLElement} 胶囊元素（调用方常拿它做读数/焦点）
     */
    addQuote(ref, opts = {}) {
      const capsule = renderQuoteCapsule(ref, opts);
      quotesRow.appendChild(capsule);
      const group = renderQuoteAttGroup(ref, opts);
      if (group) attsRow.appendChild(group);
      return capsule;
    },
    /** 挂一件直接附件（面本体由调用方按单源组件造好）。 */
    addDirect(el) {
      attsRow.appendChild(el);
      return el;
    },
    reset() {
      quotesRow.textContent = '';
      attsRow.textContent = '';
    },
  };
}

/** 第一行：引用胶囊（输入框既有牌单源；`capsuleThumb:false` ⇒ 不重复挂缩略图）。 */
export function renderQuoteCapsule(ref, opts = {}) {
  const o = opts || {};
  return renderRefBlock(
    ref,
    {
      mode: 'input',
      closeStyle: 'disc',
      compact: !!o.compact,
      order: o.order || 0,
      onOpen: o.onOpen || null,
      // 作者令（返修 ③）：被引附件在下方附件行逐件展示 ⇒ 胶囊里不再挂第二张缩略图。
      capsuleThumb: false,
    },
    () => o.onRemoveQuote?.(ref),
  );
}

/** 第二行：某条引用自己的归属附件组（无附件 ⇒ null，不占位）。 */
export function renderQuoteAttGroup(ref, opts = {}) {
  const o = opts || {};
  const atts = quoteAttachmentsOf(ref);
  if (!atts.length) return null;
  const group = document.createElement('div');
  group.className = 'att-quote-atts';
  group.dataset.refType = String((ref && ref.refType) || '');
  group.dataset.refId = String((ref && ref.id) || '');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('att.quoteAtts'));
  atts.forEach((att, index) => {
    const name = String((att && att.name) || '');
    const rm = attachmentRemoveButton(
      () => o.onRemoveAttachment?.(att, index, ref),
      name ? `${t('ref.remove')} ${name}` : t('ref.remove'),
    );
    const face = renderAttachmentFace(attFaceInput(att), { rm, iconOnly: true });
    face.classList.add('att-quote-att');
    face.dataset.quoteAttIndex = String(index);
    face.dataset.quoteAttName = name;
    if (!face.getAttribute('aria-label')) face.setAttribute('aria-label', name);
    group.appendChild(face);
  });
  return group;
}

/**
 * 消息面附件（好友/群/设备消息的 `attachments`）→ 引用携带附件清单（纯映射，零 DOM）。
 * 字节腿：设备件可同步出 path/blob；好友 ready 件只有鉴权 id ⇒ 交 `fill` 干跑
 * （与气泡同一份字节台账，禁第二套取字节路径）。
 * @param {Array} atts 消息 attachments（`{id,name,state,deviceSavedPath?,…}`）
 * @param {{id?:string, name?:string}|null} [item] 叠层单件引用（点了哪一张就只引哪一件）
 * @param {(att:Object, img:HTMLImageElement, onFail:()=>void)=>void} [fill]
 * @returns {{type:string,name:string,path:string,preview?:string,fill?:Function}[]}
 */
export function quoteAttsFromMessage(atts, item, fill) {
  const list = Array.isArray(atts) ? atts : [];
  const wanted = item && (item.id || item.name)
    ? list.filter(a => a && ((item.id && a.id === item.id) || (!item.id && item.name && a.name === item.name)))
    : list;
  // 单件定位落空（叠层描述符与消息附件名/id 不同源）⇒ 退回整条消息的附件清单：
  // 宁可整组在场，也不静默丢内容。
  const picked = wanted.length ? wanted : list;
  return picked.slice(0, QUOTE_ATT_MAX).map((a) => {
    const name = String((a && a.name) || '');
    const isVideo = /\.(mp4|mov|webm|mkv|avi)$/i.test(name);
    const isImage = !isVideo && /\.(png|jpe?g|gif|webp|bmp|avif|svg|heic)$/i.test(name);
    const state = String((a && a.state) || '');
    const devicePath = state === 'device'
      ? String(a.deviceSavedPath || a.deviceOutPath || a.deviceImageCopyPath || '')
      : '';
    const out = {
      type: isImage ? 'image' : (isVideo ? 'video' : 'file'),
      name,
      path: devicePath,
    };
    if (fill && !devicePath) out.fill = (img, onFail) => fill(a, img, onFail);
    return out;
  });
}
