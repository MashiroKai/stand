// ask-preview-local-thumb.spec.mjs — AskUser 单图小缩略（preview.type='image'）本地路径
// 走票腿验收 + 作者场景截图（#5236 A · 2026-12-18）。
//
// 缺口（#5235 只修了媒体面 type='media'/video，`buildThumbPreview` 仍直设
// `img.src = normalizeSvgDataUri(pv.src)`）：本地路径 `D:/…` 走单图缩略 ⇒ 浏览器把
// `D:` 当协议 `d:` 解析 ⇒ 零服务端请求 + error 回调把整格静默隐藏（span display=none）。
// 工具契约允许 `type:'image' + src` 填本地路径并声称经取图票据服务 ⇒ 缺口在本前端。
//
// 本 spec（真模块图 / 真 DOM / 真路由拦截 / 真浏览器）：
//   T1 本地路径单图缩略（盘符正斜杠 `D:/…` 与反斜杠 `D:\…`）：真实显示（自然尺寸 > 0、
//      占位可见、非失败态），网络面确实发生 `/api/nf-ticket` 铸票 + `/api/nf-file?...&ticket=`
//      取图；不得把盘符路径原串设成 img.src。
//   T2 `https://…` 直连不变（img.src 原样、不铸票、不取 nf-file）。
//   T3 `data:` 直连不变（含既有 SVG viewBox 兼容：无 width/height 的 viewBox-only SVG
//      被补成可解码的 data URI，自然尺寸 = viewBox 宽高；不铸票）。
//   T4 失败可见不静默：本地路径取图失败 ⇒ `nf-media-failed-note` 失败说明（含来源）
//      + `.nf-media-retry` 可重试；重试后字节恢复时图片重新显示。
//   T5 点击进灯箱行为不变（点缩略图打开 `.nf-lightbox`，图片经灯箱自己的取字节链显示）。
//   T6 截图：作者场景（AskUser 卡：`type:'media'` 两张本地图叠卡 + `type:'image'`
//      单图缩略选项），Chromium 桌面 1280×900 与 WebKit 手机视口 393×852。
//
// 红/绿对照：修前（本分支 base 7d5d11b76）T1/T4/T5 红；修后全绿。
// 截图落盘：ASKTHUMB_SHOT_DIR=<绝对目录> ASKTHUMB_SHOT_PREFIX=before|after。
//
// Run: npm exec --no -- playwright test tests/ask-preview-local-thumb.spec.mjs --workers=1

import { test, expect, chromium, webkit } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootChat, SID } from './_chat-face-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const IMG_F1 = readFileSync(join(HERE, 'fixtures', 'tool-card-image-face', 'f1.png'));
const IMG_F2 = readFileSync(join(HERE, 'fixtures', 'tool-card-image-face', 'f2.png'));

const DRIVE_FWD = 'D:/stand/stand/.stand/tmp/imagegen-placeholder-20261217/delivery/thumb-1.png';
const DRIVE_BACK = 'D:\\stand\\stand\\.stand\\tmp\\imagegen-placeholder-20261217\\delivery\\thumb-2.png';
const MISSING_PATH = 'D:/stand/stand/.stand/tmp/imagegen-placeholder-20261217/delivery/missing-thumb.png';
const REMOTE_URL = 'https://cdn.example.test/ask-thumb/remote.jpg';
// 无 width/height、只带 viewBox 的 SVG data URI（既有 normalizeSvgDataUri 兼容面）。
const DATA_SVG_RAW = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg viewBox="0 0 120 80" xmlns="http://www.w3.org/2000/svg"><rect width="120" height="80" fill="#2e7d32"/></svg>',
);

const STACK_1 = 'D:/stand/stand/.stand/tmp/imagegen-placeholder-20261217/delivery/stack-1.png';
const STACK_2 = 'D:\\stand\\stand\\.stand\\tmp\\imagegen-placeholder-20261217\\delivery\\stack-2.png';

const THUMB_ITEMS = [
  {
    question: '单图缩略（type:image）本地路径取图验收',
    options: [
      { label: '盘符正斜杠', description: 'D:/…/thumb-1.png', preview: { type: 'image', src: DRIVE_FWD, name: 'thumb-1.png' } },
      { label: '盘符反斜杠', description: 'D:\\…\\thumb-2.png', preview: { type: 'image', src: DRIVE_BACK, name: 'thumb-2.png' } },
      { label: 'https 直连', description: 'https://…', preview: { type: 'image', src: REMOTE_URL, name: 'remote.jpg' } },
      { label: 'data: SVG viewBox', description: 'data:image/svg+xml', preview: { type: 'image', src: DATA_SVG_RAW, name: 'inline.svg' } },
      { label: '本地路径失败', description: 'missing', preview: { type: 'image', src: MISSING_PATH, name: 'missing-thumb.png' } },
    ],
  },
];

