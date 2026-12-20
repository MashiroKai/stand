# Screenshots — change-queue-closeout-20261218（superseded 面板文案「已替代」→「已取代」）

## Viewport

- Desktop `960 × 360`，dpr 1，浅色背景。

## Scenario

- 变更队列候选条 `superseded` 状态短标签：`before.png` 为基线 `feat/base`（`56766501a`）渲染的「已替代」；`after.png` 为本分支 `src/main/resources/web/js/gitEvidenceView.js` 渲染的「已取代」。两图同一夹具、同一视口、同一状态文本，仅标签文案不同。

## Fixture or command

```bash
# 生成前后对照图（临时夹具，证据不入库）
node .stand/tmp/change-queue-closeout-20261218/evidence/shoot-label.mjs
```

![before](before.png)
![after](after.png)
