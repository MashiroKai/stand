// reload-vanish-initial-history.spec.mjs — 整页重载后「刚发出的输入看不见」回归夹具
// （事故诊断定案 #5241 / 修复批 #5250）。
//
// 事故形态：会话「研究思路演变」（0394ddc4-20c4-4541-9277-4646fe71121d）里作者发出
// 「看不到啊」后整页重载；重载后旧缓存快照静默显示（无「载入中」提示），初载
// getHistory 超时后没有重试/失败态、迟到的 historyPage 帧被 requestId 闸静默丢弃
// ⇒ 旧快照永久滞留（无缓存时永久空白），「看不到啊」永远不出现。
//
// 真渲染链：真 web 树 + 真模块图（page.route 静态服务器），WS 用 routeWebSocket 桩，
// getHistory 按 WsSessionChatHandlers 的 negotiate 语义回 full / appendDelta /
// unchanged 并 echo requestId。不连任何真实实例。
//
// 场景（各自独立 browser context）：
//   A  normal-300ms      缓存命中 + 重载后 300ms 回包：对账窗内必须可见「载入中」指示；
//                        到达后「看不到啊」在视口内、贴底、无重复。
//   B  slow-2s           缓存命中 + 2s 回包（默认超时内）：2s 窗内可见载入指示 + 旧快照；
//                        到达后补上并贴底。
//   C  retry-ok-late-old 缓存命中 + 首次重载请求 4.5s 迟到（超过 1.2s 超时）：自动重试补上
//                        「看不到啊」；4.5s 迟到的旧帧（已被重试取代）必须被丢弃、不覆盖；
//                        进行中轮次的 live 帧（sessionBusy/toolStart/textDelta）与新历史同框。
//   D  no-cache-timeout  全新 context（缓存未命中）+ 历史恒延迟 2.8s：超时 → 自动重试耗尽 →
//                        可见「加载失败 · 点击重试」；此后最新一次请求的迟到 full 帧到达
//                        → 放行恢复（不再永久空白）。
//   E  scroll-during-wait 缓存命中、等待期间用户上滚：迟到 appendDelta 到达后「看不到啊」
//                        在 DOM 中但视口不被抢（保持 readingHistory 语义）。
//   F  timeout-late-newest 缓存命中 + 800ms 超时 + 600ms 重试退避 + 首帧 950ms 迟到：
//                        超时后仍是最新一次请求的迟到帧 → 接受并补齐，且不再发重试请求。
//
// 用法：node tests/reload-vanish-initial-history.spec.mjs [--shots <dir>]
// 退出码 0 = 全部断言通过。

