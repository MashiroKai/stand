# Screenshots — 删除 provider 可见反馈 / 后台取数让路（#5213，2026-12-17）

## Viewport

- 桌面端 `1280 × 800`，Chromium headless（Playwright），默认亮色主题。
- 页面 = `src/main/resources/web/index.html` + 真模块图 + 真 CSS；接口 / WS 由
  `tests/provider-delete-feedback.spec.mjs` 的 route 拦截与 routeWebSocket 桩应答
  （零后端、零真实网络）。

## Scenario

同一夹具（设置页 → 服务商面板，`llm.providers = {alpha, beta}`），在**修前基线**
（`a3a0912a6` 源码）与**本分支源码**上各跑一次 `provider-delete-feedback.spec.mjs`：

| 场景 | 界面 | 修前（before） | 修后（after） |
| --- | --- | --- | --- |
| D1 删除 provider（投影 GET 拖慢 4s + WS 回执晚到 1.2s） | 设置 → 服务商面板卡片 `#provider-list .cfg-card` | 确认后卡片不动、无进度、无提示（「点了没用」）；goneMs = -1 | 确认后卡片 2ms 内即刻消失（乐观反馈），回执到达后 ~1.25s 出「提供方已删除」toast |
| D2 WS 写回执 | `updateConfig` 帧 | 无 `requestId`，失败也不知道 | 带 `requestId`，载荷含 `alpha: null` |
| D3 引擎拒绝回执 | 同一卡片 + toast | 不回滚，还冒充「提供方已删除」 | 卡片 1–2ms 回滚恢复，显示错误 toast，不出现「已删除」 |

`before.png` = 确认删除前/删除操作面（alpha、beta 两张服务商卡都在）；
`after.png` = 本分支确认删除 alpha 后（卡片已消失 + 成功 toast）。修前同场景
截图状态与 before 相同（卡片不动、无 toast），读数见 `evidence/provider-delete-before.txt`
与 `evidence/provider-delete-after.txt`。

### 设置 → 服务商面板（1280 × 800，亮色）

![before：删除确认前服务商卡片](before.png)

![after：本分支删除确认后卡片立即消失并给出成功 toast](after.png)

## Fixture or command

```bash
# 本分支（修后）：真浏览器 + 路由拦截（投影 GET 4s、WS 回执 1.2s）+ WS 桩
node tests/provider-delete-feedback.spec.mjs
# → 7 PASS / 0 FAIL；goneMs 2ms、toastMs 1250ms、restoredMs 2ms；截图输出到 OUT 目录

# 修前基线（a3a0912a6 的 providerPanel.js / providersUi.js）同命令：
# → 2 PASS / 5 FAIL（goneMs -1、toastMs -1、requestId 为空、拒绝时出现假成功「提供方已删除」）
```

相关防回归：

```bash
node --test tests/bg-fetch-gate.test.mjs                       # 5 PASS：后台并发闸 ≤2 / 超时释放 / 用户请求不进队列
node --experimental-vm-modules tests/delegate-chain-bulk-load.test.mjs        # OK
node --experimental-vm-modules tests/delegate-chain-throttle.test.mjs         # 基线同读数
node tests/composer-model-menu-stability.spec.mjs              # 5 PASS（切模型菜单；既有 #5213 回归）
```
