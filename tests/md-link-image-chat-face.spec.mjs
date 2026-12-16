#!/usr/bin/env node
// md-link-image-chat-face.spec.mjs — 链接形式图片在「真实主会话聊天消息流」里的验收
// （2026-12-16 作者反馈补齐批：上一版 C1–C4/截图是 body 上临时挂的 .row>.bubble，
//  不是主会话消息流；本 spec 改走真实聊天面，不再手工造气泡）。
//
// 被测真实链路（真实 web 树 + 真模块图 + 真 CSS + WS 帧桩，照 _chat-face-harness.mjs）：
//   历史重放：WS `historyPage` → persistence.restoreFromBackendHistory →
//             `#chat .row > .bubble`（deferMd 升级批）→ renderMarkdownWithMath
//             → mdLinkImages 链接图 → enhanceChatMarkdownImages；
//   实时流：  WS `thinking`/`textDelta`/`textDone`/`done` → chat.js finishAi →
//             同一个 renderMarkdownWithMath + enhanceChatMarkdownImages 管线。
//
// 判据：
//   R1  真实历史消息（#chat .row.user / .row.ai，含时间 footer）：
//       `[说明](https://img.test/pic.png)` → figure + 图注；
//       裸图片 URL → figure（alt 留空）；行内链接图 → 行内小图；
//       坏远端链接 → 回退普通 <a>；普通链接不成图；不直连外域；零 pageerror。
//   R2  实时流式消息（WS 帧写进 #chat）：终态同样出图 + 图注 + footer。
//   R3  桌面实拍 + 手机 390×844 实拍（手机 dockTo('chat') 进真实聊天根页）：
//       画面必须是真聊天界面（#chat 消息列、.bubble.user/.bubble.ai、时间 footer、输入区）。
//   R4  手机端真实聊天：链接图不超气泡/视口，无横向溢出。
//
// 运行：node tests/md-link-image-chat-face.spec.mjs
// 可选 env：SHOTS_DIR=<dir>

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootChat, SID } from './_chat-face-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SHOTS_DIR = process.env.SHOTS_DIR || join(ROOT, '.nebflow', 'evidence', '20261216_md-link-image-render', 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ─────────────── 夹具：真 PNG（480×140 宽图，浏览器 canvas 生成，图面紧凑便于手机一屏） ───────── */
async function makeWidePng(browser) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const b64 = await p.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 480; c.height = 140;
    const g = c.getContext('2d');
    g.fillStyle = '#2f6fed'; g.fillRect(0, 0, 480, 140);
    g.fillStyle = '#f5c542'; g.fillRect(0, 110, 480, 30);
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(92, 60, 34, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#1e2a4a'; g.font = 'bold 24px sans-serif'; g.fillText('IMG 480×140', 160, 69);
    return c.toDataURL('image/png').split(',')[1];
  });
  await ctx.close();
  return Buffer.from(b64, 'base64');
}

let PNG_BYTES = null;

/* ─────────────── 真实聊天历史夹具（user + ai 对话；含作者要的两种写法） ─────────────── */
const T0 = new Date(2026, 11, 16, 15, 20, 0).getTime();
const MAIN_AI_MD = [
  '真实聊天消息里的链接图片：',
  '',
  '[说明](https://img.test/pic.png)',
  '',
  'https://img.test/bare.png',
  '',
  '行内小图在这里 [行内小图](https://img.test/pic.png) 后面继续文字。',
].join('\n');
const REG_AI_MD = [
  '[坏远端图](https://img.test/missing.png) 与 [普通页面链接](https://example.com/page)',
].join('\n');
const HISTORY = [
  { type: 'user', text: '请把图片直接发在聊天里看看', timestamp: T0 - 120000 },
  { type: 'ai', text: MAIN_AI_MD, timestamp: T0 - 60000, durationMs: 1800, model: 'mock-model' },
  { type: 'user', text: '收到，谢谢', timestamp: T0 - 30000 },
  { type: 'ai', text: REG_AI_MD, timestamp: T0 - 10000, durationMs: 900, model: 'mock-model' },
];
// 手机实拍只留主对话（bad-link/普通链接回归在桌面腿断言；手机 390×844 一屏干净呈现
// 用户气泡 + 链接图/图注/行内小图 + 时间 footer + 输入区 + dock）。
const HISTORY_MOBILE = HISTORY.slice(0, 3);

