#!/usr/bin/env node
// mixed-attachment-footer.spec.mjs — 混合交付组 footer 重复批验收（2026-11-28）
//
// 报障（作者手机 Web 控制台截图）：**同一次** Pop 交付（两张 PNG + 一份 MD，回执
// displayed media=2 files=1）下出现**两条完全相同**的 `12:43 AM | 下载 | 引用`
// 工具栏。不是工具调用重复、不是重复附件消息 —— 是同一条交付行里媒体组与文件组
// 各自生成了一套 footer 信息条（结构面：popArtifacts.js 每文件 `.pop-file-unit`
// 内一枚 footer + 行级一枚 footer）。
//
// 🔴 口径修订（作者令 2026-12-12 21:48「你一次pop多个文件 每个文件都应该有footer」）：
// 本套件原判据「一条交付行只显示一套时间/操作」被作者令修订为「**每一件**都有自己的
// footer」。那次报障的实证是 N 条**完全相同**的工具栏（同 ts + 同款键）——修订后两条
// 防线让重复不复现：逐件 footer 不带时间档（基座 chatItem.stackCardFooter）、行末只留
// 时间档一枚信息条。SFP-REQ-001 的叠卡分态语义按**块**成立（合起 = 块级 ZIP + 星标，
// 展开 = 每卡自己的 footer）。
//   T1 混合组（MD+图+图）合起态 = 文件件自己的 footer（下载+收藏+引用）+ 叠卡块级键
//      （ZIP + 星标）+ 行信息条只留时间档（ts = 该交付）；无并排同款操作条。
//   T2 逐件绑定：文件件下载 = 该件文件名 + 字节；文件件引用只带该件；行级引用覆盖
//      整组三件；叠卡块级 ZIP 只含本块媒体件；文件卡可点开（workspace-open-item）。
//   T3 负控（不按时间戳粗暴去重）：两个**不同** Pop 交付各自结构正确且 data-ts 各自
//      正确；相邻普通文本消息 footer 正常；仅媒体组、单件组（逐字保留改前形态）、
//      两文件组各自符合本批口径。
//   T4 live 腿：ws 推真 toolEnd 帧 → 原位直出同一结构（与历史态同构）。
//   T5 刷新回放腿：live 行入历史后 reload → 重放腿同结构（ts 各自不变）。
//   T6 零 console error（资源 404 / RO 噪声过滤）。
//
// 数据面 = 自包含 harness（route 静态文件 + WS getHistory 夹具 + nf-ticket mock
// + ws toolEnd 帧注入），零后端、零 sbt。Run: node tests/mixed-attachment-footer.spec.mjs
//   PHASE=before → 改前取证（重复面预期红）。截图落 MAF_OUT_DIR/shots。
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { deflateSync, crc32 as zlibCrc32 } from 'node:zlib';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { installTicketMock, ticketGuard } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const PHASE = process.env.PHASE === 'before' ? 'before' : 'after';
const TS = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
const OUT = process.env.MAF_OUT_DIR || join(HERE, '..', 'evidence', `${TS}_mixed-attachment-footer-${PHASE}`);
const SHOTS = join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};
const SID = 'mixed-attachment-footer-root';
const ORIGIN = 'http://localhost:8899';

let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

const consoleErrors = [];
const NOISE = /Failed to load resource|fetching the script|ResizeObserver loop completed/i;
const watchErrors = (page) => {
  page.on('pageerror', (e) => { if (!NOISE.test(e.message)) consoleErrors.push(`pageerror: ${e.message}`); });
  page.on('console', (m) => { if (m.type() === 'error' && !NOISE.test(m.text())) consoleErrors.push(`console.error: ${m.text()}`); });
};

