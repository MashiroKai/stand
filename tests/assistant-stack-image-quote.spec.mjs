// assistant-stack-image-quote.spec.mjs — 助手（Pop）图片叠卡视角的引用入口 = 用户发送
// 叠卡的同款体验（作者令 2026-12-13「为什么你发的图片叠卡视角没有引用按钮，我发的是
// 有的呢？而且我发的还能区分我最顶上显示的是哪张图片来区分引用——体验和我发的对齐」）。
//
// 病根（改前机械读数见 evidence）：引用钮的挂点函数 msgQuote.mountQuoteFooterButton
// 只认 `:scope > .duration-badge`（行直属徽章）——
//   · 用户媒体行 = 行直属整组徽章 ⇒ 钮落在**卡片正下方那条**，叠卡视角可见（作者所见「有」）；
//   · 助手 Pop 交付行 = 整组条在**卡区内**（`.pop-group > .pop-stack-group-footer`，
//     下载/星标那条）⇒ 挂点函数看不见它，钮只能落到行末时间条（离卡片一条街），
//     且无时间戳的行（历史重放缺 ts）连行末条都被弃用 ⇒ 整行零引用入口（作者所见「没有」）。
// 本 spec 的机械判据（改后必须全绿；改前对应项红）：
//   ① 助手叠卡合起态**卡区内**存在引用钮（与下载/星同一条），位置/类族与用户侧同款；
//   ② 点它 ⇒ 引用载荷命中**当前最顶层那张**（itemIndex 0 / 只带该张 / 摘要含「第 1/3 张」）；
//   ③ 拖动切顶图到第 2 张后再点 ⇒ 命中第 2 张（itemIndex 1 / pop-1.png / 第 2/3 张），
//      且 messageId 不变（深链寻址仍是该行）；
//   ④ 展开态：卡区条退场（display:none）、逐卡 footer 各自引用命中该件；行信息条不退场；
//   ⑤ 单图态（平铺）引用 = 整条消息引用（无 itemIndex 张序 UI），既有语义不破；
//   ⑥ 用户叠卡对照：两面同挂点、同组件、同交互（用户行钮挂在其整组徽章内）；
//   ⑦ 桌面 1440×900 与手机 390×844 引用钮可见、在卡区内不越界、0 console/page error；
//   ⑧ 无时间戳腿（历史重放缺 ts）同样有引用入口（改前整行零入口）。
//
// 驱动：tests/fixtures/quote-message/harness.html（真实模块，无 stub）。
// Run: node node_modules/playwright/cli.js test tests/assistant-stack-image-quote.spec.mjs
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/quote-message/harness.html';
const SHOTS = process.env.NF_SHOT_DIR || path.join(REPO_ROOT, 'evidence', '20261213_assistant-stack-quote');

let port;
const servers = [];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}
function startStaticServer(p) {
  return spawn('python3', ['-m', 'http.server', String(p), '--bind', '127.0.0.1', '--directory', REPO_ROOT], { stdio: 'ignore' });
}
async function waitUntilUp(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try { const res = await fetch(url); if (res.ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`static server never came up at ${url}`);
}

test.beforeAll(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  port = await freePort();
  servers.push(startStaticServer(port));
  await waitUntilUp(`http://127.0.0.1:${port}${HARNESS_PATH}`);
});
test.afterAll(async () => { for (const s of servers) s.kill('SIGTERM'); });

async function newPage(browser, viewport = { width: 1440, height: 900 }, extra = {}) {
  const context = await browser.newContext({ viewport, ...extra });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
  await page.waitForFunction(() => window.__ready === true);
  return { context, page, errors };
}

/* ── 页面内探针（真实 DOM + 真实模块，零 stub）──────────────────────────── */

