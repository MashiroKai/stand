import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

// delegate-card-fixed-metrics.spec.mjs — delegate 卡固定长度 + 三指标批（2026-12-21）验收：
//   ① 固定三行结构：meta 行常驻（空态 CSS 预留行高），hydration/用量/diff/服务端 diff
//      先后到达全程卡片高度零变化（Δ ≤ 0.5px），旧 usage-sub 副行不再存在；
//   ② 三指标（作者裁定逐字「就放三个 缓存命中 diff 总 token 消耗」）：
//      缓存命中占比 · diff(+N/−M) · 总 token，分隔点自动增减，明细进 title；
//   ③ 数字变化走既有逐字翻转动效（tabular-nums），prefers-reduced-motion 退化静止；
//   ④ diff 实时：agentToolEnd 本地解析与 delegateStatsUpdate 服务端快照都即时上卡；
//   ⑤ 反拉伸 + 宽度不变量（作者 10:01 反馈，10:09 澄清只做本项）：指标文本普通行内流，
//      字符间距 == 字体自然间距；三指标成组靠右，组宽 320/1440/2560 三档不变；
//      任何宽度不拉伸、不换行、不撑高。（作者原话的「鲁棒性」指图片路径显示，另一批处理。）
// 证据：../../tmp/delegate-banner-stable-metrics-20261221/evidence（手机 375 + 桌面 1440 + 超宽 2560）。

const WEB_ROOT = resolve('src/main/resources/web');
const EVIDENCE_DIR = resolve('../../tmp/delegate-banner-stable-metrics-20261221/evidence');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function startStaticServer() {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const full = join(WEB_ROOT, rel);
      if (existsSync(full)) {
        res.writeHead(200, {
          'Content-Type': MIME[extname(full)] || 'application/octet-stream',
        });
        res.end(readFileSync(full));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function setupAppRoutes(page) {
  let activeWs = null;
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });
  await page.route('**/api/neblink/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ configured: false }),
    })
  );
  await page.route('**/api/bots', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ bots: [], tempSessions: [] }),
    })
  );
  await page.route('**/api/delegates/*/card/digest', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: 'ready', title: '', summary: '', source: 'cache' }),
    })
  );
  // 卡片 hydration 返回无模型/无用量/无 diff 的裸状态：固定三行必须从挂载起成立。
  await page.route('**/api/delegates/*/card', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        found: true,
        id: 'delegate-fixed-1',
        name: '固定长度验收',
        project: 'stand',
        status: 'running',
        brief: '固定长度与三指标验收任务',
        createdAt: Date.now() - 8000,
      }),
    })
  );

  await page.routeWebSocket(/\/ws/, (ws) => {
    activeWs = ws;
    const pushInit = () => {
      ws.send(
        JSON.stringify({
          type: 'configData',
          config: '{}',
          configured: true,
          onboarding: 'done',
        })
      );
      ws.send(
        JSON.stringify({
          type: 'sessionList',
          sessions: [{ id: 'sess-1', name: 'Test Session', agentName: 'Nebula' }],
          folders: [],
          activeId: 'sess-1',
        })
      );
    };
    pushInit();
    ws.onMessage((msg) => {
      try {
        const data = JSON.parse(String(msg));
        if (data.type === 'init' || data.type === 'auth' || data.type === 'getConfig') {
          pushInit();
        }
      } catch {}
    });
  });

  return {
    sendWs: (payload) => {
      if (!activeWs) throw new Error('WebSocket not connected');
      activeWs.send(JSON.stringify(payload));
    },
  };
}

function makeDelegateContent(id, name, project = 'stand') {
  return [
    `Delegate task started in the background (task #101).`,
    `Executor: Nebula; workspace: D:\\stand\\stand (project '${project}').`,
    `It runs in session ${id} with no project context and no memory; the brief is its entire context.`,
    `Quotable: {{delegate:${id}|${name}}} — paste this token into a reply to reference this run.`,
    `Continuation address: "delegate:${id}".`,
  ].join('\n');
}

async function mountDelegateCard(page) {
  const content = makeDelegateContent('delegate-fixed-1', '固定长度验收');
  await page.evaluate(async ({ content }) => {
    const { restoreFromBackendHistory } = await import('/js/persistence.js');
    const state = (await import('/js/state.js')).default;
    state.activeSessionId = 'sess-1';
    await restoreFromBackendHistory(
      [
        { type: 'user', content: '请观察固定长度卡片' },
        {
          type: 'tool',
          label: 'Delegate',
          summary: '固定长度验收',
          content,
          isError: false,
          input: JSON.stringify({ name: '固定长度验收', project: 'stand', task: '固定长度与三指标验收任务' }),
        },
      ],
      { sessionId: 'sess-1' }
    );
  }, { content });
}

