package nebflow.gateway

import nebflow.shared.NebflowLogger

import java.util.concurrent.ConcurrentHashMap

/**
 * 云端拉取物化 `stt-config.json` / `tts-config.json` 后的进程内热更缝。
 *
 * 为什么需要它：账号云同步引擎（[[AccountCloudSyncService]]）只持有数据根，
 * 不反向依赖 WS / REST 装配面；而 `setSttConfig` 写盘后的热更腿是
 * `SttService.create()` → `sttServiceRef.set` → `broadcastServerConfig`。
 * 这里按「数据根 → 回调」登记装配面（镜像 `LiveSessions.localAnchorSub` /
 * `CuWatchSignal.handler` 先例），云同步物化落盘后调用 `notifyStt/notifyTts`，
 * 设备 B 无需重启也不需要手工重配即生效；未装配（测试 / 无 WS 场景）= no-op。
 *
 * 键 = 数据根字符串：同一 JVM 里测试会换根，按根寻址互不串扰。
 * 🔴 回调失败只记异常类名——绝不打印配置内容或凭据值。
 */
object SpeechConfigReload:

  private val logger = NebflowLogger.forName("nebflow.speech-reload")
  private val sttCallbacks = new ConcurrentHashMap[String, () => Unit]()
  private val ttsCallbacks = new ConcurrentHashMap[String, () => Unit]()

  def registerStt(root: os.Path, reload: () => Unit): Unit =
    sttCallbacks.put(root.toString, reload)

  def registerTts(root: os.Path, reload: () => Unit): Unit =
    ttsCallbacks.put(root.toString, reload)

  /** 测试清场用：摘掉指定数据根上的两个回调（幂等）。 */
  def clear(root: os.Path): Unit =
    sttCallbacks.remove(root.toString)
    ttsCallbacks.remove(root.toString)

  def notifyStt(root: os.Path): Unit = invoke(sttCallbacks, root, "stt")

  def notifyTts(root: os.Path): Unit = invoke(ttsCallbacks, root, "tts")

  private def invoke(map: ConcurrentHashMap[String, () => Unit], root: os.Path, label: String): Unit =
    Option(map.get(root.toString)).foreach { cb =>
      try cb()
      catch
        case e: Throwable =>
          logger.warnSync(s"[speech-reload] $label config hot reload failed: ${e.getClass.getSimpleName}")
    }

end SpeechConfigReload
