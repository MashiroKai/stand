// zero-report-visibility.spec.mjs — 零 report 块 root 消息可见性 + 引用原文剥块
// （2026-11-21 作者令：「你没包report块的内容 我点击展开工具过程应该要可见」；
//  「引用的内容应该去掉report块的语法 直接显示渲染后的纯文字」）。
//
// 🔴 2026-12-14 测试债对齐批（#4770 + Z1–Z4 合成一单）：夹具真机形态对齐。
//   基线红 = Z4（noZero false）——夹具被 harness 缺省 agentName='Nebula' 毒化：
//   「非 root」被建模成根会话里的一行行戳，而纪律面判据 2026-12-13 二批起读
//   **会话身份**（> 帧戳，outputTag.isReportDisciplineFace 单点；tempSession 路
//   2026-12-14 三批并入，合并提交 4365d179 已在 feat/base）——根会话里的行戳
//   false 被身份纠正，零块照样折进角标，Z4 的「非 root 自由面」前提不成立。
//   对齐改法：
//   · Z1–Z3（root 面）：根会话用例**显式**带 agentName:'Nebula'（不吃 harness
//     缺省；_chat-face-harness 头注同款纪律）+ 真机形态行守卫；历史行戳翻真机
//     落盘形态 isRoot:false（AgentActor.stampSourceIdentity 不落盘、实拍根会话
//     行恒 false）——行戳错否被会话身份纠正，正是二批要修的症状回归钉。
//   · Z4（非根面）：独立 boot = 非根 bot 真机形态（清单行 sessionKind:'bot' +
//     agentName:'TestBot'，非根非 temp ⇒ 判据②只有明示戳 true 才纪律面 ⇒ 自由
//     面）；botMode 壳复原档（真机 bot 壳既有一档，本批未动）下原文泡恒显。
//     守卫 = 会话清单行形状断言（#4771「夹具漂回根形态即红」思路：行上身份事实
//     漂移即红，不靠行为断言间接兜）。
//   · 无壳无身份非根形态由 temp-real-shape-three-legs 负控②钉（同判据②），
//     本 spec 不复刻；temp 同口径由 report-tier-face R1/R2 钉。
//
// 🔴 2026-12-14 续令口径修订（作者两项裁定联动）：
//   · 零块角标隐藏档口径：设置「过程不可见」时零块角标也不出现——hiding 档下
//     turn-header 一律隐藏（chat.css 撤 2026-12-14 早批的零块豁免），展开入口
//     只在过程可见档可用。Z2/Z6 的「hiding 档角标可见/可点/展开见原文」断言
//     改钉：hiding 档角标随档收起（DOM 在、display:none），原文入口放到过程
//     可见档验证（夹具显式 processVisible=true，不靠缺省档）。
//   · botMode 壳复原档续令起豁 `:not(.thinking-row)`（在飞切回漏灰泡缺陷修复）：
//     Z4 夹具无思考行、零块自由面本就不立角标 ⇒ 不受两项裁定影响，断言不动。
//
// 判据（文本/几何读数，真浏览器 + 真模块图，经 _chat-face-harness.mjs）：
//   Z1 root 零块纯文字轮：折进角标（气泡 hidden、零高度），内容保留 DOM（不吞）。
//   Z2 hiding 档零块轮：角标随档收起（turn-header display:none 不出现）+ 整行收起；
//     Z2′ 过程可见档：角标可见，展开见原文（raw pre），收回折进。
//   Z3 对照：有块 root 轮正常态仍只显块内（零回归）。
//   Z4 非根 bot 会话零块：不盖戳、不折叠、逐字可见（判据②自由面）。
//   Z5 引用原文剥块（展示面）：有块 ⇒ 摘要为块内纯文字；无块 ⇒ 原文；存储原文不动。
//   Z6 无过程行的零块轮：hiding 档同样随档收起（不立可见角标）；过程可见档
//     照常立角标并展开见原文。
//
// 运行：./node_modules/.bin/playwright test tests/zero-report-visibility.spec.mjs --reporter=line
// 截图：ZERO_SHOT_DIR=<绝对目录>（缺省不落盘）。

import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { bootChat, historyFixture } from './_chat-face-harness.mjs';