/** 渲染一条助手 Pop 多图交付行（真实 buildPopArtifactRow）。ts === 0 = 无时间戳腿。 */
const RENDER_POP = ({ n, ts, tag }) => {
  const tiny = (i, c) => 'data:image/svg+xml;base64,' + btoa(
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="100%" height="100%" fill="' + c + '"/><text x="4" y="20" fill="#fff">' + i + '</text></svg>');
  const items = Array.from({ length: n }, (_, i) => ({
    kind: 'image', name: `${tag}-${i}.png`, src: tiny(i, '#8f2a4d'), path: `/tmp/pop/${tag}-${i}.png`,
  }));
  const row = window.__popMod.buildPopArtifactRow({ items }, { ts: ts === null ? Date.now() : ts });
  document.getElementById('chat').appendChild(row);
  return row.dataset.msgId;
};

/** 卡区内引用入口读数：块级操作条（整组条）里那枚钮的在场/可见/几何/类族 + 是否与
 *  下载/星同条；同时读行信息条（时间档）里的钮 —— 用来钉「入口唯一、不重复」。 */
const READ_ENTRY = (rowId) => {
  const row = window.__rowById(rowId);
  if (!row) return null;
  const bar = row.querySelector('.pop-group > .pop-stack-group-footer');
  const btn = bar ? bar.querySelector('.msg-quote-btn, .msg-quote-item-btn') : null;
  const rect = btn ? btn.getBoundingClientRect() : null;
  const rowRect = row.getBoundingClientRect();
  const area = row.querySelector('.pop-stack-area');
  const cardRect = area ? area.querySelector('.pop-stack-view').getBoundingClientRect() : null;
  return {
    hasBar: !!bar,
    barTag: bar ? bar.dataset.nfStackFooter || '' : '',
    hasBtn: !!btn,
    btnCls: btn ? btn.className : '',
    btnHidden: btn ? !!btn.hidden : null,
    btnVisible: !!(btn && rect.width > 0 && rect.height > 0 && getComputedStyle(btn).visibility !== 'hidden'),
    btnSize: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
    inCardArea: !!(rect && cardRect && rect.left >= cardRect.left - 80 && rect.right <= rowRect.right + 1),
    sameBarAsDl: !!(btn && btn.parentElement.querySelector('.msg-dl')),
    sameBarAsFav: !!(btn && btn.parentElement.querySelector('.msg-fav')),
    // 单行合行（作者令 2026-12-13 19:47）：时间必须在**同一条**里，且整行只有一条
    // 时间节点、行末不再有孤立时间条。
    barHasTime: !!(bar && bar.querySelector('.duration-badge-time')),
    barKidsOrder: bar ? Array.from(bar.children).map(c => c.className) : [],
    rowBarCount: row.querySelectorAll(':scope > .duration-badge').length,
    timeNodeCount: row.querySelectorAll('.duration-badge-time').length,
    barText: bar ? bar.textContent.replace(/\s+/g, ' ').trim() : '',
    rowBarKids: Array.from(row.querySelectorAll(':scope > .duration-badge')).map(b => Array.from(b.children).map(c => c.className)),
    quoteCountInRow: row.querySelectorAll('.msg-quote-btn, .msg-quote-item-btn').length,
    // 合起态「可见入口数」：展开列的逐卡 footer 在 DOM 里但未绘制（0×0）——按绘制面计数。
    visibleQuoteCount: Array.from(row.querySelectorAll('.msg-quote-btn, .msg-quote-item-btn'))
      .filter(b => b.getBoundingClientRect().height > 0).length,
    stackFront: area && area.popQuoteState ? area.popQuoteState().index : null,
    stackTotal: area && area.popQuoteState ? area.popQuoteState().total : null,
  };
};

/** 点卡区条上的引用钮（真实点击腿），回读 pendingAttachments 的引用载荷。 */
const CLICK_ENTRY = async (rowId) => {
  const row = window.__rowById(rowId);
  const bar = row && row.querySelector('.pop-group > .pop-stack-group-footer');
  const btn = bar && bar.querySelector('.msg-quote-btn');
  if (!btn) return { ok: false, why: 'no entry button' };
  btn.click();
  await new Promise(r => setTimeout(r, 40));
  const s = (await import('/src/main/resources/web/js/state.js')).default;
  const list = s.getActiveView().pendingAttachments.filter(a => a.refType === 'chat-message');
  const q = list[list.length - 1];
  if (!q) return { ok: false, why: 'no quote state' };
  return {
    ok: true,
    count: list.length,
    messageId: q.source.messageId,
    senderRole: q.source.senderRole,
    itemIndex: q.content.itemIndex,
    itemTotal: q.content.itemTotal,
    attNames: (q.content.attachments || []).map(a => a.name),
    attPaths: (q.content.attachments || []).map(a => a.path),
    excerpt: q.content.excerpt,
    fullTextComplete: q.content.fullTextComplete,
  };
};

const CLEAR_QUOTE = async () => { (await import('/src/main/resources/web/js/msgQuote.js')).clearQuote(); };

/** 拖动切「最顶层那张」（真实手势 = stackSwipe 的 pointer 序列；切卡是动画腿，
 *  等 front 落定再返回）。 */
const SWIPE_FRONT = async (rowId) => {
  const row = window.__rowById(rowId);
  const area = row && row.querySelector('.pop-stack-area');
  if (!area) return { ok: false, why: 'no stack' };
  const view = area.querySelector('.pop-stack-view');
  const before = area.popQuoteState().index;
  const r = view.getBoundingClientRect();
  const o = { bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1 };
  const x0 = r.x + r.width - 30;
  const y = r.y + r.height / 2;
  view.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: x0, clientY: y }));
  for (let k = 1; k <= 6; k++) {
    view.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: x0 - k * 20, clientY: y }));
    await new Promise(res => requestAnimationFrame(res));
  }
  view.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0, clientX: x0 - 120, clientY: y }));
  for (let k = 0; k < 40 && area.popQuoteState().index === before; k++) await new Promise(res => setTimeout(res, 50));
  const st = area.popQuoteState();
  const frontLayer = Array.from(view.querySelectorAll('.media-layer')).findIndex(l => l.classList.contains('layer-front'));
  return { ok: st.index !== before, before, after: st.index, descName: st.desc && st.desc.fileName, frontLayer };
};

