package nebflow.gateway

import cats.effect.std.Queue
import cats.effect.unsafe.implicits.global
import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*
import fs2.Stream
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.desktop.{PcControl, PcScreenSession, PcTerminalSession}
import nebflow.shared.OsFamily
import org.http4s.HttpRoutes
import org.http4s.dsl.Http4sDsl
import org.http4s.server.websocket.WebSocketBuilder2
import org.http4s.websocket.WebSocketFrame

import java.util.Base64

import scala.concurrent.duration.*

/* ═══════════════════════════════════════════════════════════════════════════
 * 电脑控制·WS 面（2026-12-23 批）：终端 PTY + 实时桌面流/输入回注，仅网关本机。
 *
 * 闸（顺序固定）：
 *  1. 配置闸   `<dataRoot>/stand.json` `computerControl.enabled`（热读，写盘即停）；
 *  2. 会话闸   GatewayAuth.Rails.WsAuth（控制台 cookie 会话 / 文件令牌 Bearer）；
 *  3. Origin 闸 BrowserTakeoverAuth.validRequestOrigin（同接管面判定，零新面）；
 *  4. 容量闸   每面并发会话 ≤ computerControl.maxSessions（默认 3）；
 *  5. 输入闸   桌面输入回注需 `allowInput=true` 且连接带 `?input=1`（只看不动时省略）。
 * 断开即回收（onFinalize close）；重连 = 新会话。
 * 帧协议（全 JSON text 帧，与 cu-watch/browser-watch 载荷同形）：
 *  · 终端 out `{"type":"o","d":b64}` / `{"type":"exit","code":n}` / status；
 *           in  `{"type":"i","d":b64}` / `{"type":"resize","cols","rows"}` / ping。
 *  · 桌面   out `{"type":"frame","frame":{data,metadata}}`（JPEG q60）；
 *           in  `{"type":"input","mouse"|"wheel"|"key":…}`（帧内坐标，服务端换算）。
 * ═══════════════════════════════════════════════════════════════════════════ */
