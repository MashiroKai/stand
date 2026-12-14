#!/usr/bin/env node
// thinking-per-role-regression.mjs — thinking-mode-gap 阶段 2 真浏览器回归（隔离实例，宿主 :6138 零接触）
//
// 验收面（经理任务 #4745 阶段 2「按角色配置、模型与思考成对、端点如实标注」）：
//   A. capsNode 有条目：GET /api/models/thinking-caps 含 zhipu/glm-5.4（不可关，
//      knob=output_config.effort）与 irical/deepseek-flash（可关，minimal→low 映射）。
//   B. 设置页角色级成对控件（样张视图②）：三类槽思考下拉（mp-settings-role-thinking）
//      + Temp 独立思考行（data-role=temp-thinking，模型格禁用）。
//   C. 槽位思考写路只认角色：改 bot-default 槽 → GET /api/agents/bot-default/thinking
//      回读；改 Temp 行 → GET /api/agents/temp/thinking 回读；「跟随」= null 整键语义。
//   D. 输入栏浮层如实标注（样张视图①）：选 zhipu/glm-5.4 →「关」行 disabled +
//      「不可关」短标记（口径 A，点不出假关态）；选 irical/deepseek-flash →
//      minimal 行 sub 显示端点 400 自动映射去向（reasoning_effort:low）。
//   E. Bot 页成对字段（样张视图③）：创建弹窗两个 .bot-thinking-picker → 建 Bot →
//      GET /api/bots/:id 回读 mainThinking / subagentThinking。
//   F. 零 console error + 零横向溢出（scrollWidth ≤ innerWidth）+ 1440/390 × 明暗 4 组合实拍。
//
// 形态：standalone node（仿 per-session-model-thinking-isolation.mjs）——隔离 home
// 自配 provider 种子（zhipu anthropic 面 / irical openai 面，引擎内置能力表按
// baseUrl 对齐命中），`--foreground` 起网关（回收自证），classpath 走
// tests/harness/isolated-browser.mjs 的 ensureClasspath（Windows sbt.bat 坑已收单点）。
// 证据落 checkout 之外：.stand/tmp/task-4745-379d1644/evidence/。
//
// Run: node tests/thinking-per-role-regression.mjs
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureClasspath, mintConsoleTicket } from './harness/isolated-browser.mjs';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
// 资源目录在 checkout 之外（.stand/tmp/<task>/）：evidence 永久留档，home 跑完即焚。
const TASK_TMP = process.env.NEBFLOW_ROLE_REGRESSION_TMP
  || path.resolve(REPO, '..', '..', 'tmp', 'task-4745-379d1644');
const EVIDENCE_DIR = path.join(TASK_TMP, 'evidence', 'pw-regression');
const HOME_DIR = path.join(TASK_TMP, 'e2e-home');
const ENGINE_LOG = path.join(EVIDENCE_DIR, 'gateway.log');

const TOKEN = 'e2e-thinking-role-token-20261214';

fs.rmSync(HOME_DIR, { recursive: true, force: true });
fs.mkdirSync(HOME_DIR, { recursive: true });
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

// ── 隔离 home 种子：两家 provider，端点键与引擎内置能力表逐字对齐 ─────────────
//   zhipu  (anthropic) https://open.bigmodel.cn/api/anthropic → …/v1/messages
//          glm-5.4: canOff=false（口径 A：不发关态）+ knob=output_config.effort
//   irical (openai)    https://sub.lrical.com/v1 → …/chat/completions
//          deepseek-flash: canOff=true + minimal→low / medium→high（端点 400 自动映射）
fs.writeFileSync(path.join(HOME_DIR, 'auth.json'), JSON.stringify(TOKEN), 'utf8');
fs.writeFileSync(path.join(HOME_DIR, 'onboarding.json'), JSON.stringify({ state: 'skipped' }), 'utf8');
fs.writeFileSync(
  path.join(HOME_DIR, 'nebflow.json'),
  JSON.stringify(
    {
      features: { neblink: true, friends: true, bot: true },
      workSchedule: { enabled: false },
      safety: { defaultMode: 'auto-all' },
      thinking: { enabled: true, budgetTokens: 8192, effort: 'medium' },
      llm: {
        fallback: { preferred: 'zhipu/glm-5.4' },
        providers: {
          zhipu: {
            baseUrl: 'https://open.bigmodel.cn/api/anthropic',
            apiKey: 'dummy-zhipu-role-regression',
            protocol: 'anthropic',
            models: [{ id: 'glm-5.4', contextWindow: 32768 }],
          },
          irical: {
            baseUrl: 'https://sub.lrical.com/v1',
            apiKey: 'dummy-irical-role-regression',
            protocol: 'openai',
            models: [{ id: 'deepseek-flash', contextWindow: 32768 }],
          },
        },
      },
    },
    null,
    2
  ),
  'utf8'
);

// 宿主 agents 树只读种子（harness 同款）：全新 home 缺 `agents/` 会让
// agents/Nebula/agent.json 与 avatar/meta 双 404，把「零 console error」打成假红。
const HOST_ROOT = process.env.STAND_HOST_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.stand');
(function copyAgents() {
  const src = path.join(HOST_ROOT, 'agents');
  if (!fs.existsSync(src)) {
    console.log('[seed] 宿主无 agents 树（' + src + '），跳过（若出现 404 console error 即此处缺失）');
    return;
  }
  const copy = (from, to) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (/\.bak/i.test(entry.name)) continue;
      const f = path.join(from, entry.name);
      const t = path.join(to, entry.name);
      if (entry.isDirectory()) { fs.mkdirSync(t, { recursive: true }); copy(f, t); }
      else fs.copyFileSync(f, t);
    }
  };
  fs.mkdirSync(path.join(HOME_DIR, 'agents'), { recursive: true });
  copy(src, path.join(HOME_DIR, 'agents'));
  console.log('[seed] agents ← ' + src + '（只读拷贝，跳过 *.bak*）');
})();

