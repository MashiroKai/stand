package nebflow

import munit.FunSuite

import java.nio.charset.StandardCharsets

/**
 * 日志根钉定（台账 #5401 ⑤，2026-12-19 批）。
 *
 * 现场：父 shell 继承了 `STAND_HOME`（如生产根或别的 home）时，`--home X` 实例的
 * logback `<file>` 先查 `${STAND_HOME}` ⇒ 日志写进别人的根（:6201 隔离实例写进生产
 * 日志目录、V7EUCHT 租户 home 无 stand.log）。
 *
 * 修法：Main 只写本进程私有系统属性 `STAND_LOG_ROOT` = 解析出的 machineRoot，logback
 * 把它当第一优先级（`${STAND_LOG_ROOT:-${STAND_HOME:-${NEBFLOW_HOME:-...}}}`）；
 * 非 Main JVM（测试）仍走旧兜底链，零行为漂移。
 *
 * 判据：
 *   L1 `Main.logRootSystemProps(machineRoot, effectiveRoot)` 给出 `NEBFLOW_HOME` = machineRoot、
 *      `STAND_LOG_ROOT` = effectiveRoot（P0 根归一化：运行日志跟有效根走，平铺档两者相等）
 *   L2 classpath `logback.xml` 的 `<file>` 与 `<fileNamePattern>` 都以 `STAND_LOG_ROOT` 打头
 *   L3 substitutions 顺序：STAND_LOG_ROOT → STAND_HOME → NEBFLOW_HOME → 用户主目录默认根
 *   L4 logback.xml 是合法 XML
 *   L5 P0 两段桥接：账号档 `STAND_LOG_ROOT` 最终值 = 有效根（账号根）、`NEBFLOW_HOME` 仍 = 机器根
 */
class LogRootIsolationSpec extends FunSuite:

  private def logbackXml: String =
    val in = getClass.getClassLoader.getResourceAsStream("logback.xml")
    assert(in != null, "logback.xml 不在 classpath")
    try new String(in.readAllBytes(), StandardCharsets.UTF_8)
    finally in.close()

  test("L1 logRootSystemProps：平铺档 STAND_LOG_ROOT 与 NEBFLOW_HOME 都指向 machineRoot") {
    val root = os.temp.dir(prefix = "nb-logroot-l1-")
    try
      val props = Main.logRootSystemProps(root, root).toMap
      assertEquals(props.get("STAND_LOG_ROOT"), Some(root.toString))
      assertEquals(props.get("NEBFLOW_HOME"), Some(root.toString))
      // STAND_LOG_ROOT 必须存在（logback 第一优先级变量）
      assert(props.contains("STAND_LOG_ROOT"), "缺 STAND_LOG_ROOT 会让继承的 STAND_HOME 压过桥接")
    finally os.remove.all(root)
  }

  test("L2 logback.xml：<file> 与 <fileNamePattern> 第一优先级 = STAND_LOG_ROOT") {
    val xml = logbackXml
    val chain = "${STAND_LOG_ROOT:-${STAND_HOME:-${NEBFLOW_HOME:-${user.home}/.stand}}}"
    assert(
      xml.contains(s"<file>$chain/logs/stand.log</file>"),
      s"<file> 必须以 STAND_LOG_ROOT 为第一优先级；实际片段: ${xml.linesIterator.filter(_.contains("<file>")).mkString}"
    )
    assert(
      xml.contains(s"<fileNamePattern>$chain/logs/stand.%d{yyyy-MM-dd}.%i.log</fileNamePattern>"),
      "<fileNamePattern> 必须与 <file> 同一优先级链"
    )
  }

  test("L4 logback.xml 是合法 XML（注释内不得含 --；否则整份配置解析失败 ⇒ 无 FILE/滚动配置）") {
    val xml = logbackXml
    val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance()
    dbf.setNamespaceAware(false)
    val builder = dbf.newDocumentBuilder()
    try
      val doc = builder.parse(new java.io.ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)))
      assert(doc.getDocumentElement != null, "logback.xml 解析须成功")
    catch
      case e: org.xml.sax.SAXParseException =>
        fail(
          s"logback.xml 不是合法 XML（line ${e.getLineNumber}:${e.getColumnNumber}）：${e.getMessage}"
        )
  }

  test("L3 继承的 STAND_HOME 不再压过 --home：STAND_LOG_ROOT 优先") {
    // logback 变量替换语义（系统属性 + 环境合并，首命中即用；`:-` 是缺省链）：
    // 模拟父 shell 继承 STAND_HOME=<prod>，而本进程 Main 写了 STAND_LOG_ROOT=<X>。
    val inheritedStandHome = "/prod-root"
    val machineRoot = os.Path("/canary-home").toString
    val props = Main.logRootSystemProps(os.Path("/canary-home"), os.Path("/canary-home")).toMap
    val resolved =
      props
        .get("STAND_LOG_ROOT")
        .orElse(Some(inheritedStandHome))
        .orElse(props.get("NEBFLOW_HOME"))
        .getOrElse("${user.home}/.stand")
    assertEquals(resolved, machineRoot, "有 STAND_LOG_ROOT ⇒ 继承的 STAND_HOME 不得胜出")
    assert(logbackXml.contains("${STAND_LOG_ROOT:-${STAND_HOME:"), "链序 = STAND_LOG_ROOT 先于 STAND_HOME")
  }

  test("L5 P0 根归一化：账号档 STAND_LOG_ROOT = 有效根（账号根），NEBFLOW_HOME 仍 = 机器根") {
    val machineRoot = os.Path("/host/.stand")
    val accountRoot = os.Path("/host/.stand/accounts/acct-a")
    val props = Main.logRootSystemProps(machineRoot, accountRoot).toMap
    assertEquals(props.get("STAND_LOG_ROOT"), Some(accountRoot.toString), "运行日志落各自有效根（账号根 logs/）")
    assertEquals(props.get("NEBFLOW_HOME"), Some(machineRoot.toString), "NEBFLOW_HOME 仍 = 机器层根（不变）")
  }

end LogRootIsolationSpec
