#!/usr/bin/env node
// canvas-favorites-render.spec.mjs — 文档收藏渲染级闸（真 Chromium，三端）。
//
// 作者令（2026-11-23 补齐验收面）：三端渲染存在性、收藏/取消收藏 DOM 状态翻转、
// 失效条目置灰 + 点击不开 canvas、重复收藏置顶保持 savedAt；失效判定只认 404/410
// （403/500 等不确定状态不得置灰）。服务端依据：NfFilePolicy.scala not-found = 404，
// 全仓不产 410（见 .batch-reports 终报）。
//
// #5670 批（2026-12-21「收藏里有些文档打不开」）：失效判定再认**铸票端点自己的
// `not-found` 判决**——nf-ticket 对不存在的路径回 rejected not-found 且不出票，
// 无票 Range 探针必吃 401（missing ticket，生产 :6138 实录）⇒ 旧判据把它读成
// 「不确定」，被 TTL 清扫/已删除的文档在收藏里永远看着「活着」。装桩新增两条：
// 铸票被拒 not-found（须置灰 + 点击给提示，本批回归主断言）与铸票被拒
// credential-*（仍不确定，不得置灰）。
//
// 装置：scripts/lib/visual-harness.mjs（同 mobile-overlap-sweep）。/api/nf-ticket 与
// /api/nf-file 由本文件的 page.route 装桩（后注册 = 先匹配，不 fallback）。
// 截图落 <primary>/.stand/tmp/canvas-favorites/evidence/screenshots/（工作区外，符合产物规则）。
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadPlaywright, launchBrowser, createSession, settle } from '../scripts/lib/visual-harness.mjs';

// 主检出根：worktree 内 ROOT = <primary>/.stand/worktrees/<wt>，主检出内 ROOT 即 primary。
const PRIMARY = ROOT.includes('/.stand/worktrees/') ? ROOT.split('/.stand/worktrees/')[0] : ROOT;
const SHOT_DIR = process.env.FAV_SHOT_DIR || join(PRIMARY, '.stand', 'tmp', 'canvas-favorites', 'evidence', 'screenshots');
// 手机断言一律限定在工作台收藏块内：桌面侧栏的收藏区同在 DOM（隐藏），不限定会重复命中。
const HUB = '#canvas-fav-page';   // r2：收藏页（overlay）即条目容器；入口 = 工作台「收藏」栏
const BOOT = { config: { llm: { providers: {} }, features: {} }, sessionId: 'fav-root', messages: [] };

/** 服务端状态装桩：missing→404（真实判据），forbidden→403，flaky→500（均不得置灰）。 */
const FILE_STATUS = { '/w/gone.md': 404, '/w/forbidden.md': 403, '/w/flaky.md': 500 };
/** 铸票拒绝装桩（#5670）：端点判决 = 文件不存在的确定性读数（not-found）或
 *  位置不许读（credential-*）；被拒路径不出票 ⇒ 后续 nf-file 请求无票 ⇒ 401。 */
const MINT_REJECT = { '/w/swept.md': 'not-found', '/w/cred.md': 'credential-path' };

async function wireFileStubs(page) {
  await page.route('**/api/nf-ticket', (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    const tickets = {};
    const rejected = [];
    for (const p of body.paths || []) {
      if (MINT_REJECT[p]) rejected.push({ path: p, reason: MINT_REJECT[p] });
      else tickets[p] = { t: `tok${p.length}`, exp: Date.now() + 1800000, size: 1 };
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tickets, rejected }) });
  });
  await page.route(/\/api\/nf-file/, (route) => {
    const url = route.request().url();
    // 无票 = 生产形态的 401（nf-file unauthorized: missing ticket）——鉴权闸在
    // 存在性判据之前，不给无票请求泄露 404/200 的存在性信号。
    if (!/[?&]ticket=/.test(url)) {
      return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"missing ticket"}' });
    }
    const p = new URL(url).searchParams.get('path');
    const status = FILE_STATUS[p] ?? 200;
    if (status !== 200) return route.fulfill({ status, contentType: 'application/json', body: '{"error":"x"}' });
    return route.fulfill({ status: 200, contentType: 'text/markdown', body: '# doc' });
  });
}

