package nebflow.core.project

import cats.effect.IO
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.core.HandoffToBotPort

/** 保存通知腿的行为面（#4801 批）：责任 Bot 命中 / 摘要去重 / 0 命中升级 Nebula / 全败显式失败。 */
class DeliveryNotifySpec extends CatsEffectSuite:

  private val config = DeliveryConfigStore.DeliveryConfig(
    version = 3, mode = "B", developmentLine = "feat/base", integrationLine = "feat/base",
    protectedTargets = List("main", "release*"), gateTier = "two-tier-format-affected-tests",
    acceptCheck = Some("make check"), mergeOnComplete = true, fileExists = true
  )

  private def recorder(results: Either[nebflow.core.tools.ToolError, String]*): (DeliveryNotify.Deliver, IO[List[HandoffToBotPort.Request]]) =
    val buf = new scala.collection.mutable.ArrayBuffer[HandoffToBotPort.Request]()
    val idx = new java.util.concurrent.atomic.AtomicInteger(0)
    val fn: DeliveryNotify.Deliver = req =>
      IO { buf += req; val i = idx.getAndIncrement(); if i < results.length then results(i) else Right("delivered") }
    // 🔴 IO.delay 而非 IO.pure：IO.pure 的实参在**构造时**求值，会把空 buffer 快照住。
    (fn, IO { buf.toList })

  // BotStore 的 storeFile 是 **by-name** 参数（每次解引用重新求值）——必须先把临时目录
  // 绑定到 val，否则 create 与 list 会各拿一个新随机目录，读到的永远是空库。
  private def tempBotStore(prefix: String): nebflow.core.BotStore =
    val dir = os.temp.dir(prefix = s"$prefix-")
    new nebflow.core.BotStore(dir / "bots.json")

  test("命中责任 Bot：投递到 bot.sessionId，摘要含模式与门禁"):
    val (fn, reqs) = recorder(Right("ok"))
    val store = tempBotStore("notify-bots")
    (for
      _ <- store.create(name = "Kai", sessionId = Some("bot-session-1"), projectIds = List("notify-a", "proj-x"))
      outcome <- DeliveryNotify.notifyConfigSaved(
        "notify-a", None, config, nebulaTarget = IO.pure(None), botStore = store, deliverFn = fn)
      sent <- reqs
    yield
      assertEquals(outcome, DeliveryNotify.Outcome.Delivered(List("bot-session-1")))
      assertEquals(sent.size, 1)
      assert(sent.head.taskTitle.contains("模式 B"), sent.head.taskTitle)
      assert(sent.head.taskDetail.contains("make check"), sent.head.taskDetail)
      assertEquals(sent.head.targetSessionId, "bot-session-1")
    )

  test("同摘要重存 = 抑制；换值再存 = 重推"):
    val (fn, reqs) = recorder()
    val store = tempBotStore("notify-bots-2")
    (for
      _ <- store.create(name = "Kai", sessionId = Some("bot-session-1"), projectIds = List("notify-b"))
      _ <- DeliveryNotify.notifyConfigSaved(
        "notify-b", None, config, nebulaTarget = IO.pure(None), botStore = store, deliverFn = fn)
      again <- DeliveryNotify.notifyConfigSaved(
        "notify-b", None, config, nebulaTarget = IO.pure(None), botStore = store, deliverFn = fn)
      changed <- DeliveryNotify.notifyConfigSaved(
        "notify-b", None, config.copy(mode = "A"), nebulaTarget = IO.pure(None), botStore = store, deliverFn = fn)
      sent <- reqs
    yield
      assertEquals(again, DeliveryNotify.Outcome.Suppressed("配置未变化，不重复推送"))
      assert(changed.isInstanceOf[DeliveryNotify.Outcome.Delivered], s"changed=$changed")
      assertEquals(sent.size, 2)
    )

  test("0 命中：升级 Nebula 根会话；无根会话 = 显式失败"):
    val (fn1, reqs1) = recorder(Right("ok"))
    val store = tempBotStore("notify-bots-3")
    (for
      outcome <- DeliveryNotify.notifyConfigSaved(
        "no-bot-project", None, config,
        nebulaTarget = IO.pure(Some("root-sid-9")), botStore = store, deliverFn = fn1)
      sent <- reqs1
      failed <- DeliveryNotify.notifyConfigSaved(
        "no-bot-project", None, config.copy(mode = "A"),
        nebulaTarget = IO.pure(None), botStore = store, deliverFn = fn1)
    yield
      assertEquals(outcome, DeliveryNotify.Outcome.Escalated("root-sid-9"))
      assertEquals(sent.head.targetSessionId, "root-sid-9")
      assert(failed.isInstanceOf[DeliveryNotify.Outcome.Failed])
    )
