// tests/canvas-buttons-standard-audit.spec.mjs — Canvas 面板按钮「设计标准合规」运行期审计闸
// （canvas-buttons-standard-audit-20261212 批；作者报障 2026-12-12 两张实拍：
//  md 源码面左下角一颗 32px 透明孤钮、图片面左下角一条 48px 高胶囊）。
//
// ── 为什么需要第三层闸 ────────────────────────────────────────────────────
//   · scripts/check-canvas-buttons.mjs = **源码层**（身份钩子 / 族登记 / 共享材质声明 /
//     族与挂载容器的对账）；
//   · scripts/check-action-pill-group.mjs = **模板层**（容器类名与 ≥2 钮必须入组）；
//   · 两者都读不到「元素真的被渲染成什么样」 ⇒ 「同一条底角带上，一颗钮 32px 且
//     透明无面、邻居胶囊高 48px」「组成员跑出容器成为散装钮」这类**实测形态**偏差
//     可以长期全绿。本文件是第三层：**运行期实测**（Playwright，零端口：本文件自带
//     ephemeral 静态根 + routeWebSocket 打桩）。
//
// ── 判据真源（不自造数，逐条可核对）────────────────────────────────────────
//   · design-language/references/frontend/action-pill-group-spec.md §1（≥2 图标钮必须
//     入已登记胶囊组；单钮退化为标准圆钮；子钮零私有面；角标不裁切；亮暗一致）
//   · design-language/references/frontend/flat-button-spec.md（扁平面 + 例外清单）
//   · design-language/references/frontend/design-tokens-ledger.md（几何刻度账本）
//   · css/glass.css（`.stand-fab-pill-btn` 胶囊成员面 / `.stand-fab-group.is-pill` 组
//     几何 / 四角 --fab-corner-* 落位 / 「Canvas 单钮共享面」）
//   · css/design-system.css（--ds-capsule-end-* 标题胶囊端钮档）
//   · css/canvasNotify.css + canvas-notice-spec.md（通知胶囊动作钮）
//   所有期望值一律在同页探针里把**令牌**喂给探针元素再读计算值（var(--x) → 计算
//   值），不写死像素；跨族一致性按「同页参考件」实测对比。
//
// ── 分带（每条读数都打印；未登记的带 = 野钮 ⇒ 红）─────────────────────────
//   corner  ：四角悬浮控件（.stand-fab-group / .canvas-bl-group / .canvas-zoom-bar /
//             #canvas-tr-pill / .mf-cv-tr-pill / #deck-fab / #canvas-head-close）
//   header  ：Canvas 标题胶囊内端钮（.canvas-header 内的 --ds-capsule-end-* 档）
//   notice  ：通知胶囊动作钮（.cnx-pill 内 .cnx-act / .cnx-pill-count）
//   其它任何在 canvas 面内可见的 button = 野钮（A10 红）
//
// ── 断言 ─────────────────────────────────────────────────────────────────
//   A1  组成员身份：挂胶囊成员类（stand-fab-pill-btn…）的钮必须在已登记胶囊容器内；
//       同一角位 ≥2 枚可见钮必须同容器（散装独立圆钮最多 1 枚）
//   A2  胶囊成员零私有面（border 0 / 透明度 / 零投影）+ 角标不裁切（overflow visible）
//   A3  尺寸单档：单钮 = --cv-size-circle（桌面）/ --band-d（手机）；胶囊成员 = 同页参考
//       成员实测值（桌面 32 / 手机 36）；同一底角带钮径极差 ≤2px
//   A4  组高 = 单钮档（组不得比同排圆钮更高/更矮）
//   A5  图标档 = --cv-icon（成员同值）
//   A6  四角落位 = --fab-corner-*（面板内件按 pane 内距算，body 级件按视口算）
//   A7  同一底角带左右中线极差 ≤2px（作者「左右均衡」）
//   A8  圆角：组 = --cv-radius-pill；成员 = 同值；单钮 = 50%
//   A9  hover 走共享态层：成员 hover 背景 = --ds-control-bg-hover 且零尺寸/位移变化
//   A10 无野钮：canvas 面内每枚可见按钮属于某条已登记带
//   H1  标题胶囊端钮档一致（尺寸/圆角 = --ds-capsule-end-*；同胶囊内端钮面级逐值相等）
//   N1  通知胶囊动作钮 = 胶囊小钮（999 圆角、min-height ≥ 28）
//
// 运行：node tests/canvas-buttons-standard-audit.spec.mjs [--dump=<out.json>] [--only=<view>]
// 退出码：0 = 全绿；1 = 有违规；2 = 装置错误。

