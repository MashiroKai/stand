package nebflow.agent

import cats.effect.IO

/**
 * PendingAskSessionGate —— pending-ask 启动对账的「请求方会话死活」判定面（fix3618）。
 *
 * 判定依据（任务书钉死）：**请求方会话终态或查无此会话** ⇒ 死（可清除）；绝不是
 * 「重启过」或「年龄大」。仍非终态（running / pending-recovery / interrupted / 冻结
 * 座位等）⇒ 存活——迟到答复与复活会话仍可能唤醒该请求，条目必须保留（现行
 * 「slot retained for a late answer」语义与 D-8 重装数据面对存活条目逐字节不变）。
 *
 * 按 sourceSession 形态分流（前缀权威单点引用）：
 *   - `delegate-`（DelegateSessions.Prefix，DelegateJudge.scala）：任务行
 *     SubAgentTaskStore.findByTaskId（全目录盘扫）——行 status 终态
 *     （completed/failed/cancelled/removed）⇒ 死；running/pending-recovery/restarting
 *     等非终态 ⇒ 活（interrupted 投影为 pending-recovery，可复活 ⇒ 活）。
 *     查无任务行时看登记表 DelegateRegistry.find：取消墓碑（cancelRequestedAt）⇒ 死；
 *     在册无行（persistent 座位）⇒ 保守活；两处皆无 ⇒ 查无此会话 ⇒ 死。
 *   - `node-` / `dispatcher-` 腿已随节点引擎退役删除。
 *   - 其余形态（root / `bot-sess-` / temp 会话等，无盘面台账）：**保守判活**（None）
 *     ＝现行行为，不误清。
 *
 * 历史：本门曾另有 C/R5 的 `liveSessionProbe`（非 delegate 形态查 `agentRegistry`，
 * 查无 ⇒ 判死）。**作者 2026-12-21 10:10 裁定撤销该面**（挂起 13.4h 的
 * `asknb-c73e88adf5dc48c2`（来源 PsCube/bot-sess-bot-a604e137）在引擎重启后由此
 * 被误判过期关闭——boot 期 agentRegistry 是**惰性空表**，会话未唤醒 ≠ 会话已死，
 * 该探针在 boot 期结构性不可判）。现行裁定：非 delegate 来源的挂起提问跨重启
 * **保留并重挂回 hub**（仍可作答）；来源唤醒不了的，作答经
 * [[nebflow.agent.LateAskUserReply]] 落 SessionMailbox 持久邮箱（会话唤醒即排水），
 * 不再以「来源查无」为由判死。
 */
object PendingAskSessionGate:

  /** delegate 任务行死集（SubAgentTaskStore.projectedStatus 投影后的行值域）。 */
  private val delegateTerminalStatuses = Set("completed", "failed", "cancelled", "removed")

  private val DelegatePrefix = nebflow.core.delegate.DelegateSessions.Prefix

  /**
   * 生产装配：任务行面注入（nebflow.core.SubAgentTaskStorePort = 生产
   * SharedResources.subAgentTaskStore；测试可注入桩）。
   */
  def production(subTasks: nebflow.core.SubAgentTaskStorePort): IO[String => IO[Option[String]]] =
    IO.pure(requesterGone(subTasks))

  /**
   * 判定面：`Some(detail)` = 请求方会话已终态／查无此会话（detail 供审计与回执行）；
   * `None` = 存活或判据外（保守保留）。逐腿 best-effort：判定面自身异常按 None（活）
   * 处理——清除是删数据的事，判不准时绝不删。
   */
  def requesterGone(subTasks: nebflow.core.SubAgentTaskStorePort): String => IO[Option[String]] =
    sid =>
      if sid.startsWith(DelegatePrefix) then delegateGone(subTasks, sid)
      else IO.pure(None)

  /** delegate 腿：任务行 status 终态 ⇒ 死；非终态 ⇒ 活；查无行看登记表（墓碑死/在册活/皆无死）。 */
  private def delegateGone(subTasks: nebflow.core.SubAgentTaskStorePort, sid: String): IO[Option[String]] =
    subTasks
      .findByTaskId(sid)
      .handleErrorWith(_ => IO.pure(None))
      .flatMap {
        case Some(row) =>
          if delegateTerminalStatuses.contains(row.status) then
            IO.pure(Some(s"task-row-terminal(status=${row.status})"))
          else IO.pure(None) // running / pending-recovery / restarting … ⇒ 可复活/在飞，保守活
        case None =>
          IO
            .blocking { nebflow.core.delegate.DelegateRegistry.find(sid) }
            .handleErrorWith(_ => IO.pure(None))
            .map {
              case Some(rec) if rec.cancelRequestedAt.isDefined => Some("cancel-tombstone")
              case Some(_) => None // 在册 persistent 座位，保守活
              case None => Some("not-found") // 查无此会话
            }
      }

end PendingAskSessionGate