// 作者场景复现：type:'media' 两张本地图叠卡 + type:'image' 单图缩略选项。
const AUTHOR_ITEMS = [
  {
    question: '场景主体画哪个？不点就按默认的老北门',
    options: [
      {
        label: '老北门（叠卡）',
        description: '两张本地候选图',
        preview: {
          type: 'media',
          items: [
            { kind: 'image', path: STACK_1, name: 'stack-1.png' },
            { kind: 'image', path: STACK_2, name: 'stack-2.png' },
          ],
        },
      },
      {
        label: '今天的北门（单图缩略）',
        description: '本地路径单图缩略',
        preview: { type: 'image', src: DRIVE_FWD, name: 'thumb-1.png' },
      },
    ],
  },
];

function askFrame(items, requestId = 'rid-thumb-1') {
  return JSON.stringify({ type: 'askUser', sessionId: SID, agentName: 'E2E', requestId, items });
}

/**
 * Boot the real web tree, intercept nf-ticket / nf-file with real image bytes.
 * `ctrl.recoverMissing` starts false: MISSING_PATH is rejected (not-found) and
 * nf-file answers 404; flipping it to true lets the retry mint + fetch succeed.
 */
async function bootWithAsk(page, items, { kind = 'thumb' } = {}) {
  /** @type {{ ticketPaths: string[], fileRequests: { path: string, ticket: boolean }[], recoverMissing: boolean }} */
  const log = { ticketPaths: [], fileRequests: [], recoverMissing: false };
  let route = null;
  await bootChat(page, { onWsRoute: (ws) => { route = ws; } });
  // 手机层（≤768px）：底栏根页默认是「消息」页，全屏盖在 #main 上（含 #chat 的
  // 懒加载图片与点击命中）⇒ 与真机/作者截图一致，先切进会话聊天视图。
  if (await page.evaluate(() => document.body.classList.contains('mobile-layer'))) {
    await page.evaluate(() => import('/js/mobile/navController.js').then((m) => m.focusMobileChatDock()));
    await page.waitForFunction(
      () => window.__nfMobileNav && window.__nfMobileNav.top === 'chat',
      null,
      { timeout: 10000 },
    );
  }
  // 后注册的 route 优先生效（覆盖 harness 的 /api/ 兜底 JSON）。
  await page.route('**/api/nf-ticket', async (r) => {
    let body = {};
    try { body = r.request().postDataJSON() || {}; } catch { body = {}; }
    const paths = Array.isArray(body.paths) ? body.paths.filter((p) => typeof p === 'string') : [];
    log.ticketPaths.push(...paths);
    /** @type {Record<string, any>} */
    const tickets = {};
    /** @type {{ path: string, reason: string }[]} */
    const rejected = [];
    for (const p of paths) {
      if (p === MISSING_PATH && !log.recoverMissing) {
        rejected.push({ path: p, reason: 'not-found' });
        continue;
      }
      tickets[p] = {
        t: 'tk-' + log.ticketPaths.length + '-' + Math.random().toString(36).slice(2, 8),
        exp: Date.now() + 1800000,
        size: /\.png$/i.test(p) ? IMG_F1.length : IMG_F2.length,
        cid: '',
      };
    }
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tickets, rejected }) });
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
    if (p === MISSING_PATH && !log.recoverMissing) {
      await r.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
      return;
    }
    if (/\.png$/i.test(p)) { await r.fulfill({ status: 200, contentType: 'image/png', body: p === STACK_2 || p === DRIVE_BACK ? IMG_F2 : IMG_F1 }); return; }
    if (/\.jpe?g$/i.test(p)) { await r.fulfill({ status: 200, contentType: 'image/jpeg', body: IMG_F2 }); return; }
    await r.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
  });
  await page.route('https://cdn.example.test/**', (r) => r.fulfill({ status: 200, contentType: 'image/jpeg', body: IMG_F2 }));
  expect(route, 'WS 桩句柄必须可用').toBeTruthy();
  route.send(askFrame(items, kind === 'author' ? 'rid-author-1' : 'rid-thumb-1'));
  if (kind === 'author') {
    await page.waitForFunction(
      () => document.querySelectorAll('#chat .option-box .option-media-card').length === 1
        && document.querySelectorAll('#chat .option-box .option-btn img.preview-img').length === 1,
      null,
      { timeout: 20000 },
    );
  } else {
    await page.waitForFunction(
      (n) => document.querySelectorAll('#chat .option-box .option-btn img.preview-img').length === n,
      items[0].options.length,
      { timeout: 20000 },
    );
  }
  return log;
}

