// evidence-card-face-live.mjs — 裁决卡面实拍（2026-12-14 修后可答批）。
//
// 作者裁定（2026-12-14 19:2x）：「不靠真实空转——在真实前端构建里，由测试夹具发出
// 与引擎完全相同的卡面数据」。本脚本：
//   · 前端 = 仓库真实构建（src/main/resources/web/，与网关伺服同一批文件，playwright
//     page.route 直接伺服，逐字节相同）；
//   · 帧 = 引擎原文（BackoffSupervisor.scala:1242-1270 delegate 轨逐字复制：
//     gate=BackoffSupervisor.emptyBurn / title「<desc>连续空转，需要你裁决」/
//     question「2 次同形重试…空烧」/ detail 全文 / options 继续/放弃）；
//   · 渲染路径 = 真实 main.js onMessage('askPermission') → chat.js renderPermissionPrompt
//     （decision 分流），零 mock DOM；
//   · 亮/暗各拍一张 + DOM 与计算样式实测输出（作者第 3 条口径）。
// 硬超时：整趟 ≤90s（全局计时器强杀）；每处等待 ≤15s。失败即退出，不留浏览器进程。
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
const OUT = process.env.OUT || join(rootDir, '.nebflow', 'tmp-card-face-evidence');
mkdirSync(OUT, { recursive: true });

const HARD_MS = 90000;
const timer = setTimeout(() => {
  console.error('HARD TIMEOUT (90s) — aborting, killing browser.');
  process.exit(2);
}, HARD_MS);
timer.unref?.();

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json; charset=utf-8',
};
const SID = 'delegate-evidence-1';
const RID = 'decision-card-evidence-1';

// 引擎原文帧（BackoffSupervisor.scala:1249-1268 逐字；description=作者截图同题，
// maxRestarts=2=Defaults 缺省，见 BackoffSupervisor.scala:179）。卡面固定文案走前端
// locale（delegate-life 分流）：标题/选项/白话句由 chat.js 按 locale 键渲染，机制细节
// 只进 detail（日志面）不上卡面——渲染结果断言见下方 measured。
const FRAME = {
  type: 'askPermission',
  sessionId: SID,
  requestId: RID,
  sourceAgent: '画一个「鹦鹉骑自行车」的循环动画',
  sourceSession: 'delegate-x9',
  decisionEscalation: true,
  decisionKind: 'delegate-life',
  title: '这个任务卡住了，需要你决定',
  question: '它连续 2 次没有任何进展，已先停下来等你决定。继续运行会从它停下的地方接着做；放弃任务会结束它，已写出的文件保留。',
  detail: '空烧判定：连续 2 次同形重试，末轮既无文本也无工具调用（isEmptyBurnCompletion）。delegate 已就地冻结（DelegateFreeze.Reason.EngineFault），状态/分支/worktree 全保留；段键 empty-burn:delegate-x9@0。答复消费 = DelegateDecisionActions（true 唤醒 / false 取消）。',
  options: ['继续运行', '放弃任务'],
  taskName: '画一个「鹦鹉骑自行车」的循环动画',
  retryCount: 2,
};

