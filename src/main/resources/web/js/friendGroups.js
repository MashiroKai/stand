import { setHtmlTree } from './dom.js';
import { EVENTS } from './events.js';
// friendGroups.js — 群组一期（friendgroups 客户端腿）群域唯一属主：
// 群可用性（fail-closed）/ 群取数归一 / 建群对话框 / 群设置抽屉（成员/邀请/
// 改名/踢人/退群/解散）。会话列表合并与聊天窗渲染归 messages.js（本模块不碰
// 渲染管线）；「新的朋友」式群邀请入口归 contacts.js（本模块只供数据与对话框）。
//
// 契约来源（冻结，逐条给锚点）：
//  · 主卡案1② 接口清单（主卡:249）：POST /api/groups、GET /api/groups、
//    GET /api/groups/{id}/members、POST /api/groups/{id}/invites(+accept|decline)、
//    POST /api/groups/{id}/leave、POST /api/groups/{id}/members/{userId}/kick、
//    PUT /api/groups/{id}/title、DELETE /api/groups/{id}、
//    POST /api/groups/{id}/messages（请求/响应/校验序 = 补充卡 §5.1 逐字）。
//  · 九项裁定：成员上限 50（O①）/ 邀请需对方确认（O②/A-4）/ 退群后历史不可见
//    （O③）/ 群头像首字母占位（O④，**现行有效**）/ owner 禁退群只能解散（O⑨，
//    **现行有效**）/ 拉黑只断单聊、同群照常（O⑩）。
//  · 权限矩阵（🔴 **O⑧ 已被取代**：作者 2026-09-16 06:23 决策卡推翻「admin 只做
//    标识不赋权」；06:31 双卡追加「admin 亦可改名」+ 显式授权任命/撤销管理员路由）。
//    终版（正典 §B.1）= 邀请 owner✅/admin✅/member❌ · 踢人 owner✅（不可踢自己）/
//    admin✅（**仅普通成员**）· member❌ · 改名 owner✅/admin✅/member❌ · 解散
//    **owner 专属** · 退群 admin✅/member✅/owner❌ · 设撤管理员 **owner 专属**。
//    🔴 客户端只做 UX 入口闸，**权威闸在服务端**（禁复制第二套判定）。
//  · fail-closed（主卡 G-2 :204-206 + js/friendsApi.js:77-82 errKind）：旧网关/
//    旧服务端无群路由 ⇒ 404 ⇒ neblinkOff ⇒ 群入口隐藏 + 一次性可见提示
//    （🔴 禁把「群不可用」写成静默无反应）。
//  · 附件帧（分发器 2026-09-15 11:32 A③ 翻案）：agent 群消息可带附件引用；
//    渲染面 = fillBubble 附件卡 + 「由 Agent 发」徽章同帧共存（messages.js
//    既有管线结构性支持，本模块零参与）。

import { t } from './i18n.js';
import { createIconsIn, statusIcon, escapeHtml } from './utils.js';
import { getNeblinkState } from './neblink.js';
import * as api from './friendsApi.js';
import { errKind } from './friendsApi.js';
// ⑤ 中文输入收归（作者裁定 2026-09-12）：新增输入面必须同批接入 imeGuard，
// 禁手写组字判定（scripts/check-ime-guard.mjs 机械哨兵）。
import { bindImeGuard, isImeComposing } from './imeGuard.js';
// 头像已解码节点复用池（uifix 批 2026-09-17，「群头像没有被缓存」修复）：
// 唯一入口 = avatarRender.js（本模块只消费，不复制池/判定）。
import { avatarNodeFor, attachAvatarFallback, createAvatarElement } from './avatarRender.js';
// Bot 身份单点（批3 群 Bot 名册行头像）：全站 Bot 名称/头像展示必须经
// components/botIdentityPill.js 按 botId 实时解析（规范铁律 1；本机 Bot 命中实时
// store，他机 Bot 回落名册 displayName 兜底）。
import { renderBotAvatar } from './components/botIdentityPill.js';
import { buildPanelPageHeader } from './mobile/panelHeader.js';
import { createUiButton, createUiCloseButton, createUiPanel } from './uiKit.js';
import { registerOverlayBack } from './gesture/backSwipe.js';
// 置顶开关（群资料单面板批 2026-12-20：聊天卡并入群资料面板；toggle 三件套与
// conv 置顶真源 = profileFace 好友面同款原语，单点在 toggle.js / convSwipeActions.js）。
import { createToggle, setToggleState, setToggleBusy } from './toggle.js';
import { convItemKey, isConvPinnedLocal, setConvPinnedLocal } from './components/convSwipeActions.js';
import { canUseChatSearch } from './deviceTier.js';
import {
  createProfileSectionCard,
  createProfileSettingRow,
  createProfileNavRow,
  createProfileDangerCard,
  openProfileSubPage,
} from './components/profileCardKit.js';
import { mountCornerFabs } from './components/viewportFabs.js';

// ── 九项裁定常量（唯一落点）────────────────────────────────
// 成员上限 50（O①，root 裁定 ④「成员上限 50」）：权威闸在服务端；客户端只在
// 建群/邀请入口做 UX 预检（超限禁提交 + 可读提示），不复制第二套判定。
const GROUP_MEMBER_CAP = 50;
// 群名长度上限：对齐好友备注 REMARK_MAX=64 的既有口径（显示名不触文件系统）。
const GROUP_TITLE_MAX = 64;
// 群公告（description）长度上限：与群名 / 好友备注同 64 口径（profileFace 群介绍同值）。
const GROUP_DESC_MAX = 64;

// ── 可用性（fail-closed，主卡 G-2）─────────────────────────
// true = 群路由在（或尚未探测）；false = 网关/服务端 404 ⇒ 群入口隐藏。
// 翻转时广播一次 'fm-groups-changed'（仅翻转那一次，禁循环）。
let groupsOn = true;
let unavailableToasted = false;
// 入站群邀请的 keep-last-known 副本（取数失败 ≠ 空集，与好友域「失败≠空」同口径）。
// 邀请真源 = 契约端点 GET /api/groups/invites（`{incoming:[…]}`）；该腿单独失败
// 时保留上一拍读数，且**不**参与可用性判定（可用性判据仍只看群列表腿）。
let lastInvites = [];

/** 群路由可用性（contacts 面用于隐藏「发起群聊」入口；初值乐观 true）。 */
export function groupsAvailable() {
  return groupsOn;
}

function toastGlobal(text, kind) {
  window.__showToast?.(text, kind || 'info');
}

/** 群操作失败的统一 toast 分态：语义码优先（补充卡 §5.3：404 group_not_found /
 *  403 group_disbanded / 403 not_member 是**群终态**，与「登录失效」分态——
 *  403 身上带群语义码时不按 auth 折叠）；无语义码的 401/403 由 req() 的
 *  fm-auth-required 全局链覆盖（friendsApi.js:59-61），本函数跳过；404 无语义码
 *  = 群路由缺失（neblinkOff，fail-closed 面）；其余走 networkError 文案。
 *  返回 true = 已就地提示（调用方无须再弹）。 */
export function groupErrToast(err) {
  const code = err && err.data && (err.data.error || err.data.code);
  if (code === 'group_not_found') { toastGlobal(t('messages.groupNotFound'), 'error'); return true; }
  if (code === 'group_disbanded') { toastGlobal(t('messages.groupDisbanded'), 'error'); return true; }
  if (code === 'not_member') { toastGlobal(t('messages.groupKicked'), 'error'); return true; }
  // 越权专属码（正典 §B.4.1）：**必须可见**、且与 auth 403 分态（req() 已不派
  // 登录链，见 friendsApi.js 同批注释）。群内越权一律走本分支。
  if (code === 'not_group_admin') { toastGlobal(t('messages.groupNotAdmin'), 'error'); return true; }
  // 目标已不是成员 / 角色取值非法 / 群满：逐码可见分态（禁静默、禁报成成功）。
  if (code === 'member_not_found') { toastGlobal(t('messages.groupMemberNotFound'), 'error'); return true; }
  if (code === 'invalid_role') { toastGlobal(t('messages.groupRoleInvalid'), 'error'); return true; }
  if (code === 'owner_cannot_leave') { toastGlobal(t('messages.groupOwnerNoLeave'), 'error'); return true; }
  if (code === 'group_full') { toastGlobal(t('contacts.createGroupCap'), 'error'); return true; }
  if (!err || err.status === undefined) return false; // 网络错：fm-network-error 已覆盖
  const kind = errKind(err);
  if (kind === 'auth') return true; // 登录引导已由全局链弹出
  if (kind === 'neblinkOff') {
    toastGlobal(t('messages.groupsUnavailable'), 'error');
    return true;
  }
  toastGlobal(t('messages.networkError'), 'error');
  return true;
}

function markAvailability(next) {
  if (groupsOn === next) return;
  groupsOn = next;
  if (!next && !unavailableToasted) {
    unavailableToasted = true;
    toastGlobal(t('messages.groupsUnavailable'));
  }
  window.dispatchEvent(new CustomEvent(EVENTS.FM_GROUPS_CHANGED));
}

// ── 群 Bot 名册（批3 · 群聊 Bot）────────────────────────────
// 数据 = 服务端名册单点（GET /api/groups/{gid}/bots，friendsApi.getGroupBots）；
// 消费面两处：① 群设置抽屉 Bot 区（档案/创建者/托管设备在线/待批/移出，本文件）；
// ② composer 群发 `mentions` 组装的候选腿（messages.js，同步读缓存）。
// 缓存 = 模块级 Map（60s TTL）+ 推送失效（group_bot_invite / group_bot_changed
// ⇒ invalidateGroupBotRoster，messages.js onFriendEvent）。
//
// 🔴 404 = 旧服务端无群 Bot 能力（GBP-SCN-025 降级判据）⇒ `available:false`
// 降级态：不报错、不 toast、不重试风暴；群聊与 Bot 单聊既有功能零影响。
// 🔴 名册**只读服务端**：前端不自行统计、不本地伪造行。
const GROUP_BOT_ROSTER_TTL_MS = 60_000;
const groupBotRosterCache = new Map(); // convId -> { at, data:{available, bots, pendingBots} }

/** 群 Bot 名册（带 60s 缓存的唯一取数口）。返回
 *  `{available:boolean, bots:GroupBotEntry[], pendingBots:GroupBotEntry[]}`；
 *  `available:false` = 服务端无群 Bot 能力（404 / 其余取数失败，同降级态）。 */
export async function fetchGroupBotRoster(convId) {
  const key = String(convId || '');
  const hit = groupBotRosterCache.get(key);
  if (hit && Date.now() - hit.at < GROUP_BOT_ROSTER_TTL_MS) return hit.data;
  let data;
  try {
    const raw = await api.getGroupBots(convId);
    data = {
      available: true,
      bots: Array.isArray(raw.bots) ? raw.bots : [],
      pendingBots: Array.isArray(raw.pendingBots) ? raw.pendingBots : [],
    };
  } catch (err) {
    // 404（旧服务端）与其余失败同走降级态 —— 名册失败不阻塞群聊（fail-quiet）。
    console.debug(`[friendGroups] group bot roster unavailable conversationId=${key} status=${err && err.status}`);
    data = { available: false, bots: [], pendingBots: [] };
  }
  groupBotRosterCache.set(key, { at: Date.now(), data });
  return data;
}

/** 名册缓存失效（推送腿调用；无参 = 全清）。 */
export function invalidateGroupBotRoster(convId) {
  if (convId === undefined || convId === null || convId === '') { groupBotRosterCache.clear(); return; }
  groupBotRosterCache.delete(String(convId));
}

