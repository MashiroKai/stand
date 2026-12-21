// composerCapsules.js — 主输入条胶囊组（作者令 2026-12-06 09:22 + 同日 14:58 设计修订）：
//   B 状态胶囊（语音光球正下方，离线/停止中/等待确认/整理中/工作中/排队中/后台在跑/空闲；
//     停止中·排队中两中间态 = 输入框状态文字及时批 2026-12-21 增补，状态一变立刻切
//     文字——TURN_STOPPING / SESSION_BUSY 事件直驱 + 1s 对账节拍兜底）；
//     状态色与**语音气泡同源**（作者令 2026-12-06 19:24：气泡按状态变色，胶囊只是
//     补文字说明 ⇒ 胶囊不写色值，只挂气泡的状态类，见 BUBBLE_STATE_CLASS）；
//   A 模型胶囊（**发送键下方**，只写模型名；点开 = 两级选择：先服务商、再该服务商
//     下的模型）；
//   C 思考强度选择胶囊（输入条内，与模型选择胶囊同款弹出选择框，写引擎现役 setThinking）。
//
// 纪律（本批硬约束）：
// ① 三件都是**读面 + 现役写接口**：显示值只取引擎/状态镜像里的真值；前端不猜、不
//    写死、不编档位。思考强度档位 = 引擎 ThinkingEffort（off|minimal|low|medium|high|max，
//    shared/ThinkingMode.scala:27-48），写路 = WS `setThinking`
//    （gateway/WsConfigHandlers.scala:86-137 全局层），回执 = `serverConfig{thinking}`
//    （js/main.js:3211-3214 落 state.thinkingMode）——前端零新增字段、后端零改动。
// ② 模型可选清单只来自引擎 WS `modelOptions`（WsConfigHandlers.scala:436-470），切换走
//    现役 `setSessionModel`（:474-520）。本地不硬编模型名。
// ③ 状态只由既有权威源派生（state.busySessionIds ← sessionBusy 帧；state.compacting
//    SessionIds ← compactStart/End；askPending 待答镜像 ← hub 权威快照；state.connected
//    ← WS 连接态）。**只走高优先级真实态，不加「思考中」这类推断词**（作者 2026-12-06
//    14:58 口径确认）。
// ④ 视觉不新开族：三枚胶囊外壳一律 `.mchain-chip`（含 .restricted/.mchip-window），
//    弹出菜单共用 `.composer-model-menu`（glass.css 单源注册）。
//
// 装配：main.js 在 initPendingAskSync 之后调 initComposerCapsules()（chatMount 已填好
// #input-bar）。chatUi 的 MAIN_COMPOSER_SHELL 保持零字节差，本模块在 #input-bar 内建
// 固定高度的底部保留带承载三件。
import state, { uiBridge } from './state.js';
import { t } from './i18n.js';
import { onMessage, sendWs } from './ws.js';
import { EVENTS } from './events.js';
import { pendingConfirmCountForSession } from './askPending.js';
import { bgAgentRunningCount, STATES } from './micOrb.js';
import { placeStandPopover } from './components/standSelect.js';

export const CHIPS_ID = 'composer-chips';
export const MODEL_CHIP_ID = 'composer-model-chip';
export const STATUS_CHIP_ID = 'composer-status-chip';
export const STATUS_TEXT_ID = 'composer-status-text';
export const MODEL_MENU_ID = 'composer-model-menu';
export const THINK_CHIP_ID = 'composer-think-chip';
export const THINK_MENU_ID = 'composer-think-menu';
export const SAFETY_CHIP_ID = 'composer-safety-chip';
export const SAFETY_MENU_ID = 'composer-safety-menu';
export const SAFETY_MODES = ['confirm-edits', 'auto-edits', 'auto-all'];

/** 状态词（展示面）——映射表见 sessionStatusSnapshot / statusSnapshot。 */
export const STATUS_IDLE = 'idle';
export const STATUS_WORKING = 'working';
export const STATUS_WAITING = 'waiting';
export const STATUS_FROZEN_ERROR = 'frozen-error';
export const STATUS_FROZEN = 'frozen';
export const STATUS_COMPACTING = 'compacting';
export const STATUS_OFFLINE = 'offline';
export const STATUS_BGAGENTS = 'bgagents';
// 中间态（输入框状态文字及时批 2026-12-21）：以前「点停止→引擎停稳前」与「回合
// 收口→排队消息发出前」两个真实窗口没有任何文字，胶囊直接跳回「空闲」——状态跳变
// 丢中间态、旧文案残留，正是作者点名的「状态跳转不灵活、文字切换不及时」。
export const STATUS_STOPPING = 'stopping';
export const STATUS_QUEUED = 'queued';

/**
 * 状态 → 语音气泡（#mic-orb-wrap）状态类：**状态的色值只从这里来**。
 * 气泡的 9 个状态色是 css/input.css 的单点声明（`.mic-orb-wrap.s-*` 的
 * `--orb-dot`：安全档 :1028-1039 / 亮档 :1076-1084，`--orb-dot` 既是气泡当前
 * 状态的语义色，也是点击涟漪色——消费点 js/micOrb.js:1416-1418），本模块**不写
 * 任何色值**，只把同一个类名挂到胶囊上让同一批声明生效（见 css/input.css 中
 * 与 `.mic-orb-wrap.s-*` 并列的 `.composer-status.s-*` 选择器）。
 *
 * 逐条对应关系（作者令 2026-12-06 19:24「跟气泡的样式类型匹配上」）：
 *   · offline   → s-offline   气泡与胶囊同一源（state.connected）
 *   · stopping  → s-nebula    中断已按下但引擎未停稳——气泡侧的运行态是真态
 *                             （它仍在跑），胶囊只换文字；终态帧到场即撤
 *   · waiting   → s-frozen    气泡**没有**「待答」态；冻结族是它唯一的「停住、
 *                             等外部动作」态（灰调），字面区分靠文本
 *   · compacting→ s-processing 气泡 processing = 无产出的内部处理中
 *   · working   → s-nebula    气泡与胶囊同一源（state.busySessionIds）
 *   · queued    → s-idle      排队=本会话回合没有在跑的东西（详情在排队条行），
 *                             气泡走空闲档，字面区分靠文本
 *   · bgagents  → s-bg        气泡与胶囊同一源（bgAgentRunningCount：面板行 store）
 *   · idle      → s-idle      无活动
 * 新增状态 = 本表加一行 + 气泡状态表本来就有的类名，**不许另造状态色**。
 */
const BUBBLE_STATE_CLASS = {
  [STATUS_OFFLINE]: 's-offline',
  [STATUS_STOPPING]: 's-nebula',
  [STATUS_WAITING]: 's-frozen',
  [STATUS_FROZEN_ERROR]: 's-frozenerr',
  [STATUS_FROZEN]: 's-frozen',
  [STATUS_COMPACTING]: 's-processing',
  [STATUS_WORKING]: 's-nebula',
  [STATUS_QUEUED]: 's-idle',
  [STATUS_BGAGENTS]: 's-bg',
  [STATUS_IDLE]: 's-idle',
};


/**
 * 思考强度档位阶梯 —— 与引擎 ThinkingEffort wireName 逐字同序
 * （shared/ThinkingMode.scala:36-47）与设置页下拉的档位集合同构（js/sidebar.js:1269）。
 * 只做「滑块位置 → wire 名」的映射，不引入本地语义。
 */
export const EFFORT_LADDER = ['minimal', 'low', 'medium', 'high', 'max'];
export const EFFORT_OPTIONS = ['off', ...EFFORT_LADDER];

/** 档位 → 预算（token）：与设置页 js/sidebar.js:1268 同表，随 effort 一起写引擎。 */
export const EFFORT_BUDGETS = { minimal: 1024, low: 2048, medium: 8192, high: 32768, max: 65536 };

// ── 端点思考能力（thinking-mode-gap 阶段 2 批，2026-12-14）────────────────────
// 引擎内置实测表的只读投影（GET /api/models/thinking-caps）。作者令 2026-12-14：
// 映射在后端做、前端**不展示**实发去向——本表只剩一个消费面：不可关模型的
// 「关闭」禁用判定（口径 A：不做出假关态）。
/** @type {Map<string, any>|null} ref(`provider/model`) → 能力条目 */
let thinkingCapsByModel = null;
async function fetchThinkingCaps() {
  try {
    const resp = await fetch('/api/models/thinking-caps', { credentials: 'same-origin' });
    if (!resp.ok) return;
    const body = await resp.json();
    const map = new Map();
    for (const cap of body?.caps || []) map.set(`${cap.provider}/${cap.model}`, cap);
    thinkingCapsByModel = map;
  } catch { /* 离线/冷启动：判定空转，off 行照常可点 */ }
}

function capForModelRef(ref) {
  return (thinkingCapsByModel && ref && thinkingCapsByModel.get(ref)) || null;
}

/**
 * modelOptions 帧的选项行（引擎 getAllModelsDetailed + label）。
 * @typedef {Object} ModelOption
 * @property {string} ref
 * @property {string} [label]
 * @property {string} [description]
 */

