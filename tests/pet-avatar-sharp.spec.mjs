#!/usr/bin/env node
// pet-avatar-sharp.spec.mjs — Bot 小尺寸头像清晰度闸（2026-12-23 作者报障）。
//
// 作者报障现场：约 32-40px 的 Bot 头像「Mashiro」在列表/会话行明显发糊，像大图被
// 缩小后没有锐利感。根因（实测取证见交付报告）：
//   1. 帧源 128px（素材 2 倍出图），CSS 端把整表缩到 size×cols —— 槽位 40px 时是
//      3.2× 降采样，而 `.bot-avatar-pet` 系的 `image-rendering: pixelated` 让浏览器
//      按最近邻采样：每输出像素只取 ~1/3.2² 的源像素，发丝/五官/描边整块丢失；
//   2. 修法 = botAvatar.js 挂载前把整表按设备像素一次性高质量预缩（bakePetSheet，
//      canvas imageSmoothingQuality='high'），帧层/影层贴烘焙 dataURL，采样口径改
//      平滑（inline auto，CSS 三处 pixelated 退役）。
//
// 判据（真 Chromium + 真实 ES 模块，/api/bots 打桩；零端口、零生产数据）：
//   S1 小尺寸挂载：帧层/影层背景 = 烘焙 dataURL（非原始 sheet URL）；源表 URL（?v=）
//      在容器 data-pet-sheet；层采样 inline auto；backgroundSize 几何不变；
//   S2 烘焙复用：同 (表,尺寸,DPR) 第二次挂载 dataURL 逐字节一致；
//   S3 尺寸入键：36px 与 48px 烘焙产物不同（各帧宽不同）；
//   S5 DPR 入键：deviceScaleFactor=2 下同尺寸烘焙帧宽翻倍（产物 ≠ DPR1）；
//   S4 静态腿：mode:'static'（static.png 404 → 精灵表 idle 首帧）同样贴烘焙表 +
//      data-pet-sheet；
//   N1 负控（改坏必红）：把动画腿「烘焙失败回退」还原成恒用原始 URL 后，S1 必翻红。
//
// Run: node tests/pet-avatar-sharp.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.PET_WEB_ROOT || join(ROOT, 'src', 'main', 'resources', 'web');

const isCI = () => Boolean(process.env.CI || process.env.GITLAB_CI || process.env.GITHUB_ACTIONS);
const skip = (msg) => {
  if (isCI()) { console.error(`pet-avatar-sharp: FAIL (CI): ${msg}`); process.exit(1); }
  console.error(`pet-avatar-sharp: SKIP: ${msg} (exit 2 = environment, not red)`);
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

const BOT = { id: 'b-sharp', name: 'Mashiro', updatedAt: 1000, pet: PET };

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
    const layers = pets.flatMap((e) => [...e.querySelectorAll('.bot-avatar-pet-shadow, .bot-avatar-pet-frame')]);
    const frame = slot.querySelector('.bot-avatar-pet-frame');
    const staticEl = slot.querySelector('.bot-avatar-pet-static');
    return {
      petCount: pets.length,
      petStatic: pets.filter((e) => e.classList.contains('bot-avatar-pet-static')).length,
      petSheet: pets.map((e) => e.getAttribute('data-pet-sheet') || '').join('|'),
      layerBg: layers.map((n) => n.getAttribute('style') || '').join('|'),
      frameBg: frame ? (frame.getAttribute('style') || '') : '',
      frameBgSize: frame ? (frame.style.backgroundSize || '') : '',
      frameBgImage: frame ? (frame.style.backgroundImage || '') : '',
      frameRendering: frame ? (frame.style.imageRendering || '') : '',
      shadowRendering: (layers[0] && layers[0].style.imageRendering) || '',
      // 静态腿 = 单层 span（无帧层子元素），背景在自己身上。
      staticBgImage: (staticEl && staticEl.style.backgroundImage) || '',
      staticRendering: (staticEl && staticEl.style.imageRendering) || '',
      frameBgImageDataUrl: frame && frame.style.backgroundImage && frame.style.backgroundImage.startsWith('url("data:image/png')
        ? frame.style.backgroundImage : '',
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

/** 打开一个独立页面（独立模块实例 = 空缓存）。`breakBake` = 负控：动画腿退回原始 URL。 */
async function openHarness(browser, { breakBake = false, deviceScaleFactor = 1 } = {}) {
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
    reducedMotion: 'reduce',
    deviceScaleFactor,
  });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)));
  const sheetHits = [];

  let negSource = null;
  if (breakBake) {
    const src = await readFile(join(WEB, 'js', 'botAvatar.js'), 'utf8');
    // 负控：动画腿「烘焙表 || 原始 URL」还原成恒用原始 URL（退回修前形状）。
    // 🔴 只换表达式、不插行注释 —— `//` 会吞掉行尾把模块炸成语法错误（页面永不 ready）。
    const broken = src.replace('entry.pet, baked || url,', 'entry.pet, url,');
    if (broken === src) throw new Error('负控注入失败：未找到 baked||url 行（spec 需随修复点同步）');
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
      if (name === 'botAvatar.js' && negSource) {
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
        await route.fulfill({ status: 404, body: 'not found' });
        return;
      }
      if (rest.endsWith('/avatar')) {
        await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, bot: BOT }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: 'not found' });
  });

  await page.goto('http://pet-sharp.test/');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 10000 });

  return { page, sheetHits, pageErrors, close: () => page.close() };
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

