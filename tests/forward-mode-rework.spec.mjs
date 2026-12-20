#!/usr/bin/env node
/**
 * forward-mode-rework.spec.mjs — 2026-12-19 作者 03:46 手机实拍「转发优化」重做回归。
 *
 * 覆盖四类硬断言：
 *   ① 选中反馈：勾选圆真渲染实心对勾 SVG + sapphire 实底白勾 + 气泡/附件组 sapphire
 *      描边；取消选中后全部卸下（类/数据/描边/勾色）。
 *   ② 离开会话自动结束转发态且清空选择：nf:mobile-nav / nf:session-switched /
 *      nebflow-session-change / popstate / pagehide / pageshow(persisted) / 切会话
 *      重建窗口（renderChatModal）全部收口，且按会话隔离（回原会话是普通态）。
 *   ③ 转发内容按普通消息注入：正文 = 原文逐字按选择序、条间空一行、末尾来源行；
 *      Bot WS 帧无 refs / 无「[引用 · …]」，图片作为普通 wireAtt（base64/name/mime）；
 *      社媒 REST 一次普通消息 + 普通附件 id。
 *   ④ 悬浮按钮与回到底部胶囊 / 输入框 / 底部 dock 两两包围盒不相交（390 与 320），
 *      胶囊让位到悬浮钮组上方、钮组在输入条上方、输入条在 dock 上方；右缘对齐不越界。
 *
 * 用法：node tests/forward-mode-rework.spec.mjs [--record <evidence-dir>]
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { loadPlaywright, launchBrowser, createSession } from '../scripts/lib/visual-harness.mjs';

const argv = process.argv.slice(2);
const valOf = (f, d = null) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const RECORD_DIR = valOf('--record', null);
if (RECORD_DIR) mkdirSync(RECORD_DIR, { recursive: true });

let checks = 0;
let failures = 0;
const ok = (name, cond, extra = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

/* ── 自编码 PNG（320×240 实心块样张；自包含，不依赖外部夹具） ─────────────── */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function solidPng(W, H, rgb) {
  const stride = 1 + W * 3;
  const raw = Buffer.alloc(H * stride);
  for (let y = 0; y < H; y++) {
    raw[y * stride] = 0;
    const band = (y > H * 0.42 && y < H * 0.58);
    for (let x = 0; x < W; x++) {
      const o = y * stride + 1 + x * 3;
      const c = band ? [255, 255, 255] : rgb;
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
const PNG = solidPng(320, 240, [80, 140, 220]);
const PNG_B64 = PNG.toString('base64');

/** 统一转发图标路径（forwardIcon.js 单源；作者 2026-12-19 14:22 裁定）。 */
const EXPECT_FWD_PATH = 'M13.2 5.1c0-.86 1.02-1.3 1.65-.73l7.06 6.4c.44.4.44 1.08 0 1.48l-7.06 6.4c-.63.57-1.65.13-1.65-.73v-2.9c-4.3.14-7.02 1.42-9.06 4.06-.5.65-1.55.2-1.4-.6.9-4.7 3.9-8.5 10.46-8.9V5.1z';

const FIXED = new Date(2026, 11, 9, 22, 30, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
const FRIEND1 = { userId: 'u-1', neblinkId: 'f1', name: 'Alice', avatarUrl: '', remark: '阿丽', since: iso(FIXED - 86400000) };
const FRIEND2 = { userId: 'u-2', neblinkId: 'f2', name: 'Bob', avatarUrl: '', remark: null, since: iso(FIXED - 86400000) };
const FILLERS = Array.from({ length: 22 }, (_, i) => ({
  id: i + 1,
  senderId: i % 2 ? 'me' : 'u-1',
  kind: 'text',
  body: `背景消息 ${i + 1}：把消息流撑过一屏，用于触发「回到底部」胶囊同屏校验。`,
  createdAt: iso(FIXED - 900000 + i * 1000),
}));
const TEXT_101 = '线上服务出现 502，帮忙排查一下';
const TEXT_102 = '收到，我转发给 Bot 看下';
const MSGS_C1 = [
  ...FILLERS,
  { id: 101, senderId: 'u-1', kind: 'text', body: TEXT_101, createdAt: iso(FIXED - 60000) },
  { id: 102, senderId: 'me', kind: 'text', body: TEXT_102, createdAt: iso(FIXED - 30000) },
  {
    id: 103, senderId: 'u-1', kind: 'image', body: '', createdAt: iso(FIXED - 15000),
    attachments: [{ id: 'att-1', name: 'photo.png', size: PNG.length, mime: 'image/png', state: 'ready', sha256: '' }],
  },
];
const CONVS = [
  { conversationId: 'c1', friend: FRIEND1, lastMessage: MSGS_C1[MSGS_C1.length - 1], unreadCount: 0 },
  { conversationId: 'c2', friend: FRIEND2, lastMessage: { id: 201, senderId: 'u-2', kind: 'text', body: 'Hello Bob', createdAt: iso(FIXED - 120000) }, unreadCount: 0 },
];
const BOTS = [
  { id: 10, name: 'CodeBot', description: '代码排障助手', sessionId: 'bot-sess-10', avatar: { color: '#18181b', pattern: 'grid', palette: ['#18181b', '#f4f4f5'] } },
];
const API_STUBS = {
  '/api/conversations': { status: 200, body: CONVS },
  '/api/conversations/c1/messages': { status: 200, body: MSGS_C1 },
  '/api/conversations/c2/messages': { status: 200, body: [CONVS[1].lastMessage] },
  '/api/friends': { status: 200, body: { friends: [FRIEND1, FRIEND2], incoming: [], outgoing: [] } },
  '/api/groups': { status: 200, body: [] },
  '/api/groups/invites': { status: 200, body: { incoming: [] } },
  '/api/bots': { status: 200, body: { bots: BOTS } },
  '/api/neblink/status': {
    status: 200,
    body: { loggedIn: true, relay: { available: false }, device: { id: 'self-1', name: 'Local PC', platform: 'windows' }, peers: [] },
  },
  '/api/friends/attachments/att-1': { status: 200, raw: PNG, contentType: 'image/png' },
  '/api/friends/u-2/messages': { status: 200, body: { id: 9001, senderId: 'me', kind: 'text', body: 'ok', createdAt: iso(FIXED) } },
};

async function shot(page, name) {
  if (!RECORD_DIR) return;
  await page.screenshot({ path: join(RECORD_DIR, name) });
}

async function touchLongPress(page, selector, { hold = 760 } = {}) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`touchLongPress: no box for ${selector}`);
  const x = Math.round(box.x + Math.min(box.width / 2, 60));
  const y = Math.round(box.y + box.height / 2);
  await page.evaluate(async ({ sel, cx, cy, ms }) => {
    const el = document.querySelector(sel);
    const mk = (type) => new TouchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: el, clientX: cx, clientY: cy, pageX: cx, pageY: cy, screenX: cx, screenY: cy, radiusX: 4, radiusY: 4, force: 1 })],
      targetTouches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: el, clientX: cx, clientY: cy, pageX: cx, pageY: cy, screenX: cx, screenY: cy, radiusX: 4, radiusY: 4, force: 1 })],
      changedTouches: [new Touch({ identifier: 1, target: el, clientX: cx, clientY: cy, pageX: cx, pageY: cy, screenX: cx, screenY: cy, radiusX: 4, radiusY: 4, force: 1 })],
    });
    el.dispatchEvent(mk('touchstart'));
    await new Promise((r) => setTimeout(r, ms));
    el.dispatchEvent(mk('touchend'));
  }, { sel: selector, cx: x, cy: y, ms: hold });
}

