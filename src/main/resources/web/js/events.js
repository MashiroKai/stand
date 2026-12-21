// ── events.js — 事件名单点（ask-paradigm-a 批 2026-11-03）──────────────────
// 为什么有这个文件：事件名以前直接内联在 CustomEvent 构造的实参里（存量 113 处 /
// 44 文件，见 scripts/component-contract.mjs R3 基线）。后果：拼错不报错（静默不达）、
// 改名靠全仓搜索、跨面调用靠口头约定。**存量走基线（只降不升），新增一律走本文件**：
//   · 发事件：emit(target, EVENTS.X, detail)      —— 事件名不写字面量
//   · 收事件：target.addEventListener(EVENTS.X, fn)
// 门禁：scripts/check-component-contract.mjs R3 —— 新文件的 CustomEvent 构造若以
// 字符串字面量作事件名即红；实参不含字符串字面量的形态（如 EVENTS.X）永不计入。
// 纪律：**值 = 线上真实事件名，逐字照抄既有树，不许改名**（改名 = 收发两端同时断）。

/**
 * 事件名注册表：键 = 常量名，值 = 既有事件名字符串（逐字核准自当日树）。
 * 冻结：运行期不许改表（新增事件写在这里，别在调用点拼名字）。
 * @type {Readonly<Record<string, string>>}
 */
