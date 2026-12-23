#!/usr/bin/env node
// _canvas-drag-perf.mjs — Canvas 侧栏拖宽「一卡一卡」帧读数取证（可复跑，before/after A/B）。
//
// 取证面（作者 2026-12-23 20:15 网页控制台报障）：
//   · 真页面（:6138 真实例 + 真 session），持久 profile（同一浏览器身份，不反复触发
//     座位冲突接管卡），不写宿主数据；
//   · 拖动真 .col-resizer 手柄（手柄 flex:0 0 0 + ::after 命中区，必须 mouse.down
//     点在 x 线上；正弦往返 ~125 事件/秒）；
//   · rAF 帧间隔采样（掉帧/最长帧/p95）+ PerformanceObserver longtask +
//     `nebflow-col-resize` 事件计数 + 咬合自证（.col-resizing 上体）；
//   · CDP Timeline（devtools.timeline）：Layout / UpdateLayoutTree(重算样式) /
//     FunctionCall(file:line) 全捕获窗汇总 —— 布局抖动归因；
//   · CDP CPU profile 落盘（.cpuprofile，可进 DevTools 复看）。
//
// A/B：修后腿用 --override-web <web 根目录> 把 /js/*.js、/css/*.css 以该目录内容
//   覆盖拦截（其余请求照走真实例），其余条件与修前腿完全一致。
//
// 用法：
//   node tests/_canvas-drag-perf.mjs --base http://127.0.0.1:6138 \
//     [--scenario sidebar|canvas|deck|all] [--runs 3] [--seconds 1] [--amp 40] \
//     [--override-web <dir>] [--out <json>] [--profile-dir <dir>] [--headed]
//
// 输出：JSON（全部原始读数）+ 控制台摘要表 + .cpuprofile / .trace.json 证据文件。
// 退出码：0 = 全部 run 采到读数；1 = 有 run 失败。
//
// 🔴 诚实申报：headless 下 rAF/合成帧节奏与真窗口（headed）可能有常数级差异；
//   结论一律以**同模式修前/修后对比**为准（本脚本 A/B 两腿同模式），不跨模式比绝对值。

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));

// ── playwright 入口：本检出若无 node_modules（worktree 常态），从 HERE 逐级上溯找──
function findPlaywright() {
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    const cand = join(dir, 'node_modules', 'playwright', 'index.mjs');
    if (existsSync(cand)) return cand;
    dir = dirname(dir);
  }
  return '';
}
const PW_ENTRY = process.env.PLAYWRIGHT_ENTRY || findPlaywright();
if (!PW_ENTRY) {
  console.error('playwright 不可达：既无逐级 node_modules，也未设 PLAYWRIGHT_ENTRY');
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(resolve(PW_ENTRY)));

// ── 铸票：复用 harness 单一实现（只 import node 内建，无顶层副作用）──
const { mintConsoleTicket } = await import('./harness/isolated-browser.mjs');

// ── 参数 ──
const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
}
const flag = (name) => argv.includes(`--${name}`);
const BASE = (arg('base', 'http://127.0.0.1:6138')).replace(/\/$/, '');
const SCENARIOS = arg('scenario', 'all').split(',');
const RUNS = Number(arg('runs', '3'));
const SECONDS = Number(arg('seconds', '1'));
const AMP = Number(arg('amp', '40'));
const OUT = arg('out', join(HERE, '..', '.stand', 'tmp', 'canvas-drag-perf', 'readings.json'));
const PROFILE_DIR = arg('profile-dir', dirname(OUT));
const OVERRIDE_WEB = arg('override-web', '');
const OVERRIDE_DIST = arg('override-dist', '');
const COALESCE = flag('coalesce');
const INJECT_CSS = arg('css', '');
const HEADED = flag('headed');

