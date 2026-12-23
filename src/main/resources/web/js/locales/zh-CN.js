// zh-CN.js — Chinese (Simplified) locale for Nebflow

export default {
  // === index.html static text ===
  'html.lang': 'zh-CN',
  'card.imageFailed': '图片未能加载',
  'card.imageTicketFailed': '未能取得文件票据。',
  'card.imageFetchFailed': '图片获取失败。',
  'card.imageEmpty': '图片内容为空或无效。',
  'card.imageRetry': '重试',
  'card.imageProxyStatus': '代理取图失败 · HTTP {status}（{reason}）',
  'card.wideHint': '内容较宽 · 可左右滑动',
  'card.savedSource': '源文件已留存',
  'card.reviseHint': '点击查看留存源文件的完整路径，修改后可原地重新渲染',
  'card.copyPath': '复制路径',
  'card.copied': '已复制',
  'nav.newAgent': '新建智能体 — 添加一个新的对话智能体',
  'nav.settings': '设置 — 配置提供商、模型和偏好',
  'sidebar.sessions': '会话',
  'sidebar.newFolder': '新建文件夹 — 创建会话分组',
  'sidebar.toggle': '收起或展开会话栏 — 隐藏或显示左侧会话面板',
  'sidebar.edgeToggle': '展开或收起侧边栏',
  'sidebar.settingsTitle': '设置',
  'sidebar.folderDelete': '删除文件夹',
  'activity.files': '文件',
  'activity.userTodo': '待办',
  'activity.messages': '消息',
  'activity.contacts': '联系人',
  'panel.explorer': '文件浏览器',
  'panel.messages': '消息',
  // 用户待办（2026-12-23 作者令批）
  'usertodo.panelTitle': '待办',
  'usertodo.tabOpen': '待处理',
  'usertodo.tabDone': '已完成',
  'usertodo.tabCancelled': '已取消',
  'usertodo.emptyOpen': '暂无待办——bot 需要你做的事会出现在这里，也可以点「新建」自己写一条',
  'usertodo.emptyDone': '还没有已完成的待办',
  'usertodo.emptyCancelled': '还没有已取消的待办',
  'usertodo.loading': '加载中…',
  'usertodo.error': '待办加载失败',
  'usertodo.retry': '重试',
  'usertodo.new': '新建',
  'usertodo.newTitlePh': '要做什么？（一行标题）',
  'usertodo.newDetailPh': '说明：为什么需要你做、具体做什么（可选）',
  'usertodo.due': '截止',
  'usertodo.overdue': '已逾期',
  'usertodo.from': '来自',
  'usertodo.created': '创建于',
  'usertodo.session': '会话',
  'usertodo.taskLabel': '任务',
  'usertodo.complete': '完成',
  'usertodo.cancelItem': '取消待办',
  'usertodo.reopen': '重新打开',
  'usertodo.edit': '编辑',
  'usertodo.save': '保存',
  'usertodo.cancelEdit': '放弃',
  'usertodo.checkAria': '标记完成',
  'usertodo.expandAria': '展开或收起详情',
  'usertodo.badgeAria': '{n} 条待处理待办',
  'usertodo.mutateFailed': '操作失败，请重试',
  'panel.contacts': '联系人和设备',
  // diff 拆面板批（2026-10-22）：左栏「变更文件」面板（委托 diff 摘要条唤起）。
  'panel.diff': '变更文件',
  'panel.diffEmpty': '尚未打开 diff。点击委托交付消息上的变更摘要查看文件列表。',
  // 二次加载清剿批（2026-10-24）：diff 打开链的装载态 + 失败可见反馈（作者令
  // 「任何取数/渲染路径必须有 loading 态与失败可见反馈，禁止静默无响应」）。
  'panel.diffRendering': 'diff 渲染中…',
  'panel.diffOpenFailed': '看板打开失败——点行重试。',
  // 台账 #5496：按需回执 404 的用户可读降级（不暴露旁路/HTTP 等内部实现词）。
  'panel.diffUnavailable': '差异详情暂不可用',
  'panel.diffUnavailableHint': '文件差异内容目前不随会话同步到其他设备；如果这条消息就是在当前设备生成的，重新运行该任务即可。',
  // #27 Project 标签页 + Flow Map 标签页（方向调整：Canvas 标签页形态，参考 team 面板）
  'project.workspaceOpen': '开放',
  'project.workspaceReserved': '等待合并',
  'project.workspaceRunning': '工作中',
  'project.workspaceIdle': '空闲',
  'project.workspaceFrozen': '待手动恢复',
  'project.mergePhase.accepted': '已登记',
  'project.mergePhase.processing': '处理中',
  'project.mergePhase.paused': '已暂停',
  'project.mergePhase.checking': '检查中',
  'project.mergePhase.merging': '合并中',
  'project.mergePhase.validating': '验证中',
  'project.mergePhase.awaiting-user': '等待确认',
  'project.mergePhase.merged-cleanup-pending': '已合入，清理未完成',
  'project.mergePhase.completed': '已完成',
  'project.mergePhase.failed': '失败',
  'project.mergePhase.cancelled': '已终止',
  'project.mergePhase.reserved': '等待合并',
  'project.workspaceCleaning': '清理中',
  'project.workspaceClosedMerged': '已合并并关闭',
  'project.workspaceClosedRetained': '目录已清理，分支保留',
  'project.workspaces': '工作区',
  'project.branchMergeTitle': '分支与合入',
  'project.branchMergeAction': '合入',
  'project.branchMergeConfirm': '确认将 {branch} 合入 {target}？',
  'project.branchMergeApprovalSent': '已向作者发送确认卡（目标 {target}）',
  'project.branchMergeNeedsApproval': '受保护目标：已请求作者批准',
  'project.branchMergeEmpty': '暂无登记分支',
  'project.workspacesLoading': '读取工作区…',
  'project.noWorkspaces': '暂无受管理工作区',
  'project.title': '项目',
  'project.loading': '加载项目…',
  'project.workspace': '工作区',
  'project.openWorkspace': '在文件浏览器中打开',
  'project.workspaceOpened': '文件浏览器已切换到 {path}',
  'project.openWorkspaceFail': '打开工作区失败',
  'project.agentFile': 'AGENTS.md',
  'project.agentFileLabel': 'AGENTS.md',
  'project.agentFileOpen': '查看 / 编辑',
  'project.runningAgents': '运行中 agent',
  'project.idle': '空闲',
  'project.empty': '还没有项目',
  'project.emptyHint': '在任意 Bot 对话中直接让它帮你创建项目，或点击右上角「+」新建。',
  'project.emptyCta': '让 Bot 创建项目',
  'project.emptyCtaBot': '让 {bot} 创建项目',
  'project.emptyCtaHint': '点击后把指令预填到当前 Bot 对话输入框，不会自动发送。',
  'project.emptyCtaNoBotHint': '请先选择一个 Bot 对话，或直接点击右上角「+」新建项目。',
  'project.emptyPrefill': '帮我创建一个项目',
  'project.loadFail': '项目列表加载失败',
  'project.notMounted': '未挂载',
  'project.backToProjects': '返回项目列表',
  'project.noNodes': '暂无节点',
  'project.archive': '归档',
  'project.archiveTitle': '归档「{name}」',
  'project.archiveConfirm': '归档「{name}」？归档后不在任务面板显示，workspace 文件全部保留（零删除零移动）。',
  'project.archiveDone': '「{name}」已归档——不在任务面板显示（文件保留）',
  'project.archiveFail': '归档「{name}」失败',
  // 实时更新 + 载入/归档动画（tabrealtime 批 2026-09-17）：新卡「新」标记 + 两条
  // 屏幕阅读器播报（aria-live 状态行）。项目名/描述走 contentI18n，不在此重复。
  'project.new': '新项目',
  'project.createdAnnounce': '「{name}」已创建',
  'project.archivedAnnounce': '「{name}」已归档',
  // N2 project-tool 批（2026-10-06）：面板手动卸载（归档按钮）被 Project 工具
  // action="unmount" 工具面替代；播报镜像 archived（aria-live 状态行）。
  'project.unmountedAnnounce': '「{name}」已卸载——在飞任务已停，文件全部保留',
  // unmount-console 面板批 2026-11-02：取消加载/重新加载 + 已卸载分组。
  'project.unmountBtn': '取消加载',
  // gitviz-mvp 批 2026-11-19：卡头「Git 可视化」入口钮（次级面板：热力图/泳道树/操控面板，只读）
  'project.gitVizOpen': 'Git 可视化（只读）',
  'project.unmountTitle': '取消加载「{name}」？',
  'project.unmountInflight': '当前在飞工作：{chains} 条链、{nodes} 个节点、{sessions} 个会话——取消加载会先把它们全部停止。',
  'project.unmountConfirm': '确认后：「{name}」将从项目列表与 Agent 上下文中消失，不能再派活；本地文件全部保留（零删除）。',
  'project.unmountConfirmGo': '取消加载',
  'project.unmountFail': '取消加载「{name}」失败：{detail}',
  'project.unmountedGroup': '已卸载',
  // 作者令 2026-11-05 08:26：分组头的灰字解释句已删（铁律 8 重复说明 + 行为教学，
  // 标题已表达状态、「重新加载」钮已表达出路）。键 `project.unmountedGroupHint`
  // 随之成为孤儿键，整键摘除，不留死键。
  'project.unmountedRowTitle': '「{name}」卸载于 {at}（本地文件保留）',
  'project.remountBtn': '重新加载',
  'project.remounting': '正在重新加载…',
  'project.remountFail': '重新加载「{name}」失败：{detail}',
  'project.remountedAnnounce': '「{name}」已重新加载',
  // Project-panel右下角「+」钮 + 轻弹层（projcreate 批 · 乙案：提交 = 预填主输入框 + 聚焦，
  // 零新端点、零新增写面 —— 描述框只收一段描述，不设路径/名称字段：乙案前端不写盘，
  // 放一个前端无从校验的路径框 = 假控件；路径由 Nebula 侧 ProjectCreate 自带路径面板解析）。
  'project.createOpen': '新建项目',
  'project.createTitle': '新建项目',
  'project.createDescLabel': '项目描述',
  'project.createDescPlaceholder': '描述这个项目要做什么——Agent会根据这段描述来分配任务到项目。',
  'project.createDescCount': '{n}/500',
  'project.createSubmit': '创建项目',
  'project.createCancel': '取消',
  'project.createDescRequired': '请填写项目描述（Agent 会根据它分配任务）',
  'project.createDescTooLong': '描述超过 500 字，请缩短到 500 字以内。',
  // 🔴 以下 6 条 = projcreate-redesign 批（作者 2026-09-24 裁定 D2(b)+D4）的 **C1 增补候选**：
  //    路径槽（选择器形态）+ 直连提交的新失败态。**待作者过目后由 sink 定稿**。
  'project.createWorkspaceLabel': '工作区路径',
  'project.createWorkspacePick': '选择路径…',
  'project.createWorkspaceNone': '未选择路径',
  'project.createWorkspaceRequired': '请先选择工作区路径。',
  'project.createWorkspacePickFail': '目录浏览器加载失败，请重试。',
  'project.createPending': '正在创建…',
  'project.createFailGeneric': '创建失败，请重试。',
  // 🔴 以下两条**被取代**（作者 2026-09-24 裁定 D2(b) 直连落地后调用点归零：
  //    `createPrefill` 的用途是「把描述拼成一句发给管家的话」；`createInputUnavailable`
  //    是转发路径独有的「没找到聊天输入框」失败态）。本批**保留键位、不动字节**，
  //    仅登记调用点 = 0（键面清理不在本批写面）。
  'project.createInputUnavailable': '没找到聊天输入框，描述未能填入。',
  'project.createPrefill': '帮我创建一个项目。项目描述：{desc}',
  // 提交成功提示：**已登记但本批默认不启用**（沿既有空态 CTA 语义——填进去 + 聚焦
  // 本身就是反馈；键位先留着，日后确无反馈感再启用）。故本文件无该键的调用点。
  'project.createPrefilled': '描述已填入输入框，按发送即可创建。',
  // === ui-device-faces 批（2026-10-10）：面A 创建项目「存放设备」+ 面C 项目卡设备徽标 ===
  // 文案逐字对齐设计稿（/tmp/nebflow-coldstart/general/proto-device-agnostic/
  // 20261010_002900_neblink-stage1-ui-faces-design.md §1/§3）。
  'project.deviceLabel': '存放设备',
  // 平级设计语言（作者 2026-10-30「所有设备是平等的」）：self 回退显示名中性化
  // （花名册可得时按钮/菜单一律显示设备本名，此键仅作未拉取花名册时的兜底）。
  'project.deviceSelf': '这台设备',
  'project.deviceOfflineTag': '离线',
  'project.deviceMenuFoot': '设备来自 NebLink 网络；离线设备不可选，上线后自动出现。',
  // 远端选中提示行：按存放关系陈述、不点名「本机」（平级设计语言；作者令「仅登记指针」）。
  'project.createDeviceHintline': '项目将存放在 {device}，由该设备执行；仅登记指针，文件按需查看。',
  // self 选中提示行（同一行位、同一句式，无指针从句——事实差异，非设备分级）。
  'project.createDeviceHintlineSelf': '项目将存放在 {device}，由该设备执行。',
  // picker-device-switch 批（2026-10-30）：选择器内设备切换回写与「存放设备」不一致时拒收。
  'project.createDeviceMismatch': '所选路径与存放设备不一致（面板内切过设备），请重新选择。',
  'project.createWorkspaceLabelRemote': '工作区路径（{device} 上）',
  'project.createWorkspacePickRemote': '在 {device} 上选择路径…',
  'project.createRemotePending': '正在 {device} 上创建（约数秒）',
  'project.createStep1': '校验设备',
  'project.createStep2': '校验目录',
  'project.createStep3': '写脚手架',
  'project.createStep4': '落项目定义',
  'project.createErrRetry': '重试',
  // 平级设计语言：动作文案中性化（原「换成本机」点名本机）。
  'project.createErrSwitchLocal': '改用这台设备',
  'project.createErrSwitchDevice': '换一台设备…',
  'project.devBadgeTitle': '远端项目 · 设备 {device} · 路径 {path}',
  'project.devBadgeOfflineTitle': '远端项目 · 设备 {device}（离线）· 路径 {path}',
  // 台账 #920（2026-10-27）：device 存储值兜底徽标（origin 缺席 ⇒ 无 path 段）
  'project.devBadgeDeviceTitle': '远端项目 · 设备 {device}',
  'project.devBadgeDeviceOfflineTitle': '远端项目 · 设备 {device}（离线）',
  // 台账 #920（2026-10-27）：面板侧描述写穿（描述行恒渲染 + 就地编辑）
  'project.descLabel': '描述',
  'project.descEmpty': '未设置描述',
  'project.descEdit': '编辑描述',
  'project.descPlaceholder': '一句话描述该项目（措辞会用于任务分配）',
  'project.descSave': '保存',
  'project.descCancel': '取消',
  'project.descSaved': '「{name}」描述已更新',
  'project.descSaveFail': '描述保存失败（{detail}）',
  'flowmap.fail': '失败',
  'flowmap.done': '已完成',
  'flowmap.st.cancelled': '已取消',
  'flowmap.archive.taskLabel': '任务',
  'flowmap.archive.resultLabel': '结果',
  'agentFile.hint': '此文件是项目工作区根的 agent 指令（AGENTS.md），可编辑并保存。',

  // === Friends & messages (A2A) ===
  'contacts.searchPlaceholder': '用户名 / 邮箱',
  'contacts.notFound': '未找到该用户',
  'contacts.addFriend': '加好友',
  'contacts.self': '这是你自己',
  'contacts.sendMessage': '发消息',
  'contacts.outgoingPending': '等待对方处理',
  'contacts.alreadyRequested': '已申请过，等待对方处理',
  'contacts.respondRequest': '回应请求',
  'contacts.unblock': '取消拉黑',
  'contacts.newFriends': '新的朋友',
  'contacts.noRequests': '暂无好友请求',
  'contacts.accept': '同意',
  'contacts.decline': '拒绝',
  'contacts.accepted': '已添加',
  'contacts.declined': '已拒绝',
  'contacts.sentRequests': '我发出的',
  'contacts.empty': '暂无联系人，搜索用户名或邮箱添加',
  'contacts.verifyMessagePlaceholder': '发送验证消息（可选）',
  'contacts.ariaRequests': '{n} 个好友请求',
  'contacts.menuDelete': '删除好友',
  'contacts.menuBlock': '加入黑名单',
  'contacts.menuUnblock': '移出黑名单',
  'contacts.menuTrust': '信任此好友',
  'contacts.menuUntrust': '取消信任',
  'contacts.blocked': '已拉黑',
  // ⑦ 好友备注（2026-09-12 批）：入口仅一处 = 好友行右键菜单 → 行内编辑。
  'contacts.menuSetRemark': '设置备注',
  'contacts.remarkPlaceholder': '备注（留空清除）',
  'contacts.remarkHint': 'Enter 保存 · Esc 取消 · 留空清除备注',
  // ── 件一（2026-11-02）：好友/群 Profile 双描述面 ─────────────────────────
  'profile.open': '查看资料',
  'profile.friendTitle': '好友信息',
  'profile.groupTitle': '群资料',
  'profile.close': '关闭',
  'profile.deleteBot': '删除 Bot',
  'profile.deleteFriend': '删除好友',
  'profile.save': '保存',
  'profile.saved': '已保存',
  'profile.sendMessage': '发消息',
  'profile.accountLabel': '账号',
  'profile.friendBadge': '好友',
  'profile.groupBadge': '群聊',
  'profile.deviceBadge': '设备',
  'profile.deviceTitle': '设备资料',
  'profile.deviceNameLabel': '设备名称',
  'profile.devicePlatformLabel': '平台',
  'profile.deviceDescLabel': '设备说明',
  'profile.deviceDescPlaceholder': '给这台设备写个说明（留空清除）',
  'profile.online': '在线',
  'profile.offline': '离线',
  // 三点入口批（2026-11-05，作者令「里面……还要有搜索聊天记录……然后就是消息
  // 免打扰的 toggle，然后就是顶置的 toggle」）：三条新行的文案。
  //  · searchMessages = 复用主对话同一张搜索面板的入口行；
  //  · muteLabel / pinLabel = 两个共享开关（nb-toggle）的行标签。
  'profile.searchMessages': '搜索聊天记录',
  'profile.muteLabel': '消息免打扰',
  'profile.pinLabel': '置顶聊天',
  'profile.friendRemarkLabel': '我的备注',
  'profile.friendRemarkPlaceholder': '我给对方起的备注（留空清除）',
  'profile.friendBioLabel': '自我介绍',
  'profile.friendBioPlaceholder': '对方的自我介绍（留空清除）',
  'profile.groupRemarkLabel': '我的群备注',
  'profile.groupRemarkPlaceholder': '我给这个群起的备注（留空清除）',
  // 群介绍两键已随 pf 群面退役（群资料单面板批 2026-12-20）：面板内介绍文案单源
  // `messages.groupAnnouncement`（群公告），检索命中分类同取该键（socialSearchCore）。
  // 云同步徽标三态（profile-sync 徽标批 2026-11-06 作者令 3(a)）：写死的
  // 「本地缓存·未同步」徽标退役，改读 GET /api/profile/sync-status
  // （ProfileSync.status）真数据源，开面 / 保存后 / profileDescriptionsChanged
  // 帧三拍刷新。诚实优先：无外推成功证据绝不画「已同步」。
  'profile.sync.synced': '已同步',
  'profile.sync.syncing': '待同步',
  'profile.sync.localOnly': '仅本地',
  'profile.friendNote': '备注只存在本机；自我介绍与群介绍的上游同步接口尚未提供，当前为本机缓存。两者都已纳入搜索。',
  'profile.groupNote': '我的群备注只存在本机；群介绍的上游同步接口尚未提供，当前为本机缓存。两者都已纳入搜索。',
  'contacts.deleteTitle': '删除好友',
  'contacts.deleteConfirm': '删除后，将解除与 {name} 的好友关系，聊天记录保留。',
  'contacts.blockTitle': '加入黑名单',
  'contacts.blockConfirm': '加入黑名单后，将不再收到 {name} 的消息与好友请求。',
  'contacts.searching': '搜索中…',
  'contacts.notFoundHint': '对方可能尚未设置用户名，或输入有误',
  'contacts.cancelVerify': '取消',
  'contacts.alreadyFriends': '已是好友',
  'contacts.searchError': '搜索失败，请重试',
  'contacts.searchAuthError': '登录已失效，请重新登录',
  'contacts.neblinkOff': '设备互联未启用，暂无法使用好友功能',
  'contacts.listError': '好友列表加载失败',
  'contacts.requestsError': '好友请求加载失败',
  'contacts.retry': '重试',
  // 群组一期（friendgroups 客户端腿）：建群/群邀请（契约 = 主卡案1② + A-4）。
  'contacts.createGroup': '发起群聊',
  'contacts.createGroupTitle': '发起群聊',
  // 统一面板批（2026-11-06）：顶栏返回圆钮的读屏/悬浮文案（原右上 X 无文案面）。
  // 手机面板顶栏单源批（2026-11-30）：共享工厂 panelHeader.js 的返回键文案
  // （原各页自取 '返回'，随顶栏 DOM 单源一并收编为通用键）。
  'nav.back': '返回',
  'contacts.createGroupName': '群名称',
  // 建群面板骨架四段（2026-09-16 视觉重做）：输入区示例占位 / 列表区章节标签 /
  // 空态引导。三键与 en 同批落地（禁死键）。
  'contacts.createGroupNameHint': '例如：项目讨论组',
  'contacts.createGroupMembers': '选择成员',
  'contacts.createGroupEmpty': '暂无可邀请的好友，先在「新的朋友」里添加好友',
  'contacts.createGroupNameRequired': '群名称不能为空',
  'contacts.createGroupSelected': '已选 {n} 人',
  'contacts.createGroupCap': '群成员最多 50 人',
  'contacts.createGroupSubmit': '创建',
  'contacts.groupInvites': '群邀请',
  'contacts.groupInviteFrom': '{name} 邀请你加入群聊',
  'messages.empty': '暂无会话',
  // 会话列表**取数失败态**（empty-state-must-not-lie 批 2026-11-05）。🔴 与上面那条
  // 空态文案是**两个不同事实**，禁互相顶替：`messages.empty` 只在「服务端明确答复
  // 确实没有会话」（200 + `[]`）时出现；取数失败（非 2xx / 超时 / 解析失败）走本键
  // ⇒ 错误态 + 重试键。文案纪律 = 自解释铁律 8：只写状态事实（加载失败），下一步
  // 动作由重试键本身承载，不写「请检查网络连接」这类排查教学。
  'messages.listLoadFailed': '会话列表加载失败',
  'messages.retry': '重试',
  // #5156 切换控制台加载态（清空上一控制台内容后等待目标设备接入）。
  'console.switching': '正在切换到目标控制台…',
  'console.switchSlow': '目标控制台暂时没有响应，请确认该设备在线',
  'console.switchRetry': '重试连接',
  // 会话列表**本地优先**的两条状态文案（本地优先批 2026-12-14）。与上面两条
  // **互不顶替**：`messages.empty` = 服务端明确答复没有会话；`messages.listLoadFailed`
  // = 一行都拿不到；这两条 = **有行可看**但同步不上/久未同步 —— 行的可见性不变，
  // 只把状态如实说出来（词面纪律：不出现「快照 / 上游 / 委托」这类实现词）。
  'messages.syncOffline': '连接不上服务器，显示的是本机记录',
  'messages.syncStale': '上次同步：{when}',
  'messages.archive': '归档',
  'messages.archivedSessions': '已归档会话',
  'messages.archivedEmpty': '暂无已归档会话',
  'messages.restore': '恢复',
  'messages.delete': '删除',
  'messages.back': '返回',
  'messages.openArchive': '已归档会话',
  // #5140: archive panel's "Recently deleted" section (7-day TTL).
  'messages.trashTitle': '已删除',
  'messages.trashEmpty': '暂无已删除会话',
  'messages.trashRemainingDays': '剩余 {n} 天',
  'messages.trashRemainingHours': '剩余 {n} 小时',
  'messages.trashExpiring': '即将删除',
  'messages.trashDeleteBotTitle': '删除 {label} 的聊天记录？',
  'messages.trashDeleteBotDesc': '会话移至归档面板「已删除」，7 天内可恢复；Bot 本身不变。',
  'messages.trashDeleteTempTitle': '删除会话 {label}？',
  'messages.trashDeleteTempDesc': '会话移至归档面板「已删除」，7 天内可恢复，到期后永久删除。',
  // 🔴 `systemNowFriends` = **好友接受流程**的语境（唯一合法消费点 =
  // messages.js `onFriendEvent` 的 `friend_accepted` 分支）⇒ 下条群语境键是
  // **拆键**产物（2026-09-16 作者令「入群提示还是：你们已成为好友，这不对」：
  // 原 `summaryOf` kind-blind，群行空态套上了上面这条好友文案）。
  // 两键与 en **同批**落地（禁死键），消费点 = messages.js `groupSummaryEmpty`
  // 单点 —— **事件腿在前**（`groupEventText`，见下方事件键族），这两条是它的回落两态
  // （群名在场 / 缺席；缺席不造值、不拼重复占位）。
  'messages.systemNowFriends': '你们已成为好友',
  'messages.groupNoMessagesNamed': '群聊「{name}」暂无消息',
  'messages.groupNoMessages': '群聊暂无消息',
  // 群事件成员名（作者 2026-09-16 方向令「『{成员名} 加入了群聊』须带成员名」）：
  // 消费点 = messages.js `groupEventText` 单点（群行空态摘要），数据源 = 群行加性键
  // `latestEvent`（正典 §2.4；六 kind 闭集）。🔴 显示名**只有一个来源** = 服务端
  // `display_name`（`{name}` = `subject.name`、`{actor}` = 邀请人 `actor.name`）；禁猜名。
  // 中英**同批**落地（`i18n.js` 缺键回落 = 返回键名本身 ⇒ 单侧落地即渲染裸键名）。
  'messages.groupEventCreated': '{name} 创建了群聊',
  'messages.groupEventJoined': '{name} 加入了群聊',
  'messages.groupEventInvited': '{actor} 邀请了 {name}',
  'messages.groupEventLeft': '{name} 退出了群聊',
  'messages.groupEventRemoved': '{name} 被移出群聊',
  'messages.groupEventRoleGranted': '{name} 成为了群管理员',
  'messages.groupEventRoleRevoked': '{name} 被取消了群管理员',
  // ── 群聊 Bot · 批3 前端（2026-12-14，任务 #4779；消费点 = messages.js /
  // friendGroups.js / chat/groupAskCard.js）─────────────────────────────────
  // 作者槽（群窗入站 Bot 行，fm-msg-sender-bot）：
  'messages.groupBotAuthorOwner': '{name} 的 Bot',
  // 作者槽徽标（作者裁定 2026-12-14 14:04：写「Bot」，与列表「{name} 的 Bot」/
  // 成员面板「群 Bot」同词；专用键 = 只作用本徽标，mentionKindLabel('bot') 单源
  // 不动 —— @提及选择器等面维持原叫法）：
  'messages.groupBotBadge': 'Bot',
  // 群设置抽屉 Bot 区（friendGroups.js botSec）：
  'messages.groupBotsTitle': '群 Bot',
  'messages.groupBotCreator': '创建者 {name}',
  'messages.groupBotHostOnline': '托管设备在线',
  'messages.groupBotHostOffline': '托管设备离线',
  'messages.groupBotPending': '待批准',
  'messages.groupBotApproved': '已批准',
  'messages.groupBotApprove': '批准',
  'messages.groupBotApproveDone': '已批准该 Bot',
  'messages.groupBotRemove': '移出',
  'messages.confirmGroupBotRemove': '移出后「{name}」将不再读取本群消息。确定移出？',
  'messages.groupBotRemovedDone': '已移出该 Bot',
  // 群聊配置面板（#4810 阶段 2 · 2026-12-18）：加 Bot 入口 / 候选 / 申请 / 拒绝。
  'messages.groupBotAdd': '添加 Bot',
  'messages.groupBotEmpty': '群里还没有 Bot',
  'messages.groupBotNoOwnBots': '你名下暂无可用 Bot',
  'messages.groupBotDisplayName': '群内显示名',
  'messages.groupBotDisplayNamePlaceholder': '输入该 Bot 在群内的显示名',
  'messages.groupBotApply': '申请入群',
  'messages.groupBotApplyDone': '已提交申请，等待群主或管理员批准',
  'messages.groupBotAutoApproveDone': '已添加并批准该 Bot',
  'messages.groupBotServerNotReady': '服务端未就绪，请稍后再试',
  'messages.groupBotNameTaken': '该名称已被群内其他 Bot 使用',
  'messages.groupBotAlreadyIn': '该 Bot 已在群内或已有待批准申请',
  'messages.groupBotNameRequired': '请填写群内显示名',
  'messages.groupBotReject': '拒绝',
  // Bot 群事件行（groupBotEventText；数据源 = 群行加性键 latestBotEvent）：
  'messages.groupEventBotJoined': '{owner} 的 Bot「{name}」加入了群聊，可读取本群消息',
  'messages.groupEventBotJoinedNoActor': 'Bot「{name}」加入了群聊，可读取本群消息',
  'messages.groupEventBotRemoved': 'Bot「{name}」被移出了群聊',
  // 群内问题卡（chat/groupAskCard.js；复用 .option-* 全局类族）：
  'messages.groupAskSubmit': '提交',
  'messages.groupAskFreeInput': '输入你的回答…',
  'messages.groupAskAnswerJoin': '、',
  'messages.groupAskConflict': '该题已被他人先答',
  'messages.groupAskConflictBy': '该题已被「{name}」先答',
  'messages.groupAskEarlySend': '提前送回',
  'messages.groupAskEarlySendFailed': '提前送回失败，请重试',
  'messages.groupAskClosedSent': '已送回',
  'messages.groupAskClosedExpired': '已失效',
  // ── 群聊 Bot 批2（台账 #5768，2026-12-22）新增键 ─────────────────────────
  'messages.groupJumpBotSession': '打开 Bot 会话',
  'messages.groupCardUntitled': '未命名卡片',
  'messages.groupCardLoadFailed': '卡片内容加载失败',
  'messages.forwardToAgent': '转发给 agent',
  'messages.forwarded': '已转发给 agent',
  'messages.forwardToast': '已加入输入框，可附言后发送',
  'messages.forwardNoSession': '请先在主界面打开一个会话，再转发消息',
  // ── msgmenu 一期（客户端，作者 2026-09-18 19:2x 四答）新增键 ──────────────
  // 🔴 本批硬禁删除/撤回 ⇒ **禁**在此新增 `messages.delete*` / `messages.recall*`
  //    一类键（含「删除」「撤回」字样），一行都不写。
  'messages.quote': '引用',
  // 被引消息不在当前已载窗口（跳转未实现 ⇒ 只做降级显示）：摘要仍在信封里，此处只标缺失。
  'messages.quoteUnavailable': '原消息不可用',
  'messages.quotePlaceholder': '原始消息',
  // quotejump 批（跳转「必须可跳」）：引用块的**按钮语义**可访问名（含被引摘要文本）。
  // 无跳转实现/坐标不可得时该属性不挂（`paintJumpAffordance` 单点）。
  'messages.quoteJumpAria': '跳转到被引消息：{text}',
  // ── quote-message 一期（主聊天区消息右键引用，spec §6 清单）新增 9 键 ──────
  'chat.quoteJumpHint': '跳转到被引消息',
  'chat.quoteDeleted': '原消息已删除',
  'chat.quoteSenderMe': '我',
  'chat.quoteTypeImage': '[图片]',
  // 叠卡单张引用批（2026-11-02 作者令「让叠卡的图片可以分开引用」）：引用牌上的
  // 位置标注 —— 同一叠卡内不同张的引用牌靠它彼此可区分。
  'chat.quoteImagePos': '第 {n}/{total} 张',
  'chat.quoteTypeFile': '[文件]',
  'chat.quoteTypeTool': '[工具]',
  'chat.quoteTypeAsk': '[提问]',
  // ── 多选引用批（2026-11-22 作者令「还有支持 多选引用 现在引用两个还做不到」）────
  // 引用态非空时的**同一条消息**菜单项/动作名（再点 = 取消该条）。
  'messages.unquote': '取消引用',
  // 紧凑引用牌（选中 ≥2 条自动缩小的图标 chip）上的**短名**：按引用来源角色给
  // 定长词，绝不靠 CSS 省略号截断（放不下的用缩略 + title，见 input.css 同名段）。
  'chat.quoteShortAgent': 'Agent',
  'chat.quoteShortTool': '工具',
  'chat.quoteShortAsk': '提问',
  'chat.quoteShortImage': '图片',
  'chat.quoteShortFile': '文件',
  // 紧凑引用牌的可访问名：顺序号 + 短名（读屏可辨「这是第几条引用」）。
  'chat.quoteCompactAria': '引用 {n}：{name}',
  'chat.quoteCompactOpenAria': '回看原消息：{name}',
  'chat.quoteCompactHint': '点击回看原消息',
  // composer-quote-attachment-unify 批（作者令 2026-12-12）：「引用携带的附件」成组的
  // 可访问名（组容器 role=group 的 aria-label；件名不在此，逐件进 title/aria-label）。
  'att.quoteAtts': '引用携带的附件',
  // 引用态条数上限（MAX_PENDING_QUOTES）触顶提示。
  // ── msgchip 批（消息身份牌带短名引用，作者令 2026-11-01）新增键 ─────────────
  'chat.msgTokenChipHint': '查看原消息',
  'chat.msgTokenUnresolved': '引用未能解析',
  'chat.msgTokenPopTitle': '原消息',
  'chat.msgTokenUnreachable': '原消息不可达',
  'chat.msgTokenLoading': '读取中…',
  'chat.msgTokenExpand': '展开',
  'chat.msgTokenCollapse': '收起',
  // ── msgchip-provenance 批（2026-11-01 作者令「msg 牌剥渠道前缀」）：附件指示 ──
  // 牌窗正文剥掉附件路径指针行后，改由这条简短指示承载「这条消息带附件」这一事实
  // （不显示路径/文件名噪声）。{n} = 附件件数。
  'chat.msgTokenAttachNote': '含 {n} 个附件',
  // ── delegate-ref-card 批（2026-12-05 作者令「在消息里引用 delegate，点开看任务与状态」）──
  // 状态文案严格一对一映引擎 wire 值（running/interrupted/…）：前端只换文案，不推状态。
  'chat.delegateRefHint': '查看这次 delegate',
  'chat.delegateRefCardTitle': 'Delegate 详情',
  'chat.delegateRefLoading': '读取中…',
  'chat.delegateRefUnresolved': '引用未能解析',
  'chat.delegateRefMissRecordGone': '该 delegate 记录已不存在（已清理或从未派发）',
  'chat.delegateRefMissUnreachable': '暂时读不到该 delegate（引擎不可达，稍后再点）',
  'chat.delegateRefStatusRunning': '运行中',
  'chat.delegateRefStatusInterrupted': '运行中断（本实例无活体）',
  'chat.delegateRefStatusRestarting': '重启中',
  'chat.delegateRefStatusCompleted': '已完成',
  'chat.delegateRefStatusCompletedNotes': '已完成（备注 {n} 条）',
  'chat.delegateRefStatusPartial': '部分完成',
  'chat.delegateRefGitClosureNote': 'git 收尾：外部执行器不执行；如由派发会话代提交，完成报告注明提交者通道（谁 / 何时 / 哪个提交）',
  'chat.delegateRefStatusFailed': '失败',
  'chat.delegateRefStatusCancelled': '已取消',
  'chat.delegateRefStatusReadyMerge': '待合并',
  'chat.delegateRefStatusStandby': '待命',
  'chat.delegateRefStatusBlocked': '阻塞',
  'chat.delegateRefStatusUnknown': '状态未知（任务行已清理）',
  'chat.delegateRefBrief': '任务内容（brief 原文）',
  'chat.delegateRefBriefCleared': '任务行已清理——brief 原文不可达，只剩记录与状态',
  'chat.delegateRefArchived': '记录已归档（历史窗；状态为归档时的终态读数）',
  'chat.delegateRefExpand': '展开全文',
  'chat.delegateRefCollapse': '收起',
  'chat.delegateRefExecutor': '执行器',
  'chat.delegateRefProject': '项目',
  'chat.delegateRefTaskNo': '任务号',
  'chat.delegateRefStarted': '开始时间',
  'chat.delegateRefFinished': '完成时间',
  'chat.delegateRefContinuation': '续做地址',
  'chat.delegateRefLastResult': '最近结果',
  'chat.delegateRefFailReason': '失败原因',
  // 片 2：卡片说明（小模型标题/一句话说明）的三个状态 —— 生成中 / 失败降级 / 开关关闭。
  'chat.delegateRefDigestLabel': '卡片说明',
  'chat.delegateRefDigestPending': '卡片说明生成中…',
  'chat.delegateRefDigestFailed': '说明生成失败——已降级为 brief 首行 + 执行器名',
  'chat.delegateRefDigestOff': '说明生成已关闭——本次不调用小模型',
  'messages.multiSelect': '多选转发',
  'messages.selectedCount': '已选 {n} 条',
  'messages.selectItem': '选择消息',
  'messages.forward': '转发',
  'messages.selectExit': '退出',
  'messages.explain': '解释',
  // ── forward-generalize 批 1（作者 2026-12-12 裁定 3）：D7 转发窗口退役 ──────────
  // 随 D7 面板整条退役的 16 个键（逐条转发 / 合并转发 / 转发到 / 单聊 / 群聊 /
  // 留言占位 / 未选择 / 发送 / 取消 / 移除 chip / 无可转目标 / 无可转消息 / 已转发 N
  // 条 / 跳过 N 条 / N 条失败）已删除 —— **不留死键**（文本原文在 Git 历史里）。
  // 现役转发文案全部归 `forwardPicker.*`（模式、计数、错误）。同一条硬禁仍在：
  // 禁删除/撤回键（含「删除」「撤回」字样），一行都不写。
  'messages.copied': '已复制',
  'messages.copyFailed': '复制失败',
  // B+C 批 · 方案 B（不可恢复标记的**文案**半边）：{n} = 无法恢复的附件数。
  'messages.queueAttachUnrecoverable': '{n} 个附件因页面刷新无法恢复，请重新添加',
  'input.historyAttachLost': '历史记录里有 {n} 个附件的内容已不在本机，请重新添加',
  // attach-split 批（2026-10-24 现场事故修复）：服务端超限帧有声拒绝（messageTooLarge
  // 回执）的用户可见文案 —— {size}/{limit} = 实测帧 MB / 服务端上限 MB。
  'send.messageTooLarge': '这条消息（约 {size} MB）超过投递上限 {limit} MB，未被发送——请减少附件数量后重发',
  'send.uploadFailedRetry': '部分文件上传失败，请重试或移除失败文件后再发送',
  'messages.trusted': '已信任',
  'messages.trustedHint': '已开启信任：新消息将自动转发给 agent',
  'messages.loading': '加载中…',
  // ⑩ 消息流状态行（消息区永不为空）：冷路径回包为空 ⇒ 空态（不是永远转圈）。
  'messages.noMessages': '暂无消息',
  // 冷路径**取数失败** ⇒ 错误态（empty-state-must-not-lie 同族纪律：失败不许伪装成空态）。
  'messages.flowLoadFailed': '消息加载失败，请重进会话重试',
  'messages.attachUnsupported': '好友窗暂无附件发送入口（附件可正常接收与下载）',
  // attachcl 批（2026-09-16）：**发送面**上传卡文案（与上面「接收面」的 attach* 文案
  // 同族但**不共用键**——接收态「上传中，暂不可下载」与本处「我方上传进度」是两件事）。
  // 进度文案的 `{pct}` 由**真实分块确认**推导（禁假进度）；失败/取消文案一律写清
  // 「未发送」（fail-closed 可见，禁静默）。
  'messages.attachProgress': '上传中 {pct}%',
  // 2026-12-16 上传 99% 卡死批：字节已发完、等待服务端确认/落盘/提交的阶段标签
  // （环内短文案；与 `messages.attachProgress` 的百分比阶段互斥）。
  'messages.attachFinalizing': '确认中',
  // 🔴 `messages.attachSending`（「正在发送」，imgmsg 批 2026-09-18 决策点 ④ 加性键）已按
  //    sendstate 批作者设计令**删除**：其唯一消费者 = quiet 上传卡的发送中条幅，该条幅已
  //    **整条退场**（装配点 `js/attachUpload.js::uploadCardEl` 不再出卡）⇒ 全仓零引用
  //    （`grep -rn "messages\.attachSending'"` 于 js/ 与 tests/ 零命中）。禁回填死键。
  'messages.attachSent': '已发送',
  'messages.attachFailed': '上传失败，未发送',
  'messages.attachCancel': '取消',
  'messages.attachCancelled': '已取消，未发送',
  'messages.attachCancelledRest': '已取消，未上传',
  'messages.attachNotSentRest': '未上传（前一件失败）',
  'messages.attachSendFailed': '上传已完成但消息发送失败，请重试',
  'messages.attachNoFiles': '没有可发送的文件',
  'messages.attachEmptyFile': '{name} 是空文件（0 字节），未发送',
  // 4b 腿 A-2：附件卡片文案（§B.7 三态可判读；「已过期」与「下载失败」**必须**分得开）
  'messages.attachDownload': '下载',
  'messages.attachUnavailable': '无文件来源，无法下载',
  'messages.groupDownloadUnavailable': '部分文件无来源，无法整组下载',
  'messages.attachExpired': '附件已过期',
  'messages.attachUploading': '上传中，暂不可下载',
  'messages.attachUnreadable': '附件状态不可判读，暂不可下载',
  'messages.attachUnnamed': '未命名附件',
  // 手机端下载落点提示（mobile-download 批 2026-11-18 · 作者令「手机端的下载我不知道
  // 存哪去了」）。复用既有通知栈（window.__showToast）呈现，零新提示样式。
  'download.sharedToAlbum': '已打开系统分享面板 · 选「存储到照片」即入相册',
  'download.sharedToFolder': '已打开系统分享面板 · 选「存储到文件」可指定保存位置',
  'download.landedIosFiles': '已下载 · iPhone 上存于「文件」App ›「下载」',
  'download.landedBrowserDir': '已下载到浏览器下载目录',
  // 附件预览（作者令 2026-09-15）：卡片可点面的无障碍名 + 两条**可见**降级文案。
  'messages.attachPreview': '预览',
  'messages.attachPreviewUnsupported': '暂不支持预览该类型：{name}',
  'messages.attachPreviewFailed': '预览失败，请重试',
  'messages.agentBadge': 'Agent 代发',
  // 群组一期（friendgroups 客户端腿）。🔴 agent 徽章文案**收敛为一值**（作者
  // 2026-09-16 决策卡 F1：全站统一为通用「Agent 代发」徽章）：原 `agentBadge`
  // `Agent 代发` 与 `agentGroupBadge` `由 Agent 发` 二值并存 ⇒ 后者已删（主对话面 /
  // 好友面 / 群面 / 列表摘要前缀四处同取 `messages.agentBadge`；禁死键）。
  'messages.draftTag': '[草稿]',
  'messages.groupUntitled': '群聊',
  'messages.memberCount': '{n} 名成员',
  // 群资料单面板批（2026-12-20，方案①）：Hero 副题「N 名成员 · M 个 Bot」（M = 名册
  // active Bot 数；名册不可用 ⇒ 退回上一行单段，不对未知清单伪造 0）。
  'messages.memberCountWithBots': '{n} 名成员 · {m} 个 Bot',
  // FIX-1 / S3（群 @ 优化 2026-12-20）：@ 弹层与本面板使用提示、未命中解释卡文案。
  'messages.groupMentionHint': '输入框打 @ 可提及 Bot',
  // #5883（作者令 2026-12-22）：候选域 = 本群 Bot + 本群成员 ⇒ 标题不再写死「Bot」。
  'messages.groupMentionTitle': '本群可 @ 的成员与 Bot',
  'messages.pendingServer': '待服务端',
  'messages.groupBotPendingCount': '待批准 {n}',
  // S3 未命中就地解释卡（右对齐系统卡；消息照发后挂出，纯本地呈现不落持久层）。
  'messages.groupMentionMiss': '没有叫「{name}」的群 Bot',
  'messages.groupMentionMissNote': '消息已发送，但不会触发任何 Bot',
  'messages.groupMentionMissPrefix': '本群可 @：',
  // 方案 A（2026-12-20 追加范围 · GBP-REQ-006「原会话只读」红线）：Bot 入群后原
  // 1:1 会话的只读跳转条 + 流内系统卡文案。
  'messages.botGroupStandingBy': '{bot} 在「{group}」待命',
  'messages.botGroupReadonlyHint': '此会话已只读 · 点按前往群里 @ 它',
  // 群资料单面板批（2026-12-20，方案①）：`messages.groupSettings` 死键已删——
  'messages.groupChatName': '群聊名称',
  'messages.groupAnnouncement': '群公告',
  'messages.groupAnnouncementPlaceholder': '写一条群公告（最多 64 字）',
  'messages.groupRenamed': '群名已更新',
  'messages.groupMembers': '群成员',
  'messages.roleOwner': '群主',
  'messages.roleAdmin': '管理员',
  'messages.roleMember': '成员',
  // 「添加成员」入口（决策卡 C/D/G/H）：文案 = 动作本身（原「邀请好友」是候选源，
  // 语义 ≠ 动作 ⇒ 该键已删，禁死键）。
  'messages.groupAddMember': '添加成员',
  'messages.groupInviteSend': '发出邀请',
  'messages.groupInvitedPending': '邀请已发出，待对方确认',
  'messages.groupInviteFailed': '{n} 个邀请发送失败',
  // 设 / 撤管理员（决策卡 ①：owner 专属；正典 §B.2 幂等路由）
  'messages.groupSetAdmin': '设为管理员',
  'messages.groupRevokeAdmin': '撤销管理员',
  'messages.groupAdminSet': '已设为管理员',
  'messages.groupAdminUnset': '已撤销管理员',
  'messages.groupKick': '移出群聊',
  'messages.groupKickedDone': '已移出群聊',
  // 「被移出」事件文案（消费点 = `friendGroups.groupErrToast` 的 `not_member`
  // 分支 `:73`）。2026-09-16 现读该键**在两侧缺席** ⇒ 该 toast 此前渲染裸键名
  // `messages.groupKicked`（`i18n.js:28` 缺键回落 = 返回键名本身）。本批同族补齐，
  // 中英同批（禁单语新增）。
  'messages.groupKicked': '你已被移出群聊',
  // 移除成员的确认文案**补后果句**（决策卡 D：对齐退群 / 解散文案口径 ——
  // 原文案只说「将 X 移出群聊？」不含后果，是唯一没写后果的危险操作）。
  'messages.confirmKick': '将 {name} 移出群聊？移出后对方将不再收到该群消息，历史消息对其不可见，且需重新邀请才能加入。',
  'messages.groupLeave': '退出群聊',
  'messages.confirmLeave': '退出后将不再收到该群消息，且历史消息不可见。',
  'messages.groupLeft': '已退出群聊，历史消息不可见',
  'messages.groupDissolve': '解散群聊',
  'messages.confirmDissolve': '解散后该群对所有成员停用，操作不可撤销。',
  'messages.groupDisbanded': '群聊已解散',
  'messages.groupCreated': '群聊已创建',
  'messages.groupNotFound': '该群聊不存在或已解散',
  // 群主禁退群提示（决策卡 K / 方案 §9 D1：本键原**缺失**，屏幕上直接印出键名
  // `messages.groupOwnerNoLeave`；调用点 = buildGroupSettings 的 owner 分支）。
  'messages.groupOwnerNoLeave': '群主不能退出群聊，只能解散群聊。',
  // 群域错误分态（正典 §B.4）：越权专属码必须**可见**且与登录失效分态。
  'messages.groupNotAdmin': '你没有执行该操作的权限（仅群主或管理员可操作）。',
  'messages.groupMemberNotFound': '该成员已不在群里',
  'messages.groupRoleInvalid': '角色取值无效',
  'messages.groupsUnavailable': '群聊功能暂不可用',
  'messages.notFriendBlocked': '对方已不是你的好友，无法发送消息',
  'messages.loginRequired': '登录 {lowerBrand} 账号后使用消息与联系人',
  // 失效态 ≠ 未登录态（报障批 2026-12-06：两态原先共用上面这句 ⇒ 用户被告诉
  // 「你没登录」，而事实是「登录被判失效」）。会话列表自身 401/403 也落这句。
  'messages.sessionExpired': '登录已失效，会话列表已停止刷新',
  // 登录架构落地批 A（2026-12-02 作者令）：控制台零登录 UI —— App 内登录卡整件退役，
  // 登录一律跳官网账号页；`login.*` 全族（登录卡/三段式失败面文案，64 键）连同
  // 7 个孤儿键（messages.login / contacts.relogin / plugins.relogin /
  // settings.switchAccount / neblink.cleanupRelogin / social.scan.authExpired /
  // externalOpen.err.credentialRequired）随卡对称删除，代码面零引用（grep 验证）。
  // 后端 CredentialFailure 文案镜像改由 CLI/网关（wire error 串）承担，
  // `CredentialDiagnosticsSpec` 的 R4 断言同步翻转。
  'messages.reconnecting': '连接已断开，正在重连…',
  'messages.networkError': '网络错误，请检查连接',
  'messages.inputPlaceholder': '发送消息',
  'messages.voiceInput': '语音输入',
  'messages.send': '发送',
  // rcptcode 批（2026-09-20）：好友腿**终态**分态文案（消费点 = `messages.js` 的
  // `FRIEND_TERMINAL_TEXT` 白名单 + 未知码回退 `sendFailedCode`）。码集 = `friendsApi.js`
  // 的 `FRIEND_TERMINAL_CODES`（同源单表）。中英同批新增（禁单语新增）。
  'messages.friendNotFriends': '你们已不是好友，消息未发送',
  'messages.friendNotBlocker': '你并未拉黑对方，该操作不可用',
  'messages.friendReplyTargetInvalid': '被引用的消息已不可用，消息未发送',
  'messages.sendFailedCode': '发送失败（{code}）',
  'messages.yesterday': '昨天',
  'messages.ariaUnread': '{n} 条未读消息',
  'messages.copy': '复制',
  // fm-md-social 批（2026-11-02）：好友/群聊/设备消息里的 markdown 外链点击**二次确认**
  // （正文来自外部，外跳动作要确认；确认框 = 全站既有 __showConfirm）。
  'messages.mdLinkTitle': '打开外部链接',
  'messages.mdLinkConfirm': '这条消息来自外部，链接指向 {host}。确认在新窗口打开？',
  'messages.mdLinkOpen': '打开',
  'header.bgTasks': '后台任务',
  'input.placeholder': '输入消息...',
  'input.ph.attachments': '已附加文件——输入一句话一起发送',
  'input.ph.listening': '聆听中…',
  'input.ph.drag': '按住语音球右滑，进入全双工语音',
  'input.skillPlaceholder': '输入指令补充...',
  'input.compactPlaceholder': '输入压缩指令（可选），直接回车开始压缩...',
  'input.voiceListening': '正在聆听...',
  'input.voiceBtn': '语音输入',
  'voiceMode.hint': '直接说话即可——消息自动发送，回复自动朗读。按 Esc 退出。',
  'voiceMode.thinking': '正在思考…',
  'voiceMode.speaking': '正在朗读',
  'voiceMode.interrupted': '已打断',
  'voiceMode.error': '语音暂不可用。请检查麦克风权限或网络连接，然后退出并重试。',
  'voiceMode.sendFailed': '消息未发送——连接已断开',
  'input.voiceHint': '松开发送',
  'input.queued': '排队中',
  'input.sendImmediate': '立即发送',
  // 对话层活性批（2026-10-22）：插话即时确认标 + 断连横幅文案。
  'ws.connBanner.reconnecting': '连接断开 · 正在重连',
  'ws.connBanner.pending': '连接断开 · 正在重连 · {n} 条消息待送达',
  'ws.connBanner.offline': '当前处于离线状态 · 仅可浏览已缓存内容',
  'ws.connBanner.offlinePending': '当前处于离线状态 · {n} 条消息待联网后发送',
  'sw.indexUpdatedPending': '控制台有新版本可用，当前任务完成后刷新页面即可生效',
  // 控制台单实例批（2026-10-27）：接管独占模态（takeoverModal.js）；
  // 四修批（2026-10-29 作者令）：退出面/重入门作废（退出直达官网个人主页），
  // 新增接管 loading 态 + 失败提示。
  // 接管必达批（2026-11-01 作者令①）：接管改 HTTP 腿（回执随响应必达，不依赖
  // 本页 ws 存活），失败面错误码分类落卡面错误行 + toast——明确报错不许静默。
  'takeover.title': '控制台已在其他位置打开',
  'takeover.msg': '您在其他地方登录了控制台，此窗口已让出控制权。可退出，或重新接管。',
  // 座位误判批（2026-12-06 作者报障「手机切后台再回来就要求重新接管」，而他端并无人接管）：
  // 弹卡文案**必须**区分两种情形，不许共用一句——「另一台设备确实接管了」与「连接中断
  // 期间让出了座位（含自己上一跳的残留）」在用户侧是完全不同的两件事。
  'takeover.msgOther': '另一台设备（{device}）已于 {time} 接管控制台，此窗口已让出控制权。可退出，或重新接管。',
  'takeover.msgOtherPlain': '另一台设备已于 {time} 接管控制台，此窗口已让出控制权。可退出，或重新接管。',
  'takeover.msgInterrupted': '连接中断期间此窗口让出了控制权（并非另一台设备接管）。点「重新接管」继续。',
  'takeover.deviceMobile': '手机',
  'takeover.deviceDesktop': '电脑',
  'takeover.retake': '重新接管',
  'takeover.exit': '退出',
  'takeover.retaking': '接管中…',
  'takeover.retakeFailed': '接管失败，请重试',
  'takeover.errNetwork': '无法连接主机——请检查网络后重试',
  'takeover.errTimeout': '主机无响应（超时）——请稍后重试',
  'takeover.errAuth': '登录状态已过期——重新登录后再试',
  'takeover.errDisabled': '单实例开关已关闭，此窗口无需接管',
  'takeover.errRefused': '主机拒绝了本次接管',
  // 假死座位批（2026-12-03）：身份不可证的加入者收 consoleRecovery ⇒ 可见的出路，
  // 不许静默零帧（旧缓存页在旧连接没退场时看不到任何内容）。
  'takeover.recoveryTitle': '这个页面暂时看不到内容',
  // 座位自愈批（2026-12-05 作者令「文案不再冤枉人」）：身份不可证时**不许**指认
  // 「另一个窗口」——那时那个「旧窗口」常常就是本页上一跳（`stand.log` 2026-12-05
  // 14:10–14:11 实证），说错面就是把系统的锅甩给用户。
  'takeover.recoveryMsg': '上一个窗口的座位还没释放，正在收回。若一直停在这里，点「刷新」继续。',
  // 只有服务端 `other` 为真（两侧身份都在场且不同 = 确实另有活窗口）才用这条。
  'takeover.recoveryMsgOther': '另一个已打开的窗口还占着座位。点「刷新」继续，或关掉那个窗口。',
  // 按钮只做一件事（作者令 ③）：刷新就是刷新；缓存升级是刷新的副作用，不进按钮文案。
  'takeover.recoveryRefresh': '刷新',
  'takeover.recoveryRefreshing': '正在刷新…',
  // BU 按需围观入口批 · 支4（2026-12-02 · 设计稿 §五）：接管请求结构卡四键——
  // 按钮逐字用作者原话「在 Canvas 打开」（替换现状「打开浏览器接管」）；文案断言
  // 挂键不硬编码。openInCanvas 是动作钮；requestFrom 是卡头来源行前缀；pending /
  // timedOut 是状态行两态（timedOut 沿用围观签现状句逐字）。
  'takeover.openInCanvas': '在 Canvas 打开',
  'takeover.openBtn': '打开 Canvas 接管',
  'takeover.pan': '平移视图',
  'takeover.keyboard': '键盘输入',
  'takeover.hideKeyboard': '收起键盘',
  'takeover.requestFrom': 'AskHost 授权接管',
  'takeover.pending': '等待人工接管',
  'takeover.timedOut': '该请求已超时，agent 已恢复运行',
  'takeover.handbackBtn': '交还控制权',
  'takeover.bannerHuman': '人工控制中 · 代理写入已互斥锁定',
  'takeover.bannerDisconnected': '最后一帧（非实时）· 输入已立即撤销',
  'takeover.bannerPausedTag': '代理保持暂停',
  'takeover.disconnectTitle': '连接中断或目标状态待确认',
  'takeover.disconnectDesc': '无法确认归属前不会恢复代理（防止双写）。请重新验证后重连，或显式交还。',
  'takeover.reconnectBtn': '重新验证并重连',
  'takeover.explicitHandbackBtn': '显式交还',
  'browserWatch.tabTitle': '只读观察 · {name}',
  'browserWatch.statusWatching': '只读观察',
  'browserWatch.statusTakingOver': '接管中',
  'browserWatch.pendingTag': '待接管',
  'browserWatch.windowClosed': '该窗口已关闭',
  'browserWatch.bannerReadonly': '只读观察中 · 代理继续运行（无输入权限）',
  'browserWatch.bannerLiveTag': '实时 200ms',
  'browserWatch.bannerDisconnected': '最后一帧（非实时）· 连接已断开',
  'browserWatch.zoomIn': '放大',
  'browserWatch.streamError': '画面流启动失败；可稍后从后台面板重开观察',
  'browserWatch.statusRestartGap': '画面断开：引擎重启，观察票与订阅已失效——请回后台面板重新打开观察',
  'subagents.askHostSent': '已发 AskHost',
  'subagents.watchTip': '在 Canvas 只读观察实时现场',
  'subagents.watchTipIdle': '暂无活跃实时现场',
  'subagents.watchTipTakingOver': '接管中——只读观察照常可开',
  'subagents.watchTicketError': '观察未开启：{error}',
  // f1-send-queue（2026-10-19）：断线入队的待送达小标 tooltip + 队列溢出告警。
  'chat.pendingSend': '待送达 · 重连后自动补发',
  'input.queueOverflow': '消息队列已满（100 条）：最早的一条已丢弃',
  // 输入消息排队回退批（2026-10-23 作者令「我们的输入消息排队功能采用我们的
  // 之前的。大概两天以前的设计」）：排队面恢复 10-21 形态——队列条行级明细
  // （文本/附件缩略/立即发送/撤回/移除/拖拽排序/点击展开）回归；10-22 排队各批
  // 的头行秒表/条数/失败计数/气泡右键队列动作键随呈现面一并退役（撤回按钮
  // title 一直是字面 fallback，chat.recall 键从不存在的口径维持）。
  'chatQueue.dragReorder': '拖动以排序',
  'chatQueue.clickExpand': '点击展开',
  'chatQueue.clickCollapse': '点击收起',
  // qattachvault（2026-10-21）：载荷丢失（刷新时未能落盘）的显式失败态 —— 禁静默：
  // 停止自动补发，队列条注记 + 气泡红 ! + toast；撤回重编重新添加附件 = 可重传。
  'input.queueAttachLost': '附件文件已丢失（页面刷新时未能保存），此条已停止自动补发——撤回后重新添加附件再发送',
  'input.queueAttachLostShort': '附件已丢失 · 无法自动补发',
  'input.pasteTooLarge': '粘贴内容过大（>300KB），已改为直接插入文本',
  // copied-image-message 批（2026-12-21）：复制会话带图消息 → 剪贴板无 Files 项的
  // 图片恢复腿提示（成功横幅 / 失败 toast，绝不静默丢图）。
  'input.pasteImagesAttached': '已从剪贴板提取 {n} 张图片',
  'input.pasteImagesFailed': '{n} 张剪贴板图片提取失败，已跳过——可右键图片「复制图片」后重贴',
  'input.removeQueued': '移除',
  // fwdguard-impl (2026-09-17)：空文本 + 纯引用（转发）帧的闸提示 —— 该形态会被
  // 网关 4055 判空静默丢弃 ⇒ 前端禁用发送并显示本句（作者逐字口径）。
  'input.refOnlyHint': '请附一句话后发送',
  // @-mention 项目自动补全（mention-routing 批，2026-09-27）：数据源 =
  // GET /api/projects（与项目面板同源），文案仅浮层无匹配态与 ARIA 标签。
  'mention.title': '项目',
  'mention.noMatch': '无匹配项目',
  'mention.readOnly': '只读',
  // 作者令 2026-12-12：「@的时候 kind 还是代码的」——类别徽标一律给中文文案，
  // 与 `mentions/*` 的取词单点（js/mentionKindLabels.js）配套；缺词条时该模块回落
  // 内置中文标签，永不回显键名。
  'mention.kindBot': '智能体',
  'mention.kindFriend': '好友',
  'mention.kindGroup': '群聊',
  'mention.kindDevice': '设备',
  'mention.deviceSelf': '本机',
  'mention.deviceOnline': '在线',
  'mention.deviceOffline': '离线',
  // `@` 群聊行的成员数（作者令 2026-12-12：本键此前**两个语言表都没有**，i18n.js:32
  // 缺键时 t() 原样返回键名 ⇒ 屏幕上直接印出 `mention.groupMembers` 这种代码标识）。
  'mention.groupMembers': '{count} 人',
  'botComplete.title': '提及对象',
  'botComplete.noMatch': '无匹配 Bot',
  // `#` 待办引用补全（待办结构化批 2026-11-05）：文案只写状态事实，不写操作教学。
  'todoComplete.title': '待办',
  'todoComplete.noMatch': '无匹配待办',
  'todoComplete.detailUnavailable': '这条待办不在当前列表里',
  // 卡片点击腿（todo-card-click-left 批，2026-11-18）：输入框被拆除时不许静默。
  'todoComplete.composerMissing': '找不到可输入的对话框，引用没插入',
  'slash.title': '斜杠命令',
  'modal.newSession': '新建会话',
  'modal.sessionName': '会话名称',
  'modal.cancel': '取消',
  'modal.create': '创建',
  'modal.deleteSession': '删除会话',
  'modal.deleteConfirm': '删除',
  // === 实体图标语义化 + Bot 独立分区（20260824_entity-icons-visual-spec §6）===
  // Nebula 退役批（作者令 2026-11-01）：未命名的根 agent 读通用称呼，机制名永不
  // 作为显示回落（读点 = js/rootName.js#rootGenericName）。
  'agent.rootGeneric': '默认 Bot',
  'agents.group.orchestrator': '编排者',
  'agents.group.standalone': '独立智能体',
  'agents.badge.orchestrator': '编排者',
  'memory.title': '记忆',
  'memory.agent': '智能体',
  'memory.user': '用户',
  'memory.scopeAgent': '智能体 · Soul.md',
  'memory.scopeUser': '用户 · User.md',
  'memory.edit': '编辑',
  'memory.done': '完成',
  'memory.emptyHint': '暂无记忆内容',
  'memory.placeholder': '# 记忆\n\n关键事实、决策、上下文...',
  'memory.save': '保存',

  // === Settings panel ===
  'settings.runtime': '运行时',
  'settings.thinkingMode': '思考模式',
  'settings.llmLog': 'LLM 日志记录',
  'settings.workSchedule': '冻结时间（非工作时间）',
  // 自解释批（2026-11-04 铁律 8）：原文尾句「点击「跳过本次」即可立即解冻」= 行为教学，
  // 删除——「跳过本次」按钮名即动作（细则 b 动作标签）。保留的是冻结期间的事实状态。
  'settings.workScheduleOnHint': '冻结时段内 agent 在工具执行完成后暂停，不调用 LLM（零 token 消耗），到点自动恢复。期间输入栏与麦克风禁用。',
  'settings.workScheduleOffHint': '默认关闭。关闭时所有 agent 全天候工作，行为与现状完全一致。',
  'settings.addSegment': '添加冻结时段',
  'settings.removeSegment': '删除该时段',
  'settings.segmentLabel': '时段 {n}',
  'settings.segmentEdit': '编辑冻结时段',
  'settings.scheduleInvalidTime': '时间格式应为 HH:mm',
  'settings.scheduleInvalidRange': '时段起止不能相同',
  'settings.scheduleEmpty': '开启时至少需要一段冻结时间',
  'settings.segmentCrossMidnight': '跨午夜 · 冻结至次日',
  'settings.scheduleSaved': '冻结时间已保存',
  'settings.scheduleSave': '保存冻结设置',
  'settings.scheduleReset': '恢复',
  'settings.scheduleDirtyHint': '编辑未保存 · 点「保存」后冻结引擎才生效',
  'settings.sttAdvanceTitle': 'STT 高级设置',
  'settings.sttConfiguredStatus': '已配置云端 STT：{endpoint} · {model}',
  'settings.sttUnconfiguredStatus': '未配置，使用浏览器内置语音识别（免费）',
  'settings.sttEndpoint': 'STT 端点',
  'settings.sttModel': '模型',
  'settings.sttModelPlaceholder': '如 whisper-1（可留空使用服务端默认）',
  'settings.sttApiKey': 'API 密钥',
  'settings.sttKeyConfigured': '已配置',
  'settings.sttApiKeyPlaceholder': '仅保存在本机，不会回显',
  'settings.sttApiKeyConfiguredPlaceholder': '已配置 · 留空保持不变（清除配置可移除）',
  'settings.sttHint': '配置后语音输入将经由该端点转写；全部清空则回到浏览器免费识别。',
  'settings.sttSave': '保存 STT 配置',
  'settings.sttClear': '清除配置',
  'settings.sttSaved': 'STT 配置已保存',
  'settings.sttCleared': '已清除 STT 配置，恢复浏览器识别',
  'settings.ttlAdvanceTitle': '旧工具结果清理',
  'settings.ttlEnabled': '清理旧工具结果',
  'settings.ttlEnabledHint': '超过保存时限且符合清理条件的旧工具结果将替换为占位符，不再占据模型上下文（历史记录保持不变）',
  'settings.ttlMinutesLabel': '结果保留时限（分钟）',
  'settings.ttlMinutesHint': '超过此时限的结果才可清理（默认 60）',
  'settings.keepRecentLabel': '保留最近 N 条',
  'settings.keepRecentHint': '最近 N 条结果永不清理（默认 5）',
  'settings.ttlSave': '保存清理配置',
  'settings.ttlSaved': '清理配置已保存',
  'settings.ttlSaveFailed': '清理配置保存失败',
  'settings.ttlInvalidInt': '{field}必须是整数',
  'settings.ttlOutOfRange': '{field}需在 {min} – {max} 之间',
  /* micOrb 配色预设系统 (v8.3.0, 设计 20260902_micorb-presets-design.md) —
     「外观」section：基调 / 状态映射 / 自定义。预设名走注册表内建 zh/en。 */
  'settings.appearance': '外观',
  'settings.appearance.orbBase': '光球基调',
  'settings.appearance.orbBaseHint': '空闲（品牌主态）使用的预设色板；可在下方状态配色中单独覆盖。',
  'settings.appearance.stateMap': '状态配色',
  'settings.appearance.stateMapHint': '配色即状态语言：九个状态各自映射一个预设色板，改动即时生效、无需保存。',
  'settings.appearance.custom': '自定义基调',
  'settings.appearance.customHint': '在基底预设上覆盖槽位颜色；未改动的槽位继承预设。自定义对基调板生效。',
  'settings.appearance.customSource': '基底预设',
  'settings.appearance.customThemeDark': '暗色板',
  'settings.appearance.customThemeLight': '亮色板',
  'settings.appearance.slotA': '基色 a · 球体主色调',
  'settings.appearance.slotB': '流纹 b · 第二色相涡流',
  'settings.appearance.slotC': '暗纹 c · 深色基底',
  'settings.appearance.restore': '还原此槽位',
  'settings.appearance.warnC': '过暗/过灰：暗色模式下可能发闷，建议提高饱和度',
  'settings.appearance.warnA': '基色过暗：冻结/离线等降亮度状态下可能不可辨',
  'settings.appearance.preview': '实时预览（与输入框光球同一渲染管线）',
  'settings.appearance.reset': '重置外观',
  'settings.appearance.resetDone': '外观设置已重置',
  'settings.appearance.saveFailed': '本地存储不可用，本次改动仅当前会话生效',
  'stt.timeout': '语音转写超时，请重试',
  'manage.stop': '停止',
  // 人工取消确认批（作者令 2026-11-28）：取消后台智能体前必须先出确认弹窗，
  // 弹窗明写目标名与后果；保留键写「保留」——「取消」一词在此语境两义
  // （取消动作 / 撤销对话框），不让作者对着它猜。
  'manage.cancelTitle': '取消这个后台智能体？',
  'manage.cancelTarget': '目标：{name}。',
  'manage.cancelConsequence': '取消后该智能体立即终止，正在进行的工具调用与传输会被打断；已产出的内容保留，可用「重试」从检查点续跑。',
  'manage.cancelConfirm': '停止该智能体',
  'manage.cancelKeep': '保留',
  // 失败关闭（续验 #3297）：确认窗打不开时**什么都没取消**，必须让人知道这一下没生效。
  'manage.cancelUnavailable': '确认弹窗暂时无法打开，未发送停止指令（智能体仍在运行，请再试一次）',
  'manage.retry': '重试',
  'manage.stuck': '卡死 · {secs}s 无活动',
  'manage.stuckAutoRestart': '卡死 · 正在自动重启',
  // Hard-recovery P7（2026-09-07）：标签与后端真实执行的动作一一对应
  'manage.stuckHardAbort': '卡死 · 正在强制中断',
  'manage.stuckFailed': '卡死 · 需人工处理（进度已保存）',
  // #5247（stuck 自动出口）：无裁决卡挂出时的自动重启 / 冻结 / 仅通知
  'manage.stuckFrozen': '卡死 · 已冻结待人工处理',
  'manage.stuckInconclusive': '卡死 · 无法判定进度，仅通知',
  'manage.stuckCannotRestart': '卡死 · 无法自动重启，仅通知',
  // #5247 通知卡文案（WS stuckAutoNotice 帧）：占位符 {task} {tool} {secs} {restarts} {wake} {reason}
  'stuckNotice.frozenText': '任务 {task} 卡在工具调用 {tool}（已持续 {secs}s），已自动重启 {restarts} 次仍无进展，现冻结（非失败，状态保留）。需要你：排查 {tool} 为何不返回，然后唤醒 {wake} 或面板唤醒，必要时取消并重新委派。',
  'stuckNotice.inconclusiveText': '任务 {task} 卡在工具调用 {tool}（已持续 {secs}s），该工具没有进度信号，无法判断是否仍在运行，未自动重启。需要你：检查该任务并决定是否手动重启。',
  'stuckNotice.cannotRestartText': '任务 {task} 卡在工具调用 {tool}（已持续 {secs}s），但无法自动重启：{reason}。需要你：检查该任务并手动处理。',
  // Sub-Agents 面板（2026-08-25 subagents-panel spec）——状态标签与空态
  'subagents.header': '子智能体 · {count}',
  // 行级删除／恢复圆钮（作者令 2026-11-26 17:09：面板不再有历史折叠态；每条右边
  // 用圆形按钮删除或恢复）。按钮零文字上屏，这几个键只作 aria-label / title。
  'subagents.rowActions': '条目操作',
  'subagents.rowDelete': '删除这一条',
  'subagents.rowStopDelete': '停止并删除',
  'subagents.rowDeleteTip': '把这一条从台账剪除（各设备面板同步消失；不动会话转录）',
  'subagents.rowStopDeleteTip': '停止这个会话（请求取消）并把这一条从面板移除；后端没有 pause 端点，「暂停」当前就等于这条停止请求',
  'subagents.rowRestoreTip': '恢复这个会话（同 id 续原转录）',
  // 一键清理终态行（bg-lifecycle 批 B1 · 2026-12-01 作者裁定「一键清理已完成已取消」）
  'subagents.clearTerminal': '清理已结束',
  'subagents.clearTerminalTip': '把已完成／已取消／失败的行从台账剪除（所有设备同步消失）；待恢复与置顶行保留',
  // 面板残行清理批（2026-12-05 · 作者报障「有一条 delegate 一直卡在后台智能体面板，
  // 我即使清理了也不好使」）：**已失效**行 = 无终态事件 ∧ 会话已不在活会话注册表
  // （判据在引擎侧单点 DelegateStaleness，前端只读 stale 位）。批量面一次清干净。
  'subagents.clearStale': '清理已失效',
  'subagents.clearStaleTip': '把「已失效（重启前会话）」的行一次清干净：台账剪行 + 记录退役（所有设备同步消失，记录本体不删）',
  'subagents.staleSince': '会话已不在（引擎重启前的会话；无完成/失败/取消事件）',
  'subagents.indicatorTitle': '后台子智能体',
  'subagents.cuActive': '正在操作电脑',
  'subagents.status.running': '进行中',
  // 显式等待停靠态（Waiting）：行状态位直显「停靠等待中」（legacy 快照无申报槽的
  // Waiting 行同词；申报 standby 的行走 standby 词）。
  'subagents.status.waiting': '停靠等待中',
  'subagents.status.waitingMerge': '停靠等待中',
  // delegate 显式待命态（状态槽 standby）——行状态位直显「待命」
  // （tooltip = 申报的「在等什么」）。
  'subagents.status.standby': '待命（等作者）',
  'subagents.status.idle': '空闲',
  // #752 空闲 delegate 在等什么（细分注记 + 长空闲提醒徽标）。
  'subagents.waitingBg': '等后台任务 ×{count}：{desc}（{dur}）',
  'subagents.waitingReceipts': '等子代理回执 ×{count}',
  'subagents.longIdle': '空闲 {mins} 分钟，无在飞工作',
  // 陈旧后台代理面板批（2026-11-08）：底层任务记录已终态而注册表行滞留 ⇒ 行显式标
  // 「已结束」，运行时长冻结为真实时长（荒谬值拒收、零渲染）。
  'subagents.ended': '已结束',
  'subagents.endedTip': '该会话已结束（任务记录已终态）——时长为真实运行时长，不再走表',
  'subagents.status.stuck': '卡死',
  'subagents.status.error': '失败',
  'subagents.status.frozen': '已冻结',
  // 面板残行清理批（2026-12-05）：**已失效（重启前会话）**——无终态事件 ∧ 会话已不在
  // 活会话注册表。它不是「进行中」（进程没了）、不是「已冻结」（没有人会来唤醒）、也不是
  // 终态（没有完成/失败/取消事件）；本词是它唯一的诚实读数，配套动作 = 清理（× / 批量）。
  'subagents.status.stale': '已失效（重启前会话）',
  // 错误冻结批（2026-11-01 · 作者令「冻结态方便被唤醒 接着做」）：**错误冻结**
  // （delegate 因 LLM/工具/引擎故障或配额取消就地停住）的行面文案——徽标带原因
  // 短名、tooltip 说明「不是失败判词」、唤醒按钮 = 显式唤醒动作（同会话续跑）。
  // 与 standby（待命·等作者）/ waiting（停靠等待）显式区分：三者都是「停」，
  // 但只有本族是**异常停**且**必须有人唤醒才会继续**。
  'subagents.frozenBadgeWithReason': '已冻结 · {reason}',
  // 冻结通知策略批（2026-11-05 作者令两连）：provider 故障 = **基础设施故障**，不是
  // 任务失败 ⇒ 不向上汇报（上级多半也在同一波里挨饿），面板即状态面：标「待你处理」+
  // 原因码 + 自动续跑次数 + 唤醒入口。
  'subagents.frozenAwaitingYou': '已冻结 · {reason}（待你处理）',
  'subagents.frozenAwaitingYouNoReason': '已冻结 · 待你处理',
  // frozen-auto-wake 批（2026-12-01）：model-unavailable 的原因短名 + 人话提示——
  // 提示词在冻结行 L3 上屏（不只藏 tooltip）：配置修好后自动重试（FrozenAutoWake
  // 指纹轮询），或手动点「唤醒」。
  'subagents.frozenReasonModel': '模型不可用（配置失效）',
  'subagents.frozenModelHint': '切换模型后会自动重试，或点「唤醒」',
  // 修复批 2026-11-06（作者原话「llm 不稳定 不需要向上通知…原地等待恢复就行」）：
  // 可恢复冻结（llm-failure / 额度）**不再是你的待办**——词从「待你处理」改成
  // 「等待恢复中」，与真失败（tool-failure / engine-fault）在视觉与文案上分开。
  'subagents.freezeRecovering': '等待恢复中',
  'subagents.freezeRecoveringReason': '等待恢复中 · {reason}',
  'subagents.freezeRecoveringTip': '供应商暂时不可用（不是任务失败，也不需要你做什么）：引擎正在退避重试 / 换可用的供应商，恢复后在原会话上接着跑——已完成的不重做。不向上汇报，也不需要唤醒。',
  'subagents.frozenInfraTip': '供应商故障（不是任务失败）：引擎自己探测恢复，恢复后自动续跑同一会话（续在检查点、已完成的不重做，有次数上限与递增间隔）；也可以现在点「唤醒」立即续跑。不向上级汇报——本面板就是它的状态面。',
  'subagents.frozenFormatRepairTip': '请求形状被拒（tool_call_id 配对失配 / 图片超限）：引擎自动修历史后重试；修不了就点「唤醒」或换模型。',
  'subagents.frozenFormatNoAutoTip': '请求形状被拒且无法自动修复——请查看错误原文；点「唤醒」重试、换模型，或取消任务。',
  'subagents.frozenAutoResumes': '已自动续跑 {n} 次',
  'subagents.frozenAutoResumesSpent': '自动续跑次数已用尽——需要你：充值 / 换模型 / 取消',
  'subagents.providerFailureGroup': '后台 {count} 个任务服务商不可用 · {provider}',
  // 项 3（2026-11-23）：引擎已恢复（恢复信号到达）后，失败卡转灰并标过期，不再显示「等待恢复中」。
  'subagents.providerFailureExpired': '{provider} 已恢复 · {count} 个任务失败状态已过期',
  // 卡片化收编批（2026-11-23）：失败组卡面（llm-failure-card 家族）的恢复预期行。
  'subagents.providerFailureRecovering': '等待恢复中：引擎正在退避重试 / 探测服务商恢复，恢复后原会话续跑——不是任务失败，也不需要你做什么。',
  // 族区分呈现（2026-11-21 作者裁定）：服务商不可用只用于可用性族；形状族与配置族
  // 各说各的，避免把「我们的请求不合契约」读成「服务商挂了」。
  'subagents.providerFailureGroupShape': '后台 {count} 个任务因请求/响应格式不合规未完成 · {provider}',
  'subagents.providerFailureGroupConfig': '后台 {count} 个任务待处理（鉴权/配额/模型） · {provider}',
  // 无归因（#3343，2026-11-29）：无已知族标签且正文无 provider 段 ⇒ 不说「服务商不可用」，只说等待恢复/未归因。
  'subagents.providerFailureGroupUnattributed': '后台 {count} 个任务等待恢复（未归因） · {provider}',
  // 可证传输中断（provider-unknown-live-regression 批 2026-11-29 作者令）：流无输出看门狗 /
  // chunked 流读错误等传输层证据 —— 说「传输中断（等待恢复）」，不宣称「服务商不可用」。
  'subagents.providerFailureGroupTransport': '后台 {count} 个任务传输中断（等待恢复） · {provider}',
  'subagents.status.roundComplete': '本轮完成，可续用',
  'subagents.freezeDigestRecoverable': '{count} 条已冻结（可唤醒）',
  'subagents.freezeDigestNeedsHuman': '{count} 条冻结待你处理',
  'subagents.frozenTip': '已冻结：引擎/上游故障导致就地停住，这不是失败判词。会话历史、工作区与未提交改动、台账行全部保留；点「唤醒」或 Mail 它的地址即在原会话上下文上继续（已完成的不重做）。',
  'subagents.frozenReason': '原因：{reason}',
  'subagents.frozenDormantTip': '已冻结 {hours} 小时仍无人唤醒（超保留期会归档记录，转录与工作区保留）。',
  'subagents.wake': '唤醒',
  'subagents.wakeTip': '在原会话上下文上继续（同一会话、历史在场，已完成的不重做）',
  // name/address 批（2026-11-05）：地址 chip 的 tooltip 后缀（前面拼完整地址本身）。
  'subagents.copyAddress': '复制地址',
  'subagents.wakeFailed': '唤醒失败：记录与转录已保留，可稍后重试',
  // 冻结原因四类短名（快照恢复路径按线值 `delegate-frozen:<code>` 本地映射；与
  // DelegateFreeze.reasonLabelZh 逐字一致）。
  'subagents.frozenReasonLlm': '模型层故障',
  'subagents.frozenReasonTool': '工具层故障',
  'subagents.frozenReasonEngine': '引擎侧故障',
  'subagents.frozenReasonQuota': '配额耗尽取消',
  // 冻结态误报批（2026-11-05 · 作者报障「显示已冻结，但我没有冻结它，也没有恢复
  // 按钮」）：冻结行分两族呈现——**自动恢复族**（时间表出窗 / 退避 / 供应商探测 /
  // 断点续跑）写「在等什么 + 会自己续跑」，**不给按钮**；**需人介入族**（循环检测 /
  // 错误冻结 / 已升级到人）才写「已冻结」并给恢复入口。判定单点 = 后端
  // nebflow.actor.FreezeDisplay（前端 freezeState.js 只做呈现映射）。
  'subagents.freezeBadge': '已冻结',
  'subagents.freezeBadgeWithReason': '{word} · {reason}',
  'subagents.freezeWindow': '等待工作时段',
  'subagents.freezeAuto': '自动恢复中',
  'subagents.freezeWindowTip': '工作时段外的自动停靠：到工作时段自行恢复。',
  'subagents.freezeAutoTip': '引擎在退避重试/等待外部恢复：到期自行续跑，取消任务才终止它。',
  'subagents.freezeReasonLoop': '循环检测',
  'subagents.freezeReasonLlmTransient': '模型层故障',
  'subagents.freezeReasonNetwork': '网络抖动',
  'subagents.freezeReasonProviderDown': '供应商不可用',
  'subagents.freezeReasonRestartRecovery': '断点续跑',
  'subagents.freezeReasonWaitingNetwork': '等待网络恢复',
  'subagents.freezeReasonSchedule': '工作时段',
  'subagents.status.done': '已完成',
  'subagents.status.doneTainted': '部分完成',
  // 面板树批（2026-10-29 ①）：孤儿行来源角标（父不可见提升顶层的「来自 …」标注）。
  'subagents.fromDelegate': '来自已结束的委托',
  'subagents.fromFlowNode': '来自 AgentFlow 节点',
  'subagents.fromSubagent': '来自上层子代理',
  'subagents.orphanTip': '父会话已不可见 · {sid}',
  // 野节点归置批（2026-11-05 腿③）：野节点（父不可解析的行）独立归置分组的组头词。
  // 一个事实词（这群行没有父），不是解释句/教学句（自解释铁律 8）。
  'subagents.orphanGroup': '无父节点',
  // 面板三代层级批（2026-11-06）：root 锚（树 depth 0 基座标签）+ 判定表②「父不在场」
  // 标——都是事实词（这一层是根 / 父会话当前不在面板），非解释句。
  'subagents.rootAnchor': '根会话',
  'subagents.hierarchyLevel': '层级 {level}',
  'subagents.parentAbsent': '父不在场',
  'subagents.parentAbsentTip': '父会话当前不在面板 · {sid}',
  // DAG 依赖边 chip（face C）：执行顺序依赖 ≠ 父子嵌套——词面只标注依赖关系。
  'subagents.dependsOn': '依赖',
  'subagents.dependsOnTip': '执行依赖（DAG）：{deps}',
  // 面板层级批（2026-10-31 ①）：组头折叠 caret 的无障碍/悬停文案（随折叠态翻转）。
  'subagents.collapseGroup': '收起子任务',
  'subagents.expandGroup': '展开子任务',
  // 术语统一批（2026-11-06 作者令逐字「统一 根据英文」）：kind 徽标词**整族退役**
  // ——subagents.kindDispatcher / kindNode / kindAgentflow 三键随本批删除。身份/类型
  // 徽标词面（kernel / dispatcher / node / subagent / delegate / AgentFlow）是作者
  // 术语、不本地化，单源 = js/termWords.js（BADGE_WORDS）；放语言包等于给同一概念
  // 造第二张词表（中文面「分发器 / 节点」就是这么来的）。判据 = scripts/check-badge-words.mjs。
  // 保留：delegate 已终态而链仍在跑的延续态徽标（琥珀词 + workflow 图标）。
  'subagents.chainRunning': '链运行中',
  'subagents.chainRunningTip': '委托已交付，链仍在运行 · {n} 个会话',
  // 面板行说明批（2026-10-29 ②）：任务摘要次行无文案键（原文上屏）。
  // 任务归属徽标（2026-09-27 taskbadge 批）：行内 `#号 · 标题` 徽标的悬停提示
  'subagents.taskBadge': '所属任务：{text}',
  // 执行器归属徽标（面板行信息补全批 2026-12-05）：`nebflow` 是平台内建执行器，词由
  // 词表给；外部执行器名（claude-code / codex / …）逐字上屏，不进词表。
  'subagents.executorBuiltin': '平台内建',
  'subagents.executorTip': '执行器：{name}',
  'manage.uptime': '运行 {time}',
  'manage.readonlyRoot': '根会话 agent 只读（自我保护），不可操作',
  'manage.readonlyFlow': 'Flow 节点 agent 只读，不可操作',
  'manage.stopSent': '已发送停止指令',
  'manage.stopFailed': '停止失败',
  'manage.retrySent': '已发送重试指令',
  'stt.micDenied': '麦克风权限被拒绝，请在浏览器地址栏授权后重试',
  'stt.micBusy': '麦克风被其他应用或页签占用（请关闭正在使用麦克风的应用后重试）',
  'stt.micNoDevice': '未检测到可用的麦克风设备',
  'stt.noAudio': '未录到音频，请按住麦克风按钮再说话',
  'settings.thinkingEffort.off': '关闭',
  'settings.thinkingEffort.minimal': '最小 — 最快最省的轻思考',
  'settings.thinkingEffort.low': '低 — 轻思考',
  'settings.thinkingEffort.medium': '中 — 平衡',
  'settings.thinkingEffort.high': '高 — 深度思考',
  'settings.thinkingEffort.max': '最高 — 最深思考',
  // 思考槽位面（thinking-mode-gap 阶段 2 批，2026-12-14）
  'thinking.slotFollow': '跟随全局默认',
  'thinking.followDefault': '跟随默认',
  'thinking.tempTitle': 'Temp 临时会话默认思考',
  // 作者令 2026-12-14 10:15「temp 的模型跟 bot 一样可配 不要灰色 不需要跟随 bot」：
  // tempModelFollow/tempModelFollowsEmpty 随禁用的模型格退役——模型格与其它槽位
  // 同一可配下拉（空值回落语义单源 model.followsBotDefault）。
  // 作者令 2026-12-14：小字标注键随标注面退役（浮层 sub/mark、槽位注记、tempInfo）；
  // 映射在后端做，前端不再展示实发去向。
  // thinking-config Phase 2（2026-10-29）已随 settings-panel-fourfix 批 ①件退役
  // （作者令「不要每个模型都能配置思考模式」）：thinkingPerModel/Inherit/
  // Effective/ForcedBadge/MediumMap 五键随 per-model 控件一并移除——思考档位
  // 唯一配置点 = 上方 settings.thinkingMode 全局下拉。
  // === 权限模式设置页控件（2026-09-12 批）已于 permshield F1（2026-09-13）删除 ===
  // 7 个 `settings.safetyMode*` 键随控件一并移除（作者重裁候选 B ①「删设置页」）。
  // 档位指引改由盾牌承载：`bypass.title.*`（三档 tooltip）+ `bypass.modeSetGlobal`
  // （切换后的持久化反馈）——旧键 `settings.safetyModeHint` 里「顶栏盾牌…重启后回到
  // 此处设置」的悬空指引随之消失（控件已不存在，指引不再指向死入口）。
  'settings.language': '语言',
  'settings.messageDisplay': '消息展示',
  'settings.mainBlueMessages': '事件注入消息',
  'settings.mainBlueMessagesHint': '显示系统与外部事件注入的消息',
  'settings.mainNonReport': '过程行',
  'settings.mainNonReportHint': '显示工具调用、思考过程与后台等待行',
  'settings.autostart': '开机自启动',
  'settings.autostartUnsupported': '当前运行形态不支持开机自启',
  'settings.autostartOn': '已开启开机自启，登录后 {brand} 将自动启动',
  'settings.autostartOff': '已关闭开机自启',
  // 「消息设备标记」设置区文案键（settings.deviceStamp* 八键）已随标注全自动批
  // （2026-10-26 作者令「消息来源识别应该是自动的」）退役：手动命名/绑定面拆除，
  // 来源识别由 deviceIdentity.js 按花名册自动判定，无需设置项。
  'settings.autostartFailed': '开机自启设置失败',
  'slash.model': '/model — 查看/修改模型配置',
  // 斜杠插件加载（slash-plugin-load 批 2026-12-21）：/ 候选里列出当前会话有资格
  // 加载的插件（bot 会话只列 bot 型；temp/标准会话非 bot 且非 canvas）。
  'slash.pluginGroup': '加载插件',
  'slash.pluginBadge': '插件',
  'slash.pluginLoadedBadge': '已加载',
  'slash.pluginNoSession': '请先进入一个会话再加载插件',
  'slash.pluginLoading': '正在加载 {name}…（如出现确认卡请在会话中放行）',
  'slash.pluginMountedToast': '{name} 已加载，下一轮生效',
  'slash.pluginBotMountedToast': '{name} 已加入 Bot 插件，下一轮生效',
  'slash.pluginMountedBubble': '已通过 / 命令加载插件「{name}」，其工具与技能从下一轮起在本会话生效。',
  'slash.pluginAlreadyToast': '{name} 已加载，无需重复',
  'slash.pluginFailedToast': '加载 {name} 失败：{reason}',
  'settings.save': '保存',
  'settings.saveFailed': '保存失败',
  // cfgwrite ③（2026-12-01，#3581 原因面）：保存失败分轨——超时（服务端零应答）
  // 与明确拒绝（error 帧带服务端原因原文）分开提示。
  'settings.saveFailedWithReason': '保存失败：{reason}',
  'settings.saveTimeout': '保存超时：服务器没有应答，请稍后重试',
  // jev-imagegen-align-llm 批（2026-11-02，契约 §D.1）：配置提供方卡片共用组
  // —— LLM / Jev / 生图三面同一份文案，组件单源 = js/cfgProviderCard.js。
  'settings.cfgCard.addProvider': '＋ 新增提供方',
  'settings.cfgCard.deleted': '提供方已删除',
  'settings.cfgCard.keyConfigured': '已保存',
  'settings.cfgCard.keyMissing': '未配置',
  // 端点读数（2026-11-18 作者令「端点的配置这些……在设置里应该要可见」）：
  // 已配置 ⇒ 卡片如实显示 URL；未配置 ⇒ 这一句显式写出（不留白）。
  'settings.cfgCard.endpointDefault': '默认端点',
  'settings.cfgCard.models': '{n} 个模型',
  'settings.cfgCard.emptyHint': '尚未配置提供方——填写下方表单并保存。',
  // （jev-retire 批 2026-11-16：settings.jev* 整族键——启用开关/健康徽标/
  // D.2 配置面 20 键——随 JeV 全量退役删除；原块横跨 jev-panel-threefix 批。）
  // settings-panel 批 D 件（2026-10-28）：STT 总开关（缺席=开，存量行为
  // 逐字不变；关=STT 整体停用，入口与快捷键全收）。
  'settings.sttEnabled': '启用语音识别',
  'settings.sttEnabledHint': '关闭后 STT 整体停用：输入栏麦克风入口与各听写入口全部收起，引擎转写腿同步拒绝。缺省开启（存量行为不变）。',
  'settings.sttDisabledStatus': '已停用',
  'stt.disabled': '语音识别已在设置中停用',
  // ── 录音面板批 2a（2026-12-14）：设置页「录音转写引擎」节 + 引擎列表 + 编辑面 ──
  'recording.engine.title': '录音转写引擎',
  'recording.engine.summaryNone': '未配置',
  'recording.engine.summaryLoading': '读取中…',
  'recording.engine.summaryError': '读取失败',
  'recording.engine.summaryDefault': '默认 · {name}',
  'recording.engine.summaryNoDefault': '{n} 条 · 未设默认',
  'recording.engine.listHint': '把录音转成文字用的接口，和听写各配各的。',
  'recording.engine.add': '添加引擎',
  'recording.engine.empty': '还没有配引擎。先加一条，录音才能转写。',
  'recording.engine.roleLabel': '用途',
  'recording.engine.roleHint': '默认引擎连不上时自动改用备用重跑。',
  'recording.engine.roleDefault': '默认',
  'recording.engine.roleBackup': '备用',
  'recording.engine.roleNone': '未设用途',
  'recording.engine.roleDefaultOption': '默认引擎',
  'recording.engine.roleBackupOption': '备用引擎',
  'recording.engine.roleNoneOption': '不设用途',
  'recording.engine.untested': '未测试',
  'recording.engine.testedOk': '已连通',
  'recording.engine.testedOkMs': '已连通 · {ms}',
  'recording.engine.testedOkLine': '已连通 · {ms}',
  'recording.engine.testedFail': '连不上',
  'recording.engine.testedProbeSuffix': '（短探实测：引擎健康检查未提供，能力读数为短音频探测结果）',
  'recording.engine.configured': '已配置',
  'recording.engine.credentialMissing': '缺凭据',
  'recording.engine.credentialMissingHint': '这条引擎还没有凭据；填好 API Key 或访问令牌再保存。',
  'recording.engine.nameLabel': '名称',
  'recording.engine.namePlaceholder': '比如 自建转写服务',
  'recording.engine.protocolLabel': '协议类型',
  'recording.engine.endpointLabel': '接口地址',
  'recording.engine.endpointPlaceholder': 'https://你的主机/v1/audio/transcriptions',
  'recording.engine.modelLabel': '模型名（选填）',
  'recording.engine.modelPlaceholder': '如 MOSS-Transcribe-Diarize（按引擎要求照抄）',
  'recording.engine.apiKeyLabel': 'API Key（选填）',
  'recording.engine.apiKeySaved': '已保存',
  'recording.engine.apiKeyPlaceholder': '只进本机密钥库，界面不回显',
  'recording.engine.apiKeyKeepPlaceholder': '已保存 · 留空保持不变',
  'recording.engine.apiKeyHint': '本地自建服务可以留空。',
  'recording.engine.appIdLabel': 'AppID（老控制台，选填）',
  'recording.engine.appIdPlaceholder': '火山控制台的 AppID',
  'recording.engine.tokenLabel': '访问令牌（选填）',
  'recording.engine.volcanoHint': '访问令牌与 API Key 二选一，都在火山控制台生成。',
  'recording.engine.cloudNotice': '选它录音会上传到{vendor}。',
  'recording.engine.openaiNotice': '自建服务（含 MOSS）走这一条。',
  'recording.moss.hint': '复制后交给本机 AI，在本机部署 MOSS 服务并接入 Stand。',
  'recording.moss.copyBtn': '复制本地 MOSS 部署提示词',
  'recording.moss.copiedToast': '已复制部署提示词',
  'recording.moss.copyFailedToast': '复制失败，请手动选择文本',
  'recording.engine.capsDefault': '协议默认能力',
  'recording.engine.capsTested': '实测能力',
  'recording.engine.capsUnsupported': '不支持',
  'recording.engine.newTitle': '新建转写引擎',
  'recording.engine.editTitle': '编辑转写引擎',
  'recording.engine.testBtn': '测试连通',
  'recording.engine.testing': '测试中…',
  'recording.engine.testNeedsSave': '先保存这条引擎，再测连通。',
  'recording.engine.saveBtn': '保存',
  'recording.engine.saving': '保存中…',
  'recording.engine.deleteBtn': '删除',
  'recording.engine.deleteConfirmBtn': '再点一次删除',
  'recording.engine.cancelLabel': '返回列表',
  'recording.engine.savedToast': '引擎配置已保存',
  'recording.engine.deletedToast': '引擎已删除',
  'recording.engine.errNameRequired': '请填一个名称。',
  'recording.engine.errEndpointRequired': '请填接口地址。',
  'recording.engine.errEndpointScheme': '接口地址要以 http:// 或 https:// 开头。',
  'recording.engine.errInvalidTitle': '引擎配置有问题',
  'recording.engine.errNotFoundTitle': '这条引擎已经不在了',
  'recording.engine.errRoleConflictTitle': '默认和备用不能是同一条',
  'recording.engine.errRoleConflictHint': '先把备用换成另一条，再把这条设为默认。',
  'recording.engine.openSettings': '去配置转写引擎',
  'recording.protocol.openai': 'OpenAI 兼容',
  'recording.protocol.volcano': '火山',
  'recording.protocol.tianguo': '通义听悟',
  'recording.protocol.tencent': '腾讯云',
  'recording.protocol.unavailable': '未实测，暂不可选',
  'recording.vendor.volcano': '火山引擎（豆包语音）',
  'recording.capability.diarization': '分说话人',
  'recording.capability.timestamps': '时间戳',
  'recording.capability.terms': '术语表',
  'recording.capability.voiceprint': '声纹',
  'recording.status.queued': '排队中',
  'recording.status.submitting': '正在提交',
  'recording.status.running': '转写中',
  'recording.status.completed': '已完成',
  'recording.status.failed': '失败',
  'recording.status.cancelled': '已取消',
  // 录音转写失败分态（设计稿 §6；结论 + 该怎么办，原文另随错误对象带出）
  'recording.err.authTitle': '需要先登录',
  'recording.err.authHint': '登录后再试。',
  'recording.err.noEngineTitle': '还没有配转写引擎',
  'recording.err.noEngineHint': '先到设置里加一条引擎并设为默认。',
  'recording.err.unreachableTitle': '连不上这个引擎',
  'recording.err.unreachableHint': '引擎那台机器可能没开机，或服务没起；可以改用其它引擎。',
  'recording.err.authFailedTitle': '接口拒绝了这份凭据',
  'recording.err.authFailedHint': '检查 API Key 是否填对、是否还有余额。',
  'recording.err.credentialTitle': '这条引擎没有凭据',
  'recording.err.credentialHint': '到设置里补上 API Key 或访问令牌。',
  'recording.err.notGrantedTitle': 'Key 有效，但这项服务没开通',
  'recording.err.notGrantedHint': '去豆包语音控制台开通录音文件识别，不用重填 Key。',
  'recording.err.tooLongTitle': '录音超过引擎的时长上限',
  'recording.err.tooLongHint': '把录音切短后分次提交。',
  'recording.err.truncatedTitle': '文稿被截断了',
  'recording.err.truncatedHint': '按失败处理，切短录音后重跑。',
  'recording.err.publicUrlTitle': '这条引擎只收公网链接',
  'recording.err.publicUrlHint': '要先把录音放到公网可访问的地址。',
  'recording.err.fileRequiredTitle': '没有音频文件',
  'recording.err.fileRequiredHint': '先上传音频，再导入。',
  'recording.err.uploadNotFoundTitle': '音频文件不在了',
  'recording.err.formatTitle': '这个格式引擎不认',
  'recording.err.formatHint': '换成 WAV 或 MP3 再试。',
  'recording.err.ffmpegTitle': '本机缺 ffmpeg，转不了格式',
  'recording.err.ffmpegHint': '先转成 WAV 再上传。',
  'recording.err.voiceprintUnavailableTitle': '这个说话人没有声纹',
  'recording.err.voiceprintUnavailableHint': '换一条给出声纹的引擎，或在文稿里手动改名。',
  'recording.err.voiceprintNotFoundTitle': '声纹条目已不存在',
  'recording.err.alreadyRunningTitle': '这条录音正在转写',
  'recording.err.alreadyDoneTitle': '转写已经结束',
  'recording.err.cancelledTitle': '已取消',
  'recording.err.interruptedTitle': '转写被重启打断',
  'recording.err.interruptedHint': '录音还在，重试即可。',
  'recording.list.title': '录音',
  'recording.list.loading': '读取中…',
  'recording.list.loadFailed': '读不到录音列表（{code}）',
  // #5766：列表/详情遇到后端已不存在的录音——就地移除后的中性提示（不红字报死）。
  'recording.list.ghostRemoved': '这条录音已不存在，已从列表移除。',
  'recording.list.empty': '还没有录音：点「导入」放一段音频进来。',
  'recording.list.speakerCount': '{n} 个说话人',
  'recording.list.segmentCount': '{n} 段',
  'recording.list.engineBackup': '{name}（备用）',
  'recording.list.backupBadge': '备用',
  'recording.list.progressEta': '{pct}% · 预计 {eta}',
  'recording.list.progressOnly': '{pct}%',
  'recording.list.errorLine': '错误码：{code}',
  'recording.list.runningNote': '进行中，完成后可删除',
  'recording.list.captureLockNote': '录音进行中，列表滑动与删除已锁定',
  'recording.doc.title': '录音文稿',
  'recording.doc.actionsLabel': '文稿操作',
  'recording.doc.loading': '正在读这份录音…',
  'recording.doc.loadFailedTitle': '打不开这份录音',
  'recording.doc.runningNote': '转写进行中：完成后正文会自动出现在这里。',
  'recording.doc.emptyNote': '这份录音没有可显示的正文。',
  'recording.doc.unknownSpeaker': '未知说话人',
  'recording.doc.truncatedWarn': '引擎撞到长度上限，正文可能不完整：换一段更短的音频更稳。',
  'recording.doc.failedTitle': '转写失败',
  'recording.doc.errNotGrantedHint': '火山账号还没开通录音转写服务：去火山控制台开通后重试。',
  'recording.doc.errGenericHint': '这份录音的转写没有完成，换一个转写引擎再试一次。',
  'recording.doc.exportBtn': '导出 Markdown',
  'recording.doc.forwardBtn': '交给智能体',
  'recording.doc.retryBtn': '重试',
  'recording.doc.cancelBtn': '取消转写',
  'recording.doc.deleteBtn': '删除',
  'recording.doc.renameBtn': '重命名',
  'recording.doc.exportedLine': '已导出：{path}',
  'recording.doc.forwardEmpty': '这份录音还没有正文可交出去。',
  'recording.action.more': '更多操作',
  'recording.action.export': '导出',
  'recording.rename.title': '重命名录音',
  'recording.rename.placeholder': '录音标题',
  'recording.rename.nameRequired': '标题不能为空。',
  'recording.delete.title': '删除这条录音？',
  'recording.delete.desc': '「{title}」的录音文件与文稿会被永久删除，无法恢复。',
  'recording.delete.confirm': '确认删除',
  'recording.summary.label': '整理',
  'recording.summary.action': '整理',
  'recording.summary.busy': '整理中…',
  'recording.summary.retry': '重新整理',
  'recording.summary.original': '原文',
  'recording.summary.view': '整理稿',
  'recording.summary.empty': '整理结果为空，再试一次。',
  'recording.voiceprint.title': '声纹管理',
  'recording.voiceprint.close': '关闭',
  'recording.voiceprint.rowActions': '声纹操作',
  'recording.voiceprint.renameBtn': '改名',
  'recording.voiceprint.deleteBtn': '删除',
  'recording.voiceprint.deleteConfirmBtn': '确认删除',
  'recording.voiceprint.saveBtn': '保存',
  'recording.voiceprint.cancelBtn': '取消',
  'recording.voiceprint.empty': '还没有登记声纹：用一段录音里的说话人登记，之后同样的声音会自动认人。',
  'recording.voiceprint.speechLabel': '语音 {time}',
  'recording.voiceprint.sourceLabel': '来自 {title}',
  'recording.voiceprint.registerTitle': '登记声纹',
  'recording.voiceprint.registering': '登记中…',
  'recording.voiceprint.registerBtn': '登记',
  'recording.voiceprint.registerEmpty': '没有可登记的录音：先转写完一份带说话人的录音。',
  'recording.voiceprint.registerHint': '该说话人至少要有 {min} 语音才能登记。',
  'recording.voiceprint.recordingLabel': '录音',
  'recording.voiceprint.speakerLabel': '说话人',
  'recording.voiceprint.nameLabel': '名字',
  'recording.voiceprint.namePlaceholder': '例如 张三',
  'recording.voiceprint.nameRequired': '名字不能为空。',
  // settings-panel 批 ②③件（2026-10-28）：生图设置节——两形态（seal OFF
  // 提示位 / seal ON 配置面）+ 调试中徽标。
  'settings.imagegenNotCompiled': '未编入（release 构建零痕迹）',
  'settings.imagegenNotCompiledHint': '本构建未开启 STAND_IMAGEGEN，生图能力面整体未编入，此处仅显示状态位；开发构建以 STAND_IMAGEGEN=1 启用。',
  'settings.imagegenEnabled': '启用生图',
  // fourfix 批 ③件（2026-10-29 作者令「整体精简」「前端永远不出现引用/keyRef/
  // secrets 指针这类字眼与解释文案」）：engine 内部措辞长文案（EnabledHint/
  // KeyHint/MissingKeyHint）与 keyRef 键（KeyRef/KeyRefRequired/KeySave）整链
  // 移除——面板只认「填 API Key 值、保存」；指针名对用户不可见。
  // jev-imagegen-align-llm 批（2026-11-02，契约 §D.3）：生图提供方名/空态提示 3 键。
  'settings.imagegenTypePlaceholder': '选择协议适配',
  'settings.imagegenModel': '模型',
  'settings.imagegenModelPlaceholder': '模型 ID',
  'settings.imagegenBaseUrl': '自定义端点（可选）',
  'settings.imagegenBaseUrlPlaceholder': '留空 = 适配器缺省端点',
  'settings.imagegenKeySaveFailed': '保存失败（{code}）',
  'settings.imagegenModelRequired': '模型不能为空',
  'settings.imagegenTypeRequired': '先选择协议适配',
  'settings.imagegenNameRequired': '先填写提供方名称',
  'settings.imagegenNameInvalid': '提供方名称只允许字母/数字/._-',
  // settings-panel-jev-imagegen 批（2026-10-29 作者令「然后 Jev/生图，也要像我们
  // LLM 这样，有个按钮来测试可用性」）：JeV 测试钮随 JeV 退役删除（2026-11-16）；
  // 生图两级（轻探活 + 实跑一次最小生成）保留。
  'settings.imagegenTestBtn': '测试可用性',
  'settings.imagegenTestTitle': '轻探活：key 解析 + 上游可达（models 端点）',
  'settings.imagegenGenBtn': '实跑一次最小生成',
  'settings.imagegenGenTitle': '真打上游：最小尺寸、最低质量实跑一次生成（产物进临时目录）',
  'settings.imagegenGenRunning': '生成中…（几秒到几十秒）',
  'settings.imagegenProbeModelsAbsent': '上游可达（models 面缺失，HTTP {code}）——鉴权未验证，以「实跑一次最小生成」为准',
  // settings-panel 批 B 件（2026-10-28）：每模型连接性测试钮。
  'provider.testModelTitle': '连接性测试：向该模型发一次最小真实调用',
  'provider.testRunning': '测试中…',
  'provider.testModelOk': '可用（{ms}ms）',
  'provider.testModelFailedHttp': '测试失败（HTTP {code}）',
  'provider.testModelFailedIo': '网络错误——无法到达引擎',
  // provider-quota-chip 批（2026-12-13）：provider 卡片套餐额度徽标（读数 =
  // POST /api/provider/quota，引擎侧 cc-switch 移植探测；不支持面/失败零注入）。
  'provider.quota.kind.fiveHour': '5h',
  'provider.quota.kind.weekly': '周',
  'provider.quota.kind.monthlyTools': '月工具',
  'provider.quota.kind.monthlyTotal': '月总',
  'provider.quota.kind.monthlyCode': '月编码',
  'provider.quota.kind.budget': '预算',
  'provider.quota.resetAt': '重置 ',
  'provider.quota.totalSpend': '累计 ',
  'provider.quota.budgetDuration': '预算周期',
  // executors panel（executor-registry 批，2026-10-03）
  'executors.hint': 'Delegate 任务由下方默认执行器执行。检测扫描 PATH 与常用安装前缀；外部 CLI 以 headless 模式在项目目录内运行。',
  'executors.empty': '尚无在册执行器。',
  'executors.defaultBadge': '默认',
  'executors.disabledBadge': '停用',
  'executors.detected': '已检测',
  'executors.notDetected': '未安装',
  'executors.builtIn': '内置',
  'executors.adapterPending': '适配器未就绪——本期仅检测与展示。',
  'executors.setDefault': '设为默认',
  // （此处原重复的 'settings.save' / 'settings.saved' 与上方同名键逐字相同，已于
  // 2026-10-03 移除，使本地化对象不再有重复键；JS 取最后一个值，两副本完全相同，
  // 故行为不变。）
  'settings.providers': '服务商',
  'settings.webSearch': '联网工具',
  'settings.webSearchActive': '当前使用',
  'settings.webSearchStatus': '运行状态',
  'settings.webSearchStatusBuiltin': '系统自带（默认）',
  'settings.webSearchStatusReady': '已启用',
  'settings.webSearchStatusMissingKey': '未配置密钥',
  'settings.webSearchStatusDown': '连接异常',
  'settings.webSearchProviderBuiltin': '系统自带（默认）',
  'settings.webSearchCapZhipu': '搜索 + 抓取',
  'settings.webSearchCapDeepSeek': '搜索 + 抓取',
  'settings.webSearchCapKimi': '搜索 + 抓取',
  'settings.webSearchCapOpenAi': '搜索（抓取回落系统自带）',
  'settings.webSearchCapAnthropic': '搜索 + 抓取',
  'settings.webSearchCapMiniMax': '搜索（抓取回落系统自带）',
  'settings.webSearchEmptyList': '暂未添加外部联网服务商，当前使用系统自带联网工具。',
  'settings.webSearchKeyOk': 'API Key 已配置',
  'settings.webSearchKeyMissing': '未配置 API Key',
  'settings.webSearchAddTitle': '添加联网服务商',
  'settings.webSearchEditTitle': '编辑联网服务商：{name}',
  'settings.webSearchModalName': '备注名称（可选）',
  'settings.webSearchModalNamePlaceholder': '留空默认使用服务商名',
  'settings.webSearchModalType': '服务商',
  'settings.webSearchModalPlan': '接入方案',
  'settings.webSearchPlanZhipuCoding': 'Coding Plan 套餐 (MCP)',
  'settings.webSearchPlanZhipuPayg': '按量付费 API',
  'settings.webSearchPlanMiniMaxCn': '国内版 (minimaxi.com)',
  'settings.webSearchPlanMiniMaxGlobal': '国际版 (minimax.io)',
  'settings.webSearchTypeZhipu': '智谱 (BigModel)（搜索 + 抓取）',
  'settings.webSearchTypeDeepSeek': 'DeepSeek（搜索 + 抓取）',
  'settings.webSearchTypeKimi': 'Kimi (Moonshot)（搜索 + 抓取）',
  'settings.webSearchTypeOpenAi': 'OpenAI（联网搜索）',
  'settings.webSearchTypeAnthropic': 'Claude (Anthropic)（搜索 + 抓取）',
  'settings.webSearchTypeMiniMax': 'MiniMax（联网搜索）',
  'settings.webSearchNameRequired': '请输入有效服务商名称',
  'settings.webSearchTest': '测试连通',
  'settings.webSearchSaved': '联网工具配置已保存',
  'settings.webSearchSaveFailed': '保存失败',
  'settings.webSearchTestFail': '测试失败',
  'settings.webSearchKeyRequired': '请输入有效的 API Key',
  'settings.providersSummary': '{n} 个已配置服务商',
  // 作者 2026-12-14 10:27 令：面板标题改「模型配置」+ 去「N 类会话模型」计数行
  // ——modelsSummary 与零消费死键 modelChainTitle 删除，入口行用 DisclosureTitle。
  // 服务商类型（provider-add-tabs 批 2026-11-06）：面板顶部类型标签的词面。
  // 按「术语按英文统一」批的口径走英文原词，两语言同值（不是漏翻译）。
  'settings.providerType.llm': 'LLM',
  'settings.providerType.imagegen': 'Image generation',
  // 类型枚举投影读取失败 / 与面板行为绑定不一致（都是失败闭合态，不指路）。
  'settings.providerTypesError': '服务商类型清单读取失败',
  'settings.providerTypesDrift': '有服务商类型未接入面板',
  'settings.enabled': '启用',
  'settings.cfgCard.saved': '已保存',
  'settings.cfgCard.keyReentryPlaceholder': '已配置——重新输入即覆盖',
  'settings.cfgCard.keyPlaceholder': '输入 key 值…',
  // secrets-frontend（2026-09-27）：设置页入口行，打开独立密钥弹窗
  // （js/secretsPanel.js）——标题与按钮共用一个键。
  'settings.secrets': '密钥',
  // secrets-ui-redesign（2026-10-08 设计稿落定）：入口行改玻璃行卡——
  // 行名「密钥管理」+「N 个密钥」副词 + count pill（数量由 GET /api/secrets 读取，
  // 元数据 only）。
  'settings.secretsManage': '密钥管理',
  'settings.secretsCount': '{n} 个密钥',
  'settings.secretsNone': '尚无密钥',
  // 配置面风格统一批②（2026-10-31 作者令）：设置页顺序节（/model 顺序编辑器
  // 同款内容面，两份共享同一状态/保存通道）。
  // 精简批（作者令 2026-11-01）：标题「模型回退链」→「模型选择顺序」；说明
  // 压到一行以内（超长删繁就简，不再折行）。作者 2026-12-14 10:27 令：值改「模型配置」。
  'settings.modelChainDisclosureTitle': '模型配置',
  // 作者报告 2026-12-14（清残留批）：说明一行的 settings.modelChainSectionHint 随该行退役、
  // settings.modelRulesTitle / settings.modelRulesHint 随规则编辑器搬去 /model 面板后**零消费**
  // ——三键连根拔除（防复活钉 = tests/model-chain-slim.spec.mjs 的 RETIRED_KEYS）。
  'modelRules.source': '源码',
  'modelRules.diagramEmpty': '暂无规则。',
  'modelRules.draftLabel': '规则草稿',
  'modelRules.referenceTray': '规则节点引用',
  'modelRules.referenceMissing': '失效：节点不存在',
  'modelRules.referenceInvalidText': '[引牌失效 · {label} · {reason}]',
  'modelRules.referenceRemove': '移除引用 {label}',
  'modelRules.referenceLimit': '最多引用 8 个节点',
  'modelRules.stage': '暂存预览',
  'modelRules.apply': '应用',
  'modelRules.reject': '拒绝',
  'modelRules.retry': '重试该操作',
  'modelRules.stagedDiff': '暂存差异（相对已保存）',
  'modelRules.noChanges': '无改动。',
  'modelRules.errLine': '第 {line} 行',
  'modelRules.loading': '加载中…',
  'modelRules.loadError': '脚本无法解析，求值已停用',
  'modelRules.loadFailed': '读取规则失败',
  'modelRules.saveFailed': '保存失败',
  'modelRules.modeSaved': '模式已保存',
  'modelRules.applied': '已应用',
  'modelRules.rejected': '校验未通过，未保存',
  // 模型设置页 switch 档（2026-11-21）整列退役（2026-12-14 清残留批）：开关 + 当前态两行
  // （model.modeSeparateHint / model.modeStateUnified / model.modeStateSeparate）与类别页签
  // （settings.modelRoleTabs）连根拔除（整句注记 settings.modelModeUnifiedNote 早前已退），
  // 防复活钉 = tests/model-chain-slim.spec.mjs。
  // /model 面板文案（modelcfg Phase 1）
  'model.title': '模型配置',
  'model.modeUnified': '全部跟随默认 Bot',
  'model.modeSeparate': '分开配置',
  'model.mainChain': 'Bot 默认模型链',
  'model.addModel': '添加模型',
  // fallback 废除批（2026-11-06 20:36 作者令「不再支持模型fallback」）：顺序面退役
  // ——每类恒单模型；失效 = 失效态静默等待 + 面板显式切换。
  'model.orderNote': '每类会话固定一个模型——出错不再自动切换（模型失效在子代理面板标失效、静默等待）',
  'model.followers': '跟随方',
  'model.followsBotDefault': '跟随智能体默认',
  'model.independent': '已独立配置',
  'model.makeIndependent': '独立配置',
  'model.restoreFollow': '恢复跟随默认模型',
  'model.restoreFollowConfirm': '恢复跟随将清除该角色的独立链，生效链变为 Bot 默认模型链（{chain}）。继续？',
  'model.effectivePreview': '生效链（实时预览）',
  'model.kernelNote': 'kernel 是每次委派临时实例，改链自下一轮对话生效',
  'model.errDuplicate': '该模型已在链中',
  'model.unavailable': '当前不可用（{reason}）',
  'model.healthFiltered': '健康层过滤中',
  // 模型不可用时段（model-schedule-unavailable 批 2026-10-29）：面板灰显/标注面。
  'model.scheduleRestrictedTitle': '不可用时段 {windows}——窗内自动跳过该模型',
  'model.scheduleRestrictedSuffix': '{windows} 不可用',
  'model.saved': '已保存',
  'model.divergedBar': '{roles} 已独立配置，不受主链影响',
  'model.divergedView': '查看',
  'model.seedNote': '未配置，请明确选择模型后再发起请求',
  'model.singleModelNote': '单模型：模型失效时会话进入失效态、静默等待恢复；可在子代理面板或具体对话框里切换模型',
  'model.loadFailed': '加载失败',
  'model.rateLimited': '请求过于频繁，{n} 秒后重试',
  'model.rateLimitedExhausted': '请求过于频繁，请稍后重试',
  // 台账 #937：面板级降级面（全角色读数失败 —— 静默僵面修复）。提示给全
  // 真因两支 + 恢复路径。
  'model.loadFailedHint': '未登录或引擎不可达——登录（见顶部横幅）后点「重试」重新拉取。',
  'model.retry': '重试',
  'model.roleBotDefault': 'Bot 默认模型',
  // 三类收敛批（2026-12-11）后角色名只剩 bot-default / subagent 两枚（面板角色表
  // ROLE_KEY，modelPanel.js:162 只映射两键）：旧四/五类时代的 model.roleExecutor /
  // roleKernel / roleGeneral / roleNode 零消费，2026-12-14 清残留批连根拔除。
  'model.roleSubagent': '子智能体',
  'model.smallLlm': '小LLM',
  // 简化批（作者令 2026-12-14 19:02）：面板只留三类，「Bot 默认模型」改称作者原话的
  // 「智能体默认」；说明行去掉 Temp 字样（Temp 行已移出面板，值仍保留在存储里）。
  'model.defaultBot': '智能体默认',
  // 说明行（作者令 2026-12-14 第二阶段逐字）：「Bot 会话默认走此模型。」——12:43 批退役
  // 的是其它卡上重复的灰字状态句，本行是作者点名要留的那一句，随本批回册。
  'model.defaultBotStatus': 'Bot 会话默认走此模型',
  'model.defaultBotInfo': '覆盖所有 Bot 会话的默认模型。当 Bot 资料卡或当前会话未单独指定模型（含文档临时会话未单独指定时），统一使用此默认模型。',
  // 控件小字标签（作者令 2026-12-14 20:55：说清哪个下拉调模型、哪个调思考强度）。
  'model.fieldModel': '模型',
  'model.fieldThinking': '思考强度',
  // 子智能体行移出面板后的去向指引（一行灰字）。
  'model.subagentMovedHint': '子智能体模型在 Bot 资料页调整。',
  'model.defaultSmallLlmInfo': '覆盖轻量、快速后台任务（如会话自动标题、摘要提炼、记忆抽取与辅助判断等）的默认模型；未单独配置时回落到智能体默认模型。',
  'model.infoLabel': '{label} 说明',
  'bot.subagentModel': '子智能体默认模型',
  'bot.subagentModelFollow': '跟随全局子智能体默认',
  // 生效范围读数（作者令 2026-12-14 第二阶段：Bot 资料页改模型先问两档，答案在行下
  // 以「已选：…（保存后生效）」示人；按 ✓ 整页保存才真写）。
  'bot.subagentScopeNewOnly': '仅新派发',
  'bot.subagentScopeWithRunning': '同时切换在跑任务',
  'bot.subagentScopeReadout': '已选：{scope}（保存后生效）',
  // Bot 级思考字段（thinking-mode-gap 阶段 2 批，2026-12-14）；作者令同日「Bot 资料页
  // 只调整子智能体的模型」：主会话思考行与其键 bot.mainThinking 已退役——主会话思考
  // 入口 = 设置 → 模型配置 →「Bot 默认模型」行的思考强度格。
  'bot.subagentThinking': '子智能体思考',
  // Bot 默认执行器（#5146）：下拉只列本机已装执行器，空 = 跟随全局默认 executor.default。
  'bot.defaultExecutor': '默认执行器',
  'bot.defaultExecutorFollow': '跟随全局默认',
  'bot.defaultExecutorFollowDesc': '使用全局默认执行器',
  'bot.defaultExecutorVersion': '版本 {version}',
  'bot.defaultExecutorLoading': '读取本机执行器…',
  'bot.defaultExecutorUnavailableOption': '当前值不可用（本机未检测到）',
  'bot.defaultExecutorUnavailableHint': '「{id}」当前不可用：请先安装 CLI 并加入 PATH，重开资料卡后可选。',
  'bot.defaultExecutorNoneInstalled': '本机未检测到已安装的执行器。请先安装执行器 CLI 并加入 PATH，重新打开资料卡后即可选择。',
  'bot.defaultExecutorNoExternalHint': '本机未检测到外部执行器；如需使用，请先安装对应 CLI 并重新打开资料卡。',
  'bot.defaultExecutorProbeFailed': '无法读取本机执行器列表，请稍后重新打开资料卡。',
  'bot.profileSaved': '已保存',
  // 删干净批（2026-12-14）：settings.modelDefaultsSectionHint 在两棵树里都零消费（grep 命中只剩
  // locales 自身），随死键整排退役；feat/base 27a8f20fd 只改过它的文案，该文案改动随键一并作废。
  // （简化批独立做了同一个删除，两侧一致：键已不在册。）
  'model.viaSlash': '用 /model 命令编辑',
  'model.currentRun': '当前运行',
  'model.switchConfirmTitle': '确认切换模型',
  'model.switchConfirmMessage': '将「{role}」切换到「{model}」。请选择仅用于后续新派发，还是同时切换当前运行中的任务。',
  'model.switchConfirmMessageWithCount': '将「{role}」切换到「{model}」。当前有 {count} 个运行中任务，请选择生效范围：',
  'model.switchConfirmMessageNoRunning': '将「{role}」切换到「{model}」。当前没有运行中任务，新模型将用于后续新派发。',
  'model.switchNewOnly': '仅新派发',
  'model.switchAlsoRunning': '同时切换在跑任务',
  'model.switchCancel': '取消',
  // jev-imagegen-align-llm 批（2026-11-02，契约 §D.4）：/model 里的生图新分组 =
  // 「该配置节当前使用哪个提供方」的指针切换器（不是 agent 模型链）；Jev 分组随
  // JeV 退役删除（2026-11-16）。
  'model.groupImagegen': '生图',
  'model.groupSwitch': '切换',
  'model.groupSwitched': '已切换到 {name}',
  'settings.editRawJson': '编辑原始 JSON',
  'settings.reload': '重新加载',
  // 件四 · 设置页身份卡本地化（作者令 2026-11-02「头像在上，下面是用户名和邮箱…
  // 点击胶囊直接进自己的 profile 设置页」）。zh/en **同键对称**新增（14 键 × 2 文件）。
  'settings.identityNotSignedIn': '未登录',
  'settings.identityBound': '已绑定',
  'settings.identityNotBound': '未绑定',
  'settings.identityUnknown': '未知',
  'settings.avatarChangeUnavailable': '账号服务暂未提供头像上传接口，图片未上传。',
  'settings.profileSelf': '个人资料',
  'settings.profileClose': '关闭',
  'settings.profileUsername': '用户名',
  'settings.profileNickname': '昵称',
  'settings.profileEmail': '邮箱',
  'settings.profileGithub': 'GitHub 绑定',
  'settings.profileGoogle': 'Google 绑定',
  'settings.profileReadonlyNote': '以下均为账号服务当前返回的真实读数，客户端不缓存、不代填。',
  'settings.accountServiceUnavailable': '账号服务暂未提供该接口，当前无法在应用内修改。',
  'settings.connection': '连接状态',
  'settings.connected': '已连接',
  'settings.disconnected': '已断开',
  'settings.updateChannel': '更新通道',
  'settings.updateStatus': '版本状态',
  'settings.checkingUpdate': '正在检查更新…',
  'settings.upToDate': '已是最新版本',
  'settings.updateAvailable': '发现新版本',
  'settings.channelSwitchAvailable': '目标通道版本',
  'settings.updateCheckFailed': '检查更新失败',
  'settings.retryCheck': '重试',
  'settings.recheckUpdate': '重新检查',
  'settings.updateNow': '更新',
  'settings.updating': '正在更新…',
  'settings.updateStarted': '更新已启动，正在重启…',
  'settings.updateFailed': '更新失败',
  // 更新检查/更新执行键组（settings.checkUpdate/checking/upToDate/updateAvailable/
  // updateNow/updating/updateLater/updateError + update.phase.*/update.versions/
  // update.impact/update.receipt.*/update.reason.*/update.source.*）已随 auth-trim 批
  // （2026-10-20 作者令）整体删除：设置页「更新」功能退役，未来由官网统一检测更新取代。

  // 「重启服务」整链文案已随 settings-ios-rows 批（2026-11-06 作者令「底部的重启
  // 服务去掉」）删除：restart.phase.*（restartStatus 相位）与 settings.restart /
  // settings.restartConfirm / settings.restartAccepted / settings.restartFailed
  // 十键零消费（唯一消费者 #restart-status 状态行同批移除）。后端 WS `restart`
  // 命令保留（其余消费方仍在），前端零发射面。
  'settings.fileCache': '文件缓存',
  'settings.fileCacheClear': '清空文件缓存',
  'settings.fileCacheClearConfirm': '确认清空？',
  'migration.panelRowTitle': '打包数据',
  'migration.claimBannerTitle': '{n} 个本机项目可绑定到当前设备',
  'migration.claimBannerDesc': '仅更新设备标记，不移动文件',
  'migration.claimBtn': '绑定到本机',
  'migration.claimingBtn': '正在绑定…',
  'migration.claimedSuccess': '已将 {n} 个项目绑定到本机',
  'migration.claimedNone': '没有需要绑定的本机项目',
  'migration.reclaimPreviewTitle': '认领本机项目预览',
  'migration.reclaimPreviewLoading': '正在扫描项目…',
  'migration.reclaimWillChangeTitle': '将被改写的项目',
  'migration.reclaimWillChangeEmpty': '没有需要改写的项目',
  'migration.reclaimSkippedTitle': '被保护跳过的项目',
  'migration.reclaimColProject': '项目名称',
  'migration.reclaimColCurrentDevice': '现归属',
  'migration.reclaimColTargetDevice': '将改为',
  'migration.reclaimColReason': '跳过原因',
  'migration.reclaimReasonRemoteOrigin': '远端 origin 保护（不改写）',
  'migration.reclaimReasonWorkspaceMissing': '工作区目录在本机不存在',
  'migration.reclaimConfirmBtn': '确认绑定',
  'migration.reclaimCancelBtn': '取消',
  'migration.reclaimUndoBtn': '撤销本次绑定',
  'migration.reclaimUndoingBtn': '正在撤销…',
  'migration.reclaimUndoSuccess': '已按备份还原 {n} 个项目',
  'migration.retentionTitle': '打包内容概览',
  'migration.barRetained': '必带数据',
  'migration.barEphemeral': '可选数据',
  'migration.barExpired': '不会带入',
  'migration.allSessions': '包含全部历史后台会话',
  'migration.allSessionsHint': '关闭仅必带数据（丢弃难找回）；开启含归档、附件、社交镜像',
  'migration.exportBtn': '打包导出',
  'migration.importBtn': '导入数据包',
  'migration.previewBtn': '预览打包清单',
  'migration.loading': '正在统计…',
  'migration.previewLoading': '正在扫描数据目录…',
  'migration.previewError': '预览加载失败',
  'migration.exportTitle': '打包导出数据',
  'migration.exportDirLabel': '存放路径',
  'migration.exportDirPlaceholder': '请选择本机存放目录（默认桌面）',
  'migration.choosePathBtn': '选择路径',
  'migration.exportPassLabel': '设置保护口令',
  'migration.exportPassConfirmLabel': '再输入一次确认',
  'migration.exportPassHint': '用于解锁包内凭据',
  'migration.exportPassMismatch': '两次输入的口令不一致',
  'migration.exportPassEmpty': '请输入保护口令',
  'migration.exportStartBtn': '开始打包导出',
  'migration.exportingBtn': '正在打包…',
  'migration.exportDoneTitle': '数据包已生成',
  'migration.exportDoneDesc': '已保存至下方本机路径',
  'migration.exportBlockedTitle': '无法开始数据导出',
  'migration.exportBlockedMsg': '需要停止所有运行中的 Agent 才可开始数据导出',
  'migration.exportBlockedHint': '检测到以下仍在运行的 Agent 或后台任务，请先全部停止后再试：',
  'migration.importBlockedTitle': '无法开始数据导入',
  'migration.importBlockedMsg': '需要停止所有运行中的 Agent 才可开始数据导入',
  'migration.importTitle': '导入数据包',
  'migration.importFileLabel': '数据包路径',
  'migration.importFilePlaceholder': '请选择本机数据包文件（.tar.gz）',
  'migration.chooseFileBtn': '选择数据包',
  'migration.importPassLabel': '输入保护口令',
  'migration.importPassHint': '用于解锁包内凭据（如有加密，最多尝试 3 次）',
  'migration.importVerifyBtn': '校验并导入',
  'migration.importVerifyingBtn': '正在校验…',
  'migration.importingBtn': '正在导入…',
  'migration.importAttemptsLeft': '口令不正确，还可再试 {n} 次',
  'migration.importAttemptsExhausted': '口令连续输错 3 次，请关闭弹窗核对后再试',
  'migration.importConfirmTitle': '检测到本机已存在数据',
  'migration.importConfirmDesc': '检测到本机已存在数据，继续导入将先完整备份当前本地数据，再执行导入。',
  'migration.importConfirmContinue': '继续导入',
  'migration.importDoneTitle': '数据包导入完成',
  'migration.importDoneEmptyDesc': '本机原无用户数据，已安全完成导入。',
  'migration.importDoneBackupDesc': '已先将原本地数据完整备份至以下安全路径，并完成新数据包导入：',
  'migration.copyPathBtn': '复制路径',
  'migration.copiedPathBtn': '已复制',
  'migration.step1': '校验 Stand 数据包格式与完整性',
  'migration.step2': '校验口令并解密凭据',
  'migration.step3': '检测本机数据状态（空态直导 / 非空先备份）',
  'migration.step4': '写入对话、项目与任务记录',
  'migration.step5': '刷新检索索引并绑定本机项目',
  'migration.previewTitle': '打包清单预览',
  'migration.previewTierATitle': '必带数据（用户数据）',
  'migration.previewTierBTitle': '可选数据（随「包含全部历史后台会话」开关带入）',
  'migration.previewTierBOn': '当前开关已开启：将随包导出',
  'migration.previewTierBExcluded': '未计入',
  'migration.previewDefaultTotal': '默认开关下打包大小',
  'migration.previewAllHistoryTotal': '打开「包含全部历史」后',
  'migration.previewColDir': '目录',
  'migration.previewColSize': '体量',
  'migration.previewColEngine': '存储引擎',
  'migration.previewColMethod': '快照方式',
  'migration.previewColDetail': '说明 / 理由与后果',
  'migration.cancel': '取消',
  'migration.close': '关闭',
  'workspacePicker.selectFile': '选择此文件',
  'settings.fileCacheEntries': '条',

  // Provider card fields
  'provider.baseUrl': 'Base URL',
  'provider.models': '模型',
  'provider.remove': '移除',
  'provider.removeConfirm': '确定移除服务商 "{name}"？',
  'provider.removeNamed': '移除服务商 {name}',
  'provider.edit': '编辑服务商：{name}',
  'provider.add': '添加服务商',
  'provider.id': '服务商 ID',
  'provider.idPlaceholder': '如 openai、zhipu',
  'provider.keyPlaceholder': '留为 *** 保持不变',
  'provider.keyRequired': '新建服务商需要 API Key',
  'provider.required': '必填',
  'provider.protocol': '接口格式',
  'provider.idRequired': '请填写服务商 ID',
  'provider.noSpaces': '服务商 ID 不能包含空格',
  'provider.baseUrlRequired': '请填写 Base URL',
  'provider.modelRequired': '至少需要一个模型',

  // chain-ctxbound：contextWindow 入口上限校验（与引擎侧 clamp 成对防线）
  'provider.ctxInvalid': '模型 {id}：上下文窗口须为 ≥1 的整数（当前值「{value}」）',
  'provider.ctxExceedsModel': '模型 {id}：上下文窗口 {value} 超过该模型上报的上限 {max}',
  'provider.ctxExceedsCeiling': '模型 {id}：上下文窗口 {value} 超出支持的绝对上限 {max}',
  'provider.ctxDefaulted': '以下模型未填写上下文窗口，已按默认值 {def} 保存：{ids}',
  'provider.ctxClampedToMax': '模型 {id}：默认值 1,000,000 超过该模型上报的上限，已按 {max} 保存',
  // provider-model-autofill 批 C：自动预填来源与只读识图徽标（仅 toast / title）
  'provider.ctxPrefilled': '模型 {id}：上下文窗口已按{source}预填为 {value}',
  'provider.ctxSourceProvider': '服务商返回',
  'provider.ctxSourceCatalog': '内置模型目录',
  'provider.ctxSourceTitle': '上下文窗口来源：{source}（可手改）',
  'provider.visionBadgeTitle': '识图能力（仅展示）· 来源：{source}',
  // 模型不可用时段（model-schedule-unavailable 批）：**只保留 provider 级一份**
  // （config-single-source 批，作者裁定④ 2026-11-05）。常显文字只留标签与空态
  // 事实句（「无限制」），解释收进 `?` 悬停提示（裁定⑤）。
  'provider.unavailableWindows': '不可用时段',
  'provider.unavailableWindowsHint': '该服务商全部模型统一生效；跨午夜写 23:00-07:00',
  'provider.maxConcurrentActors': '同时派发上限',
  'provider.maxConcurrentActorsPh': '留空 = 不限',
  'provider.maxConcurrentActorsInvalid': '同时派发上限须为正整数',
  'provider.unavailableWindowsPlaceholder': 'HH:mm-HH:mm',
  'provider.unavailableWindowsInvalid': '不可用时段格式错误：「{value}」（需 HH:mm-HH:mm，且开始≠结束）',
  'provider.unavailableWindowsEmpty': '无限制',
  'provider.unavailableWindowsAdd': '添加不可用时段',
  'provider.unavailableWindowsDaysReadonly': '按星期 · 手编只读',
  'provider.unavailableWindowsDays': '生效星期',

  // ── 时间滚轮选择器（time-wheel-picker 实施批 2026-11-03，组件单源 js/timeWheel.js）──
  // 设计出处 docs/design/20261101_163000_time-wheel-picker-spec__*.zh-CN.md §7/§9。
  'timewheel.titleRange': '选择时间段',
  'timewheel.titlePoint': '选择时间',
  'timewheel.cancel': '取消',
  'timewheel.confirm': '确定',
  'timewheel.sepTo': '至',
  'timewheel.editRange': '编辑时间段',
  'timewheel.editPoint': '编辑时间',
  'timewheel.crossDay': '跨零点时段：至次日 {to} 结束（合法，同现役跨午夜语义）',
  'timewheel.equalError': '起止不能相同（零长度时段无意义，后端校验会拒绝）',
  'timewheel.exactInput': '精确输入 HH:mm',
  'timewheel.startHour': '开始·时',
  'timewheel.startMin': '开始·分',
  'timewheel.endHour': '结束·时',
  'timewheel.endMin': '结束·分',
  'timewheel.hourUnit': '时',
  'timewheel.minUnit': '分',
  'timewheel.dateLabel': '日期',
  'timewheel.daysLabel': '生效星期',
  'timewheel.everyDay': '每天',
  'timewheel.mon': '一',
  'timewheel.tue': '二',
  'timewheel.wed': '三',
  'timewheel.thu': '四',
  'timewheel.fri': '五',
  'timewheel.sat': '六',
  'timewheel.sun': '日',
  'timewheel.presetAllDay': '全天',
  'timewheel.presetNight': '深夜 23–08',
  'timewheel.presetDay': '白天 09–18',
  'timewheel.presetAfternoon': '午后 14–18',
  'timewheel.deadline': '截止时间',
  // 日期档（search-page-density 批 2026-11-21）：搜索页「日期」tab 的滚轮标题与三列
  // 单位 —— 与时段/单点档同一份组件，文案按「滚动这一列选什么」直译。
  'timewheel.titleDate': '选择日期',
  'timewheel.yearUnit': '年',
  'timewheel.monthUnit': '月',
  'timewheel.dayUnit': '日',

  // Model fields in modal
  'model.idPlaceholder': '模型 ID',
  'model.contextPlaceholder': '上下文',
  'model.add': '+ 添加模型',

  // Provider model-list auto-fetch (B1)
  'provider.fetchModels': '获取模型列表',
  'provider.fetchingModels': '正在获取模型列表…',
  'provider.fetchModelsLoaded': '已获取 {count} 个模型，可从下拉选择',
  'provider.fetchModelsFailed': '未能自动获取模型列表，请手动输入',
  'provider.modelSelectPlaceholder': '选择模型…',
  'provider.keyValid': '密钥有效',

  // === Mail delivery mode badges ===
  'mailDelivery.queue': '排队',
  'mailDelivery.immediate': '即时',
  'mailDelivery.queueTitle': 'Queue：排队，当前任务完成后逐条处理',
  'mailDelivery.immediateTitle': 'Immediate：即时注入到对话',
  // 根收件镜像次级标签（Mail 根收件串显修复批 2026-12-01，裁定 A）：开关打开时镜像腿
  // 写入非收件会话流的注入行（mirror 键在场）⇒ 来源标签行尾渲染（正文/附件照常全量）。
  'mirrorBadge.rootInbox': '根收件镜像',
  'mirrorBadge.rootInboxTitle': '镜像自会话 {sid} 的根收件箱（本会话非收件人）',
  // === 跨设备 Nebula 邮件（device-mail 批，2026-09-15）===
  // 注入的 `agent_mail` 蓝气泡标签（后端 source='deviceMail'；{device} = 对端
  // from_device 显示名）。
  'deviceMail.fromDevice': '来自 {device} 的 {agent}',
  'deviceMail.injectFailed': '来自 {device} 的跨设备 {agent} 邮件注入失败（已重试 {attempts} 次）——未注入任何内容（详见日志）。',
  // mailmodel batch (2026-09-25): the mailType.* label table is removed — the Mail
  // tool's `type` parameter is retired, and pending-mail badges render the protocol
  // raw value directly (flowViewers.js).

  // === Session context menu (already Chinese) ===
  'ctx.markUnread': '标记为未读',
  'ctx.pin': '置顶',
  'ctx.unpin': '取消置顶',
  'ctx.moveToFolder': '移动到文件夹',
  'ctx.removeFolder': '移出文件夹',
  'ctx.noFolders': '无可用文件夹',
  'ctx.rename': '重命名',
  'ctx.newSubfolder': '新建子文件夹',
  'ctx.moveOut': '移出文件夹',
  'ctx.deleteFolder': '删除文件夹',
  'ctx.selectAll': '全选 ({count})',
  'ctx.deselectAll': '取消全选',
  'ctx.batchDelete': '删除选中的 {count} 个会话',
  'ctx.batchCancel': '取消选择',
  'ctx.setProjectRoot': '设置项目目录',
  'ctx.editRules': '编辑规则',
  'ctx.createRules': '创建规则',

  // === Rules ===
  'rules.title': '项目规则',
  'rules.placeholder': '输入此文件夹的项目规则…\n子文件夹会自动继承父文件夹的规则。',
  'rules.delete': '删除',

  // === Path ===
  'path.root': '根目录',

  // === Session sidebar ===
  'session.namePlaceholder': '会话名称...',
  'session.delete': '删除此会话',
  'session.dropDelete': '拖放以删除',
  'session.dropDeleteCount': '拖放以删除 {count} 个会话',
  // 会话页头同构批（件二+件三，2026-11-02）：右上三点键的无障碍名（仅图标钮）
  // + 设备会话三点菜单的「设备描述」项（设备无 Profile 面 ⇒ 入口 = 既有描述编辑面板）。
  'session.more': '更多',
  'session.deviceDesc': '设备描述',
  'folder.newPlaceholder': '新文件夹名称…',

  // === Delete modals ===
  'delete.sessionTitle': '删除会话',
  'delete.sessionMsg': '删除会话 "{name}"？',
  'delete.batchTitle': '批量删除会话',
  'delete.batchMsg': '删除 {count} 个选中的会话？',
  'delete.folderTitle': '删除文件夹',
  'delete.folderMsg': '删除文件夹 "{name}"？\n其中的会话将移至根目录。',


  // === Chat area ===
  // freezetimeout B2 · §16 逐字表（真源 = 诊断件 §5）：chat.timeout 由错误语义
  // 「响应超时」改为状态语义「仍在处理」；新增两条 stillProcessing key。
  'chat.timeout': '仍在处理',
  'chat.stillProcessing': '仍在处理，暂未收到新进展',
  'chat.stillProcessing.interrupt': '仍要中断并重试',
  // freezetimeout obsfix 微批 ①（作者令「真死文案如实态」）· §16 逐字表新增 1 条 key：
  // 看门真死分支（阶梯到顶 ∧（WS 已断 ∨ 无任何活性证据））的断开如实态文案，
  // 替代原先沿用的 `chat.timeout`「仍在处理」（真死态显示「仍在处理」语义相悖，
  // 判词位 O-1）。`chat.timeout` 冻结值维持不动 ⇒ 慢速分支与后端 timeout 帧路径零变动。
  'chat.connectionLost': '连接已断开，点击重试',
  'chat.retry': '重试',
  // A 支 · 滚动跟随收敛：新增消息胶囊（计数 = 自离开底部以来新增的消息行数）
  'chat.newMessages': '↓ {n} 条新消息',
  // 回到底部（单实现批 2026-11-06，js/scrollPill.js）：无未读、只是往上翻得够远
  // （距底 ≥ SHOW_AFTER_PX）时的文案 —— 与上面计数档**同一枚**胶囊的第二个档。
  'chat.backToBottom': '回到底部',
  // 「N 条未读 · 跳到最早未读」（unreadjump 批 2026-12-05 · 作者原话「像飞书那样的
  // 一键跳转到未读消息」）。计数档胶囊与消息列表页入口**同一句文案**（同一件事，
  // 禁第二套说法）；计数为 0 时不出现（显隐口径在 scrollPill / renderUnreadJumpEntry）。
  'chat.unreadJump': '{n} 条未读',
  // 搜索跳转回位胶囊（作者令 2026-11-01，searchReturnPill.js）：锚在 ⇒ 回跳转前
  // 位置；锚失 ⇒ 诚实降级回最新。
  'chat.backToPrevPosition': '回到跳转前位置',
  'chat.backToLatest': '回到最新',
  'chat.confirm': '确认',
  'chat.answeredViaChatInput': '已通过输入框回答',
  'chat.cancel': '取消',
  'chat.allow': '允许',
  'chat.deny': '拒绝',
  // 写类确认卡（cu-write-card 批 2026-12-02 · 样张作者 01:58 认可）：
  // 问句按动词派生；允许键「允许执行」——写类是系统级动作，泛「允许」不足说明批的是什么。
  'chat.allowToolWrite': '允许这次桌面{action}吗？',
  'chat.allowExecute': '允许执行',
  // 裁决卡可答批（2026-12-14）：HumanDecision 转人工卡的回落「继续」标签——后端
  // options 在场时以载荷为准，本键只在旧帧无 options 时兜底（与引擎缺省选项同文）。
  'chat.decisionContinue': '继续（本拍不打断）',
  // 裁决卡白话（作者 2026-12-14 19:51「改用户口吻」批）：固定文案中英同处维护；
  // 机制细节（空烧判定/冻结/worktree/gate 名）只进日志，不上卡面。
  'chat.decisionTitle': '这个任务卡住了，需要你决定',
  'chat.decisionContinueRun': '继续运行',
  'chat.decisionAbandon': '放弃任务',
  'chat.decisionStuck': '它连续 {n} 次没有任何进展，已先停下来等你决定。继续运行会从它停下的地方接着做；放弃任务会结束它，已写出的文件保留。',
  // cardguard（作者裁定 2026-09-17 · #687①）：含卡片哨兵的工具结果不再以 <pre>
  // 兜底渲染原文 ⇒ 走卡片路径，提取失败时显示本占位（🔴 原文不进 DOM）。
  'chat.toolCardUnavailable': '卡片内容不可用（未渲染原始数据）',
  // 工具卡折叠控件（ui-unification-20261103-chat-stream）：长输出默认折叠，
  // 控件明示全文行数；收起文案与 aria-expanded 联动（收起态回显行数）。
  // 过程泄漏修复批（2026-11-04）：收起态 = 单行摘要，行数/文案改挂 title
  // （无视觉噪声的可达性面），默认面不再渲染预览正文。
  'chat.toolExpandMore': '展开全部 {n} 行',
  'chat.toolCollapse': '收起',
  // 失败状态词（过程泄漏修复批 2026-11-04）：摘要行要能看出成败——失败必须
  // 显式写出来（成功由 ✓ 图标承载，不加字：每卡写「成功」是纯噪声）。
  'chat.toolStatusFailed': '失败',
  // 工具卡图片引用件（tool-card-image-face 批 2026-11-04）：工具卡 = 摘要面，
  // 卡内图片一律折叠成「🖼 图片 ×N」引用，点开走灯箱——绝不内嵌渲染。
  'chat.toolImgRef': '🖼 图片 ×{n}',
  // pop-upgrade 批(2026-10-03):Pop 工件面(叠卡/文件卡片)文案
  'chat.popExpand': '展开 {n}',
  'chat.popCollapse': '收起',
  'chat.viewLargeImage': '查看大图',
  'chat.popOpenCanvas': '在看板打开',
  'chat.popFailed': '{n} 个路径未能显示',
  // 媒体加载失败的占位说明行（缺陷 D 修复，2026-10-03）：Pop 行里的图片/视频加载失败
  // 此前**无任何可见提示**（chat.css 唯一的占位规则只命中 `.bubble.ai img`）。现补虚线
  // 盒 + 本纯文本说明行，两种窗口角色下一致显示。{name} 为该项显示名。
  'chat.popMediaFailed': '媒体加载失败',
  // 递进链（作者边界一「保留递进链路」）：升级落点已由 permshield F1 改为**全局持久
  // 档位**（同盾牌一条路）⇒ 文案去掉「本次」语义，并显式说明全局 + 重启后仍生效。
  'chat.permRequestNotDiff': '请求载荷，非文件实际 diff',
  'perm.detail.realdiff.title': '文件实际 diff（弹卡当刻预演）',
  'perm.detail.realdiff.newFile': '新文件（全部为新增，共 {lines} 行）',
  'perm.detail.realdiff.unavailable': '无法预演文件实际 diff：',
  // 写类卡事实位（cu-write-card 批）：摘要说明 / 门控行 / scope 行 / 卡尾宿主前置校验注。
  // 键入/按键的值本体永不上卡（引擎 actionSummary 与前端兜底同规：只有计数）。
  'perm.detail.write.summaryNote': '动作摘要（参数经凭据遮蔽；敏感值整段 ***，不上卡）',
  'perm.detail.write.gateLabel': '写类门控 · 逐条确认',
  'perm.detail.write.action.type': '键入',
  'perm.detail.write.action.click': '点击',
  'perm.detail.write.action.key': '按键',
  'perm.detail.write.action.scroll': '滚动',
  'perm.detail.write.action.focus': '聚焦',
  'perm.detail.write.hostNote': '宿主名单命中永不弹卡直接拒绝',
  'perm.detail.write.footNote': '⚠ 目标窗口由宿主名单前置校验；命中密码框 / 支付 / 系统设置禁区时本卡不会出现，动作直接拒绝并落账。',
  'perm.detail.write.chars': '（{n} 字符 · 摘要脱敏）',
  'perm.detail.write.keys': '（{n} 键 · 摘要脱敏）',
  'perm.detail.write.focusLine': '窗口内当前焦点控件',
  'chat.permUpgradeAutoEdits': '允许并切换到编辑放行',
  'chat.permUpgradeAutoEditsDesc': '本会话档位改为编辑放行：仅当前会话生效，重启后仍生效',
  'chat.permUpgradeAutoAll': '允许并切换到全部放行',
  'chat.permUpgradeAutoAllDesc': '本会话档位改为全部放行：仅当前会话生效，重启后仍生效',
  'chat.permUpgradeApplied': '本会话已切换为{mode}：重启后仍生效',
  'chat.other': '其他...',
  'chat.frozenNoTime': '已冻结 · 等待恢复',
  'chat.frozenShort': '已冻结 · {time} 恢复',
  // 冻结态误报批（2026-11-05）：自动恢复族的页脚词——「已冻结」是需人工措辞，
  // 退避/时间表等待不是它。
  'chat.freezeAutoTile': '自动重试中 · {reason}',
  'chat.freezeWindowTile': '等待工作时段',
  'chat.skipFreeze': '跳过本次',
  /* Mic bubble orb v8 state labels (#419, spec §10.2): 11.5px / weight 500 /
     semantic color >= 4.5:1 / 6px color dot. Frozen states stay terse per the
     08-25 "跳过本次" simplicity ruling — no periods. */
  'chat.micOrb.idle': '空闲',
  'chat.micOrb.listening': '听写中…',
  'chat.micOrb.processing': '识别中…',
  'chat.micOrb.nebulaBusy': '{agent} 工作中',
  'chat.micOrb.bgAgents': '后台 Agent 运行中',
  'chat.micOrb.frozen': '冻结中',
  'chat.micOrb.frozenError': '冻结异常',
  'chat.micOrb.micError': '麦克风错误',
  'chat.micOrb.offline': '离线',
  /* 输入条胶囊批（作者令 2026-12-06 09:22：模型切换胶囊 + 语音气泡下状态胶囊）。
     状态词 2–4 字，逐条对应 js/composerCapsules.js 的 statusSnapshot() 真实源；
     「空闲」= 无活动（绝不默认「工作中」）。后台在跑态（同日晚 19:24 令）必须带
     数量：胶囊固定盒宽 72px ⇒ 上屏短词「后台N个」（N = 面板行 store 数出来的条数），
     全句只进 tooltip（composer.status.bgAgentsFull），不挤固定盒。 */
  'composer.status.title': '当前会话状态（来源：引擎运行态镜像）',
  'composer.status.idle': '空闲',
  'composer.status.working': '工作中',
  'composer.status.stopping': '停止中',
  'composer.status.queued': '排队中',
  'composer.status.waiting': '等待确认',
  'composer.status.compacting': '整理中',
  'composer.status.offline': '离线',
  'composer.status.error': '错误',
  'composer.status.frozen': '冻结中',
  'composer.status.bgAgents': '后台{n}个',
  'composer.status.bgAgentsFull': '后台 {n} 个在跑',
  'composer.modelChip.noModel': '未配置模型',
  'composer.modelChip.title': '当前模型 — 点击切换',
  'composer.modelChip.back': '‹ 服务商',
  'composer.modelChip.markOff': '停用',
  'composer.think.title': '思考强度',
  'composer.think.chip': '思考 · {label}',
  'composer.safety.title': '权限分级',
  'composer.safety.confirmEdits': '逐次确认',
  'composer.safety.autoEdits': '自动编辑',
  'composer.safety.autoAll': '全部放行',
  'settings.safetyDefaultLabel': '默认权限模式',
  'settings.safetyDefaultInfoTitle': '默认权限模式说明',
  'settings.safetyDefaultInfoBody': '全局默认决定未单独配置 Bot/会话的初始权限：逐次确认（Write/Edit/Bash 每次调用都要审批）、自动编辑（写/改文件自动放行，Bash 仍需审批）、全部放行（全部自动允许）。Bot 默认与会话覆写优先于全局默认；Bot 派发的 Delegate 继承来源会话或 Bot 的生效级别。',
  'settings.safetyDefaultSaved': '默认权限模式已更新',
  'composer.think.level.minimal': '最小',
  'composer.think.level.low': '低',
  'composer.think.level.medium': '中',
  'composer.think.level.high': '高',
  'composer.think.level.max': '最高',
  /* Error-recovery family (frozen-error-recovery plan §4.3/§4.4) — amber
     "错误恢复中" language, never "已冻结". Reason keys map to FreezeReason
     wire names (llm-transient / network / provider-down / restart-recovery /
     loop). */
  'chat.errorRecovering.llmTransient': 'LLM 服务暂不可用',
  'chat.errorRecovering.network': '网络中断',
  'chat.errorRecovering.providerDown': '所有模型服务暂不可用',
  'chat.errorRecovering.restartRecovery': '上次运行被中断',
  'chat.errorRecovering.loop': '循环检测',
  /* #692 修批（2026-10-21）：waiting-network = 网络不可达退避等待（5s→15s→45s→…
     封顶 5min，不终态）。文案直说「等什么」，不写「恢复中」——等待是显式状态。 */
  'chat.errorRecovering.waitingNetwork': '等待网络/供应商恢复',
  'chat.loopFrozenStrip': '循环检测暂停 · 同一操作重复失败，不会自动恢复，请重试或取消任务',
  'chat.errorRecoveringStrip': '错误恢复中 · {reason} · {retry}',
  'chat.errorRecoveringStripNoRetry': '错误恢复中 · {reason}',
  'chat.errorRecoveringRetryCount': '第 {n} 次重试',
  'chat.errorRetry': '立即重试',
  'chat.recovery.retry': '重试',
  'chat.recovery.release': '解除',
  'chat.recovery.releaseFreezeTitle': '解除冻结（跳过本次冻结窗口）',
  'chat.errorRetryNoText': '无可重发',
  'chat.errorRetryNoTextTitle': '本会话中没有你发送过的文本消息，无法自动重发；直接在输入框输入内容发送即可唤醒。',
  'chat.errorAbandon': '取消任务',
  'chat.errorRestartContinue': '重启并续跑',
  'chat.errorWait': '继续等待',
  'chat.errorWaitRemaining': '等待上级决策 · 剩余 {m} 分钟',
  'chat.errorEscalatedTitle': '等待决策 · {agent} 自动恢复失败',
  'chat.errorEscalatedMeta': '{reason} · {retry} · {level}',
  'chat.errorEscalatedLevel': '第 {n} 级升级',
  'chat.errorEscalatedEscalation': '等待上级决策',
  'chat.errorTileRetry': '重试中',
  'chat.errorTileWaiting': '等恢复',
  'chat.typeAnswer': '输入你的回答...',
  'chat.failedRender': '选项渲染失败，请重试。',
  'askUser.viewCompare': '在看板查看',
  // AskUser 附件行批（chain-askuser-enhance-impl，2026-10-02）—— 顶层 `attachments`
  // 渲染为整次提问层的可点击附件行。🔴 草案：候作者逐字过目（§16 冻结闸）后才生效；
  // 生效候重启窗（静态资源服务自 jar 内资源）。
  'askUser.attachmentsTitle': '附件',
  'askUser.attachmentPreview': '预览 {name}',
  'askUser.attachmentDownload': '下载 {name}',
  // ui-unification-20261103-askuser-attach 批（2026-11-04，IMG_1725 实拍）：附件区
  // 同源化 + 叠卡 + 来源标签 + 折叠；不可用态给**原因档**与可执行动作（⑤a「· 不可用」
  // 裸奔退役）。
  'askUser.attUnavailable_missing': '文件不存在或已被移动',
  'askUser.attUnavailable_denied': '暂无读取权限（登录态/票据失效）',
  'askUser.attUnavailable_network': '网络不可达，稍后可重试',
  'askUser.attUnavailable_unsupported': '该类型暂不支持预览',
  'askUser.attCanDownload': '可尝试下载',
  'askUser.attRetryDownload': '重试下载',
  'askUser.attDownloadFailed': '下载未成功',
  'askUser.attFoldTotal': '共 {n} 个',
    'askUser.pendingTitle': '待回答问题',
  // held-receipt 投递可靠性批（2026-10-21 fix 3）：「N 条回执待投递」徽标词条。
  // 补投静默批（2026-10-29）：词条去机制名——「被子代理屏障扣留」（引擎内部
  // 机制词）改人话「待补投」；作者可见面不出现屏障/force-drain 字样。
  'heldReceipts.title': '回执待投递',
  // 'heldReceipts.held'（屏障扣留过程态）retired 2026-10-29（作者令：过程性自愈
  // 状态零用户面，胶囊只渲染终态 unread）— seal: UserFaceProcessStateSealSpec.
  'heldReceipts.unread': '{n} 条未投递（重试已穷尽）',

  'askUser.sourceClosed': '来源已关闭（节点已取消）',
  // permcard 批（2026-12-01，#3619）：权限等待超时撤回的终态行（hub CloseRequest →
  // askUserClosed{reason:"caller-withdrew"}）与前端超时对账（快照清扫 / 点击兜底 /
  // 历史恢复标注）共用——卡面明确写「未执行」，与「已取消」「已答」区分。
  'askUser.timeoutClosed': '已超时关闭，未执行',
  // answer-queue 批（2026-12-12 作者派单 ③）：WS 重连窗口内作答不静默丢弃——
  // 帧入有界补发队列，卡面明示「已收下、待发送」，连接恢复后自动发出。
  'askUser.answerQueued': '答复已收下，连接恢复后自动发送',
  // permission-card-timeout 批（2026-12-02）：超时后卡片不作废，仅提示可迟到答复。
  'askUser.timeoutLateReplyHint': '等待已超时，你仍可以答复，答复会迟到送达',
  // 重启孤儿对账批（2026-10-22）：引擎 boot 清点跨重启残留挂起提问的过期关闭终态
  // （PendingAskLedger.bootReconcile → askUserClosed{reason:"expired-orphan"}）。
  'askUser.expiredOrphan': '问题已过期（引擎重启，提问方已结束）',
  // 双开缺陷批（chain-askuserdup 案 A①）：历史里的提问行**无作答记录**时的显式标注
  // （改前这种卡被画成「已作答」= 一行假的 `-> `）—— 死卡显式标注优于静默死亡。
  'askUser.historyUnanswered': '历史无作答记录（待定）',
  // 多 AskUser 并发批（#250）
  'askUser.turnInterrupted': '本轮已中断（提问作废）',
  // askucancel 批位2（2026-10-08）：用户取消终态（卡上「取消」按钮 / REST / WS /
  // 渠道取消入口共用——hub CancelRequest → askUserClosed{reason:"user-cancelled"}
  // 广播与 `__cancelled__` 历史落盘行走同一文案）。
  'askUser.cancelled': '已取消（不再等待作答）',
  // 修复批 2026-10-25「待答徽章常显」：hub complete() 随作答广播的关卡帧
  // （askUserClosed{reason:"answered"}）——没亲手作答的标签页/设备的卡片终态行。
  'askUser.answeredElsewhere': '已作答（本页未参与作答，自动关闭）',
  'askUser.cancelFailed': '取消未生效（{state}），问题可能已被处理',
  'askUser.nextPending': '下一张待办（{n}）',
  'askUser.cardPending': '问题卡暂未在当前页面加载，仍待作答；连接恢复后可继续作答',
  'askUser.pendingSyncFailed': '待办同步失败，列表可能不完整',
  'askUser.canvasAmbiguous': '多张提问并存：请在具体卡片上作答',
  'askUser.rejectShape': '答复格式不对应这个问题类型，卡片仍保留，请重新作答',
  // permcard 批（2026-12-01，#3619）：旧文案「卡片仍保留，请重新作答」对已超时/已关闭
  // 的请求是误导（重复作答永远无效）——明确「未执行 + 等重新发起」。
  'askUser.rejectUnknown': '该请求已关闭或超时，未执行；请等发起方重新发起，不要重复作答',
  'askUser.rejectNoMatch': '找不到对应的待答提问，请重新作答',
  'askUser.rejectGeneric': '答复未被接受，请重新作答',
  // 溢出转待办批（2026-11-18 作者令·第二轮）：超出对话分页的待答问题 ⇒ 转为
  // **具体待办条目**（承载面 = 条目自身），条目内的问题卡可就地作答；两处作答
  // 同一份状态、同一收口，原卡片同步收口。
  'askUser.cancelledElsewhere': '该提问已取消',
  // askuser-secret 批（2026-10-08）：密码题面（showOptions secret 分支）+ 明文回流
  // 拒收 toast（hub reason="secret-slot-mismatch"，规格 §5.1）。
  'askUser.secretPlaceholder': '输入密钥 / 验证码（不显示明文）',
  'askUser.secretShow': '显示',
  'askUser.secretHide': '隐藏',
  'askUser.secretHint': '该值将加密存入本机 secrets（仅所有者可读）；代理只收到存储指针，看不到明文。',
  'askUser.secretEphemeralHint': '验证码模式：一次读取后即作废（10 分钟内有效）；代理只收到存储指针。',
  'askUser.secretStoredLine': '已安全存储（回执已注入会话）',
  'askUser.rejectSecret': '密码题收到了明文作答（旧版页面不识别安全输入）——值已丢弃未存储，请刷新本页后在卡片上重新输入',
  // askuser-dragdrop 实施批（2026-10-19，批 #551）：答复附件面（开放题专属——
  // 选择题/secret/已终结卡一律静默无入口，作者修正①②；多文件 ≤9/单件 ≤100MB）。
  'askUser.replyAttachTitle': '回复附件（可选）',
  'askUser.attachEmpty': '拖入文件或图片，或 Ctrl/⌘+V 粘贴 —— 也可点击选择',
  'askUser.attachUploadingLabel': '上传中…',
  'askUser.attachRetry': '重试',
  'askUser.attachUploadFailed': '上传失败',
  'askUser.attachCardClosed': '提问已结束',
  'askUser.attachNotAllowed': '此提问不接受附件',
  'askUser.attachLimitReached': '附件数量已达上限',
  'askUser.attachFileTooLarge': '文件过大',
  'askUser.attachBusy': '上传繁忙，请重试',
  'askUser.attachServerError': '服务器保存失败',
  'askUser.attachAuthRequired': '登录已失效',
  'askUser.attachUploadFailedToast': '{name} 上传失败，可重试或移除',
  'askUser.attachTooMany': '最多附 {n} 个文件',
  'askUser.attachTooLarge': '{name} 超过单文件 100MB 上限',
  'askUser.attachDuplicate': '{name} 已在附件列表',
  'askUser.attachSendBlocked': '有附件未上传完成，可重试或移除后再发送',
  'askUser.attachAnswerCount': '（附 {n} 个文件）',
  'askUser.attachCountBadge': '已回答 · 附 {n} 个文件',
  'askUser.removeAttachment': '移除附件 {name}',
  'chat.waitingQuestion': '等待问题...',
  'chat.askLabel': '询问',
  'chat.skillLabel': 'skill: {skill}',
  'chat.allowTool': '允许 {tool}？',
  'chat.permSource': '来自: {agent} ({session})',
  'chat.permLevel.warning': '注意：此操作可能导致数据丢失',
  'chat.permLevel.dangerous': '危险操作：{detail}',
  'chat.permLevel.critical': '严重操作：{detail}',
  // 审批卡三要素（报障批 2026-11-19：作者「这个危险操作给的信息太少了」）——
  // 命令正文 / 为什么危险 / 作用域三块 + 折叠开关。理由与档位一律照抄后端判定。
  'perm.detail.command': '要执行的命令',
  'perm.detail.expand': '展开全部（共 {lines} 行）',
  'perm.detail.collapse': '收起',
  'perm.detail.device': '设备',
  'perm.detail.cwd': '工作目录',
  'perm.detail.target': '目标路径',
  'perm.detail.remoteExec': '（对端下发 remote-exec）',
  'perm.detail.noRule': '该闸的固定确认项（无命中规则）',
  'chat.copied': '已复制！',
  'chat.copy': '复制',
  'chat.codeWrap': '换行',
  'chat.codeLineNumbers': '行号',
  'chat.codePlaintext': '纯文本',
  'chat.codeOverlong': '未着色（超长）',
  'human.details': '细节',
  // 认知二期产品批①选档器（§6.2 五档参数表产品化；档名/档价值观/覆盖参数）
  // rich-render 批（2026-11-05）：图围栏 / SVG 围栏 / 公式共用的失败态与读数。
  'fence.renderFailed': '图表渲染失败',
  'fence.showSource': '展开源码',
  'fence.hideSource': '收起源码',
  'fence.sanitized': '已移除 {n} 项不安全内容',
  'fence.svgParseFailed': 'SVG 语法错误',
  'fence.svgRootRequired': '根元素不是 svg',
  'fence.svgNothingLeft': '无可绘制内容',
  'fence.mathFailed': '公式渲染失败',
  'fence.openViewer': '看大图',
  'chat.copyFailed': '复制失败',
  'chat.noMoreMessages': '— 没有更多消息 —',
  'chat.historyLostBefore': '更早的 {n} 条已无法恢复',
  'chat.historyLostUnknown': '更早的消息已无法恢复（数量未知）',
  'chat.historyFromArchive': '以下来自历史归档',
  'chat.historyRetentionTop': '— 已到保留窗顶端 · 更早的消息需要归档接口 —',
  'chat.loading': '加载中...',
  'chat.historyLoadFailed': '加载失败',
  'chat.thinking.now': '思考中',
  'chat.thinkingLabel': '思考过程',
  'chat.thinkingInProgress': '思考中…',
  'chat.turnSummaryTools': '工具 {n} 次',
  'chat.turnSummaryToolsOne': '工具 1 次',
  // 'chat.turnHeaderThinking'（思考 {d}）已随 2026-10-31 归因行瘦身批移除——
  // 作者令：归因行不再显示思考耗时（工具次数保留）。
  'chat.turnHeaderFiles': '读写 {n} 文件',
  // 工作行（stream-ux §二.1.1/§二.1.4）：运行期单行徽标的完成态文案。
  // 终态展开面仍是 .turn-header（既有展开面不动），故 hint 只指路。
  'chat.compacting': '正在压缩上下文...',
  'chat.compactElapsed': ' · 用时 {seconds}s',
  'chat.compacted': '上下文已压缩：{before} → {after} 条消息{detail}',
  'chat.compactFailed': '上下文压缩失败（第 {attempt}/{maxAttempts} 次）',
  'chat.configUpdateFailed': '配置更新失败',
  // #5431 提交 F：空轮提示按界面语言出文案（引擎 maxTokens 帧带 code，英文 message 兜底）。
  'chat.emptyTurnNotice': '模型本轮没有输出任何可见内容（没有正文，也没有工具调用）。',

  // === Thinking phrases (宇宙主题，口语轻描) ===
  'think.0': '数着星星数了 {d}',
  'think.1': '沉在银河里，{d} 都没回过神',
  'think.2': '抬头看了会儿宇宙，{d} 就这么溜走了',
  'think.3': '对着深空发了 {d} 的呆',
  'think.4': '淋了一场星雨，仰头呆了 {d}',
  'think.5': '听着银河哼歌，走了 {d}',
  'think.6': '从这颗星逛到那颗星，溜达了 {d}',
  'think.7': '在银河写了首诗，花了 {d}',
  'think.8': '没什么方向地飘了 {d}',
  'think.9': '躺在星云里看星星，躺了 {d}',
  'think.10': '许愿瓶顺着一道光，漂了 {d}',
  'think.11': '买了张去星辰的车票，{d} 到站',
  'think.12': '搭着星星转圈圈，转了 {d}',
  'think.13': '抓了一把星星，{d} 不知不觉就过了',
  'think.14': '在星云里兜兜转转，{d} 找着了方向',
  'think.15': '银河倒挂在天上，愣愣看了 {d}',
  'think.16': '追着光飞了 {d}，忘了回头',
  'think.17': '流星划过夜空，{d} 就不见了',
  'think.18': '乘风掠过几片星云，飞了 {d}',

  // === Ack phrases（零 <report> 块回合的 ✻ 字句，ack-badge-pool 批 2026-11-23 作者令）===
  // 语义 = 收到 / 已办 / 轻量完成；同一宇宙意象、同一口气（think 池同族）。
  // 每条恰一个 {d} 时长占位；条数/字数/两语言对齐由 scripts/check-ack-phrases.mjs 把关。

  // === Slash commands ===
  //（/clear /compact 的下拉帮助文案随命令摘除退役，2026-10-09；*Done 两条保留 ——
  // compact 态发送路径与持久化队列回放仍会翻译它们，摘除前的引擎 UI 历史亦然）
  'slash.clearDone': '上下文已清除，LLM 记忆已重置。',
  'slash.compactDone': '压缩已触发...',
  'slash.skillDefault': '运行技能',
  'slash.skillActivated': '使用技能: {skill}',
  'slash.skillBadge': '技能',
  'slash.deleteSkill': '删除技能',
  'slash.confirmDelete': '确定要删除技能「{skill}」吗？此操作不可撤销。',
  'slash.skillDeleted': '技能「{skill}」已删除',
  'slash.skillDeleteFailed': '删除技能「{skill}」失败：可能不是用户级技能',
  // 盾牌（档位的唯一 UI 入口）——三档 tooltip + 切换后的持久化反馈（permshield F1）
  'bypass.toggle': '安全模式：点击切换 确认编辑 / 编辑放行 / 全部放行（全局档位，重启后仍生效）',
  'bypass.title.confirm-edits': '安全模式：确认编辑（全局档位，重启后仍生效）',
  'bypass.title.auto-edits': '安全模式：编辑放行（全局档位，重启后仍生效）',
  'bypass.title.auto-all': '安全模式：全部放行（全局档位，重启后仍生效）',
  'bypass.modeSetGlobal': '全局权限模式已切换为{mode}：重启后仍生效',

  // === Background tasks ===
  'bg.cancel': '取消',
  // 扁平取消钮批（2026-11-05 · 三行结构批）：扁平化后按钮只剩字面 + 危险色，
  // 破坏性语义由 title/aria-label 明说（不可恢复），不留「看着像普通按钮」的缝。
  'bg.cancelTip': '取消该后台任务（进程会被终止，不可恢复）',
  'bg.cancelling': '取消中...',
  'bg.running': '运行中',
  'bg.persistent': '服务型',
  'bg.stuck': '超过 10 分钟无输出',
  'bg.lines': '{count}行',
  'bg.header': '后台任务 · {count}',
  // #753 同族聚合组头（waiter 递增族收起为一行）。
  'bg.familyRunning': '运行中 ×{count}',
  'bg.familyDone': '已毕 ×{count}',
  'bg.familyCount': '同族 ×{count}',
  'bg.familyTitle': '{count} 个同族后台任务，点击展开/收起',
  // #753 速率闸熔断 toast（bgRateAlert 帧）。
  'bg.rateAlert': '后台任务创建速率超限：该会话在窗口内已创建 {count} 个后台任务，熔断 {cooldownSec} 秒（等待已有任务完成通知）',
  // #752 delegate 弹窗「会话在做什么」条。
  'externalOutput.title': '实时输出',
  'externalOutput.aria': '外置执行器实时输出',
  'externalOutput.empty': '等待输出…',
  'externalOutput.unavailable': '输出不可用（无缓冲）',
  'externalOutput.lines': '{lines} 行',
  'externalOutput.readableLines': '可读 {n} 行',
  'externalOutput.eventLines': '事件 {n} 行',
  'externalOutput.viewRaw': '查看原文',
  'externalOutput.viewReadable': '返回摘要',
  'externalOutput.kindDenied': '权限拒绝',
  'externalOutput.kindTool': '工具',
  'externalOutput.kindResult': '结果',
  'externalOutput.kindNoise': '噪声',
  'bgws.aria': '会话在做什么',
  'bgws.lastAction': '最近动作',
  'bgws.activityAgo': '活动于 {dur} 前',
  'bgws.thinking': '思考/执行中…',
  'bgws.noData': '暂无状态数据（快照未覆盖）',
  'bgws.noBgTasks': '本会话无后台任务',
  'bgws.moreTasks': '还有 {count} 个后台任务（主窗口面板查看）',
  // 手机端后台 agent 对话框简化批（2026-11-06）：⋯ 详情浮层的 meta 行标签。
  'bgagent.more': '任务详情',
  'bgagent.detail.source': '来源',
  'bgagent.detail.created': '创建',
  'bgagent.detail.worktree': '工作树',
  'bgagent.detail.plugins': '插件',
  'bgagent.detail.noWorktree': '就地（未分配工作树）',
  // #4703（2026-12-12 作者裁定「运行中也允许改，下一轮生效」）：底栏思考/模型
  // 下拉的运行中副注 + 头部 ⤢ 展开钮的可读标签（此前两键缺位，标题直接回显键名）。
  'bgagent.appliesNextTurn': '下一轮生效',
  'bgagent.expand': '展开',
  'bgagent.restore': '还原',
  // 后台智能体对话窗口「信息头」批（2026-12-05 作者令「智能体对话窗口，也缺少了比如
  // 说插件，任务，等细节」）。词面纪律：缺字段一律「未提供」——不猜、不留空。
  'aih.aria': '会话信息头',
  'aih.chip': '信息',
  'aih.expand': '展开会话信息',
  'aih.collapse': '收起会话信息',
  'aih.project': '项目',
  'aih.name': '名称',
  'aih.executor': '执行器',
  'aih.task': '任务',
  'aih.taskNo': '任务号',
  'aih.taskTitle': '标题',
  'aih.briefShort': '原文',
  'aih.briefGone': '任务行已清理 · 原文不可达',
  'aih.mounted': '已挂载',
  'aih.noPlugins': '本会话未挂载插件',
  'aih.pluginsOff': '未提供（动态加载已关闭）',
  'aih.pluginsFail': '未提供（查询失败）',
  'aih.loading': '读取中…',
  'aih.artifacts': '产物',
  'aih.branch': '分支',
  'aih.cwd': '目录',
  'aih.completedAt': '完成',
  'aih.status': '状态',
  'aih.current': '当前',
  'aih.statusAt': '判定时刻',
  'aih.source': '判定来源',
  'aih.archived': '窗口',
  'aih.yes': '历史窗',
  'aih.error': '失败原因',
  'aih.notProvided': '未提供',
  'aih.unavailable': '暂时读不到',
  'aih.noRecord': '无 delegate 记录',
  'bg.sectionAgents': '智能体',
  // 常驻进程分节（常驻进程统一批 2026-12-21，作者令「常驻进程是需要跟随stand启动
  // 而启动的」）：分节签 + 行状态词 + 日志弹层；唯一入口 = 后台面板。
  'bg.sectionDaemons': '常驻进程',
  'bg.daemon.running': '运行中',
  'bg.daemon.starting': '启动中',
  'bg.daemon.stopped': '已停止',
  'bg.daemon.crashed': '异常退出',
  'bg.daemon.autoStart': '自启动',
  'bg.daemon.autoOn': '已开启',
  'bg.daemon.autoOff': '关闭',
  'bg.daemon.lastOutput': '最近输出',
  'bg.daemon.log': '日志',
  'bg.daemon.logTitle': '进程日志',
  'bg.daemon.logClose': '关闭日志',
  'bg.daemon.noOutput': '暂无输出',
  'bg.empty': '当前无运行中的后台任务',
  // 合并面板单一化批（2026-12-12 · 作者令「后台没有智能体的话点击会有一条白线」）：
  // 两节皆空 = 面板唯一空态行（临时会话仍走上面的任务语，它本来就没有智能体侧）。
  'bg.emptyMerged': '暂无后台智能体与任务',
  // 设备同级批（作者令 2026-11-01「本地/远程这组徽标整对退役」）：bg.kind.local /
  // bg.kind.remote 两键随徽标整对删除——跑在哪由设备名 chip 承载（bg.runsOn）。
  'bg.openedBy': '由 {origin} 开启',
  'bg.runsOn': '跑在 {origin}',
  // P0 面板投影批（设计稿 20261030_background-task-lifecycle §3.4）：后台任务
  // 健康轨三色词表（healthy/suspect/escalated）——行内健康色点 tooltip。
  'bg.health.healthy': '健康',
  'bg.health.suspect': '疑似停滞',
  'bg.health.escalated': '已升级·待处理',
  // 台账 #929（后台子智能体跨设备透明）：远端投影行角标族。
  'subagents.deviceOffline': '设备离线',
  // 终态留存行 + 输出详情卡（2026-09-09 输出查看批）
  'bg.completed': '已完成',
  'bg.failed': '失败',
  'bg.cancelled': '已取消',
  'bg.detail.aria': '后台任务输出详情',
  'bg.detail.empty': '暂无输出',
  // #753：运行中且暂无输出的活性明示（等待型/轮询任务整段无 stdout 是常态）。
  'bg.detail.waitingLive': '运行中 · 暂无输出——等待型任务（轮询/监听）可能整段无 stdout，进程仍在运行',
  'bg.detail.uptime': '已运行 {dur}',
  // 输出查看补全批（作者令 2026-10-25「远端任务看不到」）：远端任务不再
  // 「暂不支持」搪塞——运行中轮询对端日志尾窗，无路径/拉不到时给真实原因。
  'bg.detail.remotePulling': '正在从设备{device}拉取输出尾窗…',
  'bg.detail.remoteNoPath': '远端输出不可用：命令未检测到输出重定向（需类似 `> run.log 2>&1` 落日志文件）',
  'bg.detail.remoteNoExecutor': '远端输出不可用：设备网络（NebLink）未启用',
  'bg.detail.remoteUnavailable': '远端输出暂不可用：{reason}（持续重试中…）',
  'bg.detail.remoteLost': '远端任务输出已不可用（任务已结束且无留存输出）',
  'bg.detail.remoteOffline': '远端输出拉取失败（设备可能离线），请关闭后重试',
  'bg.detail.notFound': '任务输出已不可用（任务已结束并被清理）',
  'bg.detail.truncated': '输出过大，仅保留末尾',
  'bg.detail.meta': '{lines} 行 · {bytes}',
  'bg.detail.exit': 'exit {code}',
  'bg.detail.failedHint': '失败原因：{error}',
  'bg.detail.cancelHint': '取消原因：{error}',
  'bg.detail.readError': '输出读取失败（网络异常或服务无响应），请关闭后重试',
  'bg.detail.stopped': '输出轮询已停止（任务长时间未结束）',

  // === Time ===
  'time.yesterday': '昨天',
  // 12/24 小时制切换热区的 tooltip / aria-label（三面共用；原为主对话框里的
  // 硬编码中文字面量，en locale 下也是中文 —— 本键收归 i18n）。
  'time.toggleFormat': '点击切换 12/24 小时制',
  // 消息 footer 分层时间（footer-time 批 2026-10-06）：今天仍为纯时钟
  // （formatHm，12h/24h 偏好）；更早按本地日历日分桶加日期层 —— 昨天 /
  // 本周（周一起始）/ 更早 / 跨年。星期名为 一二三四五六日；{date} 载荷走
  // 活动 locale 的 Intl（10月4日 / 2025年10月4日），组合模板保持一处可译。
  'time.footerYesterday': '昨天 {time}',
  'time.footerWeekday': '星期{weekday} {time}',
  'time.footerDate': '{date} {time}',
  // 会话窗跨天居中日期行（日期行上移批 2026-11-06 作者令②）的本周档：
  // formatFooterDay 消费（与 footer 分层档同一桶梯，去时间半边）。{weekday} =
  // time.weekday.* 同源；日期档（昨天 / M月D日）分别复用 time.yesterday 与 Intl。
  'time.dayWeekday': '星期{weekday}',
  'time.weekday.sun': '日',
  'time.weekday.mon': '一',
  'time.weekday.tue': '二',
  'time.weekday.wed': '三',
  'time.weekday.thu': '四',
  'time.weekday.fri': '五',
  'time.weekday.sat': '六',

  // === Task list ===
  // 任务面板 = 纯 Flow Map 节点视图（2026-09-05 10:54 裁定）：旧任务区退役，
  // sectionProgress/pendingShort/globalSource 键随退役路径一并清除；节点视图
  // 键（nodePending/nodeBlocked/inProgressShort/statsProgress/expand/
  // collapse/progressEmpty）保留（justNow 已无引用，2026-12-17 随死键清除）。
  // progressEmpty：空态兜底键（builder 保留未接主路径，无节点时面板收起）
  'task.statsProgress': '{progress} 任务',
  'task.inProgressShort': '进行中',
  'task.nodePending': '待处理',
  'task.nodeBlocked': '阻塞',
  // 重启对账批 2026-10-22：打断态三键（灰态词 / 行内徽标 / 折叠关系词）。
  'task.nodeInterrupted': '已中断',
  // === Delegate 面（#1228 换源接线批 · §16 七键逐字过目已过，zh/en 成对）===
  // 🔴 值为作者 §16 裁定逐字（#1228 两裁①），禁改一字。键名按 delegate.* 族
  // （delegateChainStub / .task-delegate 命名空间同族）。
  // ① ready-to-merge 状态词（delegate 行状态列；历史盘面记录值）
  'delegate.readyToMerge': '待合并',
  // 手动恢复批（作者令 2026-11-06 20:36）：失效态两档 + 恢复动作（子代理面板）。
  'delegate.pendingRecovery': '重启中断 · 待恢复',
  'delegate.restore': '恢复',
  'delegate.restoreAll': '一键全部恢复',
  'delegate.restoreDone': '已恢复 {count} 个会话',
  'delegate.restoreFailed': '恢复失败：{error}',
  // frozen-auto-wake 批（2026-12-01）：「唤醒全部（模型不可用）」批量钮词族——
  // 走 WS delegateWakeAll（后端 FrozenAutoWake.wakeAllNow：全量入同一错峰队列，
  // 2s/个逐个唤醒）；批量回执 = delegateWakeAllResult{ok,queued,message}。
  'delegate.wakeAllModelUnavailable': '唤醒全部（模型不可用）',
  'delegate.wakeAllQueued': '已排队 {count} 个（模型不可用），按 2 秒错峰逐个唤醒',
  'delegate.wakeAllNone': '没有可唤醒的会话（当前没有模型不可用的冻结行）',
  'delegate.modelFollowSlot': '跟随类别（默认）',
  'delegate.externalModelFuture': '该执行器后续新派发的模型（不影响当前会话）',
  'delegate.externalModelUnsupported': '该 CLI 未提供 headless 模型参数',
  'delegate.externalModelDefault': '留空使用 CLI 默认',
  'delegate.externalModelSaved': '已保存',
  'delegate.externalModelError': '模型设置读取或保存失败',
  // === 链视图（链视图紧凑 v2 批 2026-10-01 · 前端面 §16 草案键表）===
  // 徽标五态（§二.1.3）+ 悬停三条 + 取消确认框一条 + 未分组一条。
  // 🔴 定稿由复核位抽取呈作者（本位只按 mockup 措辞起草）。
  // §16-pending wording (author to review verbatim before it takes effect)
  // 通用「移除」可访问名（visup-b 批：主窗口附件 ❌ 的 aria-label/title —— 图形式 ❌
  // 无文本可读，必须挂可访问名；与 `ref.remove`（语义化「移除引用」）分开）。
  'common.remove': '移除',
  // 重登键（报障批 2026-12-06）：失效态的**唯一可点出口**。文案只描述动作，
  // 不描述机制（跳官网 / 静默重座 / ingress 登录腿由 sessionGate.reloginNow 选）。
  'common.relogin': '重新登录',
  'ref.cardAria': '引用',
  'ref.collapse': '收起',
  'ref.remove': '移除引用',
  'ref.typeTask': '任务',
  'ref.typeElement': '页面元素',
  'ref.typeFriendMessage': '好友消息',
  'forwardPicker.title': '选择聊天',
  'forwardPicker.cancel': '取消',
  'forwardPicker.searchPlaceholder': '搜索',
  'forwardPicker.empty': '没有匹配的聊天',
  'forwardPicker.groupRecent': '最近聊天',
  'forwardPicker.groupBot': 'Bot',
  'forwardPicker.groupFriend': '好友',
  'forwardPicker.groupGroup': '群聊',
  'forwardPicker.groupDevice': '设备',
  'forwardPicker.confirmTitle': '发送给',
  'forwardPicker.notePlaceholder': '给对方留言（可选）',
  'forwardPicker.send': '发送',
  'forwardPicker.sending': '发送中...',
  'forwardPicker.defaultBotPrompt': '请查看转发的消息',
  'forwardPicker.sentSuccess': '已转发给 {name}',
  'forwardPicker.sentFailed': '转发失败：{error}',
  'forwardPicker.jumpToTarget': '前往查看',
  'forwardPicker.kindBot': 'Bot',
  'forwardPicker.kindMainBot': '主 Bot',
  'forwardPicker.kindTemp': '临时对话',
  'forwardPicker.kindFriend': '好友',
  'forwardPicker.kindGroup': '群聊',
  'forwardPicker.kindDevice': '设备',
  'forwardPicker.forwardedFrom': '转发自 {name}',
  'forwardPicker.attachmentImage': '[图片]',
  'forwardPicker.attachmentFile': '[文件] {name}',
  // forward-generalize 批 1：多消息载荷 / 模式切换位（合并转发 = 批 2 落地）
  'forwardPicker.modeEach': '逐条',
  'forwardPicker.modeMerge': '合并',
  'forwardPicker.modeLabel': '转发方式',
  'forwardPicker.multiCount': '转发 {n} 条消息',
  'forwardPicker.sentSuccessMulti': '已转发 {n} 条消息给 {name}',
  'forwardPicker.errorEmptyPayload': '没有可转发的消息',
  'forwardPicker.errorMissingTarget': '目标会话不可用',
  'forwardPicker.errorMergePending': '合并转发将在下一批开放',
  'forwardPicker.errorGeneric': '转发失败',
  'ref.fromFriend': '来自 {name}',
  'ref.selectElement': '选择元素',
  'ref.exitSelect': '退出选择',
  'explorer.reference': '引用',
  'canvas.referenceCurrent': '引用当前页/选区',
  // Canvas 改造批①②（2026-10-31 作者令：canvas 全面中文化 + 顶栏换代）——
  // 硬编码英文控件文案入键（源码钮/缩放条/抓手/图片失败/新顶栏双钮）。
  'canvas.viewSource': '查看源码',
  'canvas.viewRendered': '查看渲染',
  'canvas.zoomIn': '放大',
  'canvas.zoomFit': '适应视图',
  'canvas.pan': '抓手（或按住空格）',
  'canvas.a11yZoomLevel': '缩放 %d%', // 手机手势批：手机层图片查看 aria-live 档位播报（规格表 §2.8）
  'canvas.imgFailed': '加载失败',
  // canvas-video-player 批（2026-11-05）：自研视频控件条的无障碍名（aria-label/title，
  // 不是页面文案 —— 控件面无可见字，除时间读数外零 copy）。
  'canvas.videoControls': '视频控件',
  'canvas.videoPlay': '播放',
  'canvas.videoPause': '暂停',
  'canvas.videoMute': '静音',
  'canvas.videoUnmute': '取消静音',
  'canvas.videoProgress': '进度',
  'canvas.videoVolume': '音量',
  'canvas.videoPip': '画中画',
  'canvas.videoFullscreen': '全屏',
  'canvas.videoExitFullscreen': '退出全屏',
  // 文档里放图批（作者报障 2026-11-05「文档里只有路径 图片没渲染出来」）：
  // 取不到图时**明确占位**（原因 + 原路径），不许留白。
  'canvas.imgFailTitle': '图片加载失败',
  'canvas.imgFailMissing': '文件不存在（HTTP {status}）',
  'canvas.imgFailDenied': '无权读取，票据被拒（HTTP {status}）',
  // 401 / 403 **分叉**（作者裁 2026-11-19：「区分」）：401 = 请求根本没带票
  // （铸票面没给票 / 退避窗内无票），真因是「没有凭据」而不是「凭据被拒」；
  // 403 = 带了票但票被判据拒绝（`X-Nf-Reason`：invalid-ticket/expired/path-mismatch…）。
  // 两态共用一句会把「没有票」误报成「票被拒」，故拆键。
  'canvas.imgFailNoCredential': '未取得读取凭据（HTTP {status}）',
  'canvas.imgFailBusy': '服务繁忙（HTTP {status}）',
  'canvas.imgFailBadPath': '路径不合法（HTTP {status}）',
  'canvas.imgFailUnsupported': '这个类型不供图片取字节（HTTP {status}）',
  // md-embed-image-load 批 2026-12-20：status 0 = 端到端**没拿到任何 HTTP 状态**
  // （网络级失败——隧道瞬断/传输中断/本地坏块），不是「路径无效或无权限」；
  // 旧文案把健康路径误判成路径问题（作者实证：路径与服务端四腿全部健康）。
  // 同批终局占位挂了一次有界自愈腿（scheduleTerminalHeal）⇒ 文案如实写明。
  'canvas.imgFailUnreachable': '图片传输未完成（网络瞬断或数据不完整），稍后自动重试一次',
  'canvas.imgFailUnknown': '读取失败（HTTP {status}）',
  // ask-image-ticket 批（2026-11-24 · 作者报「Ask 回答正文相对路径图片看不了」）：
  // 无文档上下文（选区档 Ask 没有所问文档）时相对引用的占位原因——无从解析基准，
  // 落明确占位而非注定 404 的页面相对请求。
  'canvas.imgFailNoDoc': '这条回答没有文档上下文，相对路径图片无法解析',
  // nf-ticket refetch 批（2026-12-20，台账 #5667）：引擎侧文件（PointerPickup 取件）
  // 的本地副本被 7 天 TTL 清扫且从来源设备重取未成功——是「已过期需重取」，
  // 不是「文件不存在」也不是上传失败；设备恢复在线后重试即可再取（端点重取腿
  // 会按指针注记自动从来源设备取回）。
  'canvas.imgFailPickupExpired': '文件的本地副本已过期清理，从来源设备重取未成功——设备在线后点重试，或在文件浏览器重新取件',
  'chat.popMediaPickupExpired': '文件的本地副本已过期清理，从来源设备重取未成功；设备在线后点重试，或在文件浏览器重新取件',
  'canvas.closeTab': '关闭标签页',
  'chat.popFav.add': '收藏',
  'chat.popFav.remove': '取消收藏',
  'canvas.fav.add': '收藏文档',
  'canvas.fav.remove': '取消收藏',
  'canvas.fav.sectionTitle': '收藏',
  'canvas.fav.empty': '还没有收藏的文档。在 canvas 顶部点收藏钮即可加入。',
  'canvas.fav.invalid': '已失效',
  'canvas.fav.added': '已收藏',
  'canvas.fav.removed': '已取消收藏',
  'canvas.fav.saveFailed': '收藏保存失败，请重试',
  'canvas.favPage.open': '打开收藏页',
  'canvas.favPage.title': '收藏',
  'canvas.favPage.search': '搜索收藏',
  // 搜索开关钮的提示/无障碍文案（作者 2026-12-05 11:54：同一颗钮的开关语义，
  // 两态各一句，禁用「关闭」这类与页面关闭混淆的措辞）。
  'canvas.favPage.searchBtn': '搜索',
  'canvas.favPage.searchClose': '收起搜索',
  'canvas.favPage.empty': '还没有收藏。在文档顶部点星标即可收藏。',
  'canvas.favPage.noMatch': '没有匹配的收藏',
  'canvas.favPage.tab.note': '笔记',
  'canvas.favPage.tab.media': '图片与视频',
  'canvas.favPage.tab.file': '文件',
  'canvas.favPage.tab.link': '链接',
  'canvas.favPage.kind.note': '笔记',
  'canvas.favPage.kind.media': '图片',
  'canvas.favPage.kind.pdf': 'PDF',
  'canvas.favPage.kind.file': '文件',
  'canvas.fav.missing': '「{title}」已不存在（文档可能被移除），无法打开。',
  'canvas.stackToggle': '叠卡切换（滚轮 / 上下拖动换卡 · 前景轮换 · 点击前景卡换入 · 横向划走关闭）',
  'canvas.projectFilter': '按项目筛选标签页',
  'canvas.projectFilterAll': '全部项目',
  'canvas.projectUnassigned': '未归属',
  'canvas.projectFilterEmptyTitle': '当前筛选条件下没有可显示的标签页',
  'canvas.projectFilterReset': '显示全部项目',
  'canvas.projectFilterNoTabs': '暂无打开的标签页',
  'canvas.noRef': '该标签页暂不支持引用',
  // canvas-reveal-in-finder 批（2026-11-19，作者令「在访达/文件浏览器打开」）：
  // 文案随平台（引擎侧 target 选键，前端不猜平台）+ 文件不存在时的置灰原因。
  'canvas.revealInFinder': '在访达中显示',
  'canvas.revealInExplorer': '在资源管理器中显示',
  'canvas.revealInFileManager': '在文件管理器中打开',
  'canvas.revealMissing': '文件已不存在',
  'canvas.revealNotAbsolute': '路径不是绝对路径，无法在资源管理器中定位',
  'canvas.revealRefused': '这个位置不允许在文件管理器中打开',
  'canvas.revealFailed': '打开文件管理器失败',
  // pop-file-card-ctx 批（2026-12-01，作者令「支持右键复制路径…支持在所在设备的
  // 文件浏览器打开」）：Pop 文件卡右键菜单两能力 + 远端腿失败三档（对端过旧/
  // 不支持必须显式可见，禁静默失败）。
  'chat.popCopyPath': '复制路径',
  'chat.popRevealOnDevice': '查看源文件位置',
  'chat.popSaveSourceCopy': '另存本机',
  'chat.popRevealPeerUnsupported': '对端引擎版本较旧或不支持该操作，无法在它的文件浏览器中打开',
  'chat.popRevealPeerUnreachable': '无法连接对端设备',
  'chat.popRevealPeerFailed': '对端设备打开文件管理器失败',
  // canvas-tab-reference 批（2026-11-18）：引用落不进 composer 时的明确提示
  // （改前该腿静默 —— 点了引用钮什么也看不到）。
  'canvas.refNoComposer': '引用没送进输入框（对话输入框还没就绪）。打开对话后再点一次引用。',
  'canvas.unreadableTitle': '文件不可读',
  'canvas.unreadableHint': '文件不存在或被清理，无法读取。',
  'canvas.unreadablePathHint': '路径非法，无法读取。',
  'canvas.loadingFile': '正在打开…',
  'canvas.loadFailed': '打开失败',
  'canvas.retry': '重试',
  // fixclaim 批（2026-12-01）：席位申请有界重试最终失败的可见失败态（body 级
  // 胶囊 + 重试入口，重试钮复用 canvas.retry）。
  'canvas.persistSyncFailed': '页签存档同步失败',
  // Pop 文件卡乐观打开批（2026-11-18）：占位里的失败原因必须**可读且分型**——
  // 离线 / 取不到 / 凭据判定拒绝 / 类型不支持 / 超时不再同貌，也不再有空白页。
  'canvas.loadOffline': '网络不可用（离线），无法取到文件。',
  // 2026-12-21 手机端 deck.pptx 报障批（离线误判回归）：fetch 家族 TypeError 三分
  // ——真离线（navigator.onLine === false）才说离线；体流中途断（nfStream 标）与
  // 初连失败/分片拉取失败各自有可读文案，不再一律误报「离线」。
  'canvas.loadStreamLost': '传输中断（连接中途断开），请重试。',
  'canvas.loadConnLost': '连接失败（无法连上服务器），请重试。',
  'canvas.loadDenied': '无权读取该文件（凭据判定拒绝）。',
  // canvas-relay-recover 批 2026-12-02：中继门拒（401/403+JSON+无 X-Nf-Reason）的
  // 等待字样——乐观打开腿接静默重座伞的在途窗显示，不再让中继面失败冒「凭据判定拒绝」。
  'canvas.loadRelayGateWait': '连接过期，正在重连…',
  // canvas-relay-recover 批 2026-12-02：中继门拒的重座失败终态文案——先提示可行动作
  // （刷新页面会重走登录腿静默重铸），不再写「凭据判定拒绝」（该形状判定从未发生）。
  'canvas.loadRelayGate': '连接已过期，请刷新页面',
  'canvas.loadNotFound': '文件不存在或已被清理。',
  'canvas.loadTimeout': '取数超时，请重试。',
  'canvas.loadCancelled': '已取消。',
  'canvas.loadBusy': '服务繁忙，请稍后重试。',
  // canvas 文件刷新批（2026-10-25 作者令）：页签右下「重新读盘」钮。canvas-auto-
  // refresh 批（2026-11-17 作者令「去掉 改为带迟滞的自动检查变更刷新 时间窗60s」）
  // 起手动钮与 canvas.refresh 键退役；refreshDirty 保留（自动路径脏守卫复用）。
  'canvas.refreshDirty': '有未保存的修改，先保存或撤销后再刷新。',
  // 脏态「有更新」提示（canvas-auto-refresh 批）：迟滞到点但页签脏/源码态时挂的
  // 轻量告知面（非常驻按钮），点击「立即刷新」仍走 refreshDirty 守卫。
  'canvas.updateHint': '这个文件在磁盘上已有新内容（自动刷新已让路：本地有未保存的修改）。',
  'canvas.updateNow': '立即刷新',
  // B7 文档后续批（2026-11-01）：脏页签关闭确认 + 外部改动冲突条
  'canvas.closeDirtyTitle': '关闭未保存的页签？',
  'canvas.closeDirtyMsg': '「{name}」有未保存的修改，关闭后这些修改会丢失。',
  'canvas.closeDirtyConfirm': '关闭并丢弃',
  'canvas.conflictDirty': '这个文件在磁盘上已被改动，你本地有未保存的编辑。',
  'canvas.conflictKeep': '保留我的',
  'canvas.conflictReload': '重载磁盘版本',
  // B7-4 文件树搜索 + 排序（客户端，服务端顺序不动）
  'explorer.searchPlaceholder': '搜索文件…',
  'explorer.sortDefault': '默认顺序',
  'explorer.sortNameAsc': '名称 ↑',
  'explorer.sortNameDesc': '名称 ↓',
  'explorer.sortMtime': '最近修改',
  'explorer.sortSize': '体积最大',
  'canvas.refreshFailed': '刷新失败：{error}',
  // 阅读器 P0 止血批（设计稿 20261030_181655 §1.2/§2.1，验收表 A1-A12 i18n key 回填）
  'epub.prev': '上一页',
  'epub.next': '下一页',
  'epub.menu.close': '关闭',
  'epub.theme.label': '主题',
  'epub.theme.paper': '纸质',
  'epub.theme.light': '明亮',
  'epub.theme.dark': '暗夜',
  'epub.aa.fontSize': '字号',
  'epub.aa.lineHeight': '行距',
  'epub.aa.paraSpace': '段距',
  'epub.aa.paraCompact': '紧凑',
  'epub.aa.paraStandard': '标准',
  'epub.aa.paraLoose': '宽松',
  'epub.aa.fontFamily': '字族',
  'epub.aa.serif': '衬线',
  'epub.aa.sans': '无衬线',
  'epub.resMissing': '{count} 个资源缺失',
  'epub.imgTooBig': '图片超过 8MB，未加载',
  // 阅读器 P1 统一 chrome（设计稿 §2.2/§2.3/§4.1；文案断言走 i18n key）
  'reader.toc': '目录',
  'reader.aria.aa': '阅读设置',
  'reader.aria.toc': '目录',
  'reader.aria.more': '更多',
  'reader.aria.slider': '阅读进度',
  'reader.mode': '翻页模式',
  'reader.mode.scroll': '滚动',
  'reader.mode.flip': '翻页',
  'reader.jump': '跳转',
  'reader.jumpPct': '进度 %',
  'reader.refresh': '刷新',
  'reader.pos': '{title} · {pct}%',
  // 阅读器 P3 生态批（设计稿 §3.2/§4.2）：mobi/azw3 降级面 + 引擎通用标注面
  'mobi.encrypted': '此电子书已加密，阅读器不解密——仅可下载。',
  'mobi.unsupported': '此电子书用了暂不支持的压缩编码（HUFF/CDIC）——仅可下载。',
  'mobi.tooBig': '此电子书解压后超出体积闸——仅可下载。',
  'mobi.invalid': '不是可解析的 MOBI/AZW3 文件。',
  'mobi.download': '下载',
  'reader.anno.list': '笔记',
  'reader.anno.note': '写笔记',
  'reader.anno.del': '删除',
  'reader.anno.save': '保存',
  'reader.anno.close': '关闭',
  'reader.anno.placeholder': '写点批注…',
  'reader.anno.stale': '原文已变动',
  'reader.anno.yellow': '黄色',
  'reader.anno.green': '绿色',
  'reader.anno.blue': '蓝色',
  'reader.anno.pink': '粉色',
  // 卡窗白屏修复批（2026-10-22）：独立卡窗引导态面失败文案（canvas.js cardWindowBootFace）
  'canvas.cardwinFailHint': '卡片内容加载失败，可重试。',
  'canvas.cardwinAuthHint': '登录状态可能已过期——重试会自动续登或弹出登录引导。',
  // 独立窗口内容物收口批（2026-10-22 作者令）：仅内容物可独立窗口化
  'canvas.cardwinContentOnly': '仅文档、文件等内容物可独立窗口打开，功能面板不支持。',
  'canvas.cardwinNoPath': '该独立窗链接未携带内容路径，仅文档、文件等内容物可独立打开。',

  // === Tool names (label first line) ===
  'tool.Read': '读取',
  'tool.Edit': '编辑',
  'tool.Write': '写入',
  'tool.Bash': '执行命令',
  'tool.Grep': '搜索',
  'tool.Glob': '查找文件',
  'tool.TaskCreate': '创建任务',
  'tool.TaskUpdate': '更新任务',
  'tool.Card': '卡片',
  'tool.AskUser': '询问用户',
  'tool.WebSearch': '网络搜索',
  'tool.WebFetch': '抓取网页',
  'tool.Curl': 'HTTP 请求',
  'tool.GenerateImage': '生图',
  'tool.MCP': 'MCP',

  // === Tool result summaries ===
  'tool.result.lines': '{n} 行',
  'tool.result.linesOfOutput': '{n} 行输出',
  'tool.result.fileCreated': '文件已创建',
  'tool.result.fileUpdated': '文件已更新',
  'tool.result.edited': '已编辑',
  'tool.result.created': '已创建',
  'tool.result.lineAdded': '{n} 行已添加',
  'tool.result.lineRemoved': '{n} 行已删除',
  'tool.result.noOutput': '无输出',
  'tool.result.noMatches': '无匹配',
  'tool.result.noFilesFound': '未找到文件',
  'tool.result.filesFound': '{n} 个文件',
  'tool.result.filesMatched': '{n} 个文件匹配',
  'tool.result.filesWithMatches': '{n} 个文件匹配',
  'tool.result.matches': '{n} 个匹配',
  'tool.result.linesFetched': '{n} 行',
  'tool.result.timedOut': '超时',
  'tool.result.blocked': '已阻止',
  'tool.result.interactiveBlocked': '交互式命令已阻止',
  'tool.result.background': '后台运行',
  'tool.result.sandboxBypassed': '沙箱已绕过',
  'tool.result.autoBackground': '自动转入后台',
  'tool.result.taskCreated': '任务 #{id} 已创建',
  'tool.result.ofLines': '{current} / {total} 行',

  // === Scheduled Tasks ===
  'task.probeRunFailed': '探针运行失败：{reason}',
  // 新建抽屉（todo-fullbleed 批 2026-11-05：手机页面态新建入口改底部抽屉）
  // schedule-todo-unify 批 2026-11-06：新建/编辑面拆 name + description 两段
  // （数据面约定 = content 首行 name、其余行 description，见 scheduled-task.js nameOf/descriptionOf）。
  // 认知二期产品批③打卡：待办组签 / 打卡销账 / 取消 / 缺卡调整建议
  'task.repeatHourly': '每小时',
  'task.repeatDaily': '每天',
  'task.repeatWeekly': '每周',
  // schedcard 批（2026-10-29）：定时任务专属卡（chat 流）文案
  'task.cardChip': '定时任务',
  'task.cardScheduledAt': '预定 {time}',

  // === 待办（待办分家批 2026-10-30：待办独立侧边栏面板，与定时任务分家）===
  // AskUserQuestion 镜像行（引擎 AskTodoBridge 产物）：点击跳回提问卡作答，
  // 作答后镜像随行销账（闭环 Ask→待办→答→销账）。
  // 待办体系改版批（2026-10-31 作者令）：用户面收件箱——消息列表入口行 +
  // 提醒事项页（分组：已到期浮顶 / 待决策 / 待批准 / 计划）。
  // 分离纪律（2026-11-22）：AskUser 转入的即时裁定条目（ask- 镜像）与 agent 派发的
  // 建议 / 计划待办分组命名分开，避免把「即时问题」与「闲时建议」混为一谈。
  'todo.grpAskConverted': '提问转入 · 待答',
  'todo.grpPlan': '建议 · 计划',
  // Permission / McpPermission 镜像行（引擎 AskTodoBridge perm- 产物）：点击
  // 跳回批准卡处理，卡终态随行销账。
  // 追加令（2026-10-31 23:14）：项目维度（分组/筛选）+ 增删改查全量能力。
  // 任务模式标注批（2026-10-30 作者令「派发任务显示执行模式」）+ 术语统一批
  // （2026-11-06 作者令「统一 根据英文」）：执行形态徽标的词面**不再走 locale**——
  // task.mode.kernel / task.mode.dispatcher 两键随本批删除，词面单源 =
  // js/termWords.js（kernel / dispatcher 逐字英文，中文面同串）。
  // 视觉类名仍由数据值给（.bg-mode-kernel / .bg-mode-dispatcher）。
  // base 漂移状态位（`[base-moved]` 降噪重写批 2026-11-05）：基分支自本任务派发以来
  // 前进的次数——**只陈述状态事实**（作者令「base 动了放面板可见即可，不进消息流」），
  // 不解释机制、不给建议。
  'bg.modeTitle': '执行模式：{mode}',

  // NebLink
  'neblink.thisDevice': '本机',
  'neblink.unknownDevice': '未命名设备',
  // `neblink.noPeersHint` 已删（① 八点返工 2026-09-15）：其唯一宿主 = 设置账号段的
  // 设备列表（无 peer 提示行），列表已移出设置 ⇒ 死键同批删除（en 侧同步）。
  'neblink.online': '在线',
  'neblink.offline': '离线',
  'neblink.reachDirect': 'P2P 直连已建立',
  'neblink.reachRelay': '可经服务器中继',
  'neblink.reachServerOnly': '在线——暂无直连通道',
  // 账户卡的 `neblink.loggedOutHint` / `neblink.statusDegraded` /
  // `neblink.signedOutElsewhere(提示)` / `neblink.pairing` / `neblink.loggedInAs` /
  // `settings.account` 七键随「登录账号」账户卡整件退役（2026-11-18 作者令）：卡片没了，
  // 全仓零引用（grep 实证 ⇒ zh/en 对称删除）。
  'neblink.deviceDescHint': '此描述对 Agent 可见，Agent 会根据你的描述自动选择合适的设备执行任务',
  'neblink.save': '保存',
  'neblink.stable': '稳定版',
  'neblink.beta': '测试版',
  'neblink.cancel': '取消',
  // 远端更新的三态文案（`neblink.updating` / `neblink.restarting` / `neblink.updateTimeout`）
  // 随件五（2026-11-02「联系人里的设备更新去掉，现在统一由官网进行统一更新」）删除。
  // `neblink.update` 亦已删除：其唯一消费者 = 设置页设备区每行（fleet 批 2026-11-01），
  // 该区随「登录账号」账户卡整件退役（2026-11-18 作者令）⇒ 全仓零引用。

  // ── 全设备统一更新（fleet 批 2026-11-01，作者令「一键把所有设备更新到同一版本，
  //    并全程有状态卡片引导」）──────────────────────────────────────────────
  // 帧内只带键（`stageKey` / `failureKey` / `statusKey` / `capabilityKey`），展示文案
  // 全在这里——禁在 JS 里硬编码中文。`{...}` 为插值占位（i18n.js 的 t()）。
  'fleet.title': '全设备统一更新',
  'fleet.subtitle': '本机 v{current} → 目标 v{target} · 阶段：{stages}',
  'fleet.stages': '准备 → 下载 → 校验 → 切换 → 重启 → 自检 → 完成',
  // 自解释批（2026-11-04 铁律 8 反例 2 同族）：原「正在更新，请稍候……更新期间本控制台
  // 不可用，完成后自动接续」= 行为教学（教用户等）+ 能力承诺；改为状态事实：阶段名 + ETA。
  'fleet.blocking': '正在更新——当前阶段「{stage}」，{eta}。',
  // 原「设备已发起重启，正在等待它回来（回到本页会自动接续，不需要手动刷新）」= 行为教学 +
  // 括号补注；改为状态事实：重启中 / 等待重连（细则 b 状态事实）。
  'fleet.reconnecting': '本机已发起重启——等待重连。',
  'fleet.eta': '预计 3–5 分钟',
  'fleet.empty': '暂无可更新的设备。',
  'fleet.close': '关闭',
  'fleet.cancel': '中断',
  'fleet.retry': '重试失败项',
  'fleet.startConfirm': '开始全部更新',
  'fleet.thisDevice': '本机',
  'fleet.online': '在线',
  'fleet.offline': '离线',
  'fleet.versionUnknown': '版本未知',
  'fleet.attempt': '第 {n} 次尝试',
  'fleet.manualTitle': '需手动更新（版本过旧或无法远控）',
  // `fleet.manualHow` 已删（自解释批 2026-11-04 铁律 8 反例 1 原样点名）：路径指引
  // 「到该设备上打开控制台 → 设置 → 检查更新」。用户要的是「这行为什么不能一键推」，
  // 由上面的事实徽标（`fleet.capability.*` / `fleet.stage.manual`）承载；行内只剩
  // 设备名 + 版本（事实）。渲染点 `fleetUpdate.js` 的手动行徽标同批摘除。
  'fleet.pendingTitle': '待上线（上线后自动补推）',
  'fleet.summary.counts': '{updated} 台已更新、{failed} 台失败、{manual} 台需手动、{pending} 台待上线',
  // 收口状态（引擎 `FleetSummary.status` 的 messageKey 面）
  'fleet.summary.manual-required': '有待手动更新的设备',
  'fleet.summary.out-of-sync': '版本尚未统一（可推送更新的设备已列出）',
  // 任务状态（`fleet.job.<status>`）
  'fleet.job.running': '进行中',
  'fleet.job.completed': '全部完成',
  'fleet.job.partial': '部分成功',
  'fleet.job.cancelled': '已中断',
  // 七阶段 + 非进度态（`fleet.stage.<wire>`，与 FleetStage 的 wire 值一一对应）
  'fleet.stage.prepare': '准备',
  'fleet.stage.waiting-online': '待上线',
  // 失败五类 + 可操作建议（`fleet.failure.<wire>` / `.advice`）
  'fleet.failure.download-failed': '下载失败',
  // 自解释批（2026-11-04 铁律 8）：删两条 advice 的第二句「多次失败请在该设备上手动更新」
  // ——能力徽标（需手动更新）已说明该事实（重复说明）；保留「失败原因 + 下一步」的失败收口
  // （细则 b 失败收口，一句话）。
  'fleet.failure.download-failed.advice': '建议：网络恢复后点「重试失败项」。',
  'fleet.failure.verify-failed': '校验不过（安装包与本机记录不符）',
  'fleet.failure.verify-failed.advice': '建议：重试一次；仍不过说明包源有问题。',
  'fleet.failure.switch-rolled-back': '切换回滚（新版本未站住，已退回上一版）',
  'fleet.failure.switch-rolled-back.advice': '建议：已自动回滚到可用版本，本机仍在正常服务；请查看该设备日志后手动更新。',
  'fleet.failure.healthcheck-failed': '自检没过（重启后健康检查失败）',
  'fleet.failure.healthcheck-failed.advice': '建议：查看该设备日志；确认问题后点「重试失败项」。',
  'fleet.failure.device-lost': '设备失联',
  'fleet.failure.device-lost.advice': '建议：确认该设备已开机并联网，然后点「重试失败项」。',
  'fleet.failure.device-refused': '设备拒绝更新',
  'fleet.failure.device-refused.advice': '建议：按上面的原因处理；版本过旧的设备请手动更新。',
  'fleet.failure.unknown': '未知失败',
  'fleet.failure.unknown.advice': '建议：重试一次；仍失败请查看该设备日志。',
  // 能力门槛（`fleet.capability.<wire>`）：每台设备的「可远控更新 / 需手动」
  'fleet.capability.self-reported': '可远控更新（自报支持）',
  'fleet.capability.version-threshold': '可远控更新（版本达标）',
  'fleet.capability.version-too-old': '需手动更新（版本过旧）',
  'fleet.capability.unknown': '需手动更新（版本未知）',
  // 分发分支（`fleet.branch.<wire>`）
  'fleet.branch.push': '直接推送',
  'fleet.branch.manual': '需手动',
  'fleet.branch.queued': '待上线补推',

  // 登录态只读展示的 `neblink.loggedInAs`（「登录账号：{name}」）已随「登录账号」账户卡
  // 整件退役（2026-11-18 作者令）删除；auth-trim 批（2026-10-20 作者令）的
  // 「切换账号 / 退出登录」键组（switchAccount/logout/loggingOut/useOtherAccount/currentTag）
  // 早随两键删除 —— 登出/切号只在官网门户操作。
  // 退出登录键（2026-11「退出登录没有入口」修复批，作者裁「只修退不出」——本批
  // 豁免 auth-trim 批「控制台不承担认证态管理」那条裁定的范围，仅限退出）：设置
  // 账号段的次级键 + 头像菜单项共用同一条文案。切号仍只在官网门户操作。
  'neblink.logout': '退出登录',

  // Dropbox
  'dropbox.tabChat': '对话',
  'dropbox.tabDesc': '描述',
  'dropbox.attachFile': '选择文件',
  'dropbox.inputPlaceholder': '输入消息…',
  'dropbox.send': '发送',
  'dropbox.transferring': '传输中…',
  'dropbox.delivered': '已送达',
  'dropbox.saved': '已保存',
  'dropbox.completed': '已完成',
  'dropbox.failed': '传输失败',
  'dropbox.tooManyFiles': '附件件数超限：实际 {actual} 件，上限 {limit} 件',
  'dropbox.fileTooLarge': '文件过大{name}：实际 {actual}（{actualBytes} 字节），上限 {limit}',
  'dropbox.notConnected': '未连接到网关——文件未发送，请重试',
  // ⑩ 消息区状态行（消息区永不为空）：无本地缓存且请求在飞 ⇒ 加载态；
  // 无缓存且无在飞请求 ⇒ 空态。
  'dropbox.loadingMessages': '正在加载消息…',
  'dropbox.noMessages': '暂无消息',

  // === Chat History Search ===
  // 标题两字档（2026-11-06 作者令逐字「不要有省略 那就用搜索两个字吧」）：
  // 「搜索聊天记录」整族写法退役，搜索页标题 / 开启钮 tooltip 一律「搜索」。
  'search.btnTitle': '搜索',
  'search.title': '搜索',
  'search.placeholder': '输入关键词…',
  'search.scopeCurrent': '当前会话',
  'search.scopeAll': '全部会话',
  'search.scopeMain': 'Bot 会话',
  // === 消息/联系人页展开式搜索（悬浮钮统一+搜索批 2026-10-31 作者令 16:03）===
  'mhsearch.aria': '搜索',
  'mhsearch.placeholder': '搜索聊天记录',
  'mhsearch.clear': '清除',
  'mhsearch.scopeAll': '全部',
  'mhsearch.scopeBot': 'Bot',
  'mhsearch.scopeFriend': '好友',
  'mhsearch.scopeDevice': '设备',
  'mhsearch.scopeGroup': '群聊',
  'mhsearch.botIntroLabel': 'Bot 简介',
  'mhsearch.searching': '搜索中…',
  'mhsearch.resultCount': '{n} 条结果',
  'mhsearch.descHits': '资料命中 · {n} 个会话',
  'mhsearch.noResults': '无匹配结果',
  'mhsearch.noResultsHint': '试试更换关键词或切换范围',
  'mhsearch.capNote': '每段最多 1000 条消息',
  'mhsearch.scanScope': '已扫描 {pages} 页',
  'mhsearch.scanPartial': '结果不完整：命中或达到扫描上限即停止',
  'mhsearch.scanFailed': '部分搜索失败或超时，请重试',
  'mhsearch.fullScan': '完整扫描消息（可能较慢）',
  'mhsearch.loadMore': '加载更多（本会话）',
  'mhsearch.me': '我',
  'mhsearch.jumpFail': '未能定位到该消息',
  'search.allTypes': '全部类型',
  'search.allAgents': '全部 Agent',
  'search.anyTool': '任意工具调用',
  'search.go': '搜索',
  'search.hint': '输入关键词，或选择工具/日期过滤条件',
  'search.searching': '正在搜索…',
  'search.progress': '正在搜索 {done}/{total} 个会话…',
  'search.results': '{n} 条结果',
  'search.loadedOf': '已加载 {n}/{m} 条',
  'search.loadMore': '加载更多（已加载 {n}/{m} 条）',
  // 多选文件批量在 Canvas 打开（chatsearch-batch-open 批）
  'search.openSelectedInCanvas': '打开所选文件 ({n})',
  'search.selectFiles': '选择文件',
  'search.cancelSelection': '取消选择',
  'search.jumpArchived': '该消息在压缩前归档里，回放窗口内无原位',
  'search.archivedBadge': '归档',
  'search.noResults': '无匹配结果',
  'search.noResultsSuggestion': '试试缩短关键词或清除日期/类型筛选',
  'search.noSession': '当前没有活跃会话',
  'search.failed': '搜索失败',
  'search.timeout': '搜索超时，请重试',
  'search.retry': '重试',
  'search.jumpFailed': '未能在会话中定位该消息',
  'search.typeUser': '用户',
  // 助手产出（注入蓝气泡）独立类别 —— 作者 2026-09-19 06:09 分类粒度裁定
  'search.typeAgent': '助手',
  'search.typeAi': 'AI',
  'search.typeTool': '工具',
  // v3.1 tabs + date anchor (spec §6.2) · v3.2 (#491 主题二 §6 候审清单):
  // tabPop/tabImages 删，tabMedia/tabLinks + 来源/分组键增——键位逐字以计划书
  // §6 清单为准，过目前为冻结闸前置件。
  'search.tabAll': '全部',
  'search.tabMedia': '图片与视频',
  'search.tabFiles': '文件',
  'search.tabLinks': '链接',
  'search.tabDate': '日期',
  // 对话书签（chat-bookmarks 批 2026-12-23）：面板页签 + 空态 + 行内改名/移除 +
  // footer 钮 title 与轻提示（键集中一处，footer 钮与面板共用）。
  'search.tabBookmarks': '书签',
  'search.bookmarksEmpty': '还没有书签 · 在消息 footer 点书签图标即可添加',
  'search.bookmarksStatus': '{n} 条书签',
  'search.bookmarkRename': '重命名书签',
  'search.bookmarkRemove': '移除书签',
  'search.bookmarkUntitled': '书签',
  'chat.bookmark.add': '添加书签',
  'chat.bookmark.remove': '移除书签',
  'chat.bookmark.added': '已添加书签',
  'chat.bookmark.removed': '已移除书签',
  'chat.bookmark.saveFailed': '书签保存失败',
  'search.sourceAll': '全部来源',
  'search.sourceUser': '用户',
  'search.sourceAgent': '助手',
  'search.groupThisWeek': '本周',
  'search.timeToday': '今天 {time}',
  'search.groupMonth': '{n} 月',
  'search.mediaPlaceholderImage': '图片',
  'search.mediaPlaceholderVideo': '视频',
  'search.locateMessage': '查看消息',
  'search.emptyCategory': '该栏目下暂无内容',
  'search.datePickTitle': '选择日期',
  'search.dateClear': '清除日期',
  'search.dateConfirm': '确定',
  'search.dateCancel': '取消',
  'search.toolDisabledHint': '当前栏目下不适用工具筛选',
  'search.dateDisabledInPop': 'Pop 栏目下不可用日期定位',
  // v2 (2026-09-11)：结果行内卡片本体 + 独立消息浮层窗口
  'search.cardUnavailable': '卡片内容不可用',
  'search.cardRenderFailed': '卡片渲染失败',
  'search.cardLoadFailed': '卡片资源加载失败',

  // === Daemons (Heartbeat) ===
  // 常驻进程统一批（2026-12-21）：旧面板标题/空态语随 #daemon-panel 死面退役；
  // 动作词由后台面板分节行沿用（daemons.js）。术语随作者令定名「常驻进程」。
  'daemons.start': '启动',
  'daemons.stop': '停止',
  'daemons.restart': '重启',
  'daemons.deleteTitle': '删除常驻进程',
  'daemons.deleteConfirm': '删除常驻进程「{name}」？',
  // daemonpanel Phase A — 配置面板（daemons.config* 键）
  'daemons.config': '配置',
  'daemons.configClose': '关闭',
  'daemons.configSave': '保存',
  'daemons.configSaved': '已保存',
  'daemons.configEnabled': '启用',
  'daemons.configSecretHint': '保留「***」表示沿用已存值；留空则不修改。',
  // === Explorer（文件浏览器多选） ===
  'explorer.selectedCount': '已选 {count} 项',
  // B1-1：树容器 role="tree" 的可及名（读屏与键盘断言共用的稳定标签）
  'explorer.delete': '删除',
  'explorer.deleteN': '删除 {count} 个所选项',
  'explorer.deleteTitle': '删除文件',
  'explorer.deleteConfirmN': '删除这 {count} 项？此操作不可撤销。',
  'explorer.deleteConfirmOne': '删除「{name}」？此操作不可撤销。',
  'explorer.deleteResult': '{ok} 项已删除，{fail} 项失败：{path}: {error}',
  'explorer.moved': '已移动 {name}',
  'explorer.imported': '已导入 {count} 项',
  'explorer.conflictTitle': '替换',
  'explorer.conflictMsg': '目标位置已存在同名项「{name}」。是否替换？',
  'explorer.conflictKeepBoth': '保留两者',
  'explorer.conflictReplace': '替换',
  // filetree-batch A/B（2026-12-12）：六项基础操作 + 添加文件到项目。
  'explorer.rename': '重命名',
  'explorer.cut': '剪切',
  'explorer.copy': '复制',
  'explorer.paste': '粘贴',
  'explorer.clipboardEmpty': '剪贴板为空',
  'explorer.copyPath': '复制路径',
  'explorer.copyRelPath': '复制相对路径',
  'explorer.copyPathN': '复制路径（{count} 项）',
  'explorer.copyRelPathN': '复制相对路径（{count} 项）',
  'explorer.referenceN': '引用 {count} 项',
  'explorer.copiedItems': '已复制 {count} 项',
  'explorer.cutItems': '已剪切 {count} 项',
  'explorer.copyPathDone': '路径已复制',
  'explorer.copyRelPathDone': '相对路径已复制',
  'explorer.copyPathFailed': '复制到剪贴板失败',
  'explorer.renamed': '已重命名为 {name}',
  'explorer.pasted': '已粘贴 {count} 项到 {dir}',
  'explorer.pasteFailed': '{name}：粘贴失败（{error}）',
  'explorer.projectRoot': '项目根目录',
  'explorer.addToProject': '添加文件到项目',
  'explorer.addToProjectAt': '添加文件到项目（落点：{dir}）',
  'explorer.addHere': '添加文件到此处',
  'explorer.revealUnsupported': '当前平台不支持在文件管理器中显示',
  'explorer.importTooLarge': '{name}：超过 20 MB 上限（{size}），未添加。',
  // Running flows indicator (2026-08-26 flow-complement-design §5.3)
  'flows.cancel': '取消',
  // === Canvas 保存反馈 ===
  'canvas.saved': '已保存 {name}',
  'canvas.saveFailed': '保存 {name} 失败：{error}',
  // === 文本流：保存撞帽可见性（作者裁 ④，2026-09-21）===
  'canvas.saveTooLarge': '{name} 过大无法保存（超单帧 10MB 上限）——本次修改未保存',
  'canvas.saveTimeout': '保存 {name} 超时——本次修改未保存',
  'canvas.saveBlockedNotice': '文件过大无法保存（超 10MB）：编辑内容不会被持久化',
  // === 大代码轻量模式与通知逃逸哨兵（2026-12-11）===
  'canvas.largeCodeLiteTitle': '大文件已用轻量模式',
  'canvas.largeCodeFullBtn': '切回全功能',
  'canvas.escapeGuardNotice': '已拦截越权通知（{source} · {count}）',
  // === 大文本只读流式视图（textstream 批，2026-09-21）===
  'canvas.largeTextReadOnly': '大文件 · 只读',
  'canvas.largeTextReadOnlyHint': '超过 8MB 的文件以只读流式视图打开：只按需取可见窗口，整件不会进入编辑器。',
  'canvas.largeTextLoading': '正在加载窗口…',
  'canvas.largeTextLines': '{count} 行',
  'canvas.largeTextDrift': '磁盘上文件已变化 —— 正在重新加载',
  'canvas.largeTextRetry': '重试',
  'canvas.largeTextLoadFailed': '流式取数失败：{error}',
  'canvas.largeTextSearchPlaceholder': '在文件内搜索',
  'canvas.largeTextSearching': '搜索中…',
  'canvas.largeTextSearchHits': '{count} 处命中',
  'canvas.largeTextSearchTruncated': '{count} 处命中（结果被截断——请细化查询）',
  'canvas.largeTextPrevHit': '上一处命中',
  'canvas.largeTextNextHit': '下一处命中',
  'canvas.largeTextGoToLine': '跳转到行',
  // === 文档图谱（wiki-graph 控制面迁左栏批，2026-10-21 作者令：canvas 只留
  // 图谱本体+悬停 tooltip；左栏控制面 = 搜索框+目录 chips+详情卡+断链清单+统计行）===
  'wiki.remoteFetchFailed': '无法从远端设备取回该文档',
  'wiki.unresolved': '未解析的引用——所有项目文档库中都没有这个名字的文档',
  'wiki.backlinks': '反向链接',
  'termPreview.loading': '加载中',
  'termPreview.unavailable': '词条暂不可用',
  'termPreview.retry': '重试',
  'termPreview.close': '关闭',
  'termPreview.openSource': '打开原文',
  // 词条引用批 batch 2（hover 气泡 + 返回原文档钮）
  // 词条索引块（term-system-v2 词条视觉面批 2026-11-05）：文档尾自动生成的
  // 「本文引用的词条 + 它所在的文档」折叠小节；{n} = 词条条数。
  'wiki.termIndexCount': '词条索引（{n}）',
  'wiki.backToSource': '返回原文档',
  'find.placeholder': '在文件内查找',
  'find.previous': '上一处（Shift+Enter）',
  'find.next': '下一处（Enter）',
  'find.close': '关闭（Esc）',
  'find.openInFile': '在文件内搜索（Ctrl/Cmd+F）',
  // === Canvas 外部文件拖入 / 粘贴（canvasdrop，2026-09-11 作者裁定 R1–R7）===
  'canvas.dropInserted': '已插入 {ref}',
  'canvas.dropBatchInserted': '已插入 {count} 张图片引用',
  'canvas.dropFailed': '插入失败：{error}',
  'canvas.dropUnsupported': '暂不支持该类型：{name}（可拖入的图片：{types}）',
  'canvas.dropNotEditable': '当前是预览/只读视图，不能插入引用 —— 切到源码视图后再拖入',
  'canvas.dropNoTarget': '这里没有可编辑的文件，请拖到正在编辑的文件区域内',
  'canvas.dropTooLarge': '{name} 超过 20MB 上限，未写入',
  'canvas.dropOutsideRoot': '{name} 未写入：文档在工作区外，图片无法落到它旁边。请把文档移入工作区，或改为引用原文件的路径。',
  'canvas.pasteInserted': '已粘贴并插入 {ref}',
  'canvas.pasteUnsupported': '暂不支持该类型：{name}（可粘贴的图片：{types}）',
  'canvas.pasteNotEditable': '当前是预览/只读视图，不能插入引用 —— 切到源码视图后再粘贴',
  'canvas.pasteNoTarget': '这里没有可编辑的文件，请先打开要编辑的文件并聚焦光标',
  'canvas.tabDropOpened': '已打开 {name}',
  // === Lightbox（图片预览） ===
  'lightbox.ariaLabel': '图片预览',
  'lightbox.close': '关闭预览',
  'lightbox.loading': '加载中…',
  'lightbox.loadError': '图片加载失败',
  'lightbox.loadOffline': '网络不可用（离线），无法加载图片。',
  'lightbox.clickHint': '点击查看大图',
  'lightbox.viewOriginal': '查看原图',
  'lightbox.viewOriginalSize': '查看原图 {size}',
  'lightbox.originalLoadingUnknown': '原图加载中…',
  'lightbox.originalLoaded': '原图',
  'lightbox.originalRetry': '查看原图 · 重试',
  'lightbox.originalProgress': '原图加载中 {pct}%',
  // 媒体查看器统一索引批（2026-12-18）：定位到消息（P6）+ 社交 around 窗口（P5）。
  'lightbox.locateMessage': '定位到消息',
  'lightbox.more': '更多',
  'lightbox.favUnavailable': '该媒体暂无本地文件，不能收藏',
  'lightbox.quoteUnavailable': '该消息不在当前窗口，暂不能引用',
  'media.locateNotFound': '消息不在本地历史',
  'media.locateFailed': '未能在会话中定位该消息',
  'media.archiveBanner': '历史归档 · 只读片段 · 返回当前对话',
  'media.archiveLoading': '正在读取归档…',
  'media.archiveMissing': '归档中未找到这条消息',
  'media.archiveError': '读取归档消息窗口失败',
  'media.archiveBack': '返回当前对话',
  'media.archiveMockTarget': '（开发模拟）归档窗口中的目标消息',
  'media.archiveMockLine': '归档上下文消息 #{n}',
  // 媒体压缩批 P1（2026-12-16）：视频气泡/画廊的大小与 Phase 2 切换文案。
  'media.videoSize': '视频 {size}',
  'media.originalVideo': '原视频 {size}',
  'media.smoothStream': '流畅 720p',
  'media.originalQuality': '原画质 {size}',
  // 手机图片画廊（mobile-image-lightbox 批 2026-11-17）：P16 直开能力的显式次级入口。
  // 框图大图查看（mermaid-viewer-stability 批 2026-11-06）
  'lightbox.diagramLabel': '框图查看',
  'lightbox.zoomFit': '适应视图',
  'lightbox.downloadSvg': '下载 SVG',
  'lightbox.downloadPng': '下载 PNG',
  'lightbox.downloadError': '图表下载失败',

  // === Usage dashboard（Token 消耗看板，spec token-dashboard-spec.md §7.5） ===
  'usage.title': '用量看板',
  'usage.activityEntry': '用量看板',
  'usage.activityEntryHint': '查看 Token 消耗热力图与缓存命中率',
  'usage.filterAll': '全部',
  'usage.stats.1d': '1 天',
  'usage.stats.1w': '1 周',
  'usage.stats.1m': '1 月',
  'usage.stats.3m': '3 月',
  'usage.statsRangeLabel': '统计区间',
  'usage.heatDim': '热力图维度',
  'usage.heatDim.total': '总计',
  'usage.heatDim.model': '模型',
  'usage.heatDim.agent': 'agent',
  'usage.heatDimLabel': '{dim} · {value}',
  'usage.curveTitle': '{date} 24 小时分布',
  'usage.curveEmpty': '当日无数据',
  'usage.curvePeak': '峰值 {tokens}（{hour} 时）',
  'usage.curveBar': '{hour} 时，{tokens}，{calls} 次',
  'usage.drillOpen': '展开当日明细',
  'usage.total': '总消耗',
  'usage.today': '今日',
  'usage.weekTrend': '本周环比',
  'usage.cacheHitRate': '缓存命中率',
  'usage.cacheHitRateHint': '目标 96%+',
  'usage.cacheHitRateNoData': '暂无缓存数据',
  'usage.noCacheReported': 'provider 未上报缓存数据',
  'usage.topAgent': '最耗 agent',
  'usage.topModel': '最耗模型',
  'usage.modelRow': '{provider} · {model}',
  'usage.unknownModelRow': '未知来源 / {model}',
  'usage.unknownProvider': '未知来源',
  'usage.costEquivalent': '计费等效',
  'usage.costEquivalentHint': '计费等效 · cache 0.1x 假设',
  'usage.calls': '调用次数',
  'usage.input': '输入',
  'usage.output': '输出',
  'usage.cacheRead': '缓存读',
  'usage.cacheWrite': '缓存写',
  'usage.hitRate': '命中率',
  'usage.hitRateUnit': '{pct}%',
  'usage.colorMode': '着色模式',
  'usage.colorMode.cost': '消耗量',
  'usage.colorMode.hitRate': '命中率',
  'usage.drilldownTitle': '{date} 明细',
  'usage.dim.agent': '按 agent',
  'usage.dim.provider': '按 provider',
  'usage.dim.model': '按模型',
  'usage.hitRateRankTop': '命中率最高',
  'usage.hitRateRankBottom': '命中率最低',
  'usage.heatmapLabel': 'Token 消耗热力图',
  'usage.heatmapCell': '{date}，消耗 {tokens}，{calls} 次，命中率 {hitRate}',
  'usage.heatmapCellNoCache': '{date}，消耗 {tokens}，{calls} 次',
  'usage.empty': '暂无用量数据',
  'usage.emptyHint': '完成一次 AI 对话后，此处将开始统计',
  'usage.drillEmpty': '当日无该维度记录',
  'usage.loadError': '加载失败',
  'usage.retry': '重试',
  'usage.unit.billion': '亿',
  'usage.unit.million': '万',
  'usage.trend.up': '较昨日 ↑{pct}%',
  'usage.trend.down': '较昨日 ↓{pct}%',
  'usage.trend.flat': '与昨日持平',
  'usage.close': '关闭',
  'usage.loading': '加载中…',
  'usage.legend.cost': '0 · 100万 · 1000万 · 1亿 · 1亿+',
  'usage.legend.hitRate': '— · 25% · 50% · 75% · 100%',
  'usage.weekLabel': '较上周 {dir}{pct}%',
  'usage.noData': '—',
  'usage.card.window': '整个会话',
  'usage.card.total': '合计',
  'usage.card.net': '净消耗',
  'usage.card.hitLine': '缓存命中 {tokens}（占 {pct}%）',
  'usage.card.cacheHitShort': '缓存',
  'usage.card.formula': '合计 = 各轮累计 Σ（输入含缓存读/写 + 输出，输出含推理）· 净消耗 = max(0, 输入 − 缓存读) + 输出',
  'usage.totalFormula': '合计 = 各轮累计 Σ（输入含缓存读/写 + 输出）；输出含推理',
  'usage.cacheHit': '缓存命中',
  'usage.estimated': '其中估算',
  'usage.failedAttempts': '失败尝试消耗（估算）',
  'usage.unreported': '未上报',
  'usage.badge.estimated': '估算',
  'usage.reasoning': '推理',
  'usage.bar.cumulative': '累计',
  'usage.bar.round': '本轮',
  'usage.agentLabel.temp': '临时会话',
  'usage.agentLabel.botDefault': 'Bot 默认模型',
  'usage.cat.default': 'Bot 自身会话',
  'usage.cat.subagent': '子智能体',
  'usage.cat.small-llm': '小 LLM',
  'usage.cat.temp': '临时会话',
  'usage.cat.system': '未归属',
  'usage.cat.expand': '展开类别明细',
  'usage.cat.collapse': '收起类别明细',
  'usage.cat.title': '类别明细',
  'usage.agentLabel.subagent': '子智能体',
  'usage.agentLabel.smallLlm': '通用小 LLM',
  'usage.agentLabel.bot': 'Bot（{name}）',
  'usage.agentLabel.autoTitle': '会话自动标题',
  'usage.agentLabel.pluginAlloc': '插件调度',
  'usage.agentLabel.delegateJudge': '委派评审',
  'usage.agentLabel.healthCheck': '健康检查',
  'usage.agentLabel.preCompact': '上下文压缩',
  'usage.agentLabel.cardDigest': '委派摘要',
  'usage.agentLabel.loopJudge': '循环评审',
  'usage.agentLabel.ruleJudge': '规则评审',
  'usage.agentLabel.selectionExplain': '选型解释',
  'perm.retargetNote': '原目标会话 {from} 不可达，已转入本会话呈现',

  // === 界面残留汉化(活动栏 / 面板标题 / 空状态等) ===
  'activity.login': '登录',
  // 登录态的两条 activity bar 悬停文案（2026-09-16 登录入口批）：renderAvatar
  // 此前把它们写成中文字面量，会把 i18n 的 activity.login 覆盖掉。
  'activity.profile': '个人主页',
  'activity.openOfficialSite': '打开官网',
  'activity.pairing': '配对中…',
  'activity.usage': '用量看板',
  'activity.agents': '智能体',
  // 2026-09-04 件 B：智能体入口改造为插件页（en/zh 成对）
  'activity.plugins': '插件',
  'activity.pcControl': '电脑控制',
  'pcControl.title': '电脑控制',
  'pcControl.start': '启动电脑控制',
  'pcControl.stop': '停止',
  'pcControl.starting': '正在启动…',
  'pcControl.running': '运行中 · 上=实时桌面（可操作） 下=终端',
  'pcControl.stopped': '已停止',
  'pcControl.note': '仅网关本机 · 需控制台登录会话 · 人点启动、断开即回收 · 可在 stand.json computerControl.enabled=false 全局停用',
  'pcControl.screenIdle': '未启动 · 点击上方「启动电脑控制」开始',
  'pcControl.termExit': '终端已退出 · 代码 ',
  'pcControl.xtermFail': '终端组件装载失败（vendor/xterm）',
  'pcControl.termFail': '终端连接失败',
  'pcControl.screenFail': '桌面流连接失败',
  'activity.settings': '设置',
  'activity.newFile': '新建文件',
  'activity.newFolder': '新建文件夹',
  'activity.openFolder': '打开文件夹',
  'header.voiceOutput': '语音输出',
  'header.scheduledTasks': '自动任务',
  'header.canvas': '看板',
  'header.newTask': '新建任务',
  'subagents.panelTitle': '子智能体',
  'modal.close': '关闭',
  'rules.cancel': '取消',
  'rules.save': '保存',
  'bypass.confirmEdits': '确认编辑',
  'bypass.autoEdits': '编辑放行',
  'bypass.autoAll': '全部放行',
  'agentManager.loading': '加载中...',
  'agentManager.noAgents': '未配置智能体',
  'agentManager.saved': '已保存',
  'agentManager.save': '保存',
  'agentManager.builtinNote': '内置 agent：系统提示词由代码定义（只读）；模型链可在 /model 面板调整',
  'plugins.list': '插件',
  'plugins.listHint': '统一插件系统：技能与 MCP 以插件为单位。装好即可用。本开关只影响未来任务派发（已在跑的节点保持其许可）；停用某个插件走 API / CLI（面板不提供封禁入口）',
  'plugins.empty': '暂无插件',
  'plugins.stateBlocked': '已封禁',
  'plugins.typeBot': 'Bot 型',
  'plugins.typeGeneral': '通用',
  'plugins.builtin': '内置',
  'plugins.typeProjectTagged': '项目型 · {projects}',
  'plugins.projectScopeLabel': '归属项目',
  'plugins.projectScopeHintGeneral': '未配置归属项目，当前为通用插件（所有项目 Delegate 均可见）',
  'plugins.projectScopeHintScoped': 'Delegate 目标为 {projects} 时对 allocator 可见',
  'plugins.projectScopeEmpty': '暂无已挂载项目',
  'plugins.projectScopeSave': '保存',
  'plugins.projectScopeSaving': '保存中…',
  'plugins.projectScopeClear': '恢复通用',
  'plugins.projectScopeSaved': '已更新「{name}」归属项目',
  'plugins.projectScopeFailed': '保存归属项目失败',
  'plugins.blockedHint': '已封禁——该插件不进派发目录、不会被分配；解封走 API / CLI（面板不提供入口）。',
  'plugins.dispatchLabel': '派发可见性',
  'plugins.dispatchOnTitle': '派发许可已开启——可派给新节点。点击后只挡未来派发；已在跑的节点保持其许可',
  'plugins.dispatchOffTitle': '派发许可已关闭——不会再派给新节点。点击恢复派发',
  'plugins.dispatchBlockedBlocked': '已封禁——本开关不会生效；解封走 API / CLI（面板已无入口）',
  'plugins.dispatchBlockedTransition': '存在临时派发授权——该授权到期或被清除后，本开关才生效',
  'plugins.uninstall': '卸载',
  'plugins.uninstallTitle': '卸载插件',
  'plugins.uninstallConfirm': '卸载「{name}」后它将移出插件注册表，且不会再被自动装回。确认卸载将同时删除其插件目录（含本地数据不可恢复）；也可以仅停用、保留目录。',
  'plugins.uninstallDeleteLabel': '卸载并删除目录',
  'plugins.uninstallKeepLabel': '仅停用（保留目录）',
  'plugins.uninstalled': '已卸载 {name}',
  'plugins.migratedHint': '该包名已迁移：「{name}」现以「{newName}」安装。删除旧目录（~/.stand/plugins/{name}/）后用新名重装即可恢复。',
  'plugins.author': '作者 {author}',
  'plugins.compositionSkills': '{n} 个技能',
  'plugins.compositionMcp': 'MCP：{servers}',
  'plugins.compositionTools': '内建工具 +{n}',
  'plugins.compositionEngineTools': '引擎工具 +{n}',
  'plugins.compositionNoTools': '工具：无',
  'plugins.kindAgent': 'Agent',
  'plugins.kindCanvas': 'Canvas',
  'plugins.viewersLabel': 'Canvas 查看器',
  'plugins.viewerToggleLabel': '启用查看器 {viewer}',
  'plugins.viewerBinaryTag': '二进制',
  'plugins.viewerDisabledTag': '已停用',
  'plugins.viewerNotExecutableTag': '不可执行',
  'plugins.viewerPermissionsLabel': '权限',
  'plugins.viewerPermFileRead': '仅读当前文件',
  'plugins.viewerPermExport': '导出新文件',
  'plugins.viewerPermOpenExternal': '打开外部链接',
  'plugins.viewerPermNetwork': '禁网（不生效）',
  'plugins.viewerPermLargeFile': '读取大文件',
  'plugins.viewerFacadeHint': '扩展名决定使用哪个查看器',
  'plugins.viewerErrorTitle': '查看器出错：{message}',
  'plugins.viewerLoadError': '查看器加载失败：{message}',
  'plugins.viewerTimeout': '查看器响应超时',
  'plugins.viewerOpenDefault': '用默认方式打开',
  'plugins.viewerRetry': '重试',
  'plugins.viewerDisable': '停用此查看器',
  'plugins.viewerOpenExternalConfirm': '在浏览器打开 {url} ？',
  'plugins.viewerHexHint': '十六进制预览（前 4KB）',
  'plugins.viewerDownload': '下载',
  'plugins.viewerLoadFailed': '无法读取文件内容',
  'plugins.capBuiltin': '传统工具',
  'plugins.capMcp': 'MCP 工具',
  'plugins.capEngine': '引擎工具',
  'plugins.capSource': '来源：{source}',
  'plugins.capPermitted': '已许可（按需挂载）',
  'plugins.capDisabled': '未许可（派发已关闭）',
  'plugins.capBlocked': '已封禁（未许可）',
  'plugins.capNone': '工具能力：无',
  'plugins.statSkills': '{n} 个技能',
  'plugins.statMcp': '{n} 个 MCP',
  'plugins.rejected': '拒载',
  'plugins.addTitle': '添加插件',
  'plugins.addHint': '粘贴 Stand 插件安装链接，预览已验证的插件后再安装。',
  'plugins.addLink': '插件安装链接',
  'plugins.addCancel': '取消',
  'plugins.addPreview': '预览',
  'plugins.addInstall': '安装',
  'plugins.addRequired': '请输入安装链接。',
  'plugins.addResolving': '正在检查插件来源…',
  'plugins.addInstalling': '正在安装插件…',
  'plugins.addSuccess': '插件安装成功。',
  'plugins.loading': '加载中...',
  'plugins.loadFailed': '插件清单加载失败：{error}',
  'plugins.authRequired': '未登录 · 需注册 — 登录后使用插件面板',
  'plugins.builtinBadge': '内置',
  'plugins.builtinTitle': '内置 agent：定义在代码中（BuiltinAgents），面板只读',
  'plugins.detail': '详情',
  // M2 T3 Hub 市场面（#5282）：三面切换 + 可用面 + 市场面 + 详情/安装更新。
  'plugins.facesLabel': '插件视图',
  'plugins.faceInstalled': '已装',
  'plugins.faceAvailable': '可用',
  'plugins.faceMarket': '市场',
  'plugins.retry': '重试',
  'plugins.availableHint': '已安装并可派发的插件，点开查看能力与挂载方式',
  'plugins.availableEmpty': '没有可用的插件',
  'plugins.availableFailed': '可用插件加载失败：{error}',
  'plugins.availableMounted': '已挂载',
  'plugins.availableMountable': '可挂载',
  'plugins.availableUnbound': '需在会话中使用',
  'plugins.availableUseWhen': '适用：{text}',
  'plugins.availableTools': '{n} 个工具',
  'plugins.marketSearchPlaceholder': '搜索插件',
  'plugins.marketFaceLabel': '按能力筛选',
  'plugins.marketFaceAll': '全部',
  'plugins.marketCount': '共 {n} 个插件',
  'plugins.marketEmpty': '没有找到匹配的插件',
  'plugins.marketFailed': '市场暂时连不上，请稍后再试',
  'plugins.marketUnreachableHint': '市场目录未发布（404）或网络不可达；若持续出现，请检查市场地址配置或稍后重试',
  'plugins.marketDetailLoading': '加载详情…',
  'plugins.marketDetailFailed': '详情暂时打不开，请稍后再试',
  'plugins.marketInstalled': '已安装',
  'plugins.marketNotInstalled': '未安装',
  'plugins.marketUpdatable': '有新版本',
  'plugins.marketInstall': '安装',
  'plugins.marketInstalledToast': '已安装 {name}',
  'plugins.marketInstallFailed': '安装没有成功，请稍后再试',
  'plugins.marketInstallUnverified': '安装包校验没通过，已停止安装',
  'plugins.marketVersionGone': '这个版本已经不在了，请刷新后再试',
  'plugins.marketPublisher': '发布者',
  'plugins.marketLicense': '许可',
  'plugins.marketSize': '大小',
  'plugins.marketMinEngine': '系统要求',
  'plugins.marketTags': '分类',
  'plugins.marketPermissions': '权限',
  'plugins.marketThirdParty': '第三方组件',
  'plugins.marketVersions': '版本',
  'plugins.marketNoDescription': '暂无介绍',
  'plugins.prevPage': '上一页',
  'plugins.nextPage': '下一页',
  'plugins.pageOf': '第 {page} / {total} 页',
  'plugins.marketOfficial': '官方',
  'plugins.marketCommunity': '社区',
  // 源化插件（2026-11-01 源化批，作者令「运行时插件要能热更新、立即用最新版本」）：
  // 面板每卡的「来源 + 版本」行与「更新」钮。仅对**有源声明**的包渲染（seed 包零变化）。
  'plugins.sourceLabel': '来源 {source} · v{version} · {state}',
  'plugins.sourceCurrent': '已是最新',
  'plugins.sourceOutdated': '有新版本',
  'plugins.sourceUnreachable': '远端不可达，保持本地版本',
  'plugins.sourceNotInstalled': '未安装',
  'plugins.sourceUpdate': '更新',
  // 自解释批（2026-11-04 铁律 8）：删括号补注「（零重启；失败则本地版本不变）」——能力说明
  // + 行为承诺；保留版本迁移事实 v{from} → v{to}（细则 c 正例 1 同形）。
  'plugins.sourceUpdateTitle': '拉取并生效：v{from} → v{to}',
  'plugins.sourceUpdated': '{name} 已更新',
  'explorer.loading': '加载中...',
  'explorer.empty': '空',
  'flowViewers.saving': '保存中…',
  'flowViewers.save': '保存',
  'flowViewers.loading': '加载中…',
  'flowViewers.saved': '✓ 已保存',
  'flowViewers.saveFailed': '保存失败: {msg}',
  // 中文化补漏批（2026-08-30）：实体类型/工作流术语/面板硬编码收口
  'agentManager.systemPrompt': '系统提示词',
  'agentManager.viewSource': '查看源码',
  'agentManager.viewRendered': '查看渲染',
  // prompt-panel 面板批（2026-10-09）：内置 nebflow 详情页提示词双面页签——
  // delegate 面（默认）+ node 面。本四键只管标注；正文来自 GET /api/agents/:name
  // 的 `promptFaces` 字段（判据单点 = BuiltinAgents.panelPromptFaces）。
  'agentManager.faceDelegate': 'Delegate 目标',
  'agentManager.faceNode': 'Node（flow 节点）',
  'agentManager.faceDelegateHint': 'Delegate 会话收到的系统提示词（delegate 终态语义）。',
  'agentManager.faceNodeHint': 'flow 节点会话收到的系统提示词（节点终态申报纪律）。',
  'explorer.newFile': '新建文件',
  'explorer.newFolder': '新建文件夹',
  // === ui-device-faces 批（2026-10-10）：面B 文件浏览器远端目录 ===
  // 远端根的加载行/取件三态/只读闸；文案对齐设计稿 §2。
  'explorer.loadingRemote': '正在加载 {device} 的目录…',
  'explorer.listTimeout': '目录列表超时（网络拥塞或连接中断），点击重试',
  'explorer.retry': '重试',
  // === canvas-doc-terms 批 S2（2026-11-24）：文档名词条 → 文件浏览器定位 ===
  'explorer.revealOutsideRoot': '该路径在当前根目录之外',
  'explorer.revealSwitchRoot': '切换到该目录',
  'explorer.revealMissing': '未找到该文件',
  'explorer.pickupLoading': '取件中…',
  'explorer.pickupFailed': '取件失败',
  'explorer.pickupClose': '关闭',
  'explorer.pickupCancel': '取消取件',
  'explorer.pickupStalled': '停滞 — 可取消',
  'explorer.remoteReadonly': '远端目录只读，写操作不可用。',
  // === picker-device-switch 批（2026-10-30）：文件浏览器设备切换钮 ===
  'explorer.deviceSelectAria': '切换浏览设备',
  'daemons.delete': '删除',
  // === 工作区选择卡 + 应用内目录浏览器（workspace-picker 批次，2026-09-05） ===
  'workspacePicker.pickTitle': '选择工作区',
  'workspacePicker.pickHint': '点击打开应用内目录浏览器（可逐级浏览、新建文件夹）',
  'workspacePicker.picking': '正在打开应用内目录浏览器…',
  'workspacePicker.pickedEcho': '已选择：{path}',
  'workspacePicker.browseTitle': '选择工作区',
  'workspacePicker.home': '主目录',
  'workspacePicker.drives': '此电脑',
  'workspacePicker.newFolder': '新建文件夹',
  'workspacePicker.folderPlaceholder': '文件夹名称',
  'workspacePicker.create': '创建',
  'workspacePicker.selectHere': '选中此目录',
  'workspacePicker.cancel': '取消',
  'workspacePicker.loading': '加载中…',
  'workspacePicker.empty': '空目录',
  'workspacePicker.readFail': '无法读取目录',
  'workspacePicker.mkdirFail': '新建文件夹失败',
  // pickeruni batch: the retired project-directory picker's copy keys relocated
  // into workspacePicker.* (values verbatim unchanged)
  'workspacePicker.projectTitle': '选择项目目录',
  'workspacePicker.clear': '清除',
  'workspacePicker.gotoPlaceholder': '输入路径直达，如 ~/Downloads',
  'workspacePicker.go': '跳转',
  'workspacePicker.searchPlaceholder': '在此目录中搜索（服务端过滤）',
  'workspacePicker.noMatch': '无匹配「{query}」的子目录',
  'workspacePicker.truncated': '还有 {count} 项未显示（共 {total} 项）',
  'workspacePicker.hint.truncated': '可输入路径直达下方目录，或用搜索过滤',
  'workspacePicker.hint.empty': '可输入路径直达该目录，或回到上级',
  'workspacePicker.hint.noMatch': '清空搜索框可恢复全部；也可输入路径直达',
  'workspacePicker.error.invalid': '路径无效',
  // === ui-device-faces 批（2026-10-10）：选择器 device 模式（远端腿，只读） ===
  'workspacePicker.deviceTitle': '在 {device} 上选择目录',
  'workspacePicker.deviceNote': '远端目录只读 — 目录须已存在（缺件即报，不新建）。',
  // 设备共享白名单拒绝 = 预期可读态（2026-10-30 三修①「从家目录开始」）：给
  // 「未共享 + 出路」的本地化说明，替代对端原始英文报错。
  'workspacePicker.deviceShareDenied': '该设备未共享此目录——远端浏览只覆盖它已登记的项目工作区、captures 与 uploads。若需浏览家目录等其它位置，在那台设备的配置中加入 deviceShare.extraPaths 后重试。',
  // === picker-device-switch 批（2026-10-30）：选择器内设备切换行 ===
  // thisDevice = 花名册 self 名不可得时的回落显示（绝不直出「local」）；离线 tag /
  // 菜单脚注复用 project.deviceOfflineTag / project.deviceMenuFoot（先复用后新建）。
  'workspacePicker.thisDevice': '本机',
  'workspacePicker.deviceSelectAria': '选择浏览设备',

  // === 设备会话切服务端数据源，MVP-2（2026-09-15）：设备回执 ===
  // 🔴 `messages.deviceRetention`（P10 留存明示句）已删 —— 作者 2026-09-15 令 ⑤b
  // 「不要显示…这样的信息」⇒ 渲染点 / 双语键 / CSS 规则同批删除（禁死键）。
  'messages.deviceDescSaveFailed': '设备描述未保存。',
  'messages.deviceSent': '已送达',
  'messages.deviceRead': '已读',
  // === 好友 / 群回执槽位（R5 两格 · 源契约 `friend-group-receipt-source` v1.2）===
  // 🔴 本批**唯一新增文案**（2 枚，见报告「文案申报」）：契约 §1.1 逐字给出的气泡文案
  // `已读 {readCount}/{memberCount}`（群聊）+ 同一派生式 `deliveredCount` 的送达计数。
  // 直聊 / 设备面**零新增**（复用上方 `deviceSent` / `deviceRead` 两枚既有键）。
  'messages.receiptSentCount': '已送达 {sent}/{total}',
  'messages.deliverySending': '发送中',
  'messages.deliverySent': '已发送',
  'messages.deliveryDelivered': '已送达',
  'messages.deliveryFailed': '发送失败',
  'messages.retryFailedBatch': '有 {n} 条消息发送失败',
  'messages.retryAll': '重试',
  'messages.deviceServerUnavailable': '服务端历史暂不可用 —— 已切换为本机历史。',
  'messages.deviceSendFailed': '消息未发出。内容未丢失，请重试。',
  'messages.deviceSendUnavailable': '本机设备身份不可用，暂不能发送。',

  // === 设备会话统一批 MVP-1（2026-09-15）：面板标题 / 设备段 / 设备会话行 ===
  // 键族归属：`panel.contacts` = 面板标题（值改「联系人和设备」，卡 §6.1）；
  // `contacts.*` = 设备段文案；`messages.*` = 会话列表设备行 chip。
  'contacts.sectionDevices': '设备',
  'contacts.sectionFriends': '好友',
  'contacts.devicesEmpty': '暂无其他设备',
  'messages.deviceTag': '设备',
  'contacts.createBot': '新建 Bot',
  'contacts.botEmpty': '暂无 Bot',
  'contacts.botSearchEmpty': '未找到匹配的 Bot',
  'contacts.botProfileCard': '资料卡',
  'contacts.botRemove': '移除',
  'contacts.botDeleteSwipe': '删除',
  'contacts.botDeleteTitle': '删除 Bot',
  'contacts.botDeleteConfirm': '确定删除 Bot「{name}」？删除后将无法恢复。',
  'contacts.botRowSub': 'Bot · {n} 个插件',
  'contacts.botRowSubOne': 'Bot · {n} 个插件',

  // === ctxthresh 批（Nebula 窗口上下文压缩阈值）：`ctxthresh.title`（环的
  // aria-label）已随 2026-10-23 上下文用量显示整链退役删除 —— 作者令逐字
  // 「把桌面端的上下文用量显示也去掉」。防复活钉：tests/remove-context-usage.spec.mjs。 ===

  // === Bundled-content localization (contenti18n batch, 2026-09-15) ===
  // Range = the default install set only (seed/manifest.json items: 3 plugins +
  // 4 agents = 7 entries). Keys are `content.<kind>.<id>.<field>`;
  // the resolver + fallback chain (locale → en → server value) lives in
  // js/contentI18n.js. zh values are the server values VERBATIM (no semantic
  // rewrite); en values are translations. Keep en/zh key sets symmetric —
  // scripts/verify-i18n-sweep.cjs asserts Object.keys(zh).length === Object.keys(en).length.
  'content.plugin.visual-report.name': 'visual-report',
  'content.plugin.visual-report.desc': '可视化汇报与人读化报告包——节点获得用专业工具（matplotlib/graphviz/plotly）出图、把人读化报告写成给人读的一屏结论、落盘交付并给绝对路径的能力（展示与打开归Bot，不调用 Pop）。适用于画图表、画架构图、画流程图、数据可视化、出图配图、做可视化汇报、写给人看的汇报、交付文档、验收报告、调研报告、复盘报告、写给项目负责人的总结、报告太长要压缩、过程件与交付件分开等任务。内含 skill：visual-report（图表/架构图/流程图生成规范：配色、排版、标注、布局审美、单文档 ≤3 图预算；人读交付体例：四段骨架、体量预算；md 规则：图片嵌入、可跳转目录、LaTeX 公式）。不适用于插件封装（另配 nebflow-plugin-creator）；HTML 卡片样式另配 design-cards。组件面：无 mcp.json、无工具扩展。',
  'content.project.general.name': 'general',
  'content.project.general.desc': 'General-purpose project for executing general tasks: any domain, one-off or recurring; Bot 派发，节点执行。',

  // === Bundled-content localization — legacy bundled SKILL descriptions
  // (skillsi18n batch, 2026-09-15; pure data, zero code change) ===
  // Key form = `content.skill.<plugin>/<skill>.desc`, i.e. the skill id as
  // PluginRegistry emits it (`s"$pname/${sd.last}"`), resolved at the render
  // point js/plugins.js:248.
  'content.skill.nebflow-plugin-creator/description-quality.desc': '{brand} 插件 manifest 描述规范的操作手册——description 五段式唯一描述源口径、触发词核心词表圈定法（全命中判定）、M1-M15 判定口径与四例好坏对照；适用于撰写或体检 plugin.json description 时逐条对照执行。',
  'content.skill.nebflow-plugin-creator/plugin-packaging.desc': '把能力需求封装为合规 {brand} 插件包的执行手册——三输入形态判定（既有 skill 迁移 / MCP server 配置 / 口头能力描述）→生成→机械自检→交付全流程，含六分叉处置与「落盘即生效」的交付口径；适用于节点被分配「封装插件 / 做插件」类任务时按本手册执行。',
  'content.skill.visual-report/visual-report.desc': '可视化汇报工具。用专业工具（matplotlib/graphviz/plotly 等）生成 SVG 图表，落盘后在交付文本里给绝对路径（展示权归Bot，节点不调用 Pop）。当需要制作图表、架构图、流程图、数据可视化、可视化报告时使用。',

  // === Social interface cards (socpanel batch, 2026-09-19) — pure append ===
  // Definition/data lives in js/socialChannels.js (one array drives order,
  // count and ids); this block must stay key-for-key equal to en.js
  // (tests/sidebar-restructure.spec.mjs + tests/settings-cleanup.spec.mjs).
  // 🔴 Phase 1 opens no real channel: every card's terminal state is
  //    「已配置 · 未接入」. The status closed set has no reachable "live" state.
  'social.title': '社交接口',
  'social.btn.title': '手机访问 — 社交接口配置',
  'social.remote.title': '手机远程访问',
  // The remote-access face is held: O1–O5 (switch semantics / QR code / address
  // export / mobile range / clipboard fallback) are author decisions.
  // 🔴 Keep this text free of the fake-connection vocabulary (W6).
  'social.remote.suspended': '手机远程访问暂未开放。',
  'social.remote.safetyKey': '安全边界：远程访问链接等同于访问凭据，请勿转发给他人。',
  'social.remote.safetyPlain': '明文 HTTP：局域网内不加密，仅限可信网络。',
  'social.action.save': '验证并保存',
  'social.action.saving': '保存中…',
  'social.action.saved': '已保存',
  'social.action.saveFailed': '保存失败（{code}）',
  'social.action.notReady': '通道状态尚未载入——正在重连，请稍后重试',
  'social.action.recheck': '重新检查',
  'social.requiredMissing': '请先补全：{fields}',
  'social.action.close': '关闭',
  // social-fix-confirm（作者指令 2026-10-09，§16 收录）：解绑二次确认——渠道名
  // 由 {name} 动态代入，确认钮文案复用各渠道既有 archive.action（「解除绑定」）。
  'social.archive.confirmTitle': '解除绑定',
  'social.archive.confirmMsg': '解除后需要重新扫码接入，确定解除「{name}」的绑定？',
  'social.secret.placeholder': '粘贴凭据（填入后不回显）',
  'social.secret.stored': '已写入 · 不回显',
  'social.secret.empty': '未写入',
  // social-fix (author ruling 2026-09-28): the mechanical probe line is
  // retired from the UI — the same probe face renders as two plain-language
  // states now (internal triples unchanged: data source untouched, render
  // layer only).
  'social.credential.missing': '凭据缺失：已配置的密钥文件不存在或不可读，请重新扫码绑定。',
  'social.hint.missingRef': '引用文件不存在：{path}',
  'social.hint.modeBad': '权限不正确（应为 rw-------）：{path}',
  'social.hint.pattern': '字段格式不符：{field}',
  // 'social.hint.health' retired 2026-10-29（作者令：过程性自愈状态零用户面）—
  // seal: UserFaceProcessStateSealSpec.
  'social.status.notConfigured': '未配置',
  'social.status.configuredNotLinked': '已配置 · 未接入',
  'social.status.configInvalid': '配置有误',
  'social.status.connected': '已接入',
  'social.status.failed': '失败',
  'social.wechat.name': '微信',
  'social.wechat.desc': '微信服务号 / 订阅号的接口凭据。一期只做配置落盘，不建立任何对外通道。',
  'social.wechat.field.appId': '应用 ID',
  'social.wechat.field.appSecret': '应用密钥',
  'social.wechat.field.token': '消息校验 Token',
  'social.wechat.field.aesKey': '消息加解密密钥',
  // wechat-ilink（chain-wechat-impl，作者 2026-09-30 裁定 ② 选 (B)）：另立的
  // iLink 渠道 id，与上方公众号卡并存。weixin-scanbind（作者 2026-10-03）：
  // 卡片解封并加入扫码家族，下面补齐扫码/解绑两组文案（与 feishu 同形，
  // §16 收录）。
  'social.weixinIlink.name': '微信（iLink）',
  'social.weixinIlink.desc': '微信 iLink 机器人：扫码写入凭据，消息进绑定会话。',
  'social.weixinIlink.field.botToken': 'Bot Token',
  'social.weixinIlink.field.ilinkBotId': '机器人 ID',
  'social.weixinIlink.field.ilinkUserId': '登录用户 ID',
  'social.weixinIlink.field.baseurl': 'API 基址',
  'social.weixinIlink.field.sidecarUrl': 'Side-car 地址（选填）',
  'social.weixinIlink.field.allowedIlinkUserIds': '发送者名单（可选）',
  'social.weixinIlink.scan.starting': '正在获取二维码…',
  'social.weixinIlink.scan.waiting': '请用微信扫一扫，并在手机上确认',
  'social.weixinIlink.scan.confirmed': '手机已确认，正在写入凭据…',
  'social.weixinIlink.scan.done': '机器人已登录，凭据已写入',
  'social.weixinIlink.scan.failed': '扫码绑定失败：{reason}',
  'social.weixinIlink.scan.notConfigured': '微信 iLink 配置尚未完成。',
  'social.weixinIlink.scan.userCode': '确认码：{code}',
  'social.weixinIlink.scan.qrFallback': '若二维码未显示，请在手机上打开此链接：',
  'social.weixinIlink.archive.action': '解除绑定',
  'social.weixinIlink.archive.doing': '解除绑定中…',
  'social.weixinIlink.archive.done': '已解除绑定 — 凭据保留',
  'social.weixinIlink.archive.hint': '解除绑定：停用通道，卡面恢复未创建态。凭据保留，不做任何删除。',
  'social.feishu.name': '飞书',
  // social-fix (2026-09-28): the manual-fill instruction is gone with the form.
  'social.feishu.desc': '飞书企业自建应用机器人：填 App ID 与 Secret，验证保存接入。',
  'social.feishu.field.appId': '应用 ID',
  'social.feishu.field.appSecret': '应用密钥',
  'social.feishu.field.verificationToken': '事件订阅 Token',
  'social.feishu.field.encryptKey': '加密密钥（选填）',
  'social.feishu.field.allowedOpenIds': '成员白名单（选填）',
  'social.feishu.field.region': '区域',
  'social.feishu.region.feishu': '飞书（中国）',
  'social.feishu.region.lark': 'Lark（国际）',
  // feiscanbind (2026-09-27): scan-to-create copy (§16-collected).
  // social-fix (2026-09-28): the QR block lives INSIDE the card — no
  // sub-dialog title, no scan action button, no manual fallback.
  'social.feishu.scan.starting': '正在获取二维码…',
  'social.feishu.scan.waiting': '请用飞书 App 扫码，并在手机上确认',
  'social.feishu.scan.confirmed': '手机已确认，正在创建应用…',
  'social.feishu.scan.done': '应用已创建并连接',
  'social.feishu.scan.failed': '扫码绑定失败：{reason}',
  'social.weixinIlink.sidecarGuide': '微信 sidecar 未就绪：它是运行在本机、负责获取登录二维码的协议客户端。请确认本机已安装 Node.js 22.13.0+；在 Stand 安装目录运行 node tools/weixin-sidecar/shim.mjs（默认监听 127.0.0.1:8787），然后点击“重新检查”重试。',
  'social.weixinIlink.sidecarNotInstalled': '当前环境未检测到 Node.js，无法自动启动微信 sidecar。请安装 Node.js 22.13.0+ 后，在 Stand 安装目录运行 node tools/weixin-sidecar/shim.mjs，再点击“重新检查”。',
  'social.weixinIlink.sidecarStopped': '微信 sidecar 已安装但尚未启动。请在 Stand 安装目录运行 node tools/weixin-sidecar/shim.mjs（默认监听 127.0.0.1:8787），然后点击“重新检查”。',
  'social.weixinIlink.sidecarUnreachable': '检测到微信 sidecar 进程，但 127.0.0.1:8787 暂不可达。请检查进程状态和端口监听后点击“重新检查”。',
  'social.feishu.scan.userCode': '确认码：{code}',
  'social.feishu.scan.qrFallback': '若二维码未显示，请在手机上打开此链接：',
  'social.feishu.archive.action': '解除绑定',
  'social.feishu.archive.doing': '解除绑定中…',
  'social.feishu.archive.done': '已解除绑定 — 凭据保留',
  'social.feishu.archive.hint': '解除绑定：停用桥接，卡面恢复未创建态。凭据保留，不做任何删除。',
  'social.feishu.defaultSession.saved': '默认会话已保存',
  'social.feishu.defaultSession.saveFailed': '保存失败（{code}）',
  'social.telegram.name': 'Telegram',
  'social.telegram.desc': 'Telegram 机器人接口凭据。一期只做配置落盘，不建立任何对外通道。',
  'social.telegram.field.botToken': 'Bot Token',
  'social.telegram.field.chatId': '目标会话 ID',
  'social.telegram.field.apiBase': 'API 基址',
  // secrets-frontend（2026-09-27）：独立密钥弹窗（文案已收 §16 出件）。
  // 行内化（2026-10-09 07:42 拍板）：编辑器弹窗与 FAB 退役，一切操作在列表
  // 行内完成——值字段常显占位点（••••••），眼睛点击才经鉴权读取单条回显，
  // 回遮即清空回占位；列表与其他任何文案都不含值（secrets-readback 批
  // 2026-10-09 纪律不变）。
  'secrets.title': '密钥',
  // 密钥缺失横幅（台账 #5492，secretsBanner.js）：文案零值（只有个数与引用名）。
  'secrets.missingBanner': '本机缺 {count} 个模型密钥，模型暂时不可用',
  'secrets.missingBannerOne': '本机缺 1 个模型密钥，模型暂时不可用',
  'secrets.repairNow': '立即补配',
  'secrets.viewDetail': '查看详情',
  'secrets.repairRunning': '正在补配…',
  'secrets.repairOk': '补配成功，密钥已补回',
  'secrets.repairPartial': '补配完成，仍缺 {count} 个（云端没有对应条目）',
  'secrets.repairFailed': '补配失败：{reason}',
  'secrets.repairNeedLogin': '尚未登录账号，无法云同步补配；登录后可重试',
  'secrets.missingDetailTitle': '缺失的密钥引用',
  'secrets.missingDetailHint': '已登录设备间可通过云同步补回；也可在设置中重新填写对应密钥。',
  'secrets.close': '关闭',
  'secrets.tailAdd': '＋ 新建密钥',
  'secrets.name': '名称',
  'secrets.nameHint': '小写「服务-用途」，例如 aliyun-oss',
  'secrets.value': '值',
  'secrets.dotsPlaceholder': '••••••',
  'secrets.showValue': '显示值',
  'secrets.hideValue': '隐藏值',
  'secrets.rowHint': '点击展开，原位编辑',
  'secrets.overwriteHint': '直接输入即覆盖当前值：Enter 或「保存」提交；点行外保存并收起；Esc 放弃并收起。',
  'secrets.valuePlaceholder': '粘贴值。保存后可在本面板查看与修改。',
  'secrets.delete': '删除',
  'secrets.save': '保存',
  'secrets.saved': '已保存 ✓',
  // 「权限过宽/仅所有者可读写」两态徽标键已随徽标概念退役（层级收进批，
  // 作者令 2026-11-01：红标整概念退役，en/zh 同批同删，键集两边一致）。
  'secrets.referencedBy': '被引用：{refs}',
  // 可查询批（作者令 2026-11-18 21:31）：说明 + 关键词标签 + 查询面文案。
  'secrets.searchPlaceholder': '搜索名称、说明、标签或消费方…',
  'secrets.description': '说明',
  'secrets.descriptionPlaceholder': '这个凭据是干什么用的？（可查询，值无关）',
  'secrets.tags': '标签',
  'secrets.tagsPlaceholder': '输入标签后回车或逗号添加，例如 cloud, deploy',
  'secrets.removeTag': '删除标签 {tag}',
  'secrets.path': '存放路径',
  'secrets.count': '共 {n} 个密钥',
  'secrets.countFiltered': '筛出 {n} / {total} 个密钥',
  'secrets.clearFilters': '清除筛选 ✕',
  'secrets.noMatch': '没有匹配的密钥。换个关键词或点「清除筛选」看全部。',
  'secrets.deleteTitle': '删除密钥',
  'secrets.deleteConfirm': '删除后不可恢复，确定删除「{name}」？',
  'secrets.deleteConfirmRefs': '「{name}」正被引用：{refs}。删除会导致它们失联，删除后不可恢复。',
  'secrets.empty': '还没有密钥。新建一个后，服务与助手都可按路径引用——值可随时在本面板查看与修改。',
  'secrets.invalidName': '只能用小写字母、数字和「.」「-」「_」，字母或数字开头，最长 64 字符。',
  'secrets.reservedName': '「social-」「daemon-」开头之名由各自面板管理。',
  'secrets.error.notFound': '该密钥已不存在——可能已在别处被删除。',
  'secrets.error.conflict': '密钥已存在，或仍被引用。请先解除引用再删除。',
  'secrets.error.emptyValue': '请先输入值。',
  'secrets.error.io': '密钥请求失败（{code}）。请检查网关连接后重试。',
  // === Phase 3b session rail: paste-ticket entry (ws.js stage B) ===
  'ws.ticketEntry.notify': '需要登录——点击登录按钮，通过 {lowerBrand} 账号继续',
  // 回合活动流条（activity.title/activity.count，对话层活性批 2026-10-22）已整链
  // 退役 —— 2026-10-23 作者令逐字「这个活动面板我不是让删掉吗，就是对话框上面
  // 这个」。防复活钉：tests/turn-activity-stream.spec.mjs。
  // === mobile-mockup-375 v3 实施批（20261020_214500 样张落地）===
  // profile 面板（扩展③：会话头头像入口 + 头像/名称便捷设置）
  'profile.title': '智能体',
  'profile.openAria': '智能体资料',
  'profile.upload': '上传头像',
  'profile.nameLabel': '名称',
  'profile.namePlaceholder': '输入名称，回车保存',
  'profile.note': '头像本地优先保存（按智能体各自记忆），保存后同步到本引擎的所有登录设备；名称回车即存（跨设备生效）。',
  // 任务浮层（v3⑤：二级液态任务面板）
  'taskpanel.title': '任务',
  // ── 待办列表面（ReminderIsland 复刻批 2026-11-02；词条 = ReminderIsland L10n 逐对迁）──
  // 两段化（待办结构化批 2026-11-05）：detail 折叠钮与编辑面字段名的可读标签。
  // 新建抽屉（todo-fullbleed 批 2026-11-05：手机页面态新建入口改底部抽屉）
  // -- Mobile todo pages, Apple Reminders information architecture (entries
  // shared by the three pages) --
  // 快速决策视角（todo-quick-decision 批 2026-11-18）：入口钮名 + 卡位读数 +
  // 回答未接线的事实行（与列表页既有「决策 · 回答未接线」同一事实，措辞收敛为
  // 一处键；禁教学句，只写事实）。
  // 待办收件箱 UI 批（作者令 2026-11-21 ⑤）：右上角过滤钮 + 面板两行标题 + 两张
  // 空态事实行（牌堆为空 / 过滤后为空 —— 只在事实不同的时候分开说）。
  // 顶部悬浮「⋯」两级菜单（todo-mobile-topmenu 批 2026-11-06）
  // 互动框（impl-row-reply 批 2026-11-06）
  // ── 感知域（mail-perception-impl 批）──
  'perception.title': '感知',
  'perception.close': '关闭',
  'perception.footerPrivacy': '本地处理 · 邮件全文不出本机',
  'perception.mailEntry': '邮件',
  'perception.notConfigured': '尚未连接邮箱',
  'perception.setupTitle': '连接一个邮箱',
  'perception.setupDesc': '两步即成：填邮箱地址和授权码。新邮件自动推送——垃圾先滤掉，验证码到点即填。',
  'perception.connect': '连接',
  'perception.authFailTitle': '登录失败',
  'perception.authFailDesc': '授权码不正确或已过期，请重新输入。',
  'perception.reconnect': '重新连接',
  'perception.removeMailbox': '移除邮箱',
  'perception.backoffTitle': '网络不稳定',
  'perception.backoffDesc': '正在自动恢复，新邮件先存本机，恢复后即刻补上。',
  'perception.pausedBanner': '已暂停，邮件不会收取',
  'perception.quietLine': '新邮件自动交给代理处理，广告与垃圾已被过滤。',
  'perception.configBtn': '邮箱设置',
  'perception.toggleTitle': '暂停 / 恢复',
  'perception.cfgTitle': '连接邮箱',
  'perception.cfgSub': '只需邮箱地址与授权码，其余自动完成。',
  'perception.cfgAddress': '邮箱地址',
  'perception.cfgAuthCode': '授权码',
  'perception.cfgAuthCodeHint': '在邮箱设置里生成的专用密码，非登录密码',
  'perception.cfgAutoNote': '服务器与端口将按邮箱自动配置',
  'perception.cfgAutoResolved': '已识别 {addr}：将连接 {resolved}',
  'perception.cfgAutoUnknown': '未能自动识别该邮箱域 · 请展开「高级设置」手填收发服务器与端口',
  'perception.relayTimeout': '云端通道未在时限内收到本机应答（Host did not answer in time）· 连接可能已在后台完成，请展开感知面板查看状态；反复出现请检查本机网络与隧道',
  'perception.netFail': '网络请求失败 · 请确认本机控制台可达后重试 (network unreachable)',
  'perception.cfgAdvanced': '高级设置',
  'perception.cfgImapHost': '收信服务器 (IMAP)',
  'perception.cfgSmtpHost': '发信服务器 (SMTP)',
  'perception.cfgPort': '端口',
  'perception.cfgDisplayName': '发件人名称',
  'perception.cfgDisplayNamePh': '可选，显示在发出的邮件上',
  'perception.cfgTrusted': '信任的发件人',
  'perception.cfgTrustedPh': '可选，逗号分隔，命中才投递',
  'perception.cfgTrustedHint': '留空表示所有新邮件都进入感知',
  'perception.cancel': '取消',
  'perception.cfgNeedBoth': '请填写邮箱地址与授权码',
  'perception.cfgTesting': '正在连接…',
  'perception.cfgConnected': '已连接',
  'perception.cfgConnectedInbox': '已连接：收件箱 {n} 封',
  'perception.cfgConnectedStats': '已连接：收件箱 {n} 封、{u} 封未读',
  'perception.cfgFailed': '连接失败，请检查地址与授权码',
  'perception.sessionExpired': '登录状态已过期，正在重新进入控制台…',
  'perception.to': '收件人',
  'perception.cc': '抄送',
  'perception.bcc': '密送',
  'perception.subject': '主题',
  'perception.subjectPh': '主题',
  'perception.bodyPh': '正文…',
  'perception.send': '发送',
  'perception.sendAsIs': '照此发送',
  'perception.openCanvas': '在看板中编辑',
  'perception.abandon': '放弃',
  'perception.showDetails': '查看正文与详情',
  'perception.hideDetails': '收起详情',
  'perception.staleNote': '邮件已有更新，请回到看板确认后再发送。',
  'perception.sendFailed': '发送失败',
  'perception.draftGone': '草稿已不存在',
  'perception.newMail': '新邮件',
  'perception.receiptSent': '已发送',
  'perception.receiptFail': '发送失败',
  'perception.attachments': '附件',
  'perception.otpFill': '点击填入验证码',
  'perception.otpArrived': '验证码已到',
  'perception.otpSource': '新邮件',
  'perception.answerSent': '已照此发送',
  'perception.answerAbandoned': '已放弃本封草稿',
  'perception.abandoned': '已放弃，邮件不会发送',
  'perception.tbBold': '加粗',
  'perception.tbItalic': '斜体',
  'perception.tbUl': '无序列表',
  'perception.tbOl': '有序列表',
  'perception.tbQuote': '引用',
  'perception.tbLink': '链接',
  'perception.linkPrompt': '链接地址',
  'perception.removeAtt': '移除',
  'perception.attMissingNote': '有附件文件不存在，发送已停用；可在看板点 × 移除后重试。',
  'perception.removeAddr': '移除',
  'perception.toPh': '收件人地址，回车添加',
  'perception.addrPh': '输入地址，回车添加',
  'perception.ccBcc': '抄送/密送',
  // === schedule-created-card 批（2026-11-05）：消息内嵌定时任务/待办卡片 ===
  // 文案纪律（铁律 8 自解释）：只写状态事实与决策动词 —— 零能力说明、零路径
  // 指引、零行为教学。状态词一律「是什么」，不写「你可以…」。
  'schedCard.kindTask': '定时任务',
  'schedCard.kindTodo': '待办',
  'schedCard.statusActive': '进行中',
  'schedCard.statusWriting': '提交中',
  'schedCard.statusPaused': 'PAUSED',
  'schedCard.statusDone': '已完成',
  'schedCard.statusCancelled': '已取消',
  'schedCard.statusGone': '已不在列表',
  'schedCard.createdAt': '建 {at}',
  'schedCard.repeatOnce': '不重复',
  'schedCard.repeat.hourly': '每小时',
  'schedCard.repeat.daily': '每天',
  'schedCard.repeat.weekly': '每周',
  'schedCard.expand': '展开',
  'schedCard.collapse': '收起',
  'schedCard.edit': '编辑',
  'schedCard.cancel': '取消',
  'schedCard.save': '保存',
  'schedCard.saving': '保存中',
  'schedCard.discard': '放弃修改',
  'schedCard.fieldContent': '内容',
  'schedCard.fieldProject': '项目',
  'schedCard.fieldTriggerAt': '触发时间',
  'schedCard.fieldRepeat': '重复',
  'schedCard.projectPlaceholder': '项目标签（空 = 未分组）',
  'schedCard.confirmCancelAsk': '取消后不再触发。',
  'schedCard.confirmCancel': '确认取消',
  'schedCard.cancelling': '取消中',
  'schedCard.keep': '保留',
  'schedCard.noChange': '没有改动',
  'schedCard.readFailed': '引擎状态未读回',
  // 卡片点击腿（todo-card-click-left 批，2026-11-18）：整卡可点 ⇒ 补 `#` 待办引用。
  'schedCard.refHint': '点卡片补 # 待办引用',
  'schedCard.errOffline': '未连接引擎，改动未提交',
  'schedCard.errTimeout': '引擎未回执，改动未确认',
  'schedCard.errGone': '条目已不存在，改动未保存',
  'schedCard.errEngine': '引擎拒绝：{detail}',
  'schedCard.errGeneric': '写入失败，改动未保存',
  // ── profile-multidevice 批（单页资料 / 只读身份 / 设备清单含逐设备退出）──
  // 设备切换批（作者 2026-12-12 裁定①②④）：可切换行不出可见「切换」二字、也不出
  // `›` 箭头（可直接点击的行高亮承担可点性），离线/未知对端整行不渲染 ⇒ 只读清单整族
  // 退役。随之零引用的死键一并清除：`deviceSwitch`（可见动词）、`deviceSection` /
  // `deviceSignOut*`（入口迁移与 C7 只读化后的残留）、`deviceUnavailable` /
  // `deviceOffline`（离线行不再渲染）、`deviceLastSeen` / `deviceSeen*`（只读清单的
  // 「最近活动」列随清单退役）。
  'profile.deviceConsole': '切换设备控制台',
  'profile.deviceCurrent': '本机',
  'profile.deviceSwitchTo': '切换到 {name}',
  'settings.profileAccountSection': '账号信息',
  'settings.profileMemorySection': '个人资料与记忆',
  'profile.deviceOnline': '在线',
  'profile.deviceOffline': '离线',
  'profile.deviceStatusUnknown': '状态未知',
  // 段 1 ④：设备清单按 kind 分组（engine = 既有「切换设备控制台」段；
  // 桌面/手机客户端 = 只展示行，不出现在可切换目标里）。
  'profile.deviceDesktopGroup': '桌面客户端',
  'profile.deviceMobileGroup': '手机端',
  'profile.deviceNone': '账号服务暂未返回设备清单。',
  // profile-complete 批（作者令 2026-11-18「信息很多都没获取全…不许留未知而不解释」）：
  // 绑定读数的缺口说明，逐字段出句（zh/en 同键对称）。
  'profile.githubUnavailable': '账号服务未返回 GitHub 绑定用户名（该读数来自登录时下发的 GitHub 账号）。',
  // `profile.signedIn` 随资料卡名块退役，身份读数只留读数行。

  // external-open 批（2026-11-19，作者令「支持外部文件拉取进 canvas 打开」）：
  // 外部文件 / URL 对话框的文案 + 服务端各拒因的**用户可读**说法（拒因词表
  // 与 ExternalOpenRoutes / ExternalOpenPolicy 的 reason 逐键对应）。
  'externalOpen.title': '打开外部文件',
  'externalOpen.hint': '粘贴可读文件的绝对路径或 http(s) 链接；远程内容先落盘再打开。',
  'externalOpen.placeholder': '/Users/…/报告.pdf 或 https://example.com/pic.png',
  'externalOpen.open': '打开',
  'externalOpen.cancel': '取消',
  'externalOpen.paste': '粘贴',
  'externalOpen.busy': '正在打开…',
  'externalOpen.empty': '请先粘贴一个绝对路径或链接。',
  'externalOpen.clipboardEmpty': '剪贴板里没有文本。',
  'externalOpen.clipboardBlocked': '浏览器不允许直接读剪贴板；请在输入框里按 ⌘V / Ctrl+V 粘贴。',
  'externalOpen.failed': '没能打开：{msg}',
  'externalOpen.err.credentialPath': '这是凭据位置或凭据形态的文件（~/.ssh、~/.aws、secrets 子树、auth.json、*.pem 等）——本入口一律拒绝。',
  'externalOpen.err.credentialHardlink': '这个文件与凭据文件是同一个 inode（硬链接），本入口拒绝。',
  'externalOpen.err.privateAddress': '这个链接指向本机 / 私网 / 链路本地 / 元数据地址，出于安全考虑拒绝拉取。',
  'externalOpen.err.scheme': '只允许 http 与 https 链接。',
  'externalOpen.err.host': '这个链接没有可用的主机名。',
  'externalOpen.err.malformed': '这不是一个合法的链接。',
  'externalOpen.err.unresolved': '这个域名解析不出任何地址。',
  'externalOpen.err.redirects': '跳转次数超过上限（跳去私网的跳转同样会被拒绝）。',
  'externalOpen.err.tooLarge': '文件超过本入口的大小上限。',
  'externalOpen.err.timeout': '拉取超时（连接或总时限）。',
  'externalOpen.err.fetchFailed': '拉取失败（对端返回错误或连接中断）。',
  'externalOpen.err.notFound': '这个路径下没有可读的普通文件。',
  'externalOpen.err.notAbsolute': '请给出绝对路径（以 / 开头，或 ~/ 开头）。',
  // 客户端版本握手批（2026-12-05）：服务端判定本端版本低于最低可接受版本时的
  // 一次性提示条正文（非阻断、可关；判定与档位见 js/clientVersionGate.js）。
  'clientVersion.upgradeNotice': '客户端 {client} 低于引擎 {min}，建议升级。',
  // 段 1 ①：超窗只读降级（置顶升级入口 + 一句说明；用户口吻，不出现开发者术语）。
  'clientReadOnly.message': '当前版本较旧，已暂时切换为只读：可以继续查看内容，发送消息和执行操作已停用。升级到新版本后即可恢复。',
  'clientReadOnly.upgrade': '升级',
  // open-with-fix 批（作者 2026-12-14）：「用其他编辑器打开」下拉的三态文案。
  // 点击即有反馈（探测中占位）+ 探测失败/无结果显式说明，禁静默。
  'project.openAppsLoading': '正在探测本机应用…',
  'project.openAppsFailed': '本机应用探测失败（{reason}），请重开本菜单重试',
  'project.openAppsNoEditor': '未检测到本机已安装的编辑器',
  'project.openAppsNoFileManager': '未找到本机文件管理器',
  // 后台处置批 B4（2026-12-15）：重启瞬时在跑的后台任务被截断后的终态展示行
  // （interrupted-by-restart = 本地截断 / 远端不可达；broken = 远端对端已结束）。
  'bg.interruptedByRestart': '已因重启中断',
  'bg.broken': '对端已结束',
  // recording-panel-mobile batch 2c (2026-12-15): phone layer list/detail copy.
  'recording.mobile.searchBtn': '搜索录音',
  'recording.mobile.importBtn': '导入录音',
  'recording.mobile.listFindPlaceholder': '搜索录音',
  'recording.mobile.findBtn': '搜索文稿',
  'recording.mobile.findPlaceholder': '搜索文稿',
  'recording.mobile.today': '今天',
  'recording.mobile.earlier': '更早',
  'recording.mobile.noMatch': '没有匹配的录音',
  'recording.mobile.engineNone': '配置转写引擎',
  'recording.mobile.engineManage': '管理转写引擎…',
  'recording.mobile.engineSheetTitle': '转写引擎',
  'recording.mobile.speakerTitle': '说话人',
  'recording.mobile.vpToggle': '登记声纹，以后自动认出',
  'recording.mobile.vpRegisterNote': '用这段录音里 ta 说过的 {time} 来认人。登记后在所有录音里生效。',
  // 录音面板：项目术语选择 + 应用内直录（作者令 2026-12-16）。
  'recording.project.label': '项目',
  'recording.project.none': '不关联项目',
  'recording.project.aria': '关联项目（导入时带上这个项目的术语表）',
  'recording.record.startBtn': '开始录音',
  'recording.record.stopBtn': '停止录音',
  'recording.record.cancelBtn': '取消录音',
  'recording.record.recording': '正在录音 {time}',
  'recording.record.defaultTitle': '录音 {stamp}',
  'recording.record.uploading': '正在保存录音…',
  'recording.record.micDenied': '麦克风权限被拒绝：请在浏览器设置里允许使用麦克风。',
  'recording.record.micUnavailable': '没有可用的麦克风。',
  'recording.record.unsupported': '当前浏览器不支持应用内录音，请改用导入音频。',
  'recording.record.unsupportedLegacyShell': '手机 App 版本过旧，暂不支持应用内录音——请升级 Stand App 后再试。',
  'recording.record.failed': '录音没有成功，请重试。',
  'recording.record.recordingTitle': '正在录音',
  'recording.record.pausedTitle': '已暂停',
  'recording.record.pauseBtn': '暂停',
  'recording.record.resumeBtn': '继续',
  'recording.record.saving': '保存中…',
  'recording.record.saved': '已保存 {time}',
  'recording.record.savedAt': '已保存 {size} · {when}',
  'recording.record.saveRetrying': '网络不稳，正在重试保存…',
  'recording.record.saveFailed': '保存失败，请检查网络或存储空间。',
  'recording.record.noUnsentChunk': '没有录到声音，已丢弃。',
  'recording.record.finalizeFailed': '提交转写失败，草稿已保留，可稍后重试。',
  'recording.record.recoverTitle': '发现未完成的录音',
  'recording.record.recoverTranscribe': '转写这段',
  'recording.record.recoverDiscard': '丢弃',
  'recording.record.level': '麦克风音量',
  'recording.record.limitSoon': '接近录音时长上限，即将自动停止。',
  'recording.mobile.playAria': '播放',
  'recording.mobile.pauseAria': '暂停',
  'recording.mobile.seekAria': '跳到这一句',
  'recording.mobile.voiceprintsBtn': '说话人与声纹',
  // recording-panel desktop audit batch 2c (2026-12-15): sidebar engine pill/search/import + doc tools/speaker card + forward prompt/terms.
  'recording.list.searchPlaceholder': '搜索录音',
  'recording.list.engineNone': '配置转写引擎',
  'recording.list.engineManage': '管理转写引擎…',
  'recording.doc.termsBtn': '术语表',
  'recording.doc.termsTitle': '项目术语表',
  'recording.doc.termsEmpty': '这个项目还没有术语。',
  'recording.doc.speakerTitle': '说话人',
  'forwardPicker.promptAttachHint': '随文稿附一段整理要求（议题 / 结论 / 待办），发送前可改或去掉。',
  'forwardPicker.promptDropBtn': '去掉整理要求',
  'forwardPicker.promptAddBtn': '附上整理要求',
  'forwardPicker.termsAttached': '随附项目术语表 {n} 条',
  'forwardPicker.termsHeading': '项目术语表',
  'forwardPicker.sourceSpeakers': '{n} 人',
  // 写信面补齐批（2026-12-14 #4873）：画布新增附件 + 快照卡密送行 + 发送前地址闸。
  // 只在本块出现 perception.* 新键；既有键不改（多批共触文件，尾部集中追加）。
  'perception.addAtt': '添加附件',
  'perception.attUploading': '正在加入附件：{name}…',
  'perception.attUploadFailed': '{name} 没能加进附件（{reason}），请重试。',
  'perception.attUploadUnknown': '未知原因',
  'perception.attMissingPaths': '这些附件找不到：{list} · 请移除后再发送。',
  'perception.addrInvalid': '这些地址格式不对：{list} · 请改正后再发送。',
  'perception.addrEmpty': '请先填写收件人地址。',
  'perception.addrBlank': '（空地址）',
  // 面板设计标准整改批一（2026-12-15）：交付配置面板项目切换控件（>5 项时由分段条
  // 切到标准单级选择器 createStandSelect）的 aria-label / 搜索占位 / 空结果三句。
  'deliveryConfig.switchProject': '切换项目',
  'deliveryConfig.searchProject': '搜索项目…',
  'deliveryConfig.noProjectMatch': '没有匹配的项目',
  'deliveryConfig.selectBranch': '选择分支',
  'deliveryConfig.searchBranch': '搜索分支…',
  'deliveryConfig.noBranchMatch': '没有匹配的分支',
  'deliveryConfig.customValue': '自定义…',
  'deliveryConfig.currentValueNotListed': '当前值，不在本地分支里',
  'deliveryConfig.currentBranchTag': '当前分支',
  'deliveryConfig.customBranchPlaceholder': '输入分支名',
  'deliveryConfig.gateCandidates': '候选',
  'deliveryConfig.gateCandidatesAria': '选择门禁候选',
  'deliveryConfig.searchCandidates': '搜索候选…',
  'deliveryConfig.noGateCandidates': '没有匹配的候选',
  'deliveryConfig.selectProtected': '选择保护目标',
  'deliveryConfig.customProtectedPlaceholder': '精确分支名或以 * 结尾的前缀，如 hotfix-*',
  'deliveryConfig.protectedFormatHint': '只支持精确分支名或以 * 结尾的前缀',
  'deliveryConfig.protectedEmptyNote': '未保护任何目标：所有目标都按模式自动合入',
  'deliveryConfig.addProtected': '添加',
  'deliveryConfig.clearSelection': '清空',
  // bot / temp 现场可视批（2026-12-15 · D2）：会话头部「现场」入口（BU / CU 只读）与
  // liveSessions 行的临时会话展示名。
  'liveSessions.tempSessionName': '临时会话',
  'liveSessions.entryTitle': '本会话现场（BU / CU 只读）',
  'liveSessions.entryEmpty': '今天没有正在运行的可看现场。',
  // #5102 顶部胶囊分端 + 「查看」按需出现（设计稿 §2.2 / §3 / §7）
  'liveSessions.viewLabel': '查看现场（{count} 个活跃目标）',
  'liveSessions.sheetTitle': '本会话现场（{count}）',
  'liveSessions.openingWatch': '正在打开现场…',
  'liveSessions.watchFailed': '无法打开现场',
  'liveSessions.inactive': '已失活',
  'liveSessions.lastFrameArchive': '已失活 · 末帧存档（非直播）',
  'liveSessions.readonlyTag': '只读',
  'cuWatch.tabTitle': 'CU 窗口只读观察',
};

