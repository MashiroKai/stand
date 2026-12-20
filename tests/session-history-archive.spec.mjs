// session-history-archive.spec.mjs — B2 分段历史归档前端定向回归（裁定 ⑥/⑧）。
//
// 覆盖：
//   1. 到顶文案三态：lostBefore==0 → 现有「— 没有更多消息 —」；lostBefore>0 →
//      「更早的 N 条已无法恢复」；lostBeforeUnknown → 「更早的消息已无法恢复（数量未知）」。
//   2. 归档段渲染：跨归档/窗口边界的补页挂载产生顶部淡分隔「以下来自历史归档」、
//      归档行 data-nf-archive="1"、活跃窗口行不带标，DOM 顺序不丢不重不乱序。
//   3. 帧字段消费：archivedCount / lostBefore / lostBeforeUnknown / windowBaseOrdinal
//      / archiveDegraded 落到 view.pagination，到顶面经 showHistoryEnd() 读主视图分页态。
//
// 运行：node tests/session-history-archive.spec.mjs

import assert from 'node:assert/strict';
import { createSession, loadPlaywright } from '../scripts/lib/visual-harness.mjs';

let failures = 0;
function ok(name, cond, extra = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
}

function msg(i, kind = 'user') {
  const text = kind === 'user'
    ? `Window message ${i}\n\n${'filler content '.repeat(40)}`
    : `Assistant reply ${i}\n\n${'answer body '.repeat(40)}`;
  return { type: kind, text, timestamp: 1_764_000_000_000 + i * 60_000 };
}

