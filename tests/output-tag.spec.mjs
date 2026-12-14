// output-tag.spec.mjs — <report> 用户可见块验收（output 块语法批，作者令
// 2026-10-31 16:13；16:16 修订：标签式 <report>…</report>，非 ```output 围栏）。
// 设计稿：docs/design/20261030_human-readable-presentation.zh-CN.md §11。
//
// 🔴 2026-12-14 测试债对齐批（#4770 登记 33 条 + zero-report Z1–Z4 合成一单）：
//   基线实跑 = **32 条红**（登记 33 对不上，以实数为准；分布见各段头注）。
//   对齐口径 = 现行裁定，不为绿改产品；每条断言的改动依据写在行/段头注：
//   · 纪律面判据单点 = outputTag.isReportDisciplineFace（outputTag.js）：会话身份
//     > 帧戳（2026-12-13 二批）+ temp 与根会话同口径（2026-12-14 三批，合并提交
//     4365d179 已在 feat/base）。会话身份两路：清单行 agentName==='Nebula'
//     （rootName.isRootAgentSession）或 sessionKind==='temp'
//     （rootName.isTempSessionRow）；非根非 temp 只有服务端**明示**戳 true 才
//     纪律面（判据 ②）。真机落盘行戳恒 false（AgentActor.stampSourceIdentity），
//     夹具历史行照真机形态带 isRoot:false 或缺席。
//   · 主窗零块角标批（作者裁定 2026-12-14「主窗零块角标可点开」）：#chat 历史腿
//     不立过程摘要行，纯零块轮补立角标（turnGroup.buildMainZeroTurnBadges）；
//     主窗角标 = 仅零块换面 toggle（turnGroup.bindHeaderToggle #chat 分支）——
//     report 泡外观零改动、过程行不揭（主窗无过程抽屉）。原 R2 的「点角标 ⇒
//     report 原文全量 + 思考揭开」是展示档前的旧主窗契约，已废。
//   · 展示档（分级档 2026-11-22，缺省开）：nf-hide-main-non-report 隐藏零块行 /
//     无块行 / 过程行 / turn-header。
//   · 🔴 续令口径修订（作者两项裁定联动 2026-12-14）：① hiding 档零块角标**不再
//     豁免**——turn-header 一律 display:none（撤 2026-12-14 早批的角标豁免规则），
//     原文入口在过程可见档验证（boot 显式 processVisible=true，作者令不靠缺省档）；
//     ② botMode 壳复原档豁 `:not(.thinking-row)`（在飞切回漏灰泡缺陷修复），本 spec
//     无壳根会话不受该修复影响，R1 补 thinking 行 display:none 断言钉 hiding 档
//     过程行门控。
//   · 管线透明提取（utils.js 根因修复 2026-12-08）：成对 <report> 提取、散标签
//     转义与 opts.report **无关**——无论什么面，裸标签都不再原样透传。
//   · busy+primary 重放契约（historyReplay.js「Restore the buffer, not its
//     visible face」）：在飞重放只复原缓冲（_nfIsRoot/_nfText），可见面由
//     finishAi 收口画；弹窗重放腿（sidebar.resetChatForActiveSession）仍画流式面。
//   · 夹具真机形态：temp 会话行不带 agentName 只带 sessionKind:'temp'（本 spec
//     未用 temp 壳——temp 三腿由 temp-real-shape-three-legs 钉）；根会话行显式
//     agentName='Nebula'；负控非根会话 = 无壳无身份行（无 agentName 无
//     sessionKind）。沿用 #4771「夹具漂回根形态即红」守卫思路（真机形态行守卫）。
//
// 被测真实链路（照 human-face-render.spec.mjs 同一套替身纪律）：
//   · 管线透明面：utils.js renderMarkdownWithMath（源级提取 pass：平衡闸 →
//     占位符 → 恢复渲染；散标签转义字面化；无标签零改动）；
//   · 聊天摘除面：persistence.restoreFromBackendHistory（历史重建 = 冷启动
//     真实面）+ outputTag.js（applyOutputFace 只显块内）+ turnGroup.js
//     （turn-header 角标：主窗仅零块换面 toggle；report 原文面 = 展开原语）。
//
// 判据（对齐后）：
//   R1 摘除：带块纪律面（会话身份判真）正常态只显块内内容；框外正文/思考过程不可见
//   R2 主窗角标 = 仅零块换面：点角标 ⇒ 零块泡切原文、report 泡与思考行不动；
//      report 原文展开以原语断言（主窗不再绑该面）
//   R3 降级：零块旧消息不吞历史（正文留 DOM，可见面按裁定折进角标）
//   R3b 范围（2026-12-13 二批会话身份口径）：① 行戳 false + 根会话身份 ⇒ 照走
//      纪律面（身份纠正错戳）；② 非根会话（bot 壳 / 无壳无身份）⇒ 自由面逐字保留
//   R4 主窗历史腿 header 清点：唯纯零块轮立角标（含块轮不立，外观零改动）
//   R5 管线透明面：标签不现形、内容渲染；散标签字面化不吞文；提取与面无关
//      （不带 opts.report 也提取成对块、转义散标签——2026-12-08 根因修复）
//   R6 亮暗双主题截图：正常态（摘除）+ 展开态（零块原文 / report 语法现形）各 ×2
//   R7 全进程零 console 错误 / 零 pageerror
//   R8 两相渲染面 + 上滑分页腿（原文判据见 R8 段头注）
//   R9 在飞缓冲两条重放腿：replay busy = 只复原缓冲；sidebar busy = 流式面；
//      终相两腿 = 收口面；负控移非根会话（身份>戳后 root 会话里戳 false 推不翻面）
//
// 运行：node tests/output-tag.spec.mjs
// 可选 env：PORT=8181、SHOTS_DIR=<dir>（默认 evidence/20261031_output-tag/shots）

import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installTicketMock } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
// WEB_ROOT 覆写 = 负控腿（拿本 spec 去打**未修**的 web 树，必须触红）。
const WEB_DIR = resolve(process.env.WEB_ROOT || join(ROOT, 'src/main/resources/web'));
const PORT = Number(process.env.PORT || 8181);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS_DIR = process.env.SHOTS_DIR || join(ROOT, 'evidence', '20261031_output-tag', 'shots');
// VIEWPORT_MOBILE=1 ⇒ 390×844 移动口径（R9 移动端证据；默认桌面 1280×900 不变）。
const VIEWPORT = process.env.VIEWPORT_MOBILE === '1' ? { width: 390, height: 844 } : { width: 1280, height: 900 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ─────────────── 夹具消息 ─────────────── */
const OUTER_DETAIL = '机器面细节：完整读数、代码锚、验收过程——框外应被摘除。';
const THINKING_TEXT = '让我先想想从哪下手……（思考过程，默认折叠）';
const OUTPUT_TEXT = [
  '我先看了下链路，问题找到了。',
  '',
  '<report>',
  '改好了，登录缓存的失效 bug 已修复。',
  '',
  '动了 src/login.ts 一个文件，42 个测试全过，不用你动手。',
  '</report>',
  '',
  OUTER_DETAIL,
].join('\n');
const LEGACY_TEXT = '这是一条没有 report 块的老消息：全文都应该照常可见，一个字不摘。';
// 会话身份对照行（R3b①）：行戳 isRoot:false = 真机落盘形态（AgentActor 戳不落盘，
// 实拍根会话行恒 false）。纪律面判据走**会话身份**（清单行 agentName='Nebula'），
// 行戳错否被身份纠正（2026-12-13 二批判据①）——本行在同一根会话里照走纪律面。
const NONROOT_TEXT = [
  '子会话过程叙述不应被摘除。',
  '<report>',
  '子会话里的 report 块对非 root 面是普通文本。',
  '</report>',
  '子会话结尾说明。',
].join('\n');
const OUTPUT_ONLY_TEXT = [
  '<report>',
  '结论先行：只包了一块，没有思考过程的一轮。',
  '</report>',
  '',
  OUTER_DETAIL,
].join('\n');
// 主窗历史腿夹具（R1/R2/R3/R4 共用；R2d 过程可见档腿复用同一份——续令 2026-12-14
// 提取为常量）。行戳 isRoot:false = 真机落盘形态（见 R1 段头注）。
const OT_HISTORY = [
  { type: 'user', text: '帮我修登录缓存', timestamp: Date.now() - 30000 },
  { type: 'ai', text: OUTPUT_TEXT, thinking: THINKING_TEXT, terminal: true, durationMs: 4200, model: 'stub-x', isRoot: false, timestamp: Date.now() - 26000 },
  { type: 'user', text: '这条是老消息', timestamp: Date.now() - 20000 },
  { type: 'ai', text: LEGACY_TEXT, terminal: true, durationMs: 800, model: 'stub-x', isRoot: false, timestamp: Date.now() - 19000 },
  { type: 'user', text: '再试一轮', timestamp: Date.now() - 10000 },
  { type: 'ai', text: OUTPUT_ONLY_TEXT, terminal: true, durationMs: 600, model: 'stub-x', isRoot: false, timestamp: Date.now() - 9000 },
  { type: 'user', text: '子会话给个进度', timestamp: Date.now() - 5000 },
  { type: 'ai', text: NONROOT_TEXT, terminal: true, durationMs: 300, model: 'stub-x', isRoot: false, timestamp: Date.now() - 4000 },
];

/* ─────────────── 静态服务（真 web/ 树；自有端口） ─────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
};
const webServer = createServer((req, res) => {
  const u = new URL(req.url, BASE);
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => webServer.listen(PORT, '127.0.0.1', r));

/* ─────────────── 应用引导 ─────────────── */
// SW 桩（真机形态批对齐：_chat-face-harness.bootChat 同款）：SW 自身 context 的
// /api/static-manifest 拉取绕过 page.route（SW fetch 不走页面拦截），打到本静态
// 服务上必 404 ⇒ R7/R8/R9「零异常」腿吃环境噪声。登记产物不是产品缺陷（app 对
// 404 静默回落），是夹具环境缺口 —— 桩掉注册（ready 永悬 ⇒ syncAssetConfigToSw
// 不跑），与 40+ 存量 chat-face spec 同一纪律。
const SW_STUB = () => {
  localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
  localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
  if (navigator.serviceWorker) {
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
  }
};

async function boot(browser, { processVisible } = {}) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(SW_STUB);
  if (processVisible) {
    // 过程可见档（续令 2026-12-14 作者令：需要本档的用例显式开，不靠缺省档）——
    // key('mainNonReport') = 'nebflow_mainNonReport'（branding.js），'1' = 显式开；
    // applyMainDisplayPreferences 模块加载时读它 ⇒ 页面不带 nf-hide-main-non-report。
    await ctx.addInitScript(() => localStorage.setItem('nebflow_mainNonReport', '1'));
  }
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(String(m.text()).slice(0, 300)); });
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/agents/**', (r) => r.fulfill({ json: {} }));
  await installTicketMock(page);
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') {
        return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    // 根会话身份 = 清单行 agentName='Nebula'（真机形态批：根会话用例显式带根身份，
    // 不吃缺省）。纪律面判据单点读这份清单事实（rootName.isRootAgentSession）。
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: 'T', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#activity-bar', { timeout: 20000, state: 'attached' });
  await page.evaluate(() => {
    document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove());
    document.documentElement.classList.remove('ui-init');
  });
  await sleep(500);
  return { ctx, page, pageErrors, consoleErrors };
}

/** 真机形态行守卫（#4771 思路，漂回根形态即红）：读 state.sessions 清单行，
 *  断言身份事实与期望逐键相等（缺键 = 无键，不是 null 值）。 */
