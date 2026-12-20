package nebflow.gateway.session

import munit.CatsEffectSuite
import nebflow.core.{GlobalSafety, SessionStore}
import nebflow.shared.PathUtil

import java.nio.file.Files

/**
 * **会话索引耐久回归钉**（会话「刷新即消失」修复批 P1，2026-12-13，作者令 5-4 / 5-5）。
 *
 * ── 承重面（为什么这些断言不是恒真）──────────────────────────────────────
 * 2026-12 本机 `sessions/_index.json` 被写坏为空字节并隔离，`loadFromIndex` 退回
 * `Json.obj()` ⇒ `recoverOrphans` 拿不到名字 ⇒ 478 个会话批量变
 * `"Recovered Session"`，文件夹与归档标记一并丢失。本 spec 钉住三件事：
 *   ① 主档坏（空字节 / 截断 JSON）⇒ 从滚动备份恢复名字 / 文件夹 / 归档，**不再批
 *      量落 `"Recovered Session"`**；
 *   ② 坏掉的那份主档**绝不**被推成备份（作者令 5-4「绝不把刚解析失败的那份当作
 *      备份来源」）；
 *   ③ 备份也不可用时，孤儿恢复腿的取名顺序 = sidecar `<id>.meta.json` → 主转录首条
 *      user 消息 → `<id>.ui.json`（作者令 5-5），且 `renameSession` 同步写 sidecar。
 *
 * 红腿（变异可分辨）：把 `restoreIndexFromBackups` 换成 `Json.obj()` ⇒ 用例 1/2 红；
 * 把 `rotateIndexBackups` 的「可解析才轮换」判据删掉 ⇒ 用例 2 的②段红；把
 * `readMetaSidecarName` 从取名顺序里拿掉 ⇒ 用例 3 红。
 */
