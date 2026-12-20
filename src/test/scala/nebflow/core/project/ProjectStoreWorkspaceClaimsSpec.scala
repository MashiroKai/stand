package nebflow.core.project

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.core.tenant.WorkspaceClaims
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * B8 接线钉（多租户阶段 1，2026-12-20）：`ProjectStore.createWithScaffold` 的
 * 跨租户工作区占用闸（全部定义写路径的单漏斗 —— 工具面 / WS 面经
 * `ProjectCreateService`，设备腿同路）。
 *
 * 断言面：账号租户建项目 ⇒ 机器根 `workspace-claims.json` 记 `{accountSub, project}`；
 * 跨租户同 workspace ⇒ Left 点名占用者且**零写入**（无定义目录、无脚手架文件、
 * 声明档字节不动）；同租户放行；平铺层 `""` 标记与账号层互斥；删声明文件即失效
 * （计划 B8 回退口径）。
 */
class ProjectStoreWorkspaceClaimsSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 30.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-project-store-ws-claims"
  private val claimsFile: os.Path = tempRoot / "workspace-claims.json"

  // 类级平铺钉（与 ProjectStoreSpec 同款式）；账号档用例各自 pin，afterEach 复位
  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot)

  private val template = "# demo — AGENTS.md\n"

  /** 钉账号档：机器根 = tempRoot、账号根 = tempRoot/accounts/<sub>（P0 钉定搬手）。 */
  private def pinAccount(sub: String): os.Path =
    val acct = tempRoot / "accounts" / sub
    os.makeDir.all(acct)
    PathUtil.setMachineRootAndAccount(tempRoot, acct, sub)
    acct

  /** 复位平铺钉（机器根与有效根 = tempRoot —— 与类级初始态逐字相同）。 */
  private def pinFlat(): Unit = PathUtil.setDataRoot(tempRoot)

  override def afterEach(context: munit.AfterEach): Unit = pinFlat()

  private def claimsOnDisk: Map[String, (String, String)] =
    val json = io.circe.parser.parse(os.read(claimsFile)).toOption.get
    json.hcursor.downField("claims").as[Map[String, io.circe.Json]].toOption.get.map { case (k, v) =>
      val c = v.hcursor
      k -> (c.get[String]("accountSub").toOption.get, c.get[String]("project").toOption.get)
    }

  test("B8: account-tenant create records the claim at the machine root"):
    pinAccount("sub-A")
    val ws = tempRoot / "ws-claim-write"
    for
      created <- ProjectStore.create("claim-write", ws.toString, None, template)
      claims <- IO(claimsOnDisk)
    yield
      assert(created.isRight, created.toString)
      assertEquals(claims.get(WorkspaceClaims.normalizeKey(ws.toString)), Some(("sub-A", "claim-write")))

  test("B8: cross-tenant create on a claimed workspace refuses, names the occupant, zero writes"):
    pinAccount("sub-A")
    val ws = tempRoot / "ws-cross"
    ProjectStore.create("first", ws.toString, None, template).unsafeRunSync()
    val claimsBefore = os.read(claimsFile)
    pinAccount("sub-B")
    for
      refused <- ProjectStore.create("second", ws.toString, None, template)
      claimsAfter <- IO(os.read(claimsFile))
    yield
      assert(refused.isLeft, refused.toString)
      val msg = refused.swap.toOption.get
      assert(msg.contains("account 'sub-A'"), msg)
      assert(msg.contains("first"), msg)
      assert(!os.exists(tempRoot / "projects" / "second"), "refusal must not create the definition dir")
      assertEquals(claimsAfter, claimsBefore, "refusal must not touch the claims file")

  test("B8: same tenant may create further projects (gate is cross-tenant only)"):
    pinAccount("sub-A")
    val ws = tempRoot / "ws-same"
    for
      first <- ProjectStore.create("same-1", ws.toString, None, template)
      second <- ProjectStore.create("same-2", ws.toString, None, template)
      claims <- IO(claimsOnDisk)
    yield
      assert(first.isRight && second.isRight, s"$first / $second")
      assertEquals(claims.get(WorkspaceClaims.normalizeKey(ws.toString)), Some(("sub-A", "same-2")), "same-claimant re-claim refreshes the row")

  test("B8: flat layer claims with the empty marker and conflicts with account tenants"):
    pinFlat()
    val ws = tempRoot / "ws-flat"
    // unsafeRunSync（CatsEffectSuite 只跑 test 体最后一个表达式 —— 丢弃的 for-yield
    // 不执行，前一轮误红即此因）。
    val flatCreated = ProjectStore.create("flat-proj", ws.toString, None, template).unsafeRunSync()
    assert(flatCreated.isRight, flatCreated.toString)
    assertEquals(
      claimsOnDisk.get(WorkspaceClaims.normalizeKey(ws.toString)),
      Some(("", "flat-proj")),
      "flat layer records the empty claimant marker"
    )
    pinAccount("sub-B")
    ProjectStore.create("t-proj", ws.toString, None, template).map { refused =>
      assert(refused.swap.toOption.get.contains("the default root"), refused.toString)
    }

  test("B8 rollback: deleting the claims file restores allow-all"):
    pinAccount("sub-A")
    val ws = tempRoot / "ws-rollback"
    ProjectStore.create("rb-a", ws.toString, None, template).unsafeRunSync()
    pinAccount("sub-B")
    IO(os.remove(claimsFile)).flatMap { _ =>
      ProjectStore.create("rb-b", ws.toString, None, template)
    }.map { created =>
      assert(created.isRight, "claims file deleted ⇒ the gate is inert (计划 B8 回退口径)")
    }

end ProjectStoreWorkspaceClaimsSpec
