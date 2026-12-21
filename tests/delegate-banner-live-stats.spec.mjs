import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const WEB_ROOT = resolve('src/main/resources/web');
const EVIDENCE_DIR = resolve('../../tmp/main-banner-live-stats-20261215/evidence');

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

async function setupAppRoutes(page, { delegateCards = {} } = {}) {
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
  await page.route('**/api/delegates/*/card', (route) => {
    const url = route.request().url();
    const m = url.match(/\/api\/delegates\/([^/]+)\/card/);
    const id = m ? decodeURIComponent(m[1]) : 'unknown';
    const custom = delegateCards[id];
    if (custom) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(custom),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        found: true,
        id,
        name: id,
        status: 'running',
        brief: '后台执行任务',
        createdAt: Date.now(),
      }),
    });
  });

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

async function mountDelegateCard(page, { id, name, project = 'stand', startedAgo = 9000 }) {
  const now = Date.now();
  const cardData = {
    found: true,
    id,
    name,
    project,
    status: 'running',
    brief: '实时统计测试任务',
    createdAt: now - startedAgo,
  };
  // Ensure API mock returns this card before mount.
  await page.route('**/api/delegates/*/card', (route) => {
    const url = route.request().url();
    const m = url.match(/\/api\/delegates\/([^/]+)\/card/);
    const cid = m ? decodeURIComponent(m[1]) : 'unknown';
    if (cid === id) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(cardData),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        found: true,
        id: cid,
        name: cid,
        status: 'running',
        brief: '后台执行任务',
        createdAt: Date.now(),
      }),
    });
  });
  await page.evaluate(
    async ({ content, id: did, name: dname, project: dproj }) => {
      const { restoreFromBackendHistory } = await import('/js/persistence.js');
      const state = (await import('/js/state.js')).default;
      state.activeSessionId = 'sess-1';
      await restoreFromBackendHistory(
        [
          { type: 'user', content: '请观察横幅实时显示' },
          {
            type: 'tool',
            label: 'Delegate',
            summary: dname,
            content,
            isError: false,
            input: JSON.stringify({ name: dname, project: dproj, task: '实时统计测试任务' }),
          },
        ],
        { sessionId: 'sess-1' }
      );
    },
    { content: makeDelegateContent(id, name, project), id, name, project }
  );
}

let srv;
test.beforeAll(async () => {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  srv = await startStaticServer();
});
test.afterAll(() => {
  srv?.server?.close();
});

test('pure parsers match DiffUtil result contract', async ({ page }) => {
  await setupAppRoutes(page);
  await page.goto(srv.baseUrl + '/');
  await page.waitForSelector('#chat');
  const result = await page.evaluate(async () => {
    const mod = await import('/js/delegateCard.js');
    const p = mod.parseToolResultDiff;
    return {
      updated: p('OK:UPDATED foo.js, 12 added, 3 removed\n@@ -1,3 +1,12 @@\n+line', 'src/foo.js'),
      updatedMulti: p('OK:UPDATED bar.js, 1 added, 0 removed\n@@ -0,0 +1,1 @@\n+x', ''),
      created: p('OK:CREATED baz.js, 5 lines\n@@ -0,0 +1,5 @@\n+a', 'src/baz.js'),
      createdSingular: p('OK:CREATED one.js, 1 line', ''),
      noPathUpdated: p('OK:UPDATED q.js, 2 added, 1 removed', ''),
      garbage: p('File created successfully', 'src/x.js'),
      nonString: p(null, 'src/x.js'),
      compact: [mod.formatCompactTokens(999), mod.formatCompactTokens(1500), mod.formatCompactTokens(21000), mod.formatCompactTokens(2100000)],
      diffNull: mod.normalizeDiffStats({ additions: 0, deletions: 0, files: 0 }),
      diffNorm: mod.normalizeDiffStats({ added: 4, removed: 2, files: 1 }),
    };
  });
  expect(result.updated).toEqual({ path: 'src/foo.js', additions: 12, deletions: 3 });
  expect(result.updatedMulti).toEqual({ path: 'bar.js', additions: 1, deletions: 0 });
  expect(result.created).toEqual({ path: 'src/baz.js', additions: 5, deletions: 0 });
  expect(result.createdSingular).toEqual({ path: 'one.js', additions: 1, deletions: 0 });
  expect(result.noPathUpdated).toEqual({ path: 'q.js', additions: 2, deletions: 1 });
  expect(result.garbage).toBeNull();
  expect(result.nonString).toBeNull();
  expect(result.compact).toEqual(['999', '1.5k', '21k', '2.1M']);
  expect(result.diffNull).toBeNull();
  expect(result.diffNorm).toEqual({ additions: 4, deletions: 2, files: 1 });
});

