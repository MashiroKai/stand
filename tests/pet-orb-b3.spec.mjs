// pet-orb-b3.spec.mjs — Bot 宠物形象系统 · B3「语音气泡形象面」验收（#4868）。
//
// 面 = 主输入条的语音气泡（#mic-orb-wrap → .micbubble 64×64）。本 spec 证明的事：
//   T1 九态 → 精灵表行（stateMap 选行；亮色 + 暗色两种主题截图）
//   T2 无 pet / 表 404 / 连 idle 都没有 ⇒ **零节点**，气泡 DOM 与改动前逐字节相同
//   T3 stateMap 缺项 / 映射到不存在的动作 ⇒ 回落 idle（引擎契约的回落链）
//   T4 prefers-reduced-motion: reduce ⇒ 停在 idle 首帧（不随状态走、不起循环）
//   T5 宠物与光球互斥：宠物在 ⇒ canvas/css 球都不可见、WebGL 渲染循环停表；
//      context-lost 降级成 CSS 球时宠物照样按状态播
//   T6 切换会话 / 切换 Bot / 表更新（?v=updatedAt）都换新表
//   T7 once 动作播一遍后回 idle 继续播
//   T8 状态不变不重排 DOM（同动作的态切换 = 零次节点/属性变更）
//   T9 只有一个调度源（rAF 计数：有宠物 ≈ 无宠物，不叠加第二个循环）
//   T10 petAssets 纯函数：normalizePet 拒收边界 / resolvePetAction 回落链
//   T11 探出气泡：精灵盒 > 64 帧盒、不被裁切、pointer-events:none（交互层不动）
//
// 夹具：
//   精灵表 = 蓝本 `desktop-pet-cat/out_ai/spritesheet.png`（768², 128px 帧, 6×6），
//   路径可用 PET_SHEET_FIXTURE 覆盖；缺失即 skip（不静默绿）。
//   结构 = 生产同一份 js/chatUi.js composer()（不手抄模板）。
//   协作方 = /js/botMode.js 换成桩（真件拉 ws/messages 全图），/api/bots/** 由本
//   spec 的静态服务器按夹具返回；micOrb / petOrb / petAssets 全是真件。
//
// 自足：自起静态服务器（随机端口），不碰任何在跑的实例。

import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const SHEET = process.env.PET_SHEET_FIXTURE
  || join(process.env.HOME || '', '.stand', 'projects', 'desktop-pet-cat', 'out_ai', 'spritesheet.png');
const SHOTS = process.env.PET_B3_SHOTS || '';

const MIME = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.html': 'text/html', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json',
};

/* ── 夹具：一个宠物声明 + 五个 Bot ────────────────────────────────────────── */

const UPDATED = 1700000000000;

/** 契约形状（字段名照 B1 的 BotPetConfig；sheet 出参恒 null）。 */
const PET = {
  kind: 'pet',
  sheet: null,
  frameSize: 128,
  baseline: 112,
  cols: 6,
  rows: 6,
  actions: [
    { name: 'idle', row: 0, count: 4, frameMs: 120, once: false },
    { name: 'walk', row: 2, count: 4, frameMs: 100, once: false },
    { name: 'jump', row: 3, count: 6, frameMs: 90, once: true },
    { name: 'sleep', row: 4, count: 2, frameMs: 300, once: false },
    { name: 'sit', row: 5, count: 2, frameMs: 380, once: false },
  ],
  // J3 推荐默认映射（动作名 = 画什么；stateMap = 何时播）。
  stateMap: {
    idle: 'idle',
    listening: 'idle',
    processing: 'walk',
    'nebula-busy': 'jump',
    'bg-agents': 'walk',
    frozen: 'sleep',
    'frozen-error': 'sleep',
    'mic-error': 'sleep',
    offline: 'sit',
  },
};

/** 9 态 → 期望行（= PET.stateMap 的像）。 */
const EXPECTED_ROW = {
  idle: 0, listening: 0, processing: 2, 'nebula-busy': 3, 'bg-agents': 2,
  frozen: 4, 'frozen-error': 4, 'mic-error': 4, offline: 5,
};

