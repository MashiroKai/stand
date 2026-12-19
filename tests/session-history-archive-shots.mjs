// session-history-archive-shots.mjs — B2 前端归档起点截图（390/1440 × 亮/暗）。
//
// 场景：初始帧只含活跃窗口 10 条；滚顶补页返回归档段 6 条（offset=0, hasMore=false,
// lostBefore=5）⇒ 顶部出现「更早的 5 条已无法恢复」+ 淡分隔「以下来自历史归档」+
// 归档行。输出目录由 OUT_DIR 指定（默认 .stand/tmp 证据目录）。

import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { createSession, loadPlaywright, settle } from '../scripts/lib/visual-harness.mjs';

const OUT_DIR = process.env.OUT_DIR || join(process.cwd(), '.stand', 'tmp', 'session-history-archive-b2-20261219', 'evidence');
mkdirSync(OUT_DIR, { recursive: true });

function msg(i, kind) {
  const text = kind === 'user'
    ? `Window message ${i}\n\n${'filler content '.repeat(24)}`
    : `Assistant reply ${i}\n\n${'answer body '.repeat(24)}`;
  return { type: kind, text, timestamp: 1_764_000_000_000 + i * 60_000 };
}

async function shootOne(browser, { width, height, scheme, mobile, outName }) {
  const sid = `archive-shots-${width}-${scheme}`;
  const session = await createSession(browser, {
    width, height, colorScheme: scheme,
    isMobile: !!mobile, hasTouch: !!mobile,
    apiStubs: {
      '/api/nf-authcheck': { status: 204 },
      '/api/plugins': { status: 200, body: { plugins: [], rejected: [] } },
    },
  });
  const { page, frame } = session;
  try {
    await page.goto('http://localhost:8765/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__wsMock);
    await page.evaluate(() => { window.__wsMock.readyState = 1; window.__wsMock.onopen(); });
    await frame({
      type: 'sessionList', sessionId: sid, activeId: sid, folders: [],
      sessions: [{ id: sid, name: 'Nebula', agentName: 'Nebula' }],
    });
    await frame({
      type: 'configData', config: JSON.stringify({ features: { friends: false } }),
      configured: true, onboarding: 'done',
    });
    await page.waitForFunction(() => (window.__wsSent || []).some((f) => f && f.type === 'getHistory'), null, { timeout: 8000 });
    const firstReq = await page.evaluate(() => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').at(-1));
    const windowMsgs = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((i) => msg(i, i % 2 ? 'ai' : 'user'));
    await frame({
      type: 'historyPage', status: 'ok', sessionId: sid,
      ...(firstReq?.requestId ? { requestId: firstReq.requestId } : {}),
      messages: windowMsgs,
      offset: 6, total: 16, hasMore: true,
      archivedCount: 6, windowBaseOrdinal: 6,
      lostBefore: 5, lostBeforeUnknown: false, archiveDegraded: false,
    });
    await page.waitForSelector('#chat .row', { timeout: 10000 });
    if (mobile) {
      await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), null, { timeout: 20000 });
      await page.evaluate(async () => {
        const m = await import('/js/mobile/navController.js');
        m.navigateTo('chat');
      });
      await page.waitForTimeout(300);
    }
    await settle(page, 120);

    const beforeSent = await page.evaluate(() => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').length);
    await page.evaluate(() => {
      const c = document.querySelector('#chat');
      if (c) { c.scrollTop = 0; c.dispatchEvent(new WheelEvent('wheel', { bubbles: true })); c.dispatchEvent(new Event('scroll')); }
    });
    await page.waitForFunction(
      (n) => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').length > n,
      beforeSent, { timeout: 5000 },
    ).catch(() => {});
    await page.waitForTimeout(150);
    const sent = await page.evaluate((n) => (window.__wsSent || []).filter((f) => f && f.type === 'getHistory').slice(n), beforeSent);
    const req = sent.find((f) => f.beforeIndex != null) || sent.at(-1) || {};
    const archiveMsgs = [1, 2, 3, 4, 5, 6].map((i) => msg(i, i % 2 ? 'user' : 'ai'));
    await frame({
      type: 'historyPage', status: 'ok', sessionId: sid,
      ...(req?.requestId ? { requestId: req.requestId } : {}),
      ...(req?.beforeIndex != null ? { requestedBeforeIndex: req.beforeIndex } : {}),
      messages: archiveMsgs,
      offset: 0, total: 16, hasMore: false,
      archivedCount: 6, windowBaseOrdinal: 6,
      lostBefore: 5, lostBeforeUnknown: false, archiveDegraded: false,
    });
    await page.waitForTimeout(450);
    await page.evaluate(() => {
      const c = document.querySelector('#chat');
      if (c) c.scrollTop = 0;
    });
    await page.waitForFunction(() => {
      const loader = document.querySelector('#chat > .history-loader');
      const end = document.querySelector('#chat .history-end');
      return !!loader && loader.dataset.nfHistoryState === 'end' && loader.style.visibility === 'visible' && !!end;
    }, null, { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(200);
    await settle(page, 200);
    const outPath = join(OUT_DIR, outName);
    await page.screenshot({ path: outPath, animations: 'disabled', caret: 'hide' });
    const probe = await page.evaluate(() => ({
      divider: !!document.querySelector('#chat .history-archive-divider'),
      endText: document.querySelector('#chat .history-end')?.textContent ?? null,
      archiveRows: document.querySelectorAll('#chat .row[data-nf-archive="1"]').length,
      totalRows: document.querySelectorAll('#chat .row').length,
    }));
    console.log(JSON.stringify({
      outPath, width, scheme, mobile, ...probe,
      loader: await page.evaluate(() => {
        const l = document.querySelector('#chat > .history-loader');
        return l ? { state: l.dataset.nfHistoryState, vis: l.style.visibility, text: l.textContent } : null;
      }),
    }));
  } finally {
    await session.close();
  }
}

const pw = await loadPlaywright();
const browser = await pw.mod.chromium.launch({ headless: true });
try {
  await shootOne(browser, { width: 390, height: 844, scheme: 'light', mobile: true, outName: 'archive-390-light.png' });
  await shootOne(browser, { width: 390, height: 844, scheme: 'dark', mobile: true, outName: 'archive-390-dark.png' });
  await shootOne(browser, { width: 1440, height: 900, scheme: 'light', mobile: false, outName: 'archive-1440-light.png' });
  await shootOne(browser, { width: 1440, height: 900, scheme: 'dark', mobile: false, outName: 'archive-1440-dark.png' });
} finally {
  await browser.close();
}
