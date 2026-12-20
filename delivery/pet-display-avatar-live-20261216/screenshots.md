# 截图说明 — 宠物形象显示面收敛到头像两处 + 实时状态（#4868）

## viewport

- `before.png` / `after.png`：Chromium 无头，`1280×800`、`deviceScaleFactor=1`、zh-CN、**亮色**主题（`colorScheme:'light'`），整页截图。
- 同一场景的其余档位（桌面/手机 × 亮/暗，以及 `prefers-reduced-motion: reduce`）在批证据目录
  `D:/stand/stand/.stand/tmp/pet-display-v2-20261216/delivery/`：`desktop-dark-*.png`、
  `mobile-light-*.png`、`mobile-dark-*.png`、`desktop-light-reduced-motion.png`。

## scenario

- 场景 = 桌面主会话打开一个**配了宠物**的 Bot 会话（「奶糖」，像素种子 7 + 上传蓝本猫精灵表 6×6、128px 帧；
  `stateMap`：idle→idle / nebula-busy→walk / processing→walk / frozen→sleep / offline→sit），
  并打开左侧**消息列表**；列表里另有「普通机器人」（无 `pet` 声明）与「缺表机器人」（有 `pet` 但精灵表 404）两行作回落对照。
- **before**（B2 分支 `feat/pet-b2-avatar-20261216` @ `56baf82a2`）：语音气泡（`#mic-orb-wrap .micbubble`）
  内是宠物精灵（`.pet-sprite` ×1），同时对话头像（`#bot-header-avatar`）、消息列表行头像、联系人行头像都挂着宠物
  （`.bot-avatar-pet`：header 1 / list 1 / contacts 1）——语音气泡与头像重复。
- **after**（本分支 `feat/pet-display-avatar-live-20261216`，桌面亮色、会话处于「工作中」实时状态）：
  · 语音气泡恢复原液态光球（`.micbubble` 子节点仅 `orb-canvas` + `css-orb orb s-idle`，`.pet-sprite` 数 = 0，
    `.orb-canvas` display=block）；
  · 对话头像（桌面 38px / 手机 46px 内径）与消息列表行头像（40px）显示动态宠物：idle 时 `background-position`
    y=0（row 0），发送消息进入「工作中」时实时切到 y=-2×size（row 2 `walk`），结束回到 row 0；
  · 列表「普通机器人」「缺表机器人」两行保持原像素头像（回落，无 `.bot-avatar-pet`）；联系人行与 Bot 资料卡也回到原头像
    （全页 `.bot-avatar-pet` 仅存在于 `header` 与 `list` 两处）。
- after.png 取 `desktop-light-working.png`：此时气泡是原光球、头像宠物处于 walk 帧并带动画。

## fixture or command

- **after** 证据命令：`node D:/stand/stand/.stand/tmp/pet-display-v2-20261216/verify-pet-display.mjs`
  （隔离 home `D:/stand-tmp/pet-display-v2-20261216/home`、端口 `6196`、mock OpenAI `18996`；
  脚本启动本分支 `sbt -Dstand.webdist=1 assembly` 产物 `target/scala-3.5.2/stand-assembly-2026.12.15-beta.1.jar`
  并以 worktree 为 cwd，跑 4 场景 desktop/mobile × light/dark + reduced-motion，全部 PASS，`failed=0`）。
  脚本顶部 `PET` 即夹具 `pet` 声明（与上同），精灵表 = `~/.stand/projects/desktop-pet-cat/out_ai/spritesheet.png`
  （176165 bytes，只读蓝本）；隔离实例无 NebLink 账号，脚本用 Playwright route 把 `/api/neblink/status`
  置 `loggedIn:true`、`/api/conversations?envelope=1` 与 `/api/friends` 打空桩（列表错误态不遮本地 Bot 行）。
- **before** 证据命令：`node D:/stand/stand/.stand/tmp/pet-display-v2-20261216/before-b2-shot.mjs`
  （B2 worktree jar + B2 `build/web-dist`，隔离 home `D:/stand-tmp/pet-before-b2-20261216/home`、端口 `6197`、mock `18997`，
  同一 Bot 夹具与同一 viewport/权限桩）。
- 读数（本批 `evidence/readings.json`）：
  · desktop-light 对话头像 petRect 38×38，idle 采样 8 拍出现 4 个不同 `background-position`（row 0），
    working 采样 8 拍 4 个不同位置（y=-76px = row 2）；
  · desktop-light 消息列表行头像 40×40，idle 4 个不同位置（y=0），working 4 个不同位置（y=-80px = row 2）；
  · mobile-light/mobile-dark 头部 46×46，idle/working 均 4 个不同位置（working y=-92px），手机消息页列表行同样动态（y=-80px）；
  · reduced-motion：首帧 `0px 0px`（row 0 idx 0）且 600ms 后不变（静态首帧）；
  · 回落：plain bot 对话头像 hasPet=false（svg 可见）、bot404 列表行与对话头像 hasPet=false、联系人行与资料卡 hasPet=false；
  · 语音气泡：4 场景 + reduced-motion 均 `petSpriteCount=0`、`bubbleHasPet=false`、`canvasDisplay=block`。
- B2 `before-readings.json`：`.micbubble .pet-sprite` ×1（position `-288px 0px`，rect 96×96）、
  header/list/contacts `.bot-avatar-pet` 各 1。