const sessionRowShape = (page, { agentName }) => page.evaluate(async (want) => {
  const st = (await import('/js/state.js')).default;
  const meta = (st.sessions || []).find((s) => s && s.id === st.activeSessionId) || {};
  return {
    hasAgentName: 'agentName' in meta,
    agentName: meta.agentName === undefined ? null : String(meta.agentName),
    sessionKind: meta.sessionKind === undefined ? null : String(meta.sessionKind),
    want,
  };
}, { agentName });

/* ─────────────── 断言 ─────────────── */
let failed = 0;
const ok = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failed++;
};

const browser = await chromium.launch();
try {
  const { page, pageErrors, consoleErrors } = await boot(browser);

  // 真机形态行守卫：根会话清单行必须显式带 agentName='Nebula'（漂回缺省假根 /
  // 漂成无身份行即红——纪律面判据读的就是这份清单事实）。
  const rootShape = await sessionRowShape(page, { agentName: 'Nebula' });
  ok(rootShape.hasAgentName === true && rootShape.agentName === 'Nebula' && rootShape.sessionKind === null,
    `R0 守卫 根会话清单行 = agentName:'Nebula' 且无 sessionKind（实读 ${rootShape.agentName}/${rootShape.sessionKind}）`);

  // 历史重建（真实链路：buildHistoryRow → 升级批 → buildTurnSummariesForHistory）。
  // 行戳 isRoot:false = 真机落盘形态（2026-12-13 二批实拍：根会话行恒 false）；
  // 纪律面由会话身份判真（判据①身份 > 帧戳），末两条对照行见 R3b 段。
  await page.evaluate((msgs) => {
    window.__otMsgs = msgs;
  }, OT_HISTORY);
  await page.evaluate(async () => {
    const { restoreFromBackendHistory } = await import('/js/persistence.js');
    restoreFromBackendHistory(window.__otMsgs, { scrollToBottom: false });
  });
  await sleep(1200); // 等 rAF 升级批把 output 面渲上

  // ── R1 摘除：带块纪律面（会话身份判真）正常态只显块内 ──
  // 对齐注：判据从「行戳 isRoot:true」改为「会话身份」单点（2026-12-13 二批）——
  // 夹具行戳翻成真机 false 后本组断言不变，正是「身份纠正错戳」的回归钉。
  const r1 = await page.evaluate((outer) => {
    const chat = document.getElementById('chat');
    const bubbles = Array.from(chat.querySelectorAll('.bubble.ai:not(.thinking-bubble)'));
    const faced = bubbles.filter((b) => b.dataset.nfOutput === '1');
    if (!faced.length) return { faced: 0 };
    const b = faced[0];
    return {
      faced: faced.length,
      innerVisible: b.textContent.includes('改好了，登录缓存的失效 bug 已修复'),
      outerStripped: !b.textContent.includes(outer),
      tagsInvisible: !b.textContent.includes('<report>'),
      thinkingTucked: !!chat.querySelector('.row.thinking-row.nf-tucked'),
      thinkingDisplay: (() => {
        const t = chat.querySelector('.row.thinking-row');
        return t ? getComputedStyle(t).display : null;
      })(),
    };
  }, OUTER_DETAIL);
  ok(r1.faced >= 2, `R1 output 面盖章（data-nf-output 泡=${r1.faced}，期望 ≥2）`);
  ok(r1.innerVisible === true, 'R1 块内内容可见');
  ok(r1.outerStripped === true, 'R1 框外正文摘除（不可见）');
  ok(r1.tagsInvisible === true, 'R1 正常态标签语法不现形');
  ok(r1.thinkingTucked === true, 'R1 思考行保持折叠（过程摘除面）');
  ok(r1.thinkingDisplay === 'none', `R1 hiding 档思考行 display:none（过程行门控，实读=${r1.thinkingDisplay}；壳复原档续令起不掀思考行——本例无壳，chat.css 直读）`);

  // ── R2 主窗角标 = 仅零块换面（主窗零块角标批 · 作者裁定 2026-12-14）──
  // 对齐注（基线红 3 条：展开态原文全量 / raw-pre / 思考行揭开）：主窗历史腿的
  // 角标已被裁定重做成「仅零块换面」——buildMainZeroTurnBadges 只给纯零块轮立
  // 角标，bindHeaderToggle 的 #chat 分支点角标只换零块泡（swapZeroFaces），
  // report 泡外观零改动、思考行不揭（主窗无过程抽屉）。旧「点角标 ⇒ report 原文
  // 全量 + 思考揭开」的断言写成展示档之前的旧主窗契约 ⇒ 全部改写：
  //   · 点角标 = 零块泡切原文（raw pre）↔ 收回，report 泡与思考行恒不动；
  //   · report 原文展开机制本体以**原语**断言（setOutputExpanded；主窗不绑该面，
  //     绑点在非主窗聊天面——report-tier-face R2 同款「原语断言展开机制本体」口径）。
  // 🔴 续令隐藏档口径修订（作者裁定 2026-12-14）：hiding 档零块角标**不再豁免**
  // turn-header 隐藏 ⇒ 缺省 boot（hiding 档）下角标随档收起（display:none 不出现），
  // 点开交互不可达；盖章与 toggle 绑定仍无档依赖（JS 不动）。原文入口（可见 +
  // 点击换面）挪到过程可见档 = R2d（独立 boot 显式 processVisible，不靠缺省档）。
  const r2a = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    const header = chat.querySelector('.turn-header');
    if (!header) return { header: false };
    const zero = chat.querySelector('.bubble.ai[data-nf-zero-output]');
    const zeroRow = zero ? zero.closest('.row') : null;
    const faced = chat.querySelector('.bubble.ai[data-nf-output]');
    const thinking = chat.querySelector('.row.thinking-row');
    return {
      header: true,
      zeroBadge: header.dataset.nfZeroBadge === '1',
      badgeHidden: getComputedStyle(header).display === 'none',
      zeroFolded: !!zero && zero.hidden === true,
      zeroCount: chat.querySelectorAll('.bubble.ai[data-nf-zero-output]').length,
      zeroRowCollapsed: !!zeroRow && getComputedStyle(zeroRow).display === 'none',
      reportUntouched: !!faced && !faced.classList.contains('nf-output-raw') &&
        faced.textContent.includes('改好了，登录缓存的失效 bug 已修复') && !faced.textContent.includes('<report>'),
      thinkingTucked: !!thinking && thinking.classList.contains('nf-tucked'),
      thinkingDisplay: thinking ? getComputedStyle(thinking).display : null,
    };
  });
  ok(r2a.header === true, 'R2 主窗角标在 DOM（纯零块轮的补立角标；盖章/绑定无档依赖，续令不动 JS）');
  ok(r2a.zeroBadge === true, 'R2 角标携 nf-zero-badge 标（仅零块 toggle 单点盖章保留）');
  ok(r2a.badgeHidden === true, `R2 hiding 档角标随档收起（display:none 不出现——续令隐藏档口径，实读档=${r2a.zeroCount} 角标）`);
  ok(r2a.zeroFolded === true, 'R2 零块正文默认折进角标（DOM 级折叠与显示档无关）');
  ok(r2a.zeroRowCollapsed === true, 'R2 hiding 档零块行整行收起（展开入口随档不可达）');
  ok(r2a.reportUntouched === true, 'R2 report 泡外观零改动（块内照旧，不随档变）');
  ok(r2a.thinkingTucked === true && r2a.thinkingDisplay === 'none', 'R2 思考行折起且 hiding 档 display:none（过程行门控，续令壳修复不动本例）');
  // report 原文展开原语（机制本体）：主窗不再绑点击链，原语仍在并被
  // swapOutputFaces 消费（非主窗聊天面的角标走它）。收回态复原。
  const r2c = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    const faced = chat.querySelector('.bubble.ai[data-nf-output]');
    if (!faced) return { found: false };
    const outer = '机器面细节';
    const before = !faced.classList.contains('nf-output-raw');
    // 动态 import 展开原语（outputTag.setOutputExpanded）。
    return import('/js/outputTag.js').then(({ setOutputExpanded }) => {
      setOutputExpanded(faced, true);
      const raw = faced.classList.contains('nf-output-raw') &&
        !!faced.querySelector('.nf-output-raw-pre') &&
        (faced.textContent || '').includes('<report>') && (faced.textContent || '').includes(outer);
      setOutputExpanded(faced, false);
      const back = !faced.classList.contains('nf-output-raw') &&
        (faced.textContent || '').includes('改好了，登录缓存的失效 bug 已修复');
      return { found: true, before, raw, back };
    });
  });
  ok(r2c.found === true && r2c.before === true, 'R2 原语腿：report 泡正常态在场（块内-only）');
  ok(r2c.raw === true, 'R2 展开原语 ⇒ 原文全量现形（raw pre，字面 <report> 标签 + 框外正文）');
  ok(r2c.back === true, 'R2 收回原语 ⇒ 回块内-only 渲染');

  // ── R2d 过程可见档（续令 2026-12-14 作者令：原文入口在本档验证，不靠缺省档）──
  // 独立 boot + 同一份 OT_HISTORY：nebflow_mainNonReport='1' ⇒ 页面不带
  // nf-hide-main-non-report ⇒ chat.css 的 hiding 门控整族不生效 ⇒ 角标照常可见，
  // 点角标 = 仅零块换面（raw ↔ fold），report 泡外观零改动，思考行不随角标揭开。
  const pvPage = await (async () => {
    const p = (await boot(browser, { processVisible: true })).page;
    await p.evaluate((msgs) => { window.__otMsgs = msgs; }, OT_HISTORY);
    await p.evaluate(async () => {
      const { restoreFromBackendHistory } = await import('/js/persistence.js');
      restoreFromBackendHistory(window.__otMsgs, { scrollToBottom: false });
    });
    await sleep(1200);
    return p;
  })();
  const r2d = await pvPage.evaluate(() => {
    const chat = document.getElementById('chat');
    const header = chat.querySelector('.turn-header');
    if (!header) return { header: false };
    // 🔴 hidden 先取快照再点（zeroBefore 与点击后的 zero 是同一元素，点击会翻面）。
    const zeroBefore = chat.querySelector('.bubble.ai[data-nf-zero-output]');
    const zeroBeforeHidden = zeroBefore ? zeroBefore.hidden === true : null;
    const badgeVisible = getComputedStyle(header).display !== 'none';
    const tierOn = document.documentElement.classList.contains('nf-hide-main-non-report');
    header.click(); // 展开（仅零块换面）
    const zero = chat.querySelector('.bubble.ai[data-nf-zero-output]');
    const faced = chat.querySelector('.bubble.ai[data-nf-output]');
    const thinking = chat.querySelector('.row.thinking-row');
    const expanded = {
      state: header.dataset.turnState,
      zeroRaw: !!zero && zero.classList.contains('nf-output-raw') && !!zero.querySelector('.nf-output-raw-pre'),
      zeroShown: !!zero && !zero.hidden && (zero.textContent || '').includes('一个字不摘'),
      reportUntouched: !!faced && !faced.classList.contains('nf-output-raw') &&
        faced.textContent.includes('改好了，登录缓存的失效 bug 已修复') && !faced.textContent.includes('<report>'),
      thinkingTucked: !!thinking && thinking.classList.contains('nf-tucked'),
    };
    header.click(); // 收回
    const zero2 = chat.querySelector('.bubble.ai[data-nf-zero-output]');
    return {
      header: true, tierOn, badgeVisible, zeroBeforeHidden, expanded,
      stateBack: header.dataset.turnState,
      zeroRefolded: !!zero2 && zero2.hidden === true && !zero2.classList.contains('nf-output-raw'),
    };
  });
  ok(r2d.header === true, 'R2d 过程可见档角标在 DOM');
  ok(r2d.tierOn === false, 'R2d 过程可见档：页面不带 nf-hide-main-non-report（夹具显式 processVisible）');
  ok(r2d.badgeVisible === true && r2d.zeroBeforeHidden === true, 'R2d 过程可见档角标照常可见 + 零块泡折进角标（角标行为与从前一致）');
  ok(r2d.expanded.state === 'done-expanded', `R2d 点开即展开态（${r2d.expanded.state}）`);
  ok(r2d.expanded.zeroRaw === true && r2d.expanded.zeroShown === true, 'R2d 点开 ⇒ 零块泡切原文纯文本面（raw pre，全文可见）');
  ok(r2d.expanded.reportUntouched === true, 'R2d report 泡外观零改动（仅零块换面：不切原文、块内照旧）');
  ok(r2d.expanded.thinkingTucked === true, 'R2d 思考行不随角标揭开（主窗无过程抽屉）');
  ok(r2d.stateBack === 'done' && r2d.zeroRefolded === true, 'R2d 再点收回 ⇒ 零块泡重新折进角标');
  await pvPage.close();

  // ── R3 降级：零块旧消息不吞历史 ──
  // 对齐注：旧断言「全文照常可见」写成零块折进角标裁定（2026-11-22 裁定 C +
  // 2026-12-14 同口径）之前的面。现行契约 = 正文保留 DOM（不吞历史消息）、可见面
  // 折进角标（盖零块戳、气泡 hidden；展示档下整行收起）。断言改钉戳 + DOM 保留。
  const r3 = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    const rows = Array.from(chat.querySelectorAll('.row.ai'));
    const row = rows.find((r) => (r.textContent || '').includes('老消息'));
    const b = row && row.querySelector('.bubble.ai');
    return {
      count: row ? 1 : 0,
      kept: !!b && b.textContent.includes('一个字不摘'),
      zeroStamped: !!b && b.dataset.nfZeroOutput === '1',
      folded: !!b && b.hidden === true,
      rowCollapsed: !!row && getComputedStyle(row).display === 'none',
    };
  });
  ok(r3.count === 1 && r3.kept === true, 'R3 零块旧消息正文保留 DOM（不吞历史）');
  ok(r3.zeroStamped === true && r3.folded === true, 'R3 零块行盖零块戳并折进角标（可见面按裁定收）');
  ok(r3.rowCollapsed === true, 'R3 展示档缺省态整行收起（零块行缺省不可见）');

  // ── R3b 范围对照（2026-12-13 二批会话身份口径）──
  // 对齐注（基线红 5 条）：旧断言把「非 root」建模成**根会话里的一行行戳 false**
  // 并期望自由面——判据二批起读**会话身份**（> 帧戳），根会话里的行戳 false 被身份
  // 纠正，自由面前提已不成立。改写两路：
  //   ① 本会话（根）：行戳 false + 会话身份判真 ⇒ 照走纪律面（块内-only，零摘除
  //      假象不再存在——这正是二批要修的「错戳」被纠正的正面钉）；
  //   ② 非根会话（bot 壳 + 无壳无身份，各一个独立 boot）：判据两路全假 ⇒ 自由面
  //      逐字保留（框外正文在场、零纪律戳）。真机形态：bot 行 = sessionKind:'bot'
  //      + agentName:'TestBot'；无壳行 = 无 agentName 无 sessionKind（实读
  //      sessions/_index.json 的两类非根形态）。
  const r3b1 = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    const rows = Array.from(chat.querySelectorAll('.row.ai'));
    const row = rows.find((r) => (r.textContent || '').includes('子会话里的 report 块'));
    const b = row && row.querySelector('.bubble.ai');
    return {
      found: !!b,
      faced: !!b && b.dataset.nfOutput === '1',
      innerOnly: !!b && b.textContent.includes('子会话里的 report 块对非 root 面是普通文本。') &&
        !b.textContent.includes('子会话过程叙述不应被摘除。') && !b.textContent.includes('子会话结尾说明。'),
      tagsInvisible: !!b && !b.textContent.includes('<report>') && !b.querySelector('report'),
    };
  });
  ok(r3b1.found === true, 'R3b① 根会话里的行戳 false 对照行在场');
  ok(r3b1.faced === true, 'R3b① 行戳 false 被会话身份纠正 ⇒ 照走纪律面（判据①）');
  ok(r3b1.innerOnly === true, 'R3b① 纪律面块内-only（框外叙述不可见）');
  ok(r3b1.tagsInvisible === true, 'R3b① 零裸标签');

  // ② 非根 bot 会话（独立 boot）：自由面逐字保留。botMode 壳复原档（真机 bot 壳
  // 既有一档，本批未动）下原文泡恒显 —— 框外正文**可见**。
  const botPage = await (async () => {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    await ctx.addInitScript(SW_STUB);
    const p = await ctx.newPage();
    p.setDefaultTimeout(30000);
    await p.route('**/api/**', (r) => r.fulfill({ json: {} }));
    await p.route('**/agents/**', (r) => r.fulfill({ json: {} }));
    await installTicketMock(p);
    await p.routeWebSocket(/\/ws/, (ws) => {
      ws.onMessage((raw) => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m.type === 'getHistory') {
          return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
        }
      });
      ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
      // 非根 bot 真机形态：sessionKind:'bot' + agentName:'TestBot'（两路身份判据
      // 都读不到根/temp 事实）。#main 壳标由守卫后手工补（botMode 只在 botEnabled
      // 时写；harness.bootChat 同款按需补壳）。
      ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-bot', sessionKind: 'bot', agentName: 'TestBot', title: 'B', updatedAt: Date.now() }], activeId: 'sess-bot', folders: [] }));
    });
    await p.goto(BASE + '/index.html');
    await p.waitForSelector('#activity-bar', { timeout: 20000, state: 'attached' });
    await p.evaluate(() => {
      document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove());
      document.documentElement.classList.remove('ui-init');
      const main = document.getElementById('main');
      if (main) main.dataset.sessionKind = 'bot';
    });
    await sleep(500);
    return p;
  })();
  const botShape = await sessionRowShape(botPage, { agentName: 'TestBot' });
  ok(botShape.agentName === 'TestBot' && botShape.sessionKind === 'bot',
    `R3b②守卫 bot 清单行 = agentName:'TestBot' + sessionKind:'bot'（实读 ${botShape.agentName}/${botShape.sessionKind}）`);
  await botPage.evaluate((msgs) => { window.__otMsgs = msgs; }, [
    { type: 'user', text: '子会话给个进度', timestamp: Date.now() - 5000 },
    { type: 'ai', text: NONROOT_TEXT, terminal: true, durationMs: 300, model: 'stub-x', isRoot: false, timestamp: Date.now() - 4000 },
  ]);
  await botPage.evaluate(async () => {
    const { restoreFromBackendHistory } = await import('/js/persistence.js');
    restoreFromBackendHistory(window.__otMsgs, { scrollToBottom: false });
  });
  await sleep(1200);
  const r3b2 = await botPage.evaluate(() => {
    const chat = document.getElementById('chat');
    const rows = Array.from(chat.querySelectorAll('.row.ai'));
    const row = rows.find((r) => (r.textContent || '').includes('子会话过程叙述'));
    const b = row && (row.querySelector('.bubble.ai.nf-main-original') || row.querySelector('.bubble.ai:not(.thinking-bubble)'));
    return {
      found: !!b,
      noFace: !!b && !b.dataset.nfOutput && !b.dataset.nfZeroOutput && !b.dataset.nfEmptyOutput,
      fullText: !!b && b.textContent.includes('子会话过程叙述不应被摘除。') && b.textContent.includes('子会话结尾说明。'),
      outerVisible: !!b && b.textContent.includes('子会话过程叙述不应被摘除。') &&
        getComputedStyle(b).display !== 'none' && !b.hidden,
      tagsNotLiteral: !!b && !b.textContent.includes('&lt;report&gt;'),
      noRootMark: !!b && b._nfIsRoot !== true,
    };
  });
  ok(r3b2.found === true, 'R3b② bot 会话对照行在场');
  ok(r3b2.noFace === true && r3b2.noRootMark === true, 'R3b② 零纪律戳（判据②：非根非 temp 判据两路全假）');
  ok(r3b2.fullText === true, 'R3b② 全文保留（框外叙述不摘除，逐字在 DOM）');
  ok(r3b2.outerVisible === true, 'R3b② bot 壳复原档原文泡恒显（框外正文可见）');
  ok(r3b2.tagsNotLiteral === true, 'R3b② 无转义字面标签注入（管线透明提取，2026-12-08 根因修复）');
  await botPage.context().close();

  // ②' 无壳无身份会话（独立 boot）：自由面的戳边界（原文泡在 DOM；展示档的显隐
  // 裁剪是分级档既有行为，不在本批断言面 —— temp-real-shape-three-legs 同口径）。
  const plainPage = await (async () => {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    await ctx.addInitScript(SW_STUB);
    const p = await ctx.newPage();
    p.setDefaultTimeout(30000);
    await p.route('**/api/**', (r) => r.fulfill({ json: {} }));
    await p.route('**/agents/**', (r) => r.fulfill({ json: {} }));
    await installTicketMock(p);
    await p.routeWebSocket(/\/ws/, (ws) => {
      ws.onMessage((raw) => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m.type === 'getHistory') {
          return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
        }
      });
      ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
      // 无壳无身份真机形态：清单行既无 agentName 也无 sessionKind。
      ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-plain', title: 'P', updatedAt: Date.now() }], activeId: 'sess-plain', folders: [] }));
    });
    await p.goto(BASE + '/index.html');
    await p.waitForSelector('#activity-bar', { timeout: 20000, state: 'attached' });
    await p.evaluate(() => {
      document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove());
      document.documentElement.classList.remove('ui-init');
    });
    await sleep(500);
    return p;
  })();
  const plainShape = await sessionRowShape(plainPage, { agentName: null });
  ok(plainShape.hasAgentName === false && plainShape.sessionKind === null,
    `R3b②'守卫 无壳清单行 = 无 agentName 键且无 sessionKind（实读 has=${plainShape.hasAgentName}/${plainShape.sessionKind}）`);
  await plainPage.evaluate((msgs) => { window.__otMsgs = msgs; }, [
    { type: 'user', text: '无壳会话对照', timestamp: Date.now() - 5000 },
    { type: 'ai', text: NONROOT_TEXT, terminal: true, durationMs: 300, model: 'stub-x', isRoot: false, timestamp: Date.now() - 4000 },
  ]);
  await plainPage.evaluate(async () => {
    const { restoreFromBackendHistory } = await import('/js/persistence.js');
    restoreFromBackendHistory(window.__otMsgs, { scrollToBottom: false });
  });
  await sleep(1200);
  const r3b3 = await plainPage.evaluate(() => {
    const chat = document.getElementById('chat');
    const rows = Array.from(chat.querySelectorAll('.row.ai'));
    const row = rows.find((r) => (r.textContent || '').includes('子会话过程叙述'));
    const b = row && (row.querySelector('.bubble.ai.nf-main-original') || row.querySelector('.bubble.ai:not(.thinking-bubble)'));
    return {
      found: !!b,
      noFace: !!b && !b.dataset.nfOutput && !b.dataset.nfZeroOutput && !b.dataset.nfEmptyOutput,
      fullTextInDom: !!b && b.textContent.includes('子会话过程叙述不应被摘除。') && b.textContent.includes('子会话结尾说明。'),
      noRootMark: !!b && b._nfIsRoot !== true,
    };
  });
  ok(r3b3.found === true && r3b3.noFace === true && r3b3.noRootMark === true, 'R3b②' + "' 无壳会话零纪律戳（判据②边界：身份两路全假 ⇒ 戳 false ⇒ 自由面）");
  ok(r3b3.fullTextInDom === true, 'R3b②' + "' 无壳会话全文保留 DOM");
  await plainPage.context().close();

  // ── R4 主窗历史腿 header 清点（主窗零块角标批 · 作者裁定 2026-12-14）──
  // 对齐注（基线红 2 条）：旧断言「每轮都立 header（=3）+ 零过程行 output 轮角标
  // 展开原文」是展示档前的旧主窗契约。现行契约：#chat 历史腿**不立过程摘要行**
  // （buildTurnSummariesForHistory 的 #chat 分支），仅纯零块轮补立角标
  // （buildMainZeroTurnBadges：段内含零块泡且不含 report 块泡）；含 report 块的轮
  // （含零过程 output-only 轮）不立 —— 外观零改动。
  const r4 = await page.evaluate(() => {
    const chat = document.getElementById('chat');
    const headers = Array.from(chat.querySelectorAll('.turn-header'));
    const rows = Array.from(chat.querySelectorAll('.row.ai'));
    const outputOnlyRow = rows.find((r) => (r.textContent || '').includes('结论先行'));
    return {
      headers: headers.length,
      zeroBadge: headers.map((h) => h.dataset.nfZeroBadge === '1'),
      badgeAllHidden: headers.every((h) => getComputedStyle(h).display === 'none'),
      outputOnlyHasHeader: !!outputOnlyRow && !!outputOnlyRow.previousElementSibling?.classList?.contains('turn-header'),
      outputOnlyFaced: !!outputOnlyRow && !!outputOnlyRow.querySelector('.bubble.ai[data-nf-output="1"]'),
      outputOnlyInner: !!outputOnlyRow && (outputOnlyRow.textContent || '').includes('结论先行：只包了一块'),
    };
  });
  ok(r4.headers === 1, `R4 header 清点（=${r4.headers}：主窗历史腿唯纯零块轮立角标；带块轮不立）`);
  ok(r4.zeroBadge.filter(Boolean).length === 1 && r4.zeroBadge.length === 1, 'R4 唯一角标 = nf-zero-badge（仅零块 toggle）');
  ok(r4.badgeAllHidden === true, 'R4 hiding 档角标随档收起（turn-header 一律 display:none——续令隐藏档口径；过程可见档可见性由 R2d 钉）');
  ok(r4.outputOnlyHasHeader === false, 'R4 零过程 output-only 轮不立 header（含块轮外观零改动）');
  ok(r4.outputOnlyFaced === true && r4.outputOnlyInner === true, 'R4 零过程 output-only 轮块内-only 面（角标之外无展开入口）');

  // ── R5 管线透明面 ──
  // 对齐注（基线红 2 条，5d）：管线自 2026-12-08 根因修复起与 reportFace **无关**
  // ——无论什么面，成对 <report> 透明提取（块内照过 markdown）、散标签转义字面，
  // 裸标签不再原样透传。旧 5d「非 root 面与改造前逐字一致（标签透传 + 块内不加工）」
  // 写成根因修复前的管线形态 ⇒ 改写为「提取与面无关」。
  const r5 = await page.evaluate(async () => {
    const { renderMarkdownWithMath } = await import('/js/utils.js');
    const mk = (md, opts) => {
      const host = document.createElement('div');
      host.className = 'r5-host';
      host.innerHTML = renderMarkdownWithMath(md, false, Object.assign({ cache: false }, opts));
      document.body.appendChild(host);
      return host;
    };
    // 5a 平衡对（root 面）：标签不现形、内容渲染、框外内容仍在（透明面不做摘除
    //    ——摘除是聊天面语义）
    const a = mk('前置说明。\n\n<report>\n**结论**：管线面内容照常渲染。\n</report>\n\n框外段落。', { report: true });
    // 5b 散标签（流式中间态，root 面）：字面化、不吞文
    const b = mk('流式中：<report>半句结论还没闭合', { report: true });
    // 5c 无标签：零改动
    const c = mk('普通段落，无标签。', { report: true });
    // 5d 不带 report 选项（任意非聊天面）：管线**同样**透明提取——标签不落地
    //    （元素/字面都不在），块内 markdown 照常加工，框外段落保留。
    const d = mk('前置说明。\n\n<report>\n**结论**：非 report 面照常渲染。\n</report>\n\n框外段落。');
    return {
      aTagsHidden: !a.textContent.includes('<report>') && a.innerHTML.indexOf('&lt;report&gt;') === -1,
      aInner: a.querySelector('strong') !== null && a.textContent.includes('结论'),
      aOuterKept: a.textContent.includes('框外段落'),
      bLiteral: b.textContent.includes('<report>半句结论'),
      bSwallowSafe: b.textContent.includes('流式中'),
      cPlain: c.textContent.includes('普通段落，无标签。'),
      dNoTagsAtAll: !d.innerHTML.includes('<report>') && !d.innerHTML.includes('&lt;report&gt;') && !d.querySelector('report'),
      dInner: d.textContent.includes('非 report 面照常渲染'),
      dProcessed: d.querySelector('strong') !== null,
      dOuterKept: d.textContent.includes('框外段落'),
    };
  });
  ok(r5.aTagsHidden === true, 'R5a 管线面标签不现形（report 面）');
  ok(r5.aInner === true, 'R5a 块内 markdown 渲染（strong）');
  ok(r5.aOuterKept === true, 'R5a 透明面框外内容保留（非聊天面不摘除）');
  ok(r5.bLiteral === true, 'R5b 散标签流式中间态字面化可见（report 面）');
  ok(r5.bSwallowSafe === true, 'R5b 散标签不吞后续文本');
  ok(r5.cPlain === true, 'R5c 无标签文本零改动');
  ok(r5.dNoTagsAtAll === true, 'R5d 无 report 选项同样透明提取（标签零落地：非元素非字面）');
  ok(r5.dInner === true && r5.dProcessed === true, 'R5d 块内内容照常可见且 markdown 照常加工（提取与面无关）');
  ok(r5.dOuterKept === true, 'R5d 框外段落保留（管线不摘除，摘除是聊天面语义）');

  // ── R6 亮暗双主题截图：正常态（摘除）+ 展开态 ──
  // 对齐注：展开态截图改走主窗上真实可点的零块角标（原文全文）；report 语法现形
  // 面改用展开原语（主窗不再绑该面，见 R2 原语腿）。
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.evaluate(() => {
    document.querySelectorAll('.r5-host').forEach((h) => h.remove());
    document.getElementById('chat').scrollTop = 0;
  });
  await sleep(200);
  await page.screenshot({ path: join(SHOTS_DIR, 'output-normal-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await sleep(600);
  await page.screenshot({ path: join(SHOTS_DIR, 'output-normal-dark.png') });
  // 展开态 A：点零块角标（主窗真实点击链）⇒ 零块原文现形
  await page.evaluate(() => {
    const chat = document.getElementById('chat');
    const header = chat.querySelector('.turn-header');
    if (header && header.dataset.turnState === 'done') header.click();
  });
  await sleep(300);
  await page.screenshot({ path: join(SHOTS_DIR, 'output-expanded-dark.png') });
  // 展开态 B：report 泡经展开原语切原文（语法现形）
  await page.evaluate(async () => {
    const { setOutputExpanded } = await import('/js/outputTag.js');
    const faced = document.querySelector('#chat .bubble.ai[data-nf-output]');
    if (faced) setOutputExpanded(faced, true);
    document.getElementById('chat').scrollTop = 0;
  });
  await sleep(300);
  await page.emulateMedia({ colorScheme: 'light' });
  await sleep(600);
  await page.screenshot({ path: join(SHOTS_DIR, 'output-expanded-light.png') });
  const themed = await page.evaluate(() => {
    const b = document.querySelector('.bubble.ai[data-nf-output]');
    if (!b) return null;
    const cs = getComputedStyle(b);
    return { bg: cs.backgroundColor, fg: cs.color };
  });
  ok(!!themed, `R6 双主题截图×4 落盘（展开态 bg=${themed && themed.bg}）`);
  // 收回两处展开态（后续段落从纯摘除面开始）
  await page.evaluate(async () => {
    const { setOutputExpanded } = await import('/js/outputTag.js');
    const faced = document.querySelector('#chat .bubble.ai[data-nf-output]');
    if (faced) setOutputExpanded(faced, false);
    const header = document.querySelector('#chat .turn-header');
    if (header && header.dataset.turnState === 'done-expanded') header.click();
  });
  await sleep(200);

  // ── R6b 非根对照：自由面（bot 壳会话独立 boot）──
  // 对齐注（基线红 2 条）：旧「同屏对照 root 摘除面 + 非 root 全文行」建立在被推翻
  // 的「同一会话内行戳决定面」前提上。两路对照改跨会话：root 摘除面已在上面主
  // boot 截图（output-normal-*.png）；此处截 bot 壳会话的自由面（原文泡恒显）。
  const r6bPage = await (async () => {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    await ctx.addInitScript(SW_STUB);
    const p = await ctx.newPage();
    p.setDefaultTimeout(30000);
    await p.route('**/api/**', (r) => r.fulfill({ json: {} }));
    await p.route('**/agents/**', (r) => r.fulfill({ json: {} }));
    await installTicketMock(p);
    await p.routeWebSocket(/\/ws/, (ws) => {
      ws.onMessage((raw) => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m.type === 'getHistory') {
          return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
        }
      });
      ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
      ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-bot2', sessionKind: 'bot', agentName: 'TestBot', title: 'B2', updatedAt: Date.now() }], activeId: 'sess-bot2', folders: [] }));
    });
    await p.goto(BASE + '/index.html');
    await p.waitForSelector('#activity-bar', { timeout: 20000, state: 'attached' });
    await p.evaluate(() => {
      document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove());
      document.documentElement.classList.remove('ui-init');
      const main = document.getElementById('main');
      if (main) main.dataset.sessionKind = 'bot';
    });
    await sleep(500);
    return p;
  })();
  await r6bPage.evaluate((msgs) => { window.__otMsgs = msgs; }, [
    { type: 'user', text: 'bot 会话对照', timestamp: Date.now() - 5000 },
    { type: 'ai', text: NONROOT_TEXT, terminal: true, durationMs: 300, model: 'stub-x', isRoot: false, timestamp: Date.now() - 4000 },
  ]);
  await r6bPage.evaluate(async () => {
    const { restoreFromBackendHistory } = await import('/js/persistence.js');
    restoreFromBackendHistory(window.__otMsgs, { scrollToBottom: false });
  });
  await sleep(1200);
  await r6bPage.screenshot({ path: join(SHOTS_DIR, 'nonroot-light.png') });
  const r6b = await r6bPage.evaluate(() => {
    const chat = document.getElementById('chat');
    const freeRow = Array.from(chat.querySelectorAll('.row.ai'))
      .find((r) => (r.textContent || '').includes('子会话过程叙述'));
    const b = freeRow && (freeRow.querySelector('.bubble.ai.nf-main-original') || freeRow.querySelector('.bubble.ai:not(.thinking-bubble)'));
    return {
      freeVisible: !!b && !b.hidden && getComputedStyle(b).display !== 'none' &&
        (b.textContent || '').includes('子会话过程叙述不应被摘除。'),
      nonRootPlain: !!b && !b.dataset.nfOutput && !b.dataset.nfZeroOutput && !b.dataset.nfEmptyOutput,
    };
  });
  ok(r6b.freeVisible === true, 'R6b bot 会话自由面原文泡可见（截图 nonroot-light.png；root 摘除面见 output-normal-*.png）');
  ok(r6b.nonRootPlain === true, 'R6b bot 会话行零 report 面标记');
  await r6bPage.context().close();

  // ── R7 零错误铁律 ──
  ok(pageErrors.length === 0, `R7 页面零未捕获异常（${pageErrors.length}${pageErrors.length ? '：' + pageErrors[0] : ''}）`);
  ok(consoleErrors.length === 0, `R7 零 console 错误（${consoleErrors.length}${consoleErrors.length ? '：' + consoleErrors[0] : ''}）`);

  await page.context().close();
} catch (e) {
  // R1–R7 异常 ⇒ 收尾（浏览器/静态服务在 R8 段的 finally 里统一关，这里只兜底）。
  await browser.close().catch(() => {});
  webServer.close();
  throw e;
}

