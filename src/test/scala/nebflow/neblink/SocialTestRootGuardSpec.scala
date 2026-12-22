package nebflow.neblink

import munit.FunSuite

/**
 * #5803 防线 · 测试根隔离静态闸（台账 #5803，2026-12-22）。
 *
 * 根因回顾：`FriendService.historyStore` 的写路径**惰性跟随**进程级
 * `PathUtil.dataRoot`（构造参数默认 `() => PathUtil.dataRoot`）。任何构造
 * FriendService / SocialHistoryStore 的 spec，只要驱动了事件/补拉/发送/花名册同步，
 * 而没把数据根钉到临时目录，夹具数据就落进**生产** `~/.stand/social-db` ——
 * 2026-12-20 与 2026-12-22 两波「测试消息进生产消息面板」就是这么来的
 * （c-ack/c-q/c/good/dev:dev-peer… 全套夹具在生产库里坐实）。
 *
 * 本闸是**机械**的：`src/test/scala` 下凡是构造 FriendService / SocialHistoryStore
 * 的源文件，必须满足其一 ——
 *   1. 含根隔离痕迹（`setDataRoot` / `os.temp.dir` / `createTempDirectory`）；
 *   2. 带显式 `root-safe:` 标注（作者声明该文件零写路径并注明理由）。
 * 新增违规 = 本 spec 红（定向跑与全量门都会立刻曝光）。针子按串接拼出，
 * 避免本文件自己被扫中。
 */
class SocialTestRootGuardSpec extends FunSuite:

  private val serviceNeedle = "new " + "FriendService" + "("
  private val storeNeedle = "new " + "SocialHistoryStore" + "("
  private val isolationNeedles = List("setDataRoot", "os.temp.dir", "createTempDirectory")
  private val optOutMarker = "root-safe:"

  /** 从当前目录向上找仓根（含 build.sbt 的那一层）。 */
  private def findBase(p: os.Path): os.Path =
    if os.exists(p / "build.sbt") then p
    else if (p / os.up) == p then os.pwd
    else findBase(p / os.up)

  test("构造 FriendService/SocialHistoryStore 的测试文件必须根隔离或显式 root-safe（#5803）") {
    val base = findBase(os.pwd) / "src" / "test" / "scala"
    assert(os.isDir(base), s"scan base missing: $base")
    val offenders = os
      .walk(base)
      .filter(_.ext == "scala")
      .flatMap { f =>
        val text = os.read(f)
        val constructs = text.contains(serviceNeedle) || text.contains(storeNeedle)
        val isolated = isolationNeedles.exists(text.contains)
        val marked = text.contains(optOutMarker)
        if constructs && !isolated && !marked then List(f.relativeTo(base)) else Nil
      }
      .toList
    assertEquals(
      offenders,
      List.empty[os.RelPath],
      "发现无根隔离的 FriendService/SocialHistoryStore 测试文件——夹具会写进生产 social-db（#5803）"
    )
  }

end SocialTestRootGuardSpec
