// tests/_capture-gate-auto-panel.mjs — 台账 #5608 自动分档批面板实拍取证（2026-12-20）。
//
// 真模块图（js/deliveryConfigPanel.js + nodeData/uiKit/standSelect/i18n 全真实源码）+
// 真实 CSS（base.css tokens + deliveryConfigPanel.css + ui-kit.css）在真 Chromium 里出帧；
// REST 面用 addInitScript 桩住（GET/PUT/verify-gate 返回台账 #5608 定稿样张数据）。
//
// WEB_ROOT 可切换：默认 = 本工作树 web 树（改后）；改前 = 主检出（feat/base）web 树，
// 同一 harness / 同一数据 / 不同面板代码，对称取证。
//
// Run:
//   EV_OUT=D:/stand/stand/.stand/tmp/gate-auto-tiering-impl-20261220/evidence \
//   node tests/_capture-gate-auto-panel.mjs --before   # 改前 4 张（主检出 feat/base 树）
//   node tests/_capture-gate-auto-panel.mjs            # 改后 4 张（本工作树树）

import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const IS_BEFORE = process.argv.includes('--before');
const WEB_ROOT = IS_BEFORE
  ? resolve(HERE, '..', '..', '..', '..', 'src', 'main', 'resources', 'web') // 主检出 D:\stand\stand（feat/base 只读旧树）
  : resolve(HERE, '..', 'src', 'main', 'resources', 'web'); // 本工作树（改后）
const OUT = resolve(
  process.env.EV_OUT || join(HERE, '..', '.stand', 'tmp', 'gate-auto-panel-evidence')
);

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://harness');
    let p = decodeURIComponent(url.pathname);
    // harness 页同源服务（data: URL 的 origin 'null' 会被 PNA/CORS 拦跨源请求）
    if (p === '/' || p === '/index.html' || p === '/_harness.html') {
      res.writeHead(200, { 'content-type': MIME['.html'] });
      res.end(HARNESS_HTML);
      return;
    }
    const file = join(WEB_ROOT, p.replace(/^\/+/, ''));
    const st = await stat(file).catch(() => null);
    if (!st || !st.isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch (e) {
    res.writeHead(500).end(String(e));
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;

// 台账 #5608 面板 GET 样张（derived-verified + 三档全推导 + 最近审计行）
const DERIVED_CONFIG = {
  version: 7,
  mode: 'B',
  developmentLine: 'feat/base',
  integrationLine: 'feat/base',
  protectedTargets: ['main', 'release*'],
  gateTier: 'auto',
  gateSource: 'derived-verified',
  gateBudgetMs: 900000,
  gateDurationMs: { fast: 331000, standard: 2802000, full: 3554000 },
  acceptCheck: null,
  mergeOnComplete: true,
  policyFileMissing: false,
  policySearchedPaths: [],
};
const GET_BODY = {
  config: DERIVED_CONFIG,
  numbers: { branches: 47, worktrees: 3, readAt: '2026-12-20T03:30:00Z' },
  branches: ['feat/base', 'main', 'release/2026.12.18-beta.4'],
  currentBranch: 'feat/base',
  gateCandidates: [
    { source: 'package.json', label: 'lint:tools', command: 'npm run lint:tools' },
    { source: 'package.json', label: 'test:scripts', command: 'npm run test:scripts' },
  ],
  gateTiers: [
    { tier: 'fast', label: '快速门', command: 'npm run lint:tools', present: true },
    { tier: 'standard', label: '标准门', command: 'npm run test:scripts', present: true },
    { tier: 'full', label: '全量门', command: 'sbt test', present: true },
  ],
  gateTierDecision: {
    targetLine: '平时',
    chosenTier: 'fast',
    reason: '上限 15 分钟内已实测档取最严；标准门 46m42s > 上限 15 分钟，降快速门',
    budgetMs: 900000,
    hardCapMs: 1200000,
    tierDurations: { fast: 331000, standard: 2802000, full: 3554000 },
    decidedAt: '2026-12-20T10:08:00Z',
  },
};

mkdirSync(OUT, { recursive: true });
const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

// REST 桩：fetch 全量接管（i18n 静态模块无网络；面板只打 delivery-config 三类请求）。
await page.addInitScript(() => {
  const realFetch = window.fetch.bind(window);
  const body = () => Promise.resolve(JSON.stringify(window.__hatchet_get__));
  window.__hatchet_verify_calls = [];
  window.__hatchet_put_calls = [];
  window.fetch = (input, init) => {
    const url = String(input);
    if (url.includes('/delivery-config')) {
      if (init && init.method === 'PUT') {
        window.__hatchet_put_calls.push(JSON.parse(init.body || '{}'));
        const next = JSON.parse(JSON.stringify(window.__hatchet_get__.config));
        Object.assign(next, JSON.parse(init.body || '{}'));
        next.version = next.version + 1;
        window.__hatchet_get__.config = next;
        return Promise.resolve(new Response(JSON.stringify({ saved: true, config: next }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify(window.__hatchet_get__), { status: 200 }));
    }
    return realFetch(input, init);
  };
  // verify-gate 走 POST 到 /delivery-config/verify-gate：单独桩
  const origFetch = window.fetch;
  window.fetch = (input, init) => {
    const url = String(input);
    if (url.includes('/verify-gate') && init && init.method === 'POST') {
      window.__hatchet_verify_calls.push(JSON.parse(init.body || '{}'));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            verified: true,
            tier: JSON.parse(init.body || '{}').tier,
            command: 'npm run lint:tools',
            exit: 0,
            durationMs: 7339,
            durationText: '7 秒',
            outputTail: '[accept-gate] PASSED',
          }),
          { status: 200 }
        )
      );
    }
    return origFetch(input, init);
  };
});

