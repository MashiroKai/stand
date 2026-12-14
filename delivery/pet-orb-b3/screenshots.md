# 截图说明 — Bot 宠物形象系统 · 批 B3「语音气泡形象面」（#4868）

## viewport

- before / after 两张：Chromium 无头、`760×420`（`page.setViewportSize`）、`deviceScaleFactor=1`、
  `zh-CN`、**亮色**（`emulateMedia({colorScheme:'light'})`）、无触屏；取景 = 整屏固定裁剪
  `{x:0,y:0,width:760,height:420}`。舞台（`.pet-stage`）固定 `left:40px / top:130px`，
  所以 64px 气泡里那颗球/那只宠物的位置在两图里逐像素可比。
- 暗档复核图（`state-idle-dark.png` / `state-processing-dark.png`）与逐态图（9 张
  `state-<九态>-light.png`）不在本目录，落在批证据目录
  `.stand/tmp/task-4879-6d25d569/evidence/`（同一 spec、同一取景）。

## scenario

- 场景 = 主输入条的语音气泡（`#mic-orb-wrap` → `.micbubble` 64×64）。会话归属一个
  **配了形象**的 Bot（`bot-pet`，蓝本猫精灵表 6×6 / 128px 帧 / baseline 112）。
- **before**：同一会话切到 `bot-nopet`（该 Bot 没有 `pet` 声明）—— 气泡里是原来的液态光球，
  零新增节点（`T2` 断言：`outerHTML` 与页面基准逐字节相同，归一仅剥掉光球自己每帧写的
  `transform: scale()`）。
- **after**：`bot-pet` 会话、orb 状态 `idle` —— 光球整面让位（canvas/css 球 `display:none`、
  WebGL 渲染循环停表），64px 气泡位置上是该宠物的精灵表第 0 行（`idle` 动作）；
  宠物可向上/向左右探出 64px 框（未做圆形裁切），脚底线按 `baseline` 对齐到气泡底边略上。
- 交互层未改：命中区/焦点环/点击涟漪仍是按钮本体（宠物层 `pointer-events:none`）。

## fixture or command

- 命令（生成两张图与全部批证据）：
  `PET_B3_SHOTS=<证据目录> npx playwright test tests/pet-orb-b3.spec.mjs`
  （11 项全绿；本目录的 before/after 即该 spec 的 `before-nopet-light.png` 与
  `state-idle-light.png`）
- 夹具：`tests/pet-orb-b3-harness.html` + spec 自带静态服务器（随机端口，零后端、不碰宿主实例）——
  · 结构 = **生产同一份** `js/chatUi.js` 的 `composer()`（不手抄模板）；
  · CSS = `index.html` 的原链接顺序（服务器请求时从 index.html 抄 link 表）；
  · 真件 = `js/micOrb.js` / `js/petOrb.js` / `js/petAssets.js` / `js/state.js`；
  · 桩 = `/js/botMode.js`（只替 `getBotBySessionId` / `ensureBotsLoaded` 两个读口）、
    `/api/bots/**`（夹具 JSON + 蓝本 `spritesheet.png`）。
- 精灵表来源：`~/.stand/projects/desktop-pet-cat/out_ai/spritesheet.png`（只读蓝本；
  可用 `PET_SHEET_FIXTURE` 覆盖）。
