package nebflow.gateway

import nebflow.shared.NebflowLogger

import java.util.concurrent.ConcurrentHashMap

/**
 * 云端拉取物化 stand.json 顶层 `search` 节（联网工具配置）后的进程内热更缝。
 *
 * 运行时读面 `SearchProviderResolver.loadStandaloneSearchConfig` /
 * `loadStandaloneFetchConfig` 每次调用都热读配置文件 ⇒ 写盘即生效；这里补两件
 * 进程面的事：重置搜索健康态（`healthMonitor.syncSearchConfig`）并把
 * `configUpdated` 广播给已打开的设置面（与 `PUT /api/config/search` 写后同面）。
 *
 * 与 [[SpeechConfigReload]] 同形：账号云同步引擎（[[AccountCloudSyncService]]）
 * 只持有数据根，不反向依赖 WS / REST 装配面；这里按「数据根 → 回调」登记，
 * 未装配（测试 / 无 WS 场景）= no-op。键 = 数据根字符串（测试会换根，按根寻址
 * 互不串扰）。🔴 回调失败只记异常类名——绝不打印配置内容或凭据值。
 */
object WebSearchConfigReload:

  private val logger = NebflowLogger.forName("nebflow.websearch-reload")
  private val callbacks = new ConcurrentHashMap[String, () => Unit]()

  def register(root: os.Path, reload: () => Unit): Unit =
    callbacks.put(root.toString, reload)

  /** 测试清场用：摘掉指定数据根上的回调（幂等）。 */
  def clear(root: os.Path): Unit =
    callbacks.remove(root.toString)

  def notifyWebsearch(root: os.Path): Unit =
    Option(callbacks.get(root.toString)).foreach { cb =>
      try cb()
      catch
        case e: Throwable =>
          logger.warnSync(s"[websearch-reload] config hot reload failed: ${e.getClass.getSimpleName}")
    }

end WebSearchConfigReload