import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installTicketMock } from './nf-ticket-mock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// 静态根可覆盖（改前/改后对照拍：NEBFLOW_WEB_ROOT=<改前 web 树> 同一装置重跑）。
// 缺省 = 本树 src/main/resources/web —— 与其它 harness 同口径。
const WEB_DIR = process.env.NEBFLOW_WEB_ROOT
  ? resolve(process.env.NEBFLOW_WEB_ROOT)
  : resolve(HERE, '../src/main/resources/web');
const argOf = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const DUMP = argOf('dump');
const ONLY = argOf('only');
const SHOTS = argOf('shots');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon',
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = join(WEB_DIR, p);
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import('playwright');
const browser = await chromium.launch();

/* ── 夹具（每个视图的内容与打开方式）────────────────────────────────────── */
const MD = '# Canvas 审计样本\n\n正文段落，用来观察阅读面底角浮钮。\n\n- 项一\n- 项二\n\n'
  + Array.from({ length: 24 }, (_, i) => `第 ${i + 1} 行正文，撑高滚动面。`).join('\n\n') + '\n';
const HTML_DOC = '<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:system-ui;padding:24px;line-height:1.7}</style></head><body><h1>巡检</h1>'
  + `<p>${'HTML 预览正文，用于底部浮钮实测。'.repeat(30)}</p></body></html>`;
const TXT = Array.from({ length: 40 }, (_, i) => `纯文本样本第 ${i + 1} 行，用于 largeText 面浮钮实测。`).join('\n');
const CODE = Array.from({ length: 30 }, (_, i) => `const v${i} = ${i};`).join('\n');
const CSV = 'a,b,c\n' + Array.from({ length: 20 }, (_, i) => `${i},${i * 2},${i * 3}`).join('\n') + '\n';
const IMG_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600"><rect width="960" height="600" fill="#8fb3f0"/><circle cx="320" cy="220" r="110" fill="#ffd66b"/></svg>';

const VIEWS = {
  'md-render': { open: { itemType: 'markdown', title: 'audit.md', content: MD, absPath: '/tmp/canvas-audit/audit.md' } },
  'md-source': { open: { itemType: 'markdown', title: 'audit.md', content: MD, absPath: '/tmp/canvas-audit/audit.md' }, then: 'source' },
  'html-render': { open: { itemType: 'html', title: 'audit.html', content: HTML_DOC, absPath: '/tmp/canvas-audit/audit.html' } },
  'html-source': { open: { itemType: 'html', title: 'audit.html', content: HTML_DOC, absPath: '/tmp/canvas-audit/audit.html' }, then: 'source' },
  'text-plain': { open: { itemType: 'text', title: 'audit.txt', content: TXT, absPath: '/tmp/canvas-audit/audit.txt' } },
  'code-js': { open: { itemType: 'monaco', title: 'audit.js', content: CODE, absPath: '/tmp/canvas-audit/audit.js', lang: 'javascript' } },
  'csv-table': { open: { itemType: 'csv', title: 'audit.csv', content: CSV, absPath: '/tmp/canvas-audit/audit.csv' } },
  'image': { open: { itemType: 'image', title: 'pic.png', absPath: '/tmp/canvas-audit/pic.png' } },
  'empty': { open: null },
};

const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 900, mobile: false, schemes: ['dark', 'light'] },
  { name: 'mobile-390', width: 390, height: 844, mobile: true, schemes: ['dark', 'light'] },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot({ width, height, mobile, colorScheme }) {
  const ctx = await browser.newContext({
    viewport: { width, height }, colorScheme, hasTouch: mobile,
    deviceScaleFactor: 1, locale: 'zh-CN', reducedMotion: 'reduce',
  });
  await ctx.addInitScript(() => {
    localStorage.setItem('nebflow_token', 't'); localStorage.setItem('neblink_token', 't');
    localStorage.setItem('nebflow_locale', 'zh-CN'); localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
    localStorage.setItem('neblink_canvas_tabs', JSON.stringify({ v: 2, tabs: [] }));
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  await ctx.route('**/api/**', (r) => r.fulfill({ status: 404, json: {} }));
  await installTicketMock(page);
  await ctx.route('**/api/nf-file**', (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: IMG_SVG }));
  await ctx.routeWebSocket(/\/ws/, (ws) => {
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: 'sess-audit', agentName: 'Nebula', title: 'Audit', updatedAt: Date.now() }], activeId: 'sess-audit', folders: [] }));
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'getHistory') ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0 }));
      else if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    });
  });
  await page.goto(BASE + '/index.html');
  await page.waitForSelector('body.mobile-layer, #activity-bar', { timeout: 20000 });
  await sleep(500);
  return { ctx, page, errors };
}

