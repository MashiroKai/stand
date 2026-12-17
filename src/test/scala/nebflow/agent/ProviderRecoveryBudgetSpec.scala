package nebflow.agent

import nebflow.shared.Defaults

/**
 * 健康探针自动续跑的族闸判红锚（frozen-wake follow-up 批 2026-12-14 · 作者裁定②
 * 「冻结时记下故障族，并补全族表」重构后的三级判定）：
 *
 *  1. **结构化族优先**（`family=<族>` 诊断前缀）：quota-balance（含 422 budget_exceeded
 *     事故实证族）纳入探针放行集——额度窗口滚动到期就是「供应商恢复」的实证形态
 *     （2026-12-14 01:05:57 half-open）；auth-subscription 依旧不放行（充值等不来探针）；
 *  2. **存量无前缀记录**退回正文族判定（改前落冻结、详情带原始错误的记录照旧）；
 *  3. **存量中性化记录**（正文猜不出族）：`llm-failure` 原因码 = 冻结时刻的粗粒度族
 *     载体 ⇒ 放行——绝不让存量冻结永久卡死。
 *
 * `cancelled-by-quota` **整族排除**（作者裁定③：额度取消的续跑口径 = 路由指纹面，
 * 不扩到定时探针）——此排除压过结构化族（族表补全后 quota-balance 会命中）。
 */
class ProviderRecoveryBudgetSpec extends munit.FunSuite:

  private val max = Defaults.DelegateFreezeAutoResumeMax

  test("structured quota family (budget_exceeded incident) is probe-resumable for an llm-failure freeze") {
    val incident =
      "trigger=failed-event; errorType=LlmFailed; family=quota-balance; " +
        "因模型不可用未完成，原始错误已转入卡片，不进入上级上下文 [session=delegate-x]"
    assert(FreezeAlertSweep.automaticRecoveryAllowed(incident, "delegate-frozen:llm-failure", 0))
    assert(FreezeAlertSweep.automaticRecoveryAllowed(incident, "delegate-frozen:llm-failure", max - 1))
  }

  test(
    "cancelled-by-quota is NEVER probe-resumed (ruling ③: route-fingerprint entry only) — even with a structured quota family"
  ) {
    val quotaFrozen =
      "trigger=cancelled-by-quota; errorType=Cancelled; family=quota-balance; cancelled by the engine: quota/budget exhausted"
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(quotaFrozen, "delegate-frozen:cancelled-by-quota", 0))
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(quotaFrozen, "delegate-frozen:cancelled-by-quota", 1))
  }

  test("structured auth family still needs manual recovery (top-up waits are not probe-recoverable)") {
    val auth = "trigger=failed-event; errorType=LlmFailed; family=auth-subscription; HTTP 403 no subscription"
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(auth, "delegate-frozen:llm-failure", 0))
  }

  test("legacy neutralized llm-failure records still resume — the reason code carries the coarse family (存量不永久卡死)") {
    val neutral =
      "trigger=failed-event; errorType=LlmFailed; " +
        "因模型不可用未完成，原始错误已转入卡片，不进入上级上下文 [session=delegate-x]"
    assert(FreezeAlertSweep.automaticRecoveryAllowed(neutral, "delegate-frozen:llm-failure", 0))
    // 非 llm-failure 的中性化记录（不该发生，但闸要诚实）：无族可读 ⇒ 不放行。
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(neutral, "delegate-frozen:engine-fault", 0))
  }

  test("legacy raw-text records keep the body family reading (and the config/format/unknown block)") {
    // 负控：无族正文与「非临时族」正文（auth / model-404 / format）⇒ 不放行。
    List(
      "HTTP 401 invalid api key",
      "HTTP 404 model_not_found",
      "HTTP 400 invalid request",
      "unrecognized failure"
    ).foreach { detail =>
      assert(!FreezeAlertSweep.automaticRecoveryAllowed(detail, "delegate-frozen:engine-fault", 0), detail)
    }
    // 正文族 = 存量无前缀记录的判定载体：额度正文命中 quota-balance ⇒ 探针放行
    // （族表补全后 insufficient_quota / 422 budget_exceeded 都属额度族——额度窗口会
    // 滚动到期，等窗口 = 有意义的等待；frozen-wake follow-up 批 · 作者裁定②）。
    assert(FreezeAlertSweep.automaticRecoveryAllowed("insufficient_quota", "delegate-frozen:llm-failure", 0))
    assert(
      FreezeAlertSweep.automaticRecoveryAllowed(
        "error/budget_exceeded(code=422) | upstream=ExceededBudget: Key over 3h budget. Spend=$30.0513, Limit=$30.00",
        "delegate-frozen:llm-failure",
        0
      )
    )
  }

  test(
    "format-rejected: only the mechanically repairable subtypes are probe-resumed (capped at the automatic budget)"
  ) {
    val orphan =
      "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: " +
        "messages.[16].tool_call_id: 'call_5978c5fb216ccfaac595a9dd' not found in the 'tool_calls' of messages.[14]"
    val image =
      "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: " +
        "Invalid multimodal request: the request carries 11 image items, above this model's limit of 10"
    List(orphan, image).foreach { d =>
      assert(FreezeAlertSweep.automaticRecoveryAllowed(d, "delegate-frozen:llm-failure", 0), d)
      assert(FreezeAlertSweep.automaticRecoveryAllowed(d, "delegate-frozen:llm-failure", max - 1), d)
      assert(!FreezeAlertSweep.automaticRecoveryAllowed(d, "delegate-frozen:llm-failure", max), d)
    }
    val unrepairable400 =
      "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: HTTP 400 invalid request: unknown parameter 'foo'"
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(unrepairable400, "delegate-frozen:llm-failure", 0))
    val imageWithoutLimit =
      "trigger=failed-event; errorType=LlmFailed; family=format-rejected; raw: 11 image items, above the limit"
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(imageWithoutLimit, "delegate-frozen:llm-failure", 0))
  }

  test("temporary errors stop at the automatic budget") {
    val detail = "HTTP 503 service unavailable"
    assert(FreezeAlertSweep.automaticRecoveryAllowed(detail, "delegate-frozen:engine-fault", 0))
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(detail, "delegate-frozen:engine-fault", max))
    assert(!FreezeAlertSweep.automaticRecoveryAllowed(detail, "delegate-frozen:engine-fault", max + 1))
  }
end ProviderRecoveryBudgetSpec
