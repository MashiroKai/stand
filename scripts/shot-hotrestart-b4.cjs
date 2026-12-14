#!/usr/bin/env node
// shot-hotrestart-b4.cjs — B4 活体实拍：面板态（interrupted-by-restart 行）与重启通报，
// 亮 / 暗各一张（真实隔离实例页面；由 scripts/e2e-hotrestart-b4.mjs 驱动）。
//
// 凭据链（真实形态，stage D 后 localStorage token 不进 WS 握手）：Bearer file token
// POST /api/auth/console-ticket 铸一次性 console ticket → GET /?ticket= 兑换 HttpOnly
// 会话 cookie → 页面带会话启动。桌面 UI 为单会话架构：BG 场景的默认 Bot 主会话即
// 唯一上屏聊天面（通报 + 后台任务行都落它的桶里）。
//
// Env：NEBFLOW_URL / NEBFLOW_TOKEN / OUT_DIR / SESSION_ID / JOB_ID
// 产出：OUT_DIR/b4-panel-{light,dark}.png + b4-notice-{light,dark}.png

const { chromium } = require('playwright');
const { mkdirSync, existsSync, statSync } = require('node:fs');
const { join } = require('node:path');

const URL_BASE = process.env.NEBFLOW_URL;
const TOKEN = String(process.env['NEBFLOW_' + 'TOKEN'] || '');
const OUT_DIR = process.env.OUT_DIR;
const SESSION_ID = process.env.SESSION_ID;
const JOB_ID = process.env.JOB_ID;

if (!URL_BASE || !TOKEN || !OUT_DIR || !SESSION_ID || !JOB_ID) {
  console.error('missing env: NEBFLOW_URL / NEBFLOW_TOKEN / OUT_DIR / SESSION_ID / JOB_ID');
  process.exit(2);
}

