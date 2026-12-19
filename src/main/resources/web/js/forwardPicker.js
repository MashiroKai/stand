import { setHtmlTree } from './dom.js';
/**
 * WeChat-style "Select Chat" ("选择聊天") forward target picker (C-2).
 *
 * Single shared component used by all four message windows:
 *   - Friend chat (`messages.js`)
 *   - Group chat (`messages.js`)
 *   - Device chat (`messages.js`)
 *   - Bot / Main chat (`msgQuote.js`)
 *
 * Desktop: solid-surface centered modal (no translucent glass bleed-through),
 * monochrome neutral palette, Esc-closable.
 * Mobile (`body.mobile-layer` or viewport <= 640px): full-screen page navigation
 * with zero horizontal overflow at 390px, sticky search bar, grouped list,
 * and bottom/center confirm-send card.
 */

import { t } from './i18n.js';
import state from './state.js';
import * as api from './friendsApi.js';
import { sendDeviceText } from './dropbox.js';
import { dispatchUserMessageFrames } from './input.js';
import {
  getCachedBots,
  ensureBotsLoaded,
  renderBotAvatarNode,
  openSessionInMainWindow,
  getBotBySessionId,
} from './botMode.js';
import { avatarEl, deviceAvatarEl } from './messages/elements.js';
import { buildFieldShell } from './searchFieldShell.js';
import { fmtTime } from './messages/timeFmt.js';
import { toPreviewPlainText } from './chat/previewPlainText.js';
import { showToast } from './modal.js';
import { popBackHandler, registerOverlayBack } from './gesture/backSwipe.js';
import { isMobileLayer, mobileSheetBack } from './mobile/popSheet.js';
import { createUiButton, createUiSegmentedBar } from './uiKit.js';
import { createIconsIn } from './utils.js';
import { FORWARD_ICON } from './forwardIcon.js';
import {
  buildForwardTargets,
  filterForwardTargets,
  buildForwardPreviewSummary,
  normalizeForwardSources,
  planForward,
  FORWARD_MODE_EACH,
  FORWARD_MODE_MERGE,
} from './forwardPickerCore.js';

