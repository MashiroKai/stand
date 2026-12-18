// chatArchiveWindow.js — 媒体查看器「定位到消息」P6：Bot/Temp 三路跳转 + 只读归档窗口
// （媒体查看器统一索引批，2026-12-18 · 定稿 §7.4）
//
// 三路：
//   ① 目标在当前 DOM → 行定位 + chatSearch.flashRow 高亮（零请求）；
//   ② 目标在 .ui.json 保留窗（1600 条）→ chatSearch.revealLocator
//      （historyAnchorResult 系列；found=false ⇒ 落入 ③）；
//   ③ 目标在保留窗外 → WS `getArchivedMessageWindow`（±25 条；跨段补齐 ≤100 条 /
//      512KB 由后端裁决）→ 只读归档叠层：顶部横幅、目标行居中闪烁、工具行简化样式、
//      媒体走 `/api/media/{itemId}`；**不碰** `#chat` 常规 DOM/分页/滚动状态，关闭即
//      卸载叠层，原视图原样保留；归档缺失/读取失败明确提示。
//
// 后端未就绪时的本地假数据适配层（与媒体索引同开关）：
//   localStorage['nf_media_mock'] === '1'（或 window.__NF_MEDIA_MOCK__ === true）
//   打开时跳过 ② 的 WS 等待（避免开发态空等超时），直接合成只读归档窗口；可用
//   localStorage['nf_media_mock_archive']（JSON `{messages, hasMore, found}`）覆盖内容。
//   默认关闭 ⇒ 走真 WS 契约：
//     请求 {type:'getArchivedMessageWindow', sessionId, requestId, mid?, ts?, role?, before, after}
//     应答 {type:'archivedMessageWindow', sessionId, requestId, found, messages, hasMore, archived?, error?}
//     （应答帧经 ws.js TERMINAL_MSG_TYPES 放行 → main.js 转发 EVENTS.NF_ARCHIVE_WINDOW_RESULT）

import { sendWs } from './ws.js';
import { EVENTS } from './events.js';
import state from './state.js';
import { t } from './i18n.js';
import { mediaMockEnabled, mediaItemUrl } from './mediaApi.js';

/** 归档窗口应答预算（与 chatSearch 定位预算同量级内收窄：归档窗是本地/近端读）。 */
const ARCHIVE_BUDGET_MS = 8000;

/** 当前只读归档叠层状态（单例）。 */
/** @type {{overlay: HTMLElement, onKey: (e: KeyboardEvent) => void, lastFocus: Element|null}|null} */
let currentOverlay = null;

/** 媒体定位身份（msg_key / mid / ts / role）。 @param {any} item */
function itemIdentity(item) {
  const msgKey = String((item && (item.msgKey || item.msg_key)) || '');
  let mid = String((item && (item.mid || item.messageId || item.msgId)) || '');
  let ts = Number(item && item.ts) || 0;
  let role = String((item && item.role) || '');
  if (msgKey) {
    if (/^tool:/.test(msgKey)) {
      // tool:<ts>:<toolName>:<ord>
      const parts = msgKey.split(':');
      if (!ts && parts[1]) ts = Number(parts[1]) || 0;
    } else if (/^ts:/.test(msgKey)) {
      // ts:<ts>:<role>:<ord>
      const parts = msgKey.split(':');
      if (!ts && parts[1]) ts = Number(parts[1]) || 0;
      if (!role && parts[2]) role = parts[2];
    } else if (!mid) {
      mid = msgKey;
    }
  }
  if (!role && item && item.origin === 'user') role = 'user';
  return { mid, ts, role, msgKey };
}

