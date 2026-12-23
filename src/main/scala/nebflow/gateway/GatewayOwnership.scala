package nebflow.gateway

import nebflow.neblink.portal.ConsoleTicketStore

/**
 * Trusted ownership primitives for owner-scoped gateway operations.
 *
 * A principal is derived only from a server-validated session record. Bearer
 * credentials deliberately have no owner — with ONE B5 exception: a file
 * token whose issuing-root binding resolved (bound root = this root) carries
 * its bound account ([[Credential.ViaBearer.boundAccount]]); PATs and unbound
 * file tokens stay ownerless. Resource callers must supply the server-side
 * target record; client-provided identifiers are selectors, never proof of
 * ownership.
 */
object GatewayOwnership:

  sealed trait Principal extends Product with Serializable
  final case class Account(sub: String) extends Principal
  case object Unknown extends Principal

  private val UnknownLabels = Set("", "unknown", "null")

  def principal(credential: Credential): Principal = credential match
    case Credential.ViaSession(record) if isKnown(record.accountSub) => Account(record.accountSub)
    case Credential.ViaSession(_) => Unknown
    case Credential.ViaBearer(true, Some(sub)) if isKnown(sub) => Account(sub)
    case _: Credential.ViaBearer => Unknown

  /** Fail-closed equality check for a target whose owner came from trusted storage. */
  def owns(credential: Credential, targetOwnerSub: Option[String]): Boolean =
    (principal(credential), targetOwnerSub.filter(isKnown)) match
      case (Account(subject), Some(owner)) => subject == owner
      case _ => false

  /**
   * Resource-row ownership check. Same fail-closed equality as [[owns]], plus one
   * compatibility arm for the machine-local break-glass sentinel owner
   * ([[ConsoleTicketStore.LocalAccountSub]] = `"local"`): resources created by a
   * local-ticket session have no portal subject, but they live in this machine's
   * data root and belong to the machine's signed-in account. An authenticated
   * account session on the same root may read them; other real accounts remain
   * isolated and Bearer/Unknown still own nothing.
   */
  def ownsResource(credential: Credential, targetOwnerSub: Option[String]): Boolean =
    owns(credential, targetOwnerSub) ||
      (targetOwnerSub.exists(_.trim == ConsoleTicketStore.LocalAccountSub) && (principal(credential) match
        case Account(_) => true
        case Unknown => false))

  /** Bind a client-selected session id to the already-resolved server record too. */
  def ownsSession(credential: Credential, requestedSessionId: String, target: SessionRecord): Boolean =
    requestedSessionId == target.sessionId && owns(credential, Some(target.accountSub))

  private def isKnown(subject: String): Boolean =
    subject != null && !UnknownLabels(subject.trim.toLowerCase(java.util.Locale.ROOT)) && subject == subject.trim

  private[gateway] def isKnownOwner(subject: String): Boolean = isKnown(subject)

end GatewayOwnership
