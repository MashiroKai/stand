#!/usr/bin/env node
// usage-metering-completeness.spec.mjs — token 用量记账完整性批（2026-12-19）验收：
//   ① 面板：总计卡「其中估算 X」「失败尝试消耗（估算）Y」+ 多轮累计口径 tooltip
//      （合计 = 各轮累计 Σ（输入含缓存读/写 + 输出）；「只看实测」开关已按作者令
//      2026-12-23 移除）+ ⓪ 10 轮累计样例钉住口径 + 钻取表估算行标记「估算」+
//      cacheWrite 未上报显示「未上报」+ en 单位 fmtTokens(1e8) === "100M"；
//   ② 回执卡：主数字 = 会话累计合计（input+output），三指标行「缓存命中 % · diff · 总 token」；
//      旧「整个会话 · 缓存命中 X（占 Y%）· 净消耗 Z」副行已移除（作者裁定 2026-12-21），
//      精确命中量/净消耗/公式移入 tooltip；
//   ③ 横栏（delegate 会话状态胶囊）：主数字 = 会话累计合计，本轮为次要信息（「累计 X · 本轮 Y」），
//      刷新后初值 == 服务端会话合计，新一轮增量正确；手机端同一胶囊同源处理；
//   ④ 断言：横栏累计 == 卡片合计 == 面板同会话同窗口合计（同一会话/同一时刻数据）。
// 产出：<evidence>/shots/{panel,card,bar}-<vp>-<theme>.png + readings.json
//
// Run: node tests/usage-metering-completeness.spec.mjs

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const OUT = process.env.NF_EVIDENCE_DIR || join(ROOT, '.stand', 'tmp', 'usage-metering-completeness-20261219', 'evidence');
const SHOTS = join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const ROOT_SID = 'usage-meter-root';
const SID = 'delegate-usage-meter-1';
const AGENT = '用量验收委派';

// 同一会话、同一时刻的口径夹具（服务端会话合计 == 面板同窗口合计）
const SESSION_INPUT = 120_913_332;
const SESSION_OUTPUT = 808_341;
const SESSION_CACHE_READ = 116_000_000;
const SESSION_TOTAL = SESSION_INPUT + SESSION_OUTPUT;
const SESSION_NET = Math.max(0, SESSION_INPUT - SESSION_CACHE_READ) + SESSION_OUTPUT;
const SESSION_SUMMARY = {
  inputTokens: SESSION_INPUT,
  outputTokens: SESSION_OUTPUT,
  cacheReadTokens: SESSION_CACHE_READ,
  cacheWriteTokens: 0,
  totalTokens: SESSION_TOTAL,
  netTokens: SESSION_NET,
  rounds: 42,
};
const EST_IN = 20_000_000;
const EST_OUT = 500_000;
const FAIL_IN = 900_000;
const FAIL_OUT = 90_000;
const panelTotals = () => ({
  totalInput: SESSION_INPUT,
  totalOutput: SESSION_OUTPUT,
  totalCacheRead: SESSION_CACHE_READ,
  totalCacheWrite: 1200,
  count: 5000,
  costEquivalent: 6_500_000,
  estimatedCount: 120,
  estimatedInput: EST_IN,
  estimatedOutput: EST_OUT,
  failedCount: 15,
  failedInput: FAIL_IN,
  failedOutput: FAIL_OUT,
  totalCacheWriteReported: false,
  totalReasoning: null,
});
const DAY_KEYS = (() => {
  const now = new Date();
  const y = now.getFullYear(), m = String(now.getMonth() + 1).padStart(2, '0'), d = String(now.getDate()).padStart(2, '0');
  return { today: `${y}-${m}-${d}`, hour: `${y}-${m}-${d}T01` };
})();

