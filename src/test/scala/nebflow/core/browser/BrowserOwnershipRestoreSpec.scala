package nebflow.core.browser

import munit.FunSuite
import nebflow.testsupport.TestPort

import java.nio.file.{Files, Path}

/**
 * bu-owner-restore-20261213（作者 2026-12-13 拍板 P1 方案 B）：**引擎重启后归属自愈**。
 *
 * 缺陷（845bd77a1 实测）：归属登记是进程内存态（[[BrowserTakeoverRegistry]]），引擎重启
 * 即空，而 Chrome 与 `sessions/<name>.json` 仍在 ⇒ `ensure` 走 live-attach 分支、该分支
 * 与读侧都不补登记 ⇒ Canvas 直连（`beginDirect`）与围观（`watchPage` / 围观索票）全部
 * 报「该浏览器会话没有归属记录」，前端「重试」因此必然再失败。
 *
 * 本 spec 钉住四点（全部零网络、零 Chrome：只走记录文件与登记位）：
 *   ① 记录能持久化 owner 且对旧格式（无 owner）向后兼容（读到 None，不猜 owner）；
 *   ② 读侧复原（`restoreOwnershipFromRecord` / `restoreOwnershipFromDisk`）后，
 *      直连与围观两闸同时转正——这是「自适应恢复」而不是「让用户重开一次」的前提；
 *   ③ **owner 判据不放松**：复原仍经 `created`（仅空位写），异主不被覆盖、
 *      `beginDirect` 的归属不匹配分支照旧拒；无 owner 的会话复原后仍是「无主」；
 *   ④ 复原只动登记位：不建句柄、不复活会话（在线判定仍归 `isLive`/`existing`）。
 */