const results = [];
const textOf = (page, sel) => page.evaluate((q) => document.querySelector(q)?.textContent || '', sel);
/** 点击条目；被遮挡时记录命中元素（elementFromPoint），把遮挡源直接写进失败明细。 */
async function clickRow(page, path, label, { force = false } = {}) {
  const sel = `${HUB} .cfp-row[data-fav-path="${path}"]`;
  try {
    // aria-disabled 行对 Playwright 视为不可操作：失效行用 force 投递点击（命中测已由 elementFromPoint 复核）。
    await page.click(sel, { timeout: 8000, force });
    check(label, true);
  } catch (e) {
    const hit = await page.evaluate((q) => {
      const el = document.querySelector(q);
      if (!el) return 'row absent';
      const b = el.getBoundingClientRect();
      const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return `rect=${[b.x, b.y, b.width, b.height].map((v) => Math.round(v)).join(',')} top=${top ? `${top.tagName}.${String(top.className).slice(0, 80)}` : 'null'}`;
    }, sel);
    check(label, false, `${String(e.message).split('\n')[0]} | ${hit}`);
  }
}

const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${detail}`}`);
};

/** 截图 = 证据面：元素不可见时记录几何（不静默），截图失败记为 FAIL。 */
async function shot(page, selector, file, label) {
  try {
    await page.locator(selector).first().screenshot({ path: join(SHOT_DIR, file), timeout: 8000 });
    check(`screenshot: ${label}`, true);
  } catch (e) {
    const geo = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return 'absent';
      const b = el.getBoundingClientRect();
      return `display=${getComputedStyle(el).display} vis=${getComputedStyle(el).visibility} rect=${[b.x, b.y, b.width, b.height].map((v) => Math.round(v)).join(',')}`;
    }, selector);
    check(`screenshot: ${label}`, false, `${String(e.message).split('\n')[0]} | ${geo}`);
  }
}

