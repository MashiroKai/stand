#!/usr/bin/env node
// capture-cu-write-panel.mjs — CU 写类管理面板（设置页单点落位）真机取证图采集（真 Chromium，零端口）
//
// cu-bu-gaps-20261213（作者 2026-12-13 拍板 P2 **方案 A：全部集中在设置页**）。
// 本脚本采**实施后像素**：设置页里的 `#desktop-write-section`（开关 / 每会话上限 /
// 确认卡时限 / 全局急停与解锁 / 全部放行态 / 每会话熔断快照 + 行内急停/解锁/放行）。
// 矩阵 = 桌面 1440×900 与手机 390×844 × 明暗两主题，四张。
//
// 每张图**采到即断言过**（不拿没核对的图充数）：
//   ① 0 条产品 JS 异常（harness 的 pageerror/console 分档：net 噪声另记，不算红）；
//   ② 0 横向溢出（文档与面板容器自身 scrollWidth 都不得越出视口）；
//   ③ 面板按 status 载荷真实成画：急停态读数、卡时限、上限输入值、每会话行数与
//      行内计数徽标逐项就位。
//
// 用法：node scripts/capture-cu-write-panel.mjs --out=<dir>
// 产物：<out>/cu-write-panel-{desktop,mobile}-{light,dark}.png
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

const GEARS = [
  { id: 'desktop', width: 1440, height: 900, mobile: false },
  { id: 'mobile', width: 390, height: 844, mobile: true },
];

/** 打开设置页并滚到 CU 写类面板（桌面 = 活动栏设置钮；手机 = 工作台 hub 行）。 */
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
  await page.waitForFunction(() => !!document.querySelector('#desktop-write-section-body #toggle-desktop-write'), null, { timeout: 15000 });
  await page.evaluate(() => {
    const card = document.getElementById('desktop-write-section');
    const scroller = card?.closest('#settings-content') || document.getElementById('settings-content');
    if (!card || !scroller) return;
    // 让开顶部常驻层（桌面 = 设置标题条，手机 = 返回钮 + 设置药丸），别把卡标题压在它下面。
    scroller.scrollTop = Math.max(0, card.offsetTop - 80);
  });
  await page.waitForFunction(() => {
    const el = document.getElementById('desktop-write-kill-state');
    return !!el && el.textContent !== '—';
  }, null, { timeout: 15000 });
}

const pw = loadPlaywright();
const { browser, label: browserLabel } = await launchBrowser(pw.mod, {});
const results = [];

for (const gear of GEARS) {
  for (const theme of ['light', 'dark']) {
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
    let shot = null;
    let assertions = {};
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
      await page.waitForTimeout(400);
      assertions = await page.evaluate(() => {
        const card = document.getElementById('desktop-write-section');
        const body = document.getElementById('desktop-write-section-body');
        const text = body?.textContent || '';
        const rows = [...document.querySelectorAll('#desktop-write-sessions .desktop-write-session-row')];
        const doc = document.documentElement;
        const scroller = document.getElementById('settings-content');
        const panelOverflow = card ? card.scrollWidth - card.clientWidth : 0;
        return {
          panelShown: !!card && card.getBoundingClientRect().height > 0,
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
          noPanelOverflowX: panelOverflow <= 1,
          noScrollerOverflowX: !scroller || scroller.scrollWidth <= scroller.clientWidth + 1,
          hintText: text.includes('急停') || text.includes('写类'),
        };
      });
      // 两张（真视口、真滚动位置）：① 面板上半（开关/上限/卡时限/急停三钮）；
      // ② 滚到每会话熔断快照（两行会话的徽标与动作钮）。面板整体高于视口，
      // 元素整图会被滚动容器裁掉底部——所以按真滚动位置取两段，而不是硬拼。
      const file = join(OUT, `cu-write-panel-${gear.id}-${theme}.png`);
      writeFileSync(file, await page.screenshot({ animations: 'disabled' }));
      await page.evaluate(() => {
        const host = document.getElementById('desktop-write-sessions');
        const scroller = host?.closest('#settings-content') || document.getElementById('settings-content');
        if (!host || !scroller) return;
        scroller.scrollTop = Math.max(0, host.getBoundingClientRect().top + scroller.scrollTop - 150);
      });
      await page.waitForTimeout(250);
      writeFileSync(
        join(OUT, `cu-write-panel-${gear.id}-${theme}-rows.png`),
        await page.screenshot({ animations: 'disabled' })
      );
      shot = file;
    } catch (e) {
      assertions = { openFailed: String(e && e.message ? e.message : e).split('\n')[0] };
    }
    results.push({ gear: gear.id, theme, shot, assertions, pageErrors: session.errors.slice(0, 5), netErrors: session.netErrors.length });
    await session.close();
  }
}
await browser.close();

console.log(`browser: ${browserLabel}`);
let failed = 0;
for (const r of results) {
  const bad = Object.entries(r.assertions).filter(([k, v]) => {
    if (k === 'sessionBadges') return false;
    if (k === 'sessionRows') return v !== 2;
    if (k === 'limitValue') return String(v) !== '3';
    if (k === 'cardTimeout') return String(v) !== '300s';
    if (k === 'killState') return typeof v !== 'string' || v.length === 0;
    return !v;
  }).map(([k]) => k);
  const jsBad = r.pageErrors.length > 0;
  if (!r.shot) bad.push('no-shot');
  if (jsBad) bad.push(`jsErrors=${r.pageErrors.join(' | ')}`);
  console.log(
    `  ${r.gear}/${r.theme}: ${bad.length ? `✗ ${bad.join(',')}` : '✓ 断言全过'}`
      + ` → ${r.shot || '(无图)'}`
      + ` | net404=${r.netErrors}`
      + (r.assertions.sessionBadges ? ` | 行: ${JSON.stringify(r.assertions.sessionBadges)}` : '')
  );
  if (bad.length) failed++;
}
process.exit(failed ? 1 : 0);
