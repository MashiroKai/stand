package nebflow.core.migration

import io.circe.Json
import munit.FunSuite

/**
 * `<report>` 块一次性迁移 spec（retire-report-block PR B, B5 / design §7）。
 *
 * 判据（tasks.md B5 逐条）：
 *   - 两个源都被摘标记：引擎转录库 `sessions/<sid>.json`（assistant 纯文本 content /
 *     blocks 里 type=text）与 UI 历史 `sessions/<sid>.ui.json`（type=ai 行的 text）；
 *   - 围栏 / 引用行 / 行内代码里的字面标记是正文，原样保留；
 *   - 二跑 = 零写盘（marker ⇒ AlreadyMigrated，文件逐字节不变）；
 *   - 每个被碰的文件都有备份（`.migrations/report-block-retired/backup/`）；
 *   - 标记文件写盘且带 version；
 *   - 不可碰的面：`tool_use` 输入、user 行、`.meta.json`、`_index.json`。
 */
class ReportBlockMigrationSpec extends FunSuite:

  private def withRoot[A](body: os.Path => A): A =
    val root = os.temp.dir(prefix = "nb-report-migration-")
    try body(root)
    finally os.remove.all(root)

  private def writeSessions(root: os.Path, name: String, json: Json): os.Path =
    val dir = root / "sessions"
    os.makeDir.all(dir)
    val f = dir / name
    os.write.over(f, json.noSpaces)
    f

  private def readJson(p: os.Path): Json =
    io.circe.parser.parse(os.read(p)).getOrElse(fail(s"unparseable json: $p"))

  private def field(j: Json, key: String): Json =
    j.hcursor.downField(key).focus.getOrElse(fail(s"missing field $key in $j"))

  private def str(j: Json, key: String): String =
    field(j, key).asString.getOrElse(fail(s"not a string: $key in $j"))

  private def arr(j: Json): List[Json] =
    j.asArray.map(_.toList).getOrElse(fail(s"not an array: $j"))

  private def assistantString(text: String): Json =
    Json.obj("role" -> Json.fromString("assistant"), "content" -> Json.fromString(text))

  private def assistantBlocks(blocks: Json): Json =
    Json.obj(
      "role" -> Json.fromString("assistant"),
      "content" -> blocks,
      "blocks" -> Json.fromBoolean(true)
    )

  private def userRow(text: String): Json =
    Json.obj("role" -> Json.fromString("user"), "content" -> Json.fromString(text))

  test("strips markers from both sources, backs up every touched file, writes the marker") {
    withRoot { root =>
      val transcript = writeSessions(
        root,
        "s1.json",
        Json.arr(
          userRow("用户原文 <report>不该动</report>"),
          assistantString("叙述 <report>交付一</report> 尾巴"),
          assistantBlocks(
            Json.arr(
              Json.obj(
                "type" -> Json.fromString("thinking"),
                "thinking" -> Json.fromString("think <report>x</report>")
              ),
              Json.obj("type" -> Json.fromString("text"), "text" -> Json.fromString("块内 <report>交付二</report>")),
              Json.obj(
                "type" -> Json.fromString("tool_use"),
                "id" -> Json.fromString("t1"),
                "name" -> Json.fromString("Delegate"),
                "input" -> Json.obj("task" -> Json.fromString("brief <report>任务书</report>"))
              )
            )
          )
        )
      )
      val ui = writeSessions(
        root,
        "s1.ui.json",
        Json.arr(
          Json.obj("type" -> Json.fromString("ai"), "text" -> Json.fromString("界面 <report>块内</report> 外")),
          Json.obj("type" -> Json.fromString("user"), "text" -> Json.fromString("界面用户 <report>不动</report>"))
        )
      )
      val meta = writeSessions(root, "s1.meta.json", Json.obj("id" -> Json.fromString("s1")))

      val outcome = ReportBlockMigration.run(root)
      assertEquals(outcome, ReportBlockMigration.Outcome.Done(filesTouched = 2, hits = 6))

      // 转录：assistant 的纯文本与 text 块都摘干净；tool_use 输入 / thinking / user 行不动。
      val rows = arr(readJson(transcript))
      assertEquals(str(rows(0), "content"), "用户原文 <report>不该动</report>")
      assertEquals(str(rows(1), "content"), "叙述 交付一 尾巴")
      val blocks = arr(field(rows(2), "content"))
      assertEquals(str(blocks(0), "thinking"), "think <report>x</report>")
      assertEquals(str(blocks(1), "text"), "块内 交付二")
      assertEquals(str(field(blocks(2), "input"), "task"), "brief <report>任务书</report>")

      // UI：ai 行的标记录摘除，user 行不动。
      val urows = arr(readJson(ui))
      assertEquals(str(urows(0), "text"), "界面 块内 外")
      assertEquals(str(urows(1), "text"), "界面用户 <report>不动</report>")

      // 未触碰的 sidecar 原样。
      assertEquals(str(readJson(meta), "id"), "s1")

      // 备份：每个被碰的文件都在 backup/ 下，内容是原件。
      val backup = root / ".migrations" / "report-block-retired" / "backup"
      assert(os.exists(backup / "s1.json"), s"transcript backup exists: ${os.list(backup)}")
      assert(os.exists(backup / "s1.ui.json"), s"ui backup exists: ${os.list(backup)}")
      assert(os.read(backup / "s1.json").contains("<report>交付一</report>"), "backup keeps the original bytes")
      assert(!os.exists(backup / "s1.meta.json"), "untouched files are not backed up")

      // 标记文件：写盘且带 version。
      val marker = root / ".migrations" / "report-block-retired.json"
      assert(os.exists(marker), "marker written")
      val mj = readJson(marker)
      assertEquals(mj.hcursor.downField("version").as[Int].toOption, Some(ReportBlockMigration.Version))
      assertEquals(mj.hcursor.downField("files").as[Int].toOption, Some(2))
    }
  }

  test("fenced / blockquote / inline-code markers stay (content); real markers are stripped") {
    withRoot { root =>
      val text =
        "看这段：\n```html\n<report>围栏内</report>\n```\n> <report>引用行</report>\n`<report>行内码</report>`\n真<report>块内</report>尾"
      val transcript = writeSessions(root, "s2.json", Json.arr(assistantString(text)))

      val outcome = ReportBlockMigration.run(root)
      assertEquals(outcome, ReportBlockMigration.Outcome.Done(filesTouched = 1, hits = 2))

      val got = arr(readJson(transcript))
      val out = str(got(0), "content")
      assert(out.contains("```html\n<report>围栏内</report>\n```"), s"fence kept verbatim: $out")
      assert(out.contains("> <report>引用行</report>"), s"blockquote kept verbatim: $out")
      assert(out.contains("`<report>行内码</report>`"), s"inline code kept verbatim: $out")
      assert(!out.contains("真<report>"), s"real marker removed: $out")
      assertEquals(out, text.replace("<report>块内</report>", "块内"))
    }
  }

  test("second run is a no-op: AlreadyMigrated, zero rewrites, bytes identical") {
    withRoot { root =>
      val transcript = writeSessions(root, "s3.json", Json.arr(assistantString("a <report>b</report> c")))
      assertEquals(ReportBlockMigration.run(root), ReportBlockMigration.Outcome.Done(filesTouched = 1, hits = 2))
      val afterFirst = os.read.bytes(transcript).toList
      val backupFile = root / ".migrations" / "report-block-retired" / "backup" / "s3.json"
      val backupFirst = os.read.bytes(backupFile).toList

      val second = ReportBlockMigration.run(root)
      assertEquals(second, ReportBlockMigration.Outcome.AlreadyMigrated)
      assertEquals(os.read.bytes(transcript).toList, afterFirst, "second run must not rewrite the transcript")
      assertEquals(os.read.bytes(backupFile).toList, backupFirst, "second run must not overwrite the backup")
    }
  }

  test("marker-free root is NothingToDo: no marker written, files untouched") {
    withRoot { root =>
      val transcript = writeSessions(root, "s4.json", Json.arr(assistantString("普通文本，没有标签")))
      val before = os.read(transcript)
      val outcome = ReportBlockMigration.run(root)
      assertEquals(outcome, ReportBlockMigration.Outcome.NothingToDo)
      assertEquals(os.read(transcript), before)
      assert(!os.exists(root / ".migrations" / "report-block-retired.json"), "no marker without work")
      // A later run still finds later data (NothingToDo is not terminal).
      assertEquals(ReportBlockMigration.run(root), ReportBlockMigration.Outcome.NothingToDo)
    }
  }

  test("a legacy half-open marker is removed too (balance is not required)") {
    assertEquals(ReportBlockMigration.stripReportTags("前 <report>未完"), ("前 未完", 1))
    assertEquals(ReportBlockMigration.stripReportTags("无标签"), ("无标签", 0))
    assertEquals(
      ReportBlockMigration.stripReportTags("外层 <report>a</report> 与 <report>b</report>"),
      ("外层 a 与 b", 4)
    )
  }
end ReportBlockMigrationSpec
