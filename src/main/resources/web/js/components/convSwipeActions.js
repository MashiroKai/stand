// convSwipeActions.js — WeChat-style horizontal swipe actions on conversation
// rows (mark unread/read, hide from list, archive/restore, delete with
// confirmation) + desktop right-click context menu.
//
// The gesture layer itself lives in `components/swipeActions.js`; this file is
// its thin wrapper: it keeps `enhanceConvRowSwipe`'s signature and DOM/behaviour
// (`.conv-swipe-*` classes) unchanged and owns the conversation-specific storage
// maps and delete-confirmation copy.

import { getCacheAccount } from '../fmMessageCache.js';
import { key as brandKey } from '../branding.js';
import { authHeaders } from '../flowHelpers.js';
import { t } from '../i18n.js';
import state from '../state.js';
import {
  enhanceSwipeRow,
  showConfirmModal,
  SWIPE_CLICK_SUPPRESS_MS,
  SWIPE_CLICK_SUPPRESS_PX,
  shouldSuppressRowClick,
  isSwipeBusy,
  onSwipeIdle,
  closeActiveSwipe,
  bindSwipeListContainer,
} from './swipeActions.js';

export {
  showConfirmModal,
  SWIPE_CLICK_SUPPRESS_MS,
  SWIPE_CLICK_SUPPRESS_PX,
  shouldSuppressRowClick,
  isSwipeBusy,
  onSwipeIdle,
  closeActiveSwipe,
  bindSwipeListContainer,
};

const LS_MANUAL_UNREAD = brandKey('conv_manual_unread');
const LS_HIDDEN = brandKey('conv_hidden');
const LS_BOT_ARCHIVED = brandKey('bot_session_archived');
const LS_CLEARED_BEFORE = brandKey('conv_cleared_before');
const LS_PINNED = brandKey('conv_pinned');

function readScopedMap(storageKey) {
  const acct = getCacheAccount();
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (raw && typeof raw === 'object' && raw[acct] && typeof raw[acct] === 'object') {
      return raw[acct];
    }
  } catch { /* ignore */ }
  return {};
}

function writeScopedMap(storageKey, map) {
  const acct = getCacheAccount();
  try {
    let root = {};
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (parsed && typeof parsed === 'object') root = parsed;
    } catch { /* ignore */ }
    root[acct] = map;
    localStorage.setItem(storageKey, JSON.stringify(root));
  } catch { /* ignore quota */ }
}

export function convItemKey(kind, id) {
  return `${kind}:${String(id || '')}`;
}

// ── Manual unread ("标为未读 / 标为已读") ─────────────────────────────

export function isManualUnread(itemKey) {
  if (!itemKey) return false;
  const map = readScopedMap(LS_MANUAL_UNREAD);
  return Boolean(map[itemKey]);
}

export function setManualUnread(itemKey, unread) {
  if (!itemKey) return;
  const map = readScopedMap(LS_MANUAL_UNREAD);
  if (unread) map[itemKey] = Date.now();
  else delete map[itemKey];
  writeScopedMap(LS_MANUAL_UNREAD, map);
}

export function clearManualUnread(itemKey) {
  if (!itemKey) return;
  const map = readScopedMap(LS_MANUAL_UNREAD);
  if (itemKey in map) {
    delete map[itemKey];
    writeScopedMap(LS_MANUAL_UNREAD, map);
  }
}

export function replaceManualUnreadLocal(conversationIds = []) {
  const next = {};
  const ts = Date.now();
  for (const cid of conversationIds) {
    if (!cid) continue;
    next[convItemKey('conv', cid)] = ts;
  }
  writeScopedMap(LS_MANUAL_UNREAD, next);
}

// ── Hidden conversations ("不显示") ───────────────────────────────────

export function isConvHidden(itemKey, lastMessageTs = 0) {
  if (!itemKey) return false;
  const map = readScopedMap(LS_HIDDEN);
  const hiddenAt = Number(map[itemKey]) || 0;
  if (!hiddenAt) return false;
  if (lastMessageTs > hiddenAt) {
    delete map[itemKey];
    writeScopedMap(LS_HIDDEN, map);
    return false;
  }
  return true;
}

export function hideConv(itemKey) {
  if (!itemKey) return;
  const map = readScopedMap(LS_HIDDEN);
  map[itemKey] = Date.now();
  writeScopedMap(LS_HIDDEN, map);
}

