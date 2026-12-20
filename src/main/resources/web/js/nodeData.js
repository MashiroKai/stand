// nodeData.js — Project 数据与契约常量的单一来源（通用项目 API）。
//
// 契约：project-node-contract 设计件（内部留档）（Backend #28 0b）。
// 所有 REST 端点路径集中在本文件，前端据此对接后端。
//
//   GET /api/projects → {projects:[{name,workspace,agentFile,description,createdAt}]}
//   GET /api/projects/<name>/agent.md → {content}（项目不存在/无 AGENTS.md → 404；旧 .nebflow/Agent.md 兼容回落）
//   PUT /api/projects/<name>/agent.md → body {content} → {saved:true}（写回工作区根 AGENTS.md）

import { authHeaders } from './flowHelpers.js';
import { noteAuthRejected } from './sessionGate.js';

// ── 契约常量（与 Backend #28 0b 对齐）──────────────────────
export const API = {
  // 项目列表（契约 §1）：GET /api/projects → {projects:[...]}
  projects: '/api/projects',
  // Git 可视化只读数据面（gitviz-mvp 批 2026-11-19；设计稿 §七 数据来源表
  // 「端点声明 = nodeData.js API 对象」/「后端挂载点 = ProjectsRoutes.scala:25」）。
  // GET → {state:'ok', root, head, lanes, refs[], commits[], edges[], heatmap, digest}；
  // 只读路由，零写面（后端只用 git log / for-each-ref / rev-list / merge-base）。
  // 未挂载 / 不是 git 工作树 → state:'not-a-repo'（前端在视图内给错误态，不 404）。
  gitGraph: (name, opts) => {
    const q = new URLSearchParams();
    if (opts && Number.isFinite(opts.limit)) q.set('limit', String(opts.limit));
    if (opts && Number.isFinite(opts.lanes)) q.set('lanes', String(opts.lanes));
    if (opts && Number.isFinite(opts.heatDays)) q.set('heatDays', String(opts.heatDays));
    const s = q.toString();
    return `/api/projects/${encodeURIComponent(name)}/git-graph${s ? `?${s}` : ''}`;
  },
  // 变更申请与验收队列（P4 双面板真实数据面）
  projectChanges: (name, target) => {
    const base = `/api/projects/${encodeURIComponent(name)}/changes`;
    return target ? `${base}?target=${encodeURIComponent(target)}` : base;
  },
  projectChangeAction: (name, changeId, action) =>
    `/api/projects/${encodeURIComponent(name)}/changes/${encodeURIComponent(changeId)}/${action}`,
  // 交付配置面板（#4801 批 2026-12-14）：GET → {config:{version,mode,developmentLine,
  //   integrationLine,protectedTargets,gateTier,acceptCheck,mergeOnComplete},
  //   numbers:{branches,worktrees,readAt}}（Git 实读数字快照）；
  // PUT body {expectedVersion, mode?, developmentLine?, integrationLine?, acceptCheck?}
  //   → 200 {saved:true,config}（版本+1 落盘）/ 400 {error} 缺 expectedVersion /
  //   409 {error:人话}（CAS 过期或 A→B 校验拒绝——目标线/基线/门禁齐备才放行）
  deliveryConfig: (name) => `/api/projects/${encodeURIComponent(name)}/delivery-config`,
  // 项目 AGENTS.md（契约 §1）：GET 读 → {content} / PUT 存 → body {content} → {saved:true}；
  // URL 不变，磁盘读写工作区根 AGENTS.md（旧 .nebflow/Agent.md 由后端回落兼容）
  agentFile: (name) => `/api/projects/${encodeURIComponent(name)}/agent.md`,
  // 项目描述写穿（台账 #920 2026-10-27，#917 工具面的面板侧补全）：
  // POST /api/projects/<name>/description，body {description}（空串 = 清空）
  //   · 成功 200 → {saved:true}（幂等同值腿另带 unchanged:true，零写入不发帧）
  //   · 404 → {error}（项目不存在 / 名字非法）；成功腿广播 projectDescriptionUpdated 帧
  projectDescription: (name) => `/api/projects/${encodeURIComponent(name)}/description`,
  // 项目硬卸载（unmount-console 面板批 2026-11-02，与 Project 工具 action="unmount"
  // 同一条引擎通路）：POST /api/projects/<name>/unmount（零 body）
  //   · 成功 200 → {project,chainsCancelled,nodesCancelled,sessionsCancelled,
  //     delegatesCancelled,unmountedAt,alreadyUnmounted}；成功腿广播 projectUnmounted 帧
  //   · 404 → {error}（不存在/未挂载/排空超时中止——挂载面零触碰，重试安全）
  projectUnmount: (name) => `/api/projects/${encodeURIComponent(name)}/unmount`,
  // 卸载态项目恢复挂载（同批，与 Project 工具 action="remount" 同一通路）：
  // POST /api/projects/<name>/remount（零 body）
  //   · 成功 200 → {project,remountedAt,alreadyMounted}；成功腿广播 projectRemounted 帧
  //   · 404 → {error}（不存在/已归档/挂载失败——卸载态保持，重试安全）
  projectRemount: (name) => `/api/projects/${encodeURIComponent(name)}/remount`,
  // 在飞工作计数（同批）：GET /api/projects/<name>/inflight →
  // {project,chains[],runningNodes[],dispatcherSessions[],delegateSessions[],total}
  // 未挂载 → 404 {error}
  projectInflight: (name) => `/api/projects/${encodeURIComponent(name)}/inflight`,
};

