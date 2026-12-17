# Screenshots — P0 流式渲染块级冻结（#5183）

## Viewport

- 桌面端 `1200 × 900`（`before.png` / `after.png`，Chromium headless，Playwright，`locale=zh-CN`，暗色）。

## Scenario

- 同一条 120-block 混合长回复（段落 / 松散列表 / 表格 / 围栏代码 / 公式 / uicard / mermaid / 引用式链接定义），
  通过真实 `appendAiText` 流式入口分 140 帧累积到气泡，再以 `finishAi` 定稿。
- `before.png`（基线 `817f94e57` 的 `src/main/resources/web`）：每帧整段重渲（旧保守切分遇引用定义直接
  放弃切分）；终态 DOM 与 `after` 相同（定稿帧本来就是一次全量渲染）。
- `after.png`（本分支）：块级冻结后每帧只重解析尾部 2 个顶层块，定稿帧一次全量渲染校正；终态像素与
  before 一致（过程变了、结果没变）。
- 帧耗时实测（同一夹具、同一浏览器、3 轮取末轮）：均值 `2.89 ms → 0.74 ms`，p95 `4.60 ms → 1.10 ms`，
  140 帧渲染总耗时 `404.4 ms → 104.1 ms`（−74%）；尾 1/4 帧均值 `4.18 ms → 0.82 ms`（−80%，基线随长度
  增长、新实现近似常数）。

## Fixture or command

```bash
# 基线 web 树导出（只读，不 checkout 主检出）
git archive 817f94e57 src/main/resources/web | tar -x -C <tmp>/baseline-web --strip-components=4

# 同一基准脚本分别跑基线 web 与新分支 web，并出前后截图
node tests/_stream-block-freeze-bench.mjs --web-root <tmp>/baseline-web --iterations 3 \
  --screenshot delivery/stream-block-freeze-20261217/before.png
node tests/_stream-block-freeze-bench.mjs --iterations 3 \
  --screenshot delivery/stream-block-freeze-20261217/after.png

# 功能/等价/计数/失效 判据（8 例）
node_modules/.bin/playwright test tests/stream-block-freeze.spec.mjs --workers=1
# 块切分纯函数单测（16 例）
node --test tests/stream-blocks.test.mjs
```

![before：基线流式渲染终态](before.png)

![after：块级冻结后终态（像素一致）](after.png)
