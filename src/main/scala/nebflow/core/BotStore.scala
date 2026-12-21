package nebflow.core

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Decoder, Encoder, Json}
import nebflow.shared.{PathUtil, ThinkingConfig}

import java.util.UUID
import java.util.concurrent.locks.ReentrantLock

/**
 * Bot v2 P0: 7×7 pixel avatar representation for a resident Bot.
 * `pattern` holds 7 strings of 7 characters: legacy `'0'`/`'1'` (single `color`),
 * or digit-indexed `'1'`..`'9'` where digit N picks `palette(N-1)`; `'0'` = transparent.
 * `palette` is empty for legacy single-color avatars (renderers fall back to `color`).
 */
case class BotAvatar(
  color: String = "#6366f1",
  pattern: List[String] = Nil,
  palette: List[String] = Nil
)

object BotAvatar:

  given Encoder[BotAvatar] = Encoder.instance { a =>
    Json.obj(
      "color" -> a.color.asJson,
      "pattern" -> a.pattern.asJson,
      "palette" -> a.palette.asJson
    )
  }

  given Decoder[BotAvatar] = Decoder.instance { c =>
    for
      color <- c.downField("color").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty).getOrElse("#6366f1"))
      pattern <- c.downField("pattern").as[Option[List[String]]].map(_.getOrElse(Nil))
      palette <- c
        .downField("palette")
        .as[Option[List[String]]]
        .map(
          _.getOrElse(Nil).map(_.trim).filter(_.nonEmpty).take(9)
        )
    yield BotAvatar(color, pattern, palette)
  }

/**
 * 群聊 Bot 通道（group-bot 批2，2026-12-14，design §6）：Bot 的群绑定快照 ——
 * `BotRecord.group` 的载荷。**真源在服务端**（`GET /api/my-group-bots` 对账行），
 * 本地是缓存：`active` 行写入、`removed` 行清空（GBP-SCN-014/016）。
 */
final case class BotGroupInfo(
  conversationId: String,
  title: String,
  displayName: String,
  joinedAt: Long,
  hostDeviceId: Option[String] = None
)

object BotGroupInfo:

  given Encoder[BotGroupInfo] = Encoder.instance { g =>
    Json
      .obj(
        "conversationId" -> g.conversationId.asJson,
        "title" -> g.title.asJson,
        "displayName" -> g.displayName.asJson,
        "joinedAt" -> g.joinedAt.asJson
      )
      .deepMerge(g.hostDeviceId.fold(Json.obj())(h => Json.obj("hostDeviceId" -> h.asJson)))
  }

  given Decoder[BotGroupInfo] = Decoder.instance { c =>
    for
      conversationId <- c.downField("conversationId").as[Option[String]].map(_.map(_.trim).getOrElse(""))
      title <- c.downField("title").as[Option[String]].map(_.getOrElse(""))
      displayName <- c.downField("displayName").as[Option[String]].map(_.getOrElse(""))
      joinedAt <- c.downField("joinedAt").as[Option[Long]].map(_.getOrElse(0L))
      hostDeviceId <- c.downField("hostDeviceId").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty))
    yield BotGroupInfo(conversationId, title, displayName, joinedAt, hostDeviceId)
  }
end BotGroupInfo

/**
 * 动态头像系统 B1（契约批，设计见提供方报告 §B6）：精灵表里的**单个动作**声明。
 *
 * `row` = 精灵表行号（0 基）；`count` = 该行**有效帧数**（锯齿表尾空，帧数只能靠
 * 声明，不能由表宽推出）；`frameMs` = 每帧时长（毫秒）；`once` = 只播一遍（否则循环）。
 */
final case class BotPetAction(
  name: String,
  row: Int = -1,
  count: Int = 0,
  frameMs: Int = 0,
  once: Boolean = false
)

object BotPetAction:

  given Encoder[BotPetAction] = Encoder.instance { a =>
    Json.obj(
      "name" -> a.name.asJson,
      "row" -> a.row.asJson,
      "count" -> a.count.asJson,
      "frameMs" -> a.frameMs.asJson,
      "once" -> a.once.asJson
    )
  }

  /**
   * 宽容解码：缺键留**必然校验不过**的哨兵值（row=-1 / count=0 / frameMs=0），
   *  写入腿的校验才会给出可读原因，而不是在解码期丢整条 Bot。
   */
  given Decoder[BotPetAction] = Decoder.instance { c =>
    for
      name <- c.downField("name").as[Option[String]].map(_.map(_.trim).getOrElse(""))
      row <- c.downField("row").as[Option[Int]].map(_.getOrElse(-1))
      count <- c.downField("count").as[Option[Int]].map(_.getOrElse(0))
      frameMs <- c.downField("frameMs").as[Option[Int]].map(_.getOrElse(0))
      once <- c.downField("once").as[Option[Boolean]].map(_.getOrElse(false))
    yield BotPetAction(name, row, count, frameMs, once)
  }