/**
 * 引擎 `modelOptions` 帧的**全局**模型清单（全局面：切会话不清、只增补请求；
 * #4701 前这里随会话切换清空，回帧到达前菜单被画成「未配置模型」）。
 * @type {ModelOption[]}
 */
let catalog = [];
/** 是否已收到过任一 `modelOptions` 帧（区分「还没问到」与「问了确实没有」）。 @type {boolean} */
let catalogReceived = false;
/**
 * 最近一次已发出 `getModelOptions` 的会话 id（null = 从未请求）。只做请求去重，
 * **不承载清单数据**——清单是全局面，不跟会话走。
 * @type {string|null}
 */
let catalogRequestSid = null;
/** 菜单层级：'providers' 先选服务商，'models' 再选该服务商下的模型。 */
let menuLevel = 'providers';
/** @type {string} */
let menuProvider = '';

/** @type {HTMLElement|null} */
let chipsEl = null;
/** @type {HTMLButtonElement|null} */
let modelChipEl = null;
let modelChipTextEl = null;
/** @type {HTMLElement|null} */
let statusChipEl = null;
/** @type {HTMLElement|null} */
let statusTextEl = null;
/** @type {HTMLElement|null} */
let modelMenuEl = null;
/** @type {HTMLButtonElement|null} */
let thinkChipEl = null;
/** @type {HTMLElement|null} */
let thinkMenuEl = null;
/** @type {HTMLButtonElement|null} */
let safetyChipEl = null;
/** @type {HTMLElement|null} */
let safetyMenuEl = null;

let renderedStatus = '';
let renderedModel = '';
let renderedThink = '';
let renderedSafety = '';
/** 菜单上次渲染的内容签名：同签名不重建 DOM（#5213：防止刷新风暴打断点击/抖动）。 */
let renderedMenuKey = '';
/** @type {number|null} */
let pollTimer = null;
/** WS 事件驱动的刷新合并：同一帧内多个事件只跑一次 refreshAll（#5213）。 */
let refreshQueued = false;

// ── 通用小工具 ──────────────────────────────────────────────────────────
/**
 * ref → 模型段（**只显示模型名，不显示 provider**；作者 2026-12-06 14:58 ②）。
 * @param {string} ref
 * @returns {string}
 */
export function modelNameOf(ref) {
  const raw = String(ref || '');
  return raw.includes('/') ? raw.slice(raw.indexOf('/') + 1) : raw;
}

/**
 * ref → provider 段（只出现在选择面里）。
 * @param {string} ref
 * @returns {string}
 */
export function providerOf(ref) {
  const raw = String(ref || '');
  return raw.includes('/') ? raw.slice(0, raw.indexOf('/')) : '';
}

/**
 * 菜单的**渲染清单**（单源）：引擎全局 catalog 优先，空则回退配置兜底
 * `fallbackCatalogOptions()`（`state.parsedConfig.llm.providers` → `state.allModelRefs`）。
 * #4701 根因：胶囊读 `modelSnapshot()` 有 config 兜底、菜单却只遍历 `catalog`，
 * 两个数据源不一致 ⇒ 胶囊显示 `gemini-4-neon`、菜单谎报「未配置模型」。
 * 只要配置里有 provider，这里就一定有结果，空态只可能来自「确实零 provider」。
 * @returns {ModelOption[]}
 */
function effectiveCatalog() {
  return catalog.length ? catalog : fallbackCatalogOptions();
}

/** @param {string} ref @returns {string} */
function labelFor(ref) {
  const hit = effectiveCatalog().find(m => m && m.ref === ref);
  return hit && hit.label ? hit.label : modelNameOf(ref);
}

// ── 状态源（唯一判据）──────────────────────────────────────────────────
/**
 * 「停止中」在册表住在 state.stoppingSessionIds（sid → 在册时刻，跨面共享不藏私袋）：
 * 写点 = composer.js requestTurnInterrupt（唯一中断帧出口；闸 = busySessionIds 有档），
 * 撤点 = chat.js clearBusy（终态/收口家族；input.js 停止腿的提前收口带 keepStopping
 * 豁免）与 main.js clearBusyFor 的 busy-已清分支（终态帧必撤）。TTL 只兜「interrupted
 * 帧彻底丢失且连接未断」的残局——正常路径终态帧秒到，离线态又压在本态之上，20s 足够宽。
 */
const STOPPING_TTL_MS = 20000;

/**
 * 会话运行状态的**真实**来源快照，顺序即优先级：
 *   离线（WS 断开） > 停止中（中断已按下、引擎未停稳） >
 *   等待确认（hub 待答镜像里本会话有卡） >
 *   整理中（compactStart..compactEnd） > 工作中（引擎 sessionBusy 帧置位） >
 *   排队中（messageQueue 有未失效待发件，且回合不在跑） >
 *   后台智能体在跑（面板行 store：bgAgentRunningCount） > 空闲。
 *
 * 优先级依据（不是偏好，是证据）：
 *  ① 「工作中 > 后台在跑」与语音气泡的状态机同序（js/micOrb.js deriveState：
 *     nebula-busy > bg-agents）——气泡是这套状态语言的权威，胶囊另立第二套排序
 *     就会出现「胶囊说后台在跑、气泡显示工作中」的自相矛盾。
 *     实际可达性：后台智能体跑在 delegate/子会话里，本会话回合结束后 busy=false
 *     ⇒ 回合收尾后胶囊就显示后台在跑（作者要看见的那一面），不必与工作中抢位。
 *  ② 离线/停止中/等待确认排在前面：离线时其余镜像全部不可信（WS 断开后不再有帧）；
 *     停止中是用户最新动作的即时回声（不回显就退回「空闲/工作中」旧文案）；等待
 *     确认是**唯一需要人动手**的状态（回合被卡住等你答），整理中在引擎侧是
 *     独占阶段（会话不能同时产出与压缩）。
 *  ③ 「排队中」只在回合不在跑时浮出：忙时排队事实由排队条行（#queue-bar）承载，
 *     胶囊保持「工作中」；回合收口到下一条排队消息发出的窗口里，胶囊如实显示
 *     「排队中」而不是闪一下「空闲」（输入框状态文字及时批 2026-12-21）。
 * 无任何活动 ⇔ 'idle'（绝不因为「刚跑过」就留在工作中）。
 * @returns {{state: string, source: string, count: number}}
 */
/**
 * 任意会话的真实运行状态快照（单源：输入条状态胶囊与消息列表共用）：
 *   离线 > 停止中（中断已按下） > 等待确认（AskUser / 权限审批） > 错误 > 冻结中 >
 *   整理中 > 工作中 > 排队中（未失效待发件） > 后台在跑 > 空闲。
 * @param {string} sid
 * @param {{ activeBarEl?: HTMLElement|null }} [opts]
 * @returns {{state: string, source: string, count: number}}
 */
export function sessionStatusSnapshot(sid, opts = {}) {
  if (!state.connected) return { state: STATUS_OFFLINE, source: 'state.connected=false', count: 0 };
  if (sid && state.stoppingSessionIds) {
    const armedAt = state.stoppingSessionIds.get(sid);
    if (armedAt !== undefined) {
      if (Date.now() - armedAt < STOPPING_TTL_MS) return { state: STATUS_STOPPING, source: 'turn.interrupt-armed', count: 0 };
      state.stoppingSessionIds.delete(sid); // TTL 兜底撤册（残局自愈，不靠定时器）
    }
  }
  if (sid && pendingConfirmCountForSession(sid) > 0) return { state: STATUS_WAITING, source: 'askPending:count>0', count: 0 };
  if (sid && state.errorRecovery && state.errorRecovery[sid]) return { state: STATUS_FROZEN_ERROR, source: 'state.errorRecovery', count: 0 };
  const bar = opts.activeBarEl || null;
  if (sid && ((state.frozenSessions && state.frozenSessions.has(sid)) || (bar && bar.classList.contains('frozen') && !bar.classList.contains('frozen-error')))) {
    return { state: STATUS_FROZEN, source: 'state.frozenSessions', count: 0 };
  }
  if (sid && state.compactingSessionIds && state.compactingSessionIds.has(sid)) return { state: STATUS_COMPACTING, source: 'state.compactingSessionIds', count: 0 };
  if (sid && state.busySessionIds && state.busySessionIds.has(sid)) return { state: STATUS_WORKING, source: 'state.busySessionIds', count: 0 };
  if (sid && Array.isArray(state.messageQueue[sid])) {
    const pending = state.messageQueue[sid].filter(q => q && !q.failed);
    if (pending.length > 0) return { state: STATUS_QUEUED, source: 'messageQueue:pending>0', count: pending.length };
  }
  const bg = sid ? bgAgentRunningCount(sid) : 0;
  if (bg > 0) return { state: STATUS_BGAGENTS, source: 'sessionBgAgents:processing', count: bg };
  return { state: STATUS_IDLE, source: 'none', count: 0 };
}

