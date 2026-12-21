---
type: spec
status: active
---

# Bot 头像 = 动态头像（必须带静态形象）标准

> 生效批次：`feat/dynamic-avatar-unify-20261219`（作者令 2026-12-19 15:05：「宠物头像我觉得可以改名叫动态头像，然后所有展示面统一。资料卡 转发按钮。同时优化插件，必须要有一个静态形象 方便转发和footer等静态的时候使用。」）
> 唯一解析器：`src/main/resources/web/js/botAvatar.js` → `resolveBotAvatar(bot, opts)`
> 资产层：`src/main/resources/web/js/petAssets.js`（声明 / 动态精灵表 / 静态形象地址）
> 身份标识渲染器：`src/main/resources/web/js/botAvatarMark.js`
> 自动化门禁：`node scripts/check-bot-avatar-source.mjs`（静态）＋ `npm run check:bot-avatar`（含真 Chromium 解析器闸 `tests/bot-avatar-resolve.spec.mjs`）

## 1. 核心铁律

1. **Bot 头像 = 动态头像（必须带静态形象）**：
   - 旧称「宠物头像 / 宠物形象」统一改称「动态头像」。一个 Bot 的动态头像由插件
     `pet-creator` 产出：动态精灵表 `sheet.png`（九态逐帧）+ **静态形象 `static.png`**（idle 首帧）。
   - 静态形象必须**可缓存、可按 URL 取、与动态形象同版本**：
     `GET /api/bots/<id>/pet/static.png?v=<updatedAt>`；Bot 更新（`updatedAt` bump）后地址随版本换新，旧缓存自然失效。
2. **唯一来源（所有展示面必须经 `resolveBotAvatar`）**：
   - `resolveBotAvatar(bot, { mode: 'auto' | 'static' | 'animated', size, getStateKey?, surface?, alt? })`
     同步返回可直接塞进 DOM 的节点（首帧 = 上传头像或身份标识），解析到动态/静态形象后**就地替换**。
   - **严禁**在展示面自行读 `bot.avatarUrl` 拼 `<img>`、自行画像素 SVG、直调 `petSheetUrl` / `petStaticUrl`
     或手拼 `/pet/*.png` 字面量（`scripts/check-bot-avatar-source.mjs` 静态阻断）。
   - 行内 Bot 身份胶囊（回执卡 / 代发 footer / 项目徽标 / 后台智能体行等）继续走
     `components/botIdentityPill.js`（内部调用 `resolveBotAvatar`，静态模式）。
3. **优先级（沿用产品现有行为：动态头像优先于上传图）**：
   1. 有动态头像（`bot.pet` 合法 + 资源可取）→ 场景允许动画取动态精灵表，静态场景取静态形象；
      旧 Bot 没有 `static.png` 时静态场景回落精灵表 `idle` 首帧（同一 `?v=` 版本、不播）。
   2. 没有动态头像 → 上传头像 `bot.avatarUrl`（`/api/bots/...` 补 `?v=<updatedAt>` + 设备路由）。
   3. 都没有 → **Bot 身份标识像素 SVG**（`renderBotAvatarSvg(bot.avatar)`）；**不回落首字母**。
   - **资料卡同律（2026-12-21 作者报障裁定）**：优先级对 Bot 资料卡**一视同仁**——有形象 ⇒
     形象赢，绝不允许某个面为保住 `<img>` 契约而回退上传图（曾因此出现「资料页显示上传
     图、列表/群聊显示动态头像」的不统一；`keepImgFallback` 已删，资料卡环的 img 圆角
     契约改走解析器 `onSettled` 落定回调 + `markPetProfileRing` 在最终节点上补齐）。
4. **版本与缓存**：`updatedAt` 是唯一版本键。声明缓存按版本自愈（#5424：`null` 答案同样带版本，
   Bot 写回形象后版本变 ⇒ 强制重取）；资源 URL 一律带 `?v=<updatedAt>`。

## 2. 展示面清单与适用模式（动态 / 静态）

> **尺寸档位（2026-12-21 报障统一批）**：会话内 Bot 头像尺寸唯一落点 = CSS 令牌
> `--bot-avatar-msg: 28px`（消息行槽）/ `--bot-avatar-pill: 16px`（行内统一档，
> bot/friend/group/device 四类同档，混排行内禁按 kind 分叉），design-system.css 定义；
> JS 镜像 = `js/botAvatar.js` `AVATAR_SIZE_MESSAGE_ROW` / `AVATAR_SIZE_INLINE`，改档两边一起改。
> 列表行 40（`--conv-row-avatar-size`）、资料卡 72、转发/联系人等槽位档沿用既有令牌/常量；
> **SVG 腿（身份标识）不吃 JS inline 尺寸**（chat.css `.bot-mention-avatar-*` 钳宽生效），
> CSS 档必须与 JS 档同值，否则同一面里按形象有无分裂出两种大小。

