// mobile-scroll-stability.spec.mjs — 手机端消息列表滚动稳定性回归网（#5104 · 2026-12-17）
//
// 报障：手机端消息列表滚动不顺畅 / 内容跳动（一下拉到很前面）；关联线索 = 会话
// 「研究思路演变」上方大片空白 + 「回到底部」浮钮截图。
//
// 根因（先证据后修）：
//   1) 移动端 WebKit/iOS Safari **不实现 CSS scroll anchoring（overflow-anchor）**：
//      阅读位上方内容（延迟 markdown/KaTeX 升级批、图片字节、卡片 iframe 的异步高度
//      回报 / 3s 兜底挂载）长高时，桌面 Chrome 把增量折进 scrollTop，移动端视口原地
//      不动 ⇒ 正在读的那一行被推走，屏幕跳回更早的消息（空白卡片区 = 上方大片空白）。
//   2) 旧补偿只在「上滑补页挂载窗」（persistence.js watchHistoryPrepend）里生效：
//      12 帧稳定或任一用户手势即拆窗，且只管增长、管不到卡片/图片/升级批。
//   3) cardRegistry.js 卡片高度变化按 isNearBottom(chat) 判跟随（忽略 userPausedFollow），
//      且 rAF 里无条件 chat.scrollTop = chat.scrollHeight；非近底才调 smartScroll()。
//   4) restoreFromBackendHistory 非跟随腿在 upgradeBatch 尾部无条件
//      `chat.scrollTop = prevScrollTop`，覆盖用户期间滚动与守护补偿。
//
// 本 spec 在 390×844 手机视口、真实尾页夹具（tests/fixtures/mobile-history-scrollup/
// tail20.json）下逐条验证（强制 overflow-anchor:none 模拟 WebKit 无锚定；Chrome 原生
// 有锚定亦跑同一断言，守护幂等、不双补）：
//   S1 滚动中内容位置不跳（阅读行上方卡片异步长高 ⇒ 视口锚行不动，scrollTop 精确补增量）
//   S2 加载历史后视口位置保持（上滑补页 → 阅读行 top 不变、不连环自动补页 → 晚到卡片长高
//      仍钉住同一行）
//   S3 流式更新时不乱跳（阅读历史时注入流式帧视口不动；贴底时持续跟随）
//   S4 回到底部行为正常（上滑出胶囊、点击回底 dist≈0 且胶囊隐藏）
//
// Run: node tests/mobile-scroll-stability.spec.mjs
// 可选 env：WEB_ROOT=<web 根目录>（改前红线对照用）、HEADLESS=0

import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : join(HERE, '..', 'src', 'main', 'resources', 'web');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function ok(name, cond, extra = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
}

const SID = '0394ddc4-20c4-4541-9277-4646fe71121d';
const TOTAL = 262;
const tail20 = JSON.parse(readFileSync(join(HERE, 'fixtures', 'mobile-history-scrollup', 'tail20.json'), 'utf8'));
const CARD_GROWTH_PX = 2250; // 3s 兜底挂载后 2400px 卡片 − 初始 150px 占位
const cardPayload = '___CARD_HTML___' + JSON.stringify({
  rendered: true,
  html: '<div style="height:2400px;background:#eee">TALL CARD</div>',
  title: 'Tall', warnings: [], notes: [],
});
// 旧页 0..241：普通行 + 索引 220 的卡片行（视口外）；卡片 iframe 首测 150px 占位，
// 3s 兜底 srcdoc 挂载后撑到 2400px —— 真实异步布局长高（与生产卡片同一条腿）。
const older = Array.from({ length: 242 }, (_, i) => {
  if (i === 220) {
    return {
      type: 'tool', label: 'Card\n  (tall card)', summary: 'tall rendered',
      content: cardPayload, isError: false, input: '{}',
      timestamp: 1797429024200 - (242 - i) * 5000,
    };
  }
  return {
    type: i % 2 === 0 ? 'user' : 'ai',
    text: `OLD_${i} ` + '填充文本内容用于测试滚动稳定性和分页补偿。'.repeat(4),
    timestamp: 1797429024200 - (242 - i) * 5000,
  };
});
const ALL = [...older, ...tail20];

function fingerprintOf(page, offset, total) {
  const lastMsg = page[page.length - 1];
  const lastAt = lastMsg && (lastMsg.type === 'user' || lastMsg.type === 'ai') && typeof lastMsg.timestamp === 'number'
    ? lastMsg.timestamp
    : 0;
  return { total, offset, pageLen: page.length, last: offset + page.length - 1, lastAt };
}