export function statusSnapshot() {
  const sid = state.activeSessionId || '';
  const bar = sid ? document.getElementById('input-bar') : null;
  return sessionStatusSnapshot(sid, { activeBarEl: bar });
}

/**
 * 展示词。后台态必须带数量（作者令 2026-12-06 19:24：要「后台 2 个在跑」这类读数）
 * ——数量就是 statusSnapshot 里数出来的行数，不由展示面自己估。
 * @param {string} s 状态词
 * @param {number} [count] 后台在跑条数
 * @returns {string}
 */
export function statusWord(s, count) {
  if (s === STATUS_OFFLINE) return t('composer.status.offline');
  if (s === STATUS_STOPPING) return t('composer.status.stopping');
  if (s === STATUS_WAITING) return t('composer.status.waiting');
  if (s === STATUS_FROZEN_ERROR) return t('composer.status.error');
  if (s === STATUS_FROZEN) return t('composer.status.frozen');
  if (s === STATUS_COMPACTING) return t('composer.status.compacting');
  if (s === STATUS_WORKING) return t('composer.status.working');
  if (s === STATUS_QUEUED) return t('composer.status.queued');
  if (s === STATUS_BGAGENTS) return t('composer.status.bgAgents', { n: count || 0 });
  return t('composer.status.idle');
}

/**
 * 状态色标用哪一个气泡状态类（BUBBLE_STATE_CLASS 的单点读口；未知态 ⇒ 空闲档）。
 * @param {string} s @returns {string}
 */
export function bubbleStateClass(s) {
  return BUBBLE_STATE_CLASS[s] || BUBBLE_STATE_CLASS[STATUS_IDLE];
}

/** `s-*` 状类 → 九态键（单源自 micOrb.STATES，不另抄一张状态表）。 */
const PET_STATE_KEY_BY_BUBBLE_CLASS = new Map(STATES.map((s) => [s.cls, s.k]));

/**
 * 会话状态（`sessionStatusSnapshot()` 的 state）→ 宠物九态键（pet 声明的
 * `stateMap` 键，B1 契约）。复用既有 `bubbleStateClass` → `micOrb.STATES` 的
 * `s-*` 映射，不另造状态机；未覆盖的状态（如 listening/mic-error 只属语音气泡）
 * 由 `resolvePetAction` 回落 idle。
 * @param {string} status
 * @returns {string}
 */
export function petStateKeyForStatus(status) {
  return PET_STATE_KEY_BY_BUBBLE_CLASS.get(bubbleStateClass(status)) || 'idle';
}

/**
 * 指定会话当前状态（同 `sessionStatusSnapshot` 单源）→ 宠物九态键。
 * 供头像面（唯一解析器 js/botAvatar.js 的 `getStateKey` 注入点）实时选动作。
 * @param {string} sid
 * @returns {string}
 */
export function petStateKeyForSession(sid) {
  const id = String(sid || '');
  const snap = sessionStatusSnapshot(id, {
    activeBarEl: id && id === state.activeSessionId ? document.getElementById('input-bar') : null,
  });
  return petStateKeyForStatus(snap.state);
}
// 头像面（js/botAvatar.js 解析器）的对话窗头挂载点在 botMode.js —— 静态 import 本模块会
// 闭合 botMode ↔ composerCapsules 的既有依赖环（askPending → chatView → … → botMode），
// 故按既有桥面（uiBridge）注入读口，不新增静态边（check-circular 零新增 SCC）。
/** @type {any} */ (uiBridge).petStateKeyForSession = petStateKeyForSession;


// ── 模型读面 ────────────────────────────────────────────────────────────
/** @returns {string} */
function parsedConfigDefaultRef() {
  const pref = state.parsedConfig && state.parsedConfig.llm && state.parsedConfig.llm.fallback
    && state.parsedConfig.llm.fallback.preferred;
  return typeof pref === 'string' ? pref.trim() : '';
}

/** @param {string} raw @returns {string} */
function resolveRefInCatalog(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes('/')) return s;
  const hit = effectiveCatalog().find(m => m && m.ref && modelNameOf(m.ref) === s);
  return hit ? hit.ref : '';
}

/** @returns {string} */
function firstConfiguredModelRef() {
  for (const opt of effectiveCatalog()) {
    if (opt && opt.ref && !disabledMarker(opt)) return opt.ref;
  }
  const providers = (state.parsedConfig && state.parsedConfig.llm && state.parsedConfig.llm.providers) || {};
  for (const [pid, p] of Object.entries(providers)) {
    if (!p || p.disabled === true) continue;
    const models = Array.isArray(p.models) ? p.models : [];
    for (const m of models) {
      const id = typeof m === 'string' ? m : (m && m.id);
      if (id) return `${pid}/${id}`;
    }
  }
  return '';
}

/**
 * 胶囊文案 = 引擎侧**实际生效**模型的**模型名**（无 provider 段）：
 *  - 会话级 override ⇒ 该 ref 的模型段；
 *  - 否则读默认路由（引擎 `modelOptions.defaultModel` / 配置 `llm.fallback.preferred`）；
 *  - 其次读最近一轮真实使用的模型（usageUpdate 帧 model）或首个可用已配置模型；
 *  - 仅当确认系统无任何已配置模型时 ⇒ 「未配置模型」空态提示。
 * @returns {{text: string, ref: string, source: string}}
 */
/** @param {string} [sid] @returns {string} */
function inheritedModelRef(sid = state.activeSessionId || '') {
  const botDefault = (state.botModelDefaults && sid && state.botModelDefaults[sid]) || '';
  if (botDefault) return botDefault;
  const defaultRef = (state.defaultModelRef || '').trim() || parsedConfigDefaultRef();
  if (defaultRef) return defaultRef;
  const used = (state.sessionModelInfo && sid && state.sessionModelInfo[sid] && state.sessionModelInfo[sid].model) || '';
  if (used) return resolveRefInCatalog(used) || String(used);
  return firstConfiguredModelRef() || '';
}

export function modelSnapshot(sid = state.activeSessionId || '') {
  const selected = (state.sessionModelSelections && sid && state.sessionModelSelections[sid]) || '';
  if (selected) return { text: modelNameOf(selected), ref: selected, explicit: selected, source: 'session-override' };
  const botDefault = (state.botModelDefaults && sid && state.botModelDefaults[sid]) || '';
  if (botDefault) return { text: modelNameOf(botDefault), ref: botDefault, explicit: '', source: 'bot-default' };
  const defaultRef = (state.defaultModelRef || '').trim() || parsedConfigDefaultRef();
  if (defaultRef) return { text: modelNameOf(defaultRef), ref: defaultRef, explicit: '', source: 'default' };
  const used = (state.sessionModelInfo && sid && state.sessionModelInfo[sid] && state.sessionModelInfo[sid].model) || '';
  if (used) return { text: modelNameOf(used), ref: resolveRefInCatalog(used) || String(used), explicit: '', source: 'follow-last-used' };
  const firstRef = firstConfiguredModelRef();
  if (firstRef) return { text: modelNameOf(firstRef), ref: firstRef, explicit: '', source: 'catalog-first' };
  if (catalogReceived || state.parsedConfig !== null) {
    return { text: t('composer.modelChip.noModel'), ref: '', explicit: '', source: 'none' };
  }
  return { text: '...', ref: '', explicit: '', source: 'loading' };
}

/**
 * 思考强度读面（会话覆盖 > 全局默认 → 胶囊文案与选中态）。
 * @param {string} [sid]
 * @returns {{effort: string, level: number, enabled: boolean, label: string, source: string}}
 */
export function thinkSnapshot(sid = state.activeSessionId || '') {
  const sessionTm = (state.sessionThinkingSelections && sid && state.sessionThinkingSelections[sid]) || null;
  const tm = sessionTm || state.thinkingMode || null;
  const enabled = !!(tm && tm.enabled !== false);
  const rawEffort = (tm && tm.effort) || '';
  let level = enabled ? EFFORT_LADDER.indexOf(rawEffort) : -1;
  if (enabled && level < 0) level = 2; // 缺省落中档位置
  const effort = enabled ? EFFORT_LADDER[level] : 'off';
  return {
    effort,
    level,
    enabled,
    label: enabled ? t('composer.think.level.' + effort) : t('settings.thinkingEffort.off'),
    source: sessionTm ? 'session-override' : 'default',
  };
}

export function safetyLabel(mode) {
  if (mode === 'auto-all') return t('composer.safety.autoAll');
  if (mode === 'auto-edits') return t('composer.safety.autoEdits');
  if (mode === 'confirm-edits') return t('composer.safety.confirmEdits');
  // 未知档位（服务器尚未回帧）不得伪装成「逐次确认」——显示占位符。
  return '…';
}

