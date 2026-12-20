#!/usr/bin/env node
// pet-avatar-cache.spec.mjs — 宠物形象头像缓存自愈闸（#5424）。
//
// 作者报障现场：给 Bot「Auto（bot-6b03c5c0）」写回宠物形象 + sheet.png 后，不刷新
// 控制台页面头像不变。根因两处：
//   1. petAssets.js 的 petCache 把「这个 Bot 没有形象」的 null 也缓存下来，却不带
//      取用时 Bot 的 updatedAt —— 版本变了仍命中旧 null，永远不重取；
//   2. petAvatar.js 用模块级 lastVersion 判断 force，但首次挂载时没有旧值 ⇒
//      force=false ⇒ 命中上一轮缓存的 null，头像不换成宠物。
//
// 判据（真 Chromium + 真实 ES 模块，/api/bots 打桩；零端口、零生产数据）：
//   A1 无形象缓存（null, v=1000）后 Bot 写回形象（v=2000），首次挂载头像节点必须
//      强制重取 GET 并换成宠物（`?v=2000` 精灵表）；
//   A2 列表先渲染（null 由挂载路径写入）→ 写回形象 → 列表重渲染：新头像自动换成宠物；
//   B1 版本未变命中缓存：同一版本第二次挂载不重复 GET，头像仍换成宠物；
//   C1 404 不落缓存：失败后同版本重试仍会重新 GET 并换成宠物，原节点不动；
//   C2 网络失败不落缓存且不破图：原头像节点保持连接，零未捕获异常；恢复后能取到；
//   N1 负控（改坏必红）：把缓存层版本比对还原成「命中即用」后，A1/A2 必须翻红。
//
// Run: node tests/pet-avatar-cache.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import { join, dirname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.PET_WEB_ROOT || join(ROOT, 'src', 'main', 'resources', 'web');

const isCI = () => Boolean(process.env.CI || process.env.GITLAB_CI || process.env.GITHUB_ACTIONS);
const skip = (msg) => {
  if (isCI()) { console.error(`pet-avatar-cache: FAIL (CI): ${msg}`); process.exit(1); }
  console.error(`pet-avatar-cache: SKIP: ${msg} (exit 2 = environment, not red)`);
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
  window.__mount = (key, bot) => {
    window.__petAvatar.attachPetAvatar(window.__nodes[key], bot, { size: 36 });
  };
  window.__state = (key) => {
    const el = window.__nodes[key];
    const slot = document.querySelector('[data-slot="' + key + '"]');
    const pets = slot ? [...slot.querySelectorAll('.bot-avatar-pet')] : [];
    return {
      fallbackConnected: !!(el && el.isConnected),
      petCount: pets.length,
      ownPet: pets.length,
      // #5512 三件套后版本化精灵表 URL 在剪影层/帧层的 inline style 上——容器与子层联合读取。
      bg: pets.map((e) => [e.getAttribute('style') || ''].concat([...e.children].map((c) => c.getAttribute('style') || '')).join(' ∥ ')).join('|'),
      hostHtml: document.getElementById('host').innerHTML,
    };
  };
</script>
<script type="module">
  import * as petAssets from '/js/petAssets.js';
  import * as petAvatar from '/js/petAvatar.js';
  window.__petAssets = petAssets;
  window.__petAvatar = petAvatar;
  window.__ready = true;
</script>
</body></html>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 打开一个独立页面（独立模块实例 = 空缓存），带 /api/bots 可编排桩。 */
async function openHarness(browser, { breakCacheVersionCheck = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)));

  /** @type {Map<string, {status?: number, abort?: boolean, bot?: any}>} */
  const bots = new Map();
  const hits = [];
  let negSource = null;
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
    pageErrors,
    setBot: (id, spec) => bots.set(id, spec),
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
    // Bot 写回宠物形象（updatedAt bump 到 2000）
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