export function unhideConv(itemKey) {
  if (!itemKey) return;
  const map = readScopedMap(LS_HIDDEN);
  if (itemKey in map) {
    delete map[itemKey];
    writeScopedMap(LS_HIDDEN, map);
  }
}

// ── Archived bot/temp sessions ("归档") ─────────────────────────────────

function updateSessionArchiveInState(sessionId, archived, archivedAt = null) {
  if (!sessionId || !Array.isArray(state.sessions)) return false;
  const sid = String(sessionId);
  let changed = false;
  state.sessions = state.sessions.map((s) => {
    if (!s || s.id !== sid) return s;
    const wasArchived = s.archived === true;
    if (archived) {
      const nextAt = Number(archivedAt) || s.archivedAt || Date.now();
      if (!wasArchived || s.archivedAt !== nextAt) changed = true;
      return { ...s, archived: true, archivedAt: nextAt };
    }
    if (wasArchived || s.archivedAt != null) changed = true;
    return { ...s, archived: false, archivedAt: null };
  });
  return changed;
}

export function isBotSessionArchived(sessionId, sessionObj = null) {
  if (!sessionId) return false;
  const sid = String(sessionId);
  const obj = sessionObj && typeof sessionObj === 'object'
    ? sessionObj
    : (Array.isArray(state.sessions) ? state.sessions.find((s) => s && s.id === sid) : null);
  if (obj && typeof obj.archived === 'boolean') {
    return obj.archived;
  }
  const map = readScopedMap(LS_BOT_ARCHIVED);
  if (Number(map[sid]) > 0) return true;
  // Backward compatibility: migrate/honor legacy conv_hidden entries for sess:<id>
  const hiddenMap = readScopedMap(LS_HIDDEN);
  return Number(hiddenMap[convItemKey('sess', sid)]) > 0;
}

export function archiveBotSession(sessionId, archivedAt = null) {
  if (!sessionId) return;
  const sid = String(sessionId);
  const ts = Number(archivedAt) || Date.now();
  const map = readScopedMap(LS_BOT_ARCHIVED);
  map[sid] = ts;
  writeScopedMap(LS_BOT_ARCHIVED, map);
  unhideConv(convItemKey('sess', sid));
  updateSessionArchiveInState(sid, true, ts);
}

export function unarchiveBotSession(sessionId) {
  if (!sessionId) return false;
  const sid = String(sessionId);
  let changed = false;
  const map = readScopedMap(LS_BOT_ARCHIVED);
  if (sid in map) {
    delete map[sid];
    writeScopedMap(LS_BOT_ARCHIVED, map);
    changed = true;
  }
  const legacyKey = convItemKey('sess', sid);
  const hiddenMap = readScopedMap(LS_HIDDEN);
  if (legacyKey in hiddenMap) {
    delete hiddenMap[legacyKey];
    writeScopedMap(LS_HIDDEN, hiddenMap);
    changed = true;
  }
  if (updateSessionArchiveInState(sid, false, null)) {
    changed = true;
  }
  return changed;
}

export function syncBotArchivedFromSessions(sessions) {
  if (!Array.isArray(sessions)) return;
  const next = {};
  const unarchivedIds = new Set();
  for (const s of sessions) {
    if (!s || !s.id) continue;
    const sid = String(s.id);
    if (s.archived === true) {
      next[sid] = Number(s.archivedAt) || Date.now();
    } else {
      unarchivedIds.add(sid);
    }
  }
  writeScopedMap(LS_BOT_ARCHIVED, next);
  if (unarchivedIds.size > 0) {
    const hiddenMap = readScopedMap(LS_HIDDEN);
    let hiddenChanged = false;
    for (const sid of unarchivedIds) {
      const legacyKey = convItemKey('sess', sid);
      if (legacyKey in hiddenMap) {
        delete hiddenMap[legacyKey];
        hiddenChanged = true;
      }
    }
    if (hiddenChanged) writeScopedMap(LS_HIDDEN, hiddenMap);
  }
}

