// ask-preview-local-path.spec.mjs — AskUser 选项预览「本地路径 src/poster 走票腿」
// 真浏览器 + 路由拦截验收（#5235 · 2026-12-17）。
//
// 病根（2026-12-17 现场，root 会话 22:12:19 AskUser 卡）：选项 preview 的 src 是
// Windows 盘符路径（`D:/…/cand-d1.webm`），`askMediaPreview.js` 的 URL scheme 正则把
// `D:` 当成 scheme `d:` ⇒ normalizeAskMedia 把 src 当 URL 直传 ⇒ hydrateMedia 直接
// `video.src = 'D:/…'` ⇒ 浏览器 `d:` 载不出来、服务端零请求、6/6 视频「加载失败」。
// 按工具契约 preview 的 src 本来就允许填本地绝对路径，错在前端。
//
// 本 spec 断言（全部真模块图 / 真 DOM / 真路由拦截，零后端、零 sbt）：
//   T1 盘符路径 src（正斜杠 `D:/…` 与反斜杠 `D:\…` 两种写法）、POSIX `/…`、`~/…`、
//      UNC `\\server\share` 的选项视频预览：不得把原串设为 video.src；视频 src 必须是
//      带 ticket 的 `/api/nf-file?path=…&ticket=…`；并真的加载出 webm 字节
//      （readyState ≥ 1）。
//   T2 本地路径 poster（`D:/…/x-poster.png`）同理：video.poster = 带 ticket 的
//      nf-file URL（不是盘符路径），且该 URL 能加载出图片。
//   T3 真 URL（https://… + data: poster）仍直连（src/poster 原样，不铸票）。
//   T4 `path` 形态行为不变（同样走 nf-file 票腿，URL 形状与 T1 同族）。
//   T5 直连 src 加载失败不静默：选项预览图片（直连 URL 404）出现失败注记，注记含
//      来源（URL）与原因（`direct-src-load-failed`）并可重试（retry 键在场）。
//   T6 `hydrateMedia` 兜底：形如本地路径的 `item.src`（未归一化的调用方直传）折进
//      票腿（不把盘符串设成 el.src）。
//
// 红/绿对照（验闸有牙）：
//   红腿（base web 树，修前）：`CHATFACE_WEB_ROOT=<base 导出 web 树> npm exec --no -- playwright test tests/ask-preview-local-path.spec.mjs --workers=1`
//   绿腿（本树）：`npm exec --no -- playwright test tests/ask-preview-local-path.spec.mjs --workers=1`

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootChat, SID } from './_chat-face-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEBM_BYTES = readFileSync(join(HERE, 'fixtures', 'askuser-media', 'clip.webm'));
// 1×1 透明 PNG（真像素，naturalWidth = 1）
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const DATA_POSTER = 'data:image/png;base64,' + PNG_1X1.toString('base64');

const DRIVE_WEBM_FWD = 'D:/stand/stand/.stand/tmp/imagegen-placeholder-20261217/delivery/cand-d1.webm';
const DRIVE_WEBM_BACK = 'D:\\stand\\stand\\.stand\\tmp\\imagegen-placeholder-20261217\\delivery\\cand-d2.webm';
const POSIX_WEBM = '/tmp/nf-askmedia/clip.webm';
const HOME_WEBM = '~/nf-askmedia/clip.webm';
const UNC_WEBM = '\\\\fileserver\\share\\clip.webm';
const DRIVE_POSTER = 'D:/stand/stand/.stand/tmp/imagegen-placeholder-20261217/delivery/cand-d1-poster.png';
const DIRECT_URL = 'http://localhost:1/media/clip.webm';
const MISSING_URL = 'http://localhost:1/missing/nope.png';

const LOCAL_VIDEO_PATHS = [DRIVE_WEBM_FWD, DRIVE_WEBM_BACK, POSIX_WEBM, HOME_WEBM, UNC_WEBM];

