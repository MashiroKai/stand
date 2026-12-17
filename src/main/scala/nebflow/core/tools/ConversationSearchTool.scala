package nebflow.core.tools

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.ask.AskSessions
import nebflow.shared.{PathUtil, SessionScope}

/**
 * Unified on-demand, read-only conversation / message retrieval (tool-dedup batch 2026-12-17).
 *
 * Single model-visible entry absorbing `ConversationSearch`, `message_record_search`,
 * `ChatHistorySearch` and `SocialRead`:
 *   - `scope = self` (default): indexed main-session conversation history (stand-recall corpus rules).
 *   - `scope = bot | friend | group | device | all`: public chat / social conversations.
 *   - `action = search` (default): keyword / natural-language search.
 *   - `action = list_conversations | read_messages`: social conversation list / keyset message window
 *     (with `nfmsg://` locators, audit-logged) — social scopes only.
 *
 * Authorization: user-facing sessions only (Bot / Temp / Canvas Ask); delegate, node and
 * subagent faces never carry the name (stripped by `UserFacingOnlyTools`).
 */
object ConversationSearchTool extends Tool:
  val Name = "ConversationSearch"
  val DefaultLimit = 5
  val MaxLimit = 20
  val MaxContext = 3
  val MaxOutputChars = 12000
  val MaxQueryChars = 512
  val TimeoutMs = 30000
  private val TimeBoundPattern = "^\\d{4}-\\d{2}-\\d{2}(?: \\d{2}:\\d{2})?$".r
  private val ValidActions = Set("search", "list_conversations", "read_messages")
  private val ValidScopes = Set("self", "bot", "friend", "group", "device", "all")

  private val AllowedParams = Set(
    "action",
    "scope",
    "query",
    "limit",
    "context",
    "role",
    "since",
    "until",
    "kind",
    "targetId",
    "targetName",
    "conversationId",
    "locator",
    "around",
    "before",
    "after"
  )

  private def validTimeBound(value: String): Boolean = TimeBoundPattern.matches(value)
  override def name: String = Name

  override def description: String =
    "Unified read-only conversation & message search. scope='self' (default) searches the indexed main-session " +
      "conversation history (matching user/assistant messages with nearby context, timestamp, source session; " +
      "background-agent and dispatched sessions are excluded). scope='bot'|'friend'|'group'|'device'|'all' searches " +
      "public Bot/Friend/Group/Device chat history. action='search' (default); action='list_conversations' lists " +
      "social conversations; action='read_messages' reads a keyset-paginated window (around/before/after or an " +
      "nfmsg:// locator). Social reads are audit-logged. Available in Bot, Temp, and Canvas Ask sessions. No shell, " +
      "arbitrary path/database, or mutation is exposed."

  override def inputSchema: JsonObject = JsonObject(
    "type" -> "object".asJson,
    "properties" -> Json.obj(
      "action" -> Json.obj(
        "type" -> "string".asJson,
        "enum" -> Json.arr("search".asJson, "list_conversations".asJson, "read_messages".asJson),
        "description" -> "Action to execute: 'search' (default), 'list_conversations', or 'read_messages' (social scopes only).".asJson
      ),
      "scope" -> Json.obj(
        "type" -> "string".asJson,
        "enum" -> Json.arr("self".asJson, "bot".asJson, "friend".asJson, "group".asJson, "device".asJson, "all".asJson),
        "description" -> "'self' (default) = indexed main-session history; 'bot'/'friend'/'group'/'device'/'all' = public chat/social conversations.".asJson
      ),
      "query" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Natural-language question or keywords to search (required for action='search').".asJson
      ),
      "limit" -> Json.obj("type" -> "integer".asJson),
      "context" -> Json.obj(
        "type" -> "integer".asJson,
        "description" -> "Neighbor context lines for scope='self' (0..3, default 1).".asJson
      ),
      "role" -> Json.obj("type" -> "string".asJson, "enum" -> Json.arr("user".asJson, "assistant".asJson)),
      "since" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Start time bound ('YYYY-MM-DD' or 'YYYY-MM-DD HH:MM'; ISO-8601 also accepted for public chat scopes).".asJson
      ),
      "until" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "End time bound ('YYYY-MM-DD' or 'YYYY-MM-DD HH:MM'; ISO-8601 also accepted for public chat scopes).".asJson
      ),
      "kind" -> Json.obj(
        "type" -> "string".asJson,
        "enum" -> Json.arr("all".asJson, "friend".asJson, "group".asJson, "device".asJson),
        "description" -> "Conversation kind filter for list_conversations / kind hint for read_messages.".asJson
      ),
      "targetId" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Optional target botId, sessionId, friend userId, groupId, conversationId, or deviceId filter.".asJson
      ),
      "targetName" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Optional target Bot/Friend/Group/Device name (case-insensitive substring match).".asJson
      ),
      "conversationId" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Target conversationId (or peer deviceId) for read_messages.".asJson
      ),
      "locator" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Canonical message locator URI (`nfmsg://<kind>/<conversationId>?m=<messageId>`) for read_messages.".asJson
      ),
      "around" -> Json
        .obj("type" -> "string".asJson, "description" -> "Keyset anchor messageId (+/-N context).".asJson),
      "before" -> Json
        .obj("type" -> "string".asJson, "description" -> "Keyset cursor: older messages before this id.".asJson),
      "after" -> Json.obj(
        "type" -> "string".asJson,
        "description" -> "Keyset cursor: newer messages after this id.".asJson
      )
    ),
    "additionalProperties" -> false.asJson
  )

  override def summarize(input: JsonObject): String =
    val scope = input("scope").flatMap(_.asString).getOrElse("self")
    val action = input("action").flatMap(_.asString).getOrElse("search")
    val q = input("query").flatMap(_.asString).getOrElse("").take(60)
    s"ConversationSearch(scope=$scope, action=$action, $q)"

  override def summarizeResult(input: JsonObject, result: String): String =
    if result.length > 200 then result.take(197) + "..." else result

  /** CLI 定位（legacy 面：systemprop 在场时的旧脚本路径；进程内模式不再依赖）。 */
  def resolveCli(): Option[os.Path] = nebflow.core.MemoryRecallDaemon.resolveToolPath(PathUtil.dataRoot)

  private def isAuthorizedSession(ctx: ToolContext): Boolean =
    ctx.isMainBot ||
      AskSessions.isAskSession(ctx.sessionId) ||
      ctx.sessionId.exists(SessionScope.isMainSession)

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    if !isAuthorizedSession(ctx) then
      IO.pure(
        Left(
          ToolError(
            "ConversationSearch is only available in Bot, Temp, and Canvas Ask sessions. (CONVERSATION_SEARCH_FORBIDDEN)"
          )
        )
      )
    else
      val unknown = input.keys.toSet -- AllowedParams
      val action = input("action").flatMap(_.asString).map(_.trim.toLowerCase).filter(_.nonEmpty).getOrElse("search")
      val scopeRaw = input("scope").flatMap(_.asString).map(_.trim.toLowerCase).filter(_.nonEmpty)
      val scope = scopeRaw.getOrElse(if action == "search" then "self" else "all")
      if unknown.nonEmpty then
        IO.pure(
          Left(ToolError(s"ConversationSearch: unsupported parameter(s): ${unknown.toList.sorted.mkString(", ")}."))
        )
      else if !ValidActions.contains(action) then
        IO.pure(
          Left(
            ToolError(
              s"ConversationSearch: invalid action '$action' (expected one of: search, list_conversations, read_messages)."
            )
          )
        )
      else if !ValidScopes.contains(scope) then
        IO.pure(
          Left(
            ToolError(
              s"ConversationSearch: invalid scope '$scope' (expected one of: self, bot, friend, group, device, all)."
            )
          )
        )
      else if action == "search" && scope == "self" then runSelfSearch(input, ctx)
      else if action == "search" && (scope == "bot" || scope == "all") then
        val coreInput = JsonObject.fromIterable(
          List("scope" -> scope.asJson) ++
            List("query", "targetId", "targetName", "since", "until", "limit").flatMap(k => input(k).map(k -> _))
        )
        ChatHistorySearchCore.call(coreInput, ctx)
      else if action == "search" then runSocialAction(input, ctx, "search_messages", scope)
      else if scope == "self" || scope == "bot" then
        IO.pure(
          Left(
            ToolError(
              s"ConversationSearch: action '$action' requires scope friend, group, or device (got scope '$scope')."
            )
          )
        )
      else runSocialAction(input, ctx, action, scope)

  private def runSocialAction(
    input: JsonObject,
    ctx: ToolContext,
    socialAction: String,
    scope: String
  ): IO[Either[ToolError, String]] =
    val base = List("action" -> socialAction.asJson)
    val fields =
      if socialAction == "search_messages" then
        List("scope" -> (if scope == "all" then "all" else scope).asJson) ++
          List("query", "targetId", "targetName", "limit").flatMap(k => input(k).map(k -> _))
      else
        val kind =
          input("kind")
            .flatMap(_.asString)
            .map(_.trim.toLowerCase)
            .filter(k => k == "all" || k == "friend" || k == "group" || k == "device")
            .getOrElse(if scope == "friend" || scope == "group" || scope == "device" then scope else "all")
        List("kind" -> kind.asJson) ++
          List("conversationId", "locator", "around", "before", "after", "limit").flatMap(k => input(k).map(k -> _))
    SocialReadCore.executeCall(JsonObject.fromIterable(base ++ fields), ctx)

  private def runSelfSearch(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    val query = input("query").flatMap(_.asString).map(_.trim).getOrElse("")
    val limit = input("limit").flatMap(_.asNumber.flatMap(_.toInt)).getOrElse(DefaultLimit).max(1).min(MaxLimit)
    val context = input("context").flatMap(_.asNumber.flatMap(_.toInt)).getOrElse(1).max(0).min(MaxContext)
    val role = input("role").flatMap(_.asString)
    val since = input("since").flatMap(_.asString)
    val until = input("until").flatMap(_.asString)
    if query.isEmpty then IO.pure(Left(ToolError("ConversationSearch: `query` must be a non-empty string.")))
    else if query.length > MaxQueryChars then
      IO.pure(Left(ToolError(s"ConversationSearch: `query` exceeds $MaxQueryChars characters.")))
    else if role.exists(r => r != "user" && r != "assistant") then
      IO.pure(Left(ToolError("ConversationSearch: `role` must be user or assistant.")))
    else if since.exists(s => !validTimeBound(s)) || until.exists(s => !validTimeBound(s)) then
      IO.pure(Left(ToolError("ConversationSearch: `since`/`until` must use YYYY-MM-DD[ HH:MM].")))
    else
      IO.blocking {
        val dataRoot = PathUtil.dataRoot
        val indexDb = dataRoot / "memory-db" / "memory.db"
        if !os.exists(indexDb) then
          Left(ToolError("ConversationSearch: history index is not available; no index was created."))
        else
          // 工具 CLI 原生化批（作者令 2026-12-01）：默认**进程内** RecallEngine
          // （readonly + no-recency 同旧旗标组合）；systemprop 在场 = 旧脚本路径。
          sys.props.get("nebflow.memoryRecall.toolPath") match
            case Some(_) =>
              resolveCli() match
                case None =>
                  Left(ToolError("ConversationSearch: stand-recall CLI not found; history search unavailable."))
                case Some(cli) =>
                  val args = scala.collection.mutable.ListBuffer[String](
                    "python3",
                    cli.toString,
                    "--json",
                    "-n",
                    limit.toString,
                    "--context",
                    context.toString,
                    "--no-recency",
                    "--data-root",
                    dataRoot.toString,
                    "--db",
                    indexDb.toString,
                    "--readonly"
                  )
                  role.foreach(r => args ++= List("--role", r))
                  since.foreach(s => args ++= List("--since", s))
                  until.foreach(s => args ++= List("--until", s))
                  args += query
                  val res =
                    os.proc(args.toList)
                      .call(cwd = os.pwd, timeout = TimeoutMs, check = false, mergeErrIntoOut = true)
                  val out = res.out.text().trim
                  if res.exitCode != 0 then
                    Left(ToolError(s"ConversationSearch: CLI exit ${res.exitCode} — ${out.take(300)}"))
                  else if out.length <= MaxOutputChars then Right(out)
                  else Right(out.take(MaxOutputChars) + s"\n[truncated: $MaxOutputChars characters shown]")
            case None =>
              val hits = nebflow.core.RecallEngine.search(
                dataRoot,
                query,
                nebflow.core.RecallEngine.SearchOpts(
                  n = limit,
                  context = context,
                  role = role,
                  since = since,
                  until = until,
                  noRecency = true,
                  readonly = true
                )
              )
              val out = nebflow.core.RecallEngine.renderJson(hits).spaces2
              if out.length <= MaxOutputChars then Right(out)
              else Right(out.take(MaxOutputChars) + s"\n[truncated: $MaxOutputChars characters shown]")
      }.handleErrorWith(e => IO.pure(Left(ToolError(s"ConversationSearch failed: ${e.getMessage}"))))
end ConversationSearchTool
