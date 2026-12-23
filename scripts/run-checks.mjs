#!/usr/bin/env node
// Shared checkout-only checks. Runtime, browser and installed-plugin gates stay separate.
// 例外（2026-12-23 格式门批）：static 档垫底收编一条 sbt 格式腿（'scalafmt'）——交付方
// 自报「全绿」却从未跑过 scalafmtCheckAll（只有 CI 与合并列车查）⇒ 本地全绿必须含格式。
// sbt 缺席的环境（GitHub CI static 无 JVM）退出码 2 记 SKIP，不假红也不假绿。
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PYTHON = (() => {
  const candidates = process.platform === 'win32' ? ['python3', 'python'] : ['python3'];
  for (const bin of candidates) {
    try {
      const r = spawnSync(bin, ['--version'], { stdio: 'ignore', shell: false });
      if (!r.error && r.status === 0) return bin;
    } catch { /* try next */ }
  }
  return 'python3';
})();
const nodeCheck = (name, script, profiles = ['static', 'frontend'], options = {}) => ({
  name, argv: [process.execPath, `scripts/${script}.mjs`], profiles, timeoutMs: name === 'js-types' ? 150_000 : 120_000,
  ...options,
});

// ── Perf batch 2026-12-19: cold-start + heavy-quota diagnostics ──────────────
// check:frontend keeps its exact pass/fail criteria; we only RECORD the browser
// cold-start cost and the machine-level heavy-work quota snapshot into the log so
// a timeout under concurrent sbt/build load can be attributed instead of guessed.
// Best-effort: probe failures are logged and never fail the gate.
const heavyQuotaDir = () => process.env.HEAVY_QUOTA_DIR || resolve(ROOT, '.stand/tmp/heavy-quota');
function heavyQuotaSnapshot() {
  try {
    const raw = readFileSync(join(heavyQuotaDir(), 'state.json'), 'utf8');
    const state = JSON.parse(raw);
    const holders = Array.isArray(state.holders) ? state.holders : [];
    const pending = Array.isArray(state.pending) ? state.pending : [];
    const sbt = holders.filter(h => h.kind === 'sbt').length;
    const full = holders.find(h => h.kind === 'full');
    const pendingTxt = pending.map(r => `${r.kind}:${r.owner || '?'}`).join(',') || 'none';
    return `sbt=${sbt} full=${full ? (full.owner || 'held') : 'none'} holders=${holders.length} pending=${pendingTxt}`;
  } catch {
    return 'unavailable';
  }
}
let coldStartDiag = { launchMs: null, note: 'not-run' };
async function probeColdStart(log = console.log) {
  const t0 = performance.now();
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true, timeout: 120_000 });
    await browser.close();
    const launchMs = Math.round(performance.now() - t0);
    coldStartDiag = { launchMs, note: 'ok' };
    log(`COLD-START probe=chromium launchMs=${launchMs} heavy="${heavyQuotaSnapshot()}"`);
  } catch (error) {
    const launchMs = Math.round(performance.now() - t0);
    coldStartDiag = { launchMs, note: `failed: ${error?.message || error}` };
    log(`COLD-START probe=chromium failed launchMs=${launchMs} error="${error?.message || error}" heavy="${heavyQuotaSnapshot()}"`);
  }
}

// 设计规范正文（毛玻璃 / 输入面 / 面板 / 按钮 / 披露 / 文案 六篇 + 几何刻度账本 + 令牌
// 账本 css）单源在**本仓** `design-language/`，随提交分发；这些闸靠
// scripts/lib/design-spec-source.mjs 定位它。2026-11-21 裁定批起没有「规范面缺席」这一
// 档：正文恒在 checkout 里，闸缺席 = 判据消失 = 必须可见的红（原先的 envSkip/SKIP 口径
// 已撤销，退出码 2 一律按 FAIL 计）。

const scriptTests = readdirSync(new URL('./tests/', import.meta.url))
  .filter(name => name.endsWith('.test.mjs')).sort().map(name => `scripts/tests/${name}`);
if (!scriptTests.length) throw new Error('No script unit tests found; refusing broad test discovery');
// 本目录即收集面（平目录，不递归）：2026-11-19 普查收编批曾把三个普查红文件停在
// scripts/tests/pending/ 躲避收集；作者裁定「改写重锚后注册、不许删」后，三条
// （canvas-interactions-repair / canvas-search-batch-review / forms-repair）已重锚回本目录
// 并随本腿注册，pending/ 随之删除。
const weixinTests = readdirSync(new URL('../tools/weixin-sidecar/', import.meta.url))
  .filter(name => name.endsWith('.test.mjs')).sort().map(name => `tools/weixin-sidecar/${name}`);
if (!weixinTests.length) throw new Error('No weixin-sidecar unit tests found; refusing broad test discovery');

