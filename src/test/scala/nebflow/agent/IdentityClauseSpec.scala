package nebflow.agent

import munit.FunSuite
import nebflow.agent.PromptSections.PromptContext

/**
 * 轨道二 #5: identity-clause conditional section (order 395) — T2 team member /
 * flag-off zero-render. (Flow node / userFacing node variants retired with the
 * node engine; flowWorkerIdentityBlock remains until Step 5 dead-code removal.)
 */
class IdentityClauseSpec extends FunSuite:

  test("flag off renders nothing for every shape"):
    for ctx <- List(
        PromptContext(guardrailsOn = false, agentName = "stand"),
        PromptContext(guardrailsOn = false, agentCategory = "team")
      )
    do
      val rendered = PromptSections.buildConditionalBlocks(ctx)
      assert(!rendered.contains("Identity and audience"), "guardrails disabled = no clause (default-off contract)")

  test("T2 team member block: Lead consumer + Mail/RESULT channels"):
    assert(PromptSections.teamMemberIdentityBlock.contains("Team Lead"))
    assert(PromptSections.teamMemberIdentityBlock.contains("[ASSUMPTION]"))
    assert(PromptSections.teamMemberIdentityBlock.contains("≤ 300 tokens"))

  test("section wiring: renders via buildConditionalBlocks by category"):
    val member = PromptSections.buildConditionalBlocks(
      PromptContext(guardrailsOn = true, agentCategory = "team", isTeamLead = false)
    )
    assert(member.contains("[ASSUMPTION]"), "team member gets the T2 clause")

    val lead = PromptSections.buildConditionalBlocks(
      PromptContext(guardrailsOn = true, agentCategory = "team", isTeamLead = true)
    )
    assert(!lead.contains("Identity and audience"), "Manager exempt — Lead IS the user interface")
end IdentityClauseSpec
