package nebflow.core.root

/**
 * pid 台账的唯一口径（P0 根归一化，2026-12-19；替换账号数据隔离批 P5 的「设备层」口径）。
 *
 * == 为什么这个口径住在 core/root，而不是 cli ==
 * 台账路径与读取是**数据面事实**（一个有效根一份 pid 台账），既被 cli（起停/探活/状态命令）
 * 使用，也被 core（`AccountStatus` 的只读自检）使用。住在 cli 会逼 core 反向依赖 cli
 * （2026-12-06 实测：`core/root/AccountStatus.scala -> cli` 是一条新增反向边，且造出 core→cli→core
 * 的环，scala-layers 闸红）。住在 core 后依赖方向单向：cli → core。
 *
 * == 语义（P0 起：按**有效根**落盘）==
 * 调用方传 `PathUtil.dataRoot`（有效根）：账号档 = 账号根，平铺档 = 机器根（== 有效根）。
 *  - 平铺档（今日生产）machineRoot == dataRoot ⇒ 磁盘路径逐字节不变（零漂移红线）；
 *  - 账号档 ⇒ 每个账号根各自一份 `.pid` / `.pid.meta` 台账：多租户并行时 A/B 两账号的实例
 *    各写各的台账、互不覆盖（此前钉机器层时 B 的 boot 会覆写 A 的台账）；单实例闸按有效根判
 *    （同根第二个进程仍被 `DEVICE-ROOT-BUSY` 拒）。
 *  - 迁移衔接：旧平铺根升级后遗留的机器根 `.pid` / `.pid.meta` 仍列在
 *    `RootLayout.managedNames` / `AccountStatus.MachineLayerAllowed`（不随迁，仅免误报）。
 */
object DeviceLedger:

  /** pid 台账：落在有效根（调用方传 `PathUtil.dataRoot`；账号档 = 账号根、平铺档 = 机器根）。 */
  def pidPath(effectiveRoot: os.Path): os.Path = effectiveRoot / ".pid"

  /** 归属元数据（与台账同根：分家会让「这 pid 是谁起的」与「这 pid 是谁」两处口径分叉）。 */
  def metaPath(effectiveRoot: os.Path): os.Path = effectiveRoot / ".pid.meta"

  /** 只读台账数字；缺件/坏件 ⇒ None（不抛）。 */
  def readPid(effectiveRoot: os.Path): Option[Long] =
    val p = pidPath(effectiveRoot)
    if os.exists(p) then
      try Some(os.read(p).trim.toLong)
      catch case _: Exception => None
    else None

end DeviceLedger