async function cardHeight(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.nf-delegate-card[data-delegate-id="delegate-fixed-1"]');
    return el ? +el.getBoundingClientRect().height.toFixed(2) : 0;
  });
}

let srv;
test.beforeAll(async () => {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  srv = await startStaticServer();
});
test.afterAll(() => {
  srv?.server?.close();
});

test('fixed three-row card: height constant across hydration/usage/local diff/server diff; three metrics only', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { sendWs } = await setupAppRoutes(page);
  await page.goto(srv.baseUrl + '/');
  await page.waitForSelector('#chat');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);

  await mountDelegateCard(page);

  const card = page.locator('.nf-delegate-card[data-delegate-id="delegate-fixed-1"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'running');

  // ① 挂载即固定三行：meta 行常驻（哪怕空），usage-sub 永不存在。
  await expect(card.locator('.nf-dc-meta')).toHaveCount(1);
  await expect(card.locator('.nf-dc-usage-sub')).toHaveCount(0);
  const h0 = await cardHeight(page);
  const rows0 = await card.evaluate((el) => ({
    top: !!el.querySelector('.nf-dc-top'),
    sub: !!el.querySelector('.nf-dc-sub'),
    metaH: el.querySelector('.nf-dc-meta')?.getBoundingClientRect().height ?? 0,
  }));
  expect(rows0.top).toBe(true);
  expect(rows0.sub).toBe(true);
  expect(rows0.metaH).toBeGreaterThanOrEqual(16.5); // 空态行高已预留

  // ② 用量到达（input 1000 + output 300，缓存读 626 → 缓存 62.6%）：高度不变。
  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    inputTokens: 1000,
    outputTokens: 300,
    cacheReadTokens: 626,
    model: 'zhipu/glm-5.3-flash',
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('1.3k tok');
  const h1 = await cardHeight(page);
  expect(Math.abs(h1 - h0)).toBeLessThanOrEqual(0.5);

  // 三指标：缓存 62.6% · 1.3k tok；diff 未到不占槽，明细在 title。
  await expect(card.locator('.nf-dc-cache')).toHaveText(/缓存\s*62\.6%/);
  await expect(card.locator('.nf-dc-cache')).toHaveAttribute(
    'title',
    /整个会话 · 缓存命中 626（占 62\.6%）/
  );
  const metrics1 = await card.evaluate((el) => {
    const row = el.querySelector('.nf-dc-meta-right');
    return {
      children: row ? Array.from(row.children).map((n) => n.className.split(' ')[0]) : [],
      tabular: row ? getComputedStyle(row).fontVariantNumeric : '',
    };
  });
  expect(metrics1.children).toEqual(['nf-dc-cache', 'nf-dc-tokens']);
  expect(metrics1.tabular).toContain('tabular-nums');

  // 反拉伸（作者 2026-12-21 10:01 反馈）：token 读数宽度必须等于同字体自然文本宽度
  // （指标文本禁止字符级 flex 化——字符间不得出现容器 gap 撑出的额外间距）。
  const stretch = await card.evaluate(() => {
    const tok = document.querySelector(
      '.nf-delegate-card[data-delegate-id="delegate-fixed-1"] .nf-dc-tokens'
    );
    const ref = document.createElement('span');
    ref.style.cssText =
      'position:absolute;visibility:hidden;white-space:nowrap;pointer-events:none;';
    ref.textContent = tok.textContent;
    tok.parentNode.insertBefore(ref, tok);
    const natural = ref.getBoundingClientRect().width;
    const actual = tok.getBoundingClientRect().width;
    ref.remove();
    return { natural: +natural.toFixed(2), actual: +actual.toFixed(2) };
  });
  expect(Math.abs(stretch.actual - stretch.natural)).toBeLessThanOrEqual(1.5);

  // ③ 本地 diff 实时上卡（Write/Edit 结果解析）：高度仍不变。
  sendWs({
    type: 'agentToolEnd',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    label: 'Edit',
    summary: 'Updated foo.js',
    content: 'OK:UPDATED foo.js, 12 added, 3 removed\n@@ -1,3 +1,12 @@\n+line',
    isError: false,
    input: { file_path: 'src/foo.js' },
  });
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+12');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-3');
  const h2 = await cardHeight(page);
  expect(Math.abs(h2 - h0)).toBeLessThanOrEqual(0.5);

  // 三指标齐：缓存 · diff · token，分隔点自动出现在后续指标上。
  const metrics2 = await card.evaluate((el) => {
    const row = el.querySelector('.nf-dc-meta-right');
    const kids = row ? Array.from(row.children) : [];
    return {
      children: kids.map((n) => n.className),
      seps: kids.map((n) => getComputedStyle(n, '::before').content),
    };
  });
  expect(metrics2.children).toEqual(['nf-dc-cache', 'nf-dc-diff', 'nf-dc-tokens']);
  expect(metrics2.seps[0]).toBe('none');
  expect(metrics2.seps[1]).toContain('·');
  expect(metrics2.seps[2]).toContain('·');

  // ④ 服务端 worktree diff 快照优先，同样零高度变化。
  sendWs({
    type: 'delegateStatsUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    diffStats: { additions: 42, deletions: 9, files: 4, source: 'worktree' },
  });
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+42');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-9');
  const h3 = await cardHeight(page);
  expect(Math.abs(h3 - h0)).toBeLessThanOrEqual(0.5);

  // 数字变化带翻转动效（上一个值仍在 data-prev / 翻转字符在动画中）。
  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    inputTokens: 4000,
    outputTokens: 800,
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('6.1k tok');
  const flip = await card.evaluate((el) => el.querySelectorAll('.nf-dc-flip-char').length);
  expect(flip).toBeGreaterThan(0);

  // 桌面明暗两版证据。
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(200);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'desktop-light-card.png') });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(200);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'desktop-dark-card.png') });
});

