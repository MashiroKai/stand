package nebflow.core.browser

import io.circe.Json
import io.circe.syntax.*

import java.util.concurrent.atomic.AtomicBoolean

/**
 * Caller serializes this object's operations away from the CDP listener thread.
 *
 * `onFrame`（BU 按需围观入口批 · 支1，2026-12-02）：帧扇出缝——单泵多订核
 * （[[BrowserWatchHub]]）用它把每帧递给全部订户。CDP listener 线程内联调用，
 * 实现必须只做内存写（不许阻塞、不许再发 CDP 命令）。缺省 no-op = 既有单订
 * 用法（接管独占泵）逐字节兼容。
 */
private[nebflow] final class BrowserScreencast(
  send: (String, Json) => Unit,
  onFailure: () => Unit = () => (),
  onFrame: (String, Json) => Unit = (_, _) => (),
  // cu-align-1（2026-12-14）：围观泵 everyNthFrame=2（隔帧抽取，降 CDP→引擎流量）；
  // 接管独占泵缺省 1（低延迟不受影响）。
  everyNthFrame: Int = 1
) extends BrowserFrameSource:
  private val stopped = new AtomicBoolean(false)
  private val frames = new BrowserFramePump
  private val executor = java.util.concurrent.Executors.newSingleThreadExecutor()
  private val failure = new AtomicBoolean(false)

  /** 当前生效的采样档（[[setEveryNth]] 重发后同步更新；初值 = 构造参数）。 */
  var currentEveryNth: Int = math.max(1, everyNthFrame)

  def start(): Unit =
    send("Page.startScreencast", screencastParams(currentEveryNth))

  /**
   * bu-canvas-only-smooth 批（2026-12-21 作者令）：泵采样档再协商——重发
   * `Page.startScreencast` 换 `everyNthFrame`（单泵多订核在接管订户进场/散场时换档：
   * 接管在场 ⇒ 1（低延迟），纯围观 ⇒ 2（cu-align-1 降 CDP→引擎流量））。
   * 已停泵（close 后）no-op。低频路径，调用方经 hub 锁串行（[[BrowserWatchHub]]）。
   */
  def setEveryNth(everyNth: Int): Unit =
    val n = math.max(1, everyNth)
    if !stopped.get then
      send("Page.startScreencast", screencastParams(n))
      currentEveryNth = n

  /**
   * bu-local-native-fidelity（2026-12-21 作者令）：捕获预算**原生档**——不设
   * maxWidth/maxHeight（CDP 按会话窗口原生尺寸出帧），JPEG q90（近无损观感）。
   * 降采样只属于远端 NebLink 腿：路由层逐连接缩档
   * （[[nebflow.core.browser.BrowserStreamTier]]，720/q45），泵侧单一预算不分腿——
   * 本机/LAN 直连直收原生原帧，远端腿隧道流量口径不变（降档发生在入隧道前）。
   */
  private def screencastParams(everyNth: Int): Json =
    Json.obj(
      "format" -> "jpeg".asJson,
      "quality" -> 90.asJson,
      "everyNthFrame" -> math.max(1, everyNth).asJson
    )

  def input(params: Json): Unit =
    if !BrowserTakeoverInput.valid(params) then throw new IllegalArgumentException("invalid browser input")
    val kind = params.hcursor.get[String]("type").getOrElse("")
    val method = kind match
      case "insertText" => "Input.insertText"
      case "keyDown" | "keyUp" => "Input.dispatchKeyEvent"
      case _ => "Input.dispatchMouseEvent"
    val body = if kind == "insertText" then params.mapObject(_.remove("type")) else params
    send(method, body)

  def frame(params: Json): Unit =
    val c = params.hcursor
    for
      id <- c.get[Int]("sessionId").toOption
      data <- c.get[String]("data").toOption
    do
      val metadata = c.downField("metadata").focus.getOrElse(Json.obj())
      try
        val startDrain = frames.offer(id, Json.obj("data" -> data.asJson, "metadata" -> metadata).noSpaces)
        if startDrain then executor.execute(() => drain())
        onFrame(data, metadata)
      catch case _: Exception => fail()

  private def drain(): Unit =
    var next = frames.nextAck()
    while next.nonEmpty do
      try send("Page.screencastFrameAck", Json.obj("sessionId" -> next.get.asJson))
      catch case _: Exception => fail()
      next = frames.nextAck()

  private def fail(): Unit =
    if failure.compareAndSet(false, true) then
      try onFailure()
      catch case _: Exception => ()

  def take(): Option[String] = frames.takeFrame()

  def close(): Unit =
    if stopped.compareAndSet(false, true) then
      executor.shutdownNow()
      send("Page.stopScreencast", Json.obj())