/** 名册缓存同步读（**只读已到手的缓存**，不发起网络）—— composer 群发
 *  `mentions` 组装腿（发送路径禁 await 取数）。未取过 ⇒ []。 */
export function cachedGroupBotRoster(convId) {
  const hit = groupBotRosterCache.get(String(convId || ''));
  if (!hit || !hit.data || !hit.data.available) return [];
  return hit.data.bots || [];
}

// ── 取数归一（群域唯一取数口）─────────────────────────────
/** 群标题回落：服务端 title 缺席/空白 ⇒ i18n 占位（禁渲染空串/undefined）。 */
export function groupTitleOf(conv) {
  const title = conv && typeof conv.title === 'string' ? conv.title.trim() : '';
  return title || t('messages.groupUntitled');
}

/**
 * 群域唯一取数口（messages.js 的 refreshConversations 与 contacts.js 的群邀请区
 * 共用，禁第二份调用点各写归一）：**两条契约腿**并行——
 *  · GET /api/groups → 裸数组 `[GroupSummary]`（行键 `groupId`）→ 会话行形状；
 *  · GET /api/groups/invites → `{incoming:[GroupInviteEntry]}`（**邀请发现真源**；
 *    此前从群列表响应里读加性 `pendingInvites` 的假设已废除——承载件无此键）。
 *
 * 返回值三态：
 *  · {groups, pendingInvites, selfUserId} — 成功（groups 已按会话行形状归一；
 *    selfUserId = 加性契约的 viewer 身份，行内面优先、邀请信封面兜底、都无 ⇒ ''）；
 *  · {groups: [], pendingInvites: [], selfUserId: ''} — 群路由 404（fail-closed：调用方按空集
 *    处理 = 群行从会话列表消失，可用性面已翻 false + 一次性提示）；
 *  · null — 鉴权/网络/5xx（keep-last-known，与好友域 refresh 同口径）。
 *
 * 邀请腿**单独失败可容**（catch ⇒ null ⇒ lastInvites 不变）：可用性判据只认群列表
 * 腿，否则一条加性端点的 404 会把整个群入口误判为「网关/服务端无群路由」。
 * @returns {Promise<{groups: any[], pendingInvites: any[], selfUserId: string}|null>}
 */
export async function refreshGroups() {
  try {
    const [env, invites] = await Promise.all([
      api.getGroups(),
      api.getGroupInvites().catch(() => null),
    ]);
    markAvailability(true);
    const groups = (env.groups || []).map(normalizeRow).filter(Boolean);
    if (invites) lastInvites = invites;
    // viewer 身份（加性契约字段）：优先取群行**行内** `selfUserId`，行面读不到
    // （零群退化）时取邀请**信封** `selfUserId`（§1.1 #2/#3）。两处都缺席 ⇒ ''
    // ⇒ 消费方回落 send-correlation 自证（禁造值）。
    const selfId = (groups.find(g => g && g.selfUserId) || {}).selfUserId
      || (invites && invites.selfUserId) || '';
    return { groups, pendingInvites: lastInvites, selfUserId: selfId };
  } catch (err) {
    if (errKind(err) === 'neblinkOff') {
      markAvailability(false);
      lastInvites = [];
      return { groups: [], pendingInvites: [], selfUserId: '' };
    }
    return null; // auth（全局链已提示）/ 网络 / 5xx ⇒ keep-last-known
  }
}

function normalizeRow(row) {
  // 与 friendsApi.normalizeGroupRow 同一消费集；此处不再二次归一（getGroups
  // 出口已归一），只过滤 null 行。
  return row && row.conversationId ? row : null;
}

// ── 本地 DOM 小件（contacts.js 同款 file-local 先例：el/avatarEl 各文件一份）─
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function avatarEl(person, size) {
  return createAvatarElement(person, size);
}

/** 危险操作确认（window.__showConfirm 既有先例，contacts.js:423 同款兜底）。 */
function confirmRun(title, text, run) {
  if (typeof window.__showConfirm === 'function') window.__showConfirm(title, text, run);
  else run();
}

// ── 群成员头像大球（批 2 · 方向 C「行数最少化」；解 = 取证批解算器移植）──────
/** 行模式表（**行数最少化**：格子数 n ⇒ 每行格数）。解法来源 = 取证批解算器
 *  `ga-builder.js::__gaSolve('rows', n)`（枚举 n 的最少行分解，按「可行域内球径
 *  最大」取胜；n ≤ 9 已全枚举固化）⇒ **运行期零解算**，只查表。
 *  n=1 [1] · 2 [2] · 3 [2,1] · 4 [2,2] · 5 [1,3,1] · 6 [3,3] · 7 [2,3,2] ·
 *  8 [3,3,2] · 9 [3,3,3]
 *  与 `friends.css` 的 `.fm-avgrid-n<n>` 逐档球径表**同源同解**：行模式 = 解的形状、
 *  球径 = 该解的最大 d（球径随档自适应：26.0 / 17.2 / 14.0 / 14.0 / 11.0 /
 *  10.0 / 10.0 / 8.2 / 8.2 px，均为 40 档口径）。旧的行模式表（微信式 [1,2]/[2,3]/[1,3,3] …
 *  + 等分格）已退役 —— 它靠「格宽 = 容器宽 ÷ 该行格数」，把头像摊成竖条。 */
const AVATAR_ROW_PATTERNS = [
  [1], [2], [2, 1], [2, 2], [1, 3, 1], [3, 3], [2, 3, 2], [3, 3, 2], [3, 3, 3],
];

/** 格内首字母兜底（**逐格**，复用既有口径：无 avatarUrl 就取名字首字符大写）。
 *  显示名优先、其次 `userId`（会话列表行只有 userId ⇒ 退化为 userId 首字符）。 */
function gridCellInitial(cell) {
  const src = (cell && (cell.name || cell.displayName || cell.userId)) || '?';
  return String(src).trim().charAt(0).toUpperCase() || '?';
}

/**
 * 群成员头像大球（**唯一实现**；三处落点共用：会话列表群行 / 群会话窗头 /
 * 群信息面板头部）。样式全部落在 `friends.css` 的 `.fm-avgrid*`（零内联色值、
 * 零内联像素算术）。
 *
 * 几何（**方向 C · 行数最少化**，作者 2026-09-16 挑定）：取证批解算器
 * `ga-builder.js::__gaSolve('rows', n)` 的**解**移植进产品件（不是把 harness 的
 * DOM/全局搬进来）—— 大球 = ⌀size 圆形容器；小球 = 圆形；球径 `d(n)` 由
 * 「**行数最少化** + 每行不越出**该行弦长** + 相邻球缝 ≥ 1.5px」三条约束取最大解出。
 * 本函数只产 **DOM 结构**（外层 `.fm-avgrid.fm-avgrid-<size>.fm-avgrid-n<n>` +
 * 每行一个 `.fm-avgrid-row` + 每球一枚 `.fm-avgrid-cell`），**几何全在 CSS**：
 * 球径 = `.fm-avgrid-n<n>` 的 `--fm-avgrid-ball`（cqw ⇒ 尺寸档 40/64/96 自动等比）、
 * 行/列缝 = `.fm-avgrid` 与 `.fm-avgrid-row` 的 `gap`（1.5px，解算器口径）。
 * （旧几何「行高 = 容器高 ÷ 行数 + 格宽 = 容器宽 ÷ 该行格数」= 方形槽 + 等分格，
 * 会把头像摊成竖条 ⇒ 已退役，见 `friends.css` 群头像段注释。）
 *
 * 降级（方案 §3.2.3）：
 *   · `cells` 为空 ⇒ **返回 null**（调用方回退现状那枚「标题首字母」头像 = 降级态，
 *     非被删态；n=0 / 名册未到 / 取数失败三态同形）
 *   · 1..9 ⇒ 按行模式铺满；逐格无 `avatarUrl` ⇒ 该格首字母兜底（**逐格**，非整图回退）
 *   · `total > 9` ⇒ **最后一格**（真实球位）显示 `+N`，N = total − 9，零遮挡
 *     （旧形态是右下角叠加角标 ⇒ 会压住第 9 枚头像）
 *
 * @param {Array<{userId?: string, avatarUrl?: string, name?: string, displayName?: string}>} cells
 *        已归一格子（**禁**传 wire 行；只消费 userId/avatarUrl/name 三个内部键）
 * @param {number} size 容器边长（px；本批落点档 = 40）
 * @param {number} [total] 成员总数（>9 时最后一格出 `+N`；缺省 = cells.length）
 * @returns {HTMLElement|null}
 */
export function groupAvatarGrid(cells, size, total) {
  const list = Array.isArray(cells) ? cells.filter(Boolean).slice(0, 9) : [];
  if (list.length === 0) return null;
  const n = list.length;
  const more = Math.max(0, (Number(total) || n) - 9);
  // `.fm-avgrid-n<n>` 供 CSS 出逐档球径；行模式取本文件那张表（两者同源同解）。
  const grid = el('div', `fm-avgrid fm-avgrid-${size} fm-avgrid-n${n}`);
  const pattern = AVATAR_ROW_PATTERNS[n - 1];
  let i = 0;
  for (const count of pattern) {
    const row = el('div', 'fm-avgrid-row');
    for (let k = 0; k < count && i < n; k += 1, i += 1) {
      const cell = list[i];
      // `+N` 占**最后一格**（真实球位）⇒ 不叠在任何头像上（零遮挡）
      const isMore = more > 0 && i === n - 1;
      const c = el('span', isMore ? 'fm-avgrid-cell fm-avgrid-more' : 'fm-avgrid-cell');
      if (isMore) {
        c.textContent = `+${more}`;
      } else {
        const fallback = gridCellInitial(cell);
        /** 头像件载荷（含展示名；模块参数面只声明身份两键）。@type {any} */
        const person = { userId: cell.userId, avatarUrl: cell.avatarUrl, displayName: cell.displayName || cell.name };
        const node = cell.avatarUrl ? avatarNodeFor(person) : null;
        if (node) {
          attachAvatarFallback(node, c, fallback);
          c.appendChild(node);
        } else {
          c.textContent = fallback;
        }
      }
      row.appendChild(c);
    }
    grid.appendChild(row);
  }
  // 装饰性组合（群名已是同义的可见文本）⇒ 与既有 avatarEl 同口径 aria-hidden。
  grid.setAttribute('aria-hidden', 'true');
  return grid;
}

// ── 成员行标签（**唯一**判据；气泡发送者名与成员抽屉行两渲染点必须逐字同结果）──
// 优先序 = 「好友备注 > 显示名」：备注是纯本地态（上游永不带该键），群成员腿又是
// 零注入原文代理 ⇒ 从好友快照查表取（`api.friendRemarkOf`，单点）。非好友成员 /
// 无备注 / 快照未装载 ⇒ 回落 `mem.name || mem.userId`（作者裁定：非好友不新增录入面，
// 自然收敛到显示名）。与 `messages.js::groupSenderNameOf` 同判据、同取值点。
function groupMemberLabel(mem) {
  return api.friendRemarkOf(mem && mem.userId) || (mem && (mem.name || mem.userId)) || '';
}

/** 已渲染成员行就地重打（`fm-remark-changed` 的群面回填腿；属主 = 本模块，禁他处写
 *  这份 DOM）。全量重算，增量写法会把旧文本钉死 ⇒ 备注变更没有覆盖路径。
 *
 *  Display-name fallback travels on the row itself (`data-display-name`) instead of a
 *  side map: the same signal shape the bubble leg uses (`data-sender-id`), so the two
 *  render points stay on one convention and this function holds no state of its own. */
