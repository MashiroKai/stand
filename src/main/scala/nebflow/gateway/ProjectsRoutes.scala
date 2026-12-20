/* 从 RestApiRoutes 迁出(行为保持重构,2026-09-24)。 */
package nebflow.gateway

import cats.effect.{Deferred, IO}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.*
import nebflow.core.*
import nebflow.core.project.*
import nebflow.shared.PathUtil
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

/**
 * 项目域(projects,F 步 2026-09-24):原 RestApiRoutes.routes 巨型 match 的
 * /projects 全族 case(列表/归档/描述/卸载重挂/agent.md/git-graph/交付配置/
 * 变更队列等)迁入,经 RestApiRoutes.routes 级联挂载,各臂首段路径字面量与
 * 其余域互不重叠。
 */
private[gateway] object ProjectsRoutes:

  /** 交付配置下发 JSON（GET/PUT 共用；台账 #5608 2026-12-20 加 gateSource/gateBudgetMs/gateDurationMs）。 */
  private def deliveryConfigJson(config: DeliveryConfigStore.DeliveryConfig): Json =
    Json.obj(
      "version" -> config.version.asJson,
      "mode" -> config.mode.asJson,
      "developmentLine" -> config.developmentLine.asJson,
      "integrationLine" -> config.integrationLine.asJson,
      "protectedTargets" -> config.protectedTargets.asJson,
      "gateTier" -> config.gateTier.asJson,
      "gateSource" -> config.gateSource.asJson,
      "gateBudgetMs" -> config.gateBudgetMs.asJson,
      "gateDurationMs" -> config.gateDurationMs.asJson,
      "acceptCheck" -> config.acceptCheck.map(_.asJson).getOrElse(Json.Null),
      "mergeOnComplete" -> config.mergeOnComplete.asJson,
      "policyFileMissing" -> config.policyFileMissing.asJson,
      "policySearchedPaths" -> config.policySearchedPaths.asJson
    )

  /** 最近一次自动分档审计行 → 面板理由行 JSON（无 = null；台账 #5608）。 */
  private def gateDecisionJson(ev: TaskLedgerEvent): Json =
    Json.obj(
      "targetLine" -> ev.targetLine.map(_.asJson).getOrElse(Json.Null),
      "chosenTier" -> ev.chosenTier.map(_.asJson).getOrElse(Json.Null),
      "reason" -> ev.detail.map(_.asJson).getOrElse(Json.Null),
      "budgetMs" -> ev.budgetMs.map(_.asJson).getOrElse(Json.Null),
      "hardCapMs" -> ev.hardCapMs.map(_.asJson).getOrElse(Json.Null),
      "tierDurations" -> ev.tierDurations.map(_.asJson).getOrElse(Json.Null),
      "decidedAt" -> ev.at.asJson
    )

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] {
      // ── Project REST（前端 Project 面板数据源）──
      // 契约：
      //   GET /projects → 200 {projects:[{name, workspace, agentFile, description, createdAt}]}
      //                   （归档项目不在列——ProjectStore.list 源头过滤，迁移方案 v2 §6.1）
      //   GET/PUT /projects/<name>/agent.md → 200 {content} / {saved:true}
      //   POST /projects/<name>/archive → 200 {archived:true, archivedAt}（§6.1 显式人工
      //                   归档：仅 project.json 打标记，零删除零移动；幂等；单程无取消）
      //   POST /projects/<name>/description → 200 {saved:true[,unchanged:true]}（台账 #920
      //                   面板侧描述更新：body {description}，写穿 ProjectStore.updateDescription；
      //                   成功腿广播 projectDescriptionUpdated 帧，幂等腿不发帧）
      // 未挂载/不存在 → 404 {error}; 需 auth（withAuth）。
      // 注意：routes 挂载在 Router("/api" -> ...) 下，路径必须写相对段
      // （Root / "projects"），写 "api" 会双前缀 /api/api（QA P1②）。
      // ── Legacy workspace ledger view (read-only) ─────────────────────────
      // The managed-workspace mechanism is retired: no cleanup, no merge
      // requests, no baseline writes. This endpoint stays as the read face for
      // the recorded history the old mechanism left behind — rows render as
      // recorded, nothing is executed, resumed or cleaned.
      case req @ GET -> Root / "projects" / name / "workspaces" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              Conflict(Json.obj("error" -> "Remote workspace lifecycle is not available on this device".asJson))
            case Some(project) =>
              IO.blocking {
                val ws = os.Path(ProjectStore.brainWorkspace(project), PathUtil.dataRoot)
                val ledger = nebflow.core.delegate.WorkspaceLedger.default
                val repository = nebflow.core.delegate.WorkspaceLedger.repositoryKey(ws)
                val snapshot = ledger.snapshot
                Json.obj(
                  "revision" -> snapshot.revision.asJson,
                  "workspaces" -> snapshot.workspaces.filter(_.repository == repository).asJson,
                  "mergeRequests" -> snapshot.requests.filter(_.repository == repository).asJson,
                  "merger" -> snapshot.mergers.find(_.repository == repository).asJson,
                  "mergerInitialization" -> snapshot.mergers
                    .find(_.repository == repository)
                    .flatMap(m => snapshot.mergerBootstraps.get(m.delegateId))
                    .map(seed => Json.obj("status" -> seed.status.asJson, "error" -> seed.error.asJson))
                    .asJson,
                  "suggestions" -> Json.arr(),
                  "advisorError" -> Json.Null,
                  "facts" -> Json.obj(),
                  "cleanups" -> snapshot.cleanups.filter { case (id, _) =>
                    snapshot.workspaces.exists(w => w.id == id && w.repository == repository)
                  }.asJson
                )
              }.flatMap(Ok(_))
                .handleErrorWith(e => Conflict(Json.obj("error" -> e.getMessage.asJson)))
          }
        }

      // editor-auto-detect 批（2026-12-12）：下拉内容 = 自动探测到的本机编辑器
      // （`?refresh=1` 绕过 60s 缓存，供前端「重新检测」）；不再需要用户手输路径。
      case req @ GET -> Root / "project-open-apps" =>
        withAuth(req) {
          // 本机控制台门（作者 2026-12-16）：本机应用探测只对本机控制台开放；远端/局域网来源 403。
          LocalConsole.refuseUnlessLocal(req) {
            val force = req.uri.query.params.get("refresh").exists(v => v == "1" || v.equalsIgnoreCase("true"))
            IO.blocking(ProjectOpenApps.detect(force)).flatMap(apps => Ok(ProjectOpenApps.appsJson(apps)))
          }
        }

      // 原生图标（作者令 2026-12-12）：只按已探测到的 appId 查表返回本机应用的真实图标。
      // 路由不接收任何路径参数 ⇒ 不存在任意文件读取面；未探测到的 id 一律 404。
      case req @ GET -> Root / "project-open-apps" / id / "icon" =>
        withAuth(req) {
          LocalConsole.refuseUnlessLocal(req) {
            IO.blocking(
              ProjectOpenApps
                .detect()
                .find(_.id == id)
                .flatMap(ProjectOpenApps.iconBytes)
            ).flatMap {
              case None => NotFound()
              case Some((bytes, contentType)) =>
                IO.pure(
                  Response[IO](
                    status = Status.Ok,
                    headers = Headers(
                      org.http4s.headers.`Content-Type`(
                        if contentType == "image/svg+xml" then MediaType.image.`svg+xml` else MediaType.image.png
                      ),
                      "Cache-Control" -> "private, max-age=300"
                    ),
                    body = fs2.Stream.emits(bytes).covary[IO]
                  )
                )
            }
          }
        }

      case req @ POST -> Root / "projects" / name / "open-in-app" =>
        withAuth(req) {
          // 本机控制台门（作者 2026-12-16）：非本机来源拒绝且不读 body、不探测、不启动任何进程。
          LocalConsole.refuseUnlessLocal(req) {
            req.as[Json].flatMap { body =>
              val path = body.hcursor.get[String]("path").getOrElse("")
              val appId = body.hcursor.get[String]("app").getOrElse("")
              ProjectStore.list().flatMap { projects =>
                projects.find(_.name == name) match
                  case None => NotFound(Json.obj("error" -> "Project not found".asJson))
                  case Some(project) if !ProjectStore.isLocalDevice(project) =>
                    BadRequest(Json.obj("error" -> "Remote workspaces cannot be opened on the engine host".asJson))
                  case Some(project) =>
                    ProjectOpenApps.registeredPath(path, project.workspace) match
                      case Left(error) => BadRequest(Json.obj("error" -> error.asJson))
                      case Right(real) =>
                        // 只接受探测面里真实存在的 id（无手输路径 → 无第二套解析分支）。
                        ProjectOpenApps.detect().find(_.id == appId).toRight("Application is not available") match
                          case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
                          case Right(app) =>
                            IO.blocking(ProjectOpenApps.launch(app, real)).flatMap { result =>
                              // 进程起不来才是失败；GUI 启动器（explorer.exe / open / xdg-open）
                              // 本来就秒退，退出码只回传作诊断（作者 2026-12-14：「点了没反应」
                              // ——旧实现把 explorer 的 exit 1 当成 500 打回前端）。
                              if result.started then
                                Ok(
                                  Json.obj(
                                    "opened" -> true.asJson,
                                    "label" -> app.label.asJson,
                                    "exitCode" -> result.exitCode.asJson
                                  )
                                )
                              else
                                InternalServerError(
                                  Json.obj(
                                    "error" -> s"Could not open application: ${result.error.getOrElse("unknown")}".asJson
                                  )
                                )
                            }
              }
            }
          }
        }

      case req @ GET -> Root / "projects" =>
        withAuth(req) {
          (ProjectStore.listAll(), nebflow.core.BotStore.default.list)
            .parMapN { (all, bots) =>
              val projects = all.filterNot(pd => pd.archived.contains(true) || pd.unmounted.contains(true))
              def botFields(pd: nebflow.core.project.ProjectDef): List[(String, Json)] =
                val matching = bots.filter(b => b.projectIds.exists(ref => ProjectStore.matchesProjectRef(pd, ref)))
                List(
                  "botIds" -> matching.map(_.id).asJson,
                  "botNames" -> matching.map(_.name).asJson,
                  "bots" -> matching
                    .map(b => Json.obj("id" -> b.id.asJson, "name" -> b.name.asJson, "isDefault" -> b.isDefault.asJson))
                    .asJson
                )

              // unmount-console 面板批 2026-11-02：additive `unmounted` 数组——卸载态
              // 项目的可见去处（「已卸载」分组数据源；行形与 mounted 行同构 +
              // unmountedAt）。老前端忽略未知键零破坏；已归档项目仍不出列（归档保持
              // 单程语义，remount 也不复活）。
              val unmountedRows = all
                .filter(pd => pd.unmounted.contains(true) && !pd.archived.contains(true))
                .sortBy(pd => -(pd.unmountedAt.getOrElse(0L)))
                .map { pd =>
                  val base = List(
                    "id" -> ProjectStore.effectiveId(pd).asJson,
                    "name" -> pd.name.asJson,
                    "workspace" -> pd.workspace.asJson,
                    "agentFile" -> pd.agentFile.asJson,
                    "description" -> pd.description.asJson,
                    "createdAt" -> pd.createdAt.asJson,
                    "origin" -> pd.origin
                      .fold(Json.Null)(o => Json.obj("device" -> o.device.asJson, "path" -> o.path.asJson)),
                    "device" -> ProjectStore.effectiveDevice(pd).asJson,
                    // 去主机化批：与 mounted 行同构的 `local`（已卸载卡同一条判据）。
                    "local" -> ProjectStore.isLocalDevice(pd).asJson,
                    "unmountedAt" -> pd.unmountedAt.getOrElse(0L).asJson
                  )
                  Json.fromFields(base ++ botFields(pd))
                }
              Json.obj(
                "projects" -> projects.map { p =>
                  val base = List(
                    "id" -> ProjectStore.effectiveId(p).asJson,
                    "name" -> p.name.asJson,
                    "workspace" -> p.workspace.asJson,
                    "agentFile" -> p.agentFile.asJson,
                    "description" -> p.description.asJson,
                    "createdAt" -> p.createdAt.asJson,
                    // ui-device-faces 批（2026-10-10 · 设计稿 §6 后端②）：additive
                    // `origin{device,path}|null`（面C 徽标数据源；键名对齐 project.json
                    // 的 ProjectOrigin Codec）。老前端忽略未知键零破坏；存量项目（无
                    // origin 盘面）= 显式 null。
                    "origin" -> p.origin
                      .fold(Json.Null)(o => Json.obj("device" -> o.device.asJson, "path" -> o.path.asJson)),
                    // 台账 #913 ②（2026-10-26）：additive `device` —— workspace 所在
                    // 设备的**存储值**（"self" = 本机 / 对端 deviceId；判定单点 =
                    // ProjectStore.effectiveDevice）。显示名由前端按需解析（面板既有
                    // origin 徽标同域）；老前端忽略未知键零破坏。
                    "device" -> ProjectStore.effectiveDevice(p).asJson,
                    // 去主机化批（作者 2026-12-05 11:56 裁定②）：additive `local`
                    // ——「项目归属本机」的后端单点判据（ProjectStore.isLocalDevice，
                    // 与 effectiveDevice 同源）。前端只据此决定「在文件浏览器中打开」
                    // 钮渲不渲染（跨设备项目整枚不渲染）；前端禁自判（`device` 是
                    // effectiveDevice 归一值，本机项目上面是具体 selfDeviceId，
                    // 字面看不出本机/对端）。老前端忽略未知键零破坏。
                    "local" -> ProjectStore.isLocalDevice(p).asJson
                  )
                  Json.fromFields(base ++ botFields(p))
                }.asJson,
                "unmounted" -> unmountedRows.asJson,
                "dataRoot" -> PathUtil.dataRoot.toString.asJson
              )
            }
            .flatMap(Ok(_))
        }

      // POST /projects/<name>/archive — 归档（迁移方案 v2 §6.1）：显式人工动作唯一入口
      // （面板按钮/明确指令）。语义：仅 project.json 打归档标记（零删除零移动，workspace
      // 原样）；列表出口过滤（list 源头）→ 面板即时消失；startupMount 同源跳过 → 重启
      // 不自动挂载；运行中 ProjectActor/会话不强制拆除（registry 与 Mail 路由不受影响）。
      // 幂等：重复归档不重写。单程：本批无取消归档 API（手工删两键可恢复）。
      //
      // 项目级实时事件（tabrealtime 批 2026-09-17 · 作者裁定 (b) 方案 B / (e) 两身份事件）：
      // 成功分支经**既有** `wsHub.broadcast` 全连接广播一帧 `projectArchived`
      // （载荷逐字 §D-2：type / project / archivedAt；帧形由 ProjectActor.projectArchivedFrame
      // 单点生产）——与既有广播先例同族（:306 configUpdated / :1767 / :1792 / :1830），
      // 🔴 不自建第二套推送面、不改帧外壳语义。
      // 幂等重归档（已归档 → 不重写文件）同样返回 Right(at) ⇒ 同样发一帧，语义为
      // 「该项目的归档态此刻为真」；前端按名定点删除对「卡已不在」是 no-op（无重复渲染）。
      case req @ POST -> Root / "projects" / name / "archive" =>
        withAuth(req) {
          ProjectStore.archive(name).flatMap {
            case Left(err) => NotFound(Json.obj("error" -> err.asJson))
            case Right(at) =>
              // `*>`：先广播（IO[Unit]）再回响应（Ok(...) 本体已是 IO[Response]）
              wsHub.broadcast(ProjectActor.projectArchivedFrame(name, at)) *>
                Ok(Json.obj("archived" -> true.asJson, "archivedAt" -> at.asJson))
          }
        }

      // POST /projects/<name>/unmount — 控制台「取消加载」按钮的引擎缝（unmount-console
      // 面板批 2026-11-02）：与编排侧 Project 工具 `action="unmount"` **同一条引擎通路**
      // （同一单点 ProjectUnmount.unmount、同一保护顺序 停飞→摘面→零删除——禁两套行为）。
      // 契约：
      //   · 需 auth（withAuth）；零 body；
      //   · Left（不存在/未挂载/排空超时中止）→ 404 {"error": "<可行动文案>"}（本文件
      //     族惯例——文案自带「重试安全/挂载面零触碰」语义）；
      //   · Right(report) → 200 {project, chainsCancelled, nodesCancelled, sessionsCancelled,
      //     delegatesCancelled, unmountedAt, alreadyUnmounted}（确认卡后续态与审计对账面）；
      //   · 成功腿已由 ProjectUnmount 内部广播 projectUnmounted 帧（前端定点退场 +
      //     落「已卸载」分组）并追加 flow-map-events.jsonl 审计行（actor=console）。
      case req @ POST -> Root / "projects" / name / "unmount" =>
        withAuth(req) {
          ProjectUnmount
            .unmount(name, ctx.sharedResources.agentRegistry, json => ctx.wsHub.broadcast(json), actor = "console")
            .flatMap {
              case Left(err) => NotFound(Json.obj("error" -> err.asJson))
              case Right(r) =>
                Ok(
                  Json.obj(
                    "project" -> r.project.asJson,
                    "chainsCancelled" -> r.chainsCancelled.asJson,
                    "nodesCancelled" -> r.nodesCancelled.asJson,
                    "sessionsCancelled" -> r.sessionsCancelled.asJson,
                    "delegatesCancelled" -> r.delegatesCancelled.asJson,
                    "unmountedAt" -> r.unmountedAt.asJson,
                    "alreadyUnmounted" -> r.alreadyUnmounted.asJson
                  )
                )
            }
        }

      // POST /projects/<name>/remount — 控制台「已卸载」分组「重新加载」按钮的引擎缝
      // （unmount-console 面板批 2026-11-02）：与编排侧 Project 工具 `action="remount"`
      // 同一条引擎通路（同一单点 ProjectRemount.remount：校验盘面定义→摘卸载标记→挂载）。
      // rootSessionId = 真顶层根——ensureActiveAgentSession(MainBotIdentity.Name) 与
      // GatewayMain.startupMount **同一唯一真源**（幂等：boot 已补建 ⇒ 现查返回同会话），
      // 🔴 不自造占位根（freshinstall-rootsessionid 红线）。契约：
      //   · 需 auth；Left（不存在/已归档/挂载失败）→ 404 {"error"}；
      //   · Right(report) → 200 {project, remountedAt, alreadyMounted}；成功腿已广播
      //     projectRemounted 帧（前端定点恢复卡片）+ 追加 project-remounted 审计行。
      case req @ POST -> Root / "projects" / name / "remount" =>
        withAuth(req) {
          ctx.sessionStore.ensureActiveAgentSession(MainBotIdentity.Name).flatMap { root =>
            ProjectRemount
              .remount(
                name,
                ctx.sharedResources.actorSystem,
                ctx.sharedResources,
                root.id,
                Some((json: Json) => ctx.wsHub.broadcast(json)),
                actor = "console"
              )
              .flatMap {
                case Left(err) => NotFound(Json.obj("error" -> err.asJson))
                case Right(r) =>
                  Ok(
                    Json.obj(
                      "project" -> r.project.asJson,
                      "remountedAt" -> r.remountedAt.asJson,
                      "alreadyMounted" -> r.alreadyMounted.asJson
                    )
                  )
              }
          }
        }

      // GET /projects/<name>/inflight — 在飞工作计数（unmount-console 面板批
      // 2026-11-02）：控制台「取消加载」确认卡的数据源——点卸载前如实展示「几条链/
      // 几个节点/几个会话」。只读面（零副作用）：计数判据与 ProjectUnmount.stopInFlight
      // 的取消靶集合同源（单点 = ProjectUnmount.inFlight）。未挂载/不存在 → 404。
      case req @ GET -> Root / "projects" / name / "inflight" =>
        withAuth(req) {
          ProjectUnmount.inFlight(name, ctx.sharedResources.agentRegistry).flatMap {
            case None => NotFound(Json.obj("error" -> s"project '$name' not mounted".asJson))
            case Some(f) =>
              Ok(
                Json.obj(
                  "project" -> f.project.asJson,
                  "chains" -> f.chains.asJson,
                  "runningNodes" -> f.runningNodes.asJson,
                  "dispatcherSessions" -> f.dispatcherSessions.asJson,
                  "delegateSessions" -> f.delegateSessions.asJson,
                  "total" -> f.total.asJson
                )
              )
          }
        }

      case req @ POST -> Root / "projects" / name / "branch-merges" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val taskId = body.hcursor.get[String]("taskId").getOrElse("").trim
            val worktreeId = body.hcursor.get[String]("worktreeId").getOrElse("").trim
            val confirmed = body.hcursor.get[Boolean]("confirmed").getOrElse(false)
            val requestApproval = body.hcursor.get[Boolean]("requestApproval").getOrElse(false)
            val isMobile = body.hcursor.get[String]("clientType").toOption.exists(_.equalsIgnoreCase("mobile"))
            val requestedSession = body.hcursor.get[String]("sessionId").toOption.map(_.trim).filter(_.nonEmpty)
            if taskId.isEmpty || worktreeId.isEmpty then
              BadRequest(Json.obj("error" -> "taskId and worktreeId are required".asJson))
            else
              ProjectStore.load(name).flatMap {
                case None => NotFound(Json.obj("error" -> "Project not found".asJson))
                case Some(project) if !ProjectStore.isLocalDevice(project) =>
                  Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
                case Some(project) =>
                  IO.blocking {
                    val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                    val regPath = ws.resolve(s".stand/registry/$worktreeId.json")
                    if !java.nio.file.Files.isRegularFile(regPath) then Left("registered worktree not found")
                    else
                      val reg =
                        io.circe.parser.parse(java.nio.file.Files.readString(regPath)).toOption.flatMap(_.asObject)
                      val task = reg.flatMap(_("task_id")).flatMap(_.asString)
                      if !task.contains(taskId) then Left("task/worktree registration mismatch")
                      else
                        val branch = reg.flatMap(_("branch")).flatMap(_.asString).getOrElse("")
                        val baseFallback = reg.flatMap(_("base_ref")).flatMap(_.asString)
                        DeliveryMergeCoordinator.resolvePolicy(ws, baseFallback).flatMap { policy =>
                          val source =
                            new ProcessBuilder("git", "-C", ws.toString, "rev-parse", s"refs/heads/$branch^{commit}")
                              .redirectErrorStream(true)
                              .start()
                          val sha = new String(
                            source.getInputStream.readAllBytes(),
                            java.nio.charset.StandardCharsets.UTF_8
                          ).trim
                          if source.waitFor() != 0 || sha.isEmpty then Left("source branch unavailable")
                          else Right((ws, branch, sha, policy))
                        }
                  }.flatMap {
                    case Left(error) => BadRequest(Json.obj("error" -> error.asJson))
                    case Right((ws, branch, sha, policy)) =>
                      val target = policy.integrationLine
                      val isProtected = DeliveryMergeCoordinator.matchesProtected(target, policy.protectedTargets)
                      // #5336-M2：acceptCheck 缺失 / 仅 manifest-only ⇒ 显式 gate_not_configured，不静默。
                      val gateRes = DeliveryQueueDriver.resolveGateCommand(ws, policy)
                      def runAccept(): DeliveryMergeCoordinator.Result =
                        gateRes.command match
                          case None =>
                            DeliveryMergeCoordinator.Result(
                              "gate_not_configured",
                              None,
                              gateRes.warning.getOrElse("GATE_NOT_CONFIGURED: acceptCheck missing")
                            )
                          case Some(cmd) =>
                            val ev = DeliveryMergeCoordinator.DeliveryAccepted(
                              taskId,
                              worktreeId,
                              name,
                              sha,
                              branch,
                              target,
                              "author",
                              policy.version
                            )
                            DeliveryMergeCoordinator.accept(ws, ev, gateCommand = Some(cmd))
                      if isProtected || isMobile || requestApproval then
                        val hubIO = Option(ctx.sharedResources)
                          .flatMap(r => Option(r.interactionHubRef))
                          .map(_.get)
                          .getOrElse(IO.pure(None))
                        hubIO.flatMap {
                          case None =>
                            Conflict(
                              Json.obj(
                                "status" -> "approval_required".asJson,
                                "target" -> target.asJson,
                                "detail" -> s"author confirmation card requested for $branch -> $target (interaction hub offline)".asJson
                              )
                            )
                          case Some(hub) =>
                            for
                              deferred <- Deferred[IO, Boolean]
                              rid = s"branch-merge-${java.util.UUID.randomUUID().toString.take(12)}"
                              rootId <- requestedSession match
                                case Some(sid) => IO.pure(sid)
                                case None =>
                                  Option(ctx.sharedResources.agentRegistry)
                                    .map(
                                      _.get.map(
                                        _.values
                                          .find(_.kind == nebflow.actor.AgentKind.Root)
                                          .map(_.sessionId)
                                          .getOrElse("main")
                                      )
                                    )
                                    .getOrElse(IO.pure("main"))
                              cardPayload = Json.obj(
                                "type" -> "permission".asJson,
                                "tool" -> "branch_merge".asJson,
                                "summary" -> s"作者确认合入分支 $branch → $target（任务 #$taskId / 工作树 $worktreeId）".asJson,
                                "branch" -> branch.asJson,
                                "target" -> target.asJson,
                                "taskId" -> taskId.asJson,
                                "worktreeId" -> worktreeId.asJson,
                                "protected" -> isProtected.asJson
                              )
                              _ <- hub ! InteractionHubCommand.Request(
                                InteractionRequest(
                                  requestId = rid,
                                  kind = InteractionKind.Permission,
                                  payload = cardPayload,
                                  reply = InteractionReply.PermissionReply(deferred),
                                  rootSessionId = rootId,
                                  sourceAgent = "project-merge",
                                  sourceSession = s"project:$name"
                                )
                              )
                              _ <- deferred.get.flatMap { approved =>
                                if approved then IO.blocking(runAccept()).void else IO.unit
                              }.start
                              resp <- Accepted(
                                Json.obj(
                                  "status" -> "approval_requested".asJson,
                                  "requestId" -> rid.asJson,
                                  "target" -> target.asJson
                                )
                              )
                            yield resp
                        }
                      else if !confirmed then
                        BadRequest(Json.obj("error" -> "confirmation required before executing merge".asJson))
                      else
                        IO.blocking(runAccept()).flatMap { result =>
                          Ok(
                            Json.obj(
                              "status" -> result.status.asJson,
                              "mergeSha" -> result.mergeSha.asJson,
                              "detail" -> result.detail.asJson,
                              "conflictFiles" -> result.conflictFiles.asJson,
                              "testNames" -> result.testNames.asJson
                            )
                          )
                        }
                  }
              }
          }
        }

      case req @ GET -> Root / "projects" / name / "branch-merges" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
            case Some(project) =>
              IO.blocking {
                val root = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                val registryDir = root.resolve(".stand/registry")
                val eventsFile = registryDir.resolve("delivery-events.jsonl")
                val historyByWt: Map[String, List[Json]] =
                  if java.nio.file.Files.isRegularFile(eventsFile) then
                    java.nio.file.Files
                      .readAllLines(eventsFile, java.nio.charset.StandardCharsets.UTF_8)
                      .toArray
                      .toList
                      .flatMap(raw => io.circe.parser.parse(raw.toString).toOption)
                      .groupBy(_.hcursor.get[String]("worktreeId").getOrElse(""))
                      .view
                      .mapValues(_.takeRight(5).reverse)
                      .toMap
                  else Map.empty
                val rows =
                  if java.nio.file.Files.isDirectory(registryDir) then
                    val stream = java.nio.file.Files.list(registryDir)
                    try
                      stream.toArray
                        .map(_.asInstanceOf[java.nio.file.Path])
                        .filter(_.toString.endsWith(".json"))
                        .toList
                        .flatMap { path =>
                          io.circe.parser.parse(java.nio.file.Files.readString(path)).toOption.flatMap(_.asObject).map {
                            obj =>
                              val branch = obj("branch").flatMap(_.asString).getOrElse("")
                              val state = obj("state").flatMap(_.asString).getOrElse("active")
                              val worktreeId =
                                obj("wt").flatMap(_.asString).getOrElse(path.getFileName.toString.stripSuffix(".json"))
                              val policy =
                                DeliveryMergeCoordinator.resolvePolicy(root, obj("base_ref").flatMap(_.asString))
                              val integration = policy
                                .map(_.integrationLine)
                                .getOrElse(obj("base_ref").flatMap(_.asString).getOrElse("main"))
                              val isProtected = policy
                                .exists(p => DeliveryMergeCoordinator.matchesProtected(integration, p.protectedTargets))
                              def gitCount(args: List[String]): Option[Int] =
                                val proc = new ProcessBuilder(("git" :: "-C" :: root.toString :: args)*)
                                  .redirectErrorStream(true)
                                  .start()
                                val out = new String(
                                  proc.getInputStream.readAllBytes(),
                                  java.nio.charset.StandardCharsets.UTF_8
                                ).trim
                                if proc.waitFor() == 0 then out.toIntOption else None
                              val ahead =
                                if branch.nonEmpty then
                                  gitCount(List("rev-list", "--count", s"$integration..$branch")).getOrElse(0)
                                else 0
                              val behind =
                                if branch.nonEmpty then
                                  gitCount(List("rev-list", "--count", s"$branch..$integration")).getOrElse(0)
                                else 0
                              val canMerge =
                                Set("active", "ready_to_merge", "awaiting_acceptance", "branch_only", "needs_approval")
                                  .contains(state) &&
                                  branch.nonEmpty && ahead > 0
                              Json.obj(
                                "worktreeId" -> worktreeId.asJson,
                                "taskId" -> obj("task_id").getOrElse(Json.Null),
                                "branch" -> branch.asJson,
                                "status" -> state.asJson,
                                "integrationLine" -> integration.asJson,
                                "ahead" -> ahead.asJson,
                                "behind" -> behind.asJson,
                                "mergeSha" -> obj("merge_commit").getOrElse(Json.Null),
                                "reason" -> obj("merge_error").getOrElse(Json.Null),
                                "conflictFiles" -> obj("conflict_files").getOrElse(Json.arr()),
                                "protected" -> Json.fromBoolean(isProtected),
                                "canMerge" -> Json.fromBoolean(canMerge),
                                "history" -> Json.fromValues(historyByWt.getOrElse(worktreeId, Nil))
                              )
                          }
                        }
                    finally stream.close()
                  else Nil
                Json.obj("branches" -> Json.fromValues(rows))
              }.flatMap(Ok(_))
          }
        }

      case req @ POST -> Root / "projects" / name / "changes" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val taskId = body.hcursor.get[String]("taskId").getOrElse("").trim
            val worktreeId = body.hcursor.get[String]("worktreeId").getOrElse("").trim
            val targetRef = body.hcursor.get[String]("targetRef").getOrElse("feat/base").trim
            val sourceBranch = body.hcursor.get[String]("sourceBranch").getOrElse("").trim
            val sourceSha = body.hcursor.get[String]("sourceSha").getOrElse("").trim
            val specId = body.hcursor.get[String]("specId").getOrElse("GIT-HANDOFF-01").trim
            val idempotencyKey =
              body.hcursor.get[String]("idempotencyKey").getOrElse(s"$taskId:$worktreeId:$sourceSha").trim
            val originDevice = body.hcursor.get[String]("originDevice").getOrElse("local").trim
            val noteOpt = body.hcursor.get[String]("note").toOption.map(_.trim).filter(_.nonEmpty)
            if taskId.isEmpty || worktreeId.isEmpty || sourceBranch.isEmpty || sourceSha.isEmpty then
              BadRequest(Json.obj("error" -> "taskId, worktreeId, sourceBranch, and sourceSha are required".asJson))
            else
              ProjectStore.load(name).flatMap {
                case None => NotFound(Json.obj("error" -> "Project not found".asJson))
                case Some(project) if !ProjectStore.isLocalDevice(project) =>
                  Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
                case Some(project) =>
                  IO.blocking {
                    val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                    val input = ChangeAcceptanceEngine.SubmitInput(
                      repoId = name,
                      project = name,
                      taskId = taskId,
                      worktreeId = worktreeId,
                      originDevice = originDevice,
                      workspaceId = ws.toString,
                      targetRef = targetRef,
                      sourceBranch = sourceBranch,
                      sourceSha = sourceSha,
                      specId = specId,
                      constraints =
                        List(ChangeQueueModels.ConstraintAssertion(specId, s"$specId-default", s"spec:$specId")),
                      idempotencyKey = idempotencyKey,
                      note = noteOpt
                    )
                    ChangeAcceptanceEngine.submitChange(ws, input)
                  }.flatMap {
                    case Left(err) => Conflict(Json.obj("error" -> err.asJson))
                    case Right(ack) =>
                      Accepted(
                        Json.obj(
                          "protocolVersion" -> 1.asJson,
                          "changeId" -> ack.change.changeId.asJson,
                          "revision" -> ack.change.currentRevision.asJson,
                          "status" -> ack.change.status.value.asJson,
                          "reasonCode" -> ack.change.reasonCode.asJson,
                          "idempotentReplay" -> ack.idempotentReplay.asJson,
                          "enqueued" -> ack.enqueued.asJson
                        )
                      )
                  }
              }
          }
        }

      case req @ GET -> Root / "projects" / name / "changes" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
            case Some(project) =>
              IO.blocking {
                val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                val targetFilter = req.params.get("target").map(ChangeAcceptanceEngine.normalizeFullRef)
                val store = new ChangeQueueStore(ws)
                val items = store
                  .listChanges()
                  .filter(c => targetFilter.forall(_ == c.targetRef))
                  .flatMap(c => ChangeAcceptanceEngine.statusOf(ws, c.changeId))
                Json.obj(
                  "protocolVersion" -> 1.asJson,
                  "baselineRef" -> "refs/heads/feat/base".asJson,
                  "changes" -> items.asJson
                )
              }.flatMap(Ok(_))
          }
        }

      case req @ GET -> Root / "projects" / name / "changes" / changeId =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
            case Some(project) =>
              IO.blocking {
                val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                ChangeAcceptanceEngine.statusOf(ws, changeId)
              }.flatMap {
                case None => NotFound(Json.obj("error" -> s"Change $changeId not found".asJson))
                case Some(resp) => Ok(resp.asJson)
              }
          }
        }

      case req @ POST -> Root / "projects" / name / "changes" / changeId / "cancel" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
            case Some(project) =>
              IO.blocking {
                val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                ChangeAcceptanceEngine.cancelChange(ws, changeId)
              }.flatMap {
                case Left(err) => Conflict(Json.obj("error" -> err.asJson))
                case Right(ch) =>
                  Ok(
                    Json.obj(
                      "changeId" -> ch.changeId.asJson,
                      "status" -> ch.status.value.asJson,
                      "reasonCode" -> ch.reasonCode.asJson
                    )
                  )
              }
          }
        }

      case req @ POST -> Root / "projects" / name / "changes" / changeId / "approve" =>
        withAuth(req) {
          req.as[Json].attempt.flatMap { bodyOrErr =>
            val body = bodyOrErr.getOrElse(Json.obj())
            ProjectStore.load(name).flatMap {
              case None => NotFound(Json.obj("error" -> "Project not found".asJson))
              case Some(project) if !ProjectStore.isLocalDevice(project) =>
                Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
              case Some(project) =>
                IO.blocking {
                  val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                  ChangeAcceptanceEngine.statusOf(ws, changeId) match
                    case None => Left(("NOT_FOUND", s"Change $changeId not found"))
                    case Some(st) if !st.allowedActions.contains("approve") =>
                      Left(("APPROVAL_NOT_ALLOWED", s"Action approve is not allowed in status ${st.status}"))
                    case Some(st) =>
                      val candidateSha = body.hcursor
                        .get[String]("candidateSha")
                        .toOption
                        .map(_.trim)
                        .filter(_.nonEmpty)
                        .getOrElse(st.candidateSha.getOrElse(st.sourceSha))
                      val policyVersion = body.hcursor
                        .get[Int]("policyVersion")
                        .toOption
                        .orElse(st.policyVersion)
                        .getOrElse(1)
                      val approvedBy = body.hcursor
                        .get[String]("approvedBy")
                        .toOption
                        .map(_.trim)
                        .filter(_.nonEmpty)
                        .getOrElse("operator")
                      ChangeAcceptanceEngine.approveCandidate(
                        ws,
                        changeId,
                        candidateSha,
                        policyVersion,
                        approvedBy
                      ) match
                        case Left(err) => Left(("CONFLICT", err))
                        case Right(_) => Right(ChangeAcceptanceEngine.statusOf(ws, changeId))
                }.flatMap {
                  case Left(("NOT_FOUND", msg)) => NotFound(Json.obj("error" -> msg.asJson))
                  case Left((_, msg)) => Conflict(Json.obj("error" -> msg.asJson))
                  case Right(Some(updated)) => Ok(updated.asJson)
                  case Right(None) => NotFound(Json.obj("error" -> s"Change $changeId not found".asJson))
                }
            }
          }
        }

      case req @ POST -> Root / "projects" / name / "changes" / changeId / "bypass" =>
        withAuth(req) {
          Forbidden(
            Json.obj(
              "error" -> "POLICY_FORBIDDEN".asJson,
              "changeId" -> changeId.asJson,
              "reason" -> "策略禁止：不授予绕过测试的权限".asJson
            )
          )
        }

      case req @ GET -> Root / "projects" / name / "cleanup-plan" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
            case Some(project) =>
              IO.blocking {
                val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                ChangeAcceptanceEngine.planCleanup(ws, name)
              }.flatMap(plan => Ok(plan.asJson))
          }
        }

      // ── 交付配置面板（#4801 批 2026-12-14）：branch-policy.json 的面板读写面 ──
      // GET /projects/<name>/delivery-config
      //   → 200 {config:{version,mode,developmentLine,integrationLine,protectedTargets,
      //             gateTier,gateSource,gateBudgetMs,gateDurationMs,acceptCheck,mergeOnComplete},
      //             numbers:{branches,worktrees,readAt}（数字 = git 实读快照）,
      //             branches:[本地分支名]（GitWorktrees.branchTips；非本机项目为空）,
      //             currentBranch:当前 git 分支名或 null（GitWorktrees.currentBranch；未知/非 git 为 null）,
      //             gateCandidates:[{source,label,command}]（门禁候选，按来源；非本机项目为空）,
      //             gateTiers:[{tier,label,command,present}]（约定名推导三档候选，台账 #5608；
      //             present=false = 未识别出，如实缺档）,
      //             gateTierDecision:{targetLine,chosenTier,reason,budgetMs,hardCapMs,
      //             tierDurations,decidedAt}|null（最近一次自动分档审计行，台账 #5608）}
      // PUT /projects/<name>/delivery-config  body {expectedVersion, mode?, developmentLine?,
      //   integrationLine?, acceptCheck?, protectedTargets?, gateTier?, gateSource?, gateBudgetMs?}
      //   → 200 {saved:true, config} / 400 {error:人话}（缺 expectedVersion / protectedTargets
      //   形状非法 / gateTier·gateSource 值域外）/ 409 {error:人话}
      //   校验 = DeliveryConfigStore（CAS + A→B 门禁校验 + protectedTargets 归一/拒绝 +
      //   gateSource 三态，台账 #5608）；protectedTargets / 档位三元组均追加式可选：
      //   请求体不带该字段时保持原值不动。
      //   成功后 DeliveryNotify 推责任 Bot（0 命中升级 Nebula），异步发射、不拖垮响应。
      case req @ GET -> Root / "projects" / name / "delivery-config" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
            case Some(project) =>
              IO.blocking {
                val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                val config = DeliveryConfigStore.read(ws)
                val wsock = os.Path(ws)
                val numbers = Json.obj(
                  "branches" -> nebflow.core.GitWorktrees.branchTips(wsock).map(_.size).getOrElse(0).asJson,
                  "worktrees" -> nebflow.core.GitWorktrees.worktreeList(wsock).size.asJson,
                  "readAt" -> java.time.Instant.now().toString.asJson
                )
                val branches = DeliveryConfigHints.branchNamesFor(project, ws)
                val currentBranch = nebflow.core.GitWorktrees.currentBranch(wsock)
                val gateCandidates = DeliveryConfigHints.gateCandidatesFor(project, ws)
                val gateTiers = DeriveGateCandidates.deriveCandidates(ws).values.toList
                val gateTierDecision = TaskLedgerStore.open().readLatestGateTierDecision(name)
                (config, numbers, branches, currentBranch, gateCandidates, gateTiers, gateTierDecision)
              }.flatMap {
                case (Left(err), _, _, _, _, _, _) => Conflict(Json.obj("error" -> err.asJson))
                case (Right(config), numbers, branches, currentBranch, gateCandidates, gateTiers, gateTierDecision) =>
                  Ok(
                    Json.obj(
                      "config" -> deliveryConfigJson(config),
                      "numbers" -> numbers,
                      "branches" -> branches.asJson,
                      "currentBranch" -> currentBranch.asJson,
                      "gateCandidates" -> gateCandidates.map { c =>
                        Json.obj(
                          "source" -> c.source.asJson,
                          "label" -> c.label.asJson,
                          "command" -> c.command.asJson
                        )
                      }.asJson,
                      "gateTiers" -> gateTiers.map { t =>
                        Json.obj(
                          "tier" -> t.tier.asJson,
                          "label" -> t.label.asJson,
                          "command" -> t.command.map(_.asJson).getOrElse(Json.Null),
                          "present" -> t.present.asJson
                        )
                      }.asJson,
                      "gateTierDecision" -> gateTierDecision.map(gateDecisionJson).getOrElse(Json.Null)
                    )
                  )
              }
          }
        }

      case req @ PUT -> Root / "projects" / name / "delivery-config" =>
        withAuth(req) {
          req.as[Json].attempt.flatMap { bodyOrErr =>
            val body = bodyOrErr.getOrElse(Json.obj())
            val expectedVersion = body.hcursor.get[Int]("expectedVersion").toOption
            // protectedTargets = 追加式可写字段：字段缺席 ⇒ None（保持原值不动）；
            // 字段在场但形状不对（非数组 / 含非字符串）⇒ Left（整笔拒绝，人话原因）。
            val protectedRes: Either[String, Option[List[String]]] =
              body.hcursor.downField("protectedTargets").focus match
                case None => Right(None)
                case Some(v) =>
                  v.asArray match
                    case None =>
                      Left("保护目标必须是字符串数组（例如 [\"main\", \"release*\"]）")
                    case Some(arr) =>
                      val items = arr.toList.map(_.asString)
                      if items.exists(_.isEmpty) then Left("保护目标的每一项都必须是字符串（例如 \"main\"、\"release*\"）")
                      else Right(Some(items.flatten))
            (expectedVersion, protectedRes) match
              case (None, _) => BadRequest(Json.obj("error" -> "缺少 expectedVersion，无法做防覆盖校验".asJson))
              case (_, Left(err)) => BadRequest(Json.obj("error" -> err.asJson))
              case (Some(ev), Right(protectedTargets)) =>
                val patch = DeliveryConfigStore.WritePatch(
                  mode = body.hcursor.get[String]("mode").toOption,
                  developmentLine = body.hcursor.get[String]("developmentLine").toOption,
                  integrationLine = body.hcursor.get[String]("integrationLine").toOption,
                  acceptCheck = body.hcursor.downField("acceptCheck").focus.map { v =>
                    v.asString.map(Some(_)).getOrElse(if v.isNull then None else Some(v.noSpaces))
                  },
                  protectedTargets = protectedTargets,
                  // 台账 #5608（2026-12-20）：档位三元组追加式可选（不带 = 保持原值）。
                  gateTier = body.hcursor.get[String]("gateTier").toOption,
                  gateSource = body.hcursor.get[String]("gateSource").toOption,
                  gateBudgetMs = body.hcursor.get[Long]("gateBudgetMs").toOption
                )
                ProjectStore.load(name).flatMap {
                  case None => NotFound(Json.obj("error" -> "Project not found".asJson))
                  case Some(project) if !ProjectStore.isLocalDevice(project) =>
                    Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
                  case Some(project) =>
                    IO.blocking {
                      val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                      DeliveryConfigStore.write(ws, ev, patch).map((ws, _))
                    }.flatMap {
                      case Left(reason) => Conflict(Json.obj("error" -> reason.asJson))
                      case Right((ws, config)) =>
                        val projectId = project.id
                        DeliveryNotify
                          .notifyConfigSaved(
                            name,
                            projectId,
                            config,
                            // 升级目标 = Nebula 根会话最新一例（listSessionsByAgent 是 SessionStore 实例方法）。
                            nebulaTarget =
                              sessionStore.listSessionsByAgent(MainBotIdentity.Name).map(_.headOption.map(_.id))
                          )
                          .start
                          .flatMap(_ =>
                            Ok(
                              Json.obj(
                                "saved" -> true.asJson,
                                "config" -> deliveryConfigJson(config)
                              )
                            )
                          )
                    }
                }
          }
        }

      // ── 门禁登记实测（台账 #5608 2026-12-20：约定名推导候选必须实测跑绿才登记）──
      // POST /projects/<name>/delivery-config/verify-gate  body {tier: fast|standard|full}
      //   → 200 {verified:bool, tier, command, durationMs, durationText, outputTail}
      //   （verified=true = 隔离 HEAD 工作树跑绿，含实测耗时；false = 跑红/超时，含原因）
      //   400 = 档位值域外；404 = 项目缺失；409 = 非本机项目或该档推不出候选命令。
      //   不落任何 ref，不写 policy（登记由 PUT gateTier+gateSource=derived-verified 完成）。
      case req @ POST -> Root / "projects" / name / "delivery-config" / "verify-gate" =>
        withAuth(req) {
          req.as[Json].attempt.flatMap { bodyOrErr =>
            val body = bodyOrErr.getOrElse(Json.obj())
            val tierId = body.hcursor.get[String]("tier").toOption.map(_.trim).getOrElse("")
            if !GateTiering.Tier.EffectiveIds.contains(tierId) then
              BadRequest(Json.obj("error" -> "档位只能是 fast（快速门）、standard（标准门）或 full（全量门）".asJson))
            else
              ProjectStore.load(name).flatMap {
                case None => NotFound(Json.obj("error" -> "Project not found".asJson))
                case Some(project) if !ProjectStore.isLocalDevice(project) =>
                  Conflict(Json.obj("error" -> "Remote repository is unavailable".asJson))
                case Some(project) =>
                  IO.blocking {
                    val ws = java.nio.file.Paths.get(ProjectStore.brainWorkspace(project))
                    DeliveryQueueDriver.verifyGateCommand(ws, tierId)
                  }.flatMap {
                    case Left(err) => Conflict(Json.obj("error" -> err.asJson))
                    case Right((cmd, res)) =>
                      Ok(
                        Json.obj(
                          "verified" -> (res.exit == 0 && !res.timedOut).asJson,
                          "tier" -> tierId.asJson,
                          "command" -> cmd.asJson,
                          "exit" -> res.exit.asJson,
                          "durationMs" -> res.durationMs.asJson,
                          "durationText" -> GateTiering.fmtMs(res.durationMs).asJson,
                          "outputTail" -> res.output.take(1200).asJson
                        )
                      )
                  }
              }
          }
        }

      // ── Git 可视化只读数据面（gitviz-mvp 批 2026-11-19 · 设计稿 §七 P0 ①）──
      // GET /projects/<name>/git-graph?limit&lanes&heatDays
      //   → 200 {state:'ok'|'not-a-repo', root, head, lanes, refs[], commits[], edges[],
      //          heatmap, digest}（契约所有者 = GitGraph.build；前端单点 =
      //          web/js/nodeData.js 的 API.gitGraph）。
      //   · 需 auth（withAuth）；项目不存在/未挂载 → 404 {error}；
      //   · **零写面**：实现只跑 git log / for-each-ref / rev-list / merge-base
      //     （白名单在 GitGraph.ReadOnlySubcommands，越界即拒），不建提交、不 checkout、
      //     不 merge、不 fetch、不写工作区（设计稿 §七「权限口径」：写操作唯一执行者 = root）；
      //   · 非 git 工作树 → 200 state='not-a-repo'（前端在视图内给错误态，不是 404）；
      //   · 非 self 设备（远端项目）→ 经 NebLink 设备通道（P2P 优先 / Relay 兜底）代理到目标设备采集。
      case req @ GET -> Root / "projects" / name / "git-graph" =>
        withAuth(req) {
          val limit = req.params.get("limit").flatMap(_.toIntOption).getOrElse(1200)
          val lanes = req.params.get("lanes").flatMap(_.toIntOption).getOrElse(8)
          val heatDays = req.params.get("heatDays").flatMap(_.toIntOption).getOrElse(371)
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> "Project not found".asJson))
            case Some(project) if !ProjectStore.isLocalDevice(project) =>
              remoteGitGraph(ctx)(project, limit, lanes, heatDays)
            case Some(project) =>
              IO.blocking {
                GitGraph.build(
                  project = name,
                  workspace = ProjectStore.brainWorkspace(project),
                  limit = limit,
                  lanes = lanes,
                  heatDays = heatDays
                )
              }.flatMap(Ok(_))
          }
        }

      // POST /projects/<name>/description — 面板侧描述更新（台账 #920 2026-10-27）：
      // #917 给了 Project 工具 `action="update"`（agent 面），本端点补**面板侧**同一
      // 写穿面（单点 = 既有 ProjectStore.updateDescription：只改 description 一个字段
      // 的手术式原位写；空串 = 删键；幂等同值零写入）。语义照 archive 腿：
      //   · 需 auth（withAuth）；body {description}（缺键按空串 = 清空——显式语义）；
      //   · 项目不存在 / 名字非法 → 404 {"error"}（updateDescription 的 Left 面）；
      //   · Right("updated") → 广播一帧 `projectDescriptionUpdated`（帧单点
      //     ProjectActor.projectDescriptionUpdatedFrame，经既有 wsHub 全连接）+
      //     200 {"saved":true}；
      //   · Right("unchanged")（同值幂等腿，零写入）→ 200 {"saved":true,"unchanged":true}
      //     **不发帧**（无状态变化，面板不重写）。
      // 已归档/未挂载项目同样可改（定义级元数据，非挂载动作——与 #917 工具面同口径）。
      case req @ POST -> Root / "projects" / name / "description" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val description = body.hcursor.downField("description").as[String].getOrElse("")
            ProjectStore.updateDescription(name, description).flatMap {
              case Left(err) => NotFound(Json.obj("error" -> err.asJson))
              case Right("unchanged") =>
                Ok(Json.obj("saved" -> true.asJson, "unchanged" -> true.asJson))
              case Right(_) =>
                // `*>` 同 archive 腿：先广播帧再回响应；帧带本次写入的存储值
                // （updateDescription 已对空白入参做删键/trim 归一）。
                wsHub.broadcast(
                  ProjectActor.projectDescriptionUpdatedFrame(name, description, System.currentTimeMillis())
                ) *> Ok(Json.obj("saved" -> true.asJson))
            }
          }
        }

      // GET /projects/<name>/agent.md — 项目 agent 指令读取（#27「点击查看」；仿 team rules.md）。
      // E.3 双轨移除（裁定 13）：只读工作区根 AGENTS.md（canonical）——旧位
      // `.nebflow/Agent.md` 优先逻辑删除，迁移由 ProjectStore.load 统一执行
      // （本路由先 load 再读，旧位真文件/symlink 在 load 时已落根）。响应形状
      // {content} 不变（前端零改动）。URL 不变。
      case req @ GET -> Root / "projects" / name / "agent.md" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> s"project '$name' not found".asJson))
            case Some(pd) =>
              // 跨设备批（2026-10-25）：读本机大脑根的 AGENTS.md 镜像——设备项目的
              // 权威件在设备本盘，挂载时经设备通道镜像回 brain 根（编辑面 PUT 推回）。
              // 本机项目 = workspace 本身（现状逐字节）。
              val p = os.Path(ProjectStore.brainWorkspace(pd), PathUtil.dataRoot) / "AGENTS.md"
              if os.exists(p) then Ok(Json.obj("content" -> os.read(p).asJson))
              else NotFound(Json.obj("error" -> s"project '$name' has no AGENTS.md".asJson))
          }
        }

      // PUT /projects/<name>/agent.md — 保存。E.3 双轨移除（裁定 13）：只落工作区根
      // AGENTS.md（canonical）；旧位优先/穿透写逻辑删除（旧位由 ProjectStore.load
      // 迁移——本路由先 load，同请求内迁移先行完成）。响应形状 {saved:true} 不变。
      // 跨设备批（2026-10-25）：设备项目 = 落本机 brain 镜像 + **设备通道推回**
      // 设备真实路径（对端 Write 工具覆盖写）；推送失败只 WARN（镜像已是最新，设备
      // 侧下次挂载拉取对齐），响应仍 {saved:true}（契约零漂移）。
      case req @ PUT -> Root / "projects" / name / "agent.md" =>
        withAuth(req) {
          ProjectStore.load(name).flatMap {
            case None => NotFound(Json.obj("error" -> s"project '$name' not found".asJson))
            case Some(pd) =>
              req.as[Json].flatMap { body =>
                val content = body.hcursor.downField("content").as[String].getOrElse("")
                // AGENTS.md 长度闸（M1b）：人类在「点击查看/编辑」里保存超硬顶
                // （4KB / 40 行）拒绝并提示拆分到文档；超软线放行 + WARN 日志。
                nebflow.shared.MemoryBudget.agentsDocContentVerdict(content) match
                  case nebflow.shared.MemoryBudget.Exceeded(_, _) =>
                    BadRequest(
                      Json.obj(
                        "error" -> nebflow.shared.MemoryBudget.agentsDocExceededMessage(content).asJson,
                        "code" -> "AGENTS_DOC_BUDGET".asJson
                      )
                    )
                  case verdict =>
                    if verdict != nebflow.shared.MemoryBudget.Within then
                      nebflow.shared.NebflowLogger
                        .forName("stand.projects.routes")
                        .warnSync(
                          s"[agents-doc-cap-warn] PUT agent.md project=$name size=${nebflow.shared.MemoryBudget.agentsDocSizeLine(content)} — cleanup due"
                        )
                    saveAgentMd(pd, content)
              }
          }
        }

    }
  end routes

  private def saveAgentMd(pd: ProjectDef, content: String): IO[org.http4s.Response[IO]] =
    val p = os.Path(ProjectStore.brainWorkspace(pd), PathUtil.dataRoot) / "AGENTS.md"
    val pushToDevice: IO[Unit] =
      ProjectStore.deviceOrigin(pd) match
        case None => IO.unit
        case Some(o) =>
          nebflow.core.tools.RemoteExecutor.current.fold(IO.unit)(exec =>
            exec.peerById(o.device).flatMap {
              case None =>
                IO(
                  nebflow.shared.NebflowLogger
                    .forName("stand.projects.routes")
                    .warnSync(s"[device] agent.md push skipped: device '${o.device}' not online")
                )
              case Some(peer) =>
                exec
                  .writeRemoteFileForScaffold(
                    peer,
                    s"${ProjectCreateService.stripTrailingSlashes(o.path)}/AGENTS.md",
                    content
                  )
                  .handleErrorWith(e => IO.pure(Left(s"push failed: ${e.getMessage}")))
                  .flatMap {
                    case Right(_) => IO.unit
                    case Left(err) =>
                      IO(
                        nebflow.shared.NebflowLogger
                          .forName("stand.projects.routes")
                          .warnSync(
                            s"[device] agent.md push to '${o.device}' failed: $err (local mirror is authoritative until next mount)"
                          )
                      )
                  }
            }
          )
    IO.blocking {
      os.makeDir.all(p / os.up)
      AtomicJson.writeSync(p, content)
    } *> pushToDevice.handleErrorWith(_ => IO.unit) *> Ok(Json.obj("saved" -> true.asJson))
  end saveAgentMd

  private[gateway] def classifyRemoteGitGraphError(targetDevice: String, err: String): (Status, String, String) =
    val m = Option(err).getOrElse("")
    val lower = m.toLowerCase
    if m.contains("Unknown tool: GitGraph") then
      (
        Status.NotImplemented,
        "peer-too-old",
        s"目标设备 '$targetDevice' 的 Stand 引擎版本过旧，暂不支持远程 Git 图查询"
      )
    else if lower.contains("outside the device share whitelist") || lower.contains("access denied") then
      (Status.Forbidden, "path-refused", s"目标设备 '$targetDevice' 拒绝访问该工作区路径：$m")
    else if lower.contains("neblink is not enabled") || lower.contains("remote executor not initialized") then
      (Status.NotImplemented, "neblink-off", s"本机未启用 NebLink 设备网络，无法查询远端设备 '$targetDevice'：$m")
    else if lower.contains("not found") || lower.contains("no peer devices discovered") ||
      lower.contains("offline") || lower.contains("unreachable") || lower.contains("timed out") ||
      lower.contains("connect") || (lower.contains("relay") && lower.contains("not connected"))
    then (Status.ServiceUnavailable, "device-offline", s"远端设备 '$targetDevice' 当前离线或不可达：$m")
    else (Status.BadGateway, "peer-failed", s"远端设备 '$targetDevice' Git 图查询失败：$m")

  private[gateway] def remoteGitGraphWith(
    project: ProjectDef,
    limit: Int,
    lanes: Int,
    heatDays: Int,
    resolveTarget: String => IO[Either[String, Option[nebflow.shared.PeerInfo]]],
    callPeer: (nebflow.shared.PeerInfo, String, String, Int, Int, Int) => IO[Either[String, Json]]
  ): IO[Response[IO]] =
    val originOpt = ProjectStore.deviceOrigin(project)
    val targetDevice = originOpt.map(_.device).getOrElse(ProjectStore.effectiveDevice(project))
    val remoteWs = originOpt.map(_.path).getOrElse(project.workspace)
    resolveTarget(targetDevice).flatMap {
      case Left(err) =>
        val (status, code, msg) = classifyRemoteGitGraphError(targetDevice, err)
        IO.pure(Response[IO](status).withEntity(Json.obj("error" -> msg.asJson, "code" -> code.asJson)))
      case Right(None) =>
        IO.blocking {
          GitGraph.build(
            project = project.name,
            workspace = ProjectStore.brainWorkspace(project),
            limit = limit,
            lanes = lanes,
            heatDays = heatDays
          )
        }.flatMap(Ok(_))
      case Right(Some(peer)) =>
        callPeer(peer, project.name, remoteWs, limit, lanes, heatDays).flatMap {
          case Right(json) => Ok(json)
          case Left(err) =>
            val (status, code, msg) = classifyRemoteGitGraphError(peer.deviceName, err)
            IO.pure(Response[IO](status).withEntity(Json.obj("error" -> msg.asJson, "code" -> code.asJson)))
        }
    }
  end remoteGitGraphWith

  private def remoteGitGraph(ctx: RestApiCtx)(
    project: ProjectDef,
    limit: Int,
    lanes: Int,
    heatDays: Int
  ): IO[Response[IO]] =
    remoteGitGraphWith(
      project = project,
      limit = limit,
      lanes = lanes,
      heatDays = heatDays,
      resolveTarget = dev => WsFileOpsHandlers.resolveBrowseTargetIn(dev, ctx.neblinkService),
      callPeer = (peer, proj, ws, lim, ln, hd) =>
        nebflow.core.tools.RemoteExecutor.current match
          case None => IO.pure(Left("remote executor not initialized (NebLink disabled?)"))
          case Some(re) => re.gitGraphOnPeer(peer, proj, ws, lim, ln, hd)
    )

end ProjectsRoutes
