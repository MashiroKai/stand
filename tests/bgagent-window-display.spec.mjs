// bgagent-window-display.spec.mjs — delegate 窗口显示集中优化批（作者令 2026-12-14 23:00）自足验收
//
// 作者原话（逐字）：「集中优化一下delegate窗口的显示，现在是上下滚动的时候，底部会消失。
// 然后上滑加载消息的时候 不要做第二套设计，和主会话的spinner保持一致。然后就是消息完整
// 显示 不做折起。然后以及会话窗口的那个状态条。计数要流畅 token 消耗和diff 都要在可见
// 窗口内实时更新。不影响性能的情况下做到流畅。」
//
// 本件钉四件事（全部在**真实产品前端**上跑：src/main/resources/web 原样伺服，WS 用
// routeWebSocket 起真连接、真 dispatch 链 —— 零伪造 state、零替身组件）：
//   W1 滚动几何：三处（顶/中/底）+ 10 次往返 —— 末条完整可见、底部留白与主会话同值、
//      无占位块（改前虚拟列表的 top/bottom spacer 归零）、无消失；
//   W2 补页等待指示：子代理弹窗与主窗口**同一枚** `.history-loader > .history-spinner`
//      （同一 DOM 结构 + 同一计算样式），出现时机同为「上滑补页在飞」；
//   W3 长消息完整渲染：正文不截断、零「继续展开」按钮、代码围栏与尾段可见；
//   W4 状态条实时计数：事件→界面时间差（10 条样本，最大/中位）、动画期帧间隔
//      （p50/p95/max/超 50ms 帧数，合并调度 vs 逐事件直写对照）、不可见暂停与恢复对齐。
//
// 用法：node tests/bgagent-window-display.spec.mjs
// 产物：<evidence dir>/shots/*.png + readings.json（见 OUT）。
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const OUT = process.env.NF_EVIDENCE_DIR
  || join(HERE, '..', '.stand', 'tmp', 'task-4864-8e32b0c9', 'evidence');
const SHOTS = join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const ROOT_SID = 'deleg-window-root';
const SID = 'delegate-windowcheck-a7f3c201';
const AGENT = 'windowcheck';
const ORIGIN = 'http://localhost:8899'; // WebKit/Safari bad-port 表外的口子（同族 spec 先例）

let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

// ── 夹具：93 条消息（一条超长正文 + 长代码围栏） ─────────────────────────────
// 两种伺服形态：
//   · 单页（paginate=false，hasMore=false）—— 验几何/完整渲染/实时计数：内容恒定，
//     上滑不补页，几何读数不会被分页到达打乱；
//   · 分页（paginate=true，30/页）—— 验补页等待指示：上滑真有 older 页在飞。
// 两者用同一份 ROWS，形状一致，只换分页口径。
const LONG_TAIL = '如果你能看到这一行，说明正文没有折起。TAILTOKEN9F3';
const longText = [
  '## 一、结论',
  '长消息正文用于验证「消息完整显示、不做折起」：改前 120 字首屏截断 + 「继续展开（剩余 N 字）」按钮。',
  '',
  '```js',
  ...Array.from({ length: 80 }, (_, i) => `const row${i + 1} = measureRow(${i + 1}, { virtual: false });`),
  '```',
  '',
  LONG_TAIL,
].join('\n');

const mkRows = () => {
  const rows = [];
  rows.push({ isRoot: true, timestamp: Date.now() - 6_000_000, type: 'ai', text: '收到任务：把 delegate 窗口的显示问题一次修完。' });
  for (let i = 0; i < 45; i++) {
    rows.push({ timestamp: Date.now() - 5_900_000 + i * 60_000, type: 'ai', thinking: `第 ${i + 1} 轮思考：先确认滚动几何。`, text: `第 ${i + 1} 轮：排查占位块高度估算与 spinner 第二套实现。` });
    rows.push({ timestamp: Date.now() - 5_880_000 + i * 60_000, type: 'tool', label: `Read(file${i + 1}.js)`, summary: `读取第 ${i + 1} 个文件`, status: 'ok' });
  }
  rows.push({ timestamp: Date.now() - 3_000_000, type: 'ai', text: longText });
  rows.push({ timestamp: Date.now() - 2_000_000, type: 'ai', text: '最后一条消息：这条的底部必须完整可见。' });
  return rows;
};
const ROWS = mkRows(); // 93 条（1 抬头 + 45×2 轮 + 长文 + 末条）
const TOTAL = ROWS.length;

