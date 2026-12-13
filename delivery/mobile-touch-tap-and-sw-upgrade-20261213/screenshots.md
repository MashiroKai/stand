# 交付截图（手机「无法点击」两项补充根因 · 2026-12-13）

viewport:

- 手机 390×844 @2x，`hasTouch: true`、`isMobile: true`，`body.mobile-layer` 在场；
- 拍摄对象是「消息」页会话列表（`#mobile-dock` 切到 messages 后的 `.mobile-page[data-page="messages"]`），
  不改动任何 UI 样式 —— 本批改的是**手势判据**，画面差异只体现在「点了之后去哪」；
- 每张图左下角自带读数徽标：树路径 + 手势 + 结论（让截图自证，而不是靠正文描述）。

scenario:

同一场景、同一视口、同一夹具、同一手势，只换被服务的代码树：

1. **轻点（本批主取证）**：对 `Alice` 行做一次**真 CDP 触摸轻点**，含 8px 横向漂移
   （> 改前 6px 横滑死区、< 本批 10px 系统死区）。
   - 改前（基线 `e7b3557b4`）：判轴锁成横滑 ⇒ 行跟手位移 ⇒ 收尾 250ms 内吞掉这次点击
     ⇒ **仍停在消息列表**（`before.png`，手机上的「点了没反应、再点一次就好」）。
   - 改后（本批树）：判轴不落锁（10px 死区）+ 收尾只按「行是否真的位移露出操作面」决定
     是否吞点击 ⇒ **正常进入会话**（`after.png`）。
2. **真横滑功能保留（反证）**：对同一行做 `dx=-120` 的真触摸横滑 —— 两侧都必须展开
   操作面（`before-swipe.png` / `after-swipe.png`），证明放宽死区没有缩水横滑能力。

fixture or command:

```bash
# 改后（本批树）
node tests/capture-mobile-touch-tap.mjs --root . \
  --out .stand/tmp/task-4717-63dffeaa/evidence/mobile-touch-tap --label after

# 改前（基线 e7b3557b4 的干净树：同一采集脚本、同一场景，仅换 --root）
node tests/capture-mobile-touch-tap.mjs --root ../_task4717-base \
  --out .stand/tmp/task-4717-63dffeaa/evidence/mobile-touch-tap --label before

# 判据与升级腿的自动化断言
npx playwright test tests/mobile-conv-row-tap-vs-swipe.spec.mjs
npx playwright test tests/sw-build-fingerprint-upgrade.spec.mjs
npx playwright test tests/hot-stamp-reload.spec.mjs
node --test scripts/tests/sw-index-update.test.mjs scripts/tests/mobile-touch-axis-lock.test.mjs
```

## before.png（改前 = 基线 `e7b3557b4`）

8px 横向漂移的触屏轻点被吞：行跟手位移过、收尾点击被 `suppressClickUntil` 拦下，
页面**仍停在消息列表**。

![before](before.png)

## after.png（本批树）

同一手势 ⇒ 判轴不落锁、行不位移、收尾点击照常生效，**进入 Alice 会话**。

![after](after.png)

## 横滑能力反证（两侧都展开操作面）

改前（`before-swipe.png`）与改后（`after-swipe.png`）同一条 `dx=-120` 真横滑都展开
「标为已读 / 不显示 / 删除」操作面，且收尾那次合成点击都被抑制（操作面不被自己的点击收起）。

![before-swipe](before-swipe.png)

![after-swipe](after-swipe.png)

## 实测读数（同场景，采集脚本 stdout 原样）

| 读数 | 改前（`e7b3557b4`） | 改后（本批树） |
|---|---|---|
| 8px 漂移轻点 ⇒ 进入会话 | **false**（点击被吞） | **true** |
| `dx=-120` 真横滑 ⇒ 操作面展开 | true | true |
| 轴锁死区 `HORIZONTAL_LOCK_PX` | 6 | **10** |
| 6/7/8/9px 漂移判轴 | `x`（误锁横滑） | `null`（不落锁） |
| 收尾吞点击门槛 | 横滑即吞（无条件） | **行实际位移 ≥16px 才吞** |

## 截图没表达、但验收要的读数（自动化断言）

- 受控触屏 6/7/8/9px 四档 + 真 CDP 轻点 + 真横滑与收尾抑制：
  `tests/mobile-conv-row-tap-vs-swipe.spec.mjs`；
- 轴锁死区 / 鼠标旁路口径：`scripts/tests/mobile-touch-axis-lock.test.mjs`；
- 后台 Delegate 在跑 + 当前会话空闲 ⇒ 构建指纹变了就自动升级刷新；当前会话流式时安全延迟：
  `tests/sw-build-fingerprint-upgrade.spec.mjs`、`scripts/tests/sw-index-update.test.mjs`、
  `tests/hot-stamp-reload.spec.mjs`（⑤ 后台并发不阻塞）。