function pageFor(beforeIndex, limit) {
  const isInitial = beforeIndex === undefined || beforeIndex === null;
  const size = Math.max(1, Math.min(Number(limit) || (isInitial ? 20 : 50), 500));
  const before = isInitial ? TOTAL : Math.max(0, Math.min(TOTAL, Number(beforeIndex)));
  const offset = Math.max(0, before - size);
  const msgs = ALL.slice(offset, before);
  return { msgs, offset, hasMore: offset > 0, fp: fingerprintOf(msgs, offset, TOTAL) };
}

async function setupHarness(browser, { anchorMode = 'none' } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  });
  const page = await context.newPage();
  const state = { requests: [], ws: null };
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p === '/api/sessions') {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({
            sessions: [{ id: SID, name: '研究思路演变', agentName: 'Nebula', sessionKind: 'temp' }],
            activeId: SID,
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    const file = normalize(join(WEB, p));
    if (!file.startsWith(WEB)) return route.fulfill({ status: 403, body: 'forbidden' });
    try {
      return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    state.ws = ws;
    const sendConfig = () => ws.send(JSON.stringify({
      type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {},
    }));
    const sendSessions = () => ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: SID, name: '研究思路演变', agentName: 'Nebula', sessionKind: 'temp' }],
      folders: [], activeId: SID,
    }));
    sendConfig();
    ws.send(JSON.stringify({ type: 'agentList', agents: [{ name: 'Nebula', displayName: 'Nebula' }] }));
    sendSessions();
    ws.onMessage((raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getConfig') { sendConfig(); return; }
      if (m.type === 'getSessions' || m.type === 'listSessions') { sendSessions(); return; }
      if (m.type !== 'getHistory') return;
      const info = pageFor(m.beforeIndex, m.limit);
      const rec = { beforeIndex: m.beforeIndex ?? null, limit: m.limit ?? null, known: !!m.knownFingerprint };
      state.requests.push(rec);
      const base = {
        type: 'historyPage', status: 'ok', sessionId: m.sessionId, requestId: m.requestId,
        total: TOTAL, offset: info.offset, hasMore: info.hasMore,
        windowVersion: 1, trimVersion: 2, pageFingerprint: info.fp, messages: info.msgs,
      };
      if (m.beforeIndex != null) base.requestedBeforeIndex = m.beforeIndex;
      ws.send(JSON.stringify(base));
    });
  });

  await page.goto('http://stand-fixture.test/');
  await page.waitForFunction(() => document.querySelectorAll('#chat .row').length > 0, null, { timeout: 20000 });
  await sleep(500);
  // 手机层真实入口：从消息列表压入 'chat' 页（#main 可见、胶囊可点、底让位生效）。
  await page.evaluate(async () => {
    const nav = await import('/js/mobile/navController.js');
    nav.navigateTo('chat');
  });
  await page.waitForFunction(() => !document.body.classList.contains('mf-page-open'), null, { timeout: 10000 });
  await sleep(400);
  if (anchorMode === 'none') {
    // 模拟 WebKit/iOS Safari：无 CSS scroll anchoring。
    await page.evaluate(() => { document.querySelector('#chat').style.overflowAnchor = 'none'; });
  }
  return { context, page, state };
}

/** 在阅读视口的顶缘找第一条可见行（真实用户眼里正在读的那一行）。 */
async function readingRow(page) {
  return page.evaluate(() => {
    const chat = document.querySelector('#chat');
    const cb = chat.getBoundingClientRect();
    for (const r of chat.querySelectorAll('.row')) {
      const b = r.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (b.bottom <= cb.top + 0.5 || b.top >= cb.bottom - 0.5) continue;
      return {
        text: (r.innerText || '').trim().slice(0, 32),
        top: Math.round((b.top - cb.top) * 10) / 10,
        scrollTop: Math.round(chat.scrollTop),
        dist: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
        pillHidden: document.querySelector('.scroll-new-pill')?.classList.contains('hidden') ?? null,
        pillText: document.querySelector('.scroll-new-pill')?.textContent ?? null,
      };
    }
    return null;
  });
}

/** 按行文本滚动到「该行顶缘贴 chat 视口顶」。 */
async function scrollRowToTop(page, text) {
  return page.evaluate((needle) => {
    const chat = document.querySelector('#chat');
    const cb = chat.getBoundingClientRect();
    const rows = [...chat.querySelectorAll('.row')];
    const row = rows.find((r) => (r.innerText || '').trim().startsWith(needle));
    if (!row) return false;
    chat.scrollTop += row.getBoundingClientRect().top - cb.top;
    chat.dispatchEvent(new Event('scroll', { bubbles: true }));
    return true;
  }, text);
}