export function repaintGroupMemberLabels(rootEl) {
  if (!rootEl) return;
  for (const nameEl of rootEl.querySelectorAll('.fm-member-row[data-user-id] .fm-member-name, .fm-gs-mem[data-user-id] .fm-member-name')) {
    const row = /** @type {HTMLElement} */ (nameEl.closest('.fm-member-row, .fm-gs-mem'));
    nameEl.textContent = api.friendRemarkOf(row.dataset.userId) || row.dataset.displayName || '';
  }
}

// ── 好友多选器（建群 / owner 邀请 共用一份，禁两份选择面）───────────────
// 拉黑好友不进候选（O⑩ 拉黑只断单聊的保守面：不主动把拉黑对象拉进群；已在同
// 群的拉黑对象照常可见 —— 那是服务端成员闸 + 渲染面的事，与本选择器无关）。
/**
 * @param {{excludeIds?: Set<string>, selected?: Set<string>, emptyKey?: string}} [opts]
 *   `emptyKey` = 空态文案键（0 人可邀）。默认 `contacts.empty`（既有键 ⇒ 群设置
 *   抽屉调用点零改动、零文案漂移）；建群面板传 `contacts.createGroupEmpty`
 *   给**可操作引导**（作者 2026-09-16 令：空态要有引导文案）。
 */
function buildFriendPicker(opts) {
  const exclude = opts && opts.excludeIds;
  const selected = (opts && opts.selected) || new Set();
  const emptyKey = (opts && opts.emptyKey) || 'contacts.empty';
  const wrap = el('div', 'fm-pick-list');
  wrap.setAttribute('role', 'listbox');
  wrap.setAttribute('aria-multiselectable', 'true');
  api.getFriends().then((data) => {
    setHtmlTree(wrap, '');
    const list = (data && data.friends || []).filter(f => f && f.userId && !f.blocked
      && !(exclude && exclude.has(String(f.userId))));
    if (list.length === 0) {
      wrap.appendChild(el('div', 'fm-empty', t(emptyKey)));
      return;
    }
    for (const f of list) {
      const row = el('div', 'fm-pick-row' + (selected.has(String(f.userId)) ? ' on' : ''));
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(selected.has(String(f.userId))));
      row.dataset.userId = String(f.userId);
      row.appendChild(avatarEl(f, 36));
      const meta = el('div', 'fm-row-meta');
      meta.appendChild(el('div', 'fm-row-name', f.remark || f.name || f.neblinkId));
      meta.appendChild(el('div', 'fm-row-sub', f.neblinkId || ''));
      row.appendChild(meta);
      const tick = el('span', 'fm-pick-tick');
      setHtmlTree(tick, '<i data-lucide="check"></i>');
      row.appendChild(tick);
      row.addEventListener('click', () => {
        const id = String(f.userId);
        if (selected.has(id)) selected.delete(id); else selected.add(id);
        row.classList.toggle('on', selected.has(id));
        row.setAttribute('aria-selected', String(selected.has(id)));
      });
      wrap.appendChild(row);
    }
    createIconsIn(wrap);
  }).catch(() => {
    setHtmlTree(wrap, '');
    wrap.appendChild(el('div', 'fm-empty', t('contacts.listError')));
  });
  return wrap;
}

// ── 建群对话框（contacts 面入口；成功后经 fm-groups-changed 交 messages 开窗）─
/** 发起群聊：选好友（可多选）+ 群名 → POST /api/groups `{title}`（**契约只有
 *  title 一个字段**：GroupCreateBody，model.rs:828-830）——建群成功后对选中好友
 *  **逐个 POST /api/groups/{id}/invites `{userId}`**（契约里成员只能经
 *  invite+accept 入群，groups.rs:229-297；承载件无 memberIds ⇒ 发 memberIds 会被
 *  服务端静默丢弃，等于选了白选）。
 *  标题**必填**（trim 后非空）：服务端 valid_group_title 空串 ⇒ 422 invalid_title
 *  （groups.rs:96-106,161-162），客户端做同判据 UX 预检（权威闸仍在服务端）。
 *  成员上限 50 同样做 UX 预检（含本机 1 人）；权威闸在服务端（超限 422/403 走
 *  groupErrToast）。
 *
 *  视觉骨架（**2026-11-06 统一面板批**起，作者 08:48 令；前身 = 2026-09-16 四段）：
 *   ① 顶栏 `.fm-modal-header` = 左上返回圆钮（`.fm-pick-back` ∈ `.g2-fab` 悬浮圆钮族）
 *      + 标题 `.fm-modal-name`（**全面板只此一处**；字阶/字重/字色 = 项目面板
 *      `.wsp-title` 同一套：`--ds-fs-title` / 600 / `--color-frame-text-bright`）
 *   ② 主体 `.fm-pick-body`（输入区 + 列表区两个 `.fm-gs-section`，单一滚动容器）
 *   ③ 主操作 = 右下悬浮圆形加号 `.fm-pick-fab`（`.g2-fab` + `.nf-glass`；与 Canvas
 *      右下悬浮圆钮同尺寸/同离边距档；四态由 glass.css 圆钮级浮件档单源承载）
 *  ② 的章节标签与输入行类名取**群设置抽屉同族**（`.fm-gs-title` /
 *  `.fm-gs-title-row` / `.fm-gs-rename` / `.fm-gs-rename-input`）⇒ 两面板层次同源，
 *  禁另起一套间距/字号档。
 *  🔴 操作键 = 悬浮圆钮（**不是** Glass 主键文本键）：`.fm-create-submit` /
 *  `cfg-btn-primary` / `.fm-pick-foot` 三条消费面同批退役，材质与四态（rest 玻璃 /
 *  hover 抬亮 / active 缩放 / disabled opacity .35 + not-allowed）由
 *  `css/glass.css` 的圆钮级浮件档**单源**承载（与 deck-fab / ask-fab 同一条规则）。
 *  🔴 使能闸（本函数单点 `refreshSubmit`）= **已选 ≥1 人**（作者逐字：「一开始没有
 *  勾选其他联系人时，应该处于不可点击状态」）。群名必填仍由服务端契约权威判定，
 *  客户端在点击时就地提示（不再压灰加号）。任一处就地改 `fab.disabled` 都会绕过
 *  该闸，禁写第二份判定。
 */
export function openCreateGroupDialog() {
  if (!getNeblinkState().loggedIn) return;
  const isMobile = document.body.classList.contains('mobile-layer');
  const selected = new Set();
  const overlay = el('div', 'cfg-modal-overlay');
  overlay.id = 'fm-group-create-overlay';

  let backHandle = null;
  const close = () => {
    backHandle?.release?.();
    overlay.remove();
  };
  backHandle = registerOverlayBack('create-group', close, overlay);

  // ── ② 输入区（群名必填 · imeGuard 接入）
  const nameSec = el('div', 'fm-gs-section');
  const nameLabel = el('label', 'fm-gs-title', t('contacts.createGroupName'));
  const nameInput = document.createElement('input');
  nameInput.id = 'fm-group-create-name';
  nameLabel.htmlFor = nameInput.id;
  nameInput.className = 'cfg-input fm-gs-rename-input';
  nameInput.type = 'text';
  nameInput.maxLength = GROUP_TITLE_MAX;
  nameInput.placeholder = t('contacts.createGroupNameHint');
  nameInput.autocomplete = 'off';
  bindImeGuard(nameInput);
  nameInput.addEventListener('keydown', (e) => { if (isImeComposing(e, nameInput)) e.stopPropagation(); });
  const nameRow = el('div', 'fm-gs-rename');
  nameRow.appendChild(nameInput);
  nameSec.append(nameLabel, nameRow);

  // ── ③ 列表区（章节标签 + 已选人数徽标 + 好友多选名册；空态给可操作引导）
  const pickSec = el('div', 'fm-gs-section');
  const pickHead = el('div', 'fm-gs-title-row');
  pickHead.appendChild(el('div', 'fm-gs-title', t('contacts.createGroupMembers')));
  const counter = el('span', 'fm-pick-count', t('contacts.createGroupSelected', { n: 0 }));
  pickHead.appendChild(counter);
  pickSec.appendChild(pickHead);
  const picker = buildFriendPicker({ selected, emptyKey: 'contacts.createGroupEmpty' });
  pickSec.appendChild(picker);

  // ── ④ 主操作 = 统一面板右下蓝宝石蓝圆角确认按钮（纯图标 · createUiButton primary）
  const fab = createUiButton({
    variant: 'primary',
    icon: 'check',
    iconOnly: true,
    ariaLabel: t('contacts.createGroupSubmit'),
    title: t('contacts.createGroupSubmit'),
    className: 'ui-fab-primary fm-pick-fab',
    disabled: true,
  });

  const { panel: modal, header, titleEl, body: bodyBox } = createUiPanel({
    title: t('contacts.createGroupTitle'),
    ariaLabel: t('contacts.createGroupTitle'),
    isMobile,
    className: 'fm-pick-modal',
    bodyNodes: [nameSec, pickSec],
    actions: [fab],
  });
  bodyBox.classList.add('fm-pick-body');

  // ── ① 顶栏（手机层走共享 buildPanelPageHeader；桌面端同步顶部胶囊设计：左上圆形毛玻璃 × + 居中玻璃胶囊标题）
  if (isMobile) {
    header.replaceWith(buildPanelPageHeader({ label: t('contacts.createGroupTitle'), onBack: close }));
  } else {
    header.classList.add('fm-pick-header');
    titleEl.classList.add('nf-glass');
    const closeBtn = createUiCloseButton({
      ariaLabel: t('contacts.close') || '关闭',
      title: t('contacts.close') || '关闭',
      className: 'fm-pick-close',
      onClick: close,
    });
    header.prepend(closeBtn);
  }

  function refreshSubmit() {
    const n = selected.size;
    fab.disabled = n === 0;
    counter.textContent = t('contacts.createGroupSelected', { n });
    counter.classList.toggle('on', n > 0);
  }

  fab.addEventListener('click', async () => {
    if (fab.disabled) return;
    const groupName = nameInput.value.trim();
    if (!groupName) {
      toastGlobal(t('contacts.createGroupNameRequired'), 'error');
      nameInput.focus();
      return;
    }
    if (selected.size + 1 > GROUP_MEMBER_CAP) {
      toastGlobal(t('contacts.createGroupCap'), 'error');
      return;
    }
    fab.disabled = true;
    try {
      const conv = await api.createGroup(groupName);
      let failed = 0;
      for (const uid of [...selected]) {
        try { await api.inviteToGroup(conv && conv.conversationId, uid); } catch { failed++; }
      }
      close();
      window.dispatchEvent(new CustomEvent(EVENTS.FM_GROUPS_CHANGED, {
        detail: { openConversationId: conv && conv.conversationId },
      }));
      if (failed > 0) toastGlobal(t('messages.groupInviteFailed', { n: failed }), 'error');
      else toastGlobal(t('messages.groupCreated'));
    } catch (err) {
      refreshSubmit();
      groupErrToast(err);
    }
  });

  picker.addEventListener('click', refreshSubmit);

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  refreshSubmit();
  createIconsIn(modal);
}

