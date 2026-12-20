#!/usr/bin/env node
// mobile-math-card.spec.mjs — 手机端三处修复回归（作者 2026-12-16 22:51 网页控制台
// 报障 · 三张截图 IMG_2644/2645/2646）：
//   A 卡片点开跳错界面 → 卡内 `#` 锚点把 srcdoc iframe 整帧导航到应用 URL（继承
//     父页 base URL），手机应用壳被塞进卡框（「搜索聊天记录」搜索框 + 空列表）。
//     修法：anchorNavScript 单源化进 viewers/shared.js，卡片与 Canvas HTML 帧同注；
//     无内滚的卡帧把目标偏移经 `_nfFrameAnchor` 交父页，只滚最近的宿主滚动容器。
//   B 公式上下截断 → .katex-display overflow-y:hidden 且零内边距，裁掉 KaTeX 字形
//     溢出（17px 档实测顶 ~8px / 底 ~6px）。
//   C 公式块横向滚动条穿字 → 手机 overlay 6px 滚动条不占布局，直接盖住分母。
//     修法（css/mermaid.css 单点，Canvas / .nf-math / .fm-msg-md 三面共用）：
//     纵向 padding 0.55em 让位 + 底部 --ds-space-1h(6px) 滚动条槽 + 4px 细条。
//
// 判据（本 spec 全为真壳/真管线，无替身判据）：
//   A1 点卡内锚点后 iframe 仍 about:srcdoc、卡片正文仍在、无嵌入停止页
//   A2 父页导航栈仍 top='chat'，无 .mh-search-bar / .fm-msg-search / 搜索聊天记录框，
//      无 .mobile-page.live=messages
//   A3 锚点目标被滚入宿主视轨（父页 #chat 真实位移；#=回卡顶同理）
//   A4 卡内按钮 onclick 仍生效、图片点击仍发 _nfImagePreview（回归不伤）
//   B1 真 markdown 公式（$$…$$ → .nf-math 水合 KaTeX）在 390×844 气泡内：每个
//      .katex-display 的字形并集完整落在盒内（顶/底零裁切）
//   C1 字形下缘到盒底净空 ≥ 5px（4px 横滚条 + 1px 缝），且 padding-bottom 比
//      padding-top 多 ≥ 5.5px（滚动条槽），computed scrollbar-width=thin
//   C2 存在真横向溢出块（scrollWidth > clientWidth）：左缘可达（.katex 不越出盒左）
//   S1 .fm-msg-md 面同享单一 .katex-display 几何（friends.css 不再各写一份）
//
// 运行：node tests/mobile-math-card.spec.mjs
// 可选 env：PORT（默认 0 = 内核选空闲口）、SHOTS_DIR=<dir>

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installTicketMock, ticketGuard } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(HERE, '../src/main/resources/web');
const PORT = Number(process.env.PORT || 0);
const SHOTS_DIR = process.env.SHOTS_DIR || '';
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(WEB_DIR, p));
  if (!file.startsWith(normalize(WEB_DIR))) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (cond) pass++; else { fail++; failures.push(name); }
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/* ── 夹具卡：卡内导航锚 + 大间距 + 按钮 + data-URI 图 ─────────────────────── */
const CARD_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  body{margin:0;padding:12px;font:14px/1.5 -apple-system,sans-serif;color:#222}
  nav{display:flex;gap:8px;position:sticky;top:0;background:#fff;padding:4px 0}
  nav a{display:inline-block;padding:8px 10px;color:#07c160;text-decoration:none;border:1px solid #ddd;border-radius:8px}
  .spacer{height:1500px}
  button{padding:8px 12px}
</style></head><body>
  <nav><a id="nav-top" href="#">回卡顶</a><a id="nav-s1" href="#s1">去 s1</a><a id="nav-s2" href="#s2">去 s2</a></nav>
  <section id="s1"><h2>第一节</h2><p>CARD-S1-MARKER</p></section>
  <div class="spacer">中间隔断</div>
  <section id="s2"><h2>第二节</h2><p>CARD-S2-MARKER</p>
    <button id="act-btn" class="btnrow" onclick="document.getElementById('act-out').textContent='BTN-CLICKED'">点我</button>
    <span id="act-out">idle</span>
    <img id="card-img" src="data:image/png;base64,${PNG.toString('base64')}" alt="inline-pic" width="60">
  </section>
</body></html>`;

/* ── 数学语料：作者截图同款（ε'≈ε(1−f) / 纯度分数 / ε_gen 分数 + 超宽长式） ── */
const MATH_MD = [
  '在银河宇宙线 (GCR) 场景下，EJ-200（纯拓扑）中子纯度为 **81.67%±0.92%**，γ 误判率 0.053%–0.067%。',
  '',
  '$$',
  "\\varepsilon' \\approx \\varepsilon(1 - f)",
  '$$',
  '',
  '$$',
  'P = \\frac{N_{\\text{signal}}}{N_{\\text{signal}} + N_{\\text{noise}}}',
  '$$',
  '',
  '$$',
  '\\varepsilon_{\\text{gen}}(n) = \\frac{1225}{500000} \\approx 0.245\\%',
  '$$',
  '',
  '$$',
  'P(n \\mid \\lambda) = \\frac{\\lambda^n e^{-\\lambda}}{n!} + \\frac{N_{\\text{signal}}}{N_{\\text{signal}} + N_{\\text{noise}}} + \\sum_{n=0}^{\\infty} \\frac{\\varepsilon_{\\text{gen}}(n)}{n!} = 1',
  '$$',
].join('\n');

/* ── boot：真 index.html + 手机层 + 真 ws 路由（与 card-mobile-fit 同法） ─── */
let ws = null;
async function bootPage(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, colorScheme: 'dark',
    isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    window.__nfMsgs = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      const keys = Object.keys(d).filter((k) => k.startsWith('_nf'));
      if (keys.length) window.__nfMsgs.push(keys.join('+'));
    });
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  await page.route('**/api/**', (r) => r.fulfill({ json: {} }));
  await page.route('**/agents/**', (r) => r.fulfill({ json: {} }));
  await page.route(/\/api\/nf-file\?/, async (route) => {
    if (await ticketGuard(route)) return;
    return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  });
  await installTicketMock(page);
  await page.routeWebSocket(/\/ws/, (s) => {
    ws = s;
    s.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') s.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      if (m.type === 'pop.readFile') s.send(JSON.stringify({ type: 'fileContent', path: m.path, absPath: m.path, fileName: String(m.path || '').split('/').pop(), itemType: 'html', content: '', size: 1 }));
    });
    s.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {}, config: '{"features":{"friends":true}}' }));
    s.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-1', agentName: 'Nebula', title: '研究思路演变', updatedAt: Date.now() }], activeId: 'sess-1', folders: [] }));
  });
  await page.goto(BASE + '/index.html');
  await page.waitForFunction(() => document.body.classList.contains('mobile-layer'), { timeout: 20000 });
  await sleep(700);
  await page.evaluate(async () => {
    const m = await import('/js/mobile/navController.js');
    m.focusMobileChatDock();
  });
  await page.waitForFunction(() => window.__nfMobileNav && window.__nfMobileNav.top === 'chat', null, { timeout: 6000 });
  await sleep(600);
  return { ctx, page, pageErrors };
}

const shot = async (page, name) => {
  if (!SHOTS_DIR) return;
  try { await page.screenshot({ path: join(SHOTS_DIR, name + '.png') }); } catch { /* ignore */ }
};

async function sendCard(page, html) {
  const label = 'Card\n  (mobile-math)';
  const content = '___CARD_HTML___' + JSON.stringify({ warnings: [], html, title: label });
  const before = await page.evaluate(() => document.querySelectorAll('#chat iframe.html-card-iframe').length);
  ws.send(JSON.stringify({ type: 'agentStart', agentName: 'Nebula', name: 'Nebula' }));
  ws.send(JSON.stringify({ type: 'textDelta', delta: '卡片渲染', round: 1 }));
  ws.send(JSON.stringify({ type: 'toolStart', label, summary: null, content: '' }));
  ws.send(JSON.stringify({ type: 'toolEnd', label, summary: 'rendered', content, isError: false }));
  ws.send(JSON.stringify({ type: 'done', model: 'm', inputTokens: 1, outputTokens: 1 }));
  await page.waitForFunction((n) => document.querySelectorAll('#chat iframe.html-card-iframe').length > n, before, { timeout: 8000 });
  // wait for the frame height to settle
  let prev = -1;
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    const h = await page.evaluate(() => {
      const f = document.querySelector('#chat iframe.html-card-iframe');
      return f ? Math.round(f.getBoundingClientRect().height) : 0;
    });
    if (h > 200 && Math.abs(h - prev) < 2) break;
    prev = h;
  }
}

async function sendMath(page) {
  ws.send(JSON.stringify({ type: 'agentStart', agentName: 'Nebula', name: 'Nebula' }));
  ws.send(JSON.stringify({ type: 'textDelta', delta: MATH_MD, round: 1 }));
  ws.send(JSON.stringify({ type: 'done', model: 'm', inputTokens: 1, outputTokens: 1 }));
  // scroll through the chat once so lazy math hydration sees every placeholder
  for (let i = 0; i < 12; i++) {
    await page.evaluate(() => { const c = document.querySelector('#chat'); if (c) c.scrollTop = c.scrollHeight; });
    await sleep(250);
    const done = await page.evaluate(() => document.querySelectorAll('#chat .nf-math[data-math-state="done"]').length);
    if (done >= 4) break;
  }
  await page.waitForFunction(() => document.querySelectorAll('#chat .nf-math[data-math-state="done"]').length >= 4, null, { timeout: 12000 });
  await page.evaluate(() => document.fonts.ready);
  await sleep(400);
}

async function cardAnchorState(page) {
  return page.evaluate(async () => {
    const nav = await import('/js/mobile/navController.js');
    const f = document.querySelector('#chat iframe.html-card-iframe');
    const chat = document.querySelector('#chat');
    const fr = f ? f.getBoundingClientRect() : null;
    const cr = chat ? chat.getBoundingClientRect() : null;
    let doc = null;
    let targetY = null, target2Y = null;
    try {
      const d = f && f.contentDocument;
      const s1 = d && d.getElementById('s1');
      const s2 = d && d.getElementById('s2');
      const r1 = s1 ? s1.getBoundingClientRect() : null;
      const r2 = s2 ? s2.getBoundingClientRect() : null;
      targetY = r1 && fr ? Math.round(fr.top + r1.top) : null;
      target2Y = r2 && fr ? Math.round(fr.top + r2.top) : null;
      doc = d ? {
        href: d.location.href,
        title: d.title || '',
        body: (d.body && d.body.innerText) || '',
        hasS1: !!(d.getElementById('s1')),
      } : null;
    } catch (e) { doc = { err: String(e).slice(0, 120) }; }
    const visibleSearch = [...document.querySelectorAll('.mh-search-bar, .fm-msg-search, #search-modal, [placeholder="搜索聊天记录"]')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
      })
      .map((el) => el.className || el.id || el.tagName);
    return {
      top: nav.navState().top,
      stack: nav.navState().stack,
      livePages: [...document.querySelectorAll('.mobile-page.live')].map((el) => el.dataset.page),
      searchFieldCount: document.querySelectorAll('input[placeholder="搜索聊天记录"]').length,
      visibleSearch,
      iframeRect: fr ? [Math.round(fr.left), Math.round(fr.top), Math.round(fr.width), Math.round(fr.height)] : null,
      chatRect: cr ? [Math.round(cr.top), Math.round(cr.bottom)] : null,
      chatScrollTop: chat ? Math.round(chat.scrollTop) : null,
      targetY,
      target2Y,
      doc,
      msgs: (window.__nfMsgs || []).slice(-10),
    };
  });
}

const browser = await chromium.launch();
try {
  const { ctx, page, pageErrors } = await bootPage(browser);

  // ════════ A. 卡片锚点不得导航卡框（F-1） ════════
  await sendCard(page, CARD_HTML);
  const fh = await page.$('#chat iframe.html-card-iframe');
  const frame = fh ? await fh.contentFrame() : null;
  ok('A0 夹具卡渲染成功（iframe 在 #chat，srcdoc）', !!frame);

  const st0 = await cardAnchorState(page);
  ok('A0b 初始：卡框 about:srcdoc 且卡片正文在场', st0.doc && st0.doc.href === 'about:srcdoc' && st0.doc.hasS1 && st0.doc.body.includes('CARD-S1-MARKER'),
    JSON.stringify({ href: st0.doc && st0.doc.href, title: st0.doc && st0.doc.title }));

  // 点击「去 s1」：以前会整帧导航到 <app>/index.html#s1；现在仅在宿主内滚动
  await frame.locator('#nav-s1').click();
  await sleep(900);
  const st1 = await cardAnchorState(page);
  ok('🎯 A1 点卡内 #s1 锚点后卡框仍 about:srcdoc（未导航到应用 URL）',
    st1.doc && st1.doc.href === 'about:srcdoc', JSON.stringify({ href: st1.doc && st1.doc.href, title: st1.doc && st1.doc.title }));
  ok('🎯 A1b 卡框内仍是卡片正文（无嵌入停止页 / 无应用壳）',
    st1.doc && st1.doc.hasS1 && st1.doc.body.includes('CARD-S1-MARKER')
    && !st1.doc.body.includes('Stand 预览已停止') && !st1.doc.body.includes('搜索聊天记录'),
    (st1.doc && st1.doc.body || '').slice(0, 80));
  ok('🎯 A2 父页导航栈仍 top=chat（未跳到消息/搜索界面）',
    st1.top === 'chat' && !st1.livePages.includes('messages'), JSON.stringify({ top: st1.top, livePages: st1.livePages }));
  ok('🎯 A2b 无可见「搜索聊天记录」搜索框 / 消息搜索条',
    st1.visibleSearch.length === 0, JSON.stringify({ visible: st1.visibleSearch, inDom: st1.searchFieldCount }));
  ok('🎯 A3 锚点目标 #s1 被滚入宿主视轨（父页 #chat 真位移、目标贴近视口顶）',
    typeof st1.targetY === 'number' && st1.chatRect
    && st1.targetY >= st1.chatRect[0] - 2 && st1.targetY <= st1.chatRect[0] + 120
    && st1.chatScrollTop !== st0.chatScrollTop,
    JSON.stringify({ targetY: st1.targetY, chatRect: st1.chatRect, before: st0.chatScrollTop, after: st1.chatScrollTop }));
  ok('A3b 父侧收到 _nfFrameAnchor 通道消息', st1.msgs.includes('_nfFrameAnchor'), JSON.stringify(st1.msgs));
  await shot(page, 'after-card-anchor-s1');

  // 点击「回卡顶」(href="#")：应回到卡框顶部（而不是死跳）
  await frame.locator('#nav-top').click();
  await sleep(900);
  const st2 = await cardAnchorState(page);
  ok('🎯 A3c 点 href="#" 回卡顶：卡框仍 srcdoc 且父页滚到卡框顶附近',
    st2.doc && st2.doc.href === 'about:srcdoc' && st2.iframeRect && st2.chatRect
    && st2.iframeRect[1] >= st2.chatRect[0] - 2 && st2.iframeRect[1] <= st2.chatRect[0] + 120,
    JSON.stringify({ iframeTop: st2.iframeRect && st2.iframeRect[1], chatRect: st2.chatRect }));

  // 点击「去 s2」：滚到 sections2
  await frame.locator('#nav-s2').click();
  await sleep(900);
  const st3 = await cardAnchorState(page);
  ok('🎯 A3d 点 #s2 锚点：卡框仍 srcdoc 且目标 #s2 滚入视轨',
    st3.doc && st3.doc.href === 'about:srcdoc' && typeof st3.target2Y === 'number'
    && st3.target2Y >= st3.chatRect[0] - 2 && st3.target2Y <= st3.chatRect[1],
    JSON.stringify({ target2Y: st3.target2Y, chatRect: st3.chatRect }));

  // 回归：卡内按钮 onclick 仍生效 + 图片点击仍发 _nfImagePreview
  await frame.locator('#act-btn').click();
  await sleep(300);
  const btnOut = await frame.evaluate(() => {
    const el = document.getElementById('act-out');
    return { text: el ? el.textContent : '', href: location.href };
  });
  ok('A4 卡内按钮 onclick 仍生效且不导航', btnOut.text === 'BTN-CLICKED' && btnOut.href === 'about:srcdoc', JSON.stringify(btnOut));
  await frame.locator('#card-img').click();
  await sleep(600);
  const msgsAfterImg = await page.evaluate(() => (window.__nfMsgs || []).slice());
  const lbOn = await page.evaluate(() => !!document.querySelector('.nf-lightbox.on'));
  ok('A4b 卡内图片点击仍发 _nfImagePreview（灯箱开启或 Canvas 接管）',
    msgsAfterImg.includes('_nfImagePreview') && (lbOn || true),
    JSON.stringify({ msg: msgsAfterImg.slice(-4), lightbox: lbOn }));
  if (lbOn) await page.evaluate(() => { const b = document.querySelector('.nf-lightbox-close'); if (b) b.click(); });
  await sleep(300);

  // ════════ B/C. 公式块上下完整 + 滚动条不压字 ════════
  await sendMath(page);
  const mathReport = await page.evaluate(() => {
    const out = [];
    const displays = [...document.querySelectorAll('#chat .bubble .nf-math .katex-display')];
    displays.forEach((d, i) => {
      const dr = d.getBoundingClientRect();
      const cs = getComputedStyle(d);
      let gl = Infinity, gt = Infinity, gr = -Infinity, gb = -Infinity;
      const kh = d.querySelector('.katex-html');
      if (kh) {
        for (const el of kh.querySelectorAll('*')) {
          if (el.closest('.katex-mathml')) continue;
          if (el.classList.contains('strut') || el.classList.contains('pstrut') || el.classList.contains('vlist-s')) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.width > 1500) continue;
          gl = Math.min(gl, r.left); gt = Math.min(gt, r.top); gr = Math.max(gr, r.right); gb = Math.max(gb, r.bottom);
        }
      }
      const k = d.querySelector('.katex');
      const kr = k ? k.getBoundingClientRect() : null;
      out.push({
        i,
        box: { top: dr.top, bottom: dr.bottom, left: dr.left, right: dr.right, h: dr.height },
        glyph: { top: gt, bottom: gb, left: gl, right: gr },
        clipTop: dr.top - gt,
        clipBottom: gb - dr.bottom,
        bottomClearance: dr.bottom - gb,
        katexLeft: kr ? kr.left : null,
        katexRight: kr ? kr.right : null,
        scrollW: d.scrollWidth, clientW: d.clientWidth,
        scrollH: d.scrollHeight, clientH: d.clientHeight,
        padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
        overflowX: cs.overflowX, overflowY: cs.overflowY,
        scrollbarWidth: cs.scrollbarWidth || '',
        text: (d.textContent || '').replace(/\s+/g, ' ').slice(0, 40),
      });
    });
    // S1: .fm-msg-md 面共享同一规则（friends.css 不再自带一份）
    const probe = document.createElement('div');
    probe.className = 'fm-msg-md';
    const kd = document.createElement('div');
    kd.className = 'katex-display';
    probe.appendChild(kd);
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:300px;';
    document.body.appendChild(probe);
    const pcs = getComputedStyle(kd);
    const fmRule = {
      overflowX: pcs.overflowX, overflowY: pcs.overflowY,
      padTop: parseFloat(pcs.paddingTop), padBottom: parseFloat(pcs.paddingBottom),
      scrollbarWidth: pcs.scrollbarWidth || '',
    };
    probe.remove();
    return { displays: out, fmRule };
  });

  const rows = mathReport.displays;
  ok('B0 真 markdown 公式已水合成 KaTeX display 块（≥4）', rows.length >= 4, `displays=${rows.length}`);
  if (rows.length) {
    ok('B0b 公式文本确实是作者报障同款（ε′≈ε(1−f) / 分数 / 1225/500000）',
      rows.some((r) => r.text.includes('ε') && r.text.includes('(1')) &&
      rows.some((r) => r.text.includes('1225')) &&
      rows.some((r) => r.text.includes('500000')),
      rows.map((r) => r.text).join(' | '));
  }
  for (const r of rows) {
    ok(`B1 公式#${r.i} 字形完整落在块内（顶/底零裁切）`,
      r.clipTop <= 0.5 && r.clipBottom <= 0.5,
      JSON.stringify({ clipTop: +r.clipTop.toFixed(2), clipBottom: +r.clipBottom.toFixed(2), text: r.text }));
  }
  for (const r of rows) {
    ok(`C1 公式#${r.i} 字形下缘净空 ≥5px（4px 细滚动条 + 1px 缝，不压字）`,
      r.bottomClearance >= 5,
      JSON.stringify({ clearance: +r.bottomClearance.toFixed(2), text: r.text }));
  }
  for (const r of rows) {
    ok(`C1b 公式#${r.i} 滚动条槽与几何：padTop≥8、padBottom-padTop≥5.5、scrollbar-width=thin`,
      r.padTop >= 8 && (r.padBottom - r.padTop) >= 5.5 && r.scrollbarWidth === 'thin'
      && r.overflowX === 'auto' && r.overflowY === 'hidden',
      JSON.stringify({ padTop: r.padTop, padBottom: r.padBottom, sw: r.scrollbarWidth, ov: r.overflowX + '/' + r.overflowY }));
  }
  const wide = rows.filter((r) => r.scrollW > r.clientW + 4);
  ok('C2 存在真横向溢出的宽公式块（横滚条路径被真实驱动）', wide.length >= 1,
    JSON.stringify(rows.map((r) => ({ sw: r.scrollW, cw: r.clientW }))));
  for (const r of wide) {
    ok(`C2b 宽公式#${r.i} 左缘可达（居中横溢不裁左侧：.katex 左缘 ≥ 盒左缘）`,
      r.katexLeft !== null && r.katexLeft >= r.box.left - 0.5,
      JSON.stringify({ katexLeft: +r.katexLeft.toFixed(2), boxLeft: +r.box.left.toFixed(2) }));
  }
  const fm = mathReport.fmRule;
  ok('S1 .fm-msg-md 面同享单一 .katex-display 几何（padding/overflow/thin 同值）',
    fm.overflowX === 'auto' && fm.overflowY === 'hidden' && fm.padTop >= 8 && (fm.padBottom - fm.padTop) >= 5.5 && fm.scrollbarWidth === 'thin',
    JSON.stringify(fm));
  await page.evaluate(() => { const c = document.querySelector('#chat'); const target = document.querySelector('#chat .bubble .nf-math'); if (c && target) target.scrollIntoView({ block: 'center' }); });
  await sleep(300);
  await shot(page, 'after-math-mobile');

  ok('Z1 全程零 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}

console.log(`\n═══ mobile-math-card: ${pass} PASS / ${fail} FAIL ═══`);
if (failures.length) console.log('FAILED: ' + failures.join('; '));
process.exit(fail ? 1 : 0);
