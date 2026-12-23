// mobile-recording-swipe-reveal-width.spec.mjs — 录音列表右滑操作区「越滑越宽」回归
//
// 现象（作者 2026-12-23 10:28 手机截图）：录音列表行横滑后，露出的操作按钮
// （交给智能体 + 删除）一次比一次宽，覆盖大半屏幕；松手后回弹不到原位。
//
// 本 spec 用真实模块（swipeActions.js enhanceSwipeRow，revealMode:'margin'，
// 与 recordingMobile.wireListRows 同参）+ 真实 CSS + 真实 CDP 触摸输入复现：
// 连续多次「滑开 → 收尾落态」后，操作面宽度与内容 margin-right 必须稳定
// （不得随手势次数增长），且未达阈值的轻滑必须完全回弹（margin 归零）。

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
const evidDir = process.env.SWIPE_EVID_DIR || join(rootDir, '.stand', 'tmp', 'swipe-evid');
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/design-system.css">
<link rel="stylesheet" href="/css/glass.css">
<link rel="stylesheet" href="/css/swipeActions.css">
<link rel="stylesheet" href="/css/recordingPanel.css">
<style>
  html, body { margin: 0; padding: 0; }
  body.mobile-layer { background: #f2f4f6; }
  .rm-list { padding: 8px 16px 80px; }
</style>
</head>
<body class="mobile-layer">
  <div class="rm-list" id="list-root">
    <div class="rm-list-body" id="list"></div>
  </div>
  <script type="module">
    import { enhanceSwipeRow } from '/js/components/swipeActions.js';

    // 18px 方盒图标，几何与 RECORDING_ICON.* 一致（宽度参与按钮 shrink-to-fit）。
    const icon = (paths) =>
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
      + 'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
    const I = {
      rename: icon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
      forward: icon('<path d="M14 5l7 7-7 7"/><path d="M21 12H8a5 5 0 0 0-5 5v2"/>'),
      del: icon('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>'),
      cancel: icon('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
    };

    const rows = [
      { id: 'r1', title: '上线验证 2026-12-15 #5 真实双人对话 45s（勿删）', meta: '00:45 · 2 个说话人 · Kai 自托管转写' },
      { id: 'r2', title: '录音 2026-12-19 00:11', meta: '00:29 · 1 个说话人 · Kai 自托管转写' },
    ];
    const list = document.getElementById('list');
    list.innerHTML = rows.map((r) =>
      '<div class="rm-row rm-tone--ok" data-rm-row="' + r.id + '">'
      + '<button type="button" class="rm-row-open" data-rm-open="' + r.id + '">'
      + '<span class="rm-row-main">'
      + '<span class="rm-row-title">' + r.title + '</span>'
      + '<span class="rm-row-meta">' + r.meta + '</span>'
      + '<span class="rm-row-status">已完成</span>'
      + '</span>'
      + '<span class="rm-row-thumb" aria-hidden="true">' + I.forward + '</span>'
      + '</button>'
      + '</div>'
    ).join('');

    // 与 recordingMobile.js wireListRows 同参（三钮 + 行内确认，margin reveal）。
    for (const row of list.querySelectorAll('[data-rm-row]')) {
      enhanceSwipeRow(row, {
        equalWidth: false,
        revealMode: 'margin',
        locked: () => false,
        actions: [
          {
            key: 'rename', label: '重命名', icon: I.rename, tone: 'neutral',
            className: 'rm-swipe-btn rm-swipe-btn--three', fallbackWidth: 84,
            onClick: () => {},
          },
          {
            key: 'forward', label: '交给智能体', icon: I.forward, tone: 'neutral',
            className: 'rm-swipe-btn rm-swipe-btn--three', fallbackWidth: 84,
            onClick: () => {},
          },
          {
            key: 'delete', label: '删除', icon: I.del, danger: true,
            className: 'rm-swipe-btn rm-swipe-btn--three', fallbackWidth: 84,
            confirm: true,
          },
        ],
        confirm: 'inline',
        confirmActionKey: 'delete',
        inlineConfirm: {
          cancelLabel: '取消', confirmLabel: '确认删除',
          cancelIcon: I.cancel, confirmIcon: I.del,
          cancelClassName: 'rm-swipe-btn rm-swipe-btn--cancel swipe-btn--cancel swipe-btn--neutral',
          confirmClassName: 'rm-swipe-btn rm-swipe-btn--confirm swipe-btn--confirm',
          cancelWidth: 68, confirmWidth: 112,
          onConfirm: async () => {},
        },
      });
    }

    window.__probe = (id) => {
      const row = document.querySelector('[data-rm-row="' + id + '"]');
      const content = row.querySelector('.swipe-content');
      const actions = row.querySelector('.swipe-actions');
      const rr = row.getBoundingClientRect();
      const cr = content.getBoundingClientRect();
      const ar = actions.getBoundingClientRect();
      const btns = [...actions.querySelectorAll('.swipe-btn')]
        .filter((b) => !b.hidden)
        .map((b) => Math.round(b.getBoundingClientRect().width * 10) / 10);
      const firstBtn = actions.querySelector('.swipe-btn');
      const cs = firstBtn ? getComputedStyle(firstBtn) : null;
      const rowCs = getComputedStyle(row);
      const contentCs = getComputedStyle(content);
      return {
        marginRight: content.style.marginRight || '(none)',
        rowW: Math.round(rr.width * 10) / 10,
        contentW: Math.round(cr.width * 10) / 10,
        actionsW: Math.round(ar.width * 10) / 10,
        actionsX: Math.round(ar.x * 10) / 10,
        btnWidths: btns,
        layout: {
          rowDisplay: rowCs.display,
          rowWidth: rowCs.width,
          rowMarginL: rowCs.marginLeft,
          rowMarginR: rowCs.marginRight,
          rowPadding: rowCs.padding,
          contentMarginR: contentCs.marginRight,
          parentDisplay: getComputedStyle(row.parentElement).display,
          parentAlign: getComputedStyle(row.parentElement).alignItems,
        },
        btnComputed: cs ? {
          minWidth: cs.minWidth,
          flexShrink: cs.flexShrink,
          boxSizing: cs.boxSizing,
          fontSize: cs.fontSize,
          padding: cs.padding,
        } : null,
        isOpen: row.classList.contains('is-open'),
      };
    };
  </script>
</body>
</html>`;

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    if (p === '/__fixture') {
      return route.fulfill({ status: 200, contentType: mime['.html'], body: FIXTURE_HTML });
    }
    const file = normalize(join(web, p));
    if (!file.startsWith(normalize(web))) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({ status: 200, contentType: mime[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  await page.goto('http://localhost/__fixture');
  await page.waitForSelector('.swipe-item[data-rm-row="r1"]');
});

/** 真实 CDP 触摸横滑（真机输入口径：pointer+touch 全套派发）。
 *  触点钳在视口内（真手指不可能落在屏幕外；开态行 shrink-to-fit 会越出视口，
 *  越界触点会落进 document 触发 dismiss，与真机手感无关）。 */
async function cdpSwipeLeft(page, { id = 'r1', dx = -320, steps = 14, stepDelayMs = 12 } = {}) {
  const box = await page.locator(`[data-rm-row="${id}"]`).boundingBox();
  const clampX = (x) => Math.max(10, Math.min(380, x));
  const x0 = clampX(box.x + box.width - 50);
  const y0 = Math.max(10, box.y + box.height / 2);
  const session = await page.context().newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: Math.round(clampX(x0 + dx * t)), y: Math.round(y0), id: 1 }],
    });
    if (stepDelayMs > 0) await new Promise((r) => setTimeout(r, stepDelayMs));
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await session.detach();
}

/** 轻滑（未达展开阈值的横滑）：dx 小、时间慢，期望完全回弹。 */
async function cdpSmallSwipe(page, { id = 'r1', dx = -40, steps = 10, stepDelayMs = 30 } = {}) {
  await cdpSwipeLeft(page, { id, dx, steps, stepDelayMs });
}

test('重复横滑：操作面宽度与露出 margin 必须稳定（不随手势次数增长）', async ({ page }, testInfo) => {
  const readings = [];
  for (let i = 1; i <= 4; i++) {
    await cdpSwipeLeft(page, { id: 'r1' });
    await page.waitForTimeout(320); // 等 margin-right 0.2s 落态动画结束
    const p = await page.evaluate(() => window.__probe('r1'));
    readings.push({ swipe: i, ...p });
    await page.screenshot({ path: join(evidDir, `repro-swipe-${i}.png`), fullPage: false });
  }
  console.log('REPEATED_SWIPE_READINGS', JSON.stringify(readings, null, 2));

  const margins = readings.map((r) => parseFloat(r.marginRight));
  const panels = readings.map((r) => r.actionsW);
  // 修后判据：四次滑开，露出 margin 全等、操作面宽度全等。
  expect(new Set(margins).size, `margin 应恒定：${margins}`).toBe(1);
  expect(new Set(panels).size, `操作面宽应恒定：${panels}`).toBe(1);
  // 露出宽度不超过行宽一半（作者口径：两钮各 ~84-96px，或封顶 ≤ 行宽/2）。
  expect(margins[0], `露出 margin ${margins[0]} 不得超过行宽一半 ${readings[0].rowW / 2}`)
    .toBeLessThanOrEqual(readings[0].rowW / 2);
});

test('未达阈值轻滑：必须完全回弹（margin 归零、is-open 退出）', async ({ page }, testInfo) => {
  await cdpSmallSwipe(page, { id: 'r1', dx: -40 });
  await page.waitForTimeout(320);
  const p = await page.evaluate(() => window.__probe('r1'));
  console.log('SMALL_SWIPE_READING', JSON.stringify(p));
  await page.screenshot({ path: join(evidDir, 'repro-small-swipe.png') });
  expect(p.isOpen, '轻滑不得落成展开态').toBe(false);
  expect(p.marginRight === '(none)' || parseFloat(p.marginRight) === 0, `margin 应归零：${p.marginRight}`).toBe(true);
});

test('反向滑动（右滑）不得使露出变宽或残留偏移', async ({ page }, testInfo) => {
  // 先滑开一次，再原位右滑收回，再左滑开 —— 露出宽度应与第一次一致。
  await cdpSwipeLeft(page, { id: 'r2' });
  await page.waitForTimeout(320);
  const first = await page.evaluate(() => window.__probe('r2'));

  const box = await page.locator('[data-rm-row="r2"]').boundingBox();
  const y0 = Math.max(10, box.y + box.height / 2);
  const clampX = (x) => Math.max(10, Math.min(380, x));
  const session = await page.context().newCDPSession(page);
  const swipe = async (dx) => {
    const x0 = clampX(box.x + box.width - 50 + (dx > 0 ? -200 : 0));
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }],
    });
    for (let i = 1; i <= 12; i++) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: Math.round(clampX(x0 + dx * (i / 12))), y: Math.round(y0), id: 1 }],
      });
      await new Promise((r) => setTimeout(r, 12));
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await swipe(+260); // 右滑收回
  await page.waitForTimeout(320);
  const closed = await page.evaluate(() => window.__probe('r2'));
  await swipe(-320); // 再滑开
  await page.waitForTimeout(320);
  const reopened = await page.evaluate(() => window.__probe('r2'));
  await session.detach();
  await page.screenshot({ path: join(evidDir, 'repro-right-swipe.png') });

  console.log('RIGHT_SWIPE_READINGS', JSON.stringify({ first, closed, reopened }, null, 2));
  expect(closed.isOpen, '右滑收回后应闭合').toBe(false);
  expect(closed.marginRight === '(none)' || parseFloat(closed.marginRight) === 0,
    `右滑收回后 margin 应归零：${closed.marginRight}`).toBe(true);
  expect(parseFloat(reopened.marginRight), '再滑开后的露出应与首次一致').toBe(parseFloat(first.marginRight));
});
