package nebflow

import nebflow.TestPermit

import nebflow.shared.killgate.KillPermit

/**
 * 测试侧取票口（kill-gate P1，2026-12-12）。
 *
 * 生产面取票口只有四个（`judge` / `human` / `lifecycle` / `detector`，见
 * [[nebflow.shared.killgate.KillPermit]]）；测试不关心「谁授权」，只关心「签名要求的这张
 * 票在不在」——本对象把这件事收成一个可读的名字，避免 26+ 个 spec 里撒满
 * `KillPermit.detectorKill("test", Action.StopChild, "test")` 之类的样板。
 *
 * **纪律**：`TestPermit` 只在 `src/test/scala` 生效（生产代码看不见它），因此它不能成为
 * 生产取票的旁路；`suspectId` 缺省 `"test"`，需要被 `KillGate.execute` 校验的用例显式传入
 * 真实的会话/节点 id（伪造票在严格模式下会抛）。
 */
object TestPermit:

  /** 任意动作的测试票（缺省动作 = `StopChild`，`suspectId` 缺省 `"test"`）。 */
  def any(suspectId: String = "test"): KillPermit.Permit =
    KillPermit.detectorKill(suspectId, KillPermit.Action.StopChild, "test permit")

  /** 指定动作的测试票（需要校验动作绑定时的正控/负控用）。 */
  def apply(action: KillPermit.Action, suspectId: String = "test"): KillPermit.Permit =
    KillPermit.detectorKill(suspectId, action, "test permit")