const ZERO_TEXT = '这一轮没有包 report 块：纯文字回复，应当整段可见，一个字不摘。\n第二段同样是普通说明。';
const REPORT_TEXT = [
  '过程叙述：先看了链路。',
  '<report>',
  '结论：登录缓存失效已修复。',
  '</report>',
  '框外补充：机器面细节不应出现在正常态。',
].join('\n');
const ZERO_SEL = '#chat .bubble.ai[data-nf-zero-output="1"]';

function history() {
  // 真机落盘形态：行戳 isRoot:false（2026-12-13 二批实拍；纪律面判据读会话身份，
  // 根会话 = 清单行 agentName:'Nebula'，见 bootChat 调用处显式根身份）。
  const base = historyFixture(4, { lastRole: 'user' });
  const now = Date.now();
  return [
    ...base,
    { type: 'ai', text: ZERO_TEXT, thinking: '零块轮的过程思考（有过程行 ⇒ 角标立）', terminal: true, durationMs: 900, model: 'stub-x', isRoot: false, timestamp: now - 30000 },
    { type: 'user', text: '继续', timestamp: now - 20000 },
    { type: 'ai', text: REPORT_TEXT, terminal: true, durationMs: 700, model: 'stub-x', isRoot: false, timestamp: now - 10000 },
  ];
}

/** Z4 独立夹具：非根 bot 会话的零块轮（行戳 false = 真机非根形态）。 */
function botHistory() {
  const base = historyFixture(2, { lastRole: 'user' });
  const now = Date.now();
  return [
    ...base,
    { type: 'ai', text: ZERO_TEXT, terminal: true, durationMs: 900, model: 'stub-x', isRoot: false, timestamp: now - 30000 },
  ];
}

async function shot(page, name) {
  const dir = process.env.ZERO_SHOT_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: false });
}

/** 会话清单行形状守卫（#4771「夹具漂回根形态即红」思路）：读 state.sessions
 *  清单行的身份事实，与期望逐键比对——漂移即红，不靠行为断言间接兜。 */
async function assertSessionRowShape(page, want) {
  const row = await page.evaluate(async () => {
    const st = (await import('/js/state.js')).default;
    const meta = (st.sessions || []).find((s) => s && s.id === st.activeSessionId) || {};
    return {
      hasAgentName: 'agentName' in meta,
      agentName: meta.agentName === undefined ? null : String(meta.agentName),
      sessionKind: meta.sessionKind === undefined ? null : String(meta.sessionKind),
    };
  });
  expect(row.agentName, `会话清单行 agentName = ${want.agentName}（真机形态守卫）`).toBe(want.agentName);
  expect(row.sessionKind, `会话清单行 sessionKind = ${want.sessionKind}（真机形态守卫）`).toBe(want.sessionKind);
  if (want.agentName === null) {
    expect(row.hasAgentName, 'temp/无壳会话行不带 agentName 键（真机形态）').toBe(false);
  }
}

// 点击包住某气泡的那一轮的 turn-header：从气泡向前扫描最近的 header。
const clickTurnHeaderOf = (s) => {
  const b = document.querySelector(s);
  if (!b) return false;
  let cur = b;
  while (cur && cur.id !== 'chat') {
    let sib = cur.previousElementSibling;
    while (sib) {
      if (sib.classList && sib.classList.contains('turn-header')) { sib.click(); return true; }
      sib = sib.previousElementSibling;
    }
    cur = cur.parentElement;
  }
  return false;
};

