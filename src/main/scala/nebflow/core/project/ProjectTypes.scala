package nebflow.core.project

import io.circe.*
import io.circe.derivation.{Configuration, ConfiguredCodec}

/**
 * Project 数据模型（节点/Flow Map/链数据模型已随 #5195 节点引擎退役删除）。
 *
 * 现存：[[ProjectDef]]（projects/<name>/project.json）、[[ProjectOrigin]]、
 * [[NotifyConfig]] / [[NotifyPolicy]]（project.json 的 `notify.quietMs` 配置键
 * 解析单点——键名为对外冻结命名，M4 裁定）。
 */

/** Project 实体定义（§1.1，projects/<name>/project.json）。 */
case class ProjectDef(
  name: String,
  /**
   * 不可变项目 ID（`proj-<8hex>`）：新建时生成，存量无 `id` 的旧项目在加载时按
   * `ProjectStore.stableLegacyId(name)` 稳定回填并原位写盘；`rename` 时保持不变，
   * 作为 `BotRecord.projectIds` 与运行期绑定的稳定锚点。
   */
  id: Option[String] = None,
  description: Option[String] = None,
  workspace: String,
  agentFile: String,
  /**
   * 通知路由配置块（M4，b64 批 2026-09-13）：目前仅 `notify.quietMs`（缺省 5s、
   * 上界 60s，键名为对外冻结命名）。挂载时仍做值域校验（超限可行动报错、不截断）。
   */
  notifyConfig: Option[NotifyConfig] = None,
  createdAt: Long,
  /**
   * 归档标记（迁移方案 v2 §6.1）：只有显式人工动作（面板归档按钮 → POST
   * /api/projects/<name>/archive）会设置；无任何自动归档路径。归档后项目不出现在
   * 项目列表（ProjectStore.list 源头过滤——面板 API 与 startupMount 同源跳过），
   * workspace 文件零触碰（零删除零移动）。解码侧可选——存量 project.json 无此键 →
   * withDefaults 解码 None（零迁移）；磁盘写入走 ProjectStore.archive 手术式原位
   * 插键（非全量 re-encode），未归档项目文件不含此键（条件序列化，对齐 deps 风格）。
   * 单程语义：恢复 = 手工删除 project.json 中 archived/archivedAt 两键（本批无 UI）。
   */
  archived: Option[Boolean] = None,
  archivedAt: Option[Long] = None,
  /**
   * unmount 标记（N2 project-tool 批 2026-10-06，S17/⑩A 硬卸载档）：只有显式动作
   * （`Project` 工具 `action="unmount"` → `ProjectStore.markUnmounted`）会设置；无任何
   * 自动路径。unmount 三步序「先停后卸」——本键写入时该项目在飞任务已停，随后
   * `ProjectStore.list()` 源头过滤（面板 API 与 startupMount 同源跳过），workspace
   * 文件零删除零移动（硬约束）。解码侧可选——存量 project.json 无此键 →
   * withDefaults 解码 None（零迁移）；磁盘写入走 markUnmounted 手术式原位插键
   * （非全量 re-encode），未卸载项目文件不含此键（条件序列化，与 archived 同款）。
   * 单程语义：恢复 = 手工删除 project.json 中 unmounted/unmountedAt 两键（`Project`
   * 工具 create 面显式拒绝 unmounted 项目，同 archived 先例形状）。
   */
  unmounted: Option[Boolean] = None,
  unmountedAt: Option[Long] = None,
  /**
   * origin 指针（v2.1 §C.1-2 / §A.5，2026-10-09 实施批）：项目本体的**设备归属**。
   * `None` = 缺省 `{self, workspace}`——存量项目零迁移。`Some(o)` 且 `o.device` 非
   * self ⇒ 项目本体在该设备上：host 只持指针（**状态权威单点不破**）。
   */
  origin: Option[ProjectOrigin] = None,
  /**
   * 设备归属显式标注（台账 #913 ②，2026-10-26）：workspace 所在设备。值域 =
   * `ProjectOrigin.Self`（"self"，本机）或对端 deviceId。读面归属判定恒走
   * [[ProjectStore.effectiveDevice]]（单点，禁消费方各自判）。
   */
  device: Option[String] = None
)

