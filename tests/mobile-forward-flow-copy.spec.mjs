#!/usr/bin/env node
/**
 * mobile-forward-flow-copy.spec.mjs — 2026-12-15 手机端转发链路整改 · 可复现回归
 *
 * 覆盖（作者实拍四点 + 本批「多选复制」修复）：
 *  1. 跨气泡选区 + 长按/右键 ⇒ 同一操作列表五格（复制/转发/引用/多选转发/解释，
 *     「解释」并入菜单，不再有独立圆钮）；菜单弹出即清系统选区、Ask 圆钮不可见。
 *  2. 点「复制」⇒ 复制的是**选区合并文本**（跨气泡以 \n\n 连接），走
 *     navigator.clipboard.writeText 且出现统一通知「已复制」。
 *  3. navigator.clipboard 缺失（非安全上下文/旧 WebView）⇒ execCommand('copy')
 *     回退拿到的仍是同一份选区文本 + 统一通知（旧实现 `?.writeText(...).catch`
 *     在此路径抛 TypeError 静默失败）。
 *  4. 无选区 ⇒ 复制整行正文；「解释」项 ⇒ 发 selectionExplain 帧（解释选区）。
 *
 * 用法：node tests/mobile-forward-flow-copy.spec.mjs
 */

import { loadPlaywright, launchBrowser, createSession } from '../scripts/lib/visual-harness.mjs';

let checks = 0;
let failures = 0;
const ok = (name, cond, extra = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

const FIXED = new Date(2026, 11, 15, 16, 40, 0).getTime();
const HIST = [
  { type: 'user', text: '重试策略那份文档第 3 节的退避参数也一起改，250ms 起步', timestamp: FIXED - 6 * 60e3 },
  { type: 'ai', text: '<report>三点评审现场把两档配置都演示一遍</report>', timestamp: FIXED - 4 * 60e3 },
  { type: 'ai', text: '<report>收到。演示脚本我会准备好两档参数，现场切换即可。</report>', timestamp: FIXED - 2 * 60e3 },
];

/** 跨最后两条气泡造真 Selection（起点在倒数第二条、终点在最后一条）。 */
async function selectAcrossBubbles(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('#chat > .row')].filter((r) => r.querySelector('.bubble'));
    if (rows.length < 2) return { ok: false, reason: 'not enough rows' };
    const rowA = rows[rows.length - 2];
    const rowB = rows[rows.length - 1];
    const textNodeOf = (row) => {
      const bubbles = [...row.querySelectorAll('.bubble')];
      const b = bubbles.find((n) => { const r = n.getBoundingClientRect(); return r.width > 10 && r.height > 10 && getComputedStyle(n).display !== 'none'; }) || bubbles[0];
      if (!b) return null;
      const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) { if (n.textContent && n.textContent.trim()) return n; }
      return null;
    };
    const a = textNodeOf(rowA);
    const b = textNodeOf(rowB);
    if (!a || !b) return { ok: false, reason: 'no text node' };
    const range = document.createRange();
    range.setStart(a, Math.min(2, a.textContent.length));
    range.setEnd(b, Math.min(b.textContent.length - 2, 20));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return { ok: true, raw: String(sel.toString()), rowAId: rowA.dataset.msgId || '', rowBId: rowB.dataset.msgId || '' };
  });
}

/** 在最后一条气泡上派发 contextmenu（桌面右键 = Android 长按同一入口）。 */
async function openMenuOnLastBubble(page) {
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#chat > .row')].filter((r) => r.querySelector('.bubble'));
    const row = rows[rows.length - 1];
    const bubbles = [...row.querySelectorAll('.bubble')];
    const b = bubbles.find((n) => { const r = n.getBoundingClientRect(); return r.width > 10 && r.height > 10 && getComputedStyle(n).display !== 'none'; }) || row;
    const r = b.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2),
    }));
  });
  await page.waitForSelector('.nf-anchor-menu, .fm-context-menu', { timeout: 5000 });
}

async function menuState(page) {
  return page.evaluate(() => {
    const menu = document.querySelector('.nf-anchor-menu, .fm-context-menu');
    const items = menu ? [...menu.querySelectorAll('button[role="menuitem"], button')].map((b) => b.textContent.trim()) : [];
    const sel = window.getSelection();
    const fab = document.querySelector('.selection-ask-btn');
    const fabVisible = !!(fab && fab.isConnected && getComputedStyle(fab).display !== 'none' && fab.getBoundingClientRect().width > 0);
    return {
      found: !!menu,
      items,
      selectionText: sel ? String(sel.toString()) : '',
      selectionCollapsed: !sel || sel.isCollapsed || sel.rangeCount === 0,
      fabVisible,
    };
  });
}

async function clickMenuItem(page, label) {
  await page.evaluate((lbl) => {
    const menu = document.querySelector('.nf-anchor-menu, .fm-context-menu');
    const btn = menu ? [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === lbl) : null;
    if (btn) btn.click();
  }, label);
  await page.waitForTimeout(300);
}

async function toastText(page) {
  return page.evaluate(() => {
    const t = document.querySelector('.nebflow-toast.show, .nebflow-toast');
    return t ? String(t.textContent || '').trim() : '';
  });
}

async function closeToast(page) {
  await page.evaluate(() => { document.querySelectorAll('.nebflow-toast-close').forEach((b) => b.click()); });
  await page.waitForTimeout(120);
}

