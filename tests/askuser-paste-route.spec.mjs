// askuser-paste-route.spec.mjs — #5181：粘贴/附件按落点路由 + AskUser 附件与主会话同款。
//
// 断言面：
//   R1 焦点在 AskUser 卡输入区粘贴图片 → 归 AskUser，主输入框零附件
//   R2 paste 事件 target=body（Safari/移动端）但焦点在 AskUser 附件区 → 仍归 AskUser
//   R3 paste 事件 target=body、无焦点但选区锚点在 AskUser 卡内 → 仍归 AskUser
//   R4 焦点在主会话 #input 粘贴图片 → 归主输入框，AskUser 零附件
//   R5 拖放文件到 AskUser 卡 → 归 AskUser，主输入框零附件
//   S1 AskUser 附件 chip 与主会话 composer 附件 chip 同组件同视觉几何（.att-strip-atts /
//      .att-thumb / .att-file.is-icon / .att-remove 12px）
//
// Run: npx playwright test tests/askuser-paste-route.spec.mjs

import { test, expect } from '@playwright/test';
import { createSession } from '../scripts/lib/visual-harness.mjs';

const SID = 'ask5181-root';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');

async function session(browser) {
  const s = await createSession(browser, {
    width: 1280,
    height: 900,
    colorScheme: 'light',
    apiStubs: {
      '/api/askuser/attachments': {
        body: { ok: true, path: '/tmp/ask5181/upload.bin', sha256: 'deadbeef', seq: 1, mime: 'application/octet-stream' },
      },
      '/api/uploads/single': {
        body: { ok: true, path: '/tmp/main5181/upload.bin', size: PNG.length, sha256: 'deadbeef' },
      },
    },
  });
  await s.page.addInitScript(() => { try { localStorage.setItem('stand_sw', '0'); } catch { /* ignore */ } });
  return s;
}