test.describe('零块 root 可见性 + 引用剥块', () => {
  test('Z1–Z3：root 零块折进角标、hiding 档角标随档收起；report 块轮不回归（真机落盘行戳，身份=清单行）', async ({ page }) => {
    // 根会话身份显式带（_chat-face-harness 头注：根会话用例请显式带 'Nebula'，
    // 不吃缺省——缺省漂移由守卫兜）。
    await bootChat(page, { history: history(), agentName: 'Nebula' });
    await assertSessionRowShape(page, { agentName: 'Nebula', sessionKind: null });
    await page.waitForTimeout(600);

    // Z1（裁定 C 2026-11-22 + 2026-12-14 temp 同口径三批）：零块 root 过程叙述
    // 默认折进角标 ⇒ 气泡 hidden、不占高度；内容保留在 DOM。行戳 isRoot:false
    // 不削弱面（判据①会话身份 > 帧戳）。
    const z1 = await page.evaluate(() => {
      const zero = document.querySelector('#chat .bubble.ai[data-nf-zero-output="1"]');
      const row = zero ? zero.closest('.row') : null;
      return {
        found: !!zero,
        folded: !!zero && zero.hidden === true && zero.getBoundingClientRect().height === 0,
        kept: !!zero && zero.textContent.includes('一个字不摘') && zero.textContent.includes('第二段'),
        tagsAbsent: !!zero && !zero.textContent.includes('<report>'),
        rowDisplay: row ? getComputedStyle(row).display : null,
      };
    });
    expect(z1.found, 'root 零块气泡盖零块戳').toBe(true);
    expect(z1.folded, 'root 零块过程叙述默认折进角标（hidden，零高度）').toBe(true);
    expect(z1.kept, '折叠不丢内容（DOM 保留全文）').toBe(true);
    expect(z1.rowDisplay, 'hiding 档零块行整行收起').toBe('none');
    await shot(page, 'z1-zero-folded');

    // Z2（续令 2026-12-14 隐藏档口径）：hiding 档零块轮不立角标可见面——
    // turn-header 一律 display:none（角标盖章仍在 DOM，可见性归 chat.css 单点）；
    // 展开入口随档收起，原文交互挪到过程可见档（Z2′）。
    const z2 = await page.evaluate((sel) => {
      const b = document.querySelector(sel);
      if (!b) return { hdrFound: false };
      const hdr = (() => {
        let cur = b;
        while (cur && cur.id !== 'chat') {
          let sib = cur.previousElementSibling;
          while (sib) {
            if (sib.classList && sib.classList.contains('turn-header')) return sib;
            sib = sib.previousElementSibling;
          }
          cur = cur.parentElement;
        }
        return null;
      })();
      return {
        hdrFound: !!hdr,
        stamped: !!hdr && hdr.dataset.nfZeroBadge === '1',
        hidden: !!hdr && getComputedStyle(hdr).display === 'none',
      };
    }, ZERO_SEL);
    expect(z2.hdrFound, '零块轮 turn-header 在 DOM（盖章与绑定无档依赖，续令不动 JS）').toBe(true);
    expect(z2.stamped, '角标携 nf-zero-badge 标（盖章保留）').toBe(true);
    expect(z2.hidden, 'hiding 档角标随档收起（display:none，不出现——续令隐藏档口径）').toBe(true);

    // Z3：有块 root 轮正常态只显块内（零回归）。
    const z3 = await page.evaluate(() => {
      const b = [...document.querySelectorAll('#chat .bubble.ai[data-nf-output]')].find((x) => x.textContent.includes('登录缓存'));
      return { found: !!b, outerHidden: !!b && !b.textContent.includes('机器面细节'), tagsAbsent: !!b && !b.textContent.includes('<report>') };
    });
    expect(z3.found, '有块 root 气泡盖块面戳').toBe(true);
    expect(z3.outerHidden, '有块轮框外正文仍摘除').toBe(true);
    expect(z3.tagsAbsent, '有块轮正常态标签不现形').toBe(true);
    await shot(page, 'z3-mixed-normal');
  });

  test("Z2′ 过程可见档：零块角标可见，展开见原文（raw pre），收回折进（作者令：原文入口在过程可见档验证）", async ({ page }) => {
    // 过程可见档 = 设置「显示过程文本」显式开（夹具显式 processVisible，不靠缺省档）：
    // 页面不带 nf-hide-main-non-report ⇒ chat.css 的 hiding 门控整族不生效。
    await bootChat(page, { history: history(), agentName: 'Nebula', processVisible: true });
    await assertSessionRowShape(page, { agentName: 'Nebula', sessionKind: null });
    await page.waitForTimeout(600);
    const pre = await page.evaluate(() => {
      const zero = document.querySelector('#chat .bubble.ai[data-nf-zero-output="1"]');
      const row = zero ? zero.closest('.row') : null;
      // 与 clickTurnHeaderOf 同款回溯（零块轮可带过程行——header 不是零行的直接前驱）。
      const hdr = (() => {
        let cur = row;
        while (cur && cur.id !== 'chat') {
          let sib = cur.previousElementSibling;
          while (sib) {
            if (sib.classList && sib.classList.contains('turn-header')) return sib;
            sib = sib.previousElementSibling;
          }
          cur = cur.parentElement;
        }
        return null;
      })();
      return {
        tierOn: document.documentElement.classList.contains('nf-hide-main-non-report'),
        folded: !!zero && zero.hidden === true,
        rowDisplay: row ? getComputedStyle(row).display : null,
        hdrVisible: !!hdr && getComputedStyle(hdr).display !== 'none',
      };
    });
    expect(pre.tierOn, '过程可见档：hiding class 不在').toBe(false);
    expect(pre.folded, '零块泡仍折进角标（DOM 级折叠与显示档无关）').toBe(true);
    expect(pre.rowDisplay, '过程可见档零块行可见（行级不隐藏）').not.toBe('none');
    expect(pre.hdrVisible, '过程可见档角标照常可见（角标行为与从前一致）').toBe(true);

    // 展开 ⇒ 原文（raw pre，全文）；再点收回折进。
    const hdrOk = await page.evaluate(clickTurnHeaderOf, ZERO_SEL);
    expect(hdrOk, '零块轮立 turn-header 角标并可点').toBe(true);
    await page.waitForTimeout(300);
    const z2a = await page.evaluate(() => {
      const b = document.querySelector('#chat .bubble.ai[data-nf-zero-output="1"]');
      return { raw: b.classList.contains('nf-output-raw'), pre: !!b.querySelector('.nf-output-raw-pre') };
    });
    expect(z2a.raw, '角标展开 ⇒ 零块气泡切原文').toBe(true);
    expect(z2a.pre).toBe(true);
    await shot(page, 'z2-zero-expanded');

    await page.evaluate(clickTurnHeaderOf, ZERO_SEL);
    await page.waitForTimeout(300);
    const z2b = await page.evaluate(() => {
      const b = document.querySelector('#chat .bubble.ai[data-nf-zero-output="1"]');
      return { raw: b.classList.contains('nf-output-raw'), visible: !b.hidden && b.textContent.includes('一个字不摘') };
    });
    expect(z2b.raw, '再点收回 ⇒ 折叠（非原文态）').toBe(false);
    expect(z2b.visible, '再点收回 ⇒ 重新折进角标（hidden）').toBe(false);
  });

  test('Z4：非根 bot 会话零块自由面 —— 不盖戳、不折叠、逐字可见（判据②，真机形态守卫）', async ({ page }) => {
    // 非根 bot 真机形态：清单行 sessionKind:'bot' + agentName:'TestBot'（判据两路
    // 全假 ⇒ 只有服务端明示戳 true 才纪律面；行戳 false ⇒ 自由面，2026-12-13
    // 二批判据②）。botMode 壳复原档（真机 bot 壳既有一档）下原文泡恒显。
    // 续令影响评估（2026-12-14）：① 自由面零块轮**本就不立角标**（盖章只落纪律面
    // 零块轮）⇒ 隐藏档角标口径不触及本例；② 夹具无思考行、壳复原档的
    // `:not(.thinking-row)` 豁免只摘思考行 ⇒ 缺陷修复也不触及。断言保持原样。
    await bootChat(page, { history: botHistory(), sessionKind: 'bot', agentName: 'TestBot' });
    await assertSessionRowShape(page, { agentName: 'TestBot', sessionKind: 'bot' });
    await page.waitForTimeout(600);
    const z4 = await page.evaluate(() => {
      const b = [...document.querySelectorAll('#chat .bubble.ai')].find((x) => x.textContent.includes('这一轮没有包 report 块'));
      return {
        found: !!b,
        noZero: !!b && !b.dataset.nfZeroOutput,
        noOut: !!b && !b.dataset.nfOutput,
        notFolded: !!b && b.hidden === false,
        fullText: !!b && b.textContent.includes('一个字不摘') && b.textContent.includes('第二段'),
        shown: !!b && getComputedStyle(b).display !== 'none',
      };
    });
    expect(z4.found).toBe(true);
    expect(z4.noZero, '非根 bot 零块不盖零块戳（判据②自由面）').toBe(true);
    expect(z4.noOut, '非根 bot 不盖块戳').toBe(true);
    expect(z4.notFolded, '非根 bot 零块不折进角标').toBe(true);
    expect(z4.fullText, '非根 bot 零块逐字保留（不摘一字）').toBe(true);
    expect(z4.shown, 'botMode 壳复原档：零块原文泡恒显').toBe(true);
    await shot(page, 'z4-bot-free-face');
  });

  test('Z6：零块轮无过程行 —— hiding 档随档收起（不立可见角标）；过程可见档立角标展开见原文', async ({ page, browser }) => {
    const now = Date.now();
    const lone = [
      ...historyFixture(2, { lastRole: 'user' }),
      { type: 'ai', text: ZERO_TEXT, terminal: true, durationMs: 500, model: 'stub-x', isRoot: false, timestamp: now - 3000 },
    ];
    // hiding 档（缺省）：无过程行的零块轮同样整行收起 + 角标随档收起——
    // 「无过程行 ⇒ 仍立可见角标」的旧豁免已撤（续令 2026-12-14 隐藏档口径）。
    await bootChat(page, { history: lone, agentName: 'Nebula' });
    await assertSessionRowShape(page, { agentName: 'Nebula', sessionKind: null });
    await page.waitForTimeout(600);
    const z6a = await page.evaluate((sel) => {
      const b = document.querySelector(sel);
      if (!b) return { found: false };
      const hdr = (() => {
        let cur = b;
        while (cur && cur.id !== 'chat') {
          let sib = cur.previousElementSibling;
          while (sib) {
            if (sib.classList && sib.classList.contains('turn-header')) return sib;
            sib = sib.previousElementSibling;
          }
          cur = cur.parentElement;
        }
        return null;
      })();
      const row = b.closest('.row');
      return {
        found: true,
        folded: b.hidden === true,
        rowDisplay: row ? getComputedStyle(row).display : null,
        hdrHidden: !!hdr && getComputedStyle(hdr).display === 'none',
      };
    }, ZERO_SEL);
    expect(z6a.found, '零块轮气泡盖零块戳').toBe(true);
    expect(z6a.folded, '无过程行的零块轮也默认折叠').toBe(true);
    expect(z6a.rowDisplay, 'hiding 档零块行整行收起').toBe('none');
    expect(z6a.hdrHidden, 'hiding 档角标随档收起（不立可见角标——续令隐藏档口径）').toBe(true);
    await page.close();

    // 过程可见档（夹具显式 processVisible）：角标照常可见，展开见原文——
    // 原文入口在本档验证。
    const pvPage = await browser.newPage();
    await bootChat(pvPage, { history: lone, agentName: 'Nebula', processVisible: true });
    await assertSessionRowShape(pvPage, { agentName: 'Nebula', sessionKind: null });
    await pvPage.waitForTimeout(600);
    const hdrOk = await pvPage.evaluate(clickTurnHeaderOf, ZERO_SEL);
    expect(hdrOk, '过程可见档：无过程行的零块轮仍立 turn-header 角标').toBe(true);
    await pvPage.waitForTimeout(300);
    const z6b = await pvPage.evaluate(() => {
      const b = document.querySelector('#chat .bubble.ai[data-nf-zero-output="1"]');
      return { visible: !!b && !b.hidden && b.textContent.includes('一个字不摘') };
    });
    expect(z6b.visible, '过程可见档角标展开后零块原文可见').toBe(true);
    await shot(pvPage, 'z6-lone-zero-expanded');
    await pvPage.close();
  });

  test('Z5：引用原文剥块 —— 有块 ⇒ 摘要为块内纯文字；无块 ⇒ 原文', async ({ page }) => {
    await bootChat(page, { history: history(), agentName: 'Nebula' });
    await assertSessionRowShape(page, { agentName: 'Nebula', sessionKind: null });
    await page.waitForTimeout(400);
    const r = await page.evaluate(async () => {
      const out = await import('./js/outputTag.js');
      const withBlock = '前言叙述。\n<report>\n**结论**：引用块要显示纯文字。\n</report>\n框外尾巴';
      const shown = out.displayOutputText(withBlock);
      return {
        shown,
        hasTag: /<\/?report>/.test(shown),
        hasOuter: shown.includes('框外尾巴'),
        noBlock: out.displayOutputText('无块的普通引用原文'),
      };
    });
    expect(r.hasTag, '引用展示不现形 report 标签').toBe(false);
    expect(r.hasOuter, '框外正文不进引用摘要').toBe(false);
    expect(r.shown).toContain('引用块要显示纯文字');
    expect(r.shown, 'markdown 粗体解析为纯文字').not.toContain('**');
    expect(r.noBlock, '无块 = 原文不变').toBe('无块的普通引用原文');
    await shot(page, 'z4-quote-strip');
  });
});