/* ─────────────── 断言 & 启动真实聊天页 ─────────────── */
let failed = 0;
function ok(cond, label, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);
  if (!cond) failed++;
}

const proxyReqs = [];
const pageReqs = [];
const netErrors = [];

async function bootRealChat(browser, { name, viewport, mobile = false, history = HISTORY, expectFallback = true }) {
  const ctx = await browser.newContext({
    viewport,
    ...(mobile ? { hasTouch: true, isMobile: true } : {}),
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(String(m.text()).slice(0, 300)); });
  page.on('request', (req) => pageReqs.push({ url: req.url(), method: req.method(), host: new URL(req.url()).host }));
  page.on('requestfailed', (req) => netErrors.push({ url: req.url(), err: req.failure()?.errorText || '' }));

  // 同源代理 /api/link/img?u=：pic/bare → 200 image/png；其余 415（与真实端点口径对齐）。
  // 必须在 bootChat 之前挂上（bootChat 的页面走真实 web 树；/api/* 的 server 兜底返回 '{}'）。
  await page.route('**/api/link/img**', async (route) => {
    const u = new URL(route.request().url()).searchParams.get('u') || '';
    proxyReqs.push({ name, u, method: route.request().method() });
    if (/\/(?:pic|bare)\.png$/.test(u)) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_BYTES });
    }
    return route.fulfill({ status: 415, contentType: 'text/plain', body: 'disallowed content-type: text/html' });
  });

  let wsRoute = null;
  await bootChat(page, { history, viewport, onWsRoute: (ws) => { wsRoute = ws; } });

  if (mobile) {
    // 手机层默认首页是「消息」（联系人社界面）；真聊天根页 = dock 中键/对话页。
    // 用真实导航 API dockTo('chat') 进入（与手机端点击对话入口同一条路）。
    await page.evaluate(async () => {
      const nav = await import('/js/mobile/navController.js');
      nav.dockTo('chat');
    });
    await page.waitForFunction(() => window.__nfMobileNav && window.__nfMobileNav.top === 'chat', null, { timeout: 10000 });
    await sleep(400);
  } else {
    // 关掉桌面默认画板，让真实聊天列完整可见（截图不含无关插件面板）。
    await page.evaluate(async () => {
      const c = await import('/js/canvas.js');
      if (document.body.classList.contains('canvas-open')) c.closeCanvas();
    });
    await sleep(300);
  }

  // 等真实聊天列的链接图全部落定（enhanceChatMarkdownImages 是异步升级）
  await page.waitForFunction((needFallback) => {
    const rows = [...document.querySelectorAll('#chat .row.ai')];
    const imgs = rows.flatMap((r) => [...r.querySelectorAll('img.nf-md-link-img')]);
    const fallbacks = [...document.querySelectorAll('#chat a.nf-md-link-img-fallback')];
    const figs = [...document.querySelectorAll('#chat .nf-md-figure')];
    return imgs.length >= 3 && imgs.every((i) => i.complete && i.naturalWidth > 0)
      && figs.length >= 2 && (!needFallback || fallbacks.length >= 1);
  }, expectFallback, { timeout: 15000 });
  await sleep(500);

  return { ctx, page, wsRoute, pageErrors, consoleErrors };
}

