package nebflow.cli

import cats.effect.IO
import io.circe.Json
import nebflow.core.MessagesEngine
import nebflow.core.tools.{SocialReadAudit, SocialReadRender}
import nebflow.neblink.social.{SocialConversationProjection, SocialHistoryStore, SocialStoreError}
import nebflow.shared.SocialMessageLocator

/**
 * `stand messages` —— 一名双源（design.md D9）：
 *   - 裸命令 / `query` 默认动作：保留消息窗口只读检索（原生迁移自 `tools/stand-messages`，
 *     行为逐字不变）；
 *   - 群聊 Bot 批0（2026-12-14）新增四子命令 `convs`/`read`/`search`/`mentions`：读本地
 *     `social.db`。查询实现复用 `SocialHistoryStore` 既有函数（`convs`/`read`/`search`
 *     直接映射既有查询，不新增 SQL 路径；`mentions` 为唯一新增查询、实现一次，工具与
 *     CLI 共用，design §10）。JSON 投影经 `SocialReadRender` 单点 ⇒ 与 `SocialRead`
 *     工具同形（GBP-SCN-023）。子命令以只读连接打开库（`SocialHistoryStore.withRead`
 *     的 `openReadOnly` —— 无 WAL、无 DDL、不争写租约、不改任何行），并逐次落
 *     `SocialReadAudit(source=cli)`（GBP-SCN-024）。
 */