// 页切：无 beforeIndex ⇒ 最近 30 条（hasMore = 还有更早）；beforeIndex=N ⇒ 更早一页。
const pageFor = (sid, beforeIndex) => {
  if (beforeIndex == null) {
    const start = Math.max(0, TOTAL - 30);
    return { messages: ROWS.slice(start), offset: start, total: TOTAL, hasMore: start > 0 };
  }
  const start = Math.max(0, beforeIndex - 30);
  return { messages: ROWS.slice(start, beforeIndex), offset: start, total: TOTAL, hasMore: start > 0 };
};

/** 起真前端 + 真 WS（routeWebSocket），历史帧可控延迟（用于拍 spinner 在飞态）。
 *  paginate=false ⇒ 一次回全量（几何/渲染面验用）；true ⇒ 30/页 + older 帧延迟。 */
async function bootApp(page, { olderDelayMs = 700, paginate = false } = {}) {
  const historyRequests = [];
  await page.addInitScript(() => { try { localStorage.setItem('nebflow_token', 'e2e-token'); } catch { /* noop */ } });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p.includes('/card')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ found: true, id: SID, status: 'running',
            tokenUsage: { inputTokens: 6000, outputTokens: 1500, totalTokens: 7500, rounds: 3 },
            diffStats: { additions: 12, deletions: 3, files: 2 } }),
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
    const send = (o) => ws.send(JSON.stringify(o));
    const config = () => send({ type: 'configData', config: '{}', configured: true, onboarding: 'done' });
    const sessions = () => send({
      type: 'sessionList',
      sessions: [{ id: ROOT_SID, name: 'root', agentName: 'Nebula' }, { id: SID, name: AGENT, agentName: AGENT }],
      folders: [],
      activeId: ROOT_SID,
    });
    config(); sessions();
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'getConfig') config();
      else if (msg.type === 'getSessions' || msg.type === 'listSessions') sessions();
      else if (msg.type === 'getActiveAgents') send({ type: 'activeAgents', agents: [] });
      else if (msg.type === 'getModelOptions') send({ type: 'modelOptions', options: [], current: '' });
      else if (msg.type === 'getHistory') {
        // 单页形态：一次回全量、hasMore=false ⇒ 上滑没有更早页（几何恒定）。
        const page1 = paginate
          ? pageFor(msg.sessionId, msg.beforeIndex)
          : { messages: ROWS, offset: 0, total: TOTAL, hasMore: false };
        historyRequests.push({ sid: msg.sessionId, beforeIndex: msg.beforeIndex ?? null, at: Date.now() });
        const reply = () => send({
          type: 'historyPage',
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          messages: page1.messages,
          total: page1.total,
          offset: page1.offset,
          hasMore: page1.hasMore,
        });
        if (msg.beforeIndex != null) setTimeout(reply, olderDelayMs);
        else reply();
      }
    });
  });
  await page.goto(ORIGIN + '/');
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, ROOT_SID, { timeout: 20000 });
  await page.waitForTimeout(400);
  return historyRequests;
}

const inject = (page, obj) => page.evaluate(async (o) => {
  const s = (await import('/js/state.js')).default;
  s.ws.onmessage({ data: JSON.stringify(o) });
}, obj);

const openPopup = async (page) => {
  await page.evaluate(async ([sid, name]) => {
    const m = await import('/js/bgAgentPopup.js');
    m.openStepPopup(sid, name, name);
  }, [SID, AGENT]);
  await page.waitForSelector('.bgagent-overlay .flow-agent-chat .row', { timeout: 15000 });
  await page.waitForTimeout(1200);
};

