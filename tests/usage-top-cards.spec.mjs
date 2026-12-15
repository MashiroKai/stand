// usage-top-cards.spec.mjs — 「最耗 agent / 最耗模型」排名与副行钉子（task-4755 第二刀）。
//
// 口径（作者令 2026-12-14 03:23「去掉这行副行」）：
//   A. 两张最耗卡只留名称，**无副行数字**（恒「0」那行一起消失）；
//   B. 排名照样修：按桶级 costEquivalent（计费等效，与总消耗卡同口径）选真正的
//      Top——桶级字段由后端 UsageBucket 发出（公式单源 UsageCounters.costEquivalent），
//      前端 pickTop/热力图维度排名读同一字段；热力图按维度聚焦时必须取真 Top。
//   C. 最耗模型卡按「provider 小字在上、模型名在下」两行展示（模型名不截断）；
//      最耗 agent 卡名字单行省略不拆词。
//
// 🔴 防复活形态：夹具让**字典序第一个桶刻意不是最大**（agent-alpha < subagent < temp
// 的 key 序、cost 序相反），并携带新契约的桶级 costEquivalent。旧码（无副行逻辑 +
// 恒取第一个桶）下本 spec 必红：副行「0」会出现。桶级字段的**发出端**由 Scala 钉
// （UsageRecordStoreSpec / UsageAggCacheSpec task-4755 用例），两端各钉各的。
//
// Run: node <stand>/node_modules/@playwright/test/cli.js test tests/usage-top-cards.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

const SID = 'usage-top-root-session';

// 桶级计费等效 = (in - cr) + cr*0.1（与后端 UsageCounters.costEquivalent 同式）。
const costOf = (ti, to, cr) => (ti - cr) + Math.trunc(cr * 0.1);
const bucket = (key, count, ti, to, cr, cwr) => ({
  key, count, inputTokens: ti, outputTokens: to, cacheReadTokens: cr, cacheWriteTokens: cwr,
  costEquivalent: costOf(ti, to, cr),
});

// 字典序：agent-alpha < subagent < temp；成本序：subagent(65 万) ≫ temp(2.75 万) > agent-alpha(1 万)。
const AGENT_BUCKETS = [
  bucket('agent-alpha', 10, 10_000, 1_000, 0, 0),
  bucket('subagent', 79_494, 2_000_000, 400_000, 1_500_000, 50_000),
  bucket('temp', 4, 50_000, 6_000, 25_000, 1_000),
];
// 字典序：google/aaa-model < google/deepseek-flash；成本序相反。
// 模型维度已按 provider+模型 分行（dim=provider_model，键 = provider/model）。
const MODEL_BUCKETS = [
  bucket('google/aaa-model', 5, 10_000, 1_000, 0, 0),
  bucket('google/deepseek-flash', 26_510, 400_000, 60_000, 72_000, 3_000),
];

async function mountRoutes(page) {
  const aggCalls = [];
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('nebflow_theme', 'dark');
    localStorage.setItem('stand_theme', 'dark');
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p.startsWith('/api/usage/aggregate')) {
      const dim = url.searchParams.get('dim') || '';
      const agentF = url.searchParams.get('agent') || '';
      aggCalls.push({ dim, agent: agentF, url: route.request().url() });
      const totals = { totalInput: 2_460_000, totalOutput: 467_000, totalCacheRead: 1_525_000, totalCacheWrite: 51_000, count: 79_508, costEquivalent: 1_087_500 };
      let buckets = [];
      if (dim === 'agent') {
        const list = agentF ? AGENT_BUCKETS.filter((b) => b.key === agentF) : AGENT_BUCKETS;
        buckets = list;
      } else if (dim === 'provider_model') {
        buckets = MODEL_BUCKETS;
      } else if (dim === 'day') {
        buckets = [{ key: new Date().toISOString().slice(0, 10), count: 92, inputTokens: 3000, outputTokens: 600, cacheReadTokens: 1800, cacheWriteTokens: 90 }];
      } else if (dim === 'hour') {
        buckets = [{ key: `${new Date().toISOString().slice(0, 10)}T01`, count: 40, inputTokens: 3000, outputTokens: 600, cacheReadTokens: 1800, cacheWriteTokens: 90 }];
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...totals, buckets }) });
    }
    if (p === '/api/bots') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bots: [] }) });
    if (p === '/api/config') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ llm: { providers: { google: { models: [{ id: 'gemini-4-hydrogen' }] } } } }) });
    if (p === '/api/plugins') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plugins: [], rejected: [] }) });
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    let rel = p === '/' ? '/index.html' : p;
    rel = normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const filePath = join(WEB, rel);
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(filePath)] || 'application/octet-stream', body: readFileSync(filePath) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  return aggCalls;
}