object MessagesCommand extends CliCommand:

  def name = "messages"

  def description =
    "保留消息窗口只读检索（stand-messages 原生迁移）；social.db 只读子命令：convs/read/search/mentions"
  def subcommands = List(Query, ConvList, Read, Search, Mentions)

  // 裸 `stand messages`（含 `stand messages --window …` 前导旗标形态）仍是 `query`
  // 默认动作 —— 既有行为逐字不变（CliRouter：无子命令 ⇒ defaultSubcommand；
  // 前导 `-` ⇒ 首 subcommand，Query 必须保持在列表首位）。
  override def defaultSubcommand = Some(Query.name)

  def examples = List(
    "stand messages --window Nebula --keyword planning --json",
    "stand messages --channel wechat --limit 20",
    "stand messages --since 2026-12-01T00:00:00Z --sender user",
    "stand messages convs --kind group --json",
    "stand messages read --conv grp-demo --around 42 --json",
    "stand messages search 排期 --scope group --json",
    "stand messages mentions --bot bot-1a2b3c4d --state active --json"
  )

  private object Query extends CliSubcommand:
    def name = "query"
    def description = "只读检索保留消息窗口（默认动作）"

    def params = List(
      CliParam("window", None, "按会话 ID 或名称子串过滤（大小写不敏感）"),
      CliParam("channel", None, "按绑定渠道名精确过滤（大小写不敏感）"),
      CliParam("sender", None, "按发送者子串过滤（大小写不敏感）"),
      CliParam("since", None, "起始时间（epoch ms 或带时区 ISO-8601）"),
      CliParam("until", None, "截止时间（epoch ms 或带时区 ISO-8601）"),
      CliParam("keyword", None, "按消息正文子串过滤（大小写不敏感）"),
      CliParam("limit", None, "最大返回条数（正整数，默认 100）", default = Some("100")),
      CliParam("data-root", None, "覆盖数据根目录（默认当前数据根）")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      try
        val dataRoot = ctx.args
          .get("data-root")
          .map(_.trim)
          .filter(_.nonEmpty)
          .map(os.Path(_, os.pwd))
          .getOrElse(ctx.configDir)

        val limitStr = ctx.args.getOrElse("limit", "100").trim
        val limit = limitStr.toIntOption.getOrElse(
          throw MessagesEngine.MessagesError(s"invalid --limit: $limitStr")
        )
        val since = ctx.args.get("since").map(_.trim).filter(_.nonEmpty).map(MessagesEngine.parseTime(_, "--since"))
        val until = ctx.args.get("until").map(_.trim).filter(_.nonEmpty).map(MessagesEngine.parseTime(_, "--until"))

        val opts = MessagesEngine.QueryOpts(
          window = ctx.args.get("window").map(_.trim).filter(_.nonEmpty),
          channel = ctx.args.get("channel").map(_.trim).filter(_.nonEmpty),
          sender = ctx.args.get("sender").map(_.trim).filter(_.nonEmpty),
          since = since,
          until = until,
          keyword = ctx.args.get("keyword").map(_.trim).filter(_.nonEmpty),
          limit = limit
        )

        val res = MessagesEngine.query(dataRoot, opts)
        if res.skippedWindows > 0 && !ctx.quiet && !ctx.json then
          System.err.println(s"stand messages: skipped ${res.skippedWindows} unreadable window(s)")

        if ctx.json then CliResult.Json(MessagesEngine.renderJson(res.rows))
        else CliResult.Text(MessagesEngine.renderText(res.rows))
      catch case e: MessagesEngine.MessagesError => CliResult.Error(e.getMessage, 1)
    }
  end Query

  // ===== 群聊 Bot 批0：social.db 只读子命令（2026-12-14，design §10）=====

  private val MentionStates = Set("pending", "approved", "active", "removed")

  private def strArg(ctx: CliContext, key: String): Option[String] =
    ctx.args
      .get(key)
      .map(_.trim)
      .filter(_.nonEmpty)
      .orElse(
        // required 值参可由首个位置参数充位（CliRouter.missingRequired 的 A11 槽位判据）
        if key == "query" then ctx.positionalArgs.headOption.map(_.trim).filter(_.nonEmpty) else None
      )

  private def intArg(ctx: CliContext, key: String, default: Int, max: Int): Either[String, Int] =
    ctx.args.get(key).map(_.trim).filter(_.nonEmpty) match
      case None => Right(default)
      case Some(raw) =>
        raw.toIntOption match
          case Some(v) if v >= 1 => Right(math.min(v, max))
          case _ => Left(s"invalid --$key: $raw (expected a positive integer, max $max)")

  /** 校验失败的审计 + 错误结果（与查询失败同一审计面，status=error）。 */
  private def invalid(
    ctx: CliContext,
    dataRoot: os.Path,
    action: String,
    target: Option[String],
    querySummary: Option[String],
    message: String
  ): CliResult =
    SocialReadAudit.recordCli(
      action,
      target,
      None,
      querySummary,
      0,
      "error",
      error = Some(message),
      dataRootOverride = Some(dataRoot)
    )
    CliResult.Error(message, 1)

  /**
   * 批0 四子命令共用骨架（GBP-SCN-024）：独立进程只读打开 —— `SocialHistoryStore`
   * 的读路径本就是 `openReadOnly`（只读连接、busy-timeout、零 DDL、库文件缺席时
   * 返回空而不建库），CLI 侧零写。成功/失败都落一条 `SocialReadAudit(source=cli)`；
   * `--json` 输出由 `SocialReadRender` 单点构造（与 `SocialRead` 同形）。
   */
  private def socialRead(
    ctx: CliContext,
    action: String,
    target: Option[String],
    querySummary: Option[String]
  )(
    query: SocialHistoryStore => IO[Either[SocialStoreError, (Json, Int)]]
  )(renderText: Json => List[String]): IO[CliResult] =
    val dataRoot = ctx.args
      .get("data-root")
      .map(_.trim)
      .filter(_.nonEmpty)
      .map(os.Path(_, os.pwd))
      .getOrElse(ctx.configDir)
    query(new SocialHistoryStore(() => dataRoot)).attempt.map {
      case Left(t) =>
        val msg = Option(t.getMessage).getOrElse(t.getClass.getSimpleName)
        invalid(ctx, dataRoot, action, target, querySummary, msg)
      case Right(Left(err)) =>
        invalid(ctx, dataRoot, action, target, querySummary, s"${err.code}: ${err.message}")
      case Right(Right((json, hits))) =>
        SocialReadAudit.recordCli(action, target, None, querySummary, hits, "ok", dataRootOverride = Some(dataRoot))
        if ctx.json then CliResult.Json(json)
        else CliResult.Text(renderText(json))
    }

  private object ConvList extends CliSubcommand:
    def name = "convs"
    def description = "只读列出本地 social.db 会话（friend/group/device）"

    def params = List(
      CliParam("kind", None, "会话类型过滤：all|friend|group|device（默认 all）", default = Some("all")),
      CliParam("data-root", None, "覆盖数据根目录（默认当前数据根）")
    )

    def run(ctx: CliContext): IO[CliResult] =
      val dataRoot =
        ctx.args.get("data-root").map(_.trim).filter(_.nonEmpty).map(os.Path(_, os.pwd)).getOrElse(ctx.configDir)
      val kind = strArg(ctx, "kind").getOrElse("all")
      if kind != "all" && !SocialMessageLocator.ValidKinds.contains(kind) then
        IO.pure(
          invalid(
            ctx,
            dataRoot,
            "list_conversations",
            Some(kind),
            None,
            s"invalid --kind '$kind' (expected: all, friend, group, device)"
          )
        )
      else
        socialRead(ctx, "list_conversations", Some(kind), None) { store =>
          store.listOfflineConversations().map {
            case Left(err) => Left(err)
            case Right(convs) =>
              val rows = convs
                .map(SocialConversationProjection.entryOf)
                .filter(e => kind == "all" || e.kind == kind)
                .sortBy(-_.lastMessageAt)
                .map(e =>
                  SocialReadRender.conversationJson(
                    conversationId = e.conversationId,
                    kind = e.kind,
                    displayName = e.displayName,
                    remark = e.remark,
                    peerId = e.peerId,
                    unreadCount = e.unreadCount,
                    lastMessageAt = e.lastMessageAt,
                    lastMessageId = e.lastMessageId.map(_.toString),
                    lastMessagePreview = e.lastMessagePreview
                  )
                )
              Right((SocialReadRender.conversationsJson(kind, rows), rows.size))
          }
        } { json =>
          json.hcursor.downField("conversations").as[List[Json]].getOrElse(Nil).map { c =>
            val k = c.hcursor.get[String]("kind").getOrElse("?")
            val disp = c.hcursor.get[String]("displayName").getOrElse("")
            val id = c.hcursor.get[String]("conversationId").getOrElse("")
            val preview = c.hcursor.get[String]("lastMessagePreview").getOrElse("")
            s"[$k] $disp ($id)${if preview.isEmpty then "" else s" — $preview"}"
          }
        }
    end run
  end ConvList

  private object Read extends CliSubcommand:
    def name = "read"
    def description = "只读读取本地 social.db 会话消息窗口（keyset around/before/after）"

    def params = List(
      CliParam("conv", None, "目标会话 id（必填）", required = true),
      CliParam("around", None, "锚点 messageId，取居中 ±N 窗口（与 before/after 互斥）"),
      CliParam("before", None, "游标 messageId，取严格早于它的旧消息（与 around/after 互斥）"),
      CliParam("after", None, "游标 messageId，取严格晚于它的新消息（与 around/before 互斥）"),
      CliParam("limit", None, "最大返回条数（1..100，默认 20）", default = Some("20")),
      CliParam("data-root", None, "覆盖数据根目录（默认当前数据根）")
    )

    def run(ctx: CliContext): IO[CliResult] =
      val dataRoot =
        ctx.args.get("data-root").map(_.trim).filter(_.nonEmpty).map(os.Path(_, os.pwd)).getOrElse(ctx.configDir)
      val convId = strArg(ctx, "conv").getOrElse("")
      val aroundRaw = strArg(ctx, "around")
      val beforeRaw = strArg(ctx, "before")
      val afterRaw = strArg(ctx, "after")

      def parseCursor(label: String, raw: Option[String]): Either[String, Option[Long]] = raw match
        case None => Right(None)
        case Some(v) =>
          v.toLongOption match
            case Some(n) if n >= 0L => Right(Some(n))
            case _ => Left(s"--$label must be a non-negative integer messageId, got '$v' (INVALID_CURSOR)")

      val validated = for
        limit <- intArg(ctx, "limit", default = 20, max = 100)
        around <- parseCursor("around", aroundRaw)
        before <- parseCursor("before", beforeRaw)
        after <- parseCursor("after", afterRaw)
      yield (limit, around, before, after)

      validated match
        case Left(msg) => IO.pure(invalid(ctx, dataRoot, "read_messages", Some(convId), None, msg))
        case Right((limit, around, before, after)) =>
          if List(aroundRaw, beforeRaw, afterRaw).count(_.isDefined) > 1 then
            IO.pure(
              invalid(
                ctx,
                dataRoot,
                "read_messages",
                Some(convId),
                None,
                "--around, --before, and --after are mutually exclusive (INVALID_CURSOR)"
              )
            )
          else if convId.isEmpty then IO.pure(invalid(ctx, dataRoot, "read_messages", None, None, "missing --conv"))
          else
            socialRead(ctx, "read_messages", Some(convId), None) { store =>
              // 会话 kind/displayName 解析与 SocialRead 的社交分支同语义：离线名册
              // 命中 ⇒（kind, displayName）；未命中 ⇒（friend, None）。
              store.listOfflineConversations().flatMap {
                case Left(err) => IO.pure(Left(err))
                case Right(convs) =>
                  val entry = convs.find(_.conversationId == convId).map(SocialConversationProjection.entryOf)
                  val kind = entry.map(_.kind).getOrElse("friend")
                  val disp = entry.map(_.displayName).getOrElse(convId)
                  store.listMessagesWindow(convId, around = around, before = before, after = after, limit = limit).map {
                    case Left(err) => Left(err)
                    case Right(win) =>
                      val rows = win.messages.map(m =>
                        SocialReadRender.messageJson(
                          kind = kind,
                          conversationId = convId,
                          messageId = m.id.toString,
                          senderId = m.senderId,
                          displayName = disp,
                          createdAt = m.createdAt,
                          msgKind = m.kind,
                          body = m.body
                        )
                      )
                      val json = SocialReadRender.readMessagesJson(
                        conversationId = convId,
                        kind = kind,
                        displayName = disp,
                        messages = rows,
                        hasBefore = win.hasBefore,
                        hasAfter = win.hasAfter,
                        oldestMessageId = win.messages.headOption.map(_.id.toString),
                        newestMessageId = win.messages.lastOption.map(_.id.toString)
                      )
                      Right((json, win.messages.size))
                  }
              }
            } { json =>
              val header =
                s"conversation ${json.hcursor.get[String]("conversationId").getOrElse("?")} " +
                  s"(${json.hcursor.get[String]("kind").getOrElse("?")}) — " +
                  s"${json.hcursor.get[Int]("total").getOrElse(0)} message(s), " +
                  s"hasBefore=${json.hcursor.get[Boolean]("hasBefore").getOrElse(false)} " +
                  s"hasAfter=${json.hcursor.get[Boolean]("hasAfter").getOrElse(false)}"
              header +: json.hcursor.downField("messages").as[List[Json]].getOrElse(Nil).map { m =>
                s"#${m.hcursor.get[String]("messageId").getOrElse("?")} " +
                  s"${m.hcursor.get[String]("senderId").getOrElse("?")} " +
                  s"[${m.hcursor.get[String]("msgKind").getOrElse("?")}] " +
                  s"${m.hcursor.get[String]("body").getOrElse("")}"
              }
            }
    end run
  end Read

  private object Search extends CliSubcommand:
    def name = "search"
    def description = "只读检索本地 social.db 消息（正文子串，大小写不敏感）"

    def params = List(
      CliParam("query", None, "检索词（必填，可为首个位置参数）", required = true),
      CliParam("scope", None, "范围：all|friend|group|device（默认 all）", default = Some("all")),
      CliParam("target", None, "会话/对端 id 过滤"),
      CliParam("name", None, "来源显示名/备注子串过滤（大小写不敏感）"),
      CliParam("since", None, "起始时间（epoch ms 或带时区 ISO-8601）"),
      CliParam("until", None, "截止时间（epoch ms 或带时区 ISO-8601）"),
      CliParam("limit", None, "最大返回条数（1..50，默认 20）", default = Some("20")),
      CliParam("data-root", None, "覆盖数据根目录（默认当前数据根）")
    )

    def run(ctx: CliContext): IO[CliResult] =
      val dataRoot =
        ctx.args.get("data-root").map(_.trim).filter(_.nonEmpty).map(os.Path(_, os.pwd)).getOrElse(ctx.configDir)
      val q = strArg(ctx, "query").getOrElse("")
      val scope = strArg(ctx, "scope").getOrElse("all")

      val validated = for
        limit <- intArg(ctx, "limit", default = 20, max = 50)
        since <- ctx.args.get("since").map(_.trim).filter(_.nonEmpty) match
          case None => Right(None)
          case Some(raw) =>
            try Right(Some(MessagesEngine.parseTime(raw, "--since")))
            catch case e: MessagesEngine.MessagesError => Left(e.getMessage)
        until <- ctx.args.get("until").map(_.trim).filter(_.nonEmpty) match
          case None => Right(None)
          case Some(raw) =>
            try Right(Some(MessagesEngine.parseTime(raw, "--until")))
            catch case e: MessagesEngine.MessagesError => Left(e.getMessage)
      yield (limit, since, until)

      validated match
        case Left(msg) => IO.pure(invalid(ctx, dataRoot, "search_messages", Some(scope), Some(q), msg))
        case Right((limit, since, until)) if since.isDefined && until.isDefined && since.get > until.get =>
          IO.pure(
            invalid(
              ctx,
              dataRoot,
              "search_messages",
              Some(scope),
              Some(q),
              s"--since (${since.get}) must be <= --until (${until.get})"
            )
          )
        case Right((limit, since, until)) =>
          if q.isEmpty then
            IO.pure(invalid(ctx, dataRoot, "search_messages", Some(scope), Some(q), "missing query word"))
          else if scope != "all" && !SocialMessageLocator.ValidKinds.contains(scope) then
            IO.pure(
              invalid(
                ctx,
                dataRoot,
                "search_messages",
                Some(scope),
                Some(q),
                s"invalid --scope '$scope' (expected: all, friend, group, device)"
              )
            )
          else
            socialRead(ctx, "search_messages", Some(scope), Some(q)) { store =>
              store
                .searchMessages(
                  q,
                  scope = scope,
                  targetId = strArg(ctx, "target"),
                  targetName = strArg(ctx, "name"),
                  sinceMs = since,
                  untilMs = until,
                  limit = limit
                )
                .map {
                  case Left(err) => Left(err)
                  case Right(hits) =>
                    val rows = hits.map { h =>
                      val kind = SocialReadRender.scopeKind(h.scope)
                      val disp = if h.sourceName.nonEmpty then h.sourceName else h.conversationId
                      SocialReadRender.searchHitJson(
                        kind = kind,
                        conversationId = h.conversationId,
                        displayName = disp,
                        senderId = h.senderId,
                        messageId = h.messageId.toString,
                        createdAt = h.createdAt,
                        snippet = h.body
                      )
                    }
                    // truncated=false：本地库查询一次性返回（bounded ≤ limit），与
                    // FriendService 的 store 扫描口径一致（无设备腿、无分页截断元数据）
                    Right((SocialReadRender.searchMessagesJson(q, scope, truncated = false, rows), rows.size))
                }
            } { json =>
              json.hcursor.downField("results").as[List[Json]].getOrElse(Nil).map { r =>
                s"[${r.hcursor.get[String]("kind").getOrElse("?")}] " +
                  s"${r.hcursor.get[String]("displayName").getOrElse("")} " +
                  s"#${r.hcursor.get[String]("messageId").getOrElse("?")} " +
                  s"${r.hcursor.get[String]("snippet").getOrElse("")}"
              }
            }
    end run
  end Search

  private object Mentions extends CliSubcommand:
    def name = "mentions"
    def description = "只读查询本地 social.db 的 @Bot 提及行（mentions_json + 名册 state）"

    def params = List(
      CliParam("bot", None, "按 Bot 复合身份过滤（ownerUserId 或 botId 精确匹配）"),
      CliParam("state", None, "按首个提及目标的名册 state 过滤：pending|approved|active|removed"),
      CliParam("limit", None, "最大返回条数（1..500，默认 50）", default = Some("50")),
      CliParam("data-root", None, "覆盖数据根目录（默认当前数据根）")
    )

    def run(ctx: CliContext): IO[CliResult] =
      val dataRoot =
        ctx.args.get("data-root").map(_.trim).filter(_.nonEmpty).map(os.Path(_, os.pwd)).getOrElse(ctx.configDir)
      val bot = strArg(ctx, "bot")
      val state = strArg(ctx, "state")

      val validated = for
        limit <- intArg(ctx, "limit", default = 50, max = 500)
        _ <- state match
          case Some(s) if !MentionStates.contains(s.trim.toLowerCase) =>
            Left(s"invalid --state '$s' (expected: pending, approved, active, removed)")
          case _ => Right(())
      yield limit

      validated match
        case Left(msg) => IO.pure(invalid(ctx, dataRoot, "mentions", bot, None, msg))
        case Right(limit) =>
          socialRead(ctx, "mentions", bot, None) { store =>
            store.queryMentions(bot = bot, state = state, limit = limit).map {
              case Left(err) => Left(err)
              case Right(hits) =>
                val rows = hits.map(SocialReadRender.mentionHitJson)
                Right((SocialReadRender.mentionsJson(bot, state, rows), rows.size))
            }
          } { json =>
            json.hcursor.downField("results").as[List[Json]].getOrElse(Nil).map { r =>
              val refs = r.hcursor
                .downField("mentions")
                .as[List[Json]]
                .getOrElse(Nil)
                .map(x =>
                  s"@${x.hcursor.get[String]("ownerUserId").getOrElse("?")}/${x.hcursor.get[String]("botId").getOrElse("?")}"
                )
                .mkString(" ")
              s"[${r.hcursor.get[String]("kind").getOrElse("?")}] " +
                s"${r.hcursor.get[String]("displayName").getOrElse("")} " +
                s"#${r.hcursor.get[String]("messageId").getOrElse("?")} " +
                s"${r.hcursor.get[String]("botState").getOrElse("-")} $refs " +
                s"${r.hcursor.get[String]("snippet").getOrElse("")}"
            }
          }
    end run
  end Mentions
end MessagesCommand
