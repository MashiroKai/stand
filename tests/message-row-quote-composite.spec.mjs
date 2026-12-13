// message-row-quote-composite.spec.mjs — 引用复合盒「气泡驱宽」契约钉（2026-12-14
// 手机竖条报障 task-4765 的回归钉）。
//
// 根因：775d84d84（消息行统一批 2026-12-12）把行装配收口到 messageRow.js 时，
// `.msg-quote-composite` 只装了引用块、气泡留在了行上 —— chat.css 的复合盒契约是
// 「引用块 width:0 + min-width:100%，渲染宽纯由同盒气泡贡献」，气泡在盒外 ⇒ 盒本征宽
// 塌缩到引用块自身 padding（实测 22px），引用块渲染成贴右缘的竖条：引用图标 + 48px
// 缩略溢出 + 被视口右缘裁切的切片（作者 iPhone 实拍「引用图片发出去变成细条」）。
// 修复 = fillRow 恢复统一前的 `(composite || row).appendChild(bubble)` 形态。
//
// 本钉三面（B15 的几何断言是单向 ≤，防不住塌缩；这里钉成双向等宽）：
//   ① live 腿（renderUserBubble）：气泡在复合盒内、引用块与气泡逐值同宽、引用块
//      仍在气泡正上方（nextElementSibling）；
//   ② 历史恢复腿（restoreFromBackendHistory quotes 快照）：同形态（该腿统一批
//      前后一直是正确形态 —— 修复不得破坏它）；
//   ③ 仅引用无文本：不包裹（防御分支零回归，整行形态不变）。
//
// 宽度读数用 offsetWidth（布局盒宽）：入场动画 nf-pop 的 transform 会污染
// getBoundingClientRect（实测 0.82 帧被钉子逮成假红），布局盒宽是时序无关的。
//
// Run: node '<repo>/node_modules/playwright/cli.js' test tests/message-row-quote-composite.spec.mjs

import { test, expect } from '@playwright/test';
import { bootChat } from './_chat-face-harness.mjs';

test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', reducedMotion: 'reduce' });
test.setTimeout(30000);

/** 移动层用真实导航进 bot 会话面（dock「消息」→ chat 页压栈）；桌面层直入。 */
async function enterChatFace(page) {
  const mobile = await page.evaluate(() => document.body.classList.contains('mobile-layer'));
  if (mobile) {
    await page.evaluate(() => import('/js/mobile/navController.js').then(m => m.pushPage('chat')));
    await page.waitForTimeout(300);
  }
}

/** 页内装配一条「引用带图消息 + 文本」的 live 行并返回关键读数。 */
async function liveQuoteRow(page, { text = '不要做小字说明，样式改回之前的，我们在后端进行映射就好了', msgId = 'cm-pin-live' } = {}) {
  return page.evaluate(async ({ text, msgId }) => {
    const chatMod = await import('/js/chat.js');
    const cv = document.createElement('canvas');
    cv.width = 120; cv.height = 90;
    cv.getContext('2d').fillRect(0, 0, 120, 90);
    chatMod.renderUserBubble(text, [{
      type: 'ref', refType: 'chat-message',
      source: { messageId: 'h-pin-target', senderRole: 'ai', senderName: 'Nebula' },
      content: { excerpt: '[图片]', attachments: [{ type: 'image', name: 'IMG_2561.png', preview: cv.toDataURL('image/png') }] },
    }], Date.now(), { msgId });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const row = document.querySelector(`.row[data-msg-id="${msgId}"]`);
    const comp = row && row.querySelector(':scope > .msg-quote-composite');
    const q = row && row.querySelector('.msg-quote-block');
    const bubble = row && row.querySelector('.bubble.user');
    // offsetWidth = 布局盒宽（transform 无关；getBoundingClientRect 含动画变换）
    const w = el => (el ? el.offsetWidth : null);
    return {
      rowFound: !!row,
      compositePresent: !!comp,
      quoteFound: !!q,
      bubbleFound: !!bubble,
      bubbleInComposite: !!(bubble && comp && comp.contains(bubble)),
      quoteInComposite: !!(q && comp && comp.contains(q)),
      quoteNextSiblingIsBubble: !!(q && bubble && q.nextElementSibling === bubble),
      quoteW: w(q), bubbleW: w(bubble), compositeW: w(comp),
    };
  }, { text, msgId });
}

