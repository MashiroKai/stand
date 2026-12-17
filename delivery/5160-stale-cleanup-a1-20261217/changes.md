# #5160 A 类第一批清理（零生产引用文件 + 死条目 + 死 i18n 键）

## What（改了什么）

- **删除 14 个零生产引用主代码文件**（共 ~486 KB / ~8,083 行）：
  - `src/main/scala/nebflow/agent/InjectionSource.scala`
  - `src/main/scala/nebflow/core/Whitelist.scala`
  - `src/main/scala/nebflow/shared/cjk.scala`
  - `src/main/scala/nebflow/core/entity/FlowDagCompiler.scala`、`FlowDagExecutor.scala`、`FlowResultBridge.scala`
  - `src/main/scala/nebflow/core/flow/FlowMailStore.scala`
  - `src/main/scala/nebflow/core/tools/{ChainWriteTool,FlowReportStore,TaskListTool,TaskBoardTool,NodeEditTool,NodeListTool,NodeCancelTool}.scala`
- **Node\* 三工具**按作者裁定 (b) 连同 `NodeEditTool` / `NodeListTool` / `NodeCancelTool` 一起删除；32 个纯 Node 工具驱动 spec 一并删除或裁剪（宽谱测试只保留与工具无关的引擎/恢复/交付用例）。
- **新增测试夹具** `src/test/scala/nebflow/core/tools/TestNodeEdit.scala`（仅测试作用域）：绕过已退役的 `NodeEditTool` 直接写 store / 边 / 事件，补齐空 out 的 dangling hint（`NodeTools.wiringGapHint`）、终态节点改接只投 newly-wired 目标、以及 completed 节点改 `notifyDispatcher` 的域拒绝，供仍覆盖存活引擎语义的 spec 使用。
- **死条目清理**：`CompactionProfile` 删除永不选中的 Manager 档（`isTeamLeadForCompaction` 恒 false）、`CompactService.buildCompactReminder` 去掉 `isLead` 参数与 `ManagerCompactReminder` 模板、`PromptCatalog` 删除 Manager 压缩正文；`AgentCore` 防声明逃逸集移除 `ChainWrite`；`ChainLedger` 清理对退役 TaskBoard 写点的残留接线；同步更新 `scripts/check-prompt-single-source.mjs`（删除 C3 Manager 规则）与 `openspec/kill-gate-primitives.json`（移除已删文件登记）。
- **死 i18n 键清理**：`locales/en.js` / `zh-CN.js` 各删除 20 个零消费键；报告中被误报但实际动态消费的 39 个键（fleet.failure.* 14、social.weixinIlink.*、feishu scan/region、content.plugin.visual-report.*、content.project.general.*）保留。
- **文档与门禁基线更新**：更新 `GLOSSARY.md`、`README.md` / `README.en.md`、各 module-doc（tools 模块文件数 79→76、入口建议改 `RemoteExecutor.scala`）；更新 `check-model-rules-panel.mjs` 与 copy-budget / self-explaining 基线及 3 个 Node 测试。
- **测试路径对齐**：10 个受影响的 project spec 的事件/状态读取不再硬编码旧 `.nebflow`，统一指向现行 `.stand` 状态目录（与 `cac5c9936` 的 `.nebflow → .stand` 统一对齐）。

## Why（根因）

- A 类第一批清理：删除已无生产引用、但仍留在源码树/测试/i18n/文档中的死文件、死条目与死键，减少维护面与静态门误报。
- Node\* 三工具在 `#5159` 并行清理批次中与作者裁定冲突，作者裁定 (b) 全删并同步改造受影响测试；`TestNodeEdit` 仅用于保留引擎侧存活语义的测试夹具，不是生产替代品。
- 测试失败的系统性基线原因：`cac5c9936` 将项目状态目录由 `.nebflow` 统一为 `.stand`，部分 spec 仍读旧目录；本批在受影响 spec 中做最小测试侧对齐，未改生产写路径。

## Impact（影响）

- 生产代码零行为变化：被删 14 文件均无生产引用（`sbt Test/compile` 通过）；`AgentCore` 防声明逃逸集、压缩 Manager 死档、i18n 死键与文档/门禁登记同步清理；`check-dead-copy-keys` 0 零消费键（3118 键）。
- 测试面：删除 45 个 test 文件（~24.6k 行），保留的引擎 spec 通过 `TestNodeEdit` 继续覆盖存活语义；`sbt Test/compile` 绿。
- 相关 spec：除基线预存红（见报告）外，受影响 project/compact/tools spec 全绿；静态门中由本批引入的 prompt-source / kill-gate 失败已修复并单测绿。