// 拖拽 mousemove 合批垫片（document-start，capture 相，先于应用一切监听）：
// 仅 body.col-resizing 期间生效——拦下原始 mousemove，rAF 每帧重派最新一次。
// 与 colResizer.js 的原生 rAF 合批修法同语义，但作用在**未修改的线上 bundle**上，
// 用于修前/修后 A/B（线上实例 web-dist=15:59 构建，与最新源码有版本倾斜，整站换装不可行）。
const COALESCER = `
(() => {
  if (window.__nfDragCoalescer) return;
  window.__nfDragCoalescer = true;
  let pending = null, raf = 0;
  window.addEventListener('mousemove', (e) => {
    if (e.__nfCoalesced) return;
    if (!document.body || !document.body.classList.contains('col-resizing')) return;
    e.stopImmediatePropagation(); // 原始事件一律拦下（拦晚了同帧后续会漏到应用监听）
    if (pending) { pending = e; return; }
    pending = e;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const src = pending; pending = null;
      if (!src) return;
      const n = new MouseEvent('mousemove', src);
      n.__nfCoalesced = true;
      window.dispatchEvent(n);
    });
  }, { capture: true });
})();
`;

// ── 宿主 token（只读不打印：auth.json 是带引号 JSON 字符串）──
function hostToken() {
  try {
    return readFileSync(join(homedir(), '.stand', 'auth.json'), 'utf8').trim().replace(/^"|"$/g, '');
  } catch { return ''; }
}

// ── 注入页面的采样器（addInitScript：先于应用 JS 存在）──
const SAMPLER = `
(() => {
  // 测量腿禁 SW：杜绝 SW 缓存在 before/after 两腿间供给不一致的资产
  try {
    if (navigator.serviceWorker) {
      try { navigator.serviceWorker.register = () => Promise.reject(new Error('perf-probe: sw disabled')); } catch {}
      const regs = navigator.serviceWorker.getRegistrations ? navigator.serviceWorker.getRegistrations() : Promise.resolve([]);
      regs.then((rs) => { for (const r of rs) r.unregister().catch(() => {}); }).catch(() => {});
    }
  } catch {}
  if (window.__perf) return;
  const perf = window.__perf = { frames: [], longtasks: [], loaf: [], evts: [], colResize: 0, recording: false, t0: 0, t1: 0, engaged: false };
  let last = 0;
  const loop = (t) => {
    if (perf.recording) {
      if (last) perf.frames.push(t - last); last = t;
      if (document.body.classList.contains('col-resizing')) perf.engaged = true;
    } else last = 0;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((l) => {
      if (!perf.recording) return;
      for (const e of l.getEntries()) perf.longtasks.push(e.duration);
    }).observe({ entryTypes: ['longtask'] });
  } catch {}
  // LoAF（long-animation-frame）：≥50ms 帧的逐脚本归因，含 forcedStyleAndLayoutDuration
  // （该脚本引发的强制同步布局 ms）——布局抖动的直接读数（CDP Tracing 在 headless-shell 无数据）。
  try {
    new PerformanceObserver((l) => {
      if (!perf.recording) return;
      for (const e of l.getEntries()) {
        perf.loaf.push({
          dur: Math.round(e.duration * 10) / 10,
          blocking: Math.round((e.blockingDuration || 0) * 10) / 10,
          forcedLayoutMs: Math.round((e.scripts || []).reduce((a, s) => a + (s.forcedStyleAndLayoutDuration || 0), 0) * 10) / 10,
          scripts: (e.scripts || []).filter((s) => s.duration > 1).slice(0, 6).map((s) => ({
            fn: s.functionName || '(anon)',
            url: String(s.sourceUrl || '').split('/').pop(),
            line: s.lineNumber,
            dur: Math.round(s.duration * 10) / 10,
            forced: Math.round((s.forcedStyleAndLayoutDuration || 0) * 10) / 10,
            invoker: (s.invokerType || '?') + ':' + String(s.invoker || '').slice(0, 36),
          })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
  // Event Timing：每个 mousemove 的 processing（处理时长）与 duration（到下次绘制）
  try {
    new PerformanceObserver((l) => {
      if (!perf.recording) return;
      for (const e of l.getEntries()) {
        if (e.name !== 'mousemove') continue;
        perf.evts.push({
          proc: Math.round(((e.processingEnd || e.processingStart) - e.processingStart) * 10) / 10,
          dur: Math.round(e.duration * 10) / 10,
          delay: Math.round((e.processingStart - e.startTime) * 10) / 10,
        });
      }
    }).observe({ type: 'event', buffered: true });
  } catch {}
  window.addEventListener('nebflow-col-resize', () => { perf.colResize++; });
  window.__perfReset = () => {
    perf.frames.length = 0; perf.longtasks.length = 0;
    perf.loaf.length = 0; perf.evts.length = 0;
    perf.colResize = 0; perf.engaged = false; perf.t0 = performance.now(); perf.recording = true;
  };
  window.__perfStop = () => { perf.t1 = performance.now(); perf.recording = false; };
  window.__perfCollect = () => ({ frames: perf.frames, longtasks: perf.longtasks, loaf: perf.loaf, evts: perf.evts, colResize: perf.colResize, t0: perf.t0, t1: perf.t1, engaged: !!perf.engaged });
})();
`;