end BotPetAction

/**
 * 动态头像系统 B1（契约批，报告 §B6 建议形状）：Bot 的**形象声明**。
 *
 * 纪律：**只存声明，不存磁盘路径**。精灵表字节落 `<dataRoot>/bots/<botId>/pet/`
 * （与 `avatar` 同父目录），URL 由 `botId` 派生 ⇒ `sheet` 字段不落盘、出参恒为
 * `null`（`GET /api/bots/<id>/pet/sheet.png` 就是派生根）。
 *
 * 动作集是**两层**命名：`actions[].name` = 「画什么」（行号/帧数/节奏），
 * `stateMap` = 「何时播」（九态键 → 动作名）。本期 `kind` 只接受 `"pet"`，
 * 枚举口子留着（第二套动作集 = 同一字段加枚举值，不预造第二套结构）。
 */
final case class BotPetConfig(
  kind: String = BotPetConfig.KindPet,
  frameSize: Int = BotPetConfig.DefaultFrameSize,
  baseline: Int = BotPetConfig.DefaultBaseline,
  cols: Int = 0,
  rows: Int = 0,
  actions: List[BotPetAction] = Nil,
  stateMap: Map[String, String] = Map.empty
):

  /** 写入腿校验（`BotRoutes` 400 的唯一判据）。空 = 合法。 */
  def validate: Either[String, Unit] =
    if kind != BotPetConfig.KindPet then Left(s"pet.kind must be '${BotPetConfig.KindPet}' — got '$kind'")
    else if frameSize <= 0 then Left("pet.frameSize must be > 0")
    else if baseline < 0 then Left("pet.baseline must be >= 0")
    else if cols <= 0 then Left("pet.cols must be > 0")
    else if rows <= 0 then Left("pet.rows must be > 0")
    else if actions.isEmpty then Left("pet.actions must not be empty")
    else
      val names = actions.map(_.name)
      val badName = actions.zipWithIndex.collectFirst {
        case (a, i) if a.name.trim.isEmpty => s"pet.actions[$i].name must not be empty"
        case (a, i) if names.count(_ == a.name) > 1 => s"pet.actions[$i] has duplicate name '${a.name}'"
        case (a, i) if a.row < 0 || a.row >= rows =>
          s"pet.actions[$i] '${a.name}' row ${a.row} is out of range (rows=$rows)"
        case (a, i) if a.count <= 0 || a.count > cols =>
          s"pet.actions[$i] '${a.name}' count ${a.count} must be 1..$cols"
        case (a, i) if a.frameMs <= 0 => s"pet.actions[$i] '${a.name}' frameMs ${a.frameMs} must be > 0"
      }
      badName match
        case Some(err) => Left(err)
        case None =>
          val known = names.toSet
          stateMap.toList.sortBy(_._1).collectFirst {
            case (state, action) if !known.contains(action) =>
              s"pet.stateMap['$state'] -> '$action' is not a declared action name"
          } match
            case Some(err) => Left(err)
            case None => Right(())

end BotPetConfig

