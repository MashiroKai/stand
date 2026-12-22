package nebflow.core.daemon

import io.circe.generic.semiauto.*
import io.circe.syntax.*
import io.circe.{Decoder, Encoder, Json}

/** A daemon configuration entry stored in daemons.json. */
case class DaemonConfig(
  id: String,
  name: String,
  command: List[String],
  cwd: Option[String] = None,
  env: Map[String, String] = Map.empty,
  autoStart: Boolean = false,
  restartOnExit: Boolean = false,
  port: Option[Int] = None,
  // --- Crash detection & auto-restart (all optional, backward compatible) ---
  /**
   * Base delay (seconds) for the first auto-restart; doubles per attempt
   *      (exponential backoff), capped at 60s.
   */
  restartBackoffSec: Int = 2,
  /** Give up after this many consecutive crash restarts (crash-loop protection). */
  restartMaxAttempts: Int = 5,
  /**
   * A run longer than this (seconds) resets the consecutive-crash counter,
   *      so a daemon that crashes once a day is never falsely exhausted.
   */
  restartStableWindowSec: Int = 60,
  /**
   * Active health-check interval (seconds): periodically TCP-probes `port`
   *      and treats the daemon as crashed when it stays closed while the process
   *      is alive. 0 disables the active health check (only process-exit
   *      detection remains).
   */
  healthCheckSec: Int = 15,
  /**
   * #5820（常驻进程面板按 Bot 分组）：可选归属 Bot（`bots.json` 的
   * `BotRecord.id`）。稀疏键纪律与 `configPanel` 同款：None ⇒ 编码**省键**
   * （既有 daemons.json 读入写出逐字节等价），Some ⇒ 面板按该 Bot 分组展示。
   * 不在此处对 bots.json 做存在性校验（daemons.json 是 AGENT-WRITABLE 面，
   * 解码必须全量）；Bot 未知名/已删时前端组头回退显示原始 id。
   */
  ownerBotId: Option[String] = None,
  /**
   * Optional config-panel declaration (daemonpanel Phase A). Raw JSON — the
   *      declaration is validated by DaemonPanelSchema (closed field-type
   *      whitelist + whole-declaration fail-closed); `None` (or absent key in
   *      daemons.json) means "no config panel" and is the zero-migration
   *      backward-compatible default for every pre-existing config.
   */
  configPanel: Option[Json] = None,
  /**
   * TCP 探测主机（#5813 USTC 号池批，2026-12-22）。缺省 None ⇒ 既有行为逐字不变
   *      （先 127.0.0.1 后 ::1 兜底）。号池只绑 tailscale IP（100.94.94.15:8791，
   *      不监听 127.0.0.1）⇒ 必须声明 probeHost，预检/健康检查/接管探针才看得见它。
   */
  probeHost: Option[String] = None
)

object DaemonConfig:

  /**
   * Derived encoder, with the `configPanel` / `probeHost` keys DROPPED when
   *      None: a panel-less / default-probe config must re-serialize
   *      byte-for-byte as it always did (legacy daemons.json is never
   *      rewritten with default-valued keys — zero migration). Same
   *      sparse-key rule for `ownerBotId` (#5820): an unassigned daemon
   *      re-serializes without the key.
   */
  given Encoder[DaemonConfig] = deriveEncoder[DaemonConfig].mapJson { json =>
    json.asObject match
      case Some(obj) =>
        val dropKeys = List("configPanel", "probeHost", "ownerBotId").filter(k => obj(k).exists(_.isNull))
        if dropKeys.isEmpty then json
        else Json.fromJsonObject(dropKeys.foldLeft(obj)((o, k) => o.remove(k)))
      case _ => json
  }

  given Decoder[DaemonConfig] = Decoder.instance { c =>
    for
      id <- c.downField("id").as[String]
      name <- c.downField("name").as[String]
      commandRaw <- c.downField("command").as[Json]
      command = commandRaw.asString match
        case Some(s) => s.split("\\s+").toList.filter(_.nonEmpty)
        case None => commandRaw.as[List[String]].getOrElse(Nil)
      cwd <- c.downField("cwd").as[Option[String]]
      env <- c.downField("env").as[Option[Map[String, String]]]
      autoStart <- c.downField("autoStart").as[Option[Boolean]]
      restartOnExit <- c.downField("restartOnExit").as[Option[Boolean]]
      port <- c.downField("port").as[Option[Int]]
      restartBackoffSec <- c.downField("restartBackoffSec").as[Option[Int]]
      restartMaxAttempts <- c.downField("restartMaxAttempts").as[Option[Int]]
      restartStableWindowSec <- c.downField("restartStableWindowSec").as[Option[Int]]
      healthCheckSec <- c.downField("healthCheckSec").as[Option[Int]]
      // #5820: optional owning Bot id. An explicit JSON null (or absent key, or
      // blank string) normalizes to None — same tolerance family as the rest.
      ownerBotId <- c.downField("ownerBotId").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty))
      // Raw declaration JSON; DaemonPanelSchema is its only validator. An
      // explicit JSON null is normalized to None (same as an absent key).
      configPanel <- c.downField("configPanel").as[Option[Json]]
      // #5813: explicit JSON null (same as absent) normalizes to None.
      probeHost <- c.downField("probeHost").as[Option[String]]
    yield DaemonConfig(
      id,
      name,
      command,
      cwd,
      env.getOrElse(Map.empty),
      autoStart.getOrElse(false),
      restartOnExit.getOrElse(false),
      port,
      restartBackoffSec.getOrElse(2),
      restartMaxAttempts.getOrElse(5),
      restartStableWindowSec.getOrElse(60),
      healthCheckSec.getOrElse(15),
      ownerBotId,
      configPanel.filterNot(_.isNull),
      probeHost
    )
  }

