package nebflow.gateway.nf

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.parser.parse
import munit.CatsEffectSuite
import nebflow.gateway.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization
import org.http4s.{AuthScheme, Credentials, Method, Request, Response, Status, Uri}
import org.slf4j.LoggerFactory

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

import scala.jdk.CollectionConverters.*

/**
 * #5235 L（后端日志）：可观测三行的单元验收（真路由 + logback ListAppender 捕获
 * 生产同名 logger `stand.nf-file`，与 NfFileDenyLogSpec 同法）。
 *
 *   ① nf-ticket 拒绝非空 ⇒ 恰好一行 WARN：sessionId / 请求 paths 数 / tickets 数 /
 *      每条 rejected 的 path + reason；凭据类路径脱敏为 `<redacted>`。拒绝为空 ⇒
 *      不写该 WARN（负控）。
 *   ② nf-file 缺票 401 ⇒ 恰好一行 INFO：path 原文 / device / remote；凭据类路径
 *      脱敏；响应仍是 401 `Missing 'ticket' parameter`（行为不变）。
 *   ③ 有票但 cid=null（空文件）⇒ 一行 INFO `nf-ticket ticket-without-cid:`，与
 *      「被拒」WARN 分开。
 */
class NfTicketMintLogSpec extends CatsEffectSuite:

  private val gatewayToken = "test-gateway-token"
  private val TokenRef = cats.effect.Ref.unsafe[IO, String](gatewayToken)
  private val Sessions = GatewaySessionStore.unsafeCreate()
  private val store = NfTicketStore.unsafeCreate(1800)

  private final class Env(val root: Path, val dataRoot: Path, val workspaceRoot: Path):
    Files.createDirectories(dataRoot.resolve("projects/demo/reports"))
    Files.write(dataRoot.resolve("projects/demo/reports/plot.svg"), "<svg/>".getBytes(StandardCharsets.UTF_8))
    Files.write(dataRoot.resolve("empty.bin"), Array.emptyByteArray)
    Files.write(dataRoot.resolve("auth.json"), "\"token\"".getBytes(StandardCharsets.UTF_8))

    val policy: NfFilePolicy.NfPathPolicy =
      NfFilePolicy.NfPathPolicy(dataRoot, workspaceRoot, Set.empty)

    def goodPath: Path = dataRoot.resolve("projects/demo/reports/plot.svg")
    def credPath: Path = dataRoot.resolve("auth.json")
    def emptyPath: Path = dataRoot.resolve("empty.bin")

    /** Mint via the real POST /api/nf-ticket route (Bearer rail + loopback remote). */
    def issue(body: Json): Response[IO] =
      val req = SpecRequests
        .withRemote(
          Request[IO](Method.POST, Uri.unsafeFromString("/api/nf-ticket"))
            .putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, gatewayToken))),
          Some(SpecRequests.LoopbackV4)
        )
        .withEntity(body)
      NfFileRoutes.nfTicketRoutes(TokenRef, store, policy, Sessions)(req).value.unsafeRunSync().get

    /** Read via the real GET /api/nf-file route WITHOUT a ticket. */
    def readNoTicket(query: String): Response[IO] =
      val req = SpecRequests.withRemote(
        Request[IO](Method.GET, Uri.unsafeFromString(s"/api/nf-file?$query")),
        Some(SpecRequests.LoopbackV4)
      )
      NfFileRoutes.nfFileRoutes(store, policy)(req).value.unsafeRunSync().get

  private def capturedLogs[A](body: => A): (A, List[(String, String)]) =
    val lg = LoggerFactory.getLogger("stand.nf-file").asInstanceOf[LogbackLogger]
    val app = new ListAppender[ILoggingEvent]()
    app.start()
    lg.addAppender(app)
    try
      val out = body
      (out, app.list.asScala.toList.map(e => e.getLevel.toString -> e.getFormattedMessage))
    finally lg.detachAppender(app)

  private def withEnv[A](body: Env => A): A =
    val root = Files.createTempDirectory("nebflow-nfticket-log").toRealPath()
    val dataRoot = Files.createDirectories(root.resolve("dataroot"))
    val ws = Files.createDirectories(root.resolve("ws"))
    try body(Env(root, dataRoot, ws))
    finally
      Files
        .walk(root)
        .sorted(java.util.Comparator.reverseOrder())
        .iterator()
        .asScala
        .foreach(p => Files.deleteIfExists(p))

  private def bodyText(resp: Response[IO]): String = resp.bodyText.compile.string.unsafeRunSync()

  private def urlEncode(p: Path): String = java.net.URLEncoder.encode(p.toString, "UTF-8")

  test("① nf-ticket rejected 非空 ⇒ 一行 WARN：sessionId / paths 数 / tickets 数 / 每条 rejected 的 path+reason") {
    withEnv { env =>
      val good = env.goodPath
      val cred = env.credPath
      val missing = env.dataRoot.resolve("nope.svg")
      val body = Json.obj(
        "sessionId" -> Json.fromString("sess-log-1"),
        "paths" -> Json.arr(
          Json.fromString(good.toString),
          Json.fromString(cred.toString),
          Json.fromString(missing.toString)
        )
      )
      val ((resp, text), logs) = capturedLogs {
        val r = env.issue(body)
        (r, bodyText(r))
      }
      assertEquals(resp.status, Status.Ok)
      val json = parse(text).toOption.getOrElse(Json.Null)
      val tickets = json.hcursor.downField("tickets").keys.getOrElse(Nil).toList
      assert(tickets.contains(good.toString), s"good path must be signed: $text")
      assert(!tickets.contains(cred.toString), s"credential path must not be signed: $text")
      val warns = logs.filter((lvl, msg) => lvl == "WARN" && msg.contains("nf-ticket rejected:"))
      assertEquals(warns.size, 1, s"rejected 非空恰好 1 行 WARN，实得 $warns")
      val line = warns.head._2
      assert(line.contains("sessionId=sess-log-1"), line)
      assert(line.contains("paths=3"), line)
      assert(line.contains("tickets=1"), line)
      assert(line.contains("rejected=2"), line)
      assert(line.contains("path=<redacted> reason=credential-path"), line)
      assert(line.contains(s"path=$missing reason=not-found"), line)
      assert(!line.contains(cred.toString), s"凭据类路径不得落原文: $line")
    }
  }

  test("① 负控：rejected 为空时不写 nf-ticket rejected WARN") {
    withEnv { env =>
      val good = env.goodPath
      val body = Json.obj(
        "sessionId" -> Json.fromString("sess-log-clean"),
        "paths" -> Json.arr(Json.fromString(good.toString))
      )
      val (resp, logs) = capturedLogs { env.issue(body) }
      assertEquals(resp.status, Status.Ok)
      val warns = logs.filter((lvl, msg) => lvl == "WARN" && msg.contains("nf-ticket rejected:"))
      assert(warns.isEmpty, s"rejected 为空不得写 WARN，实得 $warns")
    }
  }

  test("② nf-file 缺票 401 ⇒ 一行 INFO：path 原文 / device / remote；凭据类路径脱敏；响应不变") {
    withEnv { env =>
      val good = env.goodPath
      val (resp, logs) = capturedLogs { env.readNoTicket(s"path=${urlEncode(good)}&device=dev-laptop-1") }
      assertEquals(resp.status, Status.Unauthorized, "缺票仍是 401（行为不变）")
      assertEquals(bodyText(resp), "Missing 'ticket' parameter")
      val infos = logs.filter((lvl, msg) => lvl == "INFO" && msg.contains("nf-file unauthorized: missing ticket"))
      assertEquals(infos.size, 1, s"缺票 401 恰好 1 行 INFO，实得 $infos")
      val line = infos.head._2
      assert(line.contains(s"path=$good"), line)
      assert(line.contains("device=dev-laptop-1"), line)
      assert(line.contains("remote="), line)
      assert(line.contains("127.0.0.1"), line)

      // 凭据类路径：401 INFO 里也不落原文。
      val cred = env.credPath
      val (respCred, logsCred) = capturedLogs { env.readNoTicket(s"path=${urlEncode(cred)}") }
      assertEquals(respCred.status, Status.Unauthorized)
      val lineCred = logsCred
        .filter((lvl, msg) => lvl == "INFO" && msg.contains("nf-file unauthorized: missing ticket"))
        .map(_._2)
        .mkString("\n")
      assert(lineCred.contains("path=<redacted>"), lineCred)
      assert(!lineCred.contains(cred.toString), s"凭据类路径不得落原文: $lineCred")
      assert(lineCred.contains("device=-"), lineCred)
    }
  }

  test("③ 有票但 cid=null（空文件）⇒ 一行 INFO ticket-without-cid，与 rejected WARN 分开") {
    withEnv { env =>
      val empty = env.emptyPath
      val body = Json.obj(
        "sessionId" -> Json.fromString("sess-log-cid"),
        "paths" -> Json.arr(Json.fromString(empty.toString))
      )
      val ((resp, text), logs) = capturedLogs {
        val r = env.issue(body)
        (r, bodyText(r))
      }
      assertEquals(resp.status, Status.Ok)
      val json = parse(text).toOption.getOrElse(Json.Null)
      val cidFocus = json.hcursor.downField("tickets").downField(empty.toString).focus
      assert(cidFocus.exists(j => j.hcursor.downField("cid").focus.exists(_.isNull)), s"空文件 cid 应为 null: $text")
      val rejected = json.hcursor.downField("rejected").as[Vector[Json]].getOrElse(Vector.empty)
      assertEquals(rejected.size, 0, s"未被拒: $text")
      val noCid = logs.filter((lvl, msg) => lvl == "INFO" && msg.contains("nf-ticket ticket-without-cid:"))
      assertEquals(noCid.size, 1, s"有票无 cid 恰好 1 行 INFO，实得 $noCid")
      val line = noCid.head._2
      assert(line.contains("sessionId=sess-log-cid"), line)
      assert(line.contains("count=1"), line)
      assert(line.contains(s"paths=$empty"), line)
      val warns = logs.filter((lvl, msg) => lvl == "WARN" && msg.contains("nf-ticket rejected:"))
      assert(warns.isEmpty, s"有票无 cid 不是被拒，不得写 rejected WARN: $warns")
    }
  }
end NfTicketMintLogSpec