// ── 数据访问层（真实 REST，契约 §1/§3）───────────────────
/** Project list, wire-verbatim (GET /api/projects, needs auth) — returns the
 *  response text alongside the parsed rows; `raw` is the raw wire payload (not
 *  a local re-serialization).
 *  Retention note (projcreate-redesign batch, 2026-09-24): this function's
 *  original consumer was the Projects panel "source" view (A-wave ②), which the
 *  author's ruling (a) removed entirely. The function is KEPT because
 *  `fetchProjects` — its only live consumer (taskList.js) — still uses it as the
 *  single request point; `fetchProjects` now discards the `raw` field. The
 *  earlier batch's claim that "both sides can never read different payloads" no
 *  longer applies to any UI surface (keeping this function leaves taskList's
 *  fetch leg untouched).
 *  @returns {Promise<{projects: Array<any>, unmounted: Array<any>, raw: string}>} */
let projectsCache = null;
let inFlightProjectsFetch = null;

/** 返回最近一次成功拉取的 /api/projects 快照（SWR 热开用）；无缓存或已失效返回 null。 */
export function getCachedProjectsRaw() {
  return projectsCache;
}

/** 写操作（创建/归档/卸载/重挂/改描述）后主动失效项目列表缓存。 */
export function invalidateProjectsCache() {
  projectsCache = null;
}

export async function fetchProjectsRaw() {
  if (inFlightProjectsFetch) return inFlightProjectsFetch;
  inFlightProjectsFetch = (async () => {
    const r = await fetch(API.projects, { headers: authHeaders() });
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) {
        invalidateProjectsCache();
        noteAuthRejected('projects');
      }
      throw new Error(`projects ${r.status}`);
    }
    const raw = await r.text();
    let data = null;
    try { data = JSON.parse(raw); } catch (_) { data = null; }
    const result = {
      projects: Array.isArray(data?.projects) ? data.projects : [],
      unmounted: Array.isArray(data?.unmounted) ? data.unmounted : [],
      dataRoot: typeof data?.dataRoot === 'string' ? data.dataRoot : '',
      raw,
    };
    projectsCache = result;
    return result;
  })();
  try {
    return await inFlightProjectsFetch;
  } finally {
    inFlightProjectsFetch = null;
  }
}

/** 项目列表。GET /api/projects（需 auth）→ {projects:[...]} */
export async function fetchProjects() {
  const { projects } = await fetchProjectsRaw();
  return projects;
}

/**
 * 项目描述写穿（台账 #920 2026-10-27）。POST /api/projects/<name>/description，
 * body {description}（空串 = 清空）。三态结果对象（与 fetchNodeResultDetail 同族）：
 *   ok      200（data.saved === true；幂等腿 data.unchanged === true，零写入不发帧）
 *   http    非 2xx（404 = 项目不存在 / 名字非法；401/403 走 sessionGate 同族上报）
 *   network fetch 拒绝
 * @param {string} projectName @param {string} description
 */
export async function updateProjectDescription(projectName, description) {
  try {
    const r = await fetch(API.projectDescription(projectName), {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: String(description ?? '') }),
    });
    if (r.status === 401 || r.status === 403) noteAuthRejected('projects');
    let data = null;
    try { data = await r.json(); } catch (_) { data = null; }
    if (!r.ok) return { state: 'http', status: r.status, data };
    invalidateProjectsCache();
    return { state: 'ok', data };
  } catch (_) {
    return { state: 'network' };
  }
}

/**
 * 项目硬卸载（unmount-console 面板批 2026-11-02）。POST /api/projects/<name>/unmount
 * （零 body；引擎单点 = ProjectUnmount，先停飞后摘面，零工作区删除）。三态结果对象
 * （与 updateProjectDescription 同族）：
 *   ok      200（data.project / data.unmountedAt / data.alreadyUnmounted…）
 *   http    非 2xx（404 = 不存在/未挂载/排空超时中止——挂载面零触碰，重试安全）
 *   network fetch 拒绝
 * @param {string} projectName
 */
