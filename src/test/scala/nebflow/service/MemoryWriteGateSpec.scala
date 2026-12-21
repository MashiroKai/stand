package nebflow.service

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.project.ProjectMemory
import nebflow.shared.{MemoryBudget, MemorySnapshot, MemoryStore, MemoryWriteGate, PathUtil}

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * MemoryWriteGate spec（M4 落盘单点闸，2026-09-13 作者立项）。
 *
 * **闸判据 v2（作者 2026-09-14 两处裁定；取代 09-13 旧序）**：
 *   - **(a) 闸序 = 预算 → 快照 → 落盘**；🔴 **拒绝时不快照**，判据 = **拒绝路径零文件写
 *     （含 `backups/` 面）**；快照唯一触发点 = 「预算放行、即将落盘」。
 *   - **(b) 纯收缩豁免**：判据 = 字节比（POST ≤ PRE，逐文件），**不是动作名**；适格面 =
 *     `replace_section`（`shrinkChannel = true`）；`append`/`update`（= 缺省通道）永不豁免；
 *     只豁免预算闸——快照前置与「闸不过 ⇒ 零写」不变式照旧。
 *
 * 断言的**任务书映射**（逐条对应必给项 ④）：
 *   - **正控 A1**：走 WS `saveMemory` 旁路的**同一条代码路径**（`WebSocketRoutes:3265/3271`
 *     1:1 调 `MemoryStore.saveUserMemory` / `saveAgentMemory`）——预算超硬顶 ⇒ **被拒绝**，
 *     且**记忆面与备份面双零写**（v2：拒绝路径不快照）。
 *   - **负控 N1**：未超预算 ⇒ 正常写入，且**快照闸不误拒绝**。
 *   - **负控 N2**：超软线未超硬顶 ⇒ 放行（不是拒绝），软线不是闸。
 *   - **fail-closed A2**：快照失败 ⇒ `Code.Snapshot` 结构化拒绝 + **零写入**。
 *   - **A3**：快照内容 = **写前**盘上真身（回滚锚）。
 *   - **A4（v2 豁免正路）**：`shrinkChannel = true` + 真收缩 + 超硬顶 ⇒ **放行**，且快照照落
 *     （豁免只豁预算闸）。
 *   - **A5（v2 夹带拦截）**：`shrinkChannel = true` + **实际净增** + 超硬顶 ⇒ **照拒**
 *     （判据是字节比，不是动作名）。
 *   - **A6（非适格通道不享豁免）**：缺省通道（WS `saveMemory`）+ 收缩 + 超硬顶 ⇒ 拒绝
 *     （收缩通道是硬顶下唯一自救路径）。
 *   - **A7**：`ProjectMemory.save` 项目单点同纪律（project 常量 10KB/8KB）。
 *   - **边界 C1（明示未覆盖）**：Edit/Write/Bash 同型的直写**不经过**本闸。
 *
 * 变异臂（判红期望值；本批 v2 闸放行后实跑）：
 *   M-1 删 `MemoryStore.saveFile` 里的 `MemoryWriteGate.guard(...)` ⇒ A1 应**红**
 *       （超硬顶内容落盘成功、且无 Rejected）。
 *   M-2 删 `MemoryWriteGate.decide` 里的 `MemoryBudget.verdict` 分支（恒 `Right(())`）
 *       ⇒ A1 / A7 应**红**（拒绝消失）。
 *   M-3 把 `MemorySnapshot.snapshotBeforeWrite` 的 `Left` 分支改成 `Right(target)`
 *       ⇒ A2 应**红**（快照失败不再阻断）。
 *   M-4 **把闸序改回「快照 → 预算」（09-13 旧序）** ⇒ A1 的「备份面无新快照」断言应**红**
 *       （拒绝路径开始留快照 ⇒ 备份面只增不减）。
 *   M-5 删豁免的字节比（`shrinkChannel` 即豁免，不看 `bytes <= pre`）⇒ A5 应**红**
 *       （夹带净增被放行）。
 *   M-6 让豁免无条件（去掉 `shrinkChannel &&`）⇒ A6 应**红**（非适格通道也享豁免）。
 *   全部变异验红后必须恢复并复绿（仓内先例：verification-rigor §1 定点替换还原，
 *   勿用 `git checkout --` 抹掉同文件未提交改动）。
 */
