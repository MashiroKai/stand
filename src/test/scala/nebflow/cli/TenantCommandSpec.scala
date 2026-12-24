package nebflow.cli

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.root.AccountRoot
import nebflow.shared.PathUtil

import java.nio.file.Files

/**
 * `stand tenant` 命令组（B2）可测面：add 的两条登记腿（账号档 / `--root` 任意
 * 路径）、list/remove/set-host 的登记表读写、start/stop 的纯判定面（未登记、
 * 缺台账、env 提示名）。不 spawn 真实子进程（launch 链由既有 start/daemon spec
 * 与隔离实例 e2e 覆盖）。根纪律：每例把 dataRoot 换到临时机器根、结束复原
 * （TokenCommandSpec 同一夹具形态；Test 串行保证安全）。
 */
class TenantCommandSpec extends FunSuite:

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("nb-tenant-command-spec")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  private def machineRoot: os.Path = os.Path(tmpDir, os.pwd)

  private def ctx(args: Map[String, String] = Map.empty, positional: List[String] = Nil): CliContext =
    CliContext.offline(args, positional)

  test("add with --root: registry row + port/host keys in the tenant root's stand.json + human copy"):
    val root = machineRoot / "roots" / "stage0"
    val res =
      TenantCommand.TenantAdd.run(ctx(args = Map("root" -> root.toString), positional = List("work"))).unsafeRunSync()
    assert(res.isInstanceOf[CliResult.Text], s"expected text, got: $res")
    val entry = nebflow.core.tenant.TenantRegistry.find(machineRoot, "work").getOrElse(sys.error("entry must exist"))
    assertEquals(entry.root, root.toString, "裁定 11：任意绝对路径原样登记")
    assertEquals(entry.port, 6141)
    assertEquals(entry.host, "127.0.0.1")
    val cfg = io.circe.parser.parse(os.read(root / "stand.json")).toOption.get
    assertEquals(cfg.hcursor.get[Int]("port").toOption, Some(6141), "端口写入租户 stand.json")
    assertEquals(cfg.hcursor.get[String]("host").toOption, Some("127.0.0.1"))

  test("add without --root: account-tier tenant — 0700 dir + profile seed + dir name recorded"):
    val res = TenantCommand.TenantAdd.run(ctx(positional = List("second"))).unsafeRunSync()
    assert(res.isInstanceOf[CliResult.Text], s"expected text, got: $res")
    val entry = nebflow.core.tenant.TenantRegistry.find(machineRoot, "second").getOrElse(sys.error("entry must exist"))
    val root = machineRoot / "accounts" / "second"
    assertEquals(entry.root, root.toString)
    assertEquals(entry.dir, "second")
    assertEquals(AccountRoot.readProfile(root).map(_.accountSub), Some("second"), "profile seed carries the sub")
    // 幂等：再次 add 拒绝（查重），绝不覆盖已有档案
    assert(TenantCommand.TenantAdd.run(ctx(positional = List("second"))).unsafeRunSync().isInstanceOf[CliResult.Error])

  test("add refuses to register the machine root or the current effective root"):
    assert(
      TenantCommand.TenantAdd
        .run(ctx(args = Map("root" -> machineRoot.toString), positional = List("host")))
        .unsafeRunSync()
        .isInstanceOf[CliResult.Error],
      "the host root is not a tenant"
    )
    assert(
      TenantCommand.TenantAdd
        .run(ctx(args = Map("root" -> PathUtil.dataRoot.toString), positional = List("active")))
        .unsafeRunSync()
        .isInstanceOf[CliResult.Error],
      "the active tenant keeps 6138 and is never registered"
    )

  test("list renders rows; --json emits the machine shape; remove takes the row back"):
    val root = machineRoot / "roots" / "listed"
    TenantCommand.TenantAdd.run(ctx(args = Map("root" -> root.toString), positional = List("listed"))).unsafeRunSync()
    val listed = TenantCommand.TenantList.run(ctx()).unsafeRunSync()
    assert(
      listed.isInstanceOf[CliResult.Text] && listed.asInstanceOf[CliResult.Text].lines.exists(_.contains("listed"))
    )
    val asJson = TenantCommand.TenantList.run(ctx(args = Map("json" -> "true"))).unsafeRunSync()
    assert(asJson.isInstanceOf[CliResult.Json], s"expected json, got: $asJson")
    val removed = TenantCommand.TenantRemove.run(ctx(positional = List("listed"))).unsafeRunSync()
    assert(removed.isInstanceOf[CliResult.Text])
    assertEquals(nebflow.core.tenant.TenantRegistry.find(machineRoot, "listed"), None, "port reclaimed with the row")

  test("set-host switches both registry and stand.json"):
    val root = machineRoot / "roots" / "hosted"
    TenantCommand.TenantAdd.run(ctx(args = Map("root" -> root.toString), positional = List("hosted"))).unsafeRunSync()
    val res =
      TenantCommand.TenantSetHost.run(ctx(positional = List("hosted", "0.0.0.0"))).unsafeRunSync()
    assert(res.isInstanceOf[CliResult.Text], s"expected text, got: $res")
    assertEquals(
      nebflow.core.tenant.TenantRegistry.find(machineRoot, "hosted").map(_.host),
      Some("0.0.0.0")
    )
    assertEquals(
      io.circe.parser.parse(os.read(root / "stand.json")).toOption.get.hcursor.get[String]("host").toOption,
      Some("0.0.0.0")
    )

  test("start/stop refuse unknown names; stop reports a missing ledger instead of signaling"):
    assert(
      TenantCommand.TenantStart.run(ctx(positional = List("ghost"))).unsafeRunSync().isInstanceOf[CliResult.Error]
    )
    assert(
      TenantCommand.TenantStop.run(ctx(positional = List("ghost"))).unsafeRunSync().isInstanceOf[CliResult.Error]
    )
    val root = machineRoot / "roots" / "idle"
    os.makeDir.all(root)
    TenantCommand.TenantAdd.run(ctx(args = Map("root" -> root.toString), positional = List("idle"))).unsafeRunSync()
    val stopped = TenantCommand.TenantStop.run(ctx(positional = List("idle"))).unsafeRunSync()
    assert(
      stopped.isInstanceOf[CliResult.Error] &&
        stopped.asInstanceOf[CliResult.Error].message.contains("no .pid ledger"),
      s"fail-closed, zero signal: $stopped"
    )

  test("childEnv names the host-registry hint with the brand prefix (stage-0 roots read it via hostMachineRoot)"):
    val env = TenantCommand.TenantStart.childEnv(machineRoot)
    assertEquals(
      env.values.toList,
      List(machineRoot.toString),
      "the hint value is the host machine root"
    )
    assert(env.keys.forall(_.endsWith("_TENANT_HOST_ROOT")), s"brand-prefixed hint key, got: ${env.keys}")

end TenantCommandSpec
