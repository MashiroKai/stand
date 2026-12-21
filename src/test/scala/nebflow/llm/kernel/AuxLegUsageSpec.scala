package nebflow.llm.kernel

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.LlmUsageRecord
import nebflow.shared.{Message, MessageRole, TokenUsage}

import java.util.concurrent.atomic.AtomicReference

import scala.collection.mutable

/**
 * B 项（辅腿统一入账，2026-12-19）单元测试：
 *   · **不变式：凡 `CacheStats.record` 的路径必有一条 usage 记录**——
 *     ① 运行期：`LlmKernel.meter`（非流辅腿）有 usage ⇒ 实测入账，无 usage ⇒ 估算入账，
 *        每次成功响应恰好一条 `UsageSink.emit`（与 `CacheStats.record` 同点位）；
 *     ② 源码闸：`CacheStats.record(` 的生产调用点只允许在内核/interface/CacheAttribution，
 *        且前两者同文件内 80 行内必有 `UsageSink.emit`；流式辅腿 `LlmKernel.stream`
 *        必须经 `meterStream` 包装（终结器写成功/失败估算记录）。
 */
class AuxLegUsageSpec extends FunSuite:

  private def call(site: KernelCallSites.Site = KernelCallSites.ColdPreCompact): LlmKernel.KernelCall =
    LlmKernel.KernelCall(
      site = site,
      systemPrefix = LlmKernel.SystemPrefix.Absent(KernelCallSites.ColdPreCompactAbsence),
      messages = List(Message(MessageRole.User, Left("remember this: " + "x" * 400))),
      source = LlmKernel.CandidateSource.SmallLlmModel,
      sessionId = Some("mem-extract-spec"),
      agentId = Some("memory-extractor"),
      meterKind = LlmKernel.MeterKind.Probe
    )

  private def withSink(body: mutable.ListBuffer[LlmUsageRecord] => IO[Unit]): Unit =
    val buf = mutable.ListBuffer.empty[LlmUsageRecord]
    LlmKernel.UsageSink.install(r => IO { buf += r; () })
    try body(buf).unsafeRunSync()
    finally LlmKernel.UsageSink.clear()

  test("LlmKernel.meter: provider usage ⇒ exactly one provider-sourced record (cacheWrite/reasoning mapped)"):
    withSink { buf =>
      val reply = LlmKernel.KernelReply(
        reply = "ok",
        usage = Some(
          TokenUsage(
            inputTokens = 123,
            outputTokens = 45,
            cacheReadTokens = Some(100),
            cacheWriteTokens = Some(7),
            reasoningTokens = Some(9)
          )
        ),
        providerId = "zhipu",
        model = "glm-5.4"
      )
      LlmKernel.meter(call(), Some(reply), None).map { _ =>
        assertEquals(buf.size, 1)
        val r = buf.head
        assertEquals(r.usageSource, LlmUsageRecord.UsageSourceProvider)
        assertEquals(r.status, LlmUsageRecord.StatusOk)
        assertEquals(r.inputTokens, 123)
        assertEquals(r.outputTokens, 45)
        assertEquals(r.cacheWriteTokens, Some(7L))
        assertEquals(r.reasoningTokens, Some(9L))
        assertEquals(r.siteId, Some("cold-pre-compact"))
        assertEquals(r.provider, "zhipu")
        assertEquals(r.model, "glm-5.4")
      }
    }

  test("LlmKernel.meter: reply without usage ⇒ exactly one estimated record (counted, source=estimated)"):
    withSink { buf =>
      val reply = LlmKernel.KernelReply(reply = "a" * 200, usage = None, providerId = "QoderCN", model = "auto")
      LlmKernel.meter(call(), Some(reply), None).map { _ =>
        assertEquals(buf.size, 1, "no-usage reply must still be booked (estimated)")
        val r = buf.head
        assertEquals(r.usageSource, LlmUsageRecord.UsageSourceEstimated)
        assertEquals(r.status, LlmUsageRecord.StatusOk)
        assert(r.inputTokens > 0, s"estimated input must be positive: ${r.inputTokens}")
        assert(r.outputTokens > 0, s"estimated output must be positive: ${r.outputTokens}")
        assertEquals(r.cacheWriteTokens, None)
        assertEquals(r.reasoningTokens, None)
      }
    }

  test("LlmKernel.meter: no outcome ⇒ no usage row (no phantom record)"):
    withSink { buf =>
      LlmKernel.meter(call(), None, Some(("zhipu", "glm-5.4"))).map { _ =>
        assertEquals(buf.size, 0)
      }
    }

  test("invariant: every CacheStats.record path has a usage record (source scan)"):
    val repoRoot = Iterator
      .iterate(os.pwd)(_ / os.up)
      .takeWhile(p => p != p / os.up)
      .find(p => os.exists(p / "src" / "main" / "scala" / "nebflow"))
      .getOrElse(throw new AssertionError(s"cannot locate repo root from ${os.pwd}"))
    val root = repoRoot / "src" / "main" / "scala"
    val files = os.walk(root).filter(p => p.last.endsWith(".scala") && os.isFile(p)).toList
    def codeLines(p: os.Path): List[(Int, String)] =
      os.read
        .lines(p)
        .zipWithIndex
        .map((t, i) => (i + 1, t))
        .toList
        .filterNot { case (_, t) =>
          val s = t.trim
          s.startsWith("//") || s.startsWith("*") || s.startsWith("/*")
        }
    val hits = files.flatMap { p =>
      codeLines(p).filter(_._2.contains("CacheStats.record(")).map((ln, txt) => (p.relativeTo(root).toString, ln, txt))
    }
    assert(hits.nonEmpty, "scan found no CacheStats.record call sites")
    val allowed = Set(
      "nebflow/llm/interface.scala",
      "nebflow/llm/kernel/LlmKernel.scala",
      "nebflow/llm/CacheAttribution.scala"
    )
    val bad = hits.filterNot(h => allowed.contains(h._1))
    assert(bad.isEmpty, s"CacheStats.record outside known metered files: $bad")
    // interface.scala (non-stream send) and LlmKernel.meter: UsageSink.emit within 80 lines
    // 注意：窗口必须用「原始行号」判定——codeLines 过滤了注释行，过滤后列表的
    // 下标与原始行号错位，会把 80 行内的 emit 误判为缺失（本批实测踩过）。
    for file <- List("nebflow/llm/interface.scala", "nebflow/llm/kernel/LlmKernel.scala") do
      val p = file.split("/").foldLeft(root)(_ / _)
      val numbered = os.read.lines(p).zipWithIndex.map((t, i) => (i + 1, t)).toList
      hits.filter(_._1 == file).foreach { case (_, ln, _) =>
        val window = numbered.collect { case (n, t) if n >= ln && n <= ln + 80 => t }
        assert(
          window.exists(_.contains("UsageSink.emit(")),
          s"$file:$ln CacheStats.record has no paired UsageSink.emit within 80 lines"
        )
      }
    // streaming auxiliary leg wraps the stream in meterStream (terminal usage record)
    val kernelSrc = os.read(root / "nebflow" / "llm" / "kernel" / "LlmKernel.scala")
    assert(kernelSrc.contains("meterStream(call, cand.providerId, cand.model, raw)"))
    assert(kernelSrc.contains("emitKernelStreamRecord("))
    assert(kernelSrc.contains("ExitCase.Canceled"))