export function safetySnapshot(sessionId = state.activeSessionId || '') {
  const sid = sessionId || '';
  const override = (sid && state.sessionSafetyOverrides && state.sessionSafetyOverrides[sid]) || '';
  const botDefault = (sid && state.botSafetyDefaults && state.botSafetyDefaults[sid]) || '';
  // 全局默认只在服务器回帧后才有效；未知 = ''（不假设 confirm-edits）。
  const globalDefault = state.defaultSafetyMode || state.parsedConfig?.safety?.defaultMode || '';
  const normalizedGlobal = SAFETY_MODES.includes(globalDefault) ? globalDefault : '';
  const inherited = SAFETY_MODES.includes(botDefault) ? botDefault : normalizedGlobal;
  const mirror = (sid && state.safetyModes && state.safetyModes[sid]) || '';
  // 优先级：显式会话覆写 → 服务器有效档位镜像（列表/modelOptions 帧，后端已按同一
  // 3 层解析器算出，与工具闸门逐字一致）→ 继承链（bot 默认 → 全局默认）。
  const rawMode = override || mirror || inherited;
  const mode = SAFETY_MODES.includes(rawMode) ? rawMode : '';
  const source = SAFETY_MODES.includes(override)
    ? 'override'
    : (SAFETY_MODES.includes(botDefault) ? 'bot' : (SAFETY_MODES.includes(rawMode) ? 'mirror' : 'unknown'));
  return {
    mode,
    override: SAFETY_MODES.includes(override) ? override : '',
    botDefault: SAFETY_MODES.includes(botDefault) ? botDefault : '',
    globalDefault: normalizedGlobal,
    inherited,
    source,
    label: safetyLabel(mode),
  };
}

function createShieldSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('composer-safety-icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z');
  svg.appendChild(path);
  return svg;
}

/** @param {ModelOption} opt @returns {string} 短状态标记（'' = 无） */
function disabledMarker(opt) {
  const ref = String(opt.ref || '');
  const pid = providerOf(ref);
  const providers = (state.parsedConfig && state.parsedConfig.llm && state.parsedConfig.llm.providers) || {};
  if (pid && providers[pid] && providers[pid].disabled === true) return t('composer.modelChip.markOff');
  if (pid && Object.keys(providers).length && !providers[pid]) return t('composer.modelChip.markOff');
  return '';
}

// ── 渲染 ────────────────────────────────────────────────────────────────
function renderStatus() {
  if (!statusChipEl || !statusTextEl) return;
  const snap = statusSnapshot();
  const word = statusWord(snap.state, snap.count);
  const cls = bubbleStateClass(snap.state);
  if (snap.state !== renderedStatus) {
    renderedStatus = snap.state;
    statusChipEl.dataset.state = snap.state;
    // 配色只换类：`.composer-status.s-*` 与 `.mic-orb-wrap.s-*` 共用同一批声明
    // （--orb-dot），本模块零色值。
    for (const c of Object.values(BUBBLE_STATE_CLASS)) statusChipEl.classList.toggle(c, c === cls);
    statusChipEl.dataset.bubbleState = cls;
  }
  if (word !== statusTextEl.textContent) statusTextEl.textContent = word;
  // 悬停补充：后台态把全句（含数量）与来源一起给，短词只占固定盒宽。
  const title = t('composer.status.title') + ' · ' + snap.source
    + (snap.state === STATUS_BGAGENTS ? ' · ' + t('composer.status.bgAgentsFull', { n: snap.count }) : '');
  if (statusChipEl.title !== title) statusChipEl.title = title;
}


function renderModel() {
  if (!modelChipEl) return;
  const snap = modelSnapshot();
  if (snap.text !== renderedModel) {
    renderedModel = snap.text;
    if (!modelChipTextEl) {
      modelChipTextEl = document.createElement('span');
      modelChipTextEl.className = 'composer-model-chip-text';
      modelChipEl.replaceChildren(modelChipTextEl);
    }
    modelChipTextEl.textContent = snap.text;
    modelChipEl.dataset.modelSource = snap.source;
  }
  // 超长模型名截断后仍可读全文（完整 ref 进 title；无 ref 时回落提示词）。
  const modelTitle = snap.ref || t('composer.modelChip.title');
  if (modelChipEl.title !== modelTitle) modelChipEl.title = modelTitle;
}

function renderThink() {
  if (!thinkChipEl) return;
  const snap = thinkSnapshot();
  const text = t('composer.think.chip', { label: snap.label });
  const key = snap.effort + '|' + text;
  if (key !== renderedThink) {
    renderedThink = key;
    thinkChipEl.textContent = text;
    thinkChipEl.dataset.level = snap.effort;
    thinkChipEl.title = t('composer.think.title') + ' · ' + snap.label;
    if (thinkMenuEl && !thinkMenuEl.hidden) renderThinkMenu();
  }
}

/** 菜单行（DOM 构建器写法，文本全走 textContent —— 组件契约 R5）。 */
function menuRow(/** @type {{ref: string, text: string, sub?: string, mark?: string, current?: boolean}} */ spec) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'composer-model-item';
  row.dataset.ref = spec.ref;
  row.setAttribute('role', 'option');
  if (spec.current) row.setAttribute('aria-selected', 'true');
  const name = document.createElement('span');
  name.className = 'composer-model-item-name';
  name.textContent = spec.text;
  row.appendChild(name);
  if (spec.mark) {
    // 极短状态标记（作者 2026-12-06 14:58 ⑤：不要长注，灰态用短词/图标 + tooltip）
    const mark = document.createElement('span');
    mark.className = 'composer-model-item-mark';
    mark.textContent = spec.mark;
    row.appendChild(mark);
    row.disabled = true;
    row.classList.add('restricted');
    row.setAttribute('aria-disabled', 'true');
    row.title = spec.sub || '';
  } else if (spec.sub) {
    const subEl = document.createElement('span');
    subEl.className = 'composer-model-item-sub';
    subEl.textContent = spec.sub;
    row.appendChild(subEl);
  }
  return row;
}

/** 菜单内容签名（层级/当前选中/清单/空态任何一项变了才需要重建 DOM）。 */
function menuInputKey() {
  const sid = state.activeSessionId || '';
  const snap = modelSnapshot(sid);
  const explicit = snap.explicit || '';
  const list = effectiveCatalog();
  let key = `${menuLevel}\x1f${menuProvider}\x1f${sid}\x1f${explicit}\x1f${inheritedModelRef(sid)}\x1f${catalogEmptyState()}`;
  for (const opt of list) {
    if (!opt || !opt.ref) continue;
    key += `\x1e${opt.ref}\x1f${opt.description || ''}\x1f${disabledMarker(opt)}`;
  }
  return key;
}

function renderMenu() {
  if (!modelMenuEl) return false;
  const key = menuInputKey();
  // #5213：刷新风暴下内容没变 ⇒ 一个节点都不动。重建整棵菜单会把用户正按着的
  // 行换掉（pointerdown→mouseup 跨行/旧节点 ⇒ click 丢失 =「点不动」），也会
  // 反复 placeMenu 强制布局。
  if (key === renderedMenuKey && modelMenuEl.childElementCount > 0) return false;
  const sid = state.activeSessionId || '';
  const snap = modelSnapshot(sid);
  const explicit = snap.explicit || '';
  const explicitProvider = providerOf(explicit);
  // 清单与胶囊同源（#4701）：config 兜底后菜单不再只认内存 catalog。
  const list = effectiveCatalog();
  modelMenuEl.textContent = '';
  if (menuLevel === 'models') {
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'composer-model-back';
    back.dataset.action = 'back';
    back.textContent = t('composer.modelChip.back');
    modelMenuEl.appendChild(back);
    for (const opt of list) {
      if (!opt || !opt.ref || providerOf(opt.ref) !== menuProvider) continue;
      modelMenuEl.appendChild(menuRow({
        ref: opt.ref,
        text: modelNameOf(opt.ref),
        mark: disabledMarker(opt),
        sub: opt.description || '',
        current: !!(explicit && opt.ref === explicit),
      }));
    }
    renderedMenuKey = key;
    return true;
  }
  // 一级：先给「跟随类别（默认）」选项（附带当前实际生效模型），再列服务商
  const followRef = inheritedModelRef(sid);
  modelMenuEl.appendChild(menuRow({
    ref: '',
    text: t('delegate.modelFollowSlot'),
    sub: followRef ? modelNameOf(followRef) : '',
    current: !explicit,
  }));
  const seen = new Set();
  for (const opt of list) {
    if (!opt || !opt.ref) continue;
    const pid = providerOf(opt.ref);
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    modelMenuEl.appendChild(menuRow({ ref: pid, text: pid, current: !!(explicit && pid === explicitProvider), sub: '' }));
  }
  if (!seen.size) appendCatalogEmptyRow(modelMenuEl);
  renderedMenuKey = key;
  return true;
}

/**
 * 菜单空态判定（#4701）：
 *   'loading'  = 还没收到任何 modelOptions 回帧且配置兜底为空 ⇒ 「还没问到」；
 *   'no-model' = 已收到回帧、全局清单与配置兜底都为空 ⇒ 确实没有任何已配置模型；
 *   ''         = 不该出空态（有兜底可列）。
 * @returns {'loading'|'no-model'|''}
 */
