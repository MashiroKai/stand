#!/usr/bin/env node
// mobile-composer-scroll.spec.mjs — 手机档输入面三面滚动硬闸（2026-12-14 作者报障批）。
//
// 作者报障（2026-12-14 02:33，控制台，逐字）：「还有我们这个输入框的滚动还做的是
// 有问题啊，我根本滚动不了啊」；02:37 澄清（逐字）：「输入框里的文字」——即
// (a) 输入框内部文字滚动。报障环境 = iPhone 手机浏览器（390 宽，暗色）。
//
// 本闸钉住三面（390×844 触屏仿真、真实 web 树 + WS/API 桩、生产会话页进法）：
//   A 输入框内部文字滚动（主会话 #input，2026-12-13 修复批 85c5501d2 的契约在
//     **手机档真会话页**的回归钉 —— 上一轮闸的手机腿只钉了 canvas Ask 面）：
//     封顶后 scrollH>clientH、overflow-y 可滚、触屏拖动真能改 scrollTop（能看到
//     最早一行并滑回最新）、短内容仍紧凑。复现实测：修复后 Chromium 触屏拖动
//     2275→2210→2145→…（能滚）、WebKit 滚轮 2275→1675→2275 + 程序化 0→2275。
//   B 输入框上方胶囊条（+N 折叠腿）：真实装配链（quoteAttachmentGroup.composerStrip
//     + attachmentFace.renderAttachmentFace）超宽 → +N 出现 → 点击展开 → 行获得
//     mh-att-expanded + overflow-x:auto → 横向触屏拖动真能改 scrollLeft。
//     🔴 本批修复（js/attachStripFold.js）：+N 的 click 闭包在首启 sync（宿主还空、
//     两行结构未建）时把 row 捕获成了宿主兜底 ⇒ 手机层点 +N 把展开类挂到
//     #attachment-preview 上，`#attachment-preview .att-strip-atts.mh-att-expanded`
//     的滚动口选择器永不命中 —— 展开横向滚动从不启用（桌面侥幸不触发：桌面行
//     flex-wrap:wrap 让折叠腿自禁）。修法 = 点击瞬间与 sync 同一份 stripRow() 重解析。
//   C 软键盘顶起态（模拟 = 布局视口压到 508；iOS 真机不缩布局视口而是平移视觉
//     视口，该差异另报）：消息列表可滚 + 输入框仍可滚（读数级）。
//   D 既有手势不破坏：左边缘起手的**纵向**拖动仍让位给内容滚动（mobileEdgeSwipeBack
//     纵向让位），横右滑返回仍可回退（navStack 出栈）。
//
// 负控（`--negative-control`）：把本批 attachStripFold 修复在 served JS 里退回
// 「创建瞬间闭包捕获 row」的旧形态 → B 腿必须转红（A/C/D 仍绿 = 红来自本修复）。
//
// 跑法：
//   node tests/mobile-composer-scroll.spec.mjs                    # 当前树（应全绿）
//   node tests/mobile-composer-scroll.spec.mjs --negative-control # 中和修复（应红）
// 截图：EVID 目录（缺省 .stand/tmp/mobile-composer-scroll/evidence/<label>）

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const WEB = join(REPO, 'src', 'main', 'resources', 'web');
const NEGATIVE = process.argv.includes('--negative-control');
const LABEL = NEGATIVE ? 'negative-control' : (process.env.LABEL || 'after');
const EVID = process.env.EVID || join(REPO, '.stand', 'tmp', 'mobile-composer-scroll', 'evidence', LABEL);
mkdirSync(EVID, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const SID = 'sess-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const passes = [];
const ok = (id, name, extra = '') => { passes.push(`${id} ${name}${extra ? ' — ' + extra : ''}`); console.log(`PASS  ${id} ${name}${extra ? '  — ' + extra : ''}`); };
const bad = (id, name, detail = '') => { failures.push(`${id} ${name}${detail ? ' — ' + detail : ''}`); console.log(`FAIL  ${id} ${name}${detail ? '  — ' + detail : ''}`); };

/** 负控：把 attachStripFold 的修复退回旧形态（只改 served 响应，不动工作树）。 */
function neutralize(path, body) {
  const p = path.replace(/\\/g, '/');
  if (p.endsWith('/js/attachStripFold.js')) {
    // 旧形态：click 闭包直接用创建瞬间捕获的 row（首启时 = 宿主兜底）。
    return body.replace(
      `    more.addEventListener('click', () => {\n      const target = stripRow();\n      if (!target) return;\n      target.classList.toggle('mh-att-expanded');\n      resyncAttachmentStrip();\n    });`,
      `    more.addEventListener('click', () => {\n      row.classList.toggle('mh-att-expanded');\n      resyncAttachmentStrip();\n    });`,
    );
  }
  return body;
}

const HISTORY = Array.from({ length: 18 }, (_, i) => ({
  type: i % 2 === 0 ? 'user' : 'ai',
  text: `历史消息 ${i + 1}：这是一条足够长的消息内容，用来把消息列表撑出可滚动余量，行高与气泡样式的真实渲染照常进行。`,
  timestamp: Date.now() - (18 - i) * 60000,
}));

async function boot(page) {
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('nebflow_input_history', '[]');
    if (navigator.serviceWorker) {
      Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    }
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    const file = normalize(join(WEB, p));
    if (!file.startsWith(normalize(WEB))) return route.fulfill({ status: 403, body: 'forbidden' });
    let body;
    try { body = readFileSync(file); } catch { return route.fulfill({ status: 404, body: 'not found' }); }
    if (NEGATIVE) body = neutralize(file, body.toString('utf8'));
    return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body });
  });
  await page.route('**/api/neblink/status', (r) => r.fulfill({
    json: { loggedIn: true, device: { id: 'd1', name: '本机', platform: 'macos', userDescription: '', avatarUrl: '' }, peers: [] },
  }));
  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (m.type === 'getHistory') {
        // requestId 必须原样回显（chat/historyPagination.matchHistoryResponse 判据）
        ws.send(JSON.stringify({ type: 'historyPage', requestId: m.requestId, sessionId: m.sessionId, messages: HISTORY, hasMore: false, offset: 0, total: HISTORY.length }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', config: '{"features":{}}', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, agentName: 'Stand', title: 'T', updatedAt: Date.now() }], activeId: SID, folders: [] }));
  });
  await page.goto('http://localhost:1/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#input', { state: 'attached', timeout: 20000 });
  await page.waitForFunction(() => !!window.__nfMobileNav, null, { timeout: 20000 });
  // 生产同一条进会话腿：navController.focusMobileChatDock()（dock 中键 dockTo('chat')
  // → openMobileChat 同一入口）。不压栈时 .mobile-page.live（消息页）全视口盖住聊天
  // 根，指针/触摸全被拦 —— 上一轮闸踩过的坑，本闸从进法上规避。
  await page.evaluate(async () => {
    const nav = await import('/js/mobile/navController.js');
    nav.focusMobileChatDock();
  });
  await page.waitForFunction(() => {
    const nav = window.__nfMobileNav;
    return nav && nav.stack && nav.stack[nav.stack.length - 1] === 'chat';
  }, null, { timeout: 20000 });
  await sleep(700);
}