function pct(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}
function frameStats(framesAll) {
  // 录制起点伪影剔除：perfReset 后头 3 帧 span 含 Tracing.start 的主线程卡顿，
  // 不代表拖拽稳态——剔除后再统计（sampler 从第 4 帧起算）。
  const frames = framesAll.slice(3);
  const n = frames.length;
  const total = frames.reduce((a, b) => a + b, 0);
  return {
    frames: n,
    spanMs: Math.round(total),
    avgFps: total ? Math.round((n / total) * 1000 * 10) / 10 : 0,
    maxFrameMs: Math.round(Math.max(0, ...frames) * 10) / 10,
    p95FrameMs: Math.round(pct(frames, 95) * 10) / 10,
    medianFrameMs: Math.round(pct(frames, 50) * 10) / 10,
    droppedGt32ms: frames.filter((d) => d > 32).length,
    droppedGt50ms: frames.filter((d) => d > 50).length,
    longtasks: 0,
    maxLongtaskMs: 0,
  };
}

// ── CPU profile 摘要：self hits × 采样间隔 ──
function summarizeProfile(profile, intervalUs) {
  const self = new Map();
  for (const n of profile.nodes) {
    if (!n.hitCount) continue;
    const cf = n.callFrame || {};
    const key = `${(cf.url || '(native)').split('/').pop()}:${cf.lineNumber ?? '?'} ${cf.functionName || '(anon)'}`;
    self.set(key, (self.get(key) || 0) + n.hitCount);
  }
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([key, hits]) => ({ fn: key, selfMs: Math.round(hits * intervalUs / 10) / 100 }));
}

// ── 座位冲突卡收起（纯 DOM，不发 WS、不夺座）──
// fresh/重连 profile 与宿主活窗口同座时服务端推 consoleRecovery ⇒ 全屏
// ds-overlay--top（z 11000, pe:auto）吃掉所有指针事件。本 helper 移除 .on /
// takeover-blur 并藏盒——应用自身 close() 同法（migrationPanel.js:262），本地无副作用。
async function dismissSeatConflict(page) {
  await page.evaluate(() => {
    for (const ov of document.querySelectorAll('.ds-overlay--top.on')) {
      ov.classList.remove('on', 'takeover-blur');
      for (const id of ['modal-box', 'delete-box', 'conflict-box']) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
      }
    }
  }).catch(() => {});
}

