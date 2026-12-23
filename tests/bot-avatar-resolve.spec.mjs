#!/usr/bin/env node
// bot-avatar-resolve.spec.mjs — 动态头像解析器闸（#5424 缓存自愈 + 2026-12-19 动态头像统一）。
//
// 作者报障现场（#5424）：给 Bot「Auto（bot-6b03c5c0）」写回动态头像（原称宠物形象）+ sheet.png 后，
// 不刷新控制台页面头像不变。根因两处：
//   1. petAssets.js 的 petCache 把「这个 Bot 没有形象」的 null 也缓存下来，却不带
//      取用时 Bot 的 updatedAt —— 版本变了仍命中旧 null，永远不重取；
//   2. 旧 petAvatar.js 用模块级 lastVersion 判断 force，首次挂载时没有旧值 ⇒
//      force=false ⇒ 命中上一轮缓存的 null，头像不换成宠物。
//
// 2026-12-19 统一批：唯一入口改为 `botAvatar.js` 的 `resolveBotAvatar(bot, { mode, size })`；
// 静态场景（mode:'static'）取 `static.png?v=<updatedAt>`，旧 Bot 回落精灵表 idle 首帧。
//
// 判据（真 Chromium + 真实 ES 模块，/api/bots 打桩；零端口、零生产数据）：
//   A1 无形象缓存（null, v=1000）后 Bot 写回形象（v=2000），首次挂载头像节点必须
//      强制重取 GET 并换成动态头像（`?v=2000` 精灵表）；
//   A2 列表先渲染（null 由挂载路径写入）→ 写回形象 → 列表重渲染：新头像自动换成动态头像；
//   B1 版本未变命中缓存：同一版本第二次挂载不重复 GET，头像仍换成动态头像；
//   C1 404 不落缓存：失败后同版本重试仍会重新 GET 并换成动态头像，原节点不动；
//   C2 网络失败不落缓存且不破图：原头像节点保持连接，零未捕获异常；恢复后能取到；
//   D1 静态场景（mode:'static'）：static.png 200 ⇒ `<img src=/api/bots/:id/pet/static.png?v=版本>`；
//   D2 旧 Bot 无 static.png（404）而 sheet 200 ⇒ 静态回落精灵表 idle 首帧；
//   D3 版本变了：静态形象地址里的 ?v= 跟着换（缓存按版本失效），静态探测重新发起；
//   E1 优先级：动态头像（pet）> 上传头像 avatarUrl > Bot 身份标识像素 SVG（不回落首字母）；
//   N1 负控（改坏必红）：把缓存层版本比对还原成「命中即用」后，A1/A2 必须翻红。
//
// Run: node tests/bot-avatar-resolve.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import { join, dirname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.PET_WEB_ROOT || join(ROOT, 'src', 'main', 'resources', 'web');

const isCI = () => Boolean(process.env.CI || process.env.GITLAB_CI || process.env.GITHUB_ACTIONS);
const skip = (msg) => {
  if (isCI()) { console.error(`bot-avatar-resolve: FAIL (CI): ${msg}`); process.exit(1); }
  console.error(`bot-avatar-resolve: SKIP: ${msg} (exit 2 = environment, not red)`);
  process.exit(2);
};

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AHbe0jHAAAAAElFTkSuQmCC',
  'base64'
);

/** 合法 pet 声明（过 normalizePet 且能解析 idle）。 */
const PET = {
  kind: 'pet',
  frameSize: 128,
  baseline: 112,
  cols: 4,
  rows: 2,
  actions: [
    { name: 'idle', row: 0, count: 4, frameMs: 120 },
    { name: 'busy', row: 1, count: 2, frameMs: 100 },
  ],
  stateMap: { idle: 'idle', processing: 'busy' },
};

