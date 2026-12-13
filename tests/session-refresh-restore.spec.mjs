#!/usr/bin/env node
// session-refresh-restore.spec.mjs — 会话「刷新即消失」修复批 P0 回归钉（2026-12-13）
//
// ── 钉的是什么（作者原始场景）─────────────────────────────────────────────
// 在**临时/Bot 会话**里对话（该会话在主窗口打开时不发 `switchSession`，服务端进程级
// 唯一槽位 `activeId` 不动），**Agent turn 进行中**按 F5 整页刷新：
//   ① 主窗口必须仍在**那个会话**上（而不是落到服务端全局 `activeId` 的会话上）；
//   ② 历史必须完整（刷新后该会话的 history 被重新拉取并渲染）；
//   ③ 「运行中」忙碌指示必须恢复（`sessionBusy{busy:true}` 的应用面 = 输入区 chrome
//      互换：发送键隐藏 / 停止键现身）——即 `main.js` 的 busy 重同步在恢复落点后
//      **确实走到**（作者令 5-1）；
//   ④ 恢复记录（本窗口落点）不得被 sidebar 的「清掉不在列表里的会话键」GC 抹掉
//      （作者令 5-2）；
//   ⑤ 负控：没有恢复记录的新标签页 ⇒ 落回 `msg.activeId`（修前行为）——证明是本
//      记录而非其它巧合在决定落点；
//   ⑥ 回归：popout（`?popout=1&sess=`）仍以 URL 为准，不被恢复记录劫持。
//
// ── 方法（自足，不碰任何在跑实例）──────────────────────────────────────────
// Playwright `page.route` 从磁盘服务**源树**前端文件（生产渲染路径），
// `page.routeWebSocket` 顶掉 `/ws` —— 帧全部由本脚本产出，因此「服务端全局 activeId」
// 与「本窗口落点」可以各自独立设定，正好是缺陷的分辨面。
//
// Run:  node tests/session-refresh-restore.spec.mjs
// 红腿（负控）：把 main.js 的落点改动回退后同命令 —— ① 必红。

import { chromium } from 'playwright';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname, normalize, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB = process.env.NEBFLOW_WEB_DIR
  ? resolve(process.env.NEBFLOW_WEB_DIR)
  : join(__dirname, '..', 'src', 'main', 'resources', 'web');

const MAIN_SID = 'sess-main-0001';
const TEMP_SID = 'temp-refresh-0001';
const HISTORY_MARK = '刷新前那句话';
const NOW = Date.now();

const results = [];
const ok = (name, cond, extra = '') => {
  results.push([name, !!cond]);
  console.log(`${cond ? 'PASS' : 'FAIL'}: ${name}${extra ? `  — ${extra}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const sessionListFrame = (activeId) => ({
  type: 'sessionList',
  activeId,
  folders: [],
  foldersWithRules: [],
  sessions: [
    { id: MAIN_SID, name: '主会话', createdAt: NOW - 9000, updatedAt: NOW - 9000, hasUnread: false, agentName: 'Nebula' },
    { id: TEMP_SID, name: '新对话', createdAt: NOW - 5000, updatedAt: NOW - 1000, hasUnread: false, sessionKind: 'temp' },
  ],
});

const historyFrame = (sessionId, text, requestId) => ({
  type: 'historyPage',
  sessionId,
  requestId,
  messages: [{ type: 'user', text, attachments: [], timestamp: NOW - 4000 }],
  total: 1,
  offset: 0,
  hasMore: false,
  pageFingerprint: { total: 1, offset: 0, last: 0, lastAt: NOW - 4000 },
});

/** 源树静态服务（生产渲染路径）。 */
async function serveTree(page) {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^([/\\])+/, '');
    const file = join(WEB, rel);
    if (!existsSync(file)) {
      await route.fulfill({ status: 404, body: 'not found' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: MIME[extname(file)] || 'application/octet-stream',
      body: readFileSync(file),
    });
  });
}