const LONG = Array.from({ length: 22 }, (_, i) => `第 ${i + 1} 行：输入框内文字滚动复现文本，超过封顶高度后应能在框内上下滑动查看开头与结尾。`).join('\n');
const SHORT = '一行短文本';

const measureInput = () => {
  const ta = document.getElementById('input');
  if (!ta) return { missing: true };
  const cs = getComputedStyle(ta);
  const r = ta.getBoundingClientRect();
  return {
    overflowY: cs.overflowY, inlineOverflowY: ta.style.overflowY || null,
    clientH: ta.clientHeight, scrollH: ta.scrollHeight,
    scrollTop: Math.round(ta.scrollTop), maxScrollTop: Math.max(0, ta.scrollHeight - ta.clientHeight),
    cx: r.left + r.width / 2, cy: r.top + r.height / 2, h: r.height, w: r.width,
    focused: document.activeElement === ta,
  };
};

/** CDP 真触摸拖动（起点/终点坐标显式给定；返回目标元素的滚动读数 before/after）。 */
async function touchDragAt(ctx, page, { x0, y0, x1, y1 }, readSel) {
  const cdp = await ctx.newCDPSession(page);
  const before = readSel ? await page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? { scrollTop: Math.round(el.scrollTop), scrollLeft: Math.round(el.scrollLeft) } : null;
  }, readSel) : null;
  const tp = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1, radiusX: 8, radiusY: 8, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(x0, y0) });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(280);
  const after = readSel ? await page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? { scrollTop: Math.round(el.scrollTop), scrollLeft: Math.round(el.scrollLeft), maxScrollTop: Math.max(0, el.scrollHeight - el.clientHeight), maxScrollLeft: Math.max(0, el.scrollWidth - el.clientWidth) } : null;
  }, readSel) : null;
  await cdp.detach().catch(() => {});
  return { before, after };
}

