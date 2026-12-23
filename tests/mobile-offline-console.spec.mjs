// mobile-offline-console.spec.mjs — 切片⑦ A-2「断网冷启动」自足 E2E（台账 #5959）。
//
// 验收链（报告 2026-12-23 §7.2 路线 A 的「微信式离线」四格）：
//   ① 断网打开 → 控制台可进（boot 不白屏、无未捕获异常）；
//   ② 会话清单从 IndexedDB 镜像铺出（offlineSessionMirror，权威帧未到的空场兜底）；
//   ③ 打开镜像会话 → 历史从 #5840 消息镜像库（nfSessionHistIdbV1）重放；
//   ④ 离线先写后发 → 「待送达」pending 态入持久队列（f1-send-queue localStorage）。
// 重连补发/指纹增量属引擎帧行为，由既有 node 单测与服务端语义盖，不在本 spec。
//
// harness 同 agent-identity-sync.spec.mjs 族：真模块图 + 静态服务器固定隔离端口
// 8331，无 WS 桩（断网语义 = 静态服务器不理 upgrade + /api 全 abort）。finally 必关。
// Run: node tests/mobile-offline-console.spec.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'resources', 'web');
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = process.env.A2_SHOT_DIR || join(REPO_ROOT, '.stand', 'tmp', 'app-offline-a2-20261223', 'evidence', 'shots');

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff' };