| # | 展示面 | 落点（file:line 以本批为准） | 模式 | 无形象时 |
|---|---|---|---|---|
| 1 | 会话窗头（桌面 + 手机同节点 `#bot-header-avatar`） | `js/botMode.js` `syncMainSessionChrome` | `auto`（size 38/46 → 动态；reduce-motion → 静态） | 上传图 → 身份标识 |
| 2 | 会话列表 Bot 行（主列表 / 归档 / 删除共用 `sessionRow`） | `js/messages.js` `sessionRow` | `auto`（size 40 → 动态） | 上传图 → 身份标识 |
| 3 | 群聊入站 Bot 消息行 / 群窗 senderBot 作者槽 | `js/messages.js` `buildInboundMessageAvatar` / `groupBotAuthorSpec` | `auto`（size 28 → 动态） | 上传图 → 身份标识 |
| 4 | Bot 资料卡（桌面弹窗与手机资料页同一函数） | `js/botMode.js` `openBotProfileModal` | `static`（size 72；#5465 H1 头像环契约：静态形态 + 落地柔影环，`onSettled` 落定后补环样式） | 上传图 → 身份标识 |
| 5 | 联系人面 Bot 列表行 | `js/contacts.js` `botContactRow` | `auto`（size 36 → 动态） | 上传图 → 身份标识 |
| 6 | Bot 身份胶囊（项目面板 / 后台智能体行 / 文档词条卡 / `#` 补全 / 群 Bot 名册 / 引导卡 / 回执卡 / 转交选择 / 代发 footer） | `js/components/botIdentityPill.js` → `resolveBotAvatar` | `static` | 上传图 → 身份标识 |
| 7 | @ 提及芯片（正文 / 补全下拉 / 输入框 @ 芯片） | `js/utils.js`、`js/botComplete.js`、`js/composerBotChips.js` | `static`（size 16，行内统一档；bot/friend/group/device 四类同档） | 上传图 → 身份标识 |
| 8 | 转发入口 / 转发下拉目标选择 / 转发确认卡头像 | `js/forwardPicker.js` `renderTargetAvatar` / `avatarColForItem` | `static` | 上传图 → 身份标识 |
| 9 | 转交回执卡（Bot 档）与转交目标选择卡 | `js/handoffCards.js`（经 `createBotIdentityPill`） | `static` | 上传图 → 身份标识 |
| 10 | 代发消息 footer（`Agent 代发` 胶囊） | `js/messages.js` → `createBotIdentityPill` | `static`（size 16，行内统一档；2026-12-21 报障统一批，原 14） | 上传图 → 身份标识 |
| 11 | 用量面板「按 Bot 拆分」 | `js/usageDashboard.js` `botAvatarNode` | `static` | 上传图 → 身份标识 |
| 12 | 新建 Bot 卡 / 像素编辑器预览 | `js/botMode.js` 新建卡与预览 | `static`（草稿 dataURL 走上传图分支） | 身份标识 |

**不构成 Bot 头像面的位置**（盘点结论，见交付报告）：
- Dock/侧栏活动栏 = 账号头像（非 Bot）；顶部 Bot 胶囊 = 纯图标无头像；
- 引用卡（`msgQuote.js`）/ 通知横幅（`notificationBanner.js`）= 无头像（纯文字 / 字母徽标）；
- 渠道腿（微信 / 飞书 outbound）= 当前载荷不带头像（仅 `senderBot id+name`）；若后续带图，
  静态场景按本规范取 `static.png?v=<updatedAt>`（或上传头像 / 身份标识）。

## 3. 自动化检查边界

- `scripts/check-bot-avatar-source.mjs`（静态）：
  - 禁止旧入口 `renderBotAvatarNode` / `attachPetAvatar` / `js/petAvatar.js` 残留；
  - 展示面不得自建 `.bot-avatar-img` / `.bot-avatar-pet`、自调 `petSheetUrl`/`petStaticUrl`、自画 `renderBotAvatarSvg`；
  - 关键展示面必须 import `botAvatar.js` 并调用 `resolveBotAvatar`；
  - Bot 头像不得回落首字母（禁止 `bot-mention-avatar-fallback` / `botInitialBlock`）；
  - 引擎白名单/路由与插件（`pet_sheet.py` 产出 `static.png`、`pet_apply.py` 上传并回读）必须含静态形象契约。
- `tests/bot-avatar-resolve.spec.mjs`（真 Chromium）：静态形象地址可取（`static.png?v=`）、旧 Bot 回落
  idle 首帧、版本变缓存失效（声明重取 + 新 `?v=` 静态地址 + 探测不复用）、优先级（动态 > 上传图 > 身份标识）、
  以及 #5424 缓存自愈回归与负控。
