package nebflow.core.tools

import cats.effect.IO
import nebflow.core.browser.BrowserSessions
import nebflow.core.livesession.{LiveKind, LiveSessionRegistry, LiveSessions}

/**
 * BU 浏览器动词活跃刷新（#5102 · 设计稿 §2.2「正在用」判据）：
 *   - 浏览器动词开始与结束时刷新该会话下 BU live target 的 lastActiveAtMs（TTL BU 120s）；
 *   - 目标槽不存在（首轮轮询尚未登记）时按当前在线页签补登记，保证「查看」入口 ≤1s 出现；
 *   - 目标身份键 (kind, taskSessionId, deviceId, targetKey) 原地刷新，不新增条目；
 *   - 全程 best-effort：任何失败吞掉，不影响动词结果。
 */
object BrowserSessionTarget:

  def touchFor(
    sid: String,
    session: String,
    botId: Option[String] = None,
    ownerKey: IO[String] = LiveSessions.engineOwnerKey,
    agentNameOf: (String, Option[String]) => IO[Option[String]] = LiveSessions.agentNameOf,
    registry: LiveSessionRegistry = LiveSessions.registry,
    deviceId: String = "local"
  ): IO[Unit] =
    val cleanSid = sid.trim
    val bSession = session.trim
    if cleanSid.isEmpty || bSession.isEmpty then IO.unit
    else
      val prefix = s"$bSession:"
      if registry.touchByPrefix(LiveKind.Bu, cleanSid, deviceId, prefix) > 0 then IO.unit
      else
        for
          owner <- ownerKey
          name <- agentNameOf(cleanSid, botId).handleError(_ => None)
          targets <- IO
            .blocking(scala.util.Try(BrowserSessions.livePageTargets(bSession)).getOrElse(Nil))
            .handleError(_ => Nil)
          _ <- IO {
            targets.foreach { t =>
              val pending =
                scala.util.Try(AskHostLedger.pendingTakeoverId(bSession, Some(t.id))).toOption.flatten
              registry.registerTarget(
                owner = owner,
                taskSessionId = cleanSid,
                kind = LiveKind.Bu,
                deviceId = deviceId,
                targetKey = s"$bSession:${t.id}",
                agentName = name,
                title = t.title,
                redactedUrl = Some(nebflow.core.browser.BrowserPolicy.redactUrl(t.url)),
                pendingAskHostId = pending,
                canObserve = true,
                canTakeover = pending.isDefined,
                agentActive = true
              )
            }
          }
        yield ()

  def touchBestEffort(sid: String, session: String, botId: Option[String] = None): IO[Unit] =
    touchFor(sid, session, botId).handleError(_ => ())