const ITEMS = [
  {
    question: '视频预览路径验收（本地路径走票腿 · 真 URL 直连）',
    options: [
      { label: '盘符正斜杠', description: 'D:/…', preview: { type: 'video', src: DRIVE_WEBM_FWD, poster: DRIVE_POSTER } },
      { label: '盘符反斜杠', description: 'D:\\…', preview: { type: 'video', src: DRIVE_WEBM_BACK, poster: DRIVE_POSTER } },
      { label: 'POSIX 绝对', description: '/tmp/…', preview: { type: 'video', src: POSIX_WEBM } },
      { label: 'home 相对', description: '~/…', preview: { type: 'video', src: HOME_WEBM } },
      { label: 'UNC', description: '\\\\server\\share', preview: { type: 'video', src: UNC_WEBM } },
      { label: 'https 直连', description: 'http://…', preview: { type: 'video', src: DIRECT_URL, poster: DATA_POSTER } },
      { label: 'path 形态', description: 'path 字段', preview: { type: 'media', items: [{ kind: 'video', path: DRIVE_WEBM_FWD, name: 'cand-d1.webm' }] } },
      { label: '直连失败', description: '404 图片', preview: { type: 'media', items: [{ kind: 'image', src: MISSING_URL, name: 'nope.png' }] } },
    ],
  },
];

function askFrame(items) {
  return JSON.stringify({ type: 'askUser', sessionId: SID, agentName: 'E2E', requestId: 'rid-local-path-1', items });
}