const READ_THUMBS = () => [...document.querySelectorAll('#chat .option-box .option-btn')]
  .filter((btn) => btn.querySelector('img.preview-img'))
  .map((btn) => {
    const img = /** @type {HTMLImageElement} */ (btn.querySelector('img.preview-img'));
    const span = btn.querySelector('.option-preview');
    const note = btn.querySelector('.nf-media-failed-note');
    const retry = /** @type {HTMLElement|null} */ (btn.querySelector('.nf-media-retry'));
    const ir = img.getBoundingClientRect();
    const sr = span ? span.getBoundingClientRect() : null;
    return {
      imgSrc: img.getAttribute('src') || '',
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      complete: img.complete,
      imgW: ir.width,
      imgH: ir.height,
      spanDisplay: span ? getComputedStyle(span).display : '',
      spanW: sr ? sr.width : 0,
      spanH: sr ? sr.height : 0,
      imgCls: img.className,
      dataFailed: img.dataset.nfMediaFailed || '',
      note: note ? note.textContent : '',
      noteVisible: note ? getComputedStyle(note).display !== 'none' && note.getBoundingClientRect().height > 0 : false,
      retryVisible: retry ? retry.getBoundingClientRect().height > 0 : false,
    };
  });

const ENGINES = [
  { name: 'chromium-desktop', type: chromium, ctx: { viewport: { width: 1280, height: 900 }, colorScheme: 'light' } },
  { name: 'webkit-mobile', type: webkit, ctx: { viewport: { width: 393, height: 852 }, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'light' } },
];

