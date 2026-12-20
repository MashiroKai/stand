package nebflow.gateway.nf

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.core.tools.PointerPickup
import nebflow.gateway.*
import nebflow.gateway.NfFilePolicy.NfVerdict

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

/**
 * pickup 重取腿（nf-ticket refetch 批 2026-12-20，台账 #5667）的判据 spec。
 *
 * 缺陷面：「指着已清扫 pickup 的指针」——引擎侧文件的本地副本
 * （`<dataRoot>/uploads/pickups/<hash>/<name>`）被 7 天 TTL 清扫后，
 * `POST /api/nf-ticket` / `GET /api/nf-file` 对该路径的判据恒
 * `Denied(404, "not-found")`（NfFilePolicy.scala 旧 564-572），且路径里的
 * hash 单向、无法反解指针 ⇒ 没有任何腿能从来源设备重取（设计承诺
 * PointerPickup「指针可重取」在端点面断链）。
 *
 * 修复面：`nfFileVerdict` 在「文件缺失 ∧ 路径是 pickup 落位」时先走重取腿
 * （生产缺省 = `PointerPickup.verdictRefetch`：桶内 pointer.json 注记 → 既有
 * scope=browse 通道重取）；成功 ⇒ 回原判据梯放行；不可重取 ⇒ 判决
 * `pickup-expired`（前端据此说「已过期需重取」）。非 pickup 路径的 not-found
 * 逐字节不变（重取腿根本不被问）。
 *
 * 🔴 零真实设备/零真实网络：重取腿经 `pickupRefetch` 参数注入 stub；生产缺省腿
 * （`verdictRefetch`）在本测试进程里 `RemoteExecutor.current = None` ⇒ 如实
 * Left ⇒ `pickup-expired`（这本身就是一条判据：NebLink 关闭时绝不静默放行）。
 * 全部落位在 `Files.createTempDirectory` 下，不触碰 `~/.stand`。
 */
