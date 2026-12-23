#!/usr/bin/env node
// tests/mobile-daemon-card-layout.spec.mjs
// ─────────────────────────────────────────────────────────────────────────────
// 「常驻进程卡片布局」批判据（作者 2026-12-23 10:23 真机截图，后台面板「后台任务」页
// → 常驻进程分节行 = daemons.js daemonRowHtml，fix/mobile-daemon-card-layout-20261223 批）：
//   ① 同一横行里「已停止」徽章 + 自启动开关 + 一排圆钮互相压字（开关压住 localhost 文本）；
//   ② 长命令路径横向溢出卡片与屏幕（nowrap 压死 overflow-wrap）；
//   ③ 行内圆钮过多（4-5 颗并排）——手机层动作合并（返工 2026-12-23 · 作者口径
//      「我说的合并是指像我们右上角的按钮一样」：同一颗玻璃胶囊容器并排全量
//      动作图标钮，即顶栏右上 .bot-topbar-pill 那颗形态；不是「更多 ⋯」+底部动作单）；
//   ④ 状态圆点孤行（.bg-daemon-line1 flex-wrap 挤行时圆点独占一行）。
//
// 判据（全部 boundingBox / computed 实测，不靠肉眼、不靠截图）：
//   L1 横向零溢出：载体 scrollWidth ≤ clientWidth + 1，且行内可见元素右缘不出载体右缘 + 0.6px。
//   L2 控件零压字：行内控件件（开关/按钮）× 文本件（点/名/徽章/端口/自启动/命令）
//      两两矩形交面积 < 1px²。
//   L3 圆点不孤行：状态圆点与同行名字的垂直中心距 ≤ 两者短边 × 0.6（同一文本行）。
//   L4 手机档动作胶囊组（返工判）：每行**同一颗** .ds-btn-row--icon 玻璃胶囊容器
//      并排全量动作钮（成员钮透明无逐钮圆片、触控边 ≥ 40px、删除钮保有语义色）；
//      无「更多 ⋯」触发、无底部动作单残留；每钮仍可点（restart 实发动作请求 +
//      日志弹层开合）。（仅手机层判；桌面档维持 g2-fab 圆钮展开态，bg-resident-section R4 判。）
//   L5 命令行完整值在手：行内 cmd 有 title 全值，且横向被钳
//      （scrollWidth ≤ clientWidth + 1，截断不外溢）。
// 四档：桌面 1440×900 / 手机 390×844 × 深/浅两色（与 autotask-visual 同表）。
//
// 用法：
//   node tests/mobile-daemon-card-layout.spec.mjs --shots <dir> [--tag before|after]
//   node tests/mobile-daemon-card-layout.spec.mjs --no-shots
// 退出码：全 PASS → 0；有 FAIL → 1。
// ─────────────────────────────────────────────────────────────────────────────
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchBrowser, loadPlaywright, createSession, settle } from '../scripts/lib/visual-harness.mjs';

const argv = process.argv.slice(2);
const argOf = (/** @type {string} */ n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const shotsDir = argOf('--shots') ? resolve(argOf('--shots')) : null;
const tag = argOf('--tag') || 'run';
const wantShots = !argv.includes('--no-shots');

// ── 数据夹具（作者真机截图同款场景：stopped + 长路径命令 + 端口；另加 running/带配置）──
const DAEMONS = [
  {
    id: 'dm-ustc', name: 'USTC 中转号池 代理', status: 'stopped', port: 8791, portOpen: true,
    command: 'D:\\stand-cache\\toolchain\\node\\node-v22.20.0-win-x64\\npm.cmd run proxy',
    autoStart: true, hasConfigPanel: false, recentOutput: '',
  },
  {
    id: 'dm-vite', name: '前端 dev server', status: 'running', port: 5173, portOpen: true,
    command: 'npm run dev -- --port 5173', autoStart: true, hasConfigPanel: true,
    recentOutput: 'VITE v5.4.2  ready in 412 ms\n➜  Local:   http://localhost:5173/\n',
  },
];

/** /api/daemons 动态应答（产品取数路径 fetchDaemons 吃这份；与 bg-resident-section 同法）。
 *  非 GET 一律记入 state.posts（L4d「每钮仍可点」的实发请求证据）。
 *  @param {any} page @param {{list:any[], posts?:{method:string,url:string}[]}} state */
function interceptDaemons(page, state) {
  void page.route('**/api/daemons**', (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ daemons: state.list }) });
    }
    state.posts?.push({ method: req.method(), url: req.url() });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
}