/* ── 夹具字节 ─────────────────────────────────────────────────────────── */

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlibCrc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function makeSolidPng(w, h, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * stride + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
const PNG_ONE = makeSolidPng(96, 64, [30, 100, 220]);
const PNG_TWO = makeSolidPng(96, 64, [220, 90, 40]);
const MD_DOC = Buffer.from('# Agent-shell 持久化调研\n\n' + 'x'.repeat(18 * 1024) + '\n', 'utf8');
const CSV_BYTES = Buffer.from('k,v\n1,2\n', 'utf8');

const P_MD = '/tmp/mixed-footer/Agent-shell持久化调研报告.md';
const P_IMG1 = '/tmp/mixed-footer/stand-states-01.png';
const P_IMG2 = '/tmp/mixed-footer/stand-states-02.png';
const P_CSV = '/tmp/mixed-footer/metrics.csv';
const P_OTHER = '/tmp/mixed-footer/other.md';

const popPayload = (items) => '___POP_JSON___' + JSON.stringify({
  fileRefs: { inlined: 0, referenced: items.length, failed: 0, omitted: 0 },
  warnings: [], notes: [], items,
});

// 作者实况路径顺序：MD、图1、图2（同一 Pop 一次调用）。
const MIXED_ITEMS = [
  { kind: 'file', name: 'Agent-shell持久化调研报告.md', path: P_MD, size: MD_DOC.length, ext: 'md' },
  { kind: 'image', name: 'stand-states-01.png', path: P_IMG1, size: PNG_ONE.length, ext: 'png' },
  { kind: 'image', name: 'stand-states-02.png', path: P_IMG2, size: PNG_TWO.length, ext: 'png' },
];
const MEDIA_ITEMS = [
  { kind: 'image', name: 'stand-states-01.png', path: P_IMG1, size: PNG_ONE.length, ext: 'png' },
  { kind: 'image', name: 'stand-states-02.png', path: P_IMG2, size: PNG_TWO.length, ext: 'png' },
];
const FILE_ITEMS = [{ kind: 'file', name: 'metrics.csv', path: P_CSV, size: CSV_BYTES.length, ext: 'csv' }];
const FILES2_ITEMS = [
  { kind: 'file', name: 'metrics.csv', path: P_CSV, size: CSV_BYTES.length, ext: 'csv' },
  { kind: 'file', name: 'other.md', path: P_OTHER, size: MD_DOC.length, ext: 'md' },
];

const now = Date.now();
const T_USERMIX = now - 660_000;   // 同形体面对照：作者自己发的同一批附件
const T_TEXT = now - 600_000;
const T_MIXED = now - 420_000;
const T_MIXED2 = now - 300_000;   // 负控：另一个 Pop（自己 ts）
const T_MEDIA = now - 180_000;
const T_FILE = now - 120_000;
const T_FILES2 = now - 60_000;

const HISTORY = () => ([
  { type: 'ai', text: '相邻普通消息：它的 footer 不受影响。', timestamp: T_TEXT },
  {
    // 同形体面对照（作者自己发的同一批附件）：`.row.user-media` 一直是「整套一枚
    // footer + 卡上单件引用键」，Pop 交付行本批与它对齐——两面同形才不会再漂。
    type: 'user', text: '', timestamp: T_USERMIX, injected: false,
    attachments: [
      { name: 'Agent-shell持久化调研报告.md', type: 'file', path: P_MD },
      { name: 'stand-states-01.png', type: 'image', path: P_IMG1 },
      { name: 'stand-states-02.png', type: 'image', path: P_IMG2 },
    ],
  },
  { type: 'tool', label: 'Pop("混合交付")', summary: '3 items delivered', isError: false, timestamp: T_MIXED, content: popPayload(MIXED_ITEMS) },
  { type: 'tool', label: 'Pop("又一次交付")', summary: '2 items delivered', isError: false, timestamp: T_MIXED2, content: popPayload(FILES2_ITEMS) },
  { type: 'tool', label: 'Pop("仅媒体")', summary: '2 images delivered', isError: false, timestamp: T_MEDIA, content: popPayload(MEDIA_ITEMS) },
  { type: 'tool', label: 'Pop("仅文件")', summary: '1 file delivered', isError: false, timestamp: T_FILE, content: popPayload(FILE_ITEMS) },
  { type: 'tool', label: 'Pop("两文件")', summary: '2 files delivered', isError: false, timestamp: T_FILES2, content: popPayload(FILES2_ITEMS) },
]);

/* ── boot ─────────────────────────────────────────────────────────────── */

async function boot(width, height, scheme) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 2,
    hasTouch: width <= 768, acceptDownloads: true, locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  watchErrors(page);
  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('stand_input_history', '[]');
    localStorage.setItem('stand_sw', '0');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => new Promise(() => {}), configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
  });
  const dlCounts = { file: 0 };
  // 刷新回放腿：live 帧入历史后 reload 时由 /ws getHistory 夹具回放。
  const liveHistory = [];
  await page.route('**/*', (route) => {
    if (!/^https?:/i.test(route.request().url())) return route.continue();
    let p = decodeURIComponent(new URL(route.request().url()).pathname);
    if (p === '/') p = '/index.html';
    if (p.startsWith('/api/')) {
      if (p.startsWith('/api/nf-file')) {
        return ticketGuard(route).then((guarded) => {
          if (guarded) return;
          dlCounts.file += 1;
          const path = new URL(route.request().url()).searchParams.get('path') || '';
          const body = path === P_IMG1 ? PNG_ONE : path === P_IMG2 ? PNG_TWO
            : path === P_CSV ? CSV_BYTES : path === P_MD || path === P_OTHER ? MD_DOC : Buffer.from('x');
          return route.fulfill({ status: 200, contentType: 'application/octet-stream', body });
        });
      }
      if (p === '/api/sessions') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], activeId: SID }) });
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
  await installTicketMock(page);
  await page.routeWebSocket(/\/ws/, (ws) => {
    const sendConfig = () => ws.send(JSON.stringify({ type: 'configData', config: '{}', configured: true, onboarding: 'done' }));
    const sendSessions = () => ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
    sendConfig();
    sendSessions();
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getConfig') sendConfig();
      else if (m.type === 'getSessions' || m.type === 'listSessions') sendSessions();
      else if (m.type === 'getHistory') {
        const msgs = HISTORY().concat(liveHistory);
        // requestId 契约（chat/historyPagination.matchHistoryResponse）：应答必须带回
        // 这一次请求的 requestId，否则被当迟到帧丢弃（零行；harness 曾因此静默空跑）。
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: msgs, hasMore: false, offset: 0 }));
      } else if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      else if (m.type === 'toolEnd') {
        liveHistory.push({
          type: 'tool', label: m.label, summary: m.summary, isError: false,
          timestamp: Date.now(), content: m.content,
        });
        ws.send(raw);
      }
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(async (rootSid) => {
    const s = (await import('/js/state.js')).default;
    return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
  }, SID, { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll('#chat .row.pop-artifact').length >= 5, null, { timeout: 20000 });
  await page.waitForTimeout(600);
  return { page, browser, dlCounts, liveHistory };
}