/** 当前视口内可见的一条消息行 id（滚动到顶时取第一条）。 */
async function visibleRowId(page) {
  return page.evaluate(() => {
    const flow = document.querySelector('.fm-flow');
    if (!flow) return null;
    const fr = flow.getBoundingClientRect();
    const rows = [...flow.querySelectorAll('.fm-msg')];
    const hit = rows.find((r) => {
      const b = r.getBoundingClientRect();
      return b.width > 10 && b.height > 10 && b.top >= fr.top - 1 && b.bottom <= fr.bottom + 1
        && b.top < window.innerHeight && b.bottom > 0;
    });
    return hit ? String(hit.dataset.messageId || '') : null;
  });
}

/** 探针：当前打开的消息菜单里「转发」项图标（手机锚定浮层图标位）。 */
const probeMenuForwardIcon = (page) => page.evaluate(() => {
  const scope = document.querySelector('.nf-anchor-menu') || document.querySelector('.fm-context-menu') || document.querySelector('.mobile-pop-sheet');
  const items = [...(scope?.querySelectorAll('[role="menuitem"], button') || [])];
  const fwd = items.find((b) => (b.textContent || '').trim() === '转发');
  const svg = fwd?.querySelector('.ui-btn-ic svg') || null;
  const cs = svg ? getComputedStyle(svg) : null;
  return {
    anchored: !!document.querySelector('.nf-anchor-menu'),
    hasIcon: !!svg,
    iconId: svg?.getAttribute('data-icon') || null,
    path: svg?.querySelector('path')?.getAttribute('d') || null,
    fill: cs?.fill || null,
    stroke: cs?.stroke || null,
    btnClass: fwd?.className || null,
    btnRadius: fwd ? getComputedStyle(fwd).borderRadius : null,
    btnMinH: fwd ? getComputedStyle(fwd).minHeight : null,
    allStdMenuBtn: items.length > 0 && items.every((b) => b.classList.contains('ui-btn') && b.classList.contains('ui-btn-menu') && !!b.querySelector('.ui-btn-ic svg')),
  };
});

async function enterViaContextMenu(page, rowId) {
  await page.evaluate((id) => {
    const row = document.querySelector(`.fm-flow .fm-msg[data-message-id="${id}"]`);
    if (!row) return;
    const b = row.querySelector('.fm-msg-bubble') || row;
    const r = b.getBoundingClientRect();
    b.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: Math.max(4, Math.round(r.left + Math.min(r.width / 2, 80))),
      clientY: Math.max(4, Math.round(r.top + r.height / 2)),
    }));
  }, rowId);
  await page.waitForSelector('.nf-anchor-menu, .fm-context-menu', { timeout: 5000 });
  const icon = await probeMenuForwardIcon(page);
  await page.locator('.nf-anchor-menu [role="menuitem"], .fm-context-menu [role="menuitem"], .mobile-pop-sheet button', { hasText: /^多选转发$/ }).first().click();
  await page.waitForTimeout(250);
  return icon;
}

async function enterViaLongPress(page, rowId) {
  await touchLongPress(page, `.fm-flow .fm-msg[data-message-id="${rowId}"]`);
  await page.waitForTimeout(200);
  await page.waitForSelector('.nf-anchor-menu, .fm-context-menu', { timeout: 5000 });
  const icon = await probeMenuForwardIcon(page);
  await page.locator('.nf-anchor-menu [role="menuitem"], .fm-context-menu [role="menuitem"], .mobile-pop-sheet button', { hasText: /^多选转发$/ }).first().click();
  await page.waitForTimeout(250);
  return icon;
}

/** 多选态读数（真 DOM）。 */
const selectState = (page) => page.evaluate(() => {
  const bar = document.querySelector('.fm-select-bar');
  const flow = document.querySelector('.fm-flow');
  return {
    barPresent: !!bar,
    barHidden: bar ? !!bar.hidden : null,
    barDisplay: bar ? getComputedStyle(bar).display : null,
    checks: document.querySelectorAll('.fm-flow .fm-msg-check').length,
    mode: !!(flow && flow.classList.contains('fm-select-mode')),
    selectedRows: document.querySelectorAll('.fm-flow .fm-msg.fm-selected').length,
    selectedData: [...document.querySelectorAll('.fm-flow .fm-msg')].filter((r) => r.dataset.selected === '1').length,
    forwardDisabled: document.querySelector('.fm-select-forward')?.disabled ?? null,
    badgeText: document.querySelector('[data-testid="nf-select-count"]')?.textContent ?? null,
    badgeHidden: document.querySelector('[data-testid="nf-select-count"]')?.hidden ?? null,
    badgeClass: document.querySelector('[data-testid="nf-select-count"]')?.className ?? null,
    fwdIconPath: document.querySelector('.fm-select-forward svg[data-icon="forward-entry"] path')?.getAttribute('d') ?? null,
    legacyForwardIcon: !!document.querySelector('.fm-select-forward [data-lucide="forward"], .fm-select-forward .lucide-forward'),
  };
});

/** 两矩形相交？边贴边（容差 0.5px）不算交叠。 */
const intersects = (a, b) => !(
  a.right <= b.left + 0.5 || b.right <= a.left + 0.5
  || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5
);

