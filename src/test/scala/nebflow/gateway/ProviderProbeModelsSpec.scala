package nebflow.gateway

import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite

class ProviderProbeModelsSpec extends FunSuite:

  private def extract(raw: String): List[Json] =
    val json = parse(raw).fold(e => fail(s"invalid fixture JSON: ${e.message}"), identity)
    ProviderProbe.extractModels(json)

  private def idOf(model: Json): Option[String] =
    model.hcursor.downField("id").as[String].toOption

  private def longOf(model: Json, field: String): Option[Long] =
    model.hcursor.downField(field).as[Long].toOption

  private def visionOf(model: Json): Option[Boolean] =
    model.hcursor.downField("vision").as[Boolean].toOption

  private def keysOf(model: Json): Set[String] =
    model.asObject.map(_.keys.toSet).getOrElse(Set.empty)

  test("OpenRouter shape: context_length + architecture.input_modalities + top_provider.max_completion_tokens") {
    val models = extract(
      """{"data":[
        {"id":"anthropic/claude-sonnet-4.5",
         "context_length":200000,
         "architecture":{"input_modalities":["text","image"]},
         "top_provider":{"max_completion_tokens":64000}}
      ]}"""
    )
    assertEquals(models.map(idOf), List(Some("anthropic/claude-sonnet-4.5")))
    val m = models.head
    assertEquals(longOf(m, "contextLength"), Some(200000L))
    assertEquals(longOf(m, "maxOutputTokens"), Some(64000L))
    assertEquals(visionOf(m), Some(true))
  }

  test("Gemini shape: models[] top-level, models/ prefix stripped from name, input/outputTokenLimit") {
    val models = extract(
      """{"models":[
        {"name":"models/gemini-2.5-pro","inputTokenLimit":1048576,"outputTokenLimit":65536},
        {"name":"models/gemini-2.5-flash","inputTokenLimit":1000000,"outputTokenLimit":8192}
      ]}"""
    )
    assertEquals(models.map(idOf), List(Some("gemini-2.5-pro"), Some("gemini-2.5-flash")))
    val m = models.head
    assertEquals(longOf(m, "contextLength"), Some(1048576L))
    assertEquals(longOf(m, "maxOutputTokens"), Some(65536L))
    assert(!keysOf(m).contains("vision"), "Gemini replies carry no vision data; the key must be omitted")
  }

  test("NewAPI/one-api shape: data[] with context_window / context_size and output token keys") {
    val models = extract(
      """{"object":"list","data":[
        {"id":"gpt-4o","context_window":128000,"max_output_tokens":16384},
        {"id":"deepseek-v3","context_size":65536,"max_completion_tokens":8192}
      ]}"""
    )
    val a = models.head
    assertEquals(idOf(a), Some("gpt-4o"))
    assertEquals(longOf(a, "contextLength"), Some(128000L))
    assertEquals(longOf(a, "maxOutputTokens"), Some(16384L))
    assert(!keysOf(a).contains("vision"))
    val b = models(1)
    assertEquals(idOf(b), Some("deepseek-v3"))
    assertEquals(longOf(b, "contextLength"), Some(65536L))
    assertEquals(longOf(b, "maxOutputTokens"), Some(8192L))
  }

  test("OpenAI and Anthropic plain lists: id-only entries carry no optional keys") {
    val openai = extract(
      """{"object":"list","data":[{"id":"gpt-4o","object":"model","created":1715367049,"owned_by":"system"}]}"""
    )
    assertEquals(openai.length, 1)
    assertEquals(idOf(openai.head), Some("gpt-4o"))
    assertEquals(keysOf(openai.head), Set("id"))
    val anthropic = extract(
      """{"data":[{"type":"model","id":"claude-sonnet-4-5","display_name":"Claude Sonnet 4.5","created_at":"2025-09-29T00:00:00Z"}]}"""
    )
    assertEquals(anthropic.length, 1)
    assertEquals(idOf(anthropic.head), Some("claude-sonnet-4-5"))
    assertEquals(keysOf(anthropic.head), Set("id"))
  }

  test(
    "contextLength priority: context_length > context_window > context_size > top_provider.context_length > inputTokenLimit"
  ) {
    def ctx(entry: String): Option[Long] =
      extract(s"""{"data":[$entry]}""").headOption.flatMap(longOf(_, "contextLength"))
    assertEquals(
      ctx(
        """{"id":"m","context_length":1,"context_window":2,"context_size":3,"top_provider":{"context_length":4},"inputTokenLimit":5}"""
      ),
      Some(1L)
    )
    assertEquals(
      ctx("""{"id":"m","context_window":2,"context_size":3,"top_provider":{"context_length":4},"inputTokenLimit":5}"""),
      Some(2L)
    )
    assertEquals(
      ctx("""{"id":"m","context_size":3,"top_provider":{"context_length":4},"inputTokenLimit":5}"""),
      Some(3L)
    )
    assertEquals(ctx("""{"id":"m","top_provider":{"context_length":4},"inputTokenLimit":5}"""), Some(4L))
    assertEquals(ctx("""{"id":"m","inputTokenLimit":5}"""), Some(5L))
    assertEquals(ctx("""{"id":"m"}"""), None)
  }

  test(
    "maxOutputTokens priority: max_output_tokens > max_completion_tokens > top_provider.max_completion_tokens > outputTokenLimit"
  ) {
    def out(entry: String): Option[Long] =
      extract(s"""{"data":[$entry]}""").headOption.flatMap(longOf(_, "maxOutputTokens"))
    assertEquals(
      out(
        """{"id":"m","max_output_tokens":1,"max_completion_tokens":2,"top_provider":{"max_completion_tokens":3},"outputTokenLimit":4}"""
      ),
      Some(1L)
    )
    assertEquals(
      out("""{"id":"m","max_completion_tokens":2,"top_provider":{"max_completion_tokens":3},"outputTokenLimit":4}"""),
      Some(2L)
    )
    assertEquals(out("""{"id":"m","top_provider":{"max_completion_tokens":3},"outputTokenLimit":4}"""), Some(3L))
    assertEquals(out("""{"id":"m","outputTokenLimit":4}"""), Some(4L))
    assertEquals(out("""{"id":"m"}"""), None)
  }

  test("duplicate ids collapse first occurrence wins") {
    val models = extract(
      """{"data":[
        {"id":"dup","context_length":100,"max_output_tokens":10},
        {"id":"dup","context_length":200,"max_output_tokens":20},
        {"id":"other","context_length":300}
      ]}"""
    )
    assertEquals(models.map(idOf), List(Some("dup"), Some("other")))
    assertEquals(longOf(models.head, "contextLength"), Some(100L))
    assertEquals(longOf(models.head, "maxOutputTokens"), Some(10L))
    assertEquals(longOf(models(1), "contextLength"), Some(300L))
  }

  test("vision is emitted only as true and never as false") {
    def flag(entry: String): Option[Boolean] =
      extract(s"""{"data":[$entry]}""").headOption.flatMap(visionOf)
    assertEquals(flag("""{"id":"m","architecture":{"input_modalities":["text","image"]}}"""), Some(true))
    assertEquals(flag("""{"id":"m","input_modalities":["image"]}"""), Some(true))
    assertEquals(flag("""{"id":"m","modalities":{"input":["text","image"]}}"""), Some(true))
    assertEquals(flag("""{"id":"m","architecture":{"modality":"text+image->text"}}"""), Some(true))
    assertEquals(flag("""{"id":"m","architecture":{"input_modalities":["text"]}}"""), None)
    assertEquals(flag("""{"id":"m"}"""), None)
    val noVision = extract("""{"data":[{"id":"m","input_modalities":["text"]}]}""")
    assert(!keysOf(noVision.head).contains("vision"), "must omit the key, never write vision: false")
    assert(!noVision.head.noSpaces.contains("false"))
  }

  test("malformed entries and field values are ignored without dropping valid ids") {
    val models = extract(
      """{"data":[
        null,
        "not-an-object",
        {"id":123},
        {"id":"   ","name":"models/   "},
        {"id":" kept ","context_length":"huge","context_window":8192,
         "max_output_tokens":"bad","max_completion_tokens":4096,
         "architecture":{"input_modalities":"image"}},
        {"name":"models/gemini-x","inputTokenLimit":"bad","outputTokenLimit":null}
      ]}"""
    )
    assertEquals(models.map(idOf), List(Some("kept"), Some("gemini-x")))
    val kept = models.head
    assertEquals(longOf(kept, "contextLength"), Some(8192L))
    assertEquals(longOf(kept, "maxOutputTokens"), Some(4096L))
    assertEquals(visionOf(kept), Some(true))
    assertEquals(keysOf(models(1)), Set("id"))
  }

  test("a non-array data field falls back to models[], and an empty reply yields no entries") {
    val fallback = extract("""{"data":"bogus","models":[{"name":"models/gemini-y","inputTokenLimit":2048}]}""")
    assertEquals(fallback.map(idOf), List(Some("gemini-y")))
    assertEquals(longOf(fallback.head, "contextLength"), Some(2048L))
    assertEquals(extract("""{"object":"list"}"""), Nil)
  }

end ProviderProbeModelsSpec
