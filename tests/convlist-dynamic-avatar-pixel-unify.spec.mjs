#!/usr/bin/env node
// convlist-dynamic-avatar-pixel-unify.spec.mjs — 会话列表动态头像 + 像素头像尺寸统一闸
// （2026-12-23 作者报障：IMG_2887「这个消息列表里怎么没有显示动态头像？而且之前的像素
//   头像怎么还一个大一个小？」）。
//
// 根因（改前取证，见 .stand/tmp/fix-convlist-avatar-20261223/evidence/）：
//   ① 动态头像不显示（手机端必现、桌面直连正常）：动态/静态形象两条资源腿的 URL
//      （`/api/bots/<id>/pet/sheet.png?v=` / `.../static.png?v=`）是全站**唯一**不带设备
//      路由的头像类请求 —— petAssets.js 用 `new Image()` 探测/加载（petAssets.js
//      loadPetSheetImage），**绕过** window.fetch 设备拦截器（deviceScope.js
//      installDeviceFetchInterceptor 只拦 fetch）；而上传图腿（botAvatar.js
//      uploadedAvatarUrl → appendDeviceRouteQuery）与好友头像都带 `?device=`。设备作用域
//      面（手机经 relay）上表/静态形象请求失配 ⇒ upgrade 静默保持首帧回落节点
//      （上传图/像素标识）⇒ 列表永远看不到动态头像。修法 = petSheetUrl/petStaticUrl
//      单点补设备路由（桌面直连同源 no-op，零回归）。
//   ② 像素头像一大一小：两条渲染腿的内容占比各不相同 ——
//      · 上传像素 PNG（botMode 导出器自带 bake 边距）：object-fit:cover 全图填充，
//        实测默认鸭 PNG 内容 bbox = 112/256 ≈ 43.75% 圆径；
//      · 身份标识 SVG（botAvatarMark.renderBotAvatarSvg）：viewBox = gridSize+4 定边距，
//        7×7 预设内容 ≈ 7/11 ≈ 63.6% 圆径。
//      修法 = 两条腿统一「内容紧贴 + 相对边距」：SVG viewBox 改内容 bbox ± max 边/14
//      （内容 ≈ 87.5% 圆径）；上传 PNG 解码后 canvas 量 alpha bbox，有真实透明边距
//      （像素导出）就裁到 bbox ± 同一相对边距换 dataURL（不透明照片 = 原样 cover 零改）。
//
// 判据（真 Chromium + 真实 ES 模块，/api/bots 打桩；零端口、零生产数据）：
//   R1 设备路由：?device=dev-x 作用域下，精灵表与 static.png 请求 URL 必须带 `device=dev-x`
//      （改前红：两 URL 均裸奔）；
//   R2 动态头像在 40px 列表行槽位真实动起来：.bot-avatar-pet-frame 出现且
//      backgroundPosition 随时间推进（帧动画在跑）；
//   P1 上传像素 PNG（自带 bake 边距）挂载后内容占比 ≈ 7/8（改前 ≈ 0.4375 红）；
//   P2 身份标识 SVG 内容占比 ≈ 7/8（改前 7/11 ≈ 0.636 红）；
//   P3 同一面两个像素类头像内容占比一致（±0.06）=「一大一小」验收的机械判据；
//   P4 不透明照片头像零改动（不裁剪、src 不换、内容占比恒 1.0）；
//   N1 负控：把 SVG viewBox 还原成定边距旧式后 P2 必须翻红。
//
// Run: node tests/convlist-dynamic-avatar-pixel-unify.spec.mjs
// 退出码：0 = 绿；1 = 红；2 = 环境 SKIP（无 playwright / 无浏览器）。
import { join, dirname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, launchBrowser } from '../scripts/lib/visual-harness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = process.env.PET_WEB_ROOT || join(ROOT, 'src', 'main', 'resources', 'web');