/* ── 行清点（结构面；判据是 DOM 结构与动作绑定，不是源码措辞）──────────────
 * 逐件 footer 批（作者令 2026-12-12 21:48「你一次pop多个文件 每个文件都应该有footer」）
 * 修订了本套件原口径（mixed-attachment-footer 批 2026-11-28「一条交付行只显示一套
 * 时间/操作」）：那次报障的实证是 N 条**完全相同**的工具栏（同 ts + 同款键），本批
 * 两条防线让重复不复现——逐件 footer **不带时间档**（基座 chatItem.stackCardFooter），
 * 行末只留**时间档一枚**信息条。所以现在的判据是：
 *   · 每件（文件卡 / 独立媒体块）= 自己的 footer（下载+收藏+引用）；
 *   · 叠卡在场（合起态可见块）= 该块的**卡区条**就是这行唯一操作行：**时间 + ZIP +
 *     星标 + 引用**（作者令 2026-12-13 19:47「把时间并进叠卡条，去掉多余时间行」，
 *     与用户发送的叠卡单行逐字同形）——行末**零**孤立时间条，全行时间节点恒为 1；
 *   · 无叠卡的多件组 = 行信息条只留时间档一枚（无整组下载/收藏操作条）；
 *   · 单件交付组逐字保留改前形态（行 footer = 时间+下载+收藏+引用，零逐件单元）。 */
const rowsCensus = (page) => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#chat .row.pop-artifact:not(.user)'));
  const rect = (n) => { const r = n.getBoundingClientRect(); return { y: Math.round(r.top), h: Math.round(r.height) }; };
  const visible = (n) => { const r = n.getBoundingClientRect(); const c = getComputedStyle(n); return r.height > 0 && r.width > 0 && c.display !== 'none' && c.visibility !== 'hidden'; };
  return rows.map((r) => {
    const bar = r.querySelector(':scope > .duration-badge');
    // 行时间节点：读「行里有没有时间」，不看它在哪一层——叠卡行的时间按作者令挂在
    // 卡区条内（合起态单行），展开态同一节点搬到行末时间条（节点搬迁，绝不复制）。
    // 逐件 footer 不带时间档 ⇒ 行内唯一时间节点必属本交付行。
    const rowTimeEl = r.querySelector('.duration-badge .duration-badge-time, .duration-badge [data-ts]');
    const timeEl = rowTimeEl;
    const units = Array.from(r.querySelectorAll('.pop-item-unit')).map((u) => {
      const card = u.querySelector('.file-card, .pop-media-flat');
      const f = u.querySelector(':scope > .duration-badge');
      return {
        path: u.dataset.nfItemPath || '',
        kind: u.querySelector('.file-card') ? 'file' : 'media',
        dl: !!(f && f.querySelector('.msg-dl')),
        fav: !!(f && f.querySelector('.msg-fav')),
        quote: !!(f && f.querySelector('.msg-quote-item-btn')),
        insideUnit: !!f && f.parentElement === u,
        belowCard: !!f && !!card && rect(f).y >= rect(card).y + rect(card).h - 2,
      };
    });
    const blockFooter = r.querySelector('.pop-group > .duration-badge');
    return {
      ts: timeEl ? (timeEl.getAttribute('data-ts') || '') : '',
      msgId: r.dataset.msgId || '',
      cards: r.querySelectorAll('.file-card').length,
      stacks: r.querySelectorAll('.pop-stack-area').length,
      units,
      unitCount: units.length,
      timeCount: Array.from(r.querySelectorAll('.duration-badge')).filter((b) => b.querySelector('.duration-badge-time, [data-ts]')).length,
      // 行末孤立时间条（`:scope > .duration-badge`）条数：叠卡行按作者令 = 0。
      barCount: Array.from(r.querySelectorAll(':scope > .duration-badge')).filter((b) => b.getBoundingClientRect().height > 0).length,
      bar: {
        visible: !!bar && visible(bar),
        time: !!timeEl,
        dl: !!(bar && bar.querySelector('.msg-dl')),
        fav: !!(bar && bar.querySelector('.msg-fav')),
        quote: !!(bar && bar.querySelector('.msg-quote-btn')),
      },
      stackBlock: blockFooter ? {
        visible: visible(blockFooter),
        zip: !!blockFooter.querySelector('.msg-group-dl'),
        fav: !!blockFooter.querySelector('.msg-fav'),
        // 作者令 2026-12-13 19:47：时间档并入卡区条 ⇒ 该条即单行「时间 + ⭳ ☆ ❞」。
        time: !!blockFooter.querySelector('.duration-badge-time, [data-ts]'),
        quote: !!blockFooter.querySelector('.msg-quote-btn, .msg-quote-item-btn'),
        kids: Array.from(blockFooter.children).map((n) => n.className || n.tagName),
      } : null,
      expandedCardFooters: Array.from(r.querySelectorAll('.pop-expanded-card > .pop-item-footer')).filter(visible).length,
      cardQuoteInCard: r.querySelectorAll('.file-card .msg-quote-item-btn').length,
    };
  });
});

