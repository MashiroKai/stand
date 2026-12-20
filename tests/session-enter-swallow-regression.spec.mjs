// session-enter-swallow-regression.spec.mjs — 「进入会话后刚发的消息被吞」红绿回归(2026-12-20 报障)。
//
// 事故形态(修前,mock 面复现矩阵 g1/g2 红腿):好友/群会话窗发送成功(DOM「已发送」),
// 关窗/刷新重开后消息区全空(「暂无消息」)——刚发的消息被吞。
//
// 根因(fix/session-enter-swallow-20261220):
//   friendsApi mock 三条发送腿(好友/设备/群)自造字符串消息 id(`'m-' + seq`),
//   背离真服务端契约 `MessageSummary.id: Long`(NeblinkModel.scala:1263)。客户端 keyset
//   水位只认数值(fmMessageCache.idOf / localStore 同族)⇒ 窗口内无数字 id 消息的会话
//   (全新会话首条消息即此形态)水位恒 0 ⇒ 本地缓存条目被判「无可信水位」⇒ 重开落冷路径
//   ⇒ mock getMessages 的 before 分支按数值比较把字符串 id 行全部丢弃 ⇒ 空窗。
//   修 = mock id 数值化(与真面同形);另补冷路径失败错误态(失败不许伪装成空态,
//   empty-state-must-not-lie 同族纪律,messages.renderFlowStatus 三态)。
//
// 判据(二值,无「大致」):
//   RED   腿(改前 js 经 page.route 注入)  ⇒ 重开后 REP **不在** DOM(spec 断言红)。
//   GREEN 腿(引擎现役修后树)             ⇒ 重开后 REP **在** DOM 且视口内(绿)。
//
// 运行:
//   REPRO_BASE=http://127.0.0.1:<port> node tests/session-enter-swallow-regression.spec.mjs
//   (引擎 + fm mock 夹具见 .stand/tmp/session-enter-swallow-20261220/;本 spec 不自起引擎,
//    打 REPRO_BASE 指向的隔离实例;零写生产数据根,不碰 6138/8787。)
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BASE = process.env.REPRO_BASE || 'http://127.0.0.1:54845';
const BASE_BEFORE = process.env.REPRO_BASE_BEFORE || 'http://127.0.0.1:54846';
const TOKEN_FILE = process.env.REPRO_TOKEN_FILE || 'D:/STAND-~3/stand-iso-browser/swallow-PsQXsE/home/auth.json';
const TICKET_MINT = process.env.REPRO_TICKET_MINT || 'D:/stand/stand/.stand/worktrees/session-enter-swallow-20261220/tests/harness/isolated-browser.mjs';

