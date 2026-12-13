// report-tier-face.spec.mjs — report 块可见面回归（temp 腿保留 + 后台腿回滚形态）。
//
// 沿革：等级泄露修复批（2026-12-11）建 R1–R4；作者 2026-12-14 回滚令撤其后台腿
// （后台三处注入恢复、ChildReport.body 退回「无块/未闭合/空块 ⇒ 不产出进度件」，
// 见 ChildReportSpec），本 spec 同步翻回——R1/R2（temp 面，保留批）原样保留；
// R3/R4 改按**回滚后的引擎形态**判：
//   R1 temp 临时会话（sessionKind=temp）带平衡 `<report>` 块 ⇒ 转录零裸标签
//      （补注入后提示词与显示面同等级——注入不得把标签泄漏到用户眼前），块内正文可见。
//   R2 temp 会话零块消息 ⇒ 全文可见可读（零块是合法形态，不吞、不空泡）。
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

const TEMP_ZERO_TEXT = 'temp 会话的零块纯文字：没有 report 块，也应当整段可见。\n第二段照常。';

/** temp 面：一轮带块（R1）+ 一轮零块（R2）。 */
function tempHistory() {
  return [
    ...historyFixture(2, { lastRole: 'user' }),
    { type: 'ai', text: REPORT_TEXT, terminal: true, durationMs: 700, model: 'stub-x', isRoot: false, timestamp: now - 20000 },
    { type: 'user', text: '继续', timestamp: now - 10000 },
    { type: 'ai', text: TEMP_ZERO_TEXT, terminal: true, durationMs: 400, model: 'stub-x', isRoot: false, timestamp: now - 5000 },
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

test.describe('report 块可见面：temp 补注入（保留）+ 后台过程腿回滚形态', () => {
  test('R1/R2：temp 面零裸标签、块内正文可见；零块消息全文可见', async ({ page }) => {
    await bootChat(page, { history: tempHistory(), sessionKind: 'temp' });
    await page.waitForTimeout(500);
    const faces = await page.evaluate(visibleFaceOf);
    const block = faces.find((f) => f.text.includes('注入面已按可见性分级'));
    const zero = faces.find((f) => f.text.includes('temp 会话的零块纯文字'));
    const allText = await page.evaluate(() => document.getElementById('chat').textContent || '');
    expect(block, '带块轮存在').toBeTruthy();
    expect(block.shownText, 'temp 面块内正文可见').toContain('注入面已按可见性分级');
    expect(/<\/?report>/.test(block.shownText), 'temp 可见面零裸标签').toBe(false);
    expect(/<\/?report>/.test(allText), '整个 temp 转录零裸标签').toBe(false);
    expect(zero, '零块轮存在').toBeTruthy();
    expect(zero.rowShown, 'temp 零块轮整行可见（不塌）').toBe(true);
    expect(zero.shownText, 'temp 零块消息全文可见（不吞文）').toContain('第二段照常');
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
