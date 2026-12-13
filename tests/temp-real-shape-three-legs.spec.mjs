// temp-real-shape-three-legs.spec.mjs — 真机形态 temp 的三条腿回归（#4754 验收退回单，
// 真机形态批 2026-12-14）。
//
// 背景：temp 显示面同口径批（#4754 合并提交 5be2ea19）落地后，夹具缺省把 temp 会话行
// 建模成根 Agent 会话（agentName='Nebula'），判据走 isRootAgentSession 路判真 ⇒ 全绿；
// 真机 temp 清单行**无 agentName**（_index.json 实测 127 条 temp 行 0 条带）、落盘行戳
// 恒 false（AgentActor.stampSourceIdentity 仍排除 temp）⇒ 两条身份路全不成立，验收
// 实机打回。本 spec 钉死**真机形态**（会话行只有 sessionKind:'temp' 可用）在三条腿上
// 的行为，夹具一旦漂回根形态即红（行形状守卫）：
//   · 初始历史渲染腿   persistence.js（bootChat 的 historyPage 落地）；
//   · 在飞腿           chat/historyReplay.js replayHistoryPageInitialLoad（重连重放；
//                      busy+primary 分支 = 「只复原缓冲不渲染可见面」，可见流式面由
//                      appendAiText 的同一判据单点接管——直播腿由
//                      temp-session-footer-consistency 的实时流用例钉）；
//   · 弹窗重放腿       sidebar.js resetChatForActiveSession（会话切换重放，缓存命中
//                      时内部走同一条 replayHistoryPageInitialLoad）。
// 三条腿共用同一判据单点 outputTag.isReportDisciplineFace（tempSession 分量读清单行，
// rootName.isTempSessionRow）。
//
// 负控（改动不得带偏的会话种类）：
//   · 非根 bot 会话（sessionKind='bot'，agentName='TestBot'）⇒ 自由面（botMode.css
//     壳复原档：原文泡恒显——真机会话 bot 壳的既有一档，本批未动），含「主窗 DOM 壳
//     误写 temp」的对抗态（判据必须只读清单行，不读 DOM）；
//   · 无壳无身份会话（无 sessionKind、无 agentName）⇒ 判据两路全假（零戳、零面戳、
//     气泡不折）；缺省「隐藏过程文本」显示档对其的显隐裁剪是 2026-11-22 分级档的
//     既有行为，与本批无关。
// 根会话（agentName='Nebula'）不回归由 report-tier-face R1/R2 同口径对照与
// zero-report-visibility / footer-empty-turn 存量族承担。
//
// 隔离纪律：每例（每条腿 × 每种身份）**全新页面**——sessionTexts / pendingRestore 与
// 已渲染行都是页面级状态，跨例残留会让 needle 命中旧气泡（output-tag.spec R9 同款）。
//
// 运行：./node_modules/.bin/playwright test tests/temp-real-shape-three-legs.spec.mjs --reporter=line
import { test, expect } from '@playwright/test';
import { bootChat, historyFixture } from './_chat-face-harness.mjs';

const now = Date.now();

const BLOCK_TEXT = [
  '过程叙述：块外第一行，按规格不可见。',
  '<report>',
  '结论：三条腿块内正文。',
  '</report>',
  '框外补充：块外第二行，按规格不可见。',
].join('\n');

const ZERO_TEXT = '零块纯文字第一段。\n第二段照常。';

/** 真机落盘形态的历史：带块轮 + 零块轮，行戳 isRoot:false（真机 temp 恒 false）。 */
function realShapeHistory() {
  return [
    ...historyFixture(2, { lastRole: 'user' }),
    { type: 'ai', text: BLOCK_TEXT, terminal: true, durationMs: 700, model: 'stub-x', isRoot: false, timestamp: now - 20000 },
    { type: 'user', text: '继续', timestamp: now - 10000 },
    { type: 'ai', text: ZERO_TEXT, terminal: true, durationMs: 400, model: 'stub-x', isRoot: false, timestamp: now - 5000 },
  ];
}