/** 顶层 WS 桩：服务端帧全部由本脚本产出。 */
async function serveWs(page, seen, readActiveId, readBusy) {
  await page.routeWebSocket(/\/ws/, (ws) => {
    if (seen && Array.isArray(seen.sockets)) seen.sockets.push(ws);
    const push = (obj) => {
      try { ws.send(JSON.stringify(obj)); } catch { /* closed */ }
    };
    const pushList = () => push(sessionListFrame(readActiveId()));
    setTimeout(pushList, 60);
    setTimeout(pushList, 400);
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (seen) seen.frames.push(msg);
      if (msg.type === 'switchSession' && seen) seen.switchSession += 1;
      if (msg.type === 'getHistory') {
        if (seen) seen.getHistory.push(msg.sessionId);
        setTimeout(() => push(historyFrame(msg.sessionId, HISTORY_MARK, msg.requestId)), 20);
      }
      if (msg.type === 'getSessionBusy') {
        const ids = Array.isArray(msg.sessionIds) ? msg.sessionIds : [];
        if (seen) seen.getSessionBusy.push(ids);
        setTimeout(() => {
          ids.forEach((sid) => push({ type: 'sessionBusy', sessionId: sid, busy: readBusy() }));
        }, 20);
      }
    });
  });
}

async function readActiveOf(page) {
  const t0 = Date.now();
  while (Date.now() - t0 < 12000) {
    const sid = await page
      .evaluate(async () => {
        const mod = await import('/js/state.js');
        return mod.default.activeSessionId;
      })
      .catch(() => null);
    if (sid) return sid;
    await sleep(120);
  }
  return null;
}

