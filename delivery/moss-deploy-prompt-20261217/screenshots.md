# 本地 MOSS 部署提示词按钮（#5117）— 修前/修后实拍对照

## Viewport

- 桌面 **1440×900**，`deviceScaleFactor: 1`，无触摸；明/暗两档由 `colorScheme: light / dark` 仿真。
- 取景 = 设置面板 →「录音转写引擎」→ 展开 →「添加引擎」后的新建转写引擎编辑面（同一夹具、同一视口；唯一变量 = 被服务的前端代码树）。
- `before.png` / `after.png` = 亮色档；暗色对照见同目录 `before-dark.png` / `after-dark.png`。

## Scenario

设置 → 通用 → 录音转写引擎 → 新建转写引擎（协议默认选中「OpenAI 兼容」）：

1. **修前**：协议说明「自建服务（含 MOSS）走这一条。」下方直接是「接口地址」字段；界面没有任何本地 MOSS 部署引导入口。
2. **修后**：协议说明正下方新增一段提示「复制后交给本机 AI，在本机部署 MOSS 服务并接入 Stand。」与按钮「复制本地 MOSS 部署提示词」。
   - 按钮仅在协议为「OpenAI 兼容」（含本地 MOSS 的自建服务）时显示；切到「火山」等其它协议时隐藏。
   - 点击后把当前语言的中/英部署提示词写入剪贴板（含 OpenAI 兼容接口契约、返回体字段、健康检查 `/health`、部署自检命令与接入 Stand 的手动步骤），并弹出「已复制部署提示词」成功提示；复制失败时提示「复制失败，请手动选择文本」。
   - 文案与样式走既有 i18n 键与 UI kit 按钮（`.cfg-btn.set-btn`），排布用既有 `--ds-space-*` 令牌，无新造令牌。

亮/暗两档结构一致，配色随既有主题令牌自动适配。

## Fixture or command

夹具 = `tests/recording-panel-ui.spec.mjs`（静态树桩，零端口；真渲染 `index.html` + 设置面板 + `recordingEngineSettings.js` + `recordingEngines.css`），以及临时截图脚本 `capture-moss-settings.mjs`（同一 `scripts/lib/visual-harness.mjs`）。

```sh
# 改后（本分支；after-*.png）
RECORDING_UI_SHOTS="D:/stand/stand/.stand/tmp/moss-deploy-prompt-20261217/evidence/ui-shots-final" \
  node tests/recording-panel-ui.spec.mjs
# → recording-panel-ui: 84 PASS（含 settings/dark 与 settings/light 的 MOSS 提示块显示/协议切换隐藏/
#   剪贴板非空且含关键配置项/成功 toast/零页面异常断言）

# 改前（feat/base 8c1707e98 的 web 树；before-*.png）
NEBFLOW_WEB_ROOT="<feat/base web 拷贝>" \
  node capture-moss-settings.mjs <evidenceDir> before
# → shot dark / shot light: errors=[]
```

同批单测与静态门：

```sh
node --test tests/recording-moss-prompt.test.mjs tests/recording-panel-core.test.mjs tests/recording-api-core.test.mjs
# → 34 pass / 0 fail
node scripts/check-js-types.mjs   # PASS: no new errors above baseline (282 errors, baseline 343)
```

## 亮色对照

| 态 | 修前 | 修后 |
| --- | --- | --- |
| OpenAI 兼容协议（新建引擎） | ![修前 · 亮色](before-light.png) | ![修后 · 亮色](after-light.png) |

## 暗色对照

| 态 | 修前 | 修后 |
| --- | --- | --- |
| OpenAI 兼容协议（新建引擎） | ![修前 · 暗色](before-dark.png) | ![修后 · 暗色](after-dark.png) |

`after.png` 与 `after-light.png` 同图；`before.png` 与 `before-light.png` 同图。
