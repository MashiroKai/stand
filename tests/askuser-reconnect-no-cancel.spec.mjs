// askuser-reconnect-no-cancel.spec.mjs — 修复批（2026-12-18）：WS 重连/重放期间的
// 自动推进与定位失败**不得取消待答卡**；取消只认用户显式操作，且取消帧显式携带
// reason（user-cancelled），服务端不再把缺省 reason 归因给用户。
//
// 生产 :6138 事故（2026-12-18 22:58:48）：重连风暴中两张待答卡
// asknb-fd2f1392f29c4aca / asknb-dde379dc33fb4b19 相隔 500ms 被 WS 帧
// askUserCancel by=web 取消（服务端默认 reason=user-cancelled）。根因：前端
// askPending.jumpToAsk 把「DOM 找不到卡」当作死行，调 cancelAsk 发权威取消；
// 且 removePendingAsk 在任一卡收口后自动推进下一张（jumpToAsk）→ 重试 500ms →
// 再取消下一张，形成 500ms 连锁。重连/重放期卡片尚未渲染到 DOM，正是触发窗口。
//
// 本 spec 驱动真实前端模块 askPending.js（经 tests/fixtures/askuser-badge-mirror/
// harness.html + 一次性静态服务器，绝非宿主端口）：
//   R1 反复重连 5 次（重放帧 + 全局快照 + 收口一张卡触发自动推进），待答卡不被取消；
//   R2 双卡连锁形态：收口 A 自动推进到 B，B 不在 DOM ⇒ 不发 askUserCancel、B 保留；
//   R3 显式取消仍生效：cancelAsk 发 askUserCancel 且 reason=user-cancelled、by=web；
//   R4 取消帧构造器显式带 reason，非用户原因（如 connection-lost）原样透传不折叠。

import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 取证接缝（同 ask-disconnect-recovery.spec.mjs 的 ASK_WEB_ROOT 口径）：指向另一份
// 检出根即可对基点树跑「改前红」，不必改动那个检出。
const REPO_ROOT = process.env.ASK_REPO_ROOT
  ? path.resolve(process.env.ASK_REPO_ROOT)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS = '/tests/fixtures/askuser-badge-mirror/harness.html';
const SHOT_DIR = process.env.NB_BADGE_MIRROR_SHOT_DIR ||
  path.join(REPO_ROOT, '.nebflow', 'evidence', '20261218_ask-reconnect-cancel');

let port;
const servers = [];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function startStaticServer(p, dir) {
  return spawn('python3', ['-m', 'http.server', String(p), '--bind', '127.0.0.1', '--directory', dir], {
    stdio: 'ignore',
  });
}

async function waitUntilUp(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`static server never came up at ${url}`);
}

test.beforeAll(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  port = await freePort();
  expect(port).not.toBe(8080); // host discipline: never touch the host port
  servers.push(startStaticServer(port, REPO_ROOT));
  await waitUntilUp(`http://127.0.0.1:${port}${HARNESS}`);
});

test.afterAll(async () => {
  for (const s of servers) s.kill('SIGTERM');
  servers.length = 0;
});

