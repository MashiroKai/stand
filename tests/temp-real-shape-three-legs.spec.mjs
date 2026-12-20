// temp-real-shape-three-legs.spec.mjs — 真机形态 temp 的「在飞切回腿」回归
// （原 #4754 三条腿批；retire-report-block PR B 重写：report 块 / isRoot 帧戳 /
//  sessionTextIdentity / isRootAgentSession 判据整体退役，本文件只保留仍有效的
//  「在飞切回思考行不掀开」续令缺陷修复回归）。
//
// 🔴 2026-12-14 续令缺陷修复回归（作者令：在飞 temp/根会话切走再切回漏灰色「思考
//   过程」气泡）：种 sessionThinkingBuffers + busy 后走 resetChatForActiveSession
//   切回，过程不可见档下 `.row.ai.thinking-row` 在 temp 壳 / bot 壳（根会话真机
//   形态）/ 无壳根会话三形态都必须保持隐藏（botMode.css 壳复原档 2026-12-14 续令
//   起豁 `:not(.thinking-row)`，不得用 `display:flex !important` 掀开 chat.css 的
//   过程行门控）；过程可见档（夹具显式 processVisible，不靠缺省档）思考行照常可见
//   （不误伤）。
//
// PR B（design §5）：过程行显隐开关的 class 由 `nf-hide-main-process` 改名为
// `nf-hide-main-process`；AI 行的 `isRoot` 帧戳已删（不再种 sessionTextIdentity）。
//
// 运行：./node_modules/.bin/playwright test tests/temp-real-shape-three-legs.spec.mjs --reporter=line
import { test, expect } from '@playwright/test';
import { bootChat, historyFixture } from './_chat-face-harness.mjs';

test.describe('真机形态 temp：在飞切回腿（思考行过程门控）', () => {
  const THINKING_BUF = '在飞思考缓冲：temp 会话正在思考时切走再切回，思考过程文本按过程行门控裁剪。';
  const TEXT_BUF = '在飞已流出的部分正文。';

  /** 弹窗重放腿种思考缓冲后的思考行读数（每例全新页面；historyReplies:1 让 tracked
   *  getHistory 无回帧，缓冲行得以存活到读数）。 */
  async function runSwitchBackThinkingCase(browser, { sessionKind, agentName, processVisible } = {}) {
    const page = await browser.newPage();
    await bootChat(page, { history: historyFixture(2, { lastRole: 'user' }), sessionKind, agentName, historyReplies: 1, processVisible });
    const out = await page.evaluate(async ({ thinking, text }) => {
      const st = (await import('/js/state.js')).default;
      const sid = st.activeSessionId;
      st.busySessionIds.add(sid); // 在飞态：正在思考
      st.sessionThinkingBuffers[sid] = thinking;
      st.sessionTexts[sid] = text;
      const { resetChatForActiveSession } = await import('/js/sidebar.js');
      resetChatForActiveSession();
      await new Promise((r) => setTimeout(r, 250));
      const row = document.querySelector('#chat .row.ai.thinking-row');
      return {
        found: !!row,
        rowDisplay: row ? getComputedStyle(row).display : null,
        textInDom: !!row && (row.textContent || '').includes('思考缓冲'),
        hidingTier: document.documentElement.classList.contains('nf-hide-main-process'),
      };
    }, { thinking: THINKING_BUF, text: TEXT_BUF });
    await page.close();
    return out;
  }

  test('在飞切回腿：思考行过程不可见档保持隐藏（temp/bot 壳复原档不掀开）；过程可见档照常（续令缺陷修复回归）', async ({ browser }) => {
    // temp 壳（作者报障现场：真机 temp 会话在飞切回漏灰泡）。
    const temp = await runSwitchBackThinkingCase(browser, { sessionKind: 'temp' });
    expect(temp.found, 'temp 在飞切回后思考行在 DOM（重放腿照建，内容不吞）').toBe(true);
    expect(temp.textInDom, '思考缓冲文本保留在 DOM（不吞内容）').toBe(true);
    expect(temp.hidingTier, '缺省 = 过程不可见档（nf-hide-main-process 在）').toBe(true);
    expect(temp.rowDisplay, 'temp 壳：过程不可见档思考行保持隐藏（botMode 复原档不再掀开——续令缺陷修复）').toBe('none');

    // 根会话真机形态 = bot-default 绑定会话（bot 壳 + 根身份，同报障现场第二腿）。
    const botRoot = await runSwitchBackThinkingCase(browser, { sessionKind: 'bot' });
    expect(botRoot.found, 'bot 壳（根会话真机形态）切回后思考行在 DOM').toBe(true);
    expect(botRoot.rowDisplay, 'bot 壳：过程不可见档思考行保持隐藏（同修复）').toBe('none');

    // 无壳根会话（chat.css 过程行门控直读，无 botMode 介入）：同口径零回归。
    const plainRoot = await runSwitchBackThinkingCase(browser, { agentName: 'Nebula' });
    expect(plainRoot.found, '无壳根会话切回后思考行在 DOM').toBe(true);
    expect(plainRoot.rowDisplay, '无壳根会话：过程不可见档思考行隐藏（chat.css 门控）').toBe('none');

    // 不误伤：过程可见档（夹具显式 processVisible=true，作者令不靠缺省档）思考行
    // 照常可见——行级不隐藏（思考内容的折叠交互是既有机制，不在本断言面）。
    const pvTemp = await runSwitchBackThinkingCase(browser, { sessionKind: 'temp', processVisible: true });
    expect(pvTemp.found, '过程可见档切回后思考行在 DOM').toBe(true);
    expect(pvTemp.hidingTier, '过程可见档页面不带 nf-hide-main-process').toBe(false);
    expect(pvTemp.rowDisplay, '过程可见档思考行照常可见（行级不隐藏，不误伤）').not.toBe('none');
  });
});
