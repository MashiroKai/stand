package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*

import java.util.concurrent.ConcurrentHashMap

/**
 * **等卡期间的「暂停在飞子代理」台账**（作者裁定 O-12，design §8.2.2 的落地件）。
 *
 * 语义（逐条对齐 design §8.2.2）：
 *  - **停点 = 工具批次边界**：本台账不砍任何在飞工具/LLM 流，只让「下一步 LLM 派发」在
 *    [[awaitResumed]] 处等——在飞的这一拍照常做完、结果落盘，之后停在 idle。
 *  - **不是冻结**：不发 `Frozen` 帧、不设 `resumeAt`、**无 TTL**、不自动续跑（没人点就一直停）。
 *    注册表行由看门狗侧投影为 `WaitingForUser` + `waitKind = kill-gate-paused`（扫描过滤点）。
 *  - **一卡一会话组**：`pause(ids, cardId)` 记「这些会话被哪张卡暂停」；`resume(cardId)` 只清
 *    **这一张卡**的暂停（同一会话被两张卡挂住时按卡计数，最后一份解除才真正恢复）。
 *  - **进程重启**：本台账在内存，重启后由 [[restore]] 从 `InteractionHub` 的待答卡台账
 *    （payload 带 `killGate:true` + `pausedSessions`）重建——复活后的子代理**仍处于暂停态**，
 *    直到人点（design §8.2.2 末行）。
 *
 * 与 `KillGate` 的分工：门禁只在**出卡成功**（`cardId` 非空）时调 [[pause]]，在「继续/终止」
 * 落地时调 [[resume]]；本对象不含任何判据，只记事实。
 */
