package nebflow.core.tools

import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * 后台任务生命周 P2 单任务取消批（设计稿 20261030 §4.1 · 验收①「三通道各自
 * 取消 N 条中 1 条、其余存活且通知到位」）—— [[BgTaskCancel]] spec。钉面：
 *
 *   - 1/N local：N 条真实在册任务杀指定 1 条——被杀者行出册/任务图/进程树，
 *     其余行存活且进程可验证存活；WS 终态帧 + 留存区 cancelled 到位；
 *   - remote 腿：bg-cancel 传输桩确认 ⇒ 行取走 + 帧 + 留存区，桩入参精确
 *     (deviceName, jobId)（1/N 判据）；传输桩 Left ⇒ 整体 Left、行保留；
 *   - 未知 jobId ⇒ Left（可读）；行先被取走（竞速）⇒ Left 零双注；
 *   - first-terminal-wins 与 BgTaskReaper 的协同锚在 BgTaskReaperSpec；
 *   - [[BgTaskCancel.cancelOwnWaitingTasks]]（Finish 即清场 · 作者令 2026-12-19）：
 *     只清本会话自有等待型（persistent / 子会话 rootSessionId==sid / 兄弟会话不动），
 *     remote 腿走 requestPeerCancel 桩精确 (device, jobId)，清单带描述+输出尾段。
 *
 * 数据根经 PathUtil.setDataRoot 隔离；全部 bg 任务/会话 guarantee 收尾。
 */
