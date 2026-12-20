/**
 * Pure data & payload core for the WeChat-style "Select Chat" forward picker (C-2).
 *
 * Zero DOM dependencies so it can be shared between `forwardPicker.js` (browser UI)
 * and Node unit tests (`tests/forward-picker.test.mjs`).
 *
 * Single-point `nfmsg://` locator construction delegates to `./socialLocator.js`.
 */

import {
  buildLocator,
  preferredDisplayName,
  VALID_LOCATOR_KINDS,
} from './socialLocator.js';

const VALID_SOCIAL_KIND_SET = new Set(VALID_LOCATOR_KINDS);

/**
 * Resolve target display name following `remark > displayName > username/title`.
 * @param {object} item
 * @returns {string}
 */
export function resolveTargetDisplayName(item) {
  if (!item || typeof item !== 'object') return '';
  return preferredDisplayName({
    remark: item.remark,
    displayName: item.displayName,
    username: item.username,
    title: item.title,
    conversationId: item.name || item.conversationId || item.sessionId || '',
  }) || '';
}

function normalizeText(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function timestampOf(item) {
  if (!item || typeof item !== 'object') return 0;
  const lm = item.lastMessage;
  if (lm && typeof lm === 'object') {
    const t = Number(lm.createdAtMs ?? lm.createdAt ?? lm.timestamp ?? 0);
    if (Number.isFinite(t) && t > 0) return t;
  }
  const direct = Number(item.updatedAt ?? item.lastActiveAt ?? item.createdAt ?? 0);
  return (Number.isFinite(direct) && direct > 0) ? direct : 0;
}

/**
 * Build grouped target list: recent / bot / friend / group / device.
 * @param {object} opts
 * @param {Array} [opts.conversations] - friend, group, device conversations
 * @param {Array} [opts.bots] - self-built bots from `botMode.getCachedBots()`
 * @param {Array} [opts.sessions] - sessions from `state.sessions` (main bot + temp)
 * @param {string|null} [opts.mainBotName] - current main-bot display name (falls back to a generic label)
 * @param {string|null} [opts.currentConvId] - exclude current social conversation
 * @param {string|null} [opts.currentSessionId] - exclude current bot/chat session
 * @param {number} [opts.recentLimit=8]
 * @returns {Array<{ key: string, items: Array<object> }>}
 */
export function buildForwardTargets({
  conversations = [],
  bots = [],
  sessions = [],
  mainBotName = '',
  currentConvId = null,
  currentSessionId = null,
  recentLimit = 8,
} = {}) {
  const botItems = [];
  const seenSessionIds = new Set();

  // 1. Main bot (main session) & Temp sessions from `sessions`
  for (const s of (Array.isArray(sessions) ? sessions : [])) {
    if (!s || !s.id) continue;
    const sid = String(s.id);
    if (sid.startsWith('pending-temp-')) continue;
    if (currentSessionId && sid === String(currentSessionId)) continue;
    if (s.sessionKind === 'bot') continue; // handled via `bots` (or fallback below)
    if (seenSessionIds.has(sid)) continue;
    seenSessionIds.add(sid);

    const isTemp = s.sessionKind === 'temp';
    const rawName = normalizeText(s.name);
    const displayName = isTemp
      ? (rawName || 'Temp Chat')
      : (rawName || normalizeText(mainBotName) || 'Main bot');
    botItems.push({
      id: `bot:${sid}`,
      targetKind: 'bot',
      botSubKind: isTemp ? 'temp' : 'main',
      groupKey: 'bot',
      sessionId: sid,
      displayName,
      subtitle: isTemp ? 'temp' : 'main',
      searchText: `${displayName} ${sid} ${isTemp ? 'temp' : 'main'}`.toLowerCase(),
      updatedAt: timestampOf(s),
      session: s,
    });
  }

  // 2. Self-built Bots from `bots`
  for (const b of (Array.isArray(bots) ? bots : [])) {
    if (!b || (!b.id && !b.sessionId)) continue;
    const sid = String(b.sessionId || `bot-sess-${b.id}`);
    if (currentSessionId && sid === String(currentSessionId)) continue;
    if (seenSessionIds.has(sid)) continue;
    seenSessionIds.add(sid);

    const displayName = preferredDisplayName({
      remark: b.remark,
      displayName: b.displayName || b.name,
      username: b.username,
      title: b.title,
      conversationId: sid,
    }) || 'Bot';
    botItems.push({
      id: `bot:${sid}`,
      targetKind: 'bot',
      botSubKind: 'bot',
      groupKey: 'bot',
      sessionId: sid,
      botId: b.id ?? null,
      displayName,
      subtitle: normalizeText(b.description || b.role || 'Bot'),
      searchText: `${displayName} ${b.description || ''} ${sid}`.toLowerCase(),
      updatedAt: timestampOf(b),
      bot: b,
    });
  }

  // 3. Social conversations (friend / group / device)
  const friendItems = [];
  const groupItems = [];
  const deviceItems = [];
  const seenConvIds = new Set();

  for (const c of (Array.isArray(conversations) ? conversations : [])) {
    if (!c || !c.conversationId) continue;
    const cid = String(c.conversationId);
    if (currentConvId && cid === String(currentConvId)) continue;
    if (seenConvIds.has(cid)) continue;
    seenConvIds.add(cid);

    const kind = c.kind === 'group' ? 'group' : (c.kind === 'device' ? 'device' : 'friend');
    if (kind === 'group') {
      const displayName = preferredDisplayName({
        remark: c.remark,
        displayName: c.displayName,
        title: c.title || c.name,
        conversationId: cid,
      }) || cid;
      groupItems.push({
        id: `group:${cid}`,
        targetKind: 'group',
        groupKey: 'group',
        conversationId: cid,
        displayName,
        subtitle: c.memberCount ? `${c.memberCount}` : '',
        searchText: `${displayName} ${cid}`.toLowerCase(),
        updatedAt: timestampOf(c),
        conv: c,
      });
    } else if (kind === 'device') {
      const dev = c.device || {};
      const displayName = preferredDisplayName({
        remark: dev.remark || c.remark,
        displayName: dev.displayName || dev.name || c.displayName,
        username: dev.hostname,
        title: c.title,
        conversationId: dev.deviceId || cid,
      }) || cid;
      const deviceId = String(dev.deviceId || cid.replace(/^device:/, ''));
      deviceItems.push({
        id: `device:${cid}`,
        targetKind: 'device',
        groupKey: 'device',
        conversationId: cid,
        deviceId,
        displayName,
        subtitle: normalizeText(dev.os || dev.platform || ''),
        searchText: `${displayName} ${deviceId} ${dev.os || ''}`.toLowerCase(),
        updatedAt: timestampOf(c),
        conv: c,
      });
    } else {
      const f = c.friend || {};
      const displayName = preferredDisplayName({
        remark: f.remark || c.remark,
        displayName: f.displayName || f.name || c.displayName,
        username: f.username || f.neblinkId,
        title: c.title,
        conversationId: cid,
      }) || cid;
      friendItems.push({
        id: `friend:${cid}`,
        targetKind: 'friend',
        groupKey: 'friend',
        conversationId: cid,
        friendUserId: f.userId ?? null,
        displayName,
        subtitle: normalizeText(f.neblinkId || f.username || ''),
        searchText: `${displayName} ${f.name || ''} ${f.remark || ''} ${f.neblinkId || ''} ${f.username || ''}`.toLowerCase(),
        updatedAt: timestampOf(c),
        conv: c,
      });
    }
  }

  // 4. Recent chats: merge all candidates with activity (or top items) sorted by updatedAt desc
  const allCandidates = [...friendItems, ...groupItems, ...deviceItems, ...botItems];
  const recentItems = allCandidates
    .filter((it) => it.updatedAt > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, recentLimit)
    .map((it) => ({ ...it, groupKey: 'recent' }));

  const groups = [];
  if (recentItems.length > 0) groups.push({ key: 'recent', items: recentItems });
  if (botItems.length > 0) groups.push({ key: 'bot', items: botItems });
  if (friendItems.length > 0) groups.push({ key: 'friend', items: friendItems });
  if (groupItems.length > 0) groups.push({ key: 'group', items: groupItems });
  if (deviceItems.length > 0) groups.push({ key: 'device', items: deviceItems });
  return groups;
}

/**
 * Filter grouped targets by keyword query (case-insensitive).
 * @param {Array<{ key: string, items: Array<object> }>} groups
 * @param {string} query
 * @returns {Array<{ key: string, items: Array<object> }>}
 */
export function filterForwardTargets(groups, query) {
  const q = normalizeText(query).toLowerCase();
  if (!q) return Array.isArray(groups) ? groups : [];
  const out = [];
  for (const g of (Array.isArray(groups) ? groups : [])) {
    const matched = (g.items || []).filter((item) => {
      const hay = `${item.displayName || ''} ${item.subtitle || ''} ${item.searchText || ''}`.toLowerCase();
      return hay.includes(q);
    });
    if (matched.length > 0) {
      out.push({ key: g.key, items: matched });
    }
  }
  return out;
}

/**
 * Construct canonical `nfmsg://` locator for social source messages (friend/group/device).
 * @param {object} source
 * @returns {{ ok: boolean, value?: object|null, error?: string }}
 */
export function buildSourceLocator(source) {
  if (!source || typeof source !== 'object') {
    return { ok: false, value: null, error: 'Missing source.' };
  }
  const kind = normalizeText(source.kind);
  if (!VALID_SOCIAL_KIND_SET.has(kind)) {
    return { ok: false, value: null, error: `Not a social locator kind: '${kind}'.` };
  }
  const convId = normalizeText(source.conversationId);
  const rawMsgId = source.messageId != null ? String(source.messageId).trim() : '';
  if (!convId || !rawMsgId) {
    return { ok: false, value: null, error: 'Missing conversationId or messageId.' };
  }
  const displayName = preferredDisplayName({
    remark: source.remark,
    displayName: source.conversationName || source.senderName,
    conversationId: convId,
  });
  return buildLocator({
    kind,
    conversationId: convId,
    messageId: rawMsgId,
    createdAt: typeof source.createdAtMs === 'number' ? source.createdAtMs : null,
    senderId: source.senderId ?? null,
    displayName,
  });
}

/**
 * Summarize source message for preview card (never exposes raw `nfmsg://` URI).
 * @param {object} source
 * @param {object} [labels]
 * @returns {string}
 */
export function buildSourcePreviewSummary(source, labels = {}) {
  if (!source || typeof source !== 'object') return '';
  const body = normalizeText(source.body || source.preview || '');
  const atts = Array.isArray(source.attachments) ? source.attachments : [];
  if (body) return body;
  if (atts.length > 0) {
    const first = atts[0] || {};
    const isImg = first.type === 'image' || (typeof first.mimeType === 'string' && first.mimeType.startsWith('image/'));
    if (isImg) return labels.attachmentImage || '[Image]';
    const name = normalizeText(first.name || first.filename || 'file');
    return (labels.attachmentFile || '[File] {name}').replace('{name}', name);
  }
  return '';
}

/* ── 多消息载荷（forward-generalize 批 1 · 作者 2026-12-12 裁定 1/4）───────────
 * 「转发」现在是**消息集合 × 目标集合**两个维度的动作：
 *   · 载荷面 = 一条到 N 条源消息（`sources`，DOM 顺序 = 会话顺序 = 发送顺序）；
 *   · 目标面 = bot / friend / group / device 全类型（裁定 1「全目标」）；
 *   · 模式面 = `each`（逐条原文 + 可选附言，零协议改动 —— 本批唯一可执行模式）
 *              与 `merge`（微信式合并卡片 —— 批 2 落协议与双端渲染，此处只留切换位）。
 * 判据单源在本文件：UI（`forwardPicker.js`）与两个多选宿（`messages.js` / `chat.js`）
 * 都只消费 `planForward()` 的结果，禁各自再判一次可转发性或再拼一次载荷。
 */

/** 逐条转发（本批可执行）：N 条源消息各自成条发给目标。 */
export const FORWARD_MODE_EACH = 'each';
/** 合并转发（批 2）：N 条打包成一张「聊天记录」卡。 */
export const FORWARD_MODE_MERGE = 'merge';
/** 模式清册（UI 用它渲染模式切换键，禁在 UI 里手写字符串）。 */
export const FORWARD_MODES = Object.freeze([FORWARD_MODE_EACH, FORWARD_MODE_MERGE]);

/**
 * Normalize one forward source into the canonical shape used by every leg.
 * Returns null when the item carries no usable message identity.
 * @param {object} item
 * @returns {object|null}
 */
function normalizeForwardSource(item) {
  if (!item || typeof item !== 'object') return null;
  const kind = normalizeText(item.kind);
  const messageId = item.messageId != null ? String(item.messageId).trim() : '';
  const sessionId = normalizeText(item.sessionId);
  if (!messageId && !sessionId) return null;
  const body = typeof item.body === 'string' ? item.body : '';
  const atts = Array.isArray(item.attachments) ? item.attachments.filter(Boolean) : [];
  const createdAtMs = Number(item.createdAtMs ?? item.createdAt ?? 0);
  return {
    kind: VALID_SOCIAL_KIND_SET.has(kind) ? kind : (kind === 'bot' ? 'bot' : ''),
    messageId,
    sessionId,
    conversationId: normalizeText(item.conversationId),
    conversationName: normalizeText(item.conversationName),
    remark: normalizeText(item.remark),
    senderId: item.senderId ?? null,
    senderName: normalizeText(item.senderName),
    friendNeblinkId: item.friendNeblinkId,
    direction: item.direction === 'out' ? 'out' : 'in',
    createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : 0,
    date: normalizeText(item.date),
    body,
    attachments: atts,
    // 录音导出件（Markdown 文件）：转发后在对话里是一张文件卡（示意 v2 画面 e）。
    fileCard: (item.fileCard && typeof item.fileCard === 'object' && item.fileCard.name && item.fileCard.path)
      ? { name: String(item.fileCard.name), path: String(item.fileCard.path) }
      : null,
  };
}

/**
 * Normalize a single source or an array of sources into the canonical list.
 * Order is preserved verbatim: it is the send order for `each` mode.
 * @param {object|Array<object>} input
 * @returns {{ sources: Array<object>, rejected: Array<unknown> }}
 */
export function normalizeForwardSources(input) {
  const raw = Array.isArray(input) ? input : (input ? [input] : []);
  const sources = [];
  const rejected = [];
  for (const item of raw) {
    const s = normalizeForwardSource(item);
    if (!s) { rejected.push(item); continue; }
    sources.push(s);
  }
  return { sources, rejected };
}

/**
 * Single-point forwardability judgement (supersedes the retired per-window copies).
 *
 * Author ruling 1 (2026-12-12) opens every message × every target, so the attachment
 * and device-source skips are GONE: an attachment-only message forwards its attachment
 * ids, and a message whose attachment carries no transferable id falls back to its
 * written summary — content is never silently dropped. Only two real exclusions remain:
 * an optimistic row that has not landed on the server (`fm-tmp-*`) and a row with
 * neither text nor attachments (system/placeholder rows).
 * @param {object} source
 * @returns {{ ok: boolean, why: string }}
 */
export function sourceForwardability(source) {
  const s = normalizeForwardSource(source);
  if (!s) return { ok: false, why: 'empty' };
  if (s.sessionId && !s.messageId) return { ok: false, why: 'empty' };
  if (s.messageId.startsWith('fm-tmp-')) return { ok: false, why: 'unsent' };
  const hasBody = !!s.body.trim();
  const hasAtts = s.attachments.length > 0;
  if (!hasBody && !hasAtts) return { ok: false, why: 'empty' };
  return { ok: true, why: '' };
}

/**
 * Build the preview summary for a message set (confirm card face).
 * Shows up to `limit` lines so a 20-message selection does not produce a wall of text.
 * @param {Array<object>} sources
 * @param {object} [labels]
 * @param {number} [limit]
 * @returns {string}
 */
export function buildForwardPreviewSummary(sources, labels = {}, limit = 3) {
  const list = Array.isArray(sources) ? sources : [];
  const lines = [];
  for (const s of list.slice(0, limit)) {
    const line = buildSourcePreviewSummary(s, labels).replace(/\s+/g, ' ').trim();
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

/** 被转发源的可转性子集（保持选择序）。 */
function forwardableSources(sources) {
  const { sources: list } = normalizeForwardSources(Array.isArray(sources) ? sources : []);
  return list.filter((s) => sourceForwardability(s).ok);
}

/**
 * 来源行（作者 2026-12-19 03:46 裁定）：只在正文末尾一句标明来源，
 * 例如「转发自 动态宠物制作」。多来源按选择序去重后以顿号连接。
 * @param {Array<object>} sources
 * @param {object} [labels]
 * @returns {string}
 */
export function buildForwardSourceLabel(sources, labels = {}) {
  const names = [];
  for (const s of forwardableSources(sources)) {
    const name = (s.conversationName || s.senderName || s.remark || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  if (!names.length) return '';
  const tpl = typeof labels.forwardedFrom === 'string' && labels.forwardedFrom.trim()
    ? labels.forwardedFrom
    : '转发自 {name}';
  return tpl.replace('{name}', names.join('、'));
}

/**
 * 被转发消息正文（逐字、按选择序、条与条之间空一行）+ 末尾来源行。
 * 与目标无关：Bot 注入文本 / 社媒消息正文同一口径（作者 2026-12-19）。
 * @param {Array<object>} sources
 * @param {object} [labels]
 * @returns {string}
 */
export function buildForwardMessageText(sources, labels = {}) {
  const list = forwardableSources(sources);
  const parts = [];
  for (const s of list) {
    if (typeof s.body === 'string' && s.body.trim()) parts.push(s.body);
  }
  const label = buildForwardSourceLabel(list, labels);
  if (label) parts.push(label);
  return parts.join('\n\n');
}

/**
 * 聚合被转发源消息的附件（按选择序，原对象保留：社媒附件 {id,...} / Bot 附件 {type,name,path,preview}）。
 * @param {Array<object>} sources
 * @returns {Array<object>}
 */
export function collectForwardAttachments(sources) {
  const out = [];
  for (const s of forwardableSources(sources)) {
    for (const a of s.attachments) if (a) out.push(a);
  }
  return out;
}

/** 聚合社媒附件 id（attachmentId || id，按选择序）。 */
export function collectForwardAttachmentIds(sources) {
  return collectForwardAttachments(sources)
    .map((a) => (a && (a.attachmentId || a.id) ? String(a.attachmentId || a.id) : ''))
    .filter(Boolean);
}

/**
 * Bot leg: ONE ordinary user message — body = forwarded text verbatim (blank line between
 * messages) + one source line, source attachments carried as ordinary wire attachments.
 * No `refs` (so no `[引用 · …]` injection / quote record on the server).
 * @param {object} [opts]
 * @param {Array<object>} [opts.sources]
 * @param {object} [opts.target]
 * @param {string} [opts.note]
 * @param {string} [opts.defaultPrompt]
 * @param {object} [opts.labels] - `forwardedFrom` template（如 `转发自 {name}`）
 * @returns {{ sessionId: string, content: string, refs: Array<object>, locatorUris: Array<string>, attachments: Array<object> }}
 */
export function buildBotForwardPayload({
  sources = [],
  target = null,
  note = '',
  defaultPrompt = 'Please check this forwarded message',
  labels = {},
} = {}) {
  if (!target || !target.sessionId) {
    throw new Error('Target bot sessionId is required.');
  }
  const list = forwardableSources(sources);
  if (list.length === 0) throw new Error('No forwardable source message.');

  const forwarded = buildForwardMessageText(list, labels);
  const trimmedNote = normalizeText(note);
  const content = trimmedNote
    ? (forwarded ? `${trimmedNote}\n\n${forwarded}` : trimmedNote)
    : (forwarded || normalizeText(defaultPrompt) || 'Please check this forwarded message');
  return {
    sessionId: String(target.sessionId),
    content,
    refs: [],
    locatorUris: [],
    attachments: collectForwardAttachments(list),
  };
}

/**
 * Social leg (friend / group): the optional note becomes its own leading message,
 * then ONE ordinary message carrying all forwarded texts (blank line between) + source
 * line + aggregated attachment ids (作者 2026-12-19：转发内容按普通消息注入，不逐条拆散).
 * @param {object} [opts]
 * @param {Array<object>} [opts.sources]
 * @param {object} [opts.target]
 * @param {string} [opts.note]
 * @param {object} [opts.labels]
 * @returns {{ targetKind: string, messages: Array<{ text: string, summary: string, attachmentIds: Array<string>, isNote: boolean }>, skipped: Array<{ messageId: string, why: string }> }}
 */
export function buildSocialForwardPlan({ sources = [], target = null, note = '', labels = {} } = {}) {
  const messages = [];
  const trimmedNote = normalizeText(note);
  if (trimmedNote) messages.push({ text: trimmedNote, summary: trimmedNote, attachmentIds: [], isNote: true });

  const skipped = [];
  const list = [];
  for (const raw of (Array.isArray(sources) ? sources : [])) {
    const source = normalizeForwardSource(raw);
    const f = sourceForwardability(raw);
    if (!f.ok) { skipped.push({ messageId: (source && source.messageId) || '', why: f.why }); continue; }
    list.push(source);
  }

  if (list.length > 0) {
    const parts = [];
    for (const source of list) {
      if (source.body.trim()) { parts.push(source.body); continue; }
      // 纯附件消息：附件走 attachmentIds；若源附件没有可迁移 id（Bot/设备来源），
      // 用摘要文本兜底，内容不静默丢失。
      const hasTransferableId = source.attachments.some((a) => a && (a.attachmentId || a.id));
      if (!hasTransferableId) {
        const summary = buildSourcePreviewSummary(source, labels);
        if (summary) parts.push(summary);
      }
    }
    const label = buildForwardSourceLabel(list, labels);
    if (label) parts.push(label);
    const text = parts.join('\n\n');
    const attachmentIds = collectForwardAttachmentIds(list);
    messages.push({
      text,
      summary: text || buildForwardPreviewSummary(list, labels),
      attachmentIds,
      isNote: false,
    });
  }

  return { targetKind: (target && target.targetKind) || 'friend', messages, skipped };
}

/**
 * Single-point forward planner: the ONE place that decides what a forward action
 * sends for a given (message set × target × mode). Every UI consumer executes the
 * returned plan verbatim; none of them re-derives payloads or mode branches.
 *
 * `merge` is the batch-2 slot: it is declared, addressable and testable here, and it
 * reports itself unavailable instead of silently degrading — the OpenSpec design
 * (`openspec/changes/forward-merge-card/design.md`) names this exact branch as the
 * replacement point when the merge-card protocol lands.
 * @param {object} [opts]
 * @param {Array<object>} [opts.sources]
 * @param {object} [opts.target]
 * @param {string} [opts.note]
 * @param {string} [opts.mode]
 * @param {object} [opts.labels]
 * @param {string} [opts.defaultPrompt]
 * @returns {{ ok: boolean, mode: string, reason?: string, transport?: string, payload?: object, skipped?: Array<object> }}
 */
export function planForward({
  sources = [],
  target = null,
  note = '',
  mode = FORWARD_MODE_EACH,
  labels = {},
  defaultPrompt = '',
} = {}) {
  if (!FORWARD_MODES.includes(mode)) {
    return { ok: false, mode: String(mode), reason: 'unknown-mode' };
  }
  if (mode === FORWARD_MODE_MERGE) {
    return { ok: false, mode, reason: 'merge-not-implemented' };
  }
  if (!target || (!target.sessionId && !target.conversationId && !target.deviceId)) {
    return { ok: false, mode, reason: 'missing-target' };
  }
  const { sources: list } = normalizeForwardSources(sources);
  if (list.length === 0) return { ok: false, mode, reason: 'empty-payload' };

  if (target.targetKind === 'bot') {
    const payload = buildBotForwardPayload({
      sources: list,
      target,
      note,
      defaultPrompt: defaultPrompt || 'Please check this forwarded message',
      labels,
    });
    return {
      ok: true,
      mode,
      transport: 'bot-ws',
      payload,
      skipped: list.filter((s) => !sourceForwardability(s).ok).map((s) => ({ messageId: s.messageId, why: sourceForwardability(s).why })),
    };
  }

  const plan = buildSocialForwardPlan({ sources: list, target, note, labels });
  const transferable = plan.messages.filter((m) => !m.isNote);
  if (transferable.length === 0) return { ok: false, mode, reason: 'empty-payload' };
  return {
    ok: true,
    mode,
    transport: target.targetKind === 'device' ? 'device-dropbox' : 'social-rest',
    payload: { ...plan, targetKind: target.targetKind || plan.targetKind },
    skipped: plan.skipped,
  };
}