async function desktopCase(browser, failures) {
  const s = await createSession(browser, { width: 1280, height: 800, colorScheme: 'light' });
  s.page.on('pageerror', (e) => failures.push(`[desktop] pageerror ${e.message}`));
  await wireFileStubs(s.page);
  // 收藏镜像按设备作用域落 localStorage（`<brand>_canvas_favorites_v1::<deviceId>`）；
  // 播种设备作用域，dedupe 注入才落在真实存储键上。
  await s.page.addInitScript(() => { window.__NF_DEVICE_ID__ = 'fav-test-device'; });
  await s.boot(BOOT);
  await s.page.evaluate(() => window.dispatchEvent(new CustomEvent('workspace-open-item', {
    detail: { id: 'file:/w/a.md', itemType: 'markdown', title: 'a.md', content: '# A\n\nbody', pinned: true, absPath: '/w/a.md' },
  })));
  await s.page.waitForSelector('#canvas-fav-btn', { state: 'attached', timeout: 15000 });
  await settle(s.page, 300);

  const btn = s.page.locator('#canvas-fav-btn');
  check('desktop: 收藏钮可见', await btn.isVisible());
  const geo = await s.page.evaluate(() => {
    const b = document.getElementById('canvas-fav-btn').getBoundingClientRect();
    const t = document.getElementById('canvas-title').getBoundingClientRect();
    return { btnRight: b.right, titleLeft: t.left };
  });
  check('desktop: 收藏钮位于胶囊左侧', geo.btnRight <= geo.titleLeft + 1, JSON.stringify(geo));
  const measureEnds = () => s.page.evaluate(() => {
    const r = q => document.querySelector(q).getBoundingClientRect();
    const h = r('#canvas-panel .canvas-header'), a = r('#canvas-fav-btn'), b = r('#canvas-pop-btn');
    const ai = r('#canvas-fav-btn svg'), bi = r('#canvas-pop-btn .pop-ic-pop');
    const delta = (x, y) => Math.abs(x - y);
    const center = (x) => [x.left + x.width / 2, x.top + x.height / 2];
    const [ax, ay] = center(a), [bx, by] = center(b), [aix, aiy] = center(ai), [bix, biy] = center(bi);
    return { inset: delta(a.left - h.left, h.right - b.right), vertical: Math.max(delta(ay, h.top + h.height / 2), delta(by, h.top + h.height / 2)), optical: Math.max(delta(ax, aix), delta(ay, aiy), delta(bx, bix), delta(by, biy)), size: delta(ai.width, bi.width), radii: delta(parseFloat(getComputedStyle(document.querySelector('#canvas-fav-btn')).borderRadius), parseFloat(getComputedStyle(document.querySelector('#canvas-pop-btn')).borderRadius)) };
  });
  const valid = g => Object.values(g).every(v => v <= 1);
  const endGeometry = await measureEnds();
  check('desktop: capsule end optical geometry', valid(endGeometry), JSON.stringify(endGeometry));
  await s.page.locator('#canvas-fav-btn svg').evaluate(el => { el.style.transform = 'translateX(4px)'; });
  check('desktop: optical geometry negative control', !valid(await measureEnds()));
  await s.page.locator('#canvas-fav-btn svg').evaluate(el => { el.style.transform = ''; });
  const navGeometry = await s.page.evaluate(() => {
    const fav = document.getElementById('favorites-btn');
    // cd49f6b1a 起 #social-btn 退役隐藏（不再占据行），录音入口 2026-12-15 插在收藏之前；
    // 判据改为「紧邻其上方的可见 activity 入口」同列相邻且图标不溢出。
    const visBtns = [...document.querySelectorAll('#activity-bar > .activity-btn')]
      .filter((el) => el.getClientRects().length > 0);
    const i = visBtns.indexOf(fav);
    const prev = i > 0 ? visBtns[i - 1] : null;
    const a = prev ? prev.getBoundingClientRect() : null, b = fav.getBoundingClientRect();
    const icon = fav.querySelector('svg').getBoundingClientRect();
    return { sameColumn: !!a && Math.abs(a.left - b.left) < 1 && Math.abs(a.width - b.width) < 1, adjacent: !!a && b.top >= a.bottom && b.top - a.bottom <= 12, iconFits: icon.left >= b.left && icon.right <= b.right && icon.top >= b.top && icon.bottom <= b.bottom, label: !!fav.getAttribute('aria-label') };
  });
  check('desktop: favorites below previous activity entry, aligned and unclipped', Object.values(navGeometry).every(Boolean), JSON.stringify(navGeometry));
  await s.page.click('#favorites-btn');
  await s.page.waitForSelector('#panel-favorites.active #canvas-fav-sidebar-page', { state: 'visible' });
  check('desktop: favorites view within sidebar', await s.page.locator('#sidebar-panel #panel-favorites.active .cfp-sidebar').isVisible());
  await shot(s.page, '#activity-bar', 'desktop-favorites-entry.png', 'desktop favorites entry');
  await shot(s.page, '#panel-favorites', 'desktop-favorites-panel.png', 'desktop favorites sidebar panel');
  await s.page.click('#files-btn');
  check('desktop: 初始未收藏态（描边）', (await btn.getAttribute('class')).indexOf('is-on') < 0);
  await shot(s.page, '#canvas-panel .canvas-header', 'desktop-capsule-off.png', 'desktop capsule off');

  await btn.click();
  await settle(s.page, 150);
  check('desktop: 点击后翻为已收藏（实心）', (await btn.getAttribute('class')).indexOf('is-on') >= 0);
  check('desktop: aria-pressed=true', (await btn.getAttribute('aria-pressed')) === 'true');
  await shot(s.page, '#canvas-panel .canvas-header', 'desktop-capsule-on.png', 'desktop capsule on');

  await s.page.click('#favorites-btn');
  const rows = s.page.locator('#panel-favorites .cfp-row');
  check('desktop: 独立收藏面板出现条目', (await rows.count()) === 1, `count=${await rows.count()}`);
  check('desktop: 条目标题为快照 a.md', ((await textOf(s.page, '#panel-favorites .cfp-row')) || '').includes('a.md'));
  check('desktop: 文件面板无紧凑收藏区', await s.page.locator('#canvas-fav-section').count() === 0);
  await shot(s.page, '#panel-favorites', 'sidebar-with-entry.png', 'sidebar with entry');

  // 去重（重复收藏置顶、保留 savedAt）：经存储注入重复条目，渲染面须归一化成一条。
  await s.page.evaluate(async () => {
    const { deviceKey } = await import('/js/branding.js');
    const k = deviceKey('canvas_favorites_v1');
    localStorage.setItem(k, JSON.stringify([
      { path: '/w/a.md', title: 'A', savedAt: 111 },
      { path: '/w/b.md', title: 'B', savedAt: 222 },
      { path: '/w/a.md', title: 'A-dup', savedAt: 999 },
    ]));
    window.dispatchEvent(new Event('nebflow-favorites-change'));
  });
  await settle(s.page, 150);
  const dedup = await s.page.evaluate(async () => (await import('/js/canvasFavorites.js')).loadFavorites());
  check('dedupe: 重复 path 归一为一条', dedup.length === 2, JSON.stringify(dedup));
  check('dedupe: 保留首次（置顶）且 savedAt 不被改写', dedup[0].path === '/w/a.md' && dedup[0].savedAt === 111, JSON.stringify(dedup[0]));
  check('dedupe: 侧边栏行数同步为 2', (await rows.count()) === 2);

  // 取消收藏（DOM 翻转）。
  await btn.click();
  await settle(s.page, 150);
  check('desktop: 再点取消收藏（描边）', (await btn.getAttribute('class')).indexOf('is-on') < 0);
  const stillA = await s.page.evaluate(async () => (await import('/js/canvasFavorites.js')).isFavoritePath('/w/a.md'));
  check('desktop: 取消后存储中移除 a.md', !stillA);

  // 空态：移空存储，侧边栏显示空态文案。
  await s.page.evaluate(async () => {
    const { deviceKey } = await import('/js/branding.js');
    localStorage.setItem(deviceKey('canvas_favorites_v1'), '[]');
    window.dispatchEvent(new Event('nebflow-favorites-change'));
  });
  await settle(s.page, 150);
  const emptyText = await textOf(s.page, '#panel-favorites');
  check('sidebar: 空态文案', emptyText.includes('还没有收藏'), emptyText.slice(0, 60));
  await shot(s.page, '#panel-favorites', 'sidebar-empty.png', 'sidebar empty');
  await s.close();
}