test('running banner accumulates live tokens and local diff, ticks elapsed each second, pauses when blurred, server diff wins, and captures desktop light/dark', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { sendWs } = await setupAppRoutes(page);
  await page.goto(srv.baseUrl + '/');
  await page.waitForSelector('#chat');
  await page.waitForTimeout(300);

  const id = 'delegate-banner-1';
  await mountDelegateCard(page, { id, name: '横幅实时统计' });

  const card = page.locator(`.nf-delegate-card[data-delegate-id="${id}"]`);
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'running');
  // Fixed 3-row structure (2026-12-21 ruling): the meta row is ALWAYS mounted,
  // even before any stats arrive (empty state reserved via CSS min-height).
  const metaCount = await card.locator('.nf-dc-meta').count();

  // 1) Round 1 usageUpdate: input 1200 + output 300 -> 1.5k tok, model refreshed.
  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: id,
    inputTokens: 1200,
    outputTokens: 300,
    model: 'openai/gpt-5-mini',
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('1.5k tok');
  await expect(card.locator('.nf-dc-model')).toHaveText('gpt-5-mini');
  await expect(card.locator('.nf-dc-tokens')).toHaveAttribute('title', /1,200.*300.*1,500/);

  // 2) Edit tool result accumulates local diff (+12 / -3, 1 file).
  sendWs({
    type: 'agentToolEnd',
    sessionId: 'sess-1',
    nodeSessionId: id,
    label: 'Edit',
    summary: 'Updated foo.js',
    content: 'OK:UPDATED foo.js, 12 added, 3 removed\n@@ -1,3 +1,12 @@\n+line',
    isError: false,
    input: { file_path: 'src/foo.js' },
  });
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+12');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-3');
  await expect(card.locator('.nf-dc-diff')).toHaveAttribute('title', /变更 1 个文件.*\+12 \/ -3/);

  // 3) Write tool result adds a created file (+5 lines, 0 removed) -> +17 / -3, 2 files.
  sendWs({
    type: 'agentToolEnd',
    sessionId: 'sess-1',
    nodeSessionId: id,
    label: 'Write',
    summary: 'Created bar.js',
    content: 'OK:CREATED bar.js, 5 lines\n@@ -0,0 +1,5 @@\n+a',
    isError: false,
    input: { file_path: 'src/bar.js' },
  });
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+17');
  await expect(card.locator('.nf-dc-diff')).toHaveAttribute('title', /变更 2 个文件/);

  // 4) Failed tool result and non-write tool result are ignored.
  sendWs({
    type: 'agentToolEnd',
    sessionId: 'sess-1',
    nodeSessionId: id,
    label: 'Edit',
    summary: 'failed',
    content: 'OK:UPDATED foo.js, 99 added, 99 removed',
    isError: true,
    input: { file_path: 'src/foo.js' },
  });
  sendWs({
    type: 'agentToolEnd',
    sessionId: 'sess-1',
    nodeSessionId: id,
    label: 'Read',
    summary: 'Read foo.js',
    content: 'const a = 1;',
    isError: false,
    input: { file_path: 'src/foo.js' },
  });
  await page.waitForTimeout(200);
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+17');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-3');

  // 5) Second usage round accumulates: +500 input +100 output -> 2.1k tok.
  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: id,
    inputTokens: 500,
    outputTokens: 100,
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('2.1k tok');

  // Rolling flip counter runs for updated values.
  const flipCheck = await card.evaluate((el) => {
    const flipping = el.querySelectorAll('.nf-dc-flip-char.is-flipping-up');
    const rightEl = el.querySelector('.nf-dc-meta-right');
    return {
      flipCount: flipping.length,
      tabular: rightEl ? getComputedStyle(rightEl).fontVariantNumeric : '',
    };
  });
  expect(flipCheck.flipCount).toBeGreaterThan(0);
  expect(flipCheck.tabular).toContain('tabular-nums');

  // 6) Elapsed ticks every second while visible (was 5s before this change).
  const t0 = await card.locator('.nf-dc-elapsed').textContent();
  await page.waitForTimeout(1300);
  const t1 = await card.locator('.nf-dc-elapsed').textContent();
  expect(t1).not.toBe(t0);

  // 7) Blur pauses stat refresh (zero DOM churn); focus catches up to the latest value.
  await page.evaluate(() => {
    window.__bannerTokMutations = 0;
    const target = document.querySelector(
      '.nf-delegate-card[data-delegate-id="delegate-banner-1"] .nf-dc-tokens'
    );
    const obs = new MutationObserver(() => {
      window.__bannerTokMutations += 1;
    });
    obs.observe(target, { childList: true, characterData: true, subtree: true });
    window.__bannerTokObs = obs;
    window.dispatchEvent(new Event('blur'));
  });
  // 2.1k + 1,200 + 400 = 3.7k tok
  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: id,
    inputTokens: 1200,
    outputTokens: 400,
  });
  await page.waitForTimeout(450);
  const pausedMutations = await page.evaluate(() => window.__bannerTokMutations);
  expect(pausedMutations).toBe(0);
  await expect(card.locator('.nf-dc-tokens')).toHaveText('2.1k tok');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card.locator('.nf-dc-tokens')).toHaveText('3.7k tok');
  await page.evaluate(() => window.__bannerTokObs?.disconnect());

  // 8) Server-worktree diffStats wins over locally accumulated diff.
  sendWs({
    type: 'delegateStatsUpdate',
    sessionId: 'sess-1',
    nodeSessionId: id,
    diffStats: { additions: 42, deletions: 9, files: 4, source: 'worktree' },
  });
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+42');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-9');
  await expect(card.locator('.nf-dc-diff')).toHaveAttribute('title', /变更 4 个文件/);
  // Local tool results no longer override the authoritative server stats.
  sendWs({
    type: 'agentToolEnd',
    sessionId: 'sess-1',
    nodeSessionId: id,
    label: 'Edit',
    summary: 'Updated baz.js',
    content: 'OK:UPDATED baz.js, 5 added, 1 removed',
    isError: false,
    input: { file_path: 'src/baz.js' },
  });
  await page.waitForTimeout(200);
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+42');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-9');

  expect(metaCount).toBeLessThanOrEqual(1);

  // Desktop light + dark evidence
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(200);
  const lightOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(lightOverflow).toBe(false);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'after-desktop-light-card.png') });
  await page.screenshot({ path: join(EVIDENCE_DIR, 'after-desktop-light.png') });

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(200);
  const darkOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(darkOverflow).toBe(false);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'after-desktop-dark-card.png') });
  await page.screenshot({ path: join(EVIDENCE_DIR, 'after-desktop-dark.png') });
});

