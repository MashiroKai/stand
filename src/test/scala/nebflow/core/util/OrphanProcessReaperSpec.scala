package nebflow.core.util

import munit.FunSuite

/**
 * Pure-predicate spec for the narrow orphan process reaper (2026-12-19 14-grep
 * incident).  "宁漏勿错杀": every filter below is a false-kill guard, so each one
 * has a dedicated negative test.  No real process is killed here.
 */
class OrphanProcessReaperSpec extends FunSuite:

  import OrphanProcessReaper.*

  private val roots = EngineRoots(List("/d/stand-data", "/c/users/admin/.stand"))
  private val now = 10_000_000L
  private val minAge = 5 * 60 * 1000L
  private val oldStart = now - minAge - 1000L

  private def proc(
    pid: Long = 5000L,
    ppid: Long = 4000L,
    name: String = "grep.exe",
    cmd: String = "grep -rl needle D:/stand-data/projects",
    startedAtMs: Long = oldStart
  ): RawProcess = RawProcess(pid, ppid, name, cmd, startedAtMs)

  private def select(procs: Seq[RawProcess], extra: Seq[RawProcess] = Nil): List[RawProcess] =
    selectCandidates(procs ++ extra, roots, now, minAge, selfPid = 9999L)

  test("selects an engine-tree grep whose parent is gone") {
    val hit = proc()
    val out = select(List(hit))
    assertEquals(out.map(_.pid), List(hit.pid))
  }

  test("never selects a process whose parent is still alive") {
    val parent = proc(pid = 4000L, ppid = 1L, name = "bash.exe", cmd = "bash")
    val child = proc(pid = 5000L, ppid = 4000L)
    val out = selectCandidates(
      List(parent, child),
      roots,
      now,
      minAge,
      selfPid = 9999L
    )
    assert(out.forall(_.pid != child.pid), "child with live parent must be left alone")
  }

  test("never selects grep over a non-engine path") {
    val p = proc(cmd = "grep -rl needle /tmp/some-other-dir")
    assert(select(List(p)).isEmpty)
  }

  test("never selects non-search binaries even if their command mentions the engine tree") {
    val java = proc(name = "java.exe", cmd = "java -jar D:/stand/stand/.stand/tmp/app.jar")
    val edge = proc(name = "msedge.exe", cmd = "msedge --user-data-dir=C:/Users/admin/.stand/edge")
    val bash = proc(name = "bash.exe", cmd = "bash -c grep -r D:/stand-data")
    assert(selectCandidates(List(java, edge, bash), roots, now, minAge, 9999L).isEmpty)
  }

  test("never selects a young process (age below minAgeMs)") {
    val p = proc(startedAtMs = now - 60 * 1000L)
    assert(select(List(p)).isEmpty)
    val noStart = proc(startedAtMs = 0L)
    assert(select(List(noStart)).isEmpty)
  }

  test("never selects self, pid<=4, or invalid pids") {
    val self = proc(pid = 9999L)
    val init = proc(pid = 4L)
    val zero = proc(pid = 0L)
    assert(selectCandidates(List(self, init, zero), roots, now, minAge, selfPid = 9999L).isEmpty)
  }

  test("matches MSYS and drive-letter variants of engine roots and brand segments") {
    val msysData = proc(pid = 5001L, cmd = "grep -rl needle /d/stand-data/projects")
    val driveData = proc(pid = 5002L, cmd = "grep -rl needle D:\\stand-data\\projects")
    val msysStand = proc(pid = 5003L, cmd = "grep -rn needle /d/stand/stand/.stand/tmp")
    val brandTmp = proc(pid = 5004L, cmd = "grep -rn needle C:/other/stand-tmp/x")
    val out = select(List(msysData, driveData, msysStand, brandTmp))
    assertEquals(out.map(_.pid).sorted, List(5001L, 5002L, 5003L, 5004L))
  }

  test("referencesEngineTree is case-insensitive and normalized") {
    assert(referencesEngineTree("GREP -R X /D/STAND-DATA", roots))
    assert(referencesEngineTree("grep -r x C:\\Work\\.stand\\tmp", roots))
    assert(referencesEngineTree("grep -r x /c/Users/Admin/.stand/docs", roots))
    assert(!referencesEngineTree("grep -r x /tmp/foo", roots))
    assert(!referencesEngineTree("", roots))
  }

  test("isSearchExecutable strips .exe and path, accepts only search allowlist") {
    assert(isSearchExecutable("grep.exe"))
    assert(isSearchExecutable("C:\\Program Files\\Git\\usr\\bin\\grep.exe"))
    assert(isSearchExecutable("rg"))
    assert(isSearchExecutable("findstr.exe"))
    assert(!isSearchExecutable("sbt"))
    assert(!isSearchExecutable("java.exe"))
    assert(!isSearchExecutable("grep-wrapper.sh"))
  }

  test("isDeadParent treats missing or non-positive ppid as dead") {
    assert(isDeadParent(0L, Set(1L, 2L)))
    assert(isDeadParent(77L, Set(1L, 2L)))
    assert(!isDeadParent(2L, Set(1L, 2L)))
  }

  test("normalizePath unifies slashes, quotes and case") {
    assertEquals(normalizePath(" \"D:\\Stand\\Data\" "), "d:/stand/data")
    assertEquals(normalizePath("/D/stand-data"), "/d/stand-data")
  }

  test("bounds candidate list and orders by age (oldest first)") {
    val procs = (1 to 5).map { i =>
      proc(pid = 5000L + i, startedAtMs = oldStart - i * 1000L)
    }
    val out = selectCandidates(procs, roots, now, minAge, selfPid = 9999L, maxCandidates = 3)
    assertEquals(out.size, 3)
    assertEquals(out.map(_.startedAtMs), out.map(_.startedAtMs).sorted)
  }

  // ── 回归钉（#5679）：loop 递归腿裸 `*> next` 自引用 = 构造期 StackOverflowError ──
  //
  // `*>` 右操作数是急切的方法调用，`def next = ... *> next` 构造一个迭代需同步递归
  // 构造全部未来迭代；boot 必经点 = GatewayMain 后台腿（warmup 后 ~2s）实测 JVM
  // exit 1。修法 = 递归腿 `IO.defer` 包住（EventTaskService.spoolLoop /
  // PerceptionService.sweepLoop 同案，#5679 批）。只钉「求值（构造）不炸栈」——
  // 不 .start：loop 一旦运行会真杀引擎树孤儿进程（测试机禁杀）。
  test("regression: loop 求值（构造）不炸栈——boot 后台腿必经点") {
    val _ = OrphanProcessReaper
      .loop(roots, interval = scala.concurrent.duration.FiniteDuration(10, "minutes"), minAgeMs = minAge)
  }
end OrphanProcessReaperSpec