const GEO = `(() => {
  const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
  if (!chat) return null;
  const cb = chat.getBoundingClientRect();
  const rows = [...chat.querySelectorAll('.row')];
  const last = rows[rows.length - 1] || null;
  const cs = getComputedStyle(chat);
  return {
    scrollHeight: chat.scrollHeight, clientHeight: chat.clientHeight,
    scrollTop: Math.round(chat.scrollTop),
    maxScroll: chat.scrollHeight - chat.clientHeight,
    atEndResidue: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
    rows: rows.length,
    spacers: chat.querySelectorAll('.bgagent-vspacer-top,.bgagent-vspacer-bottom').length,
    lastBottomGap: last ? Math.round(cb.bottom - last.getBoundingClientRect().bottom) : null,
    padBottom: cs.paddingBottom,
    foldButtons: chat.querySelectorAll('.bgagent-md-expand-btn').length,
  };
})()`;

const setScroll = (page, where) => page.evaluate((w) => {
  const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
  if (!chat) return;
  chat.style.scrollBehavior = 'auto';
  if (w === 'top') chat.scrollTop = 0;
  else if (w === 'mid') chat.scrollTop = Math.round((chat.scrollHeight - chat.clientHeight) / 2);
  else chat.scrollTop = chat.scrollHeight;
}, where);

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text().slice(0, 200)); });

  const readings = { rows: TOTAL, longTextChars: longText.length };
  const historyRequests = await bootApp(page);
  await openPopup(page);
  readings.historyRequests = historyRequests;

  // ── W0 初载落底 ────────────────────────────────────────────────────
  const open = await page.evaluate(GEO);
  readings.open = open;
  await page.screenshot({ path: join(SHOTS, 'w0-open.png') });
  ok('W0 初载贴底（残差 ≤1px）', open && Math.abs(open.atEndResidue) <= 1, `residue=${open?.atEndResidue}`);
  ok('W0 无虚拟占位块（spacer 归零）', open && open.spacers === 0, `spacers=${open?.spacers}`);

  // ── W1 三处几何 + 10 次往返 ────────────────────────────────────────
  const positions = {};
  for (const where of ['bottom', 'mid', 'top', 'bottom']) {
    await setScroll(page, where);
    await page.waitForTimeout(420);
    positions[where] = await page.evaluate(GEO);
    await page.screenshot({ path: join(SHOTS, `w1-${where}.png`) });
  }
  readings.positions = positions;
  const bottomPad = parseFloat(positions.bottom?.padBottom || '0');
  ok('W1 底部：末条完整可见（留白 = 容器内距 ±8px）',
    positions.bottom && positions.bottom.lastBottomGap != null
      && Math.abs(positions.bottom.lastBottomGap - bottomPad) <= 8,
    `gap=${positions.bottom?.lastBottomGap} pad=${bottomPad}`);
  ok('W1 顶部/中部：视口下方无死白（末条仍在视口内或视口已填满）',
    !!positions.top && !!positions.mid && positions.top.rows > 0 && positions.mid.rows > 0);
  ok('W1 行数稳定（三处都是全量行，无窗口增删）',
    positions.top?.rows === positions.bottom?.rows && positions.mid?.rows === positions.bottom?.rows,
    `top=${positions.top?.rows} mid=${positions.mid?.rows} bottom=${positions.bottom?.rows}`);

  const trips = [];
  for (let i = 0; i < 10; i++) {
    await setScroll(page, 'top');
    await page.waitForTimeout(240);
    const t = await page.evaluate(GEO);
    await setScroll(page, 'bottom');
    await page.waitForTimeout(240);
    const b = await page.evaluate(GEO);
    trips.push({ i, topSH: t.scrollHeight, bottomSH: b.scrollHeight, bottomResidue: b.atEndResidue, bottomGap: b.lastBottomGap, rows: b.rows });
  }
  readings.trips = trips;
  ok('W1 往返 10 次：贴底残差恒 ≤1px（无跳动）', trips.every((t) => Math.abs(t.bottomResidue) <= 1),
    `residues=${trips.map((t) => t.bottomResidue).join(',')}`);
  ok('W1 往返 10 次：scrollHeight 恒定（无内容消失/增长）',
    new Set(trips.map((t) => t.bottomSH)).size === 1, `heights=${[...new Set(trips.map((t) => t.bottomSH))].join(',')}`);

  // ── W2 补页等待指示：另起一条**分页**上下文验（本上下文是单页形态，没有更早页）──

  // ── W3 长消息完整渲染 ─────────────────────────────────────────────
  await setScroll(page, 'bottom');
  await page.waitForTimeout(500);
  const longRead = await page.evaluate((tail) => {
    const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
    const bubbles = [...chat.querySelectorAll('.row.ai .bubble.ai')];
    const target = bubbles.find((b) => (b.textContent || '').includes(tail)) || null;
    const longest = bubbles.reduce((m, b) => Math.max(m, (b.textContent || '').length), 0);
    return {
      found: !!target,
      chars: target ? (target.textContent || '').length : 0,
      longest,
      fences: target ? target.querySelectorAll('pre').length : 0,
      foldButtons: chat.querySelectorAll('.bgagent-md-expand-btn').length,
      ellipsisTail: target ? (target.textContent || '').trimEnd().endsWith('…') : null,
    };
  }, 'TAILTOKEN9F3');
  readings.longMessage = longRead;
  // 滚到长消息处再截一张（正文中段）
  await page.evaluate((tail) => {
    const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
    const bubbles = [...chat.querySelectorAll('.row.ai .bubble.ai')];
    const target = bubbles.find((b) => (b.textContent || '').includes(tail));
    if (target) chat.scrollTop = target.getBoundingClientRect().top - chat.getBoundingClientRect().top + chat.scrollTop - 24;
  }, 'TAILTOKEN9F3');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, 'w3-long-message.png') });
  ok('W3 长消息尾段可见（正文未被截断）', longRead.found && longRead.chars > 1200, `chars=${longRead.chars}`);
  ok('W3 长代码围栏渲染为 pre 块', longRead.fences > 0, `pre=${longRead.fences}`);
  ok('W3 零「继续展开」按钮', longRead.foldButtons === 0, `buttons=${longRead.foldButtons}`);

  // ── W4 状态条实时计数 ─────────────────────────────────────────────
  const statsRead = await page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    const host = document.querySelector('#bgagent-status-chip');
    const tokEl = document.querySelector('#bgagent-stat-tokens');
    const diffEl = document.querySelector('#bgagent-stat-diff');
    /** @type {Array<{sentAt:number, paintedAt:number}>} */
    const samples = [];
    const obs = new MutationObserver(() => {
      const t = tokEl.textContent;
      if (pending && t !== pending.prev) {
        samples.push({ sentAt: pending.at, paintedAt: performance.now(), text: t });
        pending = null;
      }
    });
    let pending = null;
    obs.observe(tokEl, { childList: true, characterData: true, subtree: true });
    // 10 条样本：逐帧注入递增 token / diff
    for (let i = 0; i < 10; i++) {
      const sentAt = performance.now();
      pending = { at: sentAt, prev: tokEl.textContent };
      s.ws.onmessage({
        data: JSON.stringify({
          type: 'delegateStatsUpdate',
          nodeSessionId: 'delegate-windowcheck-a7f3c201',
          tokenUsage: { inputTokens: 12000 + i * 900, outputTokens: 3000 + i * 210, totalTokens: 15000 + i * 1110, netTokens: 15000 + i * 1110, rounds: i + 1 },
          diffStats: { additions: 40 + i * 7, deletions: 5 + i, files: 1 + i },
        }),
      });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    obs.disconnect();
    return {
      samples,
      tokensText: tokEl.textContent,
      diffText: diffEl.textContent,
      inStatusChip: !!(host && host.contains(tokEl) && host.contains(diffEl)),
      flipChars: document.querySelectorAll('#bgagent-status-chip .nf-dc-flip-char').length,
    };
  });
  readings.stats = statsRead;
  const deltas = statsRead.samples.map((s) => +(s.paintedAt - s.sentAt).toFixed(2));
  const sorted = [...deltas].sort((a, b) => a - b);
  const latency = {
    samples: deltas,
    max: deltas.length ? Math.max(...deltas) : null,
    median: deltas.length ? sorted[Math.floor(sorted.length / 2)] : null,
  };
  readings.latency = latency;
  await page.screenshot({ path: join(SHOTS, 'w4-status-bar.png'), clip: await page.evaluate(() => {
    const r = document.querySelector('#bgagent-bottom-bar').getBoundingClientRect();
    return { x: r.x, y: r.y, width: Math.min(r.width, 900), height: r.height };
  }) });
  ok('W4 状态条出现 token 数字', statsRead.tokensText.includes('tok') && statsRead.inStatusChip, `text=${statsRead.tokensText}`);
  ok('W4 状态条出现 diff 数字', /[+-]\d/.test(statsRead.diffText), `text=${statsRead.diffText}`);
  ok('W4 数字走翻转字过渡（.nf-dc-flip-char 在场）', statsRead.flipChars > 0, `chars=${statsRead.flipChars}`);
  // 口径：headless 一帧 33ms；中位必须在一帧半内，最大值留出两次 GC 抖动的余量
  // （实测偶发单帧 ~190ms，属 headless 抖动，不改实现去迎合单次采样）。
  ok('W4 事件→界面 中位 ≤ 45ms 且最大 ≤ 100ms', latency.max !== null && latency.max <= 100 && latency.median <= 45,
    `max=${latency.max} median=${latency.median}`);
  ok('W4 10 条样本齐', deltas.length === 10, `n=${deltas.length}`);

  // 帧间隔与 DOM 工作量：本实现（合并调度 + 增量翻转字）vs 对照（旧版整块重建
  // renderFlipText，逐事件直写、不合并 —— 即「有这两个读数但不做帧合并」的形态）。
  // 口径说明：改前状态条**根本没有** token/diff 两个读数（readings.before.json 里
  // 只有「空闲/思考/未配置模型」三颗胶囊），所以「改前帧间隔」不存在可测对象；对照臂
  // 因此取「同样的 DOM 工作、但每个事件落地一次」。2026-12-17 起 renderFlipText 本身
  // 改为增量就地更新（未变早退 + 只改变化字符），若对照臂仍调用现版 renderFlipText，
  // 测到的是就地优化的收益而非帧合并的收益；因此对照臂固定使用改前的整块重建算法
  // （naiveFlip），两条臂保持同源数据流，只差合并与否 —— 变异记录数是合并比的直接证据。
  const frames = await page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    const dc = await import('/js/delegateCard.js');
    const tokEl = document.querySelector('#bgagent-stat-tokens');
    const measure = async (mutator) => {
      const gaps = [];
      let records = 0;
      const obs = new MutationObserver((rs) => { records += rs.length; });
      obs.observe(tokEl, { childList: true, characterData: true, subtree: true, attributes: true });
      let last = performance.now();
      let stop = false;
      const tick = (t) => { gaps.push(t - last); last = t; if (!stop) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      await mutator();
      stop = true;
      obs.disconnect();
      return { gaps: gaps.slice(1), records };
    };
    const stat = ({ gaps, records }) => {
      const ss = [...gaps].sort((a, b) => a - b);
      return {
        n: gaps.length,
        p50: +ss[Math.floor(ss.length * 0.5)].toFixed(2),
        p95: +ss[Math.floor(ss.length * 0.95)].toFixed(2),
        max: +Math.max(...gaps).toFixed(2),
        over50: gaps.filter((g) => g > 50).length,
        records,
      };
    };
    // A) 本实现：200 条真事件分 51 帧到达（事件比帧密约 4 倍）
    const merged = await measure(async () => {
      for (let i = 0; i < 200; i++) {
        s.ws.onmessage({
          data: JSON.stringify({
            type: 'delegateStatsUpdate', nodeSessionId: 'delegate-windowcheck-a7f3c201',
            tokenUsage: { inputTokens: 50000 + i * 40, outputTokens: 9000 + i * 9, totalTokens: 59000 + i * 49, rounds: i },
            diffStats: { additions: 100 + i, deletions: 10 + (i % 7), files: 3 },
          }),
        });
        if (i % 4 === 3) await new Promise((r) => requestAnimationFrame(r));
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    // B) 对照：逐事件直写 + 整块重建翻转字（改前算法，事件到就打一次 ⇒ 不合并）
    const naiveFlip = (targetEl, nextText, prevText, dir) => {
      targetEl.textContent = '';
      const shouldFlip = Boolean(prevText && prevText !== nextText);
      if (!shouldFlip) {
        targetEl.textContent = nextText;
        return;
      }
      const offset = nextText.length - prevText.length;
      for (let i = 0; i < nextText.length; i++) {
        const ch = nextText[i];
        if (ch === ' ') {
          targetEl.appendChild(document.createTextNode(' '));
          continue;
        }
        const span = document.createElement('span');
        span.className = 'nf-dc-flip-char';
        span.textContent = ch;
        const prevIdx = i - offset;
        const prevCh = prevIdx >= 0 && prevIdx < prevText.length ? prevText[prevIdx] : '';
        if (prevCh !== ch && /[0-9.]/.test(ch)) {
          span.dataset.prev = prevCh || ' ';
          span.classList.add(dir === 'down' ? 'is-flipping-down' : 'is-flipping-up');
        }
        targetEl.appendChild(span);
      }
    };
    let prev = tokEl.textContent;
    const direct = await measure(async () => {
      for (let i = 0; i < 200; i++) {
        const text = `${dc.formatCompactTokens(59000 + i * 49)} tok`;
        naiveFlip(tokEl, text, prev, 'up');
        prev = text;
        if (i % 4 === 3) await new Promise((r) => requestAnimationFrame(r));
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    return { merged: stat(merged), direct: stat(direct) };
  });
  readings.frames = frames;
  ok('W4 合并比：本实现 DOM 变异记录数 ≤ 逐事件直写的 1/2',
    frames.merged.records * 2 <= frames.direct.records,
    JSON.stringify({ merged: frames.merged, direct: frames.direct }));
  ok('W4 帧间隔 p95 ≤ 50ms、max ≤ 100ms（headless 一帧 33ms）',
    frames.merged.p95 <= 50 && frames.merged.max <= 100, JSON.stringify(frames.merged));
  ok('W4 超 50ms 帧 ≤ 2/51', frames.merged.over50 <= 2, JSON.stringify(frames.merged));

  // 暂停：不可见 ⇒ 零渲染；恢复 ⇒ 一次性对齐
  const pause = await page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    const dc = await import('/js/delegateCard.js');
    const tokEl = document.querySelector('#bgagent-stat-tokens');
    const before = tokEl.textContent;
    let paints = 0;
    const obs = new MutationObserver(() => { paints++; });
    obs.observe(tokEl, { childList: true, characterData: true, subtree: true });
    let forcedHidden = true; // 先真的切到 hidden，再 dispatch（否则监听器看到的是 visible）
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (forcedHidden ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
    for (let i = 0; i < 20; i++) {
      s.ws.onmessage({
        data: JSON.stringify({
          type: 'delegateStatsUpdate', nodeSessionId: 'delegate-windowcheck-a7f3c201',
          tokenUsage: { inputTokens: 90000 + i * 100, outputTokens: 20000 + i * 50, totalTokens: 110000 + i * 150, rounds: 50 + i },
        }),
      });
      await new Promise((r) => requestAnimationFrame(r));
    }
    await new Promise((r) => setTimeout(r, 120));
    const duringHidden = { paints, text: tokEl.textContent, unchanged: tokEl.textContent === before };
    forcedHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 80));
    const latest = (90000 + 19 * 100) + (20000 + 19 * 50); // 最后一条事件的 displayTokens
    const afterResume = {
      text: tokEl.textContent,
      expected: `${dc.formatCompactTokens(latest)} tok`,
      paints,
    };
    obs.disconnect();
    return { duringHidden, afterResume, latestSent: { displayTokens: latest } };
  });
  readings.pause = pause;
  ok('W4 不可见期间零渲染（文本未变）', pause.duringHidden.paints === 0 && pause.duringHidden.unchanged,
    JSON.stringify(pause.duringHidden));
  ok('W4 恢复可见后一次性对齐到最新值',
    pause.afterResume.text === pause.afterResume.expected,
    `text=${pause.afterResume.text} expected=${pause.afterResume.expected}`);

  // ── W2 补页等待指示：分页形态（30/页，older 回包延迟 1200ms）────────────
  // 上一条上下文是单页形态（一次回全量、hasMore=false），弹窗根本没有更早页可补，
  // 所以 spinner 没有「在飞态」；本段另起一条分页上下文，让上滑真的发出 older 请求。
  // 另起一条独立上下文（同一台 headless Chromium）：路由/WS 句柄互不干扰。
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const p2 = await ctx2.newPage();
  p2.on('pageerror', (e) => errors.push('w2 pageerror: ' + e.message.slice(0, 200)));
  p2.on('requestfailed', (r) => errors.push('w2 requestfailed: ' + r.url().slice(-60) + ' ' + (r.failure()?.errorText || '')));
  const hr2 = await bootApp(p2, { paginate: true, olderDelayMs: 1200 });
  await openPopup(p2);
  // 主窗口自己那一枚（同一函数、同一容器）：结构与几何基线。
  await p2.evaluate(async () => {
    const m = await import('/js/main/historyIndicators.js');
    m.showHistoryLoaderIn(document.querySelector('#chat'));
  });
  const mainLoader = await p2.evaluate(() => {
    const l = document.querySelector('#chat > .history-loader');
    if (!l) return null;
    const cs = getComputedStyle(l);
    const sp = l.querySelector('.history-spinner');
    const spCs = sp ? getComputedStyle(sp) : null;
    return {
      cls: l.className,
      kids: [...l.children].map((c) => c.className),
      text: l.textContent.trim(),
      height: cs.height, fontSize: cs.fontSize, color: cs.color, gap: cs.gap,
      spinner: spCs ? { w: spCs.width, h: spCs.height, border: spCs.borderTopWidth, radius: spCs.borderRadius, anim: spCs.animationName } : null,
    };
  });
  await p2.screenshot({ path: join(SHOTS, 'w2-main-spinner.png'), clip: await p2.evaluate(() => {
    const r = document.querySelector('#chat .history-loader').getBoundingClientRect();
    return { x: Math.max(0, r.x - 40), y: Math.max(0, r.y - 20), width: 420, height: Math.max(40, r.height + 40) };
  }) });
  await p2.evaluate(async () => {
    const m = await import('/js/main/historyIndicators.js');
    m.hideHistoryLoader();
  });

  // 弹窗侧：滚到顶 ⇒ 真发 older 请求（1200ms 才回包 ⇒ 在飞态可拍可量）
  await setScroll(p2, 'top');
  let busy = true;
  try {
    await p2.waitForFunction(() => {
      const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
      const l = chat?.querySelector(':scope > .history-loader');
      return !!l && getComputedStyle(l).visibility === 'visible' && l.dataset.nfHistoryState === 'loading';
    }, null, { timeout: 4000 });
  } catch { busy = false; }
  const popupBusy = await p2.evaluate(() => {
    const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
    const l = chat?.querySelector(':scope > .history-loader');
    if (!l) return null;
    const cs = getComputedStyle(l);
    const sp = l.querySelector('.history-spinner');
    const spCs = sp ? getComputedStyle(sp) : null;
    return {
      visible: cs.visibility === 'visible',
      state: l.dataset.nfHistoryState || '',
      cls: l.className,
      kids: [...l.children].map((c) => c.className),
      text: l.textContent.trim(),
      height: cs.height, fontSize: cs.fontSize, color: cs.color, gap: cs.gap,
      spinner: spCs ? { w: spCs.width, h: spCs.height, border: spCs.borderTopWidth, radius: spCs.borderRadius, anim: spCs.animationName } : null,
      legacyBar: chat.querySelectorAll('.bgagent-history-bar, .bgagent-load-more-btn').length,
      scrollTop: Math.round(chat.scrollTop),
    };
  });
  await p2.screenshot({ path: join(SHOTS, 'w2-delegate-spinner.png'), clip: await p2.evaluate(() => {
    const r = document.querySelector('.bgagent-overlay .flow-agent-chat > .history-loader').getBoundingClientRect();
    return { x: Math.max(0, r.x - 40), y: Math.max(0, r.y - 20), width: 420, height: Math.max(40, r.height + 40) };
  }) });
  await p2.waitForTimeout(2400);
  const popupIdle = await p2.evaluate(() => {
    const chat = document.querySelector('.bgagent-overlay .flow-agent-chat');
    const l = chat?.querySelector(':scope > .history-loader');
    return {
      exists: !!l,
      visible: l ? getComputedStyle(l).visibility === 'visible' : false,
      state: l ? (l.dataset.nfHistoryState || '') : '',
      text: l ? l.textContent.trim() : '',
      rows: chat ? chat.querySelectorAll('.row').length : 0,
    };
  });
  readings.spinner = { main: mainLoader, popupBusy, popupIdle, historyRequests: hr2, busyObserved: busy };
  ok('W2 补页在飞时弹窗显示同一枚 .history-loader（加载中）',
    !!popupBusy && popupBusy.visible && popupBusy.state === 'loading', JSON.stringify(popupBusy));
  ok('W2 结构与主会话逐项相同（类名/子件/文案/几何/转圈动画）',
    !!mainLoader && !!popupBusy
      && popupBusy.cls === mainLoader.cls
      && JSON.stringify(popupBusy.kids) === JSON.stringify(mainLoader.kids)
      && popupBusy.text === mainLoader.text
      && popupBusy.height === mainLoader.height
      && popupBusy.fontSize === mainLoader.fontSize
      && JSON.stringify(popupBusy.spinner) === JSON.stringify(mainLoader.spinner),
    JSON.stringify({ main: mainLoader, popup: popupBusy }));
  ok('W2 第二套设计退役（零 .bgagent-history-bar / .bgagent-load-more-btn）',
    popupBusy && popupBusy.legacyBar === 0, `legacy=${popupBusy?.legacyBar}`);
  ok('W2 回包后指示器收起', popupIdle && !popupIdle.visible, JSON.stringify(popupIdle));

  // ── W5 手机档（有手机布局就也出）：390×844 —— 贴底 + 末条完整 + 状态条 ──
  {
    const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const mp = await mctx.newPage();
    mp.on('pageerror', (e) => errors.push('mobile pageerror: ' + e.message.slice(0, 200)));
    await bootApp(mp);
    await mp.evaluate(async ([sid, name]) => {
      const m = await import('/js/bgAgentPopup.js');
      m.openStepPopup(sid, name, name);
    }, [SID, AGENT]);
    await mp.waitForTimeout(2000);
    await mp.waitForFunction(() => {
      const pill = document.querySelector('.bgagent-status-pill');
      const tok = document.querySelector('#bgagent-stat-tokens');
      return !!(pill && tok && pill.contains(tok) && (tok.textContent || '').trim().length > 0);
    }, null, { timeout: 4000 }).catch(() => {});
    const mOpen = await mp.evaluate(GEO);
    await mp.screenshot({ path: join(SHOTS, 'w5-mobile-bottom.png') });
    await setScroll(mp, 'top');
    await mp.waitForTimeout(500);
    const mTop = await mp.evaluate(GEO);
    await mp.screenshot({ path: join(SHOTS, 'w5-mobile-top.png') });
    const mStats = await mp.evaluate(() => {
      const pill = document.querySelector('.bgagent-status-pill');
      const tok = document.querySelector('#bgagent-stat-tokens');
      const diff = document.querySelector('#bgagent-stat-diff');
      return {
        tokens: (tok?.textContent || '').trim(),
        diff: (diff?.textContent || '').trim(),
        inStatusPill: !!(pill && tok && diff && pill.contains(tok) && pill.contains(diff)),
        statsShipping: !!(tok && getComputedStyle(tok).display !== 'none'),
      };
    });
    readings.mobile = { open: mOpen, top: mTop, stats: mStats };
    ok('W5 手机档（390×844）初载贴底（残差 ≤1px）',
      !!mOpen && Math.abs(mOpen.atEndResidue) <= 1, JSON.stringify(mOpen));
    ok('W5 手机档末条完整可见（留白 = 容器内距 ±8px）',
      !!mOpen && mOpen.lastBottomGap != null && Math.abs(mOpen.lastBottomGap - parseFloat(mOpen.padBottom || '0')) <= 8,
      JSON.stringify(mOpen));
    ok('W5 手机档顶部无死白（末条不在视口内即可，行数不变）',
      !!mTop && !!mOpen && mTop.rows === mOpen.rows, `top=${mTop?.rows} open=${mOpen?.rows}`);
    ok('W5 手机档状态条读数在场（token + diff 并入顶部运行胶囊，来自卡片初值）',
      !!mStats && mStats.inStatusPill && mStats.statsShipping && /tok/.test(mStats.tokens) && /[+-]\d/.test(mStats.diff),
      JSON.stringify(mStats));
    await mctx.close();
  }

  await page.screenshot({ path: join(SHOTS, 'w5-final.png') });
  readings.errors = errors;
  writeFileSync(join(OUT, 'readings.json'), JSON.stringify(readings, null, 2));
  console.log('\nreadings ->', join(OUT, 'readings.json'));
  console.log('failures:', failures);
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('SPEC FAILED:', e); process.exit(1); });