/** 真机形态守卫：会话清单行必须无 agentName 且 sessionKind=temp（漂移即红）。 */
async function assertRealShapeRow(page) {
  const row = await page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    const meta = (st.sessions || []).find((s) => s && s.id === st.activeSessionId) || {};
    return { hasAgentName: 'agentName' in meta, sessionKind: meta.sessionKind || null };
  });
  expect(row.hasAgentName, 'temp 会话行不带 agentName 键（真机形态，防夹具漂回根形态假绿）').toBe(false);
  expect(row.sessionKind, 'temp 会话行 sessionKind=temp（真机唯一身份事实）').toBe('temp');
}

/** 初始渲染腿读数：三轮真机历史的可见面（判据戳 + 可见性）。 */
function initialLegFace() {
  const rows = [...document.querySelectorAll('#chat .row.ai')];
  const rowOf = (needle) => rows.find((r) => (r.textContent || '').includes(needle)) || null;
  const faceOf = (row) => {
    if (!row) return null;
    const bubble = row.querySelector('.bubble.ai');
    const shown = [...row.querySelectorAll('.bubble')].filter((b) => !b.hidden && getComputedStyle(b).display !== 'none');
    return {
      rowDisplay: getComputedStyle(row).display,
      shownText: shown.map((b) => b.textContent || '').join('|'),
      bubbleHidden: bubble ? bubble.hidden : null,
      zeroStamped: !!bubble && bubble.hasAttribute('data-nf-zero-output'),
      faced: !!bubble && bubble.dataset.nfOutput === '1',
    };
  };
  return {
    block: faceOf(rowOf('三条腿块内正文')),
    zero: faceOf(rowOf('零块纯文字第一段')),
    zeroTextInDom: (() => {
      const row = rowOf('零块纯文字第一段');
      const bubble = row && row.querySelector('.bubble.ai');
      return !!bubble && (bubble.textContent || '').includes('第二段照常');
    })(),
  };
}

/** 在飞 / 弹窗重放腿（每例全新页面）：种入「服务端会写的状态形状」（戳恒 false =
 *  真机 temp 形态）再调**真实**重放函数；读**末条 AI 行**（busy+primary 分支只复原
 *  缓冲不渲染可见面，气泡为空是契约形态，needle 扫描会漏）。
 *  `domKindOverride`：对抗态注入——把主窗 `#main[data-session-kind]` 误写成别的壳，
 *  面必须不翻（判据只读清单行）。 */