function catalogEmptyState() {
  if (!catalogReceived) return 'loading';
  return (catalog.length === 0 && fallbackCatalogOptions().length === 0) ? 'no-model' : '';
}

/**
 * 清单空态行（主输入条与 Ask 输入条共用，#4701）：只有「已收到回帧 + 全局清单为空 +
 * 配置兜底也为空」才是真「未配置模型」；请求在途时给 loading（语义同胶囊的 '...'），
 * 不再把「还没问到」谎报成「没配置」。
 * @param {HTMLElement} menuEl
 */
function appendCatalogEmptyRow(menuEl) {
  const state_ = catalogEmptyState();
  const empty = document.createElement('button');
  empty.type = 'button';
  empty.className = 'composer-model-item restricted';
  empty.disabled = true;
  empty.setAttribute('aria-disabled', 'true');
  empty.dataset.emptyState = state_ || 'no-model';
  empty.textContent = state_ === 'loading' ? '...' : t('composer.modelChip.noModel');
  menuEl.appendChild(empty);
}

/**
 * 思考档位菜单行（主 composer / ask-dock **共用单点**，阶段 2 批重写——原两处
 * 重复实现合并至此）：每档只有档位名；「关闭」不可关时禁用（不做出假关态）。
 */
function thinkMenuRow(effort, snap, cap) {
  const label = effort === 'off'
    ? t('settings.thinkingEffort.off')
    : t('composer.think.level.' + effort);
  const offBlocked = effort === 'off' && !!cap && !cap.unverified && !cap.canOff;
  const row = menuRow({ ref: effort, text: label, current: snap.effort === effort && !offBlocked });
  if (offBlocked) {
    row.disabled = true;
    row.classList.add('restricted');
    row.setAttribute('aria-disabled', 'true');
  }
  row.dataset.effort = effort;
  return row;
}

/** 档位菜单整表（菜单打开/重渲共用；sid = 会话，空 = 全局读数）。 */
function buildThinkMenuInto(menuEl, sid) {
  const snap = thinkSnapshot(sid);
  const cap = capForModelRef(modelSnapshot(sid).ref);
  menuEl.textContent = '';
  for (const effort of EFFORT_OPTIONS) menuEl.appendChild(thinkMenuRow(effort, snap, cap));
}

function renderThinkMenu() {
  if (!thinkMenuEl) return;
  buildThinkMenuInto(thinkMenuEl, state.activeSessionId || '');
}

function renderSafety() {
  if (!safetyChipEl) return;
  const snap = safetySnapshot();
  const key = snap.mode + '|' + snap.source + '|' + snap.label;
  if (key !== renderedSafety) {
    renderedSafety = key;
    const labelEl = safetyChipEl.querySelector('.composer-safety-label');
    if (labelEl) labelEl.textContent = snap.label;
    safetyChipEl.dataset.mode = snap.mode;
    safetyChipEl.dataset.safetySource = snap.source;
    safetyChipEl.title = t('composer.safety.title') + ' · ' + snap.label;
    if (safetyMenuEl && !safetyMenuEl.hidden) renderSafetyMenu();
  }
}

function buildSafetyMenuRows(menuEl, snap) {
  menuEl.textContent = '';
  for (const mode of SAFETY_MODES) {
    const row = menuRow({
      ref: mode,
      text: safetyLabel(mode),
      current: snap.mode === mode,
    });
    row.dataset.mode = mode;
    menuEl.appendChild(row);
  }
}

function renderSafetyMenu() {
  if (!safetyMenuEl) return;
  buildSafetyMenuRows(safetyMenuEl, safetySnapshot());
}

/**
 * @param {HTMLElement} menuEl
 * @param {HTMLElement} anchorEl
 * @param {{maxWidth: number, minWidth: number, align: 'right'|'center'}} opts
 */
function placePopover(menuEl, anchorEl, opts) {
  placeStandPopover(menuEl, anchorEl, { ...opts, fitWidth: true, prefer: 'up' });
}

function placeMenu() {
  if (!modelMenuEl || !modelChipEl) return;
  placePopover(modelMenuEl, modelChipEl, { maxWidth: 260, minWidth: 180, align: 'right' });
}

function placeThinkMenu() {
  if (!thinkMenuEl || !thinkChipEl) return;
  placePopover(thinkMenuEl, thinkChipEl, { maxWidth: 180, minWidth: 140, align: 'center' });
}

function placeSafetyMenu() {
  if (!safetyMenuEl || !safetyChipEl) return;
  placePopover(safetyMenuEl, safetyChipEl, { maxWidth: 240, minWidth: 156, align: 'center' });
}

function openMenu() {
  if (!modelMenuEl || !modelChipEl) return;
  closeThinkMenu();
  closeSafetyMenu();
  menuLevel = 'providers';
  menuProvider = '';
  // 无激活会话也照发（#4701）：`getModelOptions` 空 sessionId 时服务端仍回全局清单，
  // 旧 `if (sid)` 门禁让「还没有激活会话」直接变成菜单空白。
  const sid = state.activeSessionId || '';
  catalogRequestSid = sid;
  sendWs({ type: 'getModelOptions', sessionId: sid });
  renderMenu();
  modelMenuEl.hidden = false;
  modelChipEl.setAttribute('aria-expanded', 'true');
  placeMenu();
}

export function closeModelMenu() {
  if (!modelMenuEl || !modelChipEl) return;
  if (modelMenuEl.hidden) return;
  modelMenuEl.hidden = true;
  modelChipEl.setAttribute('aria-expanded', 'false');
}

function toggleMenu() {
  if (!modelMenuEl) return;
  if (modelMenuEl.hidden) openMenu();
  else closeModelMenu();
}

function openThinkMenu() {
  if (!thinkMenuEl || !thinkChipEl) return;
  closeModelMenu();
  closeSafetyMenu();
  renderThinkMenu();
  thinkMenuEl.hidden = false;
  thinkChipEl.setAttribute('aria-expanded', 'true');
  placeThinkMenu();
}

export function closeThinkMenu() {
  if (!thinkMenuEl || !thinkChipEl) return;
  if (thinkMenuEl.hidden) return;
  thinkMenuEl.hidden = true;
  thinkChipEl.setAttribute('aria-expanded', 'false');
}

function toggleThinkMenu() {
  if (!thinkMenuEl) return;
  if (thinkMenuEl.hidden) openThinkMenu();
  else closeThinkMenu();
}

function openSafetyMenu() {
  if (!safetyMenuEl || !safetyChipEl) return;
  closeModelMenu();
  closeThinkMenu();
  renderSafetyMenu();
  safetyMenuEl.hidden = false;
  safetyChipEl.setAttribute('aria-expanded', 'true');
  placeSafetyMenu();
}

export function closeSafetyMenu() {
  if (!safetyMenuEl || !safetyChipEl) return;
  if (safetyMenuEl.hidden) return;
  safetyMenuEl.hidden = true;
  safetyChipEl.setAttribute('aria-expanded', 'false');
}

function toggleSafetyMenu() {
  if (!safetyMenuEl) return;
  if (safetyMenuEl.hidden) openSafetyMenu();
  else closeSafetyMenu();
}

function commitSafety(mode) {
  closeSafetyMenu();
  const sid = state.activeSessionId || '';
  if (!sid) return;
  const next = SAFETY_MODES.includes(mode) ? mode : null;
  sendWs({ type: 'setSessionSafetyMode', sessionId: sid, safetyMode: next });
}

/**
 * 选中一项：把选择交给引擎（setSessionModel），显示值等引擎回执帧后再更新 ——
 * 「选中即生效」由服务端确认，不由前端自答。
 * @param {string} ref '' = 跟随配置
 */
function chooseModel(ref) {
  closeModelMenu();
  const sid = state.activeSessionId || '';
  if (!sid) return;
  sendWs({ type: 'setSessionModel', sessionId: sid, modelRef: ref || null });
}

/**
 * 写会话思考强度（setSessionThinking 会话层——旧注释「全局层」是 stale 的，
 * 阶段 2 批订正）。budgetTokens 必须随 effort 一起给：写路在缺席时回落 32000
 * （gateway/SessionStore.updateSessionThinking 的缺省形态），只发 effort 会把
 * 预算悄悄打回 32000。档位→预算表与设置页同表。
 * 「关」的禁用面在菜单行（口径 A：不可关模型的 off 行 disabled）——本函数只收
 * 可提交的档位。
 * 显示值等引擎 sessionThinkingSet 回执后再更新（「选中即生效」由服务端确认）。
 * @param {string} effort wire 名（EFFORT_OPTIONS 之一）
 */
function commitThink(effort) {
  closeThinkMenu();
  const sid = state.activeSessionId || '';
  if (!effort || !sid) return;
  if (effort === 'off') {
    sendWs({ type: 'setSessionThinking', sessionId: sid, thinking: { enabled: false, budgetTokens: 32000 } });
    return;
  }
  const budgetTokens = EFFORT_BUDGETS[effort] ?? 32000;
  sendWs({ type: 'setSessionThinking', sessionId: sid, thinking: { enabled: true, effort, budgetTokens } });
}