class BgTaskCancelSpec extends CatsEffectSuite:

  override def munitIOTimeout: Duration = 90.seconds

  private def withDataRoot[A](body: IO[A]): IO[A] =
    val prev = PathUtil.dataRoot
    val tmp = os.temp.dir()
    PathUtil.setDataRoot(tmp / "data")
    body.guarantee(IO { PathUtil.setDataRoot(prev); os.remove.all(tmp) }.attempt.void)

  test("1/N local：N 条在册杀 1 条——其余存活，帧/留存区/通知到位") {
    withDataRoot {
      val sid = "bgcancel-1n"
      for
        shell <- ShellSession.forSession(sid)
        frames <- Ref.of[IO, List[Json]](Nil)
        result <- (
          for
            // 三条真实后台任务（会话内任务图）
            _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some("n1"))
            _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some("n2"))
            _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some("n3"))
            // 三行在册（镜像 BashTool 注册面）
            _ <- BgTaskRegistry.register("n1", sid, "task-one", "local", rootSessionId = sid)
            _ <- BgTaskRegistry.register("n2", sid, "task-two", "local", rootSessionId = sid)
            _ <- BgTaskRegistry.register("n3", sid, "task-three", "local", rootSessionId = sid)
            r <- BgTaskCancel.cancelOne("n2", by = "spec", wsSend = Some(f => frames.update(_ :+ f)), agentRef = None)
            // 断言：Right + 其余存活
            _ <- IO {
              assert(r.isRight, s"cancelOne must succeed: $r")
              assert(r.toOption.get.contains("Cancelled background task n2"))
            }
            rows <- BgTaskRegistry.allActiveTasks
            _ <- IO(assertEquals(rows.map(_.jobId).sorted, List("n1", "n3"), "被杀者出册，其余存活"))
            h1 <- shell.getBackgroundJobHealth("n1")
            h3 <- shell.getBackgroundJobHealth("n3")
            h2 <- shell.getBackgroundJobHealth("n2")
            _ <- IO {
              assert(h1.exists(_.isAlive), "n1 进程必须存活")
              assert(h3.exists(_.isAlive), "n3 进程必须存活")
              assert(h2.isEmpty || !h2.exists(_.isAlive), "n2 必须已被杀/出任务图")
            }
            // 帧：恰一帧、taskId=n2、status=completed（既有取消帧语义）、权威分键
            fs <- frames.get
            _ <- IO {
              assertEquals(fs.size, 1, s"恰一帧：$fs")
              assertEquals(fs.head.hcursor.downField("taskId").as[String].toOption, Some("n2"))
              assertEquals(fs.head.hcursor.downField("status").as[String].toOption, Some("completed"))
              assertEquals(fs.head.hcursor.downField("rootSessionId").as[String].toOption, Some(sid))
            }
            // 留存区：n2 翻 cancelled
            stored <- BgTaskOutputStore.read("n2", 0L)
            _ <- IO(assert(stored.forall(_.status == "cancelled"), s"n2 留存区状态: ${stored.map(_.status)}"))
          yield ()
        ).guarantee(
          shell.cancelBackgroundJob("n1").attempt.void *>
            shell.cancelBackgroundJob("n3").attempt.void *>
            List("n1", "n2", "n3").traverse_(j => BgTaskRegistry.unregister(j).attempt.void) *>
            ShellSession.destroySession(sid).attempt.void
        )
      yield result
      end for
    }
  }

  test("remote 腿：bg-cancel 传输确认 ⇒ 行取走 + 帧 + 留存区；桩入参精确 (device, jobId)") {
    withDataRoot {
      for
        frames <- Ref.of[IO, List[Json]](Nil)
        calls <- Ref.of[IO, List[(String, String)]](Nil)
        _ <- BgTaskRegistry.register(
          "r1",
          "sid-r",
          "remote task",
          "remote",
          rootSessionId = "sid-r",
          deviceName = "KAI"
        )
        stub = (device: String, jobId: String) =>
          calls.update(_ :+ ((device, jobId))).as(Right("local wait interrupted; peer confirmed: cancelled"))
        r <- BgTaskCancel.cancelOne(
          "r1",
          by = "spec",
          wsSend = Some(f => frames.update(_ :+ f)),
          agentRef = None,
          remoteCancel = stub
        )
        _ <- IO(assert(r.isRight, s"remote cancel must land locally: $r"))
        cs <- calls.get
        _ <- IO(assertEquals(cs, List(("KAI", "r1")), "传输桩必须收到精确的 (deviceName, jobId)"))
        rows <- BgTaskRegistry.allActiveTasks
        _ <- IO(assertEquals(rows, Nil, "行取走"))
        fs <- frames.get
        _ <- IO {
          assertEquals(fs.size, 1)
          assertEquals(fs.head.hcursor.downField("taskId").as[String].toOption, Some("r1"))
          assertEquals(fs.head.hcursor.downField("status").as[String].toOption, Some("completed"))
        }
        stored <- BgTaskOutputStore.read("r1", 0L)
        _ <- IO(assert(stored.forall(_.status == "cancelled")))
      yield ()
    }
  }

  test("remote 腿：传输 Left ⇒ 整体 Left 且行保留（未落终态）") {
    withDataRoot {
      for
        _ <- BgTaskRegistry.register(
          "r2",
          "sid-r2",
          "remote task",
          "remote",
          rootSessionId = "sid-r2",
          deviceName = "KAI"
        )
        stub = (_: String, _: String) => IO.pure(Left("device offline"))
        r <- BgTaskCancel.cancelOne("r2", by = "spec", wsSend = None, agentRef = None, remoteCancel = stub)
        _ <- IO {
          assert(r.isLeft, "传输失败 ⇒ 未落终态")
          assert(r.left.toOption.get.contains("device offline"))
        }
        rows <- BgTaskRegistry.allActiveTasks
        _ <- IO(assertEquals(rows.map(_.jobId), List("r2"), "行保留——可重试"))
        _ <- BgTaskRegistry.unregister("r2")
      yield ()
    }
  }

  test("未知 jobId ⇒ Left（可读）；竞速已终态 ⇒ Left 零双注") {
    withDataRoot {
      for
        r1 <- BgTaskCancel.cancelOne("nope", by = "spec", wsSend = None, agentRef = None)
        _ <- IO(assert(r1.isLeft))
        _ <- BgTaskRegistry.register("race-1", "sid-x", "d", "local")
        _ <- BgTaskRegistry.unregisterReturning("race-1") // 真完成先取走
        frames <- Ref.of[IO, List[Json]](Nil)
        r2 <- BgTaskCancel.cancelOne("race-1", by = "spec", wsSend = Some(f => frames.update(_ :+ f)), agentRef = None)
        _ <- IO {
          assert(r2.isLeft, "竞速已终态 ⇒ 如实回 Left")
          // 行已不在册 ⇒ find 面如实报「not found or already completed」；
          // 行取走竞速的 Left 分支（concurrently）语义等价：终态不归本调用。
          assert(
            r2.left.toOption.get.contains("not found or already completed") ||
              r2.left.toOption.get.contains("concurrently"),
            r2.left.toOption.get
          )
        }
        fs <- frames.get
        _ <- IO(assertEquals(fs, Nil, "竞速输家不发帧"))
      yield ()
    }
  }

  test("cancelOwnWaitingTasks：只清本会话等待型（persistent/子会话/兄弟会话保留），清单带描述+尾段") {
    withDataRoot {
      val sid = "bgown-1"
      for
        shell <- ShellSession.forSession(sid)
        calls <- Ref.of[IO, List[(String, String)]](Nil)
        stub = (device: String, jobId: String) =>
          calls.update(_ :+ ((device, jobId))).as(Right("peer confirmed: cancelled"))
        result <- (for
          _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some("own1"))
          _ <- BgTaskRegistry.register("own1", sid, "own wait task", "local", rootSessionId = sid)
          _ <- BgTaskRegistry.register("pers1", sid, "dev server", "local", rootSessionId = sid, persistent = true)
          // 子会话任务：rootSessionId == sid，sessionId 不同（waitingFor 命中、tasksOf 不命中）
          _ <- BgTaskRegistry.register(
            "child1",
            "bgown-1-child",
            "child task",
            "remote",
            rootSessionId = sid,
            deviceName = "KAI"
          )
          _ <- BgTaskRegistry.register(
            "sib1",
            "bgown-1-sib",
            "sibling task",
            "remote",
            rootSessionId = "nebula-root",
            deviceName = "KAI"
          )
          buf <- BgTaskOutputStore.open("own1")
          _ <- IO {
            buf.append("tail-line-1")
            buf.append("tail-line-2")
          }
          out <- BgTaskCancel.cancelOwnWaitingTasks(sid, "finish", None, None, stub)
          _ <- IO {
            assertEquals(out.map(_.jobId), List("own1"), s"只清自有等待型: $out")
            val own = out.head
            assertEquals(own.description, "own wait task")
            assert(own.detail.contains("Cancelled background task own1"), own.detail)
            assert(
              own.outputTail.exists(t => t.contains("tail-line-1") && t.contains("tail-line-2")),
              s"尾段缺失: ${own.outputTail}"
            )
            val block = BgTaskCancel.formatAutoCancelled(out)
            assert(block.contains("[auto-cancelled background tasks] 1 waiting-type"), block)
            assert(block.contains("- own1 — own wait task"), block)
            assert(block.contains("output tail:"), block)
          }
          cs <- calls.get
          _ <- IO(assertEquals(cs, Nil, "子会话/兄弟会话的远端任务不得被请求取消"))
          rows <- BgTaskRegistry.allActiveTasks
          _ <- IO(
            assertEquals(rows.map(_.jobId).sorted, List("child1", "pers1", "sib1"), s"其余行必须保留: ${rows.map(_.jobId)}")
          )
          stored <- BgTaskOutputStore.read("own1", 0L)
          _ <- IO(assertEquals(stored.map(_.status), Some("cancelled")))
        yield out).guarantee(
          shell.cancelBackgroundJob("own1").attempt.void *>
            List("own1", "pers1", "child1", "sib1").traverse_(j => BgTaskRegistry.unregister(j).attempt.void) *>
            ShellSession.destroySession(sid).attempt.void
        )
        _ <- IO(assertEquals(result.map(_.jobId), List("own1")))
      yield ()
    }
  }

  test("cancelOwnWaitingTasks：remote 自有任务走 remoteCancel 桩精确 (device, jobId)；空 sessionId ⇒ Nil") {
    withDataRoot {
      for
        calls <- Ref.of[IO, List[(String, String)]](Nil)
        stub = (device: String, jobId: String) =>
          calls.update(_ :+ ((device, jobId))).as(Right("peer confirmed: cancelled"))
        _ <- BgTaskRegistry.register(
          "rown1",
          "bgown-2",
          "remote own",
          "remote",
          rootSessionId = "bgown-2",
          deviceName = "KAI"
        )
        _ <- BgTaskRegistry.register(
          "rchild1",
          "bgown-2-child",
          "remote child",
          "remote",
          rootSessionId = "bgown-2",
          deviceName = "KAI"
        )
        out <- BgTaskCancel.cancelOwnWaitingTasks("bgown-2", "finish", None, None, stub)
        _ <- IO {
          assertEquals(out.map(_.jobId), List("rown1"))
          assert(out.head.detail.contains("peer confirmed: cancelled"), out.head.detail)
        }
        cs <- calls.get
        _ <- IO(assertEquals(cs, List(("KAI", "rown1")), "远端取消入参精确 (device, jobId)，子会话不触碰"))
        rows <- BgTaskRegistry.allActiveTasks
        _ <- IO(assertEquals(rows.map(_.jobId), List("rchild1"), "子会话任务行保留"))
        empty <- BgTaskCancel.cancelOwnWaitingTasks("  ", "finish", None, None, stub)
        cs2 <- calls.get
        _ <- IO {
          assertEquals(empty, Nil, "空 sessionId ⇒ Nil（不误清）")
          assertEquals(cs2, List(("KAI", "rown1")), "空 sessionId 零调用")
        }
        _ <- BgTaskRegistry.unregister("rchild1")
      yield ()
    }
  }

end BgTaskCancelSpec