async function main() {
  if (!existsSync(join(WEB, 'index.html'))) {
    console.error(`FAIL: web tree not found at ${WEB}`);
    process.exit(1);
  }
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();

  const seen = { frames: [], switchSession: 0, getHistory: [], getSessionBusy: [], sockets: [] };
  const server = { activeId: MAIN_SID, busy: true }; // 「服务端进程级唯一槽位」+「turn 进行中」

  await serveTree(page);
  await serveWs(page, seen, () => server.activeId, () => server.busy);

  const readState = () =>
    page.evaluate(async () => {
      const mod = await import('/js/state.js');
      const st = mod.default;
      return { activeSessionId: st.activeSessionId, busy: Array.from(st.busySessionIds || []) };
    });

  const readChrome = () =>
    page.evaluate(async () => {
      const cv = await import('/js/chatView.js');
      const dom = cv.activeView && cv.activeView.dom;
      return {
        viewSessionId: (cv.activeView && cv.activeView.sessionId) || '',
        sendDisplay: dom && dom.sendBtn ? dom.sendBtn.style.display : '',
        stopDisplay: dom && dom.stopBtn ? dom.stopBtn.style.display : '',
        statusOn: Boolean(dom && dom.statusWrap && dom.statusWrap.classList.contains('on')),
        hasStatusWrap: Boolean(dom && dom.statusWrap),
      };
    });

  const readRestoreKeys = () =>
    page.evaluate(async () => {
      const ds = await import('/js/deviceScope.js');
      const durableKey = ds.deviceScopedKey('active_session_restore');
      const parse = (raw) => { try { return JSON.parse(raw || 'null'); } catch { return null; } };
      return {
        durableKey,
        durable: parse(localStorage.getItem(durableKey)),
        tab: parse(sessionStorage.getItem('active_session_restore')),
      };
    });

  const waitActive = async (sid, timeoutMs = 12000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const st = await readState().catch(() => null);
      if (st && st.activeSessionId === sid) return true;
      await sleep(120);
    }
    return false;
  };

  try {
    // ── 1. 冷启动：无恢复记录 ⇒ 落点 = 服务端 activeId（既有无争议行为） ──
    await page.goto('http://nf-e2e.local/', { waitUntil: 'domcontentloaded' });
    const bootedMain = await waitActive(MAIN_SID);
    ok('冷启动落点 = 服务端 activeId（无恢复记录时的既有行为）', bootedMain);

    const recordsAfterBoot = await readRestoreKeys();
    ok(
      '切换即记账：冷启动落点已写入本窗口恢复记录（tab + 设备作用域 durable 双键）',
      recordsAfterBoot.tab && recordsAfterBoot.tab.id === MAIN_SID &&
        recordsAfterBoot.durable && recordsAfterBoot.durable.id === MAIN_SID,
      JSON.stringify(recordsAfterBoot)
    );

    // ── 2. 打开临时会话（作者报障的路径：只改前端 activeSessionId，不发 switchSession） ──
    await page.evaluate(async (sid) => {
      const bm = await import('/js/botMode.js');
      bm.openSessionInMainWindow({ id: sid, sessionKind: 'temp', name: '新对话' });
    }, TEMP_SID);
    const openedTemp = await waitActive(TEMP_SID);
    ok('打开临时会话 ⇒ 主窗口落点切到该临时会话', openedTemp);
    ok(
      '根因 A 前置：临时会话打开**不发** switchSession（服务端槽位不动）',
      seen.switchSession === 0,
      `switchSession=${seen.switchSession}`
    );

    const recTemp = await readRestoreKeys();
    ok(
      '临时会话切换已记账（修复的关键前提）',
      recTemp.tab && recTemp.tab.id === TEMP_SID && recTemp.tab.kind === 'temp',
      JSON.stringify(recTemp.tab)
    );

    // ── 3. 作者原始场景：turn 进行中按 F5 ──
    seen.getHistory.length = 0;
    seen.getSessionBusy.length = 0;
    server.busy = true;
    await page.reload({ waitUntil: 'domcontentloaded' });

    const restored = await waitActive(TEMP_SID);
    const afterReload = await readState();
    ok(
      '① 整页刷新后主窗口仍在那个临时会话（不被服务端全局 activeId 劫持）',
      restored,
      `activeSessionId=${afterReload.activeSessionId}`
    );
    ok(
      '①b 刷新后没有落到服务端槽位会话',
      afterReload.activeSessionId !== MAIN_SID,
      `serverActiveId=${server.activeId}`
    );

    await sleep(800);
    ok(
      '② 刷新后为该会话重新拉取历史（getHistory 命中恢复的会话）',
      seen.getHistory.includes(TEMP_SID),
      `getHistory=${JSON.stringify(seen.getHistory)}`
    );
    // 历史渲染判据 = 恢复会话的聊天容器里确有那一行（取 chat DOM 的 textContent，
    // 不用 body.innerText —— 面板在部分布局下不可见时 innerText 恒空）。
    const historyRender = await page.evaluate(async (mark) => {
      const cv = await import('/js/chatView.js');
      const dom = (cv.activeView && cv.activeView.dom) || {};
      const chat = dom.chat;
      return {
        viewSessionId: (cv.activeView && cv.activeView.sessionId) || '',
        hasMark: Boolean(chat && (chat.textContent || '').includes(mark)),
        rowCount: chat ? chat.querySelectorAll('.row').length : -1,
      };
    }, HISTORY_MARK);
    ok(
      '②b 历史内容在恢复的会话里渲染到位（刷新后历史完整）',
      historyRender.hasMark && historyRender.rowCount > 0 && historyRender.viewSessionId === TEMP_SID,
      JSON.stringify(historyRender)
    );

    ok(
      '③ 刷新后 busy 重同步发起（getSessionBusy 覆盖恢复落点）',
      seen.getSessionBusy.some((ids) => ids.includes(TEMP_SID)),
      `getSessionBusy=${JSON.stringify(seen.getSessionBusy)}`
    );
    await sleep(300);
    const busyState = await readState();
    const chrome = await readChrome();
    // 「运行中」的可见判据 = 输入区 chrome 互换（发送键隐藏 / 停止键现身）；主视图
    // dom 无 statusWrap（状态胶囊只在部分视图存在），故它对主窗口不作判据。
    ok(
      '③b 「运行中」忙碌指示在恢复的会话上生效（停止键现身 / 发送键隐藏）',
      busyState.busy.includes(TEMP_SID) && chrome.stopDisplay === 'flex' && chrome.sendDisplay === 'none',
      `busy=${JSON.stringify(busyState.busy)} stop=${chrome.stopDisplay} send=${chrome.sendDisplay}`
    );

    // ── 4. 恢复记录不得被列表 GC 抹掉（作者令 5-2） ──
    for (let i = 0; i < 3; i += 1) {
      await page.evaluate(async () => {
        const sb = await import('/js/sidebar.js');
        const st = await import('/js/state.js');
        sb.renderSessionSidebar(st.default.sessions, st.default.activeSessionId);
      });
    }
    await sleep(150);
    const recAfterGc = await readRestoreKeys();
    ok(
      '④ 恢复记录独立于会话卷轴键，列表渲染/GC 后仍在',
      recAfterGc.tab && recAfterGc.tab.id === TEMP_SID &&
        recAfterGc.durable && recAfterGc.durable.id === TEMP_SID,
      JSON.stringify({ tab: recAfterGc.tab, durable: recAfterGc.durable })
    );
    ok(
      '④b 恢复记录键与会话卷轴 GC 目标键不同（独立命名空间）',
      recAfterGc.durableKey !== 'sessions' && recAfterGc.durableKey !== 'stand_sessions',
      recAfterGc.durableKey
    );

    // ── 4b. WS 断线重连：仍在恢复的会话（keepCur 语义不得回退） ──
    const sockets = seen.sockets || [];
    sockets.forEach((s) => { try { s.close(); } catch { /* closed */ } });
    await sleep(3500);
    const afterReconnect = await readState();
    ok(
      '④c WS 断线重连后仍停在恢复的会话（keepCur 断线保护未回退）',
      afterReconnect.activeSessionId === TEMP_SID,
      `activeSessionId=${afterReconnect.activeSessionId} sockets=${sockets.length}`
    );

    // ── 4d. 手机端面板：同一落点判定在手机视口下同样成立（面板行为不变） ──
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    });
    const mobile = await mobileCtx.newPage();
    // 手机是**另一个 localStorage/sessionStorage 域**（独立 context），所以把「这台
    // 手机上上次停在哪」用 init script 预置（等价于「这台手机之前就停在该会话」）。
    // 用 init script 而非首屏后 setItem：整页 reload 的 pagehide 会按当前落点回写
    // 记录，必须让预置发生在 pagehide 之后（新文档脚本之前）。
    await mobile.addInitScript(
      ({ key, id }) => {
        try {
          const rec = JSON.stringify({ id, kind: 'temp', at: Date.now() });
          localStorage.setItem(key, rec);
          sessionStorage.setItem('active_session_restore', rec);
        } catch { /* ignore */ }
      },
      { key: recAfterGc.durableKey, id: TEMP_SID }
    );
    await serveTree(mobile);
    await serveWs(mobile, { frames: [], switchSession: 0, getHistory: [], getSessionBusy: [], sockets: [] }, () => server.activeId, () => server.busy);
    await mobile.goto('http://nf-e2e.local/', { waitUntil: 'domcontentloaded' });
    const mobileActive = await readActiveOf(mobile);
    ok(
      '④d 手机视口下同样落回恢复的会话（手机端面板未被改动波及）',
      mobileActive === TEMP_SID,
      `active=${mobileActive}`
    );
    await mobileCtx.close();

    // ── 5. 负控：全新标签页（无本窗口记录 ⇒ 无 pagehide 回写）+ 抹掉 durable ⇒ 落回 msg.activeId ──
    // 注：同一标签页 reload 会触发 pagehide 记账（本模块的保命行为），所以负控必须换页。
    await page.evaluate(async () => {
      const ds = await import('/js/deviceScope.js');
      localStorage.removeItem(ds.deviceScopedKey('active_session_restore'));
    });
    const control = await context.newPage();
    const controlSeen = { frames: [], switchSession: 0, getHistory: [], getSessionBusy: [] };
    await serveTree(control);
    await serveWs(control, controlSeen, () => server.activeId, () => server.busy);
    await control.goto('http://nf-e2e.local/', { waitUntil: 'domcontentloaded' });
    const controlActive = await readActiveOf(control);
    ok(
      '⑤ 负控：无恢复记录的新标签页落回服务端 activeId（证明记录才是决定因素）',
      controlActive === MAIN_SID,
      `active=${controlActive}`
    );
    await control.close();

    // ── 6. popout 回归：URL 优先，不被恢复记录劫持 ──
    await page.evaluate(async (sid) => {
      const bm = await import('/js/botMode.js');
      bm.openSessionInMainWindow({ id: sid, sessionKind: 'temp', name: '新对话' });
    }, TEMP_SID);
    await waitActive(TEMP_SID);
    const popout = await context.newPage();
    await serveTree(popout);
    await serveWs(popout, null, () => server.activeId, () => server.busy);
    await popout.goto(`http://nf-e2e.local/?popout=1&sess=${MAIN_SID}`, { waitUntil: 'domcontentloaded' });
    const popoutActive = await readActiveOf(popout);
    ok('⑥ popout 回归：?popout=1&sess= 仍以 URL 为准', popoutActive === MAIN_SID, `active=${popoutActive}`);
    await popout.close();
  } catch (e) {
    ok(`harness error — ${e && e.message ? e.message : e}`, false);
  } finally {
    await browser.close();
  }

  const failed = results.filter(([, pass]) => !pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log(`FAILED: ${failed.map(([n]) => n).join(' | ')}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('FAIL: harness error —', e && e.stack ? e.stack : e);
  process.exit(1);
});