class MemoryWriteGateSpec extends FunSuite:

  private var prevRoot: os.Path = os.Path("/tmp")
  private var home: os.Path = os.Path("/tmp")

  override def beforeAll(): Unit =
    prevRoot = PathUtil.dataRoot
    home = os.Path(Files.createTempDirectory("nb-memgate"))
    PathUtil.setDataRoot(home)

  override def afterAll(): Unit =
    PathUtil.setDataRoot(prevRoot)
    os.remove.all(home)

  // ── 夹具 ────────────────────────────────────────────────────────

  private def backupRoot: os.Path = home / "memory-backups"

  /** 含该目标文件快照的目录（升序）。 */
  private def snapshotDirsFor(fileName: String): Vector[os.Path] =
    if !os.exists(backupRoot) then Vector.empty
    else
      os.list(backupRoot)
        .filter(os.isDir(_))
        .filter(d => os.exists(d / fileName))
        .sortBy(_.last)
        .toVector

  private def byteLen(s: String): Long = s.getBytes(StandardCharsets.UTF_8).length.toLong

  /** 造「单节 + N 条目行」内容，字节数 ≈ n（用于精确跨过软线 / 硬顶）。 */
  private def contentOfBytes(n: Int): String =
    val head = "# T\n\n## 节\n\n"
    val line = "- " + ("y" * 100) + "\n" // 103 B
    val lines = math.max(0, (n - byteLen(head)) / byteLen(line)).toInt
    head + line * lines

  // ── 正控 A1（v2 核心）：WS 旁路同路径 · 超硬顶 ⇒ 拒绝 + 记忆面/备份面双零写 ──

  test("正控 A1：WS saveMemory 同路径（MemoryStore.saveUserMemory）超硬顶 ⇒ 结构化拒绝 + 记忆面与备份面双零写") {
    val memPath = home / "User.md"
    os.write.over(memPath, "- old entry\n", createFolders = true)
    val snapshotsBefore = snapshotDirsFor("User.md").size
    val big = contentOfBytes(MemoryBudget.UserHardBytes.toInt + 2048)
    assert(byteLen(big) > MemoryBudget.UserHardBytes, s"夹具必须真超硬顶（实际 ${byteLen(big)} B）")

    val err = intercept[MemoryWriteGate.Rejected](MemoryStore.saveUserMemory(big).unsafeRunSync())

    assertEquals(err.code, MemoryWriteGate.Code.Budget, "拒绝码须为预算码（机器可判）")
    assertEquals(os.read(memPath), "- old entry\n", "被拒 ⇒ 记忆面零变化（零写入）")
    assertEquals(snapshotDirsFor("User.md").size, snapshotsBefore, "v2 (a)：拒绝路径**不快照** ⇒ 备份面零写（拒绝是高频路径，备份面不得只增不减）")
    assert(err.detail.contains("## 节"), "拒绝文本须含 top-3 最大节（可行动）")
  }

  // ── 负控 N1：未超预算 ⇒ 正常写入 + 快照不误拒绝 ────────────────

  test("负控 N1：未超预算 ⇒ 正常写入，快照闸不误拒绝") {
    val memPath = home / "User.md"
    os.write.over(memPath, "- old entry\n", createFolders = true)
    val small = contentOfBytes(2 * 1024)
    assert(byteLen(small) < MemoryBudget.UserSoftBytes, "夹具须在预算内")

    MemoryStore.saveUserMemory(small).unsafeRunSync() // 不抛 = 过闸

    assertEquals(os.read(memPath), small, "过闸 ⇒ 内容落盘")
    assert(snapshotDirsFor("User.md").nonEmpty, "过闸写入同样留下写前快照（回滚锚）")
  }

  // ── 负控 N2：软警区 ⇒ 放行（不是拒绝） ─────────────────────────

  test("负控 N2：超软线未超硬顶 ⇒ 放行（软线不是闸）") {
    val memPath = home / "User.md"
    os.write.over(memPath, "- old entry\n", createFolders = true)
    val warnBand = contentOfBytes(45 * 1024)
    val n = byteLen(warnBand)
    assert(n > MemoryBudget.UserSoftBytes && n <= MemoryBudget.UserHardBytes, s"夹具须落在软警区（实际 $n B）")

    MemoryStore.saveUserMemory(warnBand).unsafeRunSync() // 不抛 = 放行

    assertEquals(os.read(memPath), warnBand, "软警区放行 ⇒ 内容落盘")
  }

  // ── 正控 A2：快照失败 ⇒ fail-closed 零写入 ────────────────────

  test("正控 A2（fail-closed）：快照失败 ⇒ Code.Snapshot 结构化拒绝 + 零写入") {
    val memPath = home / "User.md"
    os.write.over(memPath, "- untouched\n", createFolders = true)
    // 快照根位置放一个【文件】⇒ createFolders 必败（MemorySnapshotSpec 同款夹具）：
    // 默认 backupRoot = dataRoot/memory-backups，正是本闸调用的那个根。
    if os.exists(backupRoot) then os.remove.all(backupRoot)
    os.write.over(backupRoot, "not a directory", createFolders = true)
    try
      val err = intercept[MemoryWriteGate.Rejected](MemoryStore.saveUserMemory("- new entry\n").unsafeRunSync())
      assertEquals(err.code, MemoryWriteGate.Code.Snapshot, "快照失败 ⇒ 快照码（与预算拒绝可判区分）")
      assertEquals(os.read(memPath), "- untouched\n", "fail-closed ⇒ 零写入")
    finally os.remove.all(backupRoot)
  }

  // ── 正控 A3：快照内容 = 写前真身 ──────────────────────────────

  test("正控 A3：快照内容是【写前】盘上真身（回滚锚）") {
    val memPath = home / "User.md"
    os.write.over(memPath, "- pre-write A\n- pre-write B\n", createFolders = true)
    val dirsBefore = snapshotDirsFor("User.md").size

    MemoryStore.saveUserMemory("- post-write\n").unsafeRunSync()

    val dirs = snapshotDirsFor("User.md")
    assert(dirs.size > dirsBefore, "新快照目录须出现")
    val newest = dirs.maxBy(_.last)
    assertEquals(os.read(newest / "User.md"), "- pre-write A\n- pre-write B\n", "快照须持有写前字节")
  }

  // ── 正控 A4（v2 豁免正路）：适格收缩 ⇒ 只豁预算闸，快照照落 ─────

  test("正控 A4（v2 豁免正路）：shrinkChannel + 真收缩 + 超硬顶 ⇒ 放行，且快照照落") {
    val memPath = home / "User.md"
    val pre = contentOfBytes(53 * 1024)
    val shrunk = contentOfBytes(52 * 1024)
    os.write.over(memPath, pre, createFolders = true)
    val snapshotsBefore = snapshotDirsFor("User.md").size
    assert(byteLen(shrunk) > MemoryBudget.UserHardBytes, s"夹具须仍超硬顶（实际 ${byteLen(shrunk)} B）")
    assert(byteLen(shrunk) <= byteLen(pre), "夹具须为真收缩（POST ≤ PRE）")

    // 收缩通道（replace_section 的落盘面）声明适格身份。guard 只闸不写——落盘是调用方
    // 义务（同 MemoryStore.saveFile 形：guard *> os.write.over）。
    MemoryWriteGate.guard("user", memPath, shrunk, shrinkChannel = true).unsafeRunSync() // 不抛 = 豁免放行
    IO.blocking(os.write.over(memPath, shrunk, createFolders = true)).unsafeRunSync()

    assertEquals(os.read(memPath), shrunk, "豁免 ⇒ 收缩写入真的落盘（硬顶下的自救路径）")
    assert(snapshotDirsFor("User.md").size > snapshotsBefore, "豁免只豁预算闸 ⇒ 快照前置照旧（放行路径的唯一触发点）")
  }

  // ── 正控 A5（v2 夹带拦截）：适格但净增 ⇒ 照拒 ─────────────────

  test("正控 A5（v2 夹带拦截）：shrinkChannel + 实际净增 + 超硬顶 ⇒ 照拒（字节比判据）") {
    val memPath = home / "User.md"
    val pre = contentOfBytes(52 * 1024)
    val grown = contentOfBytes(53 * 1024)
    os.write.over(memPath, pre, createFolders = true)
    val snapshotsBefore = snapshotDirsFor("User.md").size
    assert(byteLen(grown) > byteLen(pre), "夹具须为净增（POST > PRE）")
    assert(byteLen(grown) > MemoryBudget.UserHardBytes, "夹具须超硬顶")

    val err = intercept[MemoryWriteGate.Rejected](
      MemoryWriteGate.guard("user", memPath, grown, shrinkChannel = true).unsafeRunSync()
    )

    assertEquals(err.code, MemoryWriteGate.Code.Budget, "净增 ⇒ 不享豁免（判据是字节比，不是动作名）")
    assertEquals(os.read(memPath), pre, "被拒 ⇒ 零写入")
    assertEquals(snapshotDirsFor("User.md").size, snapshotsBefore, "被拒 ⇒ 备份面零写（v2 (a)）")
  }

  // ── 正控 A6：非适格通道的收缩不享豁免 ─────────────────────────

  test("正控 A6：缺省通道（WS saveMemory）+ 收缩 + 超硬顶 ⇒ 拒绝（收缩通道才享豁免）") {
    val memPath = home / "User.md"
    val pre = contentOfBytes(53 * 1024)
    val shrunk = contentOfBytes(52 * 1024)
    os.write.over(memPath, pre, createFolders = true)
    val snapshotsBefore = snapshotDirsFor("User.md").size

    val err = intercept[MemoryWriteGate.Rejected](MemoryStore.saveUserMemory(shrunk).unsafeRunSync())

    assertEquals(err.code, MemoryWriteGate.Code.Budget, "整文件覆盖不是收缩通道 ⇒ 无豁免")
    assertEquals(os.read(memPath), pre, "被拒 ⇒ 零写入")
    assertEquals(snapshotDirsFor("User.md").size, snapshotsBefore, "被拒 ⇒ 备份面零写")
  }

  // ── 正控 A7：ProjectMemory 项目单点同纪律 ─────────────────────

  test("正控 A7：ProjectMemory.save 超 project 硬顶 ⇒ 拒绝（不快照）；预算内 ⇒ 落盘") {
    val ws = home / "ws-proj-a"
    val p = ws / ".nebflow" / "memory.md"
    os.write.over(p, "- proj old\n", createFolders = true)
    val fileName = MemorySnapshot.backupFileName(p)
    val snapshotsBefore = snapshotDirsFor(fileName).size

    val big = contentOfBytes(MemoryBudget.ProjectHardBytes.toInt + 1024)
    assert(byteLen(big) > MemoryBudget.ProjectHardBytes, s"夹具须真超 project 硬顶（实际 ${byteLen(big)} B）")
    val err = intercept[MemoryWriteGate.Rejected](ProjectMemory.save(p, big).unsafeRunSync())
    assertEquals(err.code, MemoryWriteGate.Code.Budget)
    assertEquals(os.read(p), "- proj old\n", "被拒 ⇒ 零写入")
    assertEquals(snapshotDirsFor(fileName).size, snapshotsBefore, "被拒 ⇒ 备份面零写（v2 (a) 同纪律）")

    val small = contentOfBytes(1024)
    ProjectMemory.save(p, small).unsafeRunSync()
    assertEquals(os.read(p), small, "预算内 ⇒ 落盘")
  }

  // ── 边界 C1：明示未覆盖（Write / Edit / Bash 同型直写） ────────

  test("边界 C1（明示未覆盖）：os.write 直写不经过本闸 —— 超硬顶内容照落") {
    val memPath = home / "User.md"
    val big = contentOfBytes(MemoryBudget.UserHardBytes.toInt + 4096)
    os.write.over(memPath, big, createFolders = true) // = Edit / Write / Bash 同型直写
    assert(byteLen(os.read(memPath)) > MemoryBudget.UserHardBytes, "本项**不覆盖**直写通道：直写不受本闸影响（如实登记，非缺陷承诺）")
  }

  // ── M1a: index target + per-bot Memory.md ──────────────────────

  private def caseContentOfBytes(minBytes: Int): String =
    val line = "- 需要查常见场景 → stand profile user.K1\n"
    val n = math.max(1, (minBytes / byteLen(line)).toInt + 1)
    line * n

  test("M1a index gate: non-case content ⇒ Code.IndexValidation reject, zero write, no snapshot") {
    val path = home / "bots" / "bot-beta" / "Memory.md"
    os.write.over(path, "- 旧场景 → stand profile user.K1\n", createFolders = true)
    val snapshotsBefore = snapshotDirsFor(MemorySnapshot.backupFileName(path)).size

    val err = intercept[MemoryWriteGate.Rejected](
      MemoryStore.saveBotMemoryIndex("bot-beta", "- 作者喜欢蓝色界面\n").unsafeRunSync()
    )
    assertEquals(err.code, MemoryWriteGate.Code.IndexValidation)
    assertEquals(os.read(path), "- 旧场景 → stand profile user.K1\n", "被拒 ⇒ 零写")
    assertEquals(snapshotDirsFor(MemorySnapshot.backupFileName(path)).size, snapshotsBefore, "被拒 ⇒ 不快照")
  }

  test(
    "M1a per-bot index budget: >4KB case growth refused (Code.Budget, zero write); within budget saves with snapshot"
  ) {
    val small = "- 新场景 → stand profile user.K1\n"
    MemoryStore.saveBotMemoryIndex("bot-beta", small).unsafeRunSync()
    val path = home / "bots" / "bot-beta" / "Memory.md"
    assertEquals(os.read(path), small)
    assert(snapshotDirsFor(MemorySnapshot.backupFileName(path)).nonEmpty, "允许路径落写前快照")

    val before = snapshotDirsFor(MemorySnapshot.backupFileName(path)).size
    val big = caseContentOfBytes(MemoryBudget.IndexHardBytes.toInt + 512)
    assert(byteLen(big) > MemoryBudget.IndexHardBytes, s"fixture over 4KB: ${byteLen(big)}")
    val err = intercept[MemoryWriteGate.Rejected](
      MemoryStore.saveBotMemoryIndex("bot-beta", big).unsafeRunSync()
    )
    assertEquals(err.code, MemoryWriteGate.Code.Budget)
    assertEquals(os.read(path), small, "被拒 ⇒ 零写")
    assertEquals(snapshotDirsFor(MemorySnapshot.backupFileName(path)).size, before, "被拒 ⇒ 备份面零写")
  }

  test("M1a per-bot index isolation: each Bot reads/writes its own file") {
    MemoryStore.saveBotMemoryIndex("bot-a", "- A 的场景 → stand profile user.K1\n").unsafeRunSync()
    MemoryStore.saveBotMemoryIndex("bot-b", "- B 的场景 → stand profile user.K2\n").unsafeRunSync()
    assertEquals(MemoryStore.loadBotMemoryIndex("bot-a"), Some("- A 的场景 → stand profile user.K1"))
    assertEquals(MemoryStore.loadBotMemoryIndex("bot-b"), Some("- B 的场景 → stand profile user.K2"))
    assertEquals(MemoryStore.loadBotMemoryIndex("bot-c"), None)
    assert(
      intercept[IllegalArgumentException](
        MemoryStore.saveBotMemoryIndex("../evil", "- x → stand profile").unsafeRunSync()
      ) != null
    )
  }

  test("M1a index advisory count: 26 case lines under budget saves (count never blocks)") {
    val line = "- 场景 → stand profile user.K1\n"
    val content = line * 26
    assert(byteLen(content) < MemoryBudget.IndexSoftBytes, s"fixture must stay under soft line: ${byteLen(content)}")
    MemoryStore.saveBotMemoryIndex("bot-count-advisory", content).unsafeRunSync()
    val meta = MemoryBudget.indexMeta(content)
    assertEquals(meta.caseCount, 26)
    assertEquals(meta.caseLimit, 25)
    assertEquals(meta.advisoryOnly, true)
    assert(meta.advisoryReasons.contains("caseCount"), meta.advisoryReasons.toString)
    assertEquals(MemoryStore.loadBotMemoryIndex("bot-count-advisory"), Some(content.trim))

    val within = line * 25
    val metaWithin = MemoryBudget.indexMeta(within)
    assertEquals(metaWithin.caseCount, 25)
    assertEquals(metaWithin.advisoryOnly, false, "exactly 25 cases has no count advisory")
  }

  // ── 2026-12-22 批：同内容写 = 无操作（Bot 资料页索引拒写修复腿） ──────
  //
  // 生产事故形态（2026-12-22 00:41）：资料页每次保存整文件回传 memory，存量
  // 不合规索引（M1a 前经 Edit 直写落盘）随未改动的上送反复撞闸，把与索引无关的
  // 资料保存整个打成 400。修复 = 落盘单点对「trim 级相等」的同内容写跳闸跳写。

  test("M1a index skip-unchanged: identical (even invalid legacy) content ⇒ no-op, zero write, no snapshot") {
    val path = home / "bots" / "bot-skip" / "Memory.md"
    // 复刻生产存量形态：M1a 前经 Edit 直写落盘、不合新 case 规则的行（来源段超长 / 双箭头）
    val legacy =
      """- When delivering images/videos to the author → profile dimension agent-requirements.A3, field `media_delivery_routing`（`stand profile get agent-requirements.A3 --field media_delivery_routing`）
        |- PsCube 实验怎么开分支、怎么写记录卡、收尾怎么回填 → 仓 `D:/projects/PsCube/docs/` 与知识库同名文档；裁定原话 → ConversationSearch 检索「实验仓结构裁定」
        |- 每次派发前要不要先把计划给作者确认 → profile dimension agent-requirements.A2, field `dispatch_plan_review`（`stand profile get agent-requirements.A2 --field dispatch_plan_review`）""".stripMargin + "\n"
    os.write.over(path, legacy, createFolders = true)
    val snapshotsBefore = snapshotDirsFor(MemorySnapshot.backupFileName(path)).size

    // 未改动上送（作者只改了资料页其它字段）⇒ 跳闸跳写，不抛 = 不再拦保存
    MemoryStore.saveBotMemoryIndex("bot-skip", legacy).unsafeRunSync()
    assertEquals(os.read(path), legacy, "同内容写 ⇒ 磁盘零变化")
    assertEquals(
      snapshotDirsFor(MemorySnapshot.backupFileName(path)).size,
      snapshotsBefore,
      "同内容写 ⇒ 不快照（磁盘无变化，无可回滚对象）"
    )

    // 编辑器往返的尾部换行差异：trim 级相等同样跳过
    MemoryStore.saveBotMemoryIndex("bot-skip", legacy + "\n").unsafeRunSync()
    assertEquals(os.read(path), legacy, "trim 级相等 ⇒ 跳过")
  }

  test("M1a index skip-unchanged: real changes still gated (changed invalid content ⇒ Code.IndexValidation)") {
    val path = home / "bots" / "bot-skip2" / "Memory.md"
    os.write.over(path, "- 旧场景 → stand profile user.K1\n", createFolders = true)

    val err = intercept[MemoryWriteGate.Rejected](
      MemoryStore.saveBotMemoryIndex("bot-skip2", "- 旧场景 → stand profile user.K1\n- 新增但不合规\n").unsafeRunSync()
    )
    assertEquals(err.code, MemoryWriteGate.Code.IndexValidation, "真改动 ⇒ 照常过闸（跳过只对同内容写）")
    assertEquals(os.read(path), "- 旧场景 → stand profile user.K1\n")
  }

  test("M1a skip-unchanged: absent file + blank content ⇒ no-op (no empty file materialized)") {
    MemoryStore.saveBotSoulMemory("bot-skip3", "").unsafeRunSync()
    assert(
      !os.exists(home / "bots" / "bot-skip3" / "Soul.md"),
      "缺席 + 空内容 ⇒ 不造空文件（保留「缺席 = 回落全局」的既有读语义）"
    )
  }

end MemoryWriteGateSpec