import { chromium } from 'playwright';
import { readFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join, extname, normalize, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.WEB_ROOT
  ? normalize(process.env.WEB_ROOT)
  : join(resolve(HERE, '..'), 'src', 'main', 'resources', 'web');
const SHOTS_ARG = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';
const SHOTS = SHOTS_ARG || process.env.SHOTS_DIR || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const SID = '0394ddc4-20c4-4541-9277-4646fe71121d';
const SNAME = '研究思路演变';
const SENT_TEXT = '看不到啊';
const LAST_AI_MARK = '上一轮已经落盘的回答';
const LIVE_TEXT = '好的，我这就看看。';
const NOW = Date.now();
const BASE_TS = NOW - 3 * 3600 * 1000;

function makeH0() {
  const msgs = [];
  for (let i = 0; i < 14; i++) {
    const ts = BASE_TS + i * 90_000;
    if (i % 2 === 0) {
      msgs.push({
        timestamp: ts,
        type: 'user',
        text: `第 ${i / 2 + 1} 轮提问：帮我看一下这个阶段的代码结构和依赖关系，以及为什么会出现这种情况。`,
        attachments: [],
      });
    } else {
      const isLast = i === 13;
      msgs.push({
        terminal: true,
        timestamp: ts,
        thinking: '先梳理一下现有结构，再给出结论。',
        model: 'UTSC/qwen3.8-flash-next',
        durationMs: 12345,
        type: 'ai',
        text: isLast
          ? `${LAST_AI_MARK}：这是上下文里最后一条旧消息的正文。\n\n- 要点一：结构已核对；\n- 要点二：数据在服务端已落盘；\n- 要点三：前端重载后会重新拉取历史。`
          : `第 ${(i + 1) / 2} 轮回答：这一轮的结论写在下面，包含若干要点与说明，用于撑开页面高度以便验证视口滚动位置。\n\n- 说明 A：保持原样；\n- 说明 B：不要改动既有行为；\n- 说明 C：更多细节见上文。`,
      });
    }
  }
  return msgs;
}
const H0 = makeH0();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function ok(name, cond, extra = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
}

const sessionListFrame = (activeId) => ({
  type: 'sessionList',
  activeId,
  folders: [],
  foldersWithRules: [],
  sessions: [
    {
      id: SID,
      name: SNAME,
      createdAt: BASE_TS - 1000,
      updatedAt: NOW - 1000,
      lastMessageAt: NOW - 1000,
      lastPreview: SENT_TEXT,
      hasUnread: false,
      agentName: 'Nebula',
    },
  ],
});

function fingerprintOf(msgs, total, offset) {
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  const lastAt = last && (last.type === 'user' || last.type === 'ai') ? (last.timestamp || 0) : 0;
  return {
    total,
    offset,
    pageLen: msgs.length,
    last: msgs.length ? offset + msgs.length - 1 : -1,
    lastAt,
  };
}

/** 与后端 WsSessionChatHandlers 的 negotiate 语义同形：full / appendDelta / unchanged。 */
function buildHistoryFrame(server, reqMsg) {
  const all = server.messages;
  const limit = reqMsg.limit || 50;
  const msgs = all.length > limit ? all.slice(-limit) : all.slice();
  const total = all.length;
  const offset = total - msgs.length;
  const hasMore = offset > 0;
  const fp = fingerprintOf(msgs, total, offset);
  const base = {
    type: 'historyPage',
    status: 'ok',
    sessionId: reqMsg.sessionId,
    total,
    offset,
    hasMore,
    windowVersion: 3,
    trimVersion: 0,
    pageFingerprint: fp,
  };
  if (reqMsg.requestId) base.requestId = reqMsg.requestId;
  if (reqMsg.beforeIndex != null) base.requestedBeforeIndex = reqMsg.beforeIndex;

  const kfp = reqMsg.knownFingerprint;
  if (kfp) {
    if (
      kfp.total === fp.total &&
      kfp.offset === fp.offset &&
      kfp.pageLen === fp.pageLen &&
      kfp.last === fp.last &&
      kfp.lastAt === fp.lastAt
    ) {
      return { ...base, unchanged: true };
    }
    const knownTotal = typeof kfp.total === 'number' ? kfp.total : -1;
    const delta = total - knownTotal;
    if (
      knownTotal > 0 &&
      delta > 0 &&
      delta < limit &&
      msgs.length > delta &&
      offset + msgs.length === total
    ) {
      const prevTail = msgs[msgs.length - delta - 1];
      const prevTs = prevTail && (prevTail.type === 'user' || prevTail.type === 'ai') ? (prevTail.timestamp || 0) : 0;
      if (prevTs === kfp.lastAt) {
        return {
          ...base,
          appendDelta: true,
          messages: msgs.slice(-delta),
          offset: total - delta,
        };
      }
    }
  }
  return { ...base, messages: msgs };
}

function createServer(messages) {
  return {
    messages: messages.map((m) => ({ ...m })),
    busy: false,
    initialDelayMs: 30,
    delayFor: null, // (req, index) => ms；null = 用 initialDelayMs
    sends: [],
    requests: [],
    replies: [],
    connects: [],
    conn: null,
    logs: [],
    liveFrames: [],
  };
}

async function attachStub(page, server, tag) {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^([/\\])+/, '');
    const file = join(WEB, rel);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      await route.fulfill({ status: 404, body: 'not found' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: MIME[extname(file)] || 'application/octet-stream',
      body: readFileSync(file),
    });
  });

  await page.routeWebSocket(/\/ws/, (ws) => {
    const conn = {
      id: server.connects.length + 1,
      t: Date.now(),
      send(obj) {
        try {
          ws.send(JSON.stringify(obj));
        } catch {
          /* closed */
        }
      },
    };
    server.connects.push({ id: conn.id, t: conn.t });
    server.conn = conn;
    const send = (o) => conn.send(o);

    const pushList = () => send(sessionListFrame(SID));
    const pushConfig = () => send({ type: 'configData', config: '{}' });
    setTimeout(pushList, 60);
    setTimeout(pushConfig, 80);
    setTimeout(pushList, 360);
    setTimeout(pushConfig, 380);

    ws.onMessage((raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      const t = Date.now();

      if (msg.type === 'ping') {
        send({ type: 'pong', t });
        return;
      }
      if (msg.type === 'getSessionBusy') {
        const ids = Array.isArray(msg.sessionIds) ? msg.sessionIds : [];
        ids.forEach((sid) =>
          setTimeout(() => send({ type: 'sessionBusy', sessionId: sid, busy: server.busy }), 15)
        );
        server.sends.push({ t, connId: conn.id, type: 'getSessionBusy', ids });
        return;
      }
      if (msg.type === 'listSessions') {
        pushList();
        return;
      }
      if (msg.type === 'getHistory') {
        const req = {
          t,
          connId: conn.id,
          sessionId: msg.sessionId,
          requestId: msg.requestId || null,
          knownFingerprint: msg.knownFingerprint || null,
          beforeIndex: msg.beforeIndex ?? null,
          limit: msg.limit ?? null,
          maxBytes: msg.maxBytes ?? null,
        };
        server.requests.push(req);
        server.sends.push({ t, connId: conn.id, type: 'getHistory', requestId: req.requestId, known: !!req.knownFingerprint });
        const delay = server.delayFor
          ? server.delayFor(req, server.requests.length - 1)
          : server.initialDelayMs;
        setTimeout(() => {
          if (server.conn !== conn) return; // page reloaded / connection replaced
          const frame = buildHistoryFrame(server, msg);
          server.replies.push({
            t: Date.now(),
            connId: conn.id,
            requestId: req.requestId,
            kind: frame.appendDelta ? 'appendDelta' : frame.unchanged ? 'unchanged' : 'full',
          });
          send(frame);
        }, delay);
        return;
      }
      if (typeof msg.content === 'string' && msg.content.trim()) {
        // 用户消息帧（无 type 键：input.js dispatchUserMessageFrames 的裸帧形态）
        server.sends.push({
          t,
          connId: conn.id,
          type: 'user-frame',
          content: msg.content,
          clientMessageId: msg.clientMessageId || null,
          sessionId: msg.sessionId || null,
        });
        if (msg.content.trim() === SENT_TEXT && !server.messages.some((m) => m.type === 'user' && m.text === SENT_TEXT)) {
          server.messages.push({
            timestamp: Date.now(),
            type: 'user',
            text: SENT_TEXT,
            attachments: [],
          });
          server.busy = true;
          setTimeout(() => send({ type: 'sessionBusy', sessionId: msg.sessionId || SID, busy: true }), 20);
        }
        return;
      }
      server.sends.push({ t, connId: conn.id, type: msg.type || '(typeless)' });
    });
  });

  page.on('pageerror', (e) => {
    server.logs.push(`[${tag}] pageerror: ${e && e.message ? e.message : e}`);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') server.logs.push(`[${tag}] console.error: ${m.text().slice(0, 300)}`);
  });
}

