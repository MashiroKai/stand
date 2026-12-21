// components/entityAvatar.js — 四类会话实体（bot / 好友 / 群聊 / 设备）头像的唯一取头像与回落路径。
//
// 规范：design-language/references/frontend/session-window-parity-spec.md
//   · 非 Bot 会话窗 = Bot 会话窗组件 + 实体参数；头像、资料面板、回执卡都走同一条实体管线。
//   · 四类目标头像回落链（禁一律首字母）：
//       bot    → resolveBotAvatar（本仓唯一 Bot 头像解析器 botAvatar.js；未设头像 ⇒ Bot 身份标识像素头像，不回落首字母）
//       friend → createAvatarElement（档案头像；无头像 ⇒ 首字母）
//       group  → groupAvatarGrid（成员九宫格；无成员名册 ⇒ 群名首字母）
//       device → 有自定义头像（avatarUrl）⇒ createAvatarElement；否则 ⇒ 设备类型图标 deviceAvatarEl
//                （平台图标，单源 platformDisplay；不回落首字母）
//   · 尺寸/圆角统一由 `.entity-avatar` 槽位承载（四类同尺寸同圆角，亮暗走设计令牌）。
//
// 渲染是同步的（首帧零 await）；历史回执/旧数据的头像字段缺席时由 `hydrateEntityAvatar`
// 按 targetId 现查补显（好友名单 / 群成员名册 / NebLink device state；Bot 走实时 store）。

import { createAvatarElement } from '../avatarRender.js';
import { deviceAvatarEl } from '../messages/elements.js';
import { groupAvatarGrid } from '../friendGroups.js';
import { resolveBotIdentity, createBotIdentityPill } from './botIdentityPill.js';
import { resolveBotAvatar } from '../botAvatar.js';
import { getNeblinkState } from '../neblink.js';
import * as api from '../friendsApi.js';

const SIZE_BY_KIND = { bot: 40, friend: 40, group: 40, device: 40 };
const MAX_GROUP_CELLS = 9;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function avatarBox(kind, size) {
  const box = el('span', `entity-avatar entity-avatar-${kind}`);
  box.style.width = `${size}px`;
  box.style.height = `${size}px`;
  box.dataset.entityAvatar = kind;
  return box;
}

/** 群成员格子归一（只保留 userId / name / avatarUrl 三键）。 */
function groupCellsOf(entity) {
  const raw = entity && (entity.memberAvatars || entity.cells || entity.members || entity.avatarCells);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      userId: c.userId !== undefined && c.userId !== null ? String(c.userId) : '',
      name: c.name || c.displayName || c.display_name || '',
      avatarUrl: c.avatarUrl || c.avatar || '',
    }))
    .filter((c) => c.userId || c.avatarUrl || c.name);
}

function normalizeGroupCells(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      userId: c.userId !== undefined && c.userId !== null ? String(c.userId) : '',
      name: c.name || c.displayName || c.display_name || '',
      avatarUrl: c.avatarUrl || c.avatar || '',
    }))
    .filter((c) => c.userId || c.avatarUrl || c.name);
}

/**
 * 本批**唯一 Bot 头像出口**（会话窗与回执卡 #5509 · 作者 15:08 口径预告）：
 * 回执卡 bot 目标、会话窗实体头像、代发消息 footer 身份件取 Bot 头像都经本模块这两个
 * 函数；`feat/dynamic-avatar-unify-20261219` 的统一解析器（静态模式）到位后，只换
 * `renderBotEntityAvatar` 内部实现（及 pill 的 avatar 注入点）即可全批生效。
 *
 * @param {string|Record<string, any>} botOrId
 * @param {number} [size=36]
 * @param {{name?: string, botName?: string, avatar?: any, avatarUrl?: string, updatedAt?: any, sessionId?: string}} [fallback]
 * @returns {HTMLElement|SVGElement} Bot 头像节点（真实头像；未设头像 ⇒ Bot 身份标识像素头像，不回落首字母）
 */
