package nebflow.core.tenant

import munit.FunSuite

import java.nio.file.Files

/**
 * 租户登记表（B2）：分配矩阵、查重、任意路径（裁定 11）、端口回收、
 * `stand.json` 落键、损坏档 fail-closed。全部走注入的 machineRoot（临时目录），
 * 零 PathUtil 换根依赖（登记表与租户根配置都按参数落点）。
 */
class TenantRegistrySpec extends FunSuite:

  private var tmp: java.nio.file.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    tmp = Files.createTempDirectory("tenant-registry-spec")

  override def afterEach(context: AfterEach): Unit =
    os.remove.all(os.Path(tmp, os.pwd))
    super.afterEach(context)

  private def machineRoot: os.Path = os.Path(tmp, os.pwd)

  test("allocate: min-free in [6141,6199]; explicit conflict / reserved brand ports refused; exhausted ⇒ error"):
    assertEquals(TenantRegistry.allocate(Set.empty, None), Right(6141), "first lease = range minimum (作者默认①)")
    assertEquals(TenantRegistry.allocate(Set(6141, 6142), None), Right(6143), "min-free skips leased ports")
    assert(TenantRegistry.allocate((6141 to 6199).toSet, None).isLeft, "exhausted range ⇒ refuse (no silent spill)")
    assert(TenantRegistry.allocate(Set(6150), Some(6150)).isLeft, "explicit conflict refused")
    assert(TenantRegistry.allocate(Set.empty, Some(6138)).isLeft, "6138 reserved for the active/default tenant")
    assert(TenantRegistry.allocate(Set.empty, Some(6140)).isLeft, "6140 reserved for the other brand's default")
    assertEquals(
      TenantRegistry.allocate(Set.empty, Some(7000)),
      Right(7000),
      "explicit ports outside the range are allowed (conflict-checked only — plan 口径)"
    )

  test(
    "add/list/remove roundtrip: original path kept (裁定 11), stand.json keys written, duplicates refused, port reclaimed"
  ):
    val root = machineRoot / "roots" / "stage0-a" // 任意绝对路径，不在 accounts/ 下
    val added = TenantRegistry.add(machineRoot, "work", "", root, autostart = false, explicitPort = None)
    val entry = added.toOption.getOrElse(sys.error("add must succeed"))
    assertEquals(entry.port, 6141)
    assertEquals(entry.host, "127.0.0.1", "B7 迁移写法：新租户默认回环")
    assertEquals(entry.root, root.toString, "stage-0 root registered at its ORIGINAL path")
    // 租户根 stand.json 落 port + host 两键
    val cfg = io.circe.parser.parse(os.read(root / "stand.json")).toOption.getOrElse(sys.error("stand.json must parse"))
    assertEquals(cfg.hcursor.get[Int]("port").toOption, Some(6141))
    assertEquals(cfg.hcursor.get[String]("host").toOption, Some("127.0.0.1"))
    // 读回与查重
    assertEquals(TenantRegistry.list(machineRoot).map(_.name), List("work"))
    assert(TenantRegistry.add(machineRoot, "work", "", machineRoot / "x", false, None).isLeft, "duplicate name refused")
    assert(TenantRegistry.add(machineRoot, "other", "", root, false, None).isLeft, "duplicate root refused")
    // 第二个租户拿下一个最小空闲口
    val second =
      TenantRegistry
        .add(machineRoot, "play", "", machineRoot / "roots" / "play", false, None)
        .toOption
        .getOrElse(sys.error("second add must succeed"))
    assertEquals(second.port, 6142)
    // 回收：删 work ⇒ 6141 回池
    assertEquals(TenantRegistry.remove(machineRoot, "work"), Right(()))
    val third =
      TenantRegistry
        .add(machineRoot, "third", "", machineRoot / "roots" / "third", false, None)
        .toOption
        .getOrElse(sys.error("third add must succeed"))
    assertEquals(third.port, 6141, "removed lease is reclaimed (occupied set computed live)")
    assert(TenantRegistry.remove(machineRoot, "ghost").isLeft, "removing an unregistered name refused")

  test("occupied set honors a tenant root's existing stand.json port key, then registration rewrites it"):
    val rootB = machineRoot / "roots" / "legacy"
    os.makeDir.all(rootB)
    os.write.over(rootB / "stand.json", """{"port": 6141}""")
    val entry =
      TenantRegistry.add(machineRoot, "b", "", rootB, false, None).toOption.getOrElse(sys.error("add must succeed"))
    assertEquals(
      entry.port,
      6142,
      "config port key counts as occupied (占用集合 = 登记表 ∪ 各租户根 stand.json port 键)"
    )
    val rewritten = io.circe.parser.parse(os.read(rootB / "stand.json")).toOption.get
    assertEquals(
      rewritten.hcursor.get[Int]("port").toOption,
      Some(6142),
      "registration is authoritative: the root's port key is rewritten to the leased value"
    )

  test(
    "corrupt tenants.json: allocation refuses (fail-closed), whitelist reads as unregistered, list degrades to empty"
  ):
    os.write.over(machineRoot / "tenants.json", "{corrupt")
    assert(
      TenantRegistry.add(machineRoot, "x", "", machineRoot / "x", false, None).isLeft,
      "corrupt registry ⇒ refuse to allocate or overwrite"
    )
    assertEquals(TenantRegistry.isRegisteredRoot(machineRoot / "x", machineRoot), false, "whitelist fail-closed")
    assertEquals(TenantRegistry.list(machineRoot), Nil, "list degrades to empty with a WARN")

  test("isRegisteredRoot matches by normalized path spelling"):
    val root = machineRoot / "roots" / "t1"
    os.makeDir.all(root)
    TenantRegistry.add(machineRoot, "t1", "", root, false, None)
    assert(TenantRegistry.isRegisteredRoot(root, machineRoot))
    assert(
      TenantRegistry.isRegisteredRoot(os.Path(root.toString + "/"), machineRoot),
      "trailing-separator spelling normalizes equal"
    )
    assertEquals(TenantRegistry.isRegisteredRoot(machineRoot / "nope", machineRoot), false)

  test("setHost updates both the registry row and the tenant root's stand.json"):
    val root = machineRoot / "roots" / "hosted"
    val entry =
      TenantRegistry.add(machineRoot, "hosted", "", root, false, None).toOption.getOrElse(sys.error("add must succeed"))
    val updated =
      TenantRegistry.setHost(machineRoot, "hosted", "0.0.0.0").toOption.getOrElse(sys.error("setHost must succeed"))
    assertEquals(updated.host, "0.0.0.0")
    assertEquals(updated.port, entry.port, "port untouched by set-host")
    val cfg = io.circe.parser.parse(os.read(root / "stand.json")).toOption.get
    assertEquals(cfg.hcursor.get[String]("host").toOption, Some("0.0.0.0"))
    assertEquals(cfg.hcursor.get[Int]("port").toOption, Some(entry.port))

end TenantRegistrySpec
