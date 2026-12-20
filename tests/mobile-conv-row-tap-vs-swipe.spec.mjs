// mobile-conv-row-tap-vs-swipe.spec.mjs — 会话行触屏「轻点进会话 / 真横滑展开」判据
// （作者 2026-12-13 12:33 裁定转修，`#4669` 批⑤残余）。
//
// 锁定（`gesture/axisLock.js` + `components/convSwipeActions.js` 的判路面）：
//  ① 受控触屏用例：6–9px 横向漂移的**轻点**不得被吞 —— 不落轴锁、行不位移、点击
//     照常回调（进入会话）。改前 6px 死区 + 收尾无条件 `suppressClickUntil` ⇒ 被吞。
//  ② 真横滑（远超死区）仍完整生效：操作面展开，且收尾那次合成点击被抑制（否则刚
//     展开的横滑会被自己的点击立刻收起）；抑制窗有界（250ms 后点击恢复生效）。
//  ③ 真实 CDP 触摸输入复核 ①（真机口径：同一行真手指轻点进会话）。
//
// 注：同目录 mobile-horizontal-swipe-priority.spec.mjs 的「列出可滚」前提在本机
// 环境（390×844 + 本机字体行高）不成立，是改前就存在的环境面失败，与本批无关；
// 本 spec 不依赖该前提，故自带夹具。
//
// Run: npx playwright test tests/mobile-conv-row-tap-vs-swipe.spec.mjs

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(rootDir, 'src', 'main', 'resources', 'web');
test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function createScenario() {
  const friends = Array.from({ length: 6 }, (_, i) => ({
    userId: `u-friend-${i}`,
    neblinkId: `friend-${i}`,
    name: i === 0 ? 'Alice' : `联系人 ${i}`,
    avatarUrl: '',
    since: Date.now() - 86400e3 - i * 1000,
  }));
  const conversations = friends.map((f, i) => ({
    conversationId: `c-friend-${i}`,
    friend: f,
    lastMessage: {
      id: 100 + i,
      senderId: f.userId,
      kind: 'text',
      body: `消息预览 ${i}`,
      createdAt: Date.now() - (i + 1) * 60e3,
    },
    unreadCount: 0,
    pendingAskCount: 0,
  }));
  const messages = Object.fromEntries(conversations.map((c) => [c.conversationId, [c.lastMessage]]));
  return { friends, conversations, messages };
}

async function bootMobile(page, scenario) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((mockData) => {
    localStorage.setItem('nebflow_token', 'test');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    localStorage.setItem('nebflow_theme', 'light');
    localStorage.setItem('nebflow_mock_social', JSON.stringify(mockData));
  }, {
    friends: scenario.friends,
    incoming: [],
    outgoing: [],
    conversations: scenario.conversations,
    messages: scenario.messages,
  });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const p = decodeURIComponent(url.pathname);
    const method = route.request().method();

    if (p === '/api/neblink/status') {
      return route.fulfill({
        json: {
          loggedIn: true,
          device: { id: 'dev-1', displayName: 'Kai', email: 'kai@stand.dev', githubLogin: 'kai-dev' },
          peers: [],
        },
      });
    }
    if (p === '/api/projects') return route.fulfill({ json: { projects: [] } });
    if (p === '/api/plugins') return route.fulfill({ json: { plugins: [], rejected: [] } });
    if (p === '/api/models') return route.fulfill({ json: { models: [{ ref: 'openai/gpt-5', label: 'GPT-5' }] } });
    if (p === '/api/bots' && method === 'GET') return route.fulfill({ json: { bots: [] } });
    if (p === '/api/onboarding/v2') return route.fulfill({ json: { state: 'done', configured: true, profileSaved: true } });
    if (p === '/api/friends') return route.fulfill({ json: { friends: scenario.friends, incoming: [], outgoing: [] } });
    if (p === '/api/conversations') return route.fulfill({ json: scenario.conversations });
    const msgMatch = /^\/api\/conversations\/([^/]+)\/messages$/.exec(p);
    if (msgMatch) return route.fulfill({ json: scenario.messages[msgMatch[1]] || [] });
    if (p.startsWith('/api/') || p.startsWith('/agents/')) return route.fulfill({ json: {} });

    const reqPath = p === '/' ? '/index.html' : p;
    const file = normalize(join(web, reqPath));
    if (!file.startsWith(web)) return route.fulfill({ status: 403 });
    try {
      return route.fulfill({
        status: 200,
        contentType: mime[extname(file)] || 'application/octet-stream',
        body: readFileSync(file),
      });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === 'getConfig') {
        ws.send(JSON.stringify({
          type: 'configData',
          config: '{"features":{"friends":true},"llm":{"providers":{"openai":{}}}}',
          configured: true,
        }));
      } else if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({
          type: 'historyPage',
          sessionId: msg.sessionId,
          messages: [{ type: 'ai', text: `当前会话：${msg.sessionId}`, timestamp: 1700000000001 }],
          total: 1,
          offset: 0,
          hasMore: false,
        }));
      } else if (msg.type === 'listEventTasks') {
        ws.send(JSON.stringify({
          type: 'eventTaskList',
          tasks: [],
          legacyTasks: [],
          botId: msg.botId || null,
          sessionId: msg.sessionId || null,
        }));
      }
    });
  });

  await page.goto('http://localhost/');
  await page.waitForSelector('body.mobile-layer', { timeout: 15000 });
  await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
  await expect(page.locator('.mobile-page.live[data-page="messages"]')).toBeVisible();
  await expect(page.locator('.mobile-page[data-page="messages"] .fm-conv-row').first()).toBeVisible();
}