object BotPetConfig:

  /** 本期唯一 kind；后续形象类型（如 `"human"`）在此加值并放宽 `validate`。 */
  val KindPet = "pet"

  /** 蓝本帧尺寸（`out_ai/spritesheet.json` 的 128/2x 假设）。 */
  val DefaultFrameSize = 128

  /** 蓝本基线（角色脚底在帧内的 y 坐标）。 */
  val DefaultBaseline = 112

  /** `GET /api/bots/<id>/pet/<file>` 的**唯一**白名单（路由与存储共用一份）。 */
  val ServedFiles: List[String] = List("sheet.png", "static.png", "frames.json", "actions.json")
  val SheetFile = "sheet.png"

  /**
   * 静态形象（2026-12-19 动态头像统一）：转发 / footer / 通知 / 导出等静态场景用，
   *  与 `sheet.png` 同一份 `updatedAt` 版本键（`?v=<updatedAt>`）。
   */
  val StaticFile = "static.png"

  /** 九态键（逐字，顺序即渲染批的默认优先级）。 */
  val StateKeys: List[String] =
    List(
      "idle",
      "listening",
      "processing",
      "nebula-busy",
      "bg-agents",
      "frozen",
      "frozen-error",
      "mic-error",
      "offline"
    )

  given Encoder[BotPetConfig] = Encoder.instance { p =>
    val known = StateKeys.flatMap(k => p.stateMap.get(k).map(v => k -> v.asJson))
    val extra = p.stateMap.keySet.diff(StateKeys.toSet).toList.sorted.map(k => k -> p.stateMap(k).asJson)
    Json.obj(
      "kind" -> p.kind.asJson,
      // sheet 不落盘：由 botId 派生（`/api/bots/<id>/pet/sheet.png`），出参字面为 null。
      "sheet" -> Json.Null,
      "frameSize" -> p.frameSize.asJson,
      "baseline" -> p.baseline.asJson,
      "cols" -> p.cols.asJson,
      "rows" -> p.rows.asJson,
      "actions" -> p.actions.asJson,
      "stateMap" -> Json.fromFields(known ++ extra)
    )
  }

  given Decoder[BotPetConfig] = Decoder.instance { c =>
    for
      kind <- c.downField("kind").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty).getOrElse(KindPet))
      frameSize <- c.downField("frameSize").as[Option[Int]].map(_.getOrElse(DefaultFrameSize))
      baseline <- c.downField("baseline").as[Option[Int]].map(_.getOrElse(DefaultBaseline))
      cols <- c.downField("cols").as[Option[Int]].map(_.getOrElse(0))
      rows <- c.downField("rows").as[Option[Int]].map(_.getOrElse(0))
      actions <- c.downField("actions").as[Option[List[BotPetAction]]].map(_.getOrElse(Nil))
      stateMap <- c
        .downField("stateMap")
        .as[Option[Map[String, String]]]
        .map(_.getOrElse(Map.empty))
        .map(_.map { case (k, v) => k.trim -> v.trim }.filter { case (k, v) => k.nonEmpty && v.nonEmpty })
    yield BotPetConfig(kind, frameSize, baseline, cols, rows, actions, stateMap)
  }

end BotPetConfig

/**
 * Bot v2 P0: Resident Bot record persisted in `<dataRoot>/bots/bots.json`.
 * `plugins` reserves the "capability = plugin set" data slot for P1 without exposing a picker UI in P0.
 * thinking-mode-gap 阶段 2 批（2026-12-14）：`mainThinking` / `subagentThinking` =
 * Bot 级思考配置（解析链 P2：会话手选 > Bot > 槽位 > 全局；子智能体思考随派发
 * 与模型一起钉死）。None = 跟随下层（槽位 > 全局），不是「关」。
 */
case class BotRecord(
  id: String,
  name: String,
  avatar: BotAvatar = BotAvatar(),
  intro: String = "",
  plugins: List[String] = Nil,
  modelRef: Option[String] = None,
  subagentModelRef: Option[String] = None,
  sessionId: String = "",
  createdAt: Long,
  updatedAt: Long,
  isDefault: Boolean = false,
  avatarUrl: Option[String] = None,
  projectIds: List[String] = Nil,
  safetyMode: Option[String] = None,
  /**
   * 群聊 Bot 通道（group-bot 批2，2026-12-14，design §6）：Bot 的群绑定（加性可选，
   * 缺席 = 不在群里 ⇒ 既有 bots.json 行为逐字节等价）。`Some` ⇒ 只读态引擎闸
   * （GBP-SCN-014）、群桥注入判据（GBP-SCN-015）、出群清空（GBP-SCN-016）。
   */
  group: Option[BotGroupInfo] = None,
  mainThinking: Option[ThinkingConfig] = None,
  subagentThinking: Option[ThinkingConfig] = None,
  /**
   * 动态头像系统 B1：Bot 的形象声明（加性可选 —— 缺席 = 没有形象 ⇒ 既有
   * `bots.json` 读入写出逐字节等价，与 `group` / `mainThinking` 同一条稀疏键纪律）。
   */
  pet: Option[BotPetConfig] = None,
  /**
   * #5146：Bot 默认执行器（加性可选；None = 跟随全局默认 `executor.default`）。
   * 与 `group` / `pet` 同一条稀疏键纪律：None ⇒ 落盘省键（旧 bots.json 字节等价）。
   */
  defaultExecutor: Option[String] = None
)