/* ─────────────────────────────────────────────────────────────────────────
   R8 两相渲染面 + 上滑分页腿（report-filter-gap 批，作者报障 2026-11-22 09:04
   「消息气泡退化为原 md report 块」实拍：DELEGATE 徽章下的气泡整段显示
   `<report> **…**`，标签裸露、markdown 未渲染）。

   根因（本批实测）：历史回放腿与上滑分页腿都是**两相**渲染 —— 先
   `el.textContent = 源文本`（persistence.js 的 deferMd），再经 rAF 升级批换成
   markdown/摘除面。手机上这一窗口可被拉长（后台标签 rAF 挂起 / 长历史跨数百帧
   / 分页批与手势抢帧），气泡就长时间停在「裸 <report> 标签 + 未渲染 markdown」
   的原报告块态 —— 作者截图正是这一相。第二处漏网：分页腿 deferMd 把第 4 参
   `opts` 就地丢掉 ⇒ 该腿 root 行连透明面都拿不到（裸标签以 HTML 元素落地、
   块内 markdown 被吞）。

   判据（R8）：
     R8a 单元负控：第一相收口是唯一开关 —— 不带 `{report:true}` 的调用方拿到
         **源文本原样**（含裸标签 = 改前第一相），带则不见标签；
     R8b 同步回放腿第一相（rAF 抑制 = 升级批未落地）：root 平衡块行的气泡文本
         不得含裸 `<report>`/`</report>`，也不得把它们当元素解析；
     R8c 分页挂载腿终相：root 平衡块行 = 摘除面（标签零暴露）；块内提到字面
         `<report>` 的零块行 = 透明面（markdown 照常渲染、标签是转义后的可见
         字面文本，**不是**被当 HTML 元素吞掉块内 markdown）；
     R8d 分页挂载腿在 rAF 抑制下的兜底路径同样零裸标签（该腿分帧推进带 120ms
         setTimeout 兜底；同步回放腿没有兜底 —— 这正是手机端窗口可长到被看见的
         原因，故第一相的可观测性由 R8b 承担）；
     R8e 两页零 console/pageerror（SW 桩见 boot 段头注 —— 404 为夹具环境缺口）。
   ───────────────────────────────────────────────────────────────────────── */
