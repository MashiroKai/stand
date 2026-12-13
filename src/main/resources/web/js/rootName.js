// rootName.js — the ONE display-name read point for the UI (every agent identity
// key → what the user reads).
//
// Mechanism vs display (task book §2 C, hard rule): the root agent's identity
// key is `"Nebula"` (RootAgentIdentity.Name) — every judgement, protocol token,
// flow-map out-edge and internal role key keeps that literal, and it lives in
// exactly ONE frontend constant: `ROOT_AGENT_KEY` below. What the user READS is
// the display name: `agents/<root>/agent.json`'s `displayName`, which onboarding
// writes when the user names the agent.
//
// 🔴 Nebula-retire batch (author order 2026-11-01「Nebula 退役了——界面里不该
// 再有 Nebula 的身影」): the mechanism name is NEVER a display fallback. An
// unnamed root reads the generic appellation (`agent.rootGeneric`, 「主 Agent」/
// "Main agent"), not the retired name. Background agents (delegate / dispatcher /
// kernel / device) keep their OWN identity badges (`agentDisplayName` below).
//
// Leaf module by design: it imports only `state.js` (branding.js / brand.js) and
// `i18n.js` (locales + brand, no state), so any UI module can read a display
// name without risking an import cycle.
import state from './state.js';
import { t } from './i18n.js';
import { appendDeviceQuery, onDeviceSwitch } from './deviceScope.js';

/** The root agent's MECHANISM identity key (protocol / judgement / API path).
 *  🔴 Display code must never render it — call [[rootDisplayName]] or
 *  [[agentDisplayName]] instead. */
export const ROOT_AGENT_KEY = 'Nebula';

/** Generic appellation for an UNNAMED root (never the mechanism name). */
export function rootGenericName() { return t('agent.rootGeneric'); }

/** The root agent's display name — the single authority every UI face reads.
 *  Read chain: in-session onboarding override → the agent.json probe's
 *  authoritative read (rootName boot race: the header can render before
 *  agentList arrives — the file leg keeps the named home's REAL name on that
 *  first paint) → the agentsData row's displayName when that row carries a real
 *  name (the gateway folds the unset case server-side, so a fallback-poisoned
 *  row ships the mechanism name; that value is filtered out here) → the generic
 *  appellation. */
export function rootDisplayName() {
  const override = state.rootDisplayName;
  if (override) return override;
  if (state.rootAgentFileName) return state.rootAgentFileName;
  const a = (state.agentsData || []).find((x) => x.name === ROOT_AGENT_KEY);
  const rowName = a && a.displayName ? String(a.displayName).trim() : '';
  // The poisoned fallback (row displayName == the mechanism key with no
  // persisted displayName) must never reach the screen.
  if (rowName && rowName !== ROOT_AGENT_KEY) return rowName;
  return rootGenericName();
}

/** 🔴 Single exit for ANY agent identity key → what the user reads.
 *  Root key → [[rootDisplayName]] (display name, generic when unnamed).
 *  Any other key → that agent's own `displayName` from the agent list, else the
 *  key itself (background agents keep their own identity: delegate short name /
 *  dispatcher / kernel / node name — the existing badge contract). */
export function agentDisplayName(agentKey) {
  const key = agentKey == null ? '' : String(agentKey);
  if (!key || key === ROOT_AGENT_KEY) return rootDisplayName();
  const a = (state.agentsData || []).find((x) => x.name === key);
  const name = a && (a.displayName || a.name) ? String(a.displayName || a.name).trim() : '';
  return name && name !== ROOT_AGENT_KEY ? name : key;
}

