/* jev-plugins 批（#1226）：delegate / 链步会话的插件分配＋注入等价路径。
 * 分配面（PluginAllocator 三态）与解析面（原 NodeStarter.prepareNodePlugins 的
 * 解析块逐字迁入——行为保持，NodeStarter 改为委托本件）。 */
package nebflow.core.project

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import nebflow.core.jev.{
  JevAllocation,
  JevDeclarationDuty,
  JevFallback,
  JevFallbackKind,
  PluginAllocator,
  PluginCatalog
}
import nebflow.core.model.ModelUnavailableCard
import nebflow.core.plugin.{PluginRegistry, PluginsConfig}
import nebflow.shared.{NebflowLogger, PathUtil}

/**
 * PluginInjection —— **分配→注入等价路径**（jev-plugins 批 #1226 增补 §3.1/§3.2）.
 *
 * == 本件是什么 ==
 * 原文条款「分配经 prepareNodePlugins 等价路径注入（plugins 块＋pluginMcp.acquire/
 * release 随会话生命周期）」的落位：
 *   - [[resolvePreparation]] = 原 `NodeStarter.prepareNodePlugins` 的解析块
 *     **逐字迁入**（行为保持重构——NodeStarter 改为委托，节点声明路径零漂移）；
 *   - [[allocatePreparation]] = 分配面全链：PluginsConfig 总闸 → [[PluginCatalog]]
 *     目录 → [[PluginAllocator]]（Jev → LLM 兜底 → fail-open 三态）→ 解析注入，
 *     外加 `JevDeclarationDuty.evaluate` 记账（INFO 单行——evaluate 判定单点消费）；
 *   - [[forNode]] = S9 步级分支单点：声明集在场 ⇒ 声明权威（旧行为逐字）；
 *     空声明 ∧ delegate 作用域引擎 ⇒ 分配面；空声明 ∧ per-project 引擎 ⇒ 空注入
 *     （**旧行为逐字节不变**——分配触发点只有 delegate spawn ＋ flow/链每步 spawn，
 *     分发器项目轨不在其列）。
 *
 * == 分配模式词（审计/结构帧 `allocation` 字段值域）==
 * `jev` / `llm-fallback`（两态 = 分配成功，集合可能为空）／`llm-error`（LLM 兜底腿
 * 调用层失败——候选链耗尽/传输异常，**可恢复**：2026-10-29 归因精确化批拆出）／
 * `parse-fail`（兜底腿回文不可用——非 JSON/缺键/值域外，**可恢复**：同批拆出）／
 * `fail-open`（无可尝试之物的结构态——旧值域里本词曾兼指上述两类可恢复失败与
 * 真结构态，2026-10-29 起各归各）／`disabled`（PluginsConfig 总闸关）／
 * `empty-catalog`（无可分配包——合法「无能力面」态，零模型调用）／`off`（分配端口
 * 未注册——未装配环境）／`auto-off`（#523 补齐批：`plugins.autoAllocate=false`——
 * 声明集照常注入，空声明不再问模型；惰性态，与 disabled/off 同族）。
 *
 * 失败语义分层（2026-09-13 无审批批口径 ＋ 缺陷① 2026-11-02 修订）：**解析/注入**
 * 失败（选中包被封禁/技能文件不可读）= `Left`（调用方 failNode / 显式拒 spawn）；
 * **分配**失败（llm-error / parse-fail / fail-open 三个失败模式词）自 2026-11-02 起
 * 同样落 `Left`——分配超时/调用层失败**绝不静默降级成 `plugins=[]`**（缺陷①：慢模型
 * 60s 被掐 ⇒ 模型拿不到 ptc_run，却把任务用内置工具做完并"看起来正常完成"）。
 * 部署若确需旧语义（空集照派），置 `plugins.failOpenOnAllocationError=true` 一键回退。
 */