export function renderBotEntityAvatar(botOrId, size = 36, fallback = {}) {
  const ent = botOrId && typeof botOrId === 'object' ? botOrId : {};
  const botId = typeof botOrId === 'string'
    ? botOrId
    : (ent.botId || ent.id || '');
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  const resolved = resolveBotIdentity(botId, {
    name: fb.name || ent.name || ent.botName || '',
    avatar: fb.avatar ?? ent.avatar ?? null,
    avatarUrl: fb.avatarUrl || ent.avatarUrl || '',
    updatedAt: fb.updatedAt ?? ent.updatedAt,
    sessionId: fb.sessionId || ent.sessionId || ent.botSessionId || '',
  });
  const node = resolveBotAvatar(resolved, { mode: 'auto', size, surface: 'entity-avatar' });
  if (node && node.style) {
    node.style.width = `${size}px`;
    node.style.height = `${size}px`;
    node.style.borderRadius = '50%';
    node.style.display = 'block';
    node.style.flexShrink = '0';
  }
  return node;
}

/**
 * 本批**唯一 Bot 身份胶囊出口**（代发消息 footer / 回执卡 bot 目标）：统一 Bot 头像 +
 * 名字胶囊（`createBotIdentityPill` 单点组件，实时 Bot store 联动）。
 * 待换统一解析器（静态模式）：`feat/dynamic-avatar-unify-20261219` 解析器定型后在此处接线。
 * @param {{id?: string, botId?: string, name?: string, avatar?: any, avatarUrl?: string}} bot
 * @param {{size?: number, variant?: 'default'|'compact'|'inline', className?: string, fallbackName?: string, fallbackAvatar?: any, fallbackAvatarUrl?: string, titlePrefix?: string}} [opts]
 * @returns {HTMLSpanElement}
 */
export function renderBotEntityPill(bot, opts = {}) {
  const b = bot && typeof bot === 'object' ? bot : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  return createBotIdentityPill({
    botId: b.botId || b.id || '',
    fallbackName: o.fallbackName ?? b.name ?? '',
    fallbackAvatar: o.fallbackAvatar ?? b.avatar ?? null,
    fallbackAvatarUrl: o.fallbackAvatarUrl ?? b.avatarUrl ?? '',
    size: o.size ?? 16, // 行内统一档（botAvatar.AVATAR_SIZE_INLINE；2026-12-21 报障统一批，原 14）
    variant: o.variant || 'compact',
    className: o.className || '',
    titlePrefix: o.titlePrefix || '',
  });
}

/** 单类实体头像节点（同步；不挂外层槽位，供组合场景直接调用）。 */
export function renderEntityAvatarNode(kind, entity, size = 36) {
  const ent = entity && typeof entity === 'object' ? entity : {};
  if (kind === 'bot') {
    return renderBotEntityAvatar(entity, size, ent);
  }
  if (kind === 'device') {
    const avatarUrl = String(ent.avatarUrl || '').trim();
    if (avatarUrl) {
      return createAvatarElement({
        userId: ent.deviceId || ent.id || '',
        avatarUrl,
        name: ent.deviceName || ent.name || '',
      }, size);
    }
    return deviceAvatarEl(ent, size);
  }
  if (kind === 'group') {
    const cells = groupCellsOf(ent);
    if (cells.length) {
      const total = Number(ent.memberCount) || cells.length;
      const grid = groupAvatarGrid(cells.slice(0, MAX_GROUP_CELLS), size, total);
      if (grid) return grid;
    }
    return createAvatarElement({ name: ent.title || ent.name || ent.displayName || '' }, size);
  }
  // friend（默认）
  return createAvatarElement({
    userId: ent.userId || ent.id || '',
    avatarUrl: ent.avatarUrl || ent.avatar || '',
    name: ent.remark || ent.name || ent.displayName || '',
  }, size);
}

