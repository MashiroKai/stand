package nebflow.shared

import io.circe.Json
import io.circe.syntax.*

/**
 * M1a memory-index payload helpers shared by REST/WS save + read responses.
 *
 * Author ruling 2026-12-19 14:30: bytes > 4096 hard-refuse; line count (> 25)
 * is advisory only and never blocks a write. These JSON shapes give the UI the
 * actual bytes, hard limit, case count, count guideline and whether the flag is
 * advisory-only.
 */
object MemoryIndexPayload:

  /** Nested object placed under `memoryMeta` on successful profile/memory reads/saves. */
  def metaJson(content: String): Json =
    val m = MemoryBudget.indexMeta(content)
    Json.obj(
      "bytes" -> m.bytes.asJson,
      "limitBytes" -> m.limitBytes.asJson,
      "softLimitBytes" -> m.softLimitBytes.asJson,
      "caseCount" -> m.caseCount.asJson,
      "caseLimit" -> m.caseLimit.asJson,
      "advisoryOnly" -> m.advisoryOnly.asJson,
      "advisoryReasons" -> m.advisoryReasons.asJson
    )

  /**
   * Flat fields merged into a rejected save response (`advisoryOnly=false` because
   * the write was actually refused — by byte hard cap or index format validation).
   *
   * 2026-12-22 批：`error` 面向用户（[[friendlyMessage]]，人话 + 可行动提示），
   * `detail` 保留原始机制文案（裸路径 / 英文正文 / 内部码）供日志与高级排障；
   * 手机 / 桌面 UI 只展示 `error`，不再把裸绝对路径 + 英文内部码直接怼在页面上。
   */
  def rejectedFields(content: String, code: String, detail: String): Json =
    val m = MemoryBudget.indexMeta(content)
    Json.obj(
      "error" -> friendlyMessage(code, detail).asJson,
      "detail" -> detail.asJson,
      "code" -> code.asJson,
      "bytes" -> m.bytes.asJson,
      "limitBytes" -> m.limitBytes.asJson,
      "softLimitBytes" -> m.softLimitBytes.asJson,
      "caseCount" -> m.caseCount.asJson,
      "caseLimit" -> m.caseLimit.asJson,
      "advisoryOnly" -> false.asJson,
      "advisoryReasons" -> m.advisoryReasons.asJson
    )

  /**
   * 面向用户的错误一句话：按稳定码分派成人话 + 可行动提示；未登记码回落原始
   * detail（不吞错）。原始机制文案永远在 `detail` / 日志侧，不进 UI 主文案。
   */
  def friendlyMessage(code: String, detail: String): String =
    val base = code match
      case MemoryWriteGate.Code.IndexValidation =>
        "记忆索引格式不合规，这次保存没有生效（原文件未改动）。请把记忆索引改成每行一条「- 触发场景 → 记忆来源」，且「记忆来源」以合法工具名、命令、库名或路径开头，再重新保存。"
      case MemoryWriteGate.Code.Budget =>
        "记忆内容超出大小上限，这次保存没有生效（原文件未改动）。请先删掉过期、重复的条目，或把最大的小节缩下去，再重新保存。"
      case MemoryWriteGate.Code.Snapshot =>
        "保存前的自动备份没有完成，已中止写入（原文件未改动）。请检查磁盘空间或权限后重试。"
      case _ => detail
    appendOffendingSnippet(code, base, detail)

  /** 索引格式拒绝时，从原始 detail 摘出第一个「…」问题片段附在提示后（找不到则原样）。 */
  private def appendOffendingSnippet(code: String, base: String, detail: String): String =
    if code != MemoryWriteGate.Code.IndexValidation then base
    else
      "「([^」]{1,120})」".r
        .findFirstMatchIn(detail)
        .map(m => s"$base 问题片段：「${m.group(1).take(60)}」。")
        .getOrElse(base)

end MemoryIndexPayload
