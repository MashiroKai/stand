#!/usr/bin/env node
// composer-model-menu-stability.spec.mjs — #5213 回归：会话输入框模型选择器「点不动 / 卡顿」
//
// 缺陷（2026-12-17 作者报障）：生产 beta.1 主会话输入条切换模型经常卡顿、点了没反应。
// 根因：composerCapsules.refreshAll() 由 1s 轮询与一大批 WS 帧（usageUpdate / agentStart /
// activeAgents / sessionBusy…）触发；只要模型菜单开着，每次都无条件 renderMenu() 重建
// 整棵菜单 DOM 再 placeMenu() 强制布局。多会话实时运行下来自其他会话的帧不断触发重建，
// 选中行在 pointerdown→mouseup 之间被换掉 ⇒ click 落在公共祖先/旧节点上，选择丢失。
//
// 判据（修前应红，修后全绿）：
//   H1 命中不被拦：模型胶囊中心与菜单行中心 elementFromPoint 命中的是自身/子节点
//      （防透明层/pointer-events 回归）。
//   S2 菜单内容未变时，无关 WS 刷新风暴不得重建菜单 DOM（行节点身份保持、childList
//      零变更）。
//   S3 刷新风暴期间真实鼠标按住→松开（跨帧点击）仍能选中服务商，并在随后选中模型。
//   O1 打开路径同步弹出：点击即刻可见（同任务内），不等待 getModelOptions 回帧；
//      服务端延迟 500ms 时菜单仍立即列出配置兜底的服务商。
//
// 用真浏览器 + 真模块图 + 真 CSS + WS 帧桩（零后端）。运行：
//   node tests/composer-model-menu-stability.spec.mjs [--out <json>]

import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const args = process.argv.slice(2);
const arg = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const OUT = resolve(arg('--out', join(REPO, '.stand', 'tmp', 'composer-model-menu-stability', 'readings.json')));
mkdirSync(dirname(OUT), { recursive: true });

const { bootChat, SID } = await import('./_chat-face-harness.mjs');

const MODELS = [
  { ref: 'irical/deepseek-flash', label: 'irical / deepseek-flash', description: '快速档' },
  { ref: 'irical/deepseek-pro', label: 'irical / deepseek-pro', description: '深思档' },
  { ref: 'zhipu/glm-5.3-flash', label: 'zhipu / glm-5.3-flash', description: '快' },
];
const CONFIG_JSON = JSON.stringify({
  features: {},
  llm: {
    fallback: { preferred: 'irical/deepseek-flash' },
    providers: {
      irical: { models: [{ id: 'deepseek-flash' }, { id: 'deepseek-pro' }] },
      zhipu: { models: [{ id: 'glm-5.3-flash' }] },
    },
  },
});

const results = [];
const rec = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} :: ${JSON.stringify(detail)}`);
};

async function waitFor(page, fn, ms = 8000, label = 'condition') {
  const t0 = Date.now();
  for (;;) {
    if (await page.evaluate(fn)) return Date.now() - t0;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${label}`);
    await page.waitForTimeout(40);
  }
}