// Membership is declared once here, not copied into Make or CI command lists.
export const CHECKS = [
  nodeCheck('test-hermetic', 'check-test-hermetic', ['static']),
  nodeCheck('css-structure', 'check-css-structure'),
  nodeCheck('no-hover-radius-morph', 'check-no-hover-radius-morph'),
  { name: 'appearance-baseline', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/appearance-baseline/panel.mjs', 'compare', 'all'] },
  { name: 'ask-option-highlight', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/ask-option-highlight.spec.mjs'] },
  // md-render-surfaces 批（作者令 2026-12-19 14:36「用户可见范围内的文字都应该渲染md，
  // 我看现在解释弹窗还是原md」）：解释弹窗（主会话选区解释 / Canvas 划词解释共用
  // documentTermCard）标题/列表/表格/代码块/行内代码/粗体 DOM 断言 + 本批改到的每个
  // 模型/markdown 源面各一条断言（词条卡 / 词条详情 / 委托卡 / 消息引用牌 / 提问卡 /
  // 群提问卡 / 后台摘要条 / legacy ask 历史行）。真实前端模块 + 真 marked 管线。
  { name: 'md-render-surfaces', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/md-render-surfaces.spec.mjs'] },
  // #5505 补批（作者 2026-12-19 16:10「用户侧发的 Markdown 显示不清楚，特别是表格」）：
  // 用户侧气泡（Bot 会话 / 好友 / 群聊 × 本人 / 对方 / 群成员 / 引用块）× 390/1440 ×
  // 亮/暗的 Markdown 渲染断言：表格容器横向滚动 + ↔ 可滚提示 + 单元格 min-width/nowrap
  // + 表头/边框/斑马纹层级、代码块 pre 横滚不裁切 + 工具条不被挤出、列表/任务列表/引用/
  // 行内代码间距与 AI 气泡一致、用户实时发送走同一 md 管线。真实前端模块 + 真 marked。
  { name: 'md-user-markdown', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/md-user-markdown.spec.mjs'] },
  // Ask 会话横轴锁定（作者令 2026-12-12「我们的 ask 会话也要做这种横向滚动的限制…
  // 要完全锁定横向滚动」）：与主会话 main-chat-overflow-matrix 同族判据的 Ask 面腿。
  // 需真 Chromium（触屏横拖/滚轮横滑 + 真实布局读数）⇒ frontend 闸，不随 static 跑。
  { name: 'ask-dock-no-horizontal-overflow', profiles: ['frontend'], timeoutMs: 420_000,
    argv: [process.execPath, 'tests/ask-dock-no-horizontal-overflow.spec.mjs'] },
  // #4703 委托/后台智能体详情弹窗四钮回归（作者令 2026-12-12）：底栏思考/模型菜单
  // 命中（elementFromPoint 必须落在菜单上，而不是被 1000 层浮层压住）+ 选项生效 +
  // 运行中「下一轮生效」副注 + 右上 ⤢ 真实放大/还原 + 「继续展开」全文与跨次挂接
  // 索引。判据依赖真实排版读数 ⇒ frontend 闸，不随 static 跑。
  { name: 'bgagent-popup-capsule-menus', profiles: ['frontend'], timeoutMs: 480_000,
    argv: [process.execPath, 'tests/bgagent-popup-capsule-menus.spec.mjs'] },
  // #4891：主会话消息流 delegate 卡片横幅实时 token/diff/耗时；真实布局与 WS 帧
  // 行为在桌面/手机、亮暗色和失焦暂停状态都验证，纳入 frontend 全量门禁。
  { name: 'delegate-banner-live-stats', profiles: ['frontend'], timeoutMs: 240_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/delegate-banner-live-stats.spec.mjs', '--workers=1'] },
  // #5383 + #5385 前端样式回归（作者令 2026-12-18 21:50）：① uicard 单系列柱状图
  // 数值标签各落对应柱上方、互不相交、不压轴刻度（标签是定位 div，span 会被
  // mdSanitize 剥掉 left/top 叠在原点）；② delegate 状态卡 .nf-dc-* 与消息列表行
  // 长标题/预览单行 nowrap + 省略号，不折行撑高。
  { name: 'mobile-style-regressions', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/mobile-style-regressions.spec.mjs'] },
  nodeCheck('floating-clearance', 'check-floating-clearance'),
  nodeCheck('floating-discovery', 'check-floating-discovery'),
  nodeCheck('mobile-floating-inventory', 'check-mobile-floating-inventory'),
  // no-clip floating（作者令 2026-11-18 22:01）：浮层/卡四边完整可见（顶部尤其）+
  // 文本不截断 + 高度上限必配可滚轴。既有三道 floating-* 闸是「声明式」（clearance 契约 /
  // positioned selector 棘轮 / 清册声明），不查裁切组合 ⇒ 本条补位其能力缺口，非第二套体系。
  // 静态腿自带具名台账（scripts/noclip-floating-baseline.json，只许缩短、新增须作者裁定）；
  // 运行时几何腿在真全屏手机形态下测视口四边 + 自裁 + 祖先 overflow/clip-path/contain。
  nodeCheck('noclip-floating', 'check-noclip-floating'),
  { name: 'noclip-floating-geometry', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/noclip-floating-geometry.spec.mjs'] },
  // 无截断受规面点名闸（作者令 2026-11-30 23:02/23:47，标准参照 = 个人主页）：
  // noclip-floating 的台账允许历史违规登记在案（绿），作者裁定到达后需要「点名
  // 面必须干净」的硬闸——工作台项目卡（含描述）/ 项目卡名 / 收藏条目标题在 CSS
  // 里不得出现 ellipsis / line-clamp / overflow 裁断（无台账、无豁免）。
  nodeCheck('no-truncate-faces', 'check-no-truncate-faces'),
  // 手机面板顶栏单源闸（IMG_2117：收藏页自建顶栏与其它页不一致，无闸能拦）：
  // 顶栏 DOM 构造单源 js/mobile/panelHeader.js（buildPanelPageHeader 工厂），
  // 收藏页必须经工厂挂载，cfp-* 页面顶栏件在 JS/CSS 双侧退役。
  nodeCheck('panel-header-single-source', 'check-panel-header-single-source'),
  // 上两闸的运行时腿：真 Chromium iPhone 档（390×844 / 375×812）——O1 标准样例
  // （个人主页读数行）+ O2 工作台项目卡完整可见 + O3 收藏页共享顶栏与路径显示；
  // 修前必红（负控），录屏 .webm 随 evidence 归档。
  { name: 'mobile-no-truncate', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/mobile-no-truncate.spec.mjs'] },
  // 长文本面高度不变量闸（#5459 第二步 / 作者裁定 2026-12-19 05:16 单行省略契约）：
  // 长标题/长预览夹具下断言关键面高度不变量（后台任务/录音详情标题胶囊固定 48 档 +
  // nowrap+ellipsis 单行、消息列表 bot/好友会话行 44px、聊天长段落气泡不裁切）。
  { name: 'mobile-long-text-clamp', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/mobile-long-text-clamp.spec.mjs'] },
  // 截断/重叠巡检闸（作者令 2026-11-24 09:54 + 继续令「一次建全」2026-11-25）：
  // 真 Chromium 390×844 量全面板清册——发起群聊 / 后台 agent 弹窗 / 主会话消息流 /
  // 联系人 / 设置 / 待办列表 / 看板文档阅读面 / AskUser 决策卡（P1–P8），另加桌面
  // 1280×800 同面板族抽检（D1–D2）；每面配负对照（还原修前形态必须红，否则闸失明
  // ⇒ FAIL）。判据 O0–O4 与修前同尺，不因面板增多而放宽。
  { name: 'mobile-overlap-sweep', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/mobile-overlap-sweep.spec.mjs'] },
  { name: 'mobile-overlap-contract', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, '--test', 'tests/mobile-overlap-contract.test.mjs'] },
  // 手机图片「点开大图预览失败」闸（2026-11-23 · IMG_2039）：原图腿败 + 卡面缩略在场 ⇒ 仍开灯箱
  // 不 toast；原图腿通 ⇒ 灯箱图解码；负对照无缩略 ⇒ toast 必现（路径活着）。
  { name: 'mobile-image-preview-fallback', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/mobile-image-preview-fallback.spec.mjs'] },
  // 手机消息流末条被输入框遮挡闸（2026-11-23 · IMG_2036）：#input-area 整框为控件矩形；
  // O2 断言真实 reserve ≥ 输入框高度（静止 / 8 行草稿两态），负对照 = 陈旧 reserve。
  { name: 'mobile-composer-occlusion', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/mobile-composer-occlusion.spec.mjs'] },
  // 手机「回合结束自动聚焦」触屏闸（2026-12-24 · #6015/#6033/#6024 软键盘遮挡）：
  // chat.js clearBusy 的「turn 结束聚焦主输入框」加 pointer:fine 指针闸——桌面（fine）
  // 聚焦行为原样钉住（P1）；触屏不抢焦（P2，改前树必红负对照）；触屏且焦点已在
  // composer 时闸不扰动既有焦点（P3）。读数：改前树 green 期望恰 P2 一红；改后绿 3P0F。
  { name: 'clearbusy-touch-focus-gate', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/clearbusy-touch-focus-gate.spec.mjs'] },
  // 底部 chrome 足迹闸（末条被输入条/底导航遮挡批 · 作者报障 2026-12-05 17:18 手机截图）：
  // 修前两处各自成算且都只覆盖一层 —— ①主会话 reserve 只量 #input-area（dock 那层是靠
  // 输入卡"顺带"装座位算进来的耦合，座位一变 RO 收不到通知：content-box 观察盲区，
  // 改前树实测 reserve 卡在 132 不动）；②社交对话页末端净空是 CSS 魔法常量 62px，
  // 输入条长高即失效（改前树实测 reserve 134 < 需 150.4，末条净空 7.1px）。
  // 本闸按**层清册**断言（R1/R2）+ 页壳净空随输入条真实高（S1/S2）+ 两条负对照。
  // 改前树红：M3（reserve 132 < 需 210）、S2 深浅两档（134 < 150.4）。
  { name: 'mobile-bottom-chrome-reserve', profiles: ['frontend'], timeoutMs: 420_000,
    argv: [process.execPath, 'tests/mobile-bottom-chrome-reserve.spec.mjs'] },
  // 手机端「控制台入口归属」闸（作者令 2026-12-06 14:37「消息和联系人是加载不出
  // 数据 项目和后台智能体应该显示在工作台」）：顶带那一排重复入口整排撤除、工作台
  // 恢复「项目 / 后台智能体」两行。判据 = 390×844 深浅两档：①顶带旧行不再存在
  // （改前树它在场且四颗全被 #mobile-pages 压住 ⇒ elementFromPoint 取回下层列表行）；
  // ②工作台两行可见可点且点开有真实数据（项目卡数 > 0 / #bg-dropdown 行数 > 0）；
  // ③消息/联系人走底 dock 根键点开有条目；④空态不白屏；⑤桌面 1440×900 与改前树
  // 11 节点指纹逐值零差异。对照组 = tests/mobile-console-entries.desktop-baseline.json
  // （仓内登记，CI 无 before.json 时走它）。
  // 改前树（b212cce30）红读数：15 FAIL / 13 PASS；改后：28 PASS / 0 FAIL。
  { name: 'mobile-console-entries', profiles: ['frontend'], timeoutMs: 420_000,
    argv: [process.execPath, 'tests/mobile-console-entries.spec.mjs', '--tag', 'after', '--compare-tag', 'before'] },
  // 后台智能体对话弹窗「流末端让位」闸（同族第二报障 · 作者 2026-12-05 21:01「后台智能体
  // 对话窗口底部有一大段截断」实拍）：两条独立机制，一处修两处受益的是**测量源**
  // （js/mobile/bottomChrome.js），闸按面分别断言——①手机层净空必须跟悬浮终止钮的实测
  // 足迹走（改前是常量公式 84px，冻结/已停态钮没有盒子也照付 ⇒ 死白）；②长流滚到底时
  // 虚拟列表的窗口必须取「最后 N 行」（改前按估算行高映射 scrollTop，窗口落在真实末行
  // 之前，末条之下一大块估算占位永不渲染：实测 1440×900 死白 372.1px）。
  // 改前树红：P1/P2（pb 84 vs 足迹 0）、P5（死白 564）、P6（死白 372.1）；负对照 N1 恒红。
  { name: 'bgagent-popup-tail-reserve', profiles: ['frontend'], timeoutMs: 420_000,
    argv: [process.execPath, 'tests/bgagent-popup-tail-reserve.spec.mjs'] },
  // 失败卡「恢复即过期」（项 3 · 2026-11-23）：真实 WS 桩驱动 digest + delegateWoken，断言转灰/计数/负对照。
  { name: 'provider-failure-expired', profiles: ['frontend'], timeoutMs: 180_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/provider-failure-expired.spec.mjs', '--workers=1'] },
  // 后台面板「逐行删除／恢复圆钮」＋完成即消失（作者令 2026-11-26 17:09；历史折叠态
  // 已随该令整套退役，原 bg-panel-history-fold 闸由本闸取代）：R1–R7。
  { name: 'bg-panel-row-actions', profiles: ['frontend'], timeoutMs: 240_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/bg-panel-row-actions.spec.mjs', '--workers=1'] },
  // 文件浏览器批 A+B（#4662，作者拍板 2026-12-12）：树右键菜单六项基础操作 + 键位
  // 右列 + 添加文件到项目。真前端模块 + 假 WS（同 explorer-listdir-timeout 舱）：
  // 菜单分组/键位、多选菜单、F2 原地改名、剪切→movePath / 复制→copyPaths、
  // 冲突框三钮文案（取消/保留两者/替换）、>20MB 错误条、远端根只读置灰原因。
  { name: 'explorer-ab-batch', profiles: ['frontend'], timeoutMs: 300_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/explorer-ab-batch.spec.mjs', '--workers=1'] },
  // 根会话「无可见正文」回复绝不成泡（2026-12-13 作者实机打回 Bug 2：11:39~11:44 把
  // 后台过程叙述的应答「Noted (intermediate output …)」渲染成正式气泡；12:12 改发空
  // `<report></report>` 后渲染出空白小气泡 + 空白 footer）。两条发射腿都判：直播
  // （textDelta/textDone ⇒ chat.js finishAi）与历史回放（historyPage ⇒ persistence.js），
  // 判据 = 真排版读数（getBoundingClientRect / getComputedStyle）⇒ frontend 闸。
  // Card 手机横向截断（作者 2026-12-12 01:45 报障，裁定「①写卡规范 + ②平台卡壳」）：
  // 卡壳把「排不下」当「裁掉」——不滚、不缩、不提示，页面还 user-scalable=no。真壳
  // 393×852 / 1280 两档 M1–M8：原生排版够就不动、需缩才缩（0.8 下限）、再不够才整卡
  // 横滑并显形提示（第二批加夹具 D：固定 520px 版面 ⇒ k<0.8，钉住整卡横滑分支）；
  // 判据口径单源 = tests/card-mobile-fit-probe.mjs（与交付 sweep 同尺）。
  { name: 'card-mobile-fit', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/card-mobile-fit.spec.mjs'] },
  // 光标色 + 文字选区高亮色防复活闸（2026-12-15 作者令回滚绿色；2026-12-17 作者裁定
  // 选区底色「C · 历史浅绿 42%」）：身份绿 --color-primary(#07c160) 钉住全局 caret
  // （含表单控件高特异性兜底），::selection 底色钉死历史浅绿 --st-bubble-user 42% 浅染
  // （可带同族身份绿 30% 回退），回滚落点文件输入面 caret 只许身份绿。
  nodeCheck('caret-selection-green', 'check-caret-selection-green'),
  nodeCheck('design-tokens', 'check-design-tokens'),
  // 全面板圆角令牌覆盖（2026-11-23 作者第三次点名「按钮是方的」）：全局扫描，任何未接令牌的
  // 方角 / 字面量圆角命中即红，除非登记放行理由（ALLOW 表）。
  nodeCheck('radius-tokens', 'check-radius-tokens'),
  nodeCheck('sidebar-top', 'check-sidebar-top'),
  nodeCheck('page-back-tokens', 'check-page-back-tokens'),
  // 全站悬浮按钮（FAB）毛玻璃/阴影/层级/位置防复发门禁（2026-12-09）
  nodeCheck('fab-unify', 'check-fab-unify'),
  nodeCheck('canvas-notice-unify', 'check-canvas-notice-unify'),
  nodeCheck('segmented-switch-bar', 'check-segmented-switch-bar'),
  { name: 'fab-unify-guard', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/fab-unify-guard.spec.mjs', '--no-shots'] },
  // 文档收藏纯逻辑闸（2026-11-23 前端功能批）：收藏切换 / 同文档去重=置顶 / 归一化 / 上限。
  // 主会话多选合并 Ask 现场探针（loopback mock LLM + 隔离网关；CI 安全）。
  { name: 'selection-ask-multi-live', profiles: ['static'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/selection-ask-multi-live.mjs'] },
  // 后台智能体面板与对话窗口信息补全批（作者令 2026-12-05 21:02「面板的信息太少了…
  // 对话窗口也缺少插件、任务等细节」）：自足静态装置 + mock 帧，判据 = 面板行的项目与
  // 执行器徽标来自注册行镜像、两源皆空零渲染、信息头的项目/任务/插件/产物/状态读数
  // 逐字来自 `/delegates/:id/card` 与 `/plugins/available`、缺字段三态如实、手机层落
  // ⋯ 详情体、零页面异常。改前树直跑 11 条红（负控：--web-root 指改前 web）。
  // 产出目录走本仓既有截图脚本口径 `reports-evidence/`（已 gitignore；与本目录同族的
  // bgagent-header-window 同一约定），不向工作树里写进程产物。
  { name: 'bgagent-conv-info', profiles: ['static'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/bgagent-conv-info.spec.mjs', '--tag', 'gate'] },
  // 差异面设计统一闸（2026-12-06 批，作者报障「这个diff界面…还在使用旧设计 得统一到
  // 新设计吧」）：四种差异面（ask 审阅卡 / Flow Map 节点详情 / Canvas 阅读面 / 左栏
  // 文件列表）× 桌面 1440×900 深浅两档 + 手机 390×844，判据 = 关键元素计算值必须
  // 等于该设计体系令牌的解色真值（探针 getComputedStyle，不硬编码期望色）+ 外层容器
  // 零横向溢出 + 增删底色可区分（ΔL/色相/ΔE）+ 增删行对比度 ≥4.5:1 + diffView.css
  // 硬编色值字面量 0 处。改前树直跑 27 条红（负控：--web-root 指改前 web）。
  // 产物走 `reports-evidence/`（已 gitignore），与 bgagent-header-window 同约定。
  { name: 'diff-design-unify', profiles: ['static'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/diff-design-unify.spec.mjs', '--tag', 'gate'] },
  // 差异面设计单源闸（2026-12-16 作者令「diff edit 怎么自己造轮子…做成自动化检查
  // 不允许第二种设计」）：#4963 的 diff_edit 内联审阅自造 .nf-de-line/.nf-de-block
  // 差异行 DOM 与硬编色值，绕过共享差异组件 js/diffView mountDiff 与 --nf-dv-* token。
  // 本闸纯静态扫描（零浏览器/零实例）：差异消费面必须经既定单源、非单源模块不得
  // 构造/定义第二套差异行类与样式、消费面 JS 零硬编色值；存量工具卡 formatDiff 与
  // delegate 统计色在脚本内逐条登记（见 LEGACY_DIFF_FILES）。改前树直跑 35 红。
  nodeCheck('diff-design-single-source', 'check-diff-design-single-source', ['static', 'frontend']),
  // 选区解释标注持久化闸（作者令 2026-12-05 12:15「绿色下划线……我希望它持久，让我
  // 问完之后可以一直点击查看」）：自足 mock WS（真 Chromium，桌面 + 手机深浅两档），
  // 判据 = 关窗/刷新/重进会话后标记仍在且可点开存档、原文改动后的重定位降级、
  // 同段二次解释合并、正文文本流与选择零回归。改前树直跑必红（负控：WEB_DIR 指改前 web）。
  { name: 'explain-anchor-persist', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/explain-anchor-persist.spec.mjs'] },
  { name: 'canvas-favorites-core', profiles: ['static'], timeoutMs: 60_000,
    argv: [process.execPath, '--test', 'tests/canvas-favorites-core.test.mjs'] },
  // 面板缺陷批（2026-11-23）防回归·静态档：失败卡服务商名读回（④）+ 标题回填契约（③⑤）。
  { name: 'provider-label-resolve', profiles: ['static'], timeoutMs: 60_000,
    argv: [process.execPath, '--test', 'tests/provider-label-resolve.test.mjs'] },
  { name: 'failure-card-title-chain', profiles: ['static'], timeoutMs: 60_000,
    argv: [process.execPath, '--test', 'tests/failure-card-title-chain.test.mjs'] },
  // 文档收藏渲染级闸（真 Chromium，三端）：需浏览器 ⇒ frontend 腿（与其它 spec 同档）。
  { name: 'canvas-favorites-render', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/canvas-favorites-render.spec.mjs'] },
  // Canvas 文档首行零缩进及首续行对齐：桌面、手机真实浏览器。
  { name: 'canvas-doc-indent-desktop', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/indent-revert-shots.mjs'] },
  { name: 'canvas-doc-indent-mobile', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/indent-revert-shots.mjs', '--mobile'] },
  // 按钮样式统一闸（button-style-unify-canvas-ref 批 2026-11-22）：全站实底静止按钮面
  // 消费统一阴影令牌 var(--btn-shadow)（canvas 基准）；裸写投影/字面量圆角即红。
  nodeCheck('button-style-unify', 'check-button-style-unify'),
  // 并排按钮标准闸（button-row-standard-20261204）：Apple Reminders 胶囊风格，
  // 容器 .ds-btn-row 走玻璃单源，成员 .ds-btn-row__item 禁常态描边/分隔；存量台账棘轮。
  nodeCheck('button-row', 'check-button-row'),
  // 共享按钮基类 `.ds-btn` 回归闸（2026-12-15 fix）：基类常态外观必须同时在
  // hover:none（手机）与 hover:hover（桌面）生效——曾被包进 @media (hover: hover)
  // 且注释提前闭合 ⇒ 两腿都退化成原生 button。真 Chromium 四上下文钉
  // appearance/边框/圆角/内边距/高度 + hover 变色仍关在媒体块内。
  { name: 'ds-btn-base-hover-media', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/ds-btn-base-outside-hover-media.spec.mjs'] },
  // 主会话交互卡统一风格（作者裁定 B，2026-11-21）：卡族（.option-box / llm-failure-card / .nfc）
  // 卡面表面属性只许经 var(--…) 令牌承载；新造字面量卡面即红。与 check-component-contract
  // 判据不重叠（本闸只读 CSS 卡面声明，不看 JS DOM 写法）。
  nodeCheck('interaction-card-family', 'check-interaction-card-family'),
  // LLM 失败卡「点按消失」接线静态闸（2026-11-22）+ Chromium 手机视口三态 spec。
  nodeCheck('llm-failure-dismiss', 'check-llm-failure-dismiss'),
  { name: 'llm-failure-card-dismiss', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/llm-failure-card-dismiss.spec.mjs'] },
  // 服务商受限通知「卡片化收编」静态闸（provider-notice-card-unify 批 2026-11-23）：
  // 失败组走 llm-failure-card 家族卡面（不再裸横幅）；窗口受限型卡态 + provider id 兜底。
  nodeCheck('provider-notice-unify', 'check-provider-notice-unify'),
  // 双档令牌镜像闸（2026-11-21）：base.css 的亮/暗显式档 ≡ 媒体暗档，逐令牌；与卡族闸同档。
  nodeCheck('theme-token-mirror', 'check-theme-token-mirror'),
  nodeCheck('message-style', 'check-msgstyle-single-source'),
  nodeCheck('message-item-unify', 'check-message-item-unify'),
  // notice-unify 批（2026-11-18，作者令「形成 lint 检查…统一到 2-3 种风格和类型的通知」）：
  // 通知族只允许声明的三型（toast 瞬时浮动 / banner 常驻横幅 / inline 就地提示）；
  // 未声明的通知类名或非单源的 toast/banner 样式定义即红（第四种风格 / 内联手写通知）。
  nodeCheck('notice-unify', 'check-notice-unify'),
  // 待办收件箱 UI 批（作者令 2026-11-21 ①「次级面板的输入框抽成标准组件复用，并加
  // 检查」）：次级 LLM 输入框只有一个装配点（js/input/secondaryComposer.js）——每个
  // 消费面（ask / 待办详情页回复条 / 快速决策卡页悬浮控件带）都必须走它，自拼
  // textarea + 发送键即红；造型只许令牌、发送键只许 ds-turn-btn--send。仓内规范正文
  // 落仓前 S6 打印「接口预留」事实行，落仓后自动接管判据。
  nodeCheck('secondary-composer', 'check-secondary-composer'),
  nodeCheck('chat-ui', 'check-chat-ui'),
  { name: 'mobile-text-overflow', profiles: ['static', 'frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/mobile-text-overflow.spec.mjs'] },
  { name: 'chat-ui-computed', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/chat-ui-computed.mjs'] },
  // 联系人/设备面板「撤专用搜索键、回车即搜索」判据（enter-search 批 2026-11-26，
  // 作者令逐字）：DOM 级四判（回车提交/无提交键/组字 Enter 不触发/空白不发请求）
  // + Shift+Enter 边界，走仓内零端口夹具喂源树。
  { name: 'contacts-search-enter', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/contacts-search-enter.spec.mjs'] },
  // bot 功能发布隐藏闸（bot-release-hide 批，作者令 2026-12-03 13:01「让bot功能发布的
  // 时候隐藏 本地我们可以使用」）：默认配置（`features.bot` 缺席）下 bot/临时会话的
  // **每一处**入口（联系人页入口行/行体/新建钮、消息页 bot 行、两处 `+` FAB、会话头
  // 返回钮/头像/会话类型标）零命中且零 `/api/bots` 请求；显式 `"features": {"bot": true}`
  // 时入口齐在且功能可用（建 Bot 弹窗、临时会话 POST、进 bot 会话）。负控见 spec 头注；
  // 不登记 = 这条防线在 run-checks 里等于不存在。
  { name: 'bot-release-hide', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/bot-release-hide.spec.mjs'] },
  // #5161 消息列表会话隐身闸：`/api/sessions` 不返回 lastPreview/lastMessageAt 的
  // bot/temp 会话必须照常出列表行（名字 + 回落摘要 + 按 updatedAt 排序）并进入持久化
  // 快照——绝不能再让「后端没带预览」演变成「会话隐身」。负控见 spec 头注；
  // 不登记 = 这条防线在 run-checks 里等于不存在。
  { name: 'conv-list-missing-preview', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/conv-list-missing-preview.spec.mjs'] },
  // 临时会话草稿入消息列表（作者令 2026-12-19 16:27）+ 消息列表选中态（同日 16:29）：
  // 草稿即出列表（不依赖 POST 响应）/ 清空隐藏 / 发首条消息常驻 / 刷新一致；选中态
  // 三态底色互异（= --ds-row-active，无装饰，亮暗 × 桌面/手机）与点击/键盘/跳转同步。
  // 不登记 = 这两条防线在 run-checks 里等于不存在。
  { name: 'temp-draft-list-state', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/temp-draft-list-state.spec.mjs'] },
  // 远程档导航条入口可点闸（作者报障 2026-12-05 13:29 逐字：「怎么我从其他电脑设备上
  // 访问控制台，这几个按钮都点不开了」）：远程轻量档（非本机来源、LNA 未授权）下消息/
  // 联系人/手机接入/收藏四枚入口必须可点 **且点开看得见**（侧栏按需展开 + 目标面板
  // active 且有宽度），本机档与手机档作对照；空态只许是文案，不许是灰按钮。
  // 不登记 = 这条防线在 run-checks 里等于不存在。
  { name: 'remote-console-nav', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/remote-console-nav.spec.mjs'] },
  { name: 'mobile-canvas-hit-clearance', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/mobile-canvas-hit-clearance.spec.mjs'] },
  // canvas 底部控件行「可见且可点」闸（作者报障 2026-11-18：左下两钮 + 中间三点被
  // 手机 dock 整片盖住）。既有 mobile-canvas-hit-clearance 主动跳过不可点控件、
  // 既有 mobile-canvas-toolbar-layout 长期红着没人当闸 ⇒ 这类缺陷在闸下不可见。
  { name: 'canvas-controls-dock-clearance', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/canvas-controls-dock-clearance.spec.mjs'] },
  // canvas 底部控件带**全族逐钮命中**闸 + 负控（作者令 2026-11-19）：11-18 把左下两钮 /
  // 中页点条 / 右气泡钮收进底锚后，11-19 新增的审阅全量动作带 `.nf-dv-allbar` 漏在带外
  // ——流内末件贴视口底 ⇒ 整条落进 #mobile-dock，看不见也点不到。上面那道闸只跑文档画布
  // 页（不含审阅面），且它是「逐件过判据」不是「族清单覆盖率」。本闸把族清单（唯一真源 =
  // css/mobileLayer.css 的同名注释块）编成 BAND_FAMILY，逐钮取中心点 elementFromPoint，
  // 并带**负控**（撤掉本次修复 ⇒ 同一判据必红，否则判据对缺陷不敏感 = 闸自己红）。
  { name: 'canvas-band-hittability', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/canvas-band-hittability.spec.mjs'] },
  // 手机层 canvas 页「内容区恒非空」闸 + 负控（作者令 2026-11-19）：审阅页签收口时
  // closeTab 把邻位签激活，邻位可能是面板签（PANEL_TAB_IDS）⇒ activeDocId() 为 null
  // ⇒ host 无 pane 可收编、空态又因 docs 非空而 hidden ⇒ 整片空白（没有 splash 可等）。
  // 本闸用真产品路径搭同一失效位形，判据 = 内容区可见 pane ≥1 + 文本非空 + 中心点命中
  // 在 pane 内；负控（中和自愈闸）必须复现空白面，否则判据对该缺陷不敏感 = 闸自己红。
  { name: 'canvas-tab-handover', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/canvas-tab-handover.spec.mjs'] },
  { name: 'mobile-decision-preview-occlusion', profiles: ['frontend'], timeoutMs: 120_000,
    argv: [process.execPath, 'tests/mobile-decision-preview-occlusion.spec.mjs'] },
  // 叠卡视图一次性轴锁闸（作者 2026-11-23 10:23 报：斜滑被误判成纵向）：真触屏 CDP
  // 序列 A1–A4 + 负对照 N1 + touch-action 静态钉；修前 A3/A3b 红、修后全绿。
  { name: 'mobile-stack-swipe-axis-lock', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/mobile-stack-swipe-axis-lock.spec.mjs'] },
  // 滚域末端净空单源批（2026-11-18 作者令「滚到底底部内容必须完整显示」）：17 个
  // 全屏页逐页 E1–E5（过底 / 末行 ≤ dock 上缘 − 8 / 净空在内容级且 = token /
  // token 非零 / dock 带内无卡死件）+ E0 静态单源。改到哪页漏净空即红。
  { name: 'mobile-scroll-end', profiles: ['frontend'], timeoutMs: 240_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/mobile-scroll-end.spec.mjs', '--workers=1'] },
  { name: 'media-gallery', profiles: ['frontend'], timeoutMs: 120_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/mobile-image-gallery.spec.mjs', 'tests/media-click-unify.spec.mjs', '--workers=1'] },
  // 账户栏整件退役（作者令 2026-11-18）**渲染级**闸：真实形态（手机全屏设置页 +
  // 桌面设置页 + 个人主页）断言该栏零命中；源码级同判据 = check-panel-uniform。
  { name: 'settings-account-removed', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/settings-account-removed.mjs'] },
  // 媒体查看器缩放批（2026-11-18 作者令）：手机捏合/平移 + 桌面滚轮锚点/触控板 + 视频，
  // 以及「既有手势未被吃掉」的回归面。纯状态机/闭包边界的单测在 script-tests 的
  // scripts/tests/media-zoom.test.mjs（static 档）。
  { name: 'media-viewer-zoom', profiles: ['frontend'], timeoutMs: 240_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/media-viewer-zoom.spec.mjs', '--workers=1'] },
  // 遮罩点按关闭回归闸（2026-11-18）：#7 缩放批引入的间歇红 —— 平移→关→重开之后第一次
  // 点背景关不掉（原文是用 160ms 时间窗判「刚拖完」，重开后的点背景被窗吞掉）。
  // 现在把「拖动松手→关→重开→点背景」放进同一 JS 任务 ⇒ 与机器快慢无关；桌面 + 手机
  // 全屏页两形态都跑（tests/media-backdrop-close.spec.mjs）。
  { name: 'media-backdrop-close', profiles: ['frontend'], timeoutMs: 240_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/media-backdrop-close.spec.mjs', '--workers=1'] },
  // 收藏真腿接线（2026-12-20，合入列车 20261220a）：/api/media 列表行带 path ⇒
  // 画廊该行收藏可点（身份=数据根相对 path）；无 path 行保持置灰 + 原因 title；
  // 显示腿不变（大图字节仍走 /api/media/{itemId}）。
  { name: 'media-fav-path-leg', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/media-fav-path-leg.spec.mjs'] },
  // 图像查看统一 + 双击放大/缩小手势批（2026-12-15）：桌面左键双击 2.5×/回位、
  // 触屏双击、单击/双指/拖动不误判、reduced-motion、以及全部图片入口打开同一个
  // 灯箱单例（连通 Ask 面板 stopPropagation 内的图片）。
  { name: 'unified-image-viewer-double-tap', profiles: ['frontend'], timeoutMs: 240_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/unified-image-viewer-double-tap.spec.mjs', '--workers=1'] },
  nodeCheck('bubble-side', 'check-bubble-side'),
  nodeCheck('self-explaining', 'check-self-explaining'),
  nodeCheck('badge-words', 'check-badge-words'),
  // ack-badge-pool 批（2026-11-23）：零 report 块回合 ✻ 字句池（ack 池）门禁 —
  // 池非空/两语言对齐/{d} 占位与字数/取词分派单点/轮换同构。
  nodeCheck('ack-phrases', 'check-ack-phrases'),
  nodeCheck('circular', 'check-circular'),
  nodeCheck('fixture-secrets', 'check-fixture-secrets'),
  nodeCheck('api-routes', 'check-api-routes'),
  // 段 1 ③：统一发布清单 schema=1 加法扩展校验（旧字段保留 / 新字段可选 / 新增制品
  // 必带非空 sha256 / ui 引用完整性；正反例 fixture 套件在 scripts/tests/fixtures/update-manifest）。
  nodeCheck('update-manifest', 'check-update-manifest', ['static']),
  // 性能设计红线批（2026-11-21 11:37 作者令「把这次卡顿的教训落成性能测试 spec 红线
  // 自动化——包括网络、内存、加载速度等设计红线」）。
  //
  // 动机：诊断批（panel-mobile-perf-diagnostics）实测手机面板主线程被压到 2.1fps，
  // 三条主因全部**零编译错、零类型错、零既有测试红**——它们是形态缺陷：
  //   ① 历史接口写死 `getUiMessages(sid, 0, 0)`（`?limit=50` 与不传参字节完全相同，
  //      10 991 449B 裸传）；② `/api` 全族 JSON 无压缩；③ 面板每渲一轮逐父发子代理
  //      请求（一拍 116+ 条）。
  // 两道腿各管一面，不可互相替代：
  //   perf-redlines         = **静态**源码形态（整表读 / 压缩管线 / 超频轮询），零浏览器；
  //   perf-redlines-runtime = **运行时**字节与压缩覆盖（真起浏览器量出向字节）。
  //     运行时腿默认打 6138 活面板；无实例时退出码 2 ⇒ 记为 SKIP（不假绿成 PASS）。
  nodeCheck('perf-redlines', 'check-perf-redlines'),
  // 同资源重复拉取专项（2026-12-16 作者令「排查同一种资源被反复拉取的问题，集中修复，
  // 并且形成规范和自动化检查防止回归」）。纯静态 AST 扫描（零浏览器/零网络）：
  //   腿 A 取字节直连登记（nfTicket 助手绕过账本单点的每条腿在册 + 陈旧豁免红）；
  //   腿 B vendor 资产单一装载点（同一 /vendor/… 只许一个 owner 文件）；
  //   腿 C 手拼 /api/nf-file?path= / /api/nf-obj/ 字面量单源（nfTicket.js 之外须登记）。
  // 规范正文 = design-language/references/frontend/performance-budget-spec.md §1 PERF-NET-007。
  nodeCheck('dupe-fetch', 'check-dupe-fetch', ['static', 'frontend']),
  {
    name: 'perf-redlines-runtime',
    profiles: ['frontend'],
    timeoutMs: 240_000,
    argv: [process.execPath, 'tests/perf-redlines-runtime.mjs'],
    envSkip: true,
  },
  nodeCheck('provider-panel', 'check-provider-panel'),
  // 统一模型不可用卡批（2026-11-18）：一套 kind（InteractionKind.ModelUnavailable）+ 一套
  // 拼帧点，全槽共用（small-llm/kernel/node/dispatcher/subagent）；切换就地写回槽
  // model.preferred 并重试原请求；卡内「测试 LLM」真实最小调用；300s（可配置）回报根会话；
  // fail-closed 缺省不得被本批翻面。前后端两面都断言 ⇒ static + frontend 双 profile。
  nodeCheck('model-fallback-card', 'check-model-fallback-card'),
  nodeCheck('freeze-state', 'check-freeze-state'),
  nodeCheck('flat-buttons', 'check-flat-buttons', ['static', 'frontend']),
  nodeCheck('glass', 'check-glass-unify', ['static', 'frontend']),
  { name: 'glass-runtime', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'scripts/check-glass-runtime.mjs'] },
  // 边框权重闸（dark-border-weight 批 2026-11-18）：暗档「边框太明显」——
  // 同一条白细边在亮底 1.03/ΔE00 0.89、在暗底 3.24/ΔE00 27.11；本闸量暗档绝对
  // 上限 + 暗亮同权重 + 玻璃细边单源 + 近白字面量台账。B3/B4 纯静态，B1/B2 需渲染。
  nodeCheck('border-weight', 'check-border-weight'),
  nodeCheck('freeze-silence', 'check-freeze-silence'),
  nodeCheck('freeze-replay', 'check-freeze-replay-silence'),
  nodeCheck('canvas-hint', 'check-canvas-hint-tokens'),
  nodeCheck('canvas-buttons', 'check-canvas-buttons'),
  // canvas 保存失败通知批（2026-11-18 P0「老是出现 canvas 保存失败的通知」）：
  // 静态腿钉「跨刷新去重 / 正文逐字 / 可执行下一步 / 可关闭」四条声明不变量。
  nodeCheck('canvas-save-notice', 'check-canvas-save-notice'),
  // canvas 席位静默接管批（2026-11-19 作者裁定「直接静默吧」；动机「现在通知很烦」）：
  // 「静默 + 不丢」两条同时成立 —— 服务端申请即授予（无非抢占栅栏）、定向通知被顶下
  // 写者、失权端零通知落本机草稿 + 事后取回入口；顺带钉活性惰性腿已整体移除。
  // 行为腿另见 scripts/tests/canvas-seat-draft.test.mjs（在 script-tests 里跑）。
  nodeCheck('canvas-seat-draft', 'check-canvas-seat-draft'),
  { name: 'canvas-save-failure-dedup', profiles: ['frontend'], timeoutMs: 180_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/canvas-save-failure-dedup.spec.mjs', '--workers=1'] },
  { name: 'favorites-path-clamp', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/favorites-path-clamp.spec.mjs'] },
  { name: 'favorites-slot-text', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/favorites-slot-text.spec.mjs'] },
  { name: 'favorites-slot-geometry', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/favorites-slot-geometry.spec.mjs'] },
  { name: 'canvas-button-geom', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/canvas-button-unify-geom.spec.mjs'] },
  { name: 'canvas-button-diff', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/canvas-button-unify-diff.spec.mjs'] },
  // 手机看板页展开档「引用」钮闸（canvas-tab-reference 批 2026-11-18）。为什么必须是
  // 真手指路径：该面改前是「看起来在、手指点不到」的死控件 —— 只读 DOM 的断言对
  // 改前形态（死控件 / 装饰符箭头）会全绿。本闸打在 touchscreen tap → composer 出
  // 引用 chip → 提交帧 refs 上（另含无 composer 明确提示 / 不误触 / 桌面不回归）。
  { name: 'canvas-tab-reference', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/canvas-tab-reference.spec.mjs'] },
  // 桌面端 canvas 页签右键「在访达/资源管理器/文件管理器中打开」闸
  // （canvas-reveal-in-finder 批 2026-11-19，作者令 19:39「电脑端的canvas标签页右键，
  // 多一个选项，在访达/文件浏览器打开」）。为什么必须真右键 + 真请求：文案若被搬回
  // 前端猜平台、菜单项长到 diff/URL/面板页签上、文件删了还能点、或为了弹菜单把
  // document 级 contextmenu 吃掉，四种错法都能在「只读一个按钮文案」的断言下全绿
  // ⇒ 本闸逐平台验文案、验非文件页签零命中、验置灰+原因、验空白处右键不被拦截。
  { name: 'canvas-reveal-in-finder', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/canvas-reveal-in-finder.spec.mjs'] },
  // 转回合圆钮「主会话 ⇄ Canvas Ask 同源」闸（ask-button-unify 2026-11-18；作者令
  // 「Ask 的中止按钮中间的方框应该和主会话的一致 发送按钮也和主会话一致吧」）：
  // 逐值同源 + 主会话冻结常数 + 源码消重（C 腿）+ 真状态机（busy 臂/点停帧）。
  { name: 'ask-button-unify', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/ask-button-unify.spec.mjs'] },
  // Ask 回答正文相对路径图片走票据闸（ask-image-ticket 批 2026-11-24，作者报
  // 「Ask 回答正文相对路径图片看不了」）：S1 Pop 文档卡重开旧票自愈（d6e1a349b
  // 断言）/ S2 同目录·子目录·无文档上下文三形 / S3 迟到结果竞争闸（askState 重渲
  // 与切文档两形，旧轮结果不回填、不对已弃图取字节）。双核（chromium+webkit）。
  { name: 'ask-image-ticket', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/ask-image-ticket.spec.mjs'] },
  // 清债收尾批 debt-e2e-final（2026-12-03）：四条**已在树里修绿但从未登记**的
  // 规格闸按点名收编——不登记 = 这些防线在 run-checks 里等于不存在（同
  // delegate-chain-bulk-load / unread-count 的收编理由）。登记前各连跑三次确认
  // 稳定绿（回执 debt-e2e-final/receipt.md 附读数），零豁免零 skip。
  //   ① mobile-bgagent-chrome：手机后台 agent 对话框六条形态（M1–M6 + D1 桌面零变化）。
  { name: 'mobile-bgagent-chrome', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/mobile-bgagent-chrome.spec.mjs'] },
  //   ② fav-persist-sync：收藏持久化 / mutate 失败回滚 / WS 多端即时同步 / 星标对比度。
  { name: 'fav-persist-sync', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/fav-persist-sync.spec.mjs'] },
  //   ③ canvas-notify-unify：通知体系统一（真隔离引擎 + A1 401 落统一宿主 /
  //      同 kind 合并 / 三胶囊堆叠零相交），bootPage 已补稳（等 canvas-notify-host
  //      就位 + 隔离环境剔除生产域自动登录开关）。
  { name: 'canvas-notify-unify', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/canvas-notify-unify.spec.mjs'] },
  //   ④ canvas-auto-refresh：canvas 带迟滞自动刷新（60s 静默窗）——真等时，故单条
  //      超时按实测定档（8 条用例合计 ≈7min）。
  { name: 'canvas-auto-refresh', profiles: ['frontend'], timeoutMs: 900_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/canvas-auto-refresh.spec.mjs', '--workers=1'] },
  nodeCheck('canvas-families', 'check-canvas-families', ['static']),
  // PDF note/ask 入口单源闸（文本层批 2026-11-19，作者逐字纠形「pdf note and ask
  // 不是在侧边栏加一个控件，是让 canvas 的 note 和 ask 能够支持 pdf 的阅读」）：
  // 侧边栏件删净（盘上无件 + 身份串零命中，含孤儿 CSS 选择器）+ PDF 内容模型
  // 单源（走 canvas 两颗钮）+ PDF 可选中（text layer）+ **零新路由**。
  nodeCheck('pdf-entry-single-source', 'check-pdf-entry-single-source', ['static']),
  { name: 'event-task-e2e', profiles: ['frontend'], timeoutMs: 240_000,
    argv: ['npm', 'exec', '--no', '--', 'playwright', 'test', 'tests/event-task-e2e.spec.mjs', '--workers=1'] },
  // Pop 文件卡乐观打开接线闸（pop-optimistic-canvas 批 2026-11-18）：tab-first 时序 /
  // 环单源 / 取消真 abort / 失败可见 / 缓存 / 禁静默回落 ——「先加载、后建 tab」的回归
  // 只有浏览器里看得见，故把不变量做成静态判据，扩进既有闸体系（不新起第二套）。
  nodeCheck('pop-optimistic-open', 'check-pop-optimistic-open'),
  nodeCheck('toggle', 'check-toggle-unify'),
  nodeCheck('scroll-pill', 'check-scroll-pill-center'),
  // Canvas Ask 状态可见性与失败上报闸（2026-11-18）：状态判定单点 + 失败不许静默
  // + 文案完整 + 凭据不出诊断线（形态见 scripts/check-ask-status.mjs 头注）。
  nodeCheck('ask-status', 'check-ask-status'),
  nodeCheck('input-surface', 'check-input-surface', ['static', 'frontend']),
  // 焦点环统一批（focus-ring-unify-impl 2026-11-22，作者已批 B 案）：全站键盘焦点指示器
  // 一条规则 + 一个色源（--nf-focus-ring #9ca3af · 内缩 2px · 禁光晕）。静态腿判「源码
  // 写的是不是那一条」（F1–F6，含别名收编 0 引用与豁免台账只减）；运行时腿判「屏幕画出来
  // 的是不是那一条」（P-1–P-4，差分像素 + 对比读数 + 玻璃弹层内可读）。规范正文 =
  // design-language/references/frontend/focus-ring-spec.md。round2（2026-11-22 作者令
  // 「我说了要圆角的框」/「落为标准」）：静态腿加 F7（圆角标准 + 方角登记机制废除）与
  // F8（焦点规则不得改圆角），运行时腿加 P-5（计算圆角 ≥6px，微格/胶囊档放行）。
  nodeCheck('focus-ring', 'check-focus-ring', ['static', 'frontend']),
  { name: 'focus-ring-runtime', profiles: ['frontend'], timeoutMs: 600_000,
    argv: [process.execPath, 'scripts/check-focus-ring-runtime.mjs'] },
  // 全面圆角批（作者令 2026-11-22 10:17「还是存在部分不是圆角的 得全面圆角 而且成为规范
  // 和自动化/lint检查」）：F7/P-5 只判**焦点环基座**（可交互件）；本闸判**全树画框面**
  // （徽章 / chip / 统计卡 / 提示条 / 分隔面 / 媒体占位等不参与 Tab 序的方角）。
  // 静态腿 = G1–G4（画框规则必须有圆角档，结构全幅按几何具名豁免）；运行时腿 = P-6
  // （check-focus-ring-runtime.mjs 内的计算样式普查）。规范正文同 §2.6/§3/§4。
  nodeCheck('round-corners', 'check-round-corners', ['static', 'frontend']),
  nodeCheck('dropdown-single-control', 'check-dropdown-single-control'),
  nodeCheck('select-unify', 'check-select-unify'),
  nodeCheck('selector-standard', 'check-selector-standard', ['static', 'frontend']),
  nodeCheck('ui-kit', 'check-ui-kit', ['static', 'frontend']),
  nodeCheck('action-pill-group', 'check-action-pill-group', ['static', 'frontend']),
  // #5102 顶部胶囊分端规范（手机 ≤3 / 电脑 >3、显式 data-pill-item 登记表）+ CU/BU「查看」
  // 按需出现（无 disabled 占位）静态门禁（top-pill-spec §4 S1/S2/S3/S5）。
  nodeCheck('top-pill-device', 'check-top-pill-device', ['static', 'frontend']),
  nodeCheck('mobile-canvas-strip', 'check-mobile-canvas-strip'),
  // Canvas 悬浮按钮设计闸（2026-12-18 作者回滚令 → panel-spec.md §3.3）：悬浮件浮在
  // 内容上方、内容容器全幅、初态让位写进滚动容器/iframe 文档内部的内边距；硬闸无豁免
  // 台账（回归 15b9271ef 的 pane 占位带形态必须被静态拦下）。渲染腿 =
  // tests/canvas-viewer-floating-content.spec.mjs + canvas-all-types-safe-area.spec.mjs；
  // 外观基线 = mobile-canvas-html（panel.mjs compare all）。
  nodeCheck('canvas-viewer-floating', 'check-canvas-viewer-floating', ['static']),
  // dock 悬浮批（作者裁定 2026-11-21 10:41「手机端 dock 在其他页面都是悬浮效果，但主会话
  // 却是截断的——落成标准和规范，进行自动化检查，都得是悬浮的」）：这是**第 9 道设计闸**
  // （前 8 道 = 读数/造型/面板/披露/文案/令牌那批），判据面与前 8 道不重叠 —— 前 8 道
  // 全部只读「件自己的声明」，而本条的缺陷在**件与宿主之间**：`#mobile-pages` 容器上色
  // 把 dock 带区变垫层，聊天根内容被硬切。为什么不能只扫 `#mobile-dock`：改前实测五个
  // 页面的胶囊几何逐值正确（r999/三边 inset/blur 全在档）⇒ 只扫本体必全绿，而作者看到的
  // 红就在带区。单源正文 = design-language/references/frontend/mobile-chrome-spec.md。
  nodeCheck('mobile-dock-float', 'check-mobile-dock-float', ['static', 'frontend']),
  nodeCheck('mobile-top-chrome', 'check-mobile-top-chrome', ['static', 'frontend']),
  // 手机端顶部悬浮件**运行时几何**闸（mobile-chrome-spec.md §3；真 Chromium 390×844 /
  // 360×780 / 430×932 × 深浅 + 桌面对照）：G1 左圆钮 48×48·圆形·模糊·无打开焦点环·与胶囊
  // 零重叠 / G2 标题胶囊 ≥48·圆角·居中·禁 ellipsis+nowrap 与省略号·不溢出 / G3 右动作槽位置
  // 与不越界 / G4 Dock 根页免检顶栏 / G5 桌面零改动。**必须与上一行同名静态闸
  // `check-mobile-top-chrome.mjs` 分开读**：那条只逐行解析 §3.2 登记表（源码面登记与单源），
  // 本闸量的是屏幕上的真实几何——登记闸全绿时本闸仍可红（几何跑偏 / 截断 / 重叠），
  // 两条互为能力缺口，任何一条缺席都等于该面没有闸。
  // 2026-12-05 18:06 作者裁定「好的并入」：此前本 spec 从未被任何门禁档调用，等于不存在。
  // 单条实测 670s（44 场景 × 3 视口 × 2 深浅 + 桌面对照），故超时按实测定档，别再按默认 120s 起。
  { name: 'mobile-top-chrome-runtime', profiles: ['frontend'], timeoutMs: 1_200_000,
    argv: [process.execPath, 'tests/mobile-top-chrome.spec.mjs'] },
  nodeCheck('panel-unify', 'check-panel-unify', ['static', 'frontend']),
  nodeCheck('settings-ios-rows', 'check-settings-ios-rows'),
  nodeCheck('edge-padding', 'check-edge-padding'),
  nodeCheck('profile-card-standard', 'check-profile-card-standard', ['static', 'frontend']),
  // 残留双门（residue-gates 批，作者 2026-12-14 21:17 裁定「加」）——今天那处缺陷
  // （Bot 资料卡撤掉「默认模型」格后，联系面板仍在显示 bot.modelRef）既有门禁一条都拦不住：
  //   resource-field-surfaces = 可见 ↔ 可编辑一致性：/api/bots 每个出键字段都要么有在册
  //     编辑入口（真进保存 payload），要么带理由进只读清单；退役字段在其展示面**零命中**
  //     （allow 位点逐条带理由）。与上面的 profile-card-standard 是两条腿：那条管卡面
  //     允许哪些字段，这条管字段被投影到别的面之后还成不成立。
  //   dead-copy-keys = 死文案键：locales 里零消费的键即红（动态拼装点逐条登记 + 位点自检）。
  // 两条都是纯静态扫描（零浏览器、零实例）⇒ 与其它前端静态闸同档，static/frontend 双档跑。
  nodeCheck('resource-field-surfaces', 'check-resource-field-surfaces', ['static', 'frontend']),
  nodeCheck('dead-copy-keys', 'check-dead-copy-keys', ['static', 'frontend']),
  { name: 'profile-card-standard-e2e', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/profile-card-standard.spec.mjs'] },
  // 前端设计要求批（ui-design-requirements 2026-11-18）：作者令「浮现式披露 / 不要有重复的
  // 功能和信息 / 统一按钮 / 解释性文字写作要求」四条规范的可执行面。三条都是纯静态扫描
  // （无浏览器、无实例），故与其它前端闸同在 static+frontend 两个 profile 下跑。
  // 规范正文（改判据改规范，脚本只是执行器）单源在仓内 design-language/references/frontend/
  // （disclosure-dedup-spec.md / explanatory-copy-spec.md / flat-button-spec.md §5/§6）。
  nodeCheck('ui-structure', 'check-ui-structure', ['static', 'frontend']),
  nodeCheck('copy-budget', 'check-copy-budget', ['static', 'frontend']),
  nodeCheck('button-source', 'check-button-source', ['static', 'frontend']),
  nodeCheck('bot-identity-pill', 'check-bot-identity-pill', ['static', 'frontend']),
  // 动态头像统一批（2026-12-19 作者令「宠物头像改名动态头像，所有展示面统一」）：
  // Bot 头像只能经唯一解析器 resolveBotAvatar（js/botAvatar.js）取；静态形象 static.png 契约。
  // 规范正文 = design-language/references/frontend/dynamic-avatar-spec.md。
  nodeCheck('bot-avatar-source', 'check-bot-avatar-source', ['static', 'frontend']),
  // 陈旧面板行批（2026-11-18）：后台智能体面板「活跃行 ⊆ 引擎活跃快照」不变量——
  // durable store 的重启打断行（pending-recovery）曾被折成「进行中」+ 690h 时钟。
  nodeCheck('bg-panel-active-liveness', 'check-bg-panel-active-liveness'),
  // 附件持久化批（2026-11-18 P0「我发送出去的文件过一会还是会出现这种失效的问题」）：
  // 用户附件落盘身份 / 读取面授权键 / attJson 延迟求值 / footer 下载键四条链的源码闸
  // （端到端回归见 tests/attachment-persistence.spec.mjs，需真实例）。
  nodeCheck('attachment-persistence', 'check-attachment-persistence'),
  // 设置页结构治理批（2026-11-18）：栏目名去重（section 头 vs 卡内标题逐对核）+
  // 按钮形态统一（退出 / 后台智能体恢复·停 登记进设置页动作族；按钮规则禁字面量几何）。
  nodeCheck('settings-section-dedupe', 'check-settings-section-dedupe', ['static']),
  nodeCheck('settings-button-uniform', 'check-settings-button-uniform', ['static']),
  // 统一图标钮批（2026-11-26 18:40 作者令「为什么重置按钮有些不统一」）：语义→图标
  // 单一映射 + 四个消费面（行右槽恢复/删除、设置面重置/段删除、管理面停止/重试、
  // 一键恢复）登记 data-nf-ic + 族块零字面量 + 尺寸两档 + 无障碍。口径表见
  // .stand/tmp/button-unify-20261126/DESIGN.md。
  nodeCheck('icon-button-family', 'check-icon-button-family'),
  ...[
    ['js-types', 'check-js-types'], ['ime', 'check-ime-guard'],
    ['component-contract', 'check-component-contract'], ['takeover-identify', 'check-takeover-identify'],
    ['design-spec', 'check-design-spec-sync'], ['prompt-source', 'check-prompt-single-source'],
    ['prompt-imports', 'check-prompt-catalog-imports'],
    // 统一出站网络层 阶段 0a（2026-12-01）：出站连接构造面静态闸——命中只许在
    // nebflow/net/，其余走具名豁免清单（棘轮：陈旧豁免项同判红）。独立脚本路线
    // （scala-layers 边收集只认 nebflow.* import，不覆盖本语义）；判据与豁免台账
    // 见 scripts/check-outbound-net.mjs 头注。
    ['outbound-net', 'check-outbound-net', { argv: [process.execPath, 'scripts/check-outbound-net.mjs', '--strict-empty'] }], ['windowless-win', 'check-windowless-win'],
    ['cross-platform', 'check-cross-platform'],
    ['provider-models', 'check-provider-modellist'],
    ['local-coupling', 'check-local-coupling'], ['tag-format', 'check-tag-format'],
    ['evidence-manifests', 'check-evidence-manifests'], ['scala-layers', 'check-scala-layers'],
    // Scala PascalCase 工具命名门禁（2026-12-07 作者裁定）：内置工具、Ask/GitViz 工具与自研 MCP 工具
    // 必须使用 PascalCase（^[A-Z][A-Za-z0-9]*$），禁止新增 snake_case / kebab-case；
    // 历史遗留非 PascalCase 冻结在 scripts/tool-naming-exemptions.json（只减不增）。
    ['tool-naming', 'check-tool-naming'],
    ['dispatcher-seal', 'check-dispatcher-seal'],
    // dispatcher 重设计 P0「抽件」外壳闸（2026-11-19）：只断言子会话原语的
    // 抽取面 + 单源（行为断言在 Scala 行为闸 SubagentPrimitiveSpec.scala）。
    ['subagent-primitives', 'check-subagent-primitives'],
    // dispatcher 重设计 P1「放开原语可见性」外壳闸（2026-11-19）：只断言复用面
    // 五个成员恰好放宽为 `private[core]` + 本节点零新读者（行为件另派）。
    ['subagent-primitive-visibility', 'check-subagent-primitive-visibility'],
    // boot 复活只留手动腿（作者令 2026-11-19 10:39「boot 还是手动吧」；延续
    // 2026-11-06 20:36「不自动恢复、不通知」令）：四个 boot 调用点必须读
    // Defaults.RestartRecoveryManual（缺省手动），不得写死 manual 字面量；收殓腿
    // 零通知；手动腿（ManualRevival + REST 臂）必须在场。改回开启（自动）即红。
    ['boot-revival-manual', 'check-boot-revival-manual'],
    ['delegate-mode-slot', 'check-delegate-mode-slot'],
    ['perm-presentation', 'check-perm-presentation'],
    ['permission-gate', 'check-permission-gate'],
    // ask 写面收窄闸：ask 身份只能编辑它绑定的那份文档。
    ['ask-write-scope', 'check-ask-write-scope'],
    // kill-gate 静态门禁（kill-gate 变更 P1，2026-12-12；design §2.2 L-2/L-3）：
    // 破坏性原语只准持票调用，调用面文件清单是棘轮（openspec/kill-gate-primitives.json），
    // `lifecycle` 只给无授权人的收尾腿（cause 是封闭枚举、检测器文件禁用），判官票只由
    // KillGate 签发。负控见 scripts/tests/check-kill-gate.test.mjs。
    ['kill-gate', 'check-kill-gate'],
  ].map(([name, script, options]) => nodeCheck(name, script, ['static'], options)),
  // 审批卡三要素前端闸；负控验证断言有效。
  { name: 'perm-card-detail', profiles: ['frontend'], timeoutMs: 180_000,
    argv: [process.execPath, 'tests/perm-card-detail.spec.mjs'] },
  // 动态头像解析器闸（2026-12-19）：真 Chromium + 桩验证唯一解析器 resolveBotAvatar ——
  // 静态形象地址可取（static.png?v=）、旧 Bot 回落 idle 首帧、版本变缓存失效（声明重取 +
  // 新 ?v= 探针不复用）、优先级（动态 > 上传图 > 身份标识）。取代旧 pet-avatar-cache.spec.mjs。
  { name: 'bot-avatar-resolve', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/bot-avatar-resolve.spec.mjs'] },
  // 会话列表动态头像 + 像素头像尺寸统一闸（2026-12-23 IMG_2887 批）：设备作用域下
  // 精灵表/static.png 请求必须带 ?device=（Image 探测绕过 fetch 拦截器的路由缺口）、
  // 40px 列表槽位动态头像真实播帧、两条像素腿（上传 PNG 裁剪归一 / 身份标识 SVG 内容
  // viewBox）内容占比统一 ≈7/8、照片零改动。负控 = 还原旧定边距 viewBox 必红。
  { name: 'convlist-dynamic-avatar-pixel-unify', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/convlist-dynamic-avatar-pixel-unify.spec.mjs'] },
  { name: 'tooling-lint', profiles: ['static'], timeoutMs: 120_000,
    argv: [process.execPath, 'node_modules/eslint/bin/eslint.js', 'eslint.config.mjs',
      'scripts/check-js-types.mjs', 'scripts/run-checks.mjs', 'scripts/check-sdd.mjs', 'scripts/check-openspec.mjs', 'scripts/check-message-item-unify.mjs',
      // 前端设计要求批（2026-11-18）：三条新闸与它们的共享判定库同受 lint 覆盖。
      'scripts/check-ui-structure.mjs', 'scripts/check-copy-budget.mjs', 'scripts/check-button-source.mjs',
      // 写时复制 M1 闸（2026-11-19）：新闸本体同受 lint 覆盖。
      'scripts/check-wt-cow.mjs',
      // 格式腿执行器（2026-12-23 格式门批）：闸本体同受 lint 覆盖。
      'scripts/check-scalafmt.mjs',
      // 差异面设计单源闸（2026-12-16）：闸本体同受 lint 覆盖（单测在 scripts/tests/）。
      'scripts/check-diff-design-single-source.mjs',
      // dock 悬浮批（2026-11-21，第 9 道设计闸）
      'scripts/check-mobile-dock-float.mjs',
      'scripts/lib/', 'scripts/tests/'] },
  // 2026-12-17 实测：84 个 *test.mjs（577 用例）本机整跑 ~117s，距 120s 上限仅余数秒 ⇒
  // 负载稍高即被 run-checks 误判 timeout。按实测值放宽到 240s（同 mobile-top-chrome-runtime 先例）。
  { name: 'script-tests', profiles: ['static'], timeoutMs: 240_000,
    argv: [process.execPath, '--test', ...scriptTests] },
  { name: 'worktree-manifest', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'scripts/check-delivery.py', '--manifest-only'] },
  // Machine-level heavy-work quota (perf batch 2026-12-19): sbt ≤ 2 concurrent,
  // full gate exclusive, pending full blocks new sbt, dead-pid holder recovery.
  { name: 'heavy-quota-tests', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'scripts/tests/test_heavy_quota.py'] },
  // 合并即清树兜底闸（作者裁定 2026-11-19 20:31「合并就清树」；规范面 branch-governance
  // BG-REQ-003 / CONTRIBUTING「Landing rules」）。判据＝已并入整合线（main / feat/base）的
  // 分支仍挂着一棵工作树 ⇒ 红。**为什么单列 `worktree` 档而不是并入 static**：这条判的是
  // 本机工作树存量（2026-11-19 读数：181 棵链接工作树，其中 41 棵已并入却仍挂着），
  // 存量回收前它在本机恒红；放进 static 会让任何开发机的静态档长红，把真正的代码红淹掉。
  // CI/托管主检出没有链接工作树 ⇒ 无对象可判 ⇒ PASS（见脚本头注释的退出码策略）。
  // 存量清完可提级并入 static —— 那是一行改动，由作者决定。
  { name: 'worktree-cleanup', profiles: ['worktree'], timeoutMs: 120_000,
    argv: [process.execPath, 'scripts/check-worktree-cleanup.mjs'] },
  { name: 'cli-logo', profiles: ['static'], timeoutMs: 150_000,
    argv: [PYTHON, '-B', 'scripts/check-logo-matrix.py'] },
  { name: 'cli-logo-tests', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'scripts/tests/test-cli-banner-payload.py'] },
  // 2026-11-19 普查收编批：三个 python 单测此前谁都不跑（check:commit-attribution
  // 只在 CI 跑脚本本体、其单测连 CI 也没跑）。这里按名注册为 static 档闸。
  { name: 'release-branch-routing', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'tests/release-branch-routing.test.py'] },
  { name: 'commit-attribution-tests', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'scripts/tests/commit-attribution.test.py'] },
  { name: 'visual-report-paths-tests', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'scripts/tests/test-visual-report-paths.py'] },
  { name: 'doc-figures-tests', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'scripts/tests/test-check-doc-figures.py'] },
  { name: 'stand-wt-tests', profiles: ['static'], timeoutMs: 120_000,
    argv: [PYTHON, '-B', 'scripts/tests/test_stand_wt.py'] },
  // 隔离启动守卫（panel-glass-align 落支批 2026-11-20 残差移植）：本仓的隔离跑法全靠
  // 约定（--home / 环境变量 / JVM 属性三处必须同指一个隔离根），漏一处就把日志与数据
  // 写进生产 ~/.stand 而无人发现。该守卫在 Java（进而 Logback）启动前拒掉越界组合，
  // 单测覆盖四类拒绝面；不注册则等于没有这道闸。
  { name: 'isolated-java-launch-tests', profiles: ['static'], timeoutMs: 120_000, envSkip: true,
    argv: [PYTHON, '-B', 'scripts/tests/test-isolated-java-launch.py'] },
  // 写时复制建树 M1 闸（workspace-compute R1a，作者令 2026-11-19）。envSkip：非 darwin
  // 下 clonefile(2) 不存在，闸以退出码 2 显式 SKIP 并打印原因 —— 记 SKIP 而不是 PASS。
  // 判据与负控口径见脚本文件头（①②③④ + 三条回退面；STAND_WT_DEGRADE 为负控开关）。
  { name: 'wt-cow', profiles: ['static'], timeoutMs: 600_000, envSkip: true,
    argv: [process.execPath, 'scripts/check-wt-cow.mjs'] },
  // 写时复制后端的单元测试（种子索引、回退原因枚举、中断恢复），与 stand-wt 单测同档。
  { name: 'stand-wt-cow-tests', profiles: ['static'], timeoutMs: 300_000, envSkip: true,
    argv: [PYTHON, '-B', 'scripts/tests/test-stand-wt-cow.py'] },
  // 微信侧车单测（九个 *.test.mjs）按目录点名收集，防目录新增文件漏跑。
  { name: 'weixin-sidecar-tests', profiles: ['static'], timeoutMs: 180_000,
    argv: [process.execPath, '--test', ...weixinTests] },
  // delegate-chain-throttle：顶层用 vm.SourceTextModule，必须带 --experimental-vm-modules，
  // 否则纯 node 跑出 TypeError: vm.SourceTextModule is not a constructor（runner 旗标问题，
  // 不是测试缺陷）。
  { name: 'delegate-chain-throttle', profiles: ['static'], timeoutMs: 120_000,
    argv: [process.execPath, '--experimental-vm-modules', 'tests/delegate-chain-throttle.test.mjs'] },
  // delegate-chain-bulk-load（重启重连风暴修复批 2026-11-21）：锁住「一轮刷新 = 1 行面
  // + 1 批量摘要 + 有预算的详情腿」「缓存复用（同 TTL 窗内不重放）」「稳态重连零详情
  // 请求」「429 退避不成紧循环」四条不变量。不注册 = 这条事故防线等于没有闸。
  // 与上面同因：顶层用 vm.SourceTextModule ⇒ 必须带 --experimental-vm-modules。
  { name: 'delegate-chain-bulk-load', profiles: ['static'], timeoutMs: 120_000,
    argv: [process.execPath, '--experimental-vm-modules', 'tests/delegate-chain-bulk-load.test.mjs'] },
  // bg-fetch-gate（#5213 删除 provider / 换模型卡顿，2026-12-17）：锁后台并发闸 ≤2、
  // 超时释放槽位、用户请求不进后台队列、关键后台调用点走 bgFetch（防同源 6 连接再被
  // 链接预览/额度探测/链镜像/图谱吃光，把设置操作挤在浏览器队尾）。
  { name: 'bg-fetch-gate', profiles: ['static'], timeoutMs: 120_000,
    argv: [process.execPath, '--test', 'tests/bg-fetch-gate.test.mjs'] },
  // 未读计数单源（fix/unread-count-unify 独立审查 2026-11-20）：该支的实现在内核抽取批
  // （2026-11-18）之后已被 base 完整吸收（unreadCount.js 同字节、utils.rec.unreadRows、
  // askDialog.settleCol 同式），唯独验收件仍锚在已搬空的 askDock.js ⇒ 长期红着没人跑、
  // 也没注册成闸。本处补两件：把断言重锚到 askDialog.js 的 settleCol（同一份源码切片，
  // 无二次书写），并把这条测试注册进 static 档 —— 不注册就等于没有这道闸。
  { name: 'unread-count', profiles: ['static'], timeoutMs: 120_000,
    argv: [process.execPath, '--test', 'tests/unread-count.test.mjs'] },
  // 录音面板前端真渲染覆盖（2026-12-16 缺口补齐批）：电脑端入口/侧栏（引擎胶囊/搜索/
  // 直录/导入/项目选择器）、文稿页逐句跳播起点、说话人卡与声纹窗不露技术参数（阈值/
  // 模型/维度）；手机端工作台行/列表/详情/直录/项目选择器/说话人底卡。静态树桩零端口。
  { name: 'recording-panel-ui', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/recording-panel-ui.spec.mjs'] },
  // 录音 UI 改版（作者 2026-12-19 样机验收 → B 批实现）：手机列表默认/左滑三钮/行内确认/
  // 直录锁/文稿悬浮胶囊/底部卡动作区/长按原位菜单 + 桌面卡片盒/hover ⋯/右键菜单/重命名卡/
  // 横拖三钮/删除确认卡/文稿转发 FAB；把样机 audit 口径（几何 + 对比度 ≥4.0）落成断言。
  { name: 'recording-ui-redesign', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/recording-ui-redesign.spec.mjs'] },
  // provider-delete-feedback（#5213，2026-12-17）：真浏览器 + 路由拦截（投影 GET 拖慢 4s、
  // WS 回执晚到 1.2s）断言删除 provider 立刻可见消失 + 成功/失败均有反馈、拒绝时回滚，
  // 且 WS updateConfig 带 requestId；同时锁住「不得回到先等投影刷新才反馈」的老路。
  { name: 'provider-delete-feedback', profiles: ['frontend'], timeoutMs: 240_000,
    argv: [process.execPath, 'tests/provider-delete-feedback.spec.mjs'] },
  // 会话窗四类实体对齐批（session-window-parity-20261219，承接 #4762）：真 web 树 +
  // route/WS 桩（零后端/零端口/零生产数据）断言四窗（Bot/好友/群/设备）消息行·气泡·footer·
  // 附件卡一致、四类真实头像 36px 槽、设备跳转键、头像点击资料面板、代发 footer 真实 Bot 头像；
  // 静态钉子 = scripts/tests/session-window-parity.test.mjs（scripts/tests 目录自动收集）。
  { name: 'session-window-parity', profiles: ['frontend'], timeoutMs: 300_000,
    argv: [process.execPath, 'tests/session-window-parity.spec.mjs'] },
  nodeCheck('sdd', 'check-sdd', ['static']),
  nodeCheck('sdd-changed', 'check-sdd', ['sdd-changed']),
  // 格式腿（2026-12-23 格式门批）：交付方自报「全绿」却从未跑过 scalafmtCheckAll
  // （此前只有 CI 与合并列车查）⇒ static 档收编 scalafmtCheckAll，判据与 Makefile
  // fmt-check / CI 合并列车同命令。sbt 启动是本档最重的一条腿故垫底执行；经
  // scripts/check-scalafmt.mjs 执行器跑（Windows 下 sbt 是 sbt.bat 须 shell 解析 +
  // sbt 缺席环境退出码 2 ⇒ envSkip 记 SKIP，不假红不假绿；依赖同批 .scalafmt.conf
  // 除名 project.git，否则 Windows 上 git 清单引号 CJK 路径直接崩）。
  { name: 'scalafmt', profiles: ['static'], timeoutMs: 600_000, envSkip: true,
    argv: [process.execPath, 'scripts/check-scalafmt.mjs'] },
];

export function selectChecks(profile, base, manifestTmp) {
  // `worktree` 是本机工作树生命周期档（worktree-cleanup）：显式 --profile worktree 才跑，
  // 不进 static/frontend —— 它的红是本机存量事实，不是代码缺陷（见该闸上的注释）。
  if (!['static', 'frontend', 'sdd-changed', 'worktree'].includes(profile)) throw new Error(`Unknown profile: ${profile}`);
  if (profile === 'sdd-changed' && !base) throw new Error('sdd-changed requires an explicit --base');
  if (profile !== 'sdd-changed' && base) throw new Error('--base is only valid with sdd-changed');
  if (manifestTmp && (profile !== 'static' || !isAbsolute(manifestTmp))) throw new Error('--manifest-tmp requires an absolute path and the static profile');
  return CHECKS.filter(check => check.profiles.includes(profile)).map(check => ({
    ...check, argv: [...check.argv, ...(base ? ['--base', base] : []),
      ...(manifestTmp && check.name === 'worktree-manifest' ? ['--tmp', manifestTmp] : [])],
  }));
}

// Each POSIX child owns its process group; never signal the caller's group.
async function terminateTree(child) {
  if (!Number.isInteger(child?.pid) || child.pid <= 1 || child.pid === process.pid) return;
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    return;
  }
  await new Promise((resolveCleanup, rejectCleanup) => {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', shell: false });
    const timer = setTimeout(() => {
      killer.kill();
      rejectCleanup(new Error('Process-tree cleanup timed out'));
    }, 5000);
    killer.once('error', error => { clearTimeout(timer); rejectCleanup(error); });
    killer.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolveCleanup();
      else rejectCleanup(new Error(`Process-tree cleanup failed: taskkill exit ${code}`));
    });
  });
}

export async function runCheck(check, { cwd = ROOT, log = console.log } = {}) {
  if (!Array.isArray(check.argv) || !check.argv.length || !check.argv.every(arg => typeof arg === 'string') ||
      !Number.isFinite(check.timeoutMs) || check.timeoutMs <= 0) throw new Error('Invalid check declaration');
  const start = performance.now();
  log(`START ${check.name}`);
  return new Promise(resolveResult => {
    let timedOut = false;
    let interrupted;
    let failure;
    let child;
    let timer;
    let heartbeat;
    let finished = false;
    let stopping = false;
    let cleanup;
    const finish = async (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      await cleanup;
      process.removeListener('SIGINT', onInterrupt);
      process.removeListener('SIGTERM', onTerminate);
      const elapsedMs = Math.round(performance.now() - start);
      // 没有「跳过」这一档：任何非零退出（含规范面缺失的退出码 2）都是失败的检查；
      // 仅显式声明 `envSkip: true` 的平台专属闸在返回退出码 2 时记 SKIP。
      const skipped = Boolean(check.envSkip && !failure && !timedOut && !interrupted && !signal && code === 2);
      const ok = skipped || (!failure && !timedOut && !interrupted && !signal && code === 0);
      const reason = interrupted ?? (timedOut ? 'timeout' : failure ? failure.message : signal ? `signal ${signal}` : skipped ? 'envSkip exit 2' : `exit ${code}`);
      log(`${skipped ? 'SKIP' : ok ? 'PASS' : 'FAIL'} ${check.name} (${elapsedMs}ms; ${reason})`);
      resolveResult({ name: check.name, ok, skipped, code, signal, interrupted, timedOut, error: failure?.message, elapsedMs });
    };
    const stop = () => {
      if (stopping || finished) return;
      stopping = true;
      cleanup = terminateTree(child).catch(error => { failure = error; });
      // Do not wait forever for close, even if inherited descriptors stay open.
      void cleanup.then(() => finish(null, interrupted ?? 'SIGKILL'));
    };
    const onInterrupt = () => { interrupted = 'SIGINT'; stop(); };
    const onTerminate = () => { interrupted = 'SIGTERM'; stop(); };
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);
    try {
      const winNpm = process.platform === 'win32' && check.argv[0] === 'npm';
      child = spawn(winNpm ? 'npm.cmd' : check.argv[0], check.argv.slice(1), {
        cwd, stdio: 'inherit', shell: winNpm, detached: process.platform !== 'win32',
      });
    } catch (error) {
      failure = error;
      void finish(null, null);
      return;
    }
    child.once('error', error => { failure = error; });
    child.once('close', (code, signal) => { void finish(code, signal); });
    timer = setTimeout(() => {
      timedOut = true;
      log(`TIMEOUT-DIAG ${check.name} elapsedMs=${Math.round(performance.now() - start)} coldStartMs=${coldStartDiag.launchMs ?? 'n/a'} coldStartNote="${coldStartDiag.note}" heavy="${heavyQuotaSnapshot()}"`);
      stop();
    }, check.timeoutMs);
    heartbeat = setInterval(() => log(`RUNNING ${check.name} (${Math.round(performance.now() - start)}ms)`), 15_000);
  });
}

export async function main(args = process.argv.slice(2)) {
  let profile = 'static';
  let base;
  let manifestTmp;
  let list = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--list' || arg === '--dry-run') list = true;
    else if (arg === '--profile' || arg === '--base' || arg === '--manifest-tmp') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      if (arg === '--profile') profile = value;
      else if (arg === '--base') base = value;
      else manifestTmp = value;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  const checks = selectChecks(profile, base, manifestTmp);
  if (list) {
    for (const check of checks) console.log(`${check.name}: ${JSON.stringify(check.argv)} (timeout ${check.timeoutMs}ms)`);
    return 0;
  }
  // Record browser cold-start cost before the frontend gate starts (best-effort).
  if (profile === 'frontend') {
    await probeColdStart();
    console.log(`COLD-START-BASELINE profile=frontend coldStartMs=${coldStartDiag.launchMs ?? 'n/a'} heavy="${heavyQuotaSnapshot()}"`);
  }
  let failures = 0;
  for (const check of checks) {
    const result = await runCheck(check);
    if (result.interrupted) return result.interrupted === 'SIGINT' ? 130 : 143;
    if (!result.ok) failures++;
  }
  console.log(`${profile}: ${checks.length - failures}/${checks.length} checks passed`);
  return failures ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    console.error(`Checks ERROR: ${error.message}`);
    process.exitCode = 2;
  });
}
