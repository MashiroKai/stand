package nebflow.core.secrets

import java.util.concurrent.atomic.AtomicReference

/**
 * 轻量变更通知钩子：让 `SecretsStore` / `ConfigCredentialStore` / `ConfigService`
 * / `CanvasFavoritesRoutes` 在本地写入/删除/改元数据后通知 `AccountCloudSyncService`
 * （若已开启且已解锁）触发增量推送，避免 `core` / `service` 包反向依赖 `gateway` 包；
 * 同时通过线程本地抑制标记防止云端拉取落地时产生回声推送。
 *
 * 三个通知面：机密（`onSecretChange`）、配置（`onConfigChange`）、收藏
 * （`onFavoritesChange`）。收藏走同一套抑制语义——云端物化回本机时不得回声推送。
 */
object AccountCloudSyncHooks:

  private val onSecretChangeRef = new AtomicReference[(os.Path, String) => Unit]((_, _) => ())
  private val onSecretExplicitDeleteRef = new AtomicReference[(os.Path, String) => Unit]((_, _) => ())
  private val onConfigChangeRef = new AtomicReference[os.Path => Unit](_ => ())
  private val onFavoritesChangeRef = new AtomicReference[os.Path => Unit](_ => ())
  private val onSessionReadyRef = new AtomicReference[() => Unit](() => ())
  private val onSessionClearedRef = new AtomicReference[() => Unit](() => ())

  private val suppressTls = new ThreadLocal[java.lang.Boolean]:
    override def initialValue(): java.lang.Boolean = java.lang.Boolean.FALSE

  def register(
    onSecretChange: (os.Path, String) => Unit,
    onConfigChange: os.Path => Unit,
    onFavoritesChange: os.Path => Unit = _ => (),
    /**
     * 用户**显式删除**一个密钥（`SecretsStore.delete` 成功路径）的通知面。
     * 账号云同步只在收到这条通知后才允许为 `secrets` 条目生成墓碑——同步推断
     * （「本地文件不在」）绝不生成密钥墓碑（2026-12-19 事故修复 O3）。
     */
    onSecretExplicitDelete: (os.Path, String) => Unit = (_, _) => ()
  ): Unit =
    onSecretChangeRef.set(onSecretChange)
    onSecretExplicitDeleteRef.set(onSecretExplicitDelete)
    onConfigChangeRef.set(onConfigChange)
    onFavoritesChangeRef.set(onFavoritesChange)

  def registerSessionCallbacks(onReady: () => Unit, onCleared: () => Unit): Unit =
    onSessionReadyRef.set(onReady)
    onSessionClearedRef.set(onCleared)

  def notifyAccountSessionReady(): Unit =
    try onSessionReadyRef.get()()
    catch case _: Throwable => ()

  def notifyAccountSessionCleared(): Unit =
    try onSessionClearedRef.get()()
    catch case _: Throwable => ()

  def withSuppressed[A](f: => A): A =
    val prev = suppressTls.get()
    suppressTls.set(java.lang.Boolean.TRUE)
    try f
    finally suppressTls.set(prev)

  def isSuppressed: Boolean = suppressTls.get().booleanValue()

  def notifySecretChanged(dataRoot: os.Path, name: String): Unit =
    if !isSuppressed then
      try onSecretChangeRef.get()(dataRoot, name)
      catch case _: Throwable => ()

  /** 用户显式删除密钥：记下「这条墓碑是用户本意」，供下一次同步上行。 */
  def notifySecretExplicitlyDeleted(dataRoot: os.Path, name: String): Unit =
    if !isSuppressed then
      try onSecretExplicitDeleteRef.get()(dataRoot, name)
      catch case _: Throwable => ()

  def notifyConfigChanged(dataRoot: os.Path): Unit =
    if !isSuppressed then
      try onConfigChangeRef.get()(dataRoot)
      catch case _: Throwable => ()

  /** 本机收藏档被前端改动（增 / 删 / 整表迁移）后通知同步引擎防抖推送。 */
  def notifyFavoritesChanged(dataRoot: os.Path): Unit =
    if !isSuppressed then
      try onFavoritesChangeRef.get()(dataRoot)
      catch case _: Throwable => ()

end AccountCloudSyncHooks