// ── classpath + 端口 + 起引擎（--foreground：网关进程 = 我们 spawn 的 pid）─────
const { cp, source: cpSource } = await ensureClasspath();
const port = await freePort();
const BASE_URL = `http://127.0.0.1:${port}`;

const logOut = fs.openSync(ENGINE_LOG, 'w');
const child = spawn(
  'java',
  ['-cp', cp, 'nebflow.Main', '--home', HOME_DIR, '--port', String(port), '--no-browser', '--foreground'],
  {
    cwd: REPO,
    env: {
      ...process.env,
      STAND_HOME: HOME_DIR,
      NEBFLOW_HOME: HOME_DIR,
      NEBFLOW_GATEWAY_PORT: String(port),
      NEBFLOW_HEADLESS: '1',
    },
    stdio: ['ignore', logOut, logOut],
  }
);

const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  if (!cond) {
    console.error(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
    throw new Error(`${name}: ${detail}`);
  }
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`引擎启动即退出（rc=${child.exitCode}）——日志尾行见 ${ENGINE_LOG}`);
    }
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('隔离引擎 120s 未就绪（日志见 ' + ENGINE_LOG + '）');
}

async function api(method, urlPath, body) {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** 轮询读数直到命中（写面异步落盘/回帧存在节拍差）。 */
async function pollApi(method, urlPath, expectFn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await api(method, urlPath);
    if (last.status === 200 && expectFn(last.json)) return last;
    await new Promise((r) => setTimeout(r, 300));
  }
  return last;
}

/** 鉴权面预热闸：/api/health 200 ≠ 网关 warm（鉴权 API 会 503{phase}），等非 503 才开测。 */
async function waitForWarm(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    const res = await api('GET', '/api/models/thinking-caps').catch((e) => ({ status: 0, json: null, err: String(e) }));
    lastStatus = res.status;
    if (res.status !== 503) return res;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`网关 ${timeoutMs / 1000}s 未完成预热（末次 HTTP ${lastStatus}）`);
}

async function chooseModel(page, provider, modelRef, expectText) {
  await page.click('#composer-model-chip');
  await page.waitForSelector(`#composer-model-menu:not([hidden]) button[data-ref="${provider}"]`, { timeout: 8000 });
  await page.click(`#composer-model-menu button[data-ref="${provider}"]`);
  await page.waitForSelector(`#composer-model-menu button[data-ref="${modelRef}"]`, { timeout: 8000 });
  await page.click(`#composer-model-menu button[data-ref="${modelRef}"]`);
  await page.waitForFunction(
    (t) => window.__composerCapsules && window.__composerCapsules().model.text === t,
    expectText,
    { timeout: 8000 }
  );
}

async function openThinkMenu(page, mobile = false) {
  // 手机层点击必须走域内 evaluate（#mobile-pages 子树拦截 pointer 事件——同 B 腿披露点按规约）。
  if (mobile) await page.evaluate(() => document.getElementById('composer-think-chip')?.click());
  else await page.click('#composer-think-chip');
  await page.waitForSelector('#composer-think-menu:not([hidden]) button[data-effort]', { timeout: 8000 });
  // off 禁用判定按当前会话模型的能力条目——菜单开后等 caps 数据源在位。
  await page.waitForFunction(() => {
    const menu = document.getElementById('composer-think-menu');
    return !!menu && menu.querySelectorAll('button[data-effort]').length >= 6;
  }, null, { timeout: 8000 });
}

async function closeThinkMenu(page, mobile = false) {
  if (mobile) await page.evaluate(() => document.getElementById('composer-think-chip')?.click());
  else await page.click('#composer-think-chip'); // toggle 再点 = 收起
  await page.waitForFunction(() => {
    const menu = document.getElementById('composer-think-menu');
    return !menu || menu.hidden;
  }, null, { timeout: 5000 });
}

/**
 * 设置页「模型」节打开（含模型披露展开）。桌面腿：点 #settings-btn；手机腿：
 * nav.pushPage('settings')（移动层收编 #settings-modal 进页面体）。onboarding
 * 异步遮罩与 configData echo 会吃掉过早的点击（probe 实证）——先等 modelOptions
 * 帧落地 + 短 settle，未见模型节则关开重来（上限 4 次）。手机腿的收编偶发缺席
 * （mobile-page-body 空壳拦截点击，回归实拍）——以「面已收编进页面体」为闸，未
 * 收编则重推 pushPage；披露点按一律走手机域内 evaluate click（不受空壳拦截）。
 */
const MOBILE_SETTINGS_BODY = '#mobile-pages .mobile-page[data-page="settings"] .mobile-page-body';