export const EVENTS = Object.freeze({
  // workspace 面：工作区条目打开（树/搜索/最近三腿共用一个事件）
  WORKSPACE_OPEN_ITEM: 'workspace-open-item',
  BROWSER_TAKEOVER_FINISHED: 'browser-takeover-finished',
  // 资源管理器面：发 readFile 前把「该路径已固定 / 这次是后台重读」投给 explorer.js
  // 的 pendingPinned / pendingRefresh（canvas.js 多条重读腿共用此通道；
  // explorer.js 的监听端按既有树逐字听 'explorer-preload-pinned'）。
  EXPLORER_PRELOAD_PINNED: 'explorer-preload-pinned',
  EDITOR_DIRTY_CHANGE: 'editor-dirty-change',
  // flowMap 社交面：分组/好友缓存变更后重绘两条腿
  FM_GROUPS_CHANGED: 'fm-groups-changed',
  FM_FRIENDS_CHANGED: 'fm-friends-changed',
  FM_FRIEND_REMOVED: 'fm-friend-removed',
  FM_GROUP_LEFT: 'fm-group-left',
  BOT_DELETED: 'bot-deleted',
  // 会话面：某会话需要/撤销「求关注」标记
  SESSION_ATTENTION: 'session-attention',
  SESSION_CHANGE: 'nebflow-session-change',
  // The Agent conversation is asked for: an Agent session was selected (also the current one) or the active session
  // changed. A friend, group or device conversation shown in the main area gives way to it.
  AGENT_VIEW_REQUESTED: 'nebflow-agent-view-requested',
  // i18n 面：语言切换（content-i18n 重渲染腿）
  LOCALE_CHANGED: 'locale-changed',
  MODEL_RULES_SAVED: 'model-rules-saved',
  // Delegate mirror refresh and archive notifications.
  DELEGATE_CHAIN_MIRROR_UPDATED: 'delegate-chain-mirror-updated',
  DELEGATE_ARCHIVED: 'delegate-archived',
  // popArtifacts media stack: page-flip announce (front card changed) and
  // expand/collapse state (msgQuote.js listens on the artifact row).
  NF_QUOTE_FRONT: 'nf-quote-front',
  NF_POP_EXPANDED: 'nf-pop-expanded',
  NF_INJECTION_APPENDED: 'nf-injection-appended',
  NF_WORKLINE_CREATED: 'nf-workline-created',
  // 折叠态：本名在当日树里是**存储键**字面量（branding.js LEGACY_IRREGULAR
  // .task_collapsed），登记它是为了让折叠态通道只有一处拼写来源 —— 将来若升级成
  // 事件，收发两端不必再改名字。
  NEBFLOW_TASK_COLLAPSED: 'nebflow-task-collapsed',
  BOT_LIST_CHANGED: 'bot-list-changed',
  BOT_FEATURE_ENABLED: 'bot-feature-enabled',
  BOT_FEATURE_DISABLED: 'bot-feature-disabled',
  BOT_RETURN_MAIN: 'bot-return-main',
  BOT_TEMP_SESSION_CREATED: 'bot-temp-session-created',
  BOT_ARCHIVE_VIEW_OPEN: 'bot-archive-view-open',
  BOT_SESSION_ARCHIVE_CHANGED: 'bot-session-archive-changed',
  USER_MESSAGE_SENT: 'nf:user-message-sent',
  NEBFLOW_ROOT_NAME_CHANGE: 'nebflow-root-name-change',
  NF_DEVICE_TIER_CHANGED: 'nf:device-tier-changed',
  BOT_CACHE_UPDATED: 'bot-cache-updated',
  BOT_UNREAD_CHANGED: 'bot-unread-changed',
  FM_REMARK_CHANGED: 'fm-remark-changed',
  VOICEPLAYER_START: 'voiceplayer:start',
  VOICEPLAYER_END: 'voiceplayer:end',
  SESSION_BUSY: 'session-busy',
  // 输入框状态文字及时批（2026-12-21 作者令「不同状态对应的文字切换的不够及时」）：
  // 中断已按下（requestTurnInterrupt 唯一帧出口）⇒ 状态胶囊立即进「停止中」中间态，
  // 终态帧（clearBusy 家族）到场即撤。发/收两端都走本键，禁字面量。
  TURN_STOPPING: 'nf:turn-stopping',
  // 排队条行重渲（chatQueue.renderQueueBar 单一收口）⇒ 状态胶囊立即复算「排队中」
  // 中间态（入队/派发移除/撤回/移除/立即发送全部经此收口，无需各腿自行发事件）。
  QUEUE_CHANGED: 'nf:queue-changed',
  AI_REPLY: 'aireply',
  CANVAS_TAB_CLOSED: 'canvas-tab-closed',
  NF_CANVAS_OPEN_INTENT: 'nf:canvas-open-intent',
  CANVAS_TAB_ACTIVATED: 'canvas-tab-activated',
  CANVAS_TAB_SWITCHED: 'canvas-tab-switched',
  NF_JUMP_ANCHOR: 'nf-jump-anchor',
  CANVAS_TAB_META_UPDATED: 'canvas-tab-meta-updated',
  CANVAS_INDEPENDENT_CHANGED: 'canvas-independent-changed',
  CANVAS_TAB_RESTORE: 'canvas-tab-restore',
  // 2026-12-12 component-contract 收口：存量字面量事件名单点化（两侧命名并存：
  // HEAD 批以 NF_/NEBFLOW_/STAND_ 前缀对齐事件名空间，feat/base 批用短名 ——
  // 值逐字相同，两套键都保留，收发两端各自引用各自的键）
  COMPOSER_TEXT_SET: 'composer-text-set',
  FM_ATTACHMENT_FAILED: 'fm-attachment-failed',
  FM_CONV_PINNED_CHANGED: 'fm-conv-pinned-changed',
  FM_REFS_SENT: 'fm-refs-sent',
  NEBFLOW_AGENT_IDENTITY_CHANGED: 'nebflow-agent-identity-changed',
  NF_DEVICE_SWITCHED: 'nf-device-switched',
  NF_FILE_EXTERNAL_CHANGE: 'nf-file-external-change',
  NF_HISTORY_ANCHOR_RESULT: 'nf-history-anchor-result',
  NF_HTML_IFRAME_READY: 'nf-html-iframe-ready',
  NF_MD_RENDERED: 'nf-md-rendered',
  NF_PDF_TEXTLAYER_RENDERED: 'nf-pdf-textlayer-rendered',
  NF_BACK_STACK_CHANGE: 'nf:back-stack-change',
  NF_BG_AGENTS_UPDATED: 'nf:bg-agents-updated',
  NF_BG_TASKS_UPDATED: 'nf:bg-tasks-updated',
  NF_CONFIG_UPDATED: 'nf:config-updated',
  NF_FREEZE_CHANGED: 'nf:freeze-changed',
  NF_MOBILE_DRAWER_EXPANDED: 'nf:mobile-drawer-expanded',
  NF_OPEN_SETTINGS_MODELS: 'nf:open-settings-models',
  NF_PENDING_ASKS_CHANGED: 'nf:pending-asks-changed',
  NF_SESSION_RUNTIME_UPDATED: 'nf:session-runtime-updated',
  NF_SESSION_SWITCHED: 'nf:session-switched',
  NF_SIDE_PANEL_CHANGED: 'nf:side-panel-changed',
  PROFILE_FACE_CHANGE: 'profile-face-change',
  SESSION_COMPACTING: 'session-compacting',
  SESSION_UNREAD: 'session-unread',
  STAND_OPEN_LIVE_SESSIONS: 'stand:open-live-sessions',
  // 第15波组件契约迁移（feat/base）：以下事件名逐字照抄既有树（值不变）
  MOBILE_DRAWER_EXPANDED: 'nf:mobile-drawer-expanded',
  SIDE_PANEL_CHANGED: 'nf:side-panel-changed',
  BOUND_DOC_HISTORY: 'nf:bound-doc-history',
  PENDING_ASKS_CHANGED: 'nf:pending-asks-changed',
  OPEN_SETTINGS_MODELS: 'nf:open-settings-models',
  BOUND_SESSION_ANCHOR_UPDATED: 'bound-session-anchor-updated',
  BACK_STACK_CHANGE: 'nf:back-stack-change',
  LOCAL_STORE_HYDRATED: 'nf-local-store-hydrated',
  BG_AGENTS_UPDATED: 'nf:bg-agents-updated',
  FREEZE_CHANGED: 'nf:freeze-changed',
  FILE_EXTERNAL_CHANGE: 'nf-file-external-change',
  // 媒体查看器「定位到消息」P6：getArchivedMessageWindow 的归档窗口应答帧。
  NF_ARCHIVE_WINDOW_RESULT: 'nf-archive-window-result',
  AGENT_IDENTITY_CHANGED: 'nebflow-agent-identity-changed',
  CONFIG_UPDATED: 'nf:config-updated',
  BG_TASKS_UPDATED: 'nf:bg-tasks-updated',
  OPEN_LIVE_SESSIONS: 'stand:open-live-sessions',
  HTML_IFRAME_READY: 'nf-html-iframe-ready',
  MD_RENDERED: 'nf-md-rendered',
  PDF_TEXTLAYER_RENDERED: 'nf-pdf-textlayer-rendered',
  NF_LIVE_VIEW_STATE: 'nf:live-view-state',
  // 悬浮层几何变更（#5454 多选悬浮钮族与「回到底部」胶囊共用底部悬浮层算式：
  // 多选态钮组出现/退出时让胶囊让位；20261220c 列车 R3 单源化——原字面量在
  // messageSelect.js 派发端，main.js:5917 / scrollPill.js:281 监听端）
  BOTTOM_FLOAT_CHANGED: 'nf:bottom-float-changed',
});

/** 常量名 → 事件名的查表别名（供 emit 解析；类型收窄到可索引形态）。 */
/** @type {Record<string, string>} */
const BY_NAME = EVENTS;

/**
 * 发事件：name 传 EVENTS 的键（常量名）则解析成真实事件名，传真实事件名则原样透传。
 * 事件一律 bubbles:true（既有 113 处全是冒泡语义，本表保持一致）。
 * @param {EventTarget} target 派发目标（window / document / 某元素）
 * @param {string} name EVENTS 的键，或已是事件名
 * @param {any} [detail]
 * @returns {boolean} dispatchEvent 的返回值（未被 preventDefault 时 = true）
 */
export function emit(target, name, detail) {
  return target.dispatchEvent(new CustomEvent(BY_NAME[name] ?? name, { detail, bubbles: true }));
}