// ── 页面装配（持久 profile：同一浏览器身份重连，避免反复座位冲突噪音）──
async function setupPage() {
  // 两腿都用全新临时 context（同内容态起点、无历史 SW/localStorage 污染）：
  // 服务端 canvas 页签是全局存储（20:54 实证：新 profile 也恢复作者 56 签），
  // 新旧 profile 混用会让 before/after 内容态不一致，读数不可比。
  const browser = await chromium.launch({
    headless: !HEADED,
    args: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
  });
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = context.pages()[0] || await context.newPage();
  if (OVERRIDE_WEB) {
    const root = resolve(OVERRIDE_WEB);
    await page.route((url) => {
      const p = new URL(url).pathname;
      if (!(p.startsWith('/js/') || p.startsWith('/css/'))) return false;
      return p.endsWith('.js') || p.endsWith('.css') ? existsSync(join(root, p.slice(1))) : false;
    }, async (route) => {
      const p = new URL(route.request().url()).pathname;
      const file = join(root, p.slice(1));
      const type = p.endsWith('.css') ? 'text/css' : 'text/javascript';
      await route.fulfill({ body: readFileSync(file, 'utf8'), contentType: type });
    });
  }
  // 整站换装（打包级 A/B）：应用是 esbuild bundle（/assets/app-<hash>.js），
  // 覆盖源文件 /js/*.js 无效 —— 必须换整个 web-dist。只拦截文档/静态资源，
  // fetch/xhr(/api) 与 WS 照走真实例。
  if (OVERRIDE_DIST) {
    const dist = resolve(OVERRIDE_DIST);
    const inDist = (p) => {
      if (p === '/' || p === '/index.html') return true;
      const rel = p.slice(1);
      if (!rel || rel.startsWith('api/') || rel.startsWith('uploads/')) return false;
      try { return statSync(join(dist, rel)).isFile(); } catch { return false; }
    };
    await page.route((url) => {
      // ?ticket= 落地必须走服务端（303 落 cookie），不拦
      if (new URL(url).searchParams.has('ticket')) return false;
      return inDist(new URL(url).pathname);
    }, async (route) => {
      const req = route.request();
      const rt = req.resourceType();
      if (!['document', 'script', 'stylesheet', 'image', 'font', 'manifest'].includes(rt)) {
        await route.fallback();
        return;
      }
      const p = new URL(req.url()).pathname;
      const file = p === '/' ? join(dist, 'index.html') : join(dist, p.slice(1));
      // path 形式：Playwright 按扩展名推断 MIME（手映射会把经典脚本供成 octet-stream 拒执行）
      await route.fulfill({ path: file });
    });
  }
  await page.addInitScript(SAMPLER);
  if (COALESCE) await page.addInitScript(COALESCER);
  if (INJECT_CSS) {
    // bisect 注入口：document-start 挂 <style>，单变量消融（隐藏子树 / 关玻璃模糊等）
    await page.addInitScript((css) => {
      const st = document.createElement('style');
      st.id = '__perf_probe_css';
      st.textContent = css;
      document.documentElement.appendChild(st);
    }, INJECT_CSS);
  }
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push('PAGEERROR: ' + e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('CONSOLE: ' + m.text().slice(0, 200)); });
  const ready = () => page.waitForFunction(() => !document.documentElement.classList.contains('ui-init')
    && !!document.getElementById('sidebar'), null, { timeout: 8000 }).then(() => true).catch(() => false);
  const readyOrDiag = async (label) => {
    const ok = await ready();
    if (!ok) {
      const diag = await page.evaluate(() => ({
        url: location.href,
        htmlClass: document.documentElement.className.slice(0, 120),
        hasSidebar: !!document.getElementById('sidebar'),
        entries: performance.getEntriesByType('resource').map((r) => r.name.split('/').pop()).slice(0, 10),
      })).catch((e) => ({ diagErr: String(e).slice(0, 120) }));
      console.error(`[${label}] not ready:`, JSON.stringify(diag));
      if (pageErrors.length) console.error(`[${label}] errors:`, pageErrors.slice(0, 6).join('\n  '));
    }
    return ok;
  };
  await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60_000 }).catch(() => {});
  if (!(await readyOrDiag('first'))) {
    const token = hostToken();
    const { ticket } = await mintConsoleTicket({ baseUrl: BASE, token });
    await page.goto(`${BASE}/?ticket=${encodeURIComponent(ticket)}`, { waitUntil: 'load', timeout: 60_000 });
    if (!(await readyOrDiag('ticket'))) throw new Error('page not ready after ticket landing');
    // 票落地导航不经本脚本路由（必须走服务端 303 落 cookie）⇒ 落地文档是服务端
    // 自己的 index。换装腿再显式导航 '/'，让最终文档出自换装路由。
    if (OVERRIDE_DIST) {
      await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60_000 });
      if (!(await readyOrDiag('dist-swap'))) throw new Error('page not ready after dist-swap navigation');
    }
  } else if (OVERRIDE_DIST) {
    // 无票路径（cookie 仍在）：直接再导航一次确保文档出自换装路由
    await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60_000 });
    if (!(await readyOrDiag('dist-swap'))) throw new Error('page not ready after dist-swap navigation');
  }
  await dismissSeatConflict(page);
  await page.waitForTimeout(1500); // 首屏布局/WS 稳定
  const entryUrl = await page.evaluate(() =>
    (performance.getEntriesByType('resource')
      .map((r) => r.name).find((n) => /\/assets\/app-[A-Za-z0-9]+\.js/.test(n)) || '')
      .split('/').pop()).catch(() => '');
  // 换装腿硬校验：实载 entry 必须等于 dist/index.html 里的新 hash，否则当场报错
  if (OVERRIDE_DIST) {
    const m = readFileSync(join(resolve(OVERRIDE_DIST), 'index.html'), 'utf8').match(/assets\/(app-[A-Za-z0-9]+\.js)/);
    const expected = m ? m[1] : '';
    if (!expected || entryUrl !== expected) {
      await browser.close().catch(() => {});
      throw new Error(`dist 换装未生效：loaded=${entryUrl || '(none)'} expected=${expected}`);
    }
  }
  return { browser, context, page, entryUrl };
}

