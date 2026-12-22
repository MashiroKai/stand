// imagegen-placeholder.spec.mjs — GenerateImage 占位图片框（D1 涟漪点阵，#5217）
// Playwright 回归网：
//   · 桌面 / 手机 × 亮 / 暗：调用 GenerateImage 即出现占位图片框 + 点阵动画在跑；
//     完成后占位移除、真实图片沿用既有 Pop 取票链直出；失败态无「重试」键；
//   · 每次生图随机波源（四边 ≥10% 边距 / 避开中心 12% 半径圆），同一次生图内
//     （重渲染、主题切换）种子与坐标稳定；
//   · prefers-reduced-motion: reduce 下静态定格；
//   · 离屏时 rAF 暂停，回屏续跑。
//
// 驱动真实模块（tests/fixtures/imagegen-blocking/harness.html live-import
// chat.js / imagegenPlaceholder.js）；静态服务器由 spec 自起自停（随机关口）。
//
// Run: node node_modules/playwright/cli.js test tests/imagegen-placeholder.spec.mjs --workers=1

import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/imagegen-blocking/harness.html';
const SHOT_DIR = process.env.NB_IGPH_SHOT_DIR ||
  path.join(REPO_ROOT, '.nebflow', 'evidence', '20261217_imagegen-placeholder');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng(w, h, at) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = at(x, y);
      const o = y * stride + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
/** 220×220 暖色渐变（截图里与深色占位框明显可辨的“真图”）。 */
const PNG = makePng(220, 220, (x, y) => [
  Math.round(230 - y * 0.55),
  Math.round(120 + x * 0.35),
  Math.round(70 + (x + y) * 0.25),
]);
const IMG_PATH = '/tmp/imagegen/img-placeholder-done.png';

const POP_PAYLOAD = '___POP_JSON___' + JSON.stringify({
  fileRefs: { inlined: 0, referenced: 1, failed: 0, omitted: 0 },
  warnings: [],
  notes: [],
  items: [{ kind: 'image', name: 'img-placeholder-done.png', path: IMG_PATH, size: PNG.length, ext: 'png' }],
});
const TOOL_LABEL = 'GenerateImage("a red apple on a wooden table")';
const TOOL_SUMMARY = 'image shown in chat';
const TOOL_INPUT = JSON.stringify({ prompt: 'a red apple on a wooden table' });

let port;
const servers = [];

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
function startStaticServer(p, dir) {
  return spawn('python3', ['-m', 'http.server', String(p), '--bind', '127.0.0.1', '--directory', dir], {
    stdio: 'ignore',
  });
}
async function waitUntilUp(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`static server never came up at ${url}`);
}

test.beforeAll(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  port = await freePort();
  expect(port).not.toBe(8080);
  servers.push(startStaticServer(port, REPO_ROOT));
  await waitUntilUp(`http://127.0.0.1:${port}${HARNESS_PATH}`);
});
test.afterAll(async () => {
  for (const s of servers) s.kill('SIGTERM');
  servers.length = 0;
});

async function newPage(browser, { theme = 'dark', viewport = { width: 1100, height: 900 }, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({
    locale: 'zh-CN', colorScheme: theme, viewport, reducedMotion,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const counts = { mint: 0, file: 0 };
  await page.route('**/api/nf-ticket', (route) => {
    counts.mint += 1;
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ tickets: { [IMG_PATH]: { t: 'tk-spec-igph', exp: Date.now() + 3600000, size: PNG.length } } }),
    });
  });
  await page.route('**/api/nf-file?**', (route) => {
    counts.file += 1;
    route.fulfill({ contentType: 'image/png', body: PNG });
  });
  await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  await page.evaluate((t) => window.__igTheme(t), theme);
  return { context, page, pageErrors, counts };
}

function assertWaveConstraints(p) {
  expect(p.waveX).toBeGreaterThanOrEqual(0.10);
  expect(p.waveX).toBeLessThanOrEqual(0.90);
  expect(p.waveY).toBeGreaterThanOrEqual(0.10);
  expect(p.waveY).toBeLessThanOrEqual(0.90);
  expect(Math.hypot(p.waveX - 0.5, p.waveY - 0.5)).toBeGreaterThanOrEqual(0.12);
  expect(Number.isInteger(Number(p.seed))).toBe(true);
}

const COMBOS = [
  { name: 'desktop-light', theme: 'light', viewport: { width: 1100, height: 900 } },
  { name: 'desktop-dark', theme: 'dark', viewport: { width: 1100, height: 900 } },
  { name: 'mobile-light', theme: 'light', viewport: { width: 390, height: 844 } },
  { name: 'mobile-dark', theme: 'dark', viewport: { width: 390, height: 844 } },
];