async function runReplayLegCase(browser, { sessionKind, agentName, leg, busy, text, domKindOverride } = {}) {
  const page = await browser.newPage();
  // historyReplies: 1 —— 只应答 boot 的那次 getHistory；弹窗腿 resetChatForActiveSession
  // 随后的 tracked getHistory 无回帧（对账悬着不重渲），刚渲染的缓冲行得以存活到读数。
  await bootChat(page, { history: historyFixture(2, { lastRole: 'user' }), sessionKind, agentName, historyReplies: 1 });
  const out = await page.evaluate(async ({ leg, busy, text, domKindOverride }) => {
    const st = (await import('/js/state.js')).default;
    const sid = st.activeSessionId;
    if (busy) {
      st.busySessionIds.add(sid);
      st.sessionTexts[sid] = text;
      st.sessionTextIdentity = st.sessionTextIdentity || {};
      st.sessionTextIdentity[sid] = false; // 真机戳形态：temp 帧恒 false
    } else {
      delete st.sessionTexts[sid];
      st.pendingRestore[sid] = { text, isRoot: false };
    }
    if (domKindOverride !== undefined) {
      const main = document.getElementById('main');
      if (domKindOverride === null) delete main.dataset.sessionKind;
      else main.dataset.sessionKind = domKindOverride;
    }
    const chatEl = document.getElementById('chat');
    if (leg === 'replay') {
      const { replayHistoryPageInitialLoad } = await import('/js/chat/historyReplay.js');
      const { activeView } = await import('/js/chatView.js');
      activeView.pagination.pendingInitialLoad = true;
      replayHistoryPageInitialLoad({ type: 'historyPage', sessionId: sid, messages: [], hasMore: false, offset: 0 }, activeView);
    } else {
      const { resetChatForActiveSession } = await import('/js/sidebar.js');
      resetChatForActiveSession();
    }
    await new Promise((r) => setTimeout(r, 250));
    const needle = text.includes('<report>') ? '三条腿块内正文' : '零块纯文字第一段';
    const rows = [...chatEl.querySelectorAll('.row.ai')];
    const row = rows[rows.length - 1];
    // 非纪律腿（txtRoot=false）在终相会落 nf-main 对（filtered 在前、original 在后，
    // 见 historyReplay 的 !txtRoot 分支）——读数取 original（全文泡），缺席才回落首泡。
    const b = (row && row.querySelector('.bubble.ai.nf-main-original'))
      || (row && row.querySelector('.bubble.ai:not(.thinking-bubble)'));
    if (!b) return { found: false };
    const t = b.textContent || '';
    return {
      found: true,
      showsTags: t.includes('<report>') || t.includes('</report>') || !!b.querySelector('report'),
      outside: t.includes('按规格不可见'),
      faced: b.dataset.nfOutput === '1',
      zeroStamped: b.dataset.nfZeroOutput === '1',
      hidden: b.hidden === true,
      textInDom: t.includes('第二段照常') || (b._nfZeroFull || '').includes('第二段照常'),
      rowDisplay: row ? getComputedStyle(row).display : null,
      // busy+primary 分支契约：只复原缓冲（_nfIsRoot/_nfText 给后续 live 帧用），
      // 可见面不在此腿画（finishAi / appendAiText 的同一判据单点接管）。
      bufferKept: b._nfIsRoot === true && (b._nfText || '').includes(needle),
      reportMarkLeaked: b._nfIsRoot === true && !busy,
      emptyPainted: (b.innerHTML || '') === '',
      hasCursor: !!b.querySelector('.cursor'),
      nfMainOriginal: b.classList.contains('nf-main-original'),
    };
  }, { leg, busy, text, domKindOverride: domKindOverride === undefined ? null : domKindOverride });
  await page.close();
  return out;
}

