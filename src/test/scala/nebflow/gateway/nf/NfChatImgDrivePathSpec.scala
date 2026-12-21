package nebflow.gateway.nf

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import com.comcast.ip4s.*
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.gateway.*
import org.http4s.HttpRoutes
import org.http4s.ember.server.EmberServerBuilder
import org.http4s.server.Router

import java.net.URI
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths}

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * md-embed-image-load 批 2026-12-20（作者报「图文并茂里嵌入的图片突然会失效」，
 * PsCube Bot 会话 8 图消息末位 `fig5_channel_cost.png`）——聊天回复图路径形态
 * **逐字钉子**：
 *
 * 作者消息里嵌的是 Windows 盘符 + 正斜杠绝对路径
 * `D:/stand-data/plots/pscube/selection_closure_walkthrough_20261220/fig5_channel_cost.png`
 * （8 图整批同形）。本件在生产同形的隔离夹具上把「这条形态端到端可读」钉死：
 *   ① 铸票（真 POST /api/nf-ticket，Bearer 文件轨）：正斜杠盘符形态 ⇒ 200、
 *      有票、有 cid（服务端自算 sha256 前 32 hex）、零 rejected——诊断批在现役
 *      生产 :6138 上的实测读数同形（mint 200 + cid + describe allowed）；
 *   ② 取回（真 GET /api/nf-file?path&ticket）：同一形态 ⇒ 200 且字节 == 夹具；
 *   ③ 反斜杠形态（`…\fig5_channel_cost.png`）与 ④ 小写盘符形态 ⇒ 同一 realpath、
 *      同票可取（词法归一 + Windows 大小写不敏感，不许因拼写差而 404）；
 *   ⑤ 同目录缺失文件 ⇒ 铸票 rejected=not-found（前端「文件不存在（HTTP 404）」
 *      占位的数据源，S0g 对照路径同源）。
 *
 * 纪律：真 Ember 服务器 + 真 JDK HttpClient + 真 PNG 夹具（复用
 * [[NfPathEncodingProbeSpec.PngBytes]]，sha256 可判「送达的是哪份字节」），隔离
 * 临时目录，policy 显式注入（零全局根污染）。取回腿的 query 与生产同形
 * （前端 encodeURIComponent ⇒ `URLEncoder`）；夹具清理挂 IO 链尾
 * （`.guarantee`）——`try/finally` 在 IO **构造**拍就删夹具，mint 必 not-found。
 */
