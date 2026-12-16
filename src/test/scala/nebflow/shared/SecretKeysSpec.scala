package nebflow.shared

import munit.FunSuite
import nebflow.core.{GateRedact, LlmLogWriter}

/**
 * 凭据键单一真源 [[SecretKeys]] 的契约钉（2026-11-04 两小件批 · 件一）。
 *
 * 两半判据：
 *  1. **覆盖**：八个键全族（含下划线 / 短横线 / 大小写变体）在真源里都是凭据位，
 *     文本腿把值换成掩码（正向：真源自证）；
 *  2. **不误伤**：一段真实形态的普通日志（键名不含敏感词根、含 `maxTokens` 这类
 *     配额键、含 sha 十六进制串、含已掩码的 `Bearer <redacted>`）过一遍文本腿必须
 *     **逐字不变**，并打印 `diff=0` 的读数（本 spec 的 println 就是证据读数，
 *     落进 sbt 日志即取证）。
 *
 * 四条腿（日志 / 隧道 / CLI / MCP 卡面）各自的覆盖断言在
 * `SecretMaskingCoverageSpec` / `DeviceTokenMaskingSpec` / `ConfigSecretKeySpec`；
 * 本 spec 只钉真源本身 + 两条同包可及腿的一致性。
 */
class SecretKeysSpec extends FunSuite:

  private val FakeDeviceToken = "9f2c4e7a1b3d5068ca29e4f7b60d1385aa7c2e9f"
  private val FakeApiKey = "sk-fake0000000000000000000000000000"

  private val AllKeys = List(
    "deviceToken",
    "accessToken",
    "refreshToken",
    "token",
    "clientSecret",
    "apiKey",
    "password",
    "authorization"
  )

  private val Variants = List(
    "deviceToken" -> "device_token",
    "deviceToken" -> "device-token",
    "deviceToken" -> "DEVICE_TOKEN",
    "deviceToken" -> "DeviceToken",
    "apiKey" -> "x-api-key",
    "clientSecret" -> "client_secret",
    "authorization" -> "Authorization"
  )

  test("canonical list: the eight credential keys are all sensitive") {
    val misses = AllKeys.filterNot(SecretKeys.isSensitive)
    assertEquals(misses, Nil, s"真源漏了这些键：$misses")
  }

  test("canonical list: underscore / hyphen / case variants normalize to the same root") {
    val misses = Variants.collect { case (a, b) if !SecretKeys.isSensitive(b) => (a, b) }
    assertEquals(misses, Nil, s"这些变体没归一：$misses")
  }

  test("quota exemption: maxTokens / budgetTokens / tokensUsed are NOT credentials") {
    val quotas = List("maxTokens", "budgetTokens", "tokensUsed", "promptTokens", "maxOutputTokens", "contextTokens")
    val hits = quotas.filter(SecretKeys.isSensitive)
    assertEquals(hits, Nil, s"这些配额键被误判成凭据：$hits")
  }

  test("text leg: a fake deviceToken is masked (the leak shape from the avatar batch)") {
    val config = s"""{"neblinkServer":{"url":"https://link.example.space","deviceToken":"$FakeDeviceToken"}}"""
    val out = SecretKeys.redactText(config)
    assert(!out.contains(FakeDeviceToken), s"deviceToken 值仍可见：$out")
    assert(out.contains("<redacted>"), s"必须留下掩码痕迹：$out")
    assert(out.contains("link.example.space"), s"非凭据字段必须逐字保留：$out")
    println(
      s"[item1] fake-deviceToken masked: raw-visible=false masked-visible=true len ${config.length} -> ${out.length}"
    )
  }

  test("text leg: fake apiKey / clientSecret / password / authorization are masked") {
    val body =
      s"""{"apiKey":"$FakeApiKey","clientSecret":"$FakeDeviceToken","password":"$FakeDeviceToken"}"""
    val out = SecretKeys.redactText(body)
    assert(!out.contains(FakeDeviceToken), s"clientSecret/password 值仍可见：$out")
    assert(!out.contains(FakeApiKey), s"apiKey 值仍可见：$out")
    val hdr = SecretKeys.redactText(s"Authorization: Bearer $FakeDeviceToken")
    assert(!hdr.contains(FakeDeviceToken), s"Authorization 头值仍可见：$hdr")
  }

  test("no over-mask: an ordinary log must be byte-for-byte unchanged (diff = 0)") {
    val ordinary =
      """2026-11-04T13:25:41.002 INFO  nebflow.neblink.relay - relay tunnel up: endpoint wss://link.example.space/api/device/relay-ws
        |2026-11-04T13:25:41.140 DEBUG nebflow.gateway.avatar - avatar sha256=3f79c1a2e5b84d6091c7fa3e2b8d64a1f09c7e5d2b3a68f4c1e0d9b7a5c3e2f1 bytes=8123
        |2026-11-04T13:25:41.500 INFO  nebflow.llm - request budget: maxTokens=4096 budgetTokens=12000 tokensUsed=317
        |2026-11-04T13:25:42.010 WARN  nebflow.neblink.credential - [credential-missing] read at attempt 3 of 5, backoff 1500ms
        |2026-11-04T13:25:42.700 INFO  nebflow.gateway - Header already sanitized upstream: Authorization: <redacted> <redacted>
        |""".stripMargin
    val out = SecretKeys.redactText(ordinary)
    val diff = ordinary.zip(out).count { case (a, b) => a != b } + (ordinary.length - out.length).abs
    assertEquals(out, ordinary, s"普通日志被误伤（diff=$diff）")
    println(s"[item1] ordinary-log diff=$diff chars=${ordinary.length}")
  }

  test("no over-mask: task-/disk-/risk-/eventtask- identifiers are byte-for-byte unchanged (#4936 sk- boundary)") {
    val samples = List(
      "task-logs-20261215",
      "disk-usage-report-20261215.txt",
      "risk-assessment-matrix-2026",
      "bug/eventtask-shell-probe-windows",
      "fix/dsh-knowledge-studio-task-journal-guard",
      "eventtask-probe-reader",
      "ask-user-question-20261215",
      "bash-tail-truncation-and-sk-redaction-20261215",
      "notes-sk-redaction-20261215",
      "dir.sk-redaction-20261215"
    )
    samples.foreach { s =>
      assertEquals(SecretKeys.redactText(s), s, s"normal identifier must be unchanged (sk- left boundary): $s")
    }
  }

  test("real sk- / sk-proj- keys are still masked after adding the left boundary") {
    val bareSk = "sk-fake0000000000000000000000000000"
    val projSk = "sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    val out1 = SecretKeys.redactText(s"error: invalid key $bareSk")
    assert(!out1.contains(bareSk), s"bare sk- key must still be masked: $out1")
    assert(out1.contains("sk-<redacted>"), s"mask marker expected: $out1")
    val out2 = SecretKeys.redactText(s"error: invalid key $projSk")
    assert(!out2.contains(projSk), s"sk-proj- key must still be masked: $out2")
    assert(out2.contains("sk-<redacted>"), s"mask marker expected: $out2")
  }

  test("token prefix coverage C: synthetic positive tokens are masked (prefix + <redacted>)") {
    val cases: List[(String, String)] = List(
      "glpat-" -> ("glpat-" + "a1B2c3D4e5F6g7H8i9J0"),
      "ghp_" -> ("ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"),
      "gho_" -> ("gho_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"),
      "ghu_" -> ("ghu_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"),
      "ghs_" -> ("ghs_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"),
      "ghr_" -> ("ghr_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"),
      "github_pat_" -> ("github_pat_" + ("A" * 20) + "_" + ("B" * 20)),
      "xoxb-" -> ("xoxb-" + "1234567890-abcdef"),
      "xoxa-" -> ("xoxa-" + "1234567890abcdef"),
      "xoxp-" -> ("xoxp-" + "1234567890abcdef"),
      "xoxr-" -> ("xoxr-" + "1234567890abcdef"),
      "xoxs-" -> ("xoxs-" + "1234567890abcdef"),
      "AKIA" -> ("AKIA" + "IOSFODNN7EXAMPLE"),
      "AIza" -> ("AIza" + "SyA1234567890abcdefghijklmnopqrstuvw"),
      "hf_" -> ("hf_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6"),
      "shpat_" -> ("shpat_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6"),
      "shpss_" -> ("shpss_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6"),
      "npm_" -> ("npm_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"),
      "sk_live_" -> ("sk_live_" + "a1B2c3D4e5F6g7H8i9J0k1L2"),
      "pk_live_" -> ("pk_live_" + "a1B2c3D4e5F6g7H8i9J0k1L2"),
      "rk_live_" -> ("rk_live_" + "a1B2c3D4e5F6g7H8i9J0k1L2"),
      "telegram" -> ("123456789:" + "AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQrr")
    )
    cases.foreach { case (label, token) =>
      val out = SecretKeys.redactText(s"header $token trailer")
      assert(!out.contains(token), s"[$label] token must be masked")
      assert(out.contains("<redacted>"), s"[$label] mask marker expected: $out")
    }
    // prefix preservation spot checks
    assert(SecretKeys.redactText("glpat-" + "a1B2c3D4e5F6g7H8i9J0") == "glpat-<redacted>")
    assert(SecretKeys.redactText("AKIAIOSFODNN7EXAMPLE") == "AKIA<redacted>")
    assert(SecretKeys.redactText("123456789:" + "AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQrr") == "123456789:<redacted>")
  }

  test("GitLab PAT (glpat-): bare token without key context is masked; 20-char floor and boundaries hold") {
    val minBody = "glpat-Ab12_cd-EF34gh56IJ78" // 20 chars after prefix: letters, digits, _ and -
    val longBody = "glpat-q1W2-e3R4_t5Y6-u7I8o9P0a1"
    for token <- List(minBody, longBody) do
      val out = SecretKeys.redactText(s"fatal: authentication failed for $token (repo 42)")
      assert(!out.contains(token), s"bare glpat token must be masked without key context: $out")
      assertEquals(out, "fatal: authentication failed for glpat-<redacted> (repo 42)")
    assertEquals(SecretKeys.redactText(minBody), "glpat-<redacted>")
    val json = s"""{"note":"$minBody"}"""
    assertEquals(SecretKeys.redactText(json), """{"note":"glpat-<redacted>"}""")
    // 19 chars after prefix is below the floor; an embedded prefix stays untouched
    val short = "glpat-A1b2C3d4E5f6G7h8I9j"
    assertEquals(SecretKeys.redactText(short), short)
    val embedded = s"x$minBody"
    assertEquals(SecretKeys.redactText(embedded), embedded)
    println(s"[glpat] minBody-masked=${SecretKeys.redactText(minBody)} longBody-masked=ok")
  }

  test("token prefix coverage C: AWS secret access key assignment / JWT / Bearer / assignment forms are masked") {
    val awsSecret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
    val awsOut = SecretKeys.redactText(s"aws_secret_access_key=$awsSecret")
    assert(!awsOut.contains(awsSecret), s"AWS secret access key assignment must be masked: $awsOut")
    assert(awsOut.contains("aws_secret_access_key=<redacted>"), s"assignment mask expected: $awsOut")
    val jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij_klmnop"
    val jwtOut = SecretKeys.redactText(s"token $jwt end")
    assert(!jwtOut.contains(jwt), s"JWT must be masked: $jwtOut")
    assert(jwtOut.contains("<redacted-jwt>"), s"JWT mask marker expected: $jwtOut")
    val bearer = "Authorization: Bearer " + "a1B2c3D4e5F6g7H8i9J0"
    val bearerOut = SecretKeys.redactText(bearer)
    assert(bearerOut == "Authorization: <redacted> <redacted>", s"Bearer mask expected: $bearerOut")
  }

  test("token prefix coverage C: near-misses / ordinary names / embedded prefixes stay byte-for-byte unchanged") {
    val negatives = List(
      "glpat-short",
      "ghp_tooShort",
      "github_pat_short",
      "xoxb-12345",
      "AKIA1234",
      "AIzaShort",
      "hf_tooShort",
      "shpat_short",
      "npm_short",
      "sk_live_short",
      "12345678:short",
      "12:345678901234567890123456789012345",
      "task-logs-20261215",
      "hf_activation_record_20261215",
      "npm_config_cache_20261215",
      "xglpat-12345678901234567890",
      "myAKIAIOSFODNN7EXAMPLE",
      "prefix_hf_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6",
      "bash-tail-truncation-and-sk-redaction-20261215",
      "x-sk-redaction-20261215"
    )
    negatives.foreach { s =>
      assertEquals(SecretKeys.redactText(s), s, s"near-miss / ordinary identifier must stay unchanged: $s")
    }
  }

  test("legs agree with the single source (text leg + MCP face predicate)") {
    for k <- AllKeys do
      assertEquals(LlmLogWriter.redactSecrets(s"""{"$k":"$FakeDeviceToken"}""").contains(FakeDeviceToken), false, k)
      assertEquals(GateRedact.isSecretKey(k), SecretKeys.isSensitive(k), s"腿与真源不一致：$k")
  }

  test("idempotent: redacting twice equals redacting once") {
    val once = SecretKeys.redactText(s"""{"deviceToken":"$FakeDeviceToken"} Authorization: Bearer $FakeDeviceToken""")
    assertEquals(SecretKeys.redactText(once), once)
  }

end SecretKeysSpec