object BotRecord:

  given Encoder[BotRecord] = Encoder.instance { b =>
    // 思考字段 None = 跟随下层 ⇒ **整键省略**（旧记录落盘零字节变化，不是写 null）。
    Json
      .obj(
        "id" -> b.id.asJson,
        "name" -> b.name.asJson,
        "avatar" -> b.avatar.asJson,
        "intro" -> b.intro.asJson,
        "plugins" -> b.plugins.asJson,
        "modelRef" -> b.modelRef.asJson,
        "subagentModelRef" -> b.subagentModelRef.asJson,
        "sessionId" -> b.sessionId.asJson,
        "createdAt" -> b.createdAt.asJson,
        "updatedAt" -> b.updatedAt.asJson,
        "isDefault" -> b.isDefault.asJson,
        "avatarUrl" -> b.avatarUrl.asJson,
        "projectIds" -> b.projectIds.asJson,
        // 群聊 Bot 批2（design §6）：`group` 为 Some ⇒ 加性出键；None ⇒ **省键**
        // （既有 bots.json 行为逐字节等价，与 `safetyMode` 同一条纪律）。
        "safetyMode" -> b.safetyMode.asJson
      )
      .deepMerge(b.group.fold(Json.obj())(g => Json.obj("group" -> g.asJson)))
      .deepMerge(b.mainThinking.map(t => Json.obj("mainThinking" -> t.asJson)).getOrElse(Json.obj()))
      .deepMerge(b.subagentThinking.map(t => Json.obj("subagentThinking" -> t.asJson)).getOrElse(Json.obj()))
      // 动态头像 B1：`pet` 为 Some ⇒ 加性出键；None ⇒ **省键**（老 bots.json 字节等价）。
      .deepMerge(b.pet.map(p => Json.obj("pet" -> p.asJson)).getOrElse(Json.obj()))
      // #5146：Bot 默认执行器 None = 跟随全局默认 ⇒ **省键**（与 pet/group 同纪律）。
      .deepMerge(b.defaultExecutor.map(v => Json.obj("defaultExecutor" -> v.asJson)).getOrElse(Json.obj()))
  }

  given Decoder[BotRecord] = Decoder.instance { c =>
    for
      id <- c.downField("id").as[String]
      name <- c.downField("name").as[String]
      avatar <- c.downField("avatar").as[Option[BotAvatar]].map(_.getOrElse(BotAvatar()))
      intro <- c.downField("intro").as[Option[String]].map(_.getOrElse(""))
      pluginsRaw <- c.downField("plugins").as[Option[List[String]]]
      botPluginIdsAlias <- c.downField("botPluginIds").as[Option[List[String]]]
      plugins = pluginsRaw.orElse(botPluginIdsAlias).getOrElse(Nil).map(_.trim).filter(_.nonEmpty).distinct
      modelRef <- c.downField("modelRef").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty))
      subagentModelRef <- c.downField("subagentModelRef").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty))
      sessionId <- c
        .downField("sessionId")
        .as[Option[String]]
        .map(_.map(_.trim).filter(_.nonEmpty).getOrElse(s"bot-sess-$id"))
      createdAt <- c.downField("createdAt").as[Option[Long]].map(_.getOrElse(0L))
      updatedAt <- c.downField("updatedAt").as[Option[Long]].map(_.getOrElse(createdAt))
      isDefault <- c.downField("isDefault").as[Option[Boolean]].map(_.getOrElse(false))
      avatarUrl <- c.downField("avatarUrl").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty))
      projectIdsRaw <- c.downField("projectIds").as[Option[List[String]]]
      projectsAlias <- c.downField("projects").as[Option[List[String]]]
      projectIds = projectIdsRaw.orElse(projectsAlias).getOrElse(Nil).map(_.trim).filter(_.nonEmpty).distinct
      safetyMode <- c
        .downField("safetyMode")
        .as[Option[String]]
        .map(_.map(_.trim).filter(_.nonEmpty).flatMap(SafetyMode.fromWire).map(SafetyMode.toString))
      // 群聊 Bot 批2（design §6）：加性可选；`group` 块 conversationId 为空（残缺缓存）
      // ⇒ 视为不在群里（None），不因残缺块丢失整条 Bot。
      group <- c
        .downField("group")
        .as[Option[BotGroupInfo]]
        .map(_.filter(_.conversationId.trim.nonEmpty))
      mainThinking <- c.downField("mainThinking").as[Option[ThinkingConfig]]
      subagentThinking <- c.downField("subagentThinking").as[Option[ThinkingConfig]]
      // 动态头像 B1：加性可选（缺键/null ⇒ None）；形状坏掉也只丢 `pet`，不丢整条 Bot
      // （与 `group` 同一宽容纪律）。
      pet = c.downField("pet").as[Option[BotPetConfig]].toOption.flatten
      // #5146：加性可选（缺键/null ⇒ None，跟随全局默认）。
      defaultExecutor <- c.downField("defaultExecutor").as[Option[String]].map(_.map(_.trim).filter(_.nonEmpty))
    yield BotRecord(
      id,
      name,
      avatar,
      intro,
      plugins,
      modelRef,
      subagentModelRef,
      sessionId,
      createdAt,
      updatedAt,
      isDefault,
      avatarUrl,
      projectIds,
      safetyMode,
      group,
      mainThinking,
      subagentThinking,
      pet,
      defaultExecutor
    )
  }

