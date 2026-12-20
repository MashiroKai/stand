package nebflow.core.plugin

/**
 * Process-local grant records. Only trusted host code in this package may mutate them.
 * Records are not themselves an execution authorization gate.
 */
private[nebflow] object SessionPluginGrants:
  private[plugin] val live = new SessionPluginGrants

  def closeSession(sessionId: String): Unit =
    live.close(sessionId)

  final case class Grant(
    sessionId: String,
    pluginId: String,
    digest: String,
    capabilities: Set[String],
    pluginVersion: String
  ):
    require(sessionId.nonEmpty && pluginId.nonEmpty && digest.nonEmpty && pluginVersion.nonEmpty)
    require(capabilities.nonEmpty && capabilities.forall(_.nonEmpty))

  final case class Snapshot(version: Long, grants: Set[Grant])

/** All changes and snapshots are serialized under one monitor. Closing a session is final. */
private[plugin] object PluginGrantSettlement:
  final class Decision private[PluginGrantSettlement] ()

private[plugin] final class SessionPluginGrants private (initial: Map[String, SessionPluginGrants.Snapshot]):
  import SessionPluginGrants.*

  def this() = this(Map.empty)

  private var sessions = initial

  def snapshot(sessionId: String): Snapshot = synchronized {
    sessions.getOrElse(sessionId, Snapshot(0L, Set.empty))
  }

  /** No grant may be written until the host approval path is connected. */
  private[SessionPluginGrants] def settlePluginGrant(
    requestId: String,
    decision: PluginGrantSettlement.Decision
  ): Either[String, Snapshot] =
    Left("plugin approval settlement unavailable")

  def close(sessionId: String): Unit = synchronized {
    sessions -= sessionId
  }
