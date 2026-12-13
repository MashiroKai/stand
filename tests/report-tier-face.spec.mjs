// report-tier-face.spec.mjs — report 块可见面回归（temp 面同口径 + 后台腿回滚形态）。
//
// 沿革：等级泄露修复批（2026-12-11）建 R1–R4；作者 2026-12-14 回滚令撤其后台腿
// （后台三处注入恢复、ChildReport.body 退回「无块/未闭合/空块 ⇒ 不产出进度件」，
// 见 ChildReportSpec），本 spec 同步翻回。🔴 2026-12-14 作者裁定（temp 会话内点选）：
// **temp 的显示面与根会话完全同口径**——本批 R1/R2 翻转为同口径判。🔴 同日真机形态批
// （验收退回单 #4754）：R1/R2 的 temp 会话行 = **真机形态**（不带 agentName——真机
// temp 清单行只有 sessionKind:'temp'；此前夹具缺省 agentName='Nebula' 把 temp 建模成
// 根会话，真机上不成立的形态被测成了绿）。判据落点 = 会话清单行：
//   R1 temp（sessionKind=temp，无 agentName）带平衡 `<report>` 块 ⇒ 只渲染块内正文：
//      块内正文可见、**块外文字不可见**、转录零裸标签（补注入后提示词与显示面同
//      等级——注入不得把标签泄漏到用户眼前）。历史行 isRoot:false（真机落盘形态：
//      stampSourceIdentity 仍排除 temp）。
//   R2 temp 零块回复 ⇒ 默认折进角标（气泡 hidden、正文留 DOM），与根会话同口径；
//      空块对整行收起。展开原语与根共用（turnGroup swapOutputFaces 读同一戳）。
//      主窗角标自 2026-12-14 主窗零块角标批起可点开（turnGroup #chat 仅零块
//      toggle）；此前为展示档不绑 toggle（F2/F4 基线红的 F2 半边）。本用例仍以
//      原语断言展开机制本体，点击链路由 footer-empty-turn F2 钉。
//   R3 后台过程腿（child-report 注入泡）载荷 = 引擎实际会送的**块内正文**（无标记）
//      ⇒ 逐字可见；「无块 ⇒ 无事件」由 ChildReportSpec（Scala 侧）钉死，前端无此
//      形态可测。
//   R4 折叠摘要 = 载荷首条有效行（回滚后摘要不再先过块内提取、无标签行特判——
//      与 2026-12-11 批改前逐字节同形）。
//
// 运行：./node_modules/.bin/playwright test tests/report-tier-face.spec.mjs --reporter=line
import { test, expect } from '@playwright/test';
import { historyFixture, bootChat } from './_chat-face-harness.mjs';

const now = Date.now();

const REPORT_TEXT = [
  '过程叙述：先读了三处调用点。',
  '<report>',
  '结论：注入面已按可见性分级，temp 面同等级可见。',
  '</report>',
  '框外补充：机器面细节不该进可见面。',
].join('\n');

const TEMP_ZERO_TEXT = 'temp 会话的零块纯文字：没有 report 块，折进角标与根会话同口径。\n第二段照常。';

const EMPTY_PAIR_TEXT = '<report></report>';

/** temp 面：一轮带块（R1）+ 一轮零块（R2）+ 一轮空块对（同根会话整行收起）。 */
function tempHistory() {
  return [
    ...historyFixture(2, { lastRole: 'user' }),
    { type: 'ai', text: REPORT_TEXT, terminal: true, durationMs: 700, model: 'stub-x', isRoot: false, timestamp: now - 20000 },
    { type: 'user', text: '继续', timestamp: now - 10000 },
    { type: 'ai', text: TEMP_ZERO_TEXT, terminal: true, durationMs: 400, model: 'stub-x', isRoot: false, timestamp: now - 5000 },
    { type: 'user', text: '收尾', timestamp: now - 4000 },
    { type: 'ai', text: EMPTY_PAIR_TEXT, terminal: true, durationMs: 300, model: 'stub-x', isRoot: false, timestamp: now - 3000 },
  ];
}

/** 后台面（delegate 过程腿形态：非 bot/temp、无 isRoot 戳）。 */
function backgroundHistory() {
  return [
    ...historyFixture(2, { lastRole: 'user' }),
    { type: 'user', text: '再来', timestamp: now - 8000 },
  ];
}

/** 页内可见面读数：行是否真正显示（CSS + hidden），以及该行所有气泡的可见文本拼接。 */
function visibleFaceOf() {
  const rows = [...document.querySelectorAll('#chat .row.ai')];
  return rows.map((row) => {
    const bubbles = [...row.querySelectorAll('.bubble')];
    const shown = bubbles.filter((b) => {
      if (b.hidden) return false;
      const cs = getComputedStyle(b);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    });
    const cs = getComputedStyle(row);
    return {
      text: row.textContent || '',
      rowShown: cs.display !== 'none',
      shownText: shown.map((b) => b.textContent || '').join('\n'),
    };
  });
}

