#!/usr/bin/env node
// input-model-menu-config-fallback.spec.mjs — #4701 回归：模型下拉「未配置模型」误报
//
// 缺陷（#4694 只读排查坐实）：胶囊 `composerCapsules.modelSnapshot()` 有 config 兜底
// （`parsedConfig.llm.providers` / `fallback.preferred`），所以显示 `gemini-4-neon`；
// 下拉菜单 `renderMenu()` 只遍历内存 `catalog`，而 catalog 有四处会空/被丢：
//   ① `openMenu`/`refreshAll` 的 `if (sid)` 门禁（无激活会话不发请求）；
//   ② `onMessage('modelOptions')` 严格卡 sessionId（切会话/重连竞态整帧丢弃）；
//   ③ `refreshAll` 切会话先清空 catalog 再 renderMenu（回帧前画成空态，无 loading 态）；
//   ④ 服务端读错静默不回帧（跨栈，本 spec 以「不回帧」桩覆盖客户端一侧）。
//
// 本 spec 断言客户端行为（真实浏览器 + 真实模块图 + 真实 DOM）：
//   A. catalog 空但 config 有 provider ⇒ 菜单必须列出 provider/模型，不得出现「未配置模型」
//      （A1 服务端回空清单 / A2 服务端完全不回帧——纯 config 兜底）；
//   B. 无 activeSessionId 也要拉全局清单；sessionId 不匹配的回帧必须被接收（全局面）；
//   C. 真零 provider：未收到回帧 ⇒ loading（'...'），收到空回帧后 ⇒ 「未配置模型」。
//
// 运行：node tests/input-model-menu-config-fallback.spec.mjs [--out <json>] [--shots <dir>]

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
const OUT = resolve(arg('--out', join(REPO, '.stand', 'tmp', 'task-4701-80e4cf61', 'evidence', 'input-model-menu-config-fallback.json')));
const SHOTS = resolve(arg('--shots', join(dirname(OUT), 'shots')));
mkdirSync(dirname(OUT), { recursive: true });
mkdirSync(SHOTS, { recursive: true });

const { bootChat, SID } = await import('./_chat-face-harness.mjs');

const DEFAULT_MODEL = 'irical/gemini-4-neon';
const MODELS = [
  { ref: 'irical/gemini-4-neon', label: 'irical / gemini-4-neon', description: '默认推荐' },
  { ref: 'irical/gemini-4-pro', label: 'irical / gemini-4-pro', description: '高阶' },
  { ref: 'zhipu/glm-5.3-flash', label: 'zhipu / glm-5.3-flash', description: '快' },
];
const CONFIG_WITH_PROVIDERS = {
  features: {},
  llm: {
    fallback: { preferred: DEFAULT_MODEL },
    providers: {
      irical: { models: [{ id: 'gemini-4-neon' }, { id: 'gemini-4-pro' }] },
      zhipu: { models: [{ id: 'glm-5.3-flash' }] },
    },
  },
};
const CONFIG_EMPTY = { features: {}, llm: { fallback: {}, providers: {} } };

const results = [];
const rec = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} :: ${JSON.stringify(detail)}`);
};
const NO_MODEL = '未配置模型';

async function waitFor(page, fn, ms = 8000, label = 'condition') {
  const t0 = Date.now();
  for (;;) {
    if (await page.evaluate(fn)) return true;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${label}`);
    await page.waitForTimeout(60);
  }
}

/** 菜单行读数（一级/二级同一读取器）。 */
const menuRows = page => page.evaluate(() => [...document.querySelectorAll('#composer-model-menu .composer-model-item')]
  .map(el => ({
    ref: el.getAttribute('data-ref') || '',
    emptyState: el.getAttribute('data-empty-state') || '',
    text: (el.querySelector('.composer-model-item-name')?.textContent || el.textContent || '').trim(),
    selected: el.getAttribute('aria-selected') === 'true',
  })));

const menuBack = page => page.evaluate(() => !!document.querySelector('#composer-model-menu .composer-model-back'));

/** 打开模型菜单（点胶囊，等菜单可见）。 */
async function openModelMenu(page) {
  await page.evaluate(() => {
    const chip = document.getElementById('composer-model-chip');
    if (chip) /** @type {HTMLElement} */ (chip).click();
  });
  await waitFor(page, () => {
    const m = document.getElementById('composer-model-menu');
    return !!m && !m.hidden;
  }, 5000, 'model menu open');
}

async function shoot(page, name) {
  const menu = await page.$('#composer-model-menu');
  if (menu) await menu.screenshot({ path: join(SHOTS, `${name}-menu.png`) }).catch(() => {});
  await page.screenshot({ path: join(SHOTS, `${name}-page.png`) }).catch(() => {});
}