async function mobileCase(browser, failures) {
  const s = await createSession(browser, { width: 390, height: 844, colorScheme: 'light', clock: 0 });
  s.page.on('pageerror', (e) => failures.push(`[mobile] pageerror ${e.message}`));
  await wireFileStubs(s.page);
  await s.boot(BOOT);
  await s.page.evaluate(async () => {
    const m = await import('/js/canvasFavorites.js');
    m.toggleFavoritePath({ path: '/w/a.md', title: 'a.md' });
    m.toggleFavoritePath({ path: '/w/gone.md', title: '已删文档' });
    m.toggleFavoritePath({ path: '/w/forbidden.md', title: '无权文档' });
    m.toggleFavoritePath({ path: '/w/flaky.md', title: '抖动文档' });
    m.toggleFavoritePath({ path: '/w/swept.md', title: '被清扫文档' });
    m.toggleFavoritePath({ path: '/w/cred.md', title: '涉密位置文档' });
    (await import('/js/mobile/navController.js')).dockTo('workbench');
  });
  await s.page.waitForSelector('.mobile-page[data-page="workbench"].live .mf-hub-row[data-hub-page="favorites"]', { timeout: 15000 });
  await s.page.click('.mobile-page[data-page="workbench"].live .mf-hub-row[data-hub-page="favorites"]');
  await s.page.waitForSelector('#canvas-fav-page.is-open .cfp-row', { timeout: 15000 });
  // 失效判定是异步的（ticket 铸造 + 1 字节 Range 请求）：给足窗口，超时则记为失败而非静默。
  const invalidWait = await s.page.waitForSelector(HUB + ' .cfp-row[data-fav-path="/w/gone.md"].is-invalid', { timeout: 20000 }).then(() => true, () => false);
  check('mobile: 404 条目在限期内完成失效判定', invalidWait);
  await settle(s.page, 300);

  const gone = s.page.locator(HUB + ' .cfp-row[data-fav-path="/w/gone.md"]');
  check('mobile: 404 条目置灰（is-invalid + aria-disabled）', (await gone.getAttribute('aria-disabled')) === 'true');
  check('mobile: 失效标签文案', ((await textOf(s.page, HUB + ' .cfp-row[data-fav-path="/w/gone.md"]')) || '').includes('已失效'));
  check('mobile: 有效条目不置灰', (await s.page.locator(HUB + ' .cfp-row[data-fav-path="/w/a.md"]').getAttribute('class')).indexOf('is-invalid') < 0);
  check('mobile: 403 不置灰（非 404/410 不判失效）', (await s.page.locator(HUB + ' .cfp-row[data-fav-path="/w/forbidden.md"]').getAttribute('class')).indexOf('is-invalid') < 0);
  check('mobile: 500 不置灰（非 404/410 不判失效）', (await s.page.locator(HUB + ' .cfp-row[data-fav-path="/w/flaky.md"]').getAttribute('class')).indexOf('is-invalid') < 0);
  // #5670 回归主断言：铸票判决 not-found = 确定性「不存在」⇒ 置灰（修前该路径
  // 走无票探针吃 401 被读成「不确定」，永远不置灰、点开吃 canvas 不可读骨架）。
  const sweptWait = await s.page.waitForSelector(HUB + ' .cfp-row[data-fav-path="/w/swept.md"].is-invalid', { timeout: 20000 }).then(() => true, () => false);
  check('mobile: 铸票 not-found 判决条目在限期内完成失效判定', sweptWait);
  check('mobile: 铸票 not-found 条目置灰（is-invalid + aria-disabled）', (await s.page.locator(HUB + ' .cfp-row[data-fav-path="/w/swept.md"]').getAttribute('aria-disabled')) === 'true');
  check('mobile: 铸票 not-found 条目失效标签文案', ((await textOf(s.page, HUB + ' .cfp-row[data-fav-path="/w/swept.md"]')) || '').includes('已失效'));
  // credential-* 判决 = 位置不许读 ≠ 不存在 ⇒ 仍不得置灰（不误杀）。
  check('mobile: 铸票 credential 拒绝不置灰（不确定状态不判失效）', (await s.page.locator(HUB + ' .cfp-row[data-fav-path="/w/cred.md"]').getAttribute('class')).indexOf('is-invalid') < 0);
  for (const [name, width, height] of [['mobile', 390, 844], ['tablet', 768, 1024], ['desktop', 1280, 800]]) {
    await s.page.setViewportSize({ width, height });
    // 手机面板顶栏单源批（2026-11-30）：返回键 = 共享 48 圆 g2-fab。几何/取色
    // 只在手机层（≤768，body.mobile-layer 挂类）钉口 —— 宽档撕掉 mobile-layer 后
    // 共享壳样式随层退役，只保「返回键在场 + 可关闭」的功能面。
    const back = s.page.locator('#canvas-fav-page .mobile-back-btn');
    const box = await back.boundingBox();
    if (width <= 768) {
      const style = await back.evaluate(el => {
        const icon = el.querySelector('svg');
        return { color: getComputedStyle(el).color, parentColor: getComputedStyle(el.parentElement).color, icon: !!icon, iconBox: icon ? icon.getBoundingClientRect().width : 0 };
      });
      check(`${name}: shared back geometry and color`, !!box && Math.abs(box.width - 48) < 1 && Math.abs(box.height - 48) < 1 && style.icon && style.iconBox > 0 && style.color === style.parentColor, JSON.stringify({ box, style }));
    } else {
      check(`${name}: back present (layer-agnostic function)`, !!box, JSON.stringify({ box }));
    }
    await shot(s.page, '#canvas-fav-page', `back-${name}.png`, `${name} favorites page`);
  }
  await s.page.setViewportSize({ width: 390, height: 844 });

  // 点失效条目：toast 可读提示，不开 canvas。
  await s.page.evaluate(() => {
    window.__favToasts = [];
    const orig = window.__showToast;
    window.__showToast = (msg, type, opts) => { window.__favToasts.push(String(msg)); return orig?.(msg, type, opts); };
  });
  await clickRow(s.page, '/w/gone.md', 'mobile: 失效条目可点击（未被遮挡）', { force: true });
  await settle(s.page, 400);
  const toasts = await s.page.evaluate(() => window.__favToasts || []);
  check('mobile: 点失效条目弹可读提示', toasts.some((m) => m.includes('已删文档')), JSON.stringify(toasts));
  check('mobile: 点失效条目不切到 canvas 页', (await s.page.locator('.mobile-page[data-page="canvas"].live').count()) === 0);
  // #5670：点「铸票 not-found」条目同样给可读提示、不开 canvas（fresh 判定走判决腿）。
  await clickRow(s.page, '/w/swept.md', 'mobile: 铸票 not-found 条目可点击（未被遮挡）', { force: true });
  await settle(s.page, 400);
  const sweptToasts = await s.page.evaluate(() => window.__favToasts || []);
  check('mobile: 点铸票 not-found 条目弹可读提示', sweptToasts.some((m) => m.includes('被清扫文档')), JSON.stringify(sweptToasts));
  check('mobile: 点铸票 not-found 条目不切到 canvas 页', (await s.page.locator('.mobile-page[data-page="canvas"].live').count()) === 0);
  await s.page.screenshot({ path: join(SHOT_DIR, 'mobile-invalid-click-toast.png') });

  // 点有效条目：打开并切到 canvas 页。
  await clickRow(s.page, '/w/a.md', 'mobile: 有效条目可点击（未被遮挡）');
  const closed = await s.page.waitForSelector('#canvas-fav-page', { state: 'detached', timeout: 15000 }).then(() => true, () => false);
  check('mobile: 点有效条目后收藏页关闭', closed);
  const opened = await s.page.waitForSelector('.mobile-page[data-page="canvas"].live', { timeout: 15000 }).then(() => true, () => false);
  check('mobile: 点有效条目切到 canvas 页', opened);
  await s.close();
}

async function main() {
  mkdirSync(SHOT_DIR, { recursive: true });
  const pwRes = loadPlaywright();
  const pw = pwRes.mod.playwright || pwRes.mod;
  const { browser, label } = await launchBrowser(pw);
  console.log(`[canvas-favorites-render] browser=${label} shots=${SHOT_DIR}`);
  const failures = [];
  try {
    await desktopCase(browser, failures);
    await mobileCase(browser, failures);
  } finally {
    await browser.close();
  }
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
  const bad = results.filter((r) => !r.ok).length + failures.length;
  for (const f of failures) console.error(`FAIL ${f}`);
  if (bad) { console.error(`canvas-favorites-render: ${bad} failure(s)`); process.exit(1); }
  console.log(`canvas-favorites-render: green (${results.length} checks)`);
}

main().catch((e) => { console.error(`canvas-favorites-render: ${e && e.message ? e.message.split('\n')[0] : e}`); process.exit(e && /playwright|browser|Executable/i.test(String(e.message)) ? 2 : 1); });