export async function persistBotSessionArchive(sessionId, archived) {
  if (!sessionId) return null;
  const sid = String(sessionId);
  const action = archived ? 'archive' : 'unarchive';
  try {
    const resp = await fetch(`/api/sessions/${encodeURIComponent(sid)}/${action}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(),
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    if (data && typeof data === 'object') {
      // #5260: only an explicit boolean server verdict overrides the local
      // state — an older/minimal reply without `archived` must not flip the
      // freshly archived row back to unarchived.
      if (typeof data.archived === 'boolean') {
        const serverArchivedAt = typeof data.archivedAt === 'number' ? data.archivedAt : null;
        if (data.archived) archiveBotSession(sid, serverArchivedAt);
        else unarchiveBotSession(sid);
      }
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

// ── Cleared-before watermark ("删除" for friend / group / device) ───────

export function getClearedBeforeTs(itemKey) {
  if (!itemKey) return 0;
  const map = readScopedMap(LS_CLEARED_BEFORE);
  return Number(map[itemKey]) || 0;
}

export function setClearedBeforeTs(itemKey, ts = Date.now()) {
  if (!itemKey) return;
  const map = readScopedMap(LS_CLEARED_BEFORE);
  map[itemKey] = Math.max(Number(map[itemKey]) || 0, Number(ts) || Date.now());
  writeScopedMap(LS_CLEARED_BEFORE, map);
}

export function isClearedBefore(itemKey, msgTs) {
  const cut = getClearedBeforeTs(itemKey);
  if (!cut) return false;
  return (Number(msgTs) || 0) <= cut;
}

// ── Pinned conversations ("置顶 / 取消置顶") ───────────────────────────

export function isConvPinnedLocal(itemKey) {
  if (!itemKey) return false;
  const map = readScopedMap(LS_PINNED);
  return Boolean(map[itemKey]);
}

export function setConvPinnedLocal(itemKey, pinned) {
  if (!itemKey) return;
  const map = readScopedMap(LS_PINNED);
  if (pinned) map[itemKey] = true;
  else delete map[itemKey];
  writeScopedMap(LS_PINNED, map);
}

export function replaceConvPinnedLocal(keys) {
  const map = {};
  for (const k of Array.isArray(keys) ? keys : []) {
    if (k) map[String(k)] = true;
  }
  writeScopedMap(LS_PINNED, map);
}

export function swipeStateSignature() {
  const u = readScopedMap(LS_MANUAL_UNREAD);
  const h = readScopedMap(LS_HIDDEN);
  const a = readScopedMap(LS_BOT_ARCHIVED);
  const c = readScopedMap(LS_CLEARED_BEFORE);
  const p = readScopedMap(LS_PINNED);
  return `${Object.keys(u).sort().join(',')}|${Object.entries(h).map(([k, v]) => `${k}:${v}`).sort().join(',')}|${Object.entries(a).map(([k, v]) => `${k}:${v}`).sort().join(',')}|${Object.entries(c).map(([k, v]) => `${k}:${v}`).sort().join(',')}|${Object.keys(p).sort().join(',')}`;
}

// ── Delete confirmation copy & modal compat wrapper ───────────────────

function deleteConfirmCopy(deleteKind, title) {
  const label = title ? `「${title}」` : '该会话';
  if (deleteKind === 'bot') {
    return {
      title: t('messages.trashDeleteBotTitle', { label }),
      desc: t('messages.trashDeleteBotDesc'),
      confirmLabel: '确认清空',
    };
  }
  if (deleteKind === 'temp') {
    return {
      title: t('messages.trashDeleteTempTitle', { label }),
      desc: t('messages.trashDeleteTempDesc'),
      confirmLabel: '确认删除',
    };
  }
  if (deleteKind === 'group') {
    return {
      title: `删除群聊 ${label} 的聊天记录？`,
      desc: '将清空本地聊天记录并从消息列表移除，不会退出该群聊。',
      confirmLabel: '确认删除',
    };
  }
  if (deleteKind === 'device') {
    return {
      title: `删除设备 ${label} 的聊天记录？`,
      desc: '将清空本地消息记录并从消息列表移除，不会解绑该设备。',
      confirmLabel: '确认删除',
    };
  }
  return {
    title: `删除与 ${label} 的聊天记录？`,
    desc: '将清空该好友的聊天记录并从消息列表移除，不会删除好友关系。',
    confirmLabel: '确认删除',
  };
}

/** 兼容包装：旧调用面保留 `(deleteKind, title, onConfirm)`，内部走通用确认卡。 */
export function showDeleteConfirmModal(deleteKind, title, onConfirm) {
  const copy = deleteConfirmCopy(deleteKind, title);
  return showConfirmModal({
    title: copy.title,
    message: copy.desc,
    confirmLabel: copy.confirmLabel,
    cancelLabel: '取消',
    danger: true,
    onConfirm,
  });
}

// ── Row enhancer wrapper: swipe track + action buttons + contextmenu ──

export function enhanceConvRowSwipe(row, opts) {
  const {
    mode = 'conversation',
    unreadCount = 0,
    pinned = false,
    deleteKind = 'direct',
    deleteLabel = '删除',
    hideLabel = '不显示',
    restoreLabel = '恢复',
    title = '',
    confirmViaModal = mode === 'contact',
    bindContextMenu = mode !== 'contact',
    onTogglePin,
    onToggleRead,
    onPopout,
    onHide,
    onRestore,
    onDelete,
  } = opts || {};
  const isContact = mode === 'contact';
  const isArchive = mode === 'archive';
  // #5260: deleted category reuses the archive row action surface, with restore
  // as the only action (no delete/permanent-delete — author ruling 2026-12-17 23:57).
  const isDeleted = mode === 'deleted';

  const actions = [];
  if (!isContact && !isArchive && !isDeleted) {
    actions.push({
      key: 'toggle-read',
      dataAction: 'toggle-read',
      label: (ctx) => (Number(ctx.meta.unreadCount) > 0 ? '标为已读' : '标为未读'),
      className: 'conv-swipe-btn-read',
      fallbackWidth: 82,
      closeAnimate: true,
      onClick: () => onToggleRead?.(),
    });
    actions.push({
      key: 'hide',
      dataAction: 'hide',
      label: hideLabel,
      className: 'conv-swipe-btn-hide',
      fallbackWidth: 72,
      onClick: () => onHide?.(),
    });
  }
  if (!isContact && (isArchive || isDeleted)) {
    actions.push({
      key: 'restore',
      dataAction: 'restore',
      label: restoreLabel,
      className: 'conv-swipe-btn-restore',
      fallbackWidth: 72,
      onClick: () => onRestore?.(),
    });
  }
  if (!isDeleted) {
    actions.push({
      key: 'delete',
      dataAction: 'delete',
      label: deleteLabel,
      className: 'conv-swipe-btn-delete',
      danger: true,
      confirm: true,
      fallbackWidth: 68,
      onClick: () => onDelete?.(),
    });
  }

  const confirmMode = isDeleted ? 'none' : (confirmViaModal ? 'modal' : 'inline');

  return enhanceSwipeRow(row, {
    actions,
    confirm: confirmMode,
    confirmActionKey: 'delete',
    inlineConfirm: {
      cancelLabel: '取消',
      confirmLabel: deleteKind === 'bot' ? '确认清空' : '确认删除',
      cancelClassName: 'conv-swipe-btn-cancel',
      confirmClassName: 'conv-swipe-btn-confirm-del',
      cancelKey: 'cancel-delete',
      confirmKey: 'confirm-delete',
      cancelWidth: 72,
      confirmWidth: 112,
      confirmClass: 'is-confirm-delete',
      onConfirm: () => onDelete?.(),
    },
    bindContextMenu,
    contextMenu: (ctx) => {
      const items = [];
      if (isDeleted) {
        // #5260: deleted category action set = restore only (no divider/delete).
        items.push({
          label: restoreLabel,
          onClick: () => onRestore?.(),
        });
        return items;
      }
      if (isArchive) {
        items.push({
          label: restoreLabel,
          onClick: () => onRestore?.(),
        });
        items.push({ divider: true });
        items.push({
          label: deleteLabel,
          danger: true,
          onClick: () => showDeleteConfirmModal(deleteKind, ctx.meta.title, onDelete),
        });
        return items;
      }
      if (onTogglePin) {
        items.push({
          label: ctx.meta.pinned ? '取消置顶' : '置顶',
          onClick: () => onTogglePin(),
        });
      }
      items.push({
        label: Number(ctx.meta.unreadCount) > 0 ? '标为已读' : '标为未读',
        onClick: () => onToggleRead?.(),
      });
      if (onPopout) {
        items.push({ divider: true });
        items.push({
          label: '独立窗口打开',
          onClick: () => onPopout(),
        });
      }
      items.push({
        label: hideLabel,
        onClick: () => onHide?.(),
      });
      items.push({ divider: true });
      items.push({
        label: deleteLabel,
        danger: true,
        onClick: () => showDeleteConfirmModal(deleteKind, ctx.meta.title, onDelete),
      });
      return items;
    },
    keyboard: isDeleted,
    classPrefix: 'conv-swipe',
    equalWidth: false,
    extraRowClass: isContact ? 'conv-swipe-item--contact' : '',
    meta: { unreadCount, pinned, title },
  });
}