// ⓪ 10 轮累计口径样例（作者令 2026-12-23）：一个 LLM 会话 10 个轮次，第 1 轮 1 万、
// 第 2 轮 1.5 万……每轮计入 = 纯输入（含缓存命中）+ 输出；面板总计 = 10 轮累计
// Σ（输入含缓存 + 输出），缓存命中不得重复累加，也不得只取末轮。
let PANEL_FIXTURE = null;
const TURNS = Array.from({ length: 10 }, (_, i) => ({
  input: 10_000 + i * 5_000, // 第 i+1 轮输入（含缓存命中部分）
  output: 1_000 + i * 100,
  cacheRead: 8_000 + i * 4_000, // 输入中命中缓存的部分（⊆ 输入，不另加）
}));
const TURNS_SUM = TURNS.reduce((s, r) => ({ i: s.i + r.input, o: s.o + r.output, c: s.c + r.cacheRead }), { i: 0, o: 0, c: 0 });
const TURNS_TOTAL = TURNS_SUM.i + TURNS_SUM.o;
const TURNS_LAST = TURNS[TURNS.length - 1].input + TURNS[TURNS.length - 1].output;
const bucketsFor = (dim) => {
  if (dim === 'agent') {
    return [
      {
        key: 'bot:bot-token', count: 3000, inputTokens: 100_000_000, outputTokens: 700_000,
        cacheReadTokens: 96_000_000, cacheWriteTokens: 0, costEquivalent: 4_600_000,
        estimatedCount: 100, estimatedInputTokens: EST_IN, estimatedOutputTokens: EST_OUT,
        failedCount: 15, failedInputTokens: FAIL_IN, failedOutputTokens: FAIL_OUT,
        cacheWriteReported: false, reasoningTokens: null,
      },
      {
        key: 'subagent', count: 2000, inputTokens: 20_913_332, outputTokens: 108_341,
        cacheReadTokens: 20_000_000, cacheWriteTokens: 1200, costEquivalent: 1_900_000,
        estimatedCount: 20, estimatedInputTokens: 0, estimatedOutputTokens: 0,
        failedCount: 0, failedInputTokens: 0, failedOutputTokens: 0,
        cacheWriteReported: true, reasoningTokens: 4321,
      },
    ];
  }
  if (dim === 'provider_model') {
    return [{ key: 'zhipu/glm-5.4', count: 5000, inputTokens: SESSION_INPUT, outputTokens: SESSION_OUTPUT, cacheReadTokens: SESSION_CACHE_READ, cacheWriteTokens: 1200, costEquivalent: 6_500_000 }];
  }
  if (dim === 'day') {
    return [{ key: DAY_KEYS.today, count: 5000, inputTokens: SESSION_INPUT, outputTokens: SESSION_OUTPUT, cacheReadTokens: SESSION_CACHE_READ, cacheWriteTokens: 1200, costEquivalent: 6_500_000 }];
  }
  if (dim === 'hour') {
    return [{ key: DAY_KEYS.hour, count: 5000, inputTokens: SESSION_INPUT, outputTokens: SESSION_OUTPUT, cacheReadTokens: SESSION_CACHE_READ, cacheWriteTokens: 1200, costEquivalent: 6_500_000 }];
  }
  return [];
};