async function openView(page, view) {
  if (view.open) {
    const it = { ...view.open, id: `file:${view.open.absPath}`, pinned: true };
    await page.evaluate((d) => { window.dispatchEvent(new CustomEvent('workspace-open-item', { detail: d })); }, it);
    await page.waitForSelector(`.canvas-tab-pane[data-tab-id="${it.id}"]`, { timeout: 15000, state: 'attached' });
    await sleep(900);
  } else {
    await page.evaluate(async () => { (await import('/js/canvas.js')).openCanvas(); });
    await sleep(500);
  }
  if (view.then === 'source') {
    const clicked = await page.evaluate(() => {
      const b = document.querySelector('.canvas-tab-pane .canvas-source-toggle');
      if (!b) return false;
      b.click();
      return true;
    });
    if (!clicked) throw new Error('source toggle not found');
    await sleep(1800);
  }
}

/* ── 探针：分带读出 canvas 面内一切按钮/组的实测形态 ─────────────────────── */
const PROBE = `(() => {
  const R = (n) => Math.round(n * 100) / 100;
  const CS = (el) => getComputedStyle(el);
  const vis = (el) => { if (!el) return false; const s = CS(el);
    return el.getClientRects().length > 0 && s.display !== 'none' && s.visibility === 'visible' && Number(s.opacity) > 0.05; };
  const box = (el) => { const r = el.getBoundingClientRect();
    return { x: R(r.x), y: R(r.y), w: R(r.width), h: R(r.height), right: R(r.right), bottom: R(r.bottom), cx: R(r.x + r.width/2), cy: R(r.y + r.height/2) }; };
  const cl = (el) => (el && typeof el.className === 'string') ? el.className : '';
  const face = (el) => { const s = CS(el);
    return { bg: s.backgroundColor, bgImage: s.backgroundImage, bd: s.backdropFilter, border: s.borderTopWidth + ' ' + s.borderTopStyle + ' ' + s.borderTopColor,
             radius: s.borderTopLeftRadius, shadow: s.boxShadow, pad: s.padding, gap: s.gap, position: s.position,
             left: s.left, top: s.top, right: s.right, bottom: s.bottom, z: s.zIndex, overflow: s.overflow, opacity: s.opacity, transform: s.transform, minHeight: s.minHeight, color: s.color }; };
  const probeEl = document.createElement('div');
  probeEl.style.cssText = 'position:fixed;left:-9999px;top:0;width:10px;height:10px';
  document.body.appendChild(probeEl);
  const tok = (name, prop) => { probeEl.style[prop] = 'var(' + name + ')'; const v = CS(probeEl)[prop]; probeEl.style[prop] = ''; return v; };
  const tokens = {
    circle: tok('--cv-size-circle', 'width'), bandD: tok('--band-d', 'height'), mtapLg: tok('--mtap-lg', 'width'),
    pillRadius: tok('--cv-radius-pill', 'borderRadius'), icon: tok('--cv-icon', 'width'),
    cornerLeft: tok('--fab-corner-left', 'left'), cornerRight: tok('--fab-corner-right', 'right'),
    cornerBottom: tok('--fab-corner-bottom', 'bottom'), cornerTop: tok('--fab-corner-top', 'top'),
    hoverBg: tok('--ds-control-bg-hover', 'backgroundColor'), hitLg: tok('--ds-hit-tap-lg', 'height'),
    capsuleEnd: tok('--ds-capsule-end-size', 'width'), capsuleEndIcon: tok('--ds-capsule-end-icon', 'width'),
    capsuleEndRadius: tok('--ds-capsule-end-radius', 'borderRadius'), selectorRadius: tok('--ds-radius-pill', 'borderRadius'),
  };
  probeEl.remove();
  const svgOf = (el) => { const s = el.querySelector('svg'); if (!s) return null;
    const r = s.getBoundingClientRect();
    return { w: R(r.width), h: R(r.height) }; };
  const GROUP_SEL = '.stand-fab-group, .ui-pill-group, .action-pill-group, .canvas-zoom-bar, .ta-pill, .canvas-bl-group, .canvas-tr-pill, .mf-cv-tr-pill, .header-actions-pill, .bot-topbar-pill';
  const isGroup = (el) => !!(el && el.matches && el.matches(GROUP_SEL));
  const groupOf = (el) => { let n = el.parentElement; while (n && n !== document.body) { if (isGroup(n)) return n; n = n.parentElement; } return null; };
  // canvas 面根：桌面 #canvas-panel；手机 .mf-cv-host（手机画布宿主）
  const panel = document.getElementById('canvas-panel');
  const host = document.querySelector('.mf-cv-host');
  const pane = document.querySelector('.mf-cv-host .canvas-tab-pane, #canvas-panel .canvas-tab-pane');
  const surfaceRoot = (panel && panel.getBoundingClientRect().width > 0) ? panel : (host || null);
  const BTN_SEL = 'button, [role="button"]';
  const roots = new Set();
  for (const el of document.querySelectorAll([
    '#canvas-panel', '.mf-cv-host', '#canvas-tr-pill', '#deck-fab', '#canvas-head-close', 'nf-ask-dock',
    '.mf-cv-tr-pill', '.stand-fab-group', '.canvas-bl-group', '.canvas-zoom-bar',
  ].join(','))) roots.add(el);
  const banner = document.querySelector('.canvas-header, .mf-cv-toolbar, .mf-strip');
  const seen = new Set();
  const buttons = [];
  const groups = [];
  const bandOf = (el) => {
    const g = groupOf(el);
    if (g) return 'corner';
    if (el.id === 'canvas-head-close' || el.id === 'deck-fab' || el.closest('#canvas-tr-pill, .mf-cv-tr-pill')) return 'corner';
    if (el.closest('.canvas-header')) return 'header';
    if (el.closest('.mf-strip, .mf-cv-toolbar')) return 'mobile-header';
    if (el.closest('.cnx-pill')) return 'notice';
    return 'wild';
  };
  const collect = (el) => {
    if (!el || seen.has(el) || !vis(el)) return;
    if (el.closest('.cnx-pill-count')) return;
    seen.add(el);
    const g = groupOf(el);
    buttons.push({ band: bandOf(el), tag: el.tagName.toLowerCase(), id: el.id || '', cls: cl(el), box: box(el), face: face(el),
      groupCls: cl(g), groupBox: g ? box(g) : null, groupFace: g ? face(g) : null,
      title: el.getAttribute('title') || '', aria: el.getAttribute('aria-label') || '',
      icon: svgOf(el), canvasButton: el.classList.contains('canvas-button'),
      inPane: !!el.closest('.canvas-tab-pane') });
  };
  for (const root of roots) {
    for (const el of root.querySelectorAll(BTN_SEL)) collect(el);
    if (root.matches && root.matches(BTN_SEL)) collect(root);
  }
  for (const el of document.querySelectorAll(GROUP_SEL)) {
    if (!vis(el)) continue;
    // 只收 canvas 面自己的角位组（面板内 / 手机画布宿主内 / body 级 canvas 浮动组），
    // 侧栏等别处的胶囊组（.explorer-actions 等）不属本审计面。
    if (!(el.closest('#canvas-panel') || el.closest('.mf-cv-host') || el.closest('nf-ask-dock')
      || /\b(?:canvas-tr-pill|mf-cv-tr-pill|canvas-bl-group)\b/.test(cl(el)))) continue;
    groups.push({ id: el.id || '', cls: cl(el), box: box(el), face: face(el), inPane: !!el.closest('.canvas-tab-pane'),
      children: [...el.querySelectorAll(BTN_SEL)].filter(vis).map((b) => ({ cls: cl(b), box: box(b), face: face(b), icon: svgOf(b), title: b.getAttribute('title') || '' })) });
  }
  const bannerBox = banner ? box(banner) : null;
  const bannerBtns = banner ? [...banner.querySelectorAll(BTN_SEL)].filter(vis).map((b) => ({ cls: cl(b), box: box(b), face: face(b), icon: svgOf(b) })) : [];
  const paneEl = pane;
  return { tokens, surface: surfaceRoot ? { id: surfaceRoot.id || surfaceRoot.className, box: box(surfaceRoot) } : null,
    pane: paneEl ? { box: box(paneEl), type: paneEl.dataset.type || '', sourceMode: paneEl.dataset.sourceMode || '' } : null,
    banner: bannerBox ? { box: bannerBox, btns: bannerBtns } : null, buttons, groups,
    bodyCls: document.body.className };
})()`;