test.describe('真机形态 temp：三条腿同口径（#4754 验收退回单）', () => {
  test('初始渲染腿：带块只显块内正文、零块折进角标；bot 与无壳会话判据零污染', async ({ page, browser }) => {
    await bootChat(page, { history: realShapeHistory(), sessionKind: 'temp' });
    await page.waitForTimeout(500);
    await assertRealShapeRow(page);
    const temp = await page.evaluate(initialLegFace);

    // 带块轮：只显块内正文，块外两行不可见，零裸标签。
    expect(temp.block, '带块轮在场').toBeTruthy();
    expect(temp.block.shownText, '块内正文可见').toContain('三条腿块内正文');
    expect(temp.block.shownText, '块外首行不可见').not.toContain('按规格不可见');
    expect(temp.block.faced, '带块轮走摘除面（data-nf-output）').toBe(true);

    // 零块轮：终态行折进角标（戳 + hidden），正文留 DOM。
    expect(temp.zero, '零块轮在场').toBeTruthy();
    expect(temp.zero.zeroStamped, '零块轮盖零块戳（与根会话同戳）').toBe(true);
    expect(temp.zero.bubbleHidden, '零块气泡默认 hidden').toBe(true);
    expect(temp.zero.rowDisplay, '缺省隐藏过程文本档整行收起（同根会话）').toBe('none');
    expect(temp.zeroTextInDom, '零块正文保留在 DOM（不吞内容）').toBe(true);

    // 负控①：非根 bot 会话自由面零回归（botMode.css 壳复原档：原文泡恒显——真机
    // bot 壳既有一档，本批未动；判据两路必须全假）。
    const botPage = await browser.newPage();
    await bootChat(botPage, { history: realShapeHistory(), sessionKind: 'bot', agentName: 'TestBot' });
    await botPage.waitForTimeout(500);
    const bot = await botPage.evaluate(initialLegFace);
    expect(bot.block.shownText, 'bot 带块轮全文可见（壳复原档自由面）').toContain('按规格不可见');
    expect(bot.block.faced, 'bot 带块轮不走摘除面').toBe(false);
    expect(bot.zero.bubbleHidden, 'bot 零块轮不折叠（自由面）').toBe(false);
    expect(bot.zero.zeroStamped, 'bot 零块轮不盖零块戳').toBe(false);
    await botPage.close();

    // 负控②：无壳无身份会话（无 sessionKind、无 agentName）⇒ 判据两路全假：零戳、
    // 零面戳、气泡不折。缺省 hide 显示档对无壳行的显隐裁剪（nf-main-original 隐藏 /
    // nf-main-no-report 行收起）是 2026-11-22 分级档既有行为，不在本批断言面。
    const plainPage = await browser.newPage();
    await bootChat(plainPage, { history: realShapeHistory(), agentName: null });
    await plainPage.waitForTimeout(500);
    const plain = await plainPage.evaluate(initialLegFace);
    expect(plain.block.faced, '无壳会话带块轮不走摘除面').toBe(false);
    expect(plain.zero.zeroStamped, '无壳会话零块轮不盖零块戳').toBe(false);
    expect(plain.zero.bubbleHidden, '无壳会话零块气泡不折（无角标族语义）').toBe(false);
    await plainPage.close();
  });

  test('在飞腿（historyReplay 重连重放）：temp 报告面身份（戳 false，来自清单行）', async ({ page, browser }) => {
    await bootChat(page, { history: historyFixture(2, { lastRole: 'user' }), sessionKind: 'temp' });
    await assertRealShapeRow(page);
    await page.close();

    // 在飞（busy+primary 契约）：只复原缓冲不渲染可见面——身份戳必须已判真并落在
    // 气泡上（后续 live 帧据此沿用报告面）；可见面零泄漏（空泡、无游标、无标签）。
    const busyBlock = await runReplayLegCase(browser, { sessionKind: 'temp', leg: 'replay', busy: true, text: BLOCK_TEXT });
    expect(busyBlock.found, '在飞带块气泡行在场').toBe(true);
    expect(busyBlock.bufferKept, '在飞气泡携报告面身份（_nfIsRoot=true）与缓冲文本').toBe(true);
    expect(busyBlock.emptyPainted, '在飞可见面零泄漏（busy+primary 不在此腿画）').toBe(true);
    expect(busyBlock.showsTags, '在飞可见面零裸标签').toBe(false);
    expect(busyBlock.hasCursor, '在飞可见面无流式游标（不属于本腿）').toBe(false);

    // 收口（terminal，pendingRestore 落盘 isRoot:false）：平衡块走摘除面。
    const termBlock = await runReplayLegCase(browser, { sessionKind: 'temp', leg: 'replay', busy: false, text: BLOCK_TEXT });
    expect(termBlock.found, '收口带块气泡在场').toBe(true);
    expect(termBlock.showsTags, '收口零裸标签').toBe(false);
    expect(termBlock.outside, '收口框外不可见').toBe(false);
    expect(termBlock.faced, '收口平衡块走摘除面（data-nf-output）').toBe(true);
    expect(termBlock.nfMainOriginal, '收口不落 nf-main-original（那是非纪律腿的全文形态）').toBe(false);

    // 收口零块：折进角标（戳 + hidden），正文留 DOM——与根会话终态同口径。
    const termZero = await runReplayLegCase(browser, { sessionKind: 'temp', leg: 'replay', busy: false, text: ZERO_TEXT });
    expect(termZero.found, '收口零块气泡在场').toBe(true);
    expect(termZero.zeroStamped, '收口零块盖零块戳').toBe(true);
    expect(termZero.hidden, '收口零块折起（hidden）').toBe(true);
    expect(termZero.textInDom, '收口零块正文留 DOM').toBe(true);

    // 负控：非根 bot 同缓冲（真机戳 false）⇒ 自由面。🔴 断言锚 = 框外正文**可见** +
    // 零纪律戳——不锚「标签字面/元素在汤里」：裸 `<report>` 过 md 管线（无 report 选项）
    // 会被 sanitize 整体吞掉（既非文本也非元素），R9 负控的同款标签二态断言正因此
    // 在 output-tag 债单（#4770）里红着，本 spec 不复刻该债。
    const botTerm = await runReplayLegCase(browser, { sessionKind: 'bot', agentName: 'TestBot', leg: 'replay', busy: false, text: BLOCK_TEXT });
    expect(botTerm.found, 'bot 收口气泡在场').toBe(true);
    expect(botTerm.outside, 'bot 收口框外可见（自由面全文）').toBe(true);
    expect(botTerm.faced, 'bot 收口不走摘除面').toBe(false);
    expect(botTerm.bufferKept, 'bot 收口气泡不携报告面身份').toBe(false);
  });

  test('弹窗重放腿（sidebar 会话切换重放）：temp 报告面；判据只读清单行不受主窗 DOM 壳摆布', async ({ page, browser }) => {
    await bootChat(page, { history: historyFixture(2, { lastRole: 'user' }), sessionKind: 'temp' });
    await assertRealShapeRow(page);
    await page.close();

    // 在飞（busy+primary 契约，缓存命中走同一条重放函数）：身份已判真落气泡，可见面零泄漏。
    const busyBlock = await runReplayLegCase(browser, { sessionKind: 'temp', leg: 'sidebar', busy: true, text: BLOCK_TEXT });
    expect(busyBlock.found, '弹窗在飞带块气泡行在场').toBe(true);
    expect(busyBlock.bufferKept, '弹窗在飞气泡携报告面身份与缓冲文本').toBe(true);
    expect(busyBlock.emptyPainted, '弹窗在飞可见面零泄漏').toBe(true);
    expect(busyBlock.showsTags, '弹窗在飞可见面零裸标签').toBe(false);

    // 收口（terminal）：平衡块走摘除面；对抗态 = 主窗 DOM 壳被误写 'bot' —— 面不翻。
    const termBlock = await runReplayLegCase(browser, { sessionKind: 'temp', leg: 'sidebar', busy: false, text: BLOCK_TEXT, domKindOverride: 'bot' });
    expect(termBlock.found, '弹窗收口带块气泡在场').toBe(true);
    expect(termBlock.showsTags, '弹窗收口零裸标签').toBe(false);
    expect(termBlock.outside, '弹窗收口框外不可见').toBe(false);
    expect(termBlock.faced, '弹窗收口平衡块走摘除面').toBe(true);
    expect(termBlock.nfMainOriginal, '弹窗收口不落 nf-main-original').toBe(false);

    // 收口零块：折进角标。
    const termZero = await runReplayLegCase(browser, { sessionKind: 'temp', leg: 'sidebar', busy: false, text: ZERO_TEXT });
    expect(termZero.found, '弹窗收口零块气泡在场').toBe(true);
    expect(termZero.zeroStamped, '弹窗收口零块盖零块戳').toBe(true);
    expect(termZero.hidden, '弹窗收口零块折起').toBe(true);

    // 负控（对抗态）：非根 bot 会话重放时主窗 DOM 壳被误写 'temp' —— 判据必须仍走
    // 自由面（sessionKindOf 的 DOM-first 读会在这里产生假阳性，故判据不走它）。
    // 断言锚同上：框外可见 + 零纪律戳，不锚标签二态（#4770 债，不复刻）。
    const botTerm = await runReplayLegCase(browser, { sessionKind: 'bot', agentName: 'TestBot', leg: 'sidebar', busy: false, text: BLOCK_TEXT, domKindOverride: 'temp' });
    expect(botTerm.found, 'bot 收口气泡在场').toBe(true);
    expect(botTerm.outside, 'bot 收口框外可见（主窗壳误写 temp 不带偏）').toBe(true);
    expect(botTerm.faced, 'bot 收口不走摘除面').toBe(false);
  });
});