function readChat(page) {
  return page.evaluate(() => {
    const round = (n) => Math.round(n);
    const pickImg = (el) => {
      const r = el.getBoundingClientRect();
      return {
        src: String(el.currentSrc || el.src || '').slice(0, 220),
        alt: el.getAttribute('alt') || '',
        nw: el.naturalWidth || 0, nh: el.naturalHeight || 0,
        w: round(r.width), h: round(r.height),
        left: round(r.left), right: round(r.right),
        cls: el.className,
        inline: !el.closest('figure') && !!el.closest('p'),
        linkImg: el.classList.contains('nf-md-link-img'),
        zoomable: el.classList.contains('nf-zoom-img'),
      };
    };
    const rows = [...document.querySelectorAll('#chat .row')].map((row) => {
      const bubble = row.querySelector('.bubble');
      const br = bubble ? bubble.getBoundingClientRect() : null;
      return {
        cls: row.className,
        msgId: row.dataset.msgId || '',
        boxW: br ? round(br.width) : 0,
        boxLeft: br ? round(br.left) : 0,
        boxRight: br ? round(br.right) : 0,
        bubbleCls: bubble ? bubble.className : '',
        text: (row.textContent || '').trim().slice(0, 200),
        footer: (row.querySelector(':scope > .duration-badge') || {}).textContent?.trim() || '',
        imgs: [...row.querySelectorAll('img')].map(pickImg),
        figures: [...row.querySelectorAll('.nf-md-figure')].map((f) => {
          const im = f.querySelector('img');
          const fr = f.getBoundingClientRect();
          return {
            caption: (f.querySelector('.nf-md-figcaption') || {}).textContent || '',
            imgAlt: im ? (im.getAttribute('alt') || '') : null,
            imgNw: im ? im.naturalWidth : 0,
            w: round(fr.width), left: round(fr.left), right: round(fr.right),
            html: f.innerHTML.slice(0, 260),
          };
        }),
        fallbacks: [...row.querySelectorAll('a.nf-md-link-img-fallback')].map((a) => ({
          href: a.getAttribute('href') || '', text: (a.textContent || '').trim(),
          target: a.getAttribute('target') || '', rel: a.getAttribute('rel') || '',
        })),
        anchors: [...row.querySelectorAll('a')].map((a) => ({
          cls: a.className, href: a.getAttribute('href') || '', text: (a.textContent || '').trim().slice(0, 60),
        })),
        linkCards: row.querySelectorAll('.nf-link-card, .nf-link-chip').length,
      };
    });
    const chat = document.getElementById('chat');
    const cr = chat ? chat.getBoundingClientRect() : null;
    const input = document.getElementById('input-bar');
    const ir = input ? input.getBoundingClientRect() : null;
    const dock = document.getElementById('mobile-dock');
    const dr = dock ? dock.getBoundingClientRect() : null;
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      bodyClass: document.body.className,
      mobileLayer: document.body.classList.contains('mobile-layer'),
      mobileTop: (window.__nfMobileNav || {}).top || null,
      chatVisible: !!chat && !!cr && cr.width > 0 && cr.height > 0 && getComputedStyle(chat).display !== 'none',
      chatRect: cr ? { left: round(cr.left), top: round(cr.top), width: round(cr.width), height: round(cr.height) } : null,
      inputVisible: !!input && !!ir && ir.width > 0 && ir.height > 0,
      dockVisible: !!dock && !!dr && dr.width > 0 && dr.height > 0,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      rows,
    };
  });
}