/** 结构面向量（与时间戳无关，供 temp ↔ 根会话同口径对照）：行/气泡/脚注三层的
 *  display、hidden 与纪律戳。同一夹具跑两种会话壳 ⇒ 向量必须逐一相等。 */
function faceVectors() {
  const clip = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 30);
  const stampOf = (bubble) => {
    if (!bubble) return null;
    if (bubble.getAttribute('data-nf-output')) return 'output';
    if (bubble.getAttribute('data-nf-zero-output')) return 'zero';
    if (bubble.getAttribute('data-nf-empty-output')) return 'empty';
    return '';
  };
  return [...document.querySelectorAll('#chat .row.ai')].map((row) => {
    const bubble = row.querySelector('.bubble.ai');
    const badge = row.querySelector(':scope > .duration-badge');
    const shown = [...row.querySelectorAll('.bubble')].filter((b) => !b.hidden && getComputedStyle(b).display !== 'none');
    return {
      needle: clip(bubble ? bubble.textContent : ''),
      rowDisplay: getComputedStyle(row).display,
      // 行戳双形态（2026-12-13 修复批口径）：行侧键 + 延迟腿的气泡侧键（chat.css
      // 的 `:has(> .bubble[…])` 同款判据），两种壳下读同一口径。
      rowEmptyStamp: row.hasAttribute('data-nf-empty-row') || !!row.querySelector('.bubble[data-nf-empty-row]'),
      rowZeroStamp: row.hasAttribute('data-nf-zero-row') || !!row.querySelector('.bubble[data-nf-zero-row]'),
      bubbleStamp: stampOf(bubble),
      bubbleHidden: bubble ? bubble.hidden : null,
      bubbleDisplay: bubble ? getComputedStyle(bubble).display : null,
      footerDisplay: badge ? getComputedStyle(badge).display : null,
      visibleText: clip(shown.map((b) => b.textContent || '').join('|')),
    };
  });
}

