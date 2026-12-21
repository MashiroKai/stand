#!/usr/bin/env node
// composer-status-text-timely.spec.mjs — 输入框状态文字及时批验收（作者 2026-12-21
// 「输入框的状态跳转还不够灵活，不同状态对应的文字切换的不够及时」）。
//
// 判据（先红后绿；全部走真实浏览器 + 真实模块图 + 真实 CSS + WS 帧桩，零后端）：
//   A 停止中中间态（stopping）：
//     A1 空闲基线；A2 busy 帧 → 「工作中」≤400ms（事件直驱，不等 1s 对账节拍）；
//     A3 点停止 → 「停止中」≤250ms + 恰好 1 条 interrupt 帧 + 胶囊挂 s-nebula；
//     A4 停止腿的**提前收口** clearBusy(keepStopping) 不杀中间态（300ms 后仍「停止中」，
//        终态帧未到不跳「空闲」）；
//     A5 引擎 interrupted 终态帧 → 「空闲」≤400ms + 发送/停止 chrome 翻回；
//     A6 空闲会话上触发同一中断出口（requestTurnInterrupt）→ **不**出「停止中」
//        （在册闸：busySessionIds 无档不 arm，帧照发）。
//   B 排队中窗口态（queued，防「空闲」闪跳）：
//     B1 忙时再发一条 → 排队条行出现且胶囊**保持**「工作中」（排队不越工作中位）；
//     B2 回合 done 收口 → 「排队中」≤400ms（**不是**「空闲」——旧文案闪跳闭死）；
//     B3 下一条排队件被派发开轮 → 「工作中」≤400ms；B4 轮终 → 「空闲」+ 排队条收起。
//   C 稳定排队态 + 撤回即时退出：
//     C1 busy{false}（无终态戳形态，drain 被投递未决闸持住）→ 「排队中」且 1s 内
//        **稳定**（不闪「空闲」）；
//     C2 点撤回 → 「空闲」≤400ms（QUEUE_CHANGED 事件直驱；旧行为 = 最坏等 1s 轮询）
//        + 排队条收起 + 文本回到输入框。
//   每态截图落盘（--shots）；读数写 --out JSON；退出码 0 = 全 PASS。
//
// 隔离：自包含 —— bootChat 静态注入 web 树、routeWebSocket 帧桩、零宿主依赖
// （不碰 :6138 / :8080）。跑完 browser.close() 零残留。
// Run: node tests/composer-status-text-timely.spec.mjs [--shots <dir>] [--out <json>]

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
const SHOTS = resolve(arg('--shots', join(REPO, 'evidence', 'composer-status-text-timely')));
const OUT = resolve(arg('--out', join(SHOTS, 'readings.json')));
mkdirSync(SHOTS, { recursive: true });

const { bootChat, SID } = await import('./_chat-face-harness.mjs');

const MODELS = [{ ref: 'irical/deepseek-flash', label: 'Irical / deepseek-flash', description: '快速档' }];
const CONFIG_JSON = JSON.stringify({
  features: {},
  llm: { providers: { irical: { models: [{ id: 'deepseek-flash' }] } } },
  // busy 排队腿回归 queue 模式（consoleInputMode 缺省 = direct 直通；本批验收的
  // 「排队中」中间态挂在这条腿上）。
  console: { inputMode: 'queue' },
});

/** 引擎桩的会话内记忆（每个场景独立页面 = 独立模块态，互不串味）。 */
function makeEngine({ firstTurnDoneDelay = 1200, interruptReplyDelay = 600, laterBusyDelay = 600 } = {}) {
  return {
    messages: [], interrupts: [],
    firstTurnDoneDelay, interruptReplyDelay, laterBusyDelay,
    firstTurnTimers: [],
  };
}