class SessionIndexDurabilitySpec extends CatsEffectSuite:

  private var savedRoot: os.Path = null
  private var tmp: os.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    savedRoot = PathUtil.dataRoot
    tmp = os.Path(Files.createTempDirectory("nb-index-durability"))
    PathUtil.setDataRoot(tmp)
    os.makeDir.all(tmp / "sessions")
    // 档位权威源取缺省值即可（本 spec 不验档位；避免全局配置在两次用例间串味）。
    os.write.over(
      tmp / nebflow.shared.Branding.configFileName,
      """{"safety": {"defaultMode": "confirm-edits"}}""",
      createFolders = true
    )

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(tmp)

  private def sessionsDir: os.Path = tmp / "sessions"
  private def newStore(): SessionStore = SessionStore(sessionsDir, tmp / "tasks")
  private def primary: os.Path = sessionsDir / "_index.json"
  private def backup(gen: Int): os.Path = sessionsDir / s"_index.json.bak.$gen"

  private def parsedSessions(f: os.Path): Int =
    io.circe.parser
      .parse(os.read(f))
      .toOption
      .flatMap(_.hcursor.downField("sessions").as[List[nebflow.shared.SessionMeta]].toOption)
      .map(_.size)
      .getOrElse(-1)

  /** 建一个有目录、有归档标记、有真名的会话，并让这些字段进入滚动备份。 */
  private def seedBackedUpState(): (String, String) =
    val store = newStore()
    val run =
      for
        folder <- store.createFolder("工作区")
        alpha <- store.createSession("Alpha 会话", folderId = Some(folder.id))
        _ <- store.setSessionArchived(alpha.id, archived = true)
        _ <- store.createSession("Beta 会话") // 这一次落盘把「Alpha 已完成态」推成第 1 代备份
      yield (alpha.id, folder.id)
    run.unsafeRunSync()

  test("① 主档被写成空字节 ⇒ 从滚动备份恢复名字/文件夹/归档，不再批量变 Recovered Session"):
    val (alphaId, folderId) = seedBackedUpState()
    assert(os.exists(backup(1)), "precondition: a rolling backup must exist after two index writes")
    assert(parsedSessions(backup(1)) >= 1, "precondition: backup 1 must be a usable index")

    os.write.over(primary, "") // 空字节（本机真实坏法）

    val store2 = newStore()
    store2.load.unsafeRunSync()
    val listed = store2.listSessions.unsafeRunSync()
    val alpha =
      listed.find(_.id == alphaId).getOrElse(fail(s"session $alphaId lost after corruption: ${listed.map(_.name)}"))

    assertEquals(alpha.name, "Alpha 会话", "the真名 must come back from the rolling backup, not 'Recovered Session'")
    assertEquals(alpha.folderId, Some(folderId), "the folder mapping must survive index corruption")
    assertEquals(alpha.archived, Some(true), "the archive flag must survive index corruption")
    assert(
      !listed.exists(_.name == "Recovered Session"),
      s"no session may fall back to 'Recovered Session' when a usable backup exists, got ${listed.map(_.name)}"
    )
    // 坏档必须被隔离（字节保全），而不是被删掉。
    val quarantined = os.list(sessionsDir).map(f => sessionsDir / f.last).filter(_.last.contains(".corrupt-")).toList
    assert(quarantined.nonEmpty, s"the corrupt primary must be quarantined, dir=${os.list(sessionsDir).map(_.last)}")
    assertEquals(quarantined.headOption.map(f => os.size(f)), Some(0L), "quarantined bytes must be preserved")

  test("② 截断 JSON 主档 ⇒ 同样从备份恢复，且坏档不会被推成备份"):
    val (alphaId, _) = seedBackedUpState()
    val goodBackupBytes = os.read(backup(1))
    val raw = os.read(primary)
    os.write.over(primary, raw.take(raw.length / 2)) // 截断（写一半崩）

    val store = newStore()
    store.load.unsafeRunSync()
    val listed = store.listSessions.unsafeRunSync()
    assert(listed.exists(_.id == alphaId), s"session lost after truncated index: ${listed.map(_.name)}")
    assert(listed.exists(_.name == "Alpha 会话"), s"name lost after truncated index: ${listed.map(_.name)}")

    // ② 坏档绝不进备份链：恢复后的下一次落盘只推「恢复出来的可用主档」。
    store.createSession("Gamma").unsafeRunSync()
    assertEquals(
      os.read(backup(1)),
      goodBackupBytes,
      "backup 1 must be the restored-good snapshot pushed down, never bytes from the corrupt primary"
    )
    assert(parsedSessions(backup(1)) >= 1, "backup 1 must still parse after rotation")
    assert(parsedSessions(backup(2)) >= 1, "backup 2 (older generation) must still parse")
    assert(
      os.read(backup(1)).nonEmpty,
      "rotation must never copy an empty (corrupt) primary into the backup chain"
    )

  test("③ 无备份可救时：孤儿取名先取 sidecar `<id>.meta.json`（不造 Recovered Session）"):
    val orphanId = "33333333-3333-3333-3333-333333333333"
    os.write.over(primary, "") // 空字节，且没有任何备份
    os.write.over(
      sessionsDir / s"$orphanId.json",
      """[{"role":"user","content":"第一条用户消息"}]"""
    )
    os.write.over(sessionsDir / s"$orphanId.meta.json", """{"name":"作者起过的真名"}""")

    val store = newStore()
    store.load.unsafeRunSync()
    val listed = store.listSessions.unsafeRunSync()
    val orphan = listed.find(_.id == orphanId).getOrElse(fail("orphan not recovered"))
    assertEquals(orphan.name, "作者起过的真名", "sidecar name must win over the first user message")

  test("④ 取名顺序第二档：无 sidecar ⇒ 主转录首条 user 消息"):
    val orphanId = "44444444-4444-4444-4444-444444444444"
    os.write.over(primary, "")
    os.write.over(
      sessionsDir / s"$orphanId.json",
      """[{"role":"user","content":"转录里的第一条"}]"""
    )
    val store = newStore()
    store.load.unsafeRunSync()
    val orphan = store.listSessions.unsafeRunSync().find(_.id == orphanId).getOrElse(fail("orphan not recovered"))
    assertEquals(orphan.name, "转录里的第一条")

  test("⑤ 取名顺序第三档：无 sidecar、转录无 user 消息 ⇒ 回落 `.ui.json` 首条用户帧"):
    val orphanId = "55555555-5555-5555-5555-555555555555"
    os.write.over(primary, "")
    os.write.over(
      sessionsDir / s"$orphanId.json",
      """[{"role":"assistant","content":"只有助手回复"}]"""
    )
    os.write.over(
      sessionsDir / s"$orphanId.ui.json",
      """[{"type":"user","text":"回放面里的那句话","attachments":[]}]"""
    )
    val store = newStore()
    store.load.unsafeRunSync()
    val orphan = store.listSessions.unsafeRunSync().find(_.id == orphanId).getOrElse(fail("orphan not recovered"))
    assertEquals(orphan.name, "回放面里的那句话")

  test("⑥ renameSession 同步写 sidecar 名字（人工改名与自动起名同口）"):
    val store = newStore()
    store.load.unsafeRunSync()
    // 带一条消息建会话 ⇒ 盘上有 `<id>.json` 转写（孤儿恢复腿的入口判据）。
    val meta = store
      .createSession(
        "临时名",
        initialMsgs = List(nebflow.shared.Message(nebflow.shared.MessageRole.User, Left("你好")))
      )
      .unsafeRunSync()
    store.renameSession(meta.id, "作者定的名字").unsafeRunSync()
    val sidecar = sessionsDir / s"${meta.id}.meta.json"
    assert(os.exists(sidecar), "renameSession must write the name sidecar")
    val name = io.circe.parser
      .parse(os.read(sidecar))
      .toOption
      .flatMap(_.hcursor.downField("name").as[String].toOption)
    assertEquals(name, Some("作者定的名字"))

    // 真名在整档损坏后仍可救回（端到端串起来）。
    os.write.over(primary, "")
    os.remove.all(backup(1))
    os.remove.all(backup(2))
    os.remove.all(backup(3))
    val fresh = newStore()
    fresh.load.unsafeRunSync()
    val recovered = fresh.listSessions.unsafeRunSync().find(_.id == meta.id).getOrElse(fail("session lost"))
    assertEquals(recovered.name, "作者定的名字")

  test("⑦ 未读标记走合并写：flushPendingIndex 前不落盘，flush 后落盘（作者令 5-4）"):
    val store = newStore()
    store.load.unsafeRunSync()
    val meta = store.createSession("Unread 目标").unsafeRunSync()
    val beforeFlush =
      for
        _ <- store.setSessionUnread(meta.id, unread = true)
        // 只读内存（不落盘）
        inMemory <- store.getSessionMeta(meta.id)
      yield inMemory
    assertEquals(beforeFlush.unsafeRunSync().map(_.hasUnread), Some(true))
    store.flushPendingIndex.unsafeRunSync()
    val reloaded = newStore()
    reloaded.load.unsafeRunSync()
    assertEquals(
      reloaded.getSessionMeta(meta.id).unsafeRunSync().map(_.hasUnread),
      Some(true),
      "flushPendingIndex is the durability point for coalesced index writes"
    )

  test("⑧ 既有语义不回退：无坏档时 activeId 仍按索引恢复（boot-coldstart 语义）"):
    val (alphaId, _) = seedBackedUpState()
    val store = newStore()
    store.load.unsafeRunSync()
    // seedBackedUpState 最后一次写是 createSession("Beta")，activeId 仍是建库时那条
    // —— 关键断言：正常加载不得因为加固改动而改写 activeId 语义（仍是索引里的值）。
    val activeId = store.getActiveId.unsafeRunSync()
    assert(activeId.nonEmpty, "activeId must still be a real session after a healthy load")
    val listed = store.listSessions.unsafeRunSync()
    assert(listed.exists(_.id == activeId), s"activeId $activeId must exist in the index")
    assert(listed.exists(_.id == alphaId), "healthy load must keep every indexed session")
    assertEquals(GlobalSafety.defaultMode.unsafeRunSync(), nebflow.core.SafetyMode.ConfirmEdits)