const READ_STATE = async () => {
  const st = (await import('/js/state.js')).default;
  const cv = await import('/js/chatView.js');
  const pv = cv.chatViews.primary;
  const chat = pv.dom.chat;
  const loaderEl = chat.querySelector(':scope > .history-loader');
  const rows = [...chat.querySelectorAll('.row')];
  const userRows = rows.filter((r) => r.classList.contains('user'));
  const sentRows = userRows.filter((r) => (r.textContent || '').includes('看不到啊'));
  const hasSent = sentRows.length > 0;
  const liveRow = !!rows.find((r) => (r.textContent || '').includes('好的，我这就看看'));
  const hasLiveTool = !!rows.find((r) => (r.textContent || '').includes('stage13_cap_layers'));
  const sentRow = sentRows[0];
  let sentRect = null;
  if (sentRow) {
    const cr = chat.getBoundingClientRect();
    const rr = sentRow.getBoundingClientRect();
    sentRect = {
      top: Math.round(rr.top - cr.top),
      bottom: Math.round(rr.bottom - cr.top),
      chatH: Math.round(cr.height),
      inView: rr.bottom > cr.top && rr.top < cr.bottom,
    };
  }
  let loaderInView = false;
  let loaderVisible = false;
  let loaderState = '';
  let loaderText = '';
  let loaderTail = false;
  if (loaderEl) {
    const cs = getComputedStyle(loaderEl);
    loaderVisible = cs.visibility !== 'hidden' && cs.display !== 'none';
    loaderState = loaderEl.dataset.nfHistoryState || '';
    loaderText = (loaderEl.textContent || '').trim();
    const cr = chat.getBoundingClientRect();
    const rr = loaderEl.getBoundingClientRect();
    loaderInView = loaderVisible && rr.height > 0 && rr.bottom > cr.top && rr.top < cr.bottom;
    loaderTail = chat.lastElementChild === loaderEl;
  }
  return {
    active: st.activeSessionId,
    viewSessionId: pv.sessionId,
    rowCount: rows.length,
    sentCount: sentRows.length,
    hasSent,
    liveRow,
    hasLiveTool,
    sentRect,
    scrollTop: Math.round(chat.scrollTop),
    scrollHeight: Math.round(chat.scrollHeight),
    clientHeight: Math.round(chat.clientHeight),
    atBottom: chat.scrollTop + chat.clientHeight >= chat.scrollHeight - 4,
    busy: Array.from(st.busySessionIds || []),
    pagination: {
      pendingInitialLoad: !!pv.pagination.pendingInitialLoad,
      pendingReconcile: !!pv.pagination.pendingReconcile,
      loading: !!pv.pagination.loading,
      activeRequestId: pv.pagination.activeRequestId || null,
      retryCount: pv.pagination.retryCount || 0,
      hasMore: !!pv.pagination.hasMore,
      offset: pv.pagination.offset,
      total: pv.pagination.total,
      mountedKeys: pv.pagination.mountedKeys ? pv.pagination.mountedKeys.size : -1,
    },
    loader: loaderEl
      ? { visibility: getComputedStyle(loaderEl).visibility, text: loaderText, state: loaderState, inView: loaderInView, tail: loaderTail }
      : null,
    loaderVisible,
    loaderInView,
    loaderTail,
    loaderState,
    loaderHidden: !loaderEl || !loaderVisible,
    sendBtn: pv.dom.sendBtn ? pv.dom.sendBtn.style.display : '',
    stopBtn: pv.dom.stopBtn ? pv.dom.stopBtn.style.display : '',
    chatHasAnyText: (chat.textContent || '').trim().length > 0,
    userPausedFollow: !!pv.stream.userPausedFollow,
    scrollSnapped: !!pv.stream.scrollSnapped,
    hasFailureFace: !!chat.querySelector('.history-end[role="button"]'),
  };
};