async function newPage(browser) {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 900, height: 700 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`http://127.0.0.1:${port}${HARNESS}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  return { context, page, pageErrors };
}

const ask = (rid, extra = {}) => ({
  requestId: rid,
  sessionId: 'harness-session',
  agentName: 'Nebula',
  items: [{ question: `问题 ${rid}?`, options: [{ label: '甲' }, { label: '乙' }] }],
  ...extra,
});

test.describe('重连不得取消待答卡（修复批 2026-12-18）', () => {
  test('R1 反复重连 5 次（重放帧+快照+收口触发自动推进）待答卡一次都不被取消', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const ridA = 'asknb-rec-A';
    const ridB = 'asknb-rec-B';
    await page.evaluate((m) => { window.__note(m); }, ask(ridA));
    await page.evaluate((m) => { window.__note(m); }, ask(ridB));
    expect(await page.evaluate(() => window.__count())).toBe(2);

    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => { window.__captured.length = 0; window.__toasts.length = 0; });
      // 模拟重连：重放帧（replayed）+ 全局权威快照（两卡仍在）——DOM 里没有卡。
      await page.evaluate((m) => window.__note(m), ask(ridA, { replayed: true }));
      await page.evaluate((m) => window.__note(m), ask(ridB, { replayed: true }));
      await page.evaluate((ms) => window.__snapshot(ms, Date.now()), [ask(ridA), ask(ridB)]);
      // 重连窗口里点待答条定位（与 removePendingAsk 自动推进走同一个 jumpToAsk
      // 单点）：旧实现在 500ms 重试后定位失败即发 askUserCancel，连锁取消。
      await page.evaluate((r) => window.__jump(r), ridA);
      // 等的比 500ms 重试窗口长，确认没有延迟取消帧发出。
      await new Promise(r => setTimeout(r, 750));
      const frames = await page.evaluate(() => window.__captured);
      expect(frames.find(f => f && f.type === 'askUserCancel')).toBeFalsy();
      expect(await page.evaluate(() => window.__count())).toBe(2);
      expect(await page.evaluate(() => window.__barRows())).toBe(2);
    }

    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('R2 双卡连锁形态：收口 A 自动推进到 B（B 不在 DOM）⇒ B 保留不取消', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const ridA = 'asknb-chain-A';
    const ridB = 'asknb-chain-B';
    await page.evaluate((m) => { window.__note(m); }, ask(ridA));
    await page.evaluate((m) => { window.__note(m); }, ask(ridB));
    await page.evaluate(() => { window.__captured.length = 0; window.__toasts.length = 0; });

    // A 被收口（askUserClosed / 作答）→ removePendingAsk(A) 自动 jumpToAsk(B)
    // （夹具无 activeView，自动推进在真实页面里调用的就是同一个 jumpToAsk 单点，
    // 这里直接调用它以覆盖连锁取消的第二步）。
    await page.evaluate((r) => window.__remove(r), ridA);
    await page.evaluate((r) => window.__jump(r), ridB);
    await new Promise(r => setTimeout(r, 1400)); // 越过切会话 600ms + 重试 500ms 窗口

    const frames = await page.evaluate(() => window.__captured);
    expect(frames.find(f => f && f.type === 'askUserCancel')).toBeFalsy();
    expect(await page.evaluate(() => window.__count())).toBe(1);
    expect(await page.evaluate(() => window.__entry('asknb-chain-B'))).toBeTruthy();
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('R3 显式用户取消仍生效：发 askUserCancel 且显式 reason=user-cancelled / by=web', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const rid = 'asknb-explicit-cancel';
    await page.evaluate((m) => { window.__note(m); }, ask(rid));
    await page.evaluate(() => { window.__captured.length = 0; window.__closerCalls.length = 0; });

    const res = await page.evaluate(async (r) => {
      const mod = await import('/src/main/resources/web/js/askPending.js');
      return mod.cancelAsk({ requestId: r, sessionId: 'harness-session' });
    }, rid);
    expect(res).toMatchObject({ ok: true });

    const frames = await page.evaluate(() => window.__captured);
    const cancel = frames.find(f => f && f.type === 'askUserCancel');
    expect(cancel).toBeTruthy();
    expect(cancel).toMatchObject({
      type: 'askUserCancel',
      requestId: rid,
      by: 'web',
      reason: 'user-cancelled',
    });
    expect(await page.evaluate(() => window.__count())).toBe(0);
    expect(await page.evaluate(() => window.__barRows())).toBe(0);
    const closerCalls = await page.evaluate(() => window.__closerCalls);
    expect(closerCalls.length).toBe(1);
    expect(closerCalls[0].requestId).toBe(rid);
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('R4 取消帧构造器显式带 reason；非用户原因原样透传不折叠成 user-cancelled', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const frames = await page.evaluate(async () => {
      const mod = await import('/src/main/resources/web/js/askPending.js');
      return [
        mod.cancelAskFrame({ requestId: 'asknb-f1', by: 'web' }),
        mod.cancelAskFrame({ requestId: 'asknb-f2', by: 'web', reason: 'user-cancelled' }),
        mod.cancelAskFrame({ requestId: 'asknb-f3', by: 'web', reason: 'connection-lost' }),
      ];
    });
    expect(frames[0]).toMatchObject({ type: 'askUserCancel', requestId: 'asknb-f1', by: 'web', reason: 'user-cancelled' });
    expect(frames[1]).toMatchObject({ reason: 'user-cancelled' });
    expect(frames[2]).toMatchObject({ reason: 'connection-lost' });
    expect(pageErrors).toEqual([]);
    await context.close();
  });
});