const BOTS = [
  { id: 'bot-pet', name: 'Pet', sessionId: 'sess-pet', updatedAt: UPDATED, pet: PET },
  { id: 'bot-nopet', name: 'NoPet', sessionId: 'sess-nopet', updatedAt: UPDATED },
  { id: 'bot-nosheet', name: 'NoSheet', sessionId: 'sess-nosheet', updatedAt: UPDATED, pet: PET },
  // stateMap 缺 frozen、mic-error 映射到不存在的动作 ⇒ 两态都回落 idle 行。
  {
    id: 'bot-fallback', name: 'Fallback', sessionId: 'sess-fallback', updatedAt: UPDATED,
    pet: { ...PET, stateMap: { idle: 'idle', processing: 'walk', 'mic-error': 'ghost' } },
  },
  // 连 idle 动作都没有 ⇒ 不显示宠物（引擎契约）。
  {
    id: 'bot-noidle', name: 'NoIdle', sessionId: 'sess-noidle', updatedAt: UPDATED,
    pet: { ...PET, actions: [{ name: 'walk', row: 2, count: 4, frameMs: 100, once: false }] },
  },
];
/** 服务器侧可变夹具（T6 的「表/配置更新」腿要真的换一个 updatedAt）。 */
const LIVE = new Map(BOTS.map((b) => [b.id, { ...b }]));

const SESSION_OF = (botId) => `sess-${botId.replace(/^bot-/, '')}`;

/* ── 静态服务器（web 源树 + 夹具 + 桩） ─────────────────────────────────── */

const BOTMODE_STUB = `
export function getBotBySessionId(sessionId, botId = null) {
  const bots = Array.isArray(globalThis.__BOTS_FIXTURE__) ? globalThis.__BOTS_FIXTURE__ : [];
  return bots.find((b) => (botId && b.id === botId)
    || (sessionId && (b.sessionId || ('bot-sess-' + b.id)) === sessionId)) || null;
}
export async function ensureBotsLoaded() {
  return Array.isArray(globalThis.__BOTS_FIXTURE__) ? globalThis.__BOTS_FIXTURE__ : [];
}
`;

async function harnessHTML() {
  const tpl = await readFile(join(HERE, 'fixtures', 'pet-orb-b3-harness.html'), 'utf8');
  const index = await readFile(join(WEB, 'index.html'), 'utf8');
  // 生产 CSS 表 = index.html 的原链接顺序（亮/暗两档观感与生产一致）。
  const links = [...index.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)]
    .map((m) => `  <link rel="stylesheet" href="/${m[1]}">`)
    .join('\n');
  return tpl.replace('<!--CSS_LINKS-->', links);
}

function startServer() {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://x');
        const p = decodeURIComponent(url.pathname);

        if (p === '/' || p === '/petharness') {
          res.writeHead(200, { 'content-type': 'text/html' });
          res.end(await harnessHTML());
          return;
        }
        if (p === '/js/botMode.js') {
          res.writeHead(200, { 'content-type': 'text/javascript' });
          res.end(BOTMODE_STUB);
          return;
        }
        // 测试专用：把某个 Bot 的 updatedAt 往前推（模拟 PUT 了 pet / 新表落地）。
        const bump = p.match(/^\/__bump\/([^/]+)$/);
        if (bump) {
          const bot = LIVE.get(decodeURIComponent(bump[1]));
          if (!bot) {
            res.writeHead(404);
            res.end('{"error":"no bot"}');
            return;
          }
          bot.updatedAt += 5000;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ updatedAt: bot.updatedAt }));
          return;
        }
        // /api/bots/<id> 与 /api/bots/<id>/pet/sheet.png
        const m = p.match(/^\/api\/bots\/([^/]+)(\/pet\/sheet\.png)?$/);
        if (m) {
          const bot = LIVE.get(decodeURIComponent(m[1]));
          if (!bot) {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end('{"error":"Bot not found"}');
            return;
          }
          if (m[2]) {
            if (bot.id === 'bot-nosheet' || !existsSync(SHEET)) {
              res.writeHead(404, { 'content-type': 'text/plain' });
              res.end('not found');
              return;
            }
            res.writeHead(200, {
              'content-type': 'image/png',
              'cache-control': 'private, no-cache',
            });
            res.end(await readFile(SHEET));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ bot }));
          return;
        }

        const file = p.startsWith('/js/') || p.startsWith('/css/') || p.startsWith('/vendor/') || p.startsWith('/brand/')
          ? join(WEB, p)
          : join(HERE, '..', p);
        const data = await readFile(file);
        res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