/**
 * 起一个真浏览器面 + WS 帧桩。`engine` 是**可变**桩状态，用例中途可改：
 *   configJson    —— getConfig 回的配置面（决定 parsedConfig 兜底有没有 provider）
 *   models        —— getModelOptions 回的清单
 *   answerOptions —— false = 服务端静默不回帧（覆盖 #4701 缺陷④的客户端一侧表现）
 *   echoSession   —— true = 回帧带上请求里的 sessionId（真实服务端行为）
 */
async function bootFace(browser, engine) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  /** @type {any} */ let ws = null;
  /** @type {any[]} */ const outbound = [];
  await bootChat(page, { onWsRoute: r => { ws = r; } });
  ws.onMessage(raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    outbound.push(m);
    if (m.type === 'ping') { ws.send(JSON.stringify({ type: 'pong' })); return; }
    if (m.type === 'getConfig') {
      ws.send(JSON.stringify({
        type: 'configData',
        config: JSON.stringify(engine.configJson),
        configured: Object.keys((engine.configJson.llm && engine.configJson.llm.providers) || {}).length > 0,
        onboarding: 'done',
        models: [],
        defaults: {},
      }));
      return;
    }
    if (m.type === 'getSessions' || m.type === 'listSessions') {
      ws.send(JSON.stringify({
        type: 'sessionList',
        sessions: [{ id: SID, name: 'root', agentName: 'Nebula' }],
        folders: [],
        activeId: SID,
      }));
      return;
    }
    if (m.type === 'getHistory') {
      ws.send(JSON.stringify({
        type: 'historyPage', sessionId: m.sessionId, messages: [], hasMore: false, offset: 0, total: 0,
      }));
      return;
    }
    if (m.type === 'getModelOptions') {
      if (engine.answerOptions === false) return;
      ws.send(JSON.stringify({
        type: 'modelOptions',
        sessionId: engine.echoSession === false ? (engine.replySessionId ?? m.sessionId) : (m.sessionId || ''),
        models: engine.models,
        current: null,
        defaultModel: engine.models.length ? DEFAULT_MODEL : null,
        source: 'follow',
      }));
    }
  });
  // 夹具：主会话的 config 面直接钉死（bootChat 已发一帧空配置）。
  ws.send(JSON.stringify({
    type: 'configData',
    config: JSON.stringify(engine.configJson),
    configured: true,
    onboarding: 'done',
    models: [],
    defaults: {},
  }));
  await waitFor(page, () => !!document.getElementById('composer-model-chip'), 15000, 'capsule mount');
  // `push`：经 WS 桩直接给页面推一帧（用于构造「异会话 id 的晚到回帧」这类竞态）。
  const push = (frame) => ws.send(JSON.stringify(frame));
  return { ctx, page, outbound, push, close: () => ctx.close() };
}

async function scenarioA1(browser) {
  // catalog 空（服务端回空清单）+ config 有 provider ⇒ 菜单必须列出 provider/模型。
  const engine = { configJson: CONFIG_WITH_PROVIDERS, models: [], answerOptions: true };
  const { page, close } = await bootFace(browser, engine);
  try {
    await waitFor(page, () => document.getElementById('composer-model-chip')?.textContent === 'gemini-4-neon', 8000, 'capsule model name');
    await openModelMenu(page);
    await page.waitForTimeout(150);
    const rows = await menuRows(page);
    const providers = rows.map(r => r.ref).filter(Boolean);
    rec('A1 config 有 provider 时菜单列出 provider（catalog 为空）',
      providers.includes('irical') && providers.includes('zhipu'),
      { rows });
    rec('A1 菜单不出现「未配置模型」空态',
      !rows.some(r => r.text === NO_MODEL) && !rows.some(r => r.emptyState),
      { rows });
    await shoot(page, 'A1-config-fallback');

    // 二级：进入 irical 必须列出该 provider 下的模型
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('#composer-model-menu .composer-model-item')]
        .find(r => r.getAttribute('data-ref') === 'irical');
      if (row) /** @type {HTMLElement} */ (row).click();
    });
    await page.waitForTimeout(120);
    const lvl2 = await menuRows(page);
    rec('A1 二级列表列出该 provider 下的模型',
      (await menuBack(page)) && lvl2.some(r => r.ref === 'irical/gemini-4-neon') && lvl2.some(r => r.ref === 'irical/gemini-4-pro'),
      { lvl2 });
  } finally { await close(); }
}

async function scenarioA2(browser) {
  // 服务端完全不回 modelOptions（缺陷④客户端表现）+ config 有 provider ⇒ 仍是 config 兜底，不是 loading。
  const engine = { configJson: CONFIG_WITH_PROVIDERS, models: [], answerOptions: false };
  const { page, close } = await bootFace(browser, engine);
  try {
    await waitFor(page, () => document.getElementById('composer-model-chip')?.textContent === 'gemini-4-neon', 8000, 'capsule model name');
    await openModelMenu(page);
    await page.waitForTimeout(150);
    const rows = await menuRows(page);
    rec('A2 服务端不回帧时菜单用 config 兜底（不是「未配置模型」也不是 loading）',
      rows.some(r => r.ref === 'irical') && rows.some(r => r.ref === 'zhipu')
      && !rows.some(r => r.text === NO_MODEL) && !rows.some(r => r.emptyState === 'loading'),
      { rows });
  } finally { await close(); }
}

