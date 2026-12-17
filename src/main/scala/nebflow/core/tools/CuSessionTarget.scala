package nebflow.core.tools

import cats.effect.IO
import io.circe.JsonObject
import nebflow.core.desktop.{DesktopObserve, DesktopObserveWindows, DesktopPolicy}
import nebflow.core.livesession.{LiveKind, LiveSessionRegistry, LiveSessions}

/**
 * bot / temp 现场可视批（2026-12-15 · D3）· CU target 会话化自动登记。
 *
 * 缺口：`LiveSessionRegistry.registerTarget(Cu …)` 此前唯一调用点是 WS `cuSelectTarget`
 * （人工枚举选窗，taskSessionId 硬编码 `local`），CU 动词执行不登记任何 target ⇒ 会话
 * 现场入口与 cu-watch 票都看不到「本会话的 CU 窗口」。
 *
 * 本对象在 CU 观测 / 写动词执行后，按「本次操作窗口身份」自动登记/刷新 live target：
 *   - 窗口身份 = [[DesktopObserveWindows.listWindowsWithId]] 的 `WindowIdentityRow`
 *     （hwnd / pid / processStartTimeMs，与 `cuWatchTicket` 的 `parseTargetKey` 同格式）；
 *   - 动词带 `app` / `window` 提示时按 DesktopWrite 同款语义（app 精确名 / title 子串）
 *     匹配；匹配不到或无提示时退回当前前台窗口（[[DesktopObserveWindows.foregroundWindowWithId]]）；
 *   - `owner` 走 [[LiveSessions.engineOwnerKey]]（与 WS `liveSessions` / `cuWatchTicket`
 *     门同一条 ownerKey 公式），`taskSessionId` = 调用会话 id，`deviceId` = "local"，
 *     `canObserve = true`、`canTakeover = false`（只读观察）。
 *   - 只对 bot / temp 身份层面（`isTrustedTempExecution` / `isTrustedBotExecution`）
 *     生效：root 与 subagent 路径零变化；匿名直调（无执行身份）不登记。
 *   - 全程 best-effort：任何取窗/查名失败都不影响动词结果本身。
 */
object CuSessionTarget:

  /** 动词入参里的目标窗提示（app 进程名 / window 标题子串）。 */
  final case class WindowHints(app: Option[String], window: Option[String])

  def hintsFromInput(input: JsonObject): WindowHints =
    def str(key: String): Option[String] =
      input(key).flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
    WindowHints(str("app"), str("window"))

  /**
   * 从窗口清单里按动词提示挑操作窗口（与 DesktopWrite.resolveAndFocus 同口径：
   * app 精确名忽略大小写；window 为标题子串忽略大小写）。无提示/提示不匹配 ⇒ None。
   */
  def selectWindow(
    rows: List[DesktopPolicy.WindowIdentityRow],
    hints: WindowHints
  ): Option[DesktopPolicy.WindowIdentityRow] =
    val appFilter = hints.app.map(_.toLowerCase)
    val titleFilter = hints.window.map(_.toLowerCase)
    if appFilter.isEmpty && titleFilter.isEmpty then None
    else
      rows.filterNot(r => DesktopPolicy.isHostName(r.app)).find { r =>
        appFilter.forall(a => r.app.toLowerCase == a) &&
        titleFilter.forall(w => r.title.toLowerCase.contains(w))
      }

  /**
   * 是否应为本调用自动登记（bot / temp 身份层面）。主 Bot 会话（Nebula 身份、无 botId）
   * 与旧 root 身份同口径不登记；bot 账号会话（`botId` 在场，含复用 Nebula agentDef 的
   * 形态）按 bot 会话口径登记；depth>0 的 subagent 即使带 botId 也不登记（D4）。
   * 去 root 化批（2026-12-17）后主 Bot 的执行身份角色并入 `bot`，故此处显式排除
   * `isMainBot` 以保持既有行为零变化。
   */
  def shouldRegister(ctx: ToolContext): Boolean =
    ctx.isTrustedTempExecution || (ctx.isTrustedBotExecution && !ctx.isMainBot) ||
      (ctx.depth == 0 && ctx.hasTrustedExecutionIdentity && ctx.botId.exists(_.trim.nonEmpty))

  /**
   * 登记 / 刷新本次 CU 调用的 live target。可注入面供单测覆盖（缺省 = 真实 Windows 腿 +
   * 全局 [[LiveSessions.registry]]）。
   */
  def registerFor(
    ctx: ToolContext,
    hints: WindowHints,
    listWindows: IO[Either[String, List[DesktopPolicy.WindowIdentityRow]]] = DesktopObserveWindows.listWindowsWithId,
    foreground: IO[Option[DesktopPolicy.WindowIdentityRow]] = DesktopObserveWindows.foregroundWindowWithId,
    ownerKey: IO[String] = LiveSessions.engineOwnerKey,
    agentNameOf: (String, Option[String]) => IO[Option[String]] = LiveSessions.agentNameOf,
    registry: LiveSessionRegistry = LiveSessions.registry,
    deviceId: String = "local",
    isWindows: Boolean = DesktopObserve.isWindows
  ): IO[Unit] =
    val sidOpt = ctx.sessionId.map(_.trim).filter(_.nonEmpty)
    if !shouldRegister(ctx) || !isWindows then IO.unit
    else
      sidOpt match
        case None => IO.unit
        case Some(sid) =>
          val hasHints = hints.app.isDefined || hints.window.isDefined
          val picked: IO[Option[DesktopPolicy.WindowIdentityRow]] =
            if hasHints then
              listWindows.flatMap {
                case Right(rows) =>
                  selectWindow(rows, hints) match
                    case some @ Some(_) => IO.pure(some)
                    case None => foreground
                case Left(_) => foreground
              }
            else foreground
          picked.flatMap {
            case None => IO.unit
            case Some(row) =>
              for
                owner <- ownerKey
                name <- agentNameOf(sid, ctx.botId).handleError(_ => None)
                _ <- IO(
                  registry.registerTarget(
                    owner = owner,
                    taskSessionId = sid,
                    kind = LiveKind.Cu,
                    deviceId = deviceId,
                    targetKey = row.targetKey,
                    agentName = name,
                    title = if row.title.nonEmpty then row.title else row.app,
                    canObserve = true,
                    canTakeover = false,
                    agentActive = true
                  )
                )
              yield ()
          }

  /** best-effort 版：任何失败吞掉（不影响动词结果）。 */
  def registerBestEffort(ctx: ToolContext, hints: WindowHints): IO[Unit] =
    registerFor(ctx, hints).handleError(_ => ())
