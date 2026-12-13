// reply-empty-face.spec.mjs — 根会话「无可见正文」回复绝不成泡
// （2026-12-13 作者实机打回 Bug 2：11:39~11:44 连发「Noted (intermediate output …
//  staying silent)」裸文本冒成正式气泡；12:12 改发空 `<report></report>` 后仍渲染出
//  空白小气泡 + 空白 footer 两连）。
//
// 契约（作者令，逐字）：
//   · 启用 `<report>` 纪律的根会话（root 面）：0 个 `<report>` 块 ⇒ 正文折进该轮
//     过程徽章，**不露正式气泡、不显 footer**；
//   · 含空 `<report></report>`（去空白后无可见正文、且无附件/媒体）⇒ 同上，
//     **不得渲染空白气泡或孤立空白 footer**；
//   · 有块且块内有正文 ⇒ 正常气泡 + footer（零回归）；
//   · 非 root 会话（bot/temp/delegate 面）不走该纪律 ⇒ 裸文本照常可见（兜底安全边界：
//     绝不把普通会话的回复弄丢）。
//
// 载体：真浏览器 + 真模块图 + 真 CSS（_chat-face-harness.mjs），两条发射腿：
//   L 腿 = 在飞直播（textDelta/textDone 帧 ⇒ main.js → chat.js finishAi）；
//   H 腿 = 历史回放（historyPage 帧 ⇒ persistence.js）。
// 判据 = 真实几何（getBoundingClientRect / getComputedStyle），不靠肉眼。
//
// 运行：node node_modules/@playwright/test/cli.js test tests/reply-empty-face.spec.mjs --reporter=line

import { test, expect } from '@playwright/test';
import { bootChat, historyFixture, SID } from './_chat-face-harness.mjs';

const ZERO_TEXT = 'Noted (intermediate output from in-flight delegate; staying silent).';
const EMPTY_PAIR_TEXT = '<report></report>';
const BLANK_PAIR_TEXT = '<report>\n   \n</report>';
const REAL_TEXT = '<report>本轮结论：登录缓存失效已修复。</report>';
const NONROOT_TEXT = '非 root 会话的裸文本回复，照常可见。';

/** 末条 ai 行/气泡的真实可见性读数（含 footer 徽章）。 */
function probeLastAi() {
  const rows = Array.from(document.querySelectorAll('#chat .row.ai'));
  const row = rows[rows.length - 1];
  if (!row) return { found: false };
  // 主会话面会把裸文本气泡收成 .nf-main-original + 一组 .nf-main-filtered 可见副本：
  // 「用户看到的那个气泡」= 行内第一个 computed display 不是 none 的 .bubble.ai。
  const all = Array.from(row.querySelectorAll('.bubble.ai'));
  const bubble = all.find(b => getComputedStyle(b).display !== 'none') || all[0];
  const badge = row.querySelector(':scope > .duration-badge');
  const vis = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { display: cs.display, visibility: cs.visibility, h: Math.round(r.height), w: Math.round(r.width) };
  };
  return {
    found: true,
    bubbleHiddenAttr: !!bubble && bubble.hidden === true,
    bubble: vis(bubble),
    bubbleText: bubble ? (bubble.textContent || '').trim() : '',
    row: vis(row),
    badge: vis(badge),
    rowHeight: Math.round(row.getBoundingClientRect().height),
    zeroStamp: !!bubble && bubble.hasAttribute('data-nf-zero-output'),
    emptyStamp: !!bubble && bubble.hasAttribute('data-nf-empty-output'),
  };
}

/** 断言：该行既不露可见正文、也不露 footer（行高度为 0 或行不显示）。 */
function assertNoVisibleReply(r, label) {
  const bubbleVisible = r.bubble ? r.bubble.display !== 'none' && r.bubble.h >= 6 : false;
  expect(bubbleVisible, `${label}：不得渲染可见气泡（bubble=${JSON.stringify(r.bubble)}）`).toBe(false);
  const badgeVisible = r.badge ? r.badge.display !== 'none' && r.badge.h >= 6 : false;
  expect(badgeVisible, `${label}：不得渲染可见 footer（badge=${JSON.stringify(r.badge)}）`).toBe(false);
}