let dataSource = {
  getConversations: () => [],
  openTargetConversation: null,
  newClientMsgId: () => `fwd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
};

/**
 * Register live social conversation accessor & navigation callback from `messages.js`
 * (avoids circular module imports).
 * @param {object} ds
 */
export function registerForwardDataSource(ds) {
  if (!ds || typeof ds !== 'object') return;
  dataSource = { ...dataSource, ...ds };
}

let activePicker = null;
/** 本次打开指定的「默认整理要求」（调用方给的输入，如录音转写导出腿的
 *  suggestedPrompt）。空 ⇒ 退回通稿文案；关窗即清，无跨次遗留。 */
let pickerDefaultPrompt = '';
/** 本次打开是否启用「整理要求」（标注 18：发送前可改可关；关 = 退回通稿文案）。 */
let pickerPromptEnabled = false;
/** 本次打开随附的项目术语表（导出腿给的 terms；转发时作为文本附在文稿后）。 */
let pickerTerms = [];
/** 本次打开的来源文件卡（文稿名 · 时长 · 人数；弹窗底部来源行）。 */
let pickerFileCard = null;

/** 术语表文本块（附在转发内容末尾；无术语 = 空串）。 */
function termsBlock() {
  if (!pickerTerms.length) return '';
  const lines = pickerTerms.slice(0, 20).map((tm) => `- ${String(tm?.name || '')}：${String(tm?.summary || '').slice(0, 80)}`);
  return `〔${t('forwardPicker.termsHeading')}〕\n${lines.join('\n')}`;
}

function isMobileMode() {
  // 判定单源 = popSheet.isMobileLayer()（panel-spec §7 判定单源；禁自写 body.classList）。
  return isMobileLayer() || window.innerWidth <= 640;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** 统一按钮（js/uiKit createUiButton）的文案更新：保留 .ui-btn-label 结构，同步 aria-label。 */
function setUiBtnLabel(btn, text) {
  const span = btn.querySelector('.ui-btn-label');
  if (span) span.textContent = text;
  else btn.textContent = text;
  btn.setAttribute('aria-label', text);
}

function groupLabelFor(key) {
  switch (key) {
    case 'recent': return t('forwardPicker.groupRecent');
    case 'bot': return t('forwardPicker.groupBot');
    case 'friend': return t('forwardPicker.groupFriend');
    case 'group': return t('forwardPicker.groupGroup');
    case 'device': return t('forwardPicker.groupDevice');
    default: return key;
  }
}

function kindBadgeFor(item) {
  if (item.targetKind === 'bot') {
    if (item.botSubKind === 'spider') return t('forwardPicker.kindSpider');
    if (item.botSubKind === 'temp') return t('forwardPicker.kindTemp');
    return t('forwardPicker.kindBot');
  }
  if (item.targetKind === 'group') return t('forwardPicker.kindGroup');
  if (item.targetKind === 'device') return t('forwardPicker.kindDevice');
  return t('forwardPicker.kindFriend');
}

function renderTargetAvatar(item, size = 40) {
  if (item.targetKind === 'bot') {
    if (item.bot) {
      return renderBotAvatarNode(item.bot, size);
    }
    const wrap = el('div', 'nf-fwd-avatar-fallback');
    wrap.style.width = `${size}px`;
    wrap.style.height = `${size}px`;
    setHtmlTree(wrap, item.botSubKind === 'temp'
      ? '<i data-lucide="message-square"></i>'
      : '<i data-lucide="bot"></i>');
    return wrap;
  }
  if (item.targetKind === 'device') {
    return deviceAvatarEl((item.conv && item.conv.device) || { platform: item.subtitle || '' }, size);
  }
  if (item.targetKind === 'group') {
    return avatarEl({ name: item.displayName }, size);
  }
  const f = (item.conv && item.conv.friend) || { name: item.displayName };
  return avatarEl(f, size);
}

/** 一行目标的「最近一条 + 时间」（与消息页会话列表同一口径；纯展示，不改目标数据）。
 *  · 好友/群/设备 = conv.lastMessage.body（toPreviewPlainText 去标记/换行）+ createdAt；
 *  · Bot / 临时会话 = session.lastPreview + lastMessageAt（或 Bot 简介 + updatedAt）。
 *  空摘要回落既有 subtitle（neblinkId / 群人数 / 设备 os / Bot 描述）。 */
function previewAndTimeFor(item) {
  const safeTime = (ts) => { try { return ts ? fmtTime(ts) : ''; } catch { return ''; } };
  if (item.targetKind === 'bot') {
    const s = item.session;
    if (s) {
      const prev = toPreviewPlainText(s.lastPreview || '') || item.subtitle || '';
      const ts = s.lastMessageAt || s.updatedAt || s.createdAt || item.updatedAt;
      return { preview: prev, time: safeTime(ts) };
    }
    let prev = item.subtitle || '';
    if (item.bot) {
      const intro = toPreviewPlainText(item.bot.intro || item.bot.description || '');
      if (intro) prev = intro;
    }
    return { preview: prev, time: safeTime(item.updatedAt) };
  }
  const c = item.conv;
  if (c) {
    const lm = c.lastMessage;
    let prev = lm && lm.body ? toPreviewPlainText(lm.body) : '';
    if (!prev) prev = item.subtitle || '';
    let ts = item.updatedAt;
    if (!ts && lm) ts = lm.createdAtMs ?? lm.createdAt ?? lm.timestamp ?? 0;
    return { preview: prev, time: safeTime(ts) };
  }
  return { preview: item.subtitle || '', time: safeTime(item.updatedAt) };
}

function jumpToTarget(target) {
  if (!target) return;
  if (target.targetKind === 'bot') {
    const bot = target.bot || getBotBySessionId(target.sessionId, target.botId);
    const meta = bot
      ? {
          id: target.sessionId,
          name: bot.name || target.displayName,
          sessionKind: 'bot',
          botId: bot.id,
        }
      : {
          id: target.sessionId,
          name: target.displayName,
          sessionKind: target.botSubKind === 'temp' ? 'temp' : undefined,
        };
    openSessionInMainWindow(meta);
    return;
  }
  if (typeof dataSource.openTargetConversation === 'function') {
    dataSource.openTargetConversation(target.conv || target);
  }
}

const PLAN_ERROR_KEYS = {
  'empty-payload': 'forwardPicker.errorEmptyPayload',
  'missing-target': 'forwardPicker.errorMissingTarget',
  'merge-not-implemented': 'forwardPicker.errorMergePending',
  'unknown-mode': 'forwardPicker.errorMergePending',
};

function planErrorText(reason) {
  const key = PLAN_ERROR_KEYS[reason];
  return key ? t(key) : t('forwardPicker.errorGeneric');
}

/** Uint8Array → base64（分块避免 apply 栈溢出）。 */
function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** 无声明 mime 时按扩展名兜底。 */
function guessMimeFromName(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  /** @type {Record<string,string>} */
  const map = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    bmp: 'image/bmp', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime',
    webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
    ogg: 'audio/ogg', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown',
    json: 'application/json', zip: 'application/zip',
  };
  return map[ext] || 'application/octet-stream';
}

/** 约定大小（base64 长度反推，仅用于未带 size 字段时的元数据）。 */
function sizeFromBase64(data) {
  const pad = data.endsWith('==') ? 2 : (data.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor((data.length * 3) / 4) - pad);
}

/**
 * 把一条被转发的普通附件解析成 Bot wire 附件（base64）：
 *   · 源有内联 data: 预览（本机刚发的图）⇒ 直接用；
 *   · 社媒附件（带 id）⇒ 走应用内鉴权下载路由 `api.downloadAttachment`；
 *   · Bot 上传足迹（带 path）⇒ 走 `/uploads/...` 同源地址取字节（persistence.attachmentImageUrl 同口径）。
 * 取不到字节 ⇒ null（单条跳过，内容不因一个坏附件整体失败）。
 * @param {any} att
 * @returns {Promise<{mimeType: string, data: string, name: string, hash: string, size: number}|null>}
 */
async function forwardAttachmentToWire(att) {
  if (!att || typeof att !== 'object') return null;
  let name = String(att.name || att.filename || '').trim() || 'attachment';
  let declaredMime = String(att.mimeType || att.mime || '').trim();
  let size = Number(att.size) || 0;
  let mimeType = declaredMime;
  let data = '';

  const preview = typeof att.preview === 'string' ? att.preview : '';
  if (preview.startsWith('data:')) {
    const comma = preview.indexOf(',');
    if (comma < 0) return null;
    const header = preview.slice(5, comma);
    const payload = preview.slice(comma + 1);
    const mimeMatch = /^([^;]+)/.exec(header);
    if (!mimeType && mimeMatch) mimeType = mimeMatch[1];
    if (/;base64/i.test(header)) {
      data = payload;
    } else {
      try {
        const bytes = new TextEncoder().encode(decodeURIComponent(payload));
        data = bytesToBase64(bytes);
        if (!size) size = bytes.length;
      } catch { /* fall through to id/path legs */ }
    }
  }

  if (!data) {
    const id = (att.attachmentId !== undefined && att.attachmentId !== null && String(att.attachmentId).trim())
      || (att.id !== undefined && att.id !== null && String(att.id).trim()) || '';
    if (id) {
      const { blob, filename } = await api.downloadAttachment(id);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      data = bytesToBase64(bytes);
      if (blob.type && blob.type !== 'application/octet-stream') mimeType = mimeType || blob.type;
      if (!size) size = bytes.length;
      if ((!att.name || !String(att.name).trim()) && filename) name = filename;
    } else if (typeof att.path === 'string' && att.path) {
      const { attachmentImageUrl } = await import('./persistence.js');
      const url = attachmentImageUrl(att.path);
      if (url) {
        const resp = await fetch(url, { credentials: 'same-origin' });
        if (resp.ok) {
          const blob = await resp.blob();
          const bytes = new Uint8Array(await blob.arrayBuffer());
          data = bytesToBase64(bytes);
          if (blob.type && blob.type !== 'application/octet-stream') mimeType = mimeType || blob.type;
          if (!size) size = bytes.length;
        }
      }
    }
  }

  if (!data) return null;
  return {
    mimeType: mimeType || guessMimeFromName(name),
    data,
    name,
    hash: '',
    size: size || sizeFromBase64(data),
  };
}

/** 逐条解析被转发附件；单条失败只跳过该条（不吞掉整次转发）。 */
async function resolveForwardWireAttachments(attachments) {
  const out = [];
  for (const att of (Array.isArray(attachments) ? attachments : [])) {
    try {
      const wire = await forwardAttachmentToWire(att);
      if (wire) out.push(wire);
    } catch (err) {
      try { console.warn('[forward] attachment skipped:', err && err.message ? err.message : err); } catch { /* noop */ }
    }
  }
  return out;
}

/**
 * Execute a forward action by consuming `planForward()` verbatim.
 *
 * The three transports below are the only places that touch a send API, and each one
 * is selected by the plan — the UI never re-derives a payload or a mode branch.
 * @param {object} opts
 * @param {Array<object>} opts.sources
 * @param {object} opts.target
 * @param {string} [opts.note]
 * @param {string} [opts.mode]
 */
async function executeForward({ sources, target, note, mode = FORWARD_MODE_EACH }) {
  const plan = planForward({
    sources,
    target,
    note,
    mode,
    labels: {
      attachmentImage: t('forwardPicker.attachmentImage'),
      attachmentFile: t('forwardPicker.attachmentFile'),
      forwardedFrom: t('forwardPicker.forwardedFrom'),
    },
    defaultPrompt: (pickerPromptEnabled && pickerDefaultPrompt) ? pickerDefaultPrompt : t('forwardPicker.defaultBotPrompt'),
  });
  if (!plan.ok) throw new Error(planErrorText(plan.reason));
  // 随附当前项目术语表：Bot 消息拼在整理要求之后；社媒/设备拼在文稿正文之后。
  const termsText = termsBlock();
  if (termsText) {
    if (plan.transport === 'bot-ws' && plan.payload) {
      plan.payload.content = `${plan.payload.content}\n\n${termsText}`;
    } else if (plan.payload && Array.isArray(plan.payload.messages)) {
      plan.payload.messages = plan.payload.messages.map((m) => (
        !m.isNote && m.text ? { ...m, text: `${m.text}\n\n${termsText}`, summary: `${m.summary} · ${t('forwardPicker.termsAttached', { n: String(pickerTerms.length) })}` } : m
      ));
    }
  }

  if (plan.transport === 'bot-ws') {
    const payload = plan.payload;
    const clientMessageId = (typeof dataSource.newClientMsgId === 'function')
      ? dataSource.newClientMsgId()
      : `fwd-${Date.now()}`;
    const chatEl = document.getElementById('chat');
    const chatWidth = chatEl ? Math.round(chatEl.clientWidth || 0) : 0;
    const wireAtts = [];
    // 录音文稿：随消息附一份 Markdown 文件（文件卡，示意 v2 画面 e 标注 17）。
    if (pickerFileCard && typeof pickerFileCard.text === 'string' && pickerFileCard.text) {
      const bytes = new TextEncoder().encode(pickerFileCard.text);
      wireAtts.push({
        mimeType: 'text/markdown',
        data: bytesToBase64(bytes),
        name: String(pickerFileCard.name || 'recording.md'),
        hash: '',
        size: bytes.length,
      });
    }
    // 被转发消息的图片/文件 = 这条普通消息的普通附件（base64 走既有 wireAtt 落盘腿）。
    const srcAtoms = await resolveForwardWireAttachments(payload.attachments);
    wireAtts.push(...srcAtoms);
    const ok = dispatchUserMessageFrames({
      sessionId: payload.sessionId,
      content: payload.content,
      clientMessageId,
      taskRefs: [],
      // 转发内容按普通消息注入（作者 2026-12-19）：不传引用 refs ⇒ 后端不追加
      // 「[引用 · …]」包裹、不落 quote 快照，正文原样进入普通用户消息。
      refs: [],
      wireAtts,
      chatWidth,
    });
    if (!ok) {
      throw new Error('WebSocket unavailable');
    }
    return;
  }

  const msgIdGen = () => (typeof dataSource.newClientMsgId === 'function'
    ? dataSource.newClientMsgId()
    : `fwd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);

  if (plan.transport === 'device-dropbox') {
    const did = target.deviceId || (target.conv && target.conv.device && target.conv.device.deviceId);
    if (!did) throw new Error('Missing deviceId');
    // The dropbox channel carries text only: an attachment-only source degrades to
    // its written summary (same degradation the plan already computed).
    for (const m of plan.payload.messages) {
      const line = m.text || m.summary;
      if (line) sendDeviceText(did, line);
    }
    return;
  }

  for (const m of plan.payload.messages) {
    const atts = m.attachmentIds.length > 0 ? m.attachmentIds : undefined;
    if (!m.text && !atts) continue;
    if (target.targetKind === 'group') {
      await api.sendGroupMessage(target.conversationId, m.text, atts, msgIdGen());
    } else {
      await api.sendFriendMessage(target.friendUserId, m.text, atts, msgIdGen());
    }
  }
}