object ComputerControlRoutes extends Http4sDsl[IO]:

  /** 帧去重：FNV-1a（与 CuWatchHub 同款）。 */
  private def fnv1a(s: String): Long =
    var h = 0xcbf29ce484222325L
    var i = 0
    while i < s.length do
      h = (h ^ s.charAt(i).toLong) * 0x100000001b3L
      i += 1
    h

  /** 闸 1-3：配置热读 + WsAuth + 可信 Origin。 */
  private def gate(
    req: org.http4s.Request[IO],
    ctx: RestApiCtx
  ): IO[Either[org.http4s.Response[IO], PcControl.Settings]] =
    IO.blocking(PcControl.loadSettings()).flatMap { settings =>
      if !settings.enabled then Forbidden("电脑控制未启用（stand.json computerControl.enabled=false）").map(Left(_))
      else
        ctx.tokenRef.get
          .flatMap(t => GatewayAuth.authenticate(req, t, ctx.sessions, GatewayAuth.Rails.WsAuth))
          .flatMap {
            case None => Forbidden("电脑控制需要控制台登录会话").map(Left(_))
            case Some(_) if !BrowserTakeoverAuth.validRequestOrigin(req) =>
              Forbidden("Origin 不受信").map(Left(_))
            case Some(_) => IO.pure(Right(settings))
          }
    }

  /** 闸 4：容量（acquire 成功后保证释放）。 */
  private def withSlot(count: Ref[IO, Int], max: Int)(fa: IO[org.http4s.Response[IO]]): IO[org.http4s.Response[IO]] =
    count.modify(n => if n < max then (n + 1, true) else (n, false)).flatMap {
      case false => Forbidden(s"电脑控制并发会话已达上限（$max）")
      case true => fa.guarantee(count.update(_ - 1))
    }

  def routes(wsb: WebSocketBuilder2[IO], ctx: RestApiCtx): HttpRoutes[IO] =
    val terminalCount = Ref.unsafe[IO, Int](0)
    val screenCount = Ref.unsafe[IO, Int](0)
    terminalRoutes(wsb, ctx, terminalCount) <+> screenRoutes(wsb, ctx, screenCount)

  // ── 终端 PTY 面 ──────────────────────────────────────────────────────────

  private def terminalRoutes(
    wsb: WebSocketBuilder2[IO],
    ctx: RestApiCtx,
    count: Ref[IO, Int]
  ): HttpRoutes[IO] = HttpRoutes.of[IO] { case req @ GET -> Root / "ws" / "pc-terminal" =>
    gate(req, ctx).flatMap {
      case Left(resp) => IO.pure(resp)
      case Right(settings) =>
        IO(PcControl.normalizeShell(req.params.get("shell"))).flatMap {
          case Left(why) => Forbidden(why)
          case Right(shell) =>
            withSlot(count, settings.maxSessions) {
              Queue.bounded[IO, WebSocketFrame](256).flatMap { outbound =>
                val send = (j: Json) => outbound.offer(WebSocketFrame.Text(j.noSpaces)).void
                Ref.of[IO, Option[PcTerminalSession]](None).flatMap { sessionRef =>
                  Deferred[IO, (Int, Int)].flatMap { resizeWait =>
                    for
                      // 开窗尺寸：等前端首个 resize（fit 后必发），2s 兜底 120×30。
                      dims <- resizeWait.get
                        .timeout(2.seconds)
                        .handleError(_ => (120, 30))
                      openRes <- PcTerminalSession.open(
                        shell,
                        dims._1.min(500).max(20),
                        dims._2.min(300).max(5),
                        onOutput = bytes =>
                          val j = Json.obj("type" -> "o".asJson, "d" -> Base64.getEncoder.encodeToString(bytes).asJson)
                          outbound.tryOffer(WebSocketFrame.Text(j.noSpaces)).void.unsafeRunSync()
                        ,
                        onExit = code =>
                          val j = Json.obj("type" -> "exit".asJson, "code" -> code.asJson)
                          outbound.tryOffer(WebSocketFrame.Text(j.noSpaces)).void.unsafeRunSync()
                      )
                      resp <- (openRes match
                        case Left(why) => Forbidden(s"终端会话启动失败：$why")
                        case Right(session) =>
                          val cleanup = sessionRef.get.flatMap {
                            case Some(s) => IO(s.close()).attempt.void
                            case None => IO.unit
                          }
                          val receive = (incoming: fs2.Stream[IO, WebSocketFrame]) =>
                            incoming
                              .evalMap(terminalFrameHandler(send, sessionRef, resizeWait))
                              .onFinalize(cleanup)
                          for
                            _ <- sessionRef.set(Some(session))
                            _ <- send(
                              Json.obj(
                                "type" -> "status".asJson,
                                "ready" -> true.asJson,
                                "shell" -> shell.asJson,
                                "cols" -> dims._1.asJson,
                                "rows" -> dims._2.asJson,
                                "platform" -> (if OsFamily.isWindows then "windows" else "mac").asJson
                              )
                            )
                            r <- wsb.build(Stream.fromQueueUnterminated(outbound), receive)
                          yield r
                      )
                    yield resp
                  }
                }
              }
            }
        }
    }
  }

  /** 终端入站帧处理（type=i 键入 / resize 远端尺寸 / ping 心跳）。 */
  private def terminalFrameHandler(
    send: Json => IO[Unit],
    sessionRef: Ref[IO, Option[PcTerminalSession]],
    resizeWait: Deferred[IO, (Int, Int)]
  )(frame: WebSocketFrame): IO[Unit] = frame match
    case WebSocketFrame.Text(text, _) if text.length <= 65536 =>
      val msg = io.circe.parser.parse(text).toOption.flatMap(_.asObject)
      val tpe = msg.flatMap(_("type")).flatMap(_.asString).getOrElse("")
      tpe match
        case "i" =>
          val data = msg.flatMap(_("d")).flatMap(_.asString).getOrElse("")
          IO.blocking(Base64.getDecoder.decode(data)).attempt.flatMap {
            case Right(bytes) =>
              sessionRef.get.flatMap {
                case Some(s) => IO.blocking(s.write(bytes)).attempt.void
                case None => IO.unit
              }
            case Left(_) => IO.unit
          }
        case "resize" =>
          val cols = msg.flatMap(_("cols")).flatMap(_.asNumber).flatMap(_.toInt).getOrElse(80)
          val rows = msg.flatMap(_("rows")).flatMap(_.asNumber).flatMap(_.toInt).getOrElse(24)
          sessionRef.get.flatMap {
            case Some(s) => IO.blocking(s.resize(cols.min(500).max(20), rows.min(300).max(5))).attempt.void
            // 会话未开（首尺寸协商）：完成 Deferred，主流程据此开窗。
            case None => resizeWait.complete((cols, rows)).attempt.void
          }
        case "ping" => send(Json.obj("type" -> "pong".asJson))
        case _ => IO.unit
    case _ => IO.unit

  // ── 实时桌面流 + 输入回注面 ───────────────────────────────────────────────

  private def screenRoutes(
    wsb: WebSocketBuilder2[IO],
    ctx: RestApiCtx,
    count: Ref[IO, Int]
  ): HttpRoutes[IO] = HttpRoutes.of[IO] { case req @ GET -> Root / "ws" / "pc-screen" =>
    gate(req, ctx).flatMap {
      case Left(resp) => IO.pure(resp)
      case Right(settings) =>
        // 输入闸：allowInput 配置 + 连接显式 `?input=1`（只看不动时前端不带参）。
        val inputAllowed = settings.allowInput && req.params.get("input").contains("1")
        withSlot(count, settings.maxSessions) {
          Queue.bounded[IO, WebSocketFrame](32).flatMap { outbound =>
            val send = (j: Json) => outbound.offer(WebSocketFrame.Text(j.noSpaces)).void
            (
              Ref.of[IO, Option[PcScreenSession]](None),
              Ref.of[IO, (Int, Int)]((0, 0)),
              Ref.of[IO, (Int, Int)]((0, 0)),
              Ref.of[IO, Long](0L),
              Ref.of[IO, Boolean](false),
              Ref.of[IO, Int](0)
            ).mapN { (sessionRef, offsetRef, dimsRef, lastHash, firstFrame, errorStreak) =>
              PcScreenSession.open().flatMap {
                case Left(why) => Forbidden(s"桌面流启动失败：$why")
                case Right(session) =>
                  val cleanup = sessionRef.get.flatMap {
                    case Some(s) => IO(s.close()).attempt.void
                    case None => IO.unit
                  }
                  val frameJson = (w: Int, h: Int, b64: String, ts: Long) =>
                    Json.obj(
                      "type" -> "frame".asJson,
                      "frame" -> Json.obj(
                        "data" -> b64.asJson,
                        "metadata" -> Json.obj(
                          "width" -> w.asJson,
                          "height" -> h.asJson,
                          "timestampMs" -> ts.asJson,
                          "format" -> "jpeg".asJson
                        )
                      )
                    )
                  val pump = Stream
                    .awakeEvery[IO](200.millis)
                    .evalMap { _ =>
                      sessionRef.get.flatMap {
                        case Some(s) =>
                          IO.blocking(s.shoot())
                            .handleErrorWith(e => IO.pure(Left(s"screen-io: ${e.getMessage}")))
                            .flatMap {
                              case Right(frame) =>
                                errorStreak.set(0) *> {
                                  val h = fnv1a(frame.jpegB64)
                                  lastHash.get.flatMap { prev =>
                                    if h == prev then IO.pure(None)
                                    else
                                      lastHash.set(h) *> dimsRef.set((frame.width, frame.height)) *>
                                        firstFrame.get.flatMap {
                                          case false =>
                                            send(
                                              Json.obj(
                                                "type" -> "status".asJson,
                                                "ready" -> true.asJson,
                                                "width" -> frame.width.asJson,
                                                "height" -> frame.height.asJson,
                                                "input" -> inputAllowed.asJson
                                              )
                                            ) *> firstFrame
                                              .set(true)
                                              .as(
                                                Some(
                                                  frameJson(frame.width, frame.height, frame.jpegB64, frame.timestampMs)
                                                )
                                              )
                                          case true =>
                                            IO.pure(
                                              Some(
                                                frameJson(frame.width, frame.height, frame.jpegB64, frame.timestampMs)
                                              )
                                            )
                                        }
                                  }
                                }
                              case Left(why) =>
                                errorStreak.updateAndGet(_ + 1).flatMap { n =>
                                  if n == 5 then
                                    send(
                                      Json.obj("type" -> "status".asJson, "error" -> s"桌面流故障：$why".asJson)
                                    ).as(None)
                                  else IO.pure(None)
                                }
                            }
                        case None => IO.pure(None)
                      }
                    }
                    .collect { case Some(f) => WebSocketFrame.Text(f.noSpaces) }
                  val receive = (incoming: fs2.Stream[IO, WebSocketFrame]) =>
                    incoming
                      .evalMap(screenFrameHandler(send, sessionRef, offsetRef, dimsRef, inputAllowed))
                      .onFinalize(cleanup)
                  for
                    _ <- sessionRef.set(Some(session))
                    _ <- IO.blocking(session.screenOffset).flatMap(o => offsetRef.set(o))
                    resp <- wsb.build(Stream.fromQueueUnterminated(outbound).merge(pump), receive)
                  yield resp
              }
            }.flatten
          }
        }
    }
  }

  /** 桌面入站帧处理（input 回注 / ping）。 */
  private def screenFrameHandler(
    send: Json => IO[Unit],
    sessionRef: Ref[IO, Option[PcScreenSession]],
    offsetRef: Ref[IO, (Int, Int)],
    dimsRef: Ref[IO, (Int, Int)],
    inputAllowed: Boolean
  )(frame: WebSocketFrame): IO[Unit] = frame match
    case WebSocketFrame.Text(text, _) if text.length <= 16384 =>
      val msg = io.circe.parser.parse(text).toOption.flatMap(_.asObject)
      val tpe = msg.flatMap(_("type")).flatMap(_.asString).getOrElse("")
      tpe match
        case "input" =>
          if !inputAllowed then send(Json.obj("type" -> "status".asJson, "error" -> "本连接未启用输入回注（只看不动）".asJson))
          else
            PcControl.parseInput(msg.getOrElse(JsonObject.empty)) match
              case Right(cmd) =>
                val clamped = cmd match
                  case m: PcControl.MouseInput =>
                    dimsRef.get.flatMap { dims =>
                      val cx = if dims._1 > 0 then m.x.min(dims._1 - 1) else m.x
                      val cy = if dims._2 > 0 then m.y.min(dims._2 - 1) else m.y
                      IO.pure(m.copy(x = cx.max(0), y = cy.max(0)))
                    }
                  case other => IO.pure(other)
                clamped.flatMap { c =>
                  offsetRef.get.flatMap { off =>
                    sessionRef.get.flatMap {
                      case Some(s) => IO.blocking(s.inject(c, off)).attempt.void
                      case None => IO.unit
                    }
                  }
                }
              case Left(why) => send(Json.obj("type" -> "status".asJson, "error" -> why.asJson))
        case "ping" => send(Json.obj("type" -> "pong".asJson))
        case _ => IO.unit
    case _ => IO.unit

end ComputerControlRoutes
