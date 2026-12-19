package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.secrets.SecretsHealth
import nebflow.neblink.core.*
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * boot 补配腿（台账 #5492，SecretsSyncRepair）— 端到端验收网。
 *
 * 用内存 CloudSyncTransport 桩复现「boot 时引用悬空 + 云端持有密钥值」场景
 * （真值就是拉取物化腿的既有合并语义，本件不新增任何写路径）。全部值为假值。
 * Pins:
 *   - 传输就绪 + 快照缺失 ⇒ 触发一次 syncNow，物化回缺失文件，复核后补回结果成立；
 *   - 传输一直不可用 ⇒ 有界等待后放弃（不抛错、不动文件）——交棒登录同步腿/巡检；
 *   - 快照零缺失 ⇒ 整腿空转（零 syncNow）。
 */
class SecretsSyncRepairSpec extends FunSuite:

  private val FakeRef = "secret:config-0123456789abcdef0123456789abcdef"
  private val FakeName = FakeRef.stripPrefix("secret:")
  private val FakeValue = "test-fake-repaired-value"

  /** 最小拉取桩：永远有一枚 secrets 条目可拉（payload 形状 = encodeSecretPayload 同款）。 */
  private final class OneSecretCloud extends CloudSyncTransport:

    override def syncPull(
      since: Option[String] = None,
      family: Option[String] = None,
      ifNoneMatch: Option[String] = None
    ): IO[Either[String, CloudSyncPullResult]] =
      IO.pure(
        Right(
          CloudSyncPullResult(
            notModified = false,
            etag = Some("\"v1\""),
            serverTime = System.currentTimeMillis(),
            items = List(
              CloudSyncItem(
                family = AccountCloudSyncService.FamilySecrets,
                itemKey = s"account:$FakeName",
                payload = Some(
                  Json.obj(
                    "name" -> FakeName.asJson,
                    "value" -> FakeValue.asJson,
                    "isConfigCred" -> true.asJson,
                    "scope" -> "account".asJson
                  )
                ),
                deleted = false,
                updatedAt = 1796875000000L,
                deviceId = "dev-A",
                idem = "idem-repair-1",
                revision = 1L
              )
            )
          )
        )
      )

    override def syncPush(items: List[CloudSyncPushItem]): IO[Either[String, CloudSyncPushResult]] =
      IO.pure(
        Right(CloudSyncPushResult(etag = Some("\"v2\""), serverTime = System.currentTimeMillis(), appliedCount = 0))
      )

  private def newRoot(): os.Path =
    val root = os.temp.dir(prefix = "secrets-repair-spec")
    PathUtil.setDataRoot(root)
    root

  private def writeConfigWithDanglingRef(root: os.Path): Unit =
    os.makeDir.all(root)
    os.write.over(
      PathUtil.configJsonWritePath(root),
      s"""{"llm": {"providers": {"zhipu": {"apiKey": "$FakeRef"}}}}""",
      createFolders = true
    )

  test("transport ready + missing snapshot: one syncNow materializes the missing secret and the recheck heals"):
    val root = newRoot()
    writeConfigWithDanglingRef(root)
    val svc = new AccountCloudSyncService(root, () => Some(new OneSecretCloud), () => "dev-self", () => "Self")
    val snap0 = SecretsHealth.check(root)
    assertEquals(snap0.missingRefs, List(FakeRef), "precondition: the ref is dangling")

    SecretsSyncRepair.launch(root, () => svc, waitSteps = 1, waitStep = 10.millis).unsafeRunSync()

    assert(os.isFile(root / "secrets" / FakeName), "the pull leg must materialize the missing secret file")
    val after = SecretsHealth.check(root)
    assertEquals(after.missingCount, 0, "recheck after repair must be healthy")
    // 值纪律：断言补回的文件就是拉取腿写的假值（本 spec 允许读自己铸造的假值文件）。
    assertEquals(os.read(root / "secrets" / FakeName), FakeValue)

  test("transport never ready: bounded wait then skip — no throw, file untouched"):
    val root = newRoot()
    writeConfigWithDanglingRef(root)
    val svc = new AccountCloudSyncService(root, () => None, () => "dev-self", () => "Self")
    SecretsHealth.check(root)
    SecretsSyncRepair.launch(root, () => svc, waitSteps = 2, waitStep = 10.millis).unsafeRunSync()
    assert(!os.exists(root / "secrets" / FakeName), "skip path must not fabricate the file")

  test("snapshot healthy: the leg idles without touching sync"):
    val root = newRoot()
    writeConfigWithDanglingRef(root)
    os.makeDir.all(root / "secrets")
    os.write(root / "secrets" / FakeName, FakeValue)
    var pullCount = 0
    val counting = new CloudSyncTransport:
      override def syncPull(
        since: Option[String] = None,
        family: Option[String] = None,
        ifNoneMatch: Option[String] = None
      ): IO[Either[String, CloudSyncPullResult]] =
        IO { pullCount += 1; Right(CloudSyncPullResult(notModified = true, etag = None, serverTime = 0L, items = Nil)) }
      override def syncPush(items: List[CloudSyncPushItem]): IO[Either[String, CloudSyncPushResult]] =
        IO.pure(Right(CloudSyncPushResult(etag = None, serverTime = 0L, appliedCount = 0)))
    val svc = new AccountCloudSyncService(root, () => Some(counting), () => "dev-self", () => "Self")
    val snap0 = SecretsHealth.check(root)
    assertEquals(snap0.missingCount, 0, "precondition: healthy")
    SecretsSyncRepair.launch(root, () => svc, waitSteps = 1, waitStep = 10.millis).unsafeRunSync()
    assertEquals(pullCount, 0, "healthy snapshot ⇒ the leg must not sync at all")

end SecretsSyncRepairSpec
