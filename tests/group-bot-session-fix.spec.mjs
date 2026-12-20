// group-bot-session-fix.spec.mjs — 群 Bot 会话缺陷修复批（2026-12-20）真渲染验收钉。
//
// 作者令六项中本 spec 覆盖三项渲染面判据（IMG_2761 验收）：
//   G1 气泡视角：群窗里 **本机 Bot 代发**的回复行（senderBot 在场 + senderId = 本人）
//      必须渲染为**对方视角**（`.fm-msg.in` / data-bubble-side="theirs" / 对方白档），
//      不再因发送者账号是本人而判成我方绿气泡；footer 仍带「Agent 代发」标识。
//      同批新口径：任意带 senderBot 的群行恒为对方视角（作者令 2026-12-20）。
//   G2 report 外壳剔除：群会话正文 `<report>…</report>`（配对）只显示内芯；
//      非群会话不剥（好友窗同正文仍带外壳）。
//   G3 report 半开容忍：无闭合标签（`<report>…` 无 `</report>`）⇒ 剥掉游离标签但
//      **不吞正文**。
//   G4 回归护栏：普通本机行（无 senderBot）仍为我方档（批3 口径对普通行不变）。
//
// 夹具 = 真 web 树 + 真模块图，行由 messages.js 导出的真渲染器 `bubbleEl` 产出
// （bubble-side-color.spec.mjs 同款交接面）；断言面 = DOM 类 / data-bubble-side /
// 文本内容，零宿主实例依赖。
//
// Run: node tests/group-bot-session-fix.spec.mjs   （退出码 0 = 全绿）

import { chromium } from 'playwright';
import { bootChat, historyFixture } from './_chat-face-harness.mjs';