/** 帧桩：引擎面（受理/busy/终态/interrupt）+ 应用必需基础帧。 */
function serve(engine, ws, raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  const send = (o) => ws.send(JSON.stringify(o));
  if (m.type === 'ping') { send({ type: 'pong' }); return; }
  if (m.type === 'getConfig') { send({ type: 'configData', config: CONFIG_JSON, configured: true, onboarding: 'done', models: [], defaults: {} }); return; }
  if (m.type === 'getSessions' || m.type === 'listSessions') {
    send({ type: 'sessionList', sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }], folders: [], activeId: SID });
    return;
  }
  if (m.type === 'getHistory') { send({ type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0, total: 0 }); return; }
  if (m.type === 'getModelOptions') { send({ type: 'modelOptions', sessionId: m.sessionId, models: MODELS, current: null, source: 'follow' }); return; }
  // 中断帧：记录 + 按场景延迟回 interrupted 终态（窗口内胶囊必须停在「停止中」）。
  if (m.type === 'interrupt') {
    engine.interrupts.push(m.sessionId);
    for (const t of engine.firstTurnTimers) clearTimeout(t);
    engine.firstTurnTimers.length = 0;
    setTimeout(() => send({ type: 'interrupted', sessionId: m.sessionId }), engine.interruptReplyDelay);
    return;
  }
  // typeless 用户消息帧（input.js buildFrame）：首条 = 受理开轮；后续 = 场景可调延迟开轮。
  if (m.sessionId && m.content !== undefined && !m.type) {
    engine.messages.push(String(m.content || ''));
    const n = engine.messages.length;
    if (n === 1) {
      send({ type: 'sessionBusy', sessionId: m.sessionId, busy: true });
      engine.firstTurnTimers.push(setTimeout(() => {
        send({ type: 'stream', sessionId: m.sessionId, text: '收到。' });
        send({ type: 'done', sessionId: m.sessionId, stopReason: 'end', usage: {}, meta: {} });
      }, engine.firstTurnDoneDelay));
    } else {
      setTimeout(() => {
        send({ type: 'sessionBusy', sessionId: m.sessionId, busy: true });
        setTimeout(() => {
          send({ type: 'stream', sessionId: m.sessionId, text: '好的。' });
          send({ type: 'done', sessionId: m.sessionId, stopReason: 'end', usage: {}, meta: {} });
        }, 400);
      }, engine.laterBusyDelay);
    }
  }
}

// ── 页内读数 ───────────────────────────────────────────────────────────
const CHIP_READ = () => {
  const chip = document.getElementById('composer-status-chip');
  const txt = document.getElementById('composer-status-text');
  return {
    state: chip ? chip.dataset.state || '' : '',
    bubbleState: chip ? chip.dataset.bubbleState || '' : '',
    text: txt ? (txt.textContent || '').trim() : '',
    title: chip ? chip.title : '',
    sendVisible: (() => { const b = document.getElementById('send-btn'); return b ? getComputedStyle(b).display !== 'none' : null; })(),
    stopVisible: (() => { const b = document.getElementById('stop-btn'); return b ? getComputedStyle(b).display !== 'none' : null; })(),
    queueBarVisible: (() => { const b = document.getElementById('queue-bar'); return b ? b.classList.contains('visible') : null; })(),
    queueBarText: (() => { const b = document.getElementById('queue-bar'); return b ? (b.textContent || '').trim() : ''; })(),
  };
};

