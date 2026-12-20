// ask-composer-not-answer.spec.mjs — AskUser「输入框消息永不作答案」的历史还原回归。
//
// 缺陷（2026-12-18 手机截图：提问卡挂起时输入框发消息被当答案、卡锁死无法点选）：
//   Task #4615（2026-12-11 作者令「把 temp 的 askuser 也改回原来的非阻塞」）后，
//   AskUser pending 期间输入框文本按普通用户消息落盘（`midTurn:true`、无 answerOf）
//   并紧邻 askUser 行；persistence.js askUserAnswerText 的启发式回落腿把它误当作答
//   ⇒ 历史还原把卡渲染成已作答（`.option-answer` = 绿色 `-> 文本`、Other 被选中、
//   按钮全锁），而 hub 仍 pending ⇒ 刷新后卡点不动。
//
// 修复：带 requestId 的 askUser 行只认 `answerOf === requestId` 的精确作答行；
//   找不到 ⇒ 未作答（null，`.option-answer-pending`），不回落启发式；旧行（无
//   requestId）启发式保留但跳过 injected / midTurn 普通用户消息。
//
// 本件驱动真实 persistence.js / chat.js（tests/fixtures/askuser-answer-source/
// harness.html），静态服务只起在 127.0.0.1 临时端口（绝非 8080 / 6200 实例）。
// Run: node node_modules/@playwright/test/cli.js test tests/ask-composer-not-answer.spec.mjs

import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/askuser-answer-source/harness.html';
const FIXTURE_PATH = '/tests/fixtures/askuser-answer-source/composer-midturn-fixture.json';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