export function closeForwardPicker() {
  pickerDefaultPrompt = '';
  pickerPromptEnabled = false;
  pickerTerms = [];
  pickerFileCard = null;
  if (!activePicker) return;
  if (activePicker.onKeyDown) {
    document.removeEventListener('keydown', activePicker.onKeyDown, true);
  }
  if (typeof activePicker.backRelease === 'function') {
    try { activePicker.backRelease(); } catch { /* noop */ }
  }
  if (activePicker.overlay && activePicker.overlay.parentNode) {
    activePicker.overlay.remove();
  }
  activePicker = null;
}

/**
 * Open the WeChat-style "Select Chat" forward target picker.
 *
 * Payload: one message (`source`) or a message set (`sources`). The set is the
 * batch-1 multi-select load: order is the conversation order and, in `each` mode,
 * the send order. Every target kind is allowed (bot / friend / group / device).
 *
 * @param {object} input
 * @param {Array<object>} [input.sources] - message set (preferred)
 * @param {string} [input.mode] - initial forward mode (`each` by default)
 * @param {string} [input.kind] - 'friend' | 'group' | 'device' | 'bot'
 * @param {string} [input.conversationId]
 * @param {string} [input.conversationName]
 * @param {string|number} [input.messageId]
 * @param {string} [input.senderId]
 * @param {string} [input.senderName]
 * @param {string} [input.friendNeblinkId]
 * @param {string} [input.direction]
 * @param {number} [input.createdAtMs]
 * @param {string} [input.date]
 * @param {string} [input.body]
 * @param {Array} [input.attachments]
 * @param {string} [input.sessionId]
 * @param {string} [input.defaultPrompt] bot 目标的默认整理要求（空 = 通稿文案）
 * @param {Array<{name: string, summary?: string}>} [input.terms] 当前项目的术语表（随附消息）
 * @param {{name?: string, path?: string, text?: string, durationLabel?: string, speakers?: number}} [input.fileCard] 录音文稿文件卡（随转发作文件附件落对话）
 * @param {() => void} [input.onSent] 发送成功后的宿主收口回调（多选转发自动退出多选；取消路径不调用）
 */