function cssEscape(s) {
  if (window.CSS && typeof CSS.escape === 'function') return CSS.escape(String(s));
  return String(s).replace(/["\\]/g, '\\$&');
}

/** 当前 DOM（主聊天容器 #chat）里按身份找行。 @param {{mid: string, ts: number}} id @param {any} item */
function findDomRow(id, item) {
  const chat = document.getElementById('chat');
  if (!chat) return null;
  const anchor = item && item._anchorEl;
  if (anchor && anchor.isConnected) {
    const r = typeof anchor.closest === 'function' ? anchor.closest('.row, .tool-card') : null;
    if (r && chat.contains(r)) return r;
  }
  if (id.mid) {
    const hit = chat.querySelector(`[data-mid="${cssEscape(id.mid)}"]`);
    if (hit) return hit.closest('.row, .tool-card') || hit;
  }
  if (id.ts) {
    const badge = chat.querySelector(`[data-ts="${cssEscape(String(id.ts))}"]`);
    if (badge) return badge.closest('.row, .tool-card') || badge;
  }
  return null;
}

/**
 * 请求只读归档窗口（WS 契约；超时/未连接返回 null，错误帧原样返回）。
 * @param {{sessionId: string, mid?: string, ts?: number, role?: string, before?: number, after?: number}} q
 * @returns {Promise<any|null>}
 */
export function requestArchivedWindow(q) {
  return new Promise((resolve) => {
    const sessionId = String((q && q.sessionId) || '');
    const requestId = `aw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let timer = 0;
    let settled = false;
    const cleanup = () => {
      window.removeEventListener(EVENTS.NF_ARCHIVE_WINDOW_RESULT, onResult);
      if (timer) { clearTimeout(timer); timer = 0; }
    };
    const done = (v) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(v);
    };
    /** @param {Event} ev */
    const onResult = (ev) => {
      const detail = /** @type {any} */ (ev && /** @type {CustomEvent} */ (ev).detail);
      if (!detail || detail.requestId !== requestId) return;
      done(detail);
    };
    window.addEventListener(EVENTS.NF_ARCHIVE_WINDOW_RESULT, onResult);
    timer = setTimeout(() => done(null), ARCHIVE_BUDGET_MS);
    let sent = false;
    try {
      sent = sendWs({
        type: 'getArchivedMessageWindow',
        sessionId,
        requestId,
        ...(q && q.mid ? { mid: String(q.mid) } : {}),
        ...(q && q.ts ? { ts: Number(q.ts) } : {}),
        ...(q && q.role ? { role: String(q.role) } : {}),
        before: Math.max(1, Math.min(200, Math.floor(Number(q && q.before) || 25))),
        after: Math.max(1, Math.min(200, Math.floor(Number(q && q.after) || 25))),
      });
    } catch (e) { sent = false; }
    if (!sent) done(null);
  });
}

/** 假数据归档窗口（只由显式开发开关开启；确定性、可直接显示）。 */
function mockArchiveWindow(id) {
  let seed = null;
  try {
    const raw = localStorage.getItem('nf_media_mock_archive');
    if (raw) seed = JSON.parse(raw);
  } catch (e) { /* storage unavailable */ }
  if (seed && Array.isArray(seed.messages)) {
    return {
      found: seed.found !== false,
      messages: seed.messages,
      hasMore: seed.hasMore === true,
      archived: true,
      mock: true,
    };
  }
  const baseTs = Number(id && id.ts) || Date.now();
  const targetMid = (id && id.mid) || `mock-arch-${baseTs}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140">`
    + `<rect width="240" height="140" fill="hsl(215,55%,48%)"/>`
    + `<text x="14" y="42" fill="#fff" font-family="sans-serif" font-size="18">ARCHIVE MOCK</text>`
    + `<text x="14" y="70" fill="#fff" font-family="sans-serif" font-size="12">/api/media/{itemId}</text>`
    + `</svg>`;
  /** @type {any[]} */
  const messages = [];
  for (let i = -3; i <= 3; i++) {
    if (i === 0) {
      messages.push({
        mid: targetMid,
        ts: baseTs,
        role: 'ai',
        text: t('media.archiveMockTarget'),
        media: [{
          itemId: 'mi_mock_archive_0001',
          kind: 'image',
          name: 'archive-sample.svg',
          src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
        }],
      });
    } else {
      messages.push({
        mid: `mock-arch-ctx-${i > 0 ? 'p' : 'n'}${Math.abs(i)}`,
        ts: baseTs + i * 60000,
        role: (i % 2 === 0) ? 'ai' : 'user',
        text: t('media.archiveMockLine', { n: Math.abs(i) }),
      });
    }
  }
  return { found: true, messages, hasMore: true, archived: true, mock: true };
}

/** 消息正文文本（兼容 text/body/content 多形态）。 @param {any} m */
function archiveMessageText(m) {
  if (!m || typeof m !== 'object') return String(m == null ? '' : m);
  const raw = m.text != null ? m.text : (m.body != null ? m.body : m.content);
  if (raw == null) return '';
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw.map((b) => {
      if (typeof b === 'string') return b;
      if (b && typeof b.text === 'string') return b.text;
      if (b && typeof b.content === 'string') return b.content;
      return '';
    }).filter(Boolean).join('\n');
  }
  return String(raw);
}

function archiveMessageRole(m) {
  const r = String((m && (m.role || m.kind)) || '').toLowerCase();
  return (r === 'user' || r === 'human') ? 'user' : 'ai';
}

function archiveMessageMid(m) {
  return String((m && (m.mid || m.messageId || m.id)) || '');
}

function archiveMessageTs(m) {
  return Number((m && (m.ts || m.createdAt)) || 0) || 0;
}

/** 媒体条目（itemId 身份；mock 可显式给 src 数据源）。 @param {any} m */
function archiveMessageMedia(m) {
  /** @type {Array<{itemId: string, kind: string, name: string, src?: string}>} */
  const out = [];
  const push = (x) => {
    if (!x) return;
    if (typeof x === 'string') { out.push({ itemId: x, kind: 'image', name: '' }); return; }
    if (typeof x !== 'object') return;
    const itemId = String(x.itemId || x.item_id || x.mediaId || '');
    if (!itemId && !x.src) return;
    out.push({
      itemId,
      kind: String(x.kind || x.media_kind || 'image'),
      name: String(x.name || ''),
      ...(typeof x.src === 'string' && x.src ? { src: x.src } : {}),
    });
  };
  if (Array.isArray(m && m.media)) m.media.forEach(push);
  if (Array.isArray(m && m.items)) m.items.forEach(push);
  if (Array.isArray(m && m.images)) m.images.forEach(push);
  if (Array.isArray(m && m.content)) {
    m.content.forEach((b) => {
      if (b && typeof b === 'object' && b.type && /image/i.test(String(b.type))) push(b);
    });
  }
  return out;
}

function isToolMessage(m) {
  if (!m || typeof m !== 'object') return false;
  const k = String(m.kind || m.type || m.role || '').toLowerCase();
  return k === 'tool' || k === 'tool_call' || !!m.toolName || !!m.tool;
}

/** 关闭只读归档叠层（恢复打开前焦点；不触碰 #chat 状态）。 */
export function closeArchiveWindow() {
  if (!currentOverlay) return;
  const { overlay, onKey, lastFocus } = currentOverlay;
  currentOverlay = null;
  window.removeEventListener('keydown', onKey);
  try { overlay.remove(); } catch (e) { /* already detached */ }
  if (lastFocus && typeof /** @type {any} */ (lastFocus).focus === 'function' && document.contains(lastFocus)) {
    try { /** @type {any} */ (lastFocus).focus(); } catch (e) { /* noop */ }
  }
}

/**
 * 打开只读归档叠层（独立挂 document.body；不读不写 #chat / 分页 / 滚动）。
 * @param {{messages: any[], hasMore?: boolean, target?: {mid?: string, ts?: number, role?: string}, sessionId?: string, archived?: boolean, mock?: boolean}} opts
 */
export function openArchiveWindow(opts) {
  if (typeof document === 'undefined') return null;
  closeArchiveWindow();
  const o = opts && typeof opts === 'object' ? opts : { messages: [] };
  const messages = Array.isArray(o.messages) ? o.messages : [];
  const target = o.target || {};

  const overlay = document.createElement('div');
  overlay.className = 'nf-archive-overlay';
  overlay.id = 'nf-archive-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('media.archiveBanner'));

  const panel = document.createElement('div');
  panel.className = 'nf-archive-panel';

  const banner = document.createElement('div');
  banner.className = 'nf-archive-banner';
  const bannerText = document.createElement('span');
  bannerText.className = 'nf-archive-banner-text';
  bannerText.textContent = t('media.archiveBanner');
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'nf-archive-close';
  closeBtn.textContent = t('media.archiveBack');
  banner.append(bannerText, closeBtn);

  const list = document.createElement('div');
  list.className = 'nf-archive-list';
  list.tabIndex = 0;
  list.setAttribute('data-nf-archive-list', '');

  /** @type {HTMLElement|null} */ let targetRow = null;
  let bestDiff = Infinity;
  messages.forEach((m) => {
    const row = document.createElement('div');
    const isTool = isToolMessage(m);
    row.className = isTool ? 'nf-archive-row nf-archive-tool' : 'nf-archive-row';
    const mid = archiveMessageMid(m);
    const ts = archiveMessageTs(m);
    if (mid) row.setAttribute('data-mid', mid);
    if (ts) row.setAttribute('data-ts', String(ts));
    const role = archiveMessageRole(m);
    row.setAttribute('data-role', role);

    const body = document.createElement('div');
    body.className = 'nf-archive-body';
    if (isTool) {
      const tool = document.createElement('div');
      tool.className = 'nf-archive-tool-name';
      tool.textContent = String(m.toolName || (typeof m.tool === 'string' ? m.tool : (m.name || 'tool')));
      const txt = archiveMessageText(m);
      if (txt) {
        const tEl = document.createElement('div');
        tEl.className = 'nf-archive-text';
        tEl.textContent = txt;
        body.append(tool, tEl);
      } else body.append(tool);
    } else {
      const txt = archiveMessageText(m);
      if (txt) {
        const tEl = document.createElement('div');
        tEl.className = 'nf-archive-text';
        tEl.textContent = txt;
        body.append(tEl);
      }
      const media = archiveMessageMedia(m);
      if (media.length) {
        const mBox = document.createElement('div');
        mBox.className = 'nf-archive-media';
        media.forEach((mi) => {
          const src = mi.src || mediaItemUrl(mi.itemId);
          if (mi.kind === 'video') {
            const v = document.createElement('video');
            v.controls = true;
            v.preload = 'metadata';
            v.src = src;
            v.className = 'nf-archive-media-el';
            mBox.append(v);
          } else {
            const img = document.createElement('img');
            img.loading = 'lazy';
            img.alt = mi.name || '';
            img.src = src;
            img.className = 'nf-archive-media-el';
            mBox.append(img);
          }
        });
        body.append(mBox);
      }
    }
    row.append(body);
    list.append(row);

    // 目标行匹配：mid 精确 > ts 容差最近（≤2000ms）> 同角色最近 ts。
    let diff = Infinity;
    if (target.mid && mid && mid === String(target.mid)) diff = 0;
    else if (target.ts && ts) {
      const d = Math.abs(ts - Number(target.ts));
      if (d <= 2000) diff = d;
    }
    if (diff < bestDiff) { bestDiff = diff; targetRow = row; }
  });

  panel.append(banner, list);
  overlay.append(panel);
  document.body.append(overlay);

  if (targetRow) {
    targetRow.classList.add('nf-archive-target');
    // 目标行居中（叠层自有滚动容器；不触碰 #chat）。
    requestAnimationFrame(() => {
      try {
        const top = targetRow.offsetTop - list.clientHeight / 2 + targetRow.offsetHeight / 2;
        list.scrollTop = Math.max(0, top);
        targetRow.classList.add('nf-archive-flash');
        setTimeout(() => targetRow && targetRow.classList.remove('nf-archive-flash'), 1700);
      } catch (e) { /* detached */ }
    });
  }

  const lastFocus = document.activeElement;
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeArchiveWindow(); } };
  window.addEventListener('keydown', onKey);
  closeBtn.addEventListener('click', () => closeArchiveWindow());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeArchiveWindow(); });
  currentOverlay = { overlay, onKey, lastFocus };
  try { closeBtn.focus(); } catch (e) { /* noop */ }
  return overlay;
}

