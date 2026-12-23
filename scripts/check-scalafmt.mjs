#!/usr/bin/env node
// scalafmt 格式腿执行器（run-checks.mjs static 档 'scalafmt' 闸专用 · 2026-12-23 格式门批）。
//
// 为什么经本脚本而不直接登记 argv ['sbt','scalafmtCheckAll']：
//   ① Windows 下 sbt 是 sbt.bat，runner 的 spawn 只对 npm 做过 shell 特判，直接
//      spawn 'sbt' 会 ENOENT；本脚本按平台选择 shell 解析。
//   ② sbt 缺席的环境（GitHub CI static 容器无 JVM）要显式 SKIP 而不是恒红：探测
//      不到 sbt 退出码 2 + 闸声明 envSkip ⇒ run-checks 记 SKIP（不是 PASS）。有
//      sbt 的机器（交付方分支门）必跑真判，没有假绿通道。
//   ③ 前置依赖：.scalafmt.conf 已除名 project.git（同批修）——否则 sbt-scalafmt
//      2.5.2 在 Windows 上把 git 清单里的引号 CJK 路径喂给 Path.resolve 直接崩
//      （InvalidPathException: Illegal char <"> at index 0，8d853b384 干净树实测）。
// 判据与 Makefile fmt-check / CI 合并列车同命令：`sbt scalafmtCheckAll`，非零退出
// = 格式漂移 = 红。`-batch` 只保证任务跑完即退出（stdin 是 TTY 时不落 sbt 交互提示
// 符拖死闸）；单路 sbt，不并发第二路，也不探测镜像（COURSIER_REPOSITORIES 随环境继承）。
import { spawn, spawnSync } from 'node:child_process';
import process from 'node:process';

const WIN = process.platform === 'win32';
// 只探可解析性、不执行 sbt（无 JVM 冷启动开销，也无版本旗标兼容问题）。
const probe = WIN
  ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'where sbt'], { stdio: 'ignore' })
  : spawnSync('sh', ['-c', 'command -v sbt'], { stdio: 'ignore' });
if (probe.error || probe.status !== 0) {
  console.error('SKIP scalafmt: sbt not available on PATH (JVM-less environment)');
  process.exit(2);
}
const child = spawn('sbt', ['-batch', 'scalafmtCheckAll'], { stdio: 'inherit', shell: WIN });
child.on('error', error => {
  console.error(`scalafmt: sbt spawn failed: ${error.message}`);
  process.exit(2);
});
child.on('close', code => process.exit(code ?? 1));