mkdirSync(SHOTS_DIR, { recursive: true });
const browser = await chromium.launch();
try {
  PNG_BYTES = await makeWidePng(browser);

  /* ── 桌面（1280×900）：真实主会话聊天消息流（历史重放） ── */
  const desktop = await bootRealChat(browser, { name: 'desktop', viewport: { width: 1280, height: 900 } });
  const dp = desktop.page;
  const D = await readChat(dp);
  const aiRows = D.rows.filter((r) => /(?:^|\s)row ai(?:\s|$)/.test(r.cls));
  const userRows = D.rows.filter((r) => /(?:^|\s)row user(?:\s|$)/.test(r.cls));
  const mainAi = aiRows.find((r) => r.text.includes('真实聊天消息里的链接图片')) || null;
  const regAi = aiRows.find((r) => r.text.includes('坏远端图')) || null;

  ok(D.chatVisible && D.inputVisible && !D.mobileLayer && D.mobileTop === null
    && userRows.length >= 2 && aiRows.length >= 2
    && userRows.every((r) => r.bubbleCls.includes('bubble user') && /\d{1,2}:\d{2}/.test(r.footer))
    && aiRows.every((r) => r.bubbleCls.includes('bubble ai') && /\d{1,2}:\d{2}/.test(r.footer)),
    'R0 真聊天界面：#chat 可见、user/ai 行带 .bubble 与时间 footer、#input-bar 可见',
    JSON.stringify({ chat: D.chatRect, userRows: userRows.length, aiRows: aiRows.length, footers: D.rows.map((r) => r.footer) }));

  const figCaption = mainAi ? mainAi.figures.find((f) => f.caption === '说明') : null;
  const figBare = mainAi ? mainAi.figures.find((f) => f.caption === '' && /bare\.png/.test(f.html)) : null;
  const inlineImg = mainAi ? mainAi.imgs.find((i) => i.inline && i.alt === '行内小图') : null;
  const blockImgs = mainAi ? mainAi.imgs.filter((i) => !i.inline) : [];

  ok(!!figCaption && figCaption.imgNw > 0 && figCaption.imgAlt === '说明'
    && figCaption.html.includes('/api/link/img?u=https%3A%2F%2Fimg.test%2Fpic.png')
    && mainAi.imgs.some((i) => i.alt === '说明' && i.nw > 0 && i.zoomable && i.linkImg && !i.inline),
    'R1 [说明](https://…/pic.png) → 真聊天 AI 气泡内 figure + 图注「说明」+ 代理图真出图',
    JSON.stringify(figCaption));

  ok(!!figBare && figBare.imgNw > 0 && figBare.imgAlt === '' && figBare.html.includes('/api/link/img?u=https%3A%2F%2Fimg.test%2Fbare.png')
    && mainAi.imgs.some((i) => i.alt === '' && i.nw > 0 && i.linkImg && !i.inline),
    'R1b 裸图片 URL → 真聊天 AI 气泡内 figure（alt 留空、非图注）',
    JSON.stringify(figBare));

  ok(!!inlineImg && inlineImg.nw > 0 && inlineImg.w < mainAi.boxW && inlineImg.zoomable && inlineImg.linkImg,
    'R1c 行内 `[行内小图](…)` → 保持行内小图（不在 figure 内）',
    JSON.stringify(inlineImg));

  const fbBad = regAi ? regAi.fallbacks.find((a) => a.href === 'https://img.test/missing.png') : null;
  ok(!!fbBad && fbBad.text === '坏远端图' && fbBad.target === '_blank' && /noopener/.test(fbBad.rel),
    'R1d 坏远端链接（代理 415）→ 真聊天气泡内回退普通 <a>（href/文本/rel 正确）',
    JSON.stringify(regAi && regAi.fallbacks));

  ok(!D.rows.some((r) => r.imgs.some((i) => /missing\.png|example\.com/.test(i.src))),
    'R1e 坏图/普通链接不成 img（普通链接仍在 anchors/card）',
    JSON.stringify({ regAnchors: regAi && regAi.anchors, linkCards: regAi && regAi.linkCards }));

  const outbound = pageReqs.filter((r) => r.host === 'img.test');
  ok(outbound.length === 0 && proxyReqs.every((r) => r.method === 'GET'),
    'R1f 真聊天面不直连外域（img.test 零请求）、代理只 GET',
    JSON.stringify({ outbound, proxyReqs: proxyReqs.map((r) => ({ name: r.name, method: r.method, u: r.u })) }));

  ok(mainAi && mainAi.imgs.every((i) => i.right <= mainAi.boxRight + 1 && i.left >= mainAi.boxLeft - 1),
    'R1g 桌面链接图不超气泡左右边界', JSON.stringify(mainAi && mainAi.imgs));

  // 桌面截图：真实聊天界面（消息气泡 + 时间 + 输入区）
  await dp.evaluate(() => {
    const c = document.getElementById('chat');
    if (c) c.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  await sleep(300);
  await dp.screenshot({ path: join(SHOTS_DIR, 'desktop-chat-link-image.png') });

  /* ── 桌面：实时流式消息（WS 帧注入真聊天管线，非历史回放） ── */
  const LIVE_MD = [
    '实时流式消息里的链接图：',
    '',
    '[实时说明](https://img.test/pic.png)',
    '',
    'https://img.test/bare.png',
  ].join('\n');
  const beforeLiveRows = D.rows.length;
  if (desktop.wsRoute) {
    desktop.wsRoute.send(JSON.stringify({ type: 'thinking', sessionId: SID }));
    await sleep(150);
    desktop.wsRoute.send(JSON.stringify({ type: 'textDelta', sessionId: SID, delta: LIVE_MD }));
    await sleep(300);
    desktop.wsRoute.send(JSON.stringify({ type: 'textDone', sessionId: SID, model: 'mock-model', durationMs: 1100 }));
    desktop.wsRoute.send(JSON.stringify({ type: 'done', sessionId: SID, model: 'mock-model' }));
  }
  await dp.waitForFunction((n) => {
    const rows = [...document.querySelectorAll('#chat .row.ai')];
    const last = rows[rows.length - 1];
    const imgs = last ? [...last.querySelectorAll('img.nf-md-link-img')] : [];
    return document.querySelectorAll('#chat .row').length > n
      && imgs.length >= 2 && imgs.every((i) => i.complete && i.naturalWidth > 0)
      && !!last.querySelector('.nf-md-figure');
  }, beforeLiveRows, { timeout: 15000 }).catch(() => {});
  await sleep(500);
  const L = await readChat(dp);
  const liveAi = L.rows[L.rows.length - 1];
  ok(L.rows.length === beforeLiveRows + 1
    && liveAi && /(?:^|\s)row ai(?:\s|$)/.test(liveAi.cls)
    && liveAi.bubbleCls.includes('bubble ai')
    && /\d{1,2}:\d{2}/.test(liveAi.footer)
    && liveAi.figures.length === 2
    && liveAi.figures.map((f) => f.caption).join('|') === '实时说明|'
    && liveAi.imgs.filter((i) => i.nw > 0 && i.linkImg).length === 2,
    'R2 实时 WS 流（textDelta→textDone→done）终态在 #chat 出新气泡：figure+图注+裸图+footer',
    JSON.stringify({ rows: L.rows.length, last: liveAi && { cls: liveAi.cls, footer: liveAi.footer, figures: liveAi.figures, imgs: liveAi.imgs } }));
  await dp.evaluate(() => {
    const c = document.getElementById('chat');
    if (c) c.scrollTop = c.scrollHeight;
  });
  await sleep(300);
  await dp.screenshot({ path: join(SHOTS_DIR, 'desktop-chat-link-image-live.png') });

  const realConsoleErrors = desktop.consoleErrors.filter((m) => !/Failed to load resource|resource load failed/.test(m));
  ok(desktop.pageErrors.length === 0, 'R3 桌面真实聊天零 pageerror', desktop.pageErrors.join(' | '));
  ok(realConsoleErrors.length === 0, 'R3b 桌面真实聊天零 console error（除坏图 415 资源失败）', realConsoleErrors.join(' | '));

  /* ── 手机（390×844）：真实聊天根页（dockTo('chat')），历史消息流 ── */
  const mobile = await bootRealChat(browser, { name: 'mobile', viewport: { width: 390, height: 844 }, mobile: true, history: HISTORY_MOBILE, expectFallback: false });
  const mp = mobile.page;
  const M = await readChat(mp);
  const mAiRows = M.rows.filter((r) => /(?:^|\s)row ai(?:\s|$)/.test(r.cls));
  const mUserRows = M.rows.filter((r) => /(?:^|\s)row user(?:\s|$)/.test(r.cls));
  const mMainAi = mAiRows.find((r) => r.text.includes('真实聊天消息里的链接图片')) || null;
  const mFigCap = mMainAi ? mMainAi.figures.find((f) => f.caption === '说明') : null;
  const mFigBare = mMainAi ? mMainAi.figures.find((f) => f.caption === '' && /bare\.png/.test(f.html)) : null;
  const mInline = mMainAi ? mMainAi.imgs.find((i) => i.inline && i.alt === '行内小图') : null;

  ok(M.mobileLayer && M.mobileTop === 'chat' && M.chatVisible && M.inputVisible && M.dockVisible
    && mUserRows.length >= 2 && mAiRows.length >= 1
    && mUserRows.every((r) => r.bubbleCls.includes('bubble user') && /\d{1,2}:\d{2}/.test(r.footer))
    && mAiRows.every((r) => r.bubbleCls.includes('bubble ai') && /\d{1,2}:\d{2}/.test(r.footer)),
    'R4 手机真实聊天界面：dockTo(chat) 后 #chat/.bubble/时间 footer/输入区/dock 均在',
    JSON.stringify({ top: M.mobileTop, chat: M.chatRect, input: M.inputVisible, dock: M.dockVisible, footers: M.rows.map((r) => r.footer) }));

  ok(!!mFigCap && mFigCap.imgNw > 0 && mFigCap.imgAlt === '说明'
    && !!mFigBare && mFigBare.imgNw > 0 && mFigBare.imgAlt === ''
    && !!mInline && mInline.nw > 0 && mInline.inline && mInline.w < mMainAi.boxW,
    'R4b 手机真实聊天消息：figure+图注、裸 URL figure、行内小图均真出图',
    JSON.stringify({ mFigCap, mFigBare, mInline }));

  ok(!!mMainAi && mMainAi.imgs.every((i) => i.right <= M.innerWidth + 1 && i.left >= -1)
    && mMainAi.figures.every((f) => f.right <= M.innerWidth + 1 && f.left >= -1)
    && M.scrollWidth <= M.innerWidth + 1,
    'R4c 手机真实聊天：图/图注不超视口、无横向溢出',
    JSON.stringify({ innerWidth: M.innerWidth, scrollWidth: M.scrollWidth, box: mMainAi && { left: mMainAi.boxLeft, right: mMainAi.boxRight }, imgs: mMainAi && mMainAi.imgs }));

  // 手机截图：真实聊天界面（顶部返回/会话头、气泡、时间、输入区、底部 dock）
  await mp.evaluate(() => {
    const c = document.getElementById('chat');
    if (c) c.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  await sleep(400);
  await mp.screenshot({ path: join(SHOTS_DIR, 'mobile-chat-link-image.png') });

  const mRealConsoleErrors = mobile.consoleErrors.filter((m) => !/Failed to load resource|resource load failed/.test(m));
  ok(mobile.pageErrors.length === 0 && mRealConsoleErrors.length === 0,
    'R5 手机真实聊天零 pageerror / 零非预期 console error',
    JSON.stringify({ pageErrors: mobile.pageErrors, consoleErrors: mRealConsoleErrors }));

  writeFileSync(join(SHOTS_DIR, 'chat-face-readings.json'), JSON.stringify({
    desktop: D, live: { rowsBefore: beforeLiveRows, last: liveAi, all: L.rows.slice(-1) },
    mobile: M, proxyReqs, pageReqCount: pageReqs.length, outboundHosts: outbound.map((r) => r.host),
    pageErrors: { desktop: desktop.pageErrors, mobile: mobile.pageErrors },
    consoleErrors: { desktop: desktop.consoleErrors, mobile: mobile.consoleErrors },
  }, null, 2));

  await desktop.ctx.close();
  await mobile.ctx.close();
} finally {
  await browser.close();
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAIL`);
process.exit(failed === 0 ? 0 : 1);