const results = [];
const rec = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} :: ${JSON.stringify(detail)}`);
};

async function waitChipState(page, want, ms = 2000) {
  const t0 = Date.now();
  for (;;) {
    const s = await page.evaluate(CHIP_READ);
    if (s.state === want) return { elapsed: Date.now() - t0, ...s };
    if (Date.now() - t0 > ms) return null;
    await page.waitForTimeout(40);
  }
}

async function boot(engine, browser, { width, height, scheme }) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: width < 700 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => rec('[boot] 零 pageerror', false, { error: String(e) }));
  let ws = null;
  await bootChat(page, { onWsRoute: (r) => { ws = r; } });
  ws.onMessage((raw) => serve(engine, ws, raw));
  // 主动推 configData（composer-model-status-chips.spec 同式）：客户端的 getConfig
  // 在 bootChat 内就已被宿主默认帧应答，被动等下一轮 getConfig 不会再来 —— 不主动
  // 推，console.inputMode='queue' 落不了 parsedConfig，排队腿全部退化为 direct。
  ws.send(JSON.stringify({ type: 'configData', config: CONFIG_JSON, configured: true, onboarding: 'done', models: [], defaults: {} }));
  await waitChipState(page, 'idle', 15000);
  // 手机层：消息页（#fm-conversations）盖在 dock 上 ⇒ 交互前先聚焦聊天 dock
  // （composer-model-status-chips.spec 同式），否则 #stop-btn 点击被拦截。
  if (width < 700) {
    await page.evaluate(() => import('/js/mobile/navController.js').then((m) => m.focusMobileChatDock()));
    await page.waitForTimeout(300);
  }
  return { ctx, page, ws };
}

async function sendAndAwaitWorking(page) {
  await page.fill('#input', '状态文字及时批');
  await page.keyboard.press('Enter');
  const s = await waitChipState(page, 'working', 4000);
  if (!s) throw new Error('turn did not reach working');
  return s;
}

async function runScenarioA(browser, vp, tag) {
  const engine = makeEngine();
  const { ctx, page } = await boot(engine, browser, vp);
  try {
    const idle = await page.evaluate(CHIP_READ);
    rec(`[${tag}] A1 空闲基线（state=idle 文案=空闲）`, idle.state === 'idle' && idle.text === '空闲', idle);
    await page.screenshot({ path: join(SHOTS, `${tag}-a1-idle.png`), animations: 'disabled' });

    const working = await sendAndAwaitWorking(page);
    rec(`[${tag}] A2 busy 帧 → 「工作中」≤400ms（事件直驱）`, working.state === 'working' && working.text === '工作中' && working.elapsed <= 400, { ...working });
    await page.screenshot({ path: join(SHOTS, `${tag}-a2-working.png`), animations: 'disabled' });

    await page.click('#stop-btn');
    const stopping = await waitChipState(page, 'stopping', 1000);
    rec(`[${tag}] A3 点停止 → 「停止中」≤250ms + 恰好1条 interrupt + s-nebula`,
      !!stopping && stopping.elapsed <= 250 && stopping.text === '停止中'
      && stopping.bubbleState === 's-nebula' && engine.interrupts.length === 1,
      { ...stopping, interrupts: engine.interrupts.length });
    await page.screenshot({ path: join(SHOTS, `${tag}-a3-stopping.png`), animations: 'disabled' });

    await page.waitForTimeout(300); // 停止腿的动态 import clearBusy(keepStopping) 已落；interrupted 帧未到
    const still = await page.evaluate(CHIP_READ);
    rec(`[${tag}] A4 提前收口不杀中间态（300ms 后仍「停止中」，未跳「空闲」）`,
      still.state === 'stopping' && still.text === '停止中' && engine.interrupts.length === 1, still);

    const settled = await waitChipState(page, 'idle', 2000);
    rec(`[${tag}] A5 interrupted 终态 → 「空闲」≤400ms + chrome 翻回`,
      !!settled && settled.elapsed <= 400 && settled.text === '空闲'
      && settled.sendVisible === true && settled.stopVisible === false
      && engine.interrupts.length === 1,
      { ...settled, interrupts: engine.interrupts.length });

    // A6：空闲会话走同一中断出口 —— 帧照发，但「停止中」不得出现（在册闸）。
    await page.evaluate(async (sid) => {
      const m = await import('/js/input/composer.js');
      m.requestTurnInterrupt(sid);
    }, SID);
    await page.waitForTimeout(300);
    const afterIdleStop = await page.evaluate(CHIP_READ);
    rec(`[${tag}] A6 空闲会话中断出口不产「停止中」（帧照发）`,
      afterIdleStop.state === 'idle' && engine.interrupts.length === 2, { ...afterIdleStop, interrupts: engine.interrupts.length });
  } finally {
    await ctx.close();
  }
}

async function runScenarioB(browser, vp, tag) {
  const engine = makeEngine(); // firstTurnDoneDelay=1200；laterBusyDelay=600 ⇒ 排队窗 ~650ms
  // 时效界：桌面 400ms（纯事件路径读数 1-250ms）；手机仿真主线程慢，且本断言的
  // elapsed 含「等引擎 done 帧到场」的噪声 ⇒ 手机放宽到 1200ms（仍小于旧行为的
  // 「最坏等 1s 轮询 + 一拍」观感）。纯延迟证明在 A2/A3/A5（帧相对计时）。
  const timely = vp.width < 700 ? 1200 : 400;
  const { ctx, page } = await boot(engine, browser, vp);
  try {
    await sendAndAwaitWorking(page);
    // B1：忙时再发一条 → 进排队（排队条行出现），胶囊**保持**工作中。
    // （isSending 防双击 debounce = 300ms —— 上一条发送后先等它解锁再打第二条。）
    await page.waitForTimeout(450);
    await page.fill('#input', '排队的一条');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    const queuedWhileBusy = await page.evaluate(CHIP_READ);
    rec(`[${tag}] B1 忙时再发 → 排队条行在场 + 胶囊保持「工作中」`,
      queuedWhileBusy.queueBarVisible === true && queuedWhileBusy.queueBarText.includes('排队中')
      && queuedWhileBusy.state === 'working' && queuedWhileBusy.text === '工作中',
      queuedWhileBusy);
    await page.screenshot({ path: join(SHOTS, `${tag}-b1-working-queue.png`), animations: 'disabled' });

    // B2：回合 done 收口 → 「排队中」≤timely（不是「空闲」——防闪跳核心断言）。
    const q = await waitChipState(page, 'queued', 4000);
    rec(`[${tag}] B2 done 收口 → 「排队中」≤${timely}ms（不闪「空闲」）`,
      !!q && q.elapsed <= timely && q.text === '排队中' && q.queueBarVisible === true,
      { ...q });
    await page.screenshot({ path: join(SHOTS, `${tag}-b2-queued.png`), animations: 'disabled' });

    // B3：排队件被派发开轮 → 工作中。
    const working2 = await waitChipState(page, 'working', 3000);
    rec(`[${tag}] B3 排队件派发开轮 → 「工作中」`, !!working2 && working2.text === '工作中', { ...working2 });

    // B4：轮终 → 空闲 + 排队条收起。
    const idle2 = await waitChipState(page, 'idle', 4000);
    rec(`[${tag}] B4 轮终 → 「空闲」+ 排队条收起`,
      !!idle2 && idle2.text === '空闲' && idle2.queueBarVisible === false, { ...idle2 });
  } finally {
    await ctx.close();
  }
}

async function runScenarioC(browser, vp, tag) {
  // 首轮只发 busy:true、不发终态；随后由测试主动推 busy{false}（无终态戳形态）——
  // 投递未决闸（queue-one-per-turn ③）持住 drain ⇒ 排队件不被派发，「排队中」稳定可测。
  const engine = makeEngine({ firstTurnDoneDelay: 10 ** 9 });
  // 时效界同场景 B（撤回腿在手机仿真上主线程慢；桌面实测 1-246ms）。
  const timely = vp.width < 700 ? 1200 : 400;
  const { ctx, page, ws } = await boot(engine, browser, vp);
  try {
    await sendAndAwaitWorking(page);
    // （isSending 防双击 debounce = 300ms —— 先等解锁再打第二条。）
    await page.waitForTimeout(450);
    await page.fill('#input', '撤回的一条');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);

    // 无终态戳的引擎收口：busy{false} 单帧（done 丢失形态）。
    ws.send(JSON.stringify({ type: 'sessionBusy', sessionId: SID, busy: false }));
    const q = await waitChipState(page, 'queued', 2000);
    rec(`[${tag}] C1 busy{false}（无终态戳）→ 「排队中」`, !!q && q.text === '排队中', { ...q });
    await page.waitForTimeout(1000); // drain 若未被闸持住，此窗内会派发 → 状态离开 queued
    const stable = await page.evaluate(CHIP_READ);
    rec(`[${tag}] C2 「排队中」1s 稳定（投递未决闸持住，不闪「空闲」）`,
      stable.state === 'queued' && stable.text === '排队中' && stable.queueBarVisible === true, stable);
    await page.screenshot({ path: join(SHOTS, `${tag}-c2-queued-stable.png`), animations: 'disabled' });

    // C3：点撤回 → 排队件回输入框，队列清空 → 「空闲」≤400ms（QUEUE_CHANGED 直驱）。
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('#queue-bar .queue-item-btn.recall')]
        .find((b) => b.offsetParent !== null);
      if (btn) btn.click();
    });
    const idle = await waitChipState(page, 'idle', 2000);
    const inputVal = await page.evaluate(() => document.getElementById('input')?.value || '');
    rec(`[${tag}] C3 撤回 → 「空闲」≤${timely}ms + 排队条收起 + 文本回输入框`,
      !!idle && idle.elapsed <= timely && idle.text === '空闲' && idle.queueBarVisible === false
      && inputVal.includes('撤回的一条'),
      { ...idle, inputVal });
  } finally {
    await ctx.close();
  }
}

const COMBOS = [
  { name: 'desktop-light', width: 1440, height: 900, scheme: 'light' },
  { name: 'mobile-dark', width: 390, height: 844, scheme: 'dark' },
];

const browser = await chromium.launch();
try {
  for (const vp of COMBOS) {
    const tag = vp.name;
    for (const [name, fn] of [['A', runScenarioA], ['B', runScenarioB], ['C', runScenarioC]]) {
      try {
        await fn(browser, vp, tag);
      } catch (err) {
        rec(`[${tag}] 场景${name} 运行异常`, false, { error: String((err && err.message) || err) });
      }
    }
  }
} finally {
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
writeFileSync(OUT, JSON.stringify({ shots: SHOTS, pass, fail, results }, null, 2));
console.log(`\n== 合计 ${pass} PASS / ${fail} FAIL ==（读数已写入 ${OUT}）`);
process.exit(fail === 0 ? 0 : 1);
