package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.{AgentRecord, AgentStatus}
import nebflow.agent.BotIdentityResolver
import nebflow.core.executor.ExecutorRegistry
import nebflow.core.plugin.PluginRegistry
import nebflow.core.{BotAvatar, BotOnboardingService, BotPetConfig, BotRecord, BotStore, SafetyMode}
import nebflow.shared.{MemoryIndexPayload, MemoryStore, MemoryWriteGate, PathUtil, ThinkingConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*
import org.http4s.headers.`Content-Type`

import java.util.Base64

/**
 * `/api/bots` — Resident Bot CRUD, M:N project binding, per-bot Soul, and avatar endpoints.
 *
 * - `GET    /api/bots`             -> `{ "bots": [...] }`
 * - `GET    /api/bots/:id`         -> `{ "bot": {...} }`
 * - `POST   /api/bots`             -> `{ "bot": {...} }`
 * - `PUT    /api/bots/:id`         -> `{ "bot": {...} }`
 * - `DELETE /api/bots/:id`         -> `{ "ok": true, "id": "..." }`
 * - `GET    /api/bots/:id/profile` -> `{ "bot": {...}, "soul": "..." }`
 * - `PUT    /api/bots/:id/profile` -> `{ "bot": {...}, "soul": "..." }`
 * - `GET    /api/bots/:id/soul`    -> `{ "botId": "...", "content": "..." }`
 * - `PUT    /api/bots/:id/soul`    -> `{ "ok": true, "botId": "..." }`
 * - `GET    /api/bots/:id/avatar`  -> image bytes
 * - `PUT    /api/bots/:id/avatar`  -> `{ "bot": {...} }`
 * - `DELETE /api/bots/:id/avatar` -> `{ "bot": {...} }`
 * - `GET    /api/bots/:id/pet/<file>`     -> 形象资源字节（白名单 sheet.png / static.png / frames.json / actions.json）
 * - `PUT    /api/bots/:id/pet/sheet.png`  -> `{ "bot": {...} }`（动态精灵表，JSON `{dataUrl}`，只收 PNG，≤4MB）
 * - `PUT    /api/bots/:id/pet/static.png` -> `{ "bot": {...} }`（静态形象，同形态，同版本 bump）
 */
private[gateway] object BotRoutes:

  private val logger = nebflow.shared.NebflowLogger.forName("stand.gateway.bots")

  private val MaxAvatarBytes = 200 * 1024
  private val DataUrlPattern = """^data:image/(png|jpeg|jpg|webp);base64,(.+)$""".r
  // 动态头像 B1：精灵表写回（`PUT /api/bots/:id/pet/sheet.png`）—— 只收 PNG，上限 4MB。
  private val MaxPetSheetBytes = 4 * 1024 * 1024
  private val PetSheetDataUrlPattern = """^data:image/png;base64,(.+)$""".r

  private def isPngBytes(bytes: Array[Byte]): Boolean =
    bytes.length >= 4 && bytes(0) == 0x89.toByte && bytes(1) == 0x50.toByte &&
      bytes(2) == 0x4e.toByte && bytes(3) == 0x47.toByte

  private def decodeAvatarDataUrl(raw: String): Either[String, Array[Byte]] =
    raw.trim match
      case DataUrlPattern(_, b64) =>
        scala.util
          .Try(Base64.getDecoder.decode(b64))
          .toEither
          .left
          .map(_ => "Invalid base64 avatar payload")
          .flatMap { bytes =>
            if bytes.isEmpty then Left("Avatar image must not be empty")
            else if bytes.length > MaxAvatarBytes then Left(s"Avatar image exceeds ${MaxAvatarBytes / 1024}KB limit")
            else Right(bytes)
          }
      case _ => Left("Avatar must be a base64 data:image/(png|jpeg|jpg|webp) URL")

  private def decodePetSheetDataUrl(raw: String): Either[String, Array[Byte]] =
    raw.trim match
      case PetSheetDataUrlPattern(b64) =>
        scala.util
          .Try(Base64.getDecoder.decode(b64))
          .toEither
          .left
          .map(_ => "Invalid base64 pet sheet payload")
          .flatMap { bytes =>
            if bytes.isEmpty then Left("Pet sheet must not be empty")
            else if bytes.length > MaxPetSheetBytes then Left("Pet sheet exceeds 4MB limit")
            else if !isPngBytes(bytes) then Left("Pet sheet must be PNG (data:image/png;base64,… magic mismatch)")
            else Right(bytes)
          }
      case _ => Left("Pet sheet must be a base64 data:image/png URL")

  /**
   * 动态头像 B1：`pet` 字段的存在性纪律 —— 缺席 = 不动存量；`null` = 清空；
   * 在场 = 解析 + `BotPetConfig.validate`（不合法由调用方回 400 可读原因）。
   */
  private def parseBotPet(c: io.circe.HCursor): Either[String, Option[Option[BotPetConfig]]] =
    val field = c.downField("pet")
    if !field.succeeded then Right(None)
    else
      field.as[Option[BotPetConfig]] match
        case Left(_) => Left("pet must be a pet config object or null")
        case Right(None) => Right(Some(None))
        case Right(Some(cfg)) => cfg.validate.map(_ => Some(Some(cfg)))

  /** 宠物资源路径判据：`/bots/<id>/pet/<tail…>` 且 tail 不止一段（单段由正式路由先吃）。 */
  private def isBotPetPath(path: org.http4s.Uri.Path): Boolean =
    val segs = path.segments.map(_.encoded)
    segs.length > 4 && segs(0) == "bots" && segs(2) == "pet"

  private def parseProjectIds(c: io.circe.HCursor): Option[List[String]] =
    val primary = c.downField("projectIds")
    val alias = c.downField("projects")
    if primary.succeeded then primary.as[Option[List[String]]].toOption.flatten
    else if alias.succeeded then alias.as[Option[List[String]]].toOption.flatten
    else None

  private def parseBotPlugins(c: io.circe.HCursor): Option[List[String]] =
    val primary = c.downField("botPluginIds")
    val alias = c.downField("plugins")
    val raw =
      if primary.succeeded then primary.as[Option[List[String]]].toOption.flatten
      else if alias.succeeded then alias.as[Option[List[String]]].toOption.flatten
      else None
    raw.map(_.map(_.trim).filter(_.nonEmpty).distinct)

  /**
   * #5146：Bot 默认执行器字段解析（presence 纪律：字段缺席 = 不动存量；null/空 = 清空，
   * 跟随全局默认 `executor.default`）。按注册表动态校验——未知/不可用（未安装 / 适配
   * 未就绪 / 已 disabled）拒绝写入，返回可读原因（路由回 400）。
   */
  private[gateway] def parseBotDefaultExecutor(c: io.circe.HCursor): Either[String, Option[Option[String]]] =
    val field = c.downField("defaultExecutor")
    if !field.succeeded then Right(None)
    else
      field.as[Option[String]] match
        case Left(_) => Left("defaultExecutor must be a string or null")
        case Right(raw) => ExecutorRegistry.validateSelectableId(raw).map(v => Some(v))

  private[gateway] def validateBotPlugins(plugins: List[String]): IO[Either[String, List[String]]] =
    val clean = plugins.map(_.trim).filter(_.nonEmpty).distinct
    if clean.isEmpty then IO.pure(Right(Nil))
    else
      clean
        .traverse { pluginName =>
          PluginRegistry.resolve(pluginName).map {
            case Left(reason) =>
              Left(s"Unknown or invalid bot plugin '$pluginName': $reason")
            case Right(p) if !p.trust.trusted =>
              Left(s"Plugin '${p.name}' is blocked and cannot be assigned to a Bot")
            case Right(p) if p.pluginType != PluginRegistry.PluginType.Bot =>
              Left(
                s"Plugin '${p.name}' has type '${p.pluginType.wireName}'; only 'bot' type plugins can be assigned to a Bot"
              )
            case Right(p) =>
              // B6 绑定校验接新声明块 + B5 扩段：forBot / forDelegate 两段工具名越界
              // ⇒ 绑定拒（配置动作显式拒，与 B3 装载层告警同判据；旧清单无声明 ⇒
              // Nil 通过；MCP 工具名握手后才可验 ⇒ 不校验）。
              val bindingErrors = PluginRegistry.forBotBindingErrors(p) ++ PluginRegistry.forDelegateBindingErrors(p)
              bindingErrors match
                case Nil => Right(p.name)
                case errors => Left(errors.mkString("; "))
          }
        }
        .map(_.sequence)

  /**
   * subagentModelScope（作者令 2026-12-14 第二阶段「仅新派发」）——**为什么不是
   * slotModelPin**：Bot 的 subagentModelRef 在 `AgentSessionExecution.resolveEffectiveAgentModel`
   * （:5003-5032）里是**最后一层覆盖**，写在 rule pin / slot run pin / slot 链 / spawn pin
   * 组合出的 composed 之后（`if effectivePin.exists(_.ruleAssigned) then composed else
   * ownerBot → resolveBotSubagentModel`）——钉槽位（`repinRunningSlot` 那套 SlotModelPin）
   * 根本压不住它。会话级 `sessionModelOverrides` 才是所有选择路径之上的一层（llm/interface.scala
   * 每次调用整表替换候选，:822-831 / :1044-1052），所以「仅新派发」= 把在跑会话显式钉在
   * **旧** Bot 级 ref 上（方向与 repinRunningSlot 相反：钉旧值，不是钉新值）。
   *
   * 口径：该 Bot 名下、状态 ∈ Processing ∪ Frozen、且归 subagent 槽的活体会话；已存在
   * 会话级 override 的跳过（那是用户对单会话的显式路由，不能被一次 Bot 设置悄悄改写）。
   * 旧 ref 缺席时无需钉——此时解析根本不经过 Bot 覆盖层，Bot 一改也影响不到它们。
   *
   * @return 本次真正钉住的会话数（响应字段 pinnedRunningCount）
   */
  private def pinInFlightSubagentSessions(
    ctx: RestApiCtx,
    botId: String,
    oldSubagentModelRef: Option[String]
  ): IO[Int] =
    import ctx.*
    val oldRef = oldSubagentModelRef.map(_.trim).filter(_.nonEmpty)
    if oldRef.isEmpty || sharedResources.providerRegistry == null then IO.pure(0)
    else
      sharedResources.providerRegistry.getCandidateForRef(oldRef.get).flatMap {
        case None => IO.pure(0)
        case Some(cand) =>
          val canonical = s"${cand.providerId}/${cand.model}"
          val broadcastPinned: String => IO[Unit] = (sid: String) =>
            if wsHub == null then IO.unit
            else
              wsHub.broadcast(
                Json.obj(
                  "type" -> "sessionModelSet".asJson,
                  "sessionId" -> sid.asJson,
                  "modelRef" -> canonical.asJson
                )
              )
          sharedResources.agentRegistry.get.flatMap { registry =>
            // 槽归属以 actor 记录**自带的 modelSlot** 为准（spawn 时刻定的权威槽）；
            // 缺席（旧记录/测试）才回退会话 id 前缀判据（ModelRoles.slotOfSessionId）。
            val subagentSlot = nebflow.core.ModelRoles.SubagentWire
            def inSubagentSlot(r: AgentRecord): Boolean =
              r.modelSlot match
                case Some(slot) => slot == subagentSlot
                case None =>
                  nebflow.core.ModelRoles.slotOfSessionId(Some(r.sessionId)).contains(subagentSlot)
            val ownedInFlight = registry.values
              .filter(r => r.status == AgentStatus.Processing || r.status == AgentStatus.Frozen)
              .filter(inSubagentSlot)
              .filter(r =>
                AgentRecord
                  .resolveBotIdFromRegistry(r.sessionId, r.parentSessionId, r.rootSessionId, registry)
                  .contains(botId)
              )
              .toList
            sharedResources.sessionModelOverrides.get.flatMap { overrides =>
              val pending = ownedInFlight.filterNot(r => overrides.contains(r.sessionId))
              pending
                .traverse_ { rec =>
                  sessionStore.updateSessionModel(rec.sessionId, Some(canonical)) *>
                    sharedResources.sessionModelOverrides.update(_ + (rec.sessionId -> cand)) *>
                    broadcastPinned(rec.sessionId)
                }
                .as(pending.size)
            }
          }
      }

  /**
   * Bot 插件「运行时挂载 + 事件任务预置」共用腿（三修批① 2026-12-21）：PUT
   * 「插件列表变化」与 POST /api/bots 创建即带插件两个入口走**同一实现**——创建即
   * 勾选 = 立即运行时挂载（`syncBotPluginsRuntime`：账本 retain ＋ 缺失补挂 acquire）
   * ＋ 立即预置 Bot 作用域事件任务（`PluginEventTaskPreset.syncForBot`，幂等键
   * `plugin-event:<plugin>:<eventId>`），不再要求二次保存才出现任务/挂载。两条腿都
   * best-effort（失败 warn 不阻断回执，与 PUT 侧原语义一致）。
   */
  private def syncBotPluginsAndPresetEvents(ctx: RestApiCtx, bot: BotRecord, presetEvents: Boolean): IO[Unit] =
    import ctx.*
    val presetLeg =
      if !presetEvents then IO.unit
      else
        nebflow.core.eventtask.PluginEventTaskPreset
          .syncForBot(bot, sharedResources.eventTaskStore, bots = List(bot))
          .flatMap { _ =>
            sharedResources.eventTaskService.traverse_(_.notifyTaskChange()) *>
              (if wsHub == null then IO.unit
               else
                 wsHub.broadcast(
                   Json.obj("type" -> "eventTasksUpdated".asJson, "timestamp" -> System.currentTimeMillis().asJson)
                 ))
          }
          .handleErrorWith(e =>
            ctx.logger.warn(s"plugin event task preset failed for bot '${bot.id}': ${e.getMessage}")
          )
    BotIdentityResolver.syncBotPluginsRuntime(bot.sessionId, bot.plugins, sharedResources.pluginMcp) *> presetLeg

  private def syncBotRuntimeAfterUpdate(
    ctx: RestApiCtx,
    bot: BotRecord,
    modelRefUpdated: Boolean,
    pluginsUpdated: Boolean,
    previousPlugins: Option[List[String]] = None
  ): IO[Unit] =
    import ctx.*
    val syncModel =
      if !modelRefUpdated || sharedResources.providerRegistry == null then IO.unit
      else
        bot.modelRef.map(_.trim).filter(_.nonEmpty) match
          case Some(ref) =>
            sharedResources.providerRegistry.getCandidateForRef(ref).flatMap {
              case Some(cand) =>
                val canonical = s"${cand.providerId}/${cand.model}"
                sessionStore.updateSessionModel(bot.sessionId, Some(canonical)) *>
                  sharedResources.sessionModelOverrides.update(_ + (bot.sessionId -> cand)) *>
                  wsHub.broadcast(
                    Json.obj(
                      "type" -> "sessionModelSet".asJson,
                      "sessionId" -> bot.sessionId.asJson,
                      "modelRef" -> canonical.asJson
                    )
                  )
              case None =>
                sessionStore.updateSessionModel(bot.sessionId, Some(ref)) *>
                  sharedResources.sessionModelOverrides.update(_ - bot.sessionId) *>
                  wsHub.broadcast(
                    Json.obj(
                      "type" -> "sessionModelSet".asJson,
                      "sessionId" -> bot.sessionId.asJson,
                      "modelRef" -> ref.asJson
                    )
                  )
            }
          case None =>
            sessionStore.updateSessionModel(bot.sessionId, None) *>
              sharedResources.sessionModelOverrides.update(_ - bot.sessionId) *>
              wsHub.broadcast(
                Json.obj(
                  "type" -> "sessionModelSet".asJson,
                  "sessionId" -> bot.sessionId.asJson,
                  "modelRef" -> "default".asJson
                )
              )
    val syncPlugins =
      if !pluginsUpdated then IO.unit
      else
        val cleanNow = bot.plugins.map(_.trim).filter(_.nonEmpty).distinct
        val pluginListChanged = previousPlugins match
          case Some(prev) => prev.map(_.trim).filter(_.nonEmpty).distinct != cleanNow
          case None => true
        syncBotPluginsAndPresetEvents(ctx, bot, presetEvents = pluginListChanged)
    val broadcastBotUpdated =
      if wsHub == null then IO.unit
      else
        wsHub.broadcast(
          Json.obj(
            "type" -> "botUpdated".asJson,
            "botId" -> bot.id.asJson,
            "projectIds" -> bot.projectIds.asJson
          )
        )
    (sessionStore.promoteToBotSession(bot.sessionId, bot.id, Some(bot.name)) *>
      syncModel *>
      syncPlugins *>
      broadcastBotUpdated).attempt.void

  /**
   * M1a rename linkage (profile write path): when the Bot name changes —
   *  - default Bot also syncs `agents/Nebula/agent.json` displayName;
   *  - every Bot updates the existing `## 自我认知` `- 名字：` line in its own
   *    `Soul.md` (missing section/line ⇒ untouched, never inserted).
   * Best-effort: failures are logged as warnings, never fail the request.
   */
  private def syncProfileRename(ctx: RestApiCtx, existing: BotRecord, updated: BotRecord): IO[Unit] =
    if updated.name == existing.name then IO.unit
    else
      val defaultLeg =
        if updated.isDefault then
          nebflow.core.entity.AgentIdentityStore
            .writeDisplayName(nebflow.actor.MainBotIdentity.Name, updated.name)
            .attempt
            .flatMap {
              case Right(_) => IO.unit
              case Left(e) =>
                logger.warn(s"profile rename: agent.json displayName sync failed (non-fatal): ${e.getMessage}")
            }
        else IO.unit
      val soulLeg =
        nebflow.core.entity.AgentIdentityStore
          .touchBotSoulNameLine(updated.id, updated.name)
          .attempt
          .flatMap {
            case Right(_) => IO.unit
            case Left(e) =>
              logger.warn(s"profile rename: bot Soul name line sync failed (non-fatal): ${e.getMessage}")
          }
      defaultLeg *> soulLeg

  private def handleUpdateBot(ctx: RestApiCtx, store: BotStore, botId: String, req: Request[IO]): IO[Response[IO]] =
    req.as[Json].flatMap { body =>
      val c = body.hcursor
      val name = c.downField("name").as[Option[String]].toOption.flatten
      val avatar = c.downField("avatar").as[Option[BotAvatar]].toOption.flatten
      val intro = c.downField("intro").as[Option[String]].toOption.flatten
      val pluginsOpt = parseBotPlugins(c)
      val modelRefField = c.downField("modelRef")
      val modelRef =
        if modelRefField.succeeded then
          Some(modelRefField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty))
        else None
      val subagentModelRefField = c.downField("subagentModelRef")
      val subagentModelRef =
        if subagentModelRefField.succeeded then
          Some(subagentModelRefField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty))
        else None
      // 生效范围（作者令 2026-12-14 第二阶段）：只对 subagentModelRef 有意义——'new-only'
      // = 先把在跑子智能体会话钉在旧模型上再更新；'with-running' = 不钉（下一请求自然读到
      // 新值，今天已有的行为）。字段缺席 / 未改 subagentModelRef ⇒ 不钉。
      val subagentModelScopeField = c.downField("subagentModelScope")
      val parsedSubagentModelScope: Either[String, Option[String]] =
        if !subagentModelScopeField.succeeded then Right(None)
        else
          subagentModelScopeField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty) match
            case None => Right(None)
            case Some(raw) if raw == "new-only" || raw == "with-running" => Right(Some(raw))
            case Some(raw) => Left(s"Invalid subagentModelScope '$raw' — valid: new-only, with-running")
      // Bot 级思考（thinking-mode-gap 阶段 2 批）：字段在场才写（与 modelRef 同一
      // presence 纪律——缺席 = 不动存量）；null = 清空（跟随下层）。
      val mainThinkingField = c.downField("mainThinking")
      val mainThinking =
        if mainThinkingField.succeeded then mainThinkingField.as[Option[ThinkingConfig]].toOption else None
      val subagentThinkingField = c.downField("subagentThinking")
      val subagentThinking =
        if subagentThinkingField.succeeded then subagentThinkingField.as[Option[ThinkingConfig]].toOption else None
      val safetyModeField = c.downField("safetyMode")
      val parsedSafetyMode: Either[String, Option[Option[String]]] =
        if !safetyModeField.succeeded then Right(None)
        else
          safetyModeField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty) match
            case None => Right(Some(None))
            case Some(raw) =>
              SafetyMode.fromWire(raw) match
                case Some(m) => Right(Some(Some(SafetyMode.toString(m))))
                case None => Left(s"Invalid safetyMode '$raw' — valid: confirm-edits, auto-edits, auto-all")
      val avatarUrlField = c.downField("avatarUrl")
      val avatarUrl =
        if avatarUrlField.succeeded then
          Some(avatarUrlField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty))
        else None
      val avatarDataUrl =
        c.downField("avatarDataUrl").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
      val decodedAvatarBytes: Either[String, Option[Array[Byte]]] = avatarDataUrl match
        case Some(raw) => decodeAvatarDataUrl(raw).map(Some(_))
        case None => Right(None)
      val projectIds = parseProjectIds(c)
      // 动态头像 B1：字段在场才写（缺席 = 不动存量）；`null` = 清空形象。
      val parsedPet = parseBotPet(c)
      // #5146：Bot 默认执行器（缺席 = 不动存量；null = 清空跟随全局）。
      val parsedDefaultExecutor = parseBotDefaultExecutor(c)
      val validatedPluginsIO: IO[Either[String, Option[List[String]]]] = pluginsOpt match
        case Some(ps) => validateBotPlugins(ps).map(_.map(Some(_)))
        case None => IO.pure(Right(None))
      (parsedSafetyMode, decodedAvatarBytes, parsedPet, parsedSubagentModelScope, parsedDefaultExecutor) match
        case (Left(err), _, _, _, _) => BadRequest(Json.obj("error" -> err.asJson))
        case (_, Left(err), _, _, _) => BadRequest(Json.obj("error" -> err.asJson))
        case (_, _, Left(err), _, _) => BadRequest(Json.obj("error" -> err.asJson))
        case (_, _, _, Left(err), _) => BadRequest(Json.obj("error" -> err.asJson))
        case (_, _, _, _, Left(err)) => BadRequest(Json.obj("error" -> err.asJson))
        case (
              Right(safetyMode),
              Right(avatarBytesOpt),
              Right(pet),
              Right(subagentModelScope),
              Right(defaultExecutor)
            ) =>
          validatedPluginsIO.flatMap {
            case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
            case Right(validPlugins) =>
              // 钉在 store.update **之前**：窗口越窄越好（update 之后到钉值之间新到的请求
              // 会按新模型起跑，那是「仅新派发」语义本身的边界）。
              val pinRunning: IO[Int] =
                if subagentModelScope.contains("new-only") && subagentModelRef.isDefined then
                  store.get(botId).flatMap {
                    case Some(prev) => pinInFlightSubagentSessions(ctx, prev.id, prev.subagentModelRef)
                    case None => IO.pure(0)
                  }
                else IO.pure(0)
              val previousPluginsIO: IO[Option[List[String]]] = pluginsOpt match
                case Some(_) => store.get(botId).map(_.map(_.plugins))
                case None => IO.pure(None)
              previousPluginsIO.flatMap { prevPlugins =>
                pinRunning.flatMap { pinnedRunningCount =>
                  store
                    .update(
                      botId,
                      name = name,
                      avatar = avatar,
                      intro = intro,
                      plugins = validPlugins,
                      modelRef = modelRef,
                      subagentModelRef = subagentModelRef,
                      avatarUrl = avatarUrl,
                      projectIds = projectIds,
                      safetyMode = safetyMode,
                      mainThinking = mainThinking,
                      subagentThinking = subagentThinking,
                      pet = pet,
                      defaultExecutor = defaultExecutor
                    )
                    .flatMap {
                      case Right(bot) =>
                        val persistAvatarIO: IO[BotRecord] = avatarBytesOpt match
                          case Some(bytes) => store.writeBotAvatar(bot.id, bytes).map(_.getOrElse(bot))
                          case None => IO.pure(bot)
                        persistAvatarIO.flatMap { savedBot =>
                          syncBotRuntimeAfterUpdate(
                            ctx,
                            savedBot,
                            modelRefUpdated = modelRefField.succeeded,
                            pluginsUpdated = pluginsOpt.isDefined,
                            previousPlugins = prevPlugins
                          ) *> Ok(
                            Json.obj(
                              "bot" -> savedBot.asJson,
                              // 附加字段（作者令：卡上不显示在跑任务数量，数量只在这里）——
                              // 本次「仅新派发」真正钉住的在跑子智能体会话数。
                              "pinnedRunningCount" -> pinnedRunningCount.asJson
                            )
                          )
                        }
                      case Left(err) => NotFound(Json.obj("error" -> err.asJson))
                    }
                }
              }
          }
    }

  def routes(
    ctx: RestApiCtx,
    store: BotStore = BotStore.default,
    feishuRegisterFn: nebflow.social.FeishuScanBind.RegisterFn = nebflow.social.FeishuScanBind.sdkRegister
  ): HttpRoutes[IO] =
    import ctx.*
    val botFeishuScanBinds = new java.util.concurrent.ConcurrentHashMap[String, nebflow.social.FeishuScanBind]()
    def scanBindForBot(botId: String): nebflow.social.FeishuScanBind =
      botFeishuScanBinds.computeIfAbsent(
        botId,
        _ =>
          new nebflow.social.FeishuScanBind(
            root = PathUtil.dataRoot,
            registerFn = feishuRegisterFn,
            activate = store.get(botId).flatMap {
              case Some(freshBot) =>
                sharedResources.bridgeManager
                  .traverse_(m => nebflow.social.FeishuBridgePlugin.syncBot(m, PathUtil.dataRoot, freshBot))
              case None => IO.unit
            },
            persistFn = Some { saveBody =>
              store.list.flatMap { bots =>
                val isDef = bots.find(_.id == botId).exists(_.isDefault)
                IO.blocking(
                  nebflow.social.SocialChannels.saveForBot(PathUtil.dataRoot, botId, isDef, saveBody, bots).map(_ => ())
                )
              }
            }
          )
      )
    HttpRoutes.of[IO] {
      case req @ GET -> Root / "bots" =>
        withAuth(req) {
          store.list.flatMap(bots => Ok(Json.obj("bots" -> bots.asJson)))
        }

      case req @ GET -> Root / "bots" / "binding-audit" =>
        withAuth(req) {
          nebflow.core.BotProjectBindingAudit
            .scanStores(store, includeUnmountedCheck = true)
            .flatMap(report => Ok(report.asJson))
        }

      case req @ GET -> Root / "bots" / botId =>
        withAuth(req) {
          store.get(botId).flatMap {
            case Some(bot) => Ok(Json.obj("bot" -> bot.asJson))
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
          }
        }

      case req @ POST -> Root / "bots" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val c = body.hcursor
            val name = c.downField("name").as[String].getOrElse("")
            val avatar = c.downField("avatar").as[Option[BotAvatar]].toOption.flatten.getOrElse(BotAvatar())
            val intro = c.downField("intro").as[Option[String]].toOption.flatten.getOrElse("")
            val plugins = parseBotPlugins(c).getOrElse(Nil)
            val modelRef = c.downField("modelRef").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            val subagentModelRef =
              c.downField("subagentModelRef").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            // Bot 级思考（thinking-mode-gap 阶段 2 批）：缺省 None = 跟随下层。
            val mainThinking = c.downField("mainThinking").as[Option[ThinkingConfig]].toOption.flatten
            val subagentThinking = c.downField("subagentThinking").as[Option[ThinkingConfig]].toOption.flatten
            val rawSafetyMode =
              c.downField("safetyMode").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            val parsedSafetyMode: Either[String, Option[String]] = rawSafetyMode match
              case None => Right(None)
              case Some(raw) =>
                SafetyMode.fromWire(raw) match
                  case Some(m) => Right(Some(SafetyMode.toString(m)))
                  case None => Left(s"Invalid safetyMode '$raw' — valid: confirm-edits, auto-edits, auto-all")
            val projectIds = parseProjectIds(c).getOrElse(Nil)
            val avatarUrl = c.downField("avatarUrl").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            val avatarDataUrl =
              c.downField("avatarDataUrl").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            val decodedAvatarBytes: Either[String, Option[Array[Byte]]] = avatarDataUrl match
              case Some(raw) => decodeAvatarDataUrl(raw).map(Some(_))
              case None => Right(None)
            val parsedPet: Either[String, Option[BotPetConfig]] =
              c.downField("pet").as[Option[BotPetConfig]] match
                case Left(_) => Left("pet must be a pet config object")
                case Right(None) => Right(None)
                case Right(Some(cfg)) => cfg.validate.map(_ => Some(cfg))
            // #5146：Bot 默认执行器（可空 = 跟随全局默认）；未知/不可用 400。
            val parsedDefaultExecutor: Either[String, Option[String]] =
              parseBotDefaultExecutor(c).map(_.flatten)
            (parsedSafetyMode, decodedAvatarBytes, parsedPet, parsedDefaultExecutor) match
              case (Left(err), _, _, _) => BadRequest(Json.obj("error" -> err.asJson))
              case (_, Left(err), _, _) => BadRequest(Json.obj("error" -> err.asJson))
              case (_, _, Left(err), _) => BadRequest(Json.obj("error" -> err.asJson))
              case (_, _, _, Left(err)) => BadRequest(Json.obj("error" -> err.asJson))
              case (Right(safetyMode), Right(avatarBytesOpt), Right(pet), Right(defaultExecutor)) =>
                validateBotPlugins(plugins).flatMap {
                  case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                  case Right(validPlugins) =>
                    store
                      .create(
                        name = name,
                        avatar = avatar,
                        intro = intro,
                        plugins = validPlugins,
                        modelRef = modelRef,
                        subagentModelRef = subagentModelRef,
                        avatarUrl = avatarUrl,
                        projectIds = projectIds,
                        safetyMode = safetyMode,
                        mainThinking = mainThinking,
                        subagentThinking = subagentThinking,
                        pet = pet,
                        defaultExecutor = defaultExecutor
                      )
                      .flatMap {
                        case Right(bot) =>
                          val persistAvatarIO: IO[BotRecord] = avatarBytesOpt match
                            case Some(bytes) => store.writeBotAvatar(bot.id, bytes).map(_.getOrElse(bot))
                            case None => IO.pure(bot)
                          persistAvatarIO.flatMap { savedBot =>
                            val syncModel = savedBot.modelRef.map(_.trim).filter(_.nonEmpty) match
                              case Some(ref) =>
                                sharedResources.providerRegistry.getCandidateForRef(ref).flatMap {
                                  case Some(cand) =>
                                    val canonical = s"${cand.providerId}/${cand.model}"
                                    sessionStore.updateSessionModel(savedBot.sessionId, Some(canonical)) *>
                                      sharedResources.sessionModelOverrides.update(_ + (savedBot.sessionId -> cand))
                                  case None => IO.unit
                                }
                              case None => IO.unit
                            // 三修批①（canary 观察①）：创建即带插件 = 立即走与 PUT 列表变化
                            // 等同的「挂载 + 预置事件任务」腿（共用 syncBotPluginsAndPresetEvents）
                            // ——不再要求二次保存才出现任务/挂载。
                            val syncPlugins =
                              if savedBot.plugins.isEmpty then IO.unit
                              else syncBotPluginsAndPresetEvents(ctx, savedBot, presetEvents = true)
                            (sessionStore.getOrCreateSession(
                              savedBot.sessionId,
                              savedBot.name,
                              sessionKind = Some("bot")
                            ) *>
                              sessionStore.promoteToBotSession(savedBot.sessionId, savedBot.id, Some(savedBot.name)) *>
                              syncModel *>
                              syncPlugins).attempt *>
                              Ok(Json.obj("bot" -> savedBot.asJson))
                          }
                        case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                      }
                }
          }
        }

      case req @ (PUT | PATCH) -> Root / "bots" / botId =>
        withAuth(req) {
          handleUpdateBot(ctx, store, botId, req)
        }

      case req @ DELETE -> Root / "bots" / botId =>
        withAuth(req) {
          store.deleteChecked(botId).flatMap {
            case Right(bot) =>
              (Option(botFeishuScanBinds.remove(bot.id)).traverse_(_.cancelActive()) *>
                sharedResources.bridgeManager
                  .traverse_(m => nebflow.social.FeishuBridgePlugin.unregisterBot(m, bot.id)) *>
                IO.blocking(nebflow.social.SocialChannels.deleteBotChannels(PathUtil.dataRoot, bot.id)) *>
                sessionStore.deleteSession(bot.sessionId) *>
                sharedResources.sessionModelOverrides.update(_ - bot.sessionId) *>
                sharedResources.sessionThinkingOverrides.update(_ - bot.sessionId) *>
                wsHub.broadcast(
                  Json.obj(
                    "type" -> "botDeleted".asJson,
                    "id" -> bot.id.asJson,
                    "sessionId" -> bot.sessionId.asJson
                  )
                )).attempt.void *>
                Ok(Json.obj("ok" -> true.asJson, "id" -> botId.asJson))
            case Left("default_protected") =>
              Forbidden(Json.obj("error" -> "Cannot delete default bot".asJson))
            case Left(_) =>
              NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
          }
        }

      case req @ POST -> Root / "bots" / botId / "clear-history" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(bot) =>
              sessionStore.clearSessionHistory(bot.sessionId) *>
                wsHub.broadcast(
                  Json.obj(
                    "type" -> "sessionHistoryCleared".asJson,
                    "sessionId" -> bot.sessionId.asJson,
                    "botId" -> bot.id.asJson
                  )
                ) *>
                Ok(Json.obj("ok" -> true.asJson, "botId" -> bot.id.asJson, "sessionId" -> bot.sessionId.asJson))
          }
        }

      case req @ GET -> Root / "bots" / botId / "profile" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(bot) =>
              IO.blocking {
                val soul =
                  MemoryStore.loadEffectiveBotSoulMemory(botId, nebflow.actor.MainBotIdentity.Name).getOrElse("")
                val memory = MemoryStore.loadEffectiveBotMemoryIndex(botId).getOrElse("")
                (soul, memory)
              }.flatMap { case (soul, memory) =>
                Ok(
                  Json.obj(
                    "bot" -> bot.asJson,
                    "soul" -> soul.asJson,
                    "memory" -> memory.asJson,
                    "memoryMeta" -> MemoryIndexPayload.metaJson(memory)
                  )
                )
              }
          }
        }

      case req @ PUT -> Root / "bots" / botId / "profile" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(existing) =>
              req.as[Json].flatMap { body =>
                val c = body.hcursor
                val name = c.downField("name").as[Option[String]].toOption.flatten
                val avatar = c.downField("avatar").as[Option[BotAvatar]].toOption.flatten
                val intro = c.downField("intro").as[Option[String]].toOption.flatten
                val pluginsOpt = parseBotPlugins(c)
                val modelRefField = c.downField("modelRef")
                val modelRef =
                  if modelRefField.succeeded then
                    Some(modelRefField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty))
                  else None
                val subagentModelRefField = c.downField("subagentModelRef")
                val subagentModelRef =
                  if subagentModelRefField.succeeded then
                    Some(subagentModelRefField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty))
                  else None
                val safetyModeField = c.downField("safetyMode")
                val parsedSafetyMode: Either[String, Option[Option[String]]] =
                  if !safetyModeField.succeeded then Right(None)
                  else
                    safetyModeField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty) match
                      case None => Right(Some(None))
                      case Some(raw) =>
                        SafetyMode.fromWire(raw) match
                          case Some(m) => Right(Some(Some(SafetyMode.toString(m))))
                          case None => Left(s"Invalid safetyMode '$raw' — valid: confirm-edits, auto-edits, auto-all")
                val avatarUrlField = c.downField("avatarUrl")
                val avatarUrl =
                  if avatarUrlField.succeeded then
                    Some(avatarUrlField.as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty))
                  else None
                val projectIds = parseProjectIds(c)
                val soulOpt = c.downField("soul").as[Option[String]].toOption.flatten
                val memoryOpt = c.downField("memory").as[Option[String]].toOption.flatten
                // 动态头像 B1：资料卡浮层也可能改形象 —— 与 PUT /api/bots/:id 同一条纪律。
                val parsedPet = parseBotPet(c)
                // #5146：Bot 默认执行器（与 PUT /api/bots/:id 同一条校验/清空纪律）。
                val parsedDefaultExecutor = parseBotDefaultExecutor(c)
                val validatedPluginsIO: IO[Either[String, Option[List[String]]]] = pluginsOpt match
                  case Some(ps) => validateBotPlugins(ps).map(_.map(Some(_)))
                  case None => IO.pure(Right(None))
                (parsedSafetyMode, parsedPet, parsedDefaultExecutor) match
                  case (Left(err), _, _) => BadRequest(Json.obj("error" -> err.asJson))
                  case (_, Left(err), _) => BadRequest(Json.obj("error" -> err.asJson))
                  case (_, _, Left(err)) => BadRequest(Json.obj("error" -> err.asJson))
                  case (Right(safetyMode), Right(pet), Right(defaultExecutor)) =>
                    validatedPluginsIO.flatMap {
                      case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                      case Right(validPlugins) =>
                        val saveSoulIo: IO[Either[String, Unit]] = soulOpt match
                          case None => IO.pure(Right(()))
                          case Some(content) =>
                            MemoryStore
                              .saveBotSoulMemory(botId, content)
                              .as(Right(()))
                              .recover { case rej: MemoryWriteGate.Rejected => Left(rej.detail) }
                        val saveMemoryIo: IO[Either[(String, String), Unit]] = memoryOpt match
                          case None => IO.pure(Right(()))
                          case Some(content) =>
                            MemoryStore
                              .saveBotMemoryIndex(botId, content)
                              .as(Right(()))
                              .recover {
                                case rej: MemoryWriteGate.Rejected => Left((rej.code, rej.detail))
                                case e: IllegalArgumentException =>
                                  Left(
                                    (
                                      MemoryWriteGate.Code.IndexValidation,
                                      Option(e.getMessage).getOrElse("invalid botId")
                                    )
                                  )
                              }
                        // 2026-12-22：memory 腿先行。索引闸（格式/预算）是资料页保存最常见
                        // 的硬拒腿；旧序 soul 先写、memory 后拒会把 Soul 半套落盘（磁盘已变、
                        // 返回却 400）。先跑 memory 腿 ⇒ 拒 ⇒ 零落盘，Soul 与 Bot 字段原样。
                        saveMemoryIo.flatMap {
                          case Left((code, detail)) =>
                            BadRequest(
                              MemoryIndexPayload.rejectedFields(memoryOpt.getOrElse(""), code, detail)
                            )
                          case Right(_) =>
                            saveSoulIo.flatMap {
                              case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                              case Right(_) =>
                                val hasBotUpdate =
                                  name.isDefined || avatar.isDefined || intro.isDefined ||
                                    validPlugins.isDefined || modelRef.isDefined ||
                                    subagentModelRef.isDefined || safetyMode.isDefined ||
                                    avatarUrl.isDefined || projectIds.isDefined || pet.isDefined ||
                                    defaultExecutor.isDefined
                                val updateIo =
                                  if hasBotUpdate then
                                    store.update(
                                      botId,
                                      name = name,
                                      avatar = avatar,
                                      intro = intro,
                                      plugins = validPlugins,
                                      modelRef = modelRef,
                                      subagentModelRef = subagentModelRef,
                                      avatarUrl = avatarUrl,
                                      projectIds = projectIds,
                                      safetyMode = safetyMode,
                                      pet = pet,
                                      defaultExecutor = defaultExecutor
                                    )
                                  else IO.pure(Right(existing))
                                updateIo.flatMap {
                                  case Left(err) => NotFound(Json.obj("error" -> err.asJson))
                                  case Right(updatedBot) =>
                                    syncProfileRename(ctx, existing, updatedBot) *>
                                      syncBotRuntimeAfterUpdate(
                                        ctx,
                                        updatedBot,
                                        modelRefUpdated = modelRefField.succeeded,
                                        pluginsUpdated = pluginsOpt.isDefined,
                                        previousPlugins = Some(existing.plugins)
                                      ) *>
                                      IO.blocking {
                                        val soul =
                                          MemoryStore
                                            .loadEffectiveBotSoulMemory(botId, nebflow.actor.MainBotIdentity.Name)
                                            .getOrElse("")
                                        val memory = MemoryStore.loadEffectiveBotMemoryIndex(botId).getOrElse("")
                                        (soul, memory)
                                      }.flatMap { case (soul, memory) =>
                                        Ok(
                                          Json.obj(
                                            "bot" -> updatedBot.asJson,
                                            "soul" -> soul.asJson,
                                            "memory" -> memory.asJson,
                                            "memoryMeta" -> MemoryIndexPayload.metaJson(memory)
                                          )
                                        )
                                      }
                                }
                            }
                        }
                    }
              }
          }
        }

      case req @ GET -> Root / "bots" / botId / "soul" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(_) =>
              IO.blocking(MemoryStore.loadBotSoulMemory(botId).getOrElse("")).flatMap { content =>
                Ok(Json.obj("botId" -> botId.asJson, "content" -> content.asJson))
              }
          }
        }

      case req @ PUT -> Root / "bots" / botId / "soul" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(_) =>
              req.as[Json].flatMap { body =>
                val content = body.hcursor.downField("content").as[String].getOrElse("")
                MemoryStore
                  .saveBotSoulMemory(botId, content)
                  .flatMap(_ => Ok(Json.obj("ok" -> true.asJson, "botId" -> botId.asJson)))
                  .recoverWith { case rej: MemoryWriteGate.Rejected =>
                    BadRequest(Json.obj("error" -> rej.detail.asJson, "code" -> rej.code.toString.asJson))
                  }
              }
          }
        }

      case GET -> Root / "bots" / botId / "avatar" =>
        store.readBotAvatar(botId).flatMap {
          case None => NotFound(Json.obj("error" -> s"Avatar not found for bot: $botId".asJson))
          case Some(bytes) =>
            val isWebp = bytes.length >= 12 &&
              bytes(0) == 'R'.toByte && bytes(1) == 'I'.toByte && bytes(2) == 'F'.toByte && bytes(3) == 'F'.toByte &&
              bytes(8) == 'W'.toByte && bytes(9) == 'E'.toByte && bytes(10) == 'B'.toByte && bytes(11) == 'P'.toByte
            val mediaType =
              if isPngBytes(bytes) then MediaType.image.png
              else if isWebp then MediaType.image.webp
              else MediaType.image.jpeg
            IO.pure(
              Response[IO](Status.Ok)
                .withEntity(fs2.Stream.emits(bytes).covary[IO])
                .withContentType(`Content-Type`(mediaType))
                .putHeaders(Header.Raw(org.typelevel.ci.CIString("Cache-Control"), "private, max-age=300"))
            )
        }

      // 动态头像系统 B1：精灵表资源。**只放行** `BotPetConfig.ServedFiles` 白名单
      // （sheet.png / frames.json / actions.json）；白名单之外的一切形状（`../`、
      // 反斜杠、NUL、嵌套路径）一律 400。与 `GET .../avatar` 同口径：不带 auth
      // —— 前端 `<img>`/CSS 背景无法附 Authorization 头，字节靠不可猜的 botId 定位。
      case GET -> Root / "bots" / botId / "pet" / fileName =>
        if fileName.contains("..") || fileName.contains("\\") || fileName.contains('\u0000') then
          BadRequest(Json.obj("error" -> s"Illegal pet file name: $fileName".asJson))
        else if !BotPetConfig.ServedFiles.contains(fileName) then
          BadRequest(
            Json.obj(
              "error" -> s"Unknown pet file '$fileName' — allowed: ${BotPetConfig.ServedFiles.mkString(", ")}".asJson
            )
          )
        else
          store.readBotPetFile(botId, fileName).flatMap {
            case None => NotFound(Json.obj("error" -> s"Pet file not found for bot $botId: $fileName".asJson))
            case Some(bytes) =>
              val mediaType = if fileName.endsWith(".png") then MediaType.image.png else MediaType.application.json
              IO.pure(
                Response[IO](Status.Ok)
                  .withEntity(fs2.Stream.emits(bytes).covary[IO])
                  .withContentType(`Content-Type`(mediaType))
                  .putHeaders(Header.Raw(org.typelevel.ci.CIString("Cache-Control"), "private, no-cache"))
              )
          }

      // 越界 / 多段 pet 路径（`/bots/<id>/pet/../sheet.png` 等）—— 400，不落到别的域。
      case req @ GET -> _ if isBotPetPath(req.pathInfo) =>
        BadRequest(Json.obj("error" -> s"Illegal pet path: ${req.pathInfo.renderString}".asJson))

      // 动态头像系统 B1：写回精灵表 / 静态形象（pet-creator 插件用）。形态照头像 PUT：JSON
      // `{dataUrl}`（非 multipart），只收 PNG，上限 4MB。
      case req @ PUT -> Root / "bots" / botId / "pet" / "sheet.png" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(_) =>
              req.as[Json].flatMap { body =>
                val dataUrl = body.hcursor.downField("dataUrl").as[String].getOrElse("")
                decodePetSheetDataUrl(dataUrl) match
                  case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                  case Right(bytes) =>
                    store.writeBotPetSheet(botId, bytes).flatMap {
                      case Right(bot) => Ok(Json.obj("bot" -> bot.asJson))
                      case Left(err) => NotFound(Json.obj("error" -> err.asJson))
                    }
              }
          }
        }

      // 动态头像统一（2026-12-19）：静态形象写回（转发 / footer / 通知 / 导出等静态场景）。
      // 与 sheet.png 同一形态、同一份 updatedAt 版本 bump（`?v=<updatedAt>` 失效缓存）。
      case req @ PUT -> Root / "bots" / botId / "pet" / "static.png" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(_) =>
              req.as[Json].flatMap { body =>
                val dataUrl = body.hcursor.downField("dataUrl").as[String].getOrElse("")
                decodePetSheetDataUrl(dataUrl) match
                  case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                  case Right(bytes) =>
                    store.writeBotPetStatic(botId, bytes).flatMap {
                      case Right(bot) => Ok(Json.obj("bot" -> bot.asJson))
                      case Left(err) => NotFound(Json.obj("error" -> err.asJson))
                    }
              }
          }
        }

      case req @ PUT -> Root / "bots" / botId / "avatar" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(_) =>
              req.as[Json].flatMap { body =>
                val dataUrl = body.hcursor.downField("dataUrl").as[String].getOrElse("")
                decodeAvatarDataUrl(dataUrl) match
                  case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                  case Right(bytes) =>
                    store.writeBotAvatar(botId, bytes).flatMap {
                      case Right(bot) => Ok(Json.obj("bot" -> bot.asJson))
                      case Left(err) => NotFound(Json.obj("error" -> err.asJson))
                    }
              }
          }
        }

      case req @ DELETE -> Root / "bots" / botId / "avatar" =>
        withAuth(req) {
          store.clearBotAvatar(botId).flatMap {
            case Right(bot) => Ok(Json.obj("bot" -> bot.asJson))
            case Left(err) => NotFound(Json.obj("error" -> err.asJson))
          }
        }

      case req @ GET -> Root / "bots" / botId / "feishu" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(bot) =>
              val pName = nebflow.social.FeishuBridgePlugin.pluginNameFor(bot.id)
              for
                reg <- sharedResources.bridgeManager.fold(IO.pure(Set.empty[String]))(_.registeredNames)
                pluginOpt <- sharedResources.bridgeManager.fold(IO.pure(Option.empty[nebflow.bridge.BridgePlugin])) {
                  mgr =>
                    mgr.plugin(pName).flatMap {
                      case some @ Some(_) => IO.pure(some)
                      case None if bot.isDefault => mgr.plugin(nebflow.social.FeishuBridgePlugin.Name)
                      case None => IO.pure(None)
                    }
                }
                fbOpt = pluginOpt.collect { case fb: nebflow.social.FeishuBridgePlugin => fb }
                payload <- IO.blocking {
                  val base = nebflow.social.SocialChannels.botFeishuJson(PathUtil.dataRoot, bot.id, bot.isDefault, reg)
                  val conn = nebflow.social.FeishuBridgePlugin.connectionJsonForBot(
                    PathUtil.dataRoot,
                    bot.id,
                    bot.isDefault,
                    fbOpt
                  )
                  val connected = conn.hcursor.downField("connected").as[Boolean].getOrElse(false)
                  base.deepMerge(Json.obj("connected" -> connected.asJson, "connection" -> conn))
                }
                resp <- Ok(payload)
              yield resp
          }
        }

      case req @ (PUT | POST) -> Root / "bots" / botId / "feishu" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(bot) =>
              req.as[Json].flatMap { body =>
                store.list.flatMap { bots =>
                  IO.blocking(
                    nebflow.social.SocialChannels.saveForBot(PathUtil.dataRoot, bot.id, bot.isDefault, body, bots)
                  ).flatMap {
                    case Right(res) =>
                      sharedResources.bridgeManager
                        .traverse_(m => nebflow.social.FeishuBridgePlugin.syncBot(m, PathUtil.dataRoot, bot))
                        .start
                        .void *> Ok(res)
                    case Left(nebflow.social.SocialChannels.Failure.AppIdConflict(appId, cId, cName)) =>
                      Conflict(
                        Json.obj(
                          "error" -> s"该飞书 App ID ($appId) 已被 Bot「$cName」绑定，请先解绑或使用其他飞书应用".asJson,
                          "code" -> "feishu_app_id_conflict".asJson,
                          "conflictBotId" -> cId.asJson,
                          "conflictBotName" -> cName.asJson
                        )
                      )
                    case Left(nebflow.social.SocialChannels.Failure.InvalidField(f, r)) =>
                      BadRequest(
                        Json.obj(
                          "error" -> s"Invalid field '$f': $r".asJson,
                          "code" -> "invalid_field".asJson,
                          "field" -> f.asJson
                        )
                      )
                    case Left(nebflow.social.SocialChannels.Failure.SecretMode(f, r)) =>
                      Forbidden(
                        Json.obj(
                          "error" -> r.asJson,
                          "code" -> "secret_mode".asJson,
                          "field" -> f.asJson
                        )
                      )
                    case Left(nebflow.social.SocialChannels.Failure.UnknownChannel(id)) =>
                      BadRequest(Json.obj("error" -> s"Unknown channel: $id".asJson))
                    case Left(nebflow.social.SocialChannels.Failure.Io(r)) =>
                      InternalServerError(Json.obj("error" -> r.asJson, "code" -> "io_error".asJson))
                  }
                }
              }
          }
        }

      case req @ POST -> Root / "bots" / botId / "feishu" / "scan-bind" / "begin" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(bot) =>
              scanBindForBot(bot.id).begin().flatMap(Ok(_))
          }
        }

      case req @ GET -> Root / "bots" / botId / "feishu" / "scan-bind" / "status" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(bot) =>
              val scanId = req.params.getOrElse("scanId", "").trim
              if scanId.isEmpty then BadRequest(Json.obj("error" -> "scanId is required".asJson))
              else
                scanBindForBot(bot.id).status(scanId).flatMap {
                  case Some(j) => Ok(j)
                  case None => NotFound(Json.obj("error" -> s"Unknown scanId: $scanId".asJson))
                }
          }
        }

      case req @ DELETE -> Root / "bots" / botId / "feishu" =>
        withAuth(req) {
          store.get(botId).flatMap {
            case None => NotFound(Json.obj("error" -> s"Bot not found: $botId".asJson))
            case Some(bot) =>
              Option(botFeishuScanBinds.remove(bot.id)).traverse_(_.cancelActive()) *>
                IO.blocking(nebflow.social.SocialChannels.unbindForBot(PathUtil.dataRoot, bot.id)).flatMap {
                  case Left(err) =>
                    InternalServerError(Json.obj("error" -> err.toString.asJson))
                  case Right(()) =>
                    val clearLegacy =
                      if bot.isDefault then
                        sharedResources.bridgeManager.traverse_(_.unregister(nebflow.social.FeishuBridgePlugin.Name))
                      else IO.unit
                    clearLegacy *>
                      sharedResources.bridgeManager
                        .traverse_(m => nebflow.social.FeishuBridgePlugin.unregisterBot(m, bot.id)) *>
                      Ok(Json.obj("ok" -> true.asJson, "botId" -> bot.id.asJson))
                }
          }
        }

      case req @ GET -> Root / "onboarding" / "v2" =>
        withAuth(req) {
          for
            st <- BotOnboardingService.getState(PathUtil.dataRoot)
            defBot <- store.defaultBot
            configured <- nebflow.service.ConfigService.isConfigured.handleError(_ => false)
            userName <- IO.delay(
              MemoryStore.loadUserMemory.map(BotOnboardingService.extractUserNameFromMarkdown).getOrElse("")
            )
            resp <- Ok(
              Json.obj(
                "state" -> st.state.asJson,
                "profileSaved" -> st.profileSaved.asJson,
                "injectedSessionId" -> st.injectedSessionId.asJson,
                "botId" -> defBot.map(_.id).asJson,
                "botName" -> defBot.map(_.name).asJson,
                "userName" -> userName.asJson,
                "configured" -> configured.asJson
              )
            )
          yield resp
        }

      case req @ POST -> Root / "onboarding" / "v2" / "profile" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val c = body.hcursor
            val reqBotId = c.downField("botId").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            val botName = c.downField("botName").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            val userName = c.downField("userName").as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)
            for
              targetBot <- reqBotId match
                case Some(id) => store.get(id)
                case None => store.defaultBot
              updatedBotRes <- (targetBot, botName) match
                case (Some(b), Some(newName)) if newName != b.name =>
                  store.update(b.id, name = Some(newName))
                case (Some(b), _) =>
                  IO.pure(Right(b))
                case (None, _) =>
                  IO.pure(Left("Default bot not found"))
              resp <- updatedBotRes match
                case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                case Right(savedBot) =>
                  val saveUserIo = userName match
                    case Some(uName) =>
                      val nextMd = BotOnboardingService.upsertUserNameInMarkdown(MemoryStore.loadUserMemory, uName)
                      MemoryStore.saveUserMemory(nextMd)
                    case None => IO.unit
                  for
                    _ <- saveUserIo
                    _ <- sessionStore.promoteToBotSession(savedBot.sessionId, savedBot.id, Some(savedBot.name)).attempt
                    st <- BotOnboardingService.markProfileSaved(PathUtil.dataRoot)
                    finalUser <- IO.delay(
                      MemoryStore.loadUserMemory
                        .map(BotOnboardingService.extractUserNameFromMarkdown)
                        .getOrElse(userName.getOrElse(""))
                    )
                    r <- Ok(
                      Json.obj(
                        "ok" -> true.asJson,
                        "bot" -> savedBot.asJson,
                        "userName" -> finalUser.asJson,
                        "profileSaved" -> st.profileSaved.asJson,
                        "state" -> st.state.asJson
                      )
                    )
                  yield r
            yield resp
          }
        }

      case req @ POST -> Root / "onboarding" / "v2" / "done" =>
        withAuth(req) {
          BotOnboardingService.markDone(PathUtil.dataRoot).flatMap { st =>
            Ok(Json.obj("ok" -> true.asJson, "state" -> st.state.asJson))
          }
        }
    }

end BotRoutes