const pw = loadPlaywright();
const { browser } = await launchBrowser(pw.mod);
try {
  const session = await createSession(browser, { width: 390, height: 844, clock: FIXED, apiStubs: {} });
  await session.boot({
    sessionId: 'main-spider',
    sessions: [{ id: 'main-spider', name: 'Spider' }],
    config: { llm: { providers: {} }, features: { friends: true } },
    messages: HIST,
  });
  const { page } = session;
  await page.evaluate(() => { document.body.classList.add('mobile-layer'); });
  await page.waitForFunction(() => document.querySelectorAll('#chat > .row').length >= 2, { timeout: 10000 });
  await page.waitForTimeout(400);

  // ── 0. 前置：捕获剪贴板两腿 ───────────────────────────────────────────────
  await page.evaluate(() => {
    window.__copied = [];
    window.__excCopies = [];
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        get: () => ({ writeText: (t) => { window.__copied.push(String(t)); return Promise.resolve(); } }),
      });
    } catch { /* noop */ }
    const orig = document.execCommand.bind(document);
    document.execCommand = (cmd, ...rest) => {
      if (cmd === 'copy') {
        const s = window.getSelection();
        window.__excCopies.push(s ? String(s.toString()) : '');
      }
      return orig(cmd, ...rest);
    };
  });

  // ── 1. 跨气泡选区 + 长按菜单 ──────────────────────────────────────────────
  const selInfo = await selectAcrossBubbles(page);
  ok('跨气泡选区建立', selInfo.ok && selInfo.raw.length > 4, JSON.stringify(selInfo));
  await openMenuOnLastBubble(page);
  const m1 = await menuState(page);
  ok('菜单出现且五项同容器（解释并入第 5 项）',
    m1.found && JSON.stringify(m1.items) === JSON.stringify(['复制', '转发', '引用', '多选转发', '解释']),
    JSON.stringify(m1.items));
  ok('菜单弹出即清系统选区（不再与菜单/Ask 圆钮三层重叠）',
    m1.selectionCollapsed && m1.selectionText === '', JSON.stringify({ text: m1.selectionText, collapsed: m1.selectionCollapsed }));
  ok('独立 Ask 圆钮已收起', m1.fabVisible === false);

  // ── 2. 复制选区（clipboard.writeText 主腿）─────────────────────────────────
  await clickMenuItem(page, '复制');
  const copy1 = await page.evaluate(() => ({ copied: window.__copied.slice(), exc: window.__excCopies.slice() }));
  const expectCopy = selInfo.raw.replace(/\n+/g, '\n\n');
  ok('复制走 clipboard.writeText 且拿到选区合并文本（跨气泡 \\n\\n 连接）',
    copy1.copied.length === 1 && copy1.copied[0] === expectCopy && copy1.copied[0].includes('\n\n'),
    JSON.stringify(copy1.copied));
  const toast1 = await toastText(page);
  ok('复制成功出现统一通知「已复制」', toast1.includes('已复制'), toast1);
  await closeToast(page);

  // ── 3. navigator.clipboard 缺失 ⇒ execCommand 回退同样成功 ────────────────
  await page.evaluate(() => {
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => undefined });
    } catch { /* noop */ }
    window.__copied = [];
    window.__excCopies = [];
  });
  await selectAcrossBubbles(page);
  await openMenuOnLastBubble(page);
  await clickMenuItem(page, '复制');
  const copy2 = await page.evaluate(() => ({ copied: window.__copied.slice(), exc: window.__excCopies.slice() }));
  ok('clipboard 缺失时 execCommand 回退已执行', copy2.exc.length >= 1, JSON.stringify(copy2));
  ok('execCommand 回退得到同一份选区文本',
    copy2.exc.length >= 1 && copy2.exc[0] === expectCopy,
    JSON.stringify(copy2.exc));
  const toast2 = await toastText(page);
  ok('回退路径成功仍出统一通知「已复制」', toast2.includes('已复制'), toast2);
  await closeToast(page);

  // ── 4. 无选区 ⇒ 复制整行正文 ─────────────────────────────────────────────
  await page.evaluate(() => { window.getSelection()?.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); });
  await page.evaluate(() => {
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        get: () => ({ writeText: (t) => { window.__copied.push(String(t)); return Promise.resolve(); } }),
      });
    } catch { /* noop */ }
    window.__copied = [];
  });
  await openMenuOnLastBubble(page);
  const m2 = await menuState(page);
  ok('无选区菜单仍五项', JSON.stringify(m2.items) === JSON.stringify(['复制', '转发', '引用', '多选转发', '解释']), JSON.stringify(m2.items));
  await clickMenuItem(page, '复制');
  const copy3 = await page.evaluate(() => window.__copied.slice());
  ok('无选区复制整行正文', copy3.length === 1 && copy3[0].includes('收到。演示脚本我会准备好两档参数'), JSON.stringify(copy3));
  await closeToast(page);

  // ── 5. 「解释」项 ⇒ selectionExplain 帧 ──────────────────────────────────
  await selectAcrossBubbles(page);
  await openMenuOnLastBubble(page);
  await page.evaluate(() => { window.__wsSent = (window.__wsSent || []).filter((f) => f && f.type !== 'selectionExplain'); });
  await clickMenuItem(page, '解释');
  await page.waitForTimeout(200);
  const explainFrames = await page.evaluate(() => (window.__wsSent || []).filter((f) => f && f.type === 'selectionExplain'));
  ok('「解释」项发出 selectionExplain 帧（解释选区，不再走独立圆钮）',
    explainFrames.length >= 1 && String(explainFrames[explainFrames.length - 1].question || '').includes('评审现场把两档配置都演示一遍'),
    JSON.stringify(explainFrames.map((f) => String(f.question || '').slice(0, 120))));

  ok('0 页面 JS 异常', session.errors.length === 0, JSON.stringify(session.errors.slice(0, 3)));
  await session.close();
} finally {
  await browser.close();
}

console.log(`\nSummary: ${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