/** 直播腿：推 textDelta + textDone 帧。 */
async function pushLiveReply(ws, text, { isRoot = true } = {}) {
  ws.send(JSON.stringify({ type: 'textDelta', sessionId: SID, delta: text, isRoot }));
  await new Promise(r => setTimeout(r, 120));
  ws.send(JSON.stringify({ type: 'textDone', sessionId: SID, model: 'stub' }));
  await new Promise(r => setTimeout(r, 250));
}

test.describe('根会话无可见正文回复不成泡（0 块 / 空块）', () => {
  test('E1 直播腿：0 个 report 块 ⇒ 不露气泡、不露 footer', async ({ page }) => {
    let wsHandle;
    await bootChat(page, { history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; } });
    await page.waitForTimeout(600);
    await pushLiveReply(wsHandle, ZERO_TEXT, { isRoot: true });
    const r = await page.evaluate(probeLastAi);
    assertNoVisibleReply(r, 'E1 0 块');
    // 内容不丢：仍留在 DOM（角标可展开见原文）
    expect(r.bubbleText, 'E1：原文必须保留在 DOM（不吞内容）').toContain('staying silent');
  });

  test('E2 直播腿：空 <report></report> ⇒ 不露空白气泡、不露空白 footer', async ({ page }) => {
    let wsHandle;
    await bootChat(page, { history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; } });
    await page.waitForTimeout(600);
    await pushLiveReply(wsHandle, EMPTY_PAIR_TEXT, { isRoot: true });
    const r = await page.evaluate(probeLastAi);
    assertNoVisibleReply(r, 'E2 空块');
  });

  test('E3 直播腿：空块（仅空白正文）⇒ 同样不成泡', async ({ page }) => {
    let wsHandle;
    await bootChat(page, { history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; } });
    await page.waitForTimeout(600);
    await pushLiveReply(wsHandle, BLANK_PAIR_TEXT, { isRoot: true });
    const r = await page.evaluate(probeLastAi);
    assertNoVisibleReply(r, 'E3 空白块');
  });

  test('E4 直播腿：有块且有正文 ⇒ 正常气泡 + footer（零回归）', async ({ page }) => {
    let wsHandle;
    await bootChat(page, { history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; } });
    await page.waitForTimeout(600);
    await pushLiveReply(wsHandle, REAL_TEXT, { isRoot: true });
    const r = await page.evaluate(probeLastAi);
    expect(r.bubbleText, 'E4：块内正文可见').toContain('登录缓存失效已修复');
    expect(r.bubble.display, 'E4：气泡可见').not.toBe('none');
    expect(r.bubble.h, 'E4：气泡有高度').toBeGreaterThan(6);
  });

  test('E5 直播腿：非 root 会话零块裸文本 ⇒ 照常可见（兜底安全边界）', async ({ page }) => {
    let wsHandle;
    // 🔴 2026-12-13 二批改写（原夹具 = 根会话 + `isRoot:false` 帧）：那是**真假混淆**
    // ——真机的 `isRoot:false` 恰恰来自根 Agent 自己的回复（服务端 `!isTempOrBot`
    // 把 bot 绑定会话整体否掉，见 E8 注释）。二批定稿「说话人身份 > 帧戳」后，兜底
    // 边界必须用**真的非根会话**表达：`agentName` ≠ `Nebula`（bot 窗 / delegate 面）。
    await bootChat(page, {
      history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; }, agentName: 'Mashiro',
    });
    await page.waitForTimeout(600);
    await pushLiveReply(wsHandle, NONROOT_TEXT, { isRoot: false });
    // 主会话的「隐藏非 report 消息」开关（.nf-hide-main-non-report）是独立的产品设置，
    // 可能把该行整体收起——兜底边界要守的是「不误判成纪律面」：文本必须仍在 DOM 里，
    // 且既没被折进角标（zero 戳）、也没被当空面收起（empty 戳/行戳）。
    const r = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#chat .row.ai'));
      const row = rows[rows.length - 1];
      if (!row) return { found: false };
      const all = Array.from(row.querySelectorAll('.bubble.ai'));
      return {
        found: true,
        text: all.map(b => (b.textContent || '').trim()).join(' '),
        zero: all.some(b => b.hasAttribute('data-nf-zero-output')),
        empty: all.some(b => b.hasAttribute('data-nf-empty-output') || b.hasAttribute('data-nf-empty-row')),
        rowEmpty: row.hasAttribute('data-nf-empty-row'),
      };
    });
    expect(r.text, 'E5：非 root 裸文本不得被吞').toContain('照常可见');
    expect(r.zero, 'E5：非 root 回复不得折进角标').toBe(false);
    expect(r.empty || r.rowEmpty, 'E5：非 root 回复不得被当空面收起').toBe(false);
  });

  test('E7 历史腿：无 isRoot 戳的零块/空块存量 ⇒ 同样不露气泡与 footer（真机形态）', async ({ page }) => {
    const now = Date.now();
    const history = [
      ...historyFixture(4, { lastRole: 'user' }),
      { type: 'ai', text: ZERO_TEXT, terminal: true, durationMs: 800, model: 'stub', timestamp: now - 6000 },
      { type: 'ai', text: EMPTY_PAIR_TEXT, terminal: true, durationMs: 800, model: 'stub', timestamp: now - 5000 },
    ];
    await bootChat(page, { history });
    await page.waitForTimeout(800);
    const rows = await page.evaluate(() => {
      const out = [];
      for (const row of document.querySelectorAll('#chat .row.ai')) {
        const b = Array.from(row.querySelectorAll('.bubble.ai')).pop();
        if (!b) continue;
        const badge = row.querySelector(':scope > .duration-badge');
        out.push({
          txt: (b.textContent || '').trim(),
          bubbleDisplay: getComputedStyle(b).display,
          bubbleH: Math.round(b.getBoundingClientRect().height),
          badgeDisplay: badge ? getComputedStyle(badge).display : null,
          badgeH: badge ? Math.round(badge.getBoundingClientRect().height) : 0,
        });
      }
      return out;
    });
    const zero = rows.find(r => r.txt.includes('staying silent'));
    const empty = rows.find(r => r.txt === '');
    expect(zero, 'E7：零块存量行必须落 DOM').toBeTruthy();
    expect(empty, 'E7：空块存量行必须落 DOM').toBeTruthy();
    expect(
      zero.bubbleDisplay !== 'none' && zero.bubbleH >= 6,
      `E7：无戳零块裸文本不得冒成可见气泡（${JSON.stringify(zero)}）`
    ).toBe(false);
    expect(
      empty.badgeDisplay ? empty.badgeDisplay !== 'none' && empty.badgeH >= 6 : false,
      `E7：无戳空块不得留空白 footer（${JSON.stringify(empty)}）`
    ).toBe(false);
  });

  test('E6 历史腿：空 <report></report> 存量 ⇒ 不露气泡、不露 footer', async ({ page }) => {    const now = Date.now();
    const history = [
      ...historyFixture(4, { lastRole: 'user' }),
      { type: 'ai', text: EMPTY_PAIR_TEXT, terminal: true, durationMs: 800, model: 'stub', isRoot: true, timestamp: now - 5000 },
      { type: 'ai', text: BLANK_PAIR_TEXT, terminal: true, durationMs: 800, model: 'stub', isRoot: true, timestamp: now - 4000 },
    ];
    await bootChat(page, { history });
    await page.waitForTimeout(800);
    const rows = await page.evaluate(() => {
      const out = [];
      for (const row of document.querySelectorAll('#chat .row.ai')) {
        const b = Array.from(row.querySelectorAll('.bubble.ai')).pop();
        if (!b) continue;
        const txt = (b.textContent || '').trim();
        if (txt) continue; // 只收集「无可见正文」的行
        const badge = row.querySelector(':scope > .duration-badge');
        out.push({
          rowH: Math.round(row.getBoundingClientRect().height),
          rowDisplay: getComputedStyle(row).display,
          bubbleDisplay: getComputedStyle(b).display,
          bubbleH: Math.round(b.getBoundingClientRect().height),
          badgeDisplay: badge ? getComputedStyle(badge).display : null,
          badgeH: badge ? Math.round(badge.getBoundingClientRect().height) : 0,
        });
      }
      return out;
    });
    expect(rows.length, 'E6：历史腿必须至少落两条空面行（判据载体）').toBeGreaterThan(0);
    for (const [i, r] of rows.entries()) {
      const bubbleVisible = r.bubbleDisplay !== 'none' && r.bubbleH >= 6;
      expect(bubbleVisible, `E6 行#${i}：空块不得渲染可见气泡（${JSON.stringify(r)}）`).toBe(false);
      const badgeVisible = r.badgeDisplay ? r.badgeDisplay !== 'none' && r.badgeH >= 6 : false;
      expect(badgeVisible, `E6 行#${i}：空块不得渲染可见 footer（${JSON.stringify(r)}）`).toBe(false);
    }
  });

  // ═══════════════ 2026-12-13 二批：真机形态腿（作者 14:28:47 实拍复发）═══════════
  // 现场事实（三条独立证据）：
  //   ① 帧戳：服务端 `AgentActor.stampSourceIdentity` 用 `!isTempOrBot` 否掉 bot 绑定
  //      会话 ⇒ 根会话的每条回复帧都带 `isRoot:false`；
  //   ② 会话身份：`bots/bots.json` 的 `bot-default.sessionId` = 根会话 `d7c3cb54…`
  //      ⇒ 前端 `#main[data-session-kind="bot"]`、会话清单 `agentName:"Nebula"`；
  //   ③ 落盘：`/sessions/d7c3cb54….ui.json` 末条 AI 行逐字 `"isRoot": false` +
  //      `"text": "<report></report>"`。
  // 一批的修复（E1–E7）只覆盖 `isRoot:true` / 无壳会话的夹具形态，故真机继续复发：
  // 非纪律面 ⇒ 空块走 `.nf-main-filtered` 空泡腿 + finishAi 照挂 footer 徽章。
  // 本组用例 = 真机三要素齐备下的同一契约（桌面 + 手机 + 历史回放）。

  test('E8 直播腿（真机形态：bot 绑定根会话 + isRoot:false 帧）⇒ 空块不成泡、不留 footer', async ({ page }) => {
    let wsHandle;
    await bootChat(page, {
      history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; }, sessionKind: 'bot',
    });
    await page.waitForTimeout(600);
    // 真机帧：isRoot=false（服务端 isTempOrBot 否掉 bot 绑定会话的旧戳）
    await pushLiveReply(wsHandle, EMPTY_PAIR_TEXT, { isRoot: false });
    const r = await page.evaluate(probeLastAi);
    assertNoVisibleReply(r, 'E8 真机形态空块');
  });

  test('E9 直播腿（真机形态：0 个 report 块的过程叙述）⇒ 折进角标，正文不吞', async ({ page }) => {
    let wsHandle;
    await bootChat(page, {
      history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; }, sessionKind: 'bot',
    });
    await page.waitForTimeout(600);
    await pushLiveReply(wsHandle, ZERO_TEXT, { isRoot: false });
    const r = await page.evaluate(probeLastAi);
    assertNoVisibleReply(r, 'E9 真机形态零块');
    expect(r.bubbleText, 'E9：原文必须保留在 DOM（不吞内容）').toContain('staying silent');
  });

  test('E10 历史腿（真机存量：bot 壳 + isRoot:false 落盘空块行）⇒ 不成泡、不留 footer', async ({ page }) => {
    const now = Date.now();
    const history = [
      ...historyFixture(4, { lastRole: 'user' }),
      {
        type: 'ai', text: EMPTY_PAIR_TEXT, terminal: true, durationMs: 206, model: 'stub',
        isRoot: false, timestamp: now - 5000,
      },
    ];
    await bootChat(page, { history, sessionKind: 'bot' });
    await page.waitForTimeout(800);
    const r = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#chat .row.ai'));
      const row = rows[rows.length - 1];
      if (!row) return { found: false };
      const badge = row.querySelector(':scope > .duration-badge');
      const bubble = row.querySelector('.bubble.ai');
      return {
        found: true,
        rowH: Math.round(row.getBoundingClientRect().height),
        rowDisplay: getComputedStyle(row).display,
        rowEmpty: row.hasAttribute('data-nf-empty-row'),
        bubbleH: bubble ? Math.round(bubble.getBoundingClientRect().height) : 0,
        bubbleDisplay: bubble ? getComputedStyle(bubble).display : 'none',
        badgeH: badge ? Math.round(badge.getBoundingClientRect().height) : 0,
        badgeDisplay: badge ? getComputedStyle(badge).display : null,
      };
    });
    expect(r.found, 'E10：末条 AI 行必须落 DOM').toBe(true);
    expect(r.rowEmpty, 'E10：真机形态空块行必须带行级空面戳（单点 = applyOutputFace）').toBe(true);
    expect(r.rowDisplay, 'E10：空面整行收起（行高 0，无空白气泡/无空白 footer）').toBe('none');
    expect(r.bubbleDisplay === 'none' || r.bubbleH === 0, 'E10：不得渲染可见气泡').toBe(true);
    expect(!r.badgeDisplay || r.badgeDisplay === 'none' || r.badgeH === 0, 'E10：不得渲染可见 footer').toBe(true);
  });

  test('E11 手机端（393×852，真机形态）直播腿：空块不成泡、不留 footer', async ({ page }) => {
    let wsHandle;
    await bootChat(page, {
      history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; },
      sessionKind: 'bot', viewport: { width: 393, height: 852 },
    });
    await page.waitForTimeout(900); // 手机档多一帧布局反算（safe-area / dock 位）
    await pushLiveReply(wsHandle, EMPTY_PAIR_TEXT, { isRoot: false });
    const r = await page.evaluate(probeLastAi);
    const mobile = await page.evaluate(() => ({
      w: window.innerWidth, layer: document.body.classList.contains('mobile-layer'),
    }));
    expect(mobile.w, 'E11：必须是真机手机档视口').toBe(393);
    assertNoVisibleReply(r, `E11 手机档空块（mobile-layer=${mobile.layer}）`);
  });

  test('E12 负控：非根 bot 会话（agentName≠Nebula）零块裸文本 ⇒ 照常可见（安全边界）', async ({ page }) => {
    let wsHandle;
    await bootChat(page, {
      history: historyFixture(4, { lastRole: 'user' }), onWsRoute: ws => { wsHandle = ws; },
      sessionKind: 'bot', agentName: 'Mashiro',
    });
    await page.waitForTimeout(600);
    await pushLiveReply(wsHandle, NONROOT_TEXT, { isRoot: false });
    const r = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#chat .row.ai'));
      const row = rows[rows.length - 1];
      if (!row) return { found: false };
      const all = Array.from(row.querySelectorAll('.bubble.ai'));
      const visible = all.find(b => getComputedStyle(b).display !== 'none') || all[0];
      const badge = row.querySelector(':scope > .duration-badge');
      return {
        found: true,
        text: all.map(b => (b.textContent || '').trim()).join(' '),
        zero: all.some(b => b.hasAttribute('data-nf-zero-output')),
        empty: all.some(b => b.hasAttribute('data-nf-empty-output') || b.hasAttribute('data-nf-empty-row')),
        rowEmpty: row.hasAttribute('data-nf-empty-row'),
        bubbleH: visible ? Math.round(visible.getBoundingClientRect().height) : 0,
        bubbleDisplay: visible ? getComputedStyle(visible).display : 'none',
        badgeH: badge ? Math.round(badge.getBoundingClientRect().height) : 0,
        badgeDisplay: badge ? getComputedStyle(badge).display : null,
      };
    });
    expect(r.found, 'E12：末条 AI 行必须落 DOM').toBe(true);
    expect(r.text, 'E12：非根会话的裸文本绝不能被纪律面吞掉').toContain('照常可见');
    expect(r.zero, 'E12：非根回复不得折进角标').toBe(false);
    expect(r.empty || r.rowEmpty, 'E12：非根回复不得被当空面收起').toBe(false);
    expect(r.bubbleDisplay !== 'none' && r.bubbleH >= 6, `E12：非根回复必须可见（${JSON.stringify(r)}）`).toBe(true);
    // 有正文的会话回复照旧带 footer（footer-leak 口径只收「无回复内容」的行）
    expect(r.badgeH >= 6 || r.badgeDisplay === null, 'E12：有正文的回复照常带 footer').toBe(true);
  });

  // ═══════════════ 跨批回归守卫（#4716 实测 b0/b1/xsession 命中矩形高度 0）═══════════
  // 一批的会话身份兜底让**无 `<report>` 块的纯文本存量行**落入零块折叠；而这些行既无
  // `terminal` 也无 `durationMs` ⇒ 没有角标可展开 ⇒ 折起来正文无处可开、行高恒 0
  // （搜索高亮/定位的几何判据全灭）。二批口径：零块折叠只对「有角标可展开的终态行」
  // 生效，存量纯文本行照常全显（outputTag 头注「无 report 块的旧内容照常全显」）。
  test('E13 历史腿（跨批回归守卫）：无 terminal/无 duration 的纯文本根会话行照常可见', async ({ page }) => {
    const now = Date.now();
    const history = [
      ...historyFixture(4, { lastRole: 'user' }),
      { type: 'ai', text: '纯文本存量回复（无 report 块、无 terminal、无 duration）', timestamp: now - 5000 },
    ];
    await bootChat(page, { history });
    await page.waitForTimeout(800);
    const r = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#chat .row.ai'));
      const row = rows[rows.length - 1];
      if (!row) return { found: false };
      const all = Array.from(row.querySelectorAll('.bubble.ai'));
      const visible = all.find(b => getComputedStyle(b).display !== 'none') || all[0];
      return {
        found: true,
        rowH: Math.round(row.getBoundingClientRect().height),
        text: all.map(b => (b.textContent || '').trim()).join(' '),
        zeroStamped: all.some(b => b.hasAttribute('data-nf-zero-output')),
        bubbleH: visible ? Math.round(visible.getBoundingClientRect().height) : 0,
        bubbleDisplay: visible ? getComputedStyle(visible).display : 'none',
      };
    });
    expect(r.found, 'E13：末条 AI 行必须落 DOM').toBe(true);
    expect(r.text, 'E13：纯文本存量行必须照常可见（不吞历史消息）').toContain('纯文本存量回复');
    expect(r.zeroStamped, 'E13：无角标可展开的行不得打零块戳').toBe(false);
    expect(r.rowH, `E13：行高必须 > 0（搜索命中矩形/定位腿的几何前提，${JSON.stringify(r)}）`).toBeGreaterThan(0);
    expect(r.bubbleDisplay !== 'none' && r.bubbleH >= 6, 'E13：气泡必须可见').toBe(true);
  });
});