// 渲染期望（locale zh-CN 的卡面文案 = 与引擎中文原文同句）。
const EXPECT_TITLE = '这个任务卡住了，需要你决定';
const EXPECT_STUCK = '它连续 2 次没有任何进展，已先停下来等你决定。继续运行会从它停下的地方接着做；放弃任务会结束它，已写出的文件保留。';
const EXPECT_BUTTONS = ['继续运行', '放弃任务'];

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await ctx.newPage();
  let wsHandle = null;

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/api/status') {
      return route.fulfill({ json: { loggedIn: true, device: { id: 'dev-1', displayName: 'Kai' }, peers: [] } });
    }
    if (p === '/api/bots') return route.fulfill({ json: { bots: [] } });
    if (p.startsWith('/api/') || p.startsWith('/agents/')) return route.fulfill({ json: {} });
    const reqPath = p === '/' ? '/index.html' : p;
    const file = normalize(join(web, reqPath));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({ status: 200, contentType: mime[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch { return route.fulfill({ status: 404 }); }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    wsHandle = ws;
    const config = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    config();
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: '裁决卡实拍', agentName: 'temp', sessionKind: 'temp' }], folders: [], activeId: SID }));
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'getConfig') config();
        if (msg.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, totalCount: 0, total: 0, offset: 0 }));
      } catch { /* ignore */ }
    });
  });

  await page.goto('http://127.0.0.1/', { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForFunction(() => !!document.querySelector('#chat'), null, { timeout: 15000 });
  for (let i = 0; i < 50 && !wsHandle; i++) await page.waitForTimeout(100);
  if (!wsHandle) throw new Error('fake WS never attached');

  const shots = {};
  const setTheme = (t) => page.evaluate((th) => {
    document.documentElement.dataset.theme = th;
    document.documentElement.classList.toggle('dark', th === 'dark');
    document.documentElement.classList.toggle('light', th === 'light');
  }, t);

  // 只发一次帧（同 requestId 重发会出第二张卡）：亮色拍完换主题在同一 DOM 上补暗色。
  await setTheme('light');
  wsHandle.send(JSON.stringify(FRAME));
  const box = page.locator(`#chat .option-box[data-request-id="${RID}"]`).first();
  await box.waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(300);
  const pLight = join(OUT, 'decision-card-1440-light.png');
  await page.screenshot({ path: pLight, timeout: 15000 });
  shots.light = pLight;
  console.log(`[shot] ${pLight}`);
  await setTheme('dark');
  await page.waitForTimeout(400);
  const pDark = join(OUT, 'decision-card-1440-dark.png');
  await page.screenshot({ path: pDark, timeout: 15000 });
  shots.dark = pDark;
  console.log(`[shot] ${pDark}`);

  // DOM 与计算样式实测（作者第 3 条口径：文字是最终证据）
  const measured = await page.evaluate((rid) => {
    const box = document.querySelector(`#chat .option-box[data-request-id="${rid}"]`);
    if (!box) return null;
    const q = box.querySelector('.option-q');
    const dq = box.querySelector('.perm-decision-question');
    const pre = box.querySelector('.perm-cmd');
    const toggle = box.querySelector('.perm-cmd-toggle');
    const cs = dq ? getComputedStyle(dq) : null;
    const order = [...box.children].map((el) => el.className || el.tagName);
    return {
      titleText: q?.textContent || '',
      questionText: dq?.textContent || '',
      detailText: pre?.textContent || '',
      detailCollapsed: pre ? !pre.classList.contains('expanded') : null,
      detailClipped: pre ? (pre.scrollHeight > pre.clientHeight + 1 || pre.scrollWidth > pre.clientWidth + 1) : null,
      foldToggle: toggle ? { hidden: toggle.hidden, label: toggle.textContent } : null,
      boxChildOrder: order,
      sourceBadge: document.querySelector('.perm-source-badge')?.textContent || '',
      buttons: [...box.querySelectorAll('.option-btn')].map((b) => b.textContent),
      questionStyle: cs ? { fontSize: cs.fontSize, color: cs.color, whiteSpace: cs.whiteSpace } : null,
    };
  }, RID);
  console.log('[measured] ' + JSON.stringify(measured, null, 1));

  const faceText = measured ? [
    measured.titleText, measured.questionText, measured.detailText,
    measured.buttons.join(' '), measured.sourceBadge,
  ].join('\n') : '';
  const mechanismFree = ['空烧', 'isEmptyBurnCompletion', 'DelegateFreeze', 'worktree', 'BackoffSupervisor.emptyBurn', '同 id 复活', '终止该 delegate']
    .every((w) => !faceText.includes(w));
  const ok = !!measured
    && measured.titleText === EXPECT_TITLE
    && measured.questionText === EXPECT_STUCK
    // delegate-life 卡面不再有详情块（机制细节只进日志）：pre/折叠键都必须缺席。
    && (measured.detailText || '').trim() === ''
    && measured.detailClipped == null && measured.foldToggle == null
    && mechanismFree
    && measured.sourceBadge.includes(FRAME.taskName)
    && measured.buttons.length === EXPECT_BUTTONS.length
    && EXPECT_BUTTONS.every((l, i) => measured.buttons[i] === l);
  const summary = {
    verdict: ok ? 'PASS' : 'FAIL',
    shots,
    frame: FRAME,
    measured,
    note: '前端=仓库真实构建（web/ 目录逐字节伺服）；帧=BackoffSupervisor.scala:1249-1268 原文；渲染路径=真实 main.js→chat.js（locale 文案）；机制细节不在卡面。',
  };
  writeFileSync(join(OUT, 'measured.json'), JSON.stringify(summary, null, 2));
  console.log(ok ? 'PASS 卡面：白话标题/说明 + 继续运行/放弃任务 + 任务名来源，机制词零上卡' : 'FAIL 卡面与期望不一致');
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  console.error('FAIL teardown: ' + (e && e.message ? e.message : e));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  clearTimeout(timer);
}