// ── 场景准备 ──
// 开合走应用自身路径：main|canvas 手柄**双击** = toggle canvas（colResizer.js:246-255，
// 收起态手柄桌面仍可见）。双击的两下 mousedown 位移 <3px 不触发拖拽阈值（colResizer.js:206）。
async function prepareScenario(page, name) {
  await dismissSeatConflict(page);
  const dblSel = '.col-resizer[data-right="canvas"]';
  // 0 宽手柄过不了 Playwright actionability ⇒ 双击用坐标直点（clickCount:2）
  const dblToggle = async () => {
    const b = await page.locator(dblSel).first().boundingBox();
    if (!b) throw new Error('canvas resizer not found');
    await page.mouse.click(b.x + b.width / 2, b.y + Math.min(b.height / 2, 450), { clickCount: 2 });
  };
  if (name === 'sidebar') {
    if (await page.evaluate(() => document.body.classList.contains('canvas-open'))) {
      await dblToggle();
      await page.waitForFunction(() => !document.body.classList.contains('canvas-open'), null, { timeout: 5000 });
      await page.waitForTimeout(500);
    }
    return '.col-resizer[data-left="sidebar"]';
  }
  // canvas / deck：先确保面板开着
  if (!(await page.evaluate(() => document.body.classList.contains('canvas-open')))) {
    await dblToggle();
    await page.waitForFunction(() => document.body.classList.contains('canvas-open'), null, { timeout: 5000 });
    await page.waitForTimeout(600); // 开合过渡 ~320ms + 余量
  }
  if (name === 'deck') {
    // 面板头按钮开两个真页签（插件/项目——registerCanvasPanelButton 生产路径），
    // 让 deck 有非空 ring 再开 deck（本 profile 服务端页签为空，作者实机 56 签更重）。
    for (const b of ['plugins-btn', 'projects-btn']) {
      try { await page.click('#' + b, { timeout: 2000 }); await page.waitForTimeout(400); } catch { /* 按钮缺席则跳过 */ }
    }
    await page.evaluate(() => window.__canvasDeck?.open?.());
    await page.waitForTimeout(800);
  }
  return '.col-resizer[data-right="canvas"]';
}