async function dispatchRealTouchSwipe(cdp, { x0, y0, x1, y1, steps = 12, stepDelayMs = 14 }) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: Math.round(x0 + (x1 - x0) * t), y: Math.round(y0 + (y1 - y0) * t), id: 1 }],
    });
    if (stepDelayMs > 0) await new Promise((r) => setTimeout(r, stepDelayMs));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** 受控触屏手势：按浏览器真实派发顺序（pointerdown → touchmove → pointermove →
 *  pointerup）在目标行上派发，返回手势期间行内容是否位移 / 是否落过 is-swiping。 */
async function controlledTouch(page, selector, { text, dx = 0, dy = 0, steps = 3 }) {
  return page.evaluate(async ({ selector, text, dx, dy, steps }) => {
    const row = [...document.querySelectorAll(selector)].find((el) => el.textContent.includes(text));
    if (!row) throw new Error(`row not found: ${text}`);
    const content = row.querySelector('.conv-swipe-content') || row;
    const box = row.getBoundingClientRect();
    const x0 = box.x + box.width - 60;
    const y0 = box.y + box.height / 2;
    let sawSwiping = false;
    const watch = () => { if (row.classList.contains('is-swiping')) sawSwiping = true; };
    row.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true,
      button: 0, buttons: 1, clientX: x0, clientY: y0,
    }));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = x0 + dx * t;
      const y = y0 + dy * t;
      const touch = new Touch({ identifier: 1, target: row, clientX: x, clientY: y });
      row.dispatchEvent(new TouchEvent('touchmove', {
        bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch],
      }));
      row.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true,
        button: 0, buttons: 1, clientX: x, clientY: y,
      }));
      watch();
    }
    row.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true,
      button: 0, buttons: 0, clientX: x0 + dx, clientY: y0 + dy,
    }));
    const moved = (content.style.transform || '').match(/translate3d\(\s*(-?[\d.]+)px/);
    return {
      sawSwiping,
      isSwiping: row.classList.contains('is-swiping'),
      isOpen: row.classList.contains('is-open'),
      movedPx: moved ? Math.abs(Number(moved[1])) : 0,
    };
  }, { selector, text, dx, dy, steps });
}

/** 在页内**同步**派发一次行内容点击（等价于浏览器收尾合成的那次 click），返回点击
 *  是否被吞（行仍展开 = 被吞；行收起/进会话 = 未被吞）。 */
async function clickRowContent(page, text) {
  return page.evaluate((text) => {
    const row = [...document.querySelectorAll('.mobile-page[data-page="messages"] .fm-conv-row')]
      .find((el) => el.textContent.includes(text));
    if (!row) throw new Error(`row not found: ${text}`);
    const content = row.querySelector('.conv-swipe-content') || row;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
    content.dispatchEvent(ev);
    return {
      defaultPrevented: ev.defaultPrevented,
      stillOpen: row.classList.contains('is-open'),
    };
  }, text);
}

