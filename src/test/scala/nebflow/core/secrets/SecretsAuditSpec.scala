package nebflow.core.secrets

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.parser.parse
import munit.FunSuite
import nebflow.shared.PathUtil

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * 密钥删除/物化审计（台账 #5492）— 每次真实删除/同步物化都逐条留痕的验收网。
 *
 * 全部用例跑在一次性数据根上；值为假值（`test-secret-value-N`），断言同时钉住
 * 「审计记录零值」红线（文件与引擎日志都只含 名字/action/source/detail）。
 * Pins:
 *   - SecretsStore.delete 成功 ⇒ 一行 delete 审计（source 透传：panel/perception/api）；
 *   - 引用拒删 / 404 不产生审计行（只有真实删除留痕）；
 *   - 审计写失败不阻断删除（注入非法日志目录 → 删除仍 Right，审计只吞）。
 */
class SecretsAuditSpec extends FunSuite:

  private def newRoot(): os.Path =
    val root = os.temp.dir(prefix = "secrets-audit-spec")
    PathUtil.setDataRoot(root)
    root

  private def auditLines(root: os.Path): List[Map[String, String]] =
    val f = root / "logs" / SecretsAudit.FileName
    if !os.isFile(f) then Nil
    else
      os.read.lines(f).filter(_.trim.nonEmpty).toList.map { line =>
        parse(line) match
          case Right(j) =>
            Map(
              "ts" -> j.hcursor.downField("ts").as[String].getOrElse(""),
              "action" -> j.hcursor.downField("action").as[String].getOrElse(""),
              "name" -> j.hcursor.downField("name").as[String].getOrElse(""),
              "source" -> j.hcursor.downField("source").as[String].getOrElse(""),
              "detail" -> j.hcursor.downField("detail").as[String].getOrElse("")
            )
          case Left(_) => fail(s"audit line is not JSON: $line")
      }

  test("store delete leaves one audit row with the given source and no value"):
    val root = newRoot()
    val store = new SecretsStore(root / "secrets", dataRoot = root)
    store.create("mail-auth-code", "test-secret-value-1").unsafeRunSync()
    assertEquals(auditLines(root).count(_("action") == "write"), 0, "create is not audited (scope: delete paths)")

    val res = store.delete("mail-auth-code", source = "perception").unsafeRunSync()
    assertEquals(res, Right(()))
    val rows = auditLines(root)
    assertEquals(rows.map(_("action")), List("delete"))
    assertEquals(rows.head("name"), "mail-auth-code")
    assertEquals(rows.head("source"), "perception")
    val fileText = os.read(root / "logs" / SecretsAudit.FileName)
    assert(!fileText.contains("test-secret-value"), "audit must never carry the secret value")

  test("referenced delete and unknown-secret delete leave no audit row"):
    val root = newRoot()
    val store = new SecretsStore(root / "secrets", dataRoot = root)
    store.create("panel-key", "test-secret-value-2").unsafeRunSync()
    val referenced = store.delete("panel-key", refs = List("social:feishu"), source = "panel").unsafeRunSync()
    assert(referenced.isLeft, "referenced delete must be refused")
    val unknown = store.delete("no-such-secret", source = "panel").unsafeRunSync()
    assert(unknown.isLeft, "unknown-secret delete must 404")
    assertEquals(auditLines(root), Nil, "only an ACTUAL delete leaves an audit row")

  test("audit write failure never blocks the delete"):
    val root = newRoot()
    val store = new SecretsStore(root / "secrets", dataRoot = root)
    store.create("doomed-key", "test-secret-value-3").unsafeRunSync()
    // 让审计落盘点变成「不可写」：抢占 logs 文件路径为目录。
    os.makeDir.all(root / "logs" / SecretsAudit.FileName)
    val res = store.delete("doomed-key", source = "panel").unsafeRunSync()
    assertEquals(res, Right(()), "audit failure must not flip the delete result")
    assert(!os.exists(root / "secrets" / "doomed-key"), "the secret itself is gone")

  test("append is JSONL: two appends produce two parseable lines"):
    val root = newRoot()
    SecretsAudit.append(root, "delete", "a-name", "account-sync", "trigger=sync-tombstone")
    SecretsAudit.append(root, "write", "b-name", "account-sync", "itemKey=account:b-name")
    val rows = auditLines(root)
    assertEquals(rows.map(_("action")), List("delete", "write"))
    assertEquals(rows(0)("source"), "account-sync")
    assertEquals(rows(1)("detail"), "itemKey=account:b-name")

end SecretsAuditSpec