/** 用户叠卡对照读数（同一挂点函数在用户媒体行上的落点）。 */
const READ_USER_ENTRY = (rowId) => {
  const row = window.__mediaRowById(rowId);
  const bars = Array.from(row.querySelectorAll('.duration-badge'));
  const bar = bars.find(b => b.dataset.nfStackFooter === 'group' && b.querySelector('.msg-quote-btn'));
  const btn = bar ? bar.querySelector('.msg-quote-btn') : null;
  return {
    hasBtn: !!btn,
    btnCls: btn ? btn.className : '',
    barParent: bar ? bar.parentElement.className : '',
    barTag: bar ? bar.dataset.nfStackFooter || '' : '',
    sameBarAsDl: !!(btn && btn.parentElement.querySelector('.msg-dl')),
    size: btn ? [Math.round(btn.getBoundingClientRect().width), Math.round(btn.getBoundingClientRect().height)] : null,
    // 单行形态（时间 + 下载 + 星标 + 引用同条）= 本批要对齐的目标形状。
    barKidsOrder: bar ? Array.from(bar.children).map(c => c.className) : [],
    barHasTime: !!(bar && bar.querySelector('.duration-badge-time')),
  };
};

/* ═══════ ①② 助手叠卡合起态：卡区内有引用钮，点它命中顶层第 1 张 ═══════ */