/**
 * 「定位到消息」Bot/Temp 三路跳转（查看器顶部按钮回调；定稿 §7.4）。
 * @param {any} item 当前查看器项（含 msgKey/mid/ts/_anchorEl 等）
 * @param {{sessionId?: string}} [opts]
 * @returns {Promise<{ok: boolean, route: string, reason?: string}>}
 */
export async function locateBotMediaMessage(item, opts) {
  const sessionId = String((opts && opts.sessionId) || (state && state.activeSessionId) || '');
  if (!sessionId) return { ok: false, route: 'none', reason: 'no-session' };
  const id = itemIdentity(item);
  const active = !!(state && String(state.activeSessionId || '') === sessionId);

  // ① 当前 DOM：零请求快路径（复用 chatSearch.flashRow 高亮风格）。
  if (active) {
    const row = findDomRow(id, item);
    if (row) {
      try {
        const m = await import('./chatSearch.js');
        m.flashRow(row);
      } catch (e) {
        try { row.scrollIntoView({ block: 'center' }); } catch (e2) { /* detached */ }
      }
      return { ok: true, route: 'dom' };
    }
  }

  // ② 保留窗（.ui.json 1600 条）：复用既有 revealLocator（requestHistoryAnchor 系列）。
  //    ⚠ 本地假数据开关打开时跳过（开发态无后端应答，避免空等预算）。
  if (!mediaMockEnabled()) {
    let outcome = null;
    try {
      const m = await import('./chatSearch.js');
      outcome = await m.revealLocator({
        kind: 'bot',
        conversationId: sessionId,
        messageId: id.mid,
        ts: id.ts,
        role: id.role,
        textPrefix: '',
        fullText: '',
      });
    } catch (e) { outcome = { ok: false, reason: 'error' }; }
    if (outcome && outcome.ok) return { ok: true, route: 'retained' };
    if (!outcome || outcome.reason !== 'not-found') {
      window.__showToast?.(t('media.locateFailed'), 'error');
      return { ok: false, route: 'retained', reason: (outcome && outcome.reason) || 'error' };
    }
  }

  // ③ 保留窗外：只读归档窗口（±25 条）。
  const mock = mediaMockEnabled();
  if (!mock) window.__showToast?.(t('media.archiveLoading'), 'info');
  const win = mock
    ? mockArchiveWindow(id)
    : await requestArchivedWindow({ sessionId, mid: id.mid, ts: id.ts, role: id.role, before: 25, after: 25 });
  if (!win) {
    window.__showToast?.(t('media.locateFailed'), 'error');
    return { ok: false, route: 'archive', reason: 'timeout' };
  }
  if (win.error) {
    window.__showToast?.(t('media.archiveError'), 'error');
    return { ok: false, route: 'archive', reason: 'error' };
  }
  const messages = Array.isArray(win.messages) ? win.messages : [];
  if (win.found === false || !messages.length) {
    window.__showToast?.(t('media.archiveMissing'), 'info');
    return { ok: false, route: 'archive', reason: 'missing' };
  }
  openArchiveWindow({
    messages,
    hasMore: win.hasMore === true,
    target: id,
    sessionId,
    archived: win.archived !== false,
    mock: win.mock === true,
  });
  return { ok: true, route: 'archive' };
}