const browser = await chromium.launch({ headless: true });
const readings = {};
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  /** @type {any} */ let ws = null;
  const outbound = [];
  let optionsDelayMs = 0;
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));

  await bootChat(page, { onWsRoute: r => { ws = r; } });
  ws.onMessage(raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    outbound.push(m);
    if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
    if (m.type === 'getConfig') {
      ws.send(JSON.stringify({ type: 'configData', config: CONFIG_JSON, configured: true, onboarding: 'done', models: [], defaults: {} }));
      return;
    }
    if (m.type === 'getSessions' || m.type === 'listSessions') {
      ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
      return;
    }
    if (m.type === 'getHistory') {
      ws.send(JSON.stringify({ type: 'historyPage', sessionId: m.sessionId, requestId: m.requestId, messages: [], hasMore: false, offset: 0, total: 0 }));
      return;
    }
    if (m.type === 'getModelOptions') {
      const reply = () => ws.send(JSON.stringify({ type: 'modelOptions', sessionId: m.sessionId, models: MODELS, current: null, source: 'follow' }));
      if (optionsDelayMs > 0) setTimeout(reply, optionsDelayMs); else reply();
      return;
    }
    if (m.type === 'setSessionModel') {
      ws.send(JSON.stringify({ type: 'sessionModelSet', sessionId: m.sessionId, modelRef: m.modelRef || 'default' }));
    }
  });
  ws.send(JSON.stringify({ type: 'configData', config: CONFIG_JSON, configured: true, onboarding: 'done', models: [], defaults: {} }));
  ws.send(JSON.stringify({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID }));
  await page.waitForFunction(() => !!document.getElementById('composer-model-chip'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  ws.send(JSON.stringify({ type: 'modelOptions', sessionId: SID, models: MODELS, current: null, source: 'follow' }));
  await page.waitForTimeout(200);

  // 页内观测器：菜单 childList 变更计数 + 点击延迟探针。
  await page.evaluate(() => {
    window.__spec = { menuMutations: 0, lastDown: null, lastOpen: null };
    const menu = document.getElementById('composer-model-menu');
    new MutationObserver(muts => {
      if (muts.some(m => m.type === 'childList')) window.__spec.menuMutations++;
    }).observe(menu, { childList: true });
    new MutationObserver(() => {
      if (!menu.hidden) window.__spec.lastOpen = performance.now();
    }).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('pointerdown', e => {
      if (e.target instanceof Element && e.target.closest('#composer-model-chip')) {
        window.__spec.lastDown = { stamp: e.timeStamp, now: performance.now() };
      }
    }, true);
  });

  const push = obj => ws.send(JSON.stringify(obj));
  const storm = { timer: null, tick: 0 };
  const startStorm = () => {
    storm.tick = 0;
    if (storm.timer) return;
    storm.timer = setInterval(() => {
      storm.tick++;
      // 其他活跃会话的用量/生命周期帧：高频触发 composerCapsules.refreshAll，但
      // 不改变当前模型菜单内容（不切会话、不换模型）。
      for (let k = 0; k < 6; k++) {
        push({
          type: 'usageUpdate', sessionId: `other-session-${k}`, model: 'qoder/glm-5.4',
          inputTokens: 1000 + storm.tick, outputTokens: 200 + storm.tick,
          contextWindow: 128000, compactThreshold: 0.8,
        });
      }
      if (storm.tick % 4 === 0) {
        push({ type: 'activeAgents', agents: Array.from({ length: 6 }, (_, k) => ({
          sessionId: `other-session-${k}`, agentId: `other-session-${k}`, name: `other-${k}`,
          status: 'running', startedAt: Date.now() - 5000,
        })) });
      }
    }, 25);
  };
  const stopStorm = () => { if (storm.timer) { clearInterval(storm.timer); storm.timer = null; } };

  const openMenuByClick = async () => {
    const box = await page.evaluate(() => {
      const el = document.getElementById('composer-model-chip');
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    });
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    await page.evaluate(() => { window.__spec.lastDown = null; window.__spec.lastOpen = null; });
    await page.mouse.click(cx, cy);
    await page.waitForFunction(() => !document.getElementById('composer-model-menu').hidden, null, { timeout: 3000 });
    await page.waitForTimeout(60);
    const timing = await page.evaluate(() => ({
      down: window.__spec.lastDown, open: window.__spec.lastOpen,
      clickToOpenMs: window.__spec.lastDown && window.__spec.lastOpen
        ? +(window.__spec.lastOpen - window.__spec.lastDown.stamp).toFixed(1) : null,
    }));
    return { cx, cy, timing };
  };
  const closeMenu = async () => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('composer-model-menu')?.hidden, null, { timeout: 3000 }).catch(() => {});
  };

  // ── H1 命中不被拦 ──────────────────────────────────────────────────────
  const openInfo = await openMenuByClick();
  const hit = await page.evaluate(([cx, cy]) => {
    const chip = document.getElementById('composer-model-chip');
    const top = document.elementFromPoint(cx, cy);
    const rows = [...document.querySelectorAll('#composer-model-menu .composer-model-item')].map(r => {
      const b = r.getBoundingClientRect();
      const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return { ref: r.dataset.ref || '', ok: !!(el && r.contains(el)), topId: el?.id || null, topClass: el?.className || null };
    });
    return {
      chip: { topId: top?.id || null, topClass: top?.className || null, inChip: !!(top && chip && chip.contains(top)), pointerEvents: top ? getComputedStyle(top).pointerEvents : null },
      rows,
    };
  }, [openInfo.cx, openInfo.cy]);
  rec('H1 模型胶囊/菜单行 elementFromPoint 命中自身（无遮挡、pointer-events 可点）',
    hit.chip.inChip && hit.chip.pointerEvents !== 'none'
      && hit.rows.length >= 2 && hit.rows.every(r => r.ok),
    hit);
  readings.idleOpenMs = openInfo.timing.clickToOpenMs;

  // ── S2 刷新风暴下菜单 DOM 不重建 ────────────────────────────────────────
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#composer-model-menu .composer-model-item')].find(r => r.dataset.ref === 'irical');
    window.__spec.rowRef = row || null;
    window.__spec.menuMutations = 0;
  });
  startStorm();
  await page.waitForTimeout(450);
  const s2 = await page.evaluate(() => {
    const menu = document.getElementById('composer-model-menu');
    const row = [...menu.querySelectorAll('.composer-model-item')].find(r => r.dataset.ref === 'irical');
    return { sameNode: !!row && row === window.__spec.rowRef, mutations: window.__spec.menuMutations, stormTicks: null };
  });
  stopStorm();
  readings.stormTicks = storm.tick;
  readings.s2 = s2;
  rec('S2 无关 WS 刷新风暴（其他会话 usageUpdate/activeAgents）不重建菜单 DOM',
    s2.sameNode && s2.mutations === 0, { ...s2, stormTicks: storm.tick });
  await closeMenu();

  // ── S3 刷新风暴中真实鼠标按住→松开仍能点中服务商行 ────────────────────────
  await openMenuByClick();
  const rowBox = await page.evaluate(() => {
    const r = [...document.querySelectorAll('#composer-model-menu .composer-model-item')].find(x => x.dataset.ref === 'irical');
    if (!r) return null;
    const b = r.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
  startStorm();
  await page.mouse.move(rowBox.x, rowBox.y);
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(120);
  stopStorm();
  const afterRowClick = await page.evaluate(() => ({
    level: document.querySelector('#composer-model-menu .composer-model-back') ? 'models' : 'providers',
    rows: [...document.querySelectorAll('#composer-model-menu .composer-model-item')].map(r => r.dataset.ref || ''),
    menuHidden: document.getElementById('composer-model-menu').hidden,
  }));
  rec('S3 刷新风暴中按住 120ms 再松开仍命中服务商行（菜单进入 models 层）',
    afterRowClick.level === 'models' && !afterRowClick.menuHidden
      && afterRowClick.rows.includes('irical/deepseek-pro'),
    afterRowClick);
  // 选模型：真实点击 选 deepseek-pro ⇒ 引擎收到 setSessionModel
  const modelBox = await page.evaluate(() => {
    const r = [...document.querySelectorAll('#composer-model-menu .composer-model-item')].find(x => x.dataset.ref === 'irical/deepseek-pro');
    if (!r) return null;
    const b = r.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
  if (modelBox) await page.mouse.click(modelBox.x, modelBox.y);
  await page.waitForTimeout(180);
  const modelSets = outbound.filter(m => m.type === 'setSessionModel');
  rec('S3b 点击模型行后引擎收到 setSessionModel(irical/deepseek-pro)',
    modelSets.some(m => m.modelRef === 'irical/deepseek-pro'),
    { sets: modelSets.map(m => m.modelRef) });
  await closeMenu();

  // ── O1 打开路径同步弹出 + 服务端慢时不阻塞 ───────────────────────────────
  optionsDelayMs = 500;
  const syncOpen = await page.evaluate(() => {
    const chip = document.getElementById('composer-model-chip');
    const menu = document.getElementById('composer-model-menu');
    if (!menu.hidden) chip.click();
    const t0 = performance.now();
    chip.click();
    const dt = performance.now() - t0;
    const rows = [...menu.querySelectorAll('.composer-model-item')].map(r => r.dataset.ref || '');
    return { dt: +dt.toFixed(2), open: !menu.hidden, rows };
  });
  rec('O1 点击同步弹出（同任务内可见，不等 getModelOptions 回帧）且立即可列配置兜底服务商',
    syncOpen.open && syncOpen.dt < 16.7
      && syncOpen.rows.includes('irical') && syncOpen.rows.includes('zhipu'),
    syncOpen);
  readings.syncOpen = syncOpen;
  await closeMenu();
  optionsDelayMs = 0;

  readings.pageErrors = errs;
  await ctx.close();
} catch (err) {
  rec('运行异常', false, { error: String((err && err.stack) || err) });
} finally {
  await browser.close();
}

const pass = results.filter(r => r.ok).length;
const fail = results.length - pass;
readings.results = results;
readings.pass = pass;
readings.fail = fail;
writeFileSync(OUT, JSON.stringify(readings, null, 2));
console.log(`\n== 合计 ${pass} PASS / ${fail} FAIL ==（读数已写入 ${OUT}）`);
process.exit(fail === 0 ? 0 : 1);