let failures = 0;
const readings = [];
const ok = (name, cond, extra = '') => {
  readings.push({ name, ok: !!cond, extra });
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

async function bootPage(browser, { width = 1440, height = 900, theme = 'light', locale = 'zh-CN' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: theme });
  const page = await context.newPage();
  await page.addInitScript(({ theme, locale }) => {
    try {
      localStorage.setItem('nebflow_token', 'e2e-token');
      localStorage.setItem('nebflow_locale', locale);
      localStorage.setItem('stand_sw', '0');
      localStorage.setItem('nebflow_theme', theme);
      localStorage.setItem('stand_theme', theme);
    } catch { /* noop */ }
  }, { theme, locale });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p.startsWith('/api/usage/aggregate')) {
        const dim = url.searchParams.get('dim') || '';
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...(PANEL_FIXTURE || panelTotals)(), buckets: bucketsFor(dim) }) });
      }
      if (/\/api\/delegates\/[^/]+\/card$/.test(p)) {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({
            found: true, id: SID, name: AGENT, project: 'stand', status: 'running',
            brief: '用量验收任务', createdAt: Date.now() - 90000,
            tokenUsage: SESSION_SUMMARY, diffStats: { additions: 12, deletions: 3, files: 2 },
          }),
        });
      }
      if (/\/api\/delegates\/[^/]+$/.test(p)) {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ record: { id: SID, name: AGENT, executor: 'claude', createdAt: Date.now() - 90000 }, live: { status: 'running' }, verdict: null, task: null, childrenCount: 0 }),
        });
      }
      if (p === '/api/bots') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [{ id: 'bot-token', name: 'Tokenworks' }] }) });
      if (p === '/api/config') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ llm: { providers: { zhipu: { models: [{ id: 'glm-5.4' }] } } } }) });
      if (p === '/api/plugins') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plugins: [], rejected: [] }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.routeWebSocket(/\/ws/, (ws) => {
    const send = (o) => ws.send(JSON.stringify(o));
    const config = () => send({ type: 'configData', config: '{}', configured: true, onboarding: 'done' });
    const sessions = () => send({
      type: 'sessionList',
      sessions: [{ id: ROOT_SID, name: 'root', agentName: 'Nebula' }, { id: SID, name: AGENT, agentName: AGENT }],
      folders: [],
      activeId: ROOT_SID,
    });
    config(); sessions();
    ws.onMessage((raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'getConfig') config();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sessions();
      else if (msg.type === 'getActiveAgents') send({ type: 'activeAgents', agents: [] });
      else if (msg.type === 'getModelOptions') send({ type: 'modelOptions', options: [], current: '' });
      else if (msg.type === 'getHistory') {
        send({ type: 'historyPage', sessionId: msg.sessionId || ROOT_SID, messages: [], hasMore: false, offset: 0 });
      }
    });
  });
  await page.goto('http://localhost:8899/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, ROOT_SID, { timeout: 20000 });
  if (width <= 768) {
    await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });
  }
  await page.evaluate((theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    if (theme === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
  }, theme);
  await page.waitForTimeout(300);
  return { context, page };
}

const injectFrame = (page, obj) => page.evaluate(async (o) => {
  const s = (await import('/js/state.js')).default;
  s.ws.onmessage({ data: JSON.stringify(o) });
}, obj);