/** 场景 B1：版本未变 ⇒ 命中缓存不重取；头像仍换成宠物。 */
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
    ok('A1 原头像节点被宠物节点替换', !r.st.fallbackConnected && r.st.petCount === 1, JSON.stringify(r.st));
    ok('A1 宠物精灵表带新版本 ?v=2000', /sheet\.png\?v=2000/.test(r.st.bg), r.st.bg);
    ok('A1 零页面异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── A2：列表先渲染（null）→ 写回形象 → 重渲染新头像自动换宠物 ────────────
  {
    const r = await scenarioA2(browser);
    ok('A2 改前：初始无形象保持原头像', r.before.fallbackConnected && r.before.petCount === 0, JSON.stringify(r.before));
    ok('A2 版本变化强制重取 GET（hits=2）', r.hits === 2, `hits=${r.hits}`);
    ok('A2 重渲染后的新头像换成宠物', !r.after.fallbackConnected && r.after.petCount === 1, JSON.stringify(r.after));
    ok('A2 宠物精灵表带新版本 ?v=2000', /sheet\.png\?v=2000/.test(r.after.bg), r.after.bg);
    ok('A2 零页面异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── B1：版本未变命中缓存不重取 ────────────────────────────────────────────
  {
    const r = await scenarioB1(browser);
    ok('B1 首次挂载取到宠物（1 次 GET）', r.hitsAfterFirst === 1 && r.st1.ownPet === 1, JSON.stringify({ hits: r.hitsAfterFirst, st1: r.st1 }));
    ok('B1 同版本第二次挂载不重复 GET（仍 1 次）', r.hitsAfterSecond === 1, `hits=${r.hitsAfterSecond}`);
    ok('B1 同版本直接 fetchBotPet 也命中缓存不重取', r.hitsAfterDirect === 1 && r.entryHasPet, `hits=${r.hitsAfterDirect} entryHasPet=${r.entryHasPet}`);
    ok('B1 两枚头像都换成宠物', r.st1.ownPet === 1 && r.st2.ownPet === 1, JSON.stringify({ st1: r.st1, st2: r.st2 }));
  }

  // ── C1/C2：404 与网络失败不落缓存、原头像不破 ─────────────────────────────
  {
    const r = await scenarioC(browser);
    ok('C1 404 保持原头像不动', r.after404.fallbackConnected && r.after404.petCount === 0, JSON.stringify(r.after404));
    ok('C1 404 不落缓存：恢复后同版本重试会重新 GET 并换宠物', r.hitsAfter404Recover === 2 && !r.after404Recover.fallbackConnected && r.after404Recover.ownPet === 1,
      JSON.stringify({ hits: r.hitsAfter404Recover, st: r.after404Recover }));
    ok('C2 网络失败保持原头像不动', r.afterNet.fallbackConnected && r.afterNet.petCount === 0, JSON.stringify(r.afterNet));
    ok('C2 网络失败不落缓存：恢复后重新 GET 并换宠物', r.hitsAfterNetRecover === 2 && !r.afterNetRecover.fallbackConnected && r.afterNetRecover.ownPet === 1,
      JSON.stringify({ hits: r.hitsAfterNetRecover, st: r.afterNetRecover }));
    ok('C2 零未捕获异常', r.errors.length === 0, JSON.stringify(r.errors));
  }

  // ── N1：负控（改坏必红）—— 还原缓存层版本比对后 A1/A2 必须翻红 ─────────────
  {
    const negA1 = await scenarioA1(browser, { breakCacheVersionCheck: true });
    ok('N1 负控 A1 版本变化不再重取（hits=1）', negA1.hits === 1, `hits=${negA1.hits}`);
    ok('N1 负控 A1 原头像未被替换（保持 fallback）', negA1.st.fallbackConnected && negA1.st.petCount === 0, JSON.stringify(negA1.st));
    const negA2 = await scenarioA2(browser, { breakCacheVersionCheck: true });
    ok('N1 负控 A2 版本变化不再重取（hits=1）', negA2.hits === 1, `hits=${negA2.hits}`);
    ok('N1 负控 A2 重渲染新头像仍是 fallback（未换宠物）', negA2.after.fallbackConnected && negA2.after.petCount === 0, JSON.stringify(negA2.after));
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\npet-avatar-cache: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\npet-avatar-cache: ${checks} PASS`);