export async function unmountProject(projectName) {
  try {
    const r = await fetch(API.projectUnmount(projectName), {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (r.status === 401 || r.status === 403) noteAuthRejected('projects');
    let data = null;
    try { data = await r.json(); } catch (_) { data = null; }
    if (!r.ok) return { state: 'http', status: r.status, data };
    invalidateProjectsCache();
    return { state: 'ok', data };
  } catch (_) {
    return { state: 'network' };
  }
}

/**
 * 卸载态项目恢复挂载（unmount-console 面板批 2026-11-02）。POST
 * /api/projects/<name>/remount（零 body；引擎单点 = ProjectRemount：校验盘面定义→
 * 摘卸载标记→挂载）。三态结果对象同族：
 *   ok      200（data.project / data.remountedAt / data.alreadyMounted）
 *   http    非 2xx（404 = 不存在/已归档/挂载失败——卸载态保持，重试安全）
 *   network fetch 拒绝
 * @param {string} projectName
 */
export async function remountProject(projectName) {
  try {
    const r = await fetch(API.projectRemount(projectName), {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (r.status === 401 || r.status === 403) noteAuthRejected('projects');
    let data = null;
    try { data = await r.json(); } catch (_) { data = null; }
    if (!r.ok) return { state: 'http', status: r.status, data };
    invalidateProjectsCache();
    return { state: 'ok', data };
  } catch (_) {
    return { state: 'network' };
  }
}

/**
 * 在飞工作计数（unmount-console 面板批 2026-11-02）。GET
 * /api/projects/<name>/inflight → {chains[],runningNodes[],dispatcherSessions[],
 * delegateSessions[],total}（确认卡「如实展示在飞工作」的数据源；只读零副作用）。
 * 三态结果对象同族；404 = 项目未挂载/不存在。
 * @param {string} projectName
 */
export async function fetchProjectInflight(projectName) {
  try {
    const r = await fetch(API.projectInflight(projectName), { headers: authHeaders() });
    if (r.status === 401 || r.status === 403) noteAuthRejected('projects');
    let data = null;
    try { data = await r.json(); } catch (_) { data = null; }
    if (!r.ok) return { state: 'http', status: r.status, data };
    invalidateProjectsCache();
    return { state: 'ok', data };
  } catch (_) {
    return { state: 'network' };
  }
}

// ── AGENTS.md 读取/保存（契约 §1：GET / PUT /api/projects/<name>/agent.md）──

/** 读取项目 AGENTS.md。GET → {content}；404（项目不存在/无 AGENTS.md）返回缺省文本。 */
export async function fetchAgentFile(name) {
  const r = await fetch(API.agentFile(name), { headers: authHeaders() });
  if (r.status === 404) return '# AGENTS.md\n\n（暂无内容）\n';
  if (!r.ok) throw new Error(`agent.md ${r.status}`);
  const data = await r.json();
  return data?.content ?? '';
}

/** 保存项目 AGENTS.md。PUT body {content} → {saved:true}（写回工作区根 AGENTS.md）。 */
export async function saveAgentFile(name, content) {
  const r = await fetch(API.agentFile(name), {
    method: 'PUT',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  if (!r.ok) throw new Error(`agent.md save ${r.status}`);
  return { ok: true };
}

export async function fetchBranchMergeStatus(name) {
  const response = await fetch(`/api/projects/${encodeURIComponent(name)}/branch-merges`, { headers: authHeaders() });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `branch merges ${response.status}`);
  return data;
}

export async function requestBranchMerge(name, taskId, worktreeId, options = {}) {
  const response = await fetch(`/api/projects/${encodeURIComponent(name)}/branch-merges`, {
    method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId, worktreeId, ...options }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.detail || `branch merge ${response.status}`);
  return data;
}

export async function fetchProjectWorkspaces(name) {
  const response = await fetch(`/api/projects/${encodeURIComponent(name)}/workspaces`, { headers: authHeaders() });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `workspaces ${response.status}`);
  return data;
}

// ── Git 可视化只读数据面（gitviz-mvp 批 2026-11-19）──────────────────────────
/** 拉一次只读 git 图（泳道 + 提交 + 热力图）。三态结果对象同族（ok / http / network）：
 *   · ok      → 后端载荷（state:'ok' 或 'not-a-repo'，两者都是 200 的正常读数）
 *   · http    → 非 2xx（404 = 项目不存在/未挂载；401/403 走 sessionGate 同族上报）
 *   · network → fetch 拒绝
 *  本函数零写请求（GET 单一）。
 *  @param {string} projectName
 *  @param {{limit?:number, lanes?:number, heatDays?:number}} [opts]
 *  @returns {Promise<{state:'ok', data:any}|{state:'http', status:number, data:any}|{state:'network'}>} */
export async function fetchGitGraphResult(projectName, opts) {
  try {
    const r = await fetch(API.gitGraph(projectName, opts), { headers: authHeaders() });
    if (r.status === 401 || r.status === 403) noteAuthRejected('git-graph');
    let data = null;
    try { data = await r.json(); } catch (_) { data = null; }
    if (!r.ok) return { state: 'http', status: r.status, data };
    invalidateProjectsCache();
    return { state: 'ok', data };
  } catch (_) {
    return { state: 'network' };
  }
}

/** 便捷形态：直接返回载荷本体（失败时抛出，供视图的错误态消费）。 */
export async function fetchGitGraph(projectName, opts) {
  const res = await fetchGitGraphResult(projectName, opts);
  if (res.state === 'ok') return res.data;
  if (res.state === 'http') throw new Error(`git-graph ${res.status}${res.data?.error ? `: ${res.data.error}` : ''}`);
  throw new Error('git-graph 网络不可达');
}

/** 拉取项目变更申请队列（P4 真实后端投影）。
 *  @param {string} projectName
 *  @param {string} [target]
 *  @returns {Promise<{protocolVersion:number, baselineRef?:string, changes:any[]}>} */
export async function fetchProjectChanges(projectName, target) {
  const r = await fetch(API.projectChanges(projectName, target), { headers: authHeaders() });
  if (r.status === 401 || r.status === 403) noteAuthRejected('changes');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `changes ${r.status}`);
  return data;
}

/** 拉取项目交付配置（面板数据源；Git 实读数字随载荷）。
 *  branches = 本地分支名列表（GitWorktrees.branchTips；非本机项目为空）；
 *  currentBranch = 当前 git 分支名（GitWorktrees.currentBranch；未知/非 git 项目为 null）；
 *  gateCandidates = 门禁候选 [{source,label,command}]（package.json / Makefile /
 *  scripts/run-checks.mjs / AGENTS.md / README.md；非本机项目为空）；
 *  gateTiers = 三档登记 [{tier,label,command,present}]（台账 #5608；未配置为空）；
 *  gateTierDecision = 最近一次分档审计 {chosenTier,...} 或 null。
 *  @param {string} projectName
 *  @returns {Promise<{config:any, numbers:any, branches:string[], currentBranch:string|null, gateCandidates:Array<{source:string,label:string,command:string}>, gateTiers:Array<{tier:string,label:string,command:string,present:boolean}>, gateTierDecision:object|null}>} */
export async function fetchDeliveryConfig(projectName) {
  const r = await fetch(API.deliveryConfig(projectName), { headers: authHeaders() });
  if (r.status === 401 || r.status === 403) noteAuthRejected('delivery-config');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || '加载失败');
  return data;
}

/** 保存项目交付配置（expectedVersion CAS 写穿）。409 = 拒绝（Error.message = 服务端人话，无码）。
 *  @param {string} projectName
 *  @param {{expectedVersion: number, mode?: string, developmentLine?: string, integrationLine?: string, acceptCheck?: string, protectedTargets?: string[], gateTier?: string, gateSource?: string, gateBudgetMs?: number}} body
 *  @returns {Promise<{saved: boolean, config: any}>} */
export async function putDeliveryConfig(projectName, body) {
  const r = await fetch(API.deliveryConfig(projectName), {
    method: 'PUT',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  if (r.status === 401) noteAuthRejected('delivery-config-save');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(String(data.error || '保存被拒绝'));
  return data;
}

/** 门禁登记实测（台账 #5608 2026-12-20）：在隔离 HEAD 工作树实测推导档命令，
 *  绿 = {verified:true, durationMs, durationText, command}；红/超时 = verified:false（含 outputTail）。
 *  409 = 该档推不出候选命令（Error.message = 服务端人话）。
 *  @param {string} projectName
 *  @param {string} tier 'fast' | 'standard' | 'full'
 *  @returns {Promise<{verified: boolean, tier: string, command: string, exit: number, durationMs: number, durationText: string, outputTail: string}>} */
export async function verifyGateDeliveryConfig(projectName, tier) {
  const r = await fetch(`${API.deliveryConfig(projectName)}/verify-gate`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ tier })
  });
  if (r.status === 401) noteAuthRejected('delivery-config-verify');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(String(data.error || '实测失败'));
  return data;
}

/** 触发变更申请动作（approve / cancel 等；服务端鉴权）。
 *  @param {string} projectName
 *  @param {string} changeId
 *  @param {string} action
 *  @param {Record<string, any>} [body]
 *  @returns {Promise<any>} */
export async function postProjectChangeAction(projectName, changeId, action, body) {
  const r = await fetch(API.projectChangeAction(projectName, changeId, action), {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  if (r.status === 401) noteAuthRejected(`change-${action}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.reason || data.error || `change ${action} ${r.status}`);
  return data;
}
