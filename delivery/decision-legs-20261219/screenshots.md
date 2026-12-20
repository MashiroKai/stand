# Screenshots — 判定腿失败卡（F 项：模型失败出卡交人工）

## Viewport

- 桌面端 `1100 × 700`（亮色主题），Chromium headless，Playwright（`scripts/lib/visual-harness.mjs`）。
- 卡面由本仓真实 `src/main/resources/web/css/{base,stand-tokens,design-system,chat,llmFailureCard}.css`
  与 `js/llmFailureCard.js` 渲染；页面内 `#chat` 宽 640px，模拟会话流内单卡。

## Scenario

同一份自包含 `llmFailure` 判定腿帧（`layer=decision`、`decisionLeg=kill_gate`、
`decisionLegLabel=卡死判定`、`modelRef=UTSC/glm-5.3-flash`、`reasonKind=model_failure`、
`reasonLabel=模型调用失败`、`elapsedMs=5120`、`occurrences=3`、`summary=模型回文不可用：空回文…`），
分别在**修前基线（`49792a288` 的 `llmFailureCard.js`）**与**本分支**渲染：

| 面 | 修前（before） | 修后（after） |
| --- | --- | --- |
| 聚合键 | `root\|UTSC/glm-5.3-flash`（`layer=decision` 未知 → 回落「主代理」，会与主代理失败卡撞组） | `decision\|kill_gate`（按判定腿聚合，同轮重复失败合并为一张卡） |
| 标题 | `UTSC/glm-5.3-flash 调用失败` | `卡死判定：模型调用失败`（哪条判定腿 + 哪一种原因） |
| 信息行 | 无判定腿 / 模型 / 耗时 / 合并次数 | `判定腿：卡死判定 · 模型：UTSC/glm-5.3-flash · 耗时：5120ms · 已合并 3 次` |
| 动作 | 等待 · 换模型 | 重试 · 人工处理后继续 · 换模型（模型下拉写 `small-llm` 槽） |

### 修前基线（before）

![before：判定腿失败帧按旧规则回落为「主代理」卡，无判定腿身份与重试/人工处理后继续动作](before.png)

### 本分支（after）

![after：判定腿失败卡写明卡死判定/模型/耗时/合并次数，并给出重试、人工处理后继续、换模型](after.png)

## Fixture or command

```bash
# 自包含装置：随机端口本地静态服务 + Playwright Chromium，零后端 / 零 sbt /
# 不碰宿主实例；同时断言 before/after 键、信息行、三个动作与回调接线。
node tests/decision-leg-failure-card-shots.mjs
# 输出：delivery/decision-legs-20261219/{before.png,after.png}
# 可用 OUT_DIR=<dir> 覆盖输出目录，BASE_REF=<commit> 覆盖修前基线。
```

夹具：帧内联在 `tests/decision-leg-failure-card-shots.mjs` 的 `MSG`（与后端
`LlmFailureCard.decisionFrame` 的 `model_failure` 同形）；修前模块由
`git show 49792a288:src/main/resources/web/js/llmFailureCard.js` 从基线提交取出。
