#!/usr/bin/env node
// pop-multi-file-each-footer.spec.mjs — 一次 Pop 多个文件「逐件独立 footer」批验收
// （作者令 2026-12-12 21:48 逐字：「你一次pop多个文件 每个文件都应该有footer」，
// 附手机暗色实拍：一次 Pop 弹出 图片 + preview.html + docs-plan.md 三件，结果只有
// 最末那件（docs-plan.md）下方挂了 footer 操作条（下载 / 收藏 / 引用），上面两件零）。
//
// 本套件钉的语义（修订 mixed-attachment-footer 批 2026-11-28「一条交付行只显示一套
// 时间/操作」= 作者令修订，不是回退；那次报障的实证是 N 条**完全相同**的工具栏）：
//   T1 结构：多件交付组里**每一件**（文件卡 / 独立媒体块 / 合起态叠卡）各有自己的
//      footer（`.pop-item-unit` 内一枚 `.pop-item-footer`：下载 + 收藏 + 引用），
//      且 `data-nf-item-path` / DOM 顺序 = 载荷件序；行末信息条**只留时间档**
//      （不再挂整组下载/收藏——那一条正是被误读成「最后一件的 footer」的操作条）。
//      叠卡合起态 = 一个可见块 ⇒ 块级键（ZIP + 星标）挂在本块下方，展开 ⇒ 块级键
//      退场、每张卡各自的 footer 承担（SFP-REQ-001 分态语义不变）。
//      单件交付组（对照组）**逐字保留**改前形态：行 footer = 时间+下载+收藏+引用，
//      零 `.pop-item-unit`。
//   T2 下载逐件绑定：点哪一件的下载键就落哪一件的**文件名 + 字节**（字节真走
//      nf-ticket 铸票 + nf-file 取字节；stub 按 path 逐件不同字节）。
//   T3 收藏逐件绑定：点哪一件的星只写哪一件的 path（收藏引擎收到 1 条）。
//   T4 引用逐件绑定：点哪一件的引用钮 ⇒ 引用牌附件的 name 只有那一件（绝不串项）。
//   T5 live 腿（ws toolEnd 帧 → renderTool）与回放腿（刷新重放）**同结构同绑定**。
//   T6 几何：footer 在该件卡/媒体盒**下方**、左缘对齐；件与件不重叠；不越视口。
//   T7 零 pageerror。
// 覆盖：手机 375 × 暗/亮 + 桌机 1280 × 暗/亮（截图逐格存证）。
//
// 装置 = scripts/lib/visual-harness.mjs（零端口 page.route 服务源树 + MockWS 帧注入，
// 走真实 ws.js 分发路径）+ nf-ticket/nf-file 桩（ticketGuard 在测：无票即 401）。
// Run: node tests/pop-multi-file-each-footer.spec.mjs
//   PHASE=before → 改前取证（逐件 footer 预期红；同一套代码跑基线树即对照）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 as zlibCrc32 } from 'node:zlib';
import { ROOT, loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';
import { installTicketMock, ticketGuard } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PHASE = process.env.PHASE === 'before' ? 'before' : 'after';
const STAMP = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
/** 证据落点 = 主检出 `.stand/tmp/<wt>/{evidence}`（工作树内不放过程产物）。 */
const PRIMARY = ROOT.replace(/[\\/]\.stand[\\/]worktrees[\\/].*$/, '');
const WT = (ROOT.match(/[\\/]\.stand[\\/]worktrees[\\/]([^\\/]+)/) || [])[1] || 'pop-multi-file-each-footer';
const OUT = process.env.PMF_OUT_DIR
  || join(PRIMARY, '.stand', 'tmp', WT, 'evidence', `${STAMP}_pop-multi-file-each-footer-${PHASE}`);
const SHOTS = join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

/* ── 夹具（作者实况三件：图片 + preview.html + docs-plan.md）─────────────── */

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
const PNG_SHOT = makeSolidPng(160, 240, [36, 120, 220]);
const PNG_SHOT2 = makeSolidPng(160, 240, [220, 96, 48]);

const P_HTML = '/tmp/pmf/preview.html';
const P_MD = '/tmp/pmf/docs-plan.md';
const P_PNG = '/tmp/pmf/stand-states.png';
const P_PNG2 = '/tmp/pmf/stand-states-02.png';

/** 逐件字节（下载绑定判据：不同件不同字节，互不相等）。 */
const BYTES = {
  [P_HTML]: Buffer.from('NFBYTES:' + P_HTML, 'utf8'),
  [P_MD]: Buffer.from('NFBYTES:' + P_MD, 'utf8'),
  [P_PNG]: PNG_SHOT,
  [P_PNG2]: PNG_SHOT2,
};

const IT = {
  html: { kind: 'file', name: 'preview.html', path: P_HTML, size: 78 * 1024, ext: 'html' },
  md: { kind: 'file', name: 'docs-plan.md', path: P_MD, size: 20 * 1024, ext: 'md' },
  png: { kind: 'image', name: 'stand-states.png', path: P_PNG, size: PNG_SHOT.length, ext: 'png' },
  png2: { kind: 'image', name: 'stand-states-02.png', path: P_PNG2, size: PNG_SHOT2.length, ext: 'png' },
};

const popPayload = (items) => '___POP_JSON___' + JSON.stringify({
  fileRefs: { inlined: 0, referenced: items.length, failed: 0, omitted: 0 },
  warnings: [], notes: [], items,
});

/** 作者实况（截图）：图片 + 两个文件，一次 Pop。 */
const MIXED_ITEMS = [IT.png, IT.html, IT.md];
/** 纯多文件：preview.html + docs-plan.md。 */
const FILES_ITEMS = [IT.html, IT.md];
/** 对照组①：单文件 Pop（单件形态逐字保留）。 */
const SINGLE_ITEMS = [IT.md];
/** 对照组②：两张图折叠成叠卡（SFP-REQ-001 分态）。 */
const STACK_ITEMS = [IT.png, IT.png2];

const T0 = 1_760_000_000_000; // 固定锚（footer 时间档断言同源）
const T = {
  text: T0 + 500,
  single: T0 + 1000,
  files: T0 + 2000,
  mixed: T0 + 3000,
  stack: T0 + 4000,
  live: T0 + 5000,
};

const LIVE_ITEMS = [IT.html, IT.md];

const HISTORY = () => [
  { type: 'ai', text: '相邻普通消息：它的 footer 不受本批影响。', timestamp: T.text },
  { type: 'tool', label: 'Pop("单件对照")', summary: '1 file delivered', isError: false, timestamp: T.single, content: popPayload(SINGLE_ITEMS) },
  { type: 'tool', label: 'Pop("两文件交付")', summary: '2 files delivered', isError: false, timestamp: T.files, content: popPayload(FILES_ITEMS) },
  { type: 'tool', label: 'Pop("作者实况三件")', summary: '3 items delivered', isError: false, timestamp: T.mixed, content: popPayload(MIXED_ITEMS) },
  { type: 'tool', label: 'Pop("两张图")', summary: '2 images delivered', isError: false, timestamp: T.stack, content: popPayload(STACK_ITEMS) },
];

/* ── 行清点（结构面；纯 DOM 读数，判据不靠源码措辞）──────────────────────── */

const census = (page) => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#chat > .row.pop-artifact:not(.user)'));
  const rect = (n) => {
    const r = n.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) };
  };
  const buttons = (footer) => ({
    dl: !!footer.querySelector('.msg-dl'),
    fav: !!footer.querySelector('.msg-fav'),
    quote: !!footer.querySelector('.msg-quote-item-btn, .msg-quote-btn'),
  });
  return rows.map((row) => {
    const bar = row.querySelector(':scope > .duration-badge');
    // 行时间节点：叠卡行按作者令（2026-12-13 19:47「把时间并进叠卡条，去掉多余时间行」）
    // 时间挂在**卡区叠卡条**内（与用户发送的叠卡单行同形），不再另出孤立时间条 ⇒
    // ts 读「行内时间节点」，与它所在层级无关；逐件 footer 不带时间档，故节点唯一。
    const rowTimeEl = row.querySelector('.duration-badge .duration-badge-time, .duration-badge [data-ts]');
    const barTime = rowTimeEl;
    const units = Array.from(row.querySelectorAll('.pop-item-unit')).map((u) => {
      const card = u.querySelector('.file-card, .pop-media-flat');
      const footer = u.querySelector(':scope > .duration-badge');
      return {
        path: u.dataset.nfItemPath || '',
        kind: u.querySelector('.file-card') ? 'file' : 'media',
        name: (u.querySelector('.fc-name') && u.querySelector('.fc-name').textContent) || '',
        hasFooter: !!footer,
        footerClass: footer ? footer.className : '',
        buttons: footer ? buttons(footer) : { dl: false, fav: false, quote: false },
        cardRect: card ? rect(card) : null,
        footerRect: footer ? rect(footer) : null,
        // footer 归属的结构判据：footer 必须是**该单元内**、且在该件卡面**下方**。
        insideUnit: !!footer && footer.parentElement === u,
        belowCard: !!footer && !!card && rect(footer).y >= rect(card).bottom - 2,
        leftAligned: !!footer && !!card && Math.abs(rect(footer).x - rect(card).x) <= 2,
      };
    });
    return {
      ts: barTime ? barTime.getAttribute('data-ts') || '' : '',
      msgId: row.dataset.msgId || '',
      units,
      unitCount: units.length,
      bar: {
        present: !!bar,
        hasTime: !!bar && !!bar.querySelector('.duration-badge-time'),
        directChild: !!bar && bar.parentElement === row,
        buttons: bar ? buttons(bar) : { dl: false, fav: false, quote: false },
        rect: bar ? rect(bar) : null,
      },
      // 行末孤立时间条条数 / 行内时间节点枚数：叠卡行按作者令 = 0 / 1（不丢、不重复）。
      barCount: Array.from(row.querySelectorAll(':scope > .duration-badge'))
        .filter((b) => b.getBoundingClientRect().height > 0).length,
      timeCount: Array.from(row.querySelectorAll('.duration-badge'))
        .filter((b) => b.querySelector('.duration-badge-time, [data-ts]')).length,
      // 行内所有可见 footer（诊断用）
      visibleBadges: Array.from(row.querySelectorAll('.duration-badge'))
        .filter((b) => b.getBoundingClientRect().height > 0).length,
      stackFooter: (() => {
        const sf = row.querySelector('.pop-group > .duration-badge');
        if (!sf) return null;
        return {
          visible: sf.getBoundingClientRect().height > 0,
          dl: !!sf.querySelector('.msg-dl'),
          fav: !!sf.querySelector('.msg-fav'),
          time: !!sf.querySelector('.duration-badge-time, [data-ts]'),
          quote: !!sf.querySelector('.msg-quote-btn, .msg-quote-item-btn'),
        };
      })(),
      cards: row.querySelectorAll('.file-card').length,
      medias: row.querySelectorAll('.pop-media-flat').length,
      stacks: row.querySelectorAll('.pop-stack-area').length,
    };
  });
});

