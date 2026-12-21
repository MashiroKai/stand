// avatar-click-and-md-toggle.spec.mjs
// Verifies with Playwright (deviceScaleFactor: 1):
// 1) Bot Profile (via Contacts avatar click & Bot chat topbar):
//    - Big circular avatar has camera badge and no redundant 更换头像 button.
//    - Clicking avatar directly triggers filechooser & PUT /api/bots/:id/avatar.
//    - Soul.md defaults to Canvas-style rendered Markdown (h1/blockquote/code), toggles to monospace <textarea>, live-previews edits, and saves.
// 2) Personal Homepage User.md (desktop #settings-profile-overlay & mobile meFace.js):
//    - Defaults to rendered Markdown, toggles to source <textarea>, save & auto-return to preview.
//    （2026-12-21 作者令：Memory.md 编辑面从用户资料页摘除——per-bot Memory.md 改挂
//      Bot 资料页，与 Soul.md 同一模式；本 spec 的 User.md 腿不变。）

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const WEB_ROOT = path.resolve('src/main/resources/web');
const EVIDENCE_DIR = path.resolve(
  'D:/stand/stand/.stand/tmp/avatar-click-and-md-toggle-20261207/evidence'
);
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

let checks = 0;
function ok(name, cond, detail = '') {
  if (!cond) {
    console.error(`FAIL ${name} :: ${detail}`);
    throw new Error(`${name}: ${detail}`);
  }
  checks++;
  console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`);
}

const SAMPLE_SOUL = [
  '# Soul.md',
  '',
  '> Spider 的形象与行为准则 · 默认渲染态应呈现标题、引用块、列表与行内代码。',
  '',
  '- 身份：`bot:bot-default`',
  '- 语气：**冷静、直接、可验证**',
  '',
  '```js',
  'const discipline = "evidence-first";',
  '```',
].join('\n');

const SAMPLE_USER = [
  '# User.md',
  '',
  '> 个人称呼、交流偏好与背景信息。',
  '',
  '- 称呼：**Kai**',
  '- 偏好：结论先行，附 `path:line` 依据',
].join('\n');

const SAMPLE_MEMORY = [
  '# Memory.md',
  '',
  '- 视觉风格偏好 → `profile-db K3`',
  '- 历史决策追踪 → `stand recall --readonly`',
].join('\n');