async function openSettingsModelsSection(page, { mobile = false } = {}) {
  if (!mobile) await page.waitForSelector('#settings-btn', { timeout: 20_000 }); // 手机层活动栏隐藏，无 #settings-btn
  await page.waitForFunction(
    () => window.__composerCapsules && window.__composerCapsules().catalogReceived === true,
    null, { timeout: 20_000 }
  ).catch(() => { /* 未收到也不死等——重试循环兜底 */ });
  await page.waitForTimeout(1500);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!mobile) {
      const on = await page.evaluate(() => document.getElementById('settings-overlay')?.classList.contains('on'));
      if (!on) await page.click('#settings-btn');
      try {
        await page.waitForSelector('#model-chain-section', { timeout: 6000 });
        break;
      } catch (e) {
        if (attempt === 3) throw e;
        const stillOn = await page.evaluate(() => document.getElementById('settings-overlay')?.classList.contains('on'));
        if (stillOn) await page.evaluate(() => document.getElementById('settings-modal-close')?.click());
        await page.waitForTimeout(1200);
      }
    } else {
      // 手机腿禁止 import navController（真实实例吃 web-dist 打包件——动态
      // import 源文件会造出第二个控制器宇宙，双 #mobile-pages 叠壳、内容收编进
      // 被盖住的那份 = 截图全空、点击全空）。走 app 自己的事件入口：
      // nf:open-settings-models → main.js 开面板（expandModels 预展开）→ 手机层
      // 观察者收编 settings → pushPage → 面进本宇宙页面体。
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('nf:open-settings-models')));
      try {
        // 闸 = 思考行已收编进手机页面体（app 宇宙那份）。
        await page.waitForFunction((sel) => {
          const body = document.querySelector(sel);
          return !!body && !!body.querySelector('#thinking-slot-select-temp');
        }, MOBILE_SETTINGS_BODY, { timeout: 10000 });
        break;
      } catch (e) {
        if (attempt === 3) throw new Error(`手机层设置面收编失败（重试 4 次）：${e.message.split('\n')[0]}`);
        await page.waitForTimeout(1200);
      }
    }
  }
  // 披露展开也带重试（WS echo 重渲会把 aria-expanded 重置回折叠态再重建）。
  const scopeSel = mobile ? MOBILE_SETTINGS_BODY : null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const expanded = await page.evaluate((sel) => {
      const btn = sel
        ? document.querySelector(`${sel} .set-disclosure[data-settings-disclosure="models"]`)
        : document.querySelector('.set-disclosure[data-settings-disclosure="models"]');
      if (!btn) return null;
      if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
      return btn.getAttribute('aria-expanded');
    }, scopeSel);
    if (expanded === null) throw new Error(mobile ? '手机域内未找到模型披露钮' : '未找到模型披露钮');
    try {
      await page.waitForFunction((sel) => {
        const root = sel ? document.querySelector(sel) : document;
        return !!root.querySelector('#thinking-slot-select-temp');
      }, scopeSel, { timeout: 8000 });
      return;
    } catch (e) {
      if (attempt === 3) throw new Error(`模型披露展开失败（重试 4 次未见到思考行）: ${e.message.split('\n')[0]}`);
      await page.waitForTimeout(1200);
    }
  }
}

async function selectOptionStable(page, selector, value, attempts = 4) {
  for (let i = 0; i < attempts; i++) {
    try {
      await page.selectOption(selector, value, { timeout: 6000 });
      return;
    } catch (e) {
      if (i === attempts - 1) throw e;
      // WS echo 重渲会整建披露体——等待新 DOM 落定后重解析。若上一轮 change 流程
      // 的确认弹窗与重渲竞争（弹窗 DOM 被换走、select 停在禁用态），等待救不回：
      // 重发开面板事件（main.js 幂等）强制 refreshChainSection + fetchAllRoles
      // 整建行 DOM，甩掉禁用残影再重试。
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('nf:open-settings-models')));
      await page.waitForTimeout(1200);
    }
  }
}

/** 确认弹窗按钮等待式点击：弹窗若已被重渲清走则立即失败（暴露竞态），
 *  绝不 getElementById?.click() 静默跳过——那会让 change 流程卡在禁用态。 */
async function clickConfirmOrThrow(page, timeout = 4000) {
  const btn = page.locator('#delete-confirm');
  await btn.waitFor({ state: 'visible', timeout });
  await btn.click();
}

/** 实拍：把「模型配置」节滚进视口（三槽思考下拉 + Temp 行同框）。
 *  桌面滚设置弹窗体；手机滚收编页体（scope=手机域时滚那个 body）。 */
