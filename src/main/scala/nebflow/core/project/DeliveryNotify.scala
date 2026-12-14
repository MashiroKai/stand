package nebflow.core.project

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.RootAgentIdentity
import nebflow.core.{BotStore, HandoffToBotPort}
import nebflow.shared.NebflowLogger

import java.util.concurrent.ConcurrentHashMap

/**
 * 交付配置保存通知（#4801 批 2026-12-14）：面板保存成功后把配置变更推给项目的
 * **责任 Bot**（`BotStore.botsForProject`，M:N 绑定），由 Bot 经 AskUserQuestion 向作者
 * 呈卡确认；**0 命中升级 Nebula 根会话**（`SessionStore.listSessionsByAgent(RootAgentIdentity.Name)`
 * 最新一例）。投递统一走 `HandoffToBotPort`（引擎全局口，WebSocketRoutes 安装）。
 *
 * 护栏（DispatchNotify 同思想、参数按事件性质裁剪）：进程内在飞单飞（per project）+
 * 配置摘要去重（同值重存不重推）。作者主动保存是人驱动低频事件，30min 冷却 / 回合预算
 * 那套终态护栏不适用——照抄会把作者的真实保存意图静默吞掉。
 */
object DeliveryNotify:

  sealed trait Outcome extends Product with Serializable
  object Outcome:
    final case class Delivered(targets: List[String]) extends Outcome
    final case class Escalated(target: String) extends Outcome
    final case class Suppressed(reason: String) extends Outcome
    final case class Failed(reason: String) extends Outcome

  private val logger = NebflowLogger.forName("nebflow.delivery.notify")
  private val inFlight = new ConcurrentHashMap[String, Unit]()
  private val lastDigest = new ConcurrentHashMap[String, String]()

  type Deliver = HandoffToBotPort.Request => IO[Either[nebflow.core.tools.ToolError, String]]

  private def digest(project: String, c: DeliveryConfigStore.DeliveryConfig): String =
    s"$project|${c.mode}|${c.developmentLine}|${c.integrationLine}|${c.acceptCheck.getOrElse("")}"

  private def detail(project: String, c: DeliveryConfigStore.DeliveryConfig): String =
    val gate = c.acceptCheck.map(_.trim).filter(_.nonEmpty).getOrElse("（留空 = 未配置）")
    s"""项目面板已保存交付配置，请向作者确认。
       |
       |【项目】$project
       |· 模式：${c.mode}（A = 手动开发：开工前问是否建树/基线，完成后问合并去向；B = Auto FIFO Merge：自动绑定/入队/合入）
       |· 基线 developmentLine：${c.developmentLine}
       |· 目标 integrationLine：${c.integrationLine}
       |· 门禁 acceptCheck：$gate
       |
       |请用 AskUserQuestion 向作者呈卡确认本次配置变更（选项建议：知道了 / 需要调整）。
       |若作者要求回退，用同一 REST 写回旧值：PUT /api/projects/$project/delivery-config（带 expectedVersion CAS）。""".stripMargin

  private def request(project: String, c: DeliveryConfigStore.DeliveryConfig, targetSessionId: String, botId: String, botName: String): HandoffToBotPort.Request =
    HandoffToBotPort.Request(
      sourceSessionId = "engine:delivery-config",
      targetBotId = botId,
      targetBotName = botName,
      targetSessionId = targetSessionId,
      taskTitle = s"交付配置已保存：$project → 模式 ${c.mode}",
      taskDetail = detail(project, c),
      contextRefs = List(
        Json.obj(
          "kind" -> "delivery-config".asJson,
          "project" -> project.asJson,
          "mode" -> c.mode.asJson,
          "developmentLine" -> c.developmentLine.asJson,
          "integrationLine" -> c.integrationLine.asJson,
          "acceptCheck" -> c.acceptCheck.map(_.asJson).getOrElse(Json.Null),
          "policyVersion" -> c.version.asJson
        )
      )
    )

  /** 保存成功后的通知入口；失败只落日志，绝不拖垮保存响应。
    *
    *  - `nebulaTarget`：0 命中时的升级目标查询（必填——Nebula 根会话清单来自
    *    `SessionStore` **实例**（`listSessionsByAgent` 是实例方法），由路由层把
    *    `restApiCtx.sessionStore` 接进来；测试显式注入）。
    *  - `botStore`：责任 Bot 绑定源；缺省进程级 `BotStore.default`，测试注入临时根。
    */
  def notifyConfigSaved(
    project: String,
    projectId: Option[String],
    config: DeliveryConfigStore.DeliveryConfig,
    nebulaTarget: IO[Option[String]],
    botStore: BotStore = BotStore.default,
    deliverFn: Deliver = HandoffToBotPort.deliver
  ): IO[Outcome] =
    val dig = digest(project, config)
    if Option(lastDigest.put(project, dig)).contains(dig) then IO.pure(Outcome.Suppressed("配置未变化，不重复推送"))
    else if Option(inFlight.putIfAbsent(project, ())).isDefined then IO.pure(Outcome.Suppressed("同一项目的上一次推送还在投递"))
    else
      val run: IO[Outcome] =
        botStore.botsForProject(project, projectId).flatMap { bots =>
          if bots.nonEmpty then
            bots.foldLeft(IO.pure(List.empty[String])) { (acc, bot) =>
              acc.flatMap { ok =>
                deliverFn(request(project, config, bot.sessionId, bot.id, bot.name)).flatMap {
                  case Right(_) => IO.pure(ok :+ bot.sessionId)
                  case Left(err) => IO.pure(ok :+ s"${bot.sessionId}（投递失败：${err.message}）")
                }
              }
            }.map { targets =>
              val live = targets.filterNot(_.contains("投递失败"))
              if live.nonEmpty then Outcome.Delivered(targets) else Outcome.Failed(targets.mkString(", "))
            }
          else
            // 0 命中 ⇒ 升级 Nebula 根会话（最新一例）；仍无 ⇒ 显式失败（绝不静默丢）。
            nebulaTarget.flatMap {
              case Some(rootSid) =>
                deliverFn(request(project, config, rootSid, "nebula-root", RootAgentIdentity.Name)).map {
                  case Right(_) => Outcome.Escalated(rootSid)
                  case Left(err) => Outcome.Failed(s"Nebula 根会话投递失败：${err.message}")
                }
              case None => IO.pure(Outcome.Failed("项目没有绑定责任 Bot，也没有可升级的 Nebula 根会话"))
            }
        }
      run.guarantee(IO(inFlight.remove(project))).flatMap { outcome =>
        outcome match
          case f: Outcome.Failed =>
            // 投递失败不回滚摘要——下次保存（摘要变化）自然会重推；这里只留痕。
            logger.warn(s"[delivery-notify] project=$project notify failed: ${f.reason}")
            IO.pure(f)
          case other =>
            logger.info(s"[delivery-notify] project=$project -> ${other.toString.take(160)}")
            IO.pure(other)
      }
