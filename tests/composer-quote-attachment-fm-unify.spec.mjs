// tests/composer-quote-attachment-fm-unify.spec.mjs — 全场景一致（规格第 5 条）：
// 「桌面/手机、主会话（Bot）与好友/群/设备 composer」必须是**同一个 helper + 同一套
// 样式类**产出的同一形态。
//
// 宿主 = tests/fixtures/fm-composer-quote/harness.html：真 buildFmComposer（三面 composer
// 工厂，好友/群/设备共用同一 buildFmComposer 装配）+ 真 renderComposerQuote（唯一装配点）
// + 真 makeReference（唯一引用工厂），同一页同一视口里同时挂主会话条带与 fm 引用条，
// 逐项对比 DOM 类别/几何 —— 一致性是机械可判的相等，不是肉眼观感。

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/fm-composer-quote/harness.html';
const EVIDENCE_DIR = process.env.EVIDENCE_DIR
  || 'D:/stand/stand/.stand/tmp/task-4674-3e5b2d8e/evidence/composer-quote-attachment';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const QUOTE_ATTS = [
  { type: 'image', name: 'photo.png', path: '/tmp/photo.png', preview: TINY_PNG },
  { type: 'file', name: '季度报告.pdf', path: '/tmp/季度报告.pdf' },
];

let port;
let server;

test.beforeAll(async () => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  server = http.createServer((req, res) => {
    const p = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(REPO_ROOT, p === '/' ? HARNESS_PATH : p);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file));
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  if ([6138, 8080, 8097].includes(port)) throw new Error(`protected port selected: ${port}`);
});

