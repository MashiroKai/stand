// mail-perception.spec.mjs — 感知域三脸钉（mail-perception-impl 批）。
//
// 钉面（r3 已批 + 两加强 的验收核心链路；占位退役批 2026-10-26 改钉①）：
//   ① 面板零统计钉 —— 条目化面板无统计行（r3 裁决：条目 = id/icon/name/state/
//      summary/detail；无 run/计数类统计投影）；占位条目退役（作者令 2026-10-26
//      「去掉文件/日历即将推出占位」）：面板恰好零 reserved 条目，只承载真实
//      能力（邮件）；两问配置卡必填恰好两个（地址 + 授权码），高级折叠默认收起。
//   ② 单码片钉 —— OTP 等待期零 UI；码到出片（帧不含码值）；点击一次性消费
//      （GET otp/consume 恰一次）填值入密码框且不自动提交；过期帧静默撤片。
//   ③ 快照卡钉 —— to/cc/主题/正文只读渲染 + 默认选项区接管；「照此发送」409
//      ⇒ stale 提示行；成功 ⇒ 回执行 + answerAsk 出站帧与 chat.js 卡面同形
//      （askUserAnswer + answers + requestId）。
//   ④ Canvas 编辑器钉 —— 真开标签（canvas.openTab 自建 DOM）：收件人 chips、
//      主题行、排版工具栏（bold/italic/两列表/引用/链接）、富文本正文、
//      发送回执行。
//
// 驱动：tests/fixtures/mail-perception/harness.html 引 REAL perception.js +
// 真 canvas.js，fetch 全量 mock、WS 帧经 routePerceptionFrame 单点投递、出站
// 帧落捕获桩。静态服务只起在 127.0.0.1 临时端口（🔴 绝非 8080 宿主），afterAll
// 全清。
//
// Run: node node_modules/@playwright/test/cli.js test tests/mail-perception.spec.mjs