let server;
let base;
let shotDir;

test.beforeAll(async () => {
  const started = await startServer();
  server = started.server;
  base = `http://127.0.0.1:${started.port}`;
  shotDir = SHOTS || join(HERE, '..', '.stand', 'tmp', 'pet-orb-b3-shots');
  await mkdir(shotDir, { recursive: true });
});

test.afterAll(async () => {
  if (server) server.close();
});

test.skip(!existsSync(SHEET), `蓝本精灵表缺失：${SHEET}（用 PET_SHEET_FIXTURE 指定）`);

/** 打开 harness（可选主题/减动）+ 建立 bot-pet 会话，返回页面错误收集器。 */
async function open(page, { scheme = 'dark', reducedMotion = 'no-preference' } = {}) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewportSize({ width: 760, height: 420 }); // 定景：截图取景稳定
  await page.emulateMedia({ colorScheme: scheme, reducedMotion });
  await page.addInitScript((bots) => {
    globalThis.__BOTS_FIXTURE__ = bots;
  }, BOTS);
  await page.goto(`${base}/petharness`);
  await page.waitForFunction('window.__harnessReady === true');
  return errors;
}

/** 定景截图（整屏；舞台在 harness 里固定，宠物探出也在框内）。 */
const CLIP = { x: 0, y: 0, width: 760, height: 420 };

/**
 * 切到某个 Bot 的会话并等宠物面稳定。
 * - `expectPet`：等**该 Bot 的**精灵表真的挂上去（正向信号，不靠睡；只等「有节点」
 *   不够 —— 换 Bot 时旧节点还在，会立刻假绿）；
 * - `removal`：当前正有宠物、本步要等它摘净；
 * - 其余「本来就没有宠物」的腿给一次 GET + 图片探测的静默窗口。
 */
async function enterBotSession(page, botId, { expectPet = true, removal = false, settle = 450 } = {}) {
  await page.evaluate(({ botId, sess }) => {
    window.__petTest.setSessions(
      [{ id: sess, botId, sessionKind: 'bot', name: botId }],
      sess,
    );
  }, { botId, sess: SESSION_OF(botId) });
  const want = expectPet ? true : removal ? false : null;
  if (want !== null) {
    await page.waitForFunction(
      ({ w, id }) => {
        const el = document.querySelector('.pet-sprite');
        if (el === null) return w === false;
        return w === true && el.style.backgroundImage.includes(id);
      },
      { w: want, id: botId },
      { timeout: 10_000 },
    );
  } else {
    await page.waitForTimeout(settle);
  }
}

const yOf = (bgPos) => Number(String(bgPos).split(' ')[1].replace('px', ''));
const xOf = (bgPos) => Number(String(bgPos).split(' ')[0].replace('px', ''));
/** 气泡子节点名（剥掉随状态变化的 `s-*` 状类，只留结构身份）。 */
const names = (snap) => snap.bubbleChildren.map((c) => c.replace(/\s+s-[a-z-]+$/, ''));
/**
 * DOM 逐字节比对前的**唯一**归一：光球自己的渲染循环每帧把 `transform: scale()`
 * 写在 canvas 的内联样式上（既有行为，与宠物无关），比对时剥掉；其余一字不动。
 */
const normHTML = (html) => html
  .replace(/transform:\s*scale\([^)]*\)\s*;?/g, '')
  .replace(/style="([^"]*)"/g, (_, css) => {
    const decls = css.split(';').map((d) => d.trim()).filter(Boolean);
    return `style="${decls.join(';')}"`;
  });

/* ── T1 九态 → 行 ────────────────────────────────────────────────────────── */

