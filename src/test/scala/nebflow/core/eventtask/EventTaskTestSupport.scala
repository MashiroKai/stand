package nebflow.core.eventtask

import cats.effect.IO
import io.circe.syntax.*
import nebflow.core.{AgentRuntimePort, BotRecord, SessionStore}

/** Shared fixtures for EventTask bot-isolation specs (#5168). */
object EventTaskTestSupport:

  val defaultBot: BotRecord = BotRecord(
    id = "bot-default",
    name = "Stand",
    sessionId = "sess-default",
    createdAt = 1L,
    updatedAt = 1L,
    isDefault = true
  )

  val botA: BotRecord = BotRecord(
    id = "bot-a",
    name = "Bot A",
    sessionId = "sess-a",
    createdAt = 2L,
    updatedAt = 2L
  )

  val botB: BotRecord = BotRecord(
    id = "bot-b",
    name = "Bot B",
    sessionId = "sess-b",
    createdAt = 3L,
    updatedAt = 3L
  )

  val testBots: List[BotRecord] = List(defaultBot, botA, botB)

  def writeBots(dataRoot: os.Path, bots: List[BotRecord] = testBots): IO[Unit] =
    IO.blocking {
      val f = dataRoot / "bots" / "bots.json"
      os.makeDir.all(f / os.up)
      os.write.over(f, io.circe.Json.obj("bots" -> bots.asJson).spaces2)
    }

  def createBotSessions(sessions: SessionStore): IO[Unit] =
    for
      _ <- sessions.getOrCreateSession("sess-default", "Stand", agentName = Some("Nebula"))
      _ <- sessions.getOrCreateSession("sess-a", "Bot A", agentName = Some("Bot-A"))
      _ <- sessions.getOrCreateSession("sess-b", "Bot B", agentName = Some("Bot-B"))
      _ <- sessions.promoteToBotSession("sess-default", "bot-default", Some("Stand"))
      _ <- sessions.promoteToBotSession("sess-a", "bot-a", Some("Bot A"))
      _ <- sessions.promoteToBotSession("sess-b", "bot-b", Some("Bot B"))
    yield ()

  def stubRuntime(
    store: EventTaskStore,
    sessions: SessionStore,
    service: Option[EventTaskService] = None
  ): AgentRuntimePort =
    new AgentRuntimePort:
      override def eventTaskStore: EventTaskStore = store
      override def eventTaskService: Option[EventTaskService] = service
      def sessionStore: SessionStore = sessions
      def actorSystem: nebflow.actor.ActorSystem = ???
      def contextWindow: Int = 0
      def effectiveSafetyMode: IO[nebflow.core.SafetyMode] = ???
      def subAgentTaskStore: nebflow.core.SubAgentTaskStorePort = ???
      def pluginMcp: nebflow.core.plugin.PluginMcpManager = ???
      def neblinkService: Option[nebflow.core.NeblinkServicePort] = None
      def dropboxService: Option[nebflow.core.DropboxServicePort[?]] = None
      def friendService: Option[nebflow.core.FriendServicePort] = None
      def healthMonitor: nebflow.core.ProviderHealthPort = ???
      def interactionHubRef
        : cats.effect.Ref[IO, Option[nebflow.actor.ActorRef[nebflow.actor.InteractionHubCommand]]] = ???
      def spawnAgentActor(
        system: nebflow.actor.ActorSystem,
        p: nebflow.core.node.NodeRunner.SpawnParams
      ): IO[nebflow.actor.ActorRef[nebflow.actor.AgentCommand]] = ???
      def spawnSupervisedAdapter(
        system: nebflow.actor.ActorSystem,
        params: nebflow.core.node.NodeRunner.SpawnParams,
        childRef: nebflow.actor.ActorRef[nebflow.actor.AgentCommand],
        childName: String,
        description: String,
        agentName: String,
        subagentId: String,
        parentSessionId: String,
        initialPrompt: String,
        source: String,
        extraMetadata: io.circe.JsonObject = io.circe.JsonObject.empty,
        wsSend: Option[io.circe.Json => IO[Unit]] = None
      ): IO[nebflow.actor.ActorRef[nebflow.actor.AgentEvent]] = ???
      def agentActorBehavior(
        agentDef: nebflow.actor.AgentDef,
        wsSend: io.circe.Json => IO[Unit],
        depth: Int,
        parentRef: Option[nebflow.actor.ActorRef[nebflow.actor.AgentCommand]] = None,
        sessionId: Option[String] = None,
        sessionName: Option[String] = None,
        initialMessages: List[nebflow.shared.Message] = Nil,
        readTracker: Option[nebflow.shared.ReadTracker] = None,
        fileHistory: Option[nebflow.shared.FileHistory] = None,
        contextWindow: Int = nebflow.shared.Defaults.ContextWindow,
        projectRoot: Option[String] = None,
        rulesMd: Option[String] = None,
        agentsMd: Option[String] = None,
        folderId: Option[String] = None,
        safetyMode: String = "confirm-edits",
        gitBranch: Option[String] = None,
        expectsMail: Boolean = false,
        rootSessionId: String = "",
        freezeExempt: Boolean = false,
        isFlowNode: Boolean = false,
        userFacingNode: Boolean = false,
        flowNodeId: Option[String] = None,
        isDispatcher: Boolean = false,
        flowNodeRole: Option[String] = None,
        projectName: Option[String] = None,
        flowNodeName: Option[String] = None,
        flowChainId: Option[String] = None,
        sandboxEnabled: Boolean = false,
        sandboxRoot: Option[String] = None,
        sessionCwd: Option[String] = None,
        projectSession: Boolean = false,
        compactThresholdRatio: Option[Double] = None,
        sessionDevice: Option[String] = None,
        sessionDeviceWorkspace: Option[String] = None,
        projectBinding: Option[nebflow.shared.project.ProjectBinding] = None
      ): nebflow.actor.Behavior[nebflow.actor.AgentCommand] = ???
      def agentRegistry: cats.effect.Ref[IO, Map[String, nebflow.actor.AgentRecord]] = ???
      def processingSessionIds: IO[List[String]] = IO.pure(Nil)