// ── 单次拖拽测量 ──
async function measureRun(page, cdp, scenario, runIdx, evidenceDir) {
  const sel = await prepareScenario(page, scenario);
  const handle = page.locator(sel).first();
  const box = await handle.boundingBox();
  if (!box) throw new Error(`resizer not visible: ${sel}`);
  // 手柄 flex:0 0 0 ⇒ 盒宽 0，命中区是 ::after（left:-8px width:16px）——
  // grab 点取盒 x 线（+0/2 = x），点元素本体 Playwright 判 0 尺寸不可点。
  const cx = box.x + box.width / 2;
  const cy = box.y + Math.min(box.height / 2, 450);

  const meta = await page.evaluate(() => ({
    tabCount: window.__canvasDeck?.state?.().tabCount ?? -1,
    canvasOpen: document.body.classList.contains('canvas-open'),
    innerW: window.innerWidth,
  }));

  const steps = Math.max(60, Math.round(SECONDS * 125));
  const interval = (SECONDS * 1000) / steps;

  await page.evaluate(() => window.__perfReset());
  await page.evaluate(({ x, y }) => { window.__grabX = x; window.__grabY = y; }, { x: cx, y: cy });
  if (cdp) {
    await cdp.send('Profiler.enable').catch(() => {});
    await cdp.send('Profiler.setSamplingInterval', { interval: 100 }).catch(() => {});
    await cdp.send('Profiler.start').catch(() => {});
  }

  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const x = cx + AMP * Math.sin((i / steps) * Math.PI * 4); // 两个往返周期
    await page.mouse.move(x, cy);
    await page.waitForTimeout(interval);
  }
  await page.mouse.up();

  await page.waitForTimeout(250);
  await page.evaluate(() => window.__perfStop());
  // 咬合自证：拖拽期间 .col-resizing 曾上体 ⇒ engaged；落点元素记录（重叠侦察）
  const atPoint = await page.evaluate(() =>
    (document.elementFromPoint(window.__grabX, window.__grabY) || {}).className || null
  ).catch(() => null);
  let profileSummary = null;
  if (cdp) {
    const prof = await cdp.send('Profiler.stop').catch(() => null);
    if (prof?.profile) {
      writeFileSync(join(evidenceDir, `${scenario}-run${runIdx}.cpuprofile`), JSON.stringify(prof.profile));
      profileSummary = summarizeProfile(prof.profile, 100);
    }
  }

  const raw = await page.evaluate(() => window.__perfCollect());
  const stats = frameStats(raw.frames);
  stats.longtasks = raw.longtasks.length;
  stats.maxLongtaskMs = Math.round(Math.max(0, ...raw.longtasks) * 10) / 10;
  // LoAF / 事件归因摘要
  const loaf = raw.loaf || [];
  const loafTop = loaf.length
    ? loaf.reduce((a, e) => ({ worst: Math.max(a.worst, e.dur), forcedMs: a.forcedMs + e.forcedLayoutMs, n: a.n + 1 }), { worst: 0, forcedMs: 0, n: 0 })
    : null;
  const worstLoaf = loaf.length ? loaf.reduce((a, b) => (b.dur > a.dur ? b : a)) : null;
  const evts = raw.evts || [];
  const evtStats = evts.length ? {
    n: evts.length,
    procAvgMs: Math.round((evts.reduce((a, e) => a + e.proc, 0) / evts.length) * 10) / 10,
    procMaxMs: Math.round(Math.max(...evts.map((e) => e.proc)) * 10) / 10,
    durAvgMs: Math.round((evts.reduce((a, e) => a + e.dur, 0) / evts.length) * 10) / 10,
  } : null;
  return {
    scenario, run: runIdx, selector: sel, ...meta,
    engaged: raw.engaged === true, atPoint,
    colResizeEvents: raw.colResize,
    frames: stats, loafCount: loaf.length,
    loaf: loaf.slice(0, 40),
    loafWorst: loafTop ? Math.round(loafTop.worst * 10) / 10 : 0,
    loafForcedLayoutMs: loafTop ? Math.round(loafTop.forcedMs * 10) / 10 : 0,
    worstLoaf: worstLoaf || null,
    eventTiming: evtStats,
    profile: profileSummary,
  };
}

