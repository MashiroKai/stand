---
type: design-spec
status: active
---

# 会话窗统一标准（Session Window Parity）

非 Bot 会话窗（好友 / 群聊 / 设备）= **Bot 会话窗组件 + 实体参数**。以 Bot 会话窗为唯一基准，不为一类窗保留第二套消息行、气泡、资料面板或头像实现。

相关：[[profile-card-standard]]（资料面板卡壳与登记表）、[[bot-identity-pill-spec]]（Bot 身份件）。

## 1. 实体类型参数（四类实体同一条管线）

| 实体 | 头像来源（唯一路径） | 头像回落 | 资料面板入口 |
|---|---|---|---|
| `bot` | `components/botIdentityPill.js` → `botMode.renderBotAvatarNode`（实时 Bot store） | 未设头像 ⇒ Bot 身份标识像素头像（**不回落首字母**） | `openBotProfileModal`（Bot 资料面板） |
| `friend` | `avatarRender.createAvatarElement`（档案 `avatarUrl`，本地字节层优先） | 无头像 ⇒ 首字母 / 默认字形 | `profileFace.openFriendProfile` |
| `group` | `friendGroups.groupAvatarGrid`（成员九宫格，最多 9 格 +N） | 无成员名册 ⇒ 群名首字母 | `profileFace.openGroupProfile` |
| `device` | 自定义头像（`avatarUrl`）→ `createAvatarElement`；否则 `messages/elements.deviceAvatarEl`（平台类型图标，单源 `platformDisplay`） | 未知平台 ⇒ generic 显示器字形（**不回落首字母**） | `profileFace.openDeviceProfile` |

- 四类实体头像统一经 `js/components/entityAvatar.js`（`renderEntityAvatar` / `renderEntityAvatarNode` / `lookupEntity` / `hydrateEntityAvatar`）取用；尺寸与圆角统一由槽位 `.entity-avatar` 承载，亮暗色走设计令牌。
- 历史数据（回执卡 / 台账 / 旧消息）缺头像字段时，按 `targetId` 现查补显（好友名单 / 群成员名册 / NebLink device state / Bot store 实时解析），查不到才保留首帧回落。

## 2. 会话窗组件复用（禁第二套实现）

1. **消息行与气泡**：三类窗统一走 `js/chat/messageRow.js`（`variant: 'friend'`）+ `js/chatItem.js`；Bot 窗走同一 `messageRow`（`variant: 'bot'`）。单说话人窗（好友 1:1 / 设备 1:1 / Bot 窗）无助作者槽，群窗才挂入站作者槽。
2. **页眉**：桌面端统一挂载 `#header .header-center`；头像 + 名称（群窗名块为群设置/群资料热区）点击行为与 Bot 窗一致 —— 点消息头像/页眉头像/名称 ⇒ 打开同款资料面板。
3. **资料面板**：好友 / 群聊 / 设备统一用 `js/profileFace.js` 的同一外壳（`.bot-modal.bot-profile-modal.profile-card-ap-shell.pf-modal` + `components/profileCardKit.js` 分组卡/设置行/导航行/子内页），只换实体内容（见 `profile-card-standard.md` 登记表 `friend-profile` / `group-profile` / `device-profile`）。
4. **输入区**：三面共用 `chatUi.composer({ variant: 'compact' })` 工厂 + `messages/fmComposer.js`；主窗走 `variant: 'main'` 同一工厂。
5. **空态 / 加载态 / 发送态**：统一 `messages.js::renderFlowStatus` / `applyPhase` / `applyReceipt` 呈现单点。
6. **footer 代发身份**：代发消息（好友 / 群 / 设备）在 footer 显示**实际代发 Bot** 的真实头像 + 名字（`createBotIdentityPill` compact，与 Bot 实体头像同一管线）；仅当消息无 `senderBot` 记录（旧数据 / 人发）才回落通用「Agent 代发」文字徽章。历史消息按消息上记录的 `senderBot` 经 Bot store 实时解析补显。

## 3. 回执卡（已发送 / 已转交）目标头像与跳转

- 四类目标回执卡（bot / friend / group / device）头像统一 36px、同圆角、亮暗一致，走 §1 同一实体头像管线（设备未设头像用平台类型图标，不回落首字母；群用成员九宫格）。
- 四类目标卡均给同款跳转键：bot ⇒ 前往会话；好友 ⇒ 打开对话；群 ⇒ 打开群聊；设备 ⇒ 打开设备会话。
- 回执缺目标头像字段（历史落盘卡）时按 `targetId` 现查补显。
- 重复卡判据：同一目标的多张回执卡按各自 `messageId`/工具结果条目独立存在；发送端真实多次发送各落一张属正常，不视为重复渲染缺陷。

## 4. 未并入项（在飞批避让）

多选转发 / 转发入口 / 右键菜单中的转发与多选路径归 `feat/forward-mode-rework-20261219`；Bot 资料面板三页签形态归 `feat/bot-profile-ui-20261219`。本规范落地不修改这两处代码路径，后续批按同一实体参数收敛。