/** B 腿：真实装配链造超宽胶囊条（composerStrip + renderAttachmentFace 单源件）。 */
async function buildStrip(page) {
  return page.evaluate(() => (async () => {
    const host = document.getElementById('attachment-preview');
    if (!host) return { missing: 'host' };
    const stripMod = await import('/js/input/quoteAttachmentGroup.js');
    const faceMod = await import('/js/chat/attachmentFace.js');
    stripMod.composerStrip(host).reset();
    const strip = stripMod.composerStrip(host);
    for (let i = 0; i < 12; i++) {
      const chip = faceMod.renderAttachmentFace({ name: `附件 ${i + 1} 演示文件名.png`, mime: 'text/plain' }, { iconOnly: true });
      strip.addDirect(chip);
    }
    return { built: true };
  })());
}

async function run() {
  const browser = await chromium.launch({ headless: !process.env.HEADED });
  const pageErrors = [];
  try {
    for (const theme of ['dark', 'light']) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'zh-CN',
      });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`${theme}: ${e}`));
      await boot(page);
      await page.evaluate((th) => document.documentElement.setAttribute('data-theme', th), theme);
      const tag = `[mobile/${theme}]`;

      // ── A 腿：输入框内部文字滚动（触屏）───────────────────────────────
      await page.evaluate(() => document.getElementById('input').focus());
      await page.fill('#input', LONG);
      await sleep(380);
      const capped = await page.evaluate(measureInput);
      await page.screenshot({ path: join(EVID, `a-${theme}-capped-bottom.png`) });
      if (capped.missing) { bad(`A0${tag}`, '主会话输入框必须在场'); await ctx.close(); continue; }
      (capped.scrollH > capped.clientH + 1)
        ? ok(`A1${tag}`, '超上限内容仍在（封顶且内容不丢）', `scrollH=${capped.scrollH} clientH=${capped.clientH}`)
        : bad(`A1${tag}`, '超上限时内容必须超出盒高', `scrollH=${capped.scrollH} clientH=${capped.clientH}`);
      (capped.overflowY === 'auto' || capped.overflowY === 'scroll')
        ? ok(`A2${tag}`, '封顶后滚动状态可滚（overflow-y auto/scroll）', `overflowY=${capped.overflowY} inline=${capped.inlineOverflowY}`)
        : bad(`A2${tag}`, '封顶后必须允许内部滚动', `overflowY=${capped.overflowY}`);
      // 触屏拖动（方向口径：手指**下移** = 内容下移 = scrollTop 减小 = 看更早的行；
      // 手指**上移** = scrollTop 增大 = 回最新。框 200px 高，幅度 40-60px 安全）。
      const down1 = await touchDragAt(ctx, page, { x0: capped.cx, y0: capped.cy - 40, x1: capped.cx, y1: capped.cy + 40 }, '#input');
      (down1.after && down1.after.scrollTop < capped.scrollTop)
        ? ok(`A3${tag}`, '触屏下拖真能查看之前的输入', `${capped.scrollTop} → ${down1.after.scrollTop}`)
        : bad(`A3${tag}`, '触屏必须能查看之前的输入', `${capped.scrollTop} → ${down1.after && down1.after.scrollTop}`);
      let atTop = await page.evaluate(measureInput);
      for (let n = 0; n < 60 && atTop.scrollTop > 1; n++) {
        await touchDragAt(ctx, page, { x0: capped.cx, y0: capped.cy - 60, x1: capped.cx, y1: capped.cy + 60 }, '#input');
        atTop = await page.evaluate(measureInput);
      }
      (atTop.scrollTop <= 1)
        ? ok(`A4${tag}`, '触屏可滑到最早一行（scrollTop=0）', `scrollTop=${atTop.scrollTop}`)
        : bad(`A4${tag}`, '必须能滑到最早一行', `scrollTop=${atTop.scrollTop}`);
      await page.screenshot({ path: join(EVID, `a-${theme}-scrolled-top.png`) });
      let atBottom = await page.evaluate(measureInput);
      for (let n = 0; n < 60 && atBottom.scrollTop < atBottom.maxScrollTop - 1; n++) {
        await touchDragAt(ctx, page, { x0: capped.cx, y0: capped.cy + 60, x1: capped.cx, y1: capped.cy - 60 }, '#input');
        atBottom = await page.evaluate(measureInput);
      }
      (atBottom.scrollTop >= atBottom.maxScrollTop - 1)
        ? ok(`A5${tag}`, '触屏可滑回最新一行（底部）', `scrollTop=${atBottom.scrollTop}/${atBottom.maxScrollTop}`)
        : bad(`A5${tag}`, '必须能滑回最新一行', `scrollTop=${atBottom.scrollTop}/${atBottom.maxScrollTop}`);
      await page.fill('#input', SHORT);
      await sleep(300);
      const short = await page.evaluate(measureInput);
      (short.scrollH <= short.clientH + 1 && short.overflowY === 'hidden')
        ? ok(`A6${tag}`, '短内容保持紧凑（无多余滚动口）', `scrollH=${short.scrollH} clientH=${short.clientH} overflowY=${short.overflowY}`)
        : bad(`A6${tag}`, '短内容不得出现滚动口', `scrollH=${short.scrollH} clientH=${short.clientH} overflowY=${short.overflowY}`);
      await page.fill('#input', '');

      // ── B 腿：胶囊条 +N 展开横向滚动（真实装配链）─────────────────────
      await buildStrip(page);
      await sleep(700); // 折叠腿观察器跑一轮
      const folded = await page.evaluate(() => {
        const row = document.querySelector('#attachment-preview .att-strip-atts');
        if (!row) return { missing: true };
        return {
          cls: row.className, overflowX: getComputedStyle(row).overflowX,
          sw: row.scrollWidth, cw: row.clientWidth,
          collapsed: row.querySelectorAll('.mh-att-collapsed').length,
          hasMore: !!row.querySelector('.mh-att-more'), moreText: row.querySelector('.mh-att-more') ? row.querySelector('.mh-att-more').textContent : '',
        };
      });
      (!folded.missing && folded.hasMore && folded.collapsed > 0)
        ? ok(`B1${tag}`, '超宽胶囊条出现 +N 折叠键', `more=${folded.moreText} collapsed=${folded.collapsed}`)
        : bad(`B1${tag}`, '超宽胶囊条必须出现 +N 折叠键', JSON.stringify(folded));
      await page.evaluate(() => { const m = document.querySelector('#attachment-preview .mh-att-more'); if (m) m.click(); });
      await sleep(400);
      const expanded = await page.evaluate(() => {
        const row = document.querySelector('#attachment-preview .att-strip-atts');
        return row ? { cls: row.className, overflowX: getComputedStyle(row).overflowX, sw: row.scrollWidth, cw: row.clientWidth } : { missing: true };
      });
      (expanded.cls && expanded.cls.includes('mh-att-expanded') && expanded.overflowX === 'auto' && expanded.sw > expanded.cw)
        ? ok(`B2${tag}`, '点击 +N 展开：行获得展开类与横向滚动口', `cls=${expanded.cls} overflowX=${expanded.overflowX} sw=${expanded.sw} cw=${expanded.cw}`)
        : bad(`B2${tag}`, '点击 +N 必须展开（行获得 mh-att-expanded + overflow-x:auto）', JSON.stringify(expanded));
      const rowBox = await page.evaluate(() => {
        const row = document.querySelector('#attachment-preview .att-strip-atts');
        const r = row.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      });
      await touchDragAt(ctx, page, { x0: rowBox.cx + 40, y0: rowBox.cy, x1: rowBox.cx - 80, y1: rowBox.cy }, '#attachment-preview .att-strip-atts');
      const dragN = await touchDragAt(ctx, page, { x0: rowBox.cx + 40, y0: rowBox.cy, x1: rowBox.cx - 80, y1: rowBox.cy }, '#attachment-preview .att-strip-atts');
      (dragN.after && dragN.after.scrollLeft > 0)
        ? ok(`B3${tag}`, '展开态横向触屏滚动真能改 scrollLeft', `scrollLeft=${dragN.after.scrollLeft}/${dragN.after.maxScrollLeft}`)
        : bad(`B3${tag}`, '展开态必须能横向滚动', JSON.stringify(dragN));
      await page.screenshot({ path: join(EVID, `b-${theme}-expanded-strip.png`) });
      // 收拢回去（+N 仍是收拢键），清理条带
      await page.evaluate(() => { const m = document.querySelector('#attachment-preview .mh-att-more'); if (m) m.click(); });
      const recollapsed = await page.evaluate(() => {
        const row = document.querySelector('#attachment-preview .att-strip-atts');
        return row ? { cls: row.className, collapsed: row.querySelectorAll('.mh-att-collapsed').length } : { missing: true };
      });
      (recollapsed.cls && !recollapsed.cls.includes('mh-att-expanded') && recollapsed.collapsed > 0)
        ? ok(`B4${tag}`, '再点 +N 收拢回折叠态', `cls=${recollapsed.cls} collapsed=${recollapsed.collapsed}`)
        : bad(`B4${tag}`, '再点 +N 必须收拢', JSON.stringify(recollapsed));
      await page.evaluate(() => { const h = document.getElementById('attachment-preview'); if (h) h.innerHTML = ''; });

      // ── C 腿：键盘顶起态读数（视口压到 508；iOS 真机差异另报）──────────
      if (theme === 'dark') {
        await page.evaluate(() => document.getElementById('input').focus());
        await page.fill('#input', LONG.slice(0, 400));
        await sleep(250);
        await page.setViewportSize({ width: 390, height: 508 });
        await sleep(600);
        const shrunk = await page.evaluate(() => ({
          chat: (() => { const el = document.getElementById('chat'); return { clientH: el.clientHeight, scrollH: el.scrollHeight }; })(),
          input: (() => { const el = document.getElementById('input'); const r = el.getBoundingClientRect(); return { clientH: el.clientHeight, scrollH: el.scrollHeight, top: Math.round(r.top), h: Math.round(r.height) }; })(),
        }));
        (shrunk.chat.scrollH > shrunk.chat.clientH)
          ? ok(`C1${tag}`, '键盘压腿：消息列表仍有可滚余量', `scrollH=${shrunk.chat.scrollH} clientH=${shrunk.chat.clientH}`)
          : bad(`C1${tag}`, '键盘压腿消息列表应可滚', JSON.stringify(shrunk.chat));
        // 拖动点取消息行区（y≥140：顶带 88px 渐隐 + sticky 会话头 .g2-chat-head 占
        // 顶部，起手落在头像钮上不滚；y<190 在 composer 上沿之前）。手指下移 = 减。
        const chatDrag = await touchDragAt(ctx, page, { x0: 195, y0: 140, x1: 195, y1: 240 }, '#chat');
        (chatDrag.after && chatDrag.after.scrollTop !== chatDrag.before.scrollTop)
          ? ok(`C2${tag}`, '键盘压腿：消息列表触屏可滚', `${chatDrag.before.scrollTop} → ${chatDrag.after.scrollTop}`)
          : bad(`C2${tag}`, '键盘压腿消息列表应能触屏滚动', JSON.stringify(chatDrag));
        const dragY0 = shrunk.input.top + 20;
        const dragY1 = shrunk.input.top + shrunk.input.h - 20;
        const inDrag = await touchDragAt(ctx, page, { x0: 195, y0: dragY0, x1: 195, y1: dragY1 }, '#input');
        (inDrag.after && inDrag.after.scrollTop !== inDrag.before.scrollTop)
          ? ok(`C3${tag}`, '键盘压腿：输入框内部仍可滚', `${inDrag.before.scrollTop} → ${inDrag.after.scrollTop}`)
          : bad(`C3${tag}`, '键盘压腿输入框内部应能滚动', JSON.stringify(inDrag));
        await page.screenshot({ path: join(EVID, `c-${theme}-shrunk.png`) });
        await page.setViewportSize({ width: 390, height: 844 });
        await sleep(400);
        await page.fill('#input', '');
      }

      // ── D 腿：既有手势不破坏（边缘返回的纵让位 + 横右滑回退）──────────
      if (theme === 'dark') {
        const chatBox = await page.evaluate(() => {
          const el = document.getElementById('chat');
          const r = el.getBoundingClientRect();
          return { top: Math.round(r.top), h: Math.round(r.height), st: Math.round(el.scrollTop), max: Math.max(0, el.scrollHeight - el.clientHeight) };
        });
        // D1：左边缘起手（x=12 ≤ 热区 40）纵向拖动 —— 必须让位给内容滚动，且不触发返回。
        // 方向 = 手指下移（chat 钉底时唯一有余量的方向）；起手 y 避开会话头（同 C2 口径）。
        const stackBefore = await page.evaluate(() => [...window.__nfMobileNav.stack]);
        const d1y = Math.max(150, Math.round(chatBox.top + chatBox.h / 2));
        const d1 = await touchDragAt(ctx, page, { x0: 12, y0: d1y, x1: 12, y1: d1y + 140 }, '#chat');
        const stackAfterD1 = await page.evaluate(() => [...window.__nfMobileNav.stack]);
        (d1.after && d1.after.scrollTop !== d1.before.scrollTop && JSON.stringify(stackAfterD1) === JSON.stringify(stackBefore))
          ? ok(`D1${tag}`, '左边缘纵向拖动让位给内容滚动（不触发返回）', `chat scrollTop ${d1.before.scrollTop} → ${d1.after.scrollTop}; stack=${JSON.stringify(stackAfterD1)}`)
          : bad(`D1${tag}`, '左边缘纵向拖动必须让位给内容滚动且不触发返回', `scrollTop ${d1.before ? d1.before.scrollTop : '?'} → ${d1.after ? d1.after.scrollTop : '?'} stack=${JSON.stringify(stackAfterD1)}`);
        // D2：左边缘横右滑 —— 仍触发返回（chat 出栈）
        await touchDragAt(ctx, page, { x0: 8, y0: chatBox.top + chatBox.h / 2, x1: 150, y1: chatBox.top + chatBox.h / 2 - 6 }, null);
        await sleep(500);
        const stackAfterD2 = await page.evaluate(() => [...window.__nfMobileNav.stack]);
        (stackAfterD2[stackAfterD2.length - 1] !== stackBefore[stackBefore.length - 1])
          ? ok(`D2${tag}`, '左边缘横右滑返回仍生效（既有手势保留）', `stack ${JSON.stringify(stackBefore)} → ${JSON.stringify(stackAfterD2)}`)
          : bad(`D2${tag}`, '左边缘横右滑返回应仍生效', `stack=${JSON.stringify(stackAfterD2)}`);
      }

      await ctx.close();
    }
  } finally {
    await browser.close().catch(() => {});
  }

  pageErrors.length === 0 ? ok('G1', '零 pageerror') : bad('G1', '页面不得报错', pageErrors.slice(0, 3).join(' | '));

  const summary = [
    `mobile-composer-scroll ${NEGATIVE ? '(negative control)' : ''} label=${LABEL}`,
    `passes=${passes.length} failures=${failures.length}`,
    ...passes.map((p) => '  PASS ' + p),
    ...failures.map((f) => '  FAIL ' + f),
  ].join('\n');
  console.log(summary);
  try { writeFileSync(join(EVID, NEGATIVE ? 'gate-negative-control.txt' : 'gate-after.txt'), summary + '\n'); } catch { /* optional */ }

  if (NEGATIVE) {
    if (failures.length > 0) {
      console.log(`NEGATIVE-CONTROL: RED as expected (${failures.length} 条判据在修复中和后变红) — 闸有效`);
      process.exit(0);
    }
    console.log('NEGATIVE-CONTROL: still green with the fix neutralized — 本闸无效（判据没有真的盯住 +N 展开腿）');
    process.exit(1);
  }
  if (failures.length) {
    console.log(`mobile-composer-scroll: FAILED (${failures.length})`);
    process.exit(1);
  }
  console.log('mobile-composer-scroll: OK（手机 390×844：输入框内部可滚 / 胶囊条 +N 展开可横滚 / 键盘压腿读数 / 边缘手势让位与返回两向保活）');
  process.exit(0);
}

await run();
