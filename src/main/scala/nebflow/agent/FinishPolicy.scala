package nebflow.agent

import nebflow.actor.{ActorRef, AgentCommand, AgentDef, MainBotIdentity}
import nebflow.core.delegate.DelegateSessions

/**
 * ONE predicate decides whether a session is an **executor** (design §1: `Finish` is
 * offered, the turn-boundary rule of design §4 applies) — the replacement for the old
 * three-way "is this a report face" display predicate. It has nothing to do with
 * display: it answers "does this session hand its result to a supervisor instead of to
 * a human?".
 *
 * Executor = delegate session · blocking Subagent child (any supervised depth) · flow
 * node. The Nebula root is **never** an executor; temp and ask sessions are user-facing
 * faces and are excluded explicitly (design §2 "root / bot / temp / ask never see it").
 *
 * Callers pass what they have:
 *   - the actor turn-boundary leg has `parentRef` and the live `sessionId`;
 *   - the tool-list face (`buildAllowedToolSet`) has no `parentRef` — depth > 0 already
 *     covers every supervised child, so passing `parentRef = None` there is honest.
 *
 * `tempSession` / `askSession` are identity facets resolved by the callers that have
 * them (session store reads); the default `false` keeps the pure predicate usable from
 * unit tests without a store.
 */
object FinishPolicy:

  /** Bounded reminder for "background work in flight — do not end the turn" (design §4). */
  val MaxInFlightReminders: Int = 3

  /** Bounded reminder for "call `Finish`" before the text is accepted (design §4). */
  val MaxFinishReminders: Int = 1

  def isExecutorSession(
    agentDef: Option[AgentDef],
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]],
    sessionId: Option[String],
    tempSession: Boolean = false,
    askSession: Boolean = false,
    botSession: Boolean = false
  ): Boolean =
    // Role exclusion is enforced on identity facets, not only on the caller's flags:
    // a temp session revived from the store (MailTool.activateAgent), a resident Bot
    // session, or an ask session (sessionId prefix `ask-`, including `ask-gv-`) must
    // never be classed as an executor even when a caller lacks the session-store flag
    // or the session carries a parentRef / depth > 0.
    val isTempIdentity = tempSession || agentDef.exists(_.name == BotIdentityResolver.TempSessionAgentName)
    val isAskIdentity = askSession || nebflow.core.ask.AskSessions.isAskSession(sessionId)
    !MainBotIdentity.isMainBot(agentDef, depth) &&
    !botSession &&
    !isTempIdentity &&
    !isAskIdentity &&
    (parentRef.isDefined || depth > 0 || DelegateSessions.isDelegateSession(sessionId))

  /**
   * The four-layer turn-boundary decision for an executor's **plain-text** ending
   * (design §4, author ruling 2026-12-14 21:24/21:36). One table instead of a ladder of
   * `if`s: the branch, the reminder bound and the "how many model rounds does this
   * cost" answer all follow from it, so a spec can pin the whole rule set without an
   * actor.
   *
   * Layer 1 is the model's own bgwait; once reminders are exhausted the engine
   * clears the scene itself (Finish 即清场, author ruling 2026-12-19 10:53): the
   * session's waiting-type background jobs are ended automatically and the turn is
   * accepted as done — there is no separate completion hold for background jobs.
   */
  enum TextEnding:
    /** Jobs in flight and reminders left ⇒ one reminder round, turn NOT accepted. */
    case InFlightReminder(jobs: Int, attempt: Int)

    /** Nothing in flight, no `Finish` yet and the reminder is unused ⇒ one reminder round. */
    case FinishReminder(attempt: Int)

    /** Jobs in flight, reminders exhausted ⇒ end the turn: auto-cancel waiting-type jobs and accept as done. */
    case InFlightExhausted(jobs: Int)

    /** Nothing in flight, reminder exhausted ⇒ accept the text as `done` (carries `[no-finish]`). */
    case AcceptAsDone

  end TextEnding

  /** Model rounds a decision costs: a reminder re-enters the loop, a terminal decision does not. */
  def llmRoundsFor(ending: TextEnding): Int = ending match
    case _: TextEnding.InFlightReminder => 1
    case _: TextEnding.FinishReminder => 1
    case _ => 0

  def textEnding(inFlight: Int, inFlightReminders: Int, finishReminders: Int): TextEnding =
    if inFlight > 0 then
      if inFlightReminders < MaxInFlightReminders then TextEnding.InFlightReminder(inFlight, inFlightReminders + 1)
      else TextEnding.InFlightExhausted(inFlight)
    else if finishReminders < MaxFinishReminders then TextEnding.FinishReminder(finishReminders + 1)
    else TextEnding.AcceptAsDone

end FinishPolicy
