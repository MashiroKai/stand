# Screenshots — #5165/#5167 Delegate 实时横幅流畅化 + 弹窗顶部无截断 / 统计小胶囊迁移 / 模型名限宽

## Viewport

- Desktop 1440 × 900 与 Mobile 390 × 844，各 light / dark 两主题，dpr 1。
- `before.png` = 基线 `feat/base`（`526d26887` 导出的 web 树）；
  `after.png` = 本分支（最终树）。

## Scenario

- 夹具：打开 delegate 会话弹窗（长会话标题「条几何纯扫描 · 无截断会话标题验证 ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 超长标题」+
  超长模型名 `provider/very-long-model-name-abcdefghijklmnopqrstuvwxyz-0123456789`），注入 `agentStart` 进入运行态，
  依次喂 `delegateStatsUpdate` / `usageUpdate` / `agentToolEnd` 实时帧。
- `before.png`（基线）：顶部标题单行 `nowrap + ellipsis` 截断（scrollWidth 588 > clientWidth 438）；实时 token/diff 读数在底栏，
  把底栏状态/思考/模型胶囊挤到截断；模型名无省略号；手机端状态胶囊未挂入 heading；顶部未按头部实测高度让位。
- `after.png`（本分支）：顶部会话标题胶囊折行完整显示（2 行、无裁切），正下方新增实时统计小胶囊（`+159 -69 60.4k tok`，
  tabular-nums、翻转字）；底栏只留状态（运行中 · 4s）/思考/模型胶囊/终止钮，模型名限宽 184px 省略且 title 全文，
  权限/思考胶囊不收缩；首条消息按 `--bgagent-head-clear` 让位（不被折行标题压住）。
- 四象限与其他主题对照图见 `evidence/delegate-live-banner-ui/shots/`：
  `{before,after}-{desktop,mobile}-{light,dark}-{light,dark}-popup.png`（含 composer 视图）。

## Fixture or command

```bash
# 同一脚本、同一夹具；--web-root 切基线（导出的 feat/base web 树）与当前树
node tests/delegate-live-banner-ui.spec.mjs --web-root <base-web-export> --tag before \
  --out D:/stand/stand/.stand/tmp/wt-5165/evidence/delegate-live-banner-ui   # 基线：按预期红（取证）
node tests/delegate-live-banner-ui.spec.mjs --tag after \
  --out D:/stand/stand/.stand/tmp/wt-5165/evidence/delegate-live-banner-ui   # 本分支 92/92 PASS
```

![before](before.png)

![after](after.png)