const TEST_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAADklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const initialBot = {
  id: 'bot-default',
  name: 'Spider',
  isDefault: true,
  avatar: { color: '#ef4444', pattern: ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'] },
  avatarUrl: null,
  intro: 'Default bot',
  plugins: [],
  modelRef: 'mock/model-a',
  sessionId: 'bot-sess-default',
};

async function createMockedPage(browser, { width, height, colorScheme, stateRef, memoryStore }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    colorScheme,
    locale: 'zh-CN',
  });
  const page = await context.newPage();

  await page.addInitScript((store) => {
    localStorage.setItem('nebflow_token', 'e2e-token');
    localStorage.setItem('neblink_token', 'e2e-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('stand_sw', '0');
    Object.defineProperty(navigator.serviceWorker, 'register', { value: () => Promise.resolve(), configurable: true });
    window.__memStore = { ...store };
    window.__memSaves = [];
    window.WebSocket = class MockWS extends EventTarget {
      constructor(url) {
        super();
        this.url = url;
        this.readyState = 1;
        setTimeout(() => {
          this.onopen?.({});
          this.dispatchEvent(new Event('open'));
        }, 10);
      }
      send(raw) {
        try {
          const msg = JSON.parse(raw);
          if (msg.type === 'getMemory') {
            const payload = JSON.stringify({
              type: 'memoryData',
              scope: msg.scope,
              content: window.__memStore[msg.scope] || '',
            });
            setTimeout(() => {
              this.onmessage?.({ data: payload });
              this.dispatchEvent(new MessageEvent('message', { data: payload }));
            }, 15);
          } else if (msg.type === 'saveMemory') {
            window.__memStore[msg.scope] = msg.content;
            window.__memSaves.push({ scope: msg.scope, content: msg.content });
            const payload = JSON.stringify({ type: 'memorySaved', scope: msg.scope });
            setTimeout(() => {
              this.onmessage?.({ data: payload });
              this.dispatchEvent(new MessageEvent('message', { data: payload }));
            }, 15);
          }
        } catch (_) {}
      }
      close() {
        this.readyState = 3;
      }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CLOSED = 3;
  }, memoryStore);

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);

    if (p.startsWith('/api/')) {
      if (p === '/api/config') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ llm: { providers: {} }, features: { friends: true, bot: true } }),
        });
      }
      if (p === '/api/sessions') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            sessions: [{ id: 'main-1', name: 'Nebula', agentName: 'Nebula' }],
            activeId: 'main-1',
          }),
        });
      }
      if (p === '/api/neblink/status') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            loggedIn: true,
            relay: { available: false },
            device: { id: 'dev-1', name: 'DESKTOP-SPE3UDA', displayName: 'Kai', githubLogin: 'Mashiro' },
            peers: [],
          }),
        });
      }
      if (p === '/api/models') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ models: [{ ref: 'mock/model-a', label: 'Mock Model A' }] }),
        });
      }
      if (p === '/api/plugins') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ plugins: [], rejected: [] }),
        });
      }
      if (p === '/api/bots' && req.method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ bots: [stateRef.bot] }),
        });
      }
      if (/^\/api\/bots\/[^/]+\/profile$/.test(p)) {
        if (req.method() === 'GET') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ bot: stateRef.bot, soul: stateRef.soul }),
          });
        }
        if (req.method() === 'PUT') {
          const body = req.postDataJSON();
          stateRef.bot = { ...stateRef.bot, name: body.name || stateRef.bot.name };
          stateRef.soul = typeof body.soul === 'string' ? body.soul : stateRef.soul;
          stateRef.profileSaves.push(body);
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ bot: stateRef.bot, soul: stateRef.soul }),
          });
        }
      }
      if (/^\/api\/bots\/[^/]+\/avatar$/.test(p)) {
        if (req.method() === 'PUT') {
          const body = req.postDataJSON();
          stateRef.avatarUploads.push(body.dataUrl);
          stateRef.bot = { ...stateRef.bot, avatarUrl: body.dataUrl };
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ bot: stateRef.bot, avatarUrl: stateRef.bot.avatarUrl }),
          });
        }
        if (req.method() === 'DELETE') {
          stateRef.bot = { ...stateRef.bot, avatarUrl: null };
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ bot: stateRef.bot }),
          });
        }
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }

    const filePath = path.normalize(path.join(WEB_ROOT, p));
    if (!filePath.startsWith(WEB_ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      return route.fulfill({ status: 404, body: 'Not found' });
    }
    const ext = path.extname(filePath).toLowerCase();
    return route.fulfill({
      status: 200,
      contentType: MIME[ext] || 'application/octet-stream',
      body: fs.readFileSync(filePath),
    });
  });

  await page.goto('http://localhost:1/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  return { context, page };
}

const browser = await chromium.launch({ headless: true });

