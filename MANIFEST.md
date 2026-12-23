# Worktree Manifest — 只读封条胶囊群名显示 + 输入框残影消除批（fix/group-name-and-input-shadow-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/group-name-and-input-shadow-20261223`（自 feat/base @ `7426da613` 实测 tip 切出；waiting-merge，不 push、不合入 feat/base——**不自合，留合入列车**）
- **Worktree**: `D:\stand\stand\.stand\worktrees\grp-name-input-shadow-20261223`；代码 + 本清单同支。
- **Task**: 作者 2026-12-23 20:16 网页控制台报障两件（附截图）：①Bot 入群只读封条跳转胶囊显示裸群代码「Auto 在「grp-6fdfae60-…」待命」；②胶囊背后有输入框底色的投影/虚化残留透出来。要求先只读取证根因（file:line + 截图对应元素）再最小修，明暗两色都看。
- **改动**（3 文件改 + 1 spec 新）:
  - `src/main/resources/web/js/chat/botGroupReadonly.js`：群名取值三腿单点 `groupLabelOf` —— ①会话镜像群行（`messages.conversationSnapshot()` 经**既有动态缝**读，禁静态环 messages→botMode→本模块）→ `friendGroups.groupTitleOf`（活名单真源，改名即跟）；②镜像缺席 ⇒ 服务端绑定 `bot.group.title`（GroupBotReconciler 唯一写）；③两者皆空 ⇒ 既有占位 `messages.groupUntitled`（「群聊」，与群域兜底同口径）。🔴 禁回落裸 conversationId。镜像晚到自愈：占位读数在场时最多 3 次 1.5s **单发**重查（建条补满预算 / 翻正与卸载清闸，禁常驻轮询）——根因：boot 即 engage（legacy root + 默认 Bot），首绘先于镜像落位（探针实测）。
  - `src/main/resources/web/js/botMode.js`：会话切换重同步**契约补线** —— 本文件既有注释声明「syncMainSessionChrome 在启动与会话切换时必然调到」，但 `sidebar.switchToSession` 只派发 `SESSION_CHANGE` 从不停靠；探针实测封条胶囊读数跨会话滞留（恒为首次 engagement 的旧桥）。补 `SESSION_CHANGE ⇒ syncMainSessionChrome()` 监听（幂等纯读，sync 自身不派发该事件，无环）。
  - `src/main/resources/web/css/chat.css`：`.bot-group-readonly-seal` **不再铺底**（原 etched 薄纱把被封输入框区域画成输入框形状的残影 = 作者所见「胶囊背后输入框阴影」的画源；与胶囊半透底、封条圆角一起读成虚化方块）。`background` 全透明，**指针闸职责保留**；22:25 结构原样 / 23:35 文字封住 / 03:32 中断腿可点三令不变（spec 逐条回归断言）。
  - `tests/bot-group-readonly-label-seal.spec.mjs`（新）：真 web 树 + route 桩零后端（范式 = group-panel-merge.spec），明暗两轮 22 断言 —— 群名三腿逐字 / 三腿禁 `grp-` 裸 id / 封条全透明 + 仍吃指针 / textarea 封死 / 合成腿可见仅封指针 / 中断腿可点 / 点按跳群 + 草稿预填 @ / 出群整体卸载。
- **验证**（evidence = `D:\stand\stand\.stand\tmp\grp-name-input-shadow-20261223\evidence\`，TTL 清单见同目录 MANIFEST.md）:
  - 定向 spec：修前 16/6 红（三腿全裸 id/占位错读）→ 修后 **22/22 ALL CHECKS PASSED**（修前 `before-composer-{light,dark}.png` / 修后 `after-composer-{light,dark}.png` 同目录对读：胶囊显示「Auto 在「产品设计评审组」待命」，胶囊背后残影消失，明暗一致）。
  - 取证探针（`probe-dump.txt` computed+elementsFromPoint 全栈 / `probe-stale.mjs` 镜像行在位 + t1 时间线恒滞 / `probe-switch.mjs` boot 即 engage + 切主会话不卸载）—— 两处根因（镜像晚到无重绘、切换无重同步）与「残影 = 封条薄纱 + 胶囊半透底叠读」的实证。
  - 回归：`tests/group-panel-merge.spec.mjs` **39/1** —— 同一红在**基 tip 原样复现**（B1 `@` 弹层选择器 vs 当前 feat/base 面 = 他批遗留 spec-rot，与本批无关；本批前后失败位置逐字节同位）。
  - 静态门：`check-glass-unify` ✓ 全绿；`eslint`（两改 JS）✓ exit 0；`check-design-tokens` / `check-input-surface` 的基线偏差**全部在基 tip 已在场**（他批遗留基线债：chat.css 颜色 326→331、split.css、user-todo、pcControl、pptxFidelity、input.css 死令牌）—— 本批净 **-1** 颜色字面量（注释去裸值 + 移除 fallback rgba），零新增违规。
- **开放项**：①group-panel-merge.spec B1 选择器红（他批遗留，留所属批修）；②`.stand/worktrees/tmp-basescan` 临时目录 Windows 句柄滞留未能即删（git 注册已清，目录惰性可手删）。
- **红线遵守**：主检出只读（仅经 git worktree 写 `.stand/worktrees/grp-name-input-shadow-20261223`）；不 push、不 tag、不改 VERSION、不合入 feat/base（不自合，留合入列车）；:6138 引擎零触碰（全夹具零宿主依赖，Playwright route 桩）；无凭据面。
