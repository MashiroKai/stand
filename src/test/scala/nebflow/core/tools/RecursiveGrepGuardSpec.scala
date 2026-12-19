package nebflow.core.tools

import munit.FunSuite

/**
 * Tool-layer guard spec for recursive grep over engine state / heavy directories
 * (2026-12-19 orphan-grep incident).  The guard rejects only the narrow class of
 * commands that burned the host; ordinary recursive grep and non-recursive grep
 * stay allowed.
 */
class RecursiveGrepGuardSpec extends FunSuite:

  private def assertBlocked(cmd: String): Unit =
    val res = RecursiveGrepGuard.check(cmd)
    assert(res.isDefined, s"expected command to be blocked: $cmd")
    val msg = res.get
    assert(msg.contains("rg -n"), s"block message should suggest ripgrep: $msg")
    assert(msg.contains(".stand"), s"block message should mention excluded paths: $msg")

  private def assertAllowed(cmd: String): Unit =
    val res = RecursiveGrepGuard.check(cmd)
    assertEquals(res, None, s"expected command to be allowed: $cmd")

  test("blocks recursive grep over .stand worktree tree") {
    assertBlocked("grep -rl term D:/stand/stand/.stand/tmp")
    assertBlocked("grep -rn foo .stand/")
    assertBlocked("grep -ril word /d/stand/stand/.stand")
  }

  test("blocks recursive grep over stand-data (both drive and MSYS spellings)") {
    assertBlocked("grep -R x D:\\stand-data")
    assertBlocked("grep -rn foo /d/stand-data/projects")
    assertBlocked("grep --recursive term D:/stand-data")
  }

  test("blocks recursive grep over node_modules and .git") {
    assertBlocked("grep -rn foo node_modules")
    assertBlocked("grep -rn foo .git")
  }

  test("blocks git grep (recursive by default) over sensitive paths") {
    assertBlocked("git grep foo D:/stand-data")
    assertBlocked("git grep -n term .stand")
  }

  test("blocks nested/chained shell segment violations") {
    assertBlocked("cd /x && grep -rn foo /d/stand/stand/.stand/worktrees")
    assertBlocked("bash -c \"grep -rl id D:/stand-data\"")
    assertBlocked("ls .stand; grep -R needle .stand/tmp")
  }

  test("allows ordinary recursive grep over source trees") {
    assertAllowed("grep -r foo src/main/scala")
    assertAllowed("grep -rn foo docs")
    assertAllowed("grep -rl term D:/stand/stand/src/test")
    assertAllowed("grep -E 'a|b' src/main/scala/nebflow/Main.scala")
  }

  test("allows non-recursive grep on sensitive paths (e.g. piping ls)") {
    assertAllowed("grep -n foo .stand")
    assertAllowed("ls .stand | grep -i tmp")
    assertAllowed("cat .stand/tmp/x.log | grep -n error")
  }

  test("allows ripgrep with explicit excludes") {
    assertAllowed("rg -n foo src --glob '!.stand/**'")
    assertAllowed("rg -n term D:/stand-data")
  }

  test("empty / null commands are allowed") {
    assertAllowed("")
    assertAllowed("   ")
    assertEquals(RecursiveGrepGuard.check(null), None)
  }
end RecursiveGrepGuardSpec