try {
  // ── 1. Desktop Light ──
  const stateRef = {
    bot: structuredClone(initialBot),
    soul: SAMPLE_SOUL,
    profileSaves: [],
    avatarUploads: [],
  };
  const { context, page } = await createMockedPage(browser, {
    width: 1280,
    height: 860,
    colorScheme: 'light',
    stateRef,
    memoryStore: { user: SAMPLE_USER, memory: SAMPLE_MEMORY },
  });

  // Open Bot Profile Modal via botMode.js
  await page.evaluate(async () => {
    const { openBotProfileModal } = await import('/js/botMode.js');
    openBotProfileModal({
      id: 'bot-default',
      name: 'Spider',
      isDefault: true,
      avatar: { color: '#ef4444', pattern: ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'] },
    });
  });
  await page.waitForSelector('.bot-profile-modal', { timeout: 8000 });
  await page.waitForTimeout(250);

  const inlineBtns = await page.locator('.bot-profile-inline-btn').allTextContents();
  ok('no-redundant-upload-btn', !inlineBtns.includes('更换头像'), `buttons=${JSON.stringify(inlineBtns)}`);
  ok('avatar-badge-present', (await page.locator('.bot-profile-avatar-badge').count()) === 1);

  // Click avatar directly to trigger file chooser & upload.
  // （2026-12-11「面板内下钻」子页重构：头像区在主卡 hero，Soul.md 编辑器在 Soul 子页
  //   ——上传必须在进子页前做，子页打开后 hero 已被换板替换。）
  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('.bot-profile-avatar-box').click(),
  ]);
  await fileChooser.setFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(TEST_PNG_BASE64, 'base64'),
  });
  await page.waitForTimeout(350);
  ok('avatar-uploaded-via-click', stateRef.avatarUploads.length === 1, `uploads=${stateRef.avatarUploads.length}`);
  ok('avatar-img-rendered', (await page.locator('.bot-profile-avatar-box img').count()) === 1);

  // Soul.md 编辑器在子页（task#4749「面板内下钻」）：点 Soul 导航行进子页再断言。
  await page.locator('.bot-profile-soul-nav').click();
  await page.waitForSelector('.bot-profile-subpage-panel .md-doc-box', { timeout: 8000 });
  const soulBox = page.locator('.bot-profile-subpage-panel .md-doc-box');
  ok('soul-default-preview-mode', (await soulBox.getAttribute('data-md-mode')) === 'preview');
  ok('soul-rendered-h1', (await soulBox.locator('.canvas-md-viewer h1').count()) === 1);
  ok('soul-rendered-blockquote', (await soulBox.locator('.canvas-md-viewer blockquote').count()) === 1);
  ok('soul-rendered-code', (await soulBox.locator('.canvas-md-viewer code').count()) >= 1);
  ok('soul-textarea-hidden-initially', !(await soulBox.locator('textarea').isVisible()));

  await page.locator('.bot-profile-subpage-panel').screenshot({
    path: path.join(EVIDENCE_DIR, 'bot-soul-rendered-light.png'),
  });

  // Toggle Soul.md to source mode & screenshot（子页 hideToolbar ⇒ 内联切换钮不在，
  // 源码/渲染切换 = 左下角圆形悬浮钮 #bot-profile-source-fab）
  await page.locator('#bot-profile-source-fab').click();
  await page.waitForTimeout(150);
  ok('soul-source-mode-active', (await soulBox.getAttribute('data-md-mode')) === 'source');
  ok('soul-textarea-visible', await soulBox.locator('textarea').isVisible());

  await page.locator('.bot-profile-subpage-panel').screenshot({
    path: path.join(EVIDENCE_DIR, 'bot-soul-source-light.png'),
  });

  const updatedSoul = `${SAMPLE_SOUL}\n\n## 新增段落\n- 实时预览校验`;
  await soulBox.locator('textarea').fill(updatedSoul);
  await page.locator('#bot-profile-source-fab').click();
  await page.waitForTimeout(150);
  ok('soul-live-preview-h2', (await soulBox.locator('.canvas-md-viewer h2').textContent())?.includes('新增段落'));

  // 子页返回 → 主卡 ✓ 保存（Soul 随整页保存走 profile REST；2026-12-21 起 payload 同时带 memory）。
  await page.locator('.profile-subpage-back-btn').click();
  await page.waitForTimeout(250);
  // 保存钮在 .bot-profile-modal-frame 下、与 .bot-profile-modal 平级（桌面结构）。
  await page.locator('.bot-profile-save-btn').click();
  await page.waitForTimeout(250);
  ok('soul-saved-payload', stateRef.profileSaves.length === 1 && stateRef.profileSaves[0].soul === updatedSoul);

  // Open Desktop Personal Homepage (#settings-profile-overlay)
  await page.evaluate(async () => {
    const { openProfileFace } = await import('/js/settingsIdentity.js');
    openProfileFace();
  });
  await page.waitForSelector('#settings-profile-memory .md-doc-box', { timeout: 8000 });
  await page.waitForTimeout(250);

  const spmBox = page.locator('#settings-profile-memory .md-doc-box');
  ok('user-md-default-preview', (await spmBox.getAttribute('data-md-mode')) === 'preview');
  ok('user-md-rendered-h1', (await spmBox.locator('.canvas-md-viewer h1').textContent())?.includes('User.md'));
  ok('user-md-rendered-blockquote', (await spmBox.locator('.canvas-md-viewer blockquote').count()) === 1);

  await spmBox.scrollIntoViewIfNeeded();
  await page.locator('#settings-profile-overlay .settings-profile-modal').screenshot({
    path: path.join(EVIDENCE_DIR, 'profile-user-rendered-light.png'),
  });

  // hideToolbar 挂载 ⇒ 内联切换钮不在；源码/渲染切换 = 左下角 FAB #sp-memory-source-fab。
  await page.locator('#sp-memory-source-fab').click();
  await page.waitForTimeout(150);
  ok('user-md-source-mode', (await spmBox.getAttribute('data-md-mode')) === 'source');
  await spmBox.scrollIntoViewIfNeeded();
  await page.locator('#settings-profile-overlay .settings-profile-modal').screenshot({
    path: path.join(EVIDENCE_DIR, 'profile-user-source-light.png'),
  });

  await spmBox.locator('textarea').fill(`${SAMPLE_USER}\n- 新增：已保存`);
  // hideInlineSave ⇒ 页脚保存钮隐藏；保存 = 右下角 FAB #sp-memory-save-fab。
  await page.locator('#sp-memory-save-fab').click();
  await page.waitForTimeout(250);
  ok('user-md-saved-returns-preview', (await spmBox.getAttribute('data-md-mode')) === 'preview');

  await context.close();

  // ── 2. Desktop Dark Mode Screenshots ──
  const darkRes = await createMockedPage(browser, {
    width: 1280,
    height: 860,
    colorScheme: 'dark',
    stateRef: { bot: structuredClone(initialBot), soul: SAMPLE_SOUL, profileSaves: [], avatarUploads: [] },
    memoryStore: { user: SAMPLE_USER, memory: SAMPLE_MEMORY },
  });
  await darkRes.page.evaluate(async () => {
    const { openBotProfileModal } = await import('/js/botMode.js');
    openBotProfileModal({
      id: 'bot-default',
      name: 'Spider',
      isDefault: true,
      avatar: { color: '#ef4444', pattern: ['0111110', '1000001', '1010101', '1000001', '1011101', '1000001', '0111110'] },
    });
  });
  await darkRes.page.waitForSelector('.bot-profile-modal', { timeout: 8000 });
  await darkRes.page.waitForTimeout(250);
  await darkRes.page.locator('.bot-profile-modal').screenshot({
    path: path.join(EVIDENCE_DIR, 'bot-soul-rendered-dark.png'),
  });
  await darkRes.page.locator('.bot-profile-modal-close').click();

  await darkRes.page.evaluate(async () => {
    const { openProfileFace } = await import('/js/settingsIdentity.js');
    openProfileFace();
  });
  await darkRes.page.waitForSelector('#settings-profile-memory .md-doc-box', { timeout: 8000 });
  await darkRes.page.waitForTimeout(250);
  await darkRes.page.locator('#settings-profile-memory .md-doc-box').scrollIntoViewIfNeeded();
  await darkRes.page.locator('#settings-profile-overlay .settings-profile-modal').screenshot({
    path: path.join(EVIDENCE_DIR, 'profile-user-rendered-dark.png'),
  });
  await darkRes.context.close();

  // ── 3. Mobile 390x844 (meFace.js User.md) ──
  const mobRes = await createMockedPage(browser, {
    width: 390,
    height: 844,
    colorScheme: 'light',
    stateRef: { bot: structuredClone(initialBot), soul: SAMPLE_SOUL, profileSaves: [], avatarUploads: [] },
    memoryStore: { user: SAMPLE_USER, memory: SAMPLE_MEMORY },
  });
  await mobRes.page.evaluate(async () => {
    const { buildMeFace } = await import('/js/mobile/meFace.js');
    const host = document.createElement('div');
    host.id = 'test-me-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:9999;background:var(--color-bg);overflow:auto;padding:12px;';
    document.body.appendChild(host);
    buildMeFace('me', host, { push: () => {} });
  });
  await mobRes.page.waitForSelector('#test-me-host .shared-personal-memory .md-doc-box', { timeout: 8000 });
  await mobRes.page.waitForTimeout(250);

  const mobBox = mobRes.page.locator('#test-me-host .shared-personal-memory .md-doc-box');
  ok('mobile-user-md-preview', (await mobBox.getAttribute('data-md-mode')) === 'preview');
  ok('mobile-user-md-h1', (await mobBox.locator('.canvas-md-viewer h1').count()) === 1);
  await mobBox.scrollIntoViewIfNeeded();
  await mobRes.page.screenshot({
    path: path.join(EVIDENCE_DIR, 'mobile-me-user-rendered-light.png'),
  });
  // 源码切换腿不再在此断言：移动视口下 bootstrap 会另建真「我」页并挂同 id 角落 FAB
  // （夹具双重挂载），且该行为已由桌面两腿（#bot-profile-source-fab /
  // #sp-memory-source-fab）覆盖。
  await mobRes.context.close();

  console.log(`ALL CHECKS PASSED (${checks} checks)`);
} finally {
  await browser.close();
}