/** True when the user has actually NAMED the root agent — either the in-session
 *  onboarding rename override (`state.rootDisplayName`, written by
 *  onboarding.js renameEverywhere) or a persisted `displayName` in the root
 *  agent's `agent.json` (read asynchronously by `initRootNameProbe`). Blank/
 *  whitespace-only values count as unnamed, and a literal `"Nebula"` displayName
 *  counts as NAMED (the judgement reads the KEY, never the value — that is the
 *  whole point of this helper).
 *
 *  Consumers (unnamed-state batch 2026-10-06, author brief §3): N1 header title,
 *  N2 onboarding bubble source labels, N4 AskUser source badge, N5 pending-ask
 *  rows. These faces render NO name at all while unnamed — the mechanism name
 *  `"Nebula"` is a key, never a display fallback for them. 🔴 Never judge the
 *  named state via `rootDisplayName() !== 'Nebula'`: a user-chosen literal
 *  `"Nebula"` would misread as unnamed, and display-vs-judgement is exactly the
 *  line this file's header draws. */
export function isRootNamed() {
  if ((state.rootDisplayName || '').trim()) return true;
  // 🔴 The old second leg — a `displayName` on the agentsData root row — is
  // RETIRED (askuser-bubblename batch 2026-10-06, author B-1 必达): the agentList
  // payload is fallback-poisoned. The gateway folds the unset case server-side
  // (`a.displayName.getOrElse(a.name)` → WsSessionChatHandlers.handleListAgents),
  // so a fresh, never-named home ships `displayName: "Nebula"` and this leg read
  // TRUE on every real boot — N1/N2/N4/N5 all showed their labels (the author's
  // screenshot-2 NEBULA residue). The row carries zero bits the agent.json probe
  // doesn't, so the persisted-name verdict now comes from the probe alone.
  return state.rootAgentFileNamed === true;
}

/** 根 Agent 会话判据（2026-12-13 修复批 Bug 2）：该会话的 agent 就是根（机制键
 *  [[ROOT_AGENT_KEY]]）。只读会话清单里的既成事实（`state.sessions[].agentName`），
 *  不猜、不按名字推断。用途 = `<report>` 纪律面的会话级兜底：纪律是 root-only 的
 *  产品规则，而逐条消息的服务端身份戳落盘时并不携带（见 outputTag.isReportDisciplineFace）。 */
export function isRootAgentSession(sessionId) {
  const sid = sessionId || state.activeSessionId;
  if (!sid) return false;
  const list = Array.isArray(state.sessions) ? state.sessions : [];
  const meta = list.find(s => s && s.id === sid);
  return !!(meta && String(meta.agentName || '') === ROOT_AGENT_KEY);
}

/** temp 壳会话判据（真机形态批 2026-12-14，验收退回单 #4754）：会话清单行明示
 *  `sessionKind === 'temp'`。真机 temp 清单行只有这个身份事实——`agentName` 不在
 *  （实读 `sessions/_index.json`：temp 行 127 条，带 agentName 的 0 条），落盘行戳
 *  恒 false（`AgentActor.stampSourceIdentity` 仍排除 temp）。temp 显示面同口径的
 *  认会话路 = 本函数（消费点：`outputTag.isReportDisciplineFace` 的 `tempSession`
 *  分量，四条腿同走）。
 *
 *  🔴 只读**清单行**，不走 [[sessionKindOf]] 的 DOM-first 读：重放腿（弹窗重放 /
 *  会话切换 / 重连重放）的目标会话 ≠ 主窗活动会话，`#main[data-session-kind]`
 *  属于主窗**当前**壳，读它会把主窗的壳误配给任意 sid（主窗=temp 时弹窗里的
 *  非 temp 会话会被误判成 temp，反向亦然）。清单行是会话创建 API 明示写入的
 *  身份事实（`POST /api/sessions` 带 `sessionKind: 'temp'`，服务端 `SessionMeta`
 *  持久化并在清单帧原样下发），跨视图、跨会话恒成立。纯读取、绝不抛。 */
export function isTempSessionRow(sessionId) {
  const sid = sessionId || state.activeSessionId;
  if (!sid) return false;
  const list = Array.isArray(state.sessions) ? state.sessions : [];
  const meta = list.find(s => s && s.id === sid);
  return !!(meta && meta.sessionKind === 'temp');
}

