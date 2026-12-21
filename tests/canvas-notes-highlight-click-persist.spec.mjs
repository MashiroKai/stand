// canvas-notes-highlight-click-persist.spec.mjs — 回归：点击既有高亮，笔记工具条
// 必须稳定存活（2026-12-22 作者报「点击高亮一闪一闪、无法操作」）。
//
// 根因回归钉扎：canvasSelectionAsk 的选区同步循环（mouseup→scheduleSync(0)）会在
// canvasNotes click→showToolbar 之后紧跟 readDomSelection()=null → hide —— 工具条
// 显示不足一帧即被藏。修复=笔记模式 notePinned 钉住，自动藏匿只管选区模式。
//
// 覆盖：真实鼠标事件（mouse.click，非 dispatchEvent 合成）点 mark.nf-cn-hl →
// 工具条出现且 450ms（若干同步周期）后仍在 → 「移除」钮可点、高亮消失。
//
// 运行：npx playwright test tests/canvas-notes-highlight-click-persist.spec.mjs

import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { installTicketMock } from './nf-ticket-mock.mjs';

const WEB_ROOT = path.resolve(import.meta.dirname, '../src/main/resources/web');
const EVIDENCE_DIR = process.env.CN_FLICKER_EVIDENCE
  || 'D:\\stand\\stand\\.stand\\tmp\\doc-highlight-click-flicker-20261222\\evidence';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startWebServer() {
  const server = http.createServer((req, res) => {
    const rel = (req.url || '/').split('?')[0] === '/' ? 'index.html' : (req.url || '/').replace(/^\/+/, '').split('?')[0];
    const filePath = path.resolve(WEB_ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!filePath.startsWith(WEB_ROOT)) { res.writeHead(403); res.end(); return; }
    fs.readFile(filePath, (err, buf) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function setupRealConsole(page, { initialNotesByDoc = {} } = {}) {
  const notesStore = new Map(Object.entries(initialNotesByDoc));
  const deletes = [];

  await page.addInitScript(() => {
    localStorage.setItem('nebflow_token', 'test-token');
    localStorage.setItem('neblink_token', 'test-token');
    localStorage.setItem('nebflow_locale', 'zh-CN');
    localStorage.setItem('neblink_locale', 'zh-CN');
    localStorage.setItem('nebflow_theme', 'light');
    localStorage.setItem('neblink_theme', 'light');
  });

  await installTicketMock(page);

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (p === '/api/canvas/notes') {
      const docPath = req.method() === 'DELETE' ? url.searchParams.get('path') || '' : '';
      if (req.method() === 'GET') {
        const q = url.searchParams.get('path') || '';
        return route.fulfill({ json: { path: q, notes: notesStore.get(q) || [] } });
      }
      if (req.method() === 'DELETE') {
        const id = url.searchParams.get('id') || '';
        deletes.push(id);
        notesStore.set(docPath, (notesStore.get(docPath) || []).filter((x) => x.id !== id));
        return route.fulfill({ json: { ok: true, notes: notesStore.get(docPath) || [] } });
      }
      return route.fulfill({ json: { ok: true } });
    }
    if (p === '/api/projects') {
      return route.fulfill({ json: { projects: [{ name: 'stand', workspace: 'D:\\stand\\stand', local: true }] } });
    }
    if (p === '/api/wiki/graph') {
      return route.fulfill({ json: { projects: [{ name: 'stand', vault: 'D:/stand-data/projects/stand/.stand/docs' }], nodes: [], edges: [] } });
    }
    return route.fulfill({ json: {} });
  });

  await page.route('**/agents/**', (route) => route.fulfill({ json: {} }));

  await page.routeWebSocket(/\/ws/, (ws) => {
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'getHistory') {
        ws.send(JSON.stringify({ type: 'historyPage', sessionId: msg.sessionId, messages: [], hasMore: false, offset: 0 }));
      }
    });
    ws.send(JSON.stringify({ type: 'configData', configured: true, onboarding: 'done', models: [], defaults: {} }));
    ws.send(JSON.stringify({
      type: 'sessionList',
      sessions: [{ id: 'sess-main', agentName: 'Stand', title: '高亮点击回归', updatedAt: Date.now() }],
      activeId: 'sess-main',
      folders: [],
    }));
  });

  return { notesStore, deletes };
}

test.describe('Canvas notes: click existing highlight keeps toolbar (flicker regression)', () => {
  let server;
  let baseUrl;

  test.beforeAll(async () => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    const started = await startWebServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  test.afterAll(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  });

  test('click highlight -> toolbar persists -> remove entry operable', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    const docPath = 'D:\\stand\\stand\\notes-flicker-regression.md';
    const seed = [{
      id: 'cn-seed-1',
      color: 'yellow',
      quote: { exact: 'Context Budget' },
      note: '',
      createdAt: 1,
      updatedAt: 1,
    }];
    await setupRealConsole(page, { initialNotesByDoc: { [docPath]: seed } });

    await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#activity-bar', { timeout: 15000 });

    await page.evaluate((p) => {
      window.dispatchEvent(new CustomEvent('workspace-open-item', {
        detail: {
          id: `file:${p}`,
          itemType: 'markdown',
          title: 'notes-flicker-regression.md',
          absPath: p,
          project: 'stand',
          content: [
            '# 点击高亮回归',
            '',
            '在多智能体调度中，Context Budget 决定了单轮上下文窗口的分配上限。',
            '',
            '侧车 JSON 独立持久化可以保证零侵入原文档。',
          ].join('\n'),
        },
      }));
    }, docPath);

    // 预置笔记回渲成 mark
    const mark = page.locator('.canvas-tab-pane.active mark.nf-cn-hl[data-cn-id="cn-seed-1"]');
    await expect(mark).toHaveText('Context Budget');

    // 真实鼠标事件点击高亮（mousedown→mouseup→click 全序，非合成 dispatchEvent）
    const box = await mark.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

    const toolbar = page.locator('.cn-sel-toolbar');
    const removeBtn = toolbar.locator('[data-act="remove"]');
    await expect(toolbar).toBeVisible();
    await expect(removeBtn).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'after-click-t0.png') });

    // 闪烁断言核心：等过若干同步周期（mouseup→sync(0)、selectionchange→sync(45)）
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'after-click-t450.png') });
    expect(await toolbar.isVisible(), '工具条在 450ms 后必须仍在（不闪没）').toBe(true);
    expect(await removeBtn.isVisible(), '「移除」入口必须仍可点').toBe(true);

    // 可操作性：点「移除」→ 高亮消失
    await removeBtn.click();
    await expect(mark).toHaveCount(0);

    await context.close();
  });
});
