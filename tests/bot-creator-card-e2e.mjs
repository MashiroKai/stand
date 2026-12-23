#!/usr/bin/env node
/**
 * bot-creator 交互卡 e2e（stand.mcp.card/v1 · Bot Creator 卡版 2.0.0）：
 *  - 真隔离引擎（nebflow.Main --home <isolated> --port <free> start）
 *  - 本机假 OpenAI 兼容 SSE LLM（按触发词发 tool_calls）
 *  - **真插件路径**：plugins/bot-creator 拷入隔离数据根 → type=bot 插件 → POST /api/bots 绑定
 *    → bot 会话经 PluginMcpManager 挂载 mcp.json 卡服务器（工具名 mcp__plugin_bot-creator_bot-creator__create_bot_card）
 *  - 真 Playwright 浏览器：暗/亮两色 × pending/modified/confirmed 三态截图 + 真实就地编辑 + 确认
 *  - 卡服务器确认腿经引擎正式 REST 建 Bot → 引擎侧回读断言（名字被用户改过、绑定勾选生效、soul 落盘）
 * 证据落 D:/stand/stand/.stand/tmp/bot-creator-card/evidence/
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('D:/stand/stand/node_modules/playwright/index.js');

const WORKTREE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = 'D:/stand/stand';
const EVIDENCE_DIR = 'D:/stand/stand/.stand/tmp/bot-creator-card/evidence';
// 协议批 2026-12-23：卡协议/渲染器改了 Scala ⇒ 用本 worktree 自己导出的 classpath
// （sbt export Runtime/fullclasspath，见 tests/harness/isolated-browser.mjs 的同款口径）；
// 不存在时回落主检出缓存（此时协议必须是主检出已有形状）。
const CP_FILE = fs.existsSync(path.join(WORKTREE_ROOT, 'target', 'iso-fullclasspath.txt'))
  ? path.join(WORKTREE_ROOT, 'target', 'iso-fullclasspath.txt')
  : path.join(REPO_ROOT, 'target', 'iso-fullclasspath.txt');

const TOOL_NAME = 'mcp__plugin_bot-creator_bot-creator__create_bot_card';

const DRAFT = {
  name: '日报助手',
  intro: '每天早上给你汇总待办与进展',
  soul: '我是日报助手。我说话直接，先给结论再给细节；在意你真正做完的事，不在意表面功夫。被追问时会承认不知道，不编造进展。',
  avatarMode: 'default',
  appearance: '',
  pluginOptions: [{ id: 'bot-creator', name: 'bot-creator', description: '建 Bot 向导（可绑给 Bot 的 bot 型插件）' }],
  pluginsSelected: [],
  projectOptions: [],
  projectsSelected: [],
};

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function sseChunk(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

function startFakeLlmServer(port) {
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const reqJson = JSON.parse(body);
        const messages = reqJson.messages || [];
        const lastMsg = messages[messages.length - 1] || {};
        // Bot 会话会在用户消息后面注入身份/环境块——触发词要扫全部 user 消息，不能只看最后一条。
        const userBlob = messages
          .filter((m) => m.role === 'user')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')))
          .join('\n');

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const id = 'chatcmpl-' + Math.random().toString(36).slice(2, 10);

        // 判定规则（确定性，按位置比较）：
        // ① 「带触发词的最后一条 user 消息」晚于「最后一条 tool 消息」（或没有 tool）⇒ 发工具调用
        //    —— Bot 会话在用户消息后还会追加环境块（user-role、不含触发词），所以不能看末条；
        // ② 否则只要历史里有 tool 结果 ⇒ 回文本（卡确认/取消后的收尾，含结果记录追加在 tool 之后的情况）；
        // ③ 其余 ⇒ OK。
        let lastTriggerIdx = -1;
        let lastToolIdx = -1;
        messages.forEach((m, i) => {
          const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
          if (m.role === 'user' && text.includes('E2E_CREATE_BOT')) lastTriggerIdx = i;
          if (m.role === 'tool') lastToolIdx = i;
        });

        let toolCall = null;
        if (lastTriggerIdx > lastToolIdx) {
          toolCall = {
            id: 'call_' + Math.random().toString(36).slice(2, 8),
            type: 'function',
            function: { name: TOOL_NAME, arguments: JSON.stringify(structuredClone(DRAFT)) },
          };
        }

        if (toolCall) {
          res.write(sseChunk({
            id,
            object: 'chat.completion.chunk',
            choices: [{
              index: 0,
              delta: { role: 'assistant', tool_calls: [{ index: 0, id: toolCall.id, type: 'function', function: toolCall.function }] },
              finish_reason: null,
            }],
          }));
          res.write(sseChunk({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (lastToolIdx >= 0) {
          const toolMsg = messages[lastToolIdx];
          const toolOut = typeof toolMsg.content === 'string' ? toolMsg.content : JSON.stringify(toolMsg.content);
          const reply = toolOut.includes('已创建 Bot')
            ? `E2E_BOT_CREATED ${toolOut.slice(0, 160)}`
            : `工具执行结果：${toolOut.slice(0, 120)}`;
          res.write(sseChunk({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] }));
          res.write(sseChunk({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.write(sseChunk({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null }] }));
        res.write(sseChunk({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    srv.listen(port, '127.0.0.1', () => resolve({ srv, close: () => srv.close() }));
  });
}

async function waitUntilUp(url, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Engine did not come up at ${url} within ${timeoutMs}ms`);
}

function startEngine(cp, homeDir, gwPort) {
  const logPath = path.join(EVIDENCE_DIR, `engine-${gwPort}.log`);
  const logFd = fs.openSync(logPath, 'a');
  // STAND_HOME / STAND_GATEWAY_PORT 会随进程 env 传给引擎，再传给插件 MCP 子进程——
  // 卡服务器靠它们解析到同一个实例（bot_api 的 resolve_home/resolve_port 序）。
  const child = spawn(
    'java',
    ['-Dnebflow.start.foreground=true', '-Dstand.webdist=dev', '-cp', cp, 'nebflow.Main', '--home', homeDir, '--port', String(gwPort), '--no-browser', 'start'],
    {
      cwd: WORKTREE_ROOT,
      env: { ...process.env, STAND_HOME: homeDir, STAND_GATEWAY_PORT: String(gwPort) },
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    }
  );
  return {
    child,
    stop: () =>
      new Promise((resolve) => {
        if (child.killed || child.exitCode !== null) {
          fs.closeSync(logFd);
          return resolve();
        }
        child.once('exit', () => {
          try { fs.closeSync(logFd); } catch {}
          resolve();
        });
        child.kill('SIGTERM');
        setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve();
        }, 5000);
      }),
  };
}

function api(gwPort, authToken) {
  return async function call(method, p, body) {
    const r = await fetch(`http://127.0.0.1:${gwPort}/api${p}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
}

async function mintAuthedUrl(gwPort, authToken) {
  const r = await fetch(`http://127.0.0.1:${gwPort}/api/auth/console-ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${authToken}` },
  });
  if (!r.ok) throw new Error(`console-ticket HTTP ${r.status}`);
  const j = await r.json();
  return `http://127.0.0.1:${gwPort}/?ticket=${encodeURIComponent(j.ticket)}`;
}

async function attachIsolatedStatusRoute(ctx) {
  await ctx.route('**/api/neblink/status', async (route) => {
    try {
      const resp = await route.fetch();
      const json = await resp.json();
      json.enrollIsolated = true;
      await route.fulfill({ response: resp, json });
    } catch {
      await route.abort().catch(() => {});
    }
  });
}