test('T1: 九态各自选中 stateMap 指定的行（亮/暗截图）', async ({ page }) => {
  const errors = await open(page, { scheme: 'light' });

  // 交付「before」图：同一页、同一主题、同一取景下的无形象气泡（改动前的样子）。
  await enterBotSession(page, 'bot-nopet', { expectPet: false });
  await page.evaluate(() => window.__petTest.apply('idle'));
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(shotDir, 'before-nopet-light.png'), clip: CLIP });

  await enterBotSession(page, 'bot-pet');

  const snap0 = await page.evaluate('window.__petTest.snap()');
  expect(snap0.sprite, '宠物层应已建出').not.toBeNull();
  expect(names(snap0), 'canvas + css 球 + 精灵 = 3 个兄弟节点').toEqual([
    'orb-canvas', 'css-orb orb', 'pet-sprite',
  ]);
  const frame = snap0.sprite.height;
  expect(frame, '一帧显示边长 = 64 × --pet-zoom(1.5)').toBe(96);
  const table = [];

  for (const [state, row] of Object.entries(EXPECTED_ROW)) {
    await page.evaluate((k) => window.__petTest.apply(k), state);
    await page.waitForTimeout(60);
    const snap = await page.evaluate('window.__petTest.snap()');
    expect(snap.orbState, `orb 状态 = ${state}`).toBe(state);
    expect(yOf(snap.sprite.bgPos), `${state} ⇒ 第 ${row} 行`).toBe(row === 0 ? 0 : -row * frame);
    // 帧序号必须落在该动作的帧数内（不能播到透明帧）
    const action = PET.actions.find((a) => a.row === row);
    const idx = Math.abs(xOf(snap.sprite.bgPos)) / frame;
    expect(Number.isInteger(idx), `${state} 列号是整数帧`).toBe(true);
    expect(idx, `${state} 列号 0..${action.count - 1}`).toBeGreaterThanOrEqual(0);
    expect(idx, `${state} 列号 0..${action.count - 1}`).toBeLessThan(action.count);
    table.push(`${state}→${action.name}@row${row}`);

    await page.screenshot({ path: join(shotDir, `state-${state}-light.png`), clip: CLIP });
  }

  // 暗档：idle + processing 各一张
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const state of ['idle', 'processing']) {
    await page.evaluate((k) => window.__petTest.apply(k), state);
    await page.waitForTimeout(60);
    const snap = await page.evaluate('window.__petTest.snap()');
    expect(snap.sprite, '暗档同样有宠物').not.toBeNull();
    await page.screenshot({ path: join(shotDir, `state-${state}-dark.png`), clip: CLIP });
  }
  console.log('[T1] 九态 → 动作/行：' + table.join(' | '));
  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T2 无 pet ⇒ 零节点、DOM 逐字节不变 ─────────────────────────────────── */