const R8_FULL = ['<report>', '**结论先行**：块内正文应当照常渲染。', '</report>', '', '框外叙述。'].join('\n');
const R8_ROWS = [
  { type: 'user', text: 'R8 分页腿对照输入', timestamp: Date.now() - 60000 },
  { type: 'ai', text: R8_FULL, terminal: true, durationMs: 4200, model: 'stub-r8', isRoot: false, timestamp: Date.now() - 50000 },
  { type: 'user', text: 'R8 零块对照输入', timestamp: Date.now() - 40000 },
  // 块内**提到**字面 <report> 的真实形态 ⇒ 平衡闸判嵌套 ⇒ 零块面（作者会话里
  // 真实存在的行；改前分页腿在此把标签当 HTML 元素、块内 markdown 全吞）。
  { type: 'ai', text: '<report>\n结论：**唯一用户可见面**是 <report> 语法本身。\n</report>', terminal: true, durationMs: 1200, model: 'stub-r8', isRoot: false, timestamp: Date.now() - 30000 },
];
/** 独立上下文：可抑制 rAF（模拟「升级批未落地」的手机现场）后注入 R8 画面。
 *  `agentName`：会话清单行身份（缺省根 'Nebula' = R8 各腿的既有口径；R9 负控腿
 *  传 null = 无壳无身份真机形态，行上无 agentName 键）。 */
