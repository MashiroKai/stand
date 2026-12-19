// decision-card-face.spec.mjs — 裁决卡可答批（2026-12-14）前端契约钉。
//
// 缺陷一（显示）：HumanDecision 转人工卡的 title/question/detail 此前在前端帧处理里
// 被整块丢弃（main.js 只读工具权限字段）⇒ 卡面退化成通用「允许 ?」。修后钉死：
//   ① delegate-life 裁决卡：标题在 .option-q 问句位、问句全文在 .perm-decision-question、
//      详情在 .perm-cmd（默认折叠）；按钮 = 后端 options（继续/放弃），不再硬编 允许/拒绝；
//   ② 作答映射：选「继续」+ 确认 ⇒ permissionAnswer{approved:true}；选「放弃」+ 确认 ⇒
//      permissionAnswer{approved:false}（引擎侧 DelegateDecisionActions 消费 = 唤醒/取消，
//      后端 spec 钉）；取消键 = 本地收起**不发帧**（沉默不是裁决）；
//   ③ 授权类 gate（无 decisionEscalation 的普通工具权限卡）面与作答**零变化**（回归钉）。
//
// 跑法：npx playwright test tests/decision-card-face.spec.mjs（静态伺服 web/ + 假 WS）。
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8'
};

const SID = 'temp-sess-1';
const DECISION_RID = 'decision-card-1';
const NOTIFY_RID = 'decision-card-2';
const PERM_RID = 'perm-card-1';

// 引擎原文帧（BackoffSupervisor.scala:1249-1268 delegate 轨逐字；作者 2026-12-14
// 19:51「改用户口吻」后：卡面标题/选项/白话句走前端 locale（delegate-life 分流），
// 机制细节只进 detail（日志面），不上卡面。retryCount=2=Defaults 缺省）。
const DECISION_FRAME = {
  type: 'askPermission',
  sessionId: SID,
  requestId: DECISION_RID,
  sourceAgent: '画一个「鹦鹉骑自行车」的循环动画',
  sourceSession: 'delegate-x9',
  decisionEscalation: true,
  decisionKind: 'delegate-life',
  title: '这个任务卡住了，需要你决定',
  question: '它连续 2 次没有任何进展，已先停下来等你决定。继续运行会从它停下的地方接着做；放弃任务会结束它，已写出的文件保留。',
  detail: '空烧判定：连续 2 次同形重试，末轮既无文本也无工具调用（isEmptyBurnCompletion）。delegate 已就地冻结（DelegateFreeze.Reason.EngineFault），状态/分支/worktree 全保留；段键 empty-burn:delegate-x9@0。答复消费 = DelegateDecisionActions（true 唤醒 / false 取消）。',
  options: ['继续运行', '放弃任务'],
  taskName: '画一个「鹦鹉骑自行车」的循环动画',
  retryCount: 2
};

const DECISION_ZH_TITLE = '这个任务卡住了，需要你决定';
const DECISION_ZH_STUCK = '它连续 2 次没有任何进展，已先停下来等你决定。继续运行会从它停下的地方接着做；放弃任务会结束它，已写出的文件保留。';

const NOTIFY_FRAME = {
  type: 'askPermission',
  sessionId: SID,
  requestId: NOTIFY_RID,
  sourceAgent: 'LoopJudgeLeg',
  sourceSession: SID,
  decisionEscalation: true,
  decisionKind: 'notify',
  title: '循环判定：判官要求你裁决',
  question: '同一个指纹连续失败 3 次 — 判官原话：这是真循环',
  detail: '本拍按判官的「是真循环」处理。这张卡只让你知情并给出裁决入口。',
  options: ['继续（本拍不打断）']
};

// 授权类 gate（普通工具权限卡）——无 decisionEscalation，既有面必须零变化。
const PERM_FRAME = {
  type: 'askPermission',
  sessionId: SID,
  requestId: PERM_RID,
  toolName: 'Bash',
  summary: '危险命令',
  input: { command: 'rm -rf /tmp/probe-a' },
  dangerLevel: 2,
  sourceAgent: 'root',
  sourceSession: SID
};