class NfFilePickupRefetchSpec extends CatsEffectSuite:

  private var savedRoot: os.Path = null
  private var tmp: os.Path = null

  override def beforeEach(context: munit.BeforeEach): Unit =
    savedRoot = nebflow.shared.PathUtil.dataRoot
    tmp = os.Path(Files.createTempDirectory("nb-pickup-refetch"))
    nebflow.shared.PathUtil.setDataRoot(tmp)

  override def afterEach(context: munit.AfterEach): Unit =
    nebflow.shared.PathUtil.setDataRoot(savedRoot)
    os.remove.all(tmp)

  private def policyFor(root: Path): NfFilePolicy.NfPathPolicy =
    NfFilePolicy.NfPathPolicy(
      dataRoot = NfFilePolicy.NfPathPolicy.canonicalOrSelf(root),
      workspaceRoot = NfFilePolicy.NfPathPolicy.canonicalOrSelf(root.resolve("ws")),
      credentialInodes = Set.empty
    )

  /** 落一枚 pickup 桶（字节 + 注记），返回字节路径。 */
  private def seedPickup(device: String, remotePath: String, body: String, withNote: Boolean = true): Path =
    val f = PointerPickup.save(device, remotePath, body.getBytes(StandardCharsets.UTF_8))
    if !withNote then Files.delete((f / os.up / PointerPickup.NoteName).toNIO)
    f.toNIO

  /** 删字节留注记 = 「已被 TTL 清扫的指针」现场。 */
  private def sweepBytes(f: Path): Unit = Files.delete(f)

  test("① pickup 落位缺失 + 重取成功 ⇒ 原判据梯放行（Allowed 指向重取后的落位）") {
    val root = tmp.toNIO
    val seeded = seedPickup("dev-A", "/remote/report.png", "png-bytes")
    sweepBytes(seeded)
    var asked: List[Path] = Nil
    // 生产重取腿的等价形状：把字节写回**同一条缺失路径**（save 幂等覆盖语义），
    // 回 Some(该路径)——判决面重问存在性后放行。
    val refetch = (missing: Path) =>
      IO { asked = asked :+ missing } *>
        IO.blocking(Files.write(missing, "png-bytes-fresh".getBytes(StandardCharsets.UTF_8))).as(Some(missing))
    NfFilePolicy
      .nfFileVerdict(seeded.toString, policyFor(root), pickupRefetch = refetch)
      .map {
        case NfVerdict.Allowed(real, _) =>
          assertEquals(real.toString, seeded.toRealPath().toString)
          // 重取腿被问到的 = 最初那条缺失路径（问法 = 原样转交，不发明路径）。
          assertEquals(asked.map(_.toString), List(seeded.toString))
        case other => fail(s"expected Allowed after refetch, got $other")
      }
  }

  test("② pickup 落位缺失 + 重取失败 ⇒ pickup-expired（不是 not-found）") {
    val root = tmp.toNIO
    val seeded = seedPickup("dev-B", "/remote/gone.png", "old")
    sweepBytes(seeded)
    var calls = 0
    val refetch = (_: Path) => IO { calls += 1 }.as(None)
    NfFilePolicy
      .nfFileVerdict(seeded.toString, policyFor(root), pickupRefetch = refetch)
      .map {
        case NfVerdict.Denied(status, reason, _) =>
          assertEquals(status, org.http4s.Status.NotFound)
          assertEquals(reason, "pickup-expired")
          assertEquals(calls, 1)
        case other => fail(s"expected pickup-expired denial, got $other")
      }
  }

  test("③ 非 pickup 路径缺失 ⇒ not-found 且重取腿零参与（逐字节现状）") {
    val root = tmp.toNIO
    val ghost = root.resolve("uploads").resolve("sess-1").resolve("ghost.png")
    var calls = 0
    val refetch = (_: Path) => IO { calls += 1 }.as(Some(ghost))
    NfFilePolicy
      .nfFileVerdict(ghost.toString, policyFor(root), pickupRefetch = refetch)
      .map {
        case NfVerdict.Denied(status, reason, message) =>
          assertEquals(status, org.http4s.Status.NotFound)
          assertEquals(reason, "not-found")
          assertEquals(message, s"no regular file at $ghost")
          assertEquals(calls, 0, "the refetch leg must never be asked for non-pickup paths")
        case other => fail(s"expected not-found, got $other")
      }
  }

  test("④ 存量文件在场 ⇒ 快路径零变化（重取腿不被问）") {
    val root = tmp.toNIO
    val live = seedPickup("dev-C", "/remote/live.png", "live")
    var calls = 0
    val refetch = (_: Path) => IO { calls += 1 }.as(None)
    NfFilePolicy
      .nfFileVerdict(live.toString, policyFor(root), pickupRefetch = refetch)
      .map {
        case NfVerdict.Allowed(real, _) =>
          assertEquals(real.toString, live.toRealPath().toString)
          assertEquals(calls, 0)
        case other => fail(s"expected Allowed, got $other")
      }
  }

  test("⑤ 生产缺省腿：无注记的 pre-note 桶 ⇒ pickup-expired（不猜指针）") {
    val root = tmp.toNIO
    val seeded = seedPickup("dev-D", "/remote/old.png", "old", withNote = false)
    sweepBytes(seeded)
    // 缺省 pickupRefetch = PointerPickup.verdictRefetch（生产腿）：无注记 ⇒ None。
    NfFilePolicy
      .nfFileVerdict(seeded.toString, policyFor(root))
      .map {
        case NfVerdict.Denied(_, reason, _) => assertEquals(reason, "pickup-expired")
        case other                          => fail(s"expected pickup-expired, got $other")
      }
  }

  test("⑥ 生产缺省腿：有注记但 RemoteExecutor 缺席（NebLink 关）⇒ pickup-expired，绝不静默放行") {
    val root = tmp.toNIO
    val seeded = seedPickup("dev-E", "/remote/offline.png", "old")
    sweepBytes(seeded)
    // 注记在场；测试进程 RemoteExecutor.current = None ⇒ 重取如实 Left。
    assertEquals(PointerPickup.pointerOfBucket(seeded.getParent.getFileName.toString).isDefined, true)
    NfFilePolicy
      .nfFileVerdict(seeded.toString, policyFor(root))
      .map {
        case NfVerdict.Denied(_, reason, _) => assertEquals(reason, "pickup-expired")
        case other                          => fail(s"expected pickup-expired, got $other")
      }
  }

  test("⑦ 空路径 ⇒ missing-path（既有形态不变）") {
    val root = tmp.toNIO
    NfFilePolicy
      .nfFileVerdict("   ", policyFor(root))
      .map {
        case NfVerdict.Denied(status, reason, _) =>
          assertEquals(status, org.http4s.Status.BadRequest)
          assertEquals(reason, "missing-path")
        case other => fail(s"expected missing-path, got $other")
      }
  }

end NfFilePickupRefetchSpec