async function boot(s) {
  const { page, frame } = s;
  await page.goto('http://localhost:8380/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__wsMock, null, { timeout: 20000 });
  await page.evaluate(() => {
    window.__wsMock.readyState = 1;
    if (window.__wsMock.onopen) window.__wsMock.onopen();
  });
  await page.waitForTimeout(250);
  await frame({
    type: 'sessionList', sessionId: SID, activeId: SID, folders: [],
    sessions: [{ id: SID, name: 'Nebula', agentName: 'Nebula' }],
  });
  await frame({
    type: 'configData',
    config: JSON.stringify({ llm: { providers: {} }, features: {} }),
    configured: true, onboarding: 'done',
  });
  await frame({ type: 'historyPage', sessionId: SID, messages: [], hasMore: false, offset: 0 });
  await page.waitForSelector('#input', { timeout: 20000 });
  await page.waitForTimeout(400);
}

async function mountCard(s, rid) {
  await s.frame({
    type: 'askUser',
    sessionId: SID,
    items: [{ question: 'Where should this pasted image go?' }],
    requestId: rid,
    agentName: 'Nebula',
  });
  const card = s.page.locator('.option-box').last();
  await expect(card.locator('.ask-answer-attach-zone')).toBeVisible();
  return card;
}

const mainPending = (page) => page.evaluate(async () =>
  (await import('/js/chatView.js')).activeView.pendingAttachments.map((a) => a.name));
const askChips = (page) => page.locator('.ask-answer-attach-chip');

/** Dispatch a clipboard paste carrying one PNG at the given target/fallback mode. */
async function pastePng(page, mode, selector) {
  await page.evaluate(({ mode, selector, b64 }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    const el = selector ? document.querySelector(selector) : null;
    const ev = () => new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    if (mode === 'element') {
      el.focus();
      el.dispatchEvent(ev());
    } else if (mode === 'body-with-focus') {
      el.focus();
      document.body.dispatchEvent(ev());
    } else if (mode === 'body-with-selection') {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      const q = document.querySelector(`${selector} .option-q`);
      const range = document.createRange();
      range.selectNodeContents(q);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.body.dispatchEvent(ev());
    }
  }, { mode, selector, b64: PNG.toString('base64') });
}

test.describe('AskUser paste routing (#5181)', () => {
  test('R1 focus inside AskUser text input → image lands on the card, not the main composer', async ({ browser }) => {
    const s = await session(browser);
    const { page } = s;
    try {
      await boot(s);
      await mountCard(s, 'req-r1');
      await pastePng(page, 'element', '.option-box .option-custom-input');
      await expect(askChips(page)).toHaveCount(1);
      await expect(askChips(page).first()).toHaveAttribute('data-upload-state', 'done');
      expect(await mainPending(page)).toEqual([]);
      await expect(page.locator('#attachment-preview > *')).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('R2 Safari/mobile body-target paste with focus in AskUser attach zone → still AskUser', async ({ browser }) => {
    const s = await session(browser);
    const { page } = s;
    try {
      await boot(s);
      await mountCard(s, 'req-r2');
      await pastePng(page, 'body-with-focus', '.option-box .ask-answer-attach-empty');
      await expect(askChips(page)).toHaveCount(1);
      await expect(askChips(page).first()).toHaveAttribute('data-upload-state', 'done');
      expect(await mainPending(page)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('R3 body-target paste with selection anchor inside AskUser card → still AskUser', async ({ browser }) => {
    const s = await session(browser);
    const { page } = s;
    try {
      await boot(s);
      await mountCard(s, 'req-r3');
      await pastePng(page, 'body-with-selection', '.option-box');
      await expect(askChips(page)).toHaveCount(1);
      await expect(askChips(page).first()).toHaveAttribute('data-upload-state', 'done');
      expect(await mainPending(page)).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('R4 focus in main composer → image lands in main composer, AskUser stays empty', async ({ browser }) => {
    const s = await session(browser);
    const { page } = s;
    try {
      await boot(s);
      await mountCard(s, 'req-r4');
      await pastePng(page, 'element', '#input');
      await expect.poll(() => mainPending(page)).toEqual(['pasted.png']);
      await expect(page.locator('#attachment-preview .att-thumb')).toHaveCount(1);
      await expect(askChips(page)).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('R5 dropping files onto the AskUser card stays with the card (main composer untouched)', async ({ browser }) => {
    const s = await session(browser);
    const { page } = s;
    try {
      await boot(s);
      const card = await mountCard(s, 'req-r5');
      await card.evaluate((box, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
        const target = box.querySelector('.ask-answer-attach-empty');
        for (const type of ['dragenter', 'dragover', 'drop']) {
          target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
        }
      }, PNG.toString('base64'));
      await expect(askChips(page)).toHaveCount(1);
      await expect(askChips(page).first()).toHaveAttribute('data-upload-state', 'done');
      expect(await mainPending(page)).toEqual([]);
    } finally {
      await s.close();
    }
  });
});

test.describe('AskUser attachment style parity (#5181)', () => {
  test('S1 AskUser live chips reuse the composer face, strip geometry and remove badge', async ({ browser }) => {
    const s = await session(browser);
    const { page } = s;
    try {
      await boot(s);
      const card = await mountCard(s, 'req-s1');
      const files = [
        { name: 'pasted.png', mimeType: 'image/png', buffer: PNG },
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes body') },
      ];
      const askChooser = page.waitForEvent('filechooser');
      await card.locator('.ask-answer-attach-empty').click();
      await (await askChooser).setFiles(files);
      await expect(askChips(page)).toHaveCount(2);
      await expect(card.locator('.ask-answer-attach-chip[data-upload-state="done"]')).toHaveCount(2);

      const mainChooser = page.waitForEvent('filechooser');
      await page.locator('#attach-btn').click();
      await (await mainChooser).setFiles(files);
      await expect(page.locator('#attachment-preview .att-thumb')).toHaveCount(1);
      await expect(page.locator('#attachment-preview .att-file.is-icon')).toHaveCount(1);

      const read = await page.evaluate(() => {
        const rect = (el) => {
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { w: +b.width.toFixed(1), h: +b.height.toFixed(1) };
        };
        const css = (el, prop) => (el ? getComputedStyle(el)[prop] : null);
        const askStrip = document.querySelector('.ask-answer-attach-chips');
        const askChips = document.querySelectorAll('.ask-answer-attach-chip');
        const askImg = askStrip.querySelector('.att-thumb-wrap');
        const askFile = askStrip.querySelector('.att-file');
        const askRm = askStrip.querySelector('.att-remove');
        const mainStrip = document.querySelector('#attachment-preview .att-strip-atts');
        const mainImg = document.querySelector('#attachment-preview .att-thumb-wrap');
        const mainFile = document.querySelector('#attachment-preview .att-file');
        const mainRm = document.querySelector('#attachment-preview .att-remove');
        return {
          askChipCount: askChips.length,
          askStripClass: askStrip ? askStrip.className : '',
          askImgClass: askImg ? askImg.className : '',
          askFileClass: askFile ? askFile.className : '',
          askHasFileName: !!askStrip.querySelector('.att-file-name'),
          askImgBox: rect(askImg),
          mainImgBox: rect(mainImg),
          askFaceVar: css(askStrip, 'getPropertyValue') ? getComputedStyle(askStrip).getPropertyValue('--att-face-size').trim() : '',
          mainFaceVar: mainStrip ? getComputedStyle(mainStrip).getPropertyValue('--att-face-size').trim() : '',
          askGap: css(askStrip, 'columnGap'),
          mainGap: css(mainStrip, 'columnGap'),
          askRmClass: askRm ? askRm.className : '',
          askRmW: css(askRm, 'width'),
          mainRmW: css(mainRm, 'width'),
          askFileIcon: askStrip.querySelector('.att-file-icon')?.textContent || '',
          mainFileIcon: document.querySelector('#attachment-preview .att-file-icon')?.textContent || '',
          askOverflowX: askStrip.scrollWidth - askStrip.clientWidth,
        };
      });

      expect(read.askChipCount).toBe(2);
      // 同一组件：容器=composer 附件条基座；图片=.att-thumb-wrap/.att-thumb；文件=.att-file.is-icon
      expect(read.askStripClass).toContain('att-strip-atts');
      expect(read.askImgClass).toContain('att-thumb-wrap');
      expect(read.askFileClass).toContain('att-file');
      expect(read.askFileClass).toContain('is-icon');
      expect(read.askHasFileName).toBe(false);
      expect(read.askFileIcon).toBe(read.mainFileIcon);
      // 同一几何：28px 面档 / 同件间距 / 同 12px 删除圆盘 / 零横溢
      expect(read.askImgBox).toEqual(read.mainImgBox);
      expect(read.askFaceVar).toBe(read.mainFaceVar);
      expect(read.askGap).toBe(read.mainGap);
      expect(read.askRmClass).toContain('att-remove');
      expect(read.askRmW).toBe(read.mainRmW);
      expect(read.askOverflowX).toBeLessThanOrEqual(0);
    } finally {
      await s.close();
    }
  });
});