const HARNESS_HTML = `<!doctype html>
<html><body>
<div id="host"></div>
<script>
  window.__nodes = {};
  window.__mk = (key) => {
    const slot = document.createElement('div');
    slot.className = 'avatar-slot';
    slot.dataset.slot = key;
    const el = document.createElement('div');
    el.className = 'fallback-avatar';
    el.dataset.key = key;
    el.textContent = 'fallback';
    slot.appendChild(el);
    document.getElementById('host').appendChild(slot);
    window.__nodes[key] = el;
    return true;
  };
  window.__mount = (key, bot, opts) => {
    const slot = document.querySelector('[data-slot="' + key + '"]');
    const node = window.__botAvatar.resolveBotAvatar(bot, Object.assign(
      { mode: 'animated', size: 36, surface: 'spec' }, opts || {}));
    slot.replaceChildren(node);
    window.__nodes[key] = node;
    return true;
  };
  window.__state = (key) => {
    const slot = document.querySelector('[data-slot="' + key + '"]');
    if (!slot) return { missing: true };
    const pets = [...slot.querySelectorAll('.bot-avatar-pet')];
    const imgs = [...slot.querySelectorAll('img')];
    const svgs = [...slot.querySelectorAll('svg.bot-avatar-svg')];
    const fallback = [...slot.querySelectorAll('.fallback-avatar')];
    return {
      fallbackConnected: fallback.length > 0,
      petCount: pets.length,
      ownPet: pets.length,
      petStatic: pets.filter((e) => e.classList.contains('bot-avatar-pet-static')).length,
      staticTitle: imgs.map((i) => i.getAttribute('src') || '').filter((s) => /\\/pet\\/static\\.png/.test(s)),
      uploadedImg: imgs.map((i) => i.getAttribute('src') || '').filter((s) => !/\\/pet\\//.test(s)),
      identityMark: svgs.length,
      // #5512 三件套后精灵 URL 移至子层（剪影/帧层 inline style）——容器+子层联合读取
      // （b0f2a17e9 在 pet-avatar-cache.spec 的同款改法；被测语义 = URL 带版本，不变）。
      bg: pets.map((e) => [e, ...e.querySelectorAll('.bot-avatar-pet-shadow, .bot-avatar-pet-frame')]
        .map((n) => n.getAttribute('style') || '').join(' ')).join('|'),
      // 小尺寸清晰批 2026-12-23：背景本体 = 烘焙 dataURL，源表 URL（?v= 版本语义）
      // 移到容器 data-pet-sheet —— 版本断言从这里读。
      petSheet: pets.map((e) => e.getAttribute('data-pet-sheet') || '').join('|'),
      hostHtml: document.getElementById('host').innerHTML,
    };
  };
</script>
<script type="module">
  import * as petAssets from '/js/petAssets.js';
  import * as botAvatar from '/js/botAvatar.js';
  window.__petAssets = petAssets;
  window.__botAvatar = botAvatar;
  window.__ready = true;
</script>
</body></html>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 打开一个独立页面（独立模块实例 = 空缓存），带 /api/bots 可编排桩。 */
async function openHarness(browser, { breakCacheVersionCheck = false, staticStatus = 200 } = {}) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)));

  /** @type {Map<string, {status?: number, abort?: boolean, bot?: any}>} */
  const bots = new Map();
  const hits = [];
  const sheetHits = [];
  const staticHits = [];
  let negSource = null;
  let staticMode = staticStatus;
  if (breakCacheVersionCheck) {
    const src = await readFile(join(WEB, 'js', 'petAssets.js'), 'utf8');
    // 负控：把「版本不一致 ⇒ stale」还原成旧行为（永远命中缓存）
    const broken = src.replace(
      /const stale = [^\n]+;/,
      'const stale = false; // NEGATIVE CONTROL: 版本比对已还原'
    );
    if (broken === src) throw new Error('负控注入失败：未找到 stale 行（spec 需随修复点同步）');
    negSource = broken;
  }

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (p === '/') {
      await route.fulfill({ status: 200, contentType: 'text/html', body: HARNESS_HTML });
      return;
    }
    if (p.startsWith('/js/')) {
      const name = p.slice('/js/'.length);
      if (name === 'petAssets.js' && negSource) {
        await route.fulfill({ status: 200, contentType: 'text/javascript', body: negSource });
        return;
      }
      try {
        const body = await readFile(join(WEB, 'js', name));
        await route.fulfill({ status: 200, contentType: 'text/javascript', body });
      } catch {
        await route.fulfill({ status: 404, body: 'not found' });
      }
      return;
    }
    if (p.startsWith('/api/bots/')) {
      const rest = p.slice('/api/bots/'.length);
      if (rest.endsWith('/pet/sheet.png')) {
        sheetHits.push(url.pathname + url.search);
        await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        return;
      }
      if (rest.endsWith('/pet/static.png')) {
        staticHits.push(url.pathname + url.search);
        if (staticMode === 200) {
          await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        } else {
          await route.fulfill({ status: staticMode, body: 'not found' });
        }
        return;
      }
      if (rest.endsWith('/avatar')) {
        await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        return;
      }
      const id = decodeURIComponent(rest);
      hits.push(id);
      const spec = bots.get(id);
      if (!spec || spec.abort) {
        await route.abort('failed');
        return;
      }
      if (spec.status && spec.status !== 200) {
        await route.fulfill({ status: spec.status, contentType: 'application/json', body: '{"ok":false}' });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, bot: spec.bot }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: 'not found' });
  });

  await page.goto('http://pet-cache.test/');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 10000 });

  return {
    page,
    hits,
    sheetHits,
    staticHits,
    pageErrors,
    setBot: (id, spec) => bots.set(id, spec),
    setStaticStatus: (st) => { staticMode = st; },
    close: () => page.close(),
  };
}

let checks = 0;
let failures = [];
function ok(name, cond, detail = '') {
  checks += 1;
  if (!cond) {
    failures.push(`${name}${detail ? ' :: ' + detail : ''}`);
    console.error(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
  } else {
    console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
  }
}

/** 轮询页面直到条件成立（或超时）。 */
async function until(page, fn, arg, timeoutMs = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await page.evaluate(fn, arg)) return true;
    await sleep(50);
  }
  return false;
}

/** 场景 A1：缓存里已有 null（一次性 fetchBotPet 写入）→ Bot 写回形象（版本变）→ 首次挂载。 */
async function scenarioA1(browser, opts = {}) {
  const h = await openHarness(browser, opts);
  try {
    h.setBot('b1', { bot: { id: 'b1', updatedAt: 1000 } });
    const first = await h.page.evaluate(async () => {
      const entry = await window.__petAssets.fetchBotPet('b1', { version: 1000 });
      return entry;
    });
    // Bot 写回动态头像（updatedAt bump 到 2000）
    h.setBot('b1', { bot: { id: 'b1', updatedAt: 2000, pet: PET } });
    await h.page.evaluate(() => window.__mk('a1'));
    await h.page.evaluate(() => window.__mount('a1', { id: 'b1', updatedAt: 2000 }));
    await until(h.page, () => window.__state('a1').petCount >= 1);
    await sleep(120);
    const st = await h.page.evaluate(() => window.__state('a1'));
    return {
      firstNull: first === null,
      hits: h.hits.filter((x) => x === 'b1').length,
      st,
      errors: h.pageErrors,
    };
  } finally {
    await h.close();
  }
}

/** 场景 A2：挂载路径先缓存 null → 写回形象 → 列表重渲染（新节点同 Bot 新版本）。 */
async function scenarioA2(browser, opts = {}) {
  const h = await openHarness(browser, opts);
  try {
    h.setBot('b2', { bot: { id: 'b2', updatedAt: 1000 } });
    await h.page.evaluate(() => window.__mk('a2-old'));
    await h.page.evaluate(() => window.__mount('a2-old', { id: 'b2', updatedAt: 1000 }));
    await sleep(250);
    const before = await h.page.evaluate(() => window.__state('a2-old'));

    h.setBot('b2', { bot: { id: 'b2', updatedAt: 2000, pet: PET } });
    await h.page.evaluate(() => window.__mk('a2-new'));
    await h.page.evaluate(() => window.__mount('a2-new', { id: 'b2', updatedAt: 2000 }));
    await until(h.page, () => window.__state('a2-new').ownPet >= 1);
    await sleep(120);
    const after = await h.page.evaluate(() => window.__state('a2-new'));
    return {
      before,
      hits: h.hits.filter((x) => x === 'b2').length,
      after,
      errors: h.pageErrors,
    };
  } finally {
    await h.close();
  }
}

/** 场景 B1：版本未变 ⇒ 命中缓存不重取；头像仍换成动态头像。 */
async function scenarioB1(browser) {
  const h = await openHarness(browser);
  try {
    h.setBot('b3', { bot: { id: 'b3', updatedAt: 3000, pet: PET } });
    await h.page.evaluate(() => window.__mk('b1'));
    await h.page.evaluate(() => window.__mount('b1', { id: 'b3', updatedAt: 3000 }));
    await until(h.page, () => window.__state('b1').ownPet >= 1);
    const hitsAfterFirst = h.hits.filter((x) => x === 'b3').length;

    await h.page.evaluate(() => window.__mk('b2'));
    await h.page.evaluate(() => window.__mount('b2', { id: 'b3', updatedAt: 3000 }));
    await until(h.page, () => window.__state('b2').ownPet >= 1);
    await sleep(150);
    const hitsAfterSecond = h.hits.filter((x) => x === 'b3').length;
    const entry = await h.page.evaluate(() => window.__petAssets.fetchBotPet('b3', { version: 3000 }));
    const st1 = await h.page.evaluate(() => window.__state('b1'));
    const st2 = await h.page.evaluate(() => window.__state('b2'));
    return {
      hitsAfterFirst,
      hitsAfterSecond,
      hitsAfterDirect: h.hits.filter((x) => x === 'b3').length,
      entryHasPet: !!(entry && entry.pet),
      st1,
      st2,
      errors: h.pageErrors,
    };
  } finally {
    await h.close();
  }
}

/** 场景 C1/C2：404 与网络失败不落缓存、原头像不破；恢复后同版本能取到。 */
async function scenarioC(browser) {
  const h = await openHarness(browser);
  try {
    // --- 404 ---
    h.setBot('b404', { status: 404 });
    await h.page.evaluate(() => window.__mk('c404'));
    await h.page.evaluate(() => window.__mount('c404', { id: 'b404', updatedAt: 4000 }));
    await sleep(250);
    const after404 = await h.page.evaluate(() => window.__state('c404'));
    const hitsAfter404 = h.hits.filter((x) => x === 'b404').length;

    h.setBot('b404', { bot: { id: 'b404', updatedAt: 4000, pet: PET } });
    await h.page.evaluate(() => window.__mk('c404-ok'));
    await h.page.evaluate(() => window.__mount('c404-ok', { id: 'b404', updatedAt: 4000 }));
    await until(h.page, () => window.__state('c404-ok').ownPet >= 1);
    await sleep(120);
    const after404Recover = await h.page.evaluate(() => window.__state('c404-ok'));
    const hitsAfter404Recover = h.hits.filter((x) => x === 'b404').length;

    // --- 网络失败（route.abort）---
    h.setBot('bnet', { abort: true });
    await h.page.evaluate(() => window.__mk('cnet'));
    await h.page.evaluate(() => window.__mount('cnet', { id: 'bnet', updatedAt: 5000 }));
    await sleep(250);
    const afterNet = await h.page.evaluate(() => window.__state('cnet'));
    const hitsAfterNet = h.hits.filter((x) => x === 'bnet').length;

    h.setBot('bnet', { bot: { id: 'bnet', updatedAt: 5000, pet: PET } });
    await h.page.evaluate(() => window.__mk('cnet-ok'));
    await h.page.evaluate(() => window.__mount('cnet-ok', { id: 'bnet', updatedAt: 5000 }));
    await until(h.page, () => window.__state('cnet-ok').ownPet >= 1);
    await sleep(120);
    const afterNetRecover = await h.page.evaluate(() => window.__state('cnet-ok'));
    const hitsAfterNetRecover = h.hits.filter((x) => x === 'bnet').length;

    return {
      after404, hitsAfter404,
      after404Recover, hitsAfter404Recover,
      afterNet, hitsAfterNet,
      afterNetRecover, hitsAfterNetRecover,
      errors: h.pageErrors,
    };
  } finally {
    await h.close();
  }
}

/** 场景 D：静态场景（mode:'static'）—— static.png 可取 / 旧 Bot 回落 idle 首帧 / 版本变失效。 */
async function scenarioD(browser) {
  const h = await openHarness(browser);
  try {
    h.setBot('b9', { bot: { id: 'b9', updatedAt: 9000, pet: PET } });
    await h.page.evaluate(() => window.__mk('d1'));
    await h.page.evaluate(() => window.__mount('d1', { id: 'b9', updatedAt: 9000 }, { mode: 'static' }));
    await until(h.page, () => window.__state('d1').staticTitle.length >= 1);
    const d1 = await h.page.evaluate(() => window.__state('d1'));

    // 旧 Bot：没有 static.png（404），只有 sheet.png ⇒ 静态回落 idle 首帧
    h.setStaticStatus(404);
    h.setBot('b10', { bot: { id: 'b10', updatedAt: 9100, pet: PET } });
    await h.page.evaluate(() => window.__mk('d2'));
    await h.page.evaluate(() => window.__mount('d2', { id: 'b10', updatedAt: 9100 }, { mode: 'static' }));
    await until(h.page, () => window.__state('d2').petCount >= 1);
    await sleep(120);
    const d2 = await h.page.evaluate(() => window.__state('d2'));
    const staticHitsBeforeBump = h.staticHits.filter((x) => x.includes('/bots/b10/')).length;

    // 版本 bump：同一 Bot 的新版本（v=9200）→ 必须重新 GET + 新 ?v= 静态地址；旧探测不复用
    h.setStaticStatus(200);
    h.setBot('b10', { bot: { id: 'b10', updatedAt: 9200, pet: PET } });
    await h.page.evaluate(() => window.__mk('d3'));
    await h.page.evaluate(() => window.__mount('d3', { id: 'b10', updatedAt: 9200 }, { mode: 'static' }));
    await until(h.page, () => window.__state('d3').staticTitle.length >= 1);
    await sleep(120);
    const d3 = await h.page.evaluate(() => window.__state('d3'));
    const staticHitsAfterBump = h.staticHits.filter((x) => x.includes('/bots/b10/'));
    return {
      d1, d2, d3,
      hitsB10: h.hits.filter((x) => x === 'b10').length,
      staticHitsBeforeBump,
      staticHitsAfterBump,
      errors: h.pageErrors,
    };
  } finally {
    await h.close();
  }
}

/** 场景 E：优先级（动态头像 > 上传图 > 身份标识，不回落首字母）。 */
async function scenarioE(browser) {
  const h = await openHarness(browser);
  try {
    // E1b 有 pet + 有上传图 + static.png 可取：静态场景优先静态形象
    h.setBot('bp', { bot: { id: 'bp', updatedAt: 7000, pet: PET, avatarUrl: '/api/bots/bp/avatar' } });
    await h.page.evaluate(() => window.__mk('e1a'));
    await h.page.evaluate(() => window.__mount('e1a', { id: 'bp', updatedAt: 7000, avatarUrl: '/api/bots/bp/avatar' }));
    await until(h.page, () => window.__state('e1a').petCount >= 1);
    await h.page.evaluate(() => window.__mk('e1b'));
    await h.page.evaluate(() => window.__mount('e1b', { id: 'bp', updatedAt: 7000, avatarUrl: '/api/bots/bp/avatar' }, { mode: 'static' }));
    await until(h.page, () => window.__state('e1b').staticTitle.length >= 1);
    const e1a = await h.page.evaluate(() => window.__state('e1a'));
    const e1b = await h.page.evaluate(() => window.__state('e1b'));

    // E1c（2026-12-21 作者报障回归，资料卡口径）：旧 Bot 无 static.png（404）而 sheet
    // 可取 + 有上传图 ⇒ 静态场景仍回落精灵表 idle 首帧（版本 bump 走新探测），绝不为
    // 「img 契约」保留上传图（已删的 keepImgFallback 反转）。
    h.setStaticStatus(404);
    h.setBot('bp', { bot: { id: 'bp', updatedAt: 7500, pet: PET, avatarUrl: '/api/bots/bp/avatar' } });
    await h.page.evaluate(() => window.__mk('e1c'));
    await h.page.evaluate(() => window.__mount('e1c', { id: 'bp', updatedAt: 7500, avatarUrl: '/api/bots/bp/avatar' }, { mode: 'static' }));
    await until(h.page, () => window.__state('e1c').petStatic >= 1);
    await sleep(120);
    const e1c = await h.page.evaluate(() => window.__state('e1c'));

    // E2 无 pet + 有上传图：走上传图（带 ?v= 版本）
    h.setBot('bu', { bot: { id: 'bu', updatedAt: 7100, avatarUrl: '/api/bots/bu/avatar' } });
    await h.page.evaluate(() => window.__mk('e2'));
    await h.page.evaluate(() => window.__mount('e2', { id: 'bu', updatedAt: 7100, avatarUrl: '/api/bots/bu/avatar' }, { mode: 'static' }));
    await sleep(200);
    const e2 = await h.page.evaluate(() => window.__state('e2'));

    // E3 无 pet + 无上传图：Bot 身份标识像素 SVG（不回落首字母）
    h.setBot('bn', { bot: { id: 'bn', updatedAt: 7200 } });
    await h.page.evaluate(() => window.__mk('e3'));
    await h.page.evaluate(() => window.__mount('e3', { id: 'bn', updatedAt: 7200, name: '小助手' }, { mode: 'static' }));
    await sleep(200);
    const e3 = await h.page.evaluate(() => window.__state('e3'));

    return { e1a, e1b, e1c, e2, e3, errors: h.pageErrors };
  } finally {
    await h.close();
  }
}

let mod;
try { ({ mod } = loadPlaywright()); } catch (e) { skip(String(e.message).split('\n')[0]); }
let browser;
try { ({ browser } = await launchBrowser(mod)); } catch (e) { skip(String(e.message).split('\n')[0]); }

try {
  // ── A1：null 缓存（v1000）→ 写回形象（v2000）→ 首次挂载自动自愈 ──────────
  {
    const r = await scenarioA1(browser);
    ok('A1 无形象答案确实被缓存（首次 fetch 返回 null）', r.firstNull);
    ok('A1 版本变化强制重取 GET（hits=2）', r.hits === 2, `hits=${r.hits}`);
    ok('A1 原头像节点被动态头像节点替换', !r.st.fallbackConnected && r.st.petCount === 1, JSON.stringify(r.st));
    ok('A1 动态精灵表带新版本 ?v=2000（源表 URL 在 data-pet-sheet；背景=烘焙表）', /sheet\.png\?v=2000/.test(r.st.petSheet), r.st.petSheet);
    ok('A1 零页面异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── A2：列表先渲染（null）→ 写回形象 → 重渲染新头像自动换动态头像 ────────
  {
    const r = await scenarioA2(browser);
    ok('A2 改前：初始无形象保持原头像', r.before.petCount === 0 && r.before.identityMark === 1, JSON.stringify(r.before));
    ok('A2 版本变化强制重取 GET（hits=2）', r.hits === 2, `hits=${r.hits}`);
    ok('A2 重渲染后的新头像换成动态头像', !r.after.fallbackConnected && r.after.petCount === 1, JSON.stringify(r.after));
    ok('A2 动态精灵表带新版本 ?v=2000（源表 URL 在 data-pet-sheet；背景=烘焙表）', /sheet\.png\?v=2000/.test(r.after.petSheet), r.after.petSheet);
    ok('A2 零页面异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── B1：版本未变命中缓存不重取 ────────────────────────────────────────────
  {
    const r = await scenarioB1(browser);
    ok('B1 首次挂载取到动态头像（1 次 GET）', r.hitsAfterFirst === 1 && r.st1.ownPet === 1, JSON.stringify({ hits: r.hitsAfterFirst, st1: r.st1 }));
    ok('B1 同版本第二次挂载不重复 GET（仍 1 次）', r.hitsAfterSecond === 1, `hits=${r.hitsAfterSecond}`);
    ok('B1 同版本直接 fetchBotPet 也命中缓存不重取', r.hitsAfterDirect === 1 && r.entryHasPet, `hits=${r.hitsAfterDirect} entryHasPet=${r.entryHasPet}`);
    ok('B1 两枚头像都换成动态头像', r.st1.ownPet === 1 && r.st2.ownPet === 1, JSON.stringify({ st1: r.st1, st2: r.st2 }));
  }

  // ── C1/C2：404 与网络失败不落缓存、原头像不破 ─────────────────────────────
  {
    const r = await scenarioC(browser);
    ok('C1 404 保持原头像不动', r.after404.petCount === 0 && r.after404.identityMark === 1, JSON.stringify(r.after404));
    ok('C1 404 不落缓存：恢复后同版本重试会重新 GET 并换动态头像', r.hitsAfter404Recover === 2 && !r.after404Recover.fallbackConnected && r.after404Recover.ownPet === 1,
      JSON.stringify({ hits: r.hitsAfter404Recover, st: r.after404Recover }));
    ok('C2 网络失败保持原头像不动', r.afterNet.petCount === 0 && r.afterNet.identityMark === 1, JSON.stringify(r.afterNet));
    ok('C2 网络失败不落缓存：恢复后重新 GET 并换动态头像', r.hitsAfterNetRecover === 2 && !r.afterNetRecover.fallbackConnected && r.afterNetRecover.ownPet === 1,
      JSON.stringify({ hits: r.hitsAfterNetRecover, st: r.afterNetRecover }));
    ok('C2 零未捕获异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── D：静态形象（static.png 可取 / 旧 Bot 回落 idle 首帧 / 版本变缓存失效）──
  {
    const r = await scenarioD(browser);
    ok('D1 静态场景用 static.png?v=9000', r.d1.staticTitle.some((s) => /\/bots\/b9\/pet\/static\.png\?v=9000$/.test(s)), JSON.stringify(r.d1.staticTitle));
    ok('D2 静态形象 404 回落精灵表 idle 首帧（静态、不播）',
      r.d2.petStatic === 1 && /sheet\.png\?v=9100/.test(r.d2.petSheet),
      JSON.stringify(r.d2));
    ok('D3 版本变了静态形象地址换新 ?v=9200',
      r.d3.staticTitle.some((s) => /\/bots\/b10\/pet\/static\.png\?v=9200$/.test(s)), JSON.stringify(r.d3.staticTitle));
    ok('D3 版本变了重新 GET Bot 声明（b10 hits=2）', r.hitsB10 === 2, `hits=${r.hitsB10}`);
    ok('D3 静态探测按新 ?v= 重新发起（旧版本探测不复用）',
      r.staticHitsAfterBump.some((s) => /\?v=9200$/.test(s)) && r.staticHitsAfterBump.length > r.staticHitsBeforeBump,
      JSON.stringify(r.staticHitsAfterBump));
    ok('D 零页面异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── E：优先级 ─────────────────────────────────────────────────────────────
  {
    const r = await scenarioE(browser);
    ok('E1 有动态头像时优先动态头像（动画面）', r.e1a.petCount === 1 && r.e1a.uploadedImg.length === 0, JSON.stringify(r.e1a));
    ok('E1 有动态头像时静态场景优先静态形象', r.e1b.staticTitle.length === 1 && r.e1b.uploadedImg.length === 0, JSON.stringify(r.e1b));
    ok('E1c 旧 Bot（static.png 404）+ 有上传图：静态场景回落精灵表 idle 首帧，上传图不在场（资料卡口径回归）',
      r.e1c.petStatic === 1 && r.e1c.uploadedImg.length === 0 && /sheet\.png\?v=7500/.test(r.e1c.petSheet),
      JSON.stringify(r.e1c));
    ok('E2 无动态头像 → 上传头像（带 ?v=7100）', r.e2.uploadedImg.some((s) => /\/api\/bots\/bu\/avatar\?v=7100/.test(s)), JSON.stringify(r.e2));
    ok('E3 两者都无 → Bot 身份标识像素 SVG（不回落首字母）',
      r.e3.identityMark === 1 && !/bot-mention-avatar-fallback/.test(r.e3.hostHtml) && !/>\s*小/.test(r.e3.hostHtml),
      JSON.stringify({ identityMark: r.e3.identityMark, html: r.e3.hostHtml.slice(0, 400) }));
    ok('E 零页面异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── N1：负控（改坏必红）—— 还原缓存层版本比对后 A1/A2 必须翻红 ─────────────
  {
    const negA1 = await scenarioA1(browser, { breakCacheVersionCheck: true });
    ok('N1 负控 A1 版本变化不再重取（hits=1）', negA1.hits === 1, `hits=${negA1.hits}`);
    ok('N1 负控 A1 原头像未被替换（保持 fallback）', negA1.st.petCount === 0 && negA1.st.identityMark === 1, JSON.stringify(negA1.st));
    const negA2 = await scenarioA2(browser, { breakCacheVersionCheck: true });
    ok('N1 负控 A2 版本变化不再重取（hits=1）', negA2.hits === 1, `hits=${negA2.hits}`);
    ok('N1 负控 A2 重渲染新头像仍是 fallback（未换动态头像）', negA2.after.petCount === 0 && negA2.after.identityMark === 1, JSON.stringify(negA2.after));
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\nbot-avatar-resolve: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\nbot-avatar-resolve: ${checks} PASS`);