const rowByTs = (rows, ts) => rows.find((r) => r.ts === String(ts)) || null;

/* ── 用例 ─────────────────────────────────────────────────────────────── */

const VIEWS = [
  ['phone-dark', 375, 812, 'dark'],
  ['phone-light', 375, 812, 'light'],
  ['desktop-dark', 1280, 900, 'dark'],
  ['desktop-light', 1280, 900, 'light'],
];

const pw = loadPlaywright();
const { browser, label: browserLabel } = await launchBrowser(pw.mod);
console.log(`browser = ${browserLabel}  phase=${PHASE}  out=${OUT}`);

for (const [viewName, width, height, scheme] of VIEWS) {
  console.log(`\n── ${viewName} (${width}x${height} ${scheme}) phase=${PHASE} ─────────────`);
  const session = await createSession(browser, { width, height, colorScheme: scheme, hasTouch: width < 800, isMobile: width < 800 });
  const { page, boot, errors } = session;
  // 落点腿统一（mobile-download 批）：无 Web Share 能力 ⇒ 下载恒走 `<a download>`，
  // download 事件可断（能力本身由 mobile-download-save.spec.mjs 覆盖）。
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
  });
  await installTicketMock(page);
  // 逐件字节（ticketGuard 在测：无票请求直接 401，杜绝「静默绿」）。
  await page.route('**/api/nf-file*', (route) => ticketGuard(route).then((guarded) => {
    if (guarded) return;
    const p = new URL(route.request().url()).searchParams.get('path') || '';
    const body = BYTES[p] || Buffer.from('NFBYTES:' + p, 'utf8');
    const type = /\.png$/i.test(p) ? 'image/png' : 'application/octet-stream';
    return route.fulfill({ status: 200, contentType: type, body });
  }));

  const rowsNow = () => page.evaluate(() => document.querySelectorAll('#chat > .row.pop-artifact:not(.user)').length);
  const bootOnce = async (messages = HISTORY()) => {
    // 共享装置自己按契约回带 getHistory 的 requestId（historyPagination.matchHistoryResponse）
    // ⇒ 直接把夹具交给它；万一是老路径（未回带、帧被丢弃）再按客户端实发帧补投一次。
    await boot({ sessionId: 'pmf-root', messages });
    if ((await rowsNow()) < 4) {
      const reqId = await page.evaluate(() => {
        const sent = window.__wsSent || [];
        const g = [...sent].reverse().find((f) => f.type === 'getHistory');
        return g ? (g.requestId || '') : '';
      });
      await session.frame({ type: 'historyPage', sessionId: 'pmf-root', requestId: reqId, messages, hasMore: false, offset: 0 });
    }
    await page.waitForFunction(() => document.querySelectorAll('#chat > .row.pop-artifact:not(.user)').length >= 4, null, { timeout: 20000 });
    await settle(page, 500);
    // 手机层：dock 根页是「消息」列表页（body.mf-page-open ⇒ 其面板覆盖聊天面，
    // 指针点击会被 #fm-conversations 拦截）。经产品自身导航进聊天页（pushPage('chat')
    // = openMobileChat，与用户点会话同一入口），真指针交互才可点到逐件 footer 钮。
    if (await page.evaluate(() => document.body.classList.contains('mf-page-open'))) {
      await page.evaluate(async () => {
        const nav = await import('/js/mobile/navController.js');
        nav.pushPage('chat');
      });
      await settle(page, 350);
    }
  };
  /** boot 偶发 goto 超时（同一浏览器连开第 4 个上下文时实测一次）⇒ 重试一次。 */
  const bootWithRetry = async (messages) => {
    try { await bootOnce(messages); } catch (e) {
      console.log(`RETRY boot: ${String(e).split('\n')[0]}`);
      await bootOnce(messages);
    }
  };
  await bootWithRetry();

  /** 点一件 footer 钮（逐件绑定判据的执行腿）。
   *  执行方式 = 元素自身 `click()`：判据是「这个钮的动作指向**哪一件**」——绑定的
   *  真实性由下载文件名/字节、收藏 path、引用附件名逐条证；像素命中不是本判据
   *  （13px 图标钮在移动仿真下 Playwright 的命中测试会被同帧重排干扰，实测同一坐标
   *  两帧可落到相邻 footer）。触控热区由 `check:mobile-touch-target` 门禁 +
   *  本套件几何断言（下方/左缘对齐/零重叠/不越视口）覆盖。 */
  const clickTarget = async (loc) => {
    await page.waitForFunction(() => {
      const stack = document.querySelector('.nebflow-toast-stack');
      if (!stack) return true;
      const r = stack.getBoundingClientRect();
      return stack.childElementCount === 0 || r.height === 0;
    }, null, { timeout: 8000 }).catch(() => {});
    await loc.first().evaluate((el) => { el.scrollIntoView({ block: 'center', inline: 'center' }); el.click(); });
  };

  let rows = await census(page);
  writeFileSync(join(OUT, `census-${viewName}-${PHASE}.json`), JSON.stringify(rows, null, 2));

  /* ── T1 结构：逐件 footer ────────────────────────────────────────────── */
  const filesRow = rowByTs(rows, T.files);
  ok(`${viewName} 纯多文件行在场（preview.html + docs-plan.md）`, !!filesRow, `rows=${rows.length}`);
  if (filesRow) {
    ok(`${viewName} 多文件行 = 2 个逐件单元（不是一条共用的末尾操作条）`,
      filesRow.unitCount === 2 && filesRow.cards === 2, `units=${filesRow.unitCount} cards=${filesRow.cards}`);
    ok(`${viewName} 逐件单元身份 = 载荷件序（html → md）`,
      filesRow.units.map((u) => u.path).join('|') === [P_HTML, P_MD].join('|'),
      filesRow.units.map((u) => u.path).join('|'));
    filesRow.units.forEach((u, i) => {
      const name = u.path.split('/').pop();
      ok(`${viewName} 「${name}」有自己的 footer（下载+收藏+引用）`,
        u.hasFooter && u.buttons.dl && u.buttons.fav && u.buttons.quote && /pop-item-footer/.test(u.footerClass),
        JSON.stringify({ has: u.hasFooter, buttons: u.buttons, cls: u.footerClass }));
      ok(`${viewName} 「${name}」footer 在它自己卡面下方且左缘对齐`,
        u.insideUnit && u.belowCard && u.leftAligned, JSON.stringify({ in: u.insideUnit, below: u.belowCard, left: u.leftAligned }));
      void i;
    });
    ok(`${viewName} 多文件行末信息条只留时间档（无整组下载/收藏操作条）`,
      !!filesRow.bar.present && filesRow.bar.hasTime && !filesRow.bar.buttons.dl && !filesRow.bar.buttons.fav,
      JSON.stringify(filesRow.bar));
    ok(`${viewName} 多文件行时间档 = 该交付 ts`, filesRow.ts === String(T.files), `got=${filesRow.ts}`);
  }

  const mixedRow = rowByTs(rows, T.mixed);
  ok(`${viewName} 图文混排行在场（作者实况三件）`, !!mixedRow, `rows=${rows.length}`);
  if (mixedRow) {
    ok(`${viewName} 混排行 = 3 个逐件单元（图片 + preview.html + docs-plan.md）`,
      mixedRow.unitCount === 3 && mixedRow.cards === 2 && mixedRow.medias === 1,
      `units=${mixedRow.unitCount} cards=${mixedRow.cards} media=${mixedRow.medias}`);
    ok(`${viewName} 混排逐件单元身份与种类 = 载荷件序`,
      mixedRow.units.map((u) => `${u.kind}:${u.path.split('/').pop()}`).join('|')
        === ['media:stand-states.png', 'file:preview.html', 'file:docs-plan.md'].join('|'),
      mixedRow.units.map((u) => `${u.kind}:${u.path.split('/').pop()}`).join('|'));
    mixedRow.units.forEach((u) => {
      const name = u.path.split('/').pop();
      ok(`${viewName} 混排「${name}」有自己的 footer（下载+收藏+引用）`,
        u.hasFooter && u.buttons.dl && u.buttons.fav && u.buttons.quote, JSON.stringify(u.buttons));
      ok(`${viewName} 混排「${name}」footer 归属正确（单元内、卡面下方、左缘对齐）`,
        u.insideUnit && u.belowCard && u.leftAligned, JSON.stringify({ in: u.insideUnit, below: u.belowCard, left: u.leftAligned }));
    });
    ok(`${viewName} 混排行末信息条只留时间档`, !!mixedRow.bar.hasTime && !mixedRow.bar.buttons.dl && !mixedRow.bar.buttons.fav, JSON.stringify(mixedRow.bar));
    ok(`${viewName} 混排行时间档 = 该交付 ts`, mixedRow.ts === String(T.mixed), `got=${mixedRow.ts}`);
  }

  const singleRow = rowByTs(rows, T.single);
  ok(`${viewName} 对照组单文件行零逐件单元、行 footer 保留全套（时间+下载+收藏+引用）`,
    !!singleRow && singleRow.unitCount === 0 && singleRow.bar.hasTime
      && singleRow.bar.buttons.dl && singleRow.bar.buttons.fav && singleRow.bar.buttons.quote,
    JSON.stringify(singleRow && { units: singleRow.unitCount, bar: singleRow.bar }));

  const stackRow = rowByTs(rows, T.stack);
  // 作者令 2026-12-13 19:47「把时间并进叠卡条，去掉多余时间行」：叠卡行的卡区条 =
  // 单行「时间 + ZIP + 星标 + 引用」（与用户发送的叠卡同形），行末零孤立时间条。
  ok(`${viewName} 对照组叠卡行：卡区叠卡条 = 单行（时间 + ZIP + 星标 + 引用入口）、行末零孤立时间条`,
    !!stackRow && stackRow.stacks === 1 && !!stackRow.stackFooter && stackRow.stackFooter.visible
      && stackRow.stackFooter.time && stackRow.stackFooter.dl && stackRow.stackFooter.fav && stackRow.stackFooter.quote
      && stackRow.barCount === 0 && stackRow.timeCount === 1,
    JSON.stringify(stackRow && { stack: stackRow.stackFooter, barCount: stackRow.barCount, timeCount: stackRow.timeCount }));
  ok(`${viewName} 对照组叠卡行时间档 = 该交付 ts（时间不丢）`,
    !!stackRow && stackRow.ts === String(T.stack), stackRow ? `ts=${stackRow.ts}` : 'row missing');

  await page.evaluate(() => { const c = document.querySelector('#chat'); c.scrollTop = c.scrollHeight; });
  await settle(page, 300);
  await page.screenshot({ path: join(SHOTS, `chat-${viewName}-${PHASE}.png`), fullPage: false });
  for (const [tag, ts] of [['files', T.files], ['mixed', T.mixed]]) {
    const loc = page.locator('#chat > .row.pop-artifact:not(.user)').filter({ has: page.locator(`.duration-badge [data-ts="${ts}"]`) });
    if (await loc.count()) await loc.first().screenshot({ path: join(SHOTS, `row-${tag}-${viewName}-${PHASE}.png`) }).catch(() => {});
  }

  /* ── T2 下载逐件绑定（文件名 + 字节）────────────────────────────────── */
  const downloadOf = async (unitPath, rowTs, tag) => {
    const name = unitPath.split('/').pop();
    const btn = page.locator(`#chat .row.pop-artifact:not(.user):has(.duration-badge [data-ts="${rowTs}"]) .pop-item-unit[data-nf-item-path="${unitPath}"] > .duration-badge .msg-dl`);
    if ((await btn.count()) === 0) {
      ok(`${tag} 「${name}」逐件下载键在场（改前验红面）`, false, 'no .msg-dl in its unit footer');
      return;
    }
    const wait = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
    await clickTarget(btn);
    const dl = await wait;
    ok(`${tag} 「${name}」逐件下载键真落盘`, !!dl, dl ? dl.suggestedFilename() : 'no download event');
    if (!dl) return;
    const tmp = join(SHOTS, `.dl-${viewName}-${name}`);
    await dl.saveAs(tmp);
    const got = readFileSync(tmp);
    ok(`${tag} 「${name}」下载文件名 = 该件`,
      dl.suggestedFilename() === name, `got=${dl.suggestedFilename()}`);
    ok(`${tag} 「${name}」下载字节 = 该件自己的字节（不串件）`,
      got.equals(BYTES[unitPath]), `got=${got.length}B want=${BYTES[unitPath].length}B`);
    const size = (await stat(tmp)).size;
    ok(`${tag} 「${name}」落盘非空`, size > 0, `size=${size}`);
  };
  for (const p of [P_HTML, P_MD]) await downloadOf(p, T.files, `${viewName} 纯多文件`);
  for (const p of [P_PNG, P_HTML, P_MD]) await downloadOf(p, T.mixed, `${viewName} 混排`);

  /* ── T3 收藏逐件绑定 ─────────────────────────────────────────────────── */
  const favList = () => page.evaluate(async () => {
    const r = await fetch('/api/canvas-favorites');
    return (await r.json()).list || [];
  });
  for (const [permutation, rowTs, tag] of [[[P_HTML, P_MD], T.files, '纯多文件'], [[P_PNG, P_HTML], T.mixed, '混排']]) {
    for (const p of permutation) {
      const name = p.split('/').pop();
      const btn = page.locator(`#chat .row.pop-artifact:not(.user):has(.duration-badge [data-ts="${rowTs}"]) .pop-item-unit[data-nf-item-path="${p}"] > .duration-badge .msg-fav`);
      if ((await btn.count()) === 0) {
        ok(`${viewName} ${tag}「${name}」逐件收藏键在场（改前验红面）`, false, 'no .msg-fav');
        continue;
      }
      const before = (await favList()).map((e) => e.path);
      await clickTarget(btn);
      await settle(page, 400);
      const after = (await favList()).map((e) => e.path);
      // 星是 toggle（未收藏 ⇒ 加，已收藏 ⇒ 取消）：判据 = 差集**只有这一件**
      // （任何别的件被连带改写 = 串项）。
      const changed = after.filter((x) => !before.includes(x)).concat(before.filter((x) => !after.includes(x)));
      ok(`${viewName} ${tag}「${name}」点星只改该件一条（path 精确、不串件）`,
        changed.length === 1 && changed[0] === p, JSON.stringify({ before, after, changed }));
    }
  }

  /* ── T4 引用逐件绑定 ─────────────────────────────────────────────────── */
  const quotedNames = () => page.evaluate(async () => {
    const s = (await import('/js/state.js')).default;
    const q = s.getActiveView().pendingAttachments.filter((a) => a.refType === 'chat-message').at(-1);
    return (q && q.content && q.content.attachments ? q.content.attachments : []).map((a) => a.name);
  });
  const clearQuote = () => page.evaluate(async () => { const m = await import('/js/msgQuote.js'); m.clearQuote(); });
  for (const [p, rowTs, tag] of [[P_MD, T.files, '纯多文件'], [P_HTML, T.mixed, '混排'], [P_PNG, T.mixed, '混排']]) {
    const name = p.split('/').pop();
    const btn = page.locator(`#chat .row.pop-artifact:not(.user):has(.duration-badge [data-ts="${rowTs}"]) .pop-item-unit[data-nf-item-path="${p}"] > .duration-badge .msg-quote-item-btn`);
    if ((await btn.count()) === 0) {
      ok(`${viewName} ${tag}「${name}」逐件引用键在场（改前验红面）`, false, 'no .msg-quote-item-btn');
      continue;
    }
    await clickTarget(btn);
    await settle(page, 350);
    const names = await quotedNames();
    const chip = await page.locator('#attachment-preview .att-ref[data-ref-type="chat-message"]').count();
    ok(`${viewName} ${tag}「${name}」引用牌只带该件（绝不串项）`,
      Array.isArray(names) && names.length === 1 && names[0] === name, JSON.stringify(names));
    ok(`${viewName} ${tag}「${name}」引用 chip 入条`, chip >= 1, `chip=${chip}`);
    await clearQuote();
    await settle(page, 200);
  }

  /* ── T6 几何：件与件不重叠、不越视口 ─────────────────────────────────── */
  const geo = await page.evaluate(({ tsFiles, tsMixed }) => {
    const rows = Array.from(document.querySelectorAll('#chat > .row.pop-artifact:not(.user)'));
    const pick = (ts) => rows.find((r) => r.querySelector(`:scope > .duration-badge [data-ts="${ts}"]`));
    const out = {};
    for (const [key, ts] of [['files', tsFiles], ['mixed', tsMixed]]) {
      const row = pick(String(ts));
      if (!row) { out[key] = null; continue; }
      const units = Array.from(row.querySelectorAll('.pop-item-unit'));
      const rects = units.map((u) => u.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right }));
      out[key] = {
        overflow: rects.some((r) => r.right > window.innerWidth + 1 || r.left < -1),
        overlap: rects.some((r, i) => i > 0 && r.top < rects[i - 1].bottom - 1),
        widths: rects.map((r) => Math.round(r.right - r.left)),
      };
    }
    return out;
  }, { tsFiles: T.files, tsMixed: T.mixed });
  ok(`${viewName} 逐件单元不越视口（作者令：不破坏移动端）`,
    !!geo.files && !!geo.mixed && !geo.files.overflow && !geo.mixed.overflow, JSON.stringify(geo));
  ok(`${viewName} 逐件单元纵向零重叠`, !!geo.files && !!geo.mixed && !geo.files.overlap && !geo.mixed.overlap, JSON.stringify(geo));

  /* ── T5 live 腿：ws toolEnd 帧 → renderTool 原位直出，同结构同绑定 ───── */
  {
    const before = (await census(page)).length;
    // 服务端帧直投（真实派发路径 = ws.js 分发 → chat.renderTool）；MockWS 的 send
    // 面只记账不回灌，故此处用同一帧走 frame()（与真实服务端下行逐字同形）。
    await session.frame({
      type: 'toolEnd', sessionId: 'pmf-root',
      label: 'Pop("live 两文件")', summary: '2 files delivered', isError: false,
      content: popPayload(LIVE_ITEMS), timestamp: T.live,
      input: JSON.stringify({ filePath: '/tmp/pmf/live.md', title: 'live 两文件' }),
    });
    await settle(page, 900);
    rows = await census(page);
    ok(`${viewName} live 腿新行走上屏`, rows.length === before + 1, `before=${before} after=${rows.length}`);
    const liveRow = rows[rows.length - 1];
    ok(`${viewName} live 腿同样是 2 个逐件单元（真时态与历史态同构）`,
      !!liveRow && liveRow.unitCount === 2 && liveRow.cards === 2, JSON.stringify(liveRow && { units: liveRow.unitCount, cards: liveRow.cards }));
    ok(`${viewName} live 腿逐件单元身份 = 载荷件序`,
      !!liveRow && liveRow.units.map((u) => u.path).join('|') === LIVE_ITEMS.map((i) => i.path).join('|'),
      liveRow && liveRow.units.map((u) => u.path).join('|'));
    ok(`${viewName} live 腿每件 footer 三键齐 + 归属正确`,
      !!liveRow && liveRow.units.every((u) => u.hasFooter && u.buttons.dl && u.buttons.fav && u.buttons.quote && u.insideUnit && u.belowCard),
      JSON.stringify(liveRow && liveRow.units.map((u) => ({ p: u.path.split('/').pop(), b: u.buttons, in: u.insideUnit, below: u.belowCard }))));
    ok(`${viewName} live 腿行条只留时间档`, !!liveRow && liveRow.bar.hasTime && !liveRow.bar.buttons.dl && !liveRow.bar.buttons.fav, JSON.stringify(liveRow && liveRow.bar));
    if (liveRow && liveRow.msgId) {
      const name = P_HTML.split('/').pop();
      const btn = page.locator(`#chat .row.pop-artifact[data-msg-id="${liveRow.msgId}"] .pop-item-unit[data-nf-item-path="${P_HTML}"] > .duration-badge .msg-dl`);
      if (await btn.count()) {
        const wait = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
        await clickTarget(btn);
        const dl = await wait;
        ok(`${viewName} live 腿「${name}」逐件下载落盘该件`,
          !!dl && dl.suggestedFilename() === name, dl ? dl.suggestedFilename() : 'no download event');
      } else {
        ok(`${viewName} live 腿「${name}」逐件下载键在场（改前验红面）`, false, 'no .msg-dl on live row unit');
      }
    }
    // 回放腿：同一条消息进历史后 reload ⇒ 结构与绑定一致（实时态 = 历史态）。
    await bootWithRetry(HISTORY().concat([{
      type: 'tool', label: 'Pop("live 两文件")', summary: '2 files delivered', isError: false,
      timestamp: T.live, content: popPayload(LIVE_ITEMS),
    }]));
    const replay = await census(page);
    writeFileSync(join(OUT, `census-replay-${viewName}-${PHASE}.json`), JSON.stringify(replay, null, 2));
    const liveReplay = replay.filter((r) => r.units.map((u) => u.path).join('|') === LIVE_ITEMS.map((i) => i.path).join('|') && r.msgId);
    ok(`${viewName} 回放腿：live 消息重放后同样 2 个逐件单元`,
      liveReplay.length >= 1 && liveReplay.every((r) => r.unitCount === 2 && r.units.every((u) => u.buttons.dl && u.buttons.fav && u.buttons.quote)),
      JSON.stringify(liveReplay.map((r) => r.unitCount)));
  }

  /* ── T7 零 pageerror（浏览器级 RO 帧预算噪声按既有套件同一口径过滤）──────── */
  // 「ResizeObserver loop completed with undelivered notifications」= 浏览器帧预算
  // 信号（W3C 明文 non-actionable；本仓 30+ 套件同口径过滤），不是产品异常。
  const NOISE = /ResizeObserver loop/i;
  const errs = errors.splice(0).filter((e) => !NOISE.test(String(e)));
  ok(`${viewName} 零 pageerror / console error`, errs.length === 0, errs.slice(0, 3).join(' | '));

  // 逐视图整上下文回收（只关 page 会在第 4 个视图留下悬挂路由 ⇒ goto 超时实测）。
  await page.context().close();
}

await browser.close();

writeFileSync(join(OUT, `readings.${PHASE}.json`), JSON.stringify({
  phase: PHASE, at: new Date().toISOString(), failures, browser: browserLabel,
  note: 'pop-multi-file-each-footer spec readings（逐件 footer + 逐件动作绑定）',
}, null, 2));

console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILURES'}  (phase=${PHASE}, shots → ${SHOTS})`);
process.exit(failures === 0 ? 0 : 1);