// ── 装配 ────────────────────────────────────────────────────────────────
function buildChips(bar) {
  chipsEl = document.createElement('div');
  chipsEl.className = 'composer-chips';
  chipsEl.id = CHIPS_ID;

  statusChipEl = document.createElement('div');
  statusChipEl.className = 'mchain-chip composer-status ' + bubbleStateClass(STATUS_IDLE);
  statusChipEl.id = STATUS_CHIP_ID;
  statusChipEl.dataset.state = STATUS_IDLE;
  statusChipEl.dataset.bubbleState = bubbleStateClass(STATUS_IDLE);
  statusChipEl.setAttribute('role', 'status');
  statusChipEl.setAttribute('aria-live', 'polite');
  const dot = document.createElement('span');
  dot.className = 'composer-status-dot';
  dot.setAttribute('aria-hidden', 'true');
  statusChipEl.appendChild(dot);
  statusTextEl = document.createElement('span');
  statusTextEl.className = 'composer-status-text';
  statusTextEl.id = STATUS_TEXT_ID;
  statusTextEl.textContent = statusWord(STATUS_IDLE, 0);
  statusChipEl.appendChild(statusTextEl);

  safetyChipEl = document.createElement('button');
  safetyChipEl.type = 'button';
  safetyChipEl.className = 'mchain-chip composer-model composer-safety';
  safetyChipEl.id = SAFETY_CHIP_ID;
  safetyChipEl.setAttribute('aria-haspopup', 'listbox');
  safetyChipEl.setAttribute('aria-expanded', 'false');
  safetyChipEl.setAttribute('aria-controls', SAFETY_MENU_ID);
  safetyChipEl.setAttribute('aria-label', t('composer.safety.title'));
  safetyChipEl.appendChild(createShieldSvg());
  const safetyLabelEl = document.createElement('span');
  safetyLabelEl.className = 'composer-safety-label';
  safetyLabelEl.textContent = safetySnapshot().label;
  safetyChipEl.appendChild(safetyLabelEl);

  thinkChipEl = document.createElement('button');
  thinkChipEl.type = 'button';
  thinkChipEl.className = 'mchain-chip composer-model composer-think';
  thinkChipEl.id = THINK_CHIP_ID;
  thinkChipEl.setAttribute('aria-haspopup', 'listbox');
  thinkChipEl.setAttribute('aria-expanded', 'false');
  thinkChipEl.setAttribute('aria-controls', THINK_MENU_ID);
  thinkChipEl.setAttribute('aria-label', t('composer.think.title'));
  thinkChipEl.textContent = t('composer.think.chip', { label: t('composer.think.level.medium') });

  modelChipEl = document.createElement('button');
  modelChipEl.type = 'button';
  modelChipEl.className = 'mchain-chip composer-model';
  modelChipEl.id = MODEL_CHIP_ID;
  modelChipEl.setAttribute('aria-haspopup', 'listbox');
  modelChipEl.setAttribute('aria-expanded', 'false');
  modelChipEl.setAttribute('aria-controls', MODEL_MENU_ID);
  modelChipTextEl = document.createElement('span');
  modelChipTextEl.className = 'composer-model-chip-text';
  modelChipTextEl.textContent = modelSnapshot().text;
  modelChipEl.appendChild(modelChipTextEl);

  chipsEl.appendChild(statusChipEl);
  chipsEl.appendChild(safetyChipEl);
  chipsEl.appendChild(thinkChipEl);
  chipsEl.appendChild(modelChipEl);
  bar.appendChild(chipsEl);
  bar.classList.add('composer-has-chips');

  safetyMenuEl = document.createElement('div');
  safetyMenuEl.className = 'composer-model-menu composer-safety-menu';
  safetyMenuEl.id = SAFETY_MENU_ID;
  safetyMenuEl.setAttribute('role', 'listbox');
  safetyMenuEl.setAttribute('aria-label', t('composer.safety.title'));
  safetyMenuEl.hidden = true;
  document.body.appendChild(safetyMenuEl);

  thinkMenuEl = document.createElement('div');
  thinkMenuEl.className = 'composer-model-menu';
  thinkMenuEl.id = THINK_MENU_ID;
  thinkMenuEl.setAttribute('role', 'listbox');
  thinkMenuEl.setAttribute('aria-label', t('composer.think.title'));
  thinkMenuEl.hidden = true;
  document.body.appendChild(thinkMenuEl);

  modelMenuEl = document.createElement('div');
  modelMenuEl.className = 'composer-model-menu';
  modelMenuEl.id = MODEL_MENU_ID;
  modelMenuEl.setAttribute('role', 'listbox');
  modelMenuEl.hidden = true;
  document.body.appendChild(modelMenuEl);

  safetyChipEl.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    toggleSafetyMenu();
  });
  safetyMenuEl.addEventListener('click', ev => {
    const row = ev.target instanceof Element ? /** @type {HTMLButtonElement|null} */ (ev.target.closest('button')) : null;
    if (!row || row.disabled) return;
    commitSafety(row.dataset.mode || '');
  });

  thinkChipEl.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    toggleThinkMenu();
  });
  thinkMenuEl.addEventListener('click', ev => {
    const row = ev.target instanceof Element ? /** @type {HTMLButtonElement|null} */ (ev.target.closest('button')) : null;
    if (!row || row.disabled) return;
    const effort = row.dataset.effort || row.dataset.ref || '';
    commitThink(effort);
  });

  modelChipEl.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    toggleMenu();
  });
  modelMenuEl.addEventListener('click', ev => {
    // 菜单行恒为 <button>（menuRow 构建器），按 HTMLButtonElement 收窄才拿得到 .disabled
    const row = ev.target instanceof Element ? /** @type {HTMLButtonElement|null} */ (ev.target.closest('button')) : null;
    if (!row) return;
    if (row.dataset.action === 'back') {
      menuLevel = 'providers';
      menuProvider = '';
      if (renderMenu()) placeMenu();
      return;
    }
    if (row.disabled) return;
    const ref = row.dataset.ref || '';
    if (menuLevel === 'providers' && ref !== '') {
      menuProvider = ref;
      menuLevel = 'models';
      if (renderMenu()) placeMenu();
      return;
    }
    chooseModel(ref);
  });
  document.addEventListener('pointerdown', ev => {
    const node = ev.target instanceof Node ? ev.target : null;
    if (!node) return;
    const inModel = (modelMenuEl && modelMenuEl.contains(node)) || (modelChipEl && modelChipEl.contains(node));
    const inThink = (thinkMenuEl && thinkMenuEl.contains(node)) || (thinkChipEl && thinkChipEl.contains(node));
    const inSafety = (safetyMenuEl && safetyMenuEl.contains(node)) || (safetyChipEl && safetyChipEl.contains(node));
    if (!inModel) closeModelMenu();
    if (!inThink) closeThinkMenu();
    if (!inSafety) closeSafetyMenu();
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      closeModelMenu();
      closeThinkMenu();
      closeSafetyMenu();
    }
  });
  window.addEventListener('resize', () => {
    closeModelMenu();
    closeThinkMenu();
    closeSafetyMenu();
  });
}

function refreshAll() {
  const sid = state.activeSessionId || '';
  // 清单是全局面（#4701）：切会话只补发一次请求，**绝不清空 catalog**——
  // 旧实现在这里 `catalog = []` 后立刻 renderMenu，回帧未到就把菜单画成
  // 「未配置模型」，同帧竞态还会把已到手的清单丢掉。
  if (sid !== catalogRequestSid) {
    catalogRequestSid = sid;
    sendWs({ type: 'getModelOptions', sessionId: sid });
  }
  renderStatus();
  renderSafety();
  renderModel();
  renderThink();
  // 菜单开着时随镜像同步重画（会话切换后即时反映当前会话的选中态）；
  // 内容签名未变不重建、不重排（#5213）。
  if (modelMenuEl && !modelMenuEl.hidden && renderMenu()) {
    placeMenu();
  }
}

