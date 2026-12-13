// tests/composer-quote-attachment-unify.spec.mjs — 统一输入框「引用 + 附件」面
// （composer-quote-attachment-unify 批 · 作者已确认规格 2026-12-12）。
//
// 规格逐条 → 本文件的机械判据：
//   ① 直接附件：图片 = 纯缩略图、其余 = 文件类型图标，**无可见文件名**（名字只在
//      title / aria-label 里）；
//   ② 消息引用 = 输入框上方紧凑胶囊（reference.js 单源，`closeStyle:'disc'`）；
//   ③ 被引消息携带的附件**不进胶囊正文**，在胶囊下方独立成组，缩略图/类型图标与
//      直接附件逐项同款（同类名/同几何），同样无可见文件名；
//   ④ 归属与移除：移除整条引用 ⇒ 其归属附件组一并消失；移除单件 ⇒ 只删这一件
//      （其他引用、其他件、用户自己的直接附件零变化），且发送载荷 `refs[].content.
//      attachments` 与删除后的数据面逐项一致；
//   ⑤ 桌面 1280×800 与手机 375×812（body.mobile-layer）两档同交付。
//
// 宿主 = tests/fixtures/quote-message/harness.html（真模块：chat.js / msgQuote.js /
// reference.js / input.js；真 pendingAttachments + 真发送装帧链），无 stub、无打包。

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/quote-message/harness.html';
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
  return { context, page, pageErrors };
}

const settle = (page) => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

/** 引用一条**带附件**的被引消息（真 chatMessageRefInput → 真引用态 → 真渲染）。
 *
 *  正文腿（2026-12-13 附件-only 引用批）：本条 = **带实质正文**的消息引用 ⇒ 胶囊照旧
 *  在上（附件-only 引用的形态由下方 ['附件-only 引用'] 组单独立判据）。 */
async function quoteWithAtts(page, { msgId = 'cm-atts-1', extraQuotes = [] } = {}) {
  const d = {
    kind: 'text',
    text: '这条消息带两件附件：一张照片和一份报告',
    messageId: msgId,
    senderRole: 'user',
    senderName: '我',
    attachments: [
      { type: 'image', name: 'photo.png', path: '/tmp/photo.png', preview: TINY_PNG },
      { type: 'file', name: '季度报告.pdf', path: '/tmp/季度报告.pdf' },
    ],
  };
  await page.evaluate((arg) => window.__startQuoteDirect(arg), d);
  for (const q of extraQuotes) await page.evaluate((arg) => window.__startQuoteDirect(arg), q);
  await settle(page);
}

/** 塞一枚用户自己的直接附件（非引用件）—— 「不串位」的对照面。 */
async function attachDirect(page, names = ['我自己的-草稿.pdf']) {
  for (const n of names) await page.evaluate((name) => window.__attachPlainFile(name), n);
  await settle(page);
}

