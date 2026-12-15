# Proposal — unified-delivery-pipeline（通用交付与合并流水线）

## Summary

给 Stand 一条通用的「批次自己合并」流水线：批次申报 → 显式排队 → 引擎按固定四步（试合 → 在合并结果上跑引擎自己的检查 → 条件落线 → 目标线被推进则作废重测）→ 合入即回收。默认 A 模式（引擎不建仓、不建工作树，合并前问作者）；B 模式在项目里显式打开（引擎建仓、建树、登记、排队、合并、回收）。判据只拦「对基线的新红」，基线本身有红也能开自动合并。

## User Problem

1. 新用户零配置无法用上自动合并：项目没有策略文件时缺省 A；切 B 又强制要求手填 `acceptCheck` 门禁命令；而现有门禁遇到基线有红会整体停摆（`DeliveryMergeCoordinator.accept:321-330`）。
2. 漏合并与工作树堆积：批次完成只会「入队」(`DelegateTerminal.scala:254-260`)，队列没有消费者（`acquireRound` / `landCandidate` 无调用点），只靠主控会话人工盯合；stand 仓实读 316 份登记、286 个工作树目录、162 个 git worktree、23 条卡在旧 key 下的 queued 变更。
3. 判据不可机械计算：门禁只跑一条命令、按行文本猜失败项（`DeliveryMergeCoordinator.scala:130-138,302-338`），无法做「逐名对照基线只拦新红」，也没有抖动复测。
4. 批次自验没有格式，行为变了而 spec/测试没动没有兜底。
5. 等待不显式：队列租约、位置、阻塞者都不面向批次；重启后无人接续。

## Intended Behavior

- **模式**：A 为默认，引擎不建仓、不建工作树，合并前每次问作者；B 在项目里显式打开后由引擎负责建仓、建树、登记、排队、合并、回收。受保护分支两种模式都不自动合。
- **谁干活谁合并**：批次自己走完申请、在合并结果上测试、落线、回收自己的分支与工作树；没有专门合并会话，也没有验收员。
- **四步定死**：a 拿目标线当前提交试合（目标线不动）；b 只在合并结果上测试且由引擎执行检查命令；c 通过才落线；d 目标线中途被推进则结果作废、重合重测。
- **只拦新红**：基线名单逐名对照，同 id 同签名才豁免；抖动项自动复测；检查输出走最小逐名结果协议。
- **转人工**：行为变了而 spec/测试没动、冲突解到测试文件、受保护目标、判据无法机械求值。
- **显式等待**：参照 bgwait 的排队等待原语（看得到在等谁、排第几、多久超时，到号继续）。
- **回收**：已合入且干净的工作树自动回收；未合入只列不删；过期只标记。
- **重启可重入**：合并流程每一步可重入，批次死在中间也能由启动对账接着走。
- **去过拟合**：分支名、检查命令、测试目录、spec 注册表、repo 标识都从项目策略或自动探测得出。

## Scope

本批（设计批）只产出文档与规范：

- `openspec/changes/unified-delivery-pipeline/{proposal,design,tasks}.md`
- `openspec/changes/unified-delivery-pipeline/specs/unified-delivery-pipeline/spec.md`
- `openspec/changes/unified-delivery-pipeline/trace.json`
- `openspec/changes/unified-delivery-pipeline/figs/*.png`

实现由后续四个独立可交付的批次完成（见 `design.md` §11 与 `tasks.md`）。不改业务代码，不改 `VERSION` 与发布线。

## Non-Goals

- 不建专门的验收员或独立合并会话。
- 不自动删除历史未合入工作树；不自动发布/push/tag/晋升 `main`。
- 不改 `scripts/stand-wt.py` 的现有命令面（只作为一次性盘清的工具复用）。
- 不做远端设备仓的自动合并（先在本地项目成立）。