async function scrollChainSectionIntoView(page, mobile = false) {
  await page.evaluate((scope) => {
    const root = scope ? document.querySelector(scope) : document;
    const section = root.querySelector('#model-chain-section');
    section?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, mobile ? MOBILE_SETTINGS_BODY : null);
  await page.waitForTimeout(600); // 滚动/重绘 settle
}

/** 实拍：把某槽思考下拉展开（真实样貌）。原生 select 已被 dropdown.js「换脸」——
 *  透明 select（dropdown.css:41 opacity:0）叠在 .nf-select-trigger 上，选项单 =
 *  .nf-select-menu 组件（收编器对 size>1 真列表框显式跳过，size 方案拍到的
 *  只是透明层 = 空白框，轮次实拍实证）。所以直接点 trigger 开组件单——用户
 *  实见 UI；手机层点按走域内 evaluate（#mobile-pages 拦 pointer 的既有规约）。 */
async function shotSelectOpenMenu(page, id, shotPath, mobile = false) {
  // id 由脚本字面量传入（纯字母连字符），Node 侧无 CSS 全局，无需 escape。
  const triggerSel = `.nf-select:has(#${id}) .nf-select-trigger`;
  if (mobile) await page.evaluate((s) => document.querySelector(s)?.click(), triggerSel);
  else await page.click(triggerSel);
  await page.waitForSelector('.nf-select-menu', { timeout: 6000 });
  await page.waitForTimeout(300); // 展开动画/定位 settle
  await page.screenshot({ path: shotPath });
  await page.keyboard.press('Escape'); // 选项单 Esc 独占关闭
  await page.waitForSelector('.nf-select-menu', { state: 'detached', timeout: 5000 }).catch(() => {});
}

/** B/C/G 腿的活 DOM 快照（原子读数，免疫 WS echo 整建披露体的渲染竞态）。
 *  手机腿 scope = 手机页面体（收编后 #settings-modal 的宿主）——同一 id 在桌面
 *  overlay 里也有副本，getElementById 会命中错误的树。 */
const settingsSnapshot = (page, scopeSel = null) => page.evaluate((scope) => {
  const root = scope ? document.querySelector(scope) : document;
  const q = (id) => root.querySelector(`#${CSS.escape(id)}`);
  return {
    slots: ['bot-default', 'subagent', 'small-llm'].map((id) => {
      const el = q(`thinking-slot-select-${id}`);
      return {
        id,
        present: !!el,
        cls: el?.className || '',
        visible: !!el && el.getBoundingClientRect().width > 0,
        value: el?.value ?? null,
      };
    }),
    tempRowPresent: !!root.querySelector('#temp-thinking-settings-row[data-role="temp-thinking"]'),
    tempRowVisible: (() => {
      const el = root.querySelector('#temp-thinking-settings-row[data-role="temp-thinking"]');
      return !!el && el.getBoundingClientRect().width > 0;
    })(),
    tempModelEditable: (() => {
      // 作者令 2026-12-14 10:15：Temp 模型格可配（不再是禁用的跟随显示格）——
      // 与其它槽位同一 buildSlotModelSelect 单点（id = model-role-select-temp）。
      const el = q('model-role-select-temp');
      return !!el && !el.disabled && el.options.length >= 2;
    })(),
    tempSelectPresent: !!q('thinking-slot-select-temp'),
    tempSelectVisible: (() => {
      const el = q('thinking-slot-select-temp');
      return !!el && el.getBoundingClientRect().width > 0;
    })(),
    botDefaultModel: q('model-role-select-bot-default')?.value || '',
  };
}, scopeSel);
// 环境基线噪音白名单（probe-settings 实证，与思考面无关，允许在册）：
//   · nf-reach —— 本机 WSL 网卡地址（172.x）的可达性探测被 CSP 拦，环境噪音；
//   · /api/canvas-tabs、/api/groups/invites —— 全新隔离 home 的基线 404（本构建
//     该两组端点缺席；probe 实证与种子配置无关），非本批面；
//   · /api/provider/quota —— base 合并的额度探测端点对**种子假 key** 的预期稳态
//     409（真 key 才 200；本脚本受密钥零接触红线约束永不录真 key），UI 按探测
//     失败降级 = 无额度徽标，非本批面。
const NOISE_PATTERNS = [/nf-reach/, /\/api\/canvas-tabs/, /\/api\/groups\/invites/, /\/api\/provider\/quota/];
const isNoise = (t) => NOISE_PATTERNS.some((re) => re.test(t));

let browser = null;
const consoleErrors = [];
const httpErrors = []; // {status, url} —「Failed to load resource」的 URL 归因源
try {
  await waitForHealth();
  console.log(`隔离引擎就绪 ${BASE_URL} (pid=${child.pid}, classpath=${cpSource})`);

  // A. capsNode 有条目（UI 标注的数据源先钉死）
  await waitForWarm();
  const capsRes = await api('GET', '/api/models/thinking-caps');
  ok('A1. GET /api/models/thinking-caps 200', capsRes.status === 200, `status=${capsRes.status}`);
  const caps = capsRes.json?.caps || [];
  const glm = caps.find((c) => c.provider === 'zhipu' && c.model === 'glm-5.4');
  const dsk = caps.find((c) => c.provider === 'irical' && c.model === 'deepseek-flash');
  ok('A2. zhipu/glm-5.4 能力条目在册（不可关 + output_config.effort）',
    !!glm && glm.known === true && glm.canOff === false && glm.knob === 'output_config.effort',
    JSON.stringify(glm || null).slice(0, 220));
  ok('A3. irical/deepseek-flash 能力条目在册（可关 + minimal→low 映射）',
    !!dsk && dsk.known === true && dsk.canOff === true
      && dsk.tiers?.minimal?.mapped === true && dsk.tiers?.minimal?.wire === 'low',
    JSON.stringify(dsk || null).slice(0, 220));

  const loaded = loadPlaywright();
  const launched = await launchBrowser(loaded.mod.playwright || loaded.mod);
  browser = launched.browser;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    locale: 'zh-CN',
  });
  const page = await context.newPage();
  page.on('response', (r) => {
    if (r.status() >= 400) httpErrors.push({ status: r.status(), url: r.url() });
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (isNoise(text)) return;
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => {
    if (isNoise(String(err))) return;
    consoleErrors.push('pageerror: ' + err.message);
  });
  // 与 per-session 回归同款稳定桩（真数据面 agents/bots/thinking 不桩）。
  await page.route('**/api/neblink/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/neblink/status')) {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ loggedIn: true, relay: { available: true }, device: { id: 'e2e-dev' }, peers: [] }),
      });
      return;
    }
    if (url.includes('/api/neblink/conversations')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ conversations: [] }) });
      return;
    }
    if (url.includes('/api/neblink/friends')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ friends: [] }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });
  for (const ep of ['conversations', 'friends', 'groups']) {
    await page.route(`**/api/${ep}*`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ [ep]: [] }) }));
  }

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
  });

  const { ticket } = await mintConsoleTicket({ baseUrl: BASE_URL, token: TOKEN });
  await page.goto(`${BASE_URL}/?ticket=${encodeURIComponent(ticket)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#composer-model-chip', { timeout: 20_000 });
  await page.waitForSelector('#composer-think-chip', { timeout: 20_000 });

  // ── B. 设置页角色级成对控件 ────────────────────────────────────────────────
  await openSettingsModelsSection(page);
  // 渲染稳定性闸：四枚思考下拉连续两次快照全可见（WS echo 整建披露体期间不测）。
  for (let round = 0; round < 30; round++) {
    const a = await settingsSnapshot(page);
    const stable = a.slots.every((s) => s.present && s.visible)
      && a.tempRowPresent && a.tempRowVisible && a.tempSelectPresent && a.tempSelectVisible;
    if (stable) {
      const b = await settingsSnapshot(page);
      if (b.slots.every((s) => s.present && s.visible) && b.tempRowPresent && b.tempSelectPresent) break;
    }
    await page.waitForTimeout(700);
    if (round === 29) throw new Error('B 腿渲染稳定性闸 21s 未达：' + JSON.stringify(a));
  }
  const snapB = await settingsSnapshot(page);
  for (const s of snapB.slots) {
    ok(`B1. 槽思考下拉在位 #thinking-slot-select-${s.id}`, s.present && s.visible, `class=${s.cls}`);
    ok(`B2. 槽思考下拉带 mp-settings-role-thinking 类`, s.cls.includes('mp-settings-role-thinking'));
  }
  ok('B3. Temp 独立思考行在位（data-role=temp-thinking）', snapB.tempRowPresent && snapB.tempRowVisible);
  ok('B4. Temp 行模型格可配（作者令 10:15：跟 bot 一样可配，不再灰色）',
    snapB.tempModelEditable === true, JSON.stringify({ editable: snapB.tempModelEditable }));
  ok('B5. Temp 行思考下拉在位', snapB.tempSelectPresent && snapB.tempSelectVisible);

  // ── C. 槽位思考写路只认角色（PUT → GET 回读）──────────────────────────────
  await selectOptionStable(page, '#thinking-slot-select-bot-default', 'high');
  const bdRead = await pollApi('GET', '/api/agents/bot-default/thinking',
    (j) => j?.thinking && j.thinking.enabled === true && j.thinking.effort === 'high');
  ok('C1. bot-default 槽改 high → GET 回读 {enabled:true,effort:high}',
    !!(bdRead?.json?.thinking?.enabled && bdRead?.json?.thinking?.effort === 'high'),
    JSON.stringify(bdRead?.json));
  await selectOptionStable(page, '#thinking-slot-select-temp', 'off');
  const tempRead = await pollApi('GET', '/api/agents/temp/thinking',
    (j) => j?.thinking && j.thinking.enabled === false);
  ok('C3. Temp 行改「关」→ GET /api/agents/temp/thinking 回读 {enabled:false}',
    !!(tempRead?.json?.thinking && tempRead.json.thinking.enabled === false),
    JSON.stringify(tempRead?.json));
  // 回置「跟随」（wire null = 整键省略语义）再回读。
  await selectOptionStable(page, '#thinking-slot-select-bot-default', '');
  const bdReset = await pollApi('GET', '/api/agents/bot-default/thinking', (j) => j?.thinking === null);
  ok('C4. bot-default 回置跟随 → thinking=null（整键省略语义）', bdReset?.json?.thinking === null,
    JSON.stringify(bdReset?.json));
  await selectOptionStable(page, '#thinking-slot-select-temp', '');
  const tempReset = await pollApi('GET', '/api/agents/temp/thinking', (j) => j?.thinking === null);
  ok('C5. Temp 回置跟随 → thinking=null', tempReset?.json?.thinking === null, JSON.stringify(tempReset?.json));

  // 补拍（经理令）：三槽 + Temp 行同框（滚进视口）→ 下拉展开实拍（组件选项单）。
  await scrollChainSectionIntoView(page);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-slots-desktop-light.png') });
  await shotSelectOpenMenu(page, 'thinking-slot-select-bot-default',
    path.join(EVIDENCE_DIR, 'slot-dropdown-desktop-light.png'));
  // 关设置面板再进 D/E 腿——ds-overlay 是全屏模态，开着会拦截 composer/contacts 的点击。
  await page.evaluate(() => document.getElementById('settings-modal-close')?.click());
  await page.waitForFunction(() => !document.getElementById('settings-overlay')?.classList.contains('on'), null, { timeout: 5000 });

  // ── D. 输入栏思考浮层（作者令 2026-12-14：无小字说明 + 口径 A off 禁用）──────
  // D1. zhipu/glm-5.4（不可关）：「关」行 disabled，但**无任何小字**（不写「不可关」）。
  await chooseModel(page, 'zhipu', 'zhipu/glm-5.4', 'glm-5.4');
  await openThinkMenu(page);
  const offRow = page.locator('#composer-think-menu button[data-effort="off"]');
  ok('D1a. glm-5.4 浮层「关」行 disabled（点不出假关态）', await offRow.isDisabled());
  ok('D1b. 「关」行 aria-disabled + restricted', (await offRow.getAttribute('aria-disabled')) === 'true'
    && ((await offRow.getAttribute('class')) || '').includes('restricted'));
  const menuSubless = await page.evaluate(() => {
    const menu = document.getElementById('composer-think-menu');
    const rows = [...menu.querySelectorAll('button[data-effort]')];
    return {
      rows: rows.length,
      subs: menu.querySelectorAll('.composer-model-item-sub').length,
      marks: menu.querySelectorAll('.composer-model-item-mark').length,
      titles: rows.filter((r) => r.hasAttribute('title')).length,
      texts: rows.map((r) => (r.textContent || '').trim()),
    };
  });
  ok('D1c. 浮层内无小字说明（零 sub / 零 mark / 零 tooltip）',
    menuSubless.rows >= 6 && menuSubless.subs === 0 && menuSubless.marks === 0 && menuSubless.titles === 0,
    JSON.stringify({ subs: menuSubless.subs, marks: menuSubless.marks, titles: menuSubless.titles }));
  ok('D1d. 菜单行文案 = 纯档位名（关闭/最小/低/中/高/最高）',
    menuSubless.texts.join('|') === '关闭|最小|低|中|高|最高',
    menuSubless.texts.join('|'));
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'think-menu-glm54-off-blocked.png') });
  // 桌面暗色浮层（经理令：浮层实拍桌面亮暗 + 手机亮暗）。
  await page.emulateMedia({ colorScheme: 'dark' });
  await closeThinkMenu(page);
  await openThinkMenu(page);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'think-menu-glm54-dark.png') });
  await closeThinkMenu(page);
  await page.emulateMedia({ colorScheme: 'light' });

  // D2. irical/deepseek-flash（可关）：「关」行可点 + 同样零小字。
  await chooseModel(page, 'irical', 'irical/deepseek-flash', 'deepseek-flash');
  await openThinkMenu(page);
  const offRow2 = page.locator('#composer-think-menu button[data-effort="off"]');
  ok('D2a. deepseek-flash「关」行可点（可关模型不做假禁用）', !(await offRow2.isDisabled()));
  const dskSubless = await page.evaluate(() => {
    const menu = document.getElementById('composer-think-menu');
    return {
      subs: menu.querySelectorAll('.composer-model-item-sub').length,
      marks: menu.querySelectorAll('.composer-model-item-mark').length,
    };
  });
  ok('D2b. deepseek 浮层同样零小字（无映射去向展示——映射在后端做）',
    dskSubless.subs === 0 && dskSubless.marks === 0, JSON.stringify(dskSubless));
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'think-menu-deepseek-light.png') });
  await closeThinkMenu(page);

  // ── E. Bot 创建弹窗成对字段 → 回读 ─────────────────────────────────────────
  await page.click('#contacts-btn');
  await page.waitForSelector('#panel-contacts', { timeout: 10_000 });
  await page.locator('#panel-contacts [aria-label="新建 Bot"]').first().click();
  await page.waitForSelector('[data-profile-card="bot-create"]', { timeout: 10_000 });
  const pickers = page.locator('[data-profile-card="bot-create"] .bot-thinking-picker');
  ok('E1. 创建弹窗两个思考下拉（主会话/子智能体成对）', (await pickers.count()) === 2, `count=${await pickers.count()}`);
  const botName = `思考回归Bot-${Date.now() % 100000}`;
  await page.fill('[data-profile-card="bot-create"] .bot-profile-name-input', botName);
  await pickers.nth(0).selectOption('low');   // mainThinking
  await pickers.nth(1).selectOption('off');   // subagentThinking
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'bot-create-dialog.png') });
  // 保存钮在 modalFrame 的 actionsBar 里（modal 的**兄弟**，不在 [data-profile-card] 之内）。
  await page.click('.bot-modal-backdrop .bot-profile-save-btn');
  await page.waitForSelector('[data-profile-card="bot-create"]', { state: 'detached', timeout: 15_000 });
  const botsRes = await pollApi('GET', '/api/bots', (j) => (j?.bots || []).some((b) => b.name === botName));
  const created = (botsRes?.json?.bots || []).find((b) => b.name === botName);
  ok('E2. Bot 已建（UI 创建流落库）', !!created?.id, JSON.stringify(created ? { id: created.id, name: created.name } : botsRes?.json).slice(0, 200));
  const botRead = await api('GET', `/api/bots/${created.id}`);
  const bot = botRead.json?.bot || {};
  ok('E3. GET /api/bots/:id 回读 mainThinking={enabled:true,effort:low}',
    bot.mainThinking?.enabled === true && bot.mainThinking?.effort === 'low',
    JSON.stringify({ mainThinking: bot.mainThinking, subagentThinking: bot.subagentThinking }));
  ok('E4. 回读 subagentThinking={enabled:false}',
    bot.subagentThinking?.enabled === false && bot.subagentThinking?.effort === undefined,
    `subagentThinking=${JSON.stringify(bot.subagentThinking)}`);

  // ── F. 横向溢出（桌面）+ 明暗实拍（1440 dark）─────────────────────────────
  const deskOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok('F1. 桌面 1440 零横向溢出（settings 开、菜单收）', deskOverflow <= 0, `scrollWidth-innerWidth=${deskOverflow}`);

  await page.emulateMedia({ colorScheme: 'dark' });
  await openSettingsModelsSection(page);
  await scrollChainSectionIntoView(page);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-slots-desktop-dark.png') });

  // ── F+. Temp 模型可配写路（作者令 2026-12-14 10:15）+ 配置后实拍 ────────────
  // Temp 行模型格与其它槽位同一 buildSlotModelSelect 单点（含 running 重钉确认
  // 弹窗）。此刻 temp 槽仍空值（B/F 段实拍 = 配置前），在此选模型 → 确认 → API
  // 回读 explicit own-chain → 配置后实拍（暗/亮）。
  await selectOptionStable(page, '#model-role-select-temp', 'irical/deepseek-flash');
  await clickConfirmOrThrow(page); // 确认弹窗「仅新会话」
  const tempModelRead = await pollApi('GET', '/api/agents/temp/model',
    (j) => j?.mode === 'explicit' && j?.chain?.preferred === 'irical/deepseek-flash');
  ok('C6. Temp 槽选模型 → GET /agents/temp/model 回读 explicit own-chain',
    !!(tempModelRead?.json?.mode === 'explicit'
      && tempModelRead?.json?.chain?.preferred === 'irical/deepseek-flash'
      && tempModelRead?.json?.resolvedFrom === 'own-chain'),
    JSON.stringify({ mode: tempModelRead?.json?.mode, chain: tempModelRead?.json?.chain, resolvedFrom: tempModelRead?.json?.resolvedFrom }));
  await scrollChainSectionIntoView(page);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-temp-configured-desktop-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await scrollChainSectionIntoView(page);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-temp-configured-desktop-light.png') });

  // ── G. 手机 390 组合（reload 后走 nav.pushPage('settings')）────────────────
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#composer-model-chip', { timeout: 20_000 });
  await openSettingsModelsSection(page, { mobile: true });
  await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 15_000 });
  // 双宇宙闸（真实实例动态 import 源文件会造出第二个 #mobile-pages 叠壳——
  // 内容收编进被盖住那份 = 断言假绿、截图全空。钉死：容器与设置页各恰好一份）。
  ok('G0. 手机层单 #mobile-pages 容器 + 单 settings 页（无第二控制器宇宙）',
    await page.evaluate(() => document.querySelectorAll('#mobile-pages').length === 1
      && document.querySelectorAll('.mobile-page[data-page="settings"]').length === 1),
    JSON.stringify(await page.evaluate(() => ({
      containers: document.querySelectorAll('#mobile-pages').length,
      settingsSections: document.querySelectorAll('.mobile-page[data-page="settings"]').length,
    }))));
  // 同 B 腿：等渲染稳定再读快照（WS echo 竞态在手机层同样存在）；读数 scope = 手机页面体。
  for (let round = 0; round < 30; round++) {
    const a = await settingsSnapshot(page, MOBILE_SETTINGS_BODY);
    if (a.slots.every((s) => s.present && s.visible) && a.tempRowPresent && a.tempSelectPresent) break;
    await page.waitForTimeout(700);
    if (round === 29) throw new Error('G 腿渲染稳定性闸 21s 未达：' + JSON.stringify(a));
  }
  const snapG = await settingsSnapshot(page, MOBILE_SETTINGS_BODY);
  ok('G1. 手机 390 设置页 Temp 思考行在位', snapG.tempRowPresent && snapG.tempRowVisible);
  ok('G2. 手机 390 三槽思考下拉在位', snapG.slots.every((s) => s.present && s.visible),
    JSON.stringify(snapG.slots.map((s) => ({ id: s.id, visible: s.visible }))));
  const mobOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok('G3. 手机 390 零横向溢出', mobOverflow <= 0, `scrollWidth-innerWidth=${mobOverflow}`);
  // 补拍（经理令）：手机三槽 + Temp 行同框亮暗 + 下拉展开（暗色）。
  // 390 视口放不下三卡 + Temp 行（Temp 被 dock 裁半）——Temp 行补单独同框两张。
  const tempRowIntoView = () => page.evaluate((scope) => {
    const root = document.querySelector(scope);
    root?.querySelector('#temp-thinking-settings-row')?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, MOBILE_SETTINGS_BODY);
  await page.emulateMedia({ colorScheme: 'dark' });
  await scrollChainSectionIntoView(page, true);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-slots-mobile-dark.png') });
  await shotSelectOpenMenu(page, 'thinking-slot-select-bot-default',
    path.join(EVIDENCE_DIR, 'slot-dropdown-mobile-dark.png'), true);
  // Temp 模型实拍矩阵（作者令：该行桌面+手机 390、明暗、配置前/后）。此刻引擎
  // 里 temp = C6 配置的 explicit 态——先拍配置后（亮），回置空再拍配置前（亮/暗），
  // 最后再配上拍配置后（暗）。手机点按一律走域内 evaluate（#mobile-pages 拦 pointer）。
  await page.emulateMedia({ colorScheme: 'light' });
  await tempRowIntoView();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-temp-configured-mobile-light.png') });
  // 回置空值（「跟随 Bot 默认」）= 配置前态；确认弹窗同款。
  await selectOptionStable(page, '#model-role-select-temp', '');
  await clickConfirmOrThrow(page);
  await page.waitForTimeout(800); // putChain → refreshPanel 重渲落定
  await scrollChainSectionIntoView(page, true);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-slots-mobile-light.png') });
  await tempRowIntoView();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-temp-mobile-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await tempRowIntoView();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-temp-mobile-dark.png') });
  await selectOptionStable(page, '#model-role-select-temp', 'irical/deepseek-flash');
  await clickConfirmOrThrow(page);
  await page.waitForTimeout(800);
  await tempRowIntoView();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'settings-temp-configured-mobile-dark.png') });

  // ── G+. 手机 390 思考浮层亮暗（作者令：改回后的浮层各拍一张）────────────────
  // reload 甩掉设置页全屏面（手机层设置面会拦截 composer 点击）；先关 onboarding
  // 引导卡（裸键名既有缺口，与本批无关，不入实拍）；会话模型沿用 D2 的
  // deepseek-flash——「关」可点，正是改回后样貌。
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#composer-think-chip', { timeout: 20_000 });
  await page.evaluate(() => document.querySelector('.nf-ob-close')?.click());
  await page.waitForTimeout(600);
  await openThinkMenu(page, true);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'think-menu-mobile-light.png') });
  await closeThinkMenu(page, true);
  await page.emulateMedia({ colorScheme: 'dark' });
  await openThinkMenu(page, true);
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'think-menu-mobile-dark.png') });
  await closeThinkMenu(page, true);
  await page.emulateMedia({ colorScheme: 'light' });

  // ── H. 零 console error（全程收集，URL 归因）─────────────────────────────
  // 「Failed to load resource」不带 URL——用 response 事件的 httpErrors 归因：
  // 白名单 URL（canvas-tabs 基线 404）之外的任何 HTTP ≥400 或其余 console error
  // 都判红；nf-reach（CSP 拦 WSL 网卡探测）无 response 事件，按消息文本放行。
  const resourceMsgs = consoleErrors.filter((t) => t.startsWith('Failed to load resource'));
  const otherMsgs = consoleErrors.filter((t) => !t.startsWith('Failed to load resource'));
  const badHttp = httpErrors.filter((e) => !isNoise(e.url));
  const noiseHttp = httpErrors.filter((e) => isNoise(e.url));
  ok('H1. 全程零 console error / pageerror（非白名单）', otherMsgs.length === 0,
    otherMsgs.length ? JSON.stringify(otherMsgs).slice(0, 800) : '0 errors');
  ok('H2. 全程零白名单外 HTTP ≥400', badHttp.length === 0,
    badHttp.length ? JSON.stringify(badHttp.slice(0, 8)).slice(0, 600) : `0（白名单放行 ${noiseHttp.length} 条：${[...new Set(noiseHttp.map((e) => `${e.status} ${new URL(e.url).pathname}`))].join(', ') || 'none'}）`);
  ok('H3. 资源加载报错全部归因到白名单 URL', resourceMsgs.length <= noiseHttp.length,
    `resource msgs=${resourceMsgs.length}, noise http=${noiseHttp.length}, bad http=${badHttp.length}`);

  fs.writeFileSync(path.join(EVIDENCE_DIR, 'readings.json'), JSON.stringify({
    when: new Date().toISOString(),
    baseUrl: BASE_URL,
    enginePid: child.pid,
    classpathSource: cpSource,
    providerSeeds: { zhipu: 'anthropic glm-5.4 (canOff=false)', irical: 'openai deepseek-flash (minimal→low mapped)' },
    checks: results,
    consoleErrors,
  }, null, 2), 'utf8');
  console.log(`\nALL ${results.length} CHECKS PASSED — evidence: ${EVIDENCE_DIR}`);
} catch (err) {
  console.error('REGRESSION ERROR:', err);
  try {
    if (browser) {
      const pages = browser.contexts().flatMap((c) => c.pages());
      if (pages[0]) {
        await pages[0].screenshot({ path: path.join(EVIDENCE_DIR, 'failure-state.png') }).catch(() => {});
        const diag = await pages[0].evaluate(() => ({
          href: location.href,
          title: document.title,
          capsules: window.__composerCapsules ? window.__composerCapsules() : null,
          tempRow: !!document.querySelector('#temp-thinking-settings-row'),
          slotSelects: Array.from(document.querySelectorAll('.mp-settings-role-thinking')).map((s) => s.id),
        })).catch(() => null);
        if (diag) console.error('PAGE DIAG:', JSON.stringify(diag, null, 2));
      }
    }
  } catch { /* diag best-effort */ }
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'readings.json'), JSON.stringify({
    when: new Date().toISOString(),
    failed: true,
    error: String(err && err.message || err),
    checks: results,
    consoleErrors,
  }, null, 2), 'utf8');
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  // 回收自证：SIGTERM → 等退出 → 必要时 SIGKILL → 端口无监听。
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const tEnd = Date.now() + 20_000;
    while (Date.now() < tEnd && child.exitCode === null) await new Promise((r) => setTimeout(r, 200));
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
  console.log(`[cleanup] 引擎进程已退出 (rc=${child.exitCode})`);
  // pid 存活性独立复核（exitCode 在 Windows 上偶发滞后，tasklist 为准）。
  const pidAliveAfter = (() => {
    try {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${child.pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 20_000 });
      return out.includes(String(child.pid));
    } catch { return false; }
  })();
  console.log(`[cleanup] pid=${child.pid} tasklist 复核存活=${pidAliveAfter}`);
  // belt-and-braces：游离 java（同 home 标记）兜底清扫——只 match 本隔离 home 路径。
  try {
    execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name = 'java.exe'\" | Where-Object { $_.CommandLine -match 'e2e-home' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
      { stdio: 'ignore', timeout: 30_000 });
  } catch { /* 无匹配进程 = 正常 */ }
  await new Promise((r) => setTimeout(r, 800));
  try {
    const lis = await fetch(`${BASE_URL}/api/health`).then((r) => r.status).catch(() => 0);
    console.log(`[cleanup] 端口复核 :${port} → HTTP ${lis || '无监听'}`);
  } catch { /* ignore */ }
  fs.closeSync(logOut);
  // 成功才焚 home；失败保留现场供排查（.stand/tmp git-ignored）。
  if (process.exitCode !== 1) {
    try { fs.rmSync(HOME_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  } else {
    console.log(`[cleanup] 失败现场保留：${HOME_DIR}`);
  }
}