async function bootAndOpen(page) {
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig(); sendSessions();
    ws.onMessage((raw) => {
      let parsed; try { parsed = JSON.parse(raw); } catch { return; }
      if (parsed.type === 'getConfig') sendConfig();
      else if (parsed.type === 'getSessions' || parsed.type === 'listSessions') sendSessions();
      else if (parsed.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: parsed.sessionId, messages: [], hasMore: false, offset: 0 }));
    });
  });
  await page.goto('http://127.0.0.1/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 15000 });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.locator('#usage-btn').click();
  await expect(page.locator('#usage-dashboard')).toBeVisible();
  await expect(page.locator('#usage-summary .ud-card').first()).toBeVisible();
}

test('最耗卡选真 Top、不带副行；热力图维度聚焦取真 Top（desktop, dark, zh-CN）', async ({ page }) => {
  const aggCalls = await mountRoutes(page);
  await bootAndOpen(page);

  // B：不筛选时 Top = 真实最大者（夹具的字典序头 agent-alpha / aaa-model 都不是最大）
  const topAgentCard = page.locator('#usage-summary .ud-card', { hasText: '最耗 agent' });
  const topModelCard = page.locator('#usage-summary .ud-card', { hasText: '最耗模型' });
  await expect(topAgentCard.locator('.ud-topagent-name')).toHaveText('子智能体');
  await expect(topModelCard.locator('.ud-topmodel-provider')).toHaveText('google');
  await expect(topModelCard.locator('.ud-topmodel-name')).toHaveText('deepseek-flash');
  await expect(topModelCard).toHaveAttribute('title', 'google · deepseek-flash');

  // C：最耗模型 = 两行（provider 小字在上、模型名在下，模型名不截断）；
  //    最耗 agent 名字单行省略不拆词（完整名见 title）。
  await expect(topModelCard.locator('.ud-topmodel')).toHaveCSS('display', 'flex');
  await expect(topModelCard.locator('.ud-topmodel')).toHaveCSS('flex-direction', 'column');
  await expect(topModelCard.locator('.ud-topmodel-provider')).toHaveCSS('font-size', '11px');
  await expect(topModelCard.locator('.ud-topmodel-name')).toHaveCSS('white-space', 'normal');
  await expect(topAgentCard.locator('.ud-card-value')).toHaveCSS('white-space', 'nowrap');
  await expect(topAgentCard.locator('.ud-card-value')).toHaveCSS('text-overflow', 'ellipsis');
  await expect(topAgentCard.locator('.ud-topagent-name')).toHaveCSS('white-space', 'nowrap');

  // A：两张最耗卡只留名称——无 .ud-card-sub（旧码在此处渲染「0」副行 ⇒ 必红）
  await expect(topAgentCard.locator('.ud-card-sub')).toHaveCount(0);
  await expect(topModelCard.locator('.ud-card-sub')).toHaveCount(0);

  // B（热力图维度排名同源）：切「按 agent」聚焦 → rank 取真 Top（subagent），
  // 发出 dim=day&agent=subagent 的日聚合请求（旧码恒取字典序头 agent-alpha ⇒ 必红）
  await page.locator('#usage-heat-dims .ud-hdim[data-dim="agent"]').click();
  await expect.poll(() => aggCalls.filter((c) => c.dim === 'day' && c.agent === 'subagent').length).toBeGreaterThan(0);

  // 筛选态：Top = 被筛的那个桶（唯一桶），同样无副行
  await page.selectOption('#usage-filter-agent', 'temp');
  await expect(topAgentCard.locator('.ud-topagent-name')).toHaveText('临时会话');
  await expect(topAgentCard.locator('.ud-card-sub')).toHaveCount(0);
});