/**
 * 项目 origin 指针（v2.1 §C.0：指针 = `{device, path}`）。
 *
 * `device` 取值域：字面 `"self"`（= 编排权威本机，创建面缺省显式化）或对端设备
 * deviceId（稳定标识；显示名由消费面经 neblink 名册现查）。`path` = 设备上的
 * 项目工作区**绝对路径**（设备本盘语义——不解析、不迁移）。
 */
final case class ProjectOrigin(
  device: String,
  path: String
)

object ProjectOrigin:

  /** 字面 self 标记（= 编排权威本机；单源 = nebflow.shared.project.DeviceSelfMark）。 */
  def Self: String = nebflow.shared.project.DeviceSelfMark.Self

  /** self 字面判据（`self` / 空 = 本机；其余按对端 deviceId 处理）。 */
  def isSelfLiteral(device: String): Boolean = nebflow.shared.project.DeviceSelfMark.isSelfLiteral(device)

  /**
   * codec（两键定形）：伴生对象 give ⇒ `ProjectDef` 的 ConfiguredCodec.derived
   * 与任何手工 decode 都能解析 `origin`；`Option[ProjectOrigin]` 缺键 = None
   * （withDefaults——存量 project.json 零迁移）。
   */
  given Codec[ProjectOrigin] = Codec.forProduct2("device", "path")(ProjectOrigin.apply)(o => (o.device, o.path))

end ProjectOrigin

/**
 * `notify` 配置块（M4，project.json 可选嵌套对象）：目前仅 `quietMs` 一键。
 * 键名 `notify.quietMs` 为**对外冻结命名**（作者裁定 M4）；缺键 ⇒ 缺省 5s。
 * 旧 project.json 无本键 → withDefaults 解码 None（零迁移）。
 */
case class NotifyConfig(
  quietMs: Option[Long] = None
)

object NotifyConfig:
  given Configuration = Configuration.default.withDefaults
  given Codec[NotifyConfig] = ConfiguredCodec.derived

/**
 * `notify.quietMs` 配置键解析单点（M4，2026-09-13）——键名为对外冻结命名。
 * 缺键 = 缺省 [[NotifyQuietMsDefaultMs]]；上界 [[NotifyQuietMsMaxMs]]；超限 ⇒
 * 可行动报错（键名 + 允许区间 + 当前值），禁静默截断。
 */
object NotifyPolicy:
  val QuietMsKey = "notify.quietMs"
  val NotifyQuietMsDefaultMs: Long = 5000L
  val NotifyQuietMsMaxMs: Long = 60_000L

  def parseQuietMs(raw: Option[Long]): Either[String, Long] =
    raw match
      case None => Right(NotifyQuietMsDefaultMs)
      case Some(v) if v <= 0 || v > NotifyQuietMsMaxMs =>
        Left(
          s"'$QuietMsKey' must be within (0, ${NotifyQuietMsMaxMs}ms] (default ${NotifyQuietMsDefaultMs}ms when the key is absent) " +
            s"— got ${v}ms. Refusing to apply (no silent clamping to the bound); fix the value in project.json. (NODE_NOTIFY_QUIET_MS_RANGE)"
        )
      case Some(v) => Right(v)

end NotifyPolicy

object ProjectDef:

  /**
   * M4：`notify.quietMs` 是**对外冻结的配置键路径**——Scala 字段名 `notifyConfig`
   * （`notify` 与 `java.lang.Object.notify()` 冲突），对外键名仍为 `notify`。
   */
  given Configuration = Configuration.default.withDefaults
    .withTransformMemberNames(name => if name == "notifyConfig" then "notify" else name)
  given Codec[ProjectDef] = ConfiguredCodec.derived