async function shot(page, name) {
  const dir = process.env.ASKTHUMB_SHOT_DIR;
  if (!dir) return;
  const prefix = process.env.ASKTHUMB_SHOT_PREFIX || 'shot';
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${prefix}-${name}.png`) });
}

for (const eng of ENGINES) {
  test(`${eng.name} · 单图缩略本地路径走票腿真显示；https/data 直连不变；点击进灯箱`, async () => {
    const browser = await eng.type.launch();
    const ctx = await browser.newContext(eng.ctx);
    const page = await ctx.newPage();
    try {
      const log = await bootWithAsk(page, THUMB_ITEMS);
      // 等前两个本地缩略真实出图（红腿此处超时，断言随后给出读数）。
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('#chat .option-box .option-btn img.preview-img')];
        return imgs.length >= 2 && imgs.slice(0, 2).every((im) => im.naturalWidth > 0);
      }, null, { timeout: 8000 }).catch(() => {});
      const thumbs = await page.evaluate(READ_THUMBS);
      expect(thumbs.length, '5 个单图缩略选项').toBe(5);

      // T1：本地路径（正/反斜杠）——真实显示、非静默失败、非直连原串。
      for (const [i, raw] of [[0, DRIVE_FWD], [1, DRIVE_BACK]]) {
        const t = thumbs[i];
        expect(t.imgSrc, `选项 ${i} 不得把本地路径原串设成 img.src`).not.toBe(raw);
        expect(t.naturalWidth, `选项 ${i} 本地缩略真出图（naturalWidth > 0）`).toBeGreaterThan(0);
        expect(t.naturalHeight, `选项 ${i} 本地缩略真出图（naturalHeight > 0）`).toBeGreaterThan(0);
        expect(t.spanDisplay, `选项 ${i} 缩略占位可见（不是失败隐藏）`).not.toBe('none');
        expect(t.spanW, `选项 ${i} 缩略槽有宽度`).toBeGreaterThan(0);
        expect(t.spanH, `选项 ${i} 缩略槽有高度`).toBeGreaterThan(0);
        expect(t.dataFailed, `选项 ${i} 非失败态`).toBe('');
      }
      // 网络面：本地路径确实经 /api/nf-ticket 铸票 → /api/nf-file 带票取图。
      for (const raw of [DRIVE_FWD, DRIVE_BACK]) {
        expect(log.ticketPaths, `铸票 paths 必须含 ${raw}`).toContain(raw);
        expect(
          log.fileRequests.some((r) => r.path === raw && r.ticket),
          `nf-file 带票取图 ${raw}`,
        ).toBe(true);
      }
      // 成功的本地路径不得走无票 nf-file（缺票路径 401 降级面由 T4 单独覆盖）。
      expect(
        log.fileRequests.filter((r) => !r.ticket && (r.path === DRIVE_FWD || r.path === DRIVE_BACK)).length,
        '本地缩略取图不得发出无票 nf-file 请求',
      ).toBe(0);

      // T2：https 直连不变（img.src 原样；不铸票、不取 nf-file）。
      expect(thumbs[2].imgSrc, 'https 缩略 src 原样直连').toBe(REMOTE_URL);
      expect(thumbs[2].naturalWidth, 'https 缩略真出图').toBeGreaterThan(0);
      expect(log.ticketPaths, 'https 直连不铸票').not.toContain(REMOTE_URL);

      // T3：data: 直连不变（含 SVG viewBox-only 兼容：补 width/height 后可解）。
      expect(thumbs[3].imgSrc.startsWith('data:image/svg+xml'), 'data: SVG 保持 data: 直连').toBe(true);
      expect(thumbs[3].imgSrc, 'data: SVG 不铸票/不换 URL').not.toContain('/api/nf-file');
      expect(thumbs[3].naturalWidth, 'viewBox-only SVG 补宽高后可解码（宽=120）').toBe(120);
      expect(thumbs[3].naturalHeight, 'viewBox-only SVG 补宽高后可解码（高=80）').toBe(80);
      expect(log.ticketPaths, 'data: URL 不铸票').not.toContain(DATA_SVG_RAW);

      // T5：点击进灯箱行为不变（本地缩略 → 灯箱打开且图片显示）。
      await page.locator('#chat .option-box .option-btn img.preview-img').first().click();
      await page.waitForSelector('.nf-lightbox', { state: 'visible', timeout: 10000 });
      await page.waitForFunction(
        () => {
          const im = document.querySelector('.nf-lightbox .nf-lightbox-img');
          return im && im.naturalWidth > 0;
        },
        null,
        { timeout: 10000 },
      ).catch(() => {});
      const lb = await page.evaluate(() => {
        const im = document.querySelector('.nf-lightbox .nf-lightbox-img');
        return { open: !!document.querySelector('.nf-lightbox'), w: im ? im.naturalWidth : 0 };
      });
      expect(lb.open, '点击缩略打开灯箱').toBe(true);
      expect(lb.w, '灯箱内本地图真实显示').toBeGreaterThan(0);
      await page.locator('.nf-lightbox-close').click().catch(() => {});
      await page.waitForTimeout(300);
    } finally {
      await ctx.close();
      await browser.close();
    }
  });

  test(`${eng.name} · 单图缩略失败可见（说明 + 可重试），恢复后重新显示`, async () => {
    const browser = await eng.type.launch();
    const ctx = await browser.newContext(eng.ctx);
    const page = await ctx.newPage();
    try {
      const log = await bootWithAsk(page, THUMB_ITEMS);
      await page.waitForSelector('#chat .option-box .nf-media-failed-note', { timeout: 15000 });
      const failed = await page.evaluate(READ_THUMBS);
      const bad = failed[4];
      expect(bad.dataFailed, '失败元素落 nfMediaFailed 标').toBe('1');
      expect(bad.spanDisplay, '破图槽隐藏（不再安静留黑块）').toBe('none');
      expect(bad.noteVisible, '失败说明可见').toBe(true);
      expect(bad.note, '失败说明含失败文案').toContain('加载失败');
      expect(bad.note, '失败说明含来源路径').toContain(MISSING_PATH);
      expect(bad.retryVisible, '失败说明带可点击重试键').toBe(true);

      // 重试：放开 stub 后点击重试 ⇒ 重新铸票取图并显示。
      log.recoverMissing = true;
      await page.locator('#chat .option-box .nf-media-retry').click();
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('#chat .option-box .option-btn img.preview-img')];
        return imgs.length >= 5 && imgs[4].naturalWidth > 0;
      }, null, { timeout: 10000 }).catch(() => {});
      const recovered = await page.evaluate(READ_THUMBS);
      expect(recovered[4].naturalWidth, '重试恢复后缩略真出图').toBeGreaterThan(0);
      expect(recovered[4].spanDisplay, '重试恢复后槽可见').not.toBe('none');
      expect(
        log.ticketPaths.filter((p) => p === MISSING_PATH).length,
        '重试触发重新铸票',
      ).toBeGreaterThanOrEqual(2);
    } finally {
      await ctx.close();
      await browser.close();
    }
  });
}

test.describe('作者场景截图（#5236 A）', () => {
  test.skip(!process.env.ASKTHUMB_SHOT_DIR, '需 ASKTHUMB_SHOT_DIR 才落截图');
  for (const eng of ENGINES) {
    test(`${eng.name} · type:media 两张本地图叠卡 + type:image 单图缩略选项`, async () => {
      const browser = await eng.type.launch();
      const ctx = await browser.newContext(eng.ctx);
      const page = await ctx.newPage();
      try {
        await bootWithAsk(page, AUTHOR_ITEMS, { kind: 'author' });
        // 等叠卡两张图 loaded + 单图缩略稳定（修前缩略会隐藏；截图照实记录）。
        await page.waitForFunction(() => {
          const imgs = [...document.querySelectorAll('#chat .option-box img')];
          return imgs.length >= 2 && imgs.filter((im) => im.naturalWidth > 0).length >= 2;
        }, null, { timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(1200);
        await shot(page, eng.name);
      } finally {
        await ctx.close();
        await browser.close();
      }
    });
  }
});