for (const combo of COMBOS) {
  test(`${combo.name}: 占位图片框即现 + 点阵动画 + 完成后换真图 + 失败无重试键`, async ({ browser }) => {
    const { context, page, pageErrors, counts } = await newPage(browser, combo);
    await page.evaluate(() => window.__igUser('帮我生成一张红苹果的图，放在木桌上，正方形。'));
    await page.evaluate(l => window.__igCallStart(l), TOOL_LABEL);

    // ① 调用即出现占位图片框（不再是单行 spinner 的唯一可见面）
    const p1 = await page.evaluate(() => window.__igProbePlaceholder());
    expect(p1).not.toBeNull();
    expect(p1.dots).toBeGreaterThan(50);
    expect(p1.motion).toBe('running');
    assertWaveConstraints(p1);
    expect(p1.rect.width).toBeGreaterThan(150);
    expect(p1.rect.width).toBeLessThanOrEqual(221);
    expect(p1.rect.height).toBeGreaterThan(150);
    expect(p1.rect.height).toBeLessThanOrEqual(221);
    expect(p1.inViewport).toBe(true);
    // #5827 亮色令：占位卡面亮档白底（--surface 令牌）+ 细描边分界；
    // 暗档维持媒体留黑底原值（--ds-media-letterbox 暗档 #101318）与原无描边。
    const face = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.nf-igph'));
      return { bg: cs.backgroundColor, border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}` };
    });
    if (combo.theme === 'light') {
      expect(face.bg).toBe('rgb(255, 255, 255)');
      expect(face.border).toBe('1px solid rgb(221, 221, 221)');
    } else {
      expect(face.bg).toBe('rgb(16, 19, 24)');
      expect(face.border).toBe('1px solid rgba(0, 0, 0, 0)');
    }
    // 点阵在呼吸：采样点在 220ms 后至少有一个样式变化
    await page.waitForTimeout(240);
    const p1b = await page.evaluate(() => window.__igProbePlaceholder());
    expect(p1b).not.toBeNull();
    expect(JSON.stringify(p1b.sample)).not.toBe(JSON.stringify(p1.sample));
    // 主题切换 / 重渲染：同一次生图种子与元素不变
    await page.evaluate((t) => window.__igTheme(t === 'light' ? 'dark' : 'light'), combo.theme);
    await page.evaluate((t) => window.__igTheme(t), combo.theme);
    const p1c = await page.evaluate(() => window.__igProbePlaceholder());
    expect(p1c.seed).toBe(p1.seed);
    expect(p1c.waveX).toBe(p1.waveX);
    expect(p1c.waveY).toBe(p1.waveY);
    expect(p1c.uid).toBe(p1.uid);

    await page.screenshot({ path: path.join(SHOT_DIR, `ph-${combo.name}-loading.png`) });
    const censusLoading = await page.evaluate(() => window.__igCensus());
    expect(censusLoading.placeholderRows).toBe(1);
    expect(censusLoading.imgs).toBe(0);
    expect(counts.file).toBe(0);

    // ② 完成：占位移除 → 既有 Pop 交付行直出真实图片（取票链唯一一次）
    await page.evaluate(([l, s, c, i]) => window.__igDone(l, s, c, i), [TOOL_LABEL, TOOL_SUMMARY, POP_PAYLOAD, TOOL_INPUT]);
    await page.waitForFunction(() => window.__igCensus().popImgsLoaded >= 1, null, { timeout: 10000 });
    const cDone = await page.evaluate(() => window.__igCensus());
    expect(cDone.placeholderRows).toBe(0);
    expect(cDone.pendingCards).toBe(0);
    expect(cDone.artifactRows).toBe(1);
    expect(cDone.imgs).toBe(1);
    expect(cDone.popImgs).toBe(1);
    expect(cDone.popImgsLoaded).toBe(1);
    expect(cDone.legacyImagegen).toBe(0);
    expect(counts.mint).toBe(1);
    expect(counts.file).toBe(1);
    await page.screenshot({ path: path.join(SHOT_DIR, `ph-${combo.name}-done.png`) });

    // ③ 失败态：占位移除 + 既有失败态说明，无「重试」键（裸行模式让错误卡
    //    说明在截图里完整可见——与 bgAgentPopup 的既有错误卡同一形态）
    await page.evaluate(() => { window.__igSetBare(true); window.__igReset(); });
    await page.evaluate(() => window.__igUser('再生成一张图'));
    await page.evaluate(l => window.__igCallStart(l), TOOL_LABEL);
    expect(await page.evaluate(() => window.__igProbePlaceholder())).not.toBeNull();
    await page.evaluate(([l, s, i]) => window.__igError(l, s, 'GenerateImage failed: provider timeout (IMAGEGEN_JOB)', i),
      [TOOL_LABEL, 'GenerateImage failed', TOOL_INPUT]);
    const cErr = await page.evaluate(() => window.__igCensus());
    expect(cErr.placeholderRows).toBe(0);
    expect(cErr.pendingCards).toBe(0);
    expect(cErr.imgs).toBe(0);
    expect(cErr.artifactRows).toBe(0);
    expect(cErr.legacyImagegen).toBe(0);
    const retry = await page.evaluate(() => {
      const chat = document.getElementById('chat');
      const buttons = Array.from(chat.querySelectorAll('button'));
      return {
        retryButtons: buttons.filter(b => /重试|retry/i.test(b.textContent || '') || b.dataset.action === 'retry').length,
        errText: chat.textContent || '',
        errIcon: !!chat.querySelector('.tool-card .icon.err'),
      };
    });
    expect(retry.retryButtons).toBe(0);
    expect(retry.errText).toContain('GenerateImage failed');
    expect(retry.errIcon).toBe(true);
    await page.screenshot({ path: path.join(SHOT_DIR, `ph-${combo.name}-error.png`) });

    expect(pageErrors).toEqual([]);
    await context.close();
  });
}

test('reduced-motion: 点阵静态定格，不跑 rAF', async ({ browser }) => {
  const { context, page, pageErrors } = await newPage(browser, {
    theme: 'dark', viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce',
  });
  await page.evaluate(() => window.__igUser('给我画一张红苹果'));
  await page.evaluate(l => window.__igCallStart(l), TOOL_LABEL);
  const a = await page.evaluate(() => window.__igProbePlaceholder());
  expect(a).not.toBeNull();
  expect(a.motion).toBe('static');
  expect(a.dots).toBeGreaterThan(50);
  await page.waitForTimeout(420);
  const b = await page.evaluate(() => window.__igProbePlaceholder());
  expect(JSON.stringify(b.sample)).toBe(JSON.stringify(a.sample));
  expect(b.motion).toBe('static');
  expect(pageErrors).toEqual([]);
  await page.screenshot({ path: path.join(SHOT_DIR, 'ph-desktop-dark-reduced-motion.png') });
  await context.close();
});

test('随机波源：连续 6 次生图坐标互不相同且满足约束；同次重渲染/切主题稳定', async ({ browser }) => {
  const { context, page, pageErrors } = await newPage(browser, { theme: 'dark' });
  const readings = [];
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => window.__igReset());
    const label = `GenerateImage("picture number ${i + 1}")`;
    await page.evaluate(l => window.__igCallStart(l), label);
    const a = await page.evaluate(() => window.__igProbePlaceholder());
    expect(a).not.toBeNull();
    assertWaveConstraints(a);
    // 同一次生图：toolCallDetected → toolStart 重渲染 + 主题切换，种子/坐标/元素不变
    await page.evaluate(l => window.__igCallStart(l), label);
    await page.evaluate(() => window.__igTheme('light'));
    const b = await page.evaluate(() => window.__igProbePlaceholder());
    await page.evaluate(() => window.__igTheme('dark'));
    expect(b.seed).toBe(a.seed);
    expect(b.waveX).toBe(a.waveX);
    expect(b.waveY).toBe(a.waveY);
    expect(b.uid).toBe(a.uid);
    assertWaveConstraints(b);
    readings.push({ call: i + 1, seed: Number(a.seed), x: a.waveX, y: a.waveY });
  }
  const uniqueSeeds = new Set(readings.map(r => r.seed));
  const uniquePts = new Set(readings.map(r => `${r.x},${r.y}`));
  expect(uniqueSeeds.size).toBe(6);
  expect(uniquePts.size).toBe(6);
  console.log('IGPH_SEED_READINGS ' + JSON.stringify(readings));
  expect(pageErrors).toEqual([]);
  await context.close();
});

test('离屏暂停 / 回屏续跑（IntersectionObserver + rAF）', async ({ browser }) => {
  const { context, page, pageErrors } = await newPage(browser, { theme: 'dark' });
  await page.evaluate(() => window.__igUser('给我画一张图'));
  await page.evaluate(l => window.__igCallStart(l), TOOL_LABEL);
  const a = await page.evaluate(() => window.__igProbePlaceholder());
  expect(a.motion).toBe('running');
  await page.evaluate(() => { document.getElementById('chat').style.transform = 'translateX(-5000px)'; });
  await page.waitForFunction(() => window.__igProbePlaceholder()?.motion === 'paused', null, { timeout: 3000 });
  const paused1 = await page.evaluate(() => window.__igProbePlaceholder().sample);
  await page.waitForTimeout(260);
  const paused2 = await page.evaluate(() => window.__igProbePlaceholder().sample);
  expect(JSON.stringify(paused2)).toBe(JSON.stringify(paused1));
  await page.evaluate(() => { document.getElementById('chat').style.transform = ''; });
  await page.waitForFunction(() => window.__igProbePlaceholder()?.motion === 'running', null, { timeout: 3000 });
  expect(pageErrors).toEqual([]);
  await context.close();
});