class BrowserOwnershipRestoreSpec extends FunSuite:

  private def tempHome(): Path =
    val d = Files.createTempDirectory("bu-owner-restore")
    Files.createDirectories(d.resolve("sessions"))
    d

  private def write(home: Path, name: String, owner: Option[String]): Unit =
    BrowserSessions.writeRecord(
      home,
      BrowserRecord(
        name = name,
        port = TestPort.free(),
        pid = Some(4242L),
        chromePath = "/chrome",
        userDataDir = home.resolve("profiles").resolve(name).toString,
        startedAt = "2026-12-13T00:00:00Z",
        owner = owner
      )
    )

  private val Registry = BrowserSessions.takeoverRegistry

  private def withSession[A](name: String)(body: => A): A =
    Registry.remove(name)
    try body
    finally Registry.remove(name)

  test("记录持久化 owner：写盘可读回；JSON 里有 owner 键（seed 脚本按已知键读取，未知键忽略）") {
    val home = tempHome()
    write(home, "canvas", Some("__canvas__"))
    val rec = BrowserSessions.readRecord(home, "canvas")
    assertEquals(rec.flatMap(_.owner), Some("__canvas__"))
    val raw = Files.readString(home.resolve("sessions").resolve("canvas.json"))
    assert(raw.contains("\"owner\""), s"owner 未落盘: $raw")
    assert(raw.contains("__canvas__"))
  }

  test("向后兼容：旧格式记录（无 owner 键）读到 None，且写回时不引入 owner 键") {
    val home = tempHome()
    Files.writeString(
      home.resolve("sessions").resolve("legacy.json"),
      """{"name":"legacy","port":9334,"pid":4243,"chromePath":"/chrome","userDataDir":"/tmp/p","startedAt":"2026-11-22T00:00:00Z"}"""
    )
    val rec = BrowserSessions.readRecord(home, "legacy")
    assertEquals(rec.flatMap(_.owner), None)
    val rewritten = rec.get.toJson.noSpaces
    assert(!rewritten.contains("owner"), s"无主记录不应写 owner 键（形状零漂移）: $rewritten")
    assert(rewritten.contains("\"port\":9334"))
  }

  test("headless 加性字段（bu-canvas-only-smooth 2026-12-21）：true 落盘可读回；旧格式（无该键）读 false；有头记录不写键") {
    val home = tempHome()
    // 无头会话：写盘含 headless 键且读回 true
    BrowserSessions.writeRecord(
      home,
      BrowserRecord(
        name = "headless-rec",
        port = TestPort.free(),
        pid = Some(4242L),
        chromePath = "/chrome",
        userDataDir = home.resolve("profiles").resolve("headless-rec").toString,
        startedAt = "2026-12-21T00:00:00Z",
        owner = None,
        headless = true
      )
    )
    assertEquals(BrowserSessions.readRecord(home, "headless-rec").map(_.headless), Some(true))
    val raw = Files.readString(home.resolve("sessions").resolve("headless-rec.json"))
    // spaces2 序列化（键值冒号带空格）——按解析读数断言，不绑字面排版。
    assertEquals(
      io.circe.parser.parse(raw).toOption.flatMap(_.hcursor.get[Boolean]("headless").toOption),
      Some(true)
    )
    // 旧格式（无该键）：读 false（有头旧口径），写回不引入键（形状零漂移，seed 旧脚本兼容）
    Files.writeString(
      home.resolve("sessions").resolve("legacy-h.json"),
      """{"name":"legacy-h","port":9335,"pid":4244,"chromePath":"/chrome","userDataDir":"/tmp/p","startedAt":"2026-11-22T00:00:00Z"}"""
    )
    assertEquals(BrowserSessions.readRecord(home, "legacy-h").map(_.headless), Some(false))
    val rewritten = BrowserSessions.readRecord(home, "legacy-h").get.toJson.noSpaces
    assert(!rewritten.contains("headless"), s"有头记录不应写 headless 键: $rewritten")
  }

  test("读侧自愈：按记录复原后，直连闸（beginDirect）与围观闸（isOwned）同时转正") {
    val home = tempHome()
    withSession("bu-restore") {
      write(home, "bu-restore", Some("agent-a"))
      assertEquals(Registry.isOwned("bu-restore"), false, "前提：模拟引擎重启后登记为空")
      assertEquals(
        Registry.beginDirect("bu-restore", "agent-a", "req-1"),
        Left("该浏览器会话没有归属记录")
      )

      BrowserSessions.restoreOwnershipFromRecord("bu-restore", home)

      assertEquals(Registry.isOwned("bu-restore"), true)
      assertEquals(Registry.sessionsOwnedBy("agent-a"), List("bu-restore"))
      assertEquals(Registry.beginDirect("bu-restore", "agent-a", "req-2"), Right(()))
      assertEquals(Registry.isTakingOver("bu-restore"), true)
    }
  }

  test("枚举侧自愈：重启后 sessions/*.json 全量复原（围观索票的枚举前提），无主会话不入册") {
    val home = tempHome()
    withSession("bu-disk-1") {
      withSession("bu-disk-2") {
        withSession("bu-disk-none") {
          write(home, "bu-disk-1", Some("agent-a"))
          write(home, "bu-disk-2", Some("agent-b"))
          write(home, "bu-disk-none", None)
          assert(Registry.sessionsOwnedBy("agent-a").isEmpty, "前提：登记表为空")

          BrowserSessions.restoreOwnershipFromDisk(home)

          assertEquals(Registry.sessionsOwnedBy("agent-a"), List("bu-disk-1"))
          assertEquals(Registry.sessionsOwnedBy("agent-b"), List("bu-disk-2"))
          // 无 owner 的记录不被认领（不猜「最后一个动它的人」）。
          assertEquals(Registry.isOwned("bu-disk-none"), false)
        }
      }
    }
  }

  test("owner 判据不放松：异主不被覆盖，beginDirect 仍判归属不匹配；无主记录复原后仍无主") {
    val home = tempHome()
    withSession("bu-mismatch") {
      write(home, "bu-mismatch", Some("agent-a"))
      Registry.created("bu-mismatch", "agent-b") // 先到者先得（模拟另一方已登记）
      BrowserSessions.restoreOwnershipFromRecord("bu-mismatch", home)
      assertEquals(Registry.ownedBy("bu-mismatch", "agent-b"), true)
      assertEquals(Registry.ownedBy("bu-mismatch", "agent-a"), false)
      assertEquals(
        Registry.beginDirect("bu-mismatch", "agent-a", "req-1"),
        Left("浏览器会话归属不匹配")
      )
    }
    withSession("bu-unowned") {
      write(home, "bu-unowned", None)
      BrowserSessions.restoreOwnershipFromRecord("bu-unowned", home)
      assertEquals(Registry.isOwned("bu-unowned"), false)
      assertEquals(
        Registry.beginDirect("bu-unowned", "agent-a", "req-1"),
        Left("该浏览器会话没有归属记录")
      )
    }
  }

  test("复原只动登记位：不持租约、不挡动词（withVerb 照常放行）") {
    val home = tempHome()
    withSession("bu-quiet") {
      write(home, "bu-quiet", Some("agent-a"))
      BrowserSessions.restoreOwnershipFromRecord("bu-quiet", home)
      assertEquals(Registry.isOwned("bu-quiet"), true)
      assertEquals(Registry.isTakingOver("bu-quiet"), false)
      assertEquals(Registry.withVerb("bu-quiet")(42), 42)
    }
  }

end BrowserOwnershipRestoreSpec