async function scenarioB(browser) {
  // 无激活会话也要拉全局清单；sessionId 不匹配的回帧必须接收（全局面解耦）。
  const engine = { configJson: CONFIG_EMPTY, models: MODELS, answerOptions: true };
  const { page, outbound, push, close } = await bootFace(browser, engine);
  try {
    // B1：清空 activeSessionId 后开菜单 —— 请求必须发出去（旧代码 `if (sid)` 直接不发）
    const before = outbound.filter(m => m.type === 'getModelOptions').length;
    await page.evaluate(async () => {
      const mod = await import('/js/state.js');
      mod.default.activeSessionId = '';
    });
    await openModelMenu(page);
    await page.waitForTimeout(250);
    const sent = outbound.filter(m => m.type === 'getModelOptions');
    rec('B1 无 activeSessionId 时仍发 getModelOptions（门禁已拆）',
      sent.length > before && sent.some(m => m.sessionId === ''),
      { sentCount: sent.length, before, sample: sent.slice(-2) });
    const rowsEmptySid = await menuRows(page);
    rec('B1 无 activeSessionId 时菜单仍列出模型清单',
      rowsEmptySid.some(r => r.ref === 'irical') && rowsEmptySid.some(r => r.ref === 'zhipu'),
      { rows: rowsEmptySid });
    await shoot(page, 'B1-no-session');

    // B2：切会话竞态 —— 一套新清单只经「sessionId ≠ 当前会话」的晚到回帧送达
    await page.evaluate(async sid => {
      const mod = await import('/js/state.js');
      mod.default.activeSessionId = sid;
      window.dispatchEvent(new CustomEvent('nf:session-switched', { detail: { sessionId: sid } }));
    }, SID);
    await page.waitForTimeout(150);
    engine.answerOptions = false; // 之后自动请求一律不回帧，只认下面手动推的异会话回帧
    push({
      type: 'modelOptions',
      sessionId: `${SID}-stale`,
      models: [
        { ref: 'stale/provider-x', label: 'stale / provider-x', description: '' },
        { ref: 'stale/provider-y', label: 'stale / provider-y', description: '' },
      ],
      current: null,
      defaultModel: null,
      source: 'follow',
    });
    await page.waitForTimeout(220);
    const hook = await page.evaluate(() => (window.__composerCapsules ? window.__composerCapsules() : null));
    rec('B2 sessionId 不匹配的 modelOptions 回帧仍写入全局清单',
      !!hook && hook.catalogCount === 2 && hook.catalogReceived === true,
      { catalogCount: hook?.catalogCount, catalogReceived: hook?.catalogReceived });
    const rowsStale = await menuRows(page);
    rec('B2 菜单立即反映异会话回帧里的 provider（不再被判丢）',
      rowsStale.some(r => r.ref === 'stale') && !rowsStale.some(r => r.text === NO_MODEL),
      { rows: rowsStale });
  } finally { await close(); }
}

async function scenarioC(browser) {
  // 真零 provider：未收到回帧 ⇒ loading；收到空回帧 ⇒ 「未配置模型」。
  const engine = { configJson: CONFIG_EMPTY, models: [], answerOptions: false };
  const { page, push, close } = await bootFace(browser, engine);
  try {
    await openModelMenu(page);
    await page.waitForTimeout(220);
    const loading = await menuRows(page);
    rec('C1 未收到回帧且零 provider ⇒ loading 态（不是「未配置模型」）',
      loading.some(r => r.emptyState === 'loading' && r.text === '...')
      && !loading.some(r => r.text === NO_MODEL),
      { rows: loading });
    await shoot(page, 'C1-loading');

    push({ type: 'modelOptions', sessionId: SID, models: [], current: null, defaultModel: null, source: 'follow' });
    await page.waitForTimeout(220);
    const empty = await menuRows(page);
    rec('C2 已收到空回帧且零 provider ⇒ 才显示「未配置模型」',
      empty.some(r => r.emptyState === 'no-model' && r.text === NO_MODEL),
      { rows: empty });
    await shoot(page, 'C2-no-model');
  } finally { await close(); }
}

const browser = await chromium.launch({ headless: true });
try {
  await scenarioA1(browser);
  await scenarioA2(browser);
  await scenarioB(browser);
  await scenarioC(browser);
} finally {
  await browser.close();
}

const failed = results.filter(r => !r.ok);
writeFileSync(OUT, JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} PASS -> ${OUT}`);
process.exit(failed.length ? 1 : 0);