test.describe('①② 助手图片叠卡合起态：卡区内引用入口 + 命中顶层第 1 张', () => {
  test('入口在卡区整组条内、与下载/星同条；点它引用第 1 张', async ({ browser }) => {
    const { context, page, errors } = await newPage(browser);
    const msgId = await page.evaluate(RENDER_POP, { n: 3, ts: null, tag: 'pop' });
    await page.waitForFunction((id) => !!window.__rowById(id).querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn'),
      msgId, { timeout: 5000 });
    const entry = await page.evaluate(READ_ENTRY, msgId);
    expect(entry.hasBar, '卡区整组操作条在场').toBe(true);
    expect(entry.barTag, '整组条 = data-nf-stack-footer="group"（与用户侧同一枚组件）').toBe('group');
    expect(entry.hasBtn, '卡区内有引用入口钮（改前此处无钮 ⇒ 作者报障）').toBe(true);
    expect(entry.btnCls, '入口类族 = .msg-copy.msg-quote-btn（与用户侧逐字同款）').toContain('msg-quote-btn');
    expect(entry.btnVisible, '入口可见（非 hidden / 非零尺寸）').toBe(true);
    expect(entry.btnSize, '入口可点尺寸').toEqual([13, 13]);
    expect(entry.sameBarAsDl, '与下载键同一条（卡旁操作条）').toBe(true);
    expect(entry.sameBarAsFav, '与收藏星同一条').toBe(true);
    expect(entry.inCardArea, '入口落在卡区内、不越出行框').toBe(true);
    // 单行合行（作者令 2026-12-13 19:47「把时间并进叠卡条，去掉多余时间行」）：
    expect(entry.barHasTime, '时间与下载/星标/引用在**同一条**里').toBe(true);
    expect(entry.timeNodeCount, '整行只有一条时间节点（绝不双时间行）').toBe(1);
    expect(entry.rowBarCount, '行末不再有孤立的单独时间条').toBe(0);
    expect(entry.barKidsOrder.length, '条内时间 + 三类动作一体').toBeGreaterThanOrEqual(4);
    expect(entry.visibleQuoteCount, '合起态可见的引用入口只有 1 枚（卡区条那枚；行信息条不重复）').toBe(1);
    expect(entry.stackFront, '合起态当前张 = 第 1 张').toBe(0);
    expect(entry.stackTotal).toBe(3);

    const q = await page.evaluate(CLICK_ENTRY, msgId);
    expect(q.ok, '点入口进入引用态').toBe(true);
    expect(q.count, '单次点击 = 单条引用').toBe(1);
    expect(q.itemIndex, '命中第 1 张（顶层）').toBe(0);
    expect(q.itemTotal).toBe(3);
    expect(q.attNames, '只带该张附件').toEqual(['pop-0.png']);
    expect(q.attPaths).toEqual(['/tmp/pop/pop-0.png']);
    expect(q.excerpt, '摘要带位置标注 = 第 1/3 张').toContain('第 1/3 张');
    expect(q.messageId, '引用目标 = 该交付行').toBe(msgId);
    expect(q.senderRole, '发送方 = 助手').toBe('ai');
    expect(errors).toEqual([]);
    await context.close();
  });
});

/* ═══════ ③ 切顶图后引用命中新顶层 ═══════ */

