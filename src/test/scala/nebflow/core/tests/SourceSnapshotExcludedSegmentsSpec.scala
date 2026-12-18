package nebflow.core.tests

import munit.CatsEffectSuite

/**
 * `cac5c9936` 机械改名把 SourceSnapshot.ExcludedSegments 里的 ".nebflow" 改成
 * ".stand"，而集合末尾本已有 ".stand" ⇒ 重复项 + 丢失 legacy 路径。
 * 本 spec 钉住：新旧两个隐藏状态目录都被排除，集合无重复项。
 */
class SourceSnapshotExcludedSegmentsSpec extends CatsEffectSuite:

  test("R-4: ExcludedSegments 同时含 .stand 与 .nebflow，且无重复项"):
    val list = SourceSnapshot.ExcludedSegmentList
    assertEquals(list.distinct.size, list.size, s"ExcludedSegments 含重复项：$list")
    assert(list.contains(".stand"), s"缺 .stand：$list")
    assert(list.contains(".nebflow"), s"缺 legacy .nebflow：$list")

  test("R-4: safeRelative 拒绝 .stand 与 .nebflow 下的路径"):
    val root = os.temp.dir(prefix = "snapshot-excl-")
    assert(SourceSnapshot.safeRelative(root, ".stand/state.json").isLeft)
    assert(SourceSnapshot.safeRelative(root, ".nebflow/flow-map.json").isLeft)
    assert(SourceSnapshot.safeRelative(root, "src/ok.txt").isRight)

  test("R-4: capture 遍历非 Git 目录时排除 .stand 与 .nebflow 两个目录"):
    val root = os.temp.dir(prefix = "snapshot-excl-tree-")
    val store = os.temp.dir(prefix = "snapshot-excl-store-")
    os.makeDir.all(root / "keep")
    os.write.over(root / "keep" / "ok.txt", "ok\n")
    os.makeDir.all(root / ".stand")
    os.write.over(root / ".stand" / "state.json", "{}\n")
    os.makeDir.all(root / ".nebflow")
    os.write.over(root / ".nebflow" / "legacy.json", "{}\n")
    SourceSnapshot.capture(root, snapshotRoot = store).map { res =>
      assert(res.isRight, s"capture failed: $res")
      val manifest = SourceSnapshot.readManifest(res.toOption.get.manifest / os.up).toOption.get
      val paths = manifest.entries.map(_.path).sorted
      assertEquals(paths, List("keep/ok.txt"), s"排除面未生效：$paths")
    }