async function boot(page, theme = 'light') {
  let wsHandle = null;
  const outboundFrames = [];
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/api/status') {
      return route.fulfill({
        json: {
          loggedIn: true,
          device: { id: 'dev-1', displayName: 'Kai', email: 'kai@stand.dev', githubLogin: 'kai-dev' },
          peers: []
        }
      });
    }
    if (p === '/api/bots') return route.fulfill({ json: { bots: [] } });
    if (p.startsWith('/api/') || p.startsWith('/agents/')) return route.fulfill({ json: {} });
    const reqPath = p === '/' ? '/index.html' : p;
    const file = normalize(join(web, reqPath));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({
        status: 200,
        contentType: mime[extname(file)] || 'application/octet-stream',
        body: readFileSync(file)
      });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    wsHandle = ws;
    const config = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    config();
    ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: '裁决卡测试', agentName: 'temp', sessionKind: 'temp' }],
      folders: [],
      activeId: SID
    }));
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(raw);
        outboundFrames.push(msg);
        if (msg.type === 'getConfig') config();
        if (msg.type === 'getHistory') {
          ws.send(JSON.stringify({
            type: 'historyPage',
            sessionId: msg.sessionId,
            messages: [],
            hasMore: false,
            totalCount: 0,
            total: 0,
            offset: 0
          }));
        }
      } catch { /* ignore */ }
    });
  });
  await page.goto('http://127.0.0.1/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!document.querySelector('#chat'), null, { timeout: 15000 });
  await expect.poll(() => wsHandle !== null).toBe(true);
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    document.documentElement.classList.toggle('dark', t === 'dark');
    document.documentElement.classList.toggle('light', t === 'light');
  }, theme);
  return { wsHandle, outboundFrames };
}

const sentAnswers = (frames, rid) =>
  frames.filter(f => f.type === 'permissionAnswer' && (!rid || f.requestId === rid));

test('裁决卡（delegate-life）：白话标题/说明上卡，按钮 = 继续运行/放弃任务，机制词不上卡面', async ({ page }) => {
  const { wsHandle } = await boot(page, 'light');
  wsHandle.send(JSON.stringify(DECISION_FRAME));
  const card = page.locator(`#chat .option-box[data-request-id="${DECISION_RID}"]`);
  await expect(card).toHaveCount(1);
  // 标题（.option-q 问句位）= locale 白话标题（不是「允许 ?」）
  await expect(card.locator('.option-q')).toHaveText(DECISION_ZH_TITLE);
  // 白话一句（完整可见，不折叠）
  await expect(card.locator('.perm-decision-question')).toHaveText(DECISION_ZH_STUCK);
  // 机制细节（空烧判定/冻结/worktree/gate 名）不上卡面：无详情块、正文零机制词
  await expect(card.locator('pre.perm-cmd')).toHaveCount(0);
  const cardText = await card.textContent();
  for (const word of ['空烧', 'isEmptyBurnCompletion', 'DelegateFreeze', 'worktree', 'BackoffSupervisor.emptyBurn', '同 id 复活', 'delegate']) {
    expect(cardText).not.toContain(word);
  }
  // 来源小字 = 任务名（gate 名对用户无意义 ⇒ delegate-life 卡改显任务名）。
  // 徽标不在 .option-box 内（同 bubble 的独立行）⇒ 全页取首枚。
  const badge = await page.locator('.perm-source-badge').first().textContent();
  expect(badge).toContain('画一个「鹦鹉骑自行车」的循环动画');
  expect(badge).not.toContain('BackoffSupervisor.emptyBurn');
  // 按钮 = 继续运行 / 放弃任务，禁止 允许/拒绝
  const btnLabels = await card.locator('.option-btn').allTextContents();
  expect(btnLabels).toEqual(['继续运行', '放弃任务']);
});