test.describe('统一引用/附件面 — 桌面', () => {
  test('① 直接附件 = 纯缩略图 / 类型图标，无可见文件名（名字只在 title/aria）', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.evaluate((png) => {
        // 图片档：与真实图片附件同数据形状（preview = data: 缩略源）
        // 直接改用真实渲染入口（list 与 pendingAttachments 同一份）
        window.__attachPlainFile('季度报告.pdf');
        return png;
      }, TINY_PNG);
      await page.evaluate(async (png) => {
        const m = await import('/src/main/resources/web/js/chat.js');
        const view = (await import('/src/main/resources/web/js/chatView.js')).chatViews.primary;
        view.pendingAttachments.unshift({
          type: 'image', name: 'photo.png', mimeType: 'image/png', preview: png, size: 68,
        });
        m.renderAttachmentPreview({ attPreviewEl: view.dom.attPreview, attachments: view.pendingAttachments });
      }, TINY_PNG);
      await settle(page);

      const state = await page.evaluate(() => window.__composerFaceState());
      expect(state.direct.length, '两枚直接附件在场').toBe(2);
      const thumb = state.direct.find(d => d.kind === 'thumb');
      const fileChip = state.direct.find(d => d.kind === 'file-icon');
      expect(thumb, '图片附件 = 缩略图档').toBeTruthy();
      expect(thumb.thumbLoaded, '图片档是真缩略帧（img.att-thumb）').toBe(true);
      expect(thumb.text, '图片档无可见文字').toBe('');
      expect(thumb.title, '缩略图的文件名只进 title').toBe('photo.png');
      expect(fileChip, '非图片附件 = 类型图标档').toBeTruthy();
      expect(fileChip.cls, '类型图标档类名单源（.att-file.is-icon）').toContain('is-icon');
      expect(fileChip.text.includes('季度报告.pdf'), '文件名不上屏').toBe(false);
      expect(fileChip.text.length, '面上只留扩展名色块文字').toBeGreaterThan(0);
      expect(fileChip.title, 'hover 仍可读全名').toBe('季度报告.pdf');
      expect(fileChip.aria, '读屏仍可读全名').toBe('季度报告.pdf');
      expect(fileChip.rect.width, '类型图标档 = 28px 图标盒（与缩略图同档）').toBeLessThanOrEqual(30);
      expect(fileChip.rect.height).toBeLessThanOrEqual(30);
      expect(state.hostText.includes('季度报告.pdf'), '整条带可见文本不含任何文件名').toBe(false);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('③④ 引用胶囊在上 + 归属附件独立成组（同款缩略/图标、无文件名），单件移除与整条移除语义正确', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await quoteWithAtts(page);
      await attachDirect(page);
      await settle(page);

      const s0 = await page.evaluate(() => window.__composerFaceState());
      expect(s0.bundles.length, '一条引用 bundle 在场').toBe(1);
      const b0 = s0.bundles[0];
      expect(b0.refType).toBe('chat-message');
      expect(b0.hasAtss, '带附件 ⇒ 成组档').toBe(true);
      expect(b0.capsule, '引用胶囊在场').toBeTruthy();
      expect(b0.capsule.hasRemove, '胶囊自带 ✕').toBe(true);
      expect(b0.groupRole, '附件组是独立组（role=group）').toBe('group');
      expect(b0.groupAria.length, '组的可访问名在场').toBeGreaterThan(0);
      expect(b0.capsuleAboveGroup, '排列定案：引用胶囊在上').toBe(true);
      expect(b0.groupBelowCapsuleInDom, '组在胶囊之后的 DOM 序（独立成组）').toBe(true);
      expect(b0.chips.length, '被引消息的两件附件都成组在场').toBe(2);
      const qThumb = b0.chips[0];
      const qFile = b0.chips[1];
      expect(qThumb.kind, '被引图片 = 缩略图档').toBe('thumb');
      expect(qThumb.thumbLoaded, '被引图片是真缩略帧').toBe(true);
      expect(qThumb.text, '被引图片无可见文字').toBe('');
      expect(qFile.kind, '被引文件 = 类型图标档').toBe('file-icon');
      expect(qFile.text.includes('季度报告.pdf'), '被引文件名不上屏').toBe(false);
      expect(qFile.title, '被引文件名只进 title').toBe('季度报告.pdf');
      // 与直接附件同款（同渲染 helper / 同类名 / 同几何）。`att-quote-att` 是组内
      // 件的位置标记（测试/样式锚点），不参与形态档判定。
      const directFile = s0.direct.find(d => d.kind === 'file-icon');
      const baseCls = (c) => c.split(' ').filter(x => x !== 'att-quote-att').join(' ');
      expect(baseCls(qFile.cls)).toBe(baseCls(directFile.cls));
      expect({ w: qFile.rect.width, h: qFile.rect.height })
        .toEqual({ w: directFile.rect.width, h: directFile.rect.height });
      expect(s0.hostText.includes('季度报告.pdf'), '胶囊正文里没有附件名').toBe(false);
      expect(pageErrors).toEqual([]);

      // ── ④-a 单件移除：只删这一件 ──
      const afterOne = await page.evaluate(() => window.__removeQuotedAtt(0, 1));
      expect(afterOne.ok).toBe(true);
      expect(afterOne.quotes.length, '引用牌本身还在（单件移除 ≠ 删引用）').toBe(1);
      expect(afterOne.quotes[0].atts.map(a => a.name), '该引用只剩图片一件').toEqual(['photo.png']);
      expect(afterOne.direct, '用户自己的直接附件零变化').toEqual(['我自己的-草稿.pdf']);
      const s1 = await page.evaluate(() => window.__composerFaceState());
      expect(s1.bundles[0].chips.length, 'DOM 组内只剩一件').toBe(1);
      expect(s1.bundles[0].chips[0].kind).toBe('thumb');

      // ── ④-b 发送载荷：refs[].content.attachments 与删除后的数据面逐项一致 ──
      const sent = await page.evaluate(() => window.__sendWithQuotePayload('带引用正文'));
      expect(Array.isArray(sent.refs), '发送帧带 refs').toBe(true);
      expect(sent.refs.length).toBe(1);
      const wireAtts = sent.refs[0].content && sent.refs[0].content.attachments;
      expect(wireAtts.map(a => a.name), '载荷只带幸存的那一件（不串位、不复活已删件）')
        .toEqual(['photo.png']);
      expect(sent.quoteLeft, '发送后引用态被消费').toBe(0);
    } finally {
      await context.close();
    }
  });

  test('④-c 移除整条引用 ⇒ 其归属附件组一并清理，且不触碰其他引用/直接附件', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await quoteWithAtts(page, {
        msgId: 'cm-atts-A',
        extraQuotes: [{
          kind: 'text',
          text: '第二张图表的消息',
          messageId: 'cm-atts-B', senderRole: 'user', senderName: '我',
          attachments: [{ type: 'image', name: 'chart.png', path: '/tmp/chart.png', preview: TINY_PNG }],
        }],
      });
      await attachDirect(page);
      await settle(page);

      const before = await page.evaluate(() => ({
        quotes: window.__pendingQuoteAtts(),
        face: window.__composerFaceState(),
      }));
      expect(before.quotes.length, '两条引用在场').toBe(2);
      expect(before.face.bundles[0].chips.length).toBe(2);
      expect(before.face.bundles[1].chips.length).toBe(1);
      // ≥2 条 ⇒ 紧凑图标胶囊（多选引用批既有档），本条不翻转该语义
      expect(before.face.bundles.every(b => b.capsule.compact), '≥2 条 ⇒ 全部紧凑胶囊').toBe(true);

      // 删第 2 条引用（✕ 在胶囊上）
      const removed = await page.evaluate(() => window.__removeChip(1));
      expect(removed.ok).toBe(true);
      await settle(page);
      const after = await page.evaluate(() => ({
        quotes: window.__pendingQuoteAtts(),
        face: window.__composerFaceState(),
        pendingQuotes: window.__pendingQuoteCount(),
        direct: window.__pendingDirectNames(),
      }));
      expect(after.pendingQuotes, '只剩一条引用').toBe(1);
      expect(after.quotes[0].messageId, '幸存者 = 第 1 条（顺序未串位）').toBe('cm-atts-A');
      expect(after.quotes[0].atts.map(a => a.name), '第 1 条的归属附件完整保留').toEqual(['photo.png', '季度报告.pdf']);
      expect(after.face.bundles.length, 'DOM 只剩一条 bundle').toBe(1);
      expect(after.face.bundles[0].chips.length, '被删引用的附件组随引用一起消失').toBe(2);
      expect(after.direct, '直接附件零变化').toEqual(['我自己的-草稿.pdf']);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('⑤ 桌面实拍：引用胶囊 + 独立成组引用附件 + 直接附件（明/暗）', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await quoteWithAtts(page);
      await attachDirect(page, ['我自己的-草稿.pdf', '我自己的-备注.txt']);
      await page.evaluate(async (png) => {
        const m = await import('/src/main/resources/web/js/chat.js');
        const view = (await import('/src/main/resources/web/js/chatView.js')).chatViews.primary;
        view.pendingAttachments.push({ type: 'image', name: 'desk.png', mimeType: 'image/png', preview: png, size: 68 });
        m.renderAttachmentPreview({ attPreviewEl: view.dom.attPreview, attachments: view.pendingAttachments });
      }, TINY_PNG);
      await settle(page);
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(220);
        const shot = path.join(EVIDENCE_DIR, `spec-desktop-${scheme}.png`);
        await page.locator('#input-bar').screenshot({ path: shot });
        expect(fs.statSync(shot).size, `${scheme} 截图非空`).toBeGreaterThan(2000);
      }
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

test.describe('统一引用/附件面 — 手机层', () => {
  test('⑤ 手机 375×812：同一形态（胶囊在上/组在下、无文件名、触控达标、无横向溢出）+ 实拍', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, {
      viewport: { width: 375, height: 812 }, hasTouch: true, mobileLayer: true,
    });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await quoteWithAtts(page);
      await attachDirect(page, ['我自己的-草稿.pdf']);
      await settle(page);

      const s = await page.evaluate(() => window.__composerFaceState());
      expect(s.bundles.length).toBe(1);
      const b = s.bundles[0];
      expect(b.capsuleAboveGroup, '手机层同样「胶囊在上」').toBe(true);
      expect(b.chips.length).toBe(2);
      expect(b.chips[0].kind).toBe('thumb');
      expect(b.chips[1].kind, '手机层文件附件 = 类型图标档（同一组件）').toBe('file-icon');
      expect(b.chips[1].text.includes('季度报告.pdf'), '手机层同样不显示文件名').toBe(false);
      expect(s.hostText.includes('季度报告.pdf')).toBe(false);
      // 触控标准：手机层胶囊与类型图标 chip ≥40（--mtap 档）；图片缩略帧保持既有
      // 28px 视觉档（触控热区由 ✕ 与宿主扩张承担，本条不改既有尺度）。
      expect(b.capsule.rect.height, '手机层引用胶囊触控达标').toBeGreaterThanOrEqual(40);
      for (const chip of b.chips) {
        expect(chip.rect.height, `手机层 ${chip.kind} 高度不低于既有档`)
          .toBeGreaterThanOrEqual(chip.kind === 'thumb' ? 28 : 40);
      }
      expect(s.hostScrollX, '条带无横向溢出').toBe(false);

      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(220);
        const shot = path.join(EVIDENCE_DIR, `spec-mobile-${scheme}.png`);
        await page.locator('#input-bar').screenshot({ path: shot });
        expect(fs.statSync(shot).size, `${scheme} 手机截图非空`).toBeGreaterThan(2000);
      }
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('⑤ 手机层单件移除与整条移除同样不串位', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, {
      viewport: { width: 375, height: 812 }, hasTouch: true, mobileLayer: true,
    });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await quoteWithAtts(page);
      await attachDirect(page, ['我自己的-草稿.pdf']);
      await settle(page);
      const one = await page.evaluate(() => window.__removeQuotedAtt(0, 0));
      expect(one.ok).toBe(true);
      expect(one.quotes[0].atts.map(a => a.name)).toEqual(['季度报告.pdf']);
      expect(one.direct).toEqual(['我自己的-草稿.pdf']);
      const whole = await page.evaluate(() => window.__removeChip(0));
      expect(whole.ok).toBe(true);
      expect(whole.left, '整条引用被移除').toBe(0);
      const tail = await page.evaluate(() => ({
        face: window.__composerFaceState(), direct: window.__pendingDirectNames(),
      }));
      expect(tail.face.bundles.length, '组随引用一起消失').toBe(0);
      expect(tail.direct, '直接附件不受引用移除影响').toEqual(['我自己的-草稿.pdf']);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

/* ══ 附件-only 引用：只留下方图标块（附件-only 引用批 2026-12-13）════════════════
 * 作者令逐字（附实拍 757759937586000_IMG_2531.png）：「不需要有两行显示，只需要保留
 * 下面的图标，去掉上面那行文字即可。」
 *
 * 机械判据（每条都可直接从 DOM/数据面读数）：
 *   ① 附件-only 引用（纯文件/纯媒体消息、正文为空或只剩 `[文件] …`/`[图片] …` 占位
 *      摘要）⇒ 第一行**零胶囊**，第二行图标块照旧在场（缩略图/类型图标同款）；
 *   ② 图标块上的 ✕ = **唯一**移除面 ⇒ 必须整条清掉引用态（数据面 / DOM / 发送帧
 *      三处都不留僵尸 quote）；
 *   ③ 无多余空高：空的第一行 0 高、图标块与条带顶缘齐平（不留 10/13px 胶囊净空）；
 *   ④ 纯文字消息引用（以及带实质正文的引用）不受影响：胶囊照旧在上。 */
const fileOnlyQuote = (msgId = 'cm-file-only', name = '校园服务现状调查.md') => ({
  kind: 'file',
  fileName: name,
  messageId: msgId,
  senderRole: 'tool',
  senderName: 'Spider',
  attachments: [{ type: 'file', name, path: `/tmp/${name}` }],
});

test.describe('附件-only 引用 — 只留图标块（桌面）', () => {
  test('① 纯文件消息引用：零文字胶囊、只留图标块，且无空高残留', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate((d) => window.__startQuoteDirect(d), fileOnlyQuote());
      await settle(page);

      const s = await page.evaluate(() => window.__composerFaceState());
      expect(s.capsules.length, '① 上方文字引用行不再渲染').toBe(0);
      expect(s.groups.length, '归属附件组仍在（第二行）').toBe(1);
      expect(s.items.length, '图标块照旧在场').toBe(1);
      expect(s.items[0].kind, '纯文件 ⇒ 类型图标块').toBe('file-icon');
      expect(s.items[0].inGroup.refType, '归属 = 该条引用').toBe('chat-message');
      // 「Spider：[文件] 校…」这行文字整体不在场（含占位词与发送者名）。
      expect(s.hostText.includes('[文件]'), '宿主可见文本里没有占位摘要').toBe(false);
      expect(s.hostText.includes('Spider'), '宿主可见文本里没有发送者名').toBe(false);
      expect(s.hostText.includes('校园服务现状调查.md'), '文件名仍不上屏（只进 title/aria）').toBe(false);
      expect(s.items[0].title, 'hover 仍可读全名').toBe('校园服务现状调查.md');
      // ③ 无多余空高：空第一行 0 高，图标块与条带顶缘齐平。
      expect(s.rows.quotes.height, '第一行为空 ⇒ 零高度').toBe(0);
      expect(s.items[0].rect.top - s.host.top, '图标块与条带顶缘齐平（无胶囊净空）')
        .toBeLessThanOrEqual(2);
      const st = await page.evaluate(() => ({
        count: window.__pendingQuoteCount(),
        hostHeight: document.getElementById('attachment-preview').getBoundingClientRect().height,
        iconHeight: (window.__composerFaceState().items[0] || {}).rect.height,
      }));
      expect(st.count, '引用态本身在场').toBe(1);
      expect(st.hostHeight - st.iconHeight, '条带高度 = 图标块高度（不再叠一行文字的高）')
        .toBeLessThanOrEqual(6);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('② 图标块 ✕ = 整条清空（数据面/DOM/发送帧三处都不留僵尸引用）', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate((d) => window.__startQuoteDirect(d), fileOnlyQuote('cm-file-only-x'));
      await settle(page);
      const clicked = await page.evaluate(() => window.__removeQuotedAtt(0, 0));
      expect(clicked.ok, '图标块上有可点的 ✕').toBe(true);
      expect(clicked.quotes.length, '数据面：引用整条清空').toBe(0);
      const after = await page.evaluate(() => ({
        face: window.__composerFaceState(),
        pending: window.__pendingQuoteCount(),
        atts: window.__pendingQuoteAtts(),
      }));
      expect(after.pending, '引用态归零').toBe(0);
      expect(after.atts).toEqual([]);
      expect(after.face.capsules.length, 'DOM 无残留胶囊').toBe(0);
      expect(after.face.items.length, 'DOM 无残留图标块').toBe(0);
      // 发送帧：不得带出已删除的引用。
      const sent = await page.evaluate(() => window.__sendWithQuotePayload('删掉引用后的正文'));
      expect(sent.refs, '发送载荷无 refs（僵尸引用不会随消息出站）').toBeNull();
      expect(sent.quoteLeft).toBe(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('① 纯图片消息引用：零文字胶囊、只留缩略块', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate((d) => window.__startQuoteDirect(d), {
        kind: 'image',
        fileName: 'photo.png',
        messageId: 'cm-img-only',
        senderRole: 'user',
        senderName: '我',
        attachments: [{ type: 'image', name: 'photo.png', path: '/tmp/photo.png', preview: TINY_PNG }],
      });
      await settle(page);
      const s = await page.evaluate(() => window.__composerFaceState());
      expect(s.capsules.length, '纯图片引用 ⇒ 无文字胶囊').toBe(0);
      expect(s.items.length, '缩略块在场').toBe(1);
      expect(s.items[0].kind, '图片 ⇒ 真缩略帧').toBe('thumb');
      const thumbSrc = await page.evaluate(() => {
        const img = document.querySelector('#attachment-preview .att-quote-atts img.att-thumb');
        return img ? String(img.getAttribute('src') || '') : '';
      });
      expect(thumbSrc.startsWith('data:image/'), '缩略帧是真缩略源（非字形兜底）').toBe(true);
      expect(s.rows.quotes.height).toBe(0);
      expect(s.items[0].rect.top - s.host.top, '无胶囊净空').toBeLessThanOrEqual(2);
      const click = await page.evaluate(() => window.__removeQuotedAtt(0, 0));
      expect(click.quotes.length, '✕ 整条清空').toBe(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('④ 纯文字消息引用不受破坏：胶囊照旧在上、无附件行', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate((d) => window.__startQuoteDirect(d), {
        kind: 'text',
        text: '纯文字消息：这条没有任何附件',
        messageId: 'cm-text-only',
        senderRole: 'user',
        senderName: '我',
      });
      await settle(page);
      const s = await page.evaluate(() => window.__composerFaceState());
      expect(s.capsules.length, '文字引用 ⇒ 胶囊照旧').toBe(1);
      expect(s.capsules[0].text, '胶囊里是正文摘要').toContain('纯文字消息');
      expect(s.capsules[0].hasRemove, '胶囊自带 ✕').toBe(true);
      expect(s.capsules[0].rect.height, '胶囊有真实高度').toBeGreaterThan(10);
      expect(s.items.length, '无归属附件 ⇒ 无图标块').toBe(0);
      expect(!s.rows.atts || s.rows.atts.height === 0, '空附件行不占高').toBe(true);
      const removed = await page.evaluate(() => window.__removeChip(0));
      expect(removed.left, '文字引用照旧可整条移除').toBe(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('⑤ 多件附件-only 引用：逐件精准移除，末件移除时整条退场（无僵尸）', async ({ browser }) => {
    const { context, page, pageErrors } = await openHarness(browser, { viewport: { width: 1280, height: 800 } });
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate((d) => window.__startQuoteDirect(d), {
        kind: 'file',
        fileName: '调研附件.md',
        messageId: 'cm-multi-att',
        senderRole: 'tool',
        senderName: 'Spider',
        attachments: [
          { type: 'file', name: '调研附件.md', path: '/tmp/调研附件.md' },
          { type: 'file', name: '补充材料.pdf', path: '/tmp/补充材料.pdf' },
        ],
      });
      await settle(page);
      let s = await page.evaluate(() => window.__composerFaceState());
      expect(s.capsules.length, '无正文 ⇒ 无胶囊').toBe(0);
      expect(s.items.length, '两件图标块').toBe(2);
      const one = await page.evaluate(() => window.__removeQuotedAtt(0, 1));
      expect(one.quotes.length, '还有 1 件 ⇒ 引用仍在').toBe(1);
      expect(one.quotes[0].atts.map((a) => a.name), '只删被点的那一件').toEqual(['调研附件.md']);
      s = await page.evaluate(() => window.__composerFaceState());
      expect(s.items.length, 'DOM 组内只剩一件').toBe(1);
      expect(s.capsules.length, '仍无胶囊').toBe(0);
      const last = await page.evaluate(() => window.__removeQuotedAtt(0, 0));
      expect(last.quotes.length, '末件移除 ⇒ 整条引用一起退场').toBe(0);
      const tail = await page.evaluate(() => ({
        face: window.__composerFaceState(), pending: window.__pendingQuoteCount(),
      }));
      expect(tail.pending).toBe(0);
      expect(tail.face.items.length).toBe(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

test.describe('附件-only 引用 — 手机层（明/暗同形态）', () => {
  for (const scheme of ['light', 'dark']) {
    test(`手机 375×812 ${scheme}：零文字胶囊、只留图标块、✕ 整条清空`, async ({ browser }) => {
      const { context, page, pageErrors } = await openHarness(browser, {
        viewport: { width: 375, height: 812 }, hasTouch: true, mobileLayer: true,
      });
      try {
        await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: scheme });
        await page.evaluate((d) => window.__startQuoteDirect(d), fileOnlyQuote(`cm-mobile-${scheme}`));
        await settle(page);
        const s = await page.evaluate(() => window.__composerFaceState());
        expect(s.capsules.length, `${scheme}：手机层同样不渲染文字胶囊`).toBe(0);
        expect(s.items.length, `${scheme}：图标块在场`).toBe(1);
        expect(s.items[0].kind).toBe('file-icon');
        expect(s.hostText.includes('[文件]'), `${scheme}：无占位摘要文本`).toBe(false);
        expect(s.rows.quotes.height, `${scheme}：第一行零高度`).toBe(0);
        expect(s.items[0].rect.top - s.host.top, `${scheme}：无胶囊净空（不留 13px 空高）`)
          .toBeLessThanOrEqual(2);
        expect(s.hostScrollX, `${scheme}：无横向溢出`).toBe(false);
        expect(s.items[0].rect.height, `${scheme}：手机层图标块达到触控档`).toBeGreaterThanOrEqual(40);
        const click = await page.evaluate(() => window.__removeQuotedAtt(0, 0));
        expect(click.ok).toBe(true);
        expect(click.quotes.length, `${scheme}：✕ 整条清空`).toBe(0);
        const tail = await page.evaluate(() => window.__composerFaceState());
        expect(tail.capsules.length).toBe(0);
        expect(tail.items.length).toBe(0);
        expect(pageErrors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});

/* ══ 几何硬门（作者验收打回 2026-12-12 返修，逐条落成机械判据）══════════════════
 * ①「图标大小都不统一」 ⇒ 缩略帧与文件类型图标项**严格等宽等高**（差 ≤1px）；
 * ②「不在同一行」 ⇒ 第二行所有附件项 top/bottom 偏差 ≤1px（同排、同基线）；
 * ③「重复显示」 ⇒ 引用胶囊内**零缩略图**（被引附件只在第二行各出一件）；
 * ④「× 角标压盖」 ⇒ 任一 ✕ 盒与其它附件项盒、与第一行任一胶囊盒**零交叠**。
 * 四端四态全测：桌面/手机 × 亮/暗（colorScheme 只影响配色，几何同一份声明，仍逐态验）。 */
const boxInter = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);

async function assertStripGeometry(page, label) {
  const st = await page.evaluate(() => window.__composerFaceState());
  const items = st.items;
  expect(items.length, `${label}：第二行至少 2 件附件`).toBeGreaterThanOrEqual(2);
  const thumb = items.find(i => i.kind === 'thumb');
  const fileIcon = items.find(i => i.kind === 'file-icon');
  expect(thumb, `${label}：图片缩略帧在场`).toBeTruthy();
  expect(fileIcon, `${label}：文件类型图标在场`).toBeTruthy();
  // ① 等宽等高（作者判据字面：Math.abs(imgBox.w - fileBox.w) <= 1 && h 同）。
  expect(Math.abs(thumb.rect.width - fileIcon.rect.width), `${label}：缩略帧与图标等宽 ≤1px`)
    .toBeLessThanOrEqual(1);
  expect(Math.abs(thumb.rect.height - fileIcon.rect.height), `${label}：缩略帧与图标等高 ≤1px`)
    .toBeLessThanOrEqual(1);
  // ② 同排：所有附件项 top/bottom 偏差 ≤1px。
  const tops = items.map(i => i.rect.top);
  const bottoms = items.map(i => i.rect.bottom);
  expect(Math.max(...tops) - Math.min(...tops), `${label}：第二行所有附件项 top 偏差 ≤1px`)
    .toBeLessThanOrEqual(1);
  expect(Math.max(...bottoms) - Math.min(...bottoms), `${label}：第二行所有附件项 bottom 偏差 ≤1px`)
    .toBeLessThanOrEqual(1);
  // ③ 胶囊零缩略图（同一件不得在胶囊与附件行各渲染一次）。
  for (const [i, cap] of st.capsules.entries()) {
    expect(cap.hasThumb, `${label}：第 ${i + 1} 条胶囊内无缩略图（不重复渲染）`).toBe(false);
  }
  // ④ ✕ 零碰撞：角标 vs 其它附件项、vs 任一胶囊。
  const hits = [];
  items.forEach((a, i) => items.forEach((b, j) => {
    if (i !== j && a.badge && boxInter(a.badge, b.rect)) hits.push(`✕#${i + 1}×附件#${j + 1}`);
  }));
  st.capsules.forEach((c, ci) => items.forEach((b, j) => {
    if (b.badge && boxInter(b.badge, c.rect)) hits.push(`✕#${j + 1}×胶囊#${ci + 1}`);
  }));
  expect(hits, `${label}：✕ 角标零压盖`).toEqual([]);
  // 条带不横向溢出（两行结构不得把条带撑出容器）。
  expect(st.hostScrollX, `${label}：条带零横向溢出`).toBe(false);
  // 实测读数带出，便于报告逐值引用。
  return { w: thumb.rect.width, h: thumb.rect.height, badge: items[0].badge, top: tops[0] };
}

test.describe('几何硬门 — 双端 × 明暗（返修 2026-12-12）', () => {
  for (const [name, viewport, mobileLayer, hasTouch] of [
    ['桌面 1280×800', { width: 1280, height: 800 }, false, false],
    ['手机 375×812', { width: 375, height: 812 }, true, true],
  ]) {
    test(`${name}：等宽等高 ≤1px / 同排 ≤1px / ✕ 零碰撞 / 胶囊零缩略图`, async ({ browser }) => {
      for (const scheme of ['light', 'dark']) {
        const { context, page, pageErrors } = await openHarness(browser, { viewport, hasTouch, mobileLayer });
        try {
          await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: scheme });
          await quoteWithAtts(page);
          await attachDirect(page, ['我自己的-草稿.pdf']);
          // 第二个直接图片件（跨类型对照：图片档与文件档在同一行）
          await page.evaluate(() => window.__attachPlainImage('my-photo.png'));
          await settle(page);
          const r = await assertStripGeometry(page, `${name}/${scheme}`);
          console.log(`[geom] ${name}/${scheme}: face=${r.w}×${r.h} badge=${r.badge.width}×${r.badge.height} top=${r.top}`);
          expect(pageErrors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    });
  }
});