// ── 群聊配置面板（#4810 阶段 2；2026-12-18）────────────────────────────────
// 取代旧群设置抽屉（buildGroupSettings）与旧下拉浮层：唯一入口 = 打开本面板。
// 壳 / 间距 / 字号 = Bot 资料卡 + profile-card 统一标准（真实产品类名 + 产品样式
// 表；不设 data-profile-card ⇒ 仅消费同一套壳，不进登记表）。页面：
//   · 主页 = Hero（72px 群头像 / 群名 / 群聊徽标 / 成员数）+ 信息卡（群聊名称 +
//     群公告）+ 成员网格卡（添加 / 移出模式）+ 导航卡（群资料 / 群 Bot）+ 危险卡
//     （owner 解散 / 其他人退出）；
//   · 移出模式 = 同主页 data-state="remove"：可踢成员头像右上红减号徽标、减号钮隐、
//     完成钮显（v3 样张已批设计）；
//   · 群 Bot 子页 = 待批准 / 已批准 / 已加入行 + 始终可见的「添加 Bot」入口；空态 =
//     说明一行 + 添加入口（无空标题）；
//   · 成员详情 / 群公告 / 添加成员 / 添加 Bot = 同壳子页（openProfileSubPage）。
//
// 权限矩阵（正典 §B.1 终版；客户端只做 UX 入口闸，权威闸在服务端）：
//  · owner = 改名 / 邀请 / 踢人（不可踢自己）/ 解散（专属）/ 设撤管理员（专属）
//  · admin = 改名 / 邀请 / 踢人（仅普通成员）· member = 退群（无管理动作）
//  · 退群：owner ❌（owner_cannot_leave，只给解散）；admin / member ✅
//  · 群 Bot：成员可申请自己名下 Bot 入群；批准 / 拒绝 / 移出 = owner/admin（移出
//    还允许创建者本人）；待批列表由服务端只对 owner/admin 下发。
//  · 旧服务端无群 Bot 能力（名册 404）⇒ 导航「群 Bot」行静态缺席（GBP-SCN-025）。
let activeGroupSettingsHandle = null;
const ownPendingBotApplies = new Map(); // `${groupId}|${ownerUserId}|${botId}` → 本地待批准行

/**
 * 打开群聊配置面板。
 * @param {any} conv 群会话行（kind === 'group'）
 * @param {{toast?: (s: string) => void, close?: () => void, onChanged?: () => void}} [hooks]
 * @returns {{close: () => void, host: HTMLElement} | null}
 */
