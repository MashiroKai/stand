package nebflow.core.compact

/**
 * Determines compaction behavior for an agent based on its role in the flow hierarchy.
 *
 * Profiles select the pre-compaction hook and compact-reminder prompt template.
 * They no longer control additional triggers — all extraction (memory/progress/skill)
 * happens as a pre-compaction step, not via independent timers or turn hooks.
 *
 * 2026-08-31 memory-system redesign: only the Root profile has a hook anymore
 * (NebulaMemoryHook, merged-write fact extraction → User.md). Worker hooks are
 * retired — they have no memory to write to.
 *
 * 2026-09-03 per-level compaction prompts: Dispatcher / ProjectNode cover the
 * new Project+Node architecture sessions (both spawn at depth 1). They are
 * routed by the cross-layer sessionId prefix contract (see fromDepth) and get
 * NoOpHook via PreCompactionHooks' default case — dispatcher/node sessions
 * have no memory (2026-08-31 ruling).
 *
 * 2026-12-17 A 类第一批清理：旧团队 Manager 档删除（唯一置位点
 * `isTeamLeadForCompaction` 在团队面退役后已恒返回 false ⇒ 永不选中），
 * 对应 ManagerCompactReminder 模板同批删除；depth-1 会话一律走 Worker
 * （或按会话前缀走 Dispatcher / ProjectNode）。
 *
 *  - Root:        RootMemoryHook (fact extraction → User.md)
 *  - Worker:      NoOpHook (task sub-session: delegate / subagent, depth ≥ 1)
 *  - Dispatcher:  NoOpHook (project dispatcher session, dispatcher-*)
 *  - ProjectNode: NoOpHook (project flow node session, node-*)
 *  - Legacy:      NoOpHook
 */
enum CompactionProfile:
  // Worker = 委派子会话（delegate / subagent）压缩档（2026-12-17 D5：旧 FLOW WORKER
  // 文案退役，解析路由不变；#5160 已删 Manager 档）。
  case Root, Worker, Dispatcher, ProjectNode, Legacy

object CompactionProfile:

  /**
   * Infer profile from agent depth and sessionId prefix.
   *  depth 0 = main bot (root)
   *  depth 1 = one level below the main bot. New-architecture sessions are
   *            identified FIRST by the cross-layer sessionId prefix contract
   *            (ProjectActor.DispatcherSessionPrefix / NodeEngine.SessionPrefix,
   *            same precedent as AgentControlTool.isProjectFlowSession) — the
   *            prefix MUST take precedence. Remaining depth-1 sessions are
   *            Worker.
   *  depth 2+ = worker agent
   */
  def fromDepth(depth: Int, sessionId: Option[String] = None): CompactionProfile =
    if depth == 0 then Root
    else if depth == 1 then
      // New-architecture sessions first: prefix contract from
      // ProjectActor.DispatcherSessionPrefix / NodeEngine.SessionPrefix.
      if sessionId.exists(_.startsWith(nebflow.core.project.ProjectActor.DispatcherSessionPrefix)) then Dispatcher
      else if sessionId.exists(_.startsWith(nebflow.core.project.NodeEngine.SessionPrefix)) then ProjectNode
      else Worker
    else Worker
end CompactionProfile