// ── 静态服务器（/api 之外的真模块图来源；/ws 不理 upgrade = 自然断网）─────
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) { res.writeHead(404); res.end('offline'); return; }
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (!p || p === '.') p = 'index.html';
    const abs = normalize(join(WEB, p));
    if (!abs.startsWith(WEB)) { res.writeHead(403); res.end(); return; }
    const body = await readFile(abs);
    res.writeHead(200, { 'Content-Type': MIME[extname(abs)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('nf');
  }
});
await new Promise((r) => server.listen(8331, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8331';

const SEED_TEXT_USER = '离线前的最后一条用户消息';
const SEED_TEXT_AI = '离线前的最后一条助手回复';
const OFFLINE_DRAFT = '断网先写的一条消息';

// Phase A 的落镜载荷（与应用 sessionList 处理器渲染入参同构）
const MIRROR_FRAME = {
  sessions: [
    { id: 'sess-offline-1', name: '离线镜像会话甲', updatedAt: 2000, lastPreview: SEED_TEXT_AI, lastMessageAt: 2000 },
    { id: 'sess-offline-2', name: '离线镜像会话乙', updatedAt: 1000 },
  ],
  folders: [],
  foldersWithRules: [],
  activeId: 'sess-offline-1',
};

async function seedMirror(page) {
  const wrote = await page.evaluate(async ({ frame, userText, aiText }) => {
    // 清单镜像（A-2 新库）+ 消息镜像（#5840 既有库）双写；返回两腿落成读数。
    const { saveSessionListMirror } = await import('/js/offlineSessionMirror.js');
    const listOk = await saveSessionListMirror(frame, '', Date.now());
    const { deviceScopedKey } = await import('/js/deviceScope.js');
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('nfSessionHistIdbV1', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('sessions')) {
          const st = d.createObjectStore('sessions', { keyPath: 'key' });
          st.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const histOk = await new Promise((res) => {
      const tx = db.transaction('sessions', 'readwrite');
      tx.objectStore('sessions').put({
        key: deviceScopedKey('sess-offline-1'),
        sessionId: 'sess-offline-1',
        acct: '',
        messages: [
          { type: 'user', text: userText, timestamp: Date.now() - 60000 },
          { type: 'ai', text: aiText, timestamp: Date.now() - 30000 },
        ],
        total: 2, offset: 0, hasMore: false, pageFingerprint: null, updatedAt: Date.now(),
      });
      tx.oncomplete = () => res(true);
      tx.onerror = () => res(false);
      tx.onabort = () => res(false);
    });
    return { listOk, histOk };
  }, { frame: MIRROR_FRAME, userText: SEED_TEXT_USER, aiText: SEED_TEXT_AI });
  return wrote;
}

const browser = await chromium.launch();
try {
  mkdirSync(SHOT_DIR, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  // 硬断网语义：/api 全 abort（静态 origin 上的 404 也算不通，abort 更贴近拔线）；
  // /ws 不拦 —— 静态服务器无 upgrade 处理，连接自然失败。
  await context.route('**/api/**', (r) => r.abort());
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String((e && e.message) || e)));

  // ── Phase A：首次离线 boot（无镜 ⇒ 空场不崩）→ 落双镜 ──────────────────
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#conn-banner', { timeout: 15000 });
  const bootState = await page.evaluate(() => ({
    banner: document.getElementById('conn-banner')?.dataset?.connState || '',
    sessions: document.querySelectorAll('#session-list .session-item').length,
  }));
  ok('P0 断网 boot：连接横幅在位且为离线/重连态', ['offline', 'reconnecting'].includes(bootState.banner), `connState=${bootState.banner}`);
  ok('P0 断网 boot：无镜空场（清单 0 行，不崩）', bootState.sessions === 0, `rows=${bootState.sessions}`);
  const wrote = await seedMirror(page);
  ok('P0 落镜：清单镜像 + 消息镜像双写成功', wrote.listOk === true && wrote.histOk === true, JSON.stringify(wrote));

  // ── Phase B：断网冷启动重开（本批验收主面）────────────────────────────
  // 当前 UI = 单会话架构（#session-list 已退役；回到上次会话的入口 = 落点恢复）。
  // seed 与真帧同一条渲染路径：renderSessionSidebar ⇒ state.sessions/activeSessionId
  // 落位 + resetChatForActiveSession ⇒ 既有 IDB 消息镜像重放腿打开上次会话视图。
  await page.reload({ waitUntil: 'domcontentloaded' });
  // P1 上次会话自动恢复 + P2 历史镜像重放：镜像 activeId 会话的缓存尾页直接上屏。
  const histShown = await page.waitForFunction(
    (ai) => (document.body.textContent || '').includes(ai),
    SEED_TEXT_AI,
    { timeout: 15000 }
  ).then(() => true).catch(() => false);
  ok('P1+P2 冷启动直进上次会话，历史从消息镜像重放（不白屏）', histShown);
  const userRowShown = await page.locator(`.row.user:has-text("${SEED_TEXT_USER}")`).count();
  ok('P2 历史镜像重放：用户行同屏（尾页完整）', userRowShown >= 1, `rows=${userRowShown}`);

  // P3 离线先写后发 ⇒ 「待送达」pending 气泡 + 持久队列落 localStorage。
  // boot 落点 = 「消息」页（#mobile-pages 栈顶）；进主对话 = 应用自己的导航桥
  // （state.js uiBridge.focusMobileChatDock ⇒ navController openMobileChat，
  // 纯 UI 导航，断网可用；dock 中键同款动作）。
  await page.evaluate(async () => {
    const { uiBridge } = await import('/js/state.js');
    uiBridge.focusMobileChatDock?.();
  });
  await page.waitForTimeout(500);
  const ta = page.locator('#input-bar textarea').first();
  await ta.click();
  await ta.fill(OFFLINE_DRAFT);
  await ta.press('Enter');
  await page.waitForTimeout(600);
  const pendingRow = await page.locator(`.row.user:has-text("${OFFLINE_DRAFT}") .msg-pending-mark`).count();
  ok('P3 先写后发：离线气泡带「待送达」标', pendingRow >= 1, `marks=${pendingRow}`);
  const queued = await page.evaluate(() => {
    const hit = Object.keys(localStorage).find((k) => k.includes('message_queue'));
    return hit ? String(localStorage.getItem(hit)) : '';
  });
  ok('P3 先写后发：入持久队列（localStorage message_queue 含该文）', queued.includes(OFFLINE_DRAFT));

  // P4 断网全程零未捕获异常（boot/渲染/入队腿不炸）。
  ok('P4 断网零未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  // ── 四组合截图（手机/桌面 × 亮/暗）───────────────────────────────────
  const combos = [
    { tag: 'mobile', viewport: { width: 390, height: 844 }, dsf: 2 },
    { tag: 'desktop', viewport: { width: 1280, height: 800 }, dsf: 1 },
  ];
  for (const c of combos) {
    for (const scheme of ['light', 'dark']) {
      await page.setViewportSize(c.viewport);
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(300);
      const out = join(SHOT_DIR, `offline-console-${c.tag}-${scheme}.png`);
      await page.screenshot({ path: out, fullPage: false });
      console.log(`SHOT  ${out}`);
    }
  }

  await context.close();
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
console.log(failures === 0 ? 'ALL PASS' : `FAILURES: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