async function rectText(page, needle) {
  return page.evaluate((n) => {
    const chat = document.querySelector('#chat');
    const cb = chat.getBoundingClientRect();
    const row = [...chat.querySelectorAll('.row')].find((r) => (r.innerText || '').trim().startsWith(n));
    if (!row) return null;
    const b = row.getBoundingClientRect();
    return { top: Math.round((b.top - cb.top) * 10) / 10, height: Math.round(b.height), scrollTop: Math.round(chat.scrollTop), scrollHeight: chat.scrollHeight };
  }, needle);
}

async function inject(page, obj) {
  await page.evaluate(async (o) => {
    const s = (await import('/js/state.js')).default;
    s.ws.onmessage({ data: JSON.stringify(o) });
  }, obj);
}

async function geo(page) {
  return page.evaluate(() => {
    const chat = document.getElementById('chat');
    const pill = document.querySelector('.scroll-new-pill');
    const rows = chat.querySelectorAll('.row');
    return {
      scrollTop: Math.round(chat.scrollTop),
      scrollHeight: chat.scrollHeight,
      clientHeight: chat.clientHeight,
      dist: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
      rows: rows.length,
      pages: chat.querySelectorAll(':scope > .history-page').length,
      pillHidden: pill ? pill.classList.contains('hidden') : null,
      pillText: pill ? pill.textContent : null,
    };
  });
}

const browserType = chromium;
const browser = await browserType.launch({ headless: process.env.HEADLESS !== '0' });

