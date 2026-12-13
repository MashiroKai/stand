#!/usr/bin/env node
// capture-cu-write-panel.mjs — CU 写类管理面板（设置页单点落位）真机取证图采集（真 Chromium，零端口）
//
// cu-bu-gaps-20261213（作者 2026-12-13 拍板 P2 **方案 A：全部集中在设置页**）；
// 2026-12-13 21:10 作者追加裁定（逐字）：「修复，并且这个面板要做成点击展开的，而不是
// 直接显示。」⇒ 本脚本采**两个状态**并逐项断言：
//   ① 收起态（默认）：入口行在、`aria-expanded="false"`、面板容器 hidden（内容零上屏）、
//      摘要读数与 status 载荷一致；390px 手机档所有按钮 scrollWidth <= clientWidth（零裁切）。
//   ② 展开态（点击入口行）：`aria-expanded="true"`、面板可见、全部控件与每会话熔断快照
//      真实成画、0 产品 JS 异常、0 横向溢出、0 按钮文字裁切；再点一次回到收起态（回环）。
//
// 每张图**采到即断言过**（不拿没核对的图充数）。
//
// 用法：node scripts/capture-cu-write-panel.mjs --out=<dir>
// 产物：<out>/cu-write-panel-{desktop,mobile}-{light,dark}-{collapsed,expanded,expanded-rows}.png
//
// 🔴 零端口零进程：走 scripts/lib/visual-harness.mjs 的 page.route 打桩 + MockWS 帧注入
// （capture-cu-write-card.mjs 同款先例）。

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadPlaywright, launchBrowser, createSession } from './lib/visual-harness.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;
const OUT = arg('out', join(tmpdir(), 'cu-write-panel-captures'));

mkdirSync(OUT, { recursive: true });

// 面板数据源（GET /api/desktop-write/status）的夹具载荷：两个会话，覆盖
// 「正常」「达上限」「连败暂停」「会话停手」四种行形态，让面板的每一档徽标都被采到。
const WRITE_STATUS = {
  enabled: true,
  sessionLimit: 3,
  sessionLimitDefault: 3,
  sessionLimitMin: 1,
  sessionLimitMax: 50,
  cardTimeoutSec: 300,
  killAll: false,
  allowAll: false,
  stoppedSessions: ['cubu-session-b'],
  allowedSessions: [],
  sessions: [
    { session: 'cubu-session-a', approved: 1, limit: 3, consecFail: 0, consecFailLimit: 2, pausedForSec: 0, stopped: false, allowAll: false },
    { session: 'cubu-session-b', approved: 3, limit: 3, consecFail: 2, consecFailLimit: 2, pausedForSec: 420, stopped: true, allowAll: false },
  ],
};

// 摘要矩阵：收起态摘要必须随真实状态变（关 / 开 + 上限 / 急停三档）。
const SUMMARY_MATRIX = [
  { id: 'off', status: { ...WRITE_STATUS, enabled: false, killAll: false }, expect: '已关闭' },
  { id: 'on', status: WRITE_STATUS, expect: '已开启 · 上限 3' },
  { id: 'frozen', status: { ...WRITE_STATUS, enabled: true, killAll: true }, expect: '已急停' },
];

const GEARS = [
  { id: 'desktop', width: 1440, height: 900, mobile: false },
  { id: 'mobile', width: 390, height: 844, mobile: true },
];

/** 打开设置页并滚到 CU 写类卡（桌面 = 活动栏设置钮；手机 = 工作台 hub 行）。 */
async function openPanel(page, gear) {
  if (gear.mobile) {
    await page.locator('#mobile-dock .dock-key[data-dock="workbench"]').click();
    await page.waitForFunction(() => !!document.querySelector('.mobile-page[data-page="workbench"].live'), null, { timeout: 15000 });
    await page.locator('.mobile-page[data-page="workbench"] .mf-hub-row[data-hub-page="settings"]').first().click();
    await page.waitForFunction(() => !!document.querySelector('.mobile-page[data-page="settings"].live'), null, { timeout: 15000 });
  } else {
    await page.locator('#settings-btn').click();
    await page.waitForFunction(() => document.getElementById('settings-overlay')?.classList.contains('on'), null, { timeout: 15000 });
  }
  await page.waitForFunction(() => !!document.querySelector('#desktop-write-entry'), null, { timeout: 15000 });
  // 让开顶部常驻层（桌面 = 设置标题条，手机 = 返回钮 + 设置药丸），别把入口行压在它下面。
  await page.evaluate(() => {
    const row = document.getElementById('desktop-write-entry');
    const scroller = row?.closest('#settings-content') || document.getElementById('settings-content');
    if (!row || !scroller) return;
    scroller.scrollTop = Math.max(0, row.getBoundingClientRect().top + scroller.scrollTop - 120);
  });
  // 收起态摘要先落真值（一次真 status 拉取打底），再开始断言。
  await page.waitForFunction(() => {
    const el = document.getElementById('desktop-write-summary');
    return !!el && el.textContent.trim() !== '…';
  }, null, { timeout: 15000 });
}