object KillGatePauses:

  private final class Entry:
    // `Deferred.unsafe` 在本仓是既有先例（`Ref.unsafe` 同族）：台账本身是同步登记面，
    // 暂停发生在本拍内，读侧（LLM 派发点）随时可能已经在等。
    val gate: cats.effect.Deferred[IO, Unit] = cats.effect.Deferred.unsafe[IO, Unit]

    /** 挂住本会话的卡号集合（按卡计数）：只有最后一份解除才真正恢复。 */
    private val cards = scala.collection.mutable.LinkedHashSet.empty[String]
    def add(card: String): Boolean = synchronized { cards.add(card) }
    def removeCard(card: String): Boolean = synchronized { cards.remove(card); cards.isEmpty }
    def heldBy: List[String] = synchronized { cards.toList }

  /** sessionId → 该会话当前被哪张卡暂停（一张卡可暂停多个会话；同会话只记第一张卡）。 */
  private val perSession = new ConcurrentHashMap[String, Entry]()

  /** 暂停这些会话（幂等；同会话被第二张卡挂住时按卡计数）。返回**首次**登记的会话 id。 */
  def pause(sessionIds: Iterable[String], cardId: String): List[String] =
    if cardId.isEmpty then Nil
    else
      val added = sessionIds.toList.distinct.filter(_.nonEmpty).filter { sid =>
        val created = perSession.putIfAbsent(sid, new Entry) == null
        perSession.get(sid).add(cardId)
        created
      }
      if added.nonEmpty then persist()
      added

  /** 该会话是否处于等卡暂停态。 */
  def isPaused(sessionId: String): Boolean = perSession.containsKey(sessionId)

  /** 暂停中的全部会话 id（扫描过滤 / 注册表投影的取数面）。 */
  def pausedSessionIds: List[String] =
    import scala.jdk.CollectionConverters.*
    perSession.keySet().asScala.toList.sorted

  /** 本卡暂停的会话 id（卡面「继续」时的解除面）。 */
  def pausedBy(cardId: String): List[String] =
    import scala.jdk.CollectionConverters.*
    perSession.entrySet().asScala.filter(_.getValue.heldBy.contains(cardId)).map(_.getKey).toList.sorted

  /** 解除**这一张卡**的暂停；被多张卡挂住的会话在还有别的卡时保持暂停。 */
  def resume(cardId: String): IO[List[String]] =
    import scala.jdk.CollectionConverters.*
    val holders = perSession.entrySet().asScala.filter(_.getValue.heldBy.contains(cardId)).map(_.getKey).toList
    val freed = scala.collection.mutable.ListBuffer.empty[String]
    holders
      .traverse_ { sid =>
        Option(perSession.get(sid)) match
          case Some(e) =>
            val nowFree = e.removeCard(cardId)
            if nowFree then
              perSession.remove(sid)
              freed += sid
              e.gate.complete(()).attempt.void
            else IO.unit
          case None => IO.unit
      }
      .flatTap(_ => IO(persist()))
      .as(freed.toList)

  /**
   * **等卡停点**：会话处于暂停态时无界等待（无 TTL、无人不续），否则立即通过。
   * 唯一调用点 = 一步 LLM 派发之前（`AgentSessionExecution` 的 turn 派发链首环）。
   */
  def awaitResumed(sessionId: String): IO[Unit] =
    Option(perSession.get(sessionId)) match
      case Some(entry) => entry.gate.get
      case None => IO.unit

  /** 重启后重建：把台账里待答 kill-gate 卡列出的暂停会话按原卡号重新登记。 */
  def restore(pairs: Iterable[(String, String)]): List[String] =
    pairs.toList.filter((sid, card) => sid.nonEmpty && card.nonEmpty).flatMap((sid, card) => pause(List(sid), card))

  /**
   * **落盘**（重启后仍需暂停态，design §8.2.2 末行）：`<dataRoot>/kill-gate-pauses.json`
   * 记 `{sessionId: cardId}`。写入点 = pause / resume / drop；读点 = [[restoreFromDisk]]
   * （boot 时由 `GatewayMain` 在建看门狗之前调用）。fail-soft：任何 IO 故障只落日志，
   * 绝不让暂停台账把启动拖死（最坏退化成「重启后不暂停」——看门狗会重新出卡）。
   */
  private def storeFile: os.Path =
    // 测试可注入（`-Dnebflow.killgate.pauseStore=<path>`），生产缺省落在数据根。
    sys.props
      .get("nebflow.killgate.pauseStore")
      .map(os.Path(_))
      .getOrElse(nebflow.shared.PathUtil.dataRoot / "kill-gate-pauses.json")

  private def persist(): Unit =
    try
      import scala.jdk.CollectionConverters.*
      val obj = io.circe.Json.fromFields(
        perSession.entrySet().asScala.toList.flatMap { e =>
          e.getValue.heldBy.headOption.map(card => e.getKey -> io.circe.Json.fromString(card))
        }
      )
      os.write.over(storeFile, obj.noSpaces, createFolders = true)
    catch case e: Throwable => ()

  /** boot 重建：读盘并登记（返回重建的会话 id）。 */
  def restoreFromDisk(): List[String] =
    try
      if !os.exists(storeFile) then Nil
      else
        val parsed = io.circe.parser.parse(os.read(storeFile)).toOption.flatMap(_.asObject)
        parsed match
          case None => Nil
          case Some(obj) =>
            restore(obj.toList.flatMap((k, v) => v.asString.map(k -> _)))
    catch case _: Throwable => Nil

  /** 只清内存、保留磁盘（测试模拟「进程重启」用：重启后内存为空、盘上仍在）。 */
  private[processor] def forgetMemoryForTest(): Unit = perSession.clear()

  /** 测试 / 会话终局清理。 */
  def clear(): Unit =
    perSession.clear()
    try if os.exists(storeFile) then os.remove(storeFile)
    catch case _: Throwable => ()

  /** 会话终局（Stop / 收殓）时清掉它的暂停闸，避免泄漏等待 fiber。 */
  def drop(sessionId: String): IO[Unit] =
    Option(perSession.remove(sessionId)) match
      case Some(e) => IO(persist()) *> e.gate.complete(()).attempt.void
      case None => IO.unit