let checks = 0;
let failures = 0;
const ok = (name, cond, extra = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

const GROUP_CONV = { id: 'g-fix', kind: 'group', title: '群聊甲', members: [{ userId: 'u-alice', name: '鱼哥' }] };
const FRIEND_CONV = { id: 'c-direct', kind: 'direct', friend: { userId: 'u-alice', name: '鱼哥' } };

async function buildFaces(page) {
  return page.evaluate(async ({ GROUP_CONV, FRIEND_CONV }) => {
    const out = { errors: [], rows: [] };
    const msg = await import('/js/messages.js');
    const host = document.createElement('div');
    host.id = 'fixture-gbf-host';
    document.body.appendChild(host);
    const now = Date.now();
    // 每条 = [键, conv, 消息]；行由真渲染器 bubbleEl 产出。
    const fixtures = [
      ['bot-self-group', GROUP_CONV, {
        id: 'g1', body: '<report>\n你好 @鱼哥，我是 Auto。\n</report>', senderId: 'me',
        createdAt: now, origin: 'agent', senderBot: { id: 'bot-auto', name: 'Auto' },
      }],
      ['bot-other-group', GROUP_CONV, {
        id: 'g2', body: '别家 Bot 的代发行', senderId: 'u-bob',
        createdAt: now, origin: 'agent', senderBot: { id: 'bot-other', name: '乙Bot' },
      }],
      ['plain-self-group', GROUP_CONV, {
        id: 'g3', body: '本人普通群发言', senderId: 'me', createdAt: now,
      }],
      ['report-group', GROUP_CONV, {
        id: 'g4', body: '<report>外壳里的正文</report>', senderId: 'u-alice', createdAt: now,
      }],
      ['report-unclosed-group', GROUP_CONV, {
        id: 'g5', body: '<report>没闭合也要露正文', senderId: 'u-alice', createdAt: now,
      }],
      ['report-friend', FRIEND_CONV, {
        id: 'f1', body: '<report>好友窗不剥外壳</report>', senderId: 'u-alice', createdAt: now,
      }],
    ];
    for (const [key, conv, m] of fixtures) {
      try {
        const wrap = msg.bubbleEl(m, conv);
        wrap.dataset.fixtureKey = key;
        host.appendChild(wrap);
      } catch (e) { out.errors.push(key + ': ' + e.message); }
    }
    for (const wrap of document.querySelectorAll('#fixture-gbf-host .fm-msg')) {
      const bubble = wrap.querySelector('.bubble');
      const cs = bubble ? getComputedStyle(bubble) : null;
      out.rows.push({
        key: wrap.dataset.fixtureKey,
        cls: String(wrap.className || ''),
        // 归属方标记落在**气泡**上（bubbleSide 单点：.theirs/.ours + data-bubble-side）。
        side: bubble ? (bubble.dataset.bubbleSide || (/theirs/.test(bubble.className) ? 'theirs' : /ours/.test(bubble.className) ? 'ours' : null)) : null,
        bubbleCls: bubble ? String(bubble.className || '') : null,
        bg: cs ? cs.backgroundColor : null,
        agentBadge: !!wrap.querySelector('.fm-msg-agent-badge, .fm-msg-agent-bot'),
        text: bubble ? (bubble.textContent || '').trim() : '',
      });
    }
    return out;
  }, { GROUP_CONV, FRIEND_CONV });
}

const browser = await chromium.launch();
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await bootChat(page, { history: historyFixture(2, { lastRole: 'ai' }) });
  const built = await buildFaces(page);
  for (const e of built.errors) ok('夹具渲染', false, e);
  const row = (key) => built.rows.find((r) => r.key === key);

  // G1 本机 Bot 代发 → 对方视角（白）
  const botSelf = row('bot-self-group');
  ok('G1a 本机 Bot 代发行 = .fm-msg.in（对方视角）', !!botSelf && /(^|\s)in(\s|$)/.test(botSelf.cls), botSelf && botSelf.cls);
  ok('G1b 本机 Bot 代发行 data-bubble-side = theirs', !!botSelf && botSelf.side === 'theirs', botSelf && String(botSelf.side));
  ok('G1c 本机 Bot 代发行 footer 带 Agent 代发标识', !!botSelf && botSelf.agentBadge);
  ok('G1d 代发正文 report 外壳已剥（群窗）', !!botSelf && botSelf.text.includes('你好 @鱼哥，我是 Auto。') && !botSelf.text.includes('<report>'), botSelf && botSelf.text);

  // G1 同批新口径：任意 senderBot 群行恒为对方视角（别家 Bot 同样白）
  const botOther = row('bot-other-group');
  ok('G1e 别家 Bot 代发行 = theirs', !!botOther && botOther.side === 'theirs', botOther && String(botOther.side));

  // G4 回归护栏：普通本机行仍为我方档
  const plain = row('plain-self-group');
  ok('G4a 普通本机群行仍 = .fm-msg.out', !!plain && /(^|\s)out(\s|$)/.test(plain.cls), plain && plain.cls);
  ok('G4b 普通本机群行 data-bubble-side = ours', !!plain && plain.side === 'ours', plain && String(plain.side));

  // G2 report 配对剥壳（群窗）
  const rep = row('report-group');
  ok('G2 群窗 report 配对 ⇒ 只剩内芯', !!rep && rep.text === '外壳里的正文', rep && rep.text);

  // G3 半开 report 不吞正文（群窗）
  const half = row('report-unclosed-group');
  ok('G3 群窗 report 无闭合 ⇒ 剥标签不吞正文', !!half && half.text === '没闭合也要露正文', half && half.text);

  // G2 反向：好友窗不剥（存储原文照常渲染外壳）
  const fr = row('report-friend');
  ok('G2b 好友窗不受影响（外壳照旧）', !!fr && fr.text.includes('<report>') && fr.text.includes('好友窗不剥外壳'), fr && fr.text);

  ok('页面零 pageerror', pageErrors.length === 0, pageErrors.join(' | '));
  await ctx.close();
}
await browser.close();
if (failures > 0) {
  console.error(`\n${failures}/${checks} FAILED`);
  process.exit(1);
}
console.log(`\n${checks}/${checks} PASS`);