async function readState(page) {
  return page.evaluate(READ_STATE);
}

async function waitUntil(fn, timeoutMs = 15000, every = 40) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    last = await fn();
    if (last) return last;
    await sleep(every);
  }
  return last;
}

async function screenshot(page, scenario, idx, label) {
  if (!SHOTS) return '';
  const p = join(SHOTS, `${scenario}-${String(idx).padStart(2, '0')}-${label}.png`);
  await page.screenshot({ path: p });
  return p.replace(/\\/g, '/');
}

async function bootAndWait(page, { expectRows }) {
  await page.goto('http://nf-e2e.local/', { waitUntil: 'domcontentloaded' });
  return waitUntil(async () => {
    const s = await readState(page).catch(() => null);
    if (s && s.active === SID && s.viewSessionId === SID && s.rowCount >= expectRows) return s;
    return null;
  }, 20000);
}

async function sendAndWaitBusy(page, server) {
  await page.fill('#input', SENT_TEXT);
  await page.click('#send-btn');
  await waitUntil(async () => (await readState(page).catch(() => null))?.hasSent, 8000);
  await waitUntil(async () => (await readState(page).catch(() => null))?.busy?.includes(SID), 3000);
  return server.messages.length;
}

// ── A / B：缓存命中；重载后 delayMs 回包（未超时）──────────────────────────────
async function scenarioCachedWithinTimeout(browser, { name, delayMs, timeoutEnv }) {
  const server = createServer(H0);
  server.delayFor = (req) => (req.knownFingerprint ? delayMs : server.initialDelayMs);
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  if (timeoutEnv) {
    await context.addInitScript((ms) => {
      window.__NF_HISTORY_TIMEOUT_MS = ms;
      window.__NF_HISTORY_RETRY_DELAY_MS = 200;
    }, timeoutEnv);
  }
  let page;
  try {
    page = await context.newPage();
    await attachStub(page, server, name);
    const boot = await bootAndWait(page, { expectRows: H0.length });
    const baselineRows = boot ? boot.rowCount : H0.length;
    await screenshot(page, name, 1, 'boot');
    await sendAndWaitBusy(page, server);
    await screenshot(page, name, 2, 'sent-busy');

    const reqBefore = server.requests.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    const postReq = await waitUntil(
      async () => server.requests.slice(reqBefore).find((q) => q.knownFingerprint) || null,
      15000
    );
    ok(`${name}: 重载后发出带 knownFingerprint 的对账 getHistory`, !!postReq);
    // 回包前采样：应看到旧缓存快照 + 可见的「载入中」指示（在视口内）
    await sleep(Math.min(120, Math.floor(delayMs / 3)));
    const early = await readState(page);
    await screenshot(page, name, 3, 'reconcile-pending');
    ok(`${name}: 对账等待期显示旧缓存快照（不含「看不到啊」）`,
      early.hasSent === false && early.rowCount === baselineRows, JSON.stringify({ rowCount: early.rowCount, baselineRows }));
    ok(`${name}: 对账等待期有可见的「载入中」指示且在视口内`,
      early.loaderVisible === true && early.loaderInView === true && early.loaderState === 'loading',
      JSON.stringify({ loaderVisible: early.loaderVisible, loaderInView: early.loaderInView, state: early.loaderState, text: early.loader && early.loader.text }));
    ok(`${name}: 对账等待期不显示失败态`, early.hasFailureFace === false);

    const arrived = await waitUntil(async () => {
      const s = await readState(page).catch(() => null);
      return s && s.hasSent ? s : null;
    }, 12000);
    await sleep(300);
    const after = await readState(page);
    await screenshot(page, name, 4, 'after-history-arrived');
    ok(`${name}: 历史帧到达后「看不到啊」出现且仅一次`,
      !!arrived && after.hasSent === true && after.sentCount === 1, JSON.stringify({ hasSent: after.hasSent, sentCount: after.sentCount }));
    ok(`${name}: 到达后视口贴底且「看不到啊」在视口内`,
      after.atBottom === true && after.sentRect && after.sentRect.inView === true,
      JSON.stringify({ atBottom: after.atBottom, sentRect: after.sentRect }));
    ok(`${name}: 到达后载入指示收起、无失败态`,
      after.loaderHidden === true && after.hasFailureFace === false, JSON.stringify({ state: after.loaderState }));
  } finally {
    await context.close();
  }
}