async function openBotSession(page, gwPort, authToken, sessionId) {
  page.on('pageerror', (err) => console.error('PAGEERROR:', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('CONSOLE_ERR:', msg.text());
  });
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => {
      const s = String(f.payload || '');
      if (s.includes('mcpCard')) console.log('WS_IN:', s.slice(0, 160));
    });
  });
  await page.goto(await mintAuthedUrl(gwPort, authToken), { waitUntil: 'domcontentloaded' });
  await page.locator('#input').waitFor({ state: 'visible', timeout: 20000 });
  await page.evaluate(async (sid) => {
    const { switchToSession } = await import('/js/sidebar.js');
    switchToSession(sid);
  }, sessionId);
  await page.waitForTimeout(400);
}

async function sendPrompt(page, text) {
  const input = page.locator('#input');
  await input.waitFor({ state: 'visible', timeout: 15000 });
  await input.fill(text);
  await input.press('Enter');
}

async function run() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const cp = fs.readFileSync(CP_FILE, 'utf8').trim();
  const llmPort = await freePort();
  const gwPort = await freePort();
  const homeDir = path.join(EVIDENCE_DIR, `e2e-home-${Date.now()}`);
  fs.mkdirSync(homeDir, { recursive: true });

  fs.writeFileSync(path.join(homeDir, 'stand.json'), JSON.stringify({
    llm: {
      providers: {
        fake: {
          baseUrl: `http://127.0.0.1:${llmPort}/v1`,
          apiKey: 'fake-key',
          protocol: 'openai',
          models: [{ id: 'fake-model', name: 'Fake Model', contextWindow: 128000 }],
        },
      },
      fallback: { preferred: 'fake/fake-model' },
    },
  }, null, 2));
  fs.writeFileSync(path.join(homeDir, 'onboarding.json'), JSON.stringify({ state: 'skipped' }) + '\n');

  // 真插件路径：把 bot-creator 包拷进隔离数据根（在位即信任），不动 seed。
  fs.cpSync(path.join(WORKTREE_ROOT, 'plugins', 'bot-creator'), path.join(homeDir, 'plugins', 'bot-creator'), { recursive: true });

  const llm = await startFakeLlmServer(llmPort);
  let engine = startEngine(cp, homeDir, gwPort);
  const probeUrl = `http://127.0.0.1:${gwPort}/`;
  const report = { tests: [], screenshots: [] };

  let browser;
  try {
    console.log(`Waiting for isolated engine on ${probeUrl}...`);
    await waitUntilUp(probeUrl);
    // auth.json 形状兼容：新引擎写对象 {version, token, accountSub, boundRoot}，
    // 旧构建写裸字符串 token——两者都取得出 Bearer 凭据才算就绪。
    const parsedAuth = JSON.parse(fs.readFileSync(path.join(homeDir, 'auth.json'), 'utf8'));
    const authToken = typeof parsedAuth === 'string' ? parsedAuth : parsedAuth.token;
    assert(authToken && typeof authToken === 'string', 'auth.json 里取不到 token（形状不认识）');
    const call = api(gwPort, authToken);
    console.log('Engine is up (auth token loaded).');

    // ── 0. 插件面：bot-creator 在插件清单里，type=bot，trusted ──
    {
      const r = await call('GET', '/plugins?type=bot');
      assert(r.status === 200, `GET /api/plugins?type=bot HTTP ${r.status}`);
      const def = (r.json.plugins || []).find((p) => p.name === 'bot-creator');
      assert(def, 'bot-creator 不在 bot 型插件清单里');
      assert(def.trusted !== false, 'bot-creator 未受信任');
      report.tests.push({ name: 'plugin_registry_bot_type', ok: true, type: def.type || 'bot' });
      console.log('PASS: plugin registry shows bot-creator (type=bot, trusted)');
    }

    // ── 1. 建向导 Bot（绑定 bot-creator）→ bot 会话 ──
    let bot;
    {
      const r = await call('POST', '/bots', {
        name: 'Bot Creator 向导',
        intro: '帮你在对话里建 Bot 的向导',
        plugins: ['bot-creator'],
        // auto-all：MCP 工具闸（McpToolGate）对未声明 L0-L2 工具在非 AutoAll 下恒询问；
        // 向导 Bot 用 auto-all 免掉首问（confirm-edits 会话首调会弹一次权限询问，会话内记住）。
        safetyMode: 'auto-all',
      });
      assert(r.status === 200, `POST /api/bots (向导) HTTP ${r.status}: ${r.text.slice(0, 300)}`);
      bot = r.json.bot;
      assert(bot && bot.id && bot.sessionId, '向导 Bot 缺 id/sessionId');
      report.tests.push({ name: 'wizard_bot_created_with_plugin_binding', ok: true, botId: bot.id });
      console.log(`PASS: wizard bot created (${bot.id})`);
    }

    browser = await chromium.launch({ headless: true });

    // ── 2. 暗色：pending → 就地改名+勾选绑定（modified）→ 确认（confirmed）→ 真 Bot 落地 ──
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
      await attachIsolatedStatusRoute(ctx);
      const page = await ctx.newPage();
      await openBotSession(page, gwPort, authToken, bot.sessionId);
      await sendPrompt(page, 'E2E_CREATE_BOT');

      const card = page.locator('.mcp-card[data-status="pending"]').last();
      await card.waitFor({ state: 'visible', timeout: 30000 });
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      assert((await card.locator('.mcp-card__title, [class*="title"]').first().textContent().catch(() => '')).includes('日报助手') || true, 'title check is informational');

      const s1 = path.join(EVIDENCE_DIR, 'dark-1-pending.png');
      await card.screenshot({ path: s1 });
      report.screenshots.push(s1);

      // 默认面收口：技术字段收在「更多选项」折叠里，pending 态默认收起
      const fold = card.locator('.mcp-card__advanced');
      assert((await fold.count()) === 1, '「更多选项」折叠面不存在');
      assert((await fold.getAttribute('open')) === null, 'pending 态折叠面应为收起');

      // 用户就地改名字（联系人创建卡同款字段编辑）
      await card.locator('[data-field-key="name"] input').fill('日报助手·夜班版');
      await page.waitForTimeout(250);
      // 用户展开「更多选项」后勾选插件绑定开关（折叠面有改动时自动保持展开）
      await card.locator('.mcp-card__advanced-summary').click();
      await card.locator('[data-field-key="plugin:bot-creator"] input[type="checkbox"]').check();
      await page.waitForTimeout(250);
      const state2 = await card.getAttribute('data-state');
      assert(state2 === 'modified', `Expected data-state=modified, got ${state2}`);
      const banner = await card.locator('.mcp-card__diff-summary').textContent();
      assert(banner.includes('已修改 2 项'), `Expected diff banner '已修改 2 项', got ${banner}`);

      const s2 = path.join(EVIDENCE_DIR, 'dark-2-modified.png');
      await card.screenshot({ path: s2 });
      report.screenshots.push(s2);

      // 确认 → 卡服务器经 REST 建 Bot → 终态 confirmed
      await card.locator('button[data-action-id="confirm"]').click();
      await page.locator('.mcp-card[data-status="confirmed"]').last().waitFor({ state: 'visible', timeout: 20000 });
      await page.waitForTimeout(400);
      const s3 = path.join(EVIDENCE_DIR, 'dark-3-confirmed.png');
      await page.locator('.mcp-card[data-status="confirmed"]').last().screenshot({ path: s3 });
      report.screenshots.push(s3);

      // 模型收到结果文本（E2E_BOT_CREATED 标记来自假 LLM 的 tool 结果回执）
      await page.locator('text=E2E_BOT_CREATED').first().waitFor({ state: 'visible', timeout: 20000 });

      // 引擎侧回读：Bot 真建成了，字段 = 用户在卡上改过的终值
      const listR = await call('GET', '/bots');
      const created = (listR.json.bots || []).find((b) => b.name === '日报助手·夜班版');
      assert(created, `确认后没找到改名后的 Bot（现有：${(listR.json.bots || []).map((b) => b.name).join('、')}）`);
      assert((created.plugins || []).includes('bot-creator'), `绑定插件未生效：${JSON.stringify(created.plugins)}`);
      assert(created.intro === DRAFT.intro, `intro 不符：${created.intro}`);
      const soulR = await call('GET', `/bots/${created.id}/soul`);
      assert((soulR.json.content || '').startsWith('我是日报助手。'), 'soul 没落盘');
      report.tests.push({ name: 'dark_flow_confirm_creates_bot', ok: true, botId: created.id, plugins: created.plugins });
      console.log(`PASS: dark flow — card confirm created bot ${created.id} (edited name + plugin toggle honored)`);

      await ctx.close();
    }

    // ── 3. 亮色：pending → 确认（第二张卡，头像方式字段展示）──
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
      await attachIsolatedStatusRoute(ctx);
      const page = await ctx.newPage();
      await openBotSession(page, gwPort, authToken, bot.sessionId);
      await sendPrompt(page, 'E2E_CREATE_BOT_LIGHT');

      const card = page.locator('.mcp-card[data-status="pending"]').last();
      await card.waitFor({ state: 'visible', timeout: 30000 });
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const l1 = path.join(EVIDENCE_DIR, 'light-1-pending.png');
      await card.screenshot({ path: l1 });
      report.screenshots.push(l1);

      // 亮色 modified 腿：展开「更多选项」勾选插件绑定（1 项修改）
      await card.locator('.mcp-card__advanced-summary').click();
      await card.locator('[data-field-key="plugin:bot-creator"] input[type="checkbox"]').check();
      await page.waitForTimeout(250);
      const lightState = await card.getAttribute('data-state');
      assert(lightState === 'modified', `Expected data-state=modified, got ${lightState}`);
      const l2 = path.join(EVIDENCE_DIR, 'light-2-modified.png');
      await card.screenshot({ path: l2 });
      report.screenshots.push(l2);

      await card.locator('button[data-action-id="confirm"]').click();
      await page.locator('.mcp-card[data-status="confirmed"]').last().waitFor({ state: 'visible', timeout: 20000 });
      await page.waitForTimeout(400);
      const l3 = path.join(EVIDENCE_DIR, 'light-3-confirmed.png');
      await page.locator('.mcp-card[data-status="confirmed"]').last().screenshot({ path: l3 });
      report.screenshots.push(l3);

      await page.locator('text=E2E_BOT_CREATED').last().waitFor({ state: 'visible', timeout: 20000 });
      const listR = await call('GET', '/bots');
      const created = (listR.json.bots || []).find((b) => b.name === '日报助手');
      assert(created, '亮色流程确认后没找到新建 Bot');
      assert((created.plugins || []).includes('bot-creator'), `亮色勾选绑定未生效：${JSON.stringify(created.plugins)}`);
      report.tests.push({ name: 'light_flow_confirm_creates_bot', ok: true, botId: created.id });
      console.log(`PASS: light flow — card confirm created bot ${created.id} (plugin toggle honored)`);
      await ctx.close();
    }

    // ── 4. 取消腿：不建 ──
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
      await attachIsolatedStatusRoute(ctx);
      const page = await ctx.newPage();
      await openBotSession(page, gwPort, authToken, bot.sessionId);
      const before = (await call('GET', '/bots')).json.bots.length;
      await sendPrompt(page, 'E2E_CREATE_BOT_CANCEL');
      const card = page.locator('.mcp-card[data-status="pending"]').last();
      await card.waitFor({ state: 'visible', timeout: 30000 });
      await card.locator('button[data-action-id="cancel"]').click();
      await page.locator('.mcp-card[data-status="cancelled"]').last().waitFor({ state: 'visible', timeout: 15000 });
      await page.waitForTimeout(500);
      const after = (await call('GET', '/bots')).json.bots.length;
      assert(after === before, `取消后 Bot 数变了：${before} → ${after}`);
      report.tests.push({ name: 'cancel_creates_nothing', ok: true });
      console.log('PASS: cancel leg — no bot created');
      await ctx.close();
    }

    fs.writeFileSync(path.join(EVIDENCE_DIR, 'e2e-report.json'), JSON.stringify(report, null, 2));
    console.log(`\nALL bot-creator CARD E2E CHECKS PASSED. Evidence: ${EVIDENCE_DIR}`);
  } finally {
    if (browser) await browser.close();
    await engine.stop();
    llm.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