test.afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function openHarness(browser, { viewport, hasTouch = false, mobileLayer = false } = {}) {
  const context = await browser.newContext({ viewport, hasTouch, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
  await page.waitForFunction(() => window.__ready === true);
  if (mobileLayer) await page.evaluate(() => document.body.classList.add('mobile-layer'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  return { context, page, pageErrors };
}

const settle = (page) => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

test.describe('全场景一致 — 主会话宿主 vs 消息窗三面宿主（桌面）', () => {
  test('同一装配点在两个宿主产出逐项相等的 DOM 类别与几何（胶囊在上/组在下、无文件名）', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 900 } });
    try {
      await page.evaluate((atts) => {
        window.__mountQuote('main', 'chat-message', atts, 'msg-main');
        window.__mountQuote('fm', 'chat-message', atts, 'msg-fm');
      }, QUOTE_ATTS);
      await settle(page);

      const main = await page.evaluate(() => window.__faceState('main'));
      const fm = await page.evaluate(() => window.__faceState('fm'));
      expect(main.bundles.length, '主会话宿主里有一条引用 bundle').toBe(1);
      expect(fm.bundles.length, '消息面宿主里有一条引用 bundle').toBe(1);

      const a = main.bundles[0];
      const b = fm.bundles[0];
      // 形态同一份：类名清单/capsule 文本/组语义。`att-quote-att` = 组内件的位置标记，
      // 不参与形态档判定（直接附件不需要它）。
      const baseCls = (c) => String(c || '').split(' ').filter(x => x !== 'att-quote-att').join(' ');
      expect(b.capsule.text).toBe(a.capsule.text);
      expect(b.capsule.hasRemove).toBe(true);
      expect(b.capsuleAboveGroup && a.capsuleAboveGroup, '两宿主都是「胶囊在上」').toBe(true);
      expect(b.groupAria).toBe(a.groupAria);
      // 逐件：同类名、同尺寸、同「无可见文件名」
      expect(b.chips.length).toBe(a.chips.length);
      for (let i = 0; i < a.chips.length; i += 1) {
        expect(baseCls(b.chips[i].cls), `第 ${i + 1} 件类名一致`).toBe(baseCls(a.chips[i].cls));
        expect(b.chips[i].kind).toBe(a.chips[i].kind);
        expect({ w: b.chips[i].rect.width, h: b.chips[i].rect.height })
          .toEqual({ w: a.chips[i].rect.width, h: a.chips[i].rect.height });
        expect(b.chips[i].title).toBe(a.chips[i].title);
        expect(b.chips[i].text.includes('季度报告.pdf')).toBe(false);
      }
      expect(main.host && fm.host, '两宿主都量到盒').toBeTruthy();
      expect(main.hostScrollX || fm.hostScrollX, '两宿主都无横向溢出').toBe(false);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('三面 composer 的直接附件 = 主会话同款（缩略图/类型图标、无可见文件名）', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 900 } });
    try {
      await page.evaluate(() => {
        window.__queueFmFile('photo.png', 'image/png');
        window.__queueFmFile('季度报告.pdf', 'application/pdf');
      });
      await settle(page);
      const fm = await page.evaluate(() => window.__fmComposerState());
      expect(fm.chips.length, 'fm 预发送条两件在场').toBe(2);
      const img = fm.chips.find(c => c.kind === 'thumb');
      const pdf = fm.chips.find(c => c.kind === 'file-icon');
      expect(img, '图片 = 缩略图档').toBeTruthy();
      expect(pdf, '文件 = 类型图标档').toBeTruthy();
      expect(pdf.cls).toContain('is-icon');
      expect(fm.hostText.includes('季度报告.pdf'), 'fm 条带无可见文件名').toBe(false);
      expect(pdf.title, '名字只进 title').toBe('季度报告.pdf');
      // 与主会话条带里同款 chip 同一份声明：类名逐字相等
      await page.evaluate((atts) => window.__mountQuote('main', 'chat-message', atts, 'msg-ref'), QUOTE_ATTS);
      await settle(page);
      const main = await page.evaluate(() => window.__faceState('main'));
      const mainFile = main.bundles[0].chips.find(c => c.kind === 'file-icon');
      const baseCls = (c) => String(c || '').split(' ').filter(x => x !== 'att-quote-att').join(' ');
      expect(baseCls(pdf.cls), 'fm 直接附件的类名 = 主会话同类件（同一 helper）').toBe(baseCls(mainFile.cls));
      expect({ w: pdf.rect.width, h: pdf.rect.height })
        .toEqual({ w: mainFile.rect.width, h: mainFile.rect.height });
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('好友消息引用（friend-message）：同一胶囊形态 + 归属附件组，移除语义正确', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 900 } });
    try {
      await page.evaluate((atts) => window.__mountQuote('fm', 'friend-message', atts, 'fm-msg-1'), QUOTE_ATTS);
      await settle(page);
      let s = await page.evaluate(() => window.__faceState('fm'));
      const b = s.bundles[0];
      expect(b.refType).toBe('friend-message');
      expect(b.capsule.text, '消息面引用胶囊 = 既有「来自 {名}」短面').toContain('来自');
      expect(b.capsuleAboveGroup).toBe(true);
      expect(b.chips.length).toBe(2);
      expect(b.chips[1].text.includes('季度报告.pdf'), '无可见文件名').toBe(false);

      // 单件移除：只删这一件
      const one = await page.evaluate(() => window.__removeQuotedAtt('fm', 0, 0));
      expect(one.ok).toBe(true);
      expect(one.quotes[0].atts.map(a => a.name), '只删被点的那件').toEqual(['季度报告.pdf']);
      s = await page.evaluate(() => window.__faceState('fm'));
      expect(s.bundles[0].chips.length).toBe(1);

      // 整条移除：组随引用消失
      const whole = await page.evaluate(() => window.__removeWholeQuote('fm', 0));
      expect(whole.ok).toBe(true);
      expect(whole.quotes.length).toBe(0);
      expect(whole.bundles, '整条引用移除 ⇒ 归属附件组一并清理').toBe(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

test.describe('全场景一致 — 手机层', () => {
  test('手机 375×812（body.mobile-layer）：两宿主同形态、触控达标、无溢出 + 实拍', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, {
      viewport: { width: 375, height: 812 }, hasTouch: true, mobileLayer: true,
    });
    try {
      await page.evaluate((atts) => {
        window.__mountQuote('main', 'chat-message', atts, 'm1');
        window.__mountQuote('fm', 'friend-message', atts, 'f1');
        window.__queueFmFile('photo.png', 'image/png');
        window.__queueFmFile('季度报告.pdf', 'application/pdf');
      }, QUOTE_ATTS);
      await settle(page);
      const main = await page.evaluate(() => window.__faceState('main'));
      const fm = await page.evaluate(() => window.__faceState('fm'));
      const composer = await page.evaluate(() => window.__fmComposerState());
      for (const [name, host] of [['main', main], ['fm', fm]]) {
        const b = host.bundles[0];
        expect(b.capsuleAboveGroup, `${name} 手机层胶囊在上`).toBe(true);
        expect(b.chips.length, `${name} 手机层两件成组`).toBe(2);
        expect(b.chips[1].kind, `${name} 手机层文件 = 类型图标档`).toBe('file-icon');
        expect(b.chips[1].text.includes('季度报告.pdf')).toBe(false);
        expect(host.hostScrollX, `${name} 手机层无横向溢出`).toBe(false);
      }
      expect(composer.chips.length).toBe(2);
      expect(composer.hostText.includes('季度报告.pdf'), '手机层 fm 条带无可见文件名').toBe(false);

      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(220);
        const shot = path.join(EVIDENCE_DIR, `fm-${scheme}.png`);
        await page.locator('#stage').screenshot({ path: shot });
        expect(fs.statSync(shot).size, `${scheme} 截图非空`).toBeGreaterThan(2000);
      }
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

/* ══ 几何硬门（返修 2026-12-12，作者令第 1/2/4 条落到**消息面宿主**上）══════════
 * 同一份 CSS 必须在 `.fm-quote-strip` 里给出与主会话逐值相同的答案：缩略帧与类型
 * 图标等宽等高 ≤1px、第二行附件同排（top/bottom 偏差 ≤1px）、✕ 角标与相邻件/胶囊
 * 零交叠、胶囊内零缩略图。 */
const boxInter = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);

async function assertHostGeometry(page, hostKey, label) {
  const st = await page.evaluate((key) => window.__faceState(key), hostKey);
  expect(st, `${label}：宿主读数在场`).toBeTruthy();
  const items = st.items;
  const thumb = items.find(i => i.kind === 'thumb');
  const fileIcon = items.find(i => i.kind === 'file-icon');
  expect(thumb && fileIcon, `${label}：图片缩略帧与文件类型图标同时在场`).toBeTruthy();
  expect(Math.abs(thumb.rect.width - fileIcon.rect.width), `${label}：等宽 ≤1px`).toBeLessThanOrEqual(1);
  expect(Math.abs(thumb.rect.height - fileIcon.rect.height), `${label}：等高 ≤1px`).toBeLessThanOrEqual(1);
  const tops = items.map(i => i.rect.top);
  const bottoms = items.map(i => i.rect.bottom);
  expect(Math.max(...tops) - Math.min(...tops), `${label}：同排 top 偏差 ≤1px`).toBeLessThanOrEqual(1);
  expect(Math.max(...bottoms) - Math.min(...bottoms), `${label}：同排 bottom 偏差 ≤1px`).toBeLessThanOrEqual(1);
  for (const [i, cap] of st.capsules.entries()) {
    expect(cap.hasThumb, `${label}：第 ${i + 1} 条胶囊内无缩略图`).toBe(false);
  }
  const hits = [];
  items.forEach((a, i) => items.forEach((b, j) => {
    if (i !== j && a.badge && boxInter(a.badge, b.rect)) hits.push(`✕#${i + 1}×附件#${j + 1}`);
  }));
  st.capsules.forEach((c, ci) => items.forEach((b, j) => {
    if (b.badge && boxInter(b.badge, c.rect)) hits.push(`✕#${j + 1}×胶囊#${ci + 1}`);
  }));
  expect(hits, `${label}：✕ 零压盖`).toEqual([]);
  expect(st.hostScrollX, `${label}：零横向溢出`).toBe(false);
  return { w: thumb.rect.width, h: thumb.rect.height, badge: items[0].badge };
}

test.describe('几何硬门 — 消息面宿主（双端 × 明暗）', () => {
  for (const [name, viewport, mobileLayer, hasTouch] of [
    ['桌面 1280×900', { width: 1280, height: 900 }, false, false],
    ['手机 375×812', { width: 375, height: 812 }, true, true],
  ]) {
    test(`${name}：fm 宿主与主会话同值几何`, async ({ browser }) => {
      for (const scheme of ['light', 'dark']) {
        const { context, page, pageErrors } = await openHarness(browser, { viewport, hasTouch, mobileLayer });
        try {
          await page.emulateMedia({ colorScheme: scheme });
          await page.evaluate((atts) => {
            window.__mountQuote('main', 'chat-message', atts, 'msg-main');
            window.__mountQuote('fm', 'chat-message', atts, 'msg-fm');
          }, QUOTE_ATTS);
          await settle(page);
          const fm = await assertHostGeometry(page, 'fm', `${name}/${scheme} fm`);
          const main = await assertHostGeometry(page, 'main', `${name}/${scheme} 主会话`);
          expect([fm.w, fm.h], `${name}/${scheme}：两宿主边长逐值相等`).toEqual([main.w, main.h]);
          console.log(`[geom-fm] ${name}/${scheme}: face=${fm.w}×${fm.h} badge=${fm.badge.width}×${fm.badge.height} (main=${main.w}×${main.h})`);
          expect(pageErrors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    });
  }
});
