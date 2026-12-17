# Screenshots — 乒乓压缩卡片静默 + 压缩循环死锁修复（#5110）

## Viewport

- 桌面端 `1200 × 900`（`before.png` / `after.png`，Chromium headless，Playwright）。

## Scenario

- 同一套 Web 应用真实启动（静态资源 + `routeWebSocket` 桩，不连真实后端），会话「压缩卡乒乓 #5110」。
- 服务端推进一帧：
  `{ type: "compactComplete", sessionId, before: 282, after: 21, emergency: true, mode: "pingpong" }`
  （即作者 11:37 截图中乒乓模式硬守卫压缩帧）。
- `before.png`（基线 `6d44f1dce` 的 `src/main/resources/web`）：该帧渲染出
  「✓ 上下文已压缩：282 → 21 条消息」卡片 —— 乒乓无感压缩漏出卡片（页面内 `.compact-card` 计数 = 1）。
- `after.png`（本分支）：同一帧 `mode: "pingpong"` 被识别为静默压缩，**不渲染任何卡片**
  （页面内 `.compact-card` 计数 = 0，聊天区无压缩提示）。
- 历史重放腿（`persistence.js`）同样按 `params.mode !== 'pingpong'` 抑制，普通 emergency 帧/条目
  仍正常渲染 1 张卡（由 `tests/compact-card-pingpong-suppress.spec.mjs` 的 L2/R1 守卫）。

## Fixture or command

```bash
# 前端契约（live 静默 / 普通 emergency 守卫 / replay 静默 / 静态闸门）
node tests/compact-card-pingpong-suppress.spec.mjs
# → ALL PASS

# 截图：以基线 web 资源与本分支 web 资源分别跑同一桩帧
git archive 6d44f1dce src/main/resources/web | tar -x -C <tmp>/base-web --strip-components=3
node .stand/tmp/5110-pingpong-compact/evidence/capture-5110.mjs <tmp>/base-web/web delivery/compact-card-pingpong-20261217/before.png
node .stand/tmp/5110-pingpong-compact/evidence/capture-5110.mjs src/main/resources/web delivery/compact-card-pingpong-20261217/after.png
```

![before：基线渲染出 282 → 21 压缩卡](before.png)

![after：修复后 pingpong 压缩帧静默，无卡片](after.png)