const isCI = () => Boolean(process.env.CI || process.env.GITLAB_CI || process.env.GITHUB_ACTIONS);
const skip = (msg) => {
  if (isCI()) { console.error(`convlist-avatar-unify: FAIL (CI): ${msg}`); process.exit(1); }
  console.error(`convlist-avatar-unify: SKIP: ${msg} (exit 2 = environment, not red)`);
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

/** 7×7 预设款像素 pattern（B01 小鸡族；内容 bbox 满 7×7），palette digit '1' 墨 '2' 体色。 */
const DUCK_PATTERN = {
  color: '#111827',
  palette: ['#111827', '#FACC15', '#F97316'],
  pattern: [
    '0002000',
    '0022200',
    '0222220',
    '2212122',
    '2223222',
    '0222220',
    '0300030',
  ],
};

const HARNESS_HTML = `<!doctype html>
<html><body>
<div id="host"></div>
<script>
  // 页内合成两张头像位图（零节点依赖、零网络）：
  //   __DUCK  = 256×256 RGBA、内容 112×112 居中（bbox 72..183），四周透明 —— 模拟
  //             botMode 像素导出 PNG 的「自带 bake 边距」形态（内容占比 112/256 ≈ 0.4375）。
  //   __PHOTO = 256×256 全不透明渐变 —— 模拟照片头像（必须零改动）。
  window.__makeAvatars = () => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d');
    g.clearRect(0, 0, 256, 256);
    g.fillStyle = '#FACC15';
    g.fillRect(72, 72, 112, 112);
    g.fillStyle = '#111827';
    g.fillRect(104, 104, 16, 16); g.fillRect(136, 104, 16, 16);
    window.__DUCK = c.toDataURL('image/png');
    const p = document.createElement('canvas'); p.width = 256; p.height = 256;
    const pg = p.getContext('2d');
    const grad = pg.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0, '#204a87'); grad.addColorStop(1, '#e8b04b');
    pg.fillStyle = grad; pg.fillRect(0, 0, 256, 256);
    window.__PHOTO = p.toDataURL('image/png');
    return true;
  };
  window.__nodes = {};
  window.__mk = (key) => {
    const slot = document.createElement('div');
    slot.className = 'fm-avatar fm-avatar-40 bot-avatar-wrap';
    slot.style.cssText = 'width:40px;height:40px;position:relative;border-radius:50%;overflow:hidden;';
    slot.dataset.slot = key;
    document.getElementById('host').appendChild(slot);
    window.__nodes[key] = slot;
    return slot;
  };
  window.__mount = (key, bot, opts) => {
    const slot = window.__mk(key);
    const node = window.__botAvatar.resolveBotAvatar(bot, Object.assign({ size: 40, surface: 'session-list-row' }, opts || {}));
    slot.appendChild(node);
    return node ? node.tagName : '';
  };
  // 读数：槽内最终节点的形态 + 内容占比（对 img 用 alpha bbox / 位图边；对 svg 用 rects bbox / viewBox）。
  window.__probe = (key) => {
    const slot = window.__nodes[key];
    if (!slot) return null;
    const petEl = slot.querySelector('.bot-avatar-pet');
    const frameEl = slot.querySelector('.bot-avatar-pet-frame');
    const img = slot.querySelector('img');
    const svg = slot.querySelector('svg.bot-avatar-svg');
    const out = {
      pet: !!petEl,
      framePos: frameEl ? frameEl.style.backgroundPosition : '',
      frameBg: frameEl ? (frameEl.style.backgroundImage || '') : '',
      imgSrc: img ? (img.getAttribute('src') || '') : '',
      svgViewBox: svg ? svg.getAttribute('viewBox') : '',
      staticImg: !!(img && img.classList.contains('bot-avatar-static-img')),
    };
    if (img && img.complete && img.naturalWidth > 0) {
      const n = Math.min(img.naturalWidth, 256);
      const c = document.createElement('canvas'); c.width = n; c.height = n;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, n, n);
      let d;
      try { d = g.getImageData(0, 0, n, n).data; } catch (e) { out.measureError = String(e); return out; }
      let x0 = n, y0 = n, x1 = -1, y1 = -1, anyTransparent = false;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const a = d[(y * n + x) * 4 + 3];
        if (a < 8) anyTransparent = true;
        if (a >= 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      out.contentFraction = (x1 < 0) ? 0 : Math.max(x1 - x0 + 1, y1 - y0 + 1) / n;
      out.hasAlpha = anyTransparent;
      out.natural = img.naturalWidth;
    }
    if (svg) {
      const vb = (svg.getAttribute('viewBox') || '').split(/\\s+/).map(Number);
      const rects = [...svg.querySelectorAll('rect')].map((r) => ({
        x: Number(r.getAttribute('x')), y: Number(r.getAttribute('y')),
      }));
      if (vb.length === 4 && rects.length) {
        const xs = rects.map((r) => r.x), ys = rects.map((r) => r.y);
        const bx0 = Math.min(...xs), bx1 = Math.max(...xs) + 1;
        const by0 = Math.min(...ys), by1 = Math.max(...ys) + 1;
        const span = Math.max(vb[2], vb[3]);
        out.svgContentFraction = Math.max(bx1 - bx0, by1 - by0) / span;
        out.svgBbox = [bx0, by0, bx1 - bx0, by1 - by0].join(',');
      }
    }
    return out;
  };
</script>
<script type="module">
  import * as botAvatar from '/js/botAvatar.js';
  import * as petAssets from '/js/petAssets.js';
  window.__botAvatar = botAvatar;
  window.__petAssets = petAssets;
  window.__makeAvatars();
  window.__ready = true;
</script>
</body></html>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 打开独立页面（独立模块实例 = 空缓存）。
 * @param {import('playwright').Browser} browser
 * @param {{ device?: string, negSvg?: boolean }} [opts]
 *   device  = 页面 URL ?device= 作用域（R1 判据）；缺省无作用域。
 *   negSvg  = 负控：把 botAvatarMark.js 的内容 bbox viewBox 还原成旧定边距式。
 */
async function openHarness(browser, opts = {}) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)));

  let negSource = null;
  if (opts.negSvg) {
    const src = await readFile(join(WEB, 'js', 'botAvatarMark.js'), 'utf8');
    // 负控注入：内容紧贴 viewBox 还原成旧定边距式（viewBox = n+4、rect +2）。
    const broken = src
      .replace(
        "  svg.setAttribute('viewBox', `${vbX} ${vbY} ${vbW} ${vbH}`);",
        "  svg.setAttribute('viewBox', `0 0 ${gridSize + 4} ${gridSize + 4}`); // NEGATIVE CONTROL: 定边距旧式",
      )
      .replace(
        '  const ox = maxC >= 0 ? 0 : 2; // 内容 bbox 式 rect 用原始网格坐标；旧式保持 +2。',
        '  const ox = 2; // NEGATIVE CONTROL: 旧式 rect +2',
      );
    if (broken === src) throw new Error('负控注入失败：botAvatarMark.js 未找到 viewBox/ox 改点（spec 需随修复点同步）');
    negSource = broken;
  }

  /** @type {string[]} 资源请求 URL（sheet/static/avatar 三类全收） */
  const resourceUrls = [];
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (p === '/' || p === '/convlist-avatar.test') {
      await route.fulfill({ status: 200, contentType: 'text/html', body: HARNESS_HTML });
      return;
    }
    if (p.startsWith('/js/')) {
      const name = p.slice('/js/'.length);
      if (name === 'botAvatarMark.js' && negSource) {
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
      if (rest.endsWith('/pet/sheet.png') || rest.endsWith('/pet/static.png')) {
        resourceUrls.push(req.url());
        await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        return;
      }
      const id = decodeURIComponent(rest.split('?')[0]);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, bot: (opts.bots && opts.bots[id]) || { id } }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: 'not found' });
  });

  const q = opts.device ? `?device=${encodeURIComponent(opts.device)}` : '';
  await page.goto(`http://convlist-avatar.test/${q}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 10000 });
  return { page, resourceUrls, pageErrors };
}

