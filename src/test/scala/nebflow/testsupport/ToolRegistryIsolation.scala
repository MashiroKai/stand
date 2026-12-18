package nebflow.testsupport

import nebflow.core.ImageGenSeal
import nebflow.core.tools.{Tool, ToolRegistry}
import nebflow.shared.{Branding, PathUtil}

import java.nio.file.Files

/**
 * Suite 级隔离：进程全局 `ToolRegistry` + `PathUtil.dataRoot`（全量红分诊第 3 组）。
 *
 * 根因：`ToolRegistry` 是进程单例；imagegen 注册态在装配块里按当刻 dataRoot 的配置
 * 决定，而 `syncImageGenTool()` 会被其它 suite（`ConfigRoutes` PUT
 * `/api/config/imagegen`、`AccountCloudSyncService` 面板同步）按**它自己的** dataRoot
 * 重算并删除 `GenerateImage`。同一 JVM 顺序执行 ⇒ 后续 suite 看到被别的 suite 改坏的
 * 全局注册表，出现「注册缺席但装配决策为在场」之类跨 suite 污染。
 *
 * 用法（每个受影响的 suite 各持一份）：
 *   - `beforeAll`: `iso = ToolRegistryIsolation.begin()`——先把 dataRoot 切到本 suite
 *     的临时根（配置在换根前写好，故首次触碰 `ToolRegistry` 的装配块只读隔离根、
 *     绝不读真实 `~/.stand`），再按装配决策对齐 `GenerateImage` 注册态（装配决策是
 *     一次态快照，配置开关与注册态都对齐到它，保证 suite 内自洽）；
 *   - `afterAll`: `iso.restore()`——把注册表内容、装配决策快照与 dataRoot 还原成
 *     begin 前的样子，并删临时根。
 */
object ToolRegistryIsolation:

  final class Session private[ToolRegistryIsolation] (
    val root: os.Path,
    private val prevRoot: os.Path,
    private val prevTools: Map[String, Tool],
    private val prevAssembly: Boolean
  ):
    def restore(): Unit =
      try
        ToolRegistry.TOOL_MAP.keys.foreach { name =>
          if !prevTools.contains(name) then ToolRegistry.unregisterTool(name)
        }
        prevTools.values.foreach(ToolRegistry.registerTool)
        ToolRegistry.imagegenRegisteredAtAssembly = prevAssembly
      finally
        PathUtil.setDataRoot(prevRoot)
        try os.remove.all(root)
        catch case _: Throwable => ()

  def begin(): Session =
    val prevRoot = PathUtil.dataRoot
    val root = os.Path(Files.createTempDirectory("nb-toolregistry-iso-"))
    // 配置先于换根与首次触碰：装配块只可能读到隔离根下的配置（enabled=true 使
    // 新初始化的 JVM 得到确定形态；已初始化的 JVM 沿用其装配决策快照）。
    os.write.over(
      root / Branding.configFileName,
      """{"imagegen":{"enabled":true}}""",
      createFolders = true
    )
    PathUtil.setDataRoot(root)
    // 首次触碰 ToolRegistry 可能触发装配块（在隔离根下进行）。
    val assembly = ToolRegistry.imagegenRegisteredAtAssembly
    val prevTools = ToolRegistry.TOOL_MAP
    // 配置开关与注册态都对齐到装配决策（一次态快照 = 真源），修复先前 suite 的
    // syncImageGenTool() 按各自 dataRoot 造成的错位。
    if !assembly then
      os.write.over(root / Branding.configFileName, """{"imagegen":{"enabled":false}}""")
    if assembly then
      ToolRegistry.imageGenTools(ImageGenSeal.CompiledIn, panelEnabled = true).values.foreach(ToolRegistry.registerTool)
    else ToolRegistry.unregisterTool("GenerateImage")
    new Session(root, prevRoot, prevTools, assembly)