// ── C：缓存命中 + 首帧迟到超 时 → 自动重试补上；迟到的旧帧（被取代）丢弃；live 续接 ──
async function scenarioRetryOkLateOld(browser) {
  const name = 'C-retry-ok-late-old';
  const server = createServer(H0);
  const TIMEOUT_MS = 1200;
  server.delayFor = (req) => {
    // 重载后的第一条带 knownFingerprint 的对账请求：4.5s 才回（远超 1.2s 超时）；
    // 其余重试请求 150ms 内回。
    if (req.knownFingerprint && server.requests.filter((r) => r.knownFingerprint).length === 1) return 4500;
    return 150;
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.addInitScript((ms) => {
    window.__NF_HISTORY_TIMEOUT_MS = ms;
    window.__NF_HISTORY_RETRY_DELAY_MS = 200;
  }, TIMEOUT_MS);
  let page;
  try {
    page = await context.newPage();
    await attachStub(page, server, name);
    const boot = await bootAndWait(page, { expectRows: H0.length });
    const baselineRows = boot ? boot.rowCount : H0.length;
    await sendAndWaitBusy(page, server);

    const reqBefore = server.requests.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    const postReq = await waitUntil(
      async () => server.requests.slice(reqBefore).find((q) => q.knownFingerprint) || null,
      15000
    );
    ok(`${name}: 重载后发出带 knownFingerprint 的对账 getHistory`, !!postReq);

    // 进行中轮次的 live 帧（新连接上）：sessionBusy + toolStart + textDelta
    await waitUntil(async () => server.connects.length >= 2 && server.conn, 8000);
    const liveToolLabel = 'Read(stage13_cap_layers.html, limit=5)';
    const sendLive = (o) => {
      server.liveFrames.push({ t: Date.now(), ...o });
      server.conn?.send(o);
    };
    sendLive({ type: 'sessionBusy', sessionId: SID, busy: true });
    setTimeout(() => sendLive({ type: 'toolStart', sessionId: SID, label: liveToolLabel }), 120);
    setTimeout(() => sendLive({ type: 'textDelta', sessionId: SID, delta: LIVE_TEXT }), 180);

    // 超时前采样（~500ms 后）：旧快照 + 可见载入指示（视口内，或已被 live 行顶开仍是可见的）
    await sleep(500);
    const pre = await readState(page);
    await screenshot(page, name, 1, 'before-timeout-live');
    ok(`${name}: 超时前仍是旧快照（不含「看不到啊」）`, pre.hasSent === false && pre.rowCount >= baselineRows);
    ok(`${name}: 超时前显示可见「载入中」指示`, pre.loaderVisible === true, JSON.stringify({ visible: pre.loaderVisible, state: pre.loaderState, text: pre.loader && pre.loader.text }));
    ok(`${name}: 进行中轮次的 live 帧在重载后接上（busy + toolStart 行）`,
      pre.busy.includes(SID) && pre.hasLiveTool === true,
      JSON.stringify({ busy: pre.busy, hasLiveTool: pre.hasLiveTool }));

    // 等重试把「看不到啊」补上（首帧 4.5s 才到；重试 150ms 回包）
    const recovered = await waitUntil(async () => {
      const s = await readState(page).catch(() => null);
      return s && s.hasSent ? s : null;
    }, 6000);
    await sleep(250);
    const mid = await readState(page);
    await screenshot(page, name, 2, 'retry-recovered');
    const postRequests = server.requests.slice(reqBefore);
    ok(`${name}: 自动重试发出（重载后 getHistory ≥ 2 次）`,
      postRequests.length >= 2, JSON.stringify(postRequests.map((r) => ({ id: r.requestId, known: !!r.knownFingerprint, t: r.t - (postReq ? postReq.t : 0) }))));
    ok(`${name}: 重试到达后「看不到啊」出现且仅一次`,
      !!recovered && mid.hasSent === true && mid.sentCount === 1, JSON.stringify({ hasSent: mid.hasSent, sentCount: mid.sentCount }));
    ok(`${name}: 重试到达后视口贴底且「看不到啊」在视口内`,
      mid.atBottom === true && mid.sentRect && mid.sentRect.inView === true,
      JSON.stringify({ atBottom: mid.atBottom, sentRect: mid.sentRect }));
    ok(`${name}: 重试到达后载入指示收起、无失败态`,
      mid.loaderHidden === true && mid.hasFailureFace === false);
    ok(`${name}: 实时工具行与新历史同框（进行中轮次续接）`,
      (await readState(page)).rowCount >= baselineRows + 2);

    // 等首帧（4.5s 迟到）真正发出：它已被重试请求取代 ⇒ 必须被丢弃、不覆盖
    const lateAt = postReq ? postReq.t + 4500 : Date.now() + 4500;
    await sleep(Math.max(0, lateAt - Date.now() + 900));
    const final = await readState(page);
    await screenshot(page, name, 3, 'after-late-old-frame');
    const lateReply = server.replies.find((r) => postReq && r.connId === postReq.connId && r.requestId === postReq.requestId);
    ok(`${name}: 迟到的旧帧确有发出（appendDelta）`, !!lateReply && lateReply.kind === 'appendDelta',
      JSON.stringify(lateReply || null));
    ok(`${name}: 被取代的迟到旧帧被丢弃（「看不到啊」仍在且仅一次、贴底不变）`,
      final.hasSent === true && final.sentCount === 1 && final.atBottom === true,
      JSON.stringify({ hasSent: final.hasSent, sentCount: final.sentCount, atBottom: final.atBottom, rows: final.rowCount }));
  } finally {
    await context.close();
  }
}

// ── D：无缓存 + 历史恒延迟超时 → 重试耗尽失败态 → 最新请求的迟到帧放行恢复 ───────
async function scenarioNoCacheTimeoutLateRecovery(browser) {
  const name = 'D-no-cache-timeout-late-recovery';
  const pre = [...H0, { timestamp: NOW + 5000, type: 'user', text: SENT_TEXT, attachments: [] }];
  const server = createServer(pre);
  server.busy = true;
  const TIMEOUT_MS = 1200;
  const ALL_DELAY = 2800;
  server.delayFor = () => ALL_DELAY;
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.addInitScript((ms) => {
    window.__NF_HISTORY_TIMEOUT_MS = ms;
    window.__NF_HISTORY_RETRY_DELAY_MS = 200;
  }, TIMEOUT_MS);
  let page;
  try {
    page = await context.newPage();
    await attachStub(page, server, name);
    await page.goto('http://nf-e2e.local/', { waitUntil: 'domcontentloaded' });
    const req1 = await waitUntil(async () => server.requests[0] || null, 15000);
    ok(`${name}: 冷载发出不带 knownFingerprint 的初载 getHistory`, !!req1 && !req1.knownFingerprint);

    await sleep(300);
    const pending = await readState(page);
    await screenshot(page, name, 1, 'blank-with-loader');
    ok(`${name}: 历史未到：空白 + 可见「载入中」指示`,
      pending.rowCount === 0 && pending.loaderVisible === true && pending.loaderInView === true,
      JSON.stringify({ rows: pending.rowCount, loader: pending.loader }));

    // 重试耗尽 → 可见失败态（TIMEOUT 1.2s：1.2 + 0.2 + 1.8 + 0.4 + 2.4 ≈ 6.0s）
    const failed = await waitUntil(async () => {
      const s = await readState(page).catch(() => null);
      return s && s.loaderState === 'failed' ? s : null;
    }, 9000, 100);
    await screenshot(page, name, 2, 'failed-state');
    ok(`${name}: 超时重试耗尽后显示可见失败态（加载失败·点击重试）`,
      !!failed && failed.loaderVisible === true && failed.hasFailureFace === true,
      JSON.stringify({ state: failed && failed.loaderState, visible: failed && failed.loaderVisible, face: failed && failed.hasFailureFace, text: failed && failed.loader && failed.loader.text }));
    ok(`${name}: 自动重试发满 3 次（首次 + 2 次重试）`,
      server.requests.length === 3, JSON.stringify(server.requests.map((r) => ({ id: r.requestId, t: r.t - req1.t }))));
    const failedState = await readState(page);
    ok(`${name}: 失败态时 pending 标志释放（不楔死滚动门）`,
      failedState.pagination.pendingInitialLoad === false && failedState.pagination.pendingReconcile === false && failedState.pagination.activeRequestId === null,
      JSON.stringify(failedState.pagination));

    // 最新一次请求（第 3 次）的迟到 full 帧（req3.t + 2.8s ≈ 6.4s）到达 → 放行恢复
    const recovered = await waitUntil(async () => {
      const s = await readState(page).catch(() => null);
      return s && s.hasSent && s.rowCount > 0 ? s : null;
    }, 9000, 100);
    await sleep(400);
    const final = await readState(page);
    await screenshot(page, name, 3, 'late-frame-recovered');
    ok(`${name}: 最新一次请求的迟到 full 帧被放行并恢复渲染（不再永久空白）`,
      !!recovered && final.hasSent === true && final.rowCount >= pre.length,
      JSON.stringify({ hasSent: final.hasSent, rows: final.rowCount, expected: pre.length }));
    ok(`${name}: 恢复后视口贴底、失败态消失、无多余请求`,
      final.atBottom === true && final.hasFailureFace === false && server.requests.length === 3,
      JSON.stringify({ atBottom: final.atBottom, failure: final.hasFailureFace, reqs: server.requests.length }));
  } finally {
    await context.close();
  }
}

// ── E：等待期间用户上滚 → 迟到 appendDelta 到达不抢视口（readingHistory 保留）────
async function scenarioScrollDuringWait(browser) {
  const name = 'E-scroll-during-wait';
  const server = createServer(H0);
  server.delayFor = (req) => (req.knownFingerprint ? 1500 : server.initialDelayMs);
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  let page;
  try {
    page = await context.newPage();
    await attachStub(page, server, name);
    await bootAndWait(page, { expectRows: H0.length });
    await sendAndWaitBusy(page, server);
    const reqBefore = server.requests.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    const postReq = await waitUntil(
      async () => server.requests.slice(reqBefore).find((q) => q.knownFingerprint) || null,
      15000
    );
    ok(`${name}: 重载后发出带 knownFingerprint 的对账 getHistory`, !!postReq);
    await sleep(200);
    const beforeScroll = await readState(page);
    await page.mouse.move(640, 400);
    for (let i = 0; i < 8; i++) {
      await page.mouse.wheel(0, -900);
      await sleep(50);
    }
    await sleep(150);
    const scrolled = await readState(page);
    ok(`${name}: 等待期上滚后离开底部且退出跟随`,
      beforeScroll.atBottom === true && scrolled.atBottom === false && scrolled.userPausedFollow === true,
      JSON.stringify({ before: beforeScroll.atBottom, scrolled: scrolled.atBottom, paused: scrolled.userPausedFollow }));
    await screenshot(page, name, 1, 'scrolled-up-while-waiting');

    const got = await waitUntil(async () => {
      const s = await readState(page).catch(() => null);
      return s && s.hasSent ? s : null;
    }, 6000);
    await sleep(500);
    const after = await readState(page);
    await screenshot(page, name, 2, 'delta-appended-not-in-view');
    ok(`${name}: 迟到 appendDelta 到达后「看不到啊」在 DOM 中（未丢失）`, !!got && after.hasSent === true && after.sentCount === 1);
    ok(`${name}: 视口未被拉到底（用户回看中段），新行落在视口之外`,
      after.atBottom === false && after.sentRect && after.sentRect.inView === false,
      JSON.stringify({ atBottom: after.atBottom, sentRect: after.sentRect }));
  } finally {
    await context.close();
  }
}

// ── F：超时后仍是最新一次请求的迟到帧 → 放行补齐，且不再发重试 ────────────────
async function scenarioTimeoutLateNewest(browser) {
  const name = 'F-timeout-late-newest';
  const server = createServer(H0);
  const TIMEOUT_MS = 800;
  server.delayFor = (req) => (req.knownFingerprint ? 950 : server.initialDelayMs);
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.addInitScript((ms) => {
    window.__NF_HISTORY_TIMEOUT_MS = ms;
    window.__NF_HISTORY_RETRY_DELAY_MS = 600;
  }, TIMEOUT_MS);
  let page;
  try {
    page = await context.newPage();
    await attachStub(page, server, name);
    const boot = await bootAndWait(page, { expectRows: H0.length });
    const baselineRows = boot ? boot.rowCount : H0.length;
    await sendAndWaitBusy(page, server);
    const reqBefore = server.requests.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    const postReq = await waitUntil(
      async () => server.requests.slice(reqBefore).find((q) => q.knownFingerprint) || null,
      15000
    );
    ok(`${name}: 重载后发出带 knownFingerprint 的对账 getHistory`, !!postReq);

    const recovered = await waitUntil(async () => {
      const s = await readState(page).catch(() => null);
      return s && s.hasSent ? s : null;
    }, 3000, 30);
    const gotAt = Date.now();
    await sleep(200);
    const mid = await readState(page);
    await screenshot(page, name, 1, 'late-newest-recovered');
    ok(`${name}: 超时后当前最新请求的迟到帧被接受并补齐「看不到啊」`,
      !!recovered && mid.hasSent === true && mid.sentCount === 1 && mid.rowCount >= baselineRows + 1,
      JSON.stringify({ hasSent: mid.hasSent, rows: mid.rowCount, baselineRows, msAfterReq: postReq ? gotAt - postReq.t : null }));
    ok(`${name}: 到达后视口贴底且「看不到啊」在视口内、载入指示收起`,
      mid.atBottom === true && mid.sentRect && mid.sentRect.inView === true && mid.loaderHidden === true,
      JSON.stringify({ atBottom: mid.atBottom, sentRect: mid.sentRect, loaderHidden: mid.loaderHidden }));

    // 迟到帧已取消重试定时器：等到重试退避窗过后也不应有第二次请求
    await sleep(900);
    const after = await readState(page);
    const postRequests = server.requests.slice(reqBefore);
    ok(`${name}: 迟到帧被接受后不再发重试请求（重载后 getHistory 仍为 1 次）`,
      postRequests.length === 1 && after.hasSent === true && after.atBottom === true,
      JSON.stringify({ reqs: postRequests.map((r) => r.requestId), hasSent: after.hasSent, atBottom: after.atBottom }));
  } finally {
    await context.close();
  }
}

async function run() {
  if (!existsSync(join(WEB, 'index.html'))) {
    console.error(`web tree not found at ${WEB}`);
    process.exit(1);
  }
  const browser = await chromium.launch();
  try {
    await scenarioCachedWithinTimeout(browser, { name: 'A-normal-300ms', delayMs: 300 });
    await scenarioCachedWithinTimeout(browser, { name: 'B-slow-2s', delayMs: 2000 });
    await scenarioRetryOkLateOld(browser);
    await scenarioNoCacheTimeoutLateRecovery(browser);
    await scenarioScrollDuringWait(browser);
    await scenarioTimeoutLateNewest(browser);
  } finally {
    await browser.close();
  }
  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => {
  console.error('SPEC ERROR:', e && e.stack ? e.stack : e);
  process.exit(1);
});