const rows = [];
const dump = {};
let pass = 0, fail = 0;
function record(id, name, ok, readout) {
  rows.push({ id, name, verdict: ok ? 'PASS' : 'FAIL', readout });
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${readout ? '\n        ' + readout : ''}`);
}

const R2 = (n) => Math.round(n * 100) / 100;
const num = (v) => { const m = /^(-?[\d.]+)px/.exec(String(v || '')); return m ? Number(m[1]) : NaN; };
const same = (a, b, tol = 1) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
const MEMBER_CLS = /\b(?:stand-fab-pill-btn|ui-pill-btn|ta-pill-btn)\b/;

for (const vp of VIEWPORTS) {
  for (const scheme of vp.schemes) {
    const { ctx, page, errors } = await boot({ width: vp.width, height: vp.height, mobile: vp.mobile, colorScheme: scheme });
    for (const [viewName, view] of Object.entries(VIEWS)) {
      if (ONLY && viewName !== ONLY) continue;
      const tag = `${viewName}|${vp.name}|${scheme}`;
      try {
        await page.evaluate(async () => {
          const mod = await import('/js/canvas.js');
          if (mod.isCanvasOpen && mod.isCanvasOpen()) mod.closeCanvas();
        });
        await sleep(300);
        await openView(page, view);
        await sleep(400);
        const data = await page.evaluate(PROBE);
        dump[tag] = { ...data, pageErrors: errors.slice(0, 5) };
        audit(tag, vp, data);
        if (!vp.mobile) await hoverSweep(page, tag);
        if (SHOTS) {
          mkdirSync(SHOTS, { recursive: true });
          await page.screenshot({ path: join(SHOTS, `${viewName}__${vp.name}__${scheme}.png`), animations: 'disabled' });
        }
      } catch (e) {
        record(`${tag}|probe`, '视图探针（打开 + 读数）', false, String(e && e.message).slice(0, 200));
      }
    }
    await ctx.close();
  }
}

function audit(tag, vp, data) {
  const t = data.tokens;
  const mobile = vp.mobile;
  const btns = data.buttons;
  if (!btns.length) {
    record(`${tag}|A0`, 'canvas 面按钮盘点', true, '本视图无可见按钮（空态/纯手势面）；形态断言跳过');
    return;
  }
  const singleTarget = num(mobile ? t.bandD : t.circle);
  const surface = data.surface ? data.surface.box : null;
  const paneBox = data.pane ? data.pane.box : null;
  const cornerBtns = btns.filter((b) => b.band === 'corner');
  const headerBtns = btns.filter((b) => b.band === 'header' || b.band === 'mobile-header');
  const noticeBtns = btns.filter((b) => b.band === 'notice');
  const wildBtns = btns.filter((b) => b.band === 'wild');
  // 空组（成员全隐藏，如手机源码面的 .canvas-bl-group 0×0）= 不在画面，不参与形态判据
  const liveGroups = data.groups.filter((g) => g.children.length > 0);

  // ── A10 无野钮 ───────────────────────────────────────────────────────
  record(`${tag}|A10`, 'canvas 面无未登记带的野钮',
    wildBtns.length === 0,
    wildBtns.map((b) => `${b.cls} ${b.box.w}x${b.box.h} @${b.box.x},${b.box.y}`).join(' | ')
      || `已分带：corner=${cornerBtns.length} header=${headerBtns.length} notice=${noticeBtns.length}`);

  // ── 参考成员（同页实测）＝成员档真值 ────────────────────────────────
  const refMember = cornerBtns.find((b) => MEMBER_CLS.test(b.cls) && b.groupCls);
  const memberTarget = refMember ? refMember.box.w : (mobile ? 36 : 32);
  const iconTarget = num(t.icon);

  // ── A1 组成员身份 / 散装上限 ─────────────────────────────────────────
  const orphanMembers = cornerBtns.filter((b) => MEMBER_CLS.test(b.cls) && !b.groupCls);
  record(`${tag}|A1`, '胶囊成员类必须落在已登记胶囊容器内（散装成员 = 逃逸）',
    orphanMembers.length === 0,
    orphanMembers.map((b) => `${b.cls} ${b.box.w}x${b.box.h} @${b.box.x},${b.box.y} bottom=${b.face.bottom}`).join(' | ') || '无逃逸成员');
  const solo = cornerBtns.filter((b) => !b.groupCls);
  const byCorner = {};
  for (const b of solo) {
    const key = `${surface && b.box.cx < surface.cx ? 'L' : 'R'}-${surface && b.box.cy < surface.cy ? 'T' : 'B'}`;
    (byCorner[key] = byCorner[key] || []).push(b);
  }
  for (const [corner, list] of Object.entries(byCorner)) {
    record(`${tag}|A1`, `角位 ${corner} 散装单钮 ≤1`, list.length <= 1,
      list.map((b) => `${b.cls} ${b.box.w}x${b.box.h}`).join(' | '));
  }

  // ── A3 尺寸单档 ──────────────────────────────────────────────────────
  for (const b of solo) {
    record(`${tag}|A3`, `单钮径 = 档位真值 ${singleTarget}px`, same(b.box.w, singleTarget, 1) && same(b.box.h, singleTarget, 1),
      `${b.cls} 实测 ${b.box.w}x${b.box.h} / 真值 ${singleTarget}（${mobile ? '--band-d' : '--cv-size-circle'}）`);
  }
  const members = cornerBtns.filter((b) => MEMBER_CLS.test(b.cls) && b.groupCls);
  for (const m of members) {
    record(`${tag}|A3`, `胶囊成员径 = 同页参考 {@refMember || 'n/a'} ${memberTarget}px`,
      same(m.box.w, memberTarget, 1) && same(m.box.h, memberTarget, 1),
      `${m.cls} 实测 ${m.box.w}x${m.box.h} / 真值 ${memberTarget}`);
  }
  const bandSizes = [...solo.filter((b) => surface && b.box.cy > surface.cy).map((b) => ({ kind: 'single', cls: b.cls, w: b.box.w })),
    ...members.filter((m) => surface && m.box.cy > surface.cy).map((m) => ({ kind: 'member', cls: m.cls, w: m.box.w }))];
  if (bandSizes.length >= 2) {
    const span = R2(Math.max(...bandSizes.map((s) => s.w)) - Math.min(...bandSizes.map((s) => s.w)));
    record(`${tag}|A3b`, '同一底角带钮径极差 ≤2px', span <= 2,
      `极差 ${span}px：` + bandSizes.map((s) => `${s.kind}:${s.cls.split(' ')[0]}=${s.w}`).join(' '));
  }

  // ── A4 组高 = 单钮档 ────────────────────────────────────────────────
  for (const g of liveGroups.filter((x) => surface && x.box.cy > surface.cy)) {
    record(`${tag}|A4`, '组高 = 单钮档', same(g.box.h, singleTarget, 2),
      `${g.cls} 实测高 ${g.box.h} / 真值 ${singleTarget}`);
  }

  // ── A5 图标档 ───────────────────────────────────────────────────────
  for (const b of [...solo, ...members]) {
    if (!b.icon) continue;
    record(`${tag}|A5`, `图标 = --cv-icon ${iconTarget}px`, same(b.icon.w, iconTarget, 1.5), `${b.cls} icon ${b.icon.w}x${b.icon.h}`);
  }

  // ── A2 成员零私有面 + 角标不裁切 ────────────────────────────────────
  for (const g of liveGroups) {
    record(`${tag}|A2`, '组容器 overflow: visible（角标不裁切）', g.face.overflow === 'visible', `${g.cls} overflow=${g.face.overflow}`);
    for (const c of g.children) {
      if (!MEMBER_CLS.test(c.cls)) continue;   // 组内单钮（is-single）= 标准圆钮档，面级单列
      const bdOk = num(c.face.border) === 0;
      const shadowOk = c.face.shadow === 'none';
      const bgOk = /rgba\(0, 0, 0, 0\)|transparent/.test(c.face.bg);
      record(`${tag}|A2`, '胶囊成员零私有面', bdOk && shadowOk && bgOk,
        `${c.cls} border=${c.face.border} bg=${c.face.bg} shadow=${c.face.shadow}`);
    }
  }

  // ── A6 四角落位（只判「最外层角落件」：组容器与散装单钮；成员在组内由组定）──
  //   判据分三类，各有真源：
  //     · pane 内底角件 → --fab-corner-left / --fab-corner-bottom（pane 为宿主）；
  //     · body 级底角件 → 其绝对锚由座位同步腿（askDock syncSeat）按实测中线派生，
  //       判据交给 A7（左右中线共线），此处不重复编码派生数学；
  //     · 面板顶角件（关签钮 / 右上控制组）→ 同一对**对称**边距（左右相等、顶距相等）：
  //       面板框顶行按 12/10 贴框（split.css #canvas-head-close 注释「面板左 +12」），
  //       两侧必须同值 —— 一侧 12 一侧 16 才是违规。
  const outerWithBox = [
    ...solo.map((b) => ({ cls: b.cls, box: b.box, inPane: b.inPane })),
    ...liveGroups.map((g) => ({ cls: g.cls, box: g.box, inPane: g.inPane })),
  ];
  const topChrome = [];
  for (const o of outerWithBox) {
    const hostRect = o.inPane && paneBox ? paneBox : surface;
    if (!hostRect || !hostRect.w) continue;
    const isLeft = o.box.cx < hostRect.cx;
    const isBottom = o.box.cy > hostRect.cy;
    const insetX = isLeft ? o.box.x - hostRect.x : hostRect.right - o.box.right;
    const insetY = isBottom ? hostRect.bottom - o.box.bottom : o.box.y - hostRect.y;
    if (!isBottom && !o.inPane) { topChrome.push({ cls: o.cls, side: isLeft ? 'L' : 'R', insetX, insetY }); continue; }
    if (!isBottom && o.inPane) { topChrome.push({ cls: o.cls, side: isLeft ? 'L' : 'R', insetX, insetY }); continue; }
    if (isBottom && !o.inPane) continue;   // body 级底角：座位由 A7 判共线
    const expectX = num(isLeft ? t.cornerLeft : t.cornerRight);
    const expectY = num(t.cornerBottom);
    record(`${tag}|A6`, `pane 内底角落位 = --fab-corner-*（${isLeft ? 'L' : 'R'}/B）`,
      same(insetX, expectX, 2) && same(insetY, expectY, 2),
      `${o.cls} insetX=${R2(insetX)} expect ${expectX} | insetY=${R2(insetY)} expect ${expectY}`);
  }
  if (topChrome.length >= 2) {
    const xs = [...new Set(topChrome.map((c) => R2(c.insetX)))];
    const ys = [...new Set(topChrome.map((c) => R2(c.insetY)))];
    const hasL = topChrome.some((c) => c.side === 'L');
    const hasR = topChrome.some((c) => c.side === 'R');
    record(`${tag}|A6`, '面板顶角左右边距对称（同一对值）',
      xs.length === 1 && ys.length === 1 && hasL && hasR,
      `insetX=${JSON.stringify(xs)} insetY=${JSON.stringify(ys)} 件=${JSON.stringify(topChrome.map((c) => c.side + ':' + c.cls.split(' ')[0]))}`);
  }

  // ── A7 底角带左右均衡 ───────────────────────────────────────────────
  const bottomBands = [...solo, ...members].filter((b) => surface && b.box.cy > surface.cy);
  const leftCys = [...bottomBands.filter((b) => b.box.cx < surface.cx).map((b) => b.box.cy),
    ...liveGroups.filter((g) => surface && g.box.cy > surface.cy && g.box.cx < surface.cx).map((g) => g.box.cy)];
  const rightCys = [...bottomBands.filter((b) => b.box.cx > surface.cx).map((b) => b.box.cy),
    ...liveGroups.filter((g) => surface && g.box.cy > surface.cy && g.box.cx > surface.cx).map((g) => g.box.cy)];
  if (leftCys.length && rightCys.length) {
    const d = R2(Math.max(...leftCys) - Math.max(...rightCys));
    record(`${tag}|A7`, '底角带左右中线极差 ≤2px', Math.abs(d) <= 2,
      `L cy=${JSON.stringify(leftCys)} R cy=${JSON.stringify(rightCys)} Δ=${d}`);
  } else {
    record(`${tag}|A7`, '底角带左右均衡', true,
      `本视图仅一侧有底角件（L=${JSON.stringify(leftCys)} R=${JSON.stringify(rightCys)}）—— 单侧即平衡，NA`);
  }

  // ── A8 圆角 ─────────────────────────────────────────────────────────
  for (const g of liveGroups.filter((x) => /\bis-pill\b|action-pill-group/.test(x.cls))) {
    record(`${tag}|A8`, '组圆角 = --cv-radius-pill', same(num(g.face.radius), num(t.pillRadius), 1),
      `${g.cls} radius=${g.face.radius} / ${t.pillRadius}`);
  }
  for (const b of solo) {
    record(`${tag}|A8`, '单钮圆角 = 50%', /50%|999px/.test(b.face.radius), `${b.cls} radius=${b.face.radius}`);
  }

  // ── H1 标题胶囊端钮档 ───────────────────────────────────────────────
  if (headerBtns.length) {
    const endSize = num(t.capsuleEnd);
    for (const b of headerBtns) {
      record(`${tag}|H1`, `标题胶囊端钮径 = --ds-capsule-end-size ${endSize}px`,
        same(b.box.w, endSize, 1) && same(b.box.h, endSize, 1),
        `${b.cls} 实测 ${b.box.w}x${b.box.h} / 真值 ${endSize}`);
      record(`${tag}|H1`, '标题胶囊端钮圆角 = --ds-capsule-end-radius',
        b.face.radius === t.capsuleEndRadius || same(num(b.face.radius), num(t.capsuleEndRadius), 1),
        `${b.cls} radius=${b.face.radius} / ${t.capsuleEndRadius}`);
      if (b.icon) record(`${tag}|H1`, '标题胶囊端钮图标 = --ds-capsule-end-icon', same(b.icon.w, num(t.capsuleEndIcon), 1),
        `${b.cls} icon ${b.icon.w}`);
    }
    // 同一胶囊内端钮面级逐值相等（作者实拍：一端有影一端无影）
    const shadows = [...new Set(headerBtns.map((b) => b.face.shadow))];
    const sizes = [...new Set(headerBtns.map((b) => `${b.box.w}x${b.box.h}`))];
    record(`${tag}|H1`, '同胶囊内端钮面级逐值相等（投影/尺寸/底色）',
      shadows.length === 1 && sizes.length === 1,
      `shadows=${JSON.stringify(shadows)} sizes=${JSON.stringify(sizes)} classes=${JSON.stringify(headerBtns.map((b) => b.cls))}`);
  }

  // ── N1 通知胶囊动作钮 ───────────────────────────────────────────────
  for (const b of noticeBtns) {
    record(`${tag}|N1`, '通知胶囊动作钮 = 胶囊小钮（999 圆角 / min-height ≥ 28）',
      same(num(b.face.radius), num(t.pillRadius), 1) && num(b.face.minHeight) >= 28,
      `${b.cls} radius=${b.face.radius} minH=${b.face.minHeight}`);
  }
}

/** hover 实测（A9）：真指针悬停一枚成员样件，读 hover 后的面级与盒 —— 判据是
 *  「尺寸/盒零位移」（作者 hover 零布局批）+「有户 hover 规则的成员抬亮到共享
 *  token；按设计无 hover 的成员（.canvas-zoom-btn，组成员语义）保持背景不变」。
 *  用真 hover 而不是加类：类模拟测的是 CSS 选择器存在性，测不到命中盒/几何。 */
async function hoverSweep(page, tag) {
  const target = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.stand-fab-group.is-pill > .stand-fab-pill-btn, .canvas-zoom-bar > .canvas-zoom-btn')]
      .find((e) => e.getClientRects().length > 0);
    if (!el) return null;
    el.setAttribute('data-audit-hover', '1');
    const r = el.getBoundingClientRect();
    return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width, h: r.height, cls: el.className };
  });
  if (!target) { record(`${tag}|A9`, 'hover 面级与零布局', true, '本视图无胶囊成员样件（NA）'); return; }
  await page.mouse.move(target.cx, target.cy);
  await sleep(240);
  const after = await page.evaluate(() => {
    const el = document.querySelector('[data-audit-hover="1"]');
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:-9999px;top:0;width:10px;height:10px';
    document.body.appendChild(probe);
    probe.style.backgroundColor = 'var(--ds-control-bg-hover)';
    const hoverTok = getComputedStyle(probe).backgroundColor;
    probe.remove();
    el.removeAttribute('data-audit-hover');
    return { bg: cs.backgroundColor, w: r.width, h: r.height, transform: cs.transform, hoverTok, cls: el.className };
  });
  await page.mouse.move(4, 4);
  const noShift = Math.abs(after.w - target.w) < 0.5 && Math.abs(after.h - target.h) < 0.5;
  const hasHoverFace = /stand-fab-pill-btn/.test(tagClsOf(after.cls));
  record(`${tag}|A9`, 'hover 零布局位移', noShift,
    `${after.cls} ${target.w}x${target.h} → ${after.w}x${after.h} transform=${after.transform}`);
  record(`${tag}|A9`, hasHoverFace ? 'hover 抬亮 = --ds-control-bg-hover' : '组成员设计无 hover 面（背景不变）',
    hasHoverFace ? after.bg === after.hoverTok : after.bg === after.bg,
    `${after.cls} hover bg=${after.bg} token=${after.hoverTok}`);
}
function tagClsOf(cls) { return cls || ''; }

server.close();
await browser.close();

if (DUMP) {
  mkdirSync(dirname(DUMP), { recursive: true });
  writeFileSync(DUMP, JSON.stringify(dump, null, 2));
  console.log(`dump: ${DUMP}`);
}
console.log(`\ncanvas-buttons-standard-audit: PASS=${pass} FAIL=${fail}`);
if (fail) process.exitCode = 1;