export function openGroupSettings(conv, hooks = {}) {
  const groupId = String((conv && conv.conversationId) || '');
  if (!groupId) return null;
  activeGroupSettingsHandle?.close?.();
  activeGroupSettingsHandle = null;

  const isMobile = document.body.classList.contains('mobile-layer');
  const toast = (s) => { if (typeof hooks.toast === 'function') hooks.toast(s); };
  const changed = () => { if (typeof hooks.onChanged === 'function') hooks.onChanged(); };

  const state = {
    title: groupTitleOf(conv),
    description: typeof conv.description === 'string' ? conv.description : '',
    remark: typeof conv.remark === 'string' ? conv.remark : '',
    myRole: conv.myRole || 'member',
    memberCount: Number(conv.memberCount) || 0,
    members: [],
    membersLoaded: false,
    membersError: '',
    roster: { available: false, bots: [], pendingBots: [] },
    rosterLoaded: false,
    selfUserId: String(conv.selfUserId || ''),
    removeMode: false,
  };

  // 权限矩阵（正典 §B.1 终版）：客户端只做 UX 入口闸，权威闸在服务端。
  const isOwner = () => state.myRole === 'owner';
  const isAdmin = () => state.myRole === 'admin';
  const canRename = () => isOwner() || isAdmin();
  const canInvite = () => isOwner() || isAdmin();
  const canKick = (mem) => (isOwner() ? mem.role !== 'owner' : (isAdmin() ? mem.role === 'member' : false));

  let closed = false;
  let activeSubPage = null;
  let backHandle = null;
  let suppressGroupsChanged = false;

  const summarize = (str, max = 24) => {
    const s = String(str || '').trim();
    if (!s) return '';
    return s.length > max ? `${s.slice(0, max)}…` : s;
  };
  const emitGroupsChanged = () => {
    suppressGroupsChanged = true;
    try { window.dispatchEvent(new CustomEvent(EVENTS.FM_GROUPS_CHANGED)); }
    finally { suppressGroupsChanged = false; }
  };

  // ── 壳（Bot 资料卡同壳：真实产品类名 + 产品样式表）。群资料单面板批
  //    （2026-12-20，方案①）：本面板接管 `group-profile` 登记位（profile-card
  //    标准 §1 登记表已改指本函数），`data-profile-card` 挂 here —— 反绕过扫描
  //    （check-profile-card-standard §5）与对比度机检（dark-input-contrast）都按它寻址。
  const host = el('div', isMobile ? 'mobile-subpage profile-mobile-subpage' : 'bot-modal-backdrop fm-gs-backdrop');
  if (isMobile) host.dataset.subpage = 'group-settings';
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-modal', 'true');
  host.setAttribute('aria-label', state.title);

  const frame = el('div', 'bot-profile-modal-frame');
  const modal = el('div', isMobile
    ? 'mobile-subpage-scroll bot-subpage-scroll bot-profile-ap-shell profile-card-ap-shell fm-gs-modal fm-group-settings'
    : 'bot-modal bot-profile-modal bot-profile-ap-shell profile-card-ap-shell fm-gs-modal fm-group-settings');
  modal.dataset.fmGsPanel = 'group-settings';
  modal.dataset.profileCard = 'group-profile';
  modal.dataset.state = 'default';
  if (isMobile) {
    host.appendChild(modal);
  } else {
    frame.appendChild(modal);
    host.appendChild(frame);
  }

  // 面板名 = 「群资料」（方案① 样稿：桌面 p-title / 手机 capsule 同词；群名只住
  // Hero —— 一名一处，窗头已有群名，面板头不再复读）。
  const titleEl = el('h3', 'bot-profile-modal-title', t('profile.groupTitle'));
  let mobileCapsule = null;
  if (!isMobile) {
    const header = el('div', 'bot-profile-modal-header');
    header.appendChild(createUiCloseButton({
      className: 'fm-gs-close',
      ariaLabel: t('modal.close'),
      title: t('modal.close'),
      onClick: () => closePanel(),
    }));
    header.appendChild(titleEl);
    modal.appendChild(header);
  }

  // ── Hero（群头像 72px / 群名 / 群聊徽标 / 成员数，同 Bot 资料卡）───────────
  const hero = document.createElement('section');
  hero.className = 'profile-hero bot-profile-hero';
  const avatarWrap = el('div', 'profile-hero-avatar-wrap');
  const avatarBox = el('div', 'ap-avatar-box bot-profile-avatar-box');
  const avatarRing = el('div', 'bot-profile-avatar-ring');
  avatarRing.appendChild(createAvatarElement({ name: state.title }, 72));
  avatarBox.appendChild(avatarRing);
  avatarWrap.appendChild(avatarBox);
  hero.appendChild(avatarWrap);
  const nameRow = el('div', 'profile-hero-name-row');
  const heroName = el('div', 'profile-hero-name bot-profile-hero-name', state.title);
  nameRow.appendChild(heroName);
  nameRow.appendChild(el('span', 'profile-hero-pill', t('profile.groupBadge')));
  hero.appendChild(nameRow);
  const heroSub = el('div', 'profile-hero-sub', '');
  hero.appendChild(heroSub);
  modal.appendChild(hero);

  const config = el('div', 'bot-profile-section bot-profile-config-section');
  modal.appendChild(config);

  function paintHeroSub() {
    const n = Math.max(Number(state.memberCount) || 0, state.members.length || 0);
    // 群资料单面板批（2026-12-20，方案①）：副题 = 「N 名成员 · M 个 Bot」（M = 名册
    // active Bot 数）；名册不可用（旧服务端 / 取数失败，fail-quiet 面）⇒ 退回既有
    // 「N 名成员」单段，不对未知清单伪造 0。
    if (state.roster.available) {
      heroSub.textContent = t('messages.memberCountWithBots', { n, m: state.roster.bots.length });
    } else {
      heroSub.textContent = t('messages.memberCount', { n });
    }
  }
  paintHeroSub();

  // ── 信息卡：群聊名称（行内输入，owner/admin 可改）+ 群公告（子页）──────────
  const infoCard = createProfileSectionCard('fm-gs-info-card');
  const titleInput = document.createElement('input');
  titleInput.className = 'bot-input bot-profile-name-input profile-inline-input';
  titleInput.type = 'text';
  titleInput.maxLength = GROUP_TITLE_MAX;
  titleInput.value = state.title;
  titleInput.placeholder = t('contacts.createGroupName');
  titleInput.autocomplete = 'off';
  titleInput.setAttribute('aria-label', t('messages.groupChatName'));
  titleInput.disabled = !canRename();
  bindImeGuard(titleInput);
  const titleRow = createProfileSettingRow({
    icon: 'type',
    title: t('messages.groupChatName'),
    ctrlEl: titleInput,
    extraClass: 'fm-gs-title-row',
    dataset: { fmGsField: 'title' },
  });
  infoCard.group.appendChild(titleRow.frag);

  let titleSaving = false;
  async function commitTitle() {
    if (closed || titleSaving || !canRename()) return;
    const next = titleInput.value.trim().slice(0, GROUP_TITLE_MAX);
    if (!next) { titleInput.value = state.title; return; }
    if (next === String(conv.title || '').trim() && next === state.title) return;
    titleSaving = true;
    titleInput.disabled = true;
    try {
      await api.renameGroup(groupId, next);
      state.title = next;
      conv.title = next;
      paintTitle();
      toast(t('messages.groupRenamed'));
      emitGroupsChanged();
      changed();
    } catch (err) {
      titleInput.value = state.title;
      groupErrToast(err);
    } finally {
      titleSaving = false;
      if (!closed) titleInput.disabled = !canRename();
    }
  }
  titleInput.addEventListener('keydown', (e) => {
    if (isImeComposing(e, titleInput)) return;
    if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); }
  });
  titleInput.addEventListener('blur', () => { void commitTitle(); });

  const descNav = createProfileNavRow({
    icon: 'megaphone',
    title: t('messages.groupAnnouncement'),
    value: summarize(state.description),
    onClick: () => openDescSubPage(),
    extraClass: 'fm-gs-desc-nav',
    dataset: { fmGsNav: 'announcement' },
  });
  infoCard.group.appendChild(descNav.btn);
  // 我的群备注行（群资料单面板批 2026-12-20）：profileFace 群资料面并项带来的字段
  // （本地备注，服务端 PUT /api/groups/{id}/remark），子内页 textarea，与群公告同一套。
  const remarkNav = createProfileNavRow({
    icon: 'tag',
    title: t('profile.groupRemarkLabel'),
    value: summarize(state.remark),
    onClick: () => openRemarkSubPage(),
    extraClass: 'fm-gs-remark-nav',
    dataset: { fmGsNav: 'group-remark' },
  });
  infoCard.group.appendChild(remarkNav.btn);
  config.appendChild(infoCard.sec);

  function updateDescNav() {
    const s = summarize(state.description);
    descNav.valEl.textContent = s;
    descNav.valEl.title = s;
  }

  function updateRemarkNav() {
    const s = summarize(state.remark);
    remarkNav.valEl.textContent = s;
    remarkNav.valEl.title = s;
  }

  function paintTitle() {
    // 面板头恒「群资料」（方案① 一名一处）；群名只刷 Hero / 头像 / 输入行 / dialog 标签。
    host.setAttribute('aria-label', state.title);
    heroName.textContent = state.title;
    avatarRing.replaceChildren(createAvatarElement({ name: state.title }, 72));
    if (document.activeElement !== titleInput) titleInput.value = state.title;
  }

  // ── 成员网格卡（40px 头像网格 + 添加 / 移出模式圆钮；v3 样张已批设计）────────
  const membersCard = createProfileSectionCard('fm-gs-members-card');
  membersCard.sec.classList.add('fm-gs-members');
  const memberGrid = el('div', 'fm-gs-grid');
  membersCard.group.appendChild(memberGrid);
  config.appendChild(membersCard.sec);

  function confirmKickMember(mem) {
    confirmRun(t('messages.groupKick'), t('messages.confirmKick', { name: groupMemberLabel(mem) || String(mem.userId) }), async () => {
      try {
        await api.kickGroupMember(groupId, mem.userId);
        toast(t('messages.groupKickedDone'));
        emitGroupsChanged();
        await refreshMembers();
        changed();
      } catch (err) { groupErrToast(err); }
    });
  }

  function setRemoveMode(on) {
    state.removeMode = !!on;
    modal.dataset.state = state.removeMode ? 'remove' : 'default';
    if (state.removeMode && !state.members.some((m) => canKick(m))) {
      state.removeMode = false;
      modal.dataset.state = 'default';
    }
  }

  function renderMembers() {
    setHtmlTree(memberGrid, '');
    if (state.membersError) {
      memberGrid.appendChild(el('div', 'fm-empty fm-gs-grid-empty', state.membersError));
      return;
    }
    if (!state.membersLoaded) {
      memberGrid.appendChild(el('div', 'fm-empty fm-gs-grid-empty', t('messages.loading')));
      return;
    }
    if (!state.members.length) {
      memberGrid.appendChild(el('div', 'fm-empty fm-gs-grid-empty', t('contacts.listError')));
      return;
    }
    for (const mem of state.members) {
      const kickable = canKick(mem);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = `fm-gs-mem${kickable ? ' is-kickable' : ''}${mem.role === 'owner' ? ' is-owner' : ''}`;
      cell.dataset.userId = String(mem.userId);
      cell.dataset.displayName = String(mem.name || mem.userId || '');
      cell.dataset.role = String(mem.role || 'member');
      const avWrap = el('span', 'fm-gs-mem-avwrap');
      avWrap.appendChild(avatarEl(mem, 40));
      const badge = el('span', 'activity-badge fm-gs-rmbadge');
      badge.setAttribute('aria-hidden', 'true');
      setHtmlTree(badge, statusIcon('minus', 10));
      avWrap.appendChild(badge);
      cell.appendChild(avWrap);
      cell.appendChild(el('span', 'fm-member-name', groupMemberLabel(mem)));
      if (mem.role === 'owner') cell.appendChild(el('span', 'fm-role-tag', t('messages.roleOwner')));
      else if (mem.role === 'admin') cell.appendChild(el('span', 'fm-role-tag', t('messages.roleAdmin')));
      cell.addEventListener('click', () => {
        if (state.removeMode && canKick(mem)) { confirmKickMember(mem); return; }
        openMemberSubPage(mem);
      });
      memberGrid.appendChild(cell);
    }
    // ── Bot 成员格（群资料单面板批 2026-12-20，方案① 成员网格含 Bot）：__________
    //  数据 = 群 Bot 名册 active 腿（state.roster.bots，服务端权威）；非交互展示件
    //  （span，非 button）：Bot 的移出/批准走紧随其后的「群 Bot」行（管理动作只有
    //  一处入口，U3），点格不开半档 Bot 详情（本批范围外，申报见批报告）。
    //  🔴 不带 data-user-id：既有断言面 `.fm-gs-mem[data-user-id]` 计的是**人**数，
    //  Bot 格携 data-bot-id 自成一档（group-bot-web.spec P9o 依赖该口径）。
    if (state.roster.available) {
      for (const b of state.roster.bots) {
        if (!b || !b.botId) continue;
        const cell = el('span', 'fm-gs-mem fm-gs-mem-bot');
        cell.dataset.botId = String(b.botId);
        cell.dataset.ownerUserId = String(b.ownerUserId || '');
        cell.title = String(b.displayName || '');
        const avWrap = el('span', 'fm-gs-mem-avwrap');
        avWrap.appendChild(renderBotAvatar(b.botId, 40, { name: b.displayName }, { mode: 'auto' }));
        avWrap.appendChild(el('span', 'fm-role-tag fm-gs-bot-flag', t('messages.groupBotBadge')));
        cell.appendChild(avWrap);
        cell.appendChild(el('span', 'fm-member-name', String(b.displayName || '')));
        memberGrid.appendChild(cell);
      }
    }
    if (canInvite()) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'g2-fab fm-gs-add';
      addBtn.title = t('messages.groupAddMember');
      addBtn.setAttribute('aria-label', t('messages.groupAddMember'));
      setHtmlTree(addBtn, statusIcon('plus', 18));
      addBtn.addEventListener('click', () => openAddMemberSubPage());
      memberGrid.appendChild(addBtn);
    }
    // 「添加 Bot」格（方案①：所有人可见；成员也可申请自己名下 Bot 入群 —— 与
    // 群 Bot 子页的添加入口同一条 openAddBotSubPage 单点，禁第二套申请面）。
    if (state.roster.available) {
      const addBotBtn = document.createElement('button');
      addBotBtn.type = 'button';
      addBotBtn.className = 'g2-fab fm-gs-add-bot';
      addBotBtn.title = t('messages.groupBotAdd');
      addBotBtn.setAttribute('aria-label', t('messages.groupBotAdd'));
      setHtmlTree(addBotBtn, statusIcon('bot', 18));
      addBotBtn.addEventListener('click', () => openAddBotSubPage());
      memberGrid.appendChild(addBotBtn);
    }
    if (state.members.some((m) => canKick(m))) {
      const minusBtn = document.createElement('button');
      minusBtn.type = 'button';
      minusBtn.className = 'g2-fab fm-gs-minus';
      minusBtn.title = t('messages.groupMembers');
      minusBtn.setAttribute('aria-label', t('messages.groupKick'));
      setHtmlTree(minusBtn, statusIcon('minus', 18));
      minusBtn.addEventListener('click', () => setRemoveMode(true));
      memberGrid.appendChild(minusBtn);
      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'fm-gs-done';
      doneBtn.title = t('memory.done');
      doneBtn.setAttribute('aria-label', t('memory.done'));
      setHtmlTree(doneBtn, statusIcon('check', 18));
      doneBtn.addEventListener('click', () => setRemoveMode(false));
      memberGrid.appendChild(doneBtn);
    } else if (state.removeMode) {
      state.removeMode = false;
    }
    modal.dataset.state = state.removeMode ? 'remove' : 'default';
  }

  // ── 「群 Bot」行卡（群资料单面板批 2026-12-20）：原导航卡的「群资料」兼容行整行
  //  退役 —— 本面板**就是**群资料面（方案① 入口三合一），面板内再挂一个开自己的
  //  入口 = 自指死链。卡内只剩群 Bot 行 + @ 使用提示行。────────────────────────────
  const navCard = createProfileSectionCard('fm-gs-nav-card');
  const botNav = createProfileNavRow({
    icon: 'bot',
    title: t('messages.groupBotsTitle'),
    onClick: () => openBotsSubPage(),
    extraClass: 'fm-gs-bots-nav',
    dataset: { fmGsNav: 'bots' },
  });
  botNav.btn.hidden = true;
  navCard.group.appendChild(botNav.btn);
  // 使用提示（设计 §五）：「群 Bot」行下补一行「输入框打 @ 可提及 Bot」—— 面是
  // 展示件不是导航（非 button），随群 Bot 行同拍显隐（名册不可用 = 整卡静默缺席）。
  const mentionHint = createProfileSettingRow({
    title: t('messages.groupMentionHint'),
    extraClass: 'fm-gs-mention-hint',
  });
  mentionHint.row.hidden = true;
  navCard.group.appendChild(mentionHint.frag);
  config.appendChild(navCard.sec);

  // ── 聊天卡（群资料单面板批 2026-12-20，方案①：置顶 / 免打扰[待服务端] / 搜索）──
  // 数据与动作 = profileFace 群资料面同款单点：置顶真源 = convItemKey('conv', groupId)
  // 的本地 + 服务端双写（setConvPinnedLocal + api.setConversationPinned），变更广播
  // FM_CONV_PINNED_CHANGED（列表排序与窗头同拍）。免打扰 = **服务端尚无群会话级
  // 能力**（friendsApi.js 会话免打扰只挂好友腿）：本批只留 UI 空位 —— 开关禁用态 +
  // 「待服务端」内联提示，**不发任何无效请求**（作者令，方案① 样稿同款）。
  const chatCard = createProfileSectionCard('fm-gs-chat-card');
  const pinnedHolder = el('span', 'pf-switch-ctl');
  const pinnedToggle = createToggle({ on: isConvPinnedLocal(convItemKey('conv', groupId)), label: t('profile.pinLabel') });
  pinnedToggle.dataset.fmGsToggle = 'pinned';
  pinnedToggle.setAttribute('aria-label', t('profile.pinLabel'));
  pinnedToggle.addEventListener('click', async () => {
    const next = !pinnedToggle.classList.contains('on');
    setToggleState(pinnedToggle, next);
    setToggleBusy(pinnedToggle, true);
    try {
      setConvPinnedLocal(convItemKey('conv', groupId), next);
      await api.setConversationPinned(convItemKey('conv', groupId), next);
      setToggleState(pinnedToggle, isConvPinnedLocal(convItemKey('conv', groupId)));
      window.dispatchEvent(new CustomEvent(EVENTS.FM_CONV_PINNED_CHANGED, {
        detail: { friendUserId: '', key: convItemKey('conv', groupId), pinned: next },
      }));
    } catch (err) {
      setToggleState(pinnedToggle, !next);
      groupErrToast(err);
    } finally {
      setToggleBusy(pinnedToggle, false);
    }
  });
  pinnedHolder.appendChild(pinnedToggle);
  chatCard.group.appendChild(createProfileSettingRow({
    icon: 'pin',
    title: t('profile.pinLabel'),
    ctrlEl: pinnedHolder,
    dataset: { fmGsField: 'pinned' },
  }).frag);
  // 免打扰空位行：禁用开关 + 待服务端提示（不挂假行为；批 2 服务端能力落地后再接）。
  const muteHolder = el('span', 'fm-gs-mute-ctl');
  muteHolder.appendChild(el('span', 'fm-gs-pending-hint', t('messages.pendingServer')));
  const muteToggle = createToggle({ on: false, label: t('profile.muteLabel') });
  muteToggle.disabled = true;
  muteToggle.setAttribute('aria-disabled', 'true');
  muteToggle.dataset.fmGsToggle = 'muted-pending';
  muteHolder.appendChild(muteToggle);
  chatCard.group.appendChild(createProfileSettingRow({
    icon: 'bell-off',
    title: t('profile.muteLabel'),
    ctrlEl: muteHolder,
    dataset: { fmGsField: 'muted-pending' },
  }).frag);
  if (canUseChatSearch()) {
    chatCard.group.appendChild(createProfileNavRow({
      icon: 'search',
      title: t('profile.searchMessages'),
      onClick: () => openGroupChatSearch(),
      dataset: { fmGsNav: 'search' },
    }).btn);
  }
  config.appendChild(chatCard.sec);

  // ── 危险卡（owner = 解散群聊；其他人 = 退出群聊；createProfileDangerCard 标准）──
  let dangerSec = null;
  if (isOwner()) {
    const card = createProfileDangerCard([{
      label: t('messages.groupDissolve'),
      action: 'dissolve-group',
      onClick: () => {
        confirmRun(t('messages.groupDissolve'), t('messages.confirmDissolve'), async () => {
          try {
            await api.dissolveGroup(groupId);
            closePanel();
            if (typeof hooks.close === 'function') hooks.close();
            emitGroupsChanged();
            toastGlobal(t('messages.groupDisbanded'));
          } catch (err) { groupErrToast(err); }
        });
      },
    }]);
    dangerSec = card.sec;
  } else {
    const card = createProfileDangerCard([{
      label: t('messages.groupLeave'),
      action: 'leave-group',
      onClick: () => {
        confirmRun(t('messages.groupLeave'), t('messages.confirmLeave'), async () => {
          try {
            await api.leaveGroup(groupId);
            closePanel();
            if (typeof hooks.close === 'function') hooks.close();
            emitGroupsChanged();
            toastGlobal(t('messages.groupLeft'));
          } catch (err) { groupErrToast(err); }
        });
      },
    }]);
    dangerSec = card.sec;
  }
  config.appendChild(dangerSec);

  // ── 子页统一入口（桌面嵌入 frame / 手机 body 新层；子页同挂 fm-group-settings ⇒
  //    批准圆角规则与样式作用域同源）─────────────────────────────────────────
  function openGroupSubPage(opts) {
    openProfileSubPage({
      id: opts.id,
      title: opts.title,
      isMobile,
      subpagePrefix: 'fm-gs',
      shellClass: 'bot-subpage-scroll bot-profile-ap-shell profile-card-ap-shell fm-group-settings',
      subpageModalClass: 'bot-modal bot-profile-modal bot-profile-ap-shell profile-card-ap-shell profile-subpage-panel fm-group-settings',
      modal,
      modalFrameEl: isMobile ? null : frame,
      fabBarSelector: null,
      saveFab: opts.saveFab || null,
      mountBody: opts.mountBody,
      onEnter: opts.onEnter || null,
      onLeave: opts.onLeave || null,
      getActive: () => activeSubPage,
      setActive: (next) => { activeSubPage = next; },
    });
  }

  // ── 群公告子页 ─────────────────────────────────────────────────────────────
  function openDescSubPage() {
    if (closed) return;
    const input = document.createElement('textarea');
    input.className = 'bot-input bot-textarea profile-subpage-textarea fm-gs-desc-input';
    input.rows = 3;
    input.maxLength = GROUP_DESC_MAX;
    input.value = state.description;
    input.placeholder = t('messages.groupAnnouncementPlaceholder');
    input.setAttribute('aria-label', t('messages.groupAnnouncement'));
    bindImeGuard(input);
    const card = createProfileSectionCard('fm-gs-desc-card');
    const field = el('div', 'profile-subpage-field');
    field.appendChild(input);
    card.group.appendChild(field);
    let saving = false;
    const normalized = () => input.value.trim().slice(0, GROUP_DESC_MAX);
    const saveDesc = async () => {
      if (saving || closed) return;
      const next = normalized();
      if (next === String(state.description || '').trim()) return;
      saving = true;
      try {
        await api.setGroupDescription(groupId, next);
        state.description = next;
        conv.description = next;
        updateDescNav();
        toast(t('profile.saved'));
        emitGroupsChanged();
        changed();
      } catch (err) { groupErrToast(err); }
      finally { saving = false; }
    };
    const saveIsDisabled = () => saving || normalized() === String(state.description || '').trim();
    openGroupSubPage({
      id: 'announcement',
      title: t('messages.groupAnnouncement'),
      mountBody: (hostEl) => { hostEl.appendChild(card.sec); },
      saveFab: isMobile ? null : { label: t('profile.save'), onClick: saveDesc, isDisabled: saveIsDisabled },
      onEnter: (hostEl) => {
        if (!isMobile) return null;
        return mountCornerFabs(hostEl, {
          br: [{
            id: 'fm-gs-desc-save',
            icon: 'check',
            label: t('profile.save'),
            title: t('profile.save'),
            className: 'profile-subpage-save-fab ui-fab-primary',
            onClick: () => { if (saveIsDisabled()) return; void saveDesc(); },
          }],
        });
      },
      onLeave: () => { updateDescNav(); },
    });
  }

  // ── 我的群备注子页（群资料单面板批 2026-12-20 并项；与群公告子页同一套骨架）──
  function openRemarkSubPage() {
    if (closed) return;
    const input = document.createElement('textarea');
    input.className = 'bot-input bot-textarea profile-subpage-textarea fm-gs-remark-input';
    input.rows = 2;
    input.maxLength = GROUP_DESC_MAX;
    input.value = state.remark;
    input.placeholder = t('profile.groupRemarkPlaceholder');
    input.setAttribute('aria-label', t('profile.groupRemarkLabel'));
    input.dataset.fmGsInput = 'remark';
    bindImeGuard(input);
    const card = createProfileSectionCard('fm-gs-remark-card');
    const field = el('div', 'profile-subpage-field');
    field.appendChild(input);
    card.group.appendChild(field);
    let saving = false;
    const normalized = () => input.value.trim().slice(0, GROUP_DESC_MAX);
    const saveRemark = async () => {
      if (saving || closed) return;
      const next = normalized();
      if (next === String(state.remark || '').trim()) return;
      saving = true;
      try {
        await api.setGroupRemark(groupId, next);
        state.remark = next;
        conv.remark = next;
        updateRemarkNav();
        toast(t('profile.saved'));
        emitGroupsChanged();
        changed();
      } catch (err) { groupErrToast(err); }
      finally { saving = false; }
    };
    const saveIsDisabled = () => saving || normalized() === String(state.remark || '').trim();
    openGroupSubPage({
      id: 'group-remark',
      title: t('profile.groupRemarkLabel'),
      mountBody: (hostEl) => { hostEl.appendChild(card.sec); },
      saveFab: isMobile ? null : { label: t('profile.save'), onClick: saveRemark, isDisabled: saveIsDisabled },
      onEnter: (hostEl) => {
        if (!isMobile) return null;
        return mountCornerFabs(hostEl, {
          br: [{
            id: 'fm-gs-remark-save',
            icon: 'check',
            label: t('profile.save'),
            title: t('profile.save'),
            className: 'profile-subpage-save-fab ui-fab-primary',
            onClick: () => { if (saveIsDisabled()) return; void saveRemark(); },
          }],
        });
      },
      onLeave: () => { updateRemarkNav(); },
    });
  }

  // ── 搜索聊天记录（并项自 profileFace 群资料面；同一条 chatSearch 单源通路）────
  function openGroupChatSearch() {
    const scope = { convId: groupId, convName: state.title };
    closePanel();
    if (isMobile) {
      void import('./chatSearch.js')
        .then((m) => { m.stageConvScope(scope); return import('./mobile/navController.js'); })
        .then((nav) => { nav.pushPage('search'); })
        .catch((err) => console.debug('[friendGroups] open search failed', err && err.message));
      return;
    }
    void import('./chatSearch.js')
      .then((m) => m.openSearchModal(scope))
      .catch((err) => console.debug('[friendGroups] open search failed', err && err.message));
  }

  // ── 添加成员子页（候选好友沿用 buildFriendPicker；上限 50 仅 UX 预检）────────
  function openAddMemberSubPage() {
    if (closed) return;
    if (state.memberCount >= GROUP_MEMBER_CAP) {
      toast(t('contacts.createGroupCap'));
      return;
    }
    const picked = new Set();
    const invitedIds = new Set();
    const card = createProfileSectionCard('fm-gs-add-card');
    const excludeIds = new Set(state.members.map((m) => String(m.userId)));
    const picker = buildFriendPicker({
      excludeIds,
      selected: picked,
      emptyKey: 'contacts.createGroupEmpty',
    });
    card.group.appendChild(picker);
    const sendBtn = el('button', 'glass-control cfg-btn-primary fm-msg-btn fm-send-chip fm-gs-invite-send', t('messages.groupInviteSend'));
    sendBtn.type = 'button';
    sendBtn.addEventListener('click', async () => {
      if (sendBtn.disabled) return;
      const ids = [...picked];
      if (ids.length === 0) return;
      const currentCount = Math.max(state.memberCount, state.members.length || 0);
      if (currentCount + ids.length > GROUP_MEMBER_CAP) {
        toast(t('contacts.createGroupCap'));
        return;
      }
      sendBtn.disabled = true;
      let failed = 0;
      for (const uid of ids) {
        try {
          await api.inviteToGroup(groupId, uid);
          invitedIds.add(String(uid));
          excludeIds.add(String(uid));
        } catch { failed++; }
      }
      sendBtn.disabled = false;
      if (failed > 0) toastGlobal(t('messages.groupInviteFailed', { n: failed }), 'error');
      else toast(t('messages.groupInvitedPending'));
      activeSubPage?.close?.();
      emitGroupsChanged();
      changed();
    });
    card.group.appendChild(sendBtn);
    openGroupSubPage({
      id: 'add-member',
      title: t('messages.groupAddMember'),
      mountBody: (hostEl) => { hostEl.appendChild(card.sec); },
    });
  }

  // ── 成员详情子页（头像 / 名字 / 身份；owner 设撤管理员；可踢者移出群聊）─────
  function openMemberSubPage(mem) {
    if (closed) return;
    const roleLabel = mem.role === 'owner' ? t('messages.roleOwner')
      : mem.role === 'admin' ? t('messages.roleAdmin') : t('messages.roleMember');
    const heroCard = createProfileSectionCard('fm-gs-member-hero');
    heroCard.group.appendChild(avatarEl(mem, 72));
    heroCard.group.appendChild(el('span', 'fm-gs-detail-name', groupMemberLabel(mem)));
    heroCard.group.appendChild(el('span', 'fm-role-tag', roleLabel));
    const blocks = [heroCard.sec];
    if (isOwner() && mem.role !== 'owner') {
      const toAdmin = mem.role !== 'admin';
      const roleCard = createProfileSectionCard('fm-gs-member-role-card');
      const roleRow = createProfileNavRow({
        icon: 'shield',
        title: toAdmin ? t('messages.groupSetAdmin') : t('messages.groupRevokeAdmin'),
        onClick: async () => {
          if (roleRow.btn.disabled) return;
          roleRow.btn.disabled = true;
          try {
            await api.setGroupMemberRole(groupId, mem.userId, toAdmin ? 'admin' : 'member');
            toast(toAdmin ? t('messages.groupAdminSet') : t('messages.groupAdminUnset'));
            emitGroupsChanged();
            await refreshMembers();
            changed();
            activeSubPage?.close?.();
          } catch (err) {
            roleRow.btn.disabled = false;
            groupErrToast(err);
          }
        },
        extraClass: 'fm-gs-member-role',
        dataset: { fmGsNav: 'member-role' },
      });
      roleCard.group.appendChild(roleRow.btn);
      blocks.push(roleCard.sec);
    }
    if (canKick(mem)) {
      const danger = createProfileDangerCard([{
        label: t('messages.groupKick'),
        action: 'kick-member',
        onClick: () => {
          confirmRun(t('messages.groupKick'), t('messages.confirmKick', { name: groupMemberLabel(mem) || String(mem.userId) }), async () => {
            try {
              await api.kickGroupMember(groupId, mem.userId);
              toast(t('messages.groupKickedDone'));
              emitGroupsChanged();
              await refreshMembers();
              changed();
              activeSubPage?.close?.();
            } catch (err) { groupErrToast(err); }
          });
        },
      }]);
      blocks.push(danger.sec);
    }
    openGroupSubPage({
      id: `member-${String(mem.userId)}`,
      title: groupMemberLabel(mem) || String(mem.userId),
      mountBody: (hostEl) => { for (const b of blocks) hostEl.appendChild(b); },
    });
  }

  // ── 群 Bot（申请 / 批准 / 拒绝 / 移出；数据 = 批 3 既有接口 + 批 1 applyGroupBot）──
  let botsSubHost = null;
  let botsSubTitleEl = null;

  const pendingKeyOf = (owner, botId) => `${groupId}|${String(owner || '')}|${String(botId || '')}`;
  function rememberOwnPendingApply(row) {
    const owner = String(row.ownerUserId || state.selfUserId || '');
    ownPendingBotApplies.set(pendingKeyOf(owner, row.botId), row);
  }
  function forgetOwnPendingApply(b) {
    const owner = String(b.ownerUserId || state.selfUserId || '');
    ownPendingBotApplies.delete(pendingKeyOf(owner, b.botId));
  }
  function visibleOwnPending() {
    const rosterRows = [...state.roster.bots, ...state.roster.pendingBots];
    const out = [];
    for (const [key, row] of [...ownPendingBotApplies.entries()]) {
      if (!key.startsWith(`${groupId}|`)) continue;
      const owner = String(row.ownerUserId || state.selfUserId || '');
      if (state.selfUserId && owner && owner !== state.selfUserId) continue;
      const inRoster = rosterRows.some((r) => String(r.botId) === String(row.botId)
        && (!r.ownerUserId || !owner || String(r.ownerUserId) === owner));
      if (inRoster) { ownPendingBotApplies.delete(key); continue; }
      out.push(row);
    }
    return out;
  }
  function creatorLabelOf(uid) {
    const row = state.members.find((mem) => mem && String(mem.userId) === String(uid));
    if (row) return groupMemberLabel(row);
    return api.friendRemarkOf(uid) || String(uid || '');
  }
  function botPageCount() {
    return state.roster.bots.length + state.roster.pendingBots.filter((b) => String(b.state) !== 'active').length + visibleOwnPending().length;
  }
  function botsPageTitle() {
    const n = botPageCount();
    return `${t('messages.groupBotsTitle')}${n ? `（${n}）` : ''}`;
  }
  function paintRosterNav() {
    botNav.btn.hidden = !state.roster.available;
    mentionHint.row.hidden = !state.roster.available;
    // 行值 = 「active 数 · 待批准 N」（方案① 样稿；active=0 且待批=0 ⇒ 空串 =
    // 既有空名册口径，group-bot-web.spec P10l 断言面）。待批准数 = 服务端待批腿 +
    // 本机在途申请（botPageCount 同源口径，去 active 已批腿）。
    if (state.roster.available) {
      const pendingN = state.roster.pendingBots.filter((b) => String(b.state) !== 'active').length + visibleOwnPending().length;
      const parts = [];
      if (state.roster.bots.length > 0) parts.push(String(state.roster.bots.length));
      if (pendingN > 0) parts.push(t('messages.groupBotPendingCount', { n: pendingN }));
      const val = parts.join(' · ');
      botNav.valEl.textContent = val;
      botNav.valEl.title = val;
    }
  }
  function updateBotsSubTitle() {
    if (botsSubTitleEl) botsSubTitleEl.textContent = botsPageTitle();
  }

  async function approveBot(b, btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      await api.approveGroupBot(groupId, b.ownerUserId, b.botId);
      toast(t('messages.groupBotApproveDone'));
      emitGroupsChanged();
      await refreshRoster();
      changed();
    } catch (err) {
      btn.disabled = false;
      groupErrToast(err);
    }
  }
  function rejectOrRemoveBot(b, pendingApproval) {
    const title = pendingApproval ? t('messages.groupBotReject') : t('messages.groupBotRemove');
    confirmRun(title, t('messages.confirmGroupBotRemove', { name: b.displayName }), async () => {
      try {
        await api.removeGroupBot(groupId, b.ownerUserId, b.botId);
        forgetOwnPendingApply(b);
        toast(t('messages.groupBotRemovedDone'));
        emitGroupsChanged();
        await refreshRoster();
        changed();
      } catch (err) { groupErrToast(err); }
    });
  }

  /** 群 Bot 行（批 3 既有类名保留：.fm-gs-bot-row / .fm-member-name / .fm-role-tag /
   *  .fm-role-tag-pending / .fm-gs-bot-host(.is-online) / .fm-gs-bot-sub /
   *  .fm-gs-bot-approve / .fm-gs-bot-remove / .fm-gs-bot-av）。 */
  function botRowOf(b, source) {
    const st = String(b.state || (source === 'bots' ? 'active' : 'pending')).toLowerCase();
    const pendingApproval = st === 'pending' || (source === 'own' && st !== 'active');
    const row = el('div', 'set-row sp-panel-row profile-card-row fm-gs-bot-row');
    row.dataset.botId = String(b.botId);
    row.dataset.ownerUserId = String(b.ownerUserId || '');
    row.dataset.botState = pendingApproval ? 'pending' : st;
    const av = el('span', 'fm-gs-bot-av');
    av.appendChild(renderBotAvatar(b.botId, 40, { name: b.displayName }, { mode: 'auto' }));
    row.appendChild(av);
    const main = el('div', 'fm-gs-bot-main');
    const nameline = el('div', 'fm-gs-bot-nameline');
    nameline.appendChild(el('span', 'fm-member-name', b.displayName));
    if (pendingApproval) {
      nameline.appendChild(el('span', 'fm-role-tag fm-role-tag-pending', t('messages.groupBotPending')));
    }
    if (b.hostDeviceId) {
      const dot = el('span', 'fm-gs-bot-host' + (b.hostDeviceOnline ? ' is-online' : ''));
      const hostText = t(b.hostDeviceOnline ? 'messages.groupBotHostOnline' : 'messages.groupBotHostOffline');
      dot.title = hostText;
      dot.setAttribute('aria-label', hostText);
      nameline.appendChild(dot);
    }
    main.appendChild(nameline);
    const subParts = [];
    const creator = creatorLabelOf(b.ownerUserId);
    if (creator) subParts.push(t('messages.groupBotCreator', { name: creator }));
    if (b.intro) subParts.push(b.intro);
    if (subParts.length) main.appendChild(el('div', 'fm-gs-bot-sub', subParts.join(' · ')));
    row.appendChild(main);

    const acts = el('div', 'fm-gs-bot-acts');
    if (!pendingApproval) acts.appendChild(el('span', 'fm-role-tag', t('messages.groupBotApproved')));
    const canApprove = pendingApproval && (isOwner() || isAdmin());
    if (canApprove) {
      const approveBtn = el('button', 'glass-control fm-gs-role fm-gs-bot-approve', t('messages.groupBotApprove'));
      approveBtn.type = 'button';
      approveBtn.addEventListener('click', () => { void approveBot(b, approveBtn); });
      acts.appendChild(approveBtn);
    }
    const canRemove = isOwner() || isAdmin() || (!!state.selfUserId && String(b.ownerUserId) === state.selfUserId);
    if (canRemove) {
      const removeLabel = pendingApproval && (isOwner() || isAdmin())
        ? t('messages.groupBotReject') : t('messages.groupBotRemove');
      const removeBtn = el('button', 'glass-control fm-gs-kick fm-gs-bot-remove', removeLabel);
      removeBtn.type = 'button';
      removeBtn.addEventListener('click', () => rejectOrRemoveBot(b, pendingApproval));
      acts.appendChild(removeBtn);
    }
    if (acts.childElementCount) row.appendChild(acts);
    return row;
  }

  function renderBotsInto(hostEl) {
    setHtmlTree(hostEl, '');
    if (!state.roster.available) {
      hostEl.appendChild(el('div', 'fm-empty', t('messages.networkError')));
      return;
    }
    const pendingRows = state.roster.pendingBots.filter((b) => String(b.state) !== 'active');
    const activeRows = state.roster.bots;
    const ownPending = visibleOwnPending();
    const hasAny = pendingRows.length + activeRows.length + ownPending.length > 0;
    const botsCard = createProfileSectionCard('fm-gs-bots-card');
    if (!hasAny) {
      const emptyRow = createProfileSettingRow({ title: t('messages.groupBotEmpty'), extraClass: 'fm-gs-empty' });
      botsCard.group.appendChild(emptyRow.frag);
    } else {
      for (const b of pendingRows) botsCard.group.appendChild(botRowOf(b, 'pendingBots'));
      for (const b of activeRows) botsCard.group.appendChild(botRowOf(b, 'bots'));
      for (const b of ownPending) botsCard.group.appendChild(botRowOf(b, 'own'));
    }
    hostEl.appendChild(botsCard.sec);
    // 添加入口始终可见（普通成员 / 群主 / 管理员都可申请自己名下 Bot；空态同样可见）
    const addCard = createProfileSectionCard('fm-gs-add-bot-card');
    const addRow = createProfileNavRow({
      icon: 'plus',
      title: t('messages.groupBotAdd'),
      onClick: () => openAddBotSubPage(),
      extraClass: 'fm-gs-bot-add',
      dataset: { fmGsNav: 'add-bot' },
    });
    addCard.group.appendChild(addRow.btn);
    hostEl.appendChild(addCard.sec);
    createIconsIn(hostEl);
  }

  function openBotsSubPage() {
    if (closed) return;
    openGroupSubPage({
      id: 'bots',
      title: botsPageTitle(),
      mountBody: (hostEl) => {
        botsSubHost = hostEl;
        renderBotsInto(hostEl);
      },
      onEnter: (hostEl) => {
        botsSubTitleEl = hostEl.querySelector('.profile-subpage-title-pill, .mobile-panel-capsule');
        return null;
      },
      onLeave: () => {
        botsSubHost = null;
        botsSubTitleEl = null;
      },
    });
  }

  /** applyGroupBot 失败分态（唯一提示点：404 / 405 / 网络错 ⇒ 「服务端未就绪」）。 */
  function handleBotApplyError(err) {
    const status = err && err.status;
    const code = err && err.data && (err.data.error || err.data.code);
    if (status === undefined || status === 404 || status === 405 || errKind(err) === 'neblinkOff') {
      toast(t('messages.groupBotServerNotReady'));
      return;
    }
    if (code === 'bot_name_taken') { toast(t('messages.groupBotNameTaken')); return; }
    if (code === 'bot_already_in_group') { toast(t('messages.groupBotAlreadyIn')); return; }
    if (code === 'invalid_display_name') { toast(t('messages.groupBotNameRequired')); return; }
    if (!groupErrToast(err)) toast(t('messages.networkError'));
  }

  // ── 添加 Bot 子页（候选 = 我名下 Bot；选到默认 Bot 必须显式填群内显示名）─────
  function openAddBotSubPage() {
    if (closed) return;
    const selected = { bot: null };
    const pickCard = createProfileSectionCard('fm-gs-bot-pick-card');
    const pickList = el('div', 'fm-gs-bot-picks');
    pickList.appendChild(el('div', 'fm-empty fm-gs-pick-empty', t('messages.loading')));
    pickCard.group.appendChild(pickList);

    const formCard = createProfileSectionCard('fm-gs-bot-form-card');
    const nameInput = document.createElement('input');
    nameInput.className = 'bot-input profile-inline-input fm-gs-bot-display-input';
    nameInput.type = 'text';
    nameInput.maxLength = 64;
    nameInput.autocomplete = 'off';
    nameInput.placeholder = t('messages.groupBotDisplayNamePlaceholder');
    nameInput.setAttribute('aria-label', t('messages.groupBotDisplayName'));
    nameInput.disabled = true;
    bindImeGuard(nameInput);
    const nameRow = createProfileSettingRow({
      icon: 'type',
      title: t('messages.groupBotDisplayName'),
      ctrlEl: nameInput,
      extraClass: 'fm-gs-bot-name-row',
      dataset: { fmGsField: 'bot-display-name' },
    });
    formCard.group.appendChild(nameRow.frag);
    const applyRow = createProfileNavRow({
      icon: 'check',
      title: t('messages.groupBotApply'),
      onClick: () => { void submitApply(); },
      extraClass: 'fm-gs-bot-apply',
      dataset: { fmGsNav: 'apply-bot' },
    });
    applyRow.btn.type = 'button';
    applyRow.btn.disabled = true;
    formCard.group.appendChild(applyRow.btn);

    let applying = false;
    const syncApply = () => {
      applyRow.btn.disabled = applying || !selected.bot || !nameInput.value.trim();
    };
    nameInput.addEventListener('input', syncApply);

    const selectBot = (b) => {
      selected.bot = b;
      nameInput.disabled = false;
      // 默认 Bot 不得继承默认名（服务端 422 invalid_display_name）⇒ 留空待显式填写；
      // 自定义 Bot 预填自身名（可改）。
      nameInput.value = b.isDefault ? '' : String(b.name || '').trim();
      for (const btn of pickList.querySelectorAll('.fm-gs-bot-pick')) {
        const on = btn.dataset.fmGsBotId === String(b.id);
        btn.classList.toggle('is-selected', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        const tick = btn.querySelector('.fm-gs-pick-tick');
        if (tick) tick.hidden = !on;
      }
      syncApply();
      if (!nameInput.value) nameInput.focus();
    };

    async function submitApply() {
      if (applying || closed) return;
      const b = selected.bot;
      const displayName = nameInput.value.trim().slice(0, 64);
      if (!b) return;
      if (!displayName) { nameInput.focus(); return; }
      applying = true;
      syncApply();
      try {
        const res = await api.applyGroupBot(groupId, {
          botId: String(b.id),
          displayName,
          intro: (b.intro || '').trim() || undefined,
          avatar: (b.avatar && typeof b.avatar === 'object') ? b.avatar : undefined,
        });
        // 回执 → 状态映射：res.bot.state（服务端 201 state='pending'）落本地待批准行；
        // 若服务端直返 active（理论不会，activate 归引擎）则不伪造待批准行。
        const receipt = res && res.bot && typeof res.bot === 'object' ? res.bot : null;
        const receiptState = receipt && receipt.state ? String(receipt.state) : 'pending';
        const ownerUserId = String((receipt && receipt.ownerUserId) || state.selfUserId || '');
        const botId = String((receipt && receipt.botId) || b.id);
        // 群主 / 管理员一键添加：申请成功后自动走两阶段第②步（服务端权限不变，
        // 批准失败不吞 —— 沿 approveBot 同一单点 groupErrToast 提示，并保留待批准行）。
        const autoApprove = receiptState !== 'active' && (isOwner() || isAdmin());
        let autoApproved = false;
        let approveErr = null;
        if (autoApprove) {
          try {
            await api.approveGroupBot(groupId, ownerUserId, botId);
            autoApproved = true;
          } catch (err) {
            approveErr = err;
          }
        }
        if (receiptState !== 'active' && !autoApproved) {
          rememberOwnPendingApply({
            ownerUserId,
            botId,
            displayName: String((receipt && receipt.displayName) || displayName),
            state: receiptState,
            intro: String((receipt && receipt.intro) || (b.intro || '').trim() || ''),
            avatar: (receipt && receipt.avatar) || null,
            hostDeviceId: null,
            hostDeviceOnline: false,
            createdAtMs: (receipt && receipt.createdAtMs) || Date.now(),
          });
        }
        if (approveErr) groupErrToast(approveErr);
        else toast(t(autoApproved ? 'messages.groupBotAutoApproveDone' : 'messages.groupBotApplyDone'));
        activeSubPage?.close?.();
        emitGroupsChanged();
        await refreshRoster();
        openBotsSubPage();
        changed();
      } catch (err) {
        handleBotApplyError(err);
      } finally {
        applying = false;
        syncApply();
      }
    }

    openGroupSubPage({
      id: 'add-bot',
      title: t('messages.groupBotAdd'),
      mountBody: (hostEl) => { hostEl.append(pickCard.sec, formCard.sec); },
    });

    void import('./botMode.js')
      .then((m) => m.fetchBots())
      .then((list) => {
        if (closed || !pickList.isConnected) return;
        const bots = (Array.isArray(list) ? list : []).filter((b) => b && b.id !== undefined && b.id !== null && String(b.id));
        setHtmlTree(pickList, '');
        if (!bots.length) {
          pickList.appendChild(el('div', 'fm-empty fm-gs-pick-empty', t('messages.groupBotNoOwnBots')));
          return;
        }
        for (const b of bots) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'set-nav profile-card-nav fm-gs-bot-pick';
          btn.dataset.fmGsBotId = String(b.id);
          btn.setAttribute('aria-pressed', 'false');
          const av = el('span', 'fm-gs-bot-av');
          av.appendChild(renderBotAvatar(b.id, 28, { name: b.name || '' }, { mode: 'auto' }));
          btn.appendChild(av);
          btn.appendChild(el('span', 'set-nav-label', String(b.name || b.title || b.id)));
          const tick = el('span', 'fm-gs-pick-tick');
          tick.hidden = true;
          setHtmlTree(tick, statusIcon('check', 16));
          btn.appendChild(tick);
          btn.addEventListener('click', () => selectBot(b));
          pickList.appendChild(btn);
        }
        createIconsIn(pickList);
      })
      .catch(() => {
        if (closed || !pickList.isConnected) return;
        setHtmlTree(pickList, '');
        pickList.appendChild(el('div', 'fm-empty fm-gs-pick-empty', t('contacts.listError')));
      });
  }

  // ── 取数（并行；keep-last-known / fail-quiet；自身 emit 不触发重复取数）──────
  let membersSeq = 0;
  async function refreshMembers() {
    const seq = ++membersSeq;
    try {
      const members = await api.getGroupMembers(groupId);
      if (closed || seq !== membersSeq) return;
      const list = Array.isArray(members) ? members : [];
      state.members = list;
      state.membersLoaded = true;
      state.membersError = '';
      if (members && members.selfUserId) state.selfUserId = String(members.selfUserId);
      if (list.length && state.memberCount !== list.length) {
        state.memberCount = list.length;
        conv.memberCount = list.length;
      }
      if (state.selfUserId) conv.selfUserId = state.selfUserId;
      paintHeroSub();
      renderMembers();
      paintRosterNav();
      if (botsSubHost && botsSubHost.isConnected) { renderBotsInto(botsSubHost); updateBotsSubTitle(); }
    } catch (err) {
      if (closed || seq !== membersSeq) return;
      const code = err && err.data && (err.data.error || err.data.code);
      state.membersLoaded = true;
      state.membersError = errKind(err) === 'neblinkOff' && code === 'group_disbanded'
        ? t('messages.groupDisbanded') : t('messages.networkError');
      renderMembers();
    }
  }

  let rosterSeq = 0;
  async function refreshRoster() {
    const seq = ++rosterSeq;
    invalidateGroupBotRoster(groupId);
    const roster = await fetchGroupBotRoster(groupId);
    if (closed || seq !== rosterSeq) return;
    state.roster = {
      available: !!(roster && roster.available),
      bots: Array.isArray(roster && roster.bots) ? roster.bots : [],
      pendingBots: Array.isArray(roster && roster.pendingBots) ? roster.pendingBots : [],
    };
    state.rosterLoaded = true;
    paintRosterNav();
    // 名册晚于成员到达的面板竞态（group-panel-merge.spec A3c/A5b 钉住）：Hero 副题
    // （「N 名成员 · M 个 Bot」）与成员网格的 Bot 格 / 「添加 Bot」钮都挂在
    // roster.available 上，refreshRoster 只刷导航行会让两者停在与名册矛盾的旧态。
    // 就地重打两块（幂等重渲，与 refreshMembers 的收尾同一套）。
    paintHeroSub();
    renderMembers();
    if (botsSubHost && botsSubHost.isConnected) {
      renderBotsInto(botsSubHost);
      updateBotsSubTitle();
    }
  }

  let infoSeq = 0;
  async function refreshGroupInfo() {
    const seq = ++infoSeq;
    try {
      const env = await api.getGroups();
      if (closed || seq !== infoSeq) return;
      const row = ((env && env.groups) || []).find((g) => g && String(g.conversationId) === groupId);
      if (!row) return;
      const nextTitle = String(row.title || '').trim();
      if (nextTitle && nextTitle !== state.title) {
        state.title = nextTitle;
        conv.title = nextTitle;
        paintTitle();
      }
      const nextDesc = typeof row.description === 'string' ? row.description : '';
      if (nextDesc && nextDesc !== state.description) {
        state.description = nextDesc;
        conv.description = nextDesc;
        updateDescNav();
      }
      const nextRemark = typeof row.remark === 'string' ? row.remark : '';
      if (nextRemark !== state.remark) {
        state.remark = nextRemark;
        conv.remark = nextRemark;
        updateRemarkNav();
      }
      const nextRole = row.myRole || row.role || '';
      if (nextRole && nextRole !== state.myRole) {
        state.myRole = nextRole;
        titleInput.disabled = !canRename();
        renderMembers();
      }
      if (Number.isFinite(Number(row.memberCount)) && Number(row.memberCount) > 0 && Number(row.memberCount) !== state.memberCount) {
        state.memberCount = Number(row.memberCount);
        paintHeroSub();
      }
      if (row.selfUserId) state.selfUserId = String(row.selfUserId);
    } catch { /* keep-last-known */ }
  }

  const onGroupsChanged = () => {
    if (closed || suppressGroupsChanged) return;
    void refreshGroupInfo();
    void refreshMembers();
    void refreshRoster();
  };

  // ── 组装挂载 / 收口 ───────────────────────────────────────────────────────
  if (isMobile) {
    // 手机层页头胶囊 = 「群资料」（方案① 样稿；群名在 Hero，页头不复读）。
    const mobileHeader = buildPanelPageHeader({ label: t('profile.groupTitle'), onBack: () => closePanel() });
    mobileCapsule = mobileHeader.querySelector('.mobile-panel-capsule');
    host.replaceChildren(mobileHeader, modal);
  }

  function closePanel() {
    if (closed) return;
    closed = true;
    try { activeSubPage?.close?.(); } catch { /* 子页自己的关闭腿出错不阻塞收口 */ }
    activeSubPage = null;
    try { backHandle?.release?.(); } catch { /* 已不在栈里 = 零动作 */ }
    backHandle = null;
    window.removeEventListener(EVENTS.FM_GROUPS_CHANGED, onGroupsChanged);
    host.remove();
    if (activeGroupSettingsHandle && activeGroupSettingsHandle.close === closePanel) activeGroupSettingsHandle = null;
  }

  host.addEventListener('click', (e) => {
    if (isMobile || e.target !== host) return;
    if (activeSubPage) { activeSubPage.close(); return; }
    closePanel();
  });

  document.body.appendChild(host);
  backHandle = registerOverlayBack('fm-group-settings', () => closePanel(), host);
  window.addEventListener(EVENTS.FM_GROUPS_CHANGED, onGroupsChanged);
  createIconsIn(host);
  renderMembers();
  void refreshMembers();
  void refreshRoster();
  void refreshGroupInfo();

  const handle = { close: closePanel, host };
  activeGroupSettingsHandle = handle;
  return handle;
}