test.describe('③ 切换顶层图片后引用跟随当前张', () => {
  test('拖到第 2 张后点入口 ⇒ 引用第 2 张（目标行不变）', async ({ browser }) => {
    const { context, page, errors } = await newPage(browser);
    const msgId = await page.evaluate(RENDER_POP, { n: 3, ts: null, tag: 'pop' });
    await page.waitForFunction((id) => !!window.__rowById(id).querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn'), msgId, { timeout: 5000 });
    const swipe = await page.evaluate(SWIPE_FRONT, msgId);
    expect(swipe.ok, '拖动换顶图成功（当前张变化）').toBe(true);
    expect(swipe.after, '顶层 = 第 2 张').toBe(1);
    expect(swipe.frontLayer, '绘制的顶层卡层 = 第 2 张（DOM 与当前张同序）').toBe(1);
    expect(swipe.descName, '当前张描述符 = 第 2 张').toBe('pop-1.png');

    const q = await page.evaluate(CLICK_ENTRY, msgId);
    expect(q.ok).toBe(true);
    expect(q.itemIndex, '引用命中第 2 张（最顶层那张）').toBe(1);
    expect(q.attNames).toEqual(['pop-1.png']);
    expect(q.attPaths).toEqual(['/tmp/pop/pop-1.png']);
    expect(q.excerpt).toContain('第 2/3 张');
    expect(q.messageId, '深链寻址仍是该行').toBe(msgId);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('连续两次切换 ⇒ 命中第 3 张（张序严格跟随 TOP）', async ({ browser }) => {
    const { context, page, errors } = await newPage(browser);
    const msgId = await page.evaluate(RENDER_POP, { n: 3, ts: null, tag: 'pop' });
    await page.waitForFunction((id) => !!window.__rowById(id).querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn'), msgId, { timeout: 5000 });
    await page.evaluate(SWIPE_FRONT, msgId);
    await page.evaluate(CLEAR_QUOTE);
    const second = await page.evaluate(SWIPE_FRONT, msgId);
    expect(second.after, '连续切到第 3 张').toBe(2);
    const q = await page.evaluate(CLICK_ENTRY, msgId);
    expect(q.itemIndex).toBe(2);
    expect(q.attNames).toEqual(['pop-2.png']);
    expect(q.excerpt).toContain('第 3/3 张');
    expect(errors).toEqual([]);
    await context.close();
  });
});

/* ═══════ ④ 展开态不退化 ═══════ */

test.describe('④ 展开态：卡区条退场、逐卡引用命中该件', () => {
  test('展开后卡区条隐身、时间回落行末不丢失；收起回单行且无双时间行', async ({ browser }) => {
    const { context, page, errors } = await newPage(browser);
    const msgId = await page.evaluate(RENDER_POP, { n: 3, ts: null, tag: 'pop' });
    await page.waitForFunction((id) => !!window.__rowById(id).querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn'), msgId, { timeout: 5000 });
    await page.evaluate((id) => window.__expandStack(id), msgId);
    await page.waitForTimeout(200);
    const expanded = await page.evaluate((id) => {
      const row = window.__rowById(id);
      const bar = row.querySelector('.pop-group > .pop-stack-group-footer');
      const cards = Array.from(row.querySelectorAll('.pop-expanded-card'));
      const rowTimeBars = Array.from(row.querySelectorAll(':scope > .duration-badge'))
        .filter(b => b.querySelector('.duration-badge-time'));
      return {
        barDisplay: bar ? getComputedStyle(bar).display : '',
        timeNodeCount: row.querySelectorAll('.duration-badge-time').length,
        // 展开态：时间必须还在（回落行末时间条），且只有一条
        rowTimeVisible: rowTimeBars.filter(b => b.getBoundingClientRect().height > 0).length,
        cards: cards.length,
        cardQuotes: cards.map(c => !!c.querySelector('.pop-item-footer .msg-quote-item-btn')),
        cardDl: cards.map(c => !!c.querySelector('.pop-item-footer .msg-dl')),
        cardFav: cards.map(c => !!c.querySelector('.pop-item-footer .msg-fav')),
        visibleQuotes: Array.from(row.querySelectorAll('.msg-quote-btn, .msg-quote-item-btn'))
          .filter(b => b.getBoundingClientRect().height > 0).length,
      };
    }, msgId);
    expect(expanded.cards, '展开列三行在场').toBe(3);
    expect(expanded.barDisplay, '展开 ⇒ 卡区整组条退场（不与逐卡 footer 重复）').toBe('none');
    expect(expanded.timeNodeCount, '展开态仍是唯一一条时间节点（不复制）').toBe(1);
    expect(expanded.rowTimeVisible, '展开态时间不丢失（回落行末时间条且可见）').toBe(1);
    expect(expanded.cardQuotes, '逐件 footer 各有引用键').toEqual([true, true, true]);
    expect(expanded.cardDl, '逐件下载键不变').toEqual([true, true, true]);
    expect(expanded.cardFav, '逐件收藏星不变').toEqual([true, true, true]);
    expect(expanded.visibleQuotes, '可见引用入口 = 3（逐卡各一，零重复）').toBe(3);

    const itemQuote = await page.evaluate(async (id) => {
      const row = window.__rowById(id);
      const card = row.querySelectorAll('.pop-expanded-card')[1];
      card.querySelector('.pop-item-footer .msg-quote-item-btn').click();
      await new Promise(r => setTimeout(r, 40));
      const s = (await import('/src/main/resources/web/js/state.js')).default;
      const q = s.getActiveView().pendingAttachments.filter(a => a.refType === 'chat-message').at(-1);
      return q ? { itemIndex: q.content.itemIndex, names: (q.content.attachments || []).map(a => a.name), excerpt: q.content.excerpt } : null;
    }, msgId);
    expect(itemQuote, '展开态引用态成立').not.toBeNull();
    expect(itemQuote.itemIndex, '展开态第 2 行引用第 2 件').toBe(1);
    expect(itemQuote.names).toEqual(['pop-1.png']);
    expect(itemQuote.excerpt).toContain('第 2/3 张');

    // 收起 ⇒ 回到单行合并态：时间回到卡区条内、行末孤立时间条消失、仍只有一条时间节点。
    const collapsed = await page.evaluate(async (id) => {
      const row = window.__rowById(id);
      row.querySelector('.pop-stack-area .pill').click();
      await new Promise(r => setTimeout(r, 400));
      const bar = row.querySelector('.pop-group > .pop-stack-group-footer');
      const rowBars = Array.from(row.querySelectorAll(':scope > .duration-badge'));
      return {
        timeNodeCount: row.querySelectorAll('.duration-badge-time').length,
        barHasTime: !!(bar && bar.querySelector('.duration-badge-time')),
        barVisible: !!(bar && bar.getBoundingClientRect().height > 0),
        rowBarCount: rowBars.length,
        visibleQuotes: Array.from(row.querySelectorAll('.msg-quote-btn')).filter(b => b.getBoundingClientRect().height > 0).length,
      };
    }, msgId);
    expect(collapsed.timeNodeCount, '收起后仍只有一条时间节点').toBe(1);
    expect(collapsed.barHasTime, '收起后时间回到卡区单行内').toBe(true);
    expect(collapsed.barVisible, '卡区条重新可见').toBe(true);
    expect(collapsed.rowBarCount, '收起后行末零孤立时间条').toBe(0);
    expect(collapsed.visibleQuotes, '收起后可见引用入口仍 1 枚').toBe(1);
    expect(errors).toEqual([]);
    await context.close();
  });
});

/* ═══════ ⑤ 单图态不退化 ═══════ */

test.describe('⑤ 单图态：引用 = 整条消息引用（无张序）', () => {
  test('单张 Pop 图片行：引用入口在行信息条、载荷无 itemIndex', async ({ browser }) => {
    const { context, page, errors } = await newPage(browser);
    const msgId = await page.evaluate(RENDER_POP, { n: 1, ts: null, tag: 'single' });
    await page.waitForFunction((id) => !!window.__rowById(id).querySelector(':scope > .duration-badge .msg-quote-btn'), msgId, { timeout: 5000 });
    const shape = await page.evaluate(async (id) => {
      const row = window.__rowById(id);
      const btn = row.querySelector(':scope > .duration-badge .msg-quote-btn');
      const rect = btn.getBoundingClientRect();
      btn.click();
      await new Promise(r => setTimeout(r, 40));
      const s = (await import('/src/main/resources/web/js/state.js')).default;
      const q = s.getActiveView().pendingAttachments.filter(a => a.refType === 'chat-message').at(-1);
      return {
        visible: rect.width > 0 && rect.height > 0,
        hasStack: !!row.querySelector('.pop-stack-area'),
        blockBar: !!row.querySelector('.pop-group > .pop-stack-group-footer'),
        itemIndex: q ? q.content.itemIndex : 'no-quote',
        names: q ? (q.content.attachments || []).map(a => a.name) : [],
        excerpt: q ? q.content.excerpt : '',
      };
    }, msgId);
    expect(shape.hasStack, '单图 = 平铺（无叠卡）').toBe(false);
    expect(shape.blockBar, '单图行无卡区整组条').toBe(false);
    expect(shape.visible, '单图行引用入口可见').toBe(true);
    expect(shape.itemIndex, '单图引用不带张序').toBeUndefined();
    expect(shape.names).toEqual(['single-0.png']);
    expect(shape.excerpt).not.toMatch(/第 \d+\/\d+ 张/);
    expect(errors).toEqual([]);
    await context.close();
  });
});

/* ═══════ ⑥ 用户叠卡对照：同一挂点、同一组件 ═══════ */

test.describe('⑥ 用户叠卡对照（同挂点同组件）', () => {
  test('用户媒体行的引用入口与助手侧同一枚组件、同一交互', async ({ browser }) => {
    const { context, page, errors } = await newPage(browser);
    const ids = await page.evaluate((ts) => {
      const u = window.__renderUserStack(3).msgId;
      const tiny = (i) => 'data:image/svg+xml;base64,' + btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="100%" height="100%" fill="#8f2a4d"/><text x="4" y="20" fill="#fff">' + i + '</text></svg>');
      const row = window.__popMod.buildPopArtifactRow({ items: [0, 1, 2].map(i => ({ kind: 'image', name: 'pop-' + i + '.png', src: tiny(i), path: '/tmp/pop/pop-' + i + '.png' })) }, { ts });
      document.getElementById('chat').appendChild(row);
      return { userMsg: u, popMsg: row.dataset.msgId };
    }, Date.now());
    await page.waitForFunction(([u, p]) => !!window.__mediaRowById(u).querySelector('.duration-badge .msg-quote-btn')
      && !!window.__rowById(p).querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn'), [ids.userMsg, ids.popMsg], { timeout: 5000 });
    const user = await page.evaluate(READ_USER_ENTRY, ids.userMsg);
    const pop = await page.evaluate(READ_ENTRY, ids.popMsg);
    expect(user.hasBtn, '用户叠卡引用入口在场（对照基线）').toBe(true);
    expect(pop.hasBtn, '助手叠卡引用入口在场').toBe(true);
    expect(pop.btnCls, '两面入口类族逐字相同').toBe(user.btnCls);
    expect(pop.barTag, '两面入口都挂在整组条（data-nf-stack-footer="group"）').toBe(user.barTag);
    expect(pop.sameBarAsDl, '助手侧与下载键同条').toBe(user.sameBarAsDl);
    expect(pop.btnSize, '两面入口尺寸相同').toEqual(user.size);
    // 单行合行（作者令 2026-12-13 19:47）：条内元素序列逐字同形（时间 → 分隔 → 下载 →
    // 星标 → 引用），两面再无「按钮一条 + 下面孤零零时间一条」的差异。
    expect(pop.barHasTime, '助手侧条内有时间档').toBe(user.barHasTime);
    expect(pop.barKidsOrder, '两面操作条元素序列逐字相同（单行合行）').toEqual(user.barKidsOrder);
    // 同框对照实拍（作者审阅用）：用户侧 vs 助手侧的操作条。
    await page.waitForTimeout(700);
    await page.locator(`#chat .row.user-media[data-msg-id="${ids.userMsg}"]`).first().screenshot({ path: path.join(SHOTS, 'parity-user-stack-bar.png') });
    await page.locator(`#chat .row.pop-artifact[data-msg-id="${ids.popMsg}"]`).first().screenshot({ path: path.join(SHOTS, 'parity-assistant-stack-bar.png') });
    expect(errors).toEqual([]);
    await context.close();
  });
});

/* ═══════ ⑦ 桌面 / 手机实拍与布局 ═══════ */

test.describe('⑦ 桌面与手机：可见、不越界、实拍取证', () => {
  for (const view of [
    { name: 'desktop-1440x900', vp: { width: 1440, height: 900 }, extra: {} },
    { name: 'phone-390x844', vp: { width: 390, height: 844 }, extra: { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
  ]) {
    test(`${view.name}：入口可见且不横向越界`, async ({ browser }) => {
      const { context, page, errors } = await newPage(browser, view.vp, view.extra);
      if (view.name.startsWith('phone')) await page.evaluate(() => document.body.classList.add('mobile-layer'));
      const msgId = await page.evaluate(RENDER_POP, { n: 3, ts: null, tag: 'pop' });
      await page.waitForFunction((id) => !!window.__rowById(id).querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn'), msgId, { timeout: 5000 });
      // 入场动效落定后再量/再拍（行内 nf-pop 动画会让量取与实拍都发虚）。
      await page.waitForTimeout(700);
      const geo = await page.evaluate((id) => {
        const row = window.__rowById(id);
        const btn = row.querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn');
        const r = btn.getBoundingClientRect();
        const rowR = row.getBoundingClientRect();
        const card = row.querySelector('.pop-stack-view').getBoundingClientRect();
        const bar = btn.parentElement.getBoundingClientRect();
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          insideRow: r.left >= rowR.left - 1 && r.right <= rowR.right + 1,
          insideViewport: r.left >= 0 && r.right <= window.innerWidth + 1,
          barUnderCard: bar.top >= card.top + card.height - 2,
          barHeight: Math.round(bar.height),
        };
      }, msgId);
      expect(geo.w, '入口可点宽度 > 0').toBeGreaterThan(0);
      expect(geo.h, '入口可点高度 > 0').toBeGreaterThan(0);
      expect(geo.insideRow, '入口不越出行框').toBe(true);
      expect(geo.insideViewport, '入口不越出视口').toBe(true);
      expect(geo.barUnderCard, '操作条在卡面下方（不压在卡上）').toBe(true);
      await page.screenshot({ path: path.join(SHOTS, `assistant-stack-quote-entry-${view.name}.png`), fullPage: false });
      await page.locator(`.row[data-msg-id="${msgId}"]`).screenshot({ path: path.join(SHOTS, `assistant-stack-quote-entry-row-${view.name}.png`) });
      const swipe = await page.evaluate(SWIPE_FRONT, msgId);
      expect(swipe.after, '切到第 2 张').toBe(1);
      // composer 渲染腿由 input.js 承担（harness 懒挂）：先跑一次 gate 探针把该腿挂上，
      // 引用条（#attachment-preview .att-strip-quotes）才会画出胶囊/图标块。
      await page.evaluate(() => window.__gateProbe());
      const q = await page.evaluate(CLICK_ENTRY, msgId);
      expect(q.itemIndex, '切顶图后引用命中第 2 张').toBe(1);
      await page.locator(`.row[data-msg-id="${msgId}"]`).screenshot({ path: path.join(SHOTS, `assistant-stack-quote-top2-row-${view.name}.png`) });
      // 引用进输入框的实拍（整页：叠卡 + 输入条里的引用胶囊/附件图标块）。
      await page.screenshot({ path: path.join(SHOTS, `assistant-stack-quote-pending-${view.name}.png`), fullPage: false });
      // 引用进输入框：composer 的引用条容器在场（.att-strip-quotes —— 本 harness 不挂
      // 输入条的胶囊绘制腿，胶囊/图标块的**绘制**由 composer-quote-attachment-unify
      // 套件负责）；引用态本身（itemIndex/附件）已在上一步按真实点击读过。
      const chip = await page.evaluate(() => {
        const strip = document.querySelector('#attachment-preview .att-strip-quotes');
        return { hasStrip: !!strip, html: strip ? strip.innerHTML.slice(0, 120) : '' };
      });
      expect(chip.hasStrip, '引用入口把引用态送进输入框（引用条容器在场）').toBe(true);
      // 引用真的发出 ⇒ 气泡引用牌按「该张」渲染（#4719 纯附件口径 = 图标块 + 张序）。
      const sentId = await page.evaluate(([name, id]) => window.__sendQuoted(name, id), ['引用第2张', `cm-top2-${view.name}`]);
      const sent = await page.evaluate((rid) => {
        const row = window.__rowById(rid);
        const box = row && row.querySelector('.msg-quote-block');
        return box ? {
          text: box.textContent.replace(/\s+/g, ' ').trim(),
          attCells: box.querySelectorAll('.msg-quote-att-media, .msg-quote-att-file').length,
          hasIcon: !!box.querySelector('.msg-quote-head'),
        } : null;
      }, sentId);
      expect(sent, '发出后气泡带引用牌').not.toBeNull();
      expect(sent.text, '引用牌标注第 2 张').toContain('第 2/3 张');
      expect(sent.hasIcon, '引用牌带类型图标块（#4719 纯附件引用仅保留图标块）').toBe(true);
      // 单张引用只带被引那张：附件块最多 1 枚（绝不出整组 3 枚）。
      expect(sent.attCells, '引用牌不带整组（≤1 枚附件块）').toBeLessThanOrEqual(1);
      await page.waitForTimeout(300);
      expect(errors).toEqual([]);
      await context.close();
    });
  }
});

/* ═══════ ⑧ 无时间戳腿（历史重放缺 ts）：同样有入口 ═══════ */

test.describe('⑧ 无时间戳行（历史重放缺 ts）', () => {
  test('缺 ts 的 Pop 叠卡行仍有引用入口（改前整行零入口）', async ({ browser }) => {
    const { context, page, errors } = await newPage(browser);
    const msgId = await page.evaluate(RENDER_POP, { n: 3, ts: 0, tag: 'nots' });
    await page.waitForFunction((id) => !!window.__rowById(id).querySelector('.pop-group > .pop-stack-group-footer .msg-quote-btn'), msgId, { timeout: 5000 });
    const entry = await page.evaluate(READ_ENTRY, msgId);
    expect(entry.rowBarKids, '缺 ts 且叠卡在场 ⇒ 行末零条（时间只在卡区条内）').toEqual([]);
    expect(entry.timeNodeCount, '缺 ts ⇒ 整行零时间节点（无处可丢）').toBe(0);
    expect(entry.barHasTime, '缺 ts ⇒ 卡区条无时间档（零假时间）').toBe(false);
    expect(entry.hasBtn, '卡区内引用入口仍在场').toBe(true);
    expect(entry.btnVisible).toBe(true);
    const q = await page.evaluate(CLICK_ENTRY, msgId);
    expect(q.ok).toBe(true);
    expect(q.itemIndex).toBe(0);
    expect(q.attNames).toEqual(['nots-0.png']);
    expect(errors).toEqual([]);
    await context.close();
  });
});