object PluginInjection:

  /**
   * 阶段 2b Plugins：spawn 前解析完成的分配物（原 NodeEngineContract.PluginPreparation
   * 逐字迁入——节点引擎退役后由本件持有）。
   * empty = flag 关 / 无可注入内容——旧行为零变化。
   */
  final case class PluginPreparation(
    injectedBlock: String,
    mcpPlugins: List[PluginRegistry.PluginDef],
    builtinTools: List[String]
  )

  object PluginPreparation:
    val empty: PluginPreparation = PluginPreparation("", Nil, Nil)

  private val logger = NebflowLogger.forName("stand.core.plugin.injection")

  /** 分配「失败」模式词（缺陷①：三者都代表「能力集未知」，不再等价于「无需插件」）。 */
  private val FailureModes: Set[String] = Set("llm-error", "parse-fail", "fail-open")

  /** 失败模式词的配套原因（JevFallback 记账里已有真因——错误消息逐字带上）。 */
  private def failureReason(a: JevAllocation): String = a match
    case JevAllocation.FellBack(_, reason) => reason
    case _ => "unknown allocation failure"

  /** 分配产出（记账/结构帧承载）：集合 + 三态模式词。 */
  final case class AllocatedSet(names: List[String], mode: String):
    /** 分配动作是否真实发生（disabled/off = 未发生——零审计行、注册面不记集合）。 */
    def actionRan: Boolean = !InertModes.contains(mode)

  /** 分配面未发生动作的模式词（不写分配审计、不进结构帧行）。 */
  private val InertModes: Set[String] = Set("disabled", "off", "auto-off")

  /**
   * delegate spawn（内置执行器腿，含 Mail 续聊复活腿——同点复用）的分配＋解析全链。
   * `Left` 仅出自**解析/注入**失败（spawn 显式拒）；分配三态全数落到 `Right`。
   *
   * #523 补齐批：`plugins.autoAllocate=false` ⇒ 自动分配专用闸短路（声明集路径不受
   * 影响——本函数本就只服务空声明臂）：零模型调用、惰性态 auto-off（INFO 单行留痕，
   * 不写分配审计/结构帧行——与 disabled 同族语义）。
   */
  def allocatePreparation(
    subject: String,
    taskText: String,
    project: Option[String] = None,
    /**
     * B5 通道：父 Bot 绑定的 bot 型插件名（[[botDelegateInheritance]] 预滤后）
     * ——其 forDelegate 段随派发下发（与分配集合并解析；`AllocatedSet` 审计面只
     * 记分配集，继承段不是分配产出）。空 = 旧行为逐字节。
     */
    inheritedBotPlugins: List[String] = Nil
  ): IO[Either[String, (PluginPreparation, AllocatedSet)]] =
    PluginsConfig.enabled.flatMap {
      case false => IO.pure(Right(PluginPreparation.empty -> AllocatedSet(Nil, "disabled")))
      case true =>
        PluginsConfig.autoAllocate.flatMap {
          case false =>
            // B5 通道：auto-off = 分配面不问模型；Bot 绑定的 forDelegate 段是显式
            // 配置面（与「声明集路径不受影响」同口径）⇒ 照常下发。空继承 ⇒ 旧行为逐字。
            val skipped = logger.info(s"plugin allocation '$subject': skipped (plugins.autoAllocate=false)")
            if inheritedBotPlugins.isEmpty then
              skipped.as(Right(PluginPreparation.empty -> AllocatedSet(Nil, "auto-off")))
            else
              skipped *> resolvePreparation(inheritedBotPlugins).map(
                _.map(prep => (prep, AllocatedSet(Nil, "auto-off")))
              )
          case true =>
            PluginCatalog.entriesFor(project).flatMap { catalog =>
              if catalog.isEmpty then
                // 空目录 = 合法「无能力面安装」态（JevAllocator 同款短路口）：零模型调用，
                // 空集分配成功（duty = Allocated(empty)）。recordSuccess 落一条 allocated 行。
                // B5 通道：分配集为空 ≠ 无 Bot 绑定段——继承段照常下发。
                val recorded = JevFallback.recordSuccess(subject, Nil)
                if inheritedBotPlugins.isEmpty then
                  recorded.as(Right(PluginPreparation.empty -> AllocatedSet(Nil, "empty-catalog")))
                else
                  recorded *> resolvePreparation(inheritedBotPlugins).map(
                    _.map(prep => (prep, AllocatedSet(Nil, "empty-catalog")))
                  )
              else
                // model-fallback-card 批（2026-11-18 作者裁定 14:37）：「小模型槽模型
                // 不可用」的**单点**落位——分配腿（本件唯一 LLM 调用点）的失败结果先过
                // 统一卡片组合子：弹**同一张**「模型不可用」卡（`ModelUnavailableCard`，
                // 全槽共用一套实现）→ 用户在卡内测试/手动切换 ⇒ **就地写回该槽
                // `model.preferred` 并重试本分配（原请求继续完成）**；无人作答
                // 300s ⇒ 回报根会话。未装配卡片链路（测试/early boot）⇒ 逐字回既有
                // 行为（fail-closed 的 Left 不变）。
                val allocAttempt = PluginAllocator.allocatePlugins(subject, taskText, catalog)
                ModelUnavailableCard
                  .withUnavailableCard(
                    attempt = allocAttempt,
                    // 只有「调用层失败（候选链耗尽/传输异常）」= 槽模型不可用；解析类
                    // 失败（回文不可用）不是模型不可用，不进卡片。
                    failureOf = r =>
                      r.allocation match
                        case JevAllocation.FellBack(JevFallbackKind.LlmError, reason) =>
                          val ref = nebflow.core.SchemePolicy.smallLlmModel().preferred.getOrElse("")
                          val (pid, mid) = ref.split("/", 2).toList match
                            case p :: m :: Nil => (p, m)
                            case p :: Nil => (p, "")
                            case _ => ("", "")
                          Some(
                            ModelUnavailableCard.reportFor(
                              slot = nebflow.core.ModelRoles.SmallLlmWire,
                              providerId = pid,
                              model = mid,
                              failure = ModelUnavailableCard.FailureClass.fromDetail(reason),
                              detail = reason
                            )
                          )
                        case _ => None
                  )
                  .flatMap { result =>
                    // 归因精确化批（2026-10-29 作者追问）：LLM 兜底腿的两类可恢复
                    // 失败各归各词（llm-error=调用层/候选链耗尽；parse-fail=回文不可
                    // 用），fail-open 只留「无可尝试之物」的结构态——四态此前混记
                    // fail-open 一词，台账无法区分可恢复与真故障。
                    val (mode, names) = result.allocation match
                      case JevAllocation.Allocated(ns) =>
                        result.via.map(_.wire).getOrElse("jev") -> ns
                      case JevAllocation.FellBack(JevFallbackKind.Off, _) => ("off", Nil)
                      case JevAllocation.FellBack(JevFallbackKind.LlmError, _) => ("llm-error", Nil)
                      case JevAllocation.FellBack(JevFallbackKind.ParseFail, _) => ("parse-fail", Nil)
                      case JevAllocation.FellBack(_, _) => ("fail-open", Nil)
                    logDuty(subject, result)
                    if InertModes.contains(mode) then
                      // off = 分配端口未注册（未装配环境）——机制关，继承段同闸不下发
                      // （disabled 已在 enabled=false 早退，auto-off 已在 autoAllocate=false 早退）。
                      IO.pure(Right(PluginPreparation.empty -> AllocatedSet(Nil, mode)))
                    else if FailureModes.contains(mode) then
                      // 缺陷①（2026-11-02）：分配失败**不再**静默成 plugins=[]。
                      // fail-closed（缺省）= 显式 Left，派发失败并点名模式词 + 真因；
                      // `plugins.failOpenOnAllocationError=true` 才回到旧语义（空集照派，
                      // 但至少留一条 WARN，不再无声无息）。
                      val reason = failureReason(result.allocation)
                      PluginsConfig.failOpenOnAllocationError.flatMap {
                        case true =>
                          logger
                            .warn(
                              s"plugin allocation '$subject': $mode — fail-open OPTED IN " +
                                "(plugins.failOpenOnAllocationError=true), dispatch continues with an EMPTY plugin set. " +
                                s"Reason: $reason"
                            )
                            .as(Right(PluginPreparation.empty -> AllocatedSet(Nil, mode)))
                        case false =>
                          IO.pure(
                            Left(
                              s"plugin allocation failed ($mode) for '$subject' — the capability set is unknown, " +
                                "refusing to dispatch with an empty plugin set (no silent degradation). " +
                                s"Reason: $reason. " +
                                "Fix the allocator model/provider, or set plugins.failOpenOnAllocationError=true " +
                                "in stand.json to restore the old empty-set behaviour."
                            )
                          )
                      }
                    else
                      // B5 通道：分配集 + 继承段合并解析（一个 `<injected-plugins>`
                      // 包裹、一份授予面；`AllocatedSet` 审计面只记分配集——继承段不
                      // 是分配产出）。解析失败 fail-closed 整腿拒（no-silent-degradation
                      // 同频；常规陈旧绑定已在 [[botDelegateInheritance]] WARN+skip，
                      // 此处 Left 只剩预滤后的竞态窗口）。
                      val allNames = names ++ inheritedBotPlugins
                      if allNames.isEmpty then
                        IO.pure(Right(PluginPreparation.empty -> AllocatedSet(Nil, mode)))
                      else resolvePreparation(allNames).map(_.map(prep => (prep, AllocatedSet(names, mode))))
                    end if
                  }
            }
        }
    }

  /**
   * 声明集（或分配集）→ 注入物。原 `NodeStarter.prepareNodePlugins` 解析块逐字迁入：
   * 逐包 `PluginRegistry.resolve`（内容面：不存在/被封禁 = Left 列明原因）；逐包读
   * 包根 Plugin.md 全文（[[injectedPluginBlock]]，必要文件缺失/不可读 = Left 不静默
   * 降级）；组装 `<injected-plugins>` 块 + MCP 插件清单 + builtin 工具授予。
   */
  def resolvePreparation(names: List[String]): IO[Either[String, PluginPreparation]] =
    PluginsConfig.enabled.flatMap {
      case false => IO.pure(Right(PluginPreparation.empty))
      case true =>
        if names.isEmpty then IO.pure(Right(PluginPreparation.empty))
        else
          names.traverse(PluginRegistry.resolve).flatMap { resolved =>
            val errors = resolved.collect { case Left(e) => e }
            if errors.nonEmpty then IO.pure(Left(errors.mkString(" | ")))
            else
              val defs = resolved.collect { case Right(d) => d }
              defs.traverse(injectedPluginBlock).map { blocks =>
                // 必要文件缺失/不可读 = Left 上浮（旧链在 injectedPluginBlock 内聚合
                // Left；机制切到 Plugin.md 后单块 Left 在此单点收集——语义不变：
                // 节点级失败，绝不静默降级成空注入）。
                blocks.collectFirst { case Left(e) => e } match
                  case Some(err) => Left(err)
                  case None =>
                    // B4：Bot 型插件在 1 级零注入面（无 forDelegate 段）⇒ 空块被过滤。
                    val inner = blocks.collect { case Right(b) => b }.filter(_.trim.nonEmpty)
                    Right(
                      PluginPreparation(
                        injectedBlock =
                          if inner.isEmpty then ""
                          else s"<injected-plugins>\n${inner.mkString("\n\n")}\n</injected-plugins>",
                        mcpPlugins = defs.filter(d => d.mcpServers.nonEmpty || d.engineTools.nonEmpty),
                        builtinTools = defs.flatMap(_.toolsExtension).distinct
                      )
                    )
              }
            end if
          }
    }

  /**
   * B5 通道预滤单点（两层注入协议·forDelegate 下发通道，#5320/#5767）：父 Bot 的
   * `BotRecord.plugins` 绑定名 → 可下发子集。逐名解析，只保留 **bot 型** 包名
   * （resolve 对未安装/被封禁/未受信本就 Left）；不满足者 WARN + 跳过，**不整腿
   * 拒**——与 Bot 会话挂载面（`BotIdentityResolver.ensureBotPluginsMounted`）同
   * 判据：绑定后包被卸载/换型的陈旧绑定名不堵派发。分配目录排除 bot 型
   * （`PluginCatalog`）保证本名单与分配集无交叠；过滤后名单交
   * [[resolvePreparation]] 渲染（bot 型 ⇒ 只取 forDelegate 段，B4 腿）或经
   * [[allocatePreparation]] 的 `inheritedBotPlugins` 参数随派发合并。
   */
  def botDelegateInheritance(botPlugins: List[String]): IO[List[String]] =
    val clean = botPlugins.map(_.trim).filter(_.nonEmpty).distinct
    if clean.isEmpty then IO.pure(Nil)
    else
      clean.traverse { name =>
        PluginRegistry.resolve(name).map {
          case Right(p) if p.pluginType == PluginRegistry.PluginType.Bot => Some(p.name)
          case Right(p) =>
            logger.warn(
              s"bot plugin inheritance skipped '$name': type '${p.pluginType.wireName}' is not bot — " +
                "only bot-type plugins flow to the delegate tier (stale binding?)"
            )
            None
          case Left(reason) =>
            logger.warn(s"bot plugin inheritance skipped '$name': $reason")
            None
        }
      }.map(_.flatten)

  /**
   * 插件必要文件注入（作者令 2026-10-21「plugin.md = 插件必要文件机制」）：分配
   * 注入的提示词 = **包根 Plugin.md 的内容**（该插件的功能描述单源）。旧链 =
   * 逐 skill 读 SKILL.md 全文拼 `<plugin name skill>` 块——随本批退役（SKILL.md
   * 回归「按需查阅」件，面板胶囊深链打开，不再随分配整文注入）。
   *
   * 文件名 = 包根 `Plugin.md`（既有包生态的既有命名，零迁移）；小写 `plugin.md`
   * 同认（回退一查——同一文件机制，覆盖手写小写名的包）。`{{data_root}}` 照旧
   * 渲染为实例数据根（PathUtil.substituteDataRoot）。
   *
   * 缺失/不可读 → Left（节点级失败，显式列路径——与旧 SKILL.md 不可读同款
   * no-silent-degradation；Plugin.md 自本批起是插件必要文件，存量包已随本批
   * 全部补齐）。
   *
   * B4 两层注入（协议批 #5320/#5767）：**Bot 型插件在 1 级只取 for delegate 段**
   * ——bot 型的 Plugin.md 是其 0 级沟通面（交互材料），永不整文进执行侧；有
   * `forDelegate` 段 ⇒ 渲染该段（prompt/capabilities/knowledge/tools，非交互面），
   * 无段 ⇒ 空块（调用方过滤——该插件在 1 级零注入面）。非 bot 型照旧 Plugin.md
   * 全文（B5 再落 for delegate 段下发通道；B7 老包迁移映射不涉本腿——bot 型旧包
   * 无 forDelegate 段即零注入，与「今日已装 0 个 bot 型包」零漂移）。
   */
  private def injectedPluginBlock(defn: PluginRegistry.PluginDef): IO[Either[String, String]] =
    if defn.pluginType == PluginRegistry.PluginType.Bot then
      IO.pure(
        Right(defn.injection.flatMap(_.forDelegate).map(seg => forDelegateSegmentBlock(defn, seg)).getOrElse(""))
      )
    else
      val root = os.Path(defn.dir)
      val readPrimary = IO.blocking(os.read(root / "Plugin.md"))
      val readLowercase = IO.blocking(os.read(root / "plugin.md"))
      readPrimary
        .orElse(readLowercase)
        .attempt
        .flatMap {
          case Right(text) =>
            IO.pure(
              Right(s"""<plugin name="${defn.name}">\n${PathUtil.substituteDataRoot(text)}\n</plugin>""")
            )
          case Left(_) =>
            IO.pure(
              Left(
                s"Plugin '${defn.name}' required file Plugin.md missing/unreadable at ${root / "Plugin.md"} — " +
                  "allocation refused (no silent degradation)"
              )
            )
        }

  end injectedPluginBlock

  /**
   * B4：Bot 型插件的 1 级块 = forDelegate 段渲染（`<plugin>` 包裹；段全空 ⇒ 空串
   * ——调用方过滤空块）。knowledge 同 Plugin.md 腿走 `{{data_root}}` 替换。
   */
  private def forDelegateSegmentBlock(defn: PluginRegistry.PluginDef, seg: PluginRegistry.InjectionSegment): String =
    val lines = List(
      seg.prompt.map(_.trim).filter(_.nonEmpty).map(pr => s"Communication: $pr"),
      Option.when(seg.capabilities.nonEmpty)(s"Capabilities: ${seg.capabilities.mkString(", ")}"),
      seg.knowledge.map(_.trim).filter(_.nonEmpty).map(PathUtil.substituteDataRoot),
      Option.when(seg.tools.nonEmpty)(s"Tools: ${seg.tools.mkString(", ")}")
    ).flatten
    if lines.isEmpty then ""
    else s"""<plugin name="${defn.name}">\n${lines.mkString("\n")}\n</plugin>"""

  /**
   * duty 记账（INFO 单行；判定 = [[JevDeclarationDuty.evaluate]] 单点）：分配动作
   * 发生与否、产出集合、回落原因 → duty 三态。审计事件本体已由 JevFallback 落
   * `jev-allocation.jsonl`，本行把 duty 判定显式化（观察者不必重放事件推 duty）。
   */
  private def logDuty(subject: String, result: PluginAllocator.PluginAllocationResult): Unit =
    val (allocatedRan, names, fallbackReason) = result.allocation match
      case JevAllocation.Allocated(ns) => (true, ns, None)
      case JevAllocation.FellBack(JevFallbackKind.Off, reason) => (false, Nil, Some(reason))
      case JevAllocation.FellBack(_, reason) => (true, Nil, Some(reason))
    val duty = JevDeclarationDuty.evaluate(allocatedRan, names, fallbackReason)
    val via = result.via.map(_.wire).getOrElse("-")
    logger.infoSync(
      s"plugin allocation '$subject': via=$via plugins=[${names.mkString(",")}] duty=$duty"
    )

end PluginInjection