class NfChatImgDrivePathSpec extends CatsEffectSuite:

  import NfPathEncodingProbeSpec.{PngBytes, FixtureSha}

  private val gatewayToken = "chat-img-drive-path-token"
  private val TokenRef = cats.effect.Ref.unsafe[IO, String](gatewayToken)
  private val Sessions = GatewaySessionStore.unsafeCreate()
  private val store = NfTicketStore.unsafeCreate(1800)

  /** 与生产消息同形的目录树（盘符 = 夹具所在盘，深路径 + 正斜杠拼写）。 */
  private def makeFixture(): Path =
    val root = Files.createTempDirectory("chat-img-drive-path-")
    val dir = root.resolve("plots/pscube/selection_closure_walkthrough_20261220")
    Files.createDirectories(dir)
    val file = dir.resolve("fig5_channel_cost.png")
    Files.write(file, PngBytes)
    file

  /** `<root>/plots/pscube/<dir>/fig5.png` ⇒ `<root>`（四层父目录）。 */
  private def rootOf(file: Path): Path = file.getParent.getParent.getParent.getParent

  private def server(policy: NfFilePolicy.NfPathPolicy): IO[(Int, IO[Unit])] =
    val app = Router(
      "/" -> (NfFileRoutes.nfFileRoutes(store, policy) <+>
        NfFileRoutes.nfTicketRoutes(TokenRef, store, policy, Sessions))
    ).orNotFound
    EmberServerBuilder
      .default[IO]
      .withHost(ipv4"127.0.0.1")
      .withPort(port"0")
      .withHttpApp(app)
      .withShutdownTimeout(2.seconds)
      .build
      .allocated
      .map { case (s, shutdown) => (s.address.getPort, shutdown) }

  private val client = HttpClient.newHttpClient()

  /** 真铸票（Bearer 文件轨，与前端 Pass2/P1 freshMeta 同一端点）。 */
  private def mint(port: Int, pathForm: String): (Int, String, String, String) =
    val body =
      Json.obj("sessionId" -> Json.fromString("spec"), "paths" -> Json.arr(Json.fromString(pathForm))).noSpaces
    val resp = client.send(
      HttpRequest
        .newBuilder(URI.create(s"http://127.0.0.1:$port/api/nf-ticket"))
        .header("Content-Type", "application/json")
        .header("Authorization", s"Bearer $gatewayToken")
        .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
        .build(),
      HttpResponse.BodyHandlers.ofString()
    )
    val json = io.circe.parser.parse(resp.body()).toOption.getOrElse(Json.Null)
    val reason = json.hcursor
      .downField("rejected")
      .as[List[Json]]
      .toOption
      .flatMap(_.headOption)
      .flatMap(_.hcursor.get[String]("reason").toOption)
      .getOrElse("-")
    val ticket = json.hcursor.downField("tickets").downField(pathForm).get[String]("t").toOption.getOrElse("")
    val cid = json.hcursor.downField("tickets").downField(pathForm).get[String]("cid").toOption.getOrElse("")
    (resp.statusCode(), reason, ticket, cid)

  private def fetch(port: Int, pathForm: String, ticket: String): (Int, Array[Byte]) =
    // 生产同形：前端 fetch 用 encodeURIComponent ⇒ 路径原样进 query 前先 URL 编码
    // （`\`→%5C、`:`→%3A、`/`→%2F）；服务端 PathParamCodec 候选链解码后收字面形态。
    val q = java.net.URLEncoder.encode(pathForm, StandardCharsets.UTF_8)
    val resp = client.send(
      HttpRequest.newBuilder(URI.create(s"http://127.0.0.1:$port/api/nf-file?path=$q&ticket=$ticket")).GET().build(),
      HttpResponse.BodyHandlers.ofByteArray()
    )
    (resp.statusCode(), resp.body())

  private def sha256(b: Array[Byte]): String =
    java.security.MessageDigest.getInstance("SHA-256").digest(b).map("%02x".format(_)).mkString

  private def policyFor(dataRoot: Path): NfFilePolicy.NfPathPolicy =
    NfFilePolicy.NfPathPolicy(dataRoot.toRealPath(), Paths.get("/nonexistent-workspace"), Set.empty)

  test("①② 正斜杠盘符形态（作者逐字形）端到端：铸票 200 + cid，取回 200 + 夹具字节"):
    val file = makeFixture()
    val dataRoot = rootOf(file)
    val forward = file.toString.replace('\\', '/')
    // 清理挂 IO 链尾（try/finally 会在 IO 构造拍就删夹具 ⇒ mint 必 not-found）。
    server(policyFor(dataRoot))
      .flatMap { (port, stop) =>
        IO {
          val (mintStatus, reason, ticket, cid) = mint(port, forward)
          println(s"PROBE[drive-path][forward] mint=$mintStatus reason=$reason cidLen=${cid.length} path=$forward")
          assertEquals(mintStatus, 200, "the mint must answer the forward-slash drive form")
          assertEquals(reason, "-", "a real file must not be rejected")
          assert(ticket.nonEmpty, "a minted ticket must come back")
          assertEquals(cid, FixtureSha.take(32), "the mint must return the content cid (server-computed sha256 head)")
          val (status, bytes) = fetch(port, forward, ticket)
          println(s"PROBE[drive-path][forward] get=$status bytes=${bytes.length}")
          assertEquals(status, 200, "the fetch must serve the forward-slash drive form")
          assertEquals(sha256(bytes), FixtureSha, "served bytes must be the fixture")
        }.guarantee(stop)
      }
      .guarantee(IO { deleteTree(dataRoot) })

  test("③④ 反斜杠与小写盘符形态：同一 realpath，铸票+取回同判 200（跨拼写同票可取）"):
    val file = makeFixture()
    val dataRoot = rootOf(file)
    val forward = file.toString.replace('\\', '/')
    val backslashed = file.toString
    val lowerDrive = forward.updated(0, forward.charAt(0).toLower)
    server(policyFor(dataRoot))
      .flatMap { (port, stop) =>
        IO {
          List("backslash" -> backslashed, "lower-drive" -> lowerDrive).foreach { (label, form) =>
            val (mintStatus, reason, ticket, _) = mint(port, form)
            println(s"PROBE[drive-path][$label] mint=$mintStatus reason=$reason path=$form")
            assertEquals(mintStatus, 200, s"$label: the mint must tolerate the spelling")
            assertEquals(reason, "-", s"$label: a real file must not be rejected")
            assert(ticket.nonEmpty, s"$label: a ticket must come back")
            val (status, bytes) = fetch(port, form, ticket)
            assertEquals(status, 200, s"$label: the fetch must serve the same file")
            assertEquals(sha256(bytes), FixtureSha, s"$label: served bytes must be the fixture")
          }
          // 同票换形取回：票绑定 realpath，拼写差不得破坏票⇔realpath 绑定。
          val (_, _, forwardTicket, _) = mint(port, forward)
          val (status, bytes) = fetch(port, lowerDrive, forwardTicket)
          assertEquals(status, 200, "a ticket minted on one spelling must serve another spelling of the same file")
          assertEquals(sha256(bytes), FixtureSha)
        }.guarantee(stop)
      }
      .guarantee(IO { deleteTree(dataRoot) })

  test("⑤ 同目录缺失文件：铸票 rejected=not-found（前端 404 占位的数据源）"):
    val file = makeFixture()
    val dataRoot = rootOf(file)
    val missing = file.getParent.resolve("fig_missing_control.png").toString.replace('\\', '/')
    server(policyFor(dataRoot))
      .flatMap { (port, stop) =>
        IO {
          val (mintStatus, reason, ticket, _) = mint(port, missing)
          println(s"PROBE[drive-path][missing] mint=$mintStatus reason=$reason ticketLen=${ticket.length}")
          assertEquals(mintStatus, 200, "the mint answers a captured rejection with 200")
          assertEquals(reason, "not-found", "a missing file must be rejected as not-found")
          assertEquals(ticket, "", "a rejected path must not mint a ticket")
        }.guarantee(stop)
      }
      .guarantee(IO { deleteTree(dataRoot) })

  private def deleteTree(p: Path): Unit =
    try
      if Files.exists(p) then
        Files.walk(p).sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach { x =>
          try Files.deleteIfExists(x)
          catch case _: Throwable => ()
        }
    catch case _: Throwable => ()

end NfChatImgDrivePathSpec