async function bootSession(browser, sid, initialFrame) {
  const session = await createSession(browser, {
    width: 1024,
    height: 760,
    colorScheme: 'dark',
    apiStubs: { '/api/nf-authcheck': { status: 204 } },
  });
  const { page, frame } = session;
  await page.goto('http://localhost:8765/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__wsMock);
  await page.evaluate(() => { window.__wsMock.readyState = 1; window.__wsMock.onopen(); });
  await frame({
    type: 'sessionList', sessionId: sid, activeId: sid, folders: [],
    sessions: [{ id: sid, name: 'Archive', agentName: 'Archive' }],
  });
  await frame({
    type: 'configData',
    config: JSON.stringify({ features: { friends: false } }),
    configured: true, onboarding: 'done',
  });
  await page.waitForFunction(
    () => (window.__wsSent || []).some((f) => f && f.type === 'getHistory'),
    null, { timeout: 8000 },
  );
  const firstReq = await page.evaluate(() => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').at(-1));
  await frame({
    type: 'historyPage', status: 'ok', sessionId: sid,
    ...(firstReq?.requestId ? { requestId: firstReq.requestId } : {}),
    ...initialFrame,
  });
  await page.waitForSelector('#chat .row', { timeout: 10000 });
  return { session, page, frame };
}

async function sendOlderAndReply(page, frame, sid, payload) {
  const beforeSent = await page.evaluate(() => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').length);
  // 触发滚顶补页（先滚顶再派发 scroll；放到 rAF 之后保证布局完成）
  await page.evaluate(() => {
    const c = document.querySelector('#chat');
    c.scrollTop = 0;
    c.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(120);
  let sent = await page.evaluate((n) => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').slice(n), beforeSent);
  if (!sent.length) {
    // 某些布局下滚动事件被合并：直接再派发一次
    await page.evaluate(() => {
      const c = document.querySelector('#chat');
      c.scrollTop = 0;
      c.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      c.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(
      (n) => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').length > n,
      beforeSent, { timeout: 5000 },
    ).catch(() => {});
    sent = await page.evaluate((n) => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').slice(n), beforeSent);
  }
  const req = sent.find((f) => f.beforeIndex != null) || sent.at(-1) || {};
  await frame({
    type: 'historyPage', status: 'ok', sessionId: sid,
    ...(req.requestId ? { requestId: req.requestId } : {}),
    ...(req.beforeIndex != null ? { requestedBeforeIndex: req.beforeIndex } : {}),
    ...payload,
  });
  await page.waitForTimeout(300);
}

async function run() {
  const pw = await loadPlaywright();
  const browser = await pw.mod.chromium.launch({ headless: true });
  try {
    // ── Scenario 1: 三态到顶文案（模块入口，独立于网络帧） ──
    {
      const sid = 'archive-text-sid';
      const { session, page, frame } = await bootSession(browser, sid, {
        messages: [msg(0)],
        offset: 0, total: 1, hasMore: false,
      });
      try {
        const texts = await page.evaluate(async () => {
          const chat = document.querySelector('#chat');
          const mod = await import('/js/main/historyIndicators.js');
          const read = (meta) => {
            mod.showHistoryEndIn(chat, meta);
            const el = chat.querySelector('.history-end');
            return {
              text: el ? el.textContent : null,
              lostBefore: el?.dataset.lostBefore ?? null,
              unknown: el?.dataset.lostBeforeUnknown ?? null,
            };
          };
          return {
            zero: read({ lostBefore: 0, lostBeforeUnknown: false }),
            some: read({ lostBefore: 12, lostBeforeUnknown: false }),
            unknown: read({ lostBefore: null, lostBeforeUnknown: true }),
          };
        });
        ok('S1: lostBefore=0 -> 现有「— 没有更多消息 —」', texts.zero.text === '— 没有更多消息 —', JSON.stringify(texts.zero));
        ok('S1: lostBefore>0 -> 「更早的 12 条已无法恢复」', texts.some.text === '更早的 12 条已无法恢复', JSON.stringify(texts.some));
        ok('S1: lostBeforeUnknown -> 「更早的消息已无法恢复（数量未知）」', texts.unknown.text === '更早的消息已无法恢复（数量未知）', JSON.stringify(texts.unknown));
        ok('S1: 语义标写入 history-end data-*', texts.some.lostBefore === '12' && texts.unknown.unknown === '1');
      } finally { await session.close(); }
    }

    // ── Scenario 2: 跨归档/窗口边界补页 + 归档段渲染 + 到顶告知（已知 N） ──
    {
      const sid = 'archive-render-sid';
      const archiveMsgs = [1, 2, 3, 4, 5, 6].map((i) => msg(i, i % 2 ? 'user' : 'ai'));
      const windowMsgs = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((i) => msg(i, i % 2 ? 'ai' : 'user'));
      const { session, page, frame } = await bootSession(browser, sid, {
        messages: windowMsgs,
        offset: 6, total: 16, hasMore: true,
        archivedCount: 6, windowBaseOrdinal: 6,
        lostBefore: 5, lostBeforeUnknown: false, archiveDegraded: false,
      });
      try {
        // 校验初始帧字段消费
        const pagAfterInitial = await page.evaluate(async () => {
          const cv = await import('/js/chatView.js');
          const p = cv.chatViews.primary.pagination;
          return { archivedCount: p.archivedCount, windowBaseOrdinal: p.windowBaseOrdinal, lostBefore: p.lostBefore, lostBeforeUnknown: p.lostBeforeUnknown, archiveDegraded: p.archiveDegraded, offset: p.offset, total: p.total, hasMore: p.hasMore };
        });
        ok('S2: 初始帧归档字段落到 view.pagination',
          pagAfterInitial.archivedCount === 6 && pagAfterInitial.windowBaseOrdinal === 6
          && pagAfterInitial.lostBefore === 5 && pagAfterInitial.lostBeforeUnknown === false
          && pagAfterInitial.archiveDegraded === false,
          JSON.stringify(pagAfterInitial));

        await sendOlderAndReply(page, frame, sid, {
          messages: archiveMsgs,
          offset: 0, total: 16, hasMore: false,
          archivedCount: 6, windowBaseOrdinal: 6,
          lostBefore: 5, lostBeforeUnknown: false, archiveDegraded: false,
        });

        const dom = await page.evaluate(() => {
          const chat = document.querySelector('#chat');
          const children = [...chat.children];
          const dividerEl = chat.querySelector('.history-archive-divider');
          const archiveRows = [...chat.querySelectorAll('.row[data-nf-archive="1"]')];
          const allRows = [...chat.querySelectorAll('.row')];
          const windowRows = allRows.filter((r) => !r.classList.contains('nf-history-archive-row'));
          const endEl = chat.querySelector('.history-end');
          const loaderEl = chat.querySelector(':scope > .history-loader');
          const archiveTexts = archiveRows.map((r) => r.textContent || '');
          const precedes = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
          return {
            dividerText: dividerEl?.textContent ?? null,
            dividerCount: chat.querySelectorAll('.history-archive-divider').length,
            archiveCount: archiveRows.length,
            windowCount: windowRows.length,
            totalRows: allRows.length,
            firstChildIsLoader: children[0]?.classList.contains('history-loader') ?? false,
            order: {
              loaderBeforeEnd: precedes(loaderEl, endEl),
              endBeforeDivider: precedes(endEl, dividerEl),
              dividerBeforeArchive: archiveRows.every((r) => precedes(dividerEl, r)),
              dividerBeforeWindow: windowRows.every((r) => precedes(dividerEl, r)),
            },
            archiveHasMsg1: archiveTexts.some((t) => t.includes('Window message 1')),
            archiveHasWindowText: archiveTexts.some((t) => t.includes('Window message 10')),
            endText: endEl?.textContent ?? null,
            endVisible: endEl ? getComputedStyle(endEl).visibility !== 'hidden' : false,
            endLost: endEl?.dataset.lostBefore ?? null,
          };
        });
        ok('S2: 归档段顶部淡分隔「以下来自历史归档」（唯一）',
          dom.dividerCount === 1 && dom.dividerText === '以下来自历史归档', JSON.stringify({ n: dom.dividerCount, t: dom.dividerText }));
        ok('S2: 6 条归档行带 data-nf-archive，10 条窗口行不带标', dom.archiveCount === 6 && dom.windowCount === 10 && dom.totalRows === 16, JSON.stringify(dom));
        ok('S2: DOM 顺序 = loader → 到顶面 → 分隔 → 归档行 → 窗口行',
          dom.firstChildIsLoader && dom.order.loaderBeforeEnd && dom.order.endBeforeDivider
          && dom.order.dividerBeforeArchive && dom.order.dividerBeforeWindow,
          JSON.stringify(dom.order));
        ok('S2: 归档行内容正确（含 1，不含窗口 10）', dom.archiveHasMsg1 && !dom.archiveHasWindowText);
        ok('S2: 到顶显示「更早的 5 条已无法恢复」', dom.endText === '更早的 5 条已无法恢复' && dom.endLost === '5', JSON.stringify({ t: dom.endText, l: dom.endLost }));
        ok('S2: 到顶面可见', dom.endVisible);
      } finally { await session.close(); }
    }

    // ── Scenario 3: 未知数量形态经帧消费 + showHistoryEnd() 读主视图分页态 ──
    {
      const sid = 'archive-unknown-sid';
      const { session, page, frame } = await bootSession(browser, sid, {
        messages: [msg(1), msg(2)],
        offset: 0, total: 4, hasMore: false,
        archivedCount: 2, windowBaseOrdinal: 2,
        lostBefore: null, lostBeforeUnknown: true, archiveDegraded: true,
      });
      try {
        const r = await page.evaluate(async () => {
          const mod = await import('/js/main/historyIndicators.js');
          const cv = await import('/js/chatView.js');
          const p = cv.chatViews.primary.pagination;
          mod.showHistoryEnd();
          const el = document.querySelector('#chat .history-end');
          return {
            meta: { archivedCount: p.archivedCount, windowBaseOrdinal: p.windowBaseOrdinal, lostBefore: p.lostBefore, lostBeforeUnknown: p.lostBeforeUnknown, archiveDegraded: p.archiveDegraded },
            text: el?.textContent ?? null,
            unknownFlag: el?.dataset.lostBeforeUnknown ?? null,
          };
        });
        ok('S3: 未知形态帧字段消费（lostBefore=null, lostBeforeUnknown=true, archiveDegraded=true）',
          r.meta.lostBefore === null && r.meta.lostBeforeUnknown === true
          && r.meta.archiveDegraded === true && r.meta.archivedCount === 2 && r.meta.windowBaseOrdinal === 2,
          JSON.stringify(r.meta));
        ok('S3: showHistoryEnd() 从主视图分页态取到「更早的消息已无法恢复（数量未知）」',
          r.text === '更早的消息已无法恢复（数量未知）' && r.unknownFlag === '1', JSON.stringify({ t: r.text, u: r.unknownFlag }));
        // 归档行渲染（初始帧 offset=0 < windowBaseOrdinal=2 即全部在归档段内）
        const arc = await page.evaluate(() => ({
          divider: document.querySelectorAll('#chat .history-archive-divider').length,
          archiveRows: document.querySelectorAll('#chat .row[data-nf-archive="1"]').length,
        }));
        ok('S3: 初始帧含归档行时也渲染分隔与来源标', arc.divider === 1 && arc.archiveRows >= 2, JSON.stringify(arc));
      } finally { await session.close(); }
    }
  } finally {
    await browser.close();
  }
  if (failures > 0) {
    console.error(`FAILED: ${failures} assertion(s)`);
    process.exit(1);
  }
  console.log('PASS session-history-archive frontend spec');
}

run().catch((e) => { console.error(e); process.exit(1); });