final class BotStore(storeFile: => os.Path):
  private val ioLock = new ReentrantLock()
  @volatile private var cachedBotsState: Option[(os.Path, Long, List[BotRecord])] = None

  def botDir(botId: String): os.Path = (storeFile / os.up) / botId

  def botSoulPath(botId: String): os.Path = botDir(botId) / "Soul.md"

  def botAvatarFile(botId: String): os.Path = botDir(botId) / "avatar"

  /** 动态头像系统 B1：精灵表目录 `<dataRoot>/bots/<botId>/pet/`（与 `avatar` 同父目录）。 */
  def botPetDir(botId: String): os.Path = botDir(botId) / "pet"

  /** 白名单内为真；`BotPetConfig.ServedFiles` 是路由与存储共用的唯一一份。 */
  def readBotPetFile(botId: String, fileName: String): IO[Option[Array[Byte]]] =
    if !BotPetConfig.ServedFiles.contains(fileName) then IO.pure(None)
    else
      IO.blocking {
        val f = botPetDir(botId) / fileName
        if os.isFile(f) then Some(os.read.bytes(f)) else None
      }

  /**
   * 动态头像系统 B1/动态头像统一：写回形象资源 PNG（`sheet.png` / `static.png`）。
   * 只写字节 + bump `updatedAt`（前端 `?v=<updatedAt>` 破缓存靠它，同头像）。
   */
  def writeBotPetFile(botId: String, fileName: String, bytes: Array[Byte]): IO[Either[String, BotRecord]] =
    if !BotPetConfig.ServedFiles.contains(fileName) || !fileName.endsWith(".png") then
      IO.pure(Left(s"Unsupported pet file: $fileName"))
    else
      get(botId).flatMap {
        case None => IO.pure(Left(s"Bot not found: $botId"))
        case Some(_) =>
          IO.blocking {
            val f = botPetDir(botId) / fileName
            os.makeDir.all(f / os.up)
            os.write.over(f, bytes, createFolders = true)
          } *> update(botId)
      }

  /** 写回动态精灵表（`PUT /api/bots/:id/pet/sheet.png` 的存储腿）。 */
  def writeBotPetSheet(botId: String, bytes: Array[Byte]): IO[Either[String, BotRecord]] =
    writeBotPetFile(botId, BotPetConfig.SheetFile, bytes)

  /** 写回静态形象（`PUT /api/bots/:id/pet/static.png`，与精灵表同版本 bump）。 */
  def writeBotPetStatic(botId: String, bytes: Array[Byte]): IO[Either[String, BotRecord]] =
    writeBotPetFile(botId, BotPetConfig.StaticFile, bytes)

  private def readAllSync(): List[BotRecord] =
    ioLock.lock()
    try
      val f = storeFile
      if !os.isFile(f) then
        cachedBotsState = None
        Nil
      else
        val mtime = os.mtime(f)
        cachedBotsState match
          case Some((cachedPath, cachedMtime, cached)) if cachedPath == f && cachedMtime == mtime =>
            cached
          case _ =>
            val parsed = io.circe.parser
              .parse(os.read(f))
              .toOption
              .flatMap(_.hcursor.downField("bots").as[List[BotRecord]].toOption)
              .getOrElse(Nil)
            cachedBotsState = Some((f, mtime, parsed))
            parsed
    finally ioLock.unlock()

  private def writeAllSync(bots: List[BotRecord]): Unit =
    ioLock.lock()
    try
      val f = storeFile
      os.makeDir.all(f / os.up)
      val tmp = f / os.up / s"${f.last}.${UUID.randomUUID()}.tmp"
      os.write.over(tmp, Json.obj("bots" -> bots.asJson).spaces2)
      os.move(tmp, f, replaceExisting = true, atomicMove = true)
      val mtime = if os.isFile(f) then os.mtime(f) else 0L
      cachedBotsState = Some((f, mtime, bots))
    finally ioLock.unlock()

  def list: IO[List[BotRecord]] =
    IO.blocking(readAllSync())

  def get(id: String): IO[Option[BotRecord]] =
    list.map(_.find(_.id == id))

  def defaultBot: IO[Option[BotRecord]] =
    list.map(_.find(_.isDefault))

  def findBySessionId(sessionId: String): IO[Option[BotRecord]] =
    val clean = sessionId.trim
    if clean.isEmpty then IO.pure(None)
    else list.map(_.find(_.sessionId == clean))

  def botsForProject(projectName: String, projectId: Option[String] = None): IO[List[BotRecord]] =
    val targets = (List(projectName) ++ projectId.toList).map(_.trim).filter(_.nonEmpty).toSet
    if targets.isEmpty then IO.pure(Nil)
    else list.map(_.filter(_.projectIds.exists(ref => targets.contains(ref.trim))))

  def create(
    name: String,
    avatar: BotAvatar = BotAvatar(),
    intro: String = "",
    plugins: List[String] = Nil,
    modelRef: Option[String] = None,
    subagentModelRef: Option[String] = None,
    sessionId: Option[String] = None,
    isDefault: Boolean = false,
    avatarUrl: Option[String] = None,
    projectIds: List[String] = Nil,
    safetyMode: Option[String] = None,
    mainThinking: Option[ThinkingConfig] = None,
    subagentThinking: Option[ThinkingConfig] = None,
    pet: Option[BotPetConfig] = None,
    defaultExecutor: Option[String] = None
  ): IO[Either[String, BotRecord]] =
    val cleanName = name.trim
    if cleanName.isEmpty then IO.pure(Left("Bot name must not be empty"))
    else
      IO.blocking {
        ioLock.lock()
        try
          val now = System.currentTimeMillis()
          val id = s"bot-${UUID.randomUUID().toString.take(8)}"
          val resolvedSessionId = sessionId.map(_.trim).filter(_.nonEmpty).getOrElse(s"bot-sess-$id")
          val cleanPlugins = plugins.map(_.trim).filter(_.nonEmpty).distinct
          val cleanModelRef = modelRef.map(_.trim).filter(_.nonEmpty)
          val cleanSubagentModelRef = subagentModelRef.map(_.trim).filter(_.nonEmpty)
          val cleanAvatarUrl = avatarUrl.map(_.trim).filter(_.nonEmpty)
          val cleanProjectIds = projectIds.map(_.trim).filter(_.nonEmpty).distinct
          val cleanSafetyMode =
            safetyMode.map(_.trim).filter(_.nonEmpty).flatMap(SafetyMode.fromWire).map(SafetyMode.toString)
          val cleanDefaultExecutor = defaultExecutor.map(_.trim).filter(_.nonEmpty)
          val record = BotRecord(
            id = id,
            name = cleanName,
            avatar = avatar,
            intro = intro.trim,
            plugins = cleanPlugins,
            modelRef = cleanModelRef,
            subagentModelRef = cleanSubagentModelRef,
            sessionId = resolvedSessionId,
            createdAt = now,
            updatedAt = now,
            isDefault = isDefault,
            avatarUrl = cleanAvatarUrl,
            projectIds = cleanProjectIds,
            safetyMode = cleanSafetyMode,
            mainThinking = mainThinking,
            subagentThinking = subagentThinking,
            pet = pet,
            defaultExecutor = cleanDefaultExecutor
          )
          val existing = readAllSync()
          writeAllSync(record :: existing)
          Right(record)
        finally ioLock.unlock()
      }

  def upsertDefaultBot(record: BotRecord): IO[BotRecord] =
    IO.blocking {
      ioLock.lock()
      try
        val existing = readAllSync()
        existing.find(_.isDefault) match
          case Some(cur) => cur
          case None =>
            val clean = record.copy(
              isDefault = true,
              projectIds = record.projectIds.map(_.trim).filter(_.nonEmpty).distinct
            )
            val withoutSameId = existing.filterNot(_.id == clean.id)
            writeAllSync(clean :: withoutSameId)
            clean
      finally ioLock.unlock()
    }

  def update(
    id: String,
    name: Option[String] = None,
    avatar: Option[BotAvatar] = None,
    intro: Option[String] = None,
    plugins: Option[List[String]] = None,
    modelRef: Option[Option[String]] = None,
    subagentModelRef: Option[Option[String]] = None,
    avatarUrl: Option[Option[String]] = None,
    projectIds: Option[List[String]] = None,
    safetyMode: Option[Option[String]] = None,
    mainThinking: Option[Option[ThinkingConfig]] = None,
    subagentThinking: Option[Option[ThinkingConfig]] = None,
    pet: Option[Option[BotPetConfig]] = None,
    defaultExecutor: Option[Option[String]] = None
  ): IO[Either[String, BotRecord]] =
    IO.blocking {
      ioLock.lock()
      try
        val existing = readAllSync()
        existing.find(_.id == id) match
          case None => Left(s"Bot not found: $id")
          case Some(cur) =>
            val nextName = name.map(_.trim).filter(_.nonEmpty).getOrElse(cur.name)
            val nextAvatar = avatar.getOrElse(cur.avatar)
            val nextIntro = intro.map(_.trim).getOrElse(cur.intro)
            val nextPlugins = plugins.map(_.map(_.trim).filter(_.nonEmpty).distinct).getOrElse(cur.plugins)
            val nextModelRef = modelRef.map(_.map(_.trim).filter(_.nonEmpty)).getOrElse(cur.modelRef)
            val nextSubagentModelRef =
              subagentModelRef.map(_.map(_.trim).filter(_.nonEmpty)).getOrElse(cur.subagentModelRef)
            val nextAvatarUrl = avatarUrl.map(_.map(_.trim).filter(_.nonEmpty)).getOrElse(cur.avatarUrl)
            val nextProjectIds = projectIds.map(_.map(_.trim).filter(_.nonEmpty).distinct).getOrElse(cur.projectIds)
            val nextSafetyMode =
              safetyMode
                .map(_.map(_.trim).filter(_.nonEmpty).flatMap(SafetyMode.fromWire).map(SafetyMode.toString))
                .getOrElse(cur.safetyMode)
            val nextMainThinking = mainThinking.getOrElse(cur.mainThinking)
            val nextSubagentThinking = subagentThinking.getOrElse(cur.subagentThinking)
            val nextPet = pet.getOrElse(cur.pet)
            val nextDefaultExecutor =
              defaultExecutor.map(_.map(_.trim).filter(_.nonEmpty)).getOrElse(cur.defaultExecutor)
            val updated = cur.copy(
              name = nextName,
              avatar = nextAvatar,
              intro = nextIntro,
              plugins = nextPlugins,
              modelRef = nextModelRef,
              subagentModelRef = nextSubagentModelRef,
              avatarUrl = nextAvatarUrl,
              projectIds = nextProjectIds,
              safetyMode = nextSafetyMode,
              mainThinking = nextMainThinking,
              subagentThinking = nextSubagentThinking,
              pet = nextPet,
              defaultExecutor = nextDefaultExecutor,
              updatedAt = System.currentTimeMillis()
            )
            writeAllSync(existing.map(b => if b.id == id then updated else b))
            Right(updated)
      finally ioLock.unlock()
    }

  /**
   * 群聊 Bot 通道（group-bot 批2，design §6）：写入/清空 Bot 的群绑定缓存（GBP-SCN-014/015/016）。
   * 真源在服务端（`GET /api/my-group-bots` 对账行 / 群事件），本地只落 `group` 快照：
   * `Some(info)` ⇒ 写入（`conversationId` 必须非空）；`None` ⇒ 清空（出群，GBP-SCN-016）。
   * 绑定未变化时幂等短路：不 bump `updatedAt`、不重写文件。
   */
  def setGroupBinding(id: String, group: Option[BotGroupInfo]): IO[Either[String, BotRecord]] =
    IO.blocking {
      ioLock.lock()
      try
        val existing = readAllSync()
        existing.find(_.id == id) match
          case None => Left(s"Bot not found: $id")
          case Some(cur) =>
            val cleaned = group.map { g =>
              g.copy(
                conversationId = g.conversationId.trim,
                title = g.title.trim,
                displayName = g.displayName.trim,
                hostDeviceId = g.hostDeviceId.map(_.trim).filter(_.nonEmpty)
              )
            }
            cleaned match
              case Some(info) if info.conversationId.isEmpty =>
                Left("Group conversationId must not be empty")
              case next if next == cur.group => Right(cur)
              case next =>
                val updated = cur.copy(group = next, updatedAt = System.currentTimeMillis())
                writeAllSync(existing.map(b => if b.id == id then updated else b))
                Right(updated)
      finally ioLock.unlock()
    }

  /**
   * Idempotently bind a project name to a Bot's `projectIds` list.
   * No-op (returns current record) if already bound; preserves order and deduplicates.
   */
  def bindProject(botId: String, projectName: String): IO[Either[String, BotRecord]] =
    val cleanBotId = botId.trim
    val cleanProject = projectName.trim
    if cleanBotId.isEmpty || cleanProject.isEmpty then IO.pure(Left("botId and projectName must not be empty"))
    else
      IO.blocking {
        ioLock.lock()
        try
          val existing = readAllSync()
          existing.find(_.id == cleanBotId) match
            case None => Left(s"Bot not found: $cleanBotId")
            case Some(cur) =>
              if cur.projectIds.contains(cleanProject) then Right(cur)
              else
                val updated = cur.copy(
                  projectIds = (cur.projectIds :+ cleanProject).distinct,
                  updatedAt = System.currentTimeMillis()
                )
                writeAllSync(existing.map(b => if b.id == cleanBotId then updated else b))
                Right(updated)
        finally ioLock.unlock()
      }

  /**
   * Idempotently bind a project name to multiple Bots (deduplicated).
   * Unknown botIds are skipped; returns the resulting BotRecords for bound bots.
   */
  def bindProjects(botIds: List[String], projectName: String): IO[List[BotRecord]] =
    val cleanProject = projectName.trim
    val cleanIds = botIds.map(_.trim).filter(_.nonEmpty).distinct
    if cleanIds.isEmpty || cleanProject.isEmpty then IO.pure(Nil)
    else
      IO.blocking {
        ioLock.lock()
        try
          val existing = readAllSync()
          val idSet = cleanIds.toSet
          val now = System.currentTimeMillis()
          var changed = false
          val updatedList = existing.map { cur =>
            if idSet.contains(cur.id) && !cur.projectIds.contains(cleanProject) then
              changed = true
              cur.copy(
                projectIds = (cur.projectIds :+ cleanProject).distinct,
                updatedAt = now
              )
            else cur
          }
          if changed then writeAllSync(updatedList)
          updatedList.filter(b => idSet.contains(b.id))
        finally ioLock.unlock()
      }

  /**
   * 级联迁移/更新所有 Bot 的 `projectIds` 中的项目引用（`oldRef` → `newRef`）。
   * 典型场景：项目 rename 时将存量按旧 `name` 书写的绑定迁移为不可变项目 `id`，
   * 幂等且去重，返回实际发生变更的 Bot ID 列表。
   */
  def migrateProjectRef(oldRef: String, newRef: String): IO[List[String]] =
    val cleanOld = Option(oldRef).map(_.trim).getOrElse("")
    val cleanNew = Option(newRef).map(_.trim).getOrElse("")
    if cleanOld.isEmpty || cleanNew.isEmpty || cleanOld == cleanNew then IO.pure(Nil)
    else
      IO.blocking {
        ioLock.lock()
        try
          val existing = readAllSync()
          val now = System.currentTimeMillis()
          val changedIds = List.newBuilder[String]
          val updated = existing.map { bot =>
            if bot.projectIds.exists(_.trim == cleanOld) then
              val nextIds = bot.projectIds
                .map(p => if p.trim == cleanOld then cleanNew else p.trim)
                .filter(_.nonEmpty)
                .distinct
              if nextIds != bot.projectIds then
                changedIds += bot.id
                bot.copy(projectIds = nextIds, updatedAt = now)
              else bot
            else bot
          }
          val changed = changedIds.result()
          if changed.nonEmpty then writeAllSync(updated)
          changed
        finally ioLock.unlock()
      }

  /**
   * 显式清理所有 Bot 中指向已卸载/已移除项目的 `projectIds`（同时匹配 `projectName` 与不可变 `projectId`）。
   * 返回实际发生变更的 Bot ID 列表，供 `ProjectUnmount` 记录审计日志。
   */
  def removeProjectRef(projectName: String, projectId: Option[String] = None): IO[List[String]] =
    val targets =
      (Option(projectName).map(_.trim).filter(_.nonEmpty).toSet ++
        projectId.map(_.trim).filter(_.nonEmpty).toSet)
    if targets.isEmpty then IO.pure(Nil)
    else
      IO.blocking {
        ioLock.lock()
        try
          val existing = readAllSync()
          val now = System.currentTimeMillis()
          val changedIds = List.newBuilder[String]
          val updated = existing.map { bot =>
            val nextIds = bot.projectIds.map(_.trim).filter(p => p.nonEmpty && !targets.contains(p)).distinct
            if nextIds != bot.projectIds then
              changedIds += bot.id
              bot.copy(projectIds = nextIds, updatedAt = now)
            else bot
          }
          val changed = changedIds.result()
          if changed.nonEmpty then writeAllSync(updated)
          changed
        finally ioLock.unlock()
      }

  def readBotAvatar(botId: String): IO[Option[Array[Byte]]] =
    IO.blocking {
      val f = botAvatarFile(botId)
      if os.isFile(f) then Some(os.read.bytes(f)) else None
    }

  def writeBotAvatar(botId: String, bytes: Array[Byte]): IO[Either[String, BotRecord]] =
    IO.blocking {
      val f = botAvatarFile(botId)
      os.makeDir.all(f / os.up)
      os.write.over(f, bytes, createFolders = true)
    } *> update(botId, avatarUrl = Some(Some(s"/api/bots/$botId/avatar")))

  def clearBotAvatar(botId: String): IO[Either[String, BotRecord]] =
    IO.blocking {
      val f = botAvatarFile(botId)
      if os.exists(f) then os.remove(f)
    } *> update(botId, avatarUrl = Some(None))

  def delete(id: String): IO[Boolean] =
    deleteChecked(id).map(_.isRight)

  def deleteChecked(id: String): IO[Either[String, BotRecord]] =
    IO.blocking {
      ioLock.lock()
      try
        val existing = readAllSync()
        existing.find(_.id == id) match
          case None => Left("not_found")
          case Some(bot) if bot.isDefault => Left("default_protected")
          case Some(bot) =>
            val remaining = existing.filterNot(_.id == id)
            writeAllSync(remaining)
            val dir = botDir(id)
            if os.exists(dir) then os.remove.all(dir)
            Right(bot)
      finally ioLock.unlock()
    }

object BotStore:
  val default: BotStore = new BotStore(PathUtil.dataRoot / "bots" / "bots.json")