/** WS 事件刷新合并到下一动画帧（同帧多事件只刷一次；菜单重建另有签名门）。 */
function scheduleRefresh() {
  if (refreshQueued) return;
  refreshQueued = true;
  const run = () => { refreshQueued = false; refreshAll(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}

/**
 * 装配输入条胶囊组（幂等）。
 * @returns {void}
 */
export function initComposerCapsules() {
  const bar = document.getElementById('input-bar');
  if (!bar) return;
  if (document.getElementById(CHIPS_ID)) return;
  if (document.getElementById('input')) buildChips(bar);
  // 端点能力表预取（阶段 2 批）：浮层如实标注 + off 禁用的数据源；失败静默。
  void fetchThinkingCaps();

  onMessage('modelOptions', msg => {
    if (!msg) return;
    // 全局清单**无条件**接收（#4701）：与 main.js 同帧写 defaultModelRef / allModelRefs
    // 同口径。旧实现严格卡 `msg.sessionId === activeSessionId`，会话切换/重连竞态下的
    // 回帧被整帧丢弃 ⇒ catalog 永久为空、菜单永久「未配置模型」。
    // 会话级字段（override / effective / bot-default）由 main.js 按 msg.sessionId 落进
    // 各自的镜像表，本模块读 `modelSnapshot(activeSessionId)` 时自然只取本会话的值。
    catalogReceived = true;
    catalog = Array.isArray(msg.models) ? msg.models.filter(m => m && m.ref) : [];
    renderModel();
    renderSafety();
    if (modelMenuEl && !modelMenuEl.hidden && renderMenu()) placeMenu();
  });
  for (const type of ['configData', 'configUpdated', 'sessionList', 'sessionModelSet', 'sessionThinkingSet', 'sessionSafetyModeSet', 'modelChanged', 'usageUpdate', 'done',
    'sessionBusy', 'sessionBusyStates', 'compactStart', 'compactEnd', 'compactComplete', 'compactFailed',
    'askUser', 'askUserClosed', 'askUserAnsweredRemote', 'pendingAsksSnapshot', 'askPermission', 'serverConfig',
    'frozen', 'resumed', 'error', 'errorEscalated',
    'agentStart', 'agentDone', 'activeAgents']) {
    // 延后到同一 WS 帧的 main.js 状态写入之后再读镜像；同帧多事件合并到下一帧（#5213）。
    onMessage(type, () => queueMicrotask(() => scheduleRefresh()));
  }
  window.addEventListener('session-compacting', () => renderStatus());
  window.addEventListener('nf:session-switched', () => refreshAll());
  window.addEventListener('nebflow-session-change', () => refreshAll());
  window.addEventListener('bot-list-changed', () => refreshAll());
  window.addEventListener('nf:pending-asks-changed', () => renderStatus());
  window.addEventListener('nf:session-runtime-updated', () => renderStatus());
  // 输入框状态文字及时批（2026-12-21 作者令「状态一变立刻切文案，不滞后」）：这两条
  // 事件腿让**不经 WS 帧清单**的本地状态迁移也不再等 1s 对账节拍。在册/撤册的写点在
  // composer.js requestTurnInterrupt 与 chat.js clearBusy / main.js clearBusyFor
  // （真相随状态走，本模块只读快照）；这里只负责「一变就切文字」——
  //  · TURN_STOPPING —— 中断已按下，本拍直接 renderStatus（引擎终态帧到达前旧文案
  //    「工作中」不再残留）；
  //  · SESSION_BUSY —— setBusy/clearBusy 的既有广播，两向都立即 renderStatus。
  window.addEventListener(EVENTS.TURN_STOPPING, () => renderStatus());
  window.addEventListener(EVENTS.SESSION_BUSY, () => renderStatus());

  // 对账节拍（只读：同值不写 DOM）。状态/待答镜像/会话切换由多处状态变更驱动，
  // 引擎帧分散在 main.js 各处理器里 —— 这里只把镜像读出来，不另存第二份状态。
  if (pollTimer === null) pollTimer = setInterval(() => { refreshAll(); }, 1000);
  refreshAll();

  // 只读测试钩子（不承载行为）。#5151：把 refresh 同时挂到函数对象上——
  // main.js / chat.js / botMode.js / modelPanel.js 都按 `__composerCapsules?.refresh?.()`
  // 立即刷新胶囊，而本钩子此前是裸函数（`.refresh` 恒 undefined ⇒ 那些调用全是空操作，
  // 升级/全局切换后显示要等 1s 轮询才更新）。保留调用形态 `__composerCapsules()` 兼容旧测试。
  const snapshotHook = () => ({
    status: statusSnapshot(),
    statusText: statusTextEl ? statusTextEl.textContent || '' : '',
    statusBubbleState: statusChipEl ? statusChipEl.dataset.bubbleState || '' : '',
    safety: safetySnapshot(),
    safetyText: safetyChipEl ? safetyChipEl.textContent || '' : '',
    model: modelSnapshot(),
    modelText: modelChipEl ? modelChipEl.textContent || '' : '',
    think: thinkSnapshot(),
    thinkText: thinkChipEl ? thinkChipEl.textContent || '' : '',
    menuLevel,
    catalogCount: catalog.length,
    catalogReceived,
    menuCatalogCount: effectiveCatalog().length,
    catalogEmptyState: catalogEmptyState(),
    refresh: refreshAll,
  });
  /** @type {any} */ (window).__composerCapsules = Object.assign(snapshotHook, { refresh: refreshAll });
}

function fallbackCatalogOptions() {
  const opts = [];
  const providers = (state.parsedConfig && state.parsedConfig.llm && state.parsedConfig.llm.providers) || {};
  for (const [pid, p] of Object.entries(providers)) {
    const models = (p && Array.isArray(p.models)) ? p.models : [];
    for (const m of models) {
      const id = typeof m === 'string' ? m : (m && m.id);
      if (id) opts.push({ ref: `${pid}/${id}`, description: (m && m.description) || '' });
    }
  }
  if (!opts.length && Array.isArray(state.allModelRefs)) {
    for (const ref of state.allModelRefs) {
      if (ref) opts.push({ ref: String(ref), description: '' });
    }
  }
  return opts;
}

/**
 * 为 Ask 会话输入框挂载与 Bot 输入框完全一致的模型与思考强度选择框。
 * @param {HTMLElement} bar Ask 输入容器（.ask-input）
 * @param {() => string} getSessionId 返回当前 Ask 会话 ID
 * @returns {{ refresh: () => void, destroy: () => void }}
 */
export function mountAskComposerChips(bar, getSessionId) {
  const existing = bar.querySelector('.ask-composer-chips');
  if (existing) existing.remove();
  // 能力表兜底预取（阶段 2 批）：主 composer 未装配（无 #input-bar）时 ask 浮层
  // 仍能如实标注；幂等——模块级 Map，重复拉取只是覆盖同形数据。
  if (!thinkingCapsByModel) void fetchThinkingCaps();

  const chips = document.createElement('div');
  chips.className = 'composer-chips ask-composer-chips';

  const safetyChip = document.createElement('button');
  safetyChip.type = 'button';
  safetyChip.className = 'mchain-chip composer-model composer-safety ask-safety-chip';
  safetyChip.setAttribute('aria-haspopup', 'listbox');
  safetyChip.setAttribute('aria-expanded', 'false');
  safetyChip.setAttribute('aria-label', t('composer.safety.title'));
  safetyChip.appendChild(createShieldSvg());
  const askSafetyLabelEl = document.createElement('span');
  askSafetyLabelEl.className = 'composer-safety-label';
  safetyChip.appendChild(askSafetyLabelEl);

  const thinkChip = document.createElement('button');
  thinkChip.type = 'button';
  thinkChip.className = 'mchain-chip composer-model composer-think';
  thinkChip.setAttribute('aria-haspopup', 'listbox');
  thinkChip.setAttribute('aria-expanded', 'false');
  thinkChip.setAttribute('aria-label', t('composer.think.title'));

  const modelChip = document.createElement('button');
  modelChip.type = 'button';
  modelChip.className = 'mchain-chip composer-model';
  modelChip.setAttribute('aria-haspopup', 'listbox');
  modelChip.setAttribute('aria-expanded', 'false');
  const askModelChipText = document.createElement('span');
  askModelChipText.className = 'composer-model-chip-text';
  modelChip.appendChild(askModelChipText);

  chips.append(safetyChip, thinkChip, modelChip);
  bar.appendChild(chips);
  bar.classList.add('composer-has-chips');

  const safetyMenu = document.createElement('div');
  safetyMenu.className = 'composer-model-menu composer-safety-menu';
  safetyMenu.setAttribute('role', 'listbox');
  safetyMenu.setAttribute('aria-label', t('composer.safety.title'));
  safetyMenu.hidden = true;
  document.body.appendChild(safetyMenu);

  const thinkMenu = document.createElement('div');
  thinkMenu.className = 'composer-model-menu';
  thinkMenu.setAttribute('role', 'listbox');
  thinkMenu.setAttribute('aria-label', t('composer.think.title'));
  thinkMenu.hidden = true;
  document.body.appendChild(thinkMenu);

  const modelMenu = document.createElement('div');
  modelMenu.className = 'composer-model-menu';
  modelMenu.setAttribute('role', 'listbox');
  modelMenu.hidden = true;
  document.body.appendChild(modelMenu);

  let askCatalog = [];
  let askCatalogSid = '';
  let askMenuLevel = 'providers';
  let askMenuProvider = '';

  // Ask 会话自己的回帧优先，其余落到与主输入条**同一份**清单（引擎全局 catalog → config 兜底）。
  const currentCatalog = () => (askCatalog.length ? askCatalog : effectiveCatalog());

  const closeMenus = () => {
    if (!modelMenu.hidden) {
      modelMenu.hidden = true;
      modelChip.setAttribute('aria-expanded', 'false');
    }
    if (!thinkMenu.hidden) {
      thinkMenu.hidden = true;
      thinkChip.setAttribute('aria-expanded', 'false');
    }
    if (!safetyMenu.hidden) {
      safetyMenu.hidden = true;
      safetyChip.setAttribute('aria-expanded', 'false');
    }
    askMenuLevel = 'providers';
    askMenuProvider = '';
  };

  const renderAskSafety = () => {
    const sid = getSessionId() || '';
    const snap = safetySnapshot(sid);
    askSafetyLabelEl.textContent = snap.label;
    safetyChip.dataset.mode = snap.mode;
    safetyChip.dataset.safetySource = snap.source;
    safetyChip.title = t('composer.safety.title') + ' · ' + snap.label;
  };

  const renderAskModel = () => {
    const sid = getSessionId() || '';
    const snap = modelSnapshot(sid);
    askModelChipText.textContent = snap.text;
    modelChip.title = snap.ref || snap.text;
    modelChip.setAttribute('aria-label', t('composer.modelChip.label', { model: snap.text }));
  };

  const renderAskThink = () => {
    const sid = getSessionId() || '';
    const snap = thinkSnapshot(sid);
    thinkChip.textContent = t('composer.think.chip', { label: snap.label });
    thinkChip.title = snap.label;
    thinkChip.dataset.effort = snap.effort;
    thinkChip.classList.toggle('off', !snap.enabled);
  };

  const renderAskModelMenu = () => {
    const sid = getSessionId() || '';
    const snap = modelSnapshot(sid);
    const explicit = snap.explicit || '';
    const explicitProvider = providerOf(explicit);
    const list = currentCatalog();
    modelMenu.textContent = '';
    if (askMenuLevel === 'models') {
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'composer-model-back';
      back.dataset.action = 'back';
      back.textContent = t('composer.modelChip.back');
      modelMenu.appendChild(back);
      for (const opt of list) {
        if (!opt || !opt.ref || providerOf(opt.ref) !== askMenuProvider) continue;
        modelMenu.appendChild(menuRow({
          ref: opt.ref,
          text: modelNameOf(opt.ref),
          mark: disabledMarker(opt),
          sub: opt.description || '',
          current: !!(explicit && opt.ref === explicit),
        }));
      }
      return;
    }
    const followRef = inheritedModelRef(sid);
    modelMenu.appendChild(menuRow({
      ref: '',
      text: t('delegate.modelFollowSlot'),
      sub: followRef ? modelNameOf(followRef) : '',
      current: !explicit,
    }));
    const seen = new Set();
    for (const opt of list) {
      if (!opt || !opt.ref) continue;
      const pid = providerOf(opt.ref);
      if (!pid || seen.has(pid)) continue;
      seen.add(pid);
      modelMenu.appendChild(menuRow({ ref: pid, text: pid, current: !!(explicit && pid === explicitProvider), sub: '' }));
    }
    if (!seen.size) appendCatalogEmptyRow(modelMenu);
  };

  const renderAskThinkMenu = () => {
    const sid = getSessionId() || '';
    buildThinkMenuInto(thinkMenu, sid);
  };

  const renderAskSafetyMenu = () => {
    const sid = getSessionId() || '';
    buildSafetyMenuRows(safetyMenu, safetySnapshot(sid));
  };

  const refresh = () => {
    if (!bar.isConnected) return;
    const sid = getSessionId() || '';
    if (sid && sid !== askCatalogSid) {
      askCatalogSid = sid;
      askCatalog = [];
      sendWs({ type: 'getModelOptions', sessionId: sid });
    }
    renderAskSafety();
    renderAskModel();
    renderAskThink();
  };

  safetyChip.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!safetyMenu.hidden) {
      closeMenus();
      return;
    }
    closeMenus();
    renderAskSafetyMenu();
    safetyMenu.hidden = false;
    safetyChip.setAttribute('aria-expanded', 'true');
    placePopover(safetyMenu, safetyChip, { maxWidth: 240, minWidth: 156, align: 'center' });
  });

  safetyMenu.addEventListener('click', ev => {
    const row = ev.target instanceof Element ? /** @type {HTMLButtonElement|null} */ (ev.target.closest('button')) : null;
    if (!row || row.disabled) return;
    const mode = row.dataset.mode || '';
    const sid = getSessionId() || '';
    closeMenus();
    if (!sid) return;
    const next = SAFETY_MODES.includes(mode) ? mode : null;
    // 与主输入条 commitSafety 同一纪律（#5151）：不做乐观本地改状态——显示值等
    // 引擎 sessionSafetyModeSet / sessionList 回执帧再更新（本地抢跑会在请求被拒
    // 或落盘失败时留下「界面显示已切、后端仍旧档」的假象）。
    sendWs({ type: 'setSessionSafetyMode', sessionId: sid, safetyMode: next });
  });

  thinkChip.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!thinkMenu.hidden) {
      closeMenus();
      return;
    }
    closeMenus();
    renderAskThinkMenu();
    thinkMenu.hidden = false;
    thinkChip.setAttribute('aria-expanded', 'true');
    placePopover(thinkMenu, thinkChip, { maxWidth: 200, minWidth: 132, align: 'center' });
  });

  thinkMenu.addEventListener('click', ev => {
    const row = ev.target instanceof Element ? /** @type {HTMLButtonElement|null} */ (ev.target.closest('button')) : null;
    if (!row || row.disabled) return;
    const effort = row.dataset.effort || row.dataset.ref || '';
    const sid = getSessionId() || '';
    closeMenus();
    if (!sid) return;
    const nextThinking = effort === 'off'
      ? { enabled: false, budgetTokens: 32000 }
      : { enabled: true, effort, budgetTokens: EFFORT_BUDGETS[effort] ?? 32000 };
    if (!state.sessionThinkingSelections) state.sessionThinkingSelections = {};
    state.sessionThinkingSelections[sid] = nextThinking;
    renderAskThink();
    sendWs({ type: 'setSessionThinking', sessionId: sid, thinking: nextThinking });
  });

  modelChip.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!modelMenu.hidden) {
      closeMenus();
      return;
    }
    closeMenus();
    const sid = getSessionId() || '';
    if (sid) sendWs({ type: 'getModelOptions', sessionId: sid });
    askMenuLevel = 'providers';
    askMenuProvider = '';
    renderAskModelMenu();
    modelMenu.hidden = false;
    modelChip.setAttribute('aria-expanded', 'true');
    placePopover(modelMenu, modelChip, { maxWidth: 260, minWidth: 180, align: 'right' });
  });

  modelMenu.addEventListener('click', ev => {
    const row = ev.target instanceof Element ? /** @type {HTMLButtonElement|null} */ (ev.target.closest('button')) : null;
    if (!row) return;
    if (row.dataset.action === 'back') {
      askMenuLevel = 'providers';
      askMenuProvider = '';
      renderAskModelMenu();
      placePopover(modelMenu, modelChip, { maxWidth: 260, minWidth: 180, align: 'right' });
      return;
    }
    if (row.disabled) return;
    const ref = row.dataset.ref || '';
    if (askMenuLevel === 'providers' && ref !== '') {
      askMenuProvider = ref;
      askMenuLevel = 'models';
      renderAskModelMenu();
      placePopover(modelMenu, modelChip, { maxWidth: 260, minWidth: 180, align: 'right' });
      return;
    }
    const sid = getSessionId() || '';
    closeMenus();
    if (!sid) return;
    if (!state.sessionModelSelections) state.sessionModelSelections = {};
    if (ref) state.sessionModelSelections[sid] = ref;
    else delete state.sessionModelSelections[sid];
    renderAskModel();
    sendWs({ type: 'setSessionModel', sessionId: sid, modelRef: ref || null });
  });

  const onPointerDown = ev => {
    const node = ev.target instanceof Node ? ev.target : null;
    if (!node) return;
    if (!modelMenu.contains(node) && !modelChip.contains(node) && !thinkMenu.contains(node) && !thinkChip.contains(node) && !safetyMenu.contains(node) && !safetyChip.contains(node)) {
      closeMenus();
    }
  };
  const onKeyDown = ev => {
    if (ev.key === 'Escape') closeMenus();
  };
  const onResize = () => closeMenus();
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onResize);

  onMessage('modelOptions', msg => {
    if (!bar.isConnected) return;
    const sid = getSessionId() || '';
    if (!msg || !sid || msg.sessionId !== sid) return;
    askCatalog = Array.isArray(msg.models) ? msg.models.filter(m => m && m.ref) : [];
    renderAskModel();
    renderAskSafety();
    if (!modelMenu.hidden) {
      renderAskModelMenu();
      placePopover(modelMenu, modelChip, { maxWidth: 260, minWidth: 180, align: 'right' });
    }
  });
  for (const type of ['configData', 'configUpdated', 'sessionModelSet', 'sessionThinkingSet', 'sessionSafetyModeSet', 'askState']) {
    onMessage(type, () => queueMicrotask(() => refresh()));
  }

  refresh();
  return {
    refresh,
    destroy: () => {
      closeMenus();
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      safetyMenu.remove();
      thinkMenu.remove();
      modelMenu.remove();
      chips.remove();
      bar.classList.remove('composer-has-chips');
    },
  };
}