test('T2: 无 pet / 表 404 / 无 idle 动作 ⇒ 零节点，气泡 DOM 与改动前逐字节相同', async ({ page }) => {
  const errors = await open(page, { scheme: 'dark' });
  const baseline = await page.evaluate('window.__petTest.baselineHTML');

  for (const botId of ['bot-nopet', 'bot-nosheet', 'bot-noidle']) {
    await enterBotSession(page, botId, { expectPet: false });
    const snap = await page.evaluate('window.__petTest.snap()');
    expect(snap.sprite, `${botId} 不得有精灵节点`).toBeNull();
    expect(names(snap), `${botId} 无精灵节点`).toEqual(['orb-canvas', 'css-orb orb']);
    expect(normHTML(snap.bubbleHTML), `${botId}：气泡 DOM 与改动前逐字节相同`).toBe(normHTML(baseline));
    expect(snap.petOn, '光球不得被让位').toBe(false);
    expect(snap.canvasDisplay).toBe('block');
  }

  // 从有宠物切回无宠物：节点必须摘净、DOM 回到基准。
  await enterBotSession(page, 'bot-pet');
  expect((await page.evaluate('window.__petTest.snap()')).sprite).not.toBeNull();
  await enterBotSession(page, 'bot-nopet', { expectPet: false, removal: true });
  const back = await page.evaluate('window.__petTest.snap()');
  expect(back.sprite).toBeNull();
  expect(normHTML(back.bubbleHTML)).toBe(normHTML(baseline));

  // 主会话（不归属任何 Bot）同样是零节点。
  await page.evaluate(() => window.__petTest.setSessions([{ id: 'sess-root', sessionKind: null }], 'sess-root'));
  await page.waitForTimeout(200);
  expect(normHTML((await page.evaluate('window.__petTest.snap()')).bubbleHTML)).toBe(normHTML(baseline));

  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T3 回落链 ──────────────────────────────────────────────────────────── */

test('T3: stateMap 缺项 / 映射到不存在的动作 ⇒ 回落 idle 行', async ({ page }) => {
  const errors = await open(page, { scheme: 'dark' });
  await enterBotSession(page, 'bot-fallback');
  const frame = (await page.evaluate('window.__petTest.snap()')).sprite.height;

  for (const state of ['frozen', 'frozen-error', 'mic-error']) {
    await page.evaluate((k) => window.__petTest.apply(k), state);
    await page.waitForTimeout(50);
    const snap = await page.evaluate('window.__petTest.snap()');
    expect(yOf(snap.sprite.bgPos), `${state} 无有效映射 ⇒ idle 行 0`).toBe(0);
  }
  // 有映射的态照映射走
  await page.evaluate(() => window.__petTest.apply('processing'));
  await page.waitForTimeout(50);
  expect(yOf((await page.evaluate('window.__petTest.snap()')).sprite.bgPos)).toBe(-2 * frame);
  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T4 reduced-motion ─────────────────────────────────────────────────── */

test('T4: prefers-reduced-motion: reduce ⇒ 停在 idle 首帧', async ({ page }) => {
  const errors = await open(page, { scheme: 'light', reducedMotion: 'reduce' });
  await enterBotSession(page, 'bot-pet');
  const snap = await page.evaluate('window.__petTest.snap()');
  expect(snap.sprite).not.toBeNull();
  expect(snap.sprite.bgPos, 'idle 首帧 = 行 0 列 0').toBe('0px 0px');
  expect(snap.rendererRunning).toBe(false);

  // 换态也不动
  for (const state of ['processing', 'nebula-busy', 'offline']) {
    await page.evaluate((k) => window.__petTest.apply(k), state);
    await page.waitForTimeout(260);
    expect((await page.evaluate('window.__petTest.snap()')).sprite.bgPos, `${state} 下仍静止`).toBe('0px 0px');
  }
  await page.screenshot({ path: join(shotDir, 'reduced-motion-static.png'), clip: CLIP });

  // 用户在会话中关掉减动：帧表恢复步进
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForTimeout(400);
  const moved = await page.evaluate('window.__petTest.snap()');
  expect(moved.sprite.bgPos, '恢复步进后不再钉在首帧').not.toBe('0px 0px');
  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T5 与光球互斥 + 降级 ──────────────────────────────────────────────── */

test('T5: 宠物在 ⇒ canvas/css 球不可见、渲染循环停表；context-lost 降级照播', async ({ page }) => {
  const errors = await open(page, { scheme: 'dark' });
  await enterBotSession(page, 'bot-pet');
  let snap = await page.evaluate('window.__petTest.snap()');
  expect(snap.canvasDisplay, 'WebGL 可用时 canvas 也让位').toBe('none');
  expect(snap.cssOrbDisplay, 'CSS 回落球不得叠加').toBe('none');
  expect(snap.rendererRunning, '看不见的球停表').toBe(false);

  // 真 context-lost 事件（生产降级腿）：webglOk → false，宠物照播
  await page.evaluate(() => {
    const c = document.getElementById('mic-canvas');
    c.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  });
  await page.waitForTimeout(80);
  expect((await page.evaluate('window.__petTest.orb().webglOk')), '已降级为 CSS 球').toBe(false);
  await page.evaluate(() => window.__petTest.apply('processing'));
  await page.waitForTimeout(120);
  snap = await page.evaluate('window.__petTest.snap()');
  expect(snap.sprite, '降级后宠物仍在').not.toBeNull();
  expect(snap.cssOrbDisplay, '降级后 CSS 球仍被宠物压住').toBe('none');
  expect(yOf(snap.sprite.bgPos), '降级后照状态播（processing → walk 行）').toBe(-2 * snap.sprite.height);

  // 宠物让位后光球回归：宠物摘除 ⇒ canvas 复显
  await enterBotSession(page, 'bot-nopet', { expectPet: false, removal: true });
  snap = await page.evaluate('window.__petTest.snap()');
  expect(snap.cssOrbDisplay, 'WebGL 已废 ⇒ 回归 CSS 球').toBe('block');
  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T6 换表 ────────────────────────────────────────────────────────────── */

test('T6: 切 Bot 换表；表更新（updatedAt 变）换 URL 取新表', async ({ page }) => {
  const errors = await open(page, { scheme: 'dark' });
  await enterBotSession(page, 'bot-pet');
  const a = await page.evaluate('window.__petTest.snap()');
  expect(a.sprite.bgImage, '带 ?v=<updatedAt>').toContain(`v=${UPDATED}`);

  // 切到另一个有形象的 Bot（同一个 URL 形状，但 botId 不同）
  await enterBotSession(page, 'bot-fallback');
  const b = await page.evaluate('window.__petTest.snap()');
  expect(b.sprite.bgImage).toContain('bot-fallback');
  expect(b.sprite.bgImage).not.toBe(a.sprite.bgImage);

  // 配置更新：服务端 updatedAt 变（PUT pet / 新表落地）→ 前端 Bot 快照同步 →
  // URL 带新 ?v= → 重新取表；节点不重建（只换背景）。
  const bumped = await page.evaluate(async (botId) => {
    const res = await fetch(`/__bump/${encodeURIComponent(botId)}`);
    const { updatedAt } = await res.json();
    globalThis.__BOTS_FIXTURE__ = globalThis.__BOTS_FIXTURE__.map((x) =>
      (x.id === botId ? { ...x, updatedAt } : x));
    window.dispatchEvent(new CustomEvent('bot-cache-updated'));
    return updatedAt;
  }, 'bot-fallback');
  await page.waitForTimeout(400);
  const c = await page.evaluate('window.__petTest.snap()');
  expect(c.sprite.bgImage, '新版本 URL').toContain(`v=${bumped}`);
  expect(c.bubbleChildren.length, '换表不重建节点（只有背景换）').toBe(3);
  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T7 once 动作 ──────────────────────────────────────────────────────── */

test('T7: once 动作（nebula-busy → jump）播一遍后回 idle 继续播', async ({ page }) => {
  const errors = await open(page, { scheme: 'dark' });
  await enterBotSession(page, 'bot-pet');
  const frame = (await page.evaluate('window.__petTest.snap()')).sprite.height;
  await page.evaluate(() => window.__petTest.apply('idle'));
  await page.waitForTimeout(100);

  await page.evaluate(() => window.__petTest.apply('nebula-busy'));
  await page.waitForTimeout(150);
  const during = await page.evaluate('window.__petTest.snap()');
  expect(yOf(during.sprite.bgPos), 'jump 行在播').toBe(-3 * frame);

  // jump = 6 帧 × 90ms = 540ms；等它播完
  await page.waitForTimeout(700);
  const after = await page.evaluate('window.__petTest.snap()');
  expect(yOf(after.sprite.bgPos), '播完回 idle 行').toBe(0);
  const x1 = xOf(after.sprite.bgPos);
  await page.waitForTimeout(200);
  const later = await page.evaluate('window.__petTest.snap()');
  expect(yOf(later.sprite.bgPos), '仍停在 idle 行').toBe(0);
  expect(xOf(later.sprite.bgPos), 'idle 继续步进（不是冻住）').not.toBe(x1);
  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T8 状态不变不重排 DOM ─────────────────────────────────────────────── */

test('T8: 状态不变 ⇒ 不重排 DOM（idle→listening 同一动作只走帧，不换行不换表）', async ({ page }) => {
  const errors = await open(page, { scheme: 'dark' });
  await enterBotSession(page, 'bot-pet');
  await page.evaluate(() => window.__petTest.apply('idle'));
  await page.waitForTimeout(80);
  const before = await page.evaluate('window.__petTest.snap()');
  expect(yOf(before.sprite.bgPos)).toBe(0);

  const watching = page.evaluate('window.__petTest.watch(400)');
  await page.evaluate(() => window.__petTest.apply('listening')); // 同一动作（idle）
  const same = await watching;
  const after = await page.evaluate('window.__petTest.snap()');
  expect(same.child, '无节点重建').toBe(0);
  expect(same.relayout, '没有 style 之外的重排属性写入').toBe(0);
  expect(same.attr, '帧步进确实在写（不是冻住）').toBeGreaterThan(0);
  expect(yOf(after.sprite.bgPos), '同动作 ⇒ 行不变').toBe(0);
  expect(after.sprite.bgSize, '不重算表尺寸').toBe(before.sprite.bgSize);
  expect(same.images.length, '全程只用一个表地址').toBe(1);

  const watching2 = page.evaluate('window.__petTest.watch(400)');
  await page.evaluate(() => window.__petTest.apply('processing')); // 换动作
  const changed = await watching2;
  const after2 = await page.evaluate('window.__petTest.snap()');
  expect(changed.child, '换动作也不重建节点').toBe(0);
  expect(yOf(after2.sprite.bgPos), '换动作 ⇒ 行变了（walk 行）').toBe(-2 * after2.sprite.height);
  expect(errors, '无未捕获页面错误').toEqual([]);
});

/* ── T9 单调度源 ───────────────────────────────────────────────────────── */

test('T9: 帧步进只有一个调度源（有宠物不叠加 rAF 循环）', async ({ page }) => {
  await open(page, { scheme: 'dark' });
  const count = async () => {
    const r = await page.evaluate(async () => {
      let n = 0;
      const orig = window.requestAnimationFrame;
      window.requestAnimationFrame = (cb) => { n += 1; return orig.call(window, cb); };
      await new Promise((res) => setTimeout(res, 400));
      window.requestAnimationFrame = orig;
      return n;
    });
    return r;
  };
  // 无宠物：光球自己的循环（基准）
  await page.evaluate(() => window.__petTest.setSessions([{ id: 'sess-root' }], 'sess-root'));
  await page.waitForTimeout(200);
  const noPet = await count();
  // 有宠物：光球停表，宠物一条循环 ⇒ 不发生「两条循环叠加」
  await enterBotSession(page, 'bot-pet');
  const withPet = await count();
  expect(withPet, '宠物面的 rAF 请求数').toBeGreaterThan(0);
  console.log(`[T9] 400ms 内 rAF 请求数：无宠物 ${noPet} / 有宠物 ${withPet}`);
  expect(withPet, `不得叠加第二条循环（无宠物 ${noPet} / 有宠物 ${withPet}）`).toBeLessThan(noPet * 2);
});

/* ── T10 纯函数 ────────────────────────────────────────────────────────── */

test('T10: petAssets 纯函数 — normalizePet 拒收边界 + resolvePetAction 回落链', async ({ page }) => {
  await open(page, { scheme: 'dark' });
  const r = await page.evaluate(() => {
    const A = window.__petTest.petAssets;
    const ok = A.normalizePet({
      kind: 'pet', frameSize: 128, baseline: 112, cols: 6, rows: 2,
      actions: [{ name: 'idle', row: 0, count: 4, frameMs: 120, once: false }],
      stateMap: { idle: 'idle', listening: 'nope' },
    });
    return {
      good: ok && ok.actions.length === 1 && ok.stateMap.listening === undefined,
      kinds: [null, 'human'].map((k) => A.normalizePet({ kind: k, frameSize: 128, cols: 6, rows: 2, actions: [] })),
      badRows: A.normalizePet({
        kind: 'pet', frameSize: 128, cols: 6, rows: 2,
        actions: [{ name: 'idle', row: 5, count: 4, frameMs: 120 }],
      }),
      overCount: A.normalizePet({
        kind: 'pet', frameSize: 128, cols: 6, rows: 2,
        actions: [{ name: 'idle', row: 0, count: 99, frameMs: 120 }],
      }),
      dupName: A.normalizePet({
        kind: 'pet', frameSize: 128, cols: 6, rows: 2,
        actions: [{ name: 'idle', row: 0, count: 2, frameMs: 100 }, { name: 'idle', row: 1, count: 2, frameMs: 100 }],
      }),
      emptyActions: A.normalizePet({ kind: 'pet', frameSize: 128, cols: 6, rows: 2, actions: [] }),
      fallback: A.resolvePetAction({ actions: [{ name: 'idle', row: 0, count: 2, frameMs: 100 }], stateMap: {} }, 'offline'),
      noIdle: A.resolvePetAction({ actions: [{ name: 'walk', row: 2, count: 2, frameMs: 100 }], stateMap: { idle: 'walk' } }, 'processing'),
      url: A.petSheetUrl('b 1', 42),
      emptyUrl: A.petSheetUrl('', 42),
    };
  });
  expect(r.good, '合法声明通过，且映射到未声明动作的条目被丢弃').toBe(true);
  expect(r.kinds).toEqual([null, null]);
  expect(r.badRows, 'row 越界 ⇒ 整个声明拒收').toBeNull();
  expect(r.overCount, 'count > cols ⇒ 拒收').toBeNull();
  expect(r.dupName).toBeNull();
  expect(r.emptyActions).toBeNull();
  expect(r.fallback && r.fallback.name, '未映射的态回落 idle').toBe('idle');
  expect(r.noIdle, '没有 idle 动作 ⇒ 该态无动作').toBeNull();
  expect(r.url).toBe('/api/bots/b%201/pet/sheet.png?v=42');
  expect(r.emptyUrl).toBe('');
});

/* ── T11 探出与交互层 ──────────────────────────────────────────────────── */

test('T11: 宠物可探出 64px 气泡（不裁切、不挡交互、像素放大）', async ({ page }) => {
  const errors = await open(page, { scheme: 'light' });
  await enterBotSession(page, 'bot-pet');
  const snap = await page.evaluate('window.__petTest.snap()');
  const r = snap.sprite.rect;
  expect(r.w, '精灵盒 = 96px（> 64 的气泡）').toBe(96);
  expect(r.x, '左侧探出').toBeLessThan(r.bubbleX);
  expect(r.x + r.w, '右侧探出').toBeGreaterThan(r.bubbleX + r.bubbleW);
  expect(r.y, '顶部探出').toBeLessThan(r.bubbleY);
  const overflow = await page.evaluate(() => {
    const b = document.querySelector('.micbubble');
    const el = b.querySelector('.pet-sprite');
    const cr = el.getBoundingClientRect();
    const hit = document.elementFromPoint(cr.x + cr.width / 2, cr.y + cr.height / 2);
    return {
      bubbleOverflow: getComputedStyle(b).overflow,
      wrapOverflow: getComputedStyle(b.parentElement).overflow,
      hit: hit ? hit.id || hit.className : '',
      pointer: getComputedStyle(el).pointerEvents,
      rendering: getComputedStyle(el).imageRendering,
    };
  });
  expect(overflow.bubbleOverflow, '气泡不裁子节点').not.toBe('hidden');
  expect(overflow.wrapOverflow, 'wrap 不裁子节点').not.toBe('hidden');
  expect(overflow.pointer, '宠物层不接指针（交互层仍在按钮上）').toBe('none');
  expect(overflow.hit, '命中点仍落到语音按钮').toBe('voice-btn');
  expect(overflow.rendering, '像素风最近邻放大').toBe('pixelated');
  // 焦点环仍然长在按钮上
  await page.focus('#voice-btn');
  const focus = await page.evaluate(() => {
    const b = document.getElementById('voice-btn');
    const cs = getComputedStyle(b);
    return { outline: cs.outlineStyle, width: cs.outlineWidth, btn: document.activeElement === b };
  });
  expect(focus.btn).toBe(true);
  await page.screenshot({ path: join(shotDir, 'protrude-light.png'), clip: CLIP });
  expect(errors, '无未捕获页面错误').toEqual([]);
});
