# 模型下拉「未配置模型」误报根除 — 实拍对照（batch: model-dropdown-empty-20261212 · #4701）

## Viewport

- `before.png` / `after.png`：桌面 **1440×900**、`deviceScaleFactor 1`、亮色
  （`prefers-color-scheme: light`），全视口截图；取景 = 主输入条模型胶囊下拉展开态
  （左侧活动条 + 会话消息流 + 右侧插件面板 + 底部输入条与胶囊菜单）。
- 同批其余实拍留在 worktree 临时取证目录（`.stand/tmp/task-4701-80e4cf61/evidence/shots/`、
  `shots-baseline/`，未入库）：`B1-no-session-page.png`（无 activeSessionId）、
  `C1-loading-*.png`（loading 态）、`C2-no-model-*.png`（真零 provider）。

## Scenario

1. 用 `tests/_chat-face-harness.mjs` 起真浏览器面 + WebSocket 帧桩；
   `configData` 内含两家 provider（`irical`、`zhipu`，`llm.fallback.preferred = irical/gemini-4-neon`），
   `getModelOptions` 回帧的 `models` 为**空数组**（= #4694 坐实的现场形态：引擎清单缺失/竞态丢失）；
2. 点 `#composer-model-chip`（胶囊文案 `gemini-4-neon`）展开 `#composer-model-menu`；
3. 截图。

- **before（改前树 6331262a6）**：胶囊显示 `gemini-4-neon`，下拉却只画出
  「跟随类别（默认）gemini-4-neon」+ 灰行「未配置模型」——两个数据源不一致的空态谎言。
- **after（本批修复）**：同一份配置与同一帧读取下，下拉正常列出 `irical` / `zhipu` 两家 provider 行，
  进二级还能列出 `gemini-4-neon` / `gemini-4-pro`；不再出现「未配置模型」。
- 零 provider 且**尚未**收到回帧 ⇒ 空行是 loading（`...`），收到空回帧后才转「未配置模型」；
  无 `activeSessionId`、以及回帧 `sessionId` 与当前会话不匹配时，全局清单照常接收（见 evidence 读数）。

![before](before.png)

![after](after.png)

## Fixture or command

```sh
# 场景复现（改前/改后同一脚本同一桩）
node tests/input-model-menu-config-fallback.spec.mjs \
  --out  .stand/tmp/task-4701-80e4cf61/evidence/input-model-menu-config-fallback.json \
  --shots .stand/tmp/task-4701-80e4cf61/evidence/shots
```

- 改后：`10/10 PASS`（`evidence/input-model-menu-config-fallback.json`）。
- 改前（把 `src/main/resources/web/js/composerCapsules.js` 换回 `6331262a6` 版本再跑同一脚本）：
  `0/10 PASS`（`evidence/prefix-baseline.json`）——即本 spec 真能咬住缺陷，不是恒绿。