/**
 * 统一实体头像槽（四类同尺寸同圆角）。返回的槽位带 `data-entity-avatar="<kind>"`，
 * 内部节点来自真实头像管线（见文件头回落链）。
 * @param {'bot'|'friend'|'group'|'device'} kind
 * @param {any} entity
 * @param {number} [size]
 * @returns {HTMLSpanElement}
 */
export function renderEntityAvatar(kind, entity, size = SIZE_BY_KIND[kind] || 40) {
  const k = kind === 'bot' || kind === 'group' || kind === 'device' ? kind : 'friend';
  const box = avatarBox(k, size);
  const node = renderEntityAvatarNode(k, entity, size);
  if (node) box.appendChild(node);
  box.setAttribute('aria-hidden', 'true');
  return box;
}

function findDevice(deviceId) {
  const rel = getNeblinkState();
  if (!rel) return null;
  const id = String(deviceId || '');
  if (rel.device && String(rel.device.deviceId || rel.device.id || '') === id) return rel.device;
  const peers = Array.isArray(rel.peers) ? rel.peers : [];
  return peers.find((p) => p && String(p.deviceId || '') === id) || null;
}

/**
 * 按目标 id 现查实体数据（历史回执卡字段缺席时的补显路径）。
 * 失败/未命中一律返回 null（调用方保留首帧回落，不抛错、不阻塞）。
 * @param {'bot'|'friend'|'group'|'device'} kind
 * @param {string} targetId
 * @returns {Promise<any|null>}
 */
export async function lookupEntity(kind, targetId) {
  const id = String(targetId || '').trim();
  if (!id) return null;
  try {
    if (kind === 'friend') {
      const list = await api.getFriends();
      const hit = (list && list.friends ? list.friends : []).find((f) => f && String(f.userId) === id);
      return hit || null;
    }
    if (kind === 'group') {
      const members = await api.getGroupMembers(id);
      const cells = normalizeGroupCells(Array.isArray(members) ? members : []);
      let title = '';
      try {
        const env = await api.getGroups();
        const g = (env && env.groups ? env.groups : []).find((x) => x && (String(x.groupId) === id || String(x.conversationId) === id));
        if (g) title = g.title || '';
      } catch { /* 群名兜底可缺 */ }
      if (!cells.length && !title) return null;
      return { memberAvatars: cells, memberCount: cells.length, title };
    }
    if (kind === 'device') {
      const dev = findDevice(id);
      return dev || null;
    }
    if (kind === 'bot') {
      return resolveBotIdentity(id).isLive ? resolveBotIdentity(id) : null;
    }
  } catch { /* 现查失败 ⇒ 保持首帧回落 */ }
  return null;
}

/**
 * 历史数据现查补显：槽位先按已知字段首帧渲染（同步），再按 targetId 现查并向内替换
 * 真实头像节点（如群成员九宫格 / 好友档案头像 / 设备平台图标）。未查到时保持首帧。
 * @param {HTMLElement} slot
 * @param {'bot'|'friend'|'group'|'device'} kind
 * @param {string} targetId
 * @param {any} initialEntity
 * @param {number} [size]
 * @param {(node: HTMLElement) => void} [onNode]
 * @returns {Promise<boolean>} 是否命中了现查数据并替换
 */
export async function hydrateEntityAvatar(slot, kind, targetId, initialEntity, size, onNode) {
  if (!slot) return false;
  const fresh = await lookupEntity(kind, targetId);
  if (!fresh) return false;
  if (!slot.isConnected) return false;
  const merged = { ...(initialEntity && typeof initialEntity === 'object' ? initialEntity : {}), ...fresh };
  const node = renderEntityAvatarNode(kind, merged, size || SIZE_BY_KIND[kind] || 40);
  if (!node) return false;
  slot.replaceChildren(node);
  if (typeof onNode === 'function') onNode(node);
  return true;
}

export { normalizeGroupCells, findDevice };