/** 收起态读数（内容是否零上屏 + 按钮是否零裁切）。 */
const readCollapsed = () => {
  const entry = document.getElementById('desktop-write-entry');
  const panel = document.getElementById('desktop-write-panel');
  const summary = document.getElementById('desktop-write-summary');
  const row = document.getElementById('desktop-write-section');
  const doc = document.documentElement;
  const scroller = document.getElementById('settings-content');
  return {
    entryShown: !!entry && entry.getBoundingClientRect().height > 0,
    ariaExpanded: entry?.getAttribute('aria-expanded'),
    ariaControls: entry?.getAttribute('aria-controls'),
    panelHidden: !!panel?.hidden,
    panelHeight: panel ? Math.round(panel.getBoundingClientRect().height) : -1,
    summaryText: summary?.textContent?.trim() || '',
    summaryTone: summary?.dataset?.tone || '',
    entryText: (entry?.textContent || '').replace(/\s+/g, ' ').trim(),
    noDocOverflowX: doc.scrollWidth <= window.innerWidth + 1,
    noScrollerOverflowX: !scroller || scroller.scrollWidth <= scroller.clientWidth + 1,
    noCardOverflowX: !row || row.scrollWidth <= row.clientWidth + 1,
    clip: (() => {
      // 面板内（含入口行）所有按钮的文字裁切读数：scrollWidth > clientWidth = 文字被剪。
      // 开关（.nb-toggle）不计：它的 knob 盒本来比可见框宽 3px，是开关几何不是文字裁切。
      const nodes = [document.getElementById('desktop-write-entry')]
        .concat([...document.querySelectorAll('#desktop-write-panel button:not(.nb-toggle)')])
        .filter(Boolean);
      const rows = nodes.map((b) => ({
        id: b.id || (b.textContent || '').trim().slice(0, 10),
        sw: b.scrollWidth,
        cw: b.clientWidth,
        clipped: b.scrollWidth > b.clientWidth,
      }));
      return {
        count: rows.length,
        clipped: rows.filter((x) => x.clipped).map((x) => `${x.id} ${x.sw}>${x.cw}`),
        rows,
      };
    })(),
  };
};

/** 展开态读数（控件/快照是否真实成画 + 零溢出零裁切）。 */
const readExpanded = () => {
  const entry = document.getElementById('desktop-write-entry');
  const panel = document.getElementById('desktop-write-panel');
  const card = document.getElementById('desktop-write-section');
  const scroller = document.getElementById('settings-content');
  const doc = document.documentElement;
  const rows = [...document.querySelectorAll('#desktop-write-sessions .desktop-write-session-row')];
  const vis = (n) => !!n && n.getBoundingClientRect().height > 0;
  // 开关（.nb-toggle）不计：knob 盒比可见框宽 3px 属开关几何，不是文字裁切。
  const nodes = [entry]
    .concat([...document.querySelectorAll('#desktop-write-panel button:not(.nb-toggle)')])
    .filter(Boolean);
  const btnRows = nodes.map((b) => ({
    id: b.id || (b.textContent || '').trim().slice(0, 10),
    sw: b.scrollWidth,
    cw: b.clientWidth,
    clipped: b.scrollWidth > b.clientWidth,
  }));
  return {
    ariaExpanded: entry?.getAttribute('aria-expanded'),
    panelVisible: vis(panel),
    enabledPainted: !!document.getElementById('toggle-desktop-write')?.classList.contains('on'),
    limitValue: document.getElementById('desktop-write-limit')?.value,
    cardTimeout: document.getElementById('desktop-write-timeout')?.textContent,
    killState: document.getElementById('desktop-write-kill-state')?.textContent,
    hasKillBtns:
      !!document.getElementById('desktop-write-kill') &&
      !!document.getElementById('desktop-write-resume') &&
      !!document.getElementById('desktop-write-allow-all'),
    sessionRows: rows.length,
    sessionBadges: rows.map((r) => r.textContent.replace(/\s+/g, ' ').trim()),
    noDocOverflowX: doc.scrollWidth <= window.innerWidth + 1,
    noPanelOverflowX: card ? card.scrollWidth <= card.clientWidth + 1 : false,
    noScrollerOverflowX: !scroller || scroller.scrollWidth <= scroller.clientWidth + 1,
    helpText: ((panel?.textContent || '').includes('急停') || (panel?.textContent || '').includes('写类')),
    clip: {
      count: btnRows.length,
      clipped: btnRows.filter((x) => x.clipped).map((x) => `${x.id} ${x.sw}>${x.cw}`),
      rows: btnRows,
    },
  };
};