// ── 页内探针：一次性读回 L1..L5 的全部实测值，判定留在 Node 侧 ────────────────
function probe() {
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
  };
  const cls = (el) => String(el.className || el.tagName).trim().split(/\s+/).slice(0, 3).join('.');
  const interArea = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));

  const carrier = document.getElementById('bg-dropdown');
  if (!carrier) return { error: 'carrier missing' };
  const rows = [...carrier.querySelectorAll('.bg-daemon-row')].filter(visible);

  // L1 横向零溢出
  const scrollOverflowPx = carrier.scrollWidth - carrier.clientWidth;
  const cRect = rect(carrier);
  /** @type {string[]} */
  const edgeSpills = [];
  for (const row of rows) {
    for (const el of row.querySelectorAll('*')) {
      if (!visible(el)) continue;
      const r = rect(el);
      if (r.right > cRect.right + 0.6) edgeSpills.push(`${cls(el)} right=${Math.round(r.right)} > carrier ${Math.round(cRect.right)}`);
    }
  }

  // L2 控件零压字 + L3 圆点同行 + L4 胶囊组 + L5 cmd 钳制
  /** @type {string[]} */
  const overlaps = [];
  /** @type {string[]} */
  const dotOffenders = [];
  const perRow = [];
  for (const row of rows) {
    const ctrls = [...row.querySelectorAll('.bg-daemon-controls .nb-toggle, .bg-daemon-controls button')].filter(visible).map((el) => ({ cls: cls(el), r: rect(el) }));
    const texts = [...row.querySelectorAll('.bg-daemon-dot, .bg-task-name, .bg-daemon-badge, .bg-daemon-port, .bg-daemon-uptime, .bg-daemon-cmd')].filter(visible).map((el) => ({ cls: cls(el), r: rect(el) }));
    for (const c of ctrls) {
      for (const t of texts) {
        const area = interArea(c.r, t.r);
        if (area >= 1) overlaps.push(`${c.cls} × ${t.cls} = ${Math.round(area)}px²`);
      }
    }
    const dot = row.querySelector('.bg-daemon-dot');
    const name = row.querySelector('.bg-task-name');
    if (dot && name && visible(dot) && visible(name)) {
      const dr = rect(dot);
      const nr = rect(name);
      const dy = Math.abs(dr.y + dr.h / 2 - (nr.y + nr.h / 2));
      if (dy > Math.min(dr.h, nr.h) * 0.6) dotOffenders.push(`dy=${Math.round(dy)}px (dot h=${Math.round(dr.h)}, name h=${Math.round(nr.h)})`);
    }
    // L4 胶囊组实测：容器数 / 容器内钮数 / 成员透明 / 触控边 / 删除语义色
    const ctrlsCol = row.querySelector('.bg-daemon-controls');
    const capsules = ctrlsCol ? [...ctrlsCol.querySelectorAll(':scope > .ds-btn-row--icon')] : [];
    const iconBtns = [...row.querySelectorAll('.bg-daemon-controls .ds-btn-row__item--icon')].filter(visible);
    const inCapsule = iconBtns.filter((b) => capsules.some((c) => c.contains(b))).length;
    const memberBgTransparent = iconBtns.length > 0 && iconBtns.every((b) => {
      const bg = getComputedStyle(b).backgroundColor;
      return bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
    });
    const minEdge = iconBtns.length
      ? Math.round(Math.min(...iconBtns.map((b) => { const r = b.getBoundingClientRect(); return Math.min(r.width, r.height); })))
      : 0;
    const delBtn = iconBtns.find((b) => b.getAttribute('data-daemon-act') === 'delete');
    const refBtn = iconBtns.find((b) => b.getAttribute('data-daemon-act') === 'restart');
    const dangerDistinct = !delBtn || !refBtn || getComputedStyle(delBtn).color !== getComputedStyle(refBtn).color;
    const cmds = [...row.querySelectorAll('.bg-daemon-cmd')].filter(visible).map((el) => ({
      title: el.getAttribute('title') || '',
      ws: getComputedStyle(el).whiteSpace,
      te: getComputedStyle(el).textOverflow,
    }));
    perRow.push({
      id: row.getAttribute('data-daemon-id'),
      iconBtns: iconBtns.length,
      capsules: capsules.length,
      inCapsule,
      memberBgTransparent,
      minEdge,
      dangerDistinct,
      cmds,
    });
  }

  return {
    bodyMobileLayer: document.body.classList.contains('mobile-layer'),
    scrollOverflowPx,
    edgeSpills: edgeSpills.slice(0, 6),
    overlaps: overlaps.slice(0, 6),
    dotOffenders: dotOffenders.slice(0, 4),
    rows: perRow,
    // L4c 无残留：「更多」触发钮与底部动作单（返工前的形态）全部不在场
    moreSheetGone: !document.getElementById('bg-daemon-more-overlay')
      && !document.querySelector('[data-daemon-act="more"]')
      && document.querySelectorAll('.bg-daemon-more-backdrop, .bg-daemon-more-sheet, .bg-daemon-more-item').length === 0,
    viewport: { w: innerWidth, h: innerHeight },
  };
}