let failures = 0;
function ok(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 夹具:群会话「无本地历史」(群历史键放 mock 不读的 groupMessages 下 = 原始红腿夹具;
// 等价于真面「全新会话零历史」形态)。发送后重开必须显示刚发消息。
const now = Date.now();
const seed = {
  self: { userId: 'u-me', username: 'me', displayName: '我' },
  users: [{ userId: 'u-lin', username: 'lin', email: 'lin@example.com', displayName: '林小满', avatar: '' }],
  friends: [{ userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '', remark: null, since: new Date().toISOString() }],
  incoming: [], outgoing: [],
  conversations: [{
    conversationId: 'c-lin',
    friend: { userId: 'u-lin', neblinkId: 'lin@example.com', name: '林小满', avatarUrl: '', remark: null },
    lastMessage: null, unreadCount: 0,
  }],
  messages: { 'c-lin': [] },
  groups: [{
    groupId: 'g-demo', title: '项目群', role: 'owner', memberCount: 2,
    lastMessage: null, unreadCount: 0, lastMessageId: 0, createdAt: now - 86400000,
  }],
  groupInvites: [],
  groupMembers: { 'g-demo': [
    { userId: 'u-me', name: '我', role: 'owner' },
    { userId: 'u-lin', name: '林小满', role: 'member' },
  ] },
  groupMessages: { 'g-demo': [] },
};

async function runLeg(page, { before }) {
  const shotsDir = process.env.RG_SHOTS || join(ROOT, '.stand', 'tmp', 'rg-shots');
  try { mkdirSync(shotsDir, { recursive: true }); } catch { /* best effort */ }
  const shot = (n) => page.screenshot({ path: join(shotsDir, `${before ? 'RED' : 'GREEN'}-${n}.png`), fullPage: false }).catch(() => {});
  await page.addInitScript((s) => {
    localStorage.setItem('fm_api_mock', '1');
    localStorage.setItem('fm_api_mock_seed', JSON.stringify(s));
  }, seed);
  // BEFORE 腿 = **独立修前引擎**(cwd=修前树 b511096e4 ⇒ 静态面伺服修前 build/web-dist,
  // StaticRoutes DiskDist 优先,见 StaticRoutes.scala:44-54);与修后引擎(现役分支)完全
  // 同构的 home 副本 + 同 token。两腿都不做任何 route 注入(注入形态会被引擎 CSRF/Origin
  // 闸与 SW 拦截逻辑搅出 403 风暴/WS 断链,不可信)。
  const baseUrl = before ? BASE_BEFORE : BASE;
  await page.route('**/api/conversations?envelope=1*', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ conversations: [], sync: { source: 'local', localSnapshot: true, lastSyncedAt: 0, upstreamOk: false, upstreamError: 'isolated-no-relay', syncing: false } }),
  }));

  const { mintConsoleTicket } = await import('file:///' + TICKET_MINT);
  const token = readFileSync(TOKEN_FILE, 'utf8').trim().replace(/^"|"$/g, '');
  const { ticket } = await mintConsoleTicket({ baseUrl, token });
  await page.goto(`${baseUrl}/?ticket=${encodeURIComponent(ticket)}`, { waitUntil: 'load' });
  await sleep(2500);

  const rep = `REP-RG-${before ? 'BEFORE' : 'AFTER'}-${Date.now() % 100000}`;
  // 进入消息页(dock)→ 开群窗
  await page.locator('#mobile-dock [data-dock="messages"]').click();
  await sleep(1200);
  const row = page.locator('.fm-conv-row', { hasText: '项目群' }).first();
  if (!await row.count()) { await shot('row-not-found-open'); return { aborted: 'row-not-found-open' }; }
  await row.click();
  await sleep(2000);
  // 发送(Enter)
  const fmInput = page.locator('.fm-modal textarea.fm-input').first();
  await fmInput.fill(rep);
  await fmInput.press('Enter');
  await sleep(1200);
  const sent = await page.evaluate((t) => {
    const flow = document.querySelector('.fm-modal .fm-flow');
    const msgs = [...(flow?.querySelectorAll('.fm-msg') || [])];
    return { msgs: msgs.length, repVisible: !!msgs.find((r) => r.textContent.includes(t)) };
  }, rep);
  if (!sent.repVisible) return { aborted: 'send-not-visible', sent };
  // 关窗(返回键)→ dock 联系人 → dock 消息(切走再回)
  const back = page.locator('.mobile-back-btn:visible').first();
  if (await back.count()) await back.click({ force: true }).catch(() => {});
  else await page.locator('.fm-modal .fm-modal-close').first().click({ force: true }).catch(() => {});
  await sleep(800);
  await page.locator('#mobile-dock [data-dock="contacts"]').click();
  await sleep(1000);
  await page.locator('#mobile-dock [data-dock="messages"]').click();
  await sleep(1000);
  // 重开群窗
  const row2 = page.locator('.fm-conv-row', { hasText: '项目群' }).first();
  if (!await row2.count()) return { aborted: 'row-not-found-reopen', sent };
  await row2.click();
  await sleep(1500);
  const reopened = await page.evaluate((t) => {
    const flow = document.querySelector('.fm-modal .fm-flow');
    const msgs = [...(flow?.querySelectorAll('.fm-msg') || [])];
    const hit = msgs.find((r) => r.textContent.includes(t));
    const r = hit?.getBoundingClientRect();
    return {
      msgs: msgs.length, repVisible: !!hit,
      repInViewport: !!r && r.top >= 0 && r.bottom <= (window.innerHeight || 900),
      emptyCopy: (flow?.querySelector('.fm-flow-status')?.textContent || '').slice(0, 24),
    };
  }, rep);
  return { sent, reopened };
}

const browser = await chromium.launch({ headless: true });

// ── RED 腿:改前 js(feat/base tip b511096e4)⇒ 重开后 REP 不在(吞)──
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const r = await runLeg(page, { before: true });
  if (r.aborted) ok('RED 腿(改前树)流程走通', false, `aborted=${r.aborted}`);
  else {
    ok('RED 腿(改前树):发送后 REP 可见', r.sent.repVisible === true, `msgs=${r.sent.msgs}`);
    ok('RED 腿(改前树):重开后 REP 被吞(不在 DOM)= 复现', r.reopened.repVisible === false,
      `msgs=${r.reopened.msgs} status="${r.reopened.emptyCopy}"`);
  }
  await ctx.close();
}

// ── GREEN 腿:引擎现役修后树 ⇒ 重开后 REP 在且视口内 ──
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const r = await runLeg(page, { before: false });
  if (r.aborted) ok('GREEN 腿(修后树)流程走通', false, `aborted=${r.aborted}`);
  else {
    ok('GREEN 腿(修后树):发送后 REP 可见', r.sent.repVisible === true, `msgs=${r.sent.msgs}`);
    ok('GREEN 腿(修后树):重开后 REP 仍在(不吞)= 修复', r.reopened.repVisible === true && r.reopened.repInViewport === true,
      `msgs=${r.reopened.msgs} status="${r.reopened.emptyCopy}"`);
  }
  await ctx.close();
}

await browser.close();
if (failures) {
  console.log(`\nRESULT: FAIL (${failures} judgement(s) failed)`);
  process.exit(1);
}
console.log('\nRESULT: PASS — RED 腿复现吞、GREEN 腿修复不吞(修前红/修后绿成立)');