async function bootR8(browser, suppressRaf, mode, { agentName = 'Nebula' } = {}) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(SW_STUB);
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(String(m.text()).slice(0, 300)); });
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/agents/**', (r) => r.fulfill({ json: {} }));
  await installTicketMock(page);
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') {
        return ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    const row = { id: 'sess-r8', title: 'R8', updatedAt: Date.now() };
    if (agentName) row.agentName = agentName;
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [row], activeId: 'sess-r8', folders: [] }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('#activity-bar', { timeout: 20000, state: 'attached' });
  await page.evaluate(() => {
    document.querySelectorAll('.onboarding-overlay').forEach((o) => o.remove());
    document.documentElement.classList.remove('ui-init');
  });
  // rAF 抑制 = 升级批永不落地（手机后台标签 / 长历史批未 drain 的现场）：
  // 之后注入的每一行都停在**第一相**纯文本 —— 本批要钉死的那一面。
  if (suppressRaf) await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
  await sleep(300);
  if (mode === 'sync') {
    await page.evaluate((msgs) => {
      window.__r8Msgs = msgs;
    }, R8_ROWS);
    await page.evaluate(async () => {
      const { restoreFromBackendHistory } = await import('/js/persistence.js');
      restoreFromBackendHistory(window.__r8Msgs, { scrollToBottom: false });
    });
  } else {
    await page.evaluate((msgs) => {
      window.__r8Msgs = msgs;
    }, R8_ROWS);
    await page.evaluate(async () => {
      const { mountHistoryPageChunked } = await import('/js/persistence.js');
      await mountHistoryPageChunked(window.__r8Msgs, {}, {
        onBuilt: (container) => {
          const chat = document.getElementById('chat');
          chat.innerHTML = '';
          chat.appendChild(container);
          return true;
        },
      });
    });
  }
  await sleep(900);
  return { ctx, page, pageErrors, consoleErrors };
}

try {
  // R8a —— 单元负控：第一相收口是唯一开关（改前行为 = 源文本原样落地）。
  const { ctx: c8a, page: p8a, pageErrors: e8a, consoleErrors: ce8a } = await bootR8(browser, false, 'sync');
  const r8a = await p8a.evaluate(async (full) => {
    const mod = await import('/js/outputTag.js');
    // 负控腿（拿本 spec 打未修树）：模块里没有第一相收口 ⇒ 直接判红，不抛断链。
    if (typeof mod.outputFirstPaintText !== 'function') return { missing: true };
    const fn = mod.outputFirstPaintText;
    const raw = fn(full);
    const faced = fn(full, { report: true });
    return {
      rawHasTags: raw.includes('<report>') && raw.includes('</report>'),
      rawIsSource: raw === full,
      facedNoTags: !faced.includes('<report>') && !faced.includes('</report>'),
      facedHasInner: faced.includes('结论先行') && !faced.includes('框外叙述'),
      emptyOk: fn('', { report: true }) === '' && fn(null) === '',
    };
  }, R8_FULL);
  ok(r8a.missing !== true, 'R8a 第一相收口原语在场（outputFirstPaintText）');
  ok(r8a.rawIsSource === true, 'R8a 负控：不带 report 选项 ⇒ 第一相 = 源文本原样（含裸标签，= 改前行为）');
  ok(r8a.rawHasTags === true, 'R8a 负控：改前面文本确实带裸 <report> 标签');
  ok(r8a.facedNoTags === true, 'R8a 修复面：root 面第一相零标签');
  ok(r8a.facedHasInner === true, 'R8a 修复面：root 面第一相 = 块内正文（不带框外叙述）');
  ok(r8a.emptyOk === true, 'R8a 空值/null 不炸');
  await c8a.close();

  // R8b —— 同步回放腿**第一相**（rAF 抑制 = 升级批未落地）：不得含裸标签。
  // 对齐注：夹具行戳翻真机 false（身份来自清单行 agentName='Nebula'）。
  const { ctx: c8b, page: p8b, pageErrors: e8b, consoleErrors: ce8b } = await bootR8(browser, true, 'sync');
  const r8b = await p8b.evaluate(() => {
    const b = Array.from(document.querySelectorAll('#chat .bubble.ai:not(.thinking-bubble)'))
      .find((x) => (x.textContent || '').includes('结论先行') || (x.textContent || '').includes('唯一用户可见面'));
    if (!b) return { found: false };
    return {
      found: true,
      text: b.textContent || '',
      showsTags: (b.textContent || '').includes('<report>') || (b.textContent || '').includes('</report>'),
      tagElement: !!b.querySelector('report'),
      defer: b.dataset.nfDeferOutput || '',
    };
  });
  ok(r8b.found === true, 'R8b 第一相气泡在场');
  ok(r8b.defer === '1', 'R8b 该行确为待升级的纪律面 report 行（升级批未落地 = 手机现场）');
  ok(r8b.showsTags === false, `R8b 第一相零裸标签（气泡文本：${String(r8b.text).replace(/\s+/g, ' ').slice(0, 40)}）`);
  ok(r8b.tagElement === false, 'R8b 第一相无 <report> 元素残留');
  ok(e8b.length === 0 && ce8b.length === 0, `R8b 零异常（page=${e8b.length} console=${ce8b.length}）`);
  await c8b.close();

  // R8c —— 分页挂载腿终相：平衡块行摘除面；零块（嵌套/提及）行走透明面。
  const { ctx: c8c, page: p8c, pageErrors: e8c, consoleErrors: ce8c } = await bootR8(browser, false, 'mount');
  const r8c = await p8c.evaluate(() => {
    const pick = (needle) => Array.from(document.querySelectorAll('#chat .bubble.ai:not(.thinking-bubble)'))
      .find((x) => (x.textContent || '').includes(needle));
    const block = pick('结论先行');
    const mention = pick('唯一用户可见面');
    return {
      block: block ? {
        nfOutput: block.dataset.nfOutput || '',
        noTags: !(block.textContent || '').includes('<report>'),
        tagElement: !!block.querySelector('report'),
        bold: !!block.querySelector('strong'),
      } : null,
      mention: mention ? {
        tagElement: !!mention.querySelector('report'),
        bold: !!mention.querySelector('strong'),
        escapedTagText: (mention.textContent || '').includes('<report>'),
      } : null,
    };
  });
  ok(!!r8c.block, 'R8c 分页腿平衡块行在场');
  ok(r8c.block && r8c.block.nfOutput === '1', 'R8c 分页腿平衡块行走摘除面（data-nf-output）');
  ok(r8c.block && r8c.block.noTags === true, 'R8c 分页腿平衡块行零裸标签');
  ok(r8c.block && r8c.block.bold === true, 'R8c 分页腿平衡块行块内 markdown 照常渲染');
  ok(!!r8c.mention, 'R8c 分页腿零块（提及式）行在场');
  ok(r8c.mention && r8c.mention.tagElement === false,
    'R8c 分页腿零块行不再把 <report> 当 HTML 元素吞块内 markdown（改前 = 元素落地 + markdown 被吞）');
  ok(r8c.mention && r8c.mention.bold === true, 'R8c 分页腿零块行块内 markdown 渲染（透明面 opts 未被丢弃）');
  ok(e8c.length === 0 && ce8c.length === 0, `R8c 零异常（page=${e8c.length} console=${ce8c.length}）`);
  await c8c.close();

  // R8d —— 分页挂载腿在 rAF 抑制下的兜底：该腿的分帧推进带 120ms setTimeout
  // 兜底（nextMountFrame），后台标签 rAF 挂起时升级批仍会 drain ⇒ 断言「兜底路径
  // 走完也零裸标签」。第一相本身的可观测性由 R8b（同步回放腿，无兜底）承担。
  const { ctx: c8d, page: p8d, pageErrors: e8d, consoleErrors: ce8d } = await bootR8(browser, true, 'mount');
  const r8d = await p8d.evaluate(() => {
    const b = Array.from(document.querySelectorAll('#chat .bubble.ai:not(.thinking-bubble)'))
      .find((x) => (x.textContent || '').includes('结论先行'));
    if (!b) return { found: false };
    return {
      found: true,
      showsTags: (b.textContent || '').includes('<report>') || (b.textContent || '').includes('</report>'),
      tagElement: !!b.querySelector('report'),
      faced: b.dataset.nfOutput === '1',
    };
  });
  ok(r8d.found === true, 'R8d 分页腿（rAF 抑制）气泡在场');
  ok(r8d.showsTags === false, 'R8d 分页腿（rAF 抑制）零裸标签');
  ok(r8d.tagElement === false, 'R8d 分页腿（rAF 抑制）无 <report> 元素残留');
  ok(r8d.faced === true, 'R8d 分页腿（rAF 抑制）仍走到摘除面（nextMountFrame 120ms 兜底不饿死升级批）');
  ok(e8d.length === 0 && ce8d.length === 0, `R8d 零异常（page=${e8d.length} console=${ce8d.length}）`);
  await c8d.close();

  // R9 —— 在飞缓冲的两条重放腿（追加批 2026-11-22；对齐批 2026-12-14 重写判据）：
  //   · 重连重放腿  chat/historyReplay.js replayHistoryPageInitialLoad
  //   · 会话切换重放腿 sidebar.js resetChatForActiveSession（侧栏弹窗重放面）
  // 对齐注（基线红 14 条）：
  //   ① replay 在飞腿现行契约 = busy+primary「只复原缓冲不画可见面」（
  //     historyReplay.js:271 「Restore the buffer, not its visible face」——可见面
  //     由 finishAi 收口画）。旧断言（流式面 + 游标）写成该契约落地前的形态 ⇒
  //     改钉：缓冲复原（_nfIsRoot/_nfText）+ 可见面零泄漏（空泡、无游标、无标签）。
  //     sidebar 在飞腿仍画流式面（resetChatForActiveSession 无 buffer-only 分支）
  //     —— 旧断言在该腿成立，保留。
  //   ② 负控（identity=false ⇒ 自由面）移到**非根会话**跑：2026-12-13 二批起
  //     会话身份 > 帧戳，根会话（正腿的清单行 agentName='Nebula'）里戳 false 推不
  //     翻纪律面，「不猜身份」的边界只能在判据②的会话上验证。非根形态 = 无壳无
  //     身份清单行（无 agentName 无 sessionKind，真机形态）⇒ 判据两路全假，明示
  //     戳 false ⇒ 自由面。断言锚 = 框外正文可见 + 零纪律戳，**不锚标签二态**
  //     （裸标签过管线被透明提取/转义，既非文本也非元素 —— temp-real-shape 同款
  //     口径，R5d 段头注同源）。
  //   身份种子形状不变：busy = sessionTextIdentity（与 sessionTexts 同写）；
  //   terminal = pendingRestore 落盘 isRoot。正腿（root 会话）即使种子 true，面
  //   判真其实已由会话身份兜住（①身份 > 戳）；负腿种子 false 是「不猜身份」的
  //   服务端明示否。
  const R9_FULL = '<report>\n**结论先行**：块内正文照常渲染。\n</report>\n\n框外叙述不得出现。';
  const r9Run = async (leg, { busy, identity, agentName = 'Nebula' }) => {
    const { ctx, page, pageErrors: pe, consoleErrors: ce } = await bootR8(browser, false, 'sync', { agentName });
    const res = await page.evaluate(async ({ full, leg, busy, identity }) => {
      const st = (await import('/js/state.js')).default;
      const sid = st.activeSessionId || 'sess-r8';
      st.activeSessionId = sid;
      if (busy) st.busySessionIds.add(sid); else st.busySessionIds.delete(sid);
      if (busy) {
        st.sessionTexts[sid] = full;
        // 改前树无此映射（旧代码也不读它）⇒ 缺席即初始化，使 before 腿落到断言而非崩溃。
        st.sessionTextIdentity = st.sessionTextIdentity || {};
        st.sessionTextIdentity[sid] = identity;
      } else {
        st.pendingRestore[sid] = { text: full, isRoot: identity };
      }
      const chatEl = document.getElementById('chat');
      if (leg === 'replay') {
        const { replayHistoryPageInitialLoad } = await import('/js/chat/historyReplay.js');
        const { activeView } = await import('/js/chatView.js');
        activeView.pagination.pendingInitialLoad = true;
        replayHistoryPageInitialLoad({ type: 'historyPage', sessionId: sid, messages: [], hasMore: false, offset: 0 }, activeView);
      } else {
        const { resetChatForActiveSession } = await import('/js/sidebar.js');
        resetChatForActiveSession();
      }
      await new Promise((r) => setTimeout(r, 200));
      // 行级读数：replay 在飞腿气泡为**空**（busy+primary 只复原缓冲，契约形态，
      // needle 扫气泡会漏——temp-real-shape-three-legs 同款读末条 AI 行）；非纪律
      // 终相腿落 nf-main 对（filtered 前、original 后），取 original（全文泡）。
      const rows = Array.from(chatEl.querySelectorAll('.row.ai'));
      const row = rows[rows.length - 1];
      const b = (row && row.querySelector('.bubble.ai.nf-main-original'))
        || (row && row.querySelector('.bubble.ai:not(.thinking-bubble)'));
      if (!b) return { found: false };
      const text = b.textContent || '';
      return {
        found: true,
        showsTags: text.includes('<report>') || text.includes('</report>') || !!b.querySelector('report'),
        outside: text.includes('框外叙述'),
        bold: !!b.querySelector('strong'),
        faced: b.dataset.nfOutput === '1',
        rootMark: b._nfIsRoot === true,
        bufferKept: (b._nfText || '').includes('结论先行'),
        emptyPainted: (b.innerHTML || '') === '',
        hasCursor: !!b.querySelector('.cursor'),
        nfMainOriginal: b.classList.contains('nf-main-original'),
        zeroStamped: b.dataset.nfZeroOutput === '1',
      };
    }, { full: R9_FULL, leg, busy, identity });
    const shot = join(SHOTS_DIR, `r9-${leg}-${busy ? 'busy' : 'terminal'}-${identity ? 'root' : 'nonroot'}.png`);
    mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: shot });
    await sleep(100);
    await ctx.close();
    return { res, pageErrors: pe, consoleErrors: ce, shot };
  };

  for (const leg of ['replay', 'sidebar']) {
    const tag = leg === 'replay' ? '重连重放腿' : '侧栏会话切换重放面';

    // ── 在飞正腿（root 会话，种子身份 true）──
    const busyRoot = await r9Run(leg, { busy: true, identity: true });
    ok(busyRoot.res.found === true, `R9 ${tag} 在飞根行在场`);
    if (leg === 'replay') {
      // busy+primary 契约：只复原缓冲，不画可见面。
      ok(busyRoot.res.rootMark === true && busyRoot.res.bufferKept === true,
        `R9 ${tag} 在飞气泡携报告面身份与缓冲文本（finishAi 收口才画可见面）`);
      ok(busyRoot.res.emptyPainted === true, `R9 ${tag} 在飞可见面零泄漏（busy+primary 不在此腿画）`);
      ok(busyRoot.res.showsTags === false && busyRoot.res.hasCursor === false, `R9 ${tag} 在飞零裸标签、零游标`);
    } else {
      // sidebar 在飞：画流式面（提取块内 + 游标）。
      ok(busyRoot.res.showsTags === false, `R9 ${tag} 在飞（第一相）root 行零裸标签`);
      ok(busyRoot.res.outside === false, `R9 ${tag} 在飞根行框外叙述被摘除`);
      ok(busyRoot.res.bold === true, `R9 ${tag} 在飞根行块内 markdown 照常渲染`);
      ok(busyRoot.res.rootMark === true, `R9 ${tag} 在飞气泡携 _nfIsRoot（后续 live 帧沿用报告面）`);
      ok(busyRoot.res.hasCursor === true, `R9 ${tag} 在飞气泡保留流式游标`);
    }
    ok(busyRoot.pageErrors.length === 0 && busyRoot.consoleErrors.length === 0,
      `R9 ${tag} 在飞零异常（page=${busyRoot.pageErrors.length} console=${busyRoot.consoleErrors.length}）`);

    // ── 终相正腿（两腿同契约：收口面）──
    const termRoot = await r9Run(leg, { busy: false, identity: true });
    ok(termRoot.res.found === true, `R9 ${tag} 终相根行气泡在场`);
    ok(termRoot.res.showsTags === false, `R9 ${tag} 终相 root 行零裸标签`);
    ok(termRoot.res.faced === true, `R9 ${tag} 终相 root 平衡块行走摘除面（data-nf-output）`);
    ok(termRoot.res.outside === false && termRoot.res.bold === true, `R9 ${tag} 终相框外隐藏 / 块内 markdown 渲染`);
    ok(termRoot.pageErrors.length === 0 && termRoot.consoleErrors.length === 0,
      `R9 ${tag} 终相零异常（page=${termRoot.pageErrors.length} console=${termRoot.consoleErrors.length}）`);

    // ── 负控（无壳无身份会话 + 明示 identity=false ⇒ 判据②自由面）──
    const busyNon = await r9Run(leg, { busy: true, identity: false, agentName: null });
    ok(busyNon.res.found === true, `R9 负控 ${tag} 在飞行在场`);
    if (leg === 'replay') {
      ok(busyNon.res.emptyPainted === true && busyNon.res.hasCursor === false,
        `R9 负控 ${tag} 在飞：非根会话不判纪律面，同走 buffer-only 契约（不猜身份）`);
      ok(busyNon.res.rootMark !== true, `R9 负控 ${tag} 在飞零纪律身份（戳 false 不被会话身份推翻——本会话无身份可翻）`);
    } else {
      ok(busyNon.res.outside === true, `R9 负控 ${tag} 在飞框外叙述可见（自由面全文，不猜身份）`);
      ok(busyNon.res.hasCursor === true, `R9 负控 ${tag} 在飞保留流式游标`);
      ok(busyNon.res.rootMark !== true && busyNon.res.faced !== true, `R9 负控 ${tag} 在飞零纪律戳`);
    }
    ok(busyNon.pageErrors.length === 0 && busyNon.consoleErrors.length === 0,
      `R9 负控 ${tag} 在飞零异常（page=${busyNon.pageErrors.length} console=${busyNon.consoleErrors.length}）`);
    const termNon = await r9Run(leg, { busy: false, identity: false, agentName: null });
    ok(termNon.res.found === true, `R9 负控 ${tag} 终相在场`);
    ok(termNon.res.outside === true, `R9 负控 ${tag} 终相框外正文可见（自由面全文）`);
    ok(termNon.res.faced === false && termNon.res.zeroStamped !== true, `R9 负控 ${tag} 终相不走摘除/零块面`);
    ok(termNon.res.rootMark !== true, `R9 负控 ${tag} 终相不携报告面身份`);
    ok(termNon.pageErrors.length === 0 && termNon.consoleErrors.length === 0,
      `R9 负控 ${tag} 终相零异常（page=${termNon.pageErrors.length} console=${termNon.consoleErrors.length}）`);
  }
} finally {
  await browser.close();
  webServer.close();
}

console.log(failed === 0 ? '\nALL PASS' : `\nFAILED: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