test('prefers-reduced-motion: counters update instantly without flip animation', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  const { sendWs } = await setupAppRoutes(page);
  await page.goto(srv.baseUrl + '/');
  await page.waitForSelector('#chat');
  await page.waitForTimeout(300);

  await mountDelegateCard(page);
  const card = page.locator('.nf-delegate-card[data-delegate-id="delegate-fixed-1"]');
  await expect(card).toBeVisible();

  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    inputTokens: 1000,
    outputTokens: 300,
    cacheReadTokens: 626,
    model: 'zhipu/glm-5.3-flash',
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('1.3k tok');
  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    inputTokens: 4000,
    outputTokens: 800,
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('6.1k tok');

  const rm = await card.evaluate((el) => {
    const char = el.querySelector('.nf-dc-flip-char');
    return char ? getComputedStyle(char).animationName : '(no char)';
  });
  expect(rm).toBe('none');
});

test('mobile 375x812: fixed card, three metrics fit without overflow, dark+light evidence', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    colorScheme: 'dark',
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  const { sendWs } = await setupAppRoutes(page);
  await page.goto(srv.baseUrl + '/');
  await page.waitForSelector('#chat');
  await page.waitForTimeout(300);

  await mountDelegateCard(page);
  await page.evaluate(async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const { navigateTo } = await import('/js/mobile/navController.js').catch(() => ({}));
    if (typeof navigateTo === 'function') navigateTo('chat');
  });
  await page.waitForTimeout(250);

  const card = page.locator('.nf-delegate-card[data-delegate-id="delegate-fixed-1"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'running');

  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    inputTokens: 160256,
    outputTokens: 98528,
    cacheReadTokens: 160256,
    model: 'zhipu/glm-5.3-flash',
  });
  sendWs({
    type: 'delegateStatsUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    diffStats: { additions: 1204, deletions: 87, files: 6, source: 'worktree' },
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('259k tok');
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+1204');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-87');
  await expect(card.locator('.nf-dc-cache')).toHaveText(/缓存\s*100%/);
  await expect(card.locator('.nf-dc-usage-sub')).toHaveCount(0);

  const m = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
    const el = document.querySelector('.nf-delegate-card[data-delegate-id="delegate-fixed-1"]');
    const r = el?.getBoundingClientRect();
    const metaRight = el?.querySelector('.nf-dc-meta-right');
    return {
      docOverflow,
      cardRight: r ? +r.right.toFixed(2) : 0,
      cardH: r ? +r.height.toFixed(2) : 0,
      metaOverflow: metaRight ? metaRight.scrollWidth > metaRight.clientWidth + 1 : false,
    };
  });
  expect(m.docOverflow).toBe(false);
  expect(m.cardRight).toBeLessThanOrEqual(375.5);
  expect(m.cardH).toBeLessThan(110);
  expect(m.metaOverflow).toBe(false);

  await page.waitForTimeout(200);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'mobile-375-dark-card.png') });
  await page.screenshot({ path: join(EVIDENCE_DIR, 'mobile-375-dark.png') });

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(200);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'mobile-375-light-card.png') });
  await page.screenshot({ path: join(EVIDENCE_DIR, 'mobile-375-light.png') });

  await context.close();
});