let server;
let baseUrl;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath.replace(/^\/+/, '');
      const file = path.resolve(REPO_ROOT, rel);
      if (!file.startsWith(path.resolve(REPO_ROOT) + path.sep) && file !== path.resolve(REPO_ROOT)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      const body = fs.readFileSync(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function newPage(browser) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 900, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${baseUrl}${HARNESS_PATH}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  return { context, page, pageErrors };
}

async function restoreComposerFixture(page) {
  return page.evaluate(async (fixturePath) => {
    const msgs = await (await fetch(fixturePath)).json();
    document.getElementById('chat').innerHTML = '';
    window.__persistence.restoreFromBackendHistory(msgs);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const box = document.querySelector('.option-box');
    return {
      boxes: document.querySelectorAll('.option-box').length,
      answered: document.querySelectorAll('.option-answer').length,
      pendingNote: document.querySelectorAll('.option-answer-pending').length,
      pendingNoteText: box && box.querySelector('.option-answer-pending')
        ? box.querySelector('.option-answer-pending').textContent : '',
      rids: [...document.querySelectorAll('.option-box')].map((b) => b.dataset.requestId || ''),
      disabledBtns: box ? [...box.querySelectorAll('.option-btn')].filter((b) => b.disabled).length : -1,
      userText: [...document.querySelectorAll('.row.user .bubble, .bubble.user')]
        .map((b) => b.textContent || '').join(' | '),
    };
  }, FIXTURE_PATH);
}

test.describe('输入框消息不作答 — AskUser 历史还原回归（2026-12-18）', () => {
  test('midTurn 普通用户消息（无 answerOf）不作答案：历史卡保持未作答待定、文本气泡照常', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const r = await restoreComposerFixture(page);
    expect(pageErrors).toEqual([]);
    expect(r.boxes).toBe(1);
    expect(r.answered, '输入框文本不得生成 .option-answer 假作答行').toBe(0);
    expect(r.pendingNote, '无作答记录 ⇒ 显式待定标注').toBe(1);
    expect(r.pendingNoteText.length).toBeGreaterThan(0);
    expect(r.rids).toEqual(['asknb-composer-regression-1']);
    expect(r.disabledBtns).toBeGreaterThan(0);
    expect(r.userText, '输入框消息照常作为普通用户消息渲染，不丢').toContain('就是你刚刚生成的那个形象 挺好的');
    await context.close();
  });

  test('同一 fixture 叠加 pending 重放：卡被活卡替换、可点选作答，不再锁死', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await restoreComposerFixture(page);
    const before = await page.evaluate(async (fixturePath) => {
      const msgs = await (await fetch(fixturePath)).json();
      const ask = msgs.find((m) => m.type === 'askUser');
      const chat = await import('/src/main/resources/web/js/chat.js');
      chat.renderAskUser(ask.items, 'harness-session', ask.agentName, ask.requestId);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const box = document.querySelector('.option-box');
      return {
        boxes: document.querySelectorAll('.option-box').length,
        answered: document.querySelectorAll('.option-answer').length,
        pendingNote: document.querySelectorAll('.option-answer-pending').length,
        rids: [...document.querySelectorAll('.option-box')].map((b) => b.dataset.requestId || ''),
        disabledBtns: box ? [...box.querySelectorAll('.option-btn')].filter((b) => b.disabled).length : -1,
      };
    }, FIXTURE_PATH);
    expect(pageErrors).toEqual([]);
    expect(before.boxes, '一 id 一活卡').toBe(1);
    expect(before.answered).toBe(0);
    expect(before.pendingNote, '待定历史卡被活卡替换').toBe(0);
    expect(before.rids).toEqual(['asknb-composer-regression-1']);
    expect(before.disabledBtns, '活卡选项可点').toBe(0);

    const box = page.locator('.option-box');
    await box.locator('.option-btn', { hasText: '桌面常驻桌宠' }).click();
    await box.locator('.option-confirm').click();
    await page.waitForTimeout(200);
    const frame = await page.evaluate(() => (window.__captured || []).find((m) => m.type === 'askUserAnswer'));
    expect(frame, '点选确认帧出站').toBeTruthy();
    expect(frame.requestId).toBe('asknb-composer-regression-1');
    expect(frame.answers).toEqual(['桌面常驻桌宠']);
    await expect(page.locator('.option-answer')).toHaveText('-> 桌面常驻桌宠');
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('精确腿回归：带 answerOf 的已作答 fixture 照常还原为已作答锁定', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const r = await page.evaluate(async () => {
      const msgs = await (await fetch('/tests/fixtures/askuser-answer-source/answered-fixture.json')).json();
      document.getElementById('chat').innerHTML = '';
      window.__persistence.restoreFromBackendHistory(msgs);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const box = document.querySelector('.option-box');
      return {
        answered: document.querySelectorAll('.option-answer').length,
        pendingNote: document.querySelectorAll('.option-answer-pending').length,
        answerText: box && box.querySelector('.option-answer') ? box.querySelector('.option-answer').textContent : '',
      };
    });
    expect(pageErrors).toEqual([]);
    expect(r.answered).toBe(1);
    expect(r.pendingNote).toBe(0);
    expect(r.answerText).toBe('-> 部分调整, 重启后再启动');
    await context.close();
  });

  test('旧行回落保留：无 requestId 的 ask 行仍按连续 user run 末条还原已作答', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const r = await page.evaluate(async () => {
      const msgs = await (await fetch('/tests/fixtures/history-replay/fixture.json')).json();
      document.getElementById('chat').innerHTML = '';
      window.__persistence.restoreFromBackendHistory(msgs);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const box = document.querySelector('.option-box');
      return {
        answered: document.querySelectorAll('.option-answer').length,
        pendingNote: document.querySelectorAll('.option-answer-pending').length,
        answerText: box && box.querySelector('.option-answer') ? box.querySelector('.option-answer').textContent : '',
      };
    });
    expect(pageErrors).toEqual([]);
    expect(r.answered).toBe(1);
    expect(r.pendingNote).toBe(0);
    expect(r.answerText).toBe('-> 都做。');
    await context.close();
  });
});