test('① controlled touch: 6–9px horizontal drift on a row never swallows the tap', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await bootMobile(page, createScenario());

  // 死区实测读数（判据源 = 真实模块）
  const deadZone = await page.evaluate(async () => {
    const m = await import('/js/gesture/axisLock.js');
    const { shouldSuppressRowClick } = await import('/js/components/convSwipeActions.js');
    return {
      horizontalLockPx: m.HORIZONTAL_LOCK_PX,
      axisAt: [6, 7, 8, 9].map((d) => m.resolveHorizontalPriorityAxis(d, 1)),
      suppressAt: [0, 6, 9, 15, 16, 120].map((p) => [p, shouldSuppressRowClick({ movedPx: p })]),
    };
  });
  expect(deadZone.horizontalLockPx).toBeGreaterThanOrEqual(10);
  expect(deadZone.axisAt).toEqual([null, null, null, null]);
  expect(deadZone.suppressAt).toEqual([[0, false], [6, false], [9, false], [15, false], [16, true], [120, true]]);

  for (const dx of [6, 7, 8, 9]) {
    const gesture = await controlledTouch(page, '.mobile-page[data-page="messages"] .fm-conv-row', {
      text: 'Alice', dx: -dx, dy: 1, steps: 3,
    });
    expect(gesture.sawSwiping, `dx=${dx}: the row must never enter is-swiping`).toBe(false);
    expect(gesture.isOpen).toBe(false);
    expect(gesture.movedPx).toBe(0);

    // 收尾那次点击必须照常生效（走会话打开这条路，不是被吞）
    const click = await clickRowContent(page, 'Alice');
    expect(click.defaultPrevented, `dx=${dx}: the trailing click must not be swallowed`).toBe(false);
    await expect(page.locator('.mobile-page.live[data-page="conversation"]')).toBeVisible();
    expect(await page.evaluate(() => window.__nfMobileNav?.stack)).toEqual(['messages', 'conversation']);
    // 回到列表做下一档
    await page.goBack();
    await page.locator('#mobile-dock .dock-key[data-dock="messages"]').click();
    await expect(page.locator('.mobile-page[data-page="messages"] .fm-conv-row').first()).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test('② real horizontal swipe still opens the action surface and suppresses the trailing click', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await bootMobile(page, createScenario());
  const cdp = await page.context().newCDPSession(page);

  const alice = page.locator('.mobile-page[data-page="messages"] .fm-conv-row', { hasText: 'Alice' }).first();
  const box = await alice.boundingBox();
  expect(box).toBeTruthy();

  await dispatchRealTouchSwipe(cdp, {
    x0: box.x + box.width - 30,
    y0: box.y + box.height / 2,
    x1: box.x + box.width - 150,
    y1: box.y + box.height / 2 + 4,
    steps: 10,
    stepDelayMs: 12,
  });

  await expect(page.locator('.conv-swipe-item.is-open').first()).toBeVisible();

  // 收尾那次合成点击必须被抑制：行保持展开（未被自己的点击收起）
  const swallowed = await clickRowContent(page, 'Alice');
  expect(swallowed.defaultPrevented).toBe(true);
  expect(swallowed.stillOpen).toBe(true);
  await expect(page.locator('.mobile-page.live[data-page="conversation"]')).toHaveCount(0);

  // 抑制窗有界（250ms）：窗口过后同一次点击恢复走「收起已展开行」那条腿 ——
  // 仍不进会话（`is-open` 分支自身 preventDefault 收起横滑），证明吞点击只是窗口内的。
  await page.waitForTimeout(350);
  const live = await clickRowContent(page, 'Alice');
  expect(live.stillOpen).toBe(false);
  await expect(page.locator('.mobile-page.live[data-page="conversation"]')).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('③ real CDP touch tap with sub-dead-zone drift opens the conversation', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await bootMobile(page, createScenario());
  const cdp = await page.context().newCDPSession(page);

  const alice = page.locator('.mobile-page[data-page="messages"] .fm-conv-row', { hasText: 'Alice' }).first();
  const box = await alice.boundingBox();
  expect(box).toBeTruthy();

  // 真手指轻点：7px 横向漂移（> 改前 6px 死区，< 本批 10px 死区）
  await dispatchRealTouchSwipe(cdp, {
    x0: box.x + box.width - 60,
    y0: box.y + box.height / 2,
    x1: box.x + box.width - 67,
    y1: box.y + box.height / 2 + 1,
    steps: 3,
    stepDelayMs: 20,
  });

  await expect(page.locator('.mobile-page.live[data-page="conversation"]')).toBeVisible({ timeout: 5000 });
  expect(await page.evaluate(() => window.__nfMobileNav?.stack)).toEqual(['messages', 'conversation']);
  await expect(page.locator('.conv-swipe-item.is-open')).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('④ 左缘返回热区与滑动行忽略阈值共用常量来源；通用层导出与确认卡可用', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await bootMobile(page, createScenario());

  const consts = await page.evaluate(async () => {
    const axis = await import('/js/gesture/axisLock.js');
    const swipe = await import('/js/components/swipeActions.js');
    const conv = await import('/js/components/convSwipeActions.js');
    return {
      edgeHotspot: axis.EDGE_BACK_HOTSPOT_PX,
      rowIgnore: axis.SWIPE_ROW_EDGE_IGNORE_PX,
      hasEnhanceSwipeRow: typeof swipe.enhanceSwipeRow === 'function',
      hasShowConfirmModal: typeof swipe.showConfirmModal === 'function',
      hasShouldSuppress: typeof swipe.shouldSuppressRowClick === 'function',
      convEnhance: typeof conv.enhanceConvRowSwipe === 'function',
      convSuppressPx: conv.SWIPE_CLICK_SUPPRESS_PX,
      convSuppressMs: conv.SWIPE_CLICK_SUPPRESS_MS,
    };
  });
  // 常量来源对齐（mobileEdgeSwipeBack=40px / swipe row ignore=24px）：
  // 24 < clientX <= 40 为已登记的重叠带，本批不改现状行为。
  expect(consts.edgeHotspot).toBe(40);
  expect(consts.rowIgnore).toBe(24);
  expect(consts.rowIgnore).toBeLessThan(consts.edgeHotspot);
  expect(consts.hasEnhanceSwipeRow).toBe(true);
  expect(consts.hasShowConfirmModal).toBe(true);
  expect(consts.hasShouldSuppress).toBe(true);
  expect(consts.convEnhance).toBe(true);
  expect(consts.convSuppressPx).toBe(16);
  expect(consts.convSuppressMs).toBe(250);

  const behavior = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.mobile-page[data-page="messages"] .fm-conv-row')]
      .find((el) => el.textContent.includes('Alice'));
    if (!row) throw new Error('row not found: Alice');
    const content = row.querySelector('.conv-swipe-content') || row;
    const readMoved = () => {
      const m = (content.style.transform || '').match(/translate3d\(\s*(-?[\d.]+)px/);
      return m ? Math.abs(Number(m[1])) : 0;
    };
    const gesture = (x0, dx) => {
      const y0 = 400;
      row.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true,
        button: 0, buttons: 1, clientX: x0, clientY: y0,
      }));
      row.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true,
        button: 0, buttons: 1, clientX: x0 + dx, clientY: y0,
      }));
      const swiping = row.classList.contains('is-swiping');
      const moved = readMoved();
      row.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true,
        button: 0, buttons: 0, clientX: x0 + dx, clientY: y0,
      }));
      const open = row.classList.contains('is-open');
      if (typeof row.__closeSwipe === 'function') row.__closeSwipe(false);
      return { swiping, open, moved };
    };
    // x=12（<=24 左缘忽略带）不接管手势；x=30（24–40 重叠带）保持现状：行接管。
    const atEdge = gesture(12, -90);
    const inOverlap = gesture(30, -90);
    return { atEdge, inOverlap };
  });
  expect(behavior.atEdge.swiping).toBe(false);
  expect(behavior.atEdge.moved).toBe(0);
  expect(behavior.inOverlap.swiping).toBe(true);
  expect(behavior.inOverlap.moved).toBeGreaterThan(0);

  // 会话行内联二次确认面（删 → 取消/确认键 → 取消回退）由通用层驱动、DOM 别名不变。
  const inline = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.mobile-page[data-page="messages"] .fm-conv-row')]
      .find((el) => el.textContent.includes('Alice'));
    if (!row) throw new Error('row not found: Alice');
    row.__openSwipe?.();
    const del = row.querySelector('.conv-swipe-btn-delete');
    const cancel = row.querySelector('[data-swipe-action="cancel-delete"]');
    const confirm = row.querySelector('[data-swipe-action="confirm-delete"]');
    const initial = {
      open: row.classList.contains('is-open'),
      actions: [...row.querySelectorAll('.conv-swipe-actions button')]
        .map((b) => b.dataset.swipeAction),
      cancelHidden: !cancel || cancel.hidden,
      confirmHidden: !confirm || confirm.hidden,
      hasContent: !!row.querySelector('.conv-swipe-content'),
      hasClass: row.classList.contains('conv-swipe-item'),
      readLabel: row.querySelector('.conv-swipe-btn-read')?.textContent || '',
    };
    del?.click();
    const inConfirm = {
      deleteHidden: !del || del.hidden,
      cancelVisible: !!cancel && !cancel.hidden,
      confirmVisible: !!confirm && !confirm.hidden,
      hasClass: row.classList.contains('is-confirm-delete'),
    };
    cancel?.click();
    const afterCancel = {
      deleteVisible: !!del && !del.hidden,
      cancelHidden: !cancel || cancel.hidden,
      hasClass: row.classList.contains('is-confirm-delete'),
    };
    row.__closeSwipe?.(false);
    return { initial, inConfirm, afterCancel };
  });
  expect(inline.initial.open).toBe(true);
  expect(inline.initial.actions).toEqual([
    'toggle-read', 'hide', 'delete', 'cancel-delete', 'confirm-delete',
  ]);
  expect(inline.initial.cancelHidden).toBe(true);
  expect(inline.initial.confirmHidden).toBe(true);
  expect(inline.initial.hasContent).toBe(true);
  expect(inline.initial.hasClass).toBe(true);
  expect(inline.initial.readLabel).toBe('标为未读');
  expect(inline.inConfirm).toEqual({
    deleteHidden: true, cancelVisible: true, confirmVisible: true, hasClass: true,
  });
  expect(inline.afterCancel).toEqual({
    deleteVisible: true, cancelHidden: true, hasClass: false,
  });

  // 通用确认卡：标题/描述文案落盘 + 取消关闭 + 确认回调。
  const modal = await page.evaluate(async () => {
    const { showConfirmModal } = await import('/js/components/swipeActions.js');
    let confirmed = 0;
    showConfirmModal({
      title: '通用确认标题',
      message: '通用确认说明',
      confirmLabel: '执行',
      cancelLabel: '取消',
      danger: true,
      onConfirm: () => { confirmed += 1; },
    });
    const overlay = document.querySelector('.swipe-confirm-overlay');
    const title = overlay?.querySelector('.swipe-confirm-title')?.textContent || '';
    const desc = overlay?.querySelector('.swipe-confirm-desc')?.textContent || '';
    overlay?.querySelector('.conv-delete-confirm-btn-cancel')?.click();
    const closedByCancel = !document.querySelector('.swipe-confirm-overlay');
    showConfirmModal({
      title: '确认执行',
      message: '说明',
      confirmLabel: '确认',
      onConfirm: () => { confirmed += 1; },
    });
    document.querySelector('.swipe-confirm-overlay .swipe-confirm-btn-confirm')?.click();
    await new Promise((r) => setTimeout(r, 0));
    const closedByConfirm = !document.querySelector('.swipe-confirm-overlay');
    return { title, desc, closedByCancel, closedByConfirm, confirmed };
  });
  expect(modal.title).toBe('通用确认标题');
  expect(modal.desc).toBe('通用确认说明');
  expect(modal.closedByCancel).toBe(true);
  expect(modal.closedByConfirm).toBe(true);
  expect(modal.confirmed).toBe(1);

  // 通用层三钮等宽横排（作者 2026-12-19 14:22 裁定）：N 个等宽按钮 + 露出宽度随
  // 按钮数自适应并有上限；icon/短标签/tone 由 actions 数组驱动；另一行滑开自动
  // 合上、点空白收回、reduced-motion 无位移动画。会话行封装保持旧视觉。
  const generic = await page.evaluate(async () => {
    const { enhanceSwipeRow, SWIPE_ACTION_BTN_WIDTH, SWIPE_ACTION_MAX_WIDTH } =
      await import('/js/components/swipeActions.js');
    const host = document.createElement('div');
    host.id = 'swipe-generic-fixture';
    host.style.width = '390px';
    document.body.appendChild(host);
    const makeRow = (text) => {
      const row = document.createElement('div');
      row.className = 'generic-swipe-row';
      row.textContent = text;
      host.appendChild(row);
      return row;
    };
    const icon = '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M1 1h14v14H1z"/></svg>';
    const row = makeRow('录音一');
    enhanceSwipeRow(row, {
      meta: { title: '录音一' },
      actions: [
        { key: 'rename', label: '重命名', icon, tone: 'normal', onClick: () => {} },
        { key: 'retry', label: '重试', icon, tone: 'normal', onClick: () => {} },
        { key: 'delete', label: '删除', icon, tone: 'danger', onClick: () => {} },
      ],
    });
    row.__openSwipe();
    const actionsEl = row.querySelector('.swipe-actions');
    const btns = [...actionsEl.querySelectorAll('.swipe-btn')];
    const content = row.querySelector('.swipe-content');
    const moved = (() => {
      const m = (content.style.transform || '').match(/translate3d\(\s*(-?[\d.]+)px/);
      return m ? Math.abs(Number(m[1])) : 0;
    })();
    const result = {
      count: btns.length,
      labels: btns.map((b) => b.querySelector('.swipe-btn-label')?.textContent || ''),
      hasIcons: btns.every((b) => !!b.querySelector('.swipe-btn-icon svg')),
      toneNormal: btns.slice(0, 2).every((b) => b.classList.contains('swipe-btn--neutral')),
      toneDanger: btns[2]?.classList.contains('swipe-btn--danger'),
      equalClass: actionsEl.classList.contains('swipe-actions--equal'),
      widths: btns.map((b) => Math.round(b.getBoundingClientRect().width)),
      containerWidth: Math.round(actionsEl.getBoundingClientRect().width),
      expectedWidth: Math.round(Math.min(3 * SWIPE_ACTION_BTN_WIDTH, SWIPE_ACTION_MAX_WIDTH)),
      countVar: actionsEl.style.getPropertyValue('--swipe-action-count'),
      open: row.classList.contains('is-open'),
      moved,
    };
    const row2 = makeRow('录音二');
    enhanceSwipeRow(row2, {
      actions: [{ key: 'only', label: '操作', tone: 'normal', onClick: () => {} }],
    });
    row2.__openSwipe();
    result.firstClosedBySecond = !row.classList.contains('is-open');
    result.secondOpen = row2.classList.contains('is-open');
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 4, clientY: 4 }));
    result.secondClosedByOutside = !row2.classList.contains('is-open');
    const cssText = await (await fetch('/css/swipeActions.css')).text();
    result.reducedMotionRule = /@media \(prefers-reduced-motion: reduce\)[\s\S]*transition: none/.test(cssText);
    host.remove();
    return result;
  });
  expect(generic.count).toBe(3);
  expect(generic.labels).toEqual(['重命名', '重试', '删除']);
  expect(generic.hasIcons).toBe(true);
  expect(generic.toneNormal).toBe(true);
  expect(generic.toneDanger).toBe(true);
  expect(generic.equalClass).toBe(true);
  expect(generic.countVar).toBe('3');
  expect(generic.widths.every((w) => Math.abs(w - generic.widths[0]) <= 1)).toBe(true);
  expect(generic.widths[0]).toBeLessThanOrEqual(84);
  expect(generic.containerWidth).toBe(generic.expectedWidth);
  expect(generic.containerWidth).toBeLessThanOrEqual(260);
  expect(generic.open).toBe(true);
  expect(generic.moved).toBe(generic.containerWidth);
  expect(generic.firstClosedBySecond).toBe(true);
  expect(generic.secondOpen).toBe(true);
  expect(generic.secondClosedByOutside).toBe(true);
  expect(generic.reducedMotionRule).toBe(true);

  // 会话行封装不启用等宽类（零视觉变化）。
  const convLayout = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.mobile-page[data-page="messages"] .fm-conv-row')]
      .find((el) => el.textContent.includes('Alice'));
    return {
      equalClass: !!row?.querySelector('.swipe-actions--equal'),
      legacyClass: !!row?.querySelector('.conv-swipe-actions'),
    };
  });
  expect(convLayout.equalClass).toBe(false);
  expect(convLayout.legacyClass).toBe(true);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await page.evaluate(async () => {
    const { enhanceSwipeRow } = await import('/js/components/swipeActions.js');
    const row = document.createElement('div');
    row.textContent = '降动';
    document.body.appendChild(row);
    enhanceSwipeRow(row, {
      actions: [{ key: 'only', label: '操作', tone: 'normal', onClick: () => {} }],
    });
    row.__openSwipe();
    const dur = getComputedStyle(row.querySelector('.swipe-content')).transitionDuration;
    row.__closeSwipe(false);
    row.remove();
    return dur;
  });
  expect(reduced).toBe('0s');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  expect(errors).toEqual([]);
});