async function readGeometry(page) {
  return page.evaluate(() => {
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: 0, h: 0, left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1), zero: true };
      return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
    };
    const q = (s) => document.querySelector(s);
    const bar = q('.fm-select-bar');
    const exit = q('.fm-select-exit');
    const fw = q('.fm-select-forward');
    const badge = q('[data-testid="nf-select-count"]');
    const pill = q('.fm-modal .scroll-new-pill');
    const composer = q('.fm-input-bar');
    const dock = q('#mobile-dock');
    const pillVisible = !!(pill && !pill.classList.contains('hidden') && !pill.hidden);
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      bar: rectOf(bar),
      exit: rectOf(exit),
      fw: rectOf(fw),
      badge: rectOf(badge),
      pill: rectOf(pill),
      pillVisible,
      pillHiddenClass: pill ? pill.classList.contains('hidden') : null,
      pillText: pill ? String(pill.textContent || '').trim() : null,
      composer: rectOf(composer),
      dock: rectOf(dock),
      fabClass: exit && fw ? [exit.className, fw.className] : [],
    };
  });
}

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod);
try {
  // ══════════════════════════════════════════════════════════════════════
  // 1. 桌面 1440×900：选中反馈挂/卸 + 注入文本格式 + 切会话隔离
  // ══════════════════════════════════════════════════════════════════════
  {
    const session = await createSession(browser, { width: 1440, height: 900, clock: FIXED, apiStubs: API_STUBS });
    await session.boot({
      config: { llm: { providers: {} }, features: { friends: true, bots: true } },
      sessions: [{ id: 'main-spider', name: 'Spider' }],
    });
    const { page } = session;
    const posts = [];
    page.on('request', (r) => {
      if (r.method() !== 'POST') return;
      const u = new URL(r.url());
      if (/\/api\/friends\/[^/]+\/messages$/.test(u.pathname)) {
        let body = null;
        try { body = r.postDataJSON(); } catch { body = r.postData(); }
        posts.push({ url: u.pathname, body });
      }
    });
    await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'light'); });
    await page.waitForTimeout(250);
    await page.click('#messages-btn');
    await page.waitForTimeout(500);
    await page.click('.fm-row[data-conversation-id="c1"]');
    await page.waitForTimeout(600);
    await page.waitForFunction(() => document.querySelectorAll('.fm-flow .fm-msg').length >= 25, { timeout: 10000 });

    const row101 = page.locator('.fm-flow .fm-msg[data-message-id="101"]').first();
    await row101.locator('.fm-msg-bubble').first().click({ button: 'right' });
    await page.waitForTimeout(200);
    const dMenu = await page.evaluate(() => {
      const menu = document.querySelector('.fm-context-menu');
      const items = [...(menu?.querySelectorAll('[role="menuitem"]') || [])];
      const fwd = items.find((b) => (b.textContent || '').trim() === '转发');
      const svg = fwd?.querySelector('.ui-btn-ic svg') || null;
      const scs = svg ? getComputedStyle(svg) : null;
      const fcs = fwd ? getComputedStyle(fwd) : null;
      return {
        items: items.map((b) => (b.textContent || '').trim()),
        allStdMenuBtn: items.length > 0 && items.every((b) => b.classList.contains('ui-btn') && b.classList.contains('ui-btn-menu') && !!b.querySelector('.ui-btn-ic svg')),
        fwdIconId: svg?.getAttribute('data-icon') || null,
        fwdIconFill: scs?.fill || null,
        fwdIconStroke: scs?.stroke || null,
        fwdRadius: fcs?.borderRadius || null,
        fwdMinH: fcs?.minHeight || null,
        hasLegacyForward: !!menu.querySelector('[data-lucide="forward"], .lucide-forward'),
      };
    });
    ok('入口一致性·桌面 1440 右键玻璃菜单：全部动作项 = UI Kit 标准菜单键（.ui-btn.ui-btn-menu + 图标槽），「转发」项 = 统一曲线箭头（非旧 lucide forward）',
      dMenu.allStdMenuBtn && dMenu.items.includes('转发')
        && dMenu.fwdIconId === 'forward-entry' && dMenu.fwdIconStroke === 'none'
        && dMenu.fwdIconFill !== 'none' && dMenu.fwdIconFill !== 'rgba(0, 0, 0, 0)'
        && parseFloat(dMenu.fwdRadius) >= 999 && parseFloat(dMenu.fwdMinH) >= 36
        && !dMenu.hasLegacyForward,
      JSON.stringify(dMenu));
    await page.locator('.fm-context-menu [role="menuitem"]', { hasText: /^多选转发$/ }).first().click();
    await page.waitForTimeout(250);

    // ── ① 选中态挂/卸 ────────────────────────────────────────────────
    const beforeSel = await page.evaluate(() => {
      const row = document.querySelector('.fm-flow .fm-msg[data-message-id="101"]');
      const check = row.querySelector('.fm-msg-check');
      const bubble = row.querySelector('[data-nf-bubble]');
      const cs = getComputedStyle(check);
      const bs = bubble ? getComputedStyle(bubble) : null;
      return {
        rowCls: row.className,
        checkHasSvg: !!check.querySelector('svg'),
        checkBg: cs.backgroundColor, checkBorder: cs.borderTopColor, checkColor: cs.color,
        bubbleOutlineStyle: bs ? bs.outlineStyle : null,
        bubbleOutlineWidth: bs ? bs.outlineWidth : null,
      };
    });
    ok('选中反馈·选中前：勾选圆已挂且对勾图标真渲染为 SVG；气泡无选中描边',
      beforeSel.checkHasSvg === true && !beforeSel.rowCls.split(/\s+/).includes('fm-selected')
        && beforeSel.checkBg === 'rgba(0, 0, 0, 0)' && beforeSel.checkColor === 'rgba(0, 0, 0, 0)'
        && beforeSel.bubbleOutlineStyle === 'none',
      JSON.stringify(beforeSel));

    await page.locator('.fm-flow .fm-msg[data-message-id="101"] [data-testid="nf-select-check"]').click();
    await page.waitForTimeout(350);
    const onSel = await page.evaluate(() => {
      const row = document.querySelector('.fm-flow .fm-msg[data-message-id="101"]');
      const check = row.querySelector('.fm-msg-check');
      const bubble = row.querySelector('[data-nf-bubble]');
      const cs = getComputedStyle(check);
      const bs = getComputedStyle(bubble);
      return {
        rowCls: row.className, dataSelected: row.dataset.selected,
        ariaChecked: check.getAttribute('aria-checked'),
        checkBg: cs.backgroundColor, checkBorder: cs.borderTopColor, checkColor: cs.color,
        bubbleOutline: bs.outline, bubbleOutlineOffset: bs.outlineOffset,
      };
    });
    ok('选中反馈·选中：气泡 sapphire 描边 + 勾选圆 sapphire 实心白勾 + fm-selected/aria 双面',
      onSel.rowCls.split(/\s+/).includes('fm-selected') && onSel.dataSelected === '1'
        && onSel.ariaChecked === 'true'
        && onSel.checkBg === 'rgb(91, 127, 191)' && onSel.checkBorder === 'rgb(91, 127, 191)'
        && onSel.checkColor === 'rgb(255, 255, 255)'
        && onSel.bubbleOutline === 'rgb(91, 127, 191) solid 2px' && onSel.bubbleOutlineOffset === '2px',
      JSON.stringify(onSel));

    await page.locator('.fm-flow .fm-msg[data-message-id="101"] [data-testid="nf-select-check"]').click();
    await page.waitForTimeout(350);
    const offSel = await page.evaluate(() => {
      const row = document.querySelector('.fm-flow .fm-msg[data-message-id="101"]');
      const check = row.querySelector('.fm-msg-check');
      const bubble = row.querySelector('[data-nf-bubble]');
      const cs = getComputedStyle(check);
      const bs = getComputedStyle(bubble);
      return {
        rowCls: row.className, dataSelected: row.dataset.selected,
        ariaChecked: check.getAttribute('aria-checked'),
        checkBg: cs.backgroundColor, checkColor: cs.color,
        bubbleOutlineStyle: bs.outlineStyle, bubbleOutlineWidth: bs.outlineWidth,
      };
    });
    ok('选中反馈·取消：类/数据/描边/勾选实心全部卸下（回到未选中透明档）',
      !offSel.rowCls.split(/\s+/).includes('fm-selected') && offSel.dataSelected === '0'
        && offSel.ariaChecked === 'false'
        && offSel.checkBg === 'rgba(0, 0, 0, 0)' && offSel.checkColor === 'rgba(0, 0, 0, 0)'
        && offSel.bubbleOutlineStyle === 'none',
      JSON.stringify(offSel));

    // 图片行（无气泡，附件组 .pop-group）选中描边
    await page.locator('.fm-flow .fm-msg[data-message-id="103"] [data-testid="nf-select-check"]').click();
    await page.waitForTimeout(300);
    const imgSel = await page.evaluate(() => {
      const row = document.querySelector('.fm-flow .fm-msg[data-message-id="103"]');
      const group = row.querySelector(':scope > .pop-group');
      const bs = group ? getComputedStyle(group) : null;
      return {
        rowCls: row.className, hasImg: !!row.querySelector('img'),
        groupOutline: bs ? bs.outline : null, groupOffset: bs ? bs.outlineOffset : null,
      };
    });
    ok('选中反馈·图片行：附件组 .pop-group 同款 sapphire 描边（图片正常渲染）',
      imgSel.rowCls.split(/\s+/).includes('fm-selected') && imgSel.hasImg
        && imgSel.groupOutline === 'rgb(91, 127, 191) solid 2px' && imgSel.groupOffset === '2px',
      JSON.stringify(imgSel));
    // 只留 101 + 103（一条文字 + 一张图片）送 Bot
    await page.locator('.fm-flow .fm-msg[data-message-id="101"] [data-testid="nf-select-check"]').click();
    await page.waitForTimeout(250);

    // ── 作者 2026-12-19 10:48 / 14:22 裁定：标准计数角标 + 统一转发图标 + 圆按钮图标-only ──
    const dbadge = await page.evaluate(() => {
      const badge = document.querySelector('[data-testid="nf-select-count"]');
      const fw = document.querySelector('.fm-select-forward');
      const cs = badge ? getComputedStyle(badge) : null;
      const fcs = fw ? getComputedStyle(fw) : null;
      const fr = fw ? fw.getBoundingClientRect() : null;
      const pathOf = (sel) => document.querySelector(sel)?.getAttribute('d') || null;
      const directText = fw ? [...fw.childNodes].filter((n) => n.nodeType === 3 && String(n.textContent || '').trim()).length : -1;
      return {
        badgeClass: badge?.className || null,
        badgeBg: cs?.backgroundColor || null, badgeColor: cs?.color || null,
        badgeBorder: cs?.borderTopWidth || null, badgeOutline: cs?.outlineStyle || null,
        badgeShadow: cs?.boxShadow || null,
        badgeVisibleText: badge?.textContent || null,
        fwClass: fw?.className || null,
        fwW: fr ? +fr.width.toFixed(1) : null, fwH: fr ? +fr.height.toFixed(1) : null,
        fwRadius: fcs?.borderRadius || null,
        fwSvgCount: fw ? fw.querySelectorAll('svg').length : 0,
        fwSharedPath: pathOf('.fm-select-forward svg[data-icon="forward-entry"] path'),
        footerSharedPath: pathOf('.fm-flow .fm-msg[data-message-id="101"] .fm-msg-actions button svg[data-icon="forward-entry"] path'),
        cornerSharedPath: pathOf('.fm-flow .fm-msg[data-message-id="103"] .pop-media-canvas svg[data-icon="forward-entry"] path'),
        directTextNodes: directText,
        legacyForward: !!document.querySelector('[data-lucide="forward"], .lucide-forward'),
      };
    });
    ok('裁定①·计数角标 = 现有标准角标（.nf-count-badge 绿底白字/无边框无描边，旧 .fm-select-fab-badge 已退役）',
      (dbadge.badgeClass || '').split(/\s+/).includes('nf-count-badge')
        && !(dbadge.badgeClass || '').includes('fm-select-fab-badge')
        && dbadge.badgeBg === 'rgb(7, 193, 96)' && dbadge.badgeColor === 'rgb(255, 255, 255)'
        && dbadge.badgeBorder === '0px' && dbadge.badgeOutline === 'none' && dbadge.badgeShadow === 'none'
        && dbadge.badgeVisibleText === '2',
      JSON.stringify(dbadge));
    ok('裁定②·多选转发钮 = 圆按钮（.g2-fab）+ 只有图标无可见文字 + 统一转发图标（Canvas 角键同字形）',
      (dbadge.fwClass || '').includes('g2-fab') && dbadge.fwW === dbadge.fwH
        && parseFloat(dbadge.fwRadius) >= dbadge.fwW / 2
        && dbadge.fwSvgCount === 1 && dbadge.directTextNodes === 0
        && dbadge.fwSharedPath === EXPECT_FWD_PATH
        && dbadge.footerSharedPath === EXPECT_FWD_PATH
        && dbadge.cornerSharedPath === EXPECT_FWD_PATH
        && !dbadge.legacyForward,
      JSON.stringify(dbadge));

    // 多选态滚动末端净空（桌面 1440）：滚到底时最后一条完整落在悬浮钮组与输入条之上
    const dClear = await page.evaluate(async () => {
      const flow = document.querySelector('.fm-flow');
      flow.scrollTop = flow.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      flow.dispatchEvent(new Event('scroll'));
      const rows = [...flow.querySelectorAll('.fm-msg')];
      const last = rows[rows.length - 1];
      const lr = last.getBoundingClientRect();
      const bar = document.querySelector('.fm-select-bar').getBoundingClientRect();
      const fw = document.querySelector('.fm-select-forward').getBoundingClientRect();
      const composer = document.querySelector('.fm-input-bar').getBoundingClientRect();
      const fcs = getComputedStyle(flow);
      return {
        lastBottom: +lr.bottom.toFixed(1), barTop: +bar.top.toFixed(1), fwTop: +fw.top.toFixed(1),
        composerTop: +composer.top.toFixed(1),
        gapBar: +(bar.top - lr.bottom).toFixed(1),
        endPad: fcs.getPropertyValue('--fm-select-end-pad').trim(),
        paddingBottom: fcs.paddingBottom,
        atBottom: flow.scrollHeight - flow.clientHeight - flow.scrollTop < 2,
      };
    });
    ok('滚动末端净空·桌面 1440 多选态滚到底：最后一条底边 < 悬浮钮组顶边 - 6px 且 < 输入条顶边（净空随态生效）',
      dClear.atBottom && dClear.gapBar >= 6 && dClear.lastBottom < dClear.composerTop
        && /px$/.test(dClear.endPad) && parseFloat(dClear.endPad) > 0,
      JSON.stringify(dClear));
    await shot(page, 'desktop-select-text-image-light.png');

    // ── ③ 注入文本格式：Bot WS（文字 + 图片 = 一条普通用户消息 + 普通附件） ──
    await page.locator('[data-testid="nf-select-forward"]').click();
    await page.waitForSelector('[data-testid="nf-forward-picker"]', { timeout: 5000 });
    await page.locator('[data-testid="nf-forward-item-bot"]', { hasText: 'CodeBot' }).first().click();
    await page.waitForSelector('[data-testid="nf-forward-confirm-card"]', { timeout: 5000 });
    const pickerIcon = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="nf-forward-confirm-card"]');
      const ic = card?.querySelector('.nf-fwd-confirm-icon svg[data-icon="forward-entry"]');
      return {
        titleText: (card?.querySelector('.nf-fwd-confirm-title')?.textContent || '').trim(),
        icon: !!ic,
        path: ic?.querySelector('path')?.getAttribute('d') || null,
      };
    });
    ok('入口一致性·转发选择器确认卡：标题前置统一转发图标（与 Canvas 角键同字形），文案仍逐字「发送给」',
      pickerIcon.icon && pickerIcon.titleText === '发送给'
        && pickerIcon.path === EXPECT_FWD_PATH,
      JSON.stringify(pickerIcon));
    await page.locator('[data-testid="nf-forward-confirm-send"]').click();
    await page.waitForSelector('.nebflow-toast.nebflow-toast-success', { timeout: 5000 });
    await page.waitForTimeout(400);
    const botFrame = await page.evaluate(() => {
      const sent = window.__wsSent || [];
      return sent.find((f) => f && f.sessionId === 'bot-sess-10' && typeof f.content === 'string')
        || sent.find((f) => f && f.sessionId === 'bot-sess-10') || null;
    });
    const expectBotText = `${TEXT_101}\n\n转发自 阿丽`;
    ok('注入格式·Bot：一条普通用户消息正文 = 原文逐字 + 来源行',
      !!botFrame && botFrame.content === expectBotText,
      `got=${botFrame && JSON.stringify(botFrame.content)}`);
    ok('注入格式·Bot：无 refs / 无「[引用 · …]」/ 无 nfmsg://（不落 quote）',
      !!botFrame && (!botFrame.refs || botFrame.refs.length === 0)
        && !String(botFrame.content || '').includes('[引用 ·')
        && !String(botFrame.content || '').includes('nfmsg://'),
      JSON.stringify({ refs: botFrame && botFrame.refs, content: botFrame && botFrame.content }));
    const att0 = botFrame && Array.isArray(botFrame.attachments) && botFrame.attachments[0] ? botFrame.attachments[0] : null;
    ok('注入格式·Bot：图片作为普通 wireAtt 携带（mime/name/base64/size 逐值）',
      !!att0 && att0.mimeType === 'image/png' && att0.name === 'photo.png'
        && att0.data === PNG_B64 && Number(att0.size) === PNG.length
        && (!botFrame.attachments || botFrame.attachments.length === 1),
      JSON.stringify(att0 && { mimeType: att0.mimeType, name: att0.name, size: att0.size, dataLen: String(att0.data || '').length }));

    // 转发成功自动退出多选（iso：重新进入是普通态）
    const afterBot = await selectState(page);
    ok('注入格式·Bot：发送后自动退出多选（工具条隐藏 + 零勾选面 + 零选中）',
      afterBot.barHidden === true && afterBot.checks === 0 && afterBot.mode === false
        && afterBot.selectedRows === 0 && afterBot.selectedData === 0,
      JSON.stringify(afterBot));

    // ── ③b 注入格式·社媒 REST：文字 101 + 102 + 图片 103 合并一条普通消息 ──
    await page.locator('.fm-flow .fm-msg[data-message-id="102"] .fm-msg-bubble').first().click({ button: 'right' });
    await page.waitForTimeout(200);
    await page.locator('.fm-context-menu [role="menuitem"]', { hasText: /^多选转发$/ }).first().click();
    await page.waitForTimeout(250);
    for (const id of ['103', '101', '102']) {
      await page.locator(`.fm-flow .fm-msg[data-message-id="${id}"] [data-testid="nf-select-check"]`).click();
      await page.waitForTimeout(80);
    }
    const sel3 = await selectState(page);
    ok('选中计数：角标 = 已选条数 + 转发钮 aria-label「转发 3」',
      sel3.badgeText === '3' && sel3.badgeHidden === false
        && (await page.locator('.fm-select-forward').getAttribute('aria-label')) === '转发 3'
        && sel3.forwardDisabled === false,
      JSON.stringify(sel3));
    await page.locator('[data-testid="nf-select-forward"]').click();
    await page.waitForSelector('[data-testid="nf-forward-picker"]', { timeout: 5000 });
    await page.locator('[data-testid="nf-forward-item-friend"]', { hasText: 'Bob' }).first().click();
    await page.waitForSelector('[data-testid="nf-forward-confirm-card"]', { timeout: 5000 });
    const beforePosts = posts.length;
    await page.locator('[data-testid="nf-forward-confirm-send"]').click();
    await page.waitForSelector('.nebflow-toast.nebflow-toast-success', { timeout: 5000 });
    await page.waitForTimeout(400);
    const newPosts = posts.slice(beforePosts);
    const expectSocialText = `${TEXT_101}\n\n${TEXT_102}\n\n转发自 阿丽`;
    ok('注入格式·社媒：1 条普通消息 POST（窗口序逐字原文、条间空行、末尾来源行）',
      newPosts.length === 1 && newPosts[0].url === '/api/friends/u-2/messages'
        && newPosts[0].body && newPosts[0].body.body === expectSocialText,
      JSON.stringify(newPosts.map((p) => p.body)));
    ok('注入格式·社媒：图片作为普通附件 id 携带（attachments=["att-1"]）+ 无引用坐标',
      newPosts.length === 1 && Array.isArray(newPosts[0].body.attachments)
        && JSON.stringify(newPosts[0].body.attachments) === JSON.stringify(['att-1'])
        && newPosts[0].body.replyToMessageId === undefined,
      JSON.stringify(newPosts[0] && newPosts[0].body));

    // ── ② 切会话（renderChatModal 重建）自动结束并按会话隔离 ──────────────
    await page.locator('.fm-flow .fm-msg[data-message-id="102"] .fm-msg-bubble').first().click({ button: 'right' });
    await page.waitForTimeout(200);
    await page.locator('.fm-context-menu [role="menuitem"]', { hasText: /^多选转发$/ }).first().click();
    await page.waitForTimeout(250);
    await page.locator('.fm-flow .fm-msg[data-message-id="102"] [data-testid="nf-select-check"]').click();
    await page.waitForTimeout(150);
    const inSel = await selectState(page);
    ok('切会话前：多选态在场且已选 1 条', inSel.barHidden === false && inSel.selectedRows === 1 && inSel.checks >= 25, JSON.stringify(inSel));
    await page.click('.fm-row[data-conversation-id="c2"]');
    await page.waitForTimeout(600);
    const switchedState = await page.evaluate(() => ({
      checks: document.querySelectorAll('.fm-flow .fm-msg-check').length,
      selectedRows: document.querySelectorAll('.fm-flow .fm-msg.fm-selected').length,
      selectedData: [...document.querySelectorAll('.fm-flow .fm-msg')].filter((r) => r.dataset.selected === '1').length,
      mode: !!document.querySelector('.fm-flow.fm-select-mode'),
      barVisible: !!document.querySelector('.fm-select-bar') && !document.querySelector('.fm-select-bar').hidden,
      flowText: (document.querySelector('.fm-flow')?.textContent || '').slice(0, 40),
    }));
    ok('离开会话·切会话：新会话是普通态（零勾选面/零选中/零多选条）',
      switchedState.checks === 0 && switchedState.selectedRows === 0 && switchedState.selectedData === 0
        && switchedState.mode === false && switchedState.barVisible === false
        && switchedState.flowText.includes('Hello Bob'),
      JSON.stringify(switchedState));
    await page.click('.fm-row[data-conversation-id="c1"]');
    await page.waitForTimeout(600);
    const backState = await selectState(page);
    ok('离开会话·切回原会话：选择按会话隔离已清空（普通态，无需手动退出）',
      backState.checks === 0 && backState.mode === false && backState.selectedRows === 0
        && backState.selectedData === 0 && backState.barHidden !== false,
      JSON.stringify(backState));
    // 再进多选仍正常（未卡死）
    await page.locator('.fm-flow .fm-msg[data-message-id="101"] .fm-msg-bubble').first().click({ button: 'right' });
    await page.waitForTimeout(200);
    await page.locator('.fm-context-menu [role="menuitem"]', { hasText: /^多选转发$/ }).first().click();
    await page.waitForTimeout(250);
    const reentered = await selectState(page);
    ok('离开会话后重新进入：多选条正常打开且初始 0 选', reentered.barHidden === false && reentered.checks >= 25 && reentered.forwardDisabled === true && reentered.selectedRows === 0, JSON.stringify(reentered));
    // 浏览器返回（popstate）：桌面无手机手势返回栈干扰，直接派发真 PopStateEvent 验证统一收口
    await page.locator('.fm-flow .fm-msg[data-message-id="101"] [data-testid="nf-select-check"]').click();
    await page.waitForTimeout(150);
    const prePop = await selectState(page);
    ok('离开事件「popstate」前多选态在场（已选 1 条）', prePop.barHidden === false && prePop.selectedRows === 1, JSON.stringify(prePop));
    await page.evaluate(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await page.waitForTimeout(250);
    const postPop = await selectState(page);
    ok('离开事件「popstate」⇒ 自动退出转发态并清空选择', postPop.barHidden === true && postPop.checks === 0 && postPop.mode === false && postPop.selectedRows === 0 && postPop.selectedData === 0 && postPop.forwardDisabled === true, JSON.stringify(postPop));
    await session.close();
  }

  // ══════════════════════════════════════════════════════════════════════
  // 1b. 桌面弹层宽度自适应（作者 2026-12-19 17:10 报障「选框电脑端空白的区域
  //     怎么这么大」）：1440×900 与 1280×800 两档
  //     · 面板右内缘（rect.right − border-right）− 最长标签右缘 ≤ 24px
  //     · 同一面板内各项等宽；面板宽夹在 [140, 280]
  // ══════════════════════════════════════════════════════════════════════
  for (const [vw, vh] of [[1440, 900], [1280, 800]]) {
    const session = await createSession(browser, { width: vw, height: vh, clock: FIXED, apiStubs: API_STUBS });
    await session.boot({
      config: { llm: { providers: {} }, features: { friends: true, bots: true } },
      sessions: [{ id: 'main-spider', name: 'Spider' }],
    });
    const { page } = session;
    await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'light'); });
    await page.waitForTimeout(250);
    await page.click('#messages-btn');
    await page.waitForTimeout(500);
    await page.click('.fm-row[data-conversation-id="c1"]');
    await page.waitForTimeout(600);
    await page.waitForFunction(() => document.querySelectorAll('.fm-flow .fm-msg').length >= 25, { timeout: 10000 });

    await page.locator('.fm-flow .fm-msg[data-message-id="101"] .fm-msg-bubble').first().click({ button: 'right' });
    await page.waitForTimeout(200);
    const mw = await page.evaluate(() => {
      const menu = document.querySelector('.fm-context-menu');
      if (!menu) return null;
      const mr = menu.getBoundingClientRect(); const ms = getComputedStyle(menu);
      const borderR = parseFloat(ms.borderRightWidth) || 0;
      const items = [...menu.querySelectorAll('.ui-btn.ui-btn-menu')];
      const labels = items.map((b) => b.querySelector('.ui-btn-label')).filter(Boolean);
      const maxLabelRight = labels.length ? Math.max(...labels.map((l) => l.getBoundingClientRect().right)) : 0;
      return {
        panelW: Math.round(mr.width * 10) / 10,
        innerRight: Math.round((mr.right - borderR) * 10) / 10,
        maxLabelRight: Math.round(maxLabelRight * 10) / 10,
        gap: Math.round(((mr.right - borderR) - maxLabelRight) * 10) / 10,
        itemWidths: items.map((b) => Math.round(b.getBoundingClientRect().width * 10) / 10),
        titles: items.map((b) => b.getAttribute('title') || ''),
        maxWidth: ms.maxWidth, minWidth: ms.minWidth,
      };
    });
    ok(`桌面 ${vw} 弹层宽度自适应：面板右内缘 − 最长标签右缘 ≤ 24px`,
      !!mw && mw.gap >= 0 && mw.gap <= 24,
      JSON.stringify(mw));
    ok(`桌面 ${vw} 弹层宽度自适应：同一面板各项等宽且面板宽 ∈ [140, 280]（带 title）`,
      !!mw && mw.itemWidths.length >= 2
        && mw.itemWidths.every((w) => Math.abs(w - mw.itemWidths[0]) < 0.6)
        && mw.panelW >= 140 && mw.panelW <= 280
        && mw.titles.every(Boolean),
      JSON.stringify(mw));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(120);
    await page.evaluate(() => { document.querySelectorAll('.fm-context-menu').forEach((e) => e.remove()); });

    // 文件树右键菜单（同一共享面板族 .explorer-context-menu）：同一宽度口径
    await page.click('#files-btn');
    await page.waitForTimeout(350);
    await page.waitForSelector('.explorer-item', { timeout: 5000 });
    await page.locator('.explorer-item').first().click({ button: 'right' });
    await page.waitForSelector('.explorer-context-menu', { timeout: 4000 });
    const ew = await page.evaluate(() => {
      const menu = document.querySelector('.explorer-context-menu');
      if (!menu) return null;
      const mr = menu.getBoundingClientRect(); const ms = getComputedStyle(menu);
      const borderR = parseFloat(ms.borderRightWidth) || 0;
      const items = [...menu.querySelectorAll('button')];
      let maxTextRight = 0;
      for (const b of items) {
        for (const lab of b.querySelectorAll('.fm-menu-label')) {
          const range = document.createRange();
          range.selectNodeContents(lab);
          for (const r of range.getClientRects()) {
            if (r.width > 1 && r.height > 1) maxTextRight = Math.max(maxTextRight, r.right);
          }
        }
      }
      const innerRight = mr.right - borderR;
      return {
        panelW: Math.round(mr.width * 10) / 10,
        gap: Math.round((innerRight - maxTextRight) * 10) / 10,
        itemWidths: items.map((b) => Math.round(b.getBoundingClientRect().width * 10) / 10),
        titles: items.map((b) => b.getAttribute('title') || ''),
      };
    });
    ok(`桌面 ${vw} 文件树右键弹层：面板右内缘 − 最长标签右缘 ≤ 24px，各项等宽且面板宽 ≤ 280`,
      !!ew && ew.gap >= 0 && ew.gap <= 24
        && ew.itemWidths.length >= 2 && ew.itemWidths.every((w) => Math.abs(w - ew.itemWidths[0]) < 0.6)
        && ew.panelW >= 140 && ew.panelW <= 280 && ew.titles.every(Boolean),
      JSON.stringify(ew));
    await session.close();
  }

  // ══════════════════════════════════════════════════════════════════════
  // 2. 手机层 390×844 与 320×700：胶囊 + 悬浮钮 + 输入框 + dock 几何 +
  //    全部「离开会话」动作自动退出
  // ══════════════════════════════════════════════════════════════════════
  for (const [vw, vh] of [[390, 844], [320, 700]]) {
    const session = await createSession(browser, { width: vw, height: vh, clock: FIXED, apiStubs: API_STUBS, hasTouch: true, isMobile: true });
    await session.boot({
      config: { llm: { providers: {} }, features: { friends: true, bots: true } },
      sessions: [{ id: 'main-spider', name: 'Spider' }],
    });
    const { page } = session;
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.body.classList.add('mobile-layer');
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.getElementById('messages-btn')?.click());
    await page.waitForTimeout(450);
    await page.click('.fm-row[data-conversation-id="c1"]');
    await page.waitForTimeout(500);
    await page.waitForFunction(() => document.querySelectorAll('.fm-flow .fm-msg').length >= 25, { timeout: 10000 });

    // 用户上翻：真实 pointerdown + scrollTop=0 + scroll 事件 ⇒ 回到底部胶囊出现
    await page.evaluate(() => {
      const flow = document.querySelector('.fm-flow');
      flow.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      flow.scrollTop = 0;
      flow.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(350);
    const pillBefore = await readGeometry(page);
    ok(`${vw}: 上翻后「回到底部」胶囊真实可见`, pillBefore.pillVisible && pillBefore.pill && pillBefore.pill.w > 0 && pillBefore.pillText === '回到底部', JSON.stringify({ pill: pillBefore.pill, visible: pillBefore.pillVisible, text: pillBefore.pillText }));

    // 长按可见行进入多选（手机真实入口）
    const rowId = await visibleRowId(page);
    ok(`${vw}: 手机层会话流可滚动且顶部有可见消息行`, !!rowId, `rowId=${rowId}`);
    const menuIcon = await enterViaLongPress(page, rowId);
    ok(`${vw}: 入口一致性·手机长按锚定菜单「转发」项 = 统一转发图标（实心曲线箭头，继承 currentColor，非旧 lucide 描边）且全部动作项 = 标准菜单键`,
      menuIcon.anchored && menuIcon.hasIcon && menuIcon.iconId === 'forward-entry'
        && menuIcon.path === EXPECT_FWD_PATH
        && menuIcon.stroke === 'none' && menuIcon.fill !== 'none' && menuIcon.fill !== 'rgba(0, 0, 0, 0)'
        && menuIcon.allStdMenuBtn
        && parseFloat(menuIcon.btnRadius) >= 999 && parseFloat(menuIcon.btnMinH) >= 44,
      JSON.stringify(menuIcon));
    const b0 = await selectState(page);
    ok(`${vw}: 长按 → 多选转发进入多选态（工具条在场、0 选禁用转发）`,
      b0.barHidden === false && b0.forwardDisabled === true && b0.selectedRows === 0 && b0.checks >= 25,
      JSON.stringify(b0));

    // 程序化勾选 101（文字）+ 103（图片）而不滚动页面（保持胶囊可见同屏）
    await page.evaluate(() => {
      for (const id of ['101', '103']) {
        document.querySelector(`.fm-flow .fm-msg[data-message-id="${id}"] .fm-msg-check`)?.click();
      }
    });
    await page.waitForTimeout(350);
    const selMobile = await page.evaluate(() => {
      const rows = ['101', '103'].map((id) => {
        const r = document.querySelector(`.fm-flow .fm-msg[data-message-id="${id}"]`);
        const b = r ? (r.querySelector('[data-nf-bubble]') || r.querySelector(':scope > .pop-group')) : null;
        const ck = r ? r.querySelector('.fm-msg-check') : null;
        const bs = b ? getComputedStyle(b) : null;
        const cs = ck ? getComputedStyle(ck) : null;
        return { id, selected: r ? r.classList.contains('fm-selected') : null, svg: !!(ck && ck.querySelector('svg')), bg: cs?.backgroundColor, color: cs?.color, outline: bs?.outline };
      });
      const badge = document.querySelector('[data-testid="nf-select-count"]');
      const fw = document.querySelector('.fm-select-forward');
      const bcs = badge ? getComputedStyle(badge) : null;
      const fcs = fw ? getComputedStyle(fw) : null;
      const fr = fw ? fw.getBoundingClientRect() : null;
      const pathOf = (sel) => document.querySelector(sel)?.getAttribute('d') || null;
      return {
        rows,
        badgeText: badge?.textContent, badgeHidden: badge?.hidden,
        badgeClass: badge?.className || null,
        badgeBg: bcs?.backgroundColor || null, badgeColor: bcs?.color || null,
        badgeBorder: bcs?.borderTopWidth || null, badgeOutline: bcs?.outlineStyle || null,
        badgeShadow: bcs?.boxShadow || null,
        badgeRect: badge ? (() => { const r = badge.getBoundingClientRect(); return { w: r.width, h: r.height, hidden: badge.hidden }; })() : null,
        fwDisabled: fw?.disabled, fwAria: fw?.getAttribute('aria-label'),
        fwTitle: fw?.title,
        fwClass: fw?.className || null,
        fwW: fr ? +fr.width.toFixed(1) : null, fwH: fr ? +fr.height.toFixed(1) : null,
        fwRadius: fcs?.borderRadius || null,
        fwSvgCount: fw ? fw.querySelectorAll('svg').length : 0,
        fwDirectTextNodes: fw ? [...fw.childNodes].filter((n) => n.nodeType === 3 && String(n.textContent || '').trim()).length : -1,
        fwIconPath: pathOf('.fm-select-forward svg[data-icon="forward-entry"] path'),
        footerIconPath: pathOf('.fm-flow .fm-msg[data-message-id="101"] .fm-msg-actions button svg[data-icon="forward-entry"] path'),
        cornerIconPath: pathOf('.fm-flow .fm-msg[data-message-id="103"] .pop-media-canvas svg[data-icon="forward-entry"] path'),
        legacyForward: !!document.querySelector('[data-lucide="forward"], .lucide-forward'),
      };
    });
    ok(`${vw}: 选中 2 条（文字 + 图片）均显示选中反馈（气泡/附件组描边 + 实心白勾 SVG）`,
      selMobile.rows.every((r) => r.selected && r.svg && r.bg === 'rgb(91, 127, 191)' && r.color === 'rgb(255, 255, 255)' && r.outline === 'rgb(91, 127, 191) solid 2px'),
      JSON.stringify(selMobile.rows));
    ok(`${vw}: 悬浮转发钮带已选数角标「2」+ 明确 aria-label/title「转发 2」且可点`,
      selMobile.badgeText === '2' && selMobile.badgeHidden === false
        && selMobile.fwDisabled === false && selMobile.fwAria === '转发 2' && selMobile.fwTitle === '转发 2'
        && selMobile.badgeRect && selMobile.badgeRect.w > 0 && selMobile.badgeRect.h > 0,
      JSON.stringify({ badge: selMobile.badgeText, hidden: selMobile.badgeHidden, badgeRect: selMobile.badgeRect, aria: selMobile.fwAria, title: selMobile.fwTitle, disabled: selMobile.fwDisabled }));
    ok(`${vw}: 裁定①·计数角标 = 现有标准角标（.nf-count-badge 绿底白字/无边框无描边）`,
      (selMobile.badgeClass || '').split(/\s+/).includes('nf-count-badge')
        && !(selMobile.badgeClass || '').includes('fm-select-fab-badge')
        && selMobile.badgeBg === 'rgb(7, 193, 96)' && selMobile.badgeColor === 'rgb(255, 255, 255)'
        && selMobile.badgeBorder === '0px' && selMobile.badgeOutline === 'none' && selMobile.badgeShadow === 'none',
      JSON.stringify({ cls: selMobile.badgeClass, bg: selMobile.badgeBg, color: selMobile.badgeColor, border: selMobile.badgeBorder, outline: selMobile.badgeOutline, shadow: selMobile.badgeShadow }));
    ok(`${vw}: 裁定②·多选转发钮（手机 ${vw}）= 圆按钮 .g2-fab + 只有图标无可见文字 + 统一转发图标（与 footer / Canvas 角键同字形）`,
      (selMobile.fwClass || '').includes('g2-fab') && selMobile.fwW === selMobile.fwH
        && parseFloat(selMobile.fwRadius) >= selMobile.fwW / 2
        && selMobile.fwSvgCount === 1 && selMobile.fwDirectTextNodes === 0
        && selMobile.fwIconPath === EXPECT_FWD_PATH
        && selMobile.footerIconPath === EXPECT_FWD_PATH
        && selMobile.cornerIconPath === EXPECT_FWD_PATH
        && !selMobile.legacyForward,
      JSON.stringify({ cls: selMobile.fwClass, w: selMobile.fwW, h: selMobile.fwH, radius: selMobile.fwRadius, svgCount: selMobile.fwSvgCount, directText: selMobile.fwDirectTextNodes, paths: [selMobile.fwIconPath === EXPECT_FWD_PATH, selMobile.footerIconPath === EXPECT_FWD_PATH, selMobile.cornerIconPath === EXPECT_FWD_PATH], legacy: selMobile.legacyForward }));

    // ── ④ 几何：两两包围盒不相交（悬浮钮 / 胶囊 / 输入框 / dock） ─────────────
    const g = await readGeometry(page);
    ok(`${vw}: 回到底部胶囊与悬浮钮组同屏可见（等待让位后仍在场）`,
      g.pillVisible && g.pill && g.pill.w > 0 && g.exit && g.fw && g.bar && g.bar.h > 0,
      JSON.stringify({ pill: g.pill, pillVisible: g.pillVisible, bar: g.bar, exit: g.exit, fw: g.fw }));
    const labels = {
      exit: '退出悬浮钮', fw: '转发悬浮钮', bar: '悬浮钮组', pill: '回到底部胶囊', composer: '输入框', dock: '底部 dock',
    };
    const rects = { exit: g.exit, fw: g.fw, pill: g.pill, composer: g.composer, dock: g.dock };
    const names = Object.keys(rects);
    const pairFailures = [];
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const a = rects[names[i]];
        const b = rects[names[j]];
        if (!a || !b) continue;
        if (intersects(a, b)) pairFailures.push(`${labels[names[i]]} × ${labels[names[j]]} 相交`);
      }
    }
    if (g.bar) {
      for (const other of ['pill', 'composer', 'dock']) {
        if (rects[other] && intersects(g.bar, rects[other])) pairFailures.push(`悬浮钮组 × ${labels[other]} 相交`);
      }
    }
    ok(`${vw}: 悬浮钮（退出/转发）、回到底部胶囊、输入框、底部 dock 两两包围盒不相交`,
      pairFailures.length === 0 && [rects.exit, rects.fw, rects.pill, rects.composer].every((r) => r && r.w > 0 && r.h > 0),
      pairFailures.length ? pairFailures.join('；') : JSON.stringify(rects));

    const pillGap = g.pill && g.exit && g.fw ? Math.min(g.exit.top, g.fw.top) - g.pill.bottom : null;
    const composerGap = g.composer && g.exit && g.fw ? g.composer.top - Math.max(g.exit.bottom, g.fw.bottom) : null;
    const dockGap = g.dock && g.composer ? g.dock.top - g.composer.bottom : null;
    const rightAlign = g.composer && g.fw ? g.composer.right - g.fw.right : null;
    const insideViewport = g.exit && g.fw
      ? g.exit.left >= 0 && g.fw.right <= g.vw + 0.5 && g.fw.right <= g.composer.right + 0.5 && g.pill.left >= 0 && g.pill.right <= g.vw + 0.5
      : false;
    const badgeInside = g.badge && g.bar ? g.badge.right <= g.fw.right + 0.5 && g.badge.left >= g.fw.left : false;
    ok(`${vw}: 垂直让位次序 胶囊→悬浮钮→输入框→dock 均为正间距（胶囊在上、钮组贴输入框上方净空、不压 dock）`,
      pillGap !== null && pillGap >= 6 && composerGap !== null && composerGap >= 4
        && dockGap !== null && dockGap >= 0
        && insideViewport && badgeInside,
      JSON.stringify({ pillGap: +Number(pillGap).toFixed(1), composerGap: +Number(composerGap).toFixed(1), dockGap: +Number(dockGap).toFixed(1), rightAlign: +Number(rightAlign).toFixed(1), insideViewport, badgeInside }));
    console.log(`GEOMETRY ${vw}x${vh} ${JSON.stringify({ ...rects, bar: g.bar, badge: g.badge, pillGap, composerGap, dockGap, rightAlign })}`);
    await shot(page, `mobile-${vw}-select-pill-fab.png`);

    // ── 多选态滚动末端净空：滚到底时最后一条必须完整落在悬浮钮组与输入条之上 ──
    const mClear = await page.evaluate(async () => {
      const flow = document.querySelector('.fm-flow');
      flow.scrollTop = flow.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      flow.dispatchEvent(new Event('scroll'));
      const rows = [...flow.querySelectorAll('.fm-msg')];
      const last = rows[rows.length - 1];
      const lr = last.getBoundingClientRect();
      const bar = document.querySelector('.fm-select-bar').getBoundingClientRect();
      const fw = document.querySelector('.fm-select-forward').getBoundingClientRect();
      const composer = document.querySelector('.fm-input-bar').getBoundingClientRect();
      const fcs = getComputedStyle(flow);
      return {
        lastId: last.dataset.messageId || null,
        lastBottom: +lr.bottom.toFixed(1), barTop: +bar.top.toFixed(1), fwTop: +fw.top.toFixed(1),
        composerTop: +composer.top.toFixed(1),
        gapBar: +(bar.top - lr.bottom).toFixed(1),
        gapComposer: +(composer.top - lr.bottom).toFixed(1),
        endPad: fcs.getPropertyValue('--fm-select-end-pad').trim(),
        paddingBottom: fcs.paddingBottom,
        atBottom: flow.scrollHeight - flow.clientHeight - flow.scrollTop < 2,
      };
    });
    ok(`${vw}: 滚动末端净空·多选态滚到底：最后一条底边在悬浮钮组上方 ≥6px 且在输入条上方（净空随态生效）`,
      mClear.atBottom && mClear.gapBar >= 6 && mClear.lastBottom < mClear.composerTop
        && /px$/.test(mClear.endPad) && parseFloat(mClear.endPad) > 0,
      JSON.stringify(mClear));
    await shot(page, `mobile-${vw}-select-scroll-bottom.png`);

    // ── ② 全部离开会话动作：自动结束多选 + 清空选择 ────────────────────────
    const leaveEvents = [
      { name: 'nf:mobile-nav', go: () => document.dispatchEvent(new CustomEvent('nf:mobile-nav', { detail: { top: 'contacts' } })) },
      { name: 'nf:session-switched', go: () => window.dispatchEvent(new CustomEvent('nf:session-switched')) },
      { name: 'nebflow-session-change', go: () => window.dispatchEvent(new CustomEvent('nebflow-session-change')) },
      { name: 'pagehide', go: () => window.dispatchEvent(new Event('pagehide')) },
      { name: 'pageshow(persisted)', go: () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })) },
    ];
    for (let i = 0; i < leaveEvents.length; i++) {
      const ev = leaveEvents[i];
      if (i > 0) {
        // 每次重新进入：在可见行上走 contextmenu → 多选转发 → 勾 1 条
        const rid = await visibleRowId(page);
        await enterViaContextMenu(page, rid);
        const rid2 = await visibleRowId(page);
        await page.locator(`.fm-flow .fm-msg[data-message-id="${rid2}"] .fm-msg-check`).click();
        await page.waitForTimeout(150);
        const pre = await selectState(page);
        ok(`${vw}: 离开事件「${ev.name}」前多选态在场（已选 1 条）`, pre.barHidden === false && pre.selectedRows === 1 && pre.selectedData === 1, JSON.stringify(pre));
      }
      await page.evaluate(ev.go);
      await page.waitForTimeout(250);
      const post = await selectState(page);
      ok(`${vw}: 离开事件「${ev.name}」⇒ 自动退出转发态并清空选择（条隐藏、零勾选面、零选中、模式类卸下）`,
        post.barHidden === true && post.checks === 0 && post.mode === false
          && post.selectedRows === 0 && post.selectedData === 0 && post.forwardDisabled === true,
        JSON.stringify(post));
    }
    // 退出后再进入仍是普通初态（未卡死）且胶囊仍可与新钮组共存（可选：再次进入检查）
    const ridFinal = await visibleRowId(page);
    await enterViaContextMenu(page, ridFinal);
    const finalEnter = await selectState(page);
    ok(`${vw}: 离开收口后可再次正常进入多选（初始 0 选、转发禁用）`, finalEnter.barHidden === false && finalEnter.selectedRows === 0 && finalEnter.checks >= 25 && finalEnter.forwardDisabled === true, JSON.stringify(finalEnter));
    // 点悬浮退出钮 = 同一收口
    await page.locator('[data-testid="nf-select-exit"]').click();
    await page.waitForTimeout(200);
    const afterExitBtn = await selectState(page);
    ok(`${vw}: 点悬浮退出钮收口（工具条隐藏 + 零勾选面 + 零选中）`, afterExitBtn.barHidden === true && afterExitBtn.checks === 0 && afterExitBtn.mode === false && afterExitBtn.selectedRows === 0, JSON.stringify(afterExitBtn));

    await session.close();
  }
} finally {
  await browser.close();
}

console.log(`\nSummary: ${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