// ── 判定脚手架 ──────────────────────────────────────────────────────────────
/** @type {{id:string, ok:boolean, note:string}[]} */
const checks = [];
/** @param {string} id @param {boolean} ok @param {string} note */
function check(id, ok, note) { checks.push({ id, ok, note }); return ok; }

/**
 * 一档（视口 + 配色 + 面）跑完：开后台面板 → 量 L1..L5 → 截图。
 * @param {any} browser
 * @param {{id:string,width:number,height:number,mobile:boolean,colorScheme:'light'|'dark'}} spec
 */
async function runLeg(browser, spec) {
  const session = await createSession(browser, {
    width: spec.width, height: spec.height, hasTouch: spec.mobile, isMobile: spec.mobile, colorScheme: spec.colorScheme,
  });
  const t = `${tag} ${spec.id}/${spec.colorScheme}`;
  const state = { list: structuredClone(DAEMONS), posts: [] };
  try {
    interceptDaemons(session.page, state);
    await session.boot({ sessionId: 'daemon-layout-root', messages: [] });
    await settle(session.page, 500);
    // 手机层 = 「后台任务」页（作者实拍入口）；桌面 = 后台智能体键同一开面臂。
    if (spec.mobile) {
      await session.page.evaluate(() => import('/js/mobile/navController.js').then((m) => m.pushPage('background')));
    } else {
      await session.page.evaluate(() => { /** @type {any} */ (document.getElementById('bgagent-indicator'))?.click(); });
    }
    await session.page.waitForSelector('#bg-dropdown:not(.hidden)', { state: 'attached', timeout: 8000 });
    await settle(session.page, 600);

    if (wantShots && shotsDir) {
      mkdirSync(shotsDir, { recursive: true });
      await session.page.screenshot({ path: join(shotsDir, `daemon-layout-${tag}-${spec.id}-${spec.colorScheme}.png`), animations: 'disabled' });
      if (spec.mobile) {
        const row = session.page.locator('.bg-daemon-row').first();
        if (await row.count()) {
          await row.screenshot({ path: join(shotsDir, `daemon-layout-${tag}-${spec.id}-${spec.colorScheme}-closeup.png`), animations: 'disabled' });
        }
      }
    }

    const data = await session.page.evaluate(probe);
    if (data.error) { check(`${t} 运行`, false, data.error); return; }

    console.log(`  [${t}] body.mobile-layer=${data.bodyMobileLayer} 行数=${data.rows.length}`);

    // L1 横向零溢出
    check(`${t} L1 横向零溢出`,
      data.scrollOverflowPx <= 1 && data.edgeSpills.length === 0,
      `载体 scrollWidth-clientWidth=${data.scrollOverflowPx}px · 行内出缘 ${data.edgeSpills.length} 处${data.edgeSpills.length ? '：' + data.edgeSpills.join(' · ') : ''}`);

    // L2 控件零压字
    check(`${t} L2 控件零压字`, data.overlaps.length === 0,
      data.overlaps.length ? `压字 ${data.overlaps.length} 对：${data.overlaps.join(' · ')}` : `控件×文本 两两交面积全 0（行 ${data.rows.length}）`);

    // L3 圆点不孤行
    check(`${t} L3 圆点不孤行`, data.dotOffenders.length === 0,
      data.dotOffenders.length ? data.dotOffenders.join(' · ') : '圆点与名字同一文本行');

    // L4 手机档动作胶囊组（返工判 2026-12-23 · 作者口径「像右上角按钮一样」）
    if (spec.mobile) {
      const expectedBtns = (d) => 1 /* 启/停 */
        + 1 /* 重启 */ + 1 /* 日志 */
        + (d.hasConfigPanel ? 1 : 0) /* 配置 */
        + ((d.status === 'running' || d.status === 'starting') ? 0 : 1) /* 删除 */;
      const caps = data.rows.map((r) => r.capsules);
      const counts = data.rows.map((r) => r.iconBtns);
      const inCaps = data.rows.map((r) => r.inCapsule);
      const wantCounts = DAEMONS.map(expectedBtns);
      const countOk = counts.length === wantCounts.length && counts.every((n, i) => n === wantCounts[i]);
      const oneCapsule = caps.length === counts.length && caps.every((n) => n === 1) && inCaps.every((n, i) => n === counts[i]);
      check(`${t} L4a 全量动作并排在同一颗胶囊容器`, oneCapsule && countOk,
        `各行容器数=[${caps.join(', ')}] 容器内/可见=[${inCaps.join('/')}/${counts.join(',')}] 期望=[${wantCounts.join(', ')}]`);
      const membersOk = data.rows.length > 0 && data.rows.every((r) => r.memberBgTransparent && r.minEdge >= 40 && r.dangerDistinct);
      check(`${t} L4b 胶囊成员形态（透明成员 · 触控边≥40 · 删除语义色）`, membersOk,
        `透明=${data.rows.map((r) => r.memberBgTransparent).join(',')} · minEdge=[${data.rows.map((r) => r.minEdge).join(',')}]px · 删除语义色=${data.rows.map((r) => r.dangerDistinct).join(',')}`);
      check(`${t} L4c 无「更多」触发、无底部动作单残留`, data.moreSheetGone,
        data.moreSheetGone ? 'more 触发钮 / #bg-daemon-more-overlay / .bg-daemon-more-* 全部不在场' : '存在 more 触发钮或动作单残留');
      // L4d 每钮仍可点：真实点击走同一分发臂 —— restart 实发 POST 动作请求；
      // log 打开日志弹层且 Escape 可关。
      const postsBefore = state.posts.length;
      await session.page.locator('.bg-daemon-controls [data-daemon-act="restart"]').first().click();
      await settle(session.page, 400);
      const restartPost = state.posts.slice(postsBefore)
        .find((p) => p.method === 'POST' && /\/api\/daemons\/[^/]+\/restart$/.test(p.url));
      const logOpened = await session.page.evaluate(() => {
        const btn = /** @type {any} */ (document.querySelector('.bg-daemon-controls [data-daemon-act="log"]'));
        btn?.click();
        return !!document.getElementById('bg-daemon-log-overlay');
      });
      await settle(session.page, 250);
      const logClosed = await session.page.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return !document.getElementById('bg-daemon-log-overlay');
      });
      check(`${t} L4d 每钮仍可点（restart 实发请求 · log 弹层开合）`, !!restartPost && logOpened && logClosed,
        `restart POST=${restartPost ? restartPost.url : '未发出'} · log 开=${logOpened} 关=${logClosed}`);
    }

    // L5 命令行完整值在手：title = 夹具全值（逐字等值）；行内档默认单行钳制
    //（ellipsis 档下 scrollWidth>clientWidth 是预期，paint 不出盒由 L1 出缘判兜底）。
    const cmdRows = data.rows.filter((r) => r.cmds.length > 0);
    const cmdOk = cmdRows.length > 0 && cmdRows.every((r) => {
      const want = DAEMONS.find((d) => d.id === r.id)?.command || '';
      return r.cmds.every((c) => c.title === want && c.ws === 'nowrap');
    });
    check(`${t} L5a cmd 全值在手（title 逐字）+ 单行钳制`, cmdOk,
      cmdRows.map((r) => {
        const want = DAEMONS.find((d) => d.id === r.id)?.command || '';
        return r.cmds.map((c) => `title=${c.title === want ? '全值' : '缺'} ws=${c.ws} te=${c.te}`).join(' · ');
      }).join(' · ') || '无 cmd 行');

    // L5b 点击展开/收起（手机无 hover 的全值兜底；.is-open 换回换行态）。
    const expand = await session.page.evaluate(() => {
      const code = /** @type {HTMLElement|null} */ (document.querySelector('.bg-daemon-line2 .bg-daemon-cmd'));
      if (!code) return null;
      const before = getComputedStyle(code).whiteSpace;
      code.click();
      const during = getComputedStyle(code).whiteSpace;
      const open = code.classList.contains('is-open');
      code.click();
      const after = getComputedStyle(code).whiteSpace;
      return { before, during, open, after };
    });
    check(`${t} L5b cmd 点击展开/收起`, !!expand && expand.before === 'nowrap' && expand.during === 'normal' && expand.open && expand.after === 'nowrap',
      expand ? `ws: ${expand.before} → ${expand.during} (is-open=${expand.open}) → ${expand.after}` : '无 cmd 行');
  } catch (error) {
    check(`${t} 运行`, false, String(error && error.message ? error.message : error).split('\n')[0]);
  } finally {
    await session.close();
  }
}

// ── 跑四档 ──────────────────────────────────────────────────────────────────
const pwLoader = loadPlaywright();
const { browser, label: browserLabel } = await launchBrowser(pwLoader.mod, {});
const legs = [
  { id: 'desktop-1440x900', width: 1440, height: 900, mobile: false, colorScheme: 'dark' },
  { id: 'mobile-390x844', width: 390, height: 844, mobile: true, colorScheme: 'dark' },
  { id: 'desktop-1440x900', width: 1440, height: 900, mobile: false, colorScheme: 'light' },
  { id: 'mobile-390x844', width: 390, height: 844, mobile: true, colorScheme: 'light' },
];
try {
  for (const leg of legs) await runLeg(browser, leg);
} finally {
  await browser.close();
}
console.log(`\ndaemon-card-layout[${tag}] · browser = ${browserLabel}`);
for (const c of checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.id} — ${c.note}`);
const failed = checks.filter((c) => !c.ok);
console.log(`\ndaemon-card-layout[${tag}]: ${checks.length - failed.length} PASS / ${failed.length} FAIL`);
process.exitCode = failed.length ? 1 : 0;