const pw = loadPlaywright();
const { browser, label: browserLabel } = await launchBrowser(pw.mod, {});
const results = [];

/** 一次采集 = 一个 gear × theme（收起态 + 展开态 + 回环收起）。 */
async function shootGear(gear, theme) {
  const session = await createSession(browser, {
    width: gear.width,
    height: gear.height,
    hasTouch: gear.mobile,
    colorScheme: theme,
    apiStubs: {
      '/api/desktop-write/status': { body: WRITE_STATUS },
      '/api/plugins': { body: { plugins: [], rejected: [] } },
      '/api/plugins/updates': { body: { sources: [], updatable: 0 } },
      '/api/agents': { body: { agents: [] } },
      '/api/projects': { body: { projects: [{ id: 'p1', name: 'nebflow-stand', path: '/w/nebflow-stand' }] } },
    },
  });
  const { page } = session;
  const shots = {};
  let collapsed = {};
  let expanded = {};
  let roundTrip = {};
  try {
    await session.boot({
      config: {
        llm: { providers: {} },
        features: { friends: false },
        desktop: { write: { enabled: true, sessionLimit: 3 } },
      },
    });
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await openPanel(page, gear);
    await page.waitForTimeout(300);
    collapsed = await page.evaluate(readCollapsed);
    const base = join(OUT, `cu-write-panel-${gear.id}-${theme}`);
    shots.collapsed = `${base}-collapsed.png`;
    writeFileSync(shots.collapsed, await page.screenshot({ animations: 'disabled' }));

    // 点击入口行 → 展开（真用户动作，非直接改 DOM）。
    await page.locator('#desktop-write-entry').click();
    await page.waitForFunction(() => {
      const el = document.getElementById('desktop-write-kill-state');
      return document.getElementById('desktop-write-panel')?.hidden === false &&
        !!el && el.textContent !== '—';
    }, null, { timeout: 15000 });
    await page.waitForTimeout(350);
    expanded = await page.evaluate(readExpanded);
    shots.expanded = `${base}-expanded.png`;
    writeFileSync(shots.expanded, await page.screenshot({ animations: 'disabled' }));

    // 滚到每会话熔断快照（面板高于视口，元素整图会被滚域裁掉底部 ⇒ 按真滚动位置取第二段）。
    await page.evaluate(() => {
      const host = document.getElementById('desktop-write-sessions');
      const scroller = host?.closest('#settings-content') || document.getElementById('settings-content');
      if (!host || !scroller) return;
      scroller.scrollTop = Math.max(0, host.getBoundingClientRect().top + scroller.scrollTop - 150);
    });
    await page.waitForTimeout(250);
    shots.expandedRows = `${base}-expanded-rows.png`;
    writeFileSync(shots.expandedRows, await page.screenshot({ animations: 'disabled' }));

    // 回环：再点一次入口行必须回到收起态（开合不是单向的）。
    await page.locator('#desktop-write-entry').click();
    await page.waitForTimeout(200);
    roundTrip = await page.evaluate(readCollapsed);
  } catch (e) {
    expanded.openFailed = String(e && e.message ? e.message : e).split('\n')[0];
  }
  const rec = { gear: gear.id, theme, shots, collapsed, expanded, roundTrip, pageErrors: session.errors.slice(0, 5), netErrors: session.netErrors.length };
  await session.close();
  return rec;
}

/** 摘要矩阵（收起态摘要随状态变）：单腿跑桌面/亮色，三档载荷各起一次会话。 */
async function shootSummaryMatrix() {
  const out = [];
  const gear = GEARS[0];
  for (const c of SUMMARY_MATRIX) {
    const session = await createSession(browser, {
      width: gear.width,
      height: gear.height,
      hasTouch: false,
      colorScheme: 'light',
      apiStubs: {
        '/api/desktop-write/status': { body: c.status },
        '/api/plugins': { body: { plugins: [], rejected: [] } },
        '/api/plugins/updates': { body: { sources: [], updatable: 0 } },
        '/api/agents': { body: { agents: [] } },
        '/api/projects': { body: { projects: [] } },
      },
    });
    const { page } = session;
    let got = '';
    let err = '';
    try {
      await session.boot({
        config: { llm: { providers: {} }, features: { friends: false }, desktop: { write: { enabled: true } } },
      });
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
      await openPanel(page, gear);
      got = (await page.evaluate(() => document.getElementById('desktop-write-summary')?.textContent?.trim())) || '';
    } catch (e) {
      err = String(e && e.message ? e.message : e).split('\n')[0];
    }
    out.push({ case: c.id, expect: c.expect, got, err, pageErrors: session.errors.slice(0, 3) });
    await session.close();
  }
  return out;
}

for (const gear of GEARS) {
  for (const theme of ['light', 'dark']) {
    results.push(await shootGear(gear, theme));
  }
}
const matrix = await shootSummaryMatrix();
await browser.close();