export async function openForwardPicker(input) {
  closeForwardPicker();
  const onSent = input && typeof input.onSent === 'function' ? input.onSent : null;
  pickerDefaultPrompt = input && typeof input.defaultPrompt === 'string' ? input.defaultPrompt.trim() : '';
  pickerPromptEnabled = !!pickerDefaultPrompt;
  pickerTerms = (input && Array.isArray(input.terms)) ? input.terms.filter((tm) => tm && tm.name) : [];
  pickerFileCard = (input && input.fileCard && typeof input.fileCard === 'object' && input.fileCard.name)
    ? input.fileCard
    : null;

  // Single message and message set are the same payload surface (one normalizer).
  const { sources } = normalizeForwardSources(Array.isArray(input && input.sources)
    ? input.sources
    : (input && input.sources ? input.sources : input));
  if (sources.length === 0) return;
  const mode = (input && input.mode === FORWARD_MODE_MERGE) ? FORWARD_MODE_MERGE : FORWARD_MODE_EACH;
  const multi = sources.length > 1;

  // 2026-12-15 性能整改（「转发窗口弹出时也非常卡顿」根因）：原实现在建任何 DOM
  // 之前 `await ensureBotsLoaded(...)` —— bot 缓存冷/网络慢时整张弹窗被网络等待
  // 卡住才出现。现改为：立刻用当前缓存（getCachedBots + state.sessions + 会话列表）
  // 同步建壳渲染首屏；bot 列表在后台加载完成后（若弹窗仍开着）原位刷新列表。
  const mobileLayer = isMobileLayer();
  const mobile = isMobileMode();
  const overlay = el('div', `nf-fwd-overlay${mobile ? ' is-mobile' : ''}`);
  overlay.id = 'nf-forward-picker-overlay';
  overlay.dataset.testid = 'nf-forward-picker-overlay';

  const dialog = el('div', 'nf-fwd-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', t('forwardPicker.title'));
  dialog.dataset.testid = 'nf-forward-picker';

  // 顶栏（桌面层 + 无 body.mobile-layer 的窄屏兜底）：取消 | 选择聊天 | 占位。
  // 手机层（body.mobile-layer）不建实底横条 —— 走共享顶部悬浮件 mobileSheetBack
  // （.mfs-back.g2-fab + .mobile-panel-capsule.nf-glass，mobile-chrome-spec §3.2 #48），
  // 与其它面板同一套返回钮/标题胶囊、同一套返回栈（sheet:nf-forward-picker-overlay）。
  if (!mobileLayer) {
    const header = el('div', 'nf-fwd-header');
    // 桌面层取消出口 = UI Kit 标准次级按钮（createUiButton({ variant:'secondary' })，
    // 2026-12-19 15:03 作者令「弹窗里的按钮设计要符合按钮设计标准」）：不再用裸文字
    // <button> + 私写透明底；data-testid 与 .nf-fwd-header-cancel 选择器面保留。
    const cancelBtn = createUiButton({
      variant: 'secondary',
      label: t('forwardPicker.cancel'),
      className: 'nf-fwd-header-cancel',
      onClick: () => closeForwardPicker(),
    });
    cancelBtn.dataset.testid = 'nf-forward-cancel';

    const titleEl = el('div', 'nf-fwd-header-title', t('forwardPicker.title'));
    const spacerEl = el('div', 'nf-fwd-header-spacer');
    header.append(cancelBtn, titleEl, spacerEl);
    dialog.appendChild(header);
  }

  // Sticky Search Bar —— 复用全站搜索框单源（socialSearchCore.buildFieldShell →
  // `.sf-field.nf-glass` 壳：44 高 / 12 圆角 / 16 图标 / 26 清空圆盘 / has-text 显隐 /
  // autofill 加固三道防线），不再另造 `.nf-fwd-search-box` 一套。
  const searchWrap = el('div', 'nf-fwd-search-wrap');
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.dataset.testid = 'nf-forward-search';
  const searchField = buildFieldShell(searchInput, {
    placeholder: t('forwardPicker.searchPlaceholder'),
    shellClass: 'nf-fwd-search-field',
  });
  const clearBtn = searchField.clear;
  clearBtn.classList.add('nf-fwd-search-clear');
  clearBtn.dataset.testid = 'nf-forward-search-clear';
  searchWrap.appendChild(searchField.shell);
  dialog.appendChild(searchWrap);

  // Scrollable List
  const listWrap = el('div', 'nf-fwd-list-wrap');
  listWrap.dataset.testid = 'nf-forward-list';
  dialog.appendChild(listWrap);

  // 底部来源行（示意 v2 画面 e 标注 17）：文稿名 · 时长 · 人数（+ 随附术语表条数）。
  if (pickerFileCard || pickerTerms.length) {
    const srcBar = el('div', 'nf-fwd-source');
    srcBar.dataset.testid = 'nf-forward-source';
    if (pickerFileCard) {
      srcBar.appendChild(el('b', 'nf-fwd-source-name', String(pickerFileCard.name)));
      const meta = [];
      if (pickerFileCard.durationLabel) meta.push(String(pickerFileCard.durationLabel));
      if (Number(pickerFileCard.speakers) > 0) meta.push(t('forwardPicker.sourceSpeakers', { n: String(pickerFileCard.speakers) }));
      if (meta.length) srcBar.appendChild(el('span', 'nf-fwd-source-meta', ` · ${meta.join(' · ')}`));
    }
    if (pickerTerms.length) {
      srcBar.appendChild(el('span', 'nf-fwd-source-terms', t('forwardPicker.termsAttached', { n: String(pickerTerms.length) })));
    }
    dialog.appendChild(srcBar);
  }

  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  createIconsIn(dialog);

  // 列表选中态（与消息页会话行同一 aria-selected 口径）：确认卡打开时点亮目标行。
  let confirmBackdrop = null;
  let selectedTargetId = null;
  const clearRowSelection = () => {
    selectedTargetId = null;
    listWrap.querySelectorAll('.nf-fwd-item[aria-selected="true"]').forEach((n) => n.removeAttribute('aria-selected'));
  };
  const markRowSelected = (id) => {
    selectedTargetId = id || null;
    listWrap.querySelectorAll('.nf-fwd-item').forEach((n) => {
      if (selectedTargetId && n.dataset.targetId === selectedTargetId) n.setAttribute('aria-selected', 'true');
      else n.removeAttribute('aria-selected');
    });
  };
  const closeConfirm = () => {
    if (confirmBackdrop && confirmBackdrop.parentNode) {
      confirmBackdrop.remove();
    }
    confirmBackdrop = null;
    clearRowSelection();
  };

  // 手机层返回手势 / 系统返回键：确认卡开着先关确认卡（不发送），否则关整张弹窗
  // （不发送）。手机层（body.mobile-layer）与 mobileSheetBack 共用同一条返回栈
  // （sheet:nf-forward-picker-overlay，右滑/系统返回/点返回钮 = 同一条 onBack）；
  // 无 body.mobile-layer 的窄屏兜底走顶栏取消 + 独立登记。
  let backRelease = null;
  const handleBack = () => {
    if (confirmBackdrop) closeConfirm();
    else closeForwardPicker();
  };
  if (mobileLayer) {
    const backBtn = mobileSheetBack(overlay, handleBack, { title: t('forwardPicker.title') });
    if (backBtn) {
      // 手机层返回钮即本弹窗的取消出口（与桌面取消键同语义；测试/外部契约同名）。
      backBtn.dataset.testid = 'nf-forward-cancel';
    }
    backRelease = () => { try { popBackHandler('sheet:nf-forward-picker-overlay'); } catch { /* noop */ } };
  } else if (mobile) {
    const handle = registerOverlayBack('forward-picker', handleBack, overlay);
    backRelease = handle && typeof handle.release === 'function' ? handle.release : null;
  }

  // Exclude the message-set's own conversation / session: forwarding into the window
  // it came from is not a forward. Only when the whole set comes from ONE origin —
  // a mixed set has no single origin to exclude.
  const originConvIds = [...new Set(sources.map((s) => s.conversationId).filter(Boolean))];
  const originSessionIds = [...new Set(sources.map((s) => s.sessionId).filter(Boolean))];
  const allBot = sources.every((s) => s.kind === 'bot');

  const buildGroupsNow = () => {
    const conversations = typeof dataSource.getConversations === 'function'
      ? dataSource.getConversations()
      : [];
    const bots = getCachedBots();
    const sessions = Array.isArray(state.sessions) ? state.sessions : [];
    return buildForwardTargets({
      conversations,
      bots,
      sessions,
      currentConvId: (!allBot && originConvIds.length === 1) ? originConvIds[0] : null,
      currentSessionId: (allBot && originSessionIds.length === 1) ? originSessionIds[0] : null,
    });
  };
  let allGroups = buildGroupsNow();

  const openConfirmCard = (target) => {
    closeConfirm();
    markRowSelected(target.id);
    confirmBackdrop = el('div', 'nf-fwd-confirm-backdrop');
    confirmBackdrop.dataset.testid = 'nf-forward-confirm-backdrop';

    const card = el('div', 'nf-fwd-confirm-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', t('forwardPicker.confirmTitle'));
    card.dataset.testid = 'nf-forward-confirm-card';

    // 确认卡标题 = 统一转发图标 + 标题文字（作者 2026-12-19 14:22 裁定：转发选择器
    // 内的转发语义图标同样走 forwardIcon.js 单源；textContent 仍逐字只有标题文案）。
    const cardTitle = el('div', 'nf-fwd-confirm-title');
    const cardTitleIcon = el('span', 'nf-fwd-confirm-icon');
    setHtmlTree(cardTitleIcon, FORWARD_ICON);
    cardTitle.append(cardTitleIcon, el('span', 'nf-fwd-confirm-title-text', t('forwardPicker.confirmTitle')));
    card.appendChild(cardTitle);

    const targetRow = el('div', 'nf-fwd-confirm-target');
    targetRow.appendChild(renderTargetAvatar(target, 38));
    const targetInfo = el('div', 'nf-fwd-confirm-target-info');
    targetInfo.appendChild(el('div', 'nf-fwd-confirm-target-name', target.displayName));
    targetInfo.appendChild(el('span', 'nf-fwd-kind-tag', kindBadgeFor(target)));
    targetRow.appendChild(targetInfo);
    card.appendChild(targetRow);

    // Mode switch — the batch-2 slot. `each` is the only执行 mode in this batch;
    // `merge` is rendered and addressable but reports itself unavailable (never a
    // silent degradation): the SAME `data-phase="2"` convention the action bar uses.
    // 组件单源 = js/uiKit.js createUiSegmentedBar（segmented-switch-bar-spec.md）：
    // role=radiogroup + aria-checked + 方向键切换，禁再私造平行轨道/激活态样式。
    let chosenMode = mode;
    if (multi) {
      // A single message has nothing to merge — the switch is only offered for a set.
      const modeBar = createUiSegmentedBar({
        items: [
          {
            value: FORWARD_MODE_EACH,
            label: t('forwardPicker.modeEach'),
            dataset: { testid: 'nf-forward-mode-each', mode: FORWARD_MODE_EACH },
          },
          {
            value: FORWARD_MODE_MERGE,
            label: t('forwardPicker.modeMerge'),
            dataset: { testid: 'nf-forward-mode-merge', mode: FORWARD_MODE_MERGE, phase: '2' },
          },
        ],
        value: chosenMode,
        role: 'radiogroup',
        ariaLabel: t('forwardPicker.modeLabel'),
        className: 'nf-fwd-mode-bar',
        onChange: (next) => { chosenMode = next; },
      });
      modeBar.dataset.testid = 'nf-forward-mode-row';
      card.appendChild(modeBar);
    }

    if (multi) {
      const countEl = el('div', 'nf-fwd-confirm-count', t('forwardPicker.multiCount', { n: sources.length }));
      countEl.dataset.testid = 'nf-forward-count';
      card.appendChild(countEl);
    }

    const summaryText = buildForwardPreviewSummary(sources, {
      attachmentImage: t('forwardPicker.attachmentImage'),
      attachmentFile: t('forwardPicker.attachmentFile'),
    });
    const previewBox = el('div', 'nf-fwd-confirm-preview', summaryText);
    previewBox.dataset.testid = 'nf-forward-preview';
    card.appendChild(previewBox);
    let noteInput = null;

    // 默认整理要求（标注 18）：预填可改，也可一键去掉（回到通稿文案）。
    let promptOn = pickerPromptEnabled;
    if (pickerDefaultPrompt) {
      const promptRow = el('div', 'nf-fwd-prompt-row');
      promptRow.appendChild(el('span', 'nf-fwd-prompt-hint', t('forwardPicker.promptAttachHint')));
      const promptToggle = createUiButton({
        variant: 'secondary',
        label: promptOn ? t('forwardPicker.promptDropBtn') : t('forwardPicker.promptAddBtn'),
        className: 'nf-fwd-prompt-toggle',
      });
      promptToggle.dataset.testid = 'nf-forward-prompt-toggle';
      promptRow.appendChild(promptToggle);
      card.appendChild(promptRow);

      const noteInput0 = document.createElement('textarea');
      noteInput0.className = 'nf-fwd-confirm-note';
      noteInput0.rows = 2;
      noteInput0.placeholder = t('forwardPicker.notePlaceholder');
      noteInput0.setAttribute('aria-label', t('forwardPicker.notePlaceholder'));
      noteInput0.dataset.testid = 'nf-forward-note';
      noteInput0.value = promptOn ? pickerDefaultPrompt : '';
      noteInput0.hidden = !promptOn;
      promptToggle.addEventListener('click', () => {
        promptOn = !promptOn;
        pickerPromptEnabled = promptOn;
        noteInput0.hidden = !promptOn;
        noteInput0.value = promptOn ? pickerDefaultPrompt : '';
        setUiBtnLabel(promptToggle, promptOn ? t('forwardPicker.promptDropBtn') : t('forwardPicker.promptAddBtn'));
      });
      card.appendChild(noteInput0);
      noteInput = noteInput0;
    } else {
      noteInput = document.createElement('textarea');
      noteInput.className = 'nf-fwd-confirm-note';
      noteInput.rows = 2;
      noteInput.placeholder = t('forwardPicker.notePlaceholder');
      noteInput.setAttribute('aria-label', t('forwardPicker.notePlaceholder'));
      noteInput.dataset.testid = 'nf-forward-note';
      card.appendChild(noteInput);
    }

    const errorEl = el('div', 'nf-fwd-confirm-error');
    errorEl.hidden = true;
    card.appendChild(errorEl);

    const actions = el('div', 'nf-fwd-confirm-actions');
    // 按钮单源 = js/uiKit createUiButton（ui-kit-spec §1.2）：主按钮 .ui-btn-primary
    // = 蓝宝石蓝 + 白字（亮/暗同规，禁白底黑字）；取消 = .ui-btn-secondary。
    const cCancel = createUiButton({
      variant: 'secondary',
      label: t('forwardPicker.cancel'),
      className: 'nf-fwd-btn-cancel',
      onClick: () => closeConfirm(),
    });
    cCancel.dataset.testid = 'nf-forward-confirm-cancel';

    const cSend = createUiButton({
      variant: 'primary',
      label: t('forwardPicker.send'),
      className: 'nf-fwd-btn-send',
    });
    cSend.dataset.testid = 'nf-forward-confirm-send';
    cSend.addEventListener('click', async () => {
      cSend.disabled = true;
      cCancel.disabled = true;
      setUiBtnLabel(cSend, t('forwardPicker.sending'));
      errorEl.hidden = true;
      try {
        await executeForward({ sources, target, note: noteInput.value, mode: chosenMode });
        closeConfirm();
        closeForwardPicker();
        // 2026-12-15（作者令：转发成功的通知走统一通知格式）：统一通知组件
        // modal.showToast（success 档 + action「前往查看」），删除自造 .nf-fwd-toast。
        showToast(
          multi
            ? t('forwardPicker.sentSuccessMulti', { n: sources.length, name: target.displayName })
            : t('forwardPicker.sentSuccess', { name: target.displayName }),
          'success',
          { action: { label: t('forwardPicker.jumpToTarget'), onClick: () => jumpToTarget(target) } }
        );
        // 多选转发成功后自动退出多选（作者令 2026-12-15）：统一通知弹出后由宿主
        // 收口（清勾选 + 收选择条，等同点「退出」）；取消路径不传/不调，保持多选。
        if (onSent) {
          try { onSent(); } catch { /* 宿主收口失败不得把成功发送判成失败 */ }
        }
      } catch (err) {
        cSend.disabled = false;
        cCancel.disabled = false;
        setUiBtnLabel(cSend, t('forwardPicker.send'));
        const errMsg = (err && err.message) ? err.message : 'Error';
        errorEl.textContent = t('forwardPicker.sentFailed', { error: errMsg });
        errorEl.hidden = false;
      }
    });

    actions.append(cCancel, cSend);
    card.appendChild(actions);

    confirmBackdrop.appendChild(card);
    confirmBackdrop.addEventListener('click', (e) => {
      if (e.target === confirmBackdrop) closeConfirm();
    });
    overlay.appendChild(confirmBackdrop);
    createIconsIn(card);
    noteInput.focus();
  };

  /** 列表行头像列（与消息页会话列表同一行族：`.fm-conv-avatar-col` 40px 头像）。 */
  const avatarColForItem = (item) => {
    const col = el('div', 'fm-conv-avatar-col');
    if (item.targetKind === 'bot') {
      const wrap = el('div', 'fm-avatar fm-avatar-40 bot-avatar-wrap');
      if (item.bot) wrap.appendChild(renderBotAvatarNode(item.bot, 40));
      else setHtmlTree(wrap, item.botSubKind === 'temp' ? '<i data-lucide="message-square"></i>' : '<i data-lucide="bot"></i>');
      col.appendChild(wrap);
      return col;
    }
    col.appendChild(renderTargetAvatar(item, 40));
    return col;
  };

  const renderList = () => {
    setHtmlTree(listWrap, '');
    const q = searchInput.value || '';
    const filtered = filterForwardTargets(allGroups, q);

    if (!filtered.length) {
      listWrap.appendChild(el('div', 'nf-fwd-empty', t('forwardPicker.empty')));
      return;
    }

    const frag = document.createDocumentFragment();
    for (const group of filtered) {
      const section = el('div', 'nf-fwd-section');
      section.dataset.groupKey = group.key;
      section.appendChild(el('div', 'nf-fwd-section-title', groupLabelFor(group.key)));

      for (const item of group.items) {
        // 2026-12-15（作者令：转发选会话弹窗像正常消息列表）：复用消息页会话行族
        // `.fm-row.fm-conv-row`（头像 40 + 名称/时间 + 最近一条单行摘要），保留
        // `.nf-fwd-item` / data-testid / data-target-id 既有测试与交互契约。
        const row = el('button', 'nf-fwd-item fm-row fm-conv-row');
        row.type = 'button';
        row.dataset.testid = `nf-forward-item-${item.targetKind}`;
        row.dataset.targetId = item.id;
        if (selectedTargetId && item.id === selectedTargetId) row.setAttribute('aria-selected', 'true');

        row.appendChild(avatarColForItem(item));

        const meta = el('div', 'fm-row-meta');
        const top = el('div', 'fm-conv-top');
        top.appendChild(el('span', 'fm-row-name', item.displayName));
        if (group.key === 'recent' || item.targetKind === 'bot') {
          top.appendChild(el('span', 'nf-fwd-kind-tag', kindBadgeFor(item)));
        }
        const { preview, time } = previewAndTimeFor(item);
        if (time) top.appendChild(el('span', 'fm-conv-time', time));
        meta.appendChild(top);
        const bottom = el('div', 'fm-conv-bottom');
        bottom.appendChild(el('span', 'fm-conv-summary', preview));
        meta.appendChild(bottom);
        row.appendChild(meta);

        row.addEventListener('click', () => openConfirmCard(item));
        section.appendChild(row);
      }

      frag.appendChild(section);
    }
    listWrap.appendChild(frag);
    createIconsIn(listWrap);
  };

  searchInput.addEventListener('input', renderList);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && !confirmBackdrop) {
      closeForwardPicker();
    }
  });

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (confirmBackdrop) {
        closeConfirm();
      } else {
        closeForwardPicker();
      }
    }
  };
  document.addEventListener('keydown', onKeyDown, true);

  activePicker = { overlay, onKeyDown, backRelease };
  renderList();
  if (!mobile) searchInput.focus();

  // 后台补 bot 清单（不阻塞首屏）：加载完成时弹窗若仍开着 ⇒ 原位刷新目标列表。
  void ensureBotsLoaded({ force: false, emitUpdate: false }).then(() => {
    if (!activePicker || activePicker.overlay !== overlay) return;
    allGroups = buildGroupsNow();
    renderList();
  }).catch(() => { /* non-fatal */ });
}