test.describe('report 块可见面：temp 同口径（作者裁定 2026-12-14）+ 后台过程腿回滚形态', () => {
  test('R1/R2：temp 带块只显块内正文（块外不可见）；零块折进角标；空块对整行收起', async ({ page, browser }) => {
    await bootChat(page, { history: tempHistory(), sessionKind: 'temp' });
    await page.waitForTimeout(500);
    // 🔴 真机形态守卫（#4754 验收退回单）：temp 会话行必须**不带 agentName**——
    // 夹具若漂回根形态（行上重新出现 agentName='Nebula'），本批 R1/R2 会经
    // isRootAgentSession 路判真而假绿，真机（只有 sessionKind='temp' 可用）复发。
    const rowShape = await page.evaluate(async () => {
      const st = (await import('/js/state.js')).default;
      const meta = (st.sessions || []).find((s) => s && s.id === st.activeSessionId) || {};
      return { agentName: meta.agentName === undefined ? null : meta.agentName, sessionKind: meta.sessionKind || null };
    });
    expect(rowShape.agentName, 'temp 会话行不带 agentName（真机形态，防夹具漂回根形态假绿）').toBeNull();
    expect(rowShape.sessionKind, 'temp 会话行 sessionKind=temp').toBe('temp');
    const faces = await page.evaluate(visibleFaceOf);
    const block = faces.find((f) => f.text.includes('注入面已按可见性分级'));
    const zero = faces.find((f) => f.text.includes('temp 会话的零块纯文字'));
    const allText = await page.evaluate(() => document.getElementById('chat').textContent || '');
    // R1 带块轮：可见面 = 块内正文；块外两行（框外思考/收尾）不可见；零裸标签。
    expect(block, '带块轮存在').toBeTruthy();
    expect(block.shownText, 'temp 面块内正文可见').toContain('注入面已按可见性分级');
    expect(block.shownText, '块外首行不可见（只显块内正文）').not.toContain('先读了三处调用点');
    expect(block.shownText, '块外尾行不可见（折进角标族）').not.toContain('机器面细节不该进可见面');
    expect(/<\/?report>/.test(block.shownText), 'temp 可见面零裸标签').toBe(false);
    expect(/<\/?report>/.test(allText), '整个 temp 转录零裸标签').toBe(false);
    // R2 零块轮：默认折叠（气泡 hidden、正文留 DOM），不再全文可见。
    expect(zero, '零块轮存在').toBeTruthy();
    expect(zero.shownText, '零块回复默认折叠（正文不可见，不空泡直出）').not.toContain('第二段照常');
    const zeroDom = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#chat .row.ai')];
      const row = rows.find((r) => (r.textContent || '').includes('temp 会话的零块纯文字'));
      if (!row) return null;
      const bubble = row.querySelector('.bubble.ai');
      return {
        stamped: !!bubble && bubble.hasAttribute('data-nf-zero-output'),
        hidden: !!bubble && bubble.hidden === true,
        textInDom: !!bubble && (bubble.textContent || '').includes('第二段照常'),
        rowDisplay: getComputedStyle(row).display,
      };
    });
    expect(zeroDom.stamped, '零块行盖零块戳（与根会话同戳）').toBe(true);
    expect(zeroDom.hidden, '零块气泡默认 hidden（折进角标）').toBe(true);
    expect(zeroDom.textInDom, '正文保留在 DOM（不吞内容）').toBe(true);
    // 角标可展开：展开原语与根会话共用（turnGroup swapOutputFaces 读同一戳）。
    const expandSwap = await page.evaluate(async () => {
      const { setZeroBlockExpanded } = await import('./js/outputTag.js');
      const rows = [...document.querySelectorAll('#chat .row.ai')];
      const row = rows.find((r) => (r.textContent || '').includes('temp 会话的零块纯文字'));
      const bubble = row && row.querySelector('.bubble.ai[data-nf-zero-output]');
      if (!bubble) return null;
      setZeroBlockExpanded(bubble, true);
      const expandedText = (bubble.textContent || '').includes('第二段照常') && !bubble.hidden;
      setZeroBlockExpanded(bubble, false);
      const refolded = bubble.hidden === true;
      return { expandedText, refolded };
    });
    expect(expandSwap, '展开原语可用').toBeTruthy();
    expect(expandSwap.expandedText, '角标展开 ⇒ 全文可见').toBe(true);
    expect(expandSwap.refolded, '收回 ⇒ 重新折叠').toBe(true);
    // 空块对：整行收起（同根会话）。
    const emptyRow = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#chat .row.ai')];
      const row = rows[rows.length - 1];
      const bubble = row && row.querySelector('.bubble.ai');
      return {
        emptyStamp: !!bubble && bubble.hasAttribute('data-nf-empty-output'),
        rowEmptyStamp: !!(row && (row.hasAttribute('data-nf-empty-row') || row.querySelector('.bubble[data-nf-empty-row]'))),
        rowDisplay: row ? getComputedStyle(row).display : null,
      };
    });
    expect(emptyRow.emptyStamp, '空块对盖空面戳').toBe(true);
    expect(emptyRow.rowEmptyStamp, '空块对盖行级收起戳').toBe(true);
    expect(emptyRow.rowDisplay, '空块对整行收起（同根会话）').toBe('none');

    // 同口径对照：同一夹具在根会话壳（无 sessionKind、显式 agentName='Nebula'——
    // 真机形态批起根会话用例显式带根身份，不再吃 harness 缺省）下跑出的结构面向量
    // 逐一相等。
    const rootPage = await browser.newPage();
    await bootChat(rootPage, { history: tempHistory(), agentName: 'Nebula' });
    await rootPage.waitForTimeout(500);
    const tempVectors = await page.evaluate(faceVectors);
    const rootVectors = await rootPage.evaluate(faceVectors);
    await rootPage.close();
    expect(tempVectors.length, '两壳行数一致').toBe(rootVectors.length);
    expect(tempVectors, 'temp 与根会话结构面向量逐一相等（同口径）').toEqual(rootVectors);
  });

  test('R3/R4：后台过程腿（注入泡）按块语义——引擎只投块内正文；摘要 = 首条有效行', async ({ page }) => {
    await bootChat(page, { history: backgroundHistory() });
    await page.waitForTimeout(400);
    // 真实过程腿 = child-report 进度事件被父会话以**注入泡**呈现（MailboxDrain
    // visibility → emitInjectedUserEvent → renderInjectedBubble）。回滚后引擎形态：
    // 平衡块 ⇒ 只投块内正文（标记已摘）；无块 ⇒ 不产出事件（ChildReportSpec 钉死，
    // 前端不存在「无块全文」形态）。这里驱动同一构造点，喂引擎实际会送的载荷。
    await page.evaluate(async () => {
      const chat = await import('./js/chat.js');
      chat.renderInjectedBubble('自选包裹的块内正文', 'child-report', Date.now(), 'progress');
    });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#chat .row')];
      const rowOf = (needle) => rows.find((row) => (row.textContent || '').includes(needle)) || null;
      const faceOf = (row) => {
        if (!row) return { shown: '', summary: null };
        const body = row.querySelector('.injected-content') || row.querySelector('.bubble');
        const summary = row.querySelector('.nf-inject-summary');
        return {
          shown: body ? body.textContent || '' : '',
          summary: summary ? summary.textContent || '' : null,
        };
      };
      return { wrapped: faceOf(rowOf('自选包裹的块内正文')) };
    });
    expect(r.wrapped.shown, '引擎形态载荷（块内正文）逐字可见').toContain('自选包裹的块内正文');
    expect(/<\/?report>/.test(r.wrapped.shown), '后台过程面零裸标签（引擎已摘标记）').toBe(false);
    expect(r.wrapped.summary, '折叠摘要存在').toBeTruthy();
    expect(r.wrapped.summary, '摘要 = 载荷首条有效行（回滚后不再先过块内提取）').toContain('自选包裹的块内正文');
  });
});