import { test, expect } from '@playwright/test';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_PATH = '/tests/fixtures/mail-perception/harness.html';
const SHOT_DIR = process.env.MAIL_PERCEPTION_SHOTS
  || path.join(REPO_ROOT, '.nebflow', 'evidence', '20261025_mail-perception-impl');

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
  // node 静态服务（Missing token 报障批 2026-10-26）：修前 spawn `python3 -m
  // http.server`——KAI Windows 无 python（test6 分诊已立案的 Windows 失败类，
  // MemoryRecallDaemon 同款 ENOENT）。语义逐字同形：127.0.0.1 临时端口 GET
  // 静态件；ES module 必须正确 MIME（octet-stream 会被浏览器拒 import）。
  const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript',
    '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json',
  };
  const root = normalize(dir);
  const srv = http.createServer(async (req, res) => {
    try {
      let rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const abs = normalize(join(root, rel));
      if (!abs.startsWith(root)) { res.writeHead(403); res.end(); return; }
      const buf = await readFile(abs);
      res.writeHead(200, { 'Content-Type': MIME[extname(abs).toLowerCase()] || 'application/octet-stream' });
      res.end(buf);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  srv.listen(p, '127.0.0.1');
  return { kill: () => srv.close() };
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
  servers.push(startStaticServer(port, REPO_ROOT));
  await waitUntilUp(`http://127.0.0.1:${port}${HARNESS_PATH}`);
});

test.afterAll(async () => {
  for (const s of servers) s.kill('SIGTERM');
  servers.length = 0;
});

async function newPage(browser) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 900, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`http://127.0.0.1:${port}${HARNESS_PATH}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  return { context, page, pageErrors };
}

const DRAFT = {
  doc: {
    draftId: 'draft-e2e-1',
    to: ['a@b.com', 'c@d.com'],
    cc: ['e@f.com'],
    bcc: [],
    subject: '十月对账',
    bodyHtml: '<p>正文一行</p>',
    attachments: [],
    replyToMessageId: null,
    quoteHtml: null,
  },
  stale: false,
};

// 附件缺失钉（r3 裁决 4 / r2 §7.3）：一枚在位（带大小）+ 一枚路径不存在。
const DRAFT_ATT = {
  doc: {
    ...DRAFT.doc,
    attachments: ['C:/docs/att.txt', '/nonexistent/x.pdf'],
  },
  stale: false,
  attachmentStats: [
    { path: 'C:/docs/att.txt', name: 'att.txt', exists: true, sizeBytes: 1234 },
    { path: '/nonexistent/x.pdf', name: 'x.pdf', exists: false, sizeBytes: 0 },
  ],
};

// ============================================================
// ① 感知面板：条目化 + 占位退役（零 reserved）+ 零统计 + 两问配置卡
// ============================================================
test.describe('面板脸', () => {
  test('P1 条目化渲染 + 占位退役（零 reserved 条目）+ 面板内无统计行', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate(() => {
      window.__routes.push({
        method: 'GET', match: (p) => p === '/api/perception/entries',
        data: { entries: [{ id: 'mail-1', icon: 'mail', name: '邮件', state: 'Idle', summary: 'demo@qq.com', notice: '', actions: [] }], serverTime: 1 },
      });
    });
    await page.evaluate(() => window.__openPanel());
    const panel = page.locator('#perception-panel');
    await expect(panel).toBeVisible();
    // 真实条目一枚；占位条目退役（作者令 2026-10-26）——零 reserved、无「即将推出」
    await expect(panel.locator('.pp-entry')).toHaveCount(1);
    await expect(panel.locator('.pp-entry.reserved')).toHaveCount(0);
    await expect(panel.getByText('即将推出')).toHaveCount(0);
    // 零统计：面板内不存在任何统计/计数类行（r3 裁决——面板只条目化）
    const statish = await panel.locator('[class*="stat"], [data-stat]').count();
    expect(statish, '面板内不得出现统计行').toBe(0);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-1-panel.png') });
    await context.close();
  });

  test('P1b 面板锚定：入口按钮退役后走固定位（真 DOM），有入口钮时右缘对齐 + 贴钮上方', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate(() => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/entries', data: { entries: [], serverTime: 1 } });
    });
    // ① 真 DOM 现状（Phase 2「顶部邮件入口已移除」）：wirePanelButton() 把
    //    #perception-btn 删掉（perception.js:220-224），锚定腿因此走「按钮缺席 ⇒
    //    固定位 top56/right16」的回退支。旧版用例假设该按钮还在，直接取它测宽高
    //    ⇒ null.style 崩（既有红，2026-12-15 对齐真 DOM 修）。
    const retired = await page.evaluate(() => document.getElementById('perception-btn') === null);
    expect(retired, '入口按钮已由 wirePanelButton() 移除（Phase 2 裁定）').toBe(true);
    await page.evaluate(() => window.__openPanel());
    const fallback = await page.evaluate(() => {
      const p = document.getElementById('perception-panel').getBoundingClientRect();
      return { top: Math.round(p.top), right: Math.round(innerWidth - p.right), vw: innerWidth, vh: innerHeight, pw: p.width, ph: p.height };
    });
    expect(fallback.top, '按钮缺席 ⇒ 固定位 top=56').toBe(56);
    expect(fallback.right, '按钮缺席 ⇒ 固定位 right=16').toBe(16);
    expect(fallback.pw, '面板不越视口右缘').toBeLessThanOrEqual(fallback.vw);
    expect(fallback.ph, '面板不越视口下缘').toBeLessThanOrEqual(fallback.vh);

    // ② 锚定数学仍被钉住（有权入口钮时）：把一枚 32×32 入口钮钉到右下角，
    //    重开面板 ⇒ 右缘对齐钮右缘 + 下方放不下则整体翻到钮上方（作者令 2026-10-26）。
    await page.evaluate(() => {
      let b = document.getElementById('perception-btn');
      if (!b) { b = document.createElement('button'); b.id = 'perception-btn'; document.body.appendChild(b); }
      b.style.cssText = 'position:fixed;right:60px;bottom:40px;width:32px;height:32px;';
      // 面板开着时 resize 会重跑 positionPanel（产品自身的重定位腿）——不必重开面板
      window.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(150);
    const anchored = await page.evaluate(() => {
      const btn = document.getElementById('perception-btn').getBoundingClientRect();
      const p = document.getElementById('perception-panel').getBoundingClientRect();
      return { btnRight: btn.right, btnBottom: btn.bottom, pRight: p.right, pTop: p.top };
    });
    expect(Math.abs(anchored.pRight - anchored.btnRight), '面板右缘对齐入口按钮右缘').toBeLessThanOrEqual(2);
    expect(anchored.pTop, '下方放不下 → 整体翻按钮上方（顶缘高于按钮下缘）').toBeLessThan(anchored.btnBottom);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-1b-anchored.png') });
    await context.close();
  });

  test('P2 未配置态占位 + 两问配置卡：必填恰好两个、高级折叠默认收起', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate(() => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/entries', data: { entries: [], serverTime: 1 } });
    });
    await page.evaluate(() => window.__openPanel());
    const panel = page.locator('#perception-panel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.pp-entry')).toHaveCount(1);
    await expect(panel.locator('.pp-entry .pp-e-sum').first()).toHaveText('尚未连接邮箱');
    // 两问配置卡：必填恰好 地址 + 授权码；高级 <details> 默认收起
    await page.evaluate(() => window.__openConfig());
    const cfg = page.locator('#pp-cfg-overlay');
    await expect(cfg).toBeVisible();
    await expect(cfg.locator('#pp-cfg-addr')).toBeVisible();
    await expect(cfg.locator('#pp-cfg-code')).toBeVisible();
    const advOpen = await cfg.locator('details.pp-adv').first().evaluate((d) => d.open);
    expect(advOpen, '高级折叠默认收起').toBe(false);
    // 两问语义：折叠区外的主面上可见输入框恰好 2 个
    const adv = cfg.locator('details.pp-adv').first();
    const visibleInputs = await cfg.locator('input').evaluateAll((els, advEl) =>
      els.filter((el) => !advEl.contains(el)).length, await adv.elementHandle());
    expect(visibleInputs, '主面输入恰好 地址+授权码 两个').toBe(2);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-2-config.png') });
    await context.close();
  });
});

// ============================================================
// ② OTP 单码片：等待期零 UI → 码到出片 → 点击即填 → 过期零残留
// ============================================================
test.describe('单码片脸', () => {
  test('O1 码到出片；点击一次性消费并填入密码框；不自动提交', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate(() => {
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/otp/window/open', data: { ok: true } });
      window.__routes.push({
        method: 'GET', match: (p) => p.startsWith('/api/perception/otp/consume'),
        data: () => { window.__consumeHits = (window.__consumeHits || 0) + 1; return { code: '552310' }; },
      });
    });
    const before = await page.evaluate(() => {
      const bubble = window.__mkBubble(true);
      window.__enhance(bubble, [{ id: 'q1', question: '请输入邮件里的验证码', secret: true }], 'ask-otp-1', 'sess-1');
      return bubble.querySelectorAll('.otp-chip').length;
    });
    expect(before, '等待期零 UI（开窗不出片）').toBe(0);
    // 码到：帧投递（帧内无码值——契约）
    const afterFrame = await page.evaluate(() => {
      const bubble = document.querySelector('#chat .msg-row');
      window.__frame({ type: 'perception.otp.code', windowId: 'w1', requestId: 'ask-otp-1', from: 'no-reply@service.com', fromDomain: 'service.com', receivedAt: 1 });
      const chip = bubble.querySelector('.otp-chip');
      return { present: !!chip, codeLeak: chip ? /\d{4,}/.test(chip.querySelector('.code')?.textContent || '') : false };
    });
    expect(afterFrame.present, '码到出片').toBe(true);
    expect(afterFrame.codeLeak, '卡面不落码值').toBe(false);
    // 点击：一次性消费 + 填值 + 片撤出
    const click = await page.evaluate(() => new Promise((resolve) => {
      document.querySelector('#chat .otp-chip').click();
      setTimeout(() => {
        const bubble = document.querySelector('#chat .msg-row');
        resolve({
          chipGone: !bubble.querySelector('.otp-chip'),
          inputValue: bubble.querySelector('input[type="password"]').value,
          consumeHits: window.__consumeHits || 0,
        });
      }, 600);
    }));
    expect(click.chipGone, '消费后码片撤出').toBe(true);
    expect(click.inputValue, '码值填入密码框').toBe('552310');
    expect(click.consumeHits, 'consume 恰好一次').toBe(1);
    // 不自动提交：无出站 askUserAnswer 帧（用户仍点确认——手输路径语义不变）
    const sent = await page.evaluate(() => window.__sent);
    expect(sent.filter((f) => f.type === 'askUserAnswer'), '点击只填值不自动提交').toEqual([]);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-3-otp-chip.png') });
    await context.close();
  });

  test('O2 过期帧静默撤片（零残留、零弹层）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const state = await page.evaluate(() => {
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/otp/window/open', data: { ok: true } });
      const bubble = window.__mkBubble(true);
      window.__enhance(bubble, [{ id: 'q1', question: '输入 verification code', secret: true }], 'ask-otp-2', 'sess-1');
      window.__frame({ type: 'perception.otp.code', windowId: 'w2', requestId: 'ask-otp-2', from: 'x@y.com', fromDomain: 'y.com', receivedAt: 1 });
      const mid = document.querySelectorAll('#chat .otp-chip').length;
      window.__frame({ type: 'perception.otp.expired', requestId: 'ask-otp-2' });
      return {
        mid,
        after: document.querySelectorAll('#chat .otp-chip').length,
        alerts: document.querySelectorAll('[role="alertdialog"]').length,
      };
    });
    expect(state.mid, '过期前有片').toBe(1);
    expect(state.after, '过期零残留').toBe(0);
    expect(state.alerts, '过期零弹层').toBe(0);
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('O3 开窗响应带命中元数据（hasHit）⇒ 卡面立即补渲染码片（console 重开/刷新后不再丢码）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate(() => {
      // 引擎同步开窗腿（ask 发射点 T0）先于前端渲染：渲染腿开窗复用同窗，
      // 响应已带槽内命中 ⇒ 无需等新码事件，立即出片。
      window.__routes.push({
        method: 'POST', match: (p) => p === '/api/perception/otp/window/open',
        data: { ok: true, windowId: 'w-hit', hasHit: true, from: 'no-reply@svc.com', fromDomain: 'svc.com', receivedAt: 1700000000000 },
      });
    });
    await page.evaluate(() => {
      const bubble = window.__mkBubble(true);
      window.__enhance(bubble, [{ id: 'q1', question: '请输入邮件里的验证码', secret: true }], 'ask-otp-3', 'sess-1');
    });
    await page.waitForTimeout(400); // 开窗 api().then 异步补片
    const face = await page.evaluate(() => {
      const chip = document.querySelector('#chat .otp-chip');
      return {
        present: !!chip,
        codeLeak: chip ? /\d{4,}/.test(chip.querySelector('.code')?.textContent || '') : false,
        from: chip?.querySelector('.from')?.textContent || '',
      };
    });
    expect(face.present, 'hasHit 响应直接补片（零 WS 帧）').toBe(true);
    expect(face.codeLeak, '补片不落码值').toBe(false);
    expect(face.from, '来源元数据渲染').toContain('svc.com');
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-3b-otp-hashit.png') });
    await context.close();
  });
});

// ============================================================
// ③ 快照卡：只读渲染 + 409 stale + 出站帧同形
// ============================================================
test.describe('快照卡脸', () => {
  test('S1 只读渲染 + 默认选项区接管 + 「照此发送」成功回执与同形出站帧', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate((draft) => {
      window.__routes.push({
        method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft,
      });
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/send', data: { draftId: 'draft-e2e-1', messageId: '<m1@x>', sentAt: 1700000000000 } });
    }, DRAFT);
    await page.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-d1', 'sess-9');
    });
    await page.waitForTimeout(300); // loadDraft 异步填充
    const face = await page.evaluate(() => {
      const pd = document.querySelector('#chat .pdraft');
      const bubble = pd ? pd.closest('.msg-row') : null;
      return {
        present: !!pd,
        rows: pd ? [...pd.querySelectorAll('.pdraft-mlabel')].map((x) => x.textContent) : [],
        subject: pd?.querySelector('[data-f="subject"]')?.textContent || '',
        to: pd?.querySelector('[data-f="to"]')?.textContent || '',
        ccRowHidden: pd?.querySelector('[data-cc-row]')?.hidden ?? null,
        bccRowHidden: pd?.querySelector('[data-bcc-row]')?.hidden ?? null,
        fallbackHidden: (() => { const b = bubble?.querySelector('.option-box'); return b ? getComputedStyle(b).display === 'none' : null; })(),
        // 卡面三钮的真容器是 .pdraft-actions（.pp-btn 是面板/画布工具条的字形类，不在这里）
        btns: pd ? [...pd.querySelectorAll('.pdraft-actions button')].map((b) => b.dataset.act) : [],
      };
    });
    expect(face.present, '快照面已挂载').toBe(true);
    // 主题走 .pdraft-subject（不是 .pdraft-mlabel 行）；#4873 起密送行与抄送行同为 mlabel（隐藏时也在集合里）
    expect(face.rows).toEqual(['收件人', '抄送', '密送']);
    expect(face.subject).toBe('十月对账');
    expect(face.to).toBe('a@b.com、c@d.com');
    expect(face.ccRowHidden, 'cc 有值不隐藏').toBe(false);
    expect(face.bccRowHidden, '无密送 ⇒ 密送行不出现（#4873）').toBe(true);
    expect(face.fallbackHidden, '默认选项区被接管隐藏').toBe(true);
    expect(face.btns).toEqual(['abandon', 'canvas', 'send']);
    // 「照此发送」：POST send 成功 → 回执行 + answerAsk 同形帧
    await page.evaluate(() => document.querySelector('#chat .pdraft [data-act="send"]').click());
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => ({
      receipt: document.querySelector('#chat .pdraft .pdraft-receipt')?.textContent || '',
      sent: window.__sent,
    }));
    expect(after.receipt, '发送回执行出现').toContain('已发送');
    const answer = after.sent.find((f) => f.type === 'askUserAnswer');
    expect(answer, '出站 askUserAnswer 帧').toBeTruthy();
    expect(answer.sessionId).toBe('sess-9');
    expect(answer.requestId).toBe('ask-d1');
    expect(answer.answers).toEqual(['已照此发送']);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-4-snapshot-sent.png') });
    await context.close();
  });

  test('S2 「照此发送」409 ⇒ stale 提示行（一致性守则可见面）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate((draft) => {
      window.__routes.push({
        method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft,
      });
      window.__routes.push({
        method: 'POST', match: (p) => p === '/api/perception/mail/send', status: 409,
        data: { error: 'snapshot stale' },
      });
    }, DRAFT);
    await page.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-d2', 'sess-9');
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#chat .pdraft [data-act="send"]').click());
    await page.waitForTimeout(500);
    const stale = await page.evaluate(() => {
      const el = document.querySelector('#chat .pdraft .pdraft-stale');
      return { shown: !!el && el.classList.contains('show'), text: el?.textContent || '' };
    });
    expect(stale.shown, '409 后 stale 提示行显示').toBe(true);
    expect(stale.text, '提示文案指回看板确认').toContain('看板');
    // 出站帧：409 不作答（用户需先回看板）
    const sent = await page.evaluate(() => window.__sent);
    expect(sent.filter((f) => f.type === 'askUserAnswer'), '409 不出站作答帧').toEqual([]);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-5-snapshot-stale.png') });
    await context.close();
  });

  test('S3 发送失败回执：按钮保持可用（重试/画布/放弃不disable——r2 §7.5）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate((draft) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft });
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/send', status: 502, data: { error: 'SMTP 中继不可达' } });
    }, DRAFT);
    await page.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-d4', 'sess-9');
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#chat .pdraft [data-act="send"]').click());
    await page.waitForTimeout(500);
    const face = await page.evaluate(() => {
      const pd = document.querySelector('#chat .pdraft');
      const receipt = pd.querySelector('.pdraft-receipt');
      // 同一容器真相：卡面三钮 = .pdraft-actions button（旧 .pp-actions 选择器恒空⇒断言空转）
      const btns = [...pd.querySelectorAll('.pdraft-actions button')].map((b) => ({ act: b.dataset.act, disabled: b.disabled }));
      return { bad: receipt?.classList.contains('bad'), text: receipt?.textContent || '', btns };
    });
    expect(face.bad, '失败回执 bad 色调').toBe(true);
    expect(face.text, '失败原因透传').toContain('SMTP 中继不可达');
    expect(face.btns.every((b) => !b.disabled), '失败卡三按钮全部保持可用（重试=再点发送）').toBe(true);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-5b-snapshot-fail.png') });
    await context.close();
  });

  test('S4 stale 双腿停用「照此发送」：载入即停用 + 画布 updated 帧后拉取停用', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    // 腿①：快照载入时服务端已判 stale ⇒ 停用 + 提示行（设计首层，非 409 兜底）
    await page.evaluate((draft) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: { ...draft, stale: true } });
    }, DRAFT);
    await page.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-d5', 'sess-9');
    });
    await page.waitForTimeout(300);
    let face = await page.evaluate(() => {
      const pd = document.querySelector('#chat .pdraft');
      return {
        staleShown: pd.querySelector('.pdraft-stale')?.classList.contains('show'),
        sendDisabled: pd.querySelector('[data-act="send"]').disabled,
      };
    });
    expect(face.staleShown, '载入 stale ⇒ 提示行显示').toBe(true);
    expect(face.sendDisabled, '载入 stale ⇒ 照此发送停用').toBe(true);
    await context.close();

    // 腿②：载入时未 stale，画布编辑落地帧（draft.updated）后拉取 ⇒ 停用
    const { context: c2, page: p2, pageErrors: pe2 } = await newPage(browser);
    let staleNow = false;
    await p2.evaluate((draft) => {
      window.__routes.push({
        method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1',
        data: () => ({ ...draft, stale: window.__staleNow === true }),
      });
    }, DRAFT);
    await p2.evaluate(() => { window.__staleNow = false; });
    await p2.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-d6', 'sess-9');
    });
    await p2.waitForTimeout(300);
    await p2.evaluate(() => {
      window.__staleNow = true; // 画布保存落地
      window.__frame({ type: 'perception.draft.updated', draftId: 'draft-e2e-1' });
    });
    await p2.waitForTimeout(400);
    face = await p2.evaluate(() => {
      const pd = document.querySelector('#chat .pdraft');
      return {
        staleShown: pd.querySelector('.pdraft-stale')?.classList.contains('show'),
        sendDisabled: pd.querySelector('[data-act="send"]').disabled,
      };
    });
    expect(face.staleShown, 'updated 帧后拉取 stale ⇒ 提示行显示').toBe(true);
    expect(face.sendDisabled, 'updated 帧后拉取 stale ⇒ 照此发送停用').toBe(true);
    expect(pe2).toEqual([]);
    await c2.close();
  });
});

// ============================================================
// ⑤ 鉴权拒绝脸（Missing token 报障批 2026-10-26）
//
// 报障：relay ingress 门 403 {"error":"Missing token"}（require_user 在隧
// 道之前拒绝——引擎零痕）原样印进连接卡红字死底。钉面：
//   A1 connect 403 ⇒ 卡内文案 = 会话引导（不透传裸错误体）+ sessionGate
//      鉴权伞被拉（静默重座腿收到 'perception'，重座接管 ⇒ 无横幅无 reload）；
//   A2 connect 400（服务商测连失败）⇒ 服务端 error 原文照旧透传 + 伞不拉
//      （业务错误不得误报会话死亡——回归钉）；
//   A3 面板打开的 entries GET 403 ⇒ 伞同样在 choke point 拉动（面板自愈）；
//   A4 快照卡「照此发送」403 ⇒ 回执行 = 会话引导。
// ============================================================
test.describe('鉴权拒绝脸', () => {
  /** 武装 sessionGate 缝：重座腿换录音机（返回 true = 导航接管），reload 换计数。 */
  async function armGate(page) {
    await page.evaluate(() => {
      const hooks = window.__gate._sessionGateTestHooks();
      window.__reseat = [];
      window.__reloaded = 0;
      hooks.setReseat(async (source) => { window.__reseat.push(source); return true; });
      hooks.setReload(() => { window.__reloaded += 1; });
      hooks.reset();
    });
  }

  test('A1 connect 403 Missing token ⇒ 会话引导文案 + 鉴权伞拉动（重座接管零 reload）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await armGate(page);
    await page.evaluate(() => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/entries', data: { entries: [], serverTime: 1 } });
      // relay ingress 门形状逐字节：403 {"error":"Missing token"}（无 reason 头）
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/connect', status: 403, data: { error: 'Missing token' } });
    });
    await page.evaluate(() => window.__openPanel());
    await page.evaluate(() => window.__openConfig());
    const cfg = page.locator('#pp-cfg-overlay');
    await cfg.locator('#pp-cfg-addr').fill('fake@qq.com');
    await cfg.locator('#pp-cfg-code').fill('badcode');
    await cfg.locator('#pp-cfg-connect').click();
    await page.waitForTimeout(400);
    const face = await page.evaluate(() => ({
      result: document.querySelector('#pp-cfg-result')?.textContent || '',
      isErr: (document.querySelector('#pp-cfg-result')?.className || '').includes('err'),
      reseat: window.__reseat,
      reloaded: window.__reloaded,
    }));
    expect(face.result, '卡内文案 = 会话引导，不透传 ingress 裸错误体').toContain('重新进入控制台');
    expect(face.result, '不得出现「Missing token」原文').not.toContain('Missing token');
    expect(face.isErr, '引导文案仍是红字 err 色调').toBe(true);
    expect(face.reseat, '鉴权伞拉动（重座腿收到 perception 触发源）').toEqual(['perception']);
    expect(face.reloaded, '重座接管 ⇒ 不落横幅 reload').toBe(0);
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('A2 connect 400 服务商测连失败 ⇒ 服务端 error 原文透传 + 伞不拉（业务错误非会话死亡）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await armGate(page);
    const engineError = '无法识别邮箱服务商 · 请在高级设置中手填服务器';
    await page.evaluate((err) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/entries', data: { entries: [], serverTime: 1 } });
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/connect', status: 400, data: { ok: false, error: err } });
    }, engineError);
    await page.evaluate(() => window.__openPanel());
    await page.evaluate(() => window.__openConfig());
    const cfg = page.locator('#pp-cfg-overlay');
    await cfg.locator('#pp-cfg-addr').fill('fake@qq.com');
    await cfg.locator('#pp-cfg-code').fill('badcode');
    await cfg.locator('#pp-cfg-connect').click();
    await page.waitForTimeout(400);
    const face = await page.evaluate(() => ({
      result: document.querySelector('#pp-cfg-result')?.textContent || '',
      reseat: window.__reseat,
    }));
    expect(face.result, '业务错误原文透传（直达作者）').toBe(engineError);
    expect(face.reseat, '400 不是会话面事件，伞不得拉动').toEqual([]);
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('A3 面板打开时 entries GET 403 ⇒ choke point 拉伞（面板自愈）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await armGate(page);
    await page.evaluate(() => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/entries', status: 403, data: { error: 'Missing token' } });
    });
    await page.evaluate(() => window.__openPanel());
    await page.waitForTimeout(400);
    const face = await page.evaluate(() => ({ reseat: window.__reseat, reloaded: window.__reloaded }));
    expect(face.reseat, '面板打开腿的 403 同样拉伞').toEqual(['perception']);
    expect(face.reloaded).toBe(0);
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('A4 快照卡「照此发送」403 ⇒ 回执行会话引导（不透传裸错误体）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await armGate(page);
    await page.evaluate((draft) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft });
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/send', status: 403, data: { error: 'Missing token' } });
    }, DRAFT);
    await page.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-d3', 'sess-9');
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#chat .pdraft [data-act="send"]').click());
    await page.waitForTimeout(400);
    const receipt = await page.evaluate(() => document.querySelector('#chat .pdraft .pdraft-receipt')?.textContent || '');
    expect(receipt, '回执行 = 会话引导').toContain('重新进入控制台');
    expect(receipt, '不透传 Missing token 原文').not.toContain('Missing token');
    expect(pageErrors).toEqual([]);
    await context.close();
  });
});

// ============================================================
// ④ Canvas 编辑器：真开标签（openTab 自建 DOM）
// ============================================================
test.describe('Canvas 编辑器脸', () => {
  test('E1 chips/主题/工具栏/富文本正文齐备 + 发送回执行', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate((draft) => {
      window.__routes.push({
        method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft,
      });
      window.__routes.push({ method: 'PUT', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: { ok: true } });
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/send', data: { draftId: 'draft-e2e-1', messageId: '<m2@x>', sentAt: 1700000000000 } });
    }, DRAFT);
    await page.evaluate(() => window.__openEditor('draft-e2e-1', {}));
    const pane = page.locator('#canvas-content .canvas-tab-pane[data-tab-id="perception-draft:draft-e2e-1"]');
    await expect(pane).toBeVisible({ timeout: 10000 });
    const ed = await pane.evaluate((root) => ({
      chips: root.querySelectorAll('.to-chip').length,
      ccShown: root.querySelector('.cc-row.show') !== null,
      subject: root.querySelector('.subject-input')?.value || '',
      toolbar: [...root.querySelectorAll('.mt-btn')].map((b) => b.dataset.cmd),
      hasBody: !!root.querySelector('.mail-body-edit[contenteditable="true"]'),
      bodyText: root.querySelector('.mail-body-edit')?.textContent || '',
    }));
    expect(ed.chips, '收件人 chips（2 收件 + 1 抄送）').toBe(3);
    expect(ed.ccShown, 'cc 行因有值而显示').toBe(true);
    expect(ed.subject).toBe('十月对账');
    expect(ed.toolbar, '排版工具栏命令齐备').toEqual(['bold', 'italic', 'insertUnorderedList', 'insertOrderedList', 'formatBlock', 'link']);
    expect(ed.hasBody, '富文本正文区').toBe(true);
    expect(ed.bodyText).toContain('正文一行');
    // 发送（画布发送 snapshot=false，无 stale 门）→ 回执行
    await pane.locator('[data-t="send"]').click();
    await page.waitForTimeout(600);
    const note = await pane.evaluate((root) => {
      const n = root.querySelector('.mail-send-note');
      return { shown: !!n && n.classList.contains('show'), ok: !!n && n.classList.contains('ok'), text: n?.textContent || '' };
    });
    expect(note.shown, '发送回执行显示').toBe(true);
    expect(note.ok, '成功为 ok 色调').toBe(true);
    expect(note.text).toContain('已发送');
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-6-editor.png') });
    await context.close();
  });

  test('E2 画布附件 chip：大小标注 + 缺失标红停发 + 移除后解禁（r3 裁决 4 / r2 §7.3）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate((draft) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft });
      window.__routes.push({ method: 'PUT', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: { ok: true } });
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/send', data: { draftId: 'draft-e2e-1', messageId: '<m3@x>', sentAt: 1700000000000 } });
    }, DRAFT_ATT);
    await page.evaluate(() => window.__openEditor('draft-e2e-1', {}));
    const pane = page.locator('#canvas-content .canvas-tab-pane[data-tab-id="perception-draft:draft-e2e-1"]');
    await expect(pane).toBeVisible({ timeout: 10000 });
    // 缺失态：chip 2 枚、missing 一枚、send 禁用
    const missing = await pane.evaluate((root) => {
      const chips = [...root.querySelectorAll('.att-chip')];
      const send = root.querySelector('[data-t="send"]');
      return {
        count: chips.length,
        missingIdx: chips.findIndex((c) => c.classList.contains('missing')),
        names: chips.map((c) => c.querySelector('.nm')?.textContent || ''),
        sizes: chips.map((c) => c.querySelector('.sz')?.textContent || ''),
        sendDisabled: send.disabled,
        sendText: send.textContent,
      };
    });
    expect(missing.count, '两枚附件 chip').toBe(2);
    expect(missing.missingIdx, '第二枚（路径不存在）标红').toBe(1);
    expect(missing.names).toEqual(['att.txt', 'x.pdf']);
    expect(missing.sizes[0], '在位 chip 带大小').toContain('KB');
    expect(missing.sendDisabled, '缺失 ⇒ 画布发送禁用').toBe(true);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-6b-editor-att-missing.png') });
    // × 移除缺失 chip ⇒ 发送解禁
    await pane.locator('.att-chip.missing .x').click();
    await page.waitForTimeout(200);
    const after = await pane.evaluate((root) => ({
      count: root.querySelectorAll('.att-chip').length,
      missing: root.querySelectorAll('.att-chip.missing').length,
      sendDisabled: root.querySelector('[data-t="send"]').disabled,
    }));
    expect(after.count, '移除后剩一枚').toBe(1);
    expect(after.missing, '缺失 chip 清零').toBe(0);
    expect(after.sendDisabled, '全在位 ⇒ 发送解禁').toBe(false);
    // 成功发送腿：回执行 ok
    await pane.locator('[data-t="send"]').click();
    await page.waitForTimeout(600);
    const note = await pane.evaluate((root) => root.querySelector('.mail-send-note')?.classList.contains('ok'));
    expect(note, '移除缺失后发送成功').toBe(true);
    expect(pageErrors).toEqual([]);
    await context.close();
  });
});

// ============================================================
// ⑥ 写信面补齐（#4873）：快照卡密送行 / 画布新增附件 / 发送前地址闸
//
// 验收面（盘点报告 §I B7 五条）：
//   ① 画布可新增附件 chip 并成功带附件发送（E3）；
//   ② 缺附件路径时逐路径报错且拒发，画布与卡片两处都看得见（E5）；
//   ③ 快照卡显示 BCC（S5）；
//   ④ 未连邮箱时的错误原文可读（E6 + 卡片同形）；
//   ⑤ 发送仍只能由用户点击——打开/编辑/加附件全程零 send 请求（E3 前置断言）。
// 地址闸（任务书要做的第 3 项）：画布 E4 / 快照卡 S6 两面同判据、指名拦住。
// ============================================================

const DRAFT_BCC = { doc: { ...DRAFT.doc, bcc: ['g@h.com'] }, stale: false };
const DRAFT_BADADDR = { doc: { ...DRAFT.doc, to: ['a@b.com', 'bob@'], cc: [] }, stale: false };
const DRAFT_NO_TO = { doc: { ...DRAFT.doc, to: [], cc: [] }, stale: false };

/** 草稿 mock 三件套（GET 草稿 / PUT 保存 / POST 发送并计数）。 */
async function armDraft(page, draft) {
  await page.evaluate((d) => {
    window.__puts = [];
    window.__sends = 0;
    window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: d });
    window.__routes.push({
      method: 'PUT', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1',
      data: (p, opts) => { window.__puts.push(JSON.parse(opts.body).content); return { ok: true }; },
    });
    window.__routes.push({
      method: 'POST', match: (p) => p === '/api/perception/mail/send',
      data: () => { window.__sends += 1; return { draftId: 'draft-e2e-1', messageId: '<m9@x>', sentAt: 1700000000000, attachments: 1 }; },
    });
  }, draft);
}

test.describe('写信面补齐（#4873）', () => {
  test('S5 快照卡显示密送行（有值才出现、与抄送行同样式）——验收 ③', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate((draft) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft });
    }, DRAFT_BCC);
    await page.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-b1', 'sess-9');
    });
    await page.waitForTimeout(300);
    // 展开渐进式披露（密送行在详情区，与抄送行同区）
    await page.evaluate(() => document.querySelector('#chat .pdraft .pdraft-disclosure-btn').click());
    const face = await page.evaluate(() => {
      const pd = document.querySelector('#chat .pdraft');
      const cc = pd.querySelector('[data-cc-row]');
      const bcc = pd.querySelector('[data-bcc-row]');
      const styleOf = (el) => (el ? getComputedStyle(el).display : 'absent');
      return {
        bccHidden: bcc?.hidden ?? null,
        bccLabel: bcc?.querySelector('.pdraft-mlabel')?.textContent || '',
        bccVal: bcc?.querySelector('[data-f="bcc"]')?.textContent || '',
        ccVal: cc?.querySelector('[data-f="cc"]')?.textContent || '',
        sameClass: !!bcc && !!cc && bcc.className === cc.className,
        bccDisplay: styleOf(bcc),
        ccDisplay: styleOf(cc),
        meta: pd.querySelector('.pdraft-disclosure-meta')?.textContent || '',
      };
    });
    expect(face.bccHidden, '有密送 ⇒ 该行不隐藏').toBe(false);
    expect(face.bccLabel, '行标签 = 密送').toBe('密送');
    expect(face.bccVal, '密送地址原文').toBe('g@h.com');
    expect(face.ccVal, '抄送仍原样').toBe('e@f.com');
    expect(face.sameClass, '与抄送行同一套样式（同一个 class）').toBe(true);
    expect(face.bccDisplay, '密送行可见').not.toBe('none');
    expect(face.bccDisplay).toBe(face.ccDisplay);
    expect(face.meta, '披露行元信息带密送计数').toContain('密送 1');
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-7-snapshot-bcc.png') });
    await context.close();
  });

  test('E3 画布新增附件：挑本机文件 → 落盘路径进草稿并随发送带出——验收 ①⑤', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    const UPLOADED = '/home/harness/uploads/harness-session/1_report.pdf';
    // 真上传腿 = XHR（不经 harness 的 fetch mock）⇒ 用 Playwright 在网络层应答，
    // 形状与 UploadRoutes `/api/uploads/single` 的 200 响应逐字段一致。
    await page.route('**/api/uploads/single**', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true, uploadId: 'up-1', path: UPLOADED, resourceKey: '1_report.pdf',
        name: 'report.pdf', mimeType: 'application/pdf', size: 2048, sha256: 'deadbeef',
      }),
    }));
    await armDraft(page, DRAFT);
    await page.evaluate(() => window.__openEditor('draft-e2e-1', {}));
    const pane = page.locator('#canvas-content .canvas-tab-pane[data-tab-id="perception-draft:draft-e2e-1"]');
    await expect(pane).toBeVisible({ timeout: 10000 });
    const before = await pane.evaluate((root) => ({
      chips: root.querySelectorAll('.att-chip').length,
      addLabel: root.querySelector('.att-add .nm')?.textContent || '',
      fileInputs: root.querySelectorAll('input[type="file"]').length,
    }));
    expect(before, '添加前零 chip + 入口在位（产品既有文件选择样式）').toEqual({ chips: 0, addLabel: '添加附件', fileInputs: 1 });
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-8-editor-before-add.png') });
    // 挑文件（用户的动作）→ 上传 → chip + 草稿记路径
    await pane.locator('input[type="file"]').setInputFiles({
      name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('pdf-bytes'),
    });
    await page.waitForTimeout(1200); // 上传应答 + 600ms 防抖保存
    const after = await pane.evaluate((root) => ({
      chips: [...root.querySelectorAll('.att-chip')].map((c) => ({
        name: c.querySelector('.nm')?.textContent || '',
        sz: c.querySelector('.sz')?.textContent || '',
        missing: c.classList.contains('missing'),
      })),
      noteClass: root.querySelector('.mail-send-note')?.className || '',
      sendDisabled: root.querySelector('[data-t="send"]').disabled,
    }));
    // chip 名 = 落盘文件名（与 agent 给的路径同一条展示规则，不另造命名）
    expect(after.chips, 'chip 出现且带人读大小').toEqual([{ name: '1_report.pdf', sz: '2 KB', missing: false }]);
    expect(after.noteClass, '上传成功不落错误提示').not.toContain('err');
    expect(after.sendDisabled, '附件在位 ⇒ 发送可用').toBe(false);
    const puts = await page.evaluate(() => window.__puts);
    expect(puts.some((c) => c.includes(`attach: ${UPLOADED}`)), '草稿落盘记的是落盘后的绝对路径').toBe(true);
    // ⑤ 全程零自动发送：打开画布 + 加附件 + 保存都不发信
    expect(await page.evaluate(() => window.__sends), '加附件不触发发送').toBe(0);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-8b-editor-after-add.png') });
    // 用户点「发送」才发（唯一发送入口）
    await pane.locator('[data-t="send"]').click();
    await page.waitForTimeout(700);
    const sent = await pane.evaluate((root) => ({
      n: window.__sends,
      ok: !!root.querySelector('.mail-send-note')?.classList.contains('ok'),
      text: root.querySelector('.mail-send-note')?.textContent || '',
    }));
    expect(sent.n, '点发送才发一封').toBe(1);
    expect(sent.ok, '发送成功回执').toBe(true);
    expect(sent.text).toContain('已发送');
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('E4 画布发送前地址闸：格式不对指名拦住（一个请求都不发）', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await armDraft(page, DRAFT_BADADDR);
    await page.evaluate(() => window.__openEditor('draft-e2e-1', {}));
    const pane = page.locator('#canvas-content .canvas-tab-pane[data-tab-id="perception-draft:draft-e2e-1"]');
    await expect(pane).toBeVisible({ timeout: 10000 });
    await pane.locator('[data-t="send"]').click();
    await page.waitForTimeout(400);
    const gate = await pane.evaluate((root) => ({
      note: root.querySelector('.mail-send-note')?.textContent || '',
      err: !!root.querySelector('.mail-send-note')?.classList.contains('err'),
      sends: window.__sends,
      saves: window.__puts.length,
    }));
    expect(gate.note, '指名道姓：坏地址原文出现').toContain('bob@');
    expect(gate.note, '文案是地址格式不对（不是「发送失败」）').toContain('地址格式不对');
    expect(gate.err, '错误色调').toBe(true);
    expect(gate.sends, '被拦住 ⇒ 零发送请求').toBe(0);
    expect(gate.saves, '被拦住 ⇒ 连保存都不做').toBe(0);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-9-editor-addr-gate.png') });
    await context.close();

    // 空收件人同样是「格式不对」的一面：没有收件人就不发
    const { context: c2, page: p2, pageErrors: pe2 } = await newPage(browser);
    await armDraft(p2, DRAFT_NO_TO);
    await p2.evaluate(() => window.__openEditor('draft-e2e-1', {}));
    const pane2 = p2.locator('#canvas-content .canvas-tab-pane[data-tab-id="perception-draft:draft-e2e-1"]');
    await expect(pane2).toBeVisible({ timeout: 10000 });
    await pane2.locator('[data-t="send"]').click();
    await p2.waitForTimeout(400);
    const empty = await pane2.evaluate((root) => ({
      note: root.querySelector('.mail-send-note')?.textContent || '',
      sends: window.__sends,
    }));
    expect(empty.note, '空收件人提示').toContain('收件人地址');
    expect(empty.sends, '空收件人 ⇒ 零发送').toBe(0);
    expect(pe2).toEqual([]);
    await c2.close();
  });

  test('S6 快照卡发送前地址闸：同样的判据与指名文案', async ({ browser }) => {
    const { context, page, pageErrors } = await newPage(browser);
    await armDraft(page, DRAFT_BADADDR);
    await page.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-bad-1', 'sess-9');
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#chat .pdraft [data-act="send"]').click());
    await page.waitForTimeout(400);
    const gate = await page.evaluate(() => {
      const el = document.querySelector('#chat .pdraft .pdraft-addr-err');
      return {
        shown: !!el && el.classList.contains('show'),
        text: el?.textContent || '',
        sends: window.__sends,
        receipt: !!document.querySelector('#chat .pdraft .pdraft-receipt'),
      };
    });
    expect(gate.shown, '卡片上的地址闸可见面出现').toBe(true);
    expect(gate.text, '指名道姓').toContain('bob@');
    expect(gate.sends, '被拦住 ⇒ 零发送请求').toBe(0);
    expect(gate.receipt, '不是「发送失败」回执（请求没发出去）').toBe(false);
    expect(pageErrors).toEqual([]);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-9b-snapshot-addr-gate.png') });
    await context.close();
  });

  test('E5 缺附件路径：逐路径原文在画布与卡片两处都看得见——验收 ②', async ({ browser }) => {
    // 画布腿：开着就把缺失路径点名列在提示行（不是只把按钮变灰）
    const { context, page, pageErrors } = await newPage(browser);
    await armDraft(page, DRAFT_ATT);
    await page.evaluate(() => window.__openEditor('draft-e2e-1', {}));
    const pane = page.locator('#canvas-content .canvas-tab-pane[data-tab-id="perception-draft:draft-e2e-1"]');
    await expect(pane).toBeVisible({ timeout: 10000 });
    const canvasNote = await pane.evaluate((root) => ({
      note: root.querySelector('.mail-send-note')?.textContent || '',
      shown: !!root.querySelector('.mail-send-note')?.classList.contains('show'),
      disabled: root.querySelector('[data-t="send"]').disabled,
      missingChip: root.querySelectorAll('.att-chip.missing').length,
    }));
    expect(canvasNote.shown, '缺失提示行可见（无需点击）').toBe(true);
    expect(canvasNote.note, '逐路径点名（缺的那一枚）').toContain('x.pdf');
    expect(canvasNote.note, '在位的附件不误报').not.toContain('att.txt');
    expect(canvasNote.missingChip, '缺失 chip 标红').toBe(1);
    expect(canvasNote.disabled, '缺失 ⇒ 发送停用').toBe(true);
    expect(await page.evaluate(() => window.__sends), '零发送').toBe(0);
    await page.screenshot({ path: path.join(SHOT_DIR, 'mail-perception-10-missing-att-canvas.png') });
    await context.close();

    // 卡片腿：服务端逐路径拒绝原文上回执（照此发送这条腿走服务端兜底）
    const { context: c2, page: p2, pageErrors: pe2 } = await newPage(browser);
    await p2.evaluate((draft) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft });
      window.__routes.push({
        method: 'POST', match: (p) => p === '/api/perception/mail/send', status: 400,
        data: { ok: false, code: 'invalid', error: '附件不存在：/nonexistent/x.pdf' },
      });
    }, DRAFT_ATT);
    await p2.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-att-1', 'sess-9');
    });
    await p2.waitForTimeout(300);
    await p2.evaluate(() => document.querySelector('#chat .pdraft [data-act="send"]').click());
    await p2.waitForTimeout(500);
    const cardText = await p2.evaluate(() => document.querySelector('#chat .pdraft .pdraft-receipt')?.textContent || '');
    expect(cardText, '卡片上看得见逐路径原文（服务端拒发文案）').toContain('/nonexistent/x.pdf');
    expect(pe2).toEqual([]);
    await c2.close();
  });

  test('E6 未连邮箱：错误原文可读，不被「发送失败」吞掉——验收 ④', async ({ browser }) => {
    const UNCONNECTED = '尚未连接邮箱';
    // 画布腿
    const { context, page, pageErrors } = await newPage(browser);
    await page.evaluate(({ draft, unconnected }) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft });
      window.__routes.push({ method: 'PUT', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: { ok: true } });
      // 服务端 NoAccount 的真实形状：502 + readable(f) = 「尚未连接邮箱」
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/send', status: 502, data: { ok: false, code: 'send_failed', error: unconnected } });
    }, { draft: DRAFT, unconnected: UNCONNECTED });
    await page.evaluate(() => window.__openEditor('draft-e2e-1', {}));
    const pane = page.locator('#canvas-content .canvas-tab-pane[data-tab-id="perception-draft:draft-e2e-1"]');
    await expect(pane).toBeVisible({ timeout: 10000 });
    await pane.locator('[data-t="send"]').click();
    await page.waitForTimeout(500);
    const canvasText = await pane.evaluate((root) => root.querySelector('.mail-send-note')?.textContent || '');
    expect(canvasText, '画布：原文可读').toContain(UNCONNECTED);
    expect(pageErrors).toEqual([]);
    await context.close();

    // 卡片腿
    const { context: c2, page: p2, pageErrors: pe2 } = await newPage(browser);
    await p2.evaluate(({ draft, unconnected }) => {
      window.__routes.push({ method: 'GET', match: (p) => p === '/api/perception/mail/drafts/draft-e2e-1', data: draft });
      window.__routes.push({ method: 'POST', match: (p) => p === '/api/perception/mail/send', status: 502, data: { ok: false, code: 'send_failed', error: unconnected } });
    }, { draft: DRAFT, unconnected: UNCONNECTED });
    await p2.evaluate(() => {
      const bubble = window.__mkBubble(false);
      window.__enhance(bubble, [{ id: 'perceptionDraft:draft-e2e-1', question: 'x', options: [{ label: 'a' }] }], 'ask-noacct-1', 'sess-9');
    });
    await p2.waitForTimeout(300);
    await p2.evaluate(() => document.querySelector('#chat .pdraft [data-act="send"]').click());
    await p2.waitForTimeout(500);
    const cardText = await p2.evaluate(() => document.querySelector('#chat .pdraft .pdraft-receipt')?.textContent || '');
    expect(cardText, '卡片：原文可读').toContain(UNCONNECTED);
    expect(pe2).toEqual([]);
    await c2.close();
  });
});