test('mobile 390x844 banner shows live tokens/diff/elapsed in dark and light with zero overflow', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    colorScheme: 'dark',
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  const { sendWs } = await setupAppRoutes(page);
  await page.goto(srv.baseUrl + '/');
  await page.waitForSelector('#chat');
  await page.waitForTimeout(300);

  const id = 'delegate-banner-mob-1';
  await mountDelegateCard(page, { id, name: '移动端横幅实时统计', project: 'stand-web-ui', startedAgo: 18000 });
  await page.evaluate(async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const { navigateTo } = await import('/js/mobile/navController.js').catch(() => ({}));
    if (typeof navigateTo === 'function') navigateTo('chat');
  });
  await page.waitForTimeout(250);

  const card = page.locator(`.nf-delegate-card[data-delegate-id="${id}"]`);
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'running');

  sendWs({
    type: 'usageUpdate',
    sessionId: 'sess-1',
    nodeSessionId: id,
    inputTokens: 4800,
    outputTokens: 1200,
    model: 'google/gemini-4-hydrogen',
  });
  sendWs({
    type: 'agentToolEnd',
    sessionId: 'sess-1',
    nodeSessionId: id,
    label: 'Edit',
    summary: 'Updated mobile.css',
    content: 'OK:UPDATED mobile.css, 24 added, 6 removed\n@@ -1,6 +1,24 @@\n+a',
    isError: false,
    input: { file_path: 'src/mobile.css' },
  });
  await expect(card.locator('.nf-dc-tokens')).toHaveText('6k tok');
  await expect(card.locator('.nf-dc-diff-add')).toHaveText('+24');
  await expect(card.locator('.nf-dc-diff-del')).toHaveText('-6');
  await expect(card.locator('.nf-dc-model')).toHaveText('gemini-4-hydrogen');

  // Elapsed ticks each second on mobile too.
  const t0 = await card.locator('.nf-dc-elapsed').textContent();
  await page.waitForTimeout(1300);
  const t1 = await card.locator('.nf-dc-elapsed').textContent();
  expect(t1).not.toBe(t0);

  const metrics = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
    const cards = Array.from(document.querySelectorAll('.nf-delegate-card'));
    const boxes = cards.map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, iw: window.innerWidth };
    });
    const metaRight = document.querySelector('.nf-delegate-card .nf-dc-meta-right');
    const metaOverflow = metaRight ? metaRight.scrollWidth > metaRight.clientWidth + 1 : false;
    return { docOverflow, boxes, metaOverflow };
  });
  expect(metrics.docOverflow).toBe(false);
  expect(metrics.metaOverflow).toBe(false);
  for (const r of metrics.boxes) {
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.right).toBeLessThanOrEqual(r.iw + 0.5);
  }

  await page.waitForTimeout(200);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'after-mobile-dark-card.png') });
  await page.screenshot({ path: join(EVIDENCE_DIR, 'after-mobile-dark.png') });

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(200);
  await card.screenshot({ path: join(EVIDENCE_DIR, 'after-mobile-light-card.png') });
  await page.screenshot({ path: join(EVIDENCE_DIR, 'after-mobile-light.png') });

  await context.close();
});