// ── 主流程 ──
const results = [];
let failed = 0;
let browser = null;
let context = null;
let page = null;
let entryUrl = '';
try {
  ({ browser, context, page, entryUrl } = await setupPage());
  console.log(`entry: ${entryUrl || '(unbundled /js/main.js)'}  override-dist=${OVERRIDE_DIST || '-'} override-web=${OVERRIDE_WEB || '-'}`);
  mkdirSync(PROFILE_DIR, { recursive: true });
  mkdirSync(dirname(OUT), { recursive: true });

  const scen = SCENARIOS.includes('all') ? ['sidebar', 'canvas', 'deck'] : SCENARIOS;
  for (const s of scen) {
    for (let i = 1; i <= RUNS; i++) {
      const cdp = await context.newCDPSession(page);
      try {
        const r = await measureRun(page, cdp, s, i, PROFILE_DIR);
        results.push(r);
        const f = r.frames;
        console.log(`[${s}#${i}] engaged=${r.engaged} frames=${f.frames} avg=${f.avgFps}fps max=${f.maxFrameMs}ms p95=${f.p95FrameMs}ms`
          + ` drop>32=${f.droppedGt32ms} longtask=${f.longtasks} colResize=${r.colResizeEvents} tabs=${r.tabCount}${r.atPoint ? ' at=' + String(r.atPoint).slice(0, 40) : ''}`);
        if (r.loafCount) {
          console.log(`   loaf: n=${r.loafCount} worst=${r.loafWorst}ms forcedLayout=${r.loafForcedLayoutMs}ms`);
          if (r.worstLoaf?.scripts?.length) {
            console.log('   loaf scripts:', r.worstLoaf.scripts.slice(0, 4)
              .map((sc) => `${sc.fn}@${sc.url}:${sc.line}=${sc.dur}ms(forced ${sc.forced})`).join(' | '));
          }
        }
        if (r.eventTiming) {
          console.log(`   evt: n=${r.eventTiming.n} procAvg=${r.eventTiming.procAvgMs}ms procMax=${r.eventTiming.procMaxMs}ms frameDurAvg=${r.eventTiming.durAvgMs}ms`);
        }
        if (r.profile?.length) {
          console.log('   cpu top:', r.profile.slice(0, 4).map((e) => `${e.fn}=${e.selfMs}ms`).join(' | '));
        }
      } catch (e) {
        failed++;
        console.error(`[${s}#${i}] FAILED: ${e.message.split('\n')[0]}`);
      }
      await cdp.detach().catch(() => {});
      await page.waitForTimeout(600);
    }
  }
} finally {
  if (context) await context.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
}

writeFileSync(OUT, JSON.stringify({
  meta: { base: BASE, scenarios: SCENARIOS, runs: RUNS, seconds: SECONDS, amp: AMP, overrideWeb: OVERRIDE_WEB || null, overrideDist: OVERRIDE_DIST || null, coalesce: COALESCE, entryUrl, headed: HEADED, at: new Date().toISOString() },
  results,
}, null, 2));
console.log(`\nreadings → ${OUT}  (${results.length} ok, ${failed} failed)`);
process.exit(failed ? 1 : 0);
