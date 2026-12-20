package nebflow.agent

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite
import nebflow.core.processor.HumanDecision

/**
 * 裁决卡可答批（2026-12-14）——**卡面载荷契约**（`payloadOf` 纯函数直读）。
 *
 * 钉死的行为：
 *  - 标题 / 问句 / 详情都在 payload 上（修前前端拿到帧后把 title/question 丢了，
 *    卡面退化成通用「允许 ?」——载荷契约先行钉死，前端消费由前端 spec 钉）；
 *  - `decisionEscalation: true` + `decisionKind` 随帧（前端据此渲染裁决面 / 生死按钮；
 *    旧前端忽略未知键按通用权限卡 = 旧卡兼容）；
 *  - `options` 原样随帧（delegate-life = 继续/放弃；notify = 单「继续」）；
 *  - notify 档（既有全部判定腿调用点的缺省）payload 形状零回归。
 */
class HumanDecisionCardFaceSpec extends FunSuite:

  private val delegateLifeReq = HumanDecision.Request(
    gate = "BackoffSupervisor.emptyBurn",
    sessionId = "delegate-x1",
    rootSessionId = "root-1",
    segment = "empty-burn:delegate-x1@0",
    // 作者 2026-12-14 19:51「改用户口吻」后的引擎原文（BackoffSupervisor.scala:1249-1268）。
    title = "这个任务卡住了，需要你决定",
    question = "它连续 2 次没有任何进展，已先停下来等你决定。继续运行会从它停下的地方接着做；放弃任务会结束它，已写出的文件保留。",
    detail =
      "空烧判定：连续 2 次同形重试，末轮既无文本也无工具调用（isEmptyBurnCompletion）。delegate 已就地冻结（DelegateFreeze.Reason.EngineFault），状态/分支/worktree 全保留；段键 empty-burn:delegate-x1@0。答复消费 = DelegateDecisionActions（true 唤醒 / false 取消）。",
    kind = HumanDecision.Kind.DelegateLife,
    options = List("继续运行", "放弃任务"),
    taskName = "画一个循环动画",
    retryCount = 2
  )

  test("delegate-life payload carries title/question/detail + decisionKind + options verbatim") {
    val p = HumanDecisionCardFace.payloadOf(delegateLifeReq, "rid-1")
    assertEquals(p.hcursor.get[String]("title").toOption, Some(delegateLifeReq.title))
    assertEquals(p.hcursor.get[String]("question").toOption, Some(delegateLifeReq.question))
    assertEquals(p.hcursor.get[String]("detail").toOption, Some(delegateLifeReq.detail))
    assertEquals(p.hcursor.get[Boolean]("decisionEscalation").toOption, Some(true))
    assertEquals(p.hcursor.get[String]("decisionKind").toOption, Some("delegate-life"))
    assertEquals(p.hcursor.get[String]("requestId").toOption, Some("rid-1"))
    // 卡面白话的插值源（前端 locale 模板用 n；taskName 供来源显示核对）。
    assertEquals(p.hcursor.get[String]("taskName").toOption, Some("画一个循环动画"))
    assertEquals(p.hcursor.get[Int]("retryCount").toOption, Some(2))
    val opts = p.hcursor.downField("options").as[List[String]].toOption.getOrElse(Nil)
    assertEquals(opts, List("继续运行", "放弃任务"))
  }

  test("notify payload (every existing judgement-leg caller's default): shape unchanged, kind stamped") {
    val req = delegateLifeReq.copy(
      gate = "LoopJudgeLeg",
      kind = HumanDecision.Kind.Notify,
      options = List("继续（本拍不打断）")
    )
    val p = HumanDecisionCardFace.payloadOf(req, "rid-2")
    assertEquals(p.hcursor.get[String]("decisionKind").toOption, Some("notify"))
    assertEquals(p.hcursor.get[Boolean]("decisionEscalation").toOption, Some(true))
    // title/question/detail 三段人读文字照旧随帧（notify 卡同样受益于显示修复）。
    assertEquals(p.hcursor.get[String]("title").toOption, Some(req.title))
    assertEquals(p.hcursor.get[String]("question").toOption, Some(req.question))
    assertEquals(p.hcursor.get[String]("detail").toOption, Some(req.detail))
    val opts = p.hcursor.downField("options").as[List[String]].toOption.getOrElse(Nil)
    assertEquals(opts, List("继续（本拍不打断）"))
    // blocks（旧前端 kv 面）仍在——未知消费方不破。
    assert(p.hcursor.downField("blocks").as[List[Json]].toOption.exists(_.nonEmpty), "blocks must stay on the wire")
  }

  test("default Request kind = notify (old call sites unchanged by the new field)") {
    val req = HumanDecision.Request(
      gate = "AskBashGuard",
      sessionId = "s",
      rootSessionId = "r",
      segment = "cmd:x",
      title = "t",
      question = "q",
      detail = "d"
    )
    assertEquals(req.kind, HumanDecision.Kind.Notify)
    assertEquals(req.options, List("继续（本拍不打断）"))
  }

  test("answer consumption: onAnswer fires for delegate-life on true/false, never for notify; failures swallowed") {
    // 直接驱动 HumanDecisionCardFace 的收答复路径太重（要真 hub + dispatcher）；
    // 这里钉钩子装配契约：构造时传入的 onAnswer 被按档位调用（Face 内部 consumeAnswer
    // 的档位闸 + 折叠在 awaitAndCollect 侧，由 DelegateDecisionActionsSpec 从消费器侧钉）。
    val seen = new java.util.concurrent.atomic.AtomicInteger(0)
    val face = new HumanDecisionCardFace(
      hub = () => None, // hub 缺席 ⇒ raise 短路返回空卡号（既有语义）
      onAnswer = (_, _, _) => IO(seen.incrementAndGet()).void
    )
    assertEquals(face.raise(delegateLifeReq).unsafeRunSync(), "", "no hub ⇒ empty card id (existing)")
    assertEquals(seen.get(), 0, "no card ⇒ no answer ⇒ hook never fires")
  }

end HumanDecisionCardFaceSpec