/** 轮询页面直到条件成立（或超时）。 */
async function until(page, fn, arg, timeoutMs = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await page.evaluate(fn, arg)) return true;
    await sleep(50);
  }
  return false;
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

const botStub = (extra) => Object.assign({ id: 'bx', updatedAt: 1000 }, extra);

let mod;
try { ({ mod } = loadPlaywright()); } catch (e) { skip(String(e.message).split('\n')[0]); }
let browser;
try { ({ browser } = await launchBrowser(mod)); } catch (e) { skip(String(e.message).split('\n')[0]); }

try {
  /* ── R1：设备作用域下表/静态形象 URL 必须带 device（改前红）────────────── */
  {
    const h = await openHarness(browser, { device: 'dev-x', bots: { b1: { id: 'b1', updatedAt: 1000, pet: PET } } });
    try {
      await h.page.evaluate(() => window.__mount('r1', { id: 'b1', updatedAt: 1000 }));
      await until(h.page, () => {
        const st = window.__probe('r1');
        return !!(st && st.pet);
      });
      await sleep(150);
      const sheetUrls = h.resourceUrls.filter((u) => u.includes('/pet/sheet.png'));
      ok('R1 动态精灵表请求已发出', sheetUrls.length >= 1, JSON.stringify(h.resourceUrls));
      ok('R1 精灵表 URL 带设备路由 device=dev-x', sheetUrls.every((u) => /[?&]device=dev-x/.test(u)), JSON.stringify(sheetUrls));
      ok('R1 零页面异常', h.pageErrors.length === 0, JSON.stringify(h.pageErrors));
    } finally { await h.page.close(); }
  }

  /* ── R2：40px 列表行槽位上动态头像真实播帧 ──────────────────────────────── */
  {
    const h = await openHarness(browser, { bots: { b1: { id: 'b1', updatedAt: 1000, pet: PET } } });
    try {
      await h.page.evaluate(() => window.__mount('r2', { id: 'b1', updatedAt: 1000 }));
      await until(h.page, () => {
        const st = window.__probe('r2');
        return !!(st && st.pet && st.framePos);
      });
      const a = await h.page.evaluate(() => window.__probe('r2'));
      await sleep(300);
      const b = await h.page.evaluate(() => window.__probe('r2'));
      ok('R2 槽位出现动态头像节点', a.pet, JSON.stringify(a));
      ok('R2 帧层在播（backgroundPosition 推进）', a.framePos !== b.framePos, `a=${a.framePos} b=${b.framePos}`);
      ok('R2 零页面异常', h.pageErrors.length === 0, JSON.stringify(h.pageErrors));
    } finally { await h.page.close(); }
  }

  /* ── P1/P3：上传像素 PNG 内容统一到 ≈7/8 ───────────────────────────────── */
  {
    const h = await openHarness(browser, {});
    try {
      await h.page.evaluate(() => window.__mount('p1', { id: 'b-duck', updatedAt: 1000, avatarUrl: window.__DUCK, name: 'duck' }));
      await until(h.page, () => {
        const st = window.__probe('p1');
        return !!(st && st.contentFraction !== undefined);
      });
      await sleep(200); // 归一化换源是异步的一跳
      const st = await h.page.evaluate(() => window.__probe('p1'));
      const frac = st.contentFraction;
      ok('P1 上传像素 PNG 内容占比 ≈ 7/8（改前 ≈ 0.4375）', Math.abs(frac - 7 / 8) < 0.06, `frac=${frac.toFixed(4)} src=${st.imgSrc.slice(0, 48)}`);
      ok('P1 位图确实带 alpha（像素导出判据成立）', st.hasAlpha, JSON.stringify({ hasAlpha: st.hasAlpha, natural: st.natural }));

      await h.page.evaluate(() => {
        // P2：纯 pattern Bot（无 avatarUrl、无 pet）→ 身份标识 SVG 腿。
        // resolveBotAvatar 同步返回节点（本 Bot 无 pet ⇒ 不升级，节点即最终形态）。
        const bot = { id: 'b-mark', updatedAt: 1000, name: 'mark', color: '#111827', palette: ['#111827', '#FACC15', '#F97316'], pattern: ['0002000', '0022200', '0222220', '2212122', '2223222', '0222220', '0300030'] };
        window.__mk('p2').appendChild(window.__botAvatar.resolveBotAvatar(bot, { size: 40, surface: 'session-list-row' }));
      });
      await sleep(150);
      const st2 = await h.page.evaluate(() => window.__probe('p2'));
      ok('P2 身份标识 SVG 内容占比 ≈ 7/8（改前 ≈ 0.636）', Math.abs((st2.svgContentFraction || 0) - 7 / 8) < 0.06, JSON.stringify(st2));
      const f1 = st.contentFraction, f2 = st2.svgContentFraction;
      ok('P3 两像素类同面内容占比一致（±0.06）=「一大一小」消除', f1 > 0 && f2 > 0 && Math.abs(f1 - f2) < 0.06, `png=${Number(f1).toFixed(4)} svg=${Number(f2).toFixed(4)}`);

      // P4：照片（全不透明）必须零改动。
      await h.page.evaluate(() => window.__mount('p4', { id: 'b-photo', updatedAt: 1000, avatarUrl: window.__PHOTO, name: 'photo' }));
      await sleep(300);
      const st4 = await h.page.evaluate(() => window.__probe('p4'));
      ok('P4 照片头像不裁剪（src 保持原 dataURL）', st4.imgSrc === (await h.page.evaluate(() => window.__PHOTO)), st4.imgSrc.slice(0, 48));
      ok('P4 照片内容占比恒 1.0', Math.abs((st4.contentFraction || 0) - 1) < 0.02, `frac=${st4.contentFraction}`);
      ok('P1-P4 零页面异常', h.pageErrors.length === 0, JSON.stringify(h.pageErrors));
    } finally { await h.page.close(); }
  }

  /* ── N1：负控（SVG viewBox 还原旧定边距 ⇒ P2 形态判据翻红）──────────────── */
  {
    const h = await openHarness(browser, { negSvg: true });
    try {
      await h.page.evaluate(() => {
        const bot = { id: 'b-mark', updatedAt: 1000, name: 'mark', color: '#111827', palette: ['#111827', '#FACC15', '#F97316'], pattern: ['0002000', '0022200', '0222220', '2212122', '2223222', '0222220', '0300030'] };
        window.__mk('n1').appendChild(window.__botAvatar.resolveBotAvatar(bot, { size: 40, surface: 'session-list-row' }));
      });
      await sleep(150);
      const st = await h.page.evaluate(() => window.__probe('n1'));
      ok('N1 负控：定边距旧式下 SVG 内容占比回落 ≈ 0.636（判据有牙）', Math.abs((st.svgContentFraction || 0) - 7 / 11) < 0.05, JSON.stringify(st));
    } finally { await h.page.close(); }
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\nconvlist-avatar-unify: ${failures.length} FAIL / ${checks - failures.length} PASS`);
  process.exit(1);
}
console.log(`\nconvlist-avatar-unify: ${checks} PASS`);