async function scenario(anchorMode) {
  const tag = `[overflow-anchor:${anchorMode}]`;
  const { context, page, state } = await setupHarness(browser, { anchorMode });
  try {
    // ── S0：初载应贴底 ───────────────────────────────────────────────────
    let g = await geo(page);
    ok(`${tag} S0 initial load pins to bottom`, g.dist <= 44, JSON.stringify(g));

    // ── S2a：上滑到顶 → 触发补页；记录顶缘阅读行（补页前后必须原地不动）─────
    const beforePrepend = await page.evaluate(() => {
      const chat = document.querySelector('#chat');
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true }));
      chat.scrollTop = 0;
      const cb = chat.getBoundingClientRect();
      const row = [...chat.querySelectorAll('.row')].find((r) => {
        const b = r.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && b.bottom > cb.top + 1 && b.top < cb.bottom;
      });
      return {
        text: (row.innerText || '').trim().slice(0, 32),
        top: Math.round((row.getBoundingClientRect().top - cb.top) * 10) / 10,
      };
    });

    // 等补页挂载（history-page 容器出现且行数增加）
    let waited = 0;
    while (waited < 6000) {
      const st = await page.evaluate(() => ({
        pages: document.querySelectorAll('#chat > .history-page').length,
        rows: document.querySelectorAll('#chat .row').length,
        hasOld: (document.querySelector('#chat')?.textContent || '').includes('OLD_241'),
      }));
      if (st.pages >= 1 && st.hasOld) break;
      await sleep(100); waited += 100;
    }
    await sleep(300); // prepend 升级批收尾
    const afterPrepend = await rectText(page, beforePrepend.text);
    ok(`${tag} S2 prepend keeps reading row at same viewport top`,
      !!afterPrepend && Math.abs(afterPrepend.top - beforePrepend.top) <= 2,
      JSON.stringify({ before: beforePrepend, after: afterPrepend }));

    const reqAfterPrepend = state.requests.filter((r) => r.beforeIndex !== null);
    ok(`${tag} S2 prepend did not chain another automatic older page after anchor compensation`,
      reqAfterPrepend.length === 1 && reqAfterPrepend[0].beforeIndex === 242,
      JSON.stringify(state.requests));

    // ── S1：滚动到另一处阅读位（视口上方有延迟卡片），等 3s 兜底挂载长高 ────
    // 卡片行索引 220 在 OLD_232 上方；卡片晚到长高 ⇒ 必须补偿 scrollTop。
    ok(`${tag} S1 scroll to OLD_232 row`, await scrollRowToTop(page, 'OLD_232'));
    await sleep(200);
    const readBeforeGrow = await rectText(page, 'OLD_232');
    ok(`${tag} S1 reading row stable before card growth`, !!readBeforeGrow, JSON.stringify(readBeforeGrow));

    // 等卡片 iframe 兜底挂载（150 → 2400px），轮询 iframe 高度与锚行
    let iframeH = 0;
    let grew = readBeforeGrow;
    waited = 0;
    while (waited < 7000) {
      const info = await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const iframe = [...chat.querySelectorAll('iframe.html-card-iframe')]
          .find((f) => f.closest('.history-page'));
        return iframe ? Math.round(iframe.getBoundingClientRect().height) : 0;
      });
      if (info > 1000) { iframeH = info; break; }
      await sleep(150); waited += 150;
    }
    await sleep(400);
    grew = await rectText(page, 'OLD_232');
    ok(`${tag} S1 late card iframe mounts and grows above viewport`,
      iframeH >= 2400, JSON.stringify({ iframeH, waited }));
    ok(`${tag} S1 viewport stays on same reading row while content above grows`,
      !!grew && Math.abs(grew.top - readBeforeGrow.top) <= 2,
      JSON.stringify({ before: readBeforeGrow, after: grew, growth: CARD_GROWTH_PX }));
    ok(`${tag} S1 scrollTop compensated by the exact growth delta`,
      !!grew && Math.abs((grew.scrollTop - readBeforeGrow.scrollTop) - (grew.scrollHeight - readBeforeGrow.scrollHeight)) <= 2,
      JSON.stringify({ dScrollTop: grew.scrollTop - readBeforeGrow.scrollTop, dScrollHeight: grew.scrollHeight - readBeforeGrow.scrollHeight }));

    // 滚动本身不被守护回拉：滚到 new position 后稳定 400ms 位置不变
    await scrollRowToTop(page, 'OLD_235');
    await sleep(120);
    const scrollA = await rectText(page, 'OLD_235');
    await sleep(450);
    const scrollB = await rectText(page, 'OLD_235');
    ok(`${tag} S1 manual scroll is not fought by the anchor guard`,
      !!scrollA && !!scrollB && scrollA.scrollTop === scrollB.scrollTop && Math.abs(scrollB.top) <= 2,
      JSON.stringify({ a: scrollA, b: scrollB }));

    // ── S4：上滑出「回到底部」胶囊 → 点击 → dist≈0 且胶囊隐藏 ───────────────
    await scrollRowToTop(page, 'OLD_232');
    await sleep(300);
    g = await geo(page);
    ok(`${tag} S4 scrolled-up shows back-to-bottom pill`,
      g.pillHidden === false && (g.pillText || '').includes('回到底部'),
      JSON.stringify({ pillHidden: g.pillHidden, pillText: g.pillText, dist: g.dist }));
    await page.locator('.scroll-new-pill:not(.hidden)').first().click();
    waited = 0;
    while (waited < 4000) {
      g = await geo(page);
      if (g.dist <= 4) break;
      await sleep(120); waited += 120;
    }
    await sleep(300);
    g = await geo(page);
    ok(`${tag} S4 pill click returns to bottom (dist≈0) and hides pill`,
      g.dist <= 4 && g.pillHidden === true,
      JSON.stringify(g));

    // ── S3b：贴底后流式继续 → 持续跟随 ───────────────────────────────────
    await inject(page, {
      type: 'user', sessionId: SID, injected: true, source: 'delegate',
      text: '委派任务：贴底流式跟随即将开始。', timestamp: Date.now(),
      sender: 'Nebula/nebflow', eventType: 'trigger',
    });
    await inject(page, { type: 'thinking', sessionId: SID });
    for (let i = 0; i < 3; i++) {
      await inject(page, { type: 'thinkingDelta', sessionId: SID, delta: `流式思考 ${i}：贴底跟随。\n` });
      await sleep(60);
    }
    for (let i = 0; i < 6; i++) {
      await inject(page, { type: 'textDelta', sessionId: SID, delta: `贴底流式续写第 ${i} 段，视口应持续跟随最新内容。\n\n` });
      await sleep(80);
    }
    await sleep(300);
    g = await geo(page);
    ok(`${tag} S3 streaming while at bottom keeps following`,
      g.dist <= 44, JSON.stringify(g));
    await inject(page, { type: 'textDone', sessionId: SID, model: 'test-model', durationMs: 1200 });
    await inject(page, { type: 'done', sessionId: SID, model: 'test-model' });
    await sleep(400);
    g = await geo(page);
    ok(`${tag} S3 done/collapse keeps bottom`, g.dist <= 44, JSON.stringify(g));

    // ── S5：用户已上滑暂停（仍在近底 200px 内）时卡片高度变化不得拽回底部 ──
    //    旧代码 cardRegistry 用 isNearBottom(chat) 判跟随（忽略 userPausedFollow）
    //    ⇒ rAF 里无条件 scrollTop = scrollHeight；修后按 shouldFollowBottom（唯一口径）。
    //    用视口上方的探针卡片 iframe 触发真实的 _nfCardH 高度回报（无内部脚本回写）。
    await page.evaluate(() => {
      const chat = document.querySelector('#chat');
      const row = document.createElement('div');
      row.className = 'row ai';
      row.innerHTML = '<iframe class="html-card-iframe" data-nf-card-id="s5-probe" '
        + 'style="display:block;width:100%;height:200px;border:0"></iframe>';
      chat.prepend(row);
      chat.scrollTop = chat.scrollHeight;
    });
    await sleep(150);
    await page.evaluate(() => {
      const chat = document.querySelector('#chat');
      chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, bubbles: true }));
      chat.scrollTop = Math.max(0, chat.scrollHeight - chat.clientHeight - 100);
    });
    await sleep(200);
    const pausedState = await page.evaluate(async () => {
      const s = (await import('/js/state.js')).default;
      const v = s.getActiveView ? s.getActiveView() : null;
      const chat = document.querySelector('#chat');
      return {
        paused: !!v?.stream?.userPausedFollow,
        dist: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
        hasProbe: !!document.querySelector('#chat iframe[data-nf-card-id="s5-probe"]'),
      };
    });
    ok(`${tag} S5 can enter paused state inside NEAR_BOTTOM with a card present`,
      pausedState.paused === true && pausedState.dist > 20 && pausedState.dist < 200 && pausedState.hasProbe,
      JSON.stringify(pausedState));
    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { _nfCardH: 700, id: 's5-probe' } }));
    });
    await sleep(400);
    g = await geo(page);
    ok(`${tag} S5 card height change while paused near bottom does not yank to bottom`,
      Math.abs(g.dist - pausedState.dist) <= 6 && g.dist > 60,
      JSON.stringify({ before: pausedState.dist, after: g.dist }));

    // 复回贴底，开始下一轮阅读历史流式腿
    await scrollRowToTop(page, 'OLD_232');
    await sleep(200);

    // ── S3a：阅读历史中注入下一轮流式帧 → 视口不动 ─────────────────────────
    ok(`${tag} S3 scroll back to OLD_232 while a new turn streams`, await scrollRowToTop(page, 'OLD_232'));
    await sleep(250);
    const readStreamBefore = await rectText(page, 'OLD_232');
    await inject(page, {
      type: 'user', sessionId: SID, injected: true, source: 'delegate',
      text: '委派任务：阅读历史时到达的注入消息。', timestamp: Date.now(),
      sender: 'Nebula/nebflow', eventType: 'trigger',
    });
    await inject(page, { type: 'thinking', sessionId: SID });
    for (let i = 0; i < 3; i++) {
      await inject(page, { type: 'thinkingDelta', sessionId: SID, delta: `流式思考 ${i}：阅读历史时不得跳动。\n` });
      await sleep(60);
    }
    for (let i = 0; i < 6; i++) {
      await inject(page, { type: 'textDelta', sessionId: SID, delta: `流式正文第 ${i} 段，正在底部增长。\n\n` });
      await sleep(70);
    }
    await sleep(300);
    const readStreamAfter = await rectText(page, 'OLD_232');
    ok(`${tag} S3 streaming while reading history does not move the viewport`,
      !!readStreamAfter && !!readStreamBefore &&
      Math.abs(readStreamAfter.top - readStreamBefore.top) <= 2 &&
      readStreamAfter.scrollTop === readStreamBefore.scrollTop,
      JSON.stringify({ before: readStreamBefore, after: readStreamAfter }));
    g = await geo(page);
    ok(`${tag} S3 reading-history streaming keeps a pill visible (not yanked to bottom)`,
      g.pillHidden === false && g.dist > 1000,
      JSON.stringify({ pillHidden: g.pillHidden, pillText: g.pillText, dist: g.dist }));
  } finally {
    await context.close();
  }
}

try {
  // 「none」= 手机 WebKit 无原生锚定（本批主症状）；「auto」= Chrome 原生锚定下守护幂等不双补。
  await scenario('none');
  await scenario('auto');
} finally {
  await browser.close();
}

console.log(failures === 0 ? 'PASS mobile scroll stability' : `FAIL mobile scroll stability (${failures} failures)`);
process.exit(failures === 0 ? 0 : 1);