let mod;
try { ({ mod } = loadPlaywright()); } catch (e) { skip(String(e.message).split('\n')[0]); }
let browser;
try { ({ browser } = await launchBrowser(mod)); } catch (e) { skip(String(e.message).split('\n')[0]); }

try {
  // ── S1：小尺寸挂载 —— 帧层/影层贴烘焙 dataURL，源表 URL 在 data-pet-sheet ──
  let s1 = null;
  {
    const h = await openHarness(browser);
    try {
      await h.page.evaluate(() => window.__mk('s1'));
      await h.page.evaluate(() => window.__mount('s1', { id: 'b-sharp', updatedAt: 1000 }, { size: 36 }));
      await until(h.page, () => window.__state('s1').petCount >= 1);
      await sleep(120);
      s1 = await h.page.evaluate(() => window.__state('s1'));
      ok('S1 帧层背景 = 烘焙 dataURL（非原始 sheet URL）',
        s1.frameBgImage.startsWith('url("data:image/png'), s1.frameBgImage.slice(0, 48));
      ok('S1 影层背景 = 烘焙 dataURL（影与帧同源同批）',
        s1.layerBg.split('|').filter((s) => s.includes('data:image/png')).length >= 2, s1.layerBg.slice(0, 96));
      ok('S1 源表 URL（?v=1000 版本语义）在 data-pet-sheet',
        /\/pet\/sheet\.png\?v=1000/.test(s1.petSheet), s1.petSheet);
      ok('S1 帧层采样 inline auto（pixelated 退役）',
        s1.frameRendering === 'auto' && s1.shadowRendering === 'auto', `${s1.frameRendering}/${s1.shadowRendering}`);
      ok('S1 backgroundSize 几何不变（36×4 × 36×2）',
        s1.frameBgSize === '144px 72px', s1.frameBgSize);
      ok('S1 sheet 零二次请求（探测与烘焙同一份加载）', h.sheetHits.length === 1, `hits=${h.sheetHits.length}`);
      ok('S1 零页面异常', h.pageErrors.length === 0, JSON.stringify(h.pageErrors));
    } finally {
      await h.close();
    }
  }

  // ── S2+S3：烘焙复用与尺寸入键 ────────────────────────────────────────────
  {
    const h = await openHarness(browser);
    try {
      await h.page.evaluate(() => { window.__mk('a'); window.__mk('b'); window.__mk('c'); });
      await h.page.evaluate(() => window.__mount('a', { id: 'b-sharp', updatedAt: 1000 }, { size: 36 }));
      await until(h.page, () => window.__state('a').petCount >= 1);
      await h.page.evaluate(() => window.__mount('b', { id: 'b-sharp', updatedAt: 1000 }, { size: 36 }));
      await until(h.page, () => window.__state('b').petCount >= 1);
      await h.page.evaluate(() => window.__mount('c', { id: 'b-sharp', updatedAt: 1000 }, { size: 48 }));
      await until(h.page, () => window.__state('c').petCount >= 1);
      await sleep(120);
      const a = await h.page.evaluate(() => window.__state('a').frameBgImageDataUrl);
      const b = await h.page.evaluate(() => window.__state('b').frameBgImageDataUrl);
      const c = await h.page.evaluate(() => window.__state('c').frameBgImageDataUrl);
      ok('S2 同 (表,尺寸) 二次挂载烘焙逐字节复用', !!a && a === b, `lenA=${(a || '').length} lenB=${(b || '').length}`);
      ok('S3 不同尺寸烘焙产物不同（帧宽入键）', !!a && !!c && a !== c, `lenA=${(a || '').length} lenC=${(c || '').length}`);
      ok('S3 48px 槽 backgroundSize 几何随档（48×4 × 48×2）',
        (await h.page.evaluate(() => window.__state('c').frameBgSize)) === '192px 96px');
    } finally {
      await h.close();
    }
  }

  // ── S5：DPR 入键（deviceScaleFactor=2 ⇒ 帧宽翻倍 ⇒ 产物不同）────────────
  {
    const h1 = await openHarness(browser);
    const h2 = await openHarness(browser, { deviceScaleFactor: 2 });
    try {
      for (const h of [h1, h2]) {
        await h.page.evaluate(() => window.__mk('dpr'));
        await h.page.evaluate(() => window.__mount('dpr', { id: 'b-sharp', updatedAt: 1000 }, { size: 36 }));
        await until(h.page, () => window.__state('dpr').petCount >= 1);
      }
      await sleep(120);
      const d1 = await h1.page.evaluate(() => window.__state('dpr').frameBgImageDataUrl);
      const d2 = await h2.page.evaluate(() => window.__state('dpr').frameBgImageDataUrl);
      ok('S5 DPR=2 烘焙产物 ≠ DPR=1（设备像素帧宽入键）', !!d1 && !!d2 && d1 !== d2,
        `len1=${(d1 || '').length} len2=${(d2 || '').length}`);
    } finally {
      await h1.close();
      await h2.close();
    }
  }

  // ── S4：静态腿同样贴烘焙表 ────────────────────────────────────────────────
  {
    const h = await openHarness(browser);
    try {
      await h.page.evaluate(() => window.__mk('s4'));
      await h.page.evaluate(() => window.__mount('s4', { id: 'b-sharp', updatedAt: 1000 }, { size: 36, mode: 'static' }));
      await until(h.page, () => window.__state('s4').petStatic >= 1);
      await sleep(120);
      const st = await h.page.evaluate(() => window.__state('s4'));
      ok('S4 静态腿节点 = .bot-avatar-pet-static', st.petStatic === 1, JSON.stringify({ petStatic: st.petStatic }));
      ok('S4 静态腿背景 = 烘焙 dataURL',
        st.staticBgImage.startsWith('url("data:image/png'), st.staticBgImage.slice(0, 48));
      ok('S4 静态腿采样 inline auto',
        st.staticRendering === 'auto', st.staticRendering);
      ok('S4 静态腿源表 URL 在 data-pet-sheet',
        /\/pet\/sheet\.png\?v=1000/.test(st.petSheet), st.petSheet);
    } finally {
      await h.close();
    }
  }

  // ── N1：负控（改坏必红）—— 动画腿退回原始 URL 后 S1 断言必须翻红 ─────────
  {
    const h = await openHarness(browser, { breakBake: true });
    try {
      await h.page.evaluate(() => window.__mk('n1'));
      await h.page.evaluate(() => window.__mount('n1', { id: 'b-sharp', updatedAt: 1000 }, { size: 36 }));
      await until(h.page, () => window.__state('n1').petCount >= 1);
      await sleep(120);
      const st = await h.page.evaluate(() => window.__state('n1'));
      ok('N1 负控：退回原始 URL 后帧层背景不再是烘焙 dataURL（改坏必红）',
        !st.frameBgImage.startsWith('data:image/png') && /sheet\.png\?v=1000/.test(st.frameBgImage),
        st.frameBgImage.slice(0, 64));
      ok('N1 负控：data-pet-sheet 语义不受负控影响',
        /\/pet\/sheet\.png\?v=1000/.test(st.petSheet), st.petSheet);
    } finally {
      await h.close();
    }
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\npet-avatar-sharp: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\npet-avatar-sharp: ${checks} PASS`);
