package nebflow.gateway

import cats.effect.IO
import nebflow.neblink.portal.ConsoleTicketStore
import org.http4s.Request

/**
 * A capability for owner-scoped operations. The constructor is private: callers
 * obtain an instance only by authenticating an HTTP request through
 * [[GatewayAuth]]. A successfully authenticated Bearer still has Unknown
 * ownership and therefore cannot create or access an owned resource.
 */
final class OwnerAccess private (private val credential: Credential, private val store: OwnerStore):

  /** The authenticated account, if this credential has a trusted owner. */
  def principal: GatewayOwnership.Principal = GatewayOwnership.principal(credential)

  /** Resolve an owner only from the server-side registry, then compare it to this caller. */
  def ownsResource(kind: String, resourceId: String): IO[Boolean] =
    store.resolveResource(kind, resourceId).map(GatewayOwnership.ownsResource(credential, _))

  /**
   * 幽灵容忍的管理判定（#5794）：归属行**缺失**（或行值不可信）的资源视为本机孤儿
   * ——已认证账号会话可管理（与 boot adoption 授予机器本地哨兵行的信任级一致，只是
   * 不落行）；他人真实账号行仍 fail-closed 拒绝；Bearer/Unknown 依旧一无所有。
   * 背景：作者实拍 rec-37119826「列表可见、删除/重试 404 unknown recording」——
   * boot adoption 只在进程启动跑一次且 persist 静默吞错，孤儿行可能在役上滞留。
   */
  def canManageResource(kind: String, resourceId: String): IO[Boolean] =
    store.resourceRow(kind, resourceId).map {
      case Some(owner) if GatewayOwnership.isKnownOwner(owner) =>
        GatewayOwnership.ownsResource(credential, Some(owner))
      case _ => principal != GatewayOwnership.Unknown
    }

  /**
   * 管理判定 + 就地补行（#5794）：行缺失且已认证账号 ⇒ 补一行机器本地哨兵归属
   * （幂等，不覆盖），再按常规归属判定——重试/详情等**后续**操作不再依赖下次重启。
   * 他人行：不覆盖（补缺不覆盖纪律），判定仍拒绝。
   */
  def ensureManageableResource(kind: String, resourceId: String): IO[Boolean] =
    canManageResource(kind, resourceId).flatMap {
      case true => IO.pure(true)
      case false =>
        principal match
          case GatewayOwnership.Unknown => IO.pure(false)
          case GatewayOwnership.Account(_) =>
            store
              .adoptMissingResources(kind, Seq(resourceId), ConsoleTicketStore.LocalAccountSub)
              .flatMap(_ => canManageResource(kind, resourceId))
    }

  /** 删除成功后的归属行清理（#5794）：孤儿行不再滞留登记表；失败不碍删除主流程。 */
  def forgetResource(kind: String, resourceId: String): IO[Unit] =
    store.removeResource(kind, resourceId).void

  /** Create an owner row for this authenticated account; unknown owners fail closed. */
  def createResource(kind: String, resourceId: String): IO[Boolean] =
    store.createResource(kind, resourceId, credential)

  /** Copy an existing resource only when its stored owner matches this caller. */
  def copyResource(kind: String, sourceId: String, targetId: String): IO[Boolean] =
    store.copyResource(kind, sourceId, targetId, credential)

  /** Verify a session selector against the registry; the selector is never an owner claim. */
  def ownsSession(requestedSessionId: String): IO[Boolean] =
    store.ownsSession(credential, requestedSessionId)

end OwnerAccess

object OwnerAccess:

  /** Mint from a credential already validated by GatewayAuth at a WS handshake. */
  private[gateway] def fromAuthenticatedSession(record: SessionRecord, store: OwnerStore): OwnerAccess =
    new OwnerAccess(Credential.ViaSession(record), store)

  /** REST/Static/AskUser convenience: use the shared request context and production owner registry. */
  def authenticate(ctx: RestApiCtx, req: Request[IO]): IO[Option[OwnerAccess]] =
    authenticate(ctx, req, GatewayAuth.Rails.ApiFull)

  /** Same capability boundary for Static / AskUser faces with their narrower auth rail. */
  def authenticate(ctx: RestApiCtx, req: Request[IO], rails: GatewayAuth.Rails): IO[Option[OwnerAccess]] =
    ctx.tokenRef.get.flatMap { token =>
      authenticate(
        req,
        token,
        ctx.sessions,
        OwnerStore.forDataRoot(nebflow.shared.PathUtil.dataRoot.toNIO),
        rails
      )
    }

  /** Authenticate with the supplied route rail and mint an access capability on a credential hit. */
  def authenticate(
    req: Request[IO],
    fileToken: String,
    sessions: GatewaySessionStore,
    store: OwnerStore,
    rails: GatewayAuth.Rails
  ): IO[Option[OwnerAccess]] =
    GatewayAuth.authenticate(req, fileToken, sessions, rails).map(_.map(new OwnerAccess(_, store)))

end OwnerAccess