/** 会话**壳类型**读取单点（`bot` / `temp` / 空串）——「这是什么壳」的判据，
 *  与 [[isRootAgentSession]]（「说话人是不是根本体」）**正交**：
 *
 *  · DOM 优先（`#main[data-session-kind]`，botMode.js 的 `syncMainSessionChrome` 写入
 *    = 会话壳的唯一写点），缺席退回会话清单的 `sessionKind`；两者都缺席 = 普通会话。
 *  · 🔴 2026-12-13 二批：壳类型**不得**被当成身份判据。根会话在 bot 模式安装里就是
 *    `bot-default` 的会话（`bots/bots.json` 的 `bot-default.sessionId`）⇒ 壳 = `bot`
 *    而说话人仍是根 Agent。此前各面用 `kind === 'bot'` 直接否掉 report 纪律面，
 *    结果根回复的 `<report>` 摘除面整条失效。
 *  · 纯读取、绝不抛；`mainEl` 只给「非主窗」（弹窗/分页面）显式传入，主窗可由
 *    `#main` 兜底。 */
export function sessionKindOf(sessionId, mainEl) {
  const el = mainEl || (typeof document !== 'undefined' ? document.getElementById('main') : null);
  const domKind = el && el.dataset ? String(el.dataset.sessionKind || '') : '';
  if (domKind) return domKind;
  const sid = sessionId || state.activeSessionId;
  if (!sid) return '';
  const list = Array.isArray(state.sessions) ? state.sessions : [];
  const meta = list.find(s => s && s.id === sid);
  return meta && meta.sessionKind ? String(meta.sessionKind) : '';
}

/** Authoritative persisted-name probe (askuser-bubblename batch, author
 *  2026-10-06 19:43 令 B-1): reads the ONE artifact the server's own display
 *  read point reads — `agents/Nebula/agent.json`'s `displayName` KEY
 *  (BuiltinAgents.displayNameForRoot), served by the gateway's static
 *  `/agents/<name>/...` route. 404 (no file = never named) and a blank/missing
 *  key both resolve UNNAMED; a non-blank key resolves NAMED. The key's PRESENCE
 *  is judged, never its value — a user-chosen literal `"Nebula"` stays NAMED
 *  (the exact trap this file's header bans).
 *
 *  Fire-and-forget at boot (main.js, beside `connect()`); `nebflow-root-name-
 *  change` re-renders the faces when the verdict lands (sidebar.js owns the
 *  listener — the header corrects itself within one local round-trip). Fail
 *  direction is UNNAMED (network/parse error ⇒ false): the pre-naming discipline
 *  (zero NEBULA before the user names the agent, B-1 必达) outranks a transient
 *  miss. Idempotent — one fetch per page load, verdict on
 *  `state.rootAgentFileNamed` (null = unsettled). */
let probePromise = null;
export function initRootNameProbe() {
  if (probePromise) return probePromise;
  probePromise = fetch(appendDeviceQuery(`agents/${ROOT_AGENT_KEY}/agent.json`), { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const dn = (j && typeof j === 'object') ? j.displayName : null;
      const named = Boolean(typeof dn === 'string' && dn.trim());
      state.rootAgentFileNamed = named;
      // The name itself feeds the DISPLAY chain (rootDisplayName boot-race leg —
      // see its doc): the file is what the server's own displayNameForRoot reads.
      state.rootAgentFileName = named ? String(dn).trim() : null;
    })
    .catch(() => { state.rootAgentFileNamed = false; state.rootAgentFileName = null; })
    .then(() => {
      window.dispatchEvent(new CustomEvent('nebflow-root-name-change'));
    });
  return probePromise;
}

/** Re-arm and re-run the probe (identity-sync 批 2026-10-23): the boot probe is
 *  once-per-page-load, so a name changed on ANOTHER machine (converged into this
 *  engine's agent.json by the identity-sync channel) never reached an open panel.
 *  Fired on WS reconnect and on the engine's `agentIdentityChanged` broadcast —
 *  the settling dispatch of `nebflow-root-name-change` repaints every consumer. */
export function reprobeRootName() {
  probePromise = null;
  return initRootNameProbe();
}

onDeviceSwitch(() => {
  reprobeRootName();
});

/** i18n param bag for strings carrying the agent's name (`{agent}` placeholder). */
export function rootNameParams() {
  return { agent: rootDisplayName() };
}