test('width: metrics group compact & invariant across 320/1440/2560, right-aligned, single-line, no stretch, height constant', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { sendWs } = await setupAppRoutes(page);
  await page.goto(srv.baseUrl + '/');
  await page.waitForSelector('#chat');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);

  await mountDelegateCard(page);
  const card = page.locator('.nf-delegate-card[data-delegate-id="delegate-fixed-1"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'running');

  // 正常数据三指标齐：缓存 62.6% · +7/-2 · 1.3k tok。
  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    inputTokens: 1000,
    outputTokens: 300,
    cacheReadTokens: 626,
    model: 'zhipu/glm-5.3-flash',
  });
  sendWs({
    type: 'delegateStatsUpdate',
    sessionId: 'sess-1',
    nodeSessionId: 'delegate-fixed-1',
    diffStats: { additions: 7, deletions: 2, files: 1, source: 'worktree' },
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('1.3k tok');
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+7');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-2');
  await expect(card.locator('.nf-dc-cache')).toHaveText(/缓存\s*62\.6%/);

  const measure = () =>
    page.evaluate(() => {
      const card = document.querySelector(
        '.nf-delegate-card[data-delegate-id="delegate-fixed-1"]'
      );
      const row = card.querySelector('.nf-dc-meta-right');
      const tok = row.querySelector('.nf-dc-tokens');
      const ref = document.createElement('span');
      ref.style.cssText =
        'position:absolute;visibility:hidden;white-space:nowrap;pointer-events:none;';
      ref.textContent = tok.textContent;
      row.insertBefore(ref, tok);
      const natural = ref.getBoundingClientRect().width;
      ref.remove();
      const cardRect = card.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const tokRect = tok.getBoundingClientRect();
      return {
        groupW: +rowRect.width.toFixed(2),
        groupRight: +rowRect.right.toFixed(2),
        cardRight: +cardRect.right.toFixed(2),
        cardH: +cardRect.height.toFixed(2),
        tokW: +tokRect.width.toFixed(2),
        tokNatural: +natural.toFixed(2),
        tokRects: tok.getClientRects().length,
        tabular: getComputedStyle(row).fontVariantNumeric,
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });

  const m1440 = await measure();
  expect(m1440.docOverflow).toBe(false);
  expect(m1440.tabular).toContain('tabular-nums');
  // 反拉伸核心（作者 2026-12-21 10:01 反馈）：token 读数宽度 == 同字体自然文本宽度
  // （指标文本不得字符级 flex 化——否则容器 gap 落到每两个字符之间把读数撑开）。
  expect(Math.abs(m1440.tokW - m1440.tokNatural)).toBeLessThanOrEqual(1.5);
  // 单行不换行、不撑高。
  expect(m1440.tokRects).toBe(1);
  // 成组靠右：组右缘贴卡片内容右缘（卡 padding 12px + border 1px）。
  const inset = m1440.cardRight - m1440.groupRight;
  expect(inset).toBeGreaterThanOrEqual(12);
  expect(inset).toBeLessThanOrEqual(15);

  // 极窄 320：无溢出、高度不变、组宽不变。
  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForTimeout(250);
  const m320 = await measure();
  expect(m320.docOverflow).toBe(false);
  expect(Math.abs(m320.cardH - m1440.cardH)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(m320.groupW - m1440.groupW)).toBeLessThanOrEqual(1);

  // 超宽 2560：组宽与 1440 完全一致（组不随容器拉开），无溢出、高度不变；出证据图。
  await page.setViewportSize({ width: 2560, height: 1080 });
  await page.waitForTimeout(250);
  const m2560 = await measure();
  expect(m2560.docOverflow).toBe(false);
  expect(Math.abs(m2560.groupW - m1440.groupW)).toBeLessThanOrEqual(1);
  expect(Math.abs(m2560.cardH - m1440.cardH)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(m2560.tokW - m2560.tokNatural)).toBeLessThanOrEqual(1.5);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(200);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'desktop-ultrawide-2560-card.png') });
  await page.screenshot({ path: join(EVIDENCE_DIR, 'desktop-ultrawide-2560.png') });
});
