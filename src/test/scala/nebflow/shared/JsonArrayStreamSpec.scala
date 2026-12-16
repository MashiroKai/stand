package nebflow.shared

import io.circe.Json
import munit.FunSuite

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/** [[JsonArrayStream]] 回归：流式逐元素解析 + 字节预筛（2026-12-16 启动 OOM 批）。 */
class JsonArrayStreamSpec extends FunSuite:

  private def withTmpFile(content: String)(f: os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = "nb-json-stream-")
    try
      val p = dir / "data.json"
      os.write.over(p, content)
      f(p)
    finally os.remove.all(dir)

  test(
    "streams every top-level element identically to a whole-file circe parse (escapes / nesting / chunk-spanning rows)"
  ) {
    val big = "行" * 40000 + " <report>尾</report>"
    val rows = List(
      Json.obj("type" -> Json.fromString("ai"), "text" -> Json.fromString("a \"quoted\" \\ backslash\nnewline")),
      Json.obj(
        "role" -> Json.fromString("assistant"),
        "content" -> Json.arr(
          Json.obj("type" -> Json.fromString("text"), "text" -> Json.fromString(big)),
          Json.obj(
            "type" -> Json.fromString("tool_use"),
            "input" -> Json.obj("x" -> Json.arr(Json.fromInt(1), Json.fromInt(2), Json.fromInt(3)))
          )
        )
      ),
      Json.fromString("plain string with ] and , and }"),
      Json.fromInt(42),
      Json.True,
      Json.Null
    )
    withTmpFile(Json.arr(rows*).noSpaces) { p =>
      val seen = List.newBuilder[Json]
      val ok = JsonArrayStream.foreach(p)(j => seen += j)
      assert(ok, "valid array must complete")
      assertEquals(seen.result(), rows)
    }
    // 带缩进/换行的格式同样可流式解析
    withTmpFile(Json.arr(rows*).spaces2) { p =>
      val seen = List.newBuilder[Json]
      assert(JsonArrayStream.foreach(p)(j => seen += j))
      assertEquals(seen.result(), rows)
    }
  }

  test("rejects non-arrays, malformed JSON and trailing commas (returns false)") {
    val bad = List(
      "{}",
      "\"scalar\"",
      "[1,2",
      "[1,2,]",
      "[,1]",
      "[{\"a\":1} trailing]",
      "",
      "[] []"
    )
    bad.foreach { text =>
      withTmpFile(text) { p =>
        var calls = 0
        val ok = JsonArrayStream.foreach(p)(_ => calls += 1)
        assert(!ok, s"must reject: $text")
      }
    }
    withTmpFile("[]") { p =>
      var calls = 0
      assert(JsonArrayStream.foreach(p)(_ => calls += 1))
      assertEquals(calls, 0)
    }
  }

  test("propagates callback exceptions instead of folding them into malformed") {
    withTmpFile("[1,2,3]") { p =>
      intercept[IllegalStateException] {
        JsonArrayStream.foreach(p)(_ => throw new IllegalStateException("boom"))
      }
    }
  }

  test("containsBytes finds needles across the 64KB chunk boundary and misses absent ones") {
    val dir = os.temp.dir(prefix = "nb-json-scan-")
    try
      val p = dir / "scan.bin"
      val prefix = "a" * (64 * 1024 - 3)
      Files.write(p.toNIO, (prefix + "xxreportyy").getBytes(StandardCharsets.UTF_8))
      assert(JsonArrayStream.containsBytes(p, "report".getBytes(StandardCharsets.US_ASCII)))
      assert(!JsonArrayStream.containsBytes(p, "nope".getBytes(StandardCharsets.US_ASCII)))
      val q = dir / "none.bin"
      Files.write(q.toNIO, ("z" * (70 * 1024)).getBytes(StandardCharsets.UTF_8))
      assert(!JsonArrayStream.containsBytes(q, "report".getBytes(StandardCharsets.US_ASCII)))
    finally os.remove.all(dir)
  }

end JsonArrayStreamSpec