test('live 腿：引用块与文本气泡同进复合盒，逐值同宽、引用块在气泡正上方', async ({ page }) => {
  await bootChat(page, { history: [{ type: 'ai', text: '<report>\n钉子种子行。\n</report>' }] });
  await enterChatFace(page);
  const r = await liveQuoteRow(page);
  expect(r.rowFound, '行已装配').toBe(true);
  expect(r.compositePresent, '引用 + 文本 ⇒ 复合盒在场').toBe(true);
  expect(r.bubbleFound, '文本气泡在场').toBe(true);
  expect(r.quoteFound, '引用块在场').toBe(true);
  expect(r.bubbleInComposite, '气泡必须进复合盒（775d84d84 回归点）').toBe(true);
  expect(r.quoteInComposite, '引用块在复合盒内').toBe(true);
  expect(r.quoteNextSiblingIsBubble, '引用块仍在气泡正上方（B5 形态零回归）').toBe(true);
  expect(r.quoteW, '引用块渲染宽 = 气泡宽（塌缩 ⇒ 竖条报障形态）').toBeCloseTo(r.bubbleW, 0);
  expect(r.compositeW, '复合盒渲染宽 = 气泡宽').toBeCloseTo(r.bubbleW, 0);
  expect(r.quoteW, '引用块不再塌缩成窄条').toBeGreaterThan(100);
});

test('历史恢复腿：quotes 快照行同形态（修复不得破坏该腿既有正确形态）', async ({ page }) => {
  await bootChat(page, { history: [{ type: 'ai', text: '<report>\n钉子种子行。\n</report>' }] });
  await enterChatFace(page);
  const r = await page.evaluate(async () => {
    const persistMod = await import('/js/persistence.js');
    const cv = document.createElement('canvas');
    cv.width = 120; cv.height = 90;
    cv.getContext('2d').fillRect(0, 0, 120, 90);
    persistMod.restoreFromBackendHistory([
      { type: 'ai', text: '<report>\n钉子目标行。\n</report>' },
      {
        type: 'user', text: '不要做小字说明', timestamp: Date.now(),
        quotes: [{ refMessageId: 'h-0-1', excerpt: '[图片]', senderRole: 'ai', senderName: 'Nebula', attachments: [{ type: 'image', name: 'IMG_2561.png', preview: cv.toDataURL('image/png') }] }],
      },
    ], { scrollToBottom: false, busyTail: false });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const chat = document.getElementById('chat');
    const rows = Array.from(chat.querySelectorAll('.row.user'));
    const uRow = rows[rows.length - 1];
    const comp = uRow && uRow.querySelector(':scope > .msg-quote-composite');
    const q = uRow && uRow.querySelector('.msg-quote-block');
    const bubble = uRow && uRow.querySelector('.bubble.user');
    const w = el => (el ? el.offsetWidth : null);
    return {
      bubbleInComposite: !!(bubble && comp && comp.contains(bubble)),
      quoteNextSiblingIsBubble: !!(q && bubble && q.nextElementSibling === bubble),
      quoteW: w(q), bubbleW: w(bubble),
    };
  });
  expect(r.bubbleInComposite, '历史腿气泡在复合盒内（既有正确形态）').toBe(true);
  expect(r.quoteNextSiblingIsBubble, '历史腿引用块在气泡正上方').toBe(true);
  expect(r.quoteW, '历史腿引用块 = 气泡宽').toBeCloseTo(r.bubbleW, 0);
});

test('仅引用无文本：不包裹复合盒（防御分支零回归）', async ({ page }) => {
  await bootChat(page, { history: [{ type: 'ai', text: '<report>\n钉子种子行。\n</report>' }] });
  await enterChatFace(page);
  const r = await page.evaluate(async () => {
    const chatMod = await import('/js/chat.js');
    chatMod.renderUserBubble('', [{
      type: 'ref', refType: 'chat-message',
      source: { messageId: 'h-pin-target', senderRole: 'ai', senderName: 'Nebula' },
      content: { excerpt: '纯引用描述', attachments: [] },
    }], Date.now(), { msgId: 'cm-pin-refonly' });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const row = document.querySelector('.row[data-msg-id="cm-pin-refonly"]');
    return {
      composite: !!row.querySelector('.msg-quote-composite'),
      quoteDirectChild: !!row.querySelector(':scope > .msg-quote-block'),
    };
  });
  expect(r.composite, '无文本 ⇒ 不包裹').toBe(false);
  expect(r.quoteDirectChild, '引用块直接挂行（防御兜底形态不变）').toBe(true);
});
