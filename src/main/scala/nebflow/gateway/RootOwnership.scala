package nebflow.gateway

import cats.effect.IO
import nebflow.core.root.RootLayer

/**
 * B6 鉴权 B（项 7 / C12 / 裁定 12 第二步）：敏感端点的**属主闸**。
 *
 * 账号档下，密钥面（SecretsRoutes 全部端点）与配置面（ConfigRoutes 的写配置 /
 * 含密钥明文端点）要求「主体 = 本根属主」：`GatewayOwnership.principal` 必须
 * 等于 `Account(当前账号)` —— 即本根的会话，或 B5 绑定解析到本账号的文件令牌
 * （v2 绑定命中，或旧裸串按所在根推断属主的过渡口径，作者裁定②）。不符 =
 * `403 owner-account-mismatch`：复制来的令牌、他号会话、Logto PAT（恒
 * `Unknown`，老语义不变）都过不去。
 *
 * 平铺 / 未登录档保持现行为（单租户，且大量本地工具走文件令牌），只打**一条**
 * 提示（每进程一次，防刷屏）——这是过渡期的已知边界，阶段 2 收口。
 *
 * 判定的纯核在 [[verdict]]（无 IO，对表单测）；IO 面 [[authorize]] 由
 * `RestApiCtx.withOwner`（单一实现点）消费，鉴权仍走 `GatewayAuth.ApiFull`
 * 同一判据 —— 属主闸是**加在**会话校验之上的一层，不是替代。
 */
object RootOwnership:

  /** 属主不符的稳定错误码（403 body 的 `error` 值 + `X-Nf-Reason` 头）。 */
  final val MismatchCode: String = "owner-account-mismatch"

  /**
   * 纯核：本请求主体在当前层档下能否过属主闸。`Right(())` = 放行；
   * `Left(MismatchCode)` = 403。fail-closed：账号档下凡不是「本账号的
   * Account 主体」一律拒（Unknown 含 PAT / 未绑定 bearer）。
   */
  def verdict(layer: RootLayer, principal: GatewayOwnership.Principal): Either[String, Unit] =
    layer match
      case acct: RootLayer.Account =>
        principal match
          case GatewayOwnership.Account(sub) if sub == acct.accountSub => Right(())
          case _ => Left(MismatchCode)
      case _ => Right(()) // 平铺 / 未登录档：沿用会话校验（[[authorize]] 打提示）

  private val flatWarned = new java.util.concurrent.atomic.AtomicBoolean(false)

  /**
   * IO 面（`withOwner` 消费）：账号档按 [[verdict]] 判；其余档放行并 WARN
   * **一次**（每进程一条，`compareAndSet` 保证不刷屏）。
   */
  def authorize(
    layer: RootLayer,
    principal: GatewayOwnership.Principal,
    logger: nebflow.shared.NebflowLogger
  ): IO[Either[String, Unit]] =
    layer match
      case _: RootLayer.Account => IO.pure(verdict(layer, principal))
      case other =>
        IO.delay {
          if flatWarned.compareAndSet(false, true) then
            logger.warn(
              s"root-owner gate inactive on the ${other.name} layer " +
                s"(single-tenant semantics; account-tier roots enforce 403 $MismatchCode)"
            )
          ()
        }.as(Right(()))

end RootOwnership