const HATCHET = (get) => `window.__hatchet_get__ = ${JSON.stringify(get)};`;

// harness 页：真实 CSS + 真模块图挂载面板（相对路径 = 同源）
const HARNESS_HTML = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="css/design-system.css">
<link rel="stylesheet" href="css/stand-tokens.css">
<link rel="stylesheet" href="css/base.css">
<link rel="stylesheet" href="css/ui-kit.css">
<link rel="stylesheet" href="css/standSelect.css">
<link rel="stylesheet" href="css/deliveryConfigPanel.css">
<style>body{margin:0;padding:16px;background:var(--color-bg,#f5f6f8)}</style>
</head>
<body>
<div id="dcp-host"></div>
<script>window.__hatchet_get__ = null;</script>
<script type="module">
  ${HATCHET(GET_BODY)}
  const { mountDeliveryConfigPanel, setDeliveryConfigProjects } = await import('./js/deliveryConfigPanel.js');
  window.__store = mountDeliveryConfigPanel(document.body, { host: document.getElementById('dcp-host') });
  setDeliveryConfigProjects(document.body, ['stand']);
  window.__ready = true;
</script>
</body>
</html>`;

// harness.html 由服务器同源服务（见 createServer 的 /_harness.html 臂）。

const setTheme = (t) =>
  page.evaluate((th) => {
    document.documentElement.setAttribute('data-theme', th);
  }, t);

const setViewport = (w, h) => page.setViewportSize({ width: w, height: h });

const shots = [];
async function shot(name, path) {
  await page.screenshot({ path, fullPage: true });
  shots.push(name);
  console.log(`SHOT ${name} -> ${path}`);
}

await page.goto(`${BASE}/`);
await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });
await page.waitForTimeout(600); // 面板 loadData 完成渲染

// 样式装载诊断（harness 保真自检：seg-bar 必须 flex、stand-select 必须有胶囊样式）
const styleDiag = await page.evaluate(() => {
  const bar = document.querySelector('.ui-seg-bar');
  const cs = bar ? getComputedStyle(bar) : null;
  return {
    sheets: document.styleSheets.length,
    kit: Array.from(document.styleSheets).some((s) => (s.href || '').includes('ui-kit')),
    ssel: Array.from(document.styleSheets).some((s) => (s.href || '').includes('standSelect')),
    segDisplay: cs ? cs.display : '(no bar)',
  };
});
console.log('STYLE_DIAG', JSON.stringify(styleDiag));

const tag = IS_BEFORE ? 'before' : 'after';

// ① 桌面 1280 亮 / 暗：自动分档卡（why 展开态，本批核心状态）
await page.evaluate(() => {
  const btn = document.getElementById('dcp-host')?.querySelector('.dcp-why-toggle');
  if (btn) btn.click();
});
await page.waitForTimeout(150);
await setViewport(1280, 900);
await setTheme('light');
await shot(`${tag}-desktop-1280-light`, join(OUT, `${tag}-desktop-1280-light.png`));
await setTheme('dark');
await page.waitForTimeout(120);
await shot(`${tag}-desktop-1280-dark`, join(OUT, `${tag}-desktop-1280-dark.png`));

// ② 手机 390 亮 / 暗：同一状态
await setViewport(390, 844);
await setTheme('light');
await page.waitForTimeout(120);
await shot(`${tag}-mobile-390-light`, join(OUT, `${tag}-mobile-390-light.png`));
await setTheme('dark');
await page.waitForTimeout(120);
await shot(`${tag}-mobile-390-dark`, join(OUT, `${tag}-mobile-390-dark.png`));

console.log(`DONE ${tag}: ${shots.length} shots; pageerrors=${errs.length}`);
for (const e of errs) console.log(`PAGEERROR ${e}`);
await b.close();
server.close();
process.exit(errs.length > 0 ? 1 : 0);