const rowByTs = (rows, ts) => rows.find((r) => r.ts === String(ts)) || null;

/** 逐件 footer 硬断言（T1/T3/T4/T5 共用）：每件一枚自己的 footer，归属正确。 */
function assertItemFooters(tag, row, expect, label) {
  const present = !!row;
  ok(`${tag} ${label}：逐件单元数 = ${expect.length}（件件有自己的 footer）`,
    present && row.unitCount === expect.length,
    present ? `units=${row.unitCount} paths=${JSON.stringify(row.units.map((u) => u.path))}` : 'row missing');
  if (!present) return;
  expect.forEach((e, i) => {
    const u = row.units[i] || {};
    ok(`${tag} ${label}#${i + 1}「${e.name}」有自己的 footer（下载+收藏+引用、归属该件）`,
      u.path === e.path && u.kind === e.kind && u.dl && u.fav && u.quote && u.insideUnit && u.belowCard,
      JSON.stringify(u));
  });
}

/** 无叠卡的多件组：行信息条 = 时间档一枚（不挂整组操作条；时间档 = 该交付 ts）。
 *  叠卡在场的行改走 assertStackMergedBar（时间并进卡区叠卡条，作者令 2026-12-13 19:47）。 */
function assertTimeOnlyBar(tag, row, ts, label) {
  ok(`${tag} ${label}：行信息条只留时间档（无整组下载/收藏操作条）`,
    !!row && row.bar.visible && row.bar.time && !row.bar.dl && !row.bar.fav, JSON.stringify(row && row.bar));
  ok(`${tag} ${label}：行信息条时间档 = 该交付 ts`, !!row && row.ts === String(ts), row ? row.ts : 'row missing');
  ok(`${tag} ${label}：行内时间档唯一（不重复生成）`, !!row && row.timeCount === 1, row ? `timeCount=${row.timeCount}` : 'row missing');
  ok(`${tag} ${label}：每件只一枚自己的 footer（无并排同款操作条）`,
    !!row && row.units.every((u) => u.insideUnit), row ? JSON.stringify(row.units.map((u) => u.insideUnit)) : 'row missing');
}

/** 叠卡行（作者令 2026-12-13 19:47）= 卡区叠卡条单行：时间 + ZIP + 星标 + 引用，
 *  行末**零**孤立时间条、全行时间节点恒为 1（与用户发送的叠卡单行逐字同形）。 */
function assertStackMergedBar(tag, row, ts, label) {
  ok(`${tag} ${label}：卡区叠卡条 = 单行（时间 + 整组下载 + 星标 + 引用入口）`,
    !!row && !!row.stackBlock && row.stackBlock.visible && row.stackBlock.time
      && row.stackBlock.zip && row.stackBlock.fav && row.stackBlock.quote,
    JSON.stringify(row && row.stackBlock));
  ok(`${tag} ${label}：叠卡条时间档 = 该交付 ts`, !!row && row.ts === String(ts), row ? `ts=${row.ts}` : 'row missing');
  ok(`${tag} ${label}：行末零孤立时间条（时间已并入卡区条，不另出一行）`,
    !!row && row.barCount === 0, row ? `barCount=${row.barCount}` : 'row missing');
  ok(`${tag} ${label}：全行时间节点恒为 1（不重复、不累加）`,
    !!row && row.timeCount === 1, row ? `timeCount=${row.timeCount}` : 'row missing');
  ok(`${tag} ${label}：每件只一枚自己的 footer（无并排同款操作条）`,
    !!row && row.units.every((u) => u.insideUnit), row ? JSON.stringify(row.units.map((u) => u.insideUnit)) : 'row missing');
}

/** 手机层：dock 根页是消息列表（body.mf-page-open ⇒ 面板覆盖聊天面、指针被拦）。
 *  经产品自身导航进聊天页（pushPage('chat') = 用户点会话同一入口）。 */
async function focusChat(page) {
  if (await page.evaluate(() => document.body.classList.contains('mf-page-open'))) {
    await page.evaluate(async () => { (await import('/js/mobile/navController.js')).pushPage('chat'); });
    await page.waitForTimeout(350);
  }
}

/* ── 用例 ─────────────────────────────────────────────────────────────── */

const VIEWS = [
  ['phone-dark', 375, 812, 'dark'],
  ['phone-light', 375, 812, 'light'],
  ['desktop-dark', 1280, 900, 'dark'],
];