console.log(`browser: ${browserLabel}`);
let failed = 0;

const checkCollapsed = (r) => {
  const c = r.collapsed || {};
  const bad = [];
  if (!c.entryShown) bad.push('entry-hidden');
  if (c.ariaExpanded !== 'false') bad.push(`aria-expanded=${c.ariaExpanded}`);
  if (c.ariaControls !== 'desktop-write-panel') bad.push(`aria-controls=${c.ariaControls}`);
  if (!c.panelHidden) bad.push('panel-not-hidden');
  if (c.panelHeight !== 0) bad.push(`panelHeight=${c.panelHeight}`);
  if (c.summaryText !== '已开启 · 上限 3') bad.push(`summary=${c.summaryText}`);
  if (!c.noDocOverflowX) bad.push('doc-overflow-x');
  if (!c.noScrollerOverflowX) bad.push('scroller-overflow-x');
  if (!c.noCardOverflowX) bad.push('card-overflow-x');
  if (c.clip && c.clip.clipped.length) bad.push(`button-clip=${c.clip.clipped.join('|')}`);
  return bad;
};

for (const r of results) {
  const bad = checkCollapsed(r);
  const e = r.expanded || {};
  const eb = [];
  if (e.openFailed) eb.push(`open-failed=${e.openFailed}`);
  if (e.ariaExpanded !== 'true') eb.push(`aria-expanded=${e.ariaExpanded}`);
  if (!e.panelVisible) eb.push('panel-not-visible');
  if (!e.enabledPainted) eb.push('toggle-not-on');
  if (String(e.limitValue) !== '3') eb.push(`limit=${e.limitValue}`);
  if (String(e.cardTimeout) !== '300s') eb.push(`cardTimeout=${e.cardTimeout}`);
  if (typeof e.killState !== 'string' || !e.killState.length) eb.push('killState-empty');
  if (!e.hasKillBtns) eb.push('kill-btns-missing');
  if (e.sessionRows !== 2) eb.push(`sessionRows=${e.sessionRows}`);
  if (!e.noDocOverflowX) eb.push('doc-overflow-x');
  if (!e.noPanelOverflowX) eb.push('panel-overflow-x');
  if (!e.noScrollerOverflowX) eb.push('scroller-overflow-x');
  if (!e.helpText) eb.push('hint-text-missing');
  if (e.clip && e.clip.clipped.length) eb.push(`button-clip=${e.clip.clipped.join('|')}`);
  const rt = r.roundTrip || {};
  const rtb = [];
  if (rt.ariaExpanded !== 'false') rtb.push(`aria-expanded=${rt.ariaExpanded}`);
  if (!rt.panelHidden) rtb.push('panel-not-hidden');
  if (r.pageErrors.length) eb.push(`jsErrors=${r.pageErrors.join(' | ')}`);
  if (!r.shots.collapsed || !r.shots.expanded || !r.shots.expandedRows) eb.push('missing-shot');

  failed += bad.length + eb.length + rtb.length;
  console.log(
    `  ${r.gear}/${r.theme} 收起: ${bad.length ? `✗ ${bad.join(',')}` : '✓'} (摘要「${r.collapsed?.summaryText ?? ''}」)`
      + ` 展开: ${eb.length ? `✗ ${eb.join(',')}` : '✓'} (会话行 ${r.expanded?.sessionRows ?? '-'}, 按钮 ${r.expanded?.clip?.count ?? '-'} 颗/${r.expanded?.clip?.clipped.length ?? '-'} 裁切)`
      + ` 回环: ${rtb.length ? `✗ ${rtb.join(',')}` : '✓'}`
      + ` | net404=${r.netErrors}`
  );
  console.log(`      图: ${r.shots.collapsed || '-'} | ${r.shots.expanded || '-'} | ${r.shots.expandedRows || '-'}`);
  if (r.expanded?.clip?.rows?.length) {
    console.log(`      按钮读数: ${r.expanded.clip.rows.map((b) => `${b.id} ${b.sw}/${b.cw}`).join(' · ')}`);
  }
  if (r.expanded?.sessionBadges?.length) console.log(`      行: ${JSON.stringify(r.expanded.sessionBadges)}`);
}

console.log('  摘要矩阵:');
for (const m of matrix) {
  const bad = m.got !== m.expect || m.err || m.pageErrors.length;
  if (bad) failed++;
  console.log(`    ${m.case}: ${bad ? '✗' : '✓'} 期望「${m.expect}」实得「${m.got}」${m.err ? ` err=${m.err}` : ''}`);
}

console.log(failed ? `\nFAILED ${failed} 项` : '\nPASS: 收起/展开两态 + 摘要矩阵 + 零裁切全部通过');
process.exit(failed ? 1 : 0);