const fmtCompact = (n) => {
  if (n < 1000) return `${Math.round(n)}`;
  if (n < 1e6) { const k = n / 1000; return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`; }
  const m = n / 1e6; return `${m.toFixed(2).replace(/\.?0+$/, '')}M`;
};

const shot = async (page, name) => {
  const file = join(SHOTS, name);
  await page.screenshot({ path: file });
  return file;
};

// ── ① 面板 ─────────────────────────────────────────────────────────────────
async function runPanel(browser, { width, theme, tag }) {
  const { context, page } = await bootPage(browser, { width, height: width < 600 ? 844 : 900, theme });
  if (width < 600) {
    await page.waitForSelector('#mobile-dock', { timeout: 15000 });
    await page.click('.dock-key[data-dock="workbench"]');
    await page.waitForSelector('.mobile-page[data-page="workbench"].live', { timeout: 8000 });
    await page.click('.mf-hub-row[data-hub-page="usage"]');
    await page.waitForSelector('.mobile-page[data-page="usage"].live', { timeout: 8000 });
  } else if (await page.locator('#usage-btn').isVisible()) await page.locator('#usage-btn').click();
  else await page.evaluate(async () => { const m = await import('/js/usageDashboard.js'); m.openUsageDashboard(); });
  await page.waitForSelector('#usage-summary .ud-card');
  await page.waitForTimeout(300);

  const cardInfo = await page.evaluate(() => {
    const c = document.querySelector('#usage-summary .ud-card');
    return {
      rawTotal: c?.dataset.rawTotal,
      estimatedTotal: c?.dataset.estimatedTotal,
      failedTotal: c?.dataset.failedTotal,
      value: c?.querySelector('.ud-card-value')?.textContent,
      est: c?.querySelector('.ud-card-est')?.textContent || '',
      failed: c?.querySelector('.ud-card-failed')?.textContent || '',
      title: c?.title || '',
    };
  });
  ok(`[${tag}] panel total card raw total == session total`, cardInfo.rawTotal === String(SESSION_TOTAL), JSON.stringify(cardInfo));
  ok(`[${tag}] panel estimated split rendered`, cardInfo.est.includes('其中估算') || cardInfo.est.includes('Estimated'), cardInfo.est);
  ok(`[${tag}] panel failed attempts split rendered`, cardInfo.failed.includes('失败尝试消耗（估算）') || cardInfo.failed.includes('Failed attempts'), cardInfo.failed);
  ok(`[${tag}] panel total formula tooltip present (multi-turn cumulative caliber)`, cardInfo.title.includes('合计 = 各轮累计') || cardInfo.title.includes('Total = cumulative over turns'), cardInfo.title);
  ok(`[${tag}] panel estimated/failed numeric attributes`, cardInfo.estimatedTotal === String(EST_IN + EST_OUT) && cardInfo.failedTotal === String(FAIL_IN + FAIL_OUT));
  ok(`[${tag}] measured-only toggle removed (作者令 2026-12-23)`, !(await page.locator('.ud-measured-toggle').count()), 'toggle must not exist');

  // drilldown: open today's cell → curve → 展开当日明细
  await page.locator(`.ud-cell[data-date="${DAY_KEYS.today}"]`).first().click();
  await page.waitForSelector('.ud-drill-open', { timeout: 10000 });
  await page.locator('.ud-drill-open').click();
  await page.waitForSelector('#usage-drill table.ud-table tbody tr', { timeout: 10000 });
  await page.waitForTimeout(250);
  const drill = await page.evaluate(() => {
    const table = document.querySelector('#usage-drill table.ud-table');
    const badges = [...table.querySelectorAll('.ud-est-badge')].map((n) => n.textContent);
    const unreported = [...table.querySelectorAll('.ud-unreported')].map((n) => n.textContent);
    const headers = [...table.querySelectorAll('thead th')].map((n) => ({ text: n.textContent, title: n.title }));
    return { badges, unreported, headers };
  });
  ok(`[${tag}] drill table shows estimated row badge`, drill.badges.length > 0 && drill.badges.every((b) => b === '估算' || b === 'Est.'), JSON.stringify(drill.badges));
  ok(`[${tag}] drill table shows unreported cacheWrite`, drill.unreported.length > 0 && drill.unreported.every((t) => t === '未上报' || t === 'Unreported'), JSON.stringify(drill.unreported));
  ok(`[${tag}] drill total header carries formula tooltip`, drill.headers.some((h) => h.title.includes('各轮累计') || h.title.includes('cumulative over turns')), JSON.stringify(drill.headers));

  await shot(page, `panel-${width}-${theme}.png`);
  await context.close();
  return { cardInfo, drill };
}

// ── ⓪ 10 轮累计口径钉（作者令 2026-12-23）───────────────────────────────────
// 面板总计必须 == Σ（每轮纯输入含缓存命中 + 输出），10 轮累计：
// 不重复累加 cacheRead、不只取末轮、不丢轮次。
async function runTenTurnPanel(browser) {
  const tenTurnTotals = () => ({
    totalInput: TURNS_SUM.i,
    totalOutput: TURNS_SUM.o,
    totalCacheRead: TURNS_SUM.c,
    totalCacheWrite: 0,
    count: TURNS.length,
    costEquivalent: 90_000,
    estimatedCount: 0, estimatedInput: 0, estimatedOutput: 0,
    failedCount: 0, failedInput: 0, failedOutput: 0,
    totalCacheWriteReported: false,
    totalReasoning: null,
  });
  PANEL_FIXTURE = tenTurnTotals;
  try {
    const { context, page } = await bootPage(browser, { width: 1440, height: 900, theme: 'light' });
    if (await page.locator('#usage-btn').isVisible()) await page.locator('#usage-btn').click();
    else await page.evaluate(async () => { const m = await import('/js/usageDashboard.js'); m.openUsageDashboard(); });
    await page.waitForSelector('#usage-summary .ud-card');
    await page.waitForTimeout(300);
    const info = await page.evaluate(async (total) => {
      const c = document.querySelector('#usage-summary .ud-card');
      const mod = await import('/js/usageDashboard.js');
      return {
        rawTotal: c?.dataset.rawTotal,
        value: c?.querySelector('.ud-card-value')?.textContent,
        fmt: mod.fmtTokens(total),
        title: c?.title || '',
      };
    }, TURNS_TOTAL);
    ok(`[10t] headline == 10-round cumulative Σ(input incl. cache + output)`, info.rawTotal === String(TURNS_TOTAL), `rawTotal=${info.rawTotal} expected=${TURNS_TOTAL}`);
    ok(`[10t] headline rendered through fmtTokens`, info.value === info.fmt, `${info.value} vs ${info.fmt}`);
    ok(`[10t] cache hits not double-counted (≠ Σ(input+output+cacheRead))`, info.rawTotal !== String(TURNS_TOTAL + TURNS_SUM.c), `+cacheRead would be ${TURNS_TOTAL + TURNS_SUM.c}`);
    ok(`[10t] not last-turn-only`, info.rawTotal !== String(TURNS_LAST), `last turn alone = ${TURNS_LAST}`);
    ok(`[10t] total tooltip carries multi-turn cumulative caliber`, info.title.includes('各轮累计') || info.title.includes('cumulative over turns'), info.title);
    await shot(page, 'panel-10turn.png');
    await context.close();
    return info;
  } finally {
    PANEL_FIXTURE = null;
  }
}

// ── ② 回执卡 + ③ 横栏 ──────────────────────────────────────────────────────
async function mountCard(page) {
  await page.evaluate(async (sid) => {
    const m = await import('/js/delegateCard.js');
    const row = m.delegateCardRowForTool({
      label: 'Delegate',
      content: `Delegate task started in the background.\nQuotable: {{delegate:${sid}|用量验收委派}}`,
      inputJson: { name: '用量验收委派', project: 'stand', task: '用量验收任务', executor: 'Nebula' },
    });
    let host = document.getElementById('usage-card-harness');
    if (!host) {
      host = document.createElement('div');
      host.id = 'usage-card-harness';
      host.style.cssText = 'position:fixed;top:64px;left:24px;z-index:99999;width:min(520px,calc(100vw - 48px));background:var(--color-surface,#fff);padding:8px;border-radius:12px;';
      document.body.appendChild(host);
    }
    host.replaceChildren(row);
  }, SID);
  await page.waitForSelector('.nf-delegate-card .nf-dc-tokens', { timeout: 10000 });
  await page.waitForTimeout(500);
}

async function readCard(page) {
  return page.evaluate(() => {
    const c = document.querySelector('.nf-delegate-card');
    const metricsRow = c?.querySelector('.nf-dc-meta-right');
    return {
      tokens: c?.querySelector('.nf-dc-tokens')?.textContent || '',
      tokensTitle: c?.querySelector('.nf-dc-tokens')?.title || '',
      cache: c?.querySelector('.nf-dc-cache')?.textContent || '',
      cacheTitle: c?.querySelector('.nf-dc-cache')?.title || '',
      metricsCount: metricsRow ? metricsRow.children.length : 0,
      subGone: !c?.querySelector('.nf-dc-usage-sub'),
    };
  });
}

async function readBar(page) {
  return page.evaluate(() => {
    const el = document.getElementById('bgagent-stat-tokens');
    const pillEl = document.querySelector('.bgagent-status-pill #bgagent-stat-tokens');
    return {
      present: !!el,
      text: el?.textContent || '',
      title: el?.title || '',
      inMobilePill: !!pillEl,
      pillText: pillEl?.textContent || '',
    };
  });
}

async function openPopup(page) {
  await page.evaluate(async ([sid, name]) => {
    const m = await import('/js/bgAgentPopup.js');
    m.openStepPopup(sid, name, name);
  }, [SID, AGENT]);
  await page.waitForSelector('#bgagent-stat-tokens', { timeout: 15000 });
  await page.waitForTimeout(700);
}

async function runCardAndBar(browser, { width, theme, tag }) {
  const { context, page } = await bootPage(browser, { width, height: width < 600 ? 844 : 900, theme });

  // —— 回执卡 ——
  await mountCard(page);
  const card = await readCard(page);
  ok(`[${tag}] card headline == session cumulative total`, card.tokens === `${fmtCompact(SESSION_TOTAL)} tok` && card.tokens.includes('121.72M'), JSON.stringify(card));
  ok(`[${tag}] card shows cache-hit % metric (三指标行, verbose subline removed)`,
    card.subGone && card.metricsCount >= 2 && /缓存\s*95\.9%/.test(card.cache), JSON.stringify(card));
  ok(`[${tag}] card cache tooltip carries exact hit count + window`, card.cacheTitle.includes('整个会话') && card.cacheTitle.includes(SESSION_CACHE_READ.toLocaleString('en-US')) && card.cacheTitle.includes('95.9'), card.cacheTitle);
  ok(`[${tag}] card net value moved to token tooltip (legacy formula)`, card.tokensTitle.includes(SESSION_NET.toLocaleString('en-US')), `net=${SESSION_NET}`);
  ok(`[${tag}] card tooltip carries total formula`, card.tokensTitle.includes('合计 = 各轮累计') && card.tokensTitle.includes('整个会话'), card.tokensTitle);
  await shot(page, `card-${width}-${theme}.png`);
  await page.evaluate(() => document.getElementById('usage-card-harness')?.remove());

  // —— 横栏（桌面/手机同一状态胶囊）——
  if (width < 600) {
    await page.evaluate(() => document.body.classList.add('mobile-layer'));
  }
  await openPopup(page);
  const bar0 = await readBar(page);
  const expectedBar0 = `累计 ${fmtCompact(SESSION_TOTAL)} tok`;
  ok(`[${tag}] bar initial == server session cumulative total`, bar0.present && bar0.text.includes(expectedBar0), JSON.stringify(bar0));
  ok(`[${tag}] bar initial not a single-round figure`, !bar0.text.includes('本轮'), bar0.text);
  if (width < 600) {
    ok(`[${tag}] mobile bar uses same pill component (same cumulative text)`, bar0.inMobilePill && bar0.pillText === bar0.text, JSON.stringify(bar0));
  }

  // 新一轮：usageUpdate 只做增量叠加，本轮量作次要信息
  await injectFrame(page, {
    type: 'usageUpdate', sessionId: SID, nodeSessionId: SID,
    inputTokens: 80_000, outputTokens: 1_200, contextWindow: 200_000, compactThreshold: 0.8,
  });
  await page.waitForTimeout(350);
  const bar1 = await readBar(page);
  const expectedRound = fmtCompact(81_200);
  ok(`[${tag}] bar round increment adds to cumulative`, bar1.text.includes(`累计 ${fmtCompact(SESSION_TOTAL + 81_200)} tok`), JSON.stringify(bar1));
  ok(`[${tag}] bar shows this-round as secondary info`, bar1.text.includes('本轮') && bar1.text.includes(expectedRound), bar1.text);
  ok(`[${tag}] bar tooltip carries cumulative + round + formula`, bar1.title.includes('累计') && bar1.title.includes('本轮') && bar1.title.includes('合计 = 各轮累计'), bar1.title);

  // 服务端累计帧（delegateStatsUpdate）为权威基线
  const serverAfter = { ...SESSION_SUMMARY, inputTokens: SESSION_INPUT + 80_000, outputTokens: SESSION_OUTPUT + 1_200, totalTokens: SESSION_TOTAL + 81_200 };
  await injectFrame(page, { type: 'delegateStatsUpdate', sessionId: SID, nodeSessionId: SID, tokenUsage: serverAfter });
  await page.waitForTimeout(350);
  const bar2 = await readBar(page);
  ok(`[${tag}] bar authoritative server frame matches cumulative`, bar2.text.includes(`累计 ${fmtCompact(SESSION_TOTAL + 81_200)} tok`), bar2.text);
  await shot(page, `bar-${width}-${theme}.png`);

  // 横栏累计 == 卡片合计 == 面板同会话同窗口合计（同一 fixture 口径）
  const panelTotal = await page.evaluate(async () => {
    const r = await fetch('/api/usage/aggregate');
    const j = await r.json();
    return (j.totalInput || 0) + (j.totalOutput || 0);
  });
  ok(`[${tag}] bar cumulative == card total == panel same-session total (same fixture)`, SESSION_TOTAL === panelTotal && card.tokens === `${fmtCompact(SESSION_TOTAL)} tok`, `bar0=${expectedBar0} card=${card.tokens} panelTotal=${panelTotal}`);

  // —— 刷新后：横栏初值仍 == 服务端会话合计（不重从 0 累加）——
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, ROOT_SID, { timeout: 20000 });
  await page.evaluate((theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    if (theme === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
    if (window.innerWidth < 600) document.body.classList.add('mobile-layer');
  }, theme);
  await openPopup(page);
  const barReload = await readBar(page);
  ok(`[${tag}] after refresh bar initial == server session total`, barReload.text.includes(expectedBar0), JSON.stringify(barReload));
  // 刷新后新一轮增量
  await injectFrame(page, {
    type: 'usageUpdate', sessionId: SID, nodeSessionId: SID,
    inputTokens: 10_000, outputTokens: 500, contextWindow: 200_000, compactThreshold: 0.8,
  });
  await page.waitForTimeout(350);
  const barReload2 = await readBar(page);
  ok(`[${tag}] after refresh next round increments correctly`, barReload2.text.includes(`累计 ${fmtCompact(SESSION_TOTAL + 10_500)} tok`), barReload2.text);

  // 再刷一次后不残留上一轮的「本轮」增量（回到服务端合计）
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, ROOT_SID, { timeout: 20000 });
  await page.evaluate((theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    if (theme === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
    if (window.innerWidth < 600) document.body.classList.add('mobile-layer');
  }, theme);
  await openPopup(page);
  const barReload3 = await readBar(page);
  ok(`[${tag}] re-enter resets to server session total (no stale round carry-over)`, barReload3.text.includes(expectedBar0) && !barReload3.text.includes('本轮'), barReload3.text);

  await context.close();
  return { card, bar0, bar1, bar2, barReload, barReload2, barReload3 };
}

async function runLocaleEn(browser) {
  const { context, page } = await bootPage(browser, { width: 1440, height: 900, theme: 'light', locale: 'en' });
  if (await page.locator('#usage-btn').isVisible()) await page.locator('#usage-btn').click();
  else await page.evaluate(async () => { const m = await import('/js/usageDashboard.js'); m.openUsageDashboard(); });
  await page.waitForSelector('#usage-summary .ud-card');
  await page.waitForTimeout(300);
  const info = await page.evaluate(async () => {
    const c = document.querySelector('#usage-summary .ud-card');
    const mod = await import('/js/usageDashboard.js');
    return {
      value: c?.querySelector('.ud-card-value')?.textContent,
      estText: c?.querySelector('.ud-card-est')?.textContent || '',
      failedText: c?.querySelector('.ud-card-failed')?.textContent || '',
      fmt100m: mod.fmtTokens(1e8),
    };
  });
  ok(`[en] fmtTokens(1e8) === "100M"`, info.fmt100m === '100M', JSON.stringify(info));
  ok(`[en] panel total uses en M unit (121.7M, not zh/10000M)`, info.value === '121.7M', info.value);
  ok(`[en] en summary copy`, info.estText.includes('Estimated') && info.failedText.includes('Failed attempts'), JSON.stringify(info));
  await context.close();
  return info;
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const all = { panel: {}, cardBar: {} };
    all.tenTurn = await runTenTurnPanel(browser);
    for (const theme of ['light', 'dark']) {
      for (const width of [1440, 390]) {
        const tag = `${width}-${theme}`;
        all.panel[tag] = await runPanel(browser, { width, theme, tag });
        all.cardBar[tag] = await runCardAndBar(browser, { width, theme, tag });
      }
    }
    all.localeEn = await runLocaleEn(browser);
    writeFileSync(join(OUT, 'readings.json'), JSON.stringify({ generatedAt: new Date().toISOString(), checks: readings, data: all }, null, 2));
  } finally {
    await browser.close();
  }
  console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILURE(S)'} — shots in ${SHOTS}`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