for (const [viewName, w, h, scheme] of VIEWS) {
  console.log(`\n── ${viewName} (${w}x${h} ${scheme}) phase=${PHASE} ─────────────`);
  const { page, browser, dlCounts, liveHistory } = await boot(w, h, scheme);
  await focusChat(page);

  // ── T1 混合组（MD 文件 + 两张图折叠叠卡）：逐件 footer + 块级键 + 时间档行条 ──
  let census = await rowsCensus(page);
  writeFileSync(join(OUT, `census-${viewName}-${PHASE}.json`), JSON.stringify(census, null, 2));
  const mixed = census.find((r) => r.cards === 1 && r.stacks === 1);
  ok(`${viewName} 混合组行在场（MD 文件卡 + 叠卡同组）`, !!mixed, `rows=${census.length}`);
  if (mixed) {
    assertItemFooters(viewName, mixed, [{ kind: 'file', path: P_MD, name: 'Agent-shell持久化调研报告.md' }], '混合组');
    // 叠卡在场 ⇒ 时间已并进卡区叠卡条（作者令 2026-12-13 19:47），行末不再另出时间条。
    assertStackMergedBar(viewName, mixed, T_MIXED, '混合组');
    ok(`${viewName} 混合组：叠卡合起态块级键（ZIP + 星标）在叠卡本体下方`,
      !!mixed.stackBlock && mixed.stackBlock.visible && mixed.stackBlock.zip && mixed.stackBlock.fav,
      JSON.stringify(mixed.stackBlock));
  }

  // ── T2 逐件动作绑定：下载/引用只作用于该件 ──────────────────────────────
  const mixedLoc = page.locator('#chat .row.pop-artifact:not(.user)').filter({ has: page.locator('.pop-stack-area') }).filter({ has: page.locator('.file-card') }).first();
  ok(`${viewName} 混合组定位到 1 行`, (await mixedLoc.count()) === 1, `count=${await mixedLoc.count()}`);

  /** 点一件 footer 钮（逐件绑定判据的执行腿）。判据 = 「这个钮指向哪一件」，由下载
   *  文件名/字节、引用附件名、收藏 path 逐条证；像素命中不是本判据（13px 图标钮在
   *  移动仿真下命中测试会被同帧重排干扰），触控热区由 check:mobile-touch-target 门禁
   *  + 本套件几何断言覆盖。 */
  const clickTarget = async (loc) => {
    await page.waitForFunction(() => {
      const stack = document.querySelector('.nebflow-toast-stack');
      if (!stack) return true;
      return stack.childElementCount === 0 || stack.getBoundingClientRect().height === 0;
    }, null, { timeout: 8000 }).catch(() => {});
    await loc.first().evaluate((el) => { el.scrollIntoView({ block: 'center', inline: 'center' }); el.click(); });
  };

  // 文件：下载真落盘（字节 = 该 md 夹具，绝不串到叠卡图片）
  {
    const fileDl = mixedLoc.locator(`.pop-item-unit[data-nf-item-path="${P_MD}"] > .duration-badge .msg-dl`);
    if (await fileDl.count()) {
      const dlPromise = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
      await clickTarget(fileDl);
      const dl = await dlPromise;
      if (dl) {
        const tmp = join(SHOTS, `.dl-mixed-file-${viewName}`);
        await dl.saveAs(tmp);
        const bytes = readFileSync(tmp);
        ok(`${viewName} 文件件下载 = 该件文件名 + 字节（不串项）`,
          dl.suggestedFilename() === 'Agent-shell持久化调研报告.md' && bytes.equals(MD_DOC),
          `${dl.suggestedFilename()} ${bytes.length}B/${MD_DOC.length}B`);
      } else {
        ok(`${viewName} 文件件下载键真落盘`, false, 'no download event');
      }
    } else {
      ok(`${viewName} 文件件逐件下载键在场（改前验红面）`, false, 'no .msg-dl in file unit footer');
    }
  }

  // 叠卡引用入口仍在（作用域 = 整组三件）：叠卡引用入口对齐批 2026-12-13（作者令
  // 「助手叠卡视角要有引用按钮，与用户侧对齐」）把挂点从行末信息条下移到**卡区块级
  // 动作条**（与用户媒体行同一挂点 mountQuoteFooterButton、同一枚组件）——行末信息条
  // 只剩时间档（零重复入口）。
  await clickTarget(mixedLoc.locator('.pop-group > .duration-badge .msg-quote-btn'));
  const groupQuote = await page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    const q = s.getActiveView().pendingAttachments.filter((a) => a.refType === 'chat-message').at(-1);
    return (q && q.content && q.content.attachments ? q.content.attachments : []).map((a) => a.name);
  });
  // 行信息条的引用钮 = 叠卡「当前张」口径（单张引用批 2026-11-02 作者令：footer 入口
  // 按当前 front 取该张；createMsgQuoteButton() 的既有语义，本批未动）。逐件引用另在
  // 各件自己的 footer（下一段）。所以这里断言：行条引用存在且指向当前张（front = 图 1）。
  ok(`${viewName} 叠卡块级条引用钮指向叠卡当前张（既有单张口径，未串到别的件）`,
    Array.isArray(groupQuote) && groupQuote.length === 1 && groupQuote[0] === 'stand-states-01.png', JSON.stringify(groupQuote));
  await page.evaluate(async () => { (await import('/js/msgQuote.js')).clearQuote(); });

  // 逐件引用：文件件只带该件（绝不串项）——本批的核心判据
  {
    const fileQuote = mixedLoc.locator(`.pop-item-unit[data-nf-item-path="${P_MD}"] > .duration-badge .msg-quote-item-btn`);
    if (await fileQuote.count()) {
      await clickTarget(fileQuote);
      const names = await page.evaluate(async () => {
        const s = (await import('/js/state.js')).default;
        const q = s.getActiveView().pendingAttachments.filter((a) => a.refType === 'chat-message').at(-1);
        return (q && q.content && q.content.attachments ? q.content.attachments : []).map((a) => a.name);
      });
      ok(`${viewName} 文件件引用只带该件（绝不串项）`,
        Array.isArray(names) && names.length === 1 && names[0] === 'Agent-shell持久化调研报告.md', JSON.stringify(names));
      await page.evaluate(async () => { (await import('/js/msgQuote.js')).clearQuote(); });
    } else {
      ok(`${viewName} 文件件逐件引用键在场（改前验红面）`, false, 'no .msg-quote-item-btn in file unit footer');
    }
    ok(`${viewName} 文件卡面上零引用图标（引用入口只在 footer）`,
      (await mixedLoc.locator('.file-card .msg-quote-item-btn').count()) === 0);
  }

  // 叠卡块级 ZIP：作用域 = 本块媒体件（不含同组文件件）
  if (scheme === 'dark') {
    const zipBtn = mixedLoc.locator('.pop-group > .duration-badge .msg-group-dl');
    if (await zipBtn.count()) {
      const zipWait = page.waitForEvent('download').catch(() => null);
      await clickTarget(zipBtn);
      const zip = await zipWait;
      if (zip) {
        const zipPath = join(SHOTS, `.mixed-${viewName}.zip`);
        await zip.saveAs(zipPath);
        const names = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).trim().split('\n').sort();
        const expected = ['stand-states-01.png', 'stand-states-02.png'];
        ok(`${viewName} 叠卡块级 ZIP 只含本块媒体件（不含同组文件件）`,
          zip.suggestedFilename() === 'attachments.zip' && JSON.stringify(names) === JSON.stringify(expected)
            && expected.every((n) => execFileSync('unzip', ['-p', zipPath, n]).equals(n === expected[0] ? PNG_ONE : PNG_TWO)),
          JSON.stringify(names));
      } else {
        ok(`${viewName} 叠卡块级 ZIP 真落盘`, false, 'no download event');
      }
    } else {
      ok(`${viewName} 叠卡块级 ZIP 键在场（改前验红面）`, false, 'no .msg-group-dl');
    }
  }

  // 文件卡实点打开对应文档（打开能力仍是 item 的）
  await page.evaluate(() => { window.__opens = []; window.addEventListener('workspace-open-item', (e) => window.__opens.push(e.detail)); });
  await mixedLoc.locator('.file-card').first().evaluate((el) => el.click());
  await page.waitForTimeout(500);
  const opened = await page.evaluate(() => (window.__opens.at(-1) || {}).absPath || '');
  ok(`${viewName} 文件卡实点打开对应文档`, opened === P_MD, `got=${opened}`);
  await focusChat(page);

  // 展开态：块级键退场，每张媒体卡各带自己的下载键；文件件 footer 不受影响
  const pill = mixedLoc.locator('.pop-stack-area .pill').first();
  ok(`${viewName} 叠卡「展开 2」键在场`, (await pill.count()) === 1);
  await pill.click();
  await page.waitForTimeout(500);
  const expanded = await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('#chat .row.pop-artifact:not(.user)'))
      .find((r) => r.querySelector('.pop-stack-area') && r.querySelector('.file-card'));
    if (!row) return null;
    const block = row.querySelector('.pop-group > .duration-badge');
    const vis = (n) => { const r = n.getBoundingClientRect(); return r.height > 0 && r.width > 0; };
    return {
      blockVisible: !!block && vis(block),
      cardFooters: Array.from(row.querySelectorAll('.pop-expanded-card > .pop-item-footer')).filter(vis).length,
      fileUnitFooter: Array.from(row.querySelectorAll('.pop-item-unit > .duration-badge')).filter(vis).length,
      rowBadges: row.querySelectorAll(':scope > .duration-badge').length,
      // 展开态：整组条退场后时间**不丢**（同一节点搬到行末条），全行仍恒为 1 枚。
      timeNodes: row.querySelectorAll('.duration-badge-time, .duration-badge [data-ts]').length,
      rowTimeVisible: Array.from(row.querySelectorAll(':scope > .duration-badge')).filter(vis).length,
    };
  });
  ok(`${viewName} 展开后叠卡块级键退场`, !!expanded && expanded.blockVisible === false, JSON.stringify(expanded));
  ok(`${viewName} 展开后每张媒体卡各带自己的 footer（2 枚）`, !!expanded && expanded.cardFooters === 2, JSON.stringify(expanded));
  ok(`${viewName} 展开后文件件 footer 仍在（逐件归属不随叠卡分态改变）`, !!expanded && expanded.fileUnitFooter === 1, JSON.stringify(expanded));
  ok(`${viewName} 展开态未新增第二枚行级 footer`, !!expanded && expanded.rowBadges === 1, `rowBadges=${expanded && expanded.rowBadges}`);
  ok(`${viewName} 展开态时间不丢、全行时间节点仍为 1（同一节点搬到行末条，绝不复制）`,
    !!expanded && expanded.timeNodes === 1 && expanded.rowTimeVisible === 1,
    JSON.stringify({ timeNodes: expanded && expanded.timeNodes, rowTimeVisible: expanded && expanded.rowTimeVisible }));
  await mixedLoc.screenshot({ path: join(SHOTS, `mixed-expanded-${viewName}-${PHASE}.png`) }).catch(() => {});
  await pill.click();
  await page.waitForTimeout(450);
  await mixedLoc.screenshot({ path: join(SHOTS, `mixed-collapsed-${viewName}-${PHASE}.png`) }).catch(() => {});
  await page.evaluate(() => { const c = document.querySelector('#chat'); c.scrollTop = c.scrollHeight; });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, `chat-${viewName}-${PHASE}.png`), fullPage: false });

  // ── T3 负控：不同 Pop / 相邻普通消息 / 仅媒体 / 仅文件 / 两文件 ──
  census = await rowsCensus(page);
  const mixed2 = rowByTs(census, T_MIXED2);
  assertItemFooters(viewName, mixed2, [
    { kind: 'file', path: P_CSV, name: 'metrics.csv' },
    { kind: 'file', path: P_OTHER, name: 'other.md' },
  ], '另一个 Pop（两文件）');
  assertTimeOnlyBar(viewName, mixed2, T_MIXED2, '另一个 Pop（两文件）');
  ok(`${viewName} 负控：两 Pop ts 各自正确（不按时间戳去重）`,
    !!rowByTs(census, T_MIXED) && !!mixed2 && rowByTs(census, T_MIXED).ts !== mixed2.ts,
    `${rowByTs(census, T_MIXED) && rowByTs(census, T_MIXED).ts} vs ${mixed2 && mixed2.ts}`);

  const mediaRow = rowByTs(census, T_MEDIA);
  ok(`${viewName} 仅媒体组：叠卡块级键（ZIP + 星标）在叠卡下方`,
    !!mediaRow && mediaRow.stacks === 1 && !!mediaRow.stackBlock && mediaRow.stackBlock.zip && mediaRow.stackBlock.fav,
    JSON.stringify(mediaRow && mediaRow.stackBlock));
  assertStackMergedBar(viewName, mediaRow, T_MEDIA, '仅媒体组');

  const fileOnly = rowByTs(census, T_FILE);
  ok(`${viewName} 单件组逐字保留改前形态：行 footer = 时间+下载+收藏+引用、零逐件单元`,
    !!fileOnly && fileOnly.unitCount === 0 && fileOnly.bar.time && fileOnly.bar.dl && fileOnly.bar.fav && fileOnly.bar.quote,
    JSON.stringify(fileOnly && { units: fileOnly.unitCount, bar: fileOnly.bar }));

  const files2 = rowByTs(census, T_FILES2);
  assertItemFooters(viewName, files2, [
    { kind: 'file', path: P_CSV, name: 'metrics.csv' },
    { kind: 'file', path: P_OTHER, name: 'other.md' },
  ], '两文件 Pop');
  assertTimeOnlyBar(viewName, files2, T_FILES2, '两文件 Pop');

  // 相邻普通文本消息：footer 结构与时间档不受本批影响。
  const textFooter = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#chat .row'));
    const t = rows.find((r) => !r.classList.contains('pop-artifact') && (r.textContent || '').includes('相邻普通消息'));
    const badges = t ? Array.from(t.querySelectorAll('.duration-badge')) : [];
    return t ? { badges: badges.length, ts: (badges[0] && badges[0].querySelector('[data-ts]')?.getAttribute('data-ts')) || '' } : null;
  });
  ok(`${viewName} 相邻普通消息保留自有一枚 footer 且时间档正确`,
    !!textFooter && textFooter.badges === 1 && textFooter.ts === String(T_TEXT), JSON.stringify(textFooter));

  // 同形体面对照：用户自发媒体行（`.row.user-media`）**未随本批改动** —— 仍是
  // 「整套一枚 footer（时间+下载+引用）+ 文件卡 0 引用图标」，零逐件单元。
  const userRow = await page.evaluate(() => {
    const r = document.querySelector('#chat .row.user-media');
    if (!r) return null;
    const vis = Array.from(r.querySelectorAll('.duration-badge')).filter((b) => b.getBoundingClientRect().height > 0);
    return {
      visible: vis.length,
      ts: (vis[0] && vis[0].querySelector('[data-ts]')?.getAttribute('data-ts')) || '',
      hasDl: !!(vis[0] && vis[0].querySelector('.msg-dl')),
      hasQuote: !!(vis[0] && vis[0].querySelector('.msg-quote-btn, .msg-quote-item-btn')),
      cards: r.querySelectorAll('.file-card').length,
      cardQuote: r.querySelectorAll('.file-card .msg-quote-item-btn').length,
      stacks: r.querySelectorAll('.pop-stack-area').length,
      units: r.querySelectorAll('.pop-item-unit').length,
    };
  });
  ok(`${viewName} 同形体面：用户上传行保持改前形态（一枚 footer、零逐件单元）`,
    !!userRow && userRow.visible === 1 && userRow.ts === String(T_USERMIX) && userRow.hasDl && userRow.hasQuote
      && userRow.units === 0 && userRow.cards === 1 && userRow.stacks === 1 && userRow.cardQuote === 0, JSON.stringify(userRow));

  // ── T4 live 腿：ws toolEnd 帧 → 原位直出（与历史态同构同绑定）──────────────
  {
    const before = await page.evaluate(() => document.querySelectorAll('#chat .row.pop-artifact:not(.user)').length);
    await page.evaluate((payload) => import('/js/state.js').then(({ default: s }) => {
      s.ws.send(JSON.stringify({
        type: 'toolEnd', sessionId: 'mixed-attachment-footer-root',
        label: 'Pop("live 混合交付")', summary: '3 items delivered', isError: false,
        content: payload,
        input: JSON.stringify({ filePath: '/tmp/mixed-footer/live.md', title: 'live 混合交付' }),
      }));
    }), popPayload(MIXED_ITEMS));
    await page.waitForFunction((n) => document.querySelectorAll('#chat .row.pop-artifact:not(.user)').length > n, before, { timeout: 15000 });
    await page.waitForTimeout(900);
    const liveCensus = (await rowsCensus(page)).at(-1);
    assertItemFooters(viewName, liveCensus, [{ kind: 'file', path: P_MD, name: 'Agent-shell持久化调研报告.md' }], 'live 腿混合组');
    ok(`${viewName} live 腿：叠卡块级键（ZIP + 星标）在叠卡下方`,
      !!liveCensus && !!liveCensus.stackBlock && liveCensus.stackBlock.zip && liveCensus.stackBlock.fav, JSON.stringify(liveCensus && liveCensus.stackBlock));
    ok(`${viewName} live 腿：叠卡块级条 = 单行（时间 + ZIP + 星标 + 引用入口；行末零孤立时间条、时间节点唯一）`,
      !!liveCensus && !!liveCensus.stackBlock && liveCensus.stackBlock.visible && liveCensus.stackBlock.time
        && liveCensus.stackBlock.zip && liveCensus.stackBlock.fav && liveCensus.stackBlock.quote
        && liveCensus.barCount === 0 && liveCensus.timeCount === 1,
      JSON.stringify(liveCensus && { stack: liveCensus.stackBlock, barCount: liveCensus.barCount, timeCount: liveCensus.timeCount }));
    ok(`${viewName} live 腿时间档 ≈ 到达时刻`, !!liveCensus && Math.abs(Number(liveCensus.ts) - Date.now()) < 20000, liveCensus && liveCensus.ts);
    await page.evaluate(() => { const c = document.querySelector('#chat'); c.scrollTop = c.scrollHeight; });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `live-${viewName}-${PHASE}.png`), fullPage: false });
  }

  // ── T5 刷新回放腿（历史帧与 live 帧同构）────────────────────────────────
  {
    ok(`${viewName} live 帧已入回放夹具`, liveHistory.length >= 1, `n=${liveHistory.length}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(async (rootSid) => {
      const s = (await import('/js/state.js')).default;
      return s.activeSessionId === rootSid && s.ws && s.ws.readyState === 1;
    }, SID, { timeout: 20000 });
    await page.waitForFunction(() => document.querySelectorAll('#chat .row.pop-artifact').length >= 6, null, { timeout: 20000 });
    await page.waitForTimeout(900);
    await focusChat(page);
    const replay = await rowsCensus(page);
    writeFileSync(join(OUT, `census-replay-${viewName}-${PHASE}.json`), JSON.stringify(replay, null, 2));
    const replayMixed = replay.filter((r) => r.cards === 1 && r.stacks === 1);
    ok(`${viewName} 回放腿混合组行数 = 2（历史 1 + live 回放 1）`, replayMixed.length === 2, `got=${replayMixed.length}`);
    replayMixed.forEach((r, i) => assertItemFooters(viewName, r, [{ kind: 'file', path: P_MD, name: 'Agent-shell持久化调研报告.md' }], `回放腿混合组#${i + 1}`));
    ok(`${viewName} 回放腿两行 ts 各自保留（历史 ts / live 到达 ts）`,
      replayMixed.length === 2 && replayMixed[0].ts !== replayMixed[1].ts, JSON.stringify(replayMixed.map((r) => r.ts)));
    await page.evaluate(() => { const c = document.querySelector('#chat'); c.scrollTop = 0; });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `replay-${viewName}-${PHASE}.png`), fullPage: false });
  }

  // ── T6 零 console error（RO 帧预算噪声按既有套件同一口径过滤）───────────────
  const NOISE_RO = /ResizeObserver loop/i;
  const errs = consoleErrors.splice(0).filter((e) => !NOISE_RO.test(String(e)));
  ok(`${viewName} 零 console error`, errs.length === 0, errs.slice(0, 3).join(' | '));

  await browser.close();
}

writeFileSync(join(OUT, `readings.${PHASE}.json`), JSON.stringify({
  phase: PHASE, at: new Date().toISOString(), failures,
  note: 'mixed-attachment-footer spec readings（逐件 footer 批 2026-12-12 修订口径）',
}, null, 2));

console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILURES'}  (phase=${PHASE}, shots → ${SHOTS})`);
process.exit(failures === 0 ? 0 : 1);
