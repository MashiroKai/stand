# 实施清单

> 本 change 只出标准与盘点清单，以下全部未勾选。标准正文已落 `design-language/references/frontend/bound-temp-session-spec.md`（作者令 2026-12-15 18:38）；实施按步骤展开，勾选前须有对应 Scenario 的验收证据。

![绑定临时会话标准：一条路径](./figs/standard-flow.svg)

## 标准与文档（本次已完成的部分以 [x] 记录）

- [x] 标准正文落 `design-language/references/frontend/bound-temp-session-spec.md`，并登记 `design-language/README.md` 目录与缺口说明。验收：`BTS-SCN-001`、`BTS-SCN-002`、`BTS-SCN-003`、`BTS-SCN-005`、`BTS-SCN-007`、`BTS-SCN-009`、`BTS-SCN-010`、`BTS-SCN-012`。
- [x] 宠物形象设计现状盘点与文件级改造清单落 `pet-avatar-inventory.md`（只读盘点，不碰在飞批）。验收：`BTS-SCN-014`。

## 落地 1 · 引擎绑定契约（B1 合入后）

- [ ] `SessionMeta` 末尾追加 `boundTarget`（字段：`type/ref/device/name/anchor/params/projectId`），旧文件无键读入原样、写回不凭空出键。验收：`BTS-SCN-003`、`BTS-SCN-004`。
- [ ] 临时会话创建接口接受 `boundTarget`（兼容既有 `botId` 映射为 `type:"bot"`）；命名写入「动词 · 对象名」且不被自动标题覆盖。验收：`BTS-SCN-005`。
- [ ] 绑定上下文组装：文档类按短/长文档规则（≤8000 整篇；更长给标题结构 + 选区附近，其余按需读）；`bot` / `image` / `task` 按类型表。验收：`BTS-SCN-008`、`BTS-SCN-009`、`BTS-SCN-010`。
- [ ] 主会话列表过滤绑定临时会话；按 `(type, ref)` 提供对象历史查询。验收：`BTS-SCN-007`。

## 落地 2 · 前端：会话头 / 历史 / 手机 / 对象入口

- [ ] 会话头显示对象名 + 范围，点击回对象对应位置；对象 chip 次级动作打开对象历史。验收：`BTS-SCN-006`、`BTS-SCN-007`。
- [ ] 手机端一进一出各一步（入口进聊天页；对象 chip 回原对象页与原标签）。验收：`BTS-SCN-011`。
- [ ] Canvas 文档 Ask 按标准改造（在 `canvas-ask-temp-session` 批落地）：文档绑定、会话头、按文档历史、diff edit 仅绑定文档临时会话可用。验收：`BTS-SCN-003`、`BTS-SCN-006`、`BTS-SCN-007`、`BTS-SCN-013`。
- [ ] 宠物形象设计按 `pet-avatar-inventory.md` 的 P0–P2 对齐（等 B1/B4 与 B2/B6/B7 落地后按新 tip 重盘再动）。验收：`BTS-SCN-014`。

## 跟进

- [ ] 为绑定字段与类型登记表补一道 `design-language` 机检闸（脚本 + 测试 + 登记表），并按 `design-language/README.md` 更新缺口清单。