end DaemonConfig

/** Runtime status of a managed daemon. */
enum DaemonStatus:
  case Stopped, Running, Crashed, Starting

object DaemonStatus:
  // Serialize as lowercase string ("running"), matching the frontend's
  // `daemon-status ${status}` CSS class contract. The Scala 3 derived
  // encoder would emit {"Running": {}} which the frontend can't use.
  given Encoder[DaemonStatus] = Encoder.encodeString.contramap(_.toString.toLowerCase)

  given Decoder[DaemonStatus] = Decoder.decodeString.emap(s =>
    DaemonStatus.values.find(_.toString.equalsIgnoreCase(s)).toRight(s"Unknown daemon status: $s")
  )
end DaemonStatus

/** Full runtime status of a daemon — returned by REST API. */
case class DaemonState(
  id: String,
  name: String,
  status: DaemonStatus,
  pid: Option[Long] = None,
  startedAt: Option[Long] = None,
  exitCode: Option[Int] = None,
  recentOutput: String = "",
  command: List[String] = Nil,
  port: Option[Int] = None,
  // Independent reachability probe: true when a TCP connect to `port` succeeds.
  // Decoupled from process status — an externally-started server (not managed by
  // DaemonService) can still be reachable, and a dead port makes a live process
  // non-clickable. None when the config declares no port.
  portOpen: Option[Boolean] = None
)

object DaemonState:
  given Encoder[DaemonState] = deriveEncoder
  given Decoder[DaemonState] = deriveDecoder

/** Root config file format: { "daemons": [ ... ] } */
case class DaemonConfigFile(daemons: List[DaemonConfig] = Nil)

object DaemonConfigFile:
  given Encoder[DaemonConfigFile] = deriveEncoder
  given Decoder[DaemonConfigFile] = deriveDecoder

/**
 * Boot fan-out selection policy（常驻进程统一批 2026-12-21；作者令「常驻进程是
 * 需要跟随stand启动而启动的」）。纯函数单源：GatewayMain boot 腿据此预筛
 * daemons.json 再喂 `DaemonService.autoStartConfigs`，spec 同源钉住。
 *
 *   - 只拉 `autoStart = true` 的条目（自启动开关 = 定义的一部分，面板可翻）；
 *   - `perceptionSealed = true`（Mail 封存态）时剔除引擎内置感知条目
 *     [[PerceptionEntryId]]——prepare 不跑就不该有新条目，历史残留也不许被
 *     boot 扇出拉起（引擎内置感知通道不随用户常驻面板起停）。
 */
object ResidentBootPolicy:

  /** 引擎内置感知守护进程的托管条目 id（daemons.json；PerceptionDaemonDock 同源）。 */
  val PerceptionEntryId: String = "perception-daemon"

  def bootConfigs(configs: List[DaemonConfig], perceptionSealed: Boolean): List[DaemonConfig] =
    val sealedSafe = if perceptionSealed then configs.filterNot(_.id == PerceptionEntryId) else configs
    sealedSafe.filter(_.autoStart)

end ResidentBootPolicy

/**
 * Runtime marker persisted when DaemonService spawns a process
 * (~/.nebflow/daemon-pids.json). Lets a NEW instance identify and kill
 * processes orphaned by an abnormally-killed previous instance (SIGKILL /
 * restart-script escalation) that would otherwise hold the daemon's port
 * forever — the "Dev Server 无法打开" ghost. Removed on clean stop; cleared
 * at boot after reclaim.
 */
case class DaemonPidMarker(
  id: String,
  pid: Long,
  name: String,
  port: Option[Int] = None,
  /** process start epoch-ms, recorded at spawn — pid-reuse guard at reclaim. */
  startedAt: Long = 0L
)

object DaemonPidMarker:
  given Encoder[DaemonPidMarker] = deriveEncoder
  given Decoder[DaemonPidMarker] = deriveDecoder

/** Marker file root format: { "markers": [ ... ] } */
case class DaemonPidMarkerFile(markers: List[DaemonPidMarker] = Nil)

object DaemonPidMarkerFile:
  given Encoder[DaemonPidMarkerFile] = deriveEncoder
  given Decoder[DaemonPidMarkerFile] = deriveDecoder