test('裁决卡作答：继续运行 + 确认 ⇒ permissionAnswer approved:true；放弃任务 + 确认 ⇒ approved:false；取消不发帧', async ({ page }) => {
  const { wsHandle, outboundFrames } = await boot(page, 'light');
  wsHandle.send(JSON.stringify(DECISION_FRAME));
  const card = page.locator(`#chat .option-box[data-request-id="${DECISION_RID}"]`);
  await expect(card).toHaveCount(1);

  // ── 取消腿：本地收起，不发帧 ──
  await card.locator('.option-cancel').click();
  await page.waitForTimeout(300);
  expect(sentAnswers(outboundFrames, DECISION_RID).length).toBe(0);

  // 卡被收起后重发同帧（hub 重放语义）再走继续腿。
  wsHandle.send(JSON.stringify({ ...DECISION_FRAME, replayed: true, replaces: true }));
  const card2 = page.locator(`#chat .option-box[data-request-id="${DECISION_RID}"]`);
  await expect(card2).toHaveCount(1);

  // ── 继续腿：pick 继续运行 + 确认 ⇒ approved:true ──
  await card2.locator('.option-btn', { hasText: '继续运行' }).click();
  await card2.locator('.option-confirm').click();
  await expect.poll(() => sentAnswers(outboundFrames, DECISION_RID).length).toBe(1);
  const cont = sentAnswers(outboundFrames, DECISION_RID)[0];
  expect(cont.approved).toBe(true);
  expect(cont.sessionId).toBe(SID);

  // 重放后走放弃腿：pick 放弃任务 + 确认 ⇒ approved:false
  wsHandle.send(JSON.stringify({ ...DECISION_FRAME, replayed: true, replaces: true }));
  const card3 = page.locator(`#chat .option-box[data-request-id="${DECISION_RID}"]`);
  await expect(card3).toHaveCount(1);
  await card3.locator('.option-btn', { hasText: '放弃任务' }).click();
  await card3.locator('.option-confirm').click();
  await expect.poll(() => sentAnswers(outboundFrames, DECISION_RID).length).toBe(2);
  const abandon = sentAnswers(outboundFrames, DECISION_RID)[1];
  expect(abandon.approved).toBe(false);
});

test('notify 裁决卡：单「继续」按钮，确认 ⇒ approved:true（答复仅留痕的面不改）', async ({ page }) => {
  const { wsHandle, outboundFrames } = await boot(page, 'light');
  wsHandle.send(JSON.stringify(NOTIFY_FRAME));
  const card = page.locator(`#chat .option-box[data-request-id="${NOTIFY_RID}"]`);
  await expect(card).toHaveCount(1);
  await expect(card.locator('.option-q')).toHaveText(NOTIFY_FRAME.title);
  const btnLabels = await card.locator('.option-btn').allTextContents();
  expect(btnLabels).toEqual(['继续（本拍不打断）']);
  await card.locator('.option-btn').first().click();
  await card.locator('.option-confirm').click();
  await expect.poll(() => sentAnswers(outboundFrames, NOTIFY_RID).length).toBe(1);
  expect(sentAnswers(outboundFrames, NOTIFY_RID)[0].approved).toBe(true);
});

test('授权类 gate 不受影响：无 decisionEscalation 的工具权限卡照旧（允许/拒绝 + 升级梯缺席，作答同形）', async ({ page }) => {
  const { wsHandle, outboundFrames } = await boot(page, 'light');
  wsHandle.send(JSON.stringify(PERM_FRAME));
  const card = page.locator(`#chat .option-box[data-request-id="${PERM_RID}"]`);
  await expect(card).toHaveCount(1);
  // 通用面问句（允许 {tool}？）与 允许/拒绝 按钮原样
  const qText = await card.locator('.option-q').textContent();
  expect(qText).toContain('允许');
  expect(qText).not.toContain('连续空转');
  const btnLabels = await card.locator('.option-btn').allTextContents();
  expect(btnLabels.some(l => l === '允许')).toBe(true);
  expect(btnLabels.some(l => l === '拒绝')).toBe(true);
  // 无 decision 事实块
  expect(await card.locator('.perm-decision-question').count()).toBe(0);
  // 允许 + 确认 ⇒ approved:true（既有作答同形）
  await card.locator('.option-btn', { hasText: '允许' }).first().click();
  await card.locator('.option-confirm').click();
  await expect.poll(() => sentAnswers(outboundFrames, PERM_RID).length).toBe(1);
  expect(sentAnswers(outboundFrames, PERM_RID)[0].approved).toBe(true);
});