async function bootWithAsk(page) {
  /** @type {{ ticketPaths: string[], fileRequests: { path: string, ticket: boolean }[] }} */
  const log = { ticketPaths: [], fileRequests: [] };
  let route = null;
  await bootChat(page, { onWsRoute: (ws) => { route = ws; } });
  // 后注册的 route 优先生效（覆盖 harness 的 /api/ 兜底 JSON）。
  await page.route('**/api/nf-ticket', async (r) => {
    let body = {};
    try { body = r.request().postDataJSON() || {}; } catch { body = {}; }
    const paths = Array.isArray(body.paths) ? body.paths.filter((p) => typeof p === 'string') : [];
    log.ticketPaths.push(...paths);
    /** @type {Record<string, any>} */
    const tickets = {};
    for (const p of paths) {
      tickets[p] = { t: 'tk-' + log.ticketPaths.length + '-' + p.length + '-' + Math.random().toString(36).slice(2, 8), exp: Date.now() + 1800000, size: 1143, cid: '' };
    }
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tickets, rejected: [] }) });
  });
  await page.route('**/api/nf-file**', async (r) => {
    const u = new URL(r.request().url());
    const p = u.searchParams.get('path') || '';
    const hasTicket = !!u.searchParams.get('ticket');
    log.fileRequests.push({ path: p, ticket: hasTicket });
    if (!hasTicket) {
      await r.fulfill({ status: 401, contentType: 'text/plain', body: "Missing 'ticket' parameter" });
      return;
    }
    if (/\.webm$/i.test(p)) { await r.fulfill({ status: 200, contentType: 'video/webm', body: WEBM_BYTES }); return; }
    if (/\.png$/i.test(p)) { await r.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }); return; }
    await r.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
  });
  await page.route('**/media/**', (r) => r.fulfill({ status: 200, contentType: 'video/webm', body: WEBM_BYTES }));
  await page.route('**/missing/**', (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' }));
  expect(route, 'WS 桩句柄必须可用').toBeTruthy();
  route.send(askFrame(ITEMS));
  await page.waitForFunction(
    (n) => document.querySelectorAll('#chat .option-box .option-media-card').length === n,
    ITEMS[0].options.length,
    { timeout: 20000 },
  );
  await page.waitForTimeout(900);
  return log;
}

const READ_CARDS = () => {
  const cards = [...document.querySelectorAll('#chat .option-box .option-media-card')];
  return cards.map((c) => {
    const v = /** @type {HTMLVideoElement|null} */ (c.querySelector('video.pop-video'));
    const im = /** @type {HTMLImageElement|null} */ (c.querySelector('img.pop-img'));
    const el = v || im;
    const src = el ? (el.getAttribute('src') || '') : '';
    let pathParam = '';
    try { pathParam = src ? new URL(src, location.href).searchParams.get('path') || '' : ''; } catch { /* raw */ }
    const note = c.querySelector('.nf-media-failed-note');
    return {
      tag: v ? 'video' : (im ? 'img' : ''),
      src,
      pathParam,
      poster: v ? (v.getAttribute('poster') || '') : '',
      readyState: v ? v.readyState : -1,
      note: note ? note.textContent : '',
      retry: !!c.querySelector('.nf-media-retry'),
      failed: el ? (el.dataset.nfMediaFailed || '') : '',
      cls: el ? el.className : '',
    };
  });
};

test.describe('AskUser 选项预览本地路径（#5235）', () => {
  test('盘符/POSIX/home/UNC 的 src 走 nf-ticket→nf-file 票腿并加载；poster 同理；真 URL 直连；path 不变；直连失败有提示', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const log = await bootWithAsk(page);

    // T1/T4：本地路径 src（含 path 形态）此刻已拿到带票 URL；真 URL 仍原样直连。
    const before = await page.evaluate(READ_CARDS);
    expect(before.length, '8 个媒体选项卡').toBe(8);

    for (const [i, raw] of LOCAL_VIDEO_PATHS.entries()) {
      const c = before[i];
      expect(c.tag, `选项 ${i} 是视频面`).toBe('video');
      expect(c.src, `选项 ${i} 不得把本地路径原串设为 video.src`).not.toBe(raw);
      expect(c.src.startsWith('/api/nf-file?'), `选项 ${i} src 走 /api/nf-file 票腿`).toBe(true);
      expect(c.src, `选项 ${i} src 必须带 ticket`).toContain('ticket=');
      expect(c.pathParam, `选项 ${i} path 参数 = 原路径串`).toBe(raw);
    }
    // T2：本地 poster 走同一票腿（不是盘符路径）。
    for (const i of [0, 1]) {
      const c = before[i];
      expect(c.poster, `选项 ${i} poster 不得是盘符路径`).not.toBe(DRIVE_POSTER);
      expect(c.poster.startsWith('/api/nf-file?'), `选项 ${i} poster 走 nf-file 票腿`).toBe(true);
      expect(c.poster, `选项 ${i} poster 带 ticket`).toContain('ticket=');
      expect(new URL(c.poster, 'http://x/').searchParams.get('path'), `选项 ${i} poster path 参数`).toBe(DRIVE_POSTER);
    }
    // T3：https 直连原样（含 data: poster）。
    expect(before[5].src, 'https 直连视频 src 原样').toBe(DIRECT_URL);
    expect(before[5].poster, 'data: poster 原样').toBe(DATA_POSTER);
    // T4：path 形态与 T1 同族。
    expect(before[6].tag).toBe('video');
    expect(before[6].src.startsWith('/api/nf-file?')).toBe(true);
    expect(before[6].src).toContain('ticket=');
    expect(before[6].pathParam).toBe(DRIVE_WEBM_FWD);

    // 铸票请求面：本地路径都进了 paths；真 URL 不在其中。
    for (const raw of [...LOCAL_VIDEO_PATHS, DRIVE_POSTER]) {
      expect(log.ticketPaths, `铸票 paths 必须含 ${raw}`).toContain(raw);
    }
    expect(log.ticketPaths, '真 URL 不铸票').not.toContain(DIRECT_URL);
    expect(log.ticketPaths, 'data: URL 不铸票').not.toContain(DATA_POSTER);
    expect(log.ticketPaths, '直连失败 URL 不铸票').not.toContain(MISSING_URL);

    // 触发视频加载（preload=none ⇒ 显式 load 才取字节），断言真 webm 可解。
    await page.evaluate(() => {
      for (const v of document.querySelectorAll('#chat .option-media-card video.pop-video')) {
        if (v.getAttribute('src')) { v.preload = 'metadata'; try { v.load(); } catch { /* noop */ } }
      }
    });
    await page.waitForFunction(
      (n) => [...document.querySelectorAll('#chat .option-media-card video.pop-video')].slice(0, n).every((v) => v.readyState >= 1),
      LOCAL_VIDEO_PATHS.length,
      { timeout: 15000 },
    ).catch(() => {});
    const after = await page.evaluate(READ_CARDS);
    for (const [i, raw] of LOCAL_VIDEO_PATHS.entries()) {
      expect(after[i].readyState, `选项 ${i} 视频字节到达（readyState ≥ 1）`).toBeGreaterThanOrEqual(1);
      expect(after[i].src, `选项 ${i} src 仍为带票 URL`).toContain('ticket=');
    }
    expect(after[6].readyState, 'path 形态视频字节到达').toBeGreaterThanOrEqual(1);
    // 全程 nf-file 请求都必须带票（无票 401 一次都不该出现）。
    expect(log.fileRequests.length, 'nf-file 请求已发出').toBeGreaterThan(0);
    expect(log.fileRequests.filter((r) => !r.ticket).length, '不得发出无票 nf-file 请求').toBe(0);
    expect(log.fileRequests.some((r) => r.path === DRIVE_WEBM_FWD && r.ticket), '盘符路径带票取流').toBe(true);
    expect(log.fileRequests.some((r) => r.path === DRIVE_POSTER && r.ticket), '本地 poster 带票取图').toBe(true);

    // T2 续：poster 的带票 URL 真能加载出图片。
    const posterNatural = await page.evaluate((url) => new Promise((res) => {
      const im = new Image();
      im.onload = () => res(im.naturalWidth);
      im.onerror = () => res(0);
      im.src = url;
    }), before[0].poster);
    expect(posterNatural, 'poster 带票 URL 加载出真像素').toBeGreaterThan(0);

    // T5：直连 src 失败不静默（404 图片 → 失败注记含来源 + 原因 + 可重试）。
    const failedCard = after[7];
    expect(failedCard.tag).toBe('img');
    expect(failedCard.failed, '直连失败落失败态').toBe('1');
    expect(failedCard.cls, '落 nf-img-failed 占位类').toContain('nf-img-failed');
    expect(failedCard.note, '注记显示来源').toContain(MISSING_URL);
    expect(failedCard.note, '注记显示原因').toContain('direct-src-load-failed');
    expect(failedCard.retry, '失败注记带重试键（可行动）').toBe(true);

    await ctx.close();
  });

  test('hydrateMedia 兜底：未归一化的本地路径 src 折进票腿，不直接设成 el.src', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const log = await bootWithAsk(page);
    const raw = 'D:/drive-only-in-src/only-in-src.webm';
    const r = await page.evaluate(async (p) => {
      const mod = await import('/js/popArtifacts.js');
      const v = document.createElement('video');
      document.body.appendChild(v);
      mod.hydrateMedia(v, { kind: 'video', src: p, path: '' }, null);
      await new Promise((res) => setTimeout(res, 700));
      const src = v.getAttribute('src') || '';
      let pathParam = '';
      try { pathParam = new URL(src, location.href).searchParams.get('path') || ''; } catch { /* raw */ }
      return { src, pathParam };
    }, raw);
    expect(r.src, '不得把盘符路径原串设成 el.src').not.toBe(raw);
    expect(r.src.startsWith('/api/nf-file?'), '折进 /api/nf-file 票腿').toBe(true);
    expect(r.src, '带票').toContain('ticket=');
    expect(r.pathParam, 'path 参数 = 原 src 路径串').toBe(raw);
    expect(log.ticketPaths, '兜底路径进了铸票请求').toContain(raw);
    await ctx.close();
  });
});
