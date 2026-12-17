package nebflow.service

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.actor.MainBotIdentity
import nebflow.core.{Folder, SessionStore}
import nebflow.shared.{Message, SessionMeta}

/**
 * 会话服务层。
 *
 * 档位出口（#5151）：会话列表里逐会话 `safetyMode` 输出该会话的**有效档位**，
 * 由注入的解析器 `resolveSafetyModes` 计算（生产 = `SharedResources.effectiveSafetyModesFor`
 * ⇒ 与工具闸门同一个 `resolveSafetyModeChain`：会话覆盖 → Bot 默认 → Delegate
 * 父链 / 全局默认）。改前这里只写全局档，与闸门读数分裂 ⇒ 界面显示逐次确认、
 * 实际按会话/机器人默认/父链执行。新建会话**不把档位写进 meta**（meta 的
 * `safetyMode` 是非权威遗留键）。
 */
class SessionService(
  store: SessionStore,
  /**
   * #5151：会话列表出口的逐会话有效档位解析器（生产 = SharedResources
   * `effectiveSafetyModesFor`，与工具闸门同一个 `resolveSafetyModeChain`）。
   * 缺省 = 空表 ⇒ 回退全局值（仅供不涉权限的早期测试夹具构造；既有测试零改动）。
   */
  resolveSafetyModes: List[SessionMeta] => IO[Map[String, String]] = _ => IO.pure(Map.empty)
):

  /**
   * 新建会话。
   *
   * 2026-09-12 权限全局单一权威源（设计 §10 #16 / §13 #13）：**不再解析全局值写进
   * meta**。会话的**有效档位**由 resolver（覆盖 ?? 全局）决定，与盘上键无关；因此
   * 「新会话的初始档 = 全局值」这条语义由 resolver 保证，无需也不需要落盘。
   *
   * 历史沿革：启动默认 = 全部放行（2026-09-12 作者令）曾在此把全局值写进 `meta`，
   * 那正是"会话各自持有权威档位"的承载面（R1/T-2 同族），本批结构性移除。
   */
  def createSession(
    name: String,
    agentName: Option[String] = None,
    folderId: Option[String] = None,
    flowName: Option[String] = None,
    sessionKind: Option[String] = None,
    boundTarget: Option[nebflow.shared.BoundTarget] = None
  ): IO[SessionMeta] =
    store.createSession(
      name,
      agentName = agentName,
      folderId = folderId,
      flowName = flowName,
      sessionKind = sessionKind,
      boundTarget = boundTarget
    )

  def deleteSession(id: String): IO[Unit] =
    store.deleteSession(id)

  /** #5140: soft-delete (moves the conversation to the archive panel's trash). */
  def softDeleteSession(id: String): IO[Option[SessionMeta]] =
    store.softDeleteSession(id)

  def restoreSession(id: String): IO[Option[SessionMeta]] =
    store.restoreSession(id)

  def listDeletedSessions: IO[List[SessionMeta]] =
    store.listDeletedSessions

  def purgeExpiredDeleted: IO[List[String]] =
    store.purgeExpiredDeleted()

  def batchDeleteSessions(ids: List[String]): IO[Unit] =
    ids.traverse_(id => store.softDeleteSession(id).void)

  def switchSession(id: String): IO[Unit] =
    store.switchSession(id).void

  def renameSession(id: String, name: String): IO[Unit] =
    store.renameSession(id, name)

  def setSessionArchived(id: String, archived: Boolean): IO[Option[SessionMeta]] =
    store.setSessionArchived(id, archived)

  def listSessions: IO[List[SessionMeta]] =
    store.listSessions

  def getActiveId: IO[String] =
    store.getActiveId

  def setActiveMessages(messages: List[Message]): IO[Unit] =
    store.setActiveMessages(messages)

  def saveMessages(sessionId: String, messages: List[Message]): IO[Unit] =
    store.saveMessagesForSession(sessionId, messages) *> store.flushIndex

  // ===== Folder API =====

  def createFolder(name: String, parentId: Option[String] = None, agentName: String = ""): IO[Folder] =
    store.createFolder(name, parentId, agentName)

  def renameFolder(id: String, name: String): IO[Unit] =
    store.renameFolder(id, name)

  def deleteFolder(id: String): IO[Unit] =
    store.deleteFolder(id)

  def moveSessionToFolder(sessionId: String, folderId: Option[String]): IO[Unit] =
    store.moveSessionToFolder(sessionId, folderId)

  def moveFolder(folderId: String, parentId: Option[String]): IO[Unit] =
    store.moveFolder(folderId, parentId)

  def setFolderProjectRoot(folderId: String, projectRoot: Option[String]): IO[Either[String, Unit]] =
    store.setFolderProjectRoot(folderId, projectRoot)

  def resolveProjectRoot(folderId: Option[String]): IO[Option[String]] =
    store.resolveProjectRoot(folderId)

  def listFolders(agentName: String): IO[List[Folder]] =
    store.listFolders(agentName)

  def sendSessionList(wsSend: Json => IO[Unit], agentName: String = MainBotIdentity.Name): IO[Unit] =
    for
      sessions <- store.listSessions
      folders <- store.listFolders(agentName)
      activeId <- store.getActiveId
      // 出口 overlay（#5151）：逐会话 `safetyMode` = 该会话的有效档位，与工具闸门
      // 同一个解析器（3 层继承 + Ask 覆盖 + Delegate 父链）——改前这里只写全局档，
      // 与闸门读数分裂（界面显示全局、实际按会话/机器人默认/父链执行 ⇒ 「显示逐次
      // 确认实际全部放行」）。解析器缺省/失败 ⇒ 回落全局档（与旧行为同兜底）。
      global <- nebflow.core.GlobalSafety.defaultMode
      globalMode = nebflow.core.SafetyMode.toString(global)
      resolvedModes <- resolveSafetyModes(sessions).handleErrorWith(_ => IO.pure(Map.empty[String, String]))
      sessionsJson = nebflow.shared.SessionMeta.withEffectiveSafetyModesFor(
        sessions,
        s => resolvedModes.getOrElse(s.id, globalMode)
      )
      rulesFolderIds = folders.filter(f => nebflow.shared.RulesStore.exists(f.id)).map(_.id)
      _ <- wsSend(
        Json.obj(
          "type" -> "sessionList".asJson,
          "sessions" -> sessionsJson,
          "folders" -> folders.asJson,
          "activeId" -> activeId.asJson,
          "foldersWithRules" -> rulesFolderIds.asJson
        )
      )
    yield ()
end SessionService