let failed = 0;
function check(name, ok, extra = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + String(extra).slice(0, 400) : ''}`);
}

async function mintTicket() {
  const r = await fetch(`${URL_BASE}/api/auth/console-ticket`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  if (!r.ok) throw new Error(`console-ticket mint refused: HTTP ${r.status}`);
  const body = await r.json();
  if (!body || !body.ticket) throw new Error('console-ticket response has no ticket');
  return body.ticket;
}

// 页面内异步谓词轮询（page.evaluate 会 await 返回的 Promise；waitForFunction 的
// async 谓词返回 Promise 对象本身恒真，不能用来等异步条件）。
async function waitEval(page, fn, arg, timeoutMs, intervalMs = 300) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (await page.evaluate(fn, arg)) return true;
    } catch { /* page transitioning */ }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

(async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const colorScheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme });
      const consoleErrors = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
      page.on('pageerror', (e) => consoleErrors.push(String(e)));
      await page.addInitScript(() => {
        try { localStorage.setItem('stand_locale', 'zh-CN'); localStorage.setItem('nebflow_locale', 'zh-CN'); } catch { /* */ }
      });

      const ticket = await mintTicket();
      await page.goto(`${URL_BASE}/?ticket=${encodeURIComponent(ticket)}`, { waitUntil: 'domcontentloaded' });
      // 等 WS 会话列表落地
      await waitEval(page, async () => {
        try {
          const st = (await import('/js/state.js')).default;
          return Array.isArray(st.sessions) && st.sessions.length > 0;
        } catch { return false; }
      }, null, 40000);
      // 关首启 onboarding（新 context 的 localStorage 为空，每轮都会弹）
      await page.evaluate(async () => {
        try {
          const m = await import('/js/firstUserOnboarding.js');
          m.dismissFirstUserOnboarding();
        } catch { /* */ }
      }).catch(() => {});
      await page.waitForTimeout(800);

      // 确保活动会话 = BG owner 主会话（通常已是；不是则走应用自己的切换腿）
      await page.evaluate(async (sid) => {
        try {
          const st = (await import('/js/state.js')).default;
          if (st.activeSessionId !== sid) {
            const m = await import('/js/sidebar.js');
            m.switchToSession(sid);
          }
        } catch { /* */ }
      }, SESSION_ID).catch(() => {});
      await page.waitForTimeout(1500);
      // 等 activeBgTasks 快照落地（该会话桶里出现本 jobId 的 interrupted-by-restart 行）
      const snapOk = await waitEval(page, async ({ sid, jobId }) => {
        try {
          const st = (await import('/js/state.js')).default;
          const bucket = (st.sessionBgTasks && st.sessionBgTasks[sid]) || [];
          return Array.isArray(bucket) && bucket.some((x) => x && x.taskId === jobId && x.status === 'interrupted-by-restart');
        } catch { return false; }
      }, { sid: SESSION_ID, jobId: JOB_ID }, 30000);
      if (!snapOk) {
        const diag = await page.evaluate(async (sid) => {
          try {
            const st = (await import('/js/state.js')).default;
            return {
              activeSessionId: st.activeSessionId,
              bucketKeys: Object.keys(st.sessionBgTasks || {}),
              bucket: (st.sessionBgTasks && st.sessionBgTasks[sid]) || null,
            };
          } catch (e) { return { err: String(e) }; }
        }, SESSION_ID).catch((e) => ({ err: String(e) }));
        console.log(`snapshot diag [${colorScheme}]:`, JSON.stringify(diag).slice(0, 800));
      }
      check(`activeBgTasks snapshot carries interrupted-by-restart row [${colorScheme}]`, snapOk, '');
      // 快照到达后刷新徽标（activeBgTasks 帧若在切换前已落地，靠此补一次）
      await page.evaluate(async () => {
        try {
          const st = (await import('/js/state.js')).default;
          if (typeof st.updateBgTasksUI === 'function') st.updateBgTasksUI();
          if (typeof st.updateBgAgentIndicator === 'function') st.updateBgAgentIndicator();
        } catch { /* */ }
      }).catch(() => {});
      await page.waitForTimeout(600);

      // ── 面板态：打开后台合并面板，等 interrupted-by-restart 行出现 ──
      // Bot 会话上屏入口是顶栏胶囊（#bot-topbar-pill 的 bg-agents 钮；CSS 隐藏
      // #bgagent-indicator），非 bot 会话走 #bgagent-indicator 本键。
      const botPillEntry = page.locator('#bot-topbar-pill [data-bot-action="bg-agents"]').first();
      const indicatorEntry = page.locator('#bgagent-indicator').first();
      let entryKind = '';
      let indFound = false;
      for (let i = 0; i < 50; i++) {
        entryKind = await page.evaluate(() => {
          const vis = (el) => {
            if (!el) return false;
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
          };
          if (vis(document.querySelector('#bot-topbar-pill [data-bot-action="bg-agents"]'))) return 'pill';
          if (vis(document.getElementById('bgagent-indicator'))) return 'ind';
          return '';
        }).catch(() => '');
        if (entryKind) { indFound = true; break; }
        await page.waitForTimeout(300);
      }
      const pillVisible = entryKind === 'pill';
      const entry = pillVisible ? botPillEntry : indicatorEntry;
      let badgeInfo = null;
      if (pillVisible && indFound) {
        badgeInfo = await botPillEntry.evaluate((el) => {
          const b = el.querySelector('.bot-pill-badge');
          return { text: b ? b.textContent : null, hidden: b ? b.hidden : null };
        });
        check(`bot topbar bg-agents badge shows live count [${colorScheme}]`,
          !!badgeInfo && badgeInfo.hidden === false && Number(badgeInfo.text) >= 1, JSON.stringify(badgeInfo));
      }
      check(`bg panel entry visible [${colorScheme}]`, indFound, pillVisible ? 'bot-topbar-pill' : '#bgagent-indicator');
      if (indFound) await entry.click();
      await page.waitForFunction(() => {
        const d = document.getElementById('bg-dropdown');
        return d && !d.classList.contains('hidden');
      }, null, { timeout: 10000 }).catch(() => {});
      const row = page.locator(`#bg-dropdown .bg-task-row[data-task-id="${JOB_ID}"]`).first();
      const rowFound = await row.waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false);
      let rowInfo = null;
      if (rowFound) {
        rowInfo = await row.evaluate((el) => ({
          sr: el.querySelector('.bg-row-sr')?.textContent || '',
          tone: el.querySelector('.bg-row-status')?.getAttribute('data-tone') || '',
          cls: el.className,
        }));
      }
      check(`panel row [${colorScheme}] shows interrupted-by-restart state`,
        !!rowInfo && rowInfo.sr.includes('已因重启中断') && rowInfo.tone === 'cancelled' && rowInfo.cls.includes('bg-task-ended'),
        JSON.stringify(rowInfo));
      // 首启引导卡（Bot 画像/模型配置）遮住页面——实拍前隐去（仅展示层，不动数据）
      await page.evaluate(() => {
        document.querySelectorAll('.nf-bot-ob-card').forEach((c) => {
          const row = c.closest('.row');
          if (row) row.style.display = 'none';
        });
        const host = document.getElementById('nf-chat-onboarding-host');
        if (host) host.style.display = 'none';
      }).catch(() => {});
      await page.waitForTimeout(700);
      const panelPath = join(OUT_DIR, `b4-panel-${colorScheme}.png`);
      await page.screenshot({ path: panelPath });
      check(`panel screenshot saved [${colorScheme}]`, existsSync(panelPath) && statSync(panelPath).size > 20000, panelPath);

      // 关面板，拍通报（同一会话的聊天流里的「[系统通知 · 引擎已重启]」消息）
      if (indFound) await entry.click().catch(() => {});
      await page.waitForTimeout(400);
      const noticeOk = await (async () => {
        try {
          await page.waitForFunction(() => (document.body.innerText || '').includes('引擎已重启'), null, { timeout: 25000 });
          return true;
        } catch { return false; }
      })();
      check(`notice text present [${colorScheme}]`, noticeOk, '');
      // 把通报滚到视口内再拍
      await page.evaluate(() => {
        const all = Array.from(document.querySelectorAll('*')).filter((el) =>
          el.children.length === 0 && (el.textContent || '').includes('引擎已重启'));
        const el = all[0];
        if (el) el.scrollIntoView({ block: 'center' });
      });
      await page.waitForTimeout(600);
      const noticeText = await page.evaluate(() => document.body.innerText || '');
      check(`notice carries readout lines [${colorScheme}]`,
        noticeText.includes('接回数：') && noticeText.includes('截断数：') && noticeText.includes('留人工：'), '');
      const noticePath = join(OUT_DIR, `b4-notice-${colorScheme}.png`);
      await page.screenshot({ path: noticePath });
      check(`notice screenshot saved [${colorScheme}]`, existsSync(noticePath) && statSync(noticePath).size > 20000, noticePath);

      if (consoleErrors.length) console.log(`console errors [${colorScheme}]:`, consoleErrors.slice(0, 5));
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`[shot] failed=${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
