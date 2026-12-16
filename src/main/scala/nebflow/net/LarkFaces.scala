package nebflow.net

/**
 * 飞书 Lark SDK 出站构造面（统一出站网络层 · 阶段 3 第二批收编，2026-12-02）。
 *
 * 出站闸（`scripts/check-outbound-net.mjs`）的落位点：`WsClient.Builder` /
 * `com.lark.oapi.ws.Client` / `LarkClient.newBuilder` / `com.lark.oapi.Client.newBuilder`
 * 的语法命中只许出现在 `nebflow/net/` 层内（SDK 持有连接的构造点；请求体 builder
 * 如 `CreateMessageReq.newBuilder` 不是连接，闸不匹配）。本面承载组二两腿：
 *   - `social/FeishuChannel.sendText / sendInteractive` 与
 *     `social/outbound/RichFeishuAdapter.client` 的 REST 客户端（每调用新建）；
 *   - `social/FeishuChannel.Listener.start` 的 WS 长连客户端（每连接新建）。
 *
 * 口径（裁定②同款「只收构造点」）：builder 链的参数（appId/appSecret/baseUrl/
 * eventHandler/autoReconnect）由腿逐字透传；**消费面留腿**——REST 的
 * `im().v1().message().create(req)` 调用链、WS 的 `start()/awaitReady/close`
 * 生命周期与失败折返全在腿。零 memoize（改前三处 REST 每调用新建、WS 每连接
 * 新建——SDK 自持连接池/重连，共享会改资源语义）。SDK 类型在此露出：[[WsHandle]]
 * 类型别名供腿侧字段声明（腿内零 `com.lark.oapi.ws.Client` 字面——import 行也算
 * 命中，见闸「保守面」注释）。
 */
object LarkFaces:

  private val log = nebflow.shared.NebflowLogger.forName("nebflow.net.lark")

  /**
   * `com.lark.oapi.ws.Client` 的层内类型别名——腿侧字段/局部量声明用它，
   * 不在腿内写 SDK ws 客户端 FQN（闸对 `com.lark.oapi.ws.Client` 的保守匹配
   * 含 import 行；类型引用也判命中，只有本层可写）。
   */
  type WsHandle = com.lark.oapi.ws.Client

  /**
   * 飞书 REST 客户端单一构造点（`com.lark.oapi.Client.newBuilder(appId, appSecret)
   * .openBaseUrl(baseUrl).build()` 逐字——sendText/sendInteractive/RichFeishuAdapter
   * 三处改前同链同参）。[[baseUrl]] 用 SDK 的 `BaseUrlEnum`（FeiShu/LarkSuite，
   * FeishuChannel.baseUrlFor 的产物）原样透传。每调用新建，零 memoize。
   */
  def restClient(
    appId: String,
    appSecret: String,
    baseUrl: com.lark.oapi.core.enums.BaseUrlEnum
  ): com.lark.oapi.Client =
    com.lark.oapi.Client.newBuilder(appId, appSecret).openBaseUrl(baseUrl).build()

  /**
   * 飞书 WS 长连客户端单一构造点（`new com.lark.oapi.ws.Client.Builder(appId, appSecret)
   * .eventHandler(handler).domain(domain).autoReconnect(autoReconnect).build()`
   * 逐字——Listener.start 改前同链同参；eventHandler 是腿装配的
   * `EventDispatcher`（回调对与 P2 handler 都在腿），start/awaitReady/close
   * 生命周期留在腿）。每连接新建，零 memoize。
   */
  def wsClient(
    appId: String,
    appSecret: String,
    eventHandler: com.lark.oapi.event.EventDispatcher,
    domain: String,
    autoReconnect: Boolean
  ): WsHandle =
    new com.lark.oapi.ws.Client.Builder(appId, appSecret)
      .eventHandler(eventHandler)
      .domain(domain)
      .autoReconnect(autoReconnect)
      .build()

  /**
   * 关闭 WS 客户端并回收它创建的线程（事故修复 P0-2，2026-12-16）。
   *
   * `com.lark.oapi.ws.Client.close()` 只置 `userClosed` 并关 websocket，**从不
   * shutdown** 构造时创建的 `Executors.newFixedThreadPool(availableProcessors*2+1)`
   * （默认 ThreadFactory ⇒ 非守护线程 `pool-N-thread-M`）。每次重连/重建（飞书桥健康
   * 看门狗每 30 分钟一次）都会新建一个 Client，泄漏的池让主程序结束后的 JVM 永远
   * 不退出（事故现场 ~1070 非守护线程、2.5 小时不退）。
   *
   * 这里在 `close()` 后经反射拿到 SDK 的 `executor` 与 `httpClient`（SDK 无公开
   * 生命周期钩子），`shutdownNow()` 线程池并取消/释放 OkHttp 的 Dispatcher/连接池。
   * 任一步失败只记 warn，不阻断其余清理。
   */
  def closeWsClient(client: WsHandle): Unit =
    try client.close()
    catch
      case e: Exception =>
        log.warnSync(s"lark ws close: close() threw ${e.getClass.getSimpleName}: ${String.valueOf(e.getMessage)}")
    privateField(client, "executor").foreach { executor =>
      try
        executor match
          case es: java.util.concurrent.ExecutorService =>
            es.shutdownNow()
            ()
          case _ => ()
      catch
        case e: Exception =>
          log.warnSync(
            s"lark ws close: shutdownNow threw ${e.getClass.getSimpleName}: ${String.valueOf(e.getMessage)}"
          )
    }
    privateField(client, "httpClient").foreach { http =>
      http match
        case c: com.lark.oapi.okhttp.OkHttpClient =>
          try c.dispatcher().cancelAll()
          catch
            case e: Exception =>
              log.warnSync(s"lark ws close: dispatcher.cancelAll threw ${e.getClass.getSimpleName}")
          try Option(c.dispatcher().executorService()).foreach(_.shutdown())
          catch
            case e: Exception =>
              log.warnSync(s"lark ws close: dispatcher executor shutdown threw ${e.getClass.getSimpleName}")
          try c.connectionPool().evictAll()
          catch
            case e: Exception =>
              log.warnSync(s"lark ws close: connectionPool.evictAll threw ${e.getClass.getSimpleName}")
        case _ => ()
    }

  private def privateField(target: AnyRef, name: String): Option[AnyRef] =
    try
      val field = target.getClass.getDeclaredField(name)
      field.setAccessible(true)
      Option(field.get(target))
    catch
      case e: Exception =>
        log.warnSync(
          s"lark ws close: cannot read field '$name' (${e.getClass.getSimpleName}); pooled threads may linger"
        )
        None

end LarkFaces
