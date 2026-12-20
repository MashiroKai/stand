package nebflow.core.secrets

import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, StandardOpenOption}
import java.time.Instant

/**
 * 密钥删除/物化审计（台账 #5492，2026-12-20）。
 *
 * 背景：12-18/19 两台机密钥库被静默清空时，引擎内唯一静默删除路径
 * （账号云同步 `deleteLocalSecret`）与唯一静默物化写路径（`writeLocalSecret`——
 * PC 13:26:09 的 weixin token + meta + catalog 三连写唯一形状）都零日志，
 * 取证的最大障碍就是「删除者不留痕」。本模块给这些路径补逐条审计：
 *
 *   - 每条记录一行 JSON，追加到 `<dataRoot>/logs/secrets-audit.jsonl`
 *     （引擎日志轮转不掉、跨重启可 grep）；
 *   - 同内容镜像一行引擎日志（`[secrets-audit]` 前缀）；
 *   - 🔴 记录只含 时间/name/action/source/detail——**值的零暴露**（与
 *     SecretsStore 红线①同一条；审计绝不读密钥文件）；
 *   - 审计失败只吞（warn 一行）——审计是旁路观测，绝不反向阻断业务删除。
 *
 * 接线点（逐条）：SecretsStore.delete（source=panel/perception/api）、
 * AccountCloudSyncService.deleteLocalSecret（action=delete, source=account-sync）、
 * AccountCloudSyncService.writeLocalSecret（action=write, source=account-sync）。
 */
object SecretsAudit:

  private val logger = NebflowLogger.forName("stand.secrets-audit")

  /** 审计文件名（`<dataRoot>/logs/secrets-audit.jsonl`）。 */
  val FileName: String = "secrets-audit.jsonl"

  /**
   * 追加一条审计。`dataRoot` = 被审计数据根（显式传入——调用方来自
   * SecretsStore/AccountCloudSyncService 各自的 dataRoot 字段，测试天然密闭，
   * 多账号根各得一条审计流）。`action` ∈ delete|write；`source` = 触发来源
   * （panel|perception|account-sync|api）；`detail` = 追加上下文
   * （如同步 itemKey / 调用方），调用方保证自身不含值。
   */
  def append(dataRoot: os.Path, action: String, name: String, source: String, detail: String = ""): Unit =
    val line =
      JsonLine(
        "ts" -> Instant.now().toString,
        "action" -> action,
        "name" -> name,
        "source" -> source,
        "detail" -> detail
      ).render
    try
      val logsDir = dataRoot / "logs"
      Files.createDirectories(logsDir.toNIO)
      Files.write(
        (logsDir / FileName).toNIO,
        (line + "\n").getBytes(StandardCharsets.UTF_8),
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
      logger.warnSync(s"[secrets-audit] $line")
    catch
      case e: Throwable =>
        logger.warnSync(
          s"[secrets-audit] audit write failed: ${e.getClass.getSimpleName} (action=$action name=$name source=$source)"
        )

  /** 极小 JSON 行拼装（字段值由调用方保证为安全字符串；此处只做转义）。 */
  private final case class JsonLine(fields: (String, String)*):

    def render: String =
      fields
        .map { (k, v) =>
          "\"" + k + "\":" + io.circe.Json.fromString(v).noSpaces
        }
        .mkString("{", ",", "}")

end SecretsAudit
